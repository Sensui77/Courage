import * as THREE from 'three';
import { CollisionWorld } from './collisionWorld';

const SEA_FLOOR_Y = -2.2;
const WATER_Y = -1.05;

interface Palette {
  lowTurf: THREE.MeshLambertMaterial;
  midTurf: THREE.MeshLambertMaterial;
  highTurf: THREE.MeshLambertMaterial;
  summitSlate: THREE.MeshLambertMaterial;
  dirtPath: THREE.MeshLambertMaterial;
  canyonFloor: THREE.MeshLambertMaterial;
  shoreShale: THREE.MeshLambertMaterial;
  cliffRock: THREE.MeshLambertMaterial;
  cutStone: THREE.MeshLambertMaterial;
  timber: THREE.MeshLambertMaterial;
  darkTimber: THREE.MeshLambertMaterial;
  boulder: THREE.MeshLambertMaterial;
  edgeLine: THREE.LineBasicMaterial;
}

export function buildPrototypeWorld(
  scene: THREE.Scene,
  collision: CollisionWorld
): { dispose: () => void } {
  const disposables: Array<{ dispose: () => void }> = [];
  const mapGroup = new THREE.Group();
  scene.add(mapGroup);

  const gridTex = createSubtlePrototypeGridTexture();
  disposables.push(gridTex);

  const makeMat = (hex: number, useGrid = false): THREE.MeshLambertMaterial => {
    const mat = new THREE.MeshLambertMaterial({
      color: hex,
      map: useGrid ? gridTex : null,
      flatShading: true,
    });
    disposables.push(mat);
    return mat;
  };

  const edgeLine = new THREE.LineBasicMaterial({
    color: 0x1e201e,
    transparent: true,
    opacity: 0.28,
  });
  disposables.push(edgeLine);

  const pal: Palette = {
    lowTurf: makeMat(0x6e7a5c, true),
    midTurf: makeMat(0x787d58, true),
    highTurf: makeMat(0x837f59, true),
    summitSlate: makeMat(0x8c9089, true),
    dirtPath: makeMat(0x8c775d, true),
    canyonFloor: makeMat(0x696459, true),
    shoreShale: makeMat(0x7c7668, true),
    cliffRock: makeMat(0x474946, false),
    cutStone: makeMat(0x6e6d67, true),
    timber: makeMat(0x73563d, false),
    darkTimber: makeMat(0x4d3a2a, false),
    boulder: makeMat(0x5b5d58, false),
    edgeLine,
  };

  const registerMesh = (
    mesh: THREE.Mesh,
    collidable = true,
    pickable = true,
    withEdges = true,
    castShadow = true
  ) => {
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mapGroup.add(mesh);

    if (withEdges) {
      const edgesGeo = new THREE.EdgesGeometry(mesh.geometry, 24);
      disposables.push(edgesGeo);
      const lines = new THREE.LineSegments(edgesGeo, pal.edgeLine);
      mesh.add(lines);
    }

    if (collidable) {
      collision.addMesh(mesh, pickable);
    }
  };

  /**
   * Builds a solid 3D terrain block with vertical cliff sides and a separate top cap
   * with world-space planar UVs so prototype grid lines stay uniform across all block sizes.
   */
  const addTerrainBlock = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    topY: number,
    topMat: THREE.Material,
    sideMat: THREE.Material = pal.cliffRock,
    bottomY: number = SEA_FLOOR_Y
  ) => {
    const w = x1 - x0;
    const d = z1 - z0;
    const h = topY - bottomY;
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const cy = (bottomY + topY) * 0.5;

    const boxGeo = new THREE.BoxGeometry(w, h, d);
    applyWorldBoxUVs(boxGeo, cx, cy, cz);
    disposables.push(boxGeo);

    // BoxGeometry material order: +x, -x, +y (top), -y (bottom), +z, -z
    const mats = [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
    const mesh = new THREE.Mesh(boxGeo, mats);
    mesh.position.set(cx, cy, cz);
    registerMesh(mesh, true, true, true, true);
  };

  /**
   * Builds a solid 3D wedge ramp whose top surface slopes smoothly along X or Z.
   */
  const addRamp = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    axis: 'x' | 'z',
    yAtMin: number,
    yAtMax: number,
    topMat: THREE.Material = pal.dirtPath,
    sideMat: THREE.Material = pal.cliffRock,
    bottomY: number = SEA_FLOOR_Y
  ) => {
    // Corner heights (y00 at x0,z0; y10 at x1,z0; y11 at x1,z1; y01 at x0,z1)
    const y00 = axis === 'x' ? yAtMin : yAtMin;
    const y10 = axis === 'x' ? yAtMax : yAtMin;
    const y11 = axis === 'x' ? yAtMax : yAtMax;
    const y01 = axis === 'x' ? yAtMin : yAtMax;

    const { topGeo, sideGeo } = createSlopedPrismGeometries(
      x0,
      x1,
      z0,
      z1,
      y00,
      y10,
      y11,
      y01,
      bottomY
    );
    disposables.push(topGeo, sideGeo);

    const sideMesh = new THREE.Mesh(sideGeo, sideMat);
    registerMesh(sideMesh, true, false, true, true);

    const topMesh = new THREE.Mesh(topGeo, topMat);
    registerMesh(topMesh, true, true, true, true);
  };

  /**
   * Builds a solid cut-stone staircase from yStart to yEnd in `steps` increments.
   */
  const addStaircase = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    dir: '+x' | '-x' | '+z' | '-z',
    yStart: number,
    yEnd: number,
    steps: number,
    mat: THREE.Material = pal.cutStone
  ) => {
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const stepTopY = THREE.MathUtils.lerp(yStart, yEnd, (i + 1) / (steps + 1));

      let sx0 = x0;
      let sx1 = x1;
      let sz0 = z0;
      let sz1 = z1;

      if (dir === '+x') {
        sx0 = THREE.MathUtils.lerp(x0, x1, t0);
        sx1 = THREE.MathUtils.lerp(x0, x1, t1);
      } else if (dir === '-x') {
        sx0 = THREE.MathUtils.lerp(x1, x0, t1);
        sx1 = THREE.MathUtils.lerp(x1, x0, t0);
      } else if (dir === '+z') {
        sz0 = THREE.MathUtils.lerp(z0, z1, t0);
        sz1 = THREE.MathUtils.lerp(z0, z1, t1);
      } else if (dir === '-z') {
        sz0 = THREE.MathUtils.lerp(z1, z0, t1);
        sz1 = THREE.MathUtils.lerp(z1, z0, t0);
      }

      addTerrainBlock(sx0, sx1, sz0, sz1, stepTopY, mat, pal.cliffRock, SEA_FLOOR_Y);
    }
  };

  // =========================================================================
  // 1. FLAT MATTE OCEAN PLANE (Surrounding the 3D Island)
  // =========================================================================
  const waterGeo = new THREE.PlaneGeometry(260, 260);
  waterGeo.rotateX(-Math.PI / 2);
  disposables.push(waterGeo);
  const waterMat = new THREE.MeshLambertMaterial({ color: 0x242a2e });
  disposables.push(waterMat);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = WATER_Y;
  waterMesh.receiveShadow = true;
  mapGroup.add(waterMesh);
  // Register sea plane as floor below MIN_SAFE_LAND_Y so cliff-edge safety knows where ocean is
  collision.addMesh(waterMesh, false, true);

  // =========================================================================
  // 2. CENTRAL CROSSROADS MEADOW (y = 0.6)
  // =========================================================================
  addTerrainBlock(-7.5, -2.8, -3.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(-2.8, 2.8, 0.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(2.8, 7.5, -3.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(7.5, 13.5, 4.5, 11.5, 0.6, pal.lowTurf);

  // Subtle raised dirt crossroads pad in center of spawn meadow (0.14m curb — effortless walk)
  addTerrainBlock(-2.2, 2.2, 1.4, 5.4, 0.72, pal.dirtPath, pal.cutStone, 0.5);

  // =========================================================================
  // 3. SUNKEN CANYON TRENCH & NORTHERN BASIN (y = -0.4)
  // =========================================================================
  // Descent ramp from Central Meadow (z = +0.5, y = 0.6) down into Canyon (z = -3.5, y = -0.4)
  addRamp(-2.8, 2.8, -3.5, 0.5, 'z', -0.4, 0.6, pal.dirtPath);

  // Canyon floor running right beneath the High Viaduct Bridge!
  addTerrainBlock(-7.5, 7.5, -14.0, -3.5, -0.4, pal.canyonFloor);

  // Northern Canyon Basin opening toward the northern sea cove
  addTerrainBlock(-9.5, 9.5, -21.5, -14.0, -0.4, pal.canyonFloor);
  addTerrainBlock(-6.0, 6.5, -24.5, -21.5, -0.65, pal.shoreShale);

  // =========================================================================
  // 4. WESTERN CITADEL STAIRS, TERRACES & HIGH LOOKOUT SUMMIT (y = 2.0 -> 3.4 -> 5.6)
  // =========================================================================
  // Lower stairs from Central Meadow (x = -7.5, y = 0.6) up Westward to Mid Terrace (x = -12.0, y = 2.0)
  addStaircase(-12.0, -7.5, 1.5, 5.5, '-x', 0.6, 2.0, 5, pal.cutStone);

  // West Mid Terrace (y = 2.0)
  addTerrainBlock(-16.5, -12.0, -3.5, 6.5, 2.0, pal.midTurf);
  addTerrainBlock(-12.0, -7.5, 5.5, 8.5, 2.0, pal.midTurf);

  // Upper stairs climbing Northward from z = -3.5 (y = 2.0) to z = -8.0 (y = 3.4)
  addStaircase(-16.0, -12.2, -8.0, -3.5, '-z', 2.0, 3.4, 5, pal.cutStone);
  addTerrainBlock(-16.5, -16.0, -8.0, -3.5, 3.1, pal.cutStone);

  // West Highland Plateau (y = 3.4) — connects directly to West end of Viaduct Bridge!
  addTerrainBlock(-16.5, -7.5, -14.0, -8.0, 3.4, pal.highTurf);
  addTerrainBlock(-12.2, -7.5, -8.0, 1.5, 3.4, pal.highTurf);

  // North-West Return Staircase: climbs from Northern Basin (x = -9.5, y = -0.4)
  // Westward up to North-West Highland Terrace (x = -16.5, y = 3.4)
  addStaircase(-16.5, -9.5, -18.0, -14.0, '-x', -0.4, 3.4, 11, pal.cutStone);
  addTerrainBlock(-21.0, -16.5, -18.0, -8.0, 3.4, pal.highTurf);

  // Summit Switchback Ramp: rises Southward from z = -8.0 (y = 3.4) to z = +0.5 (y = 5.6)
  addRamp(-21.0, -16.5, -8.0, 0.5, 'z', 3.4, 5.6, pal.dirtPath);

  // High Lookout Summit Plateau (y = 5.6) — towering 6+ meters above canyon!
  addTerrainBlock(-22.5, -15.5, 0.5, 8.0, 5.6, pal.summitSlate);
  // Small summit dais / altar stone (y = 5.95, 0.35m step)
  addTerrainBlock(-20.5, -17.5, 2.8, 5.8, 5.95, pal.cutStone, pal.cliffRock, 5.5);

  // =========================================================================
  // 5. HIGH TIMBER & STONE VIADUCT BRIDGE (Spans x: -7.5 .. +7.5 over Canyon!)
  // =========================================================================
  // Walkable bridge deck slab: top at y = 3.42, bottom ceiling at y = 3.06
  // Canyon floor below is at y = -0.4 -> 3.46 units of clear headroom underneath!
  addTerrainBlock(-7.6, 7.6, -9.2, -5.8, 3.42, pal.timber, pal.darkTimber, 3.06);

  // Decorative transverse plank ribs along bridge deck (thin 0.03m visual relief)
  for (let px = -6.8; px <= 6.8; px += 1.36) {
    const plankGeo = new THREE.BoxGeometry(0.45, 0.04, 3.25);
    disposables.push(plankGeo);
    const plank = new THREE.Mesh(plankGeo, pal.darkTimber);
    plank.position.set(px, 3.43, -7.5);
    registerMesh(plank, false, false, false, false);
  }

  // Solid bridge side guard-curbs & timber posts (prevent accidental walk-off while preserving view)
  const addBridgeRail = (zCenter: number) => {
    // Continuous curb beam
    const railGeo = new THREE.BoxGeometry(15.0, 0.62, 0.28);
    disposables.push(railGeo);
    const rail = new THREE.Mesh(railGeo, pal.darkTimber);
    rail.position.set(0, 3.42 + 0.31, zCenter);
    registerMesh(rail, true, false, true, true);

    // Upright posts
    for (let px = -7.0; px <= 7.0; px += 3.5) {
      const postGeo = new THREE.BoxGeometry(0.36, 0.95, 0.36);
      disposables.push(postGeo);
      const post = new THREE.Mesh(postGeo, pal.darkTimber);
      post.position.set(px, 3.42 + 0.47, zCenter);
      registerMesh(post, true, false, true, true);
    }
  };
  addBridgeRail(-9.08);
  addBridgeRail(-5.92);

  // Tall stone support piers flanking the wide canyon underpass (leaves 9.8m wide central path!)
  const addBridgePier = (px: number) => {
    addTerrainBlock(px - 0.75, px + 0.75, -9.25, -5.75, 3.08, pal.cutStone, pal.cutStone, -0.5);
  };
  addBridgePier(-5.7);
  addBridgePier(5.7);

  // =========================================================================
  // 6. EASTERN HIGHLAND PLATEAU, EARTHEN RAMP & BASALT STEPPING CASCADE
  // =========================================================================
  // Sweeping earthen ramp from Far-East Lower Apron (z = +4.5, y = 0.6) up to East Highland (z = -4.5, y = 3.4)
  addRamp(7.5, 12.5, -4.5, 4.5, 'z', 3.4, 0.6, pal.dirtPath);

  // East Highland Plateau (y = 3.4) — meets East end of Viaduct Bridge
  addTerrainBlock(7.5, 18.5, -13.5, -4.5, 3.4, pal.highTurf);

  // North-East Overlook Spur (y = 4.3, accessed via 3 wide stone steps)
  addStaircase(10.5, 16.5, -15.3, -13.5, '-z', 3.4, 4.3, 3, pal.cutStone);
  addTerrainBlock(9.5, 18.0, -20.5, -15.3, 4.3, pal.summitSlate);

  // South-East Basalt Terraced Cascade (walk down OR hop up with Spacebar!)
  addTerrainBlock(12.5, 18.8, -4.5, -0.5, 2.6, pal.midTurf);
  addTerrainBlock(12.5, 19.2, -0.5, 3.8, 1.75, pal.midTurf);
  addTerrainBlock(13.5, 19.0, 3.8, 8.8, 0.95, pal.lowTurf);

  // =========================================================================
  // 7. SOUTHERN COASTAL BLUFFS, SHORELINE & TIMBER PIER
  // =========================================================================
  // Stepped coastal terraces leading to water
  addTerrainBlock(-3.5, 7.5, 8.5, 13.5, 0.2, pal.lowTurf);
  addTerrainBlock(-4.5, 9.5, 13.5, 16.8, -0.22, pal.shoreShale);

  // Timber Pier / Jetty extending out over the dark ocean
  addTerrainBlock(0.6, 3.6, 16.4, 24.5, 0.08, pal.timber, pal.darkTimber, -0.22);
  // Pier pilings standing in the sea
  for (const pz of [18.0, 21.0, 24.0]) {
    for (const px of [0.85, 3.35]) {
      const pileGeo = new THREE.CylinderGeometry(0.18, 0.2, 2.3, 8);
      disposables.push(pileGeo);
      const pile = new THREE.Mesh(pileGeo, pal.darkTimber);
      pile.position.set(px, -1.05, pz);
      registerMesh(pile, true, false, true, true);
    }
  }

  // South-West Coastal Bluff Ramp & Overlook (y = 0.6 -> 1.9)
  addRamp(-7.5, -3.5, 8.5, 13.5, 'z', 0.6, 1.9, pal.dirtPath);
  addTerrainBlock(-12.5, -3.5, 13.5, 18.5, 1.9, pal.midTurf);

  // =========================================================================
  // 8. MINIMALIST 3D ROCK MONOLITHS & BOULDERS (Spatial Landmarks on Map)
  // =========================================================================
  const addRockFormation = (
    x: number,
    yBase: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rotY = 0
  ) => {
    const geo = new THREE.DodecahedronGeometry(1.0, 0);
    disposables.push(geo);
    const rock = new THREE.Mesh(geo, pal.boulder);
    rock.position.set(x, yBase + sy * 0.45, z);
    rock.scale.set(sx, sy, sz);
    rock.rotation.set(0.15, rotY, -0.1);
    registerMesh(rock, true, false, true, true);
  };

  // Sparse, deliberate geometric rock landmarks on cliffs and plateaus
  addRockFormation(-5.6, 0.6, 6.2, 1.1, 1.25, 0.95, 0.5);
  addRockFormation(5.8, 0.6, -1.5, 0.95, 1.1, 0.9, 1.2);
  addRockFormation(-20.8, 5.6, 6.4, 1.35, 1.9, 1.15, 0.8);
  addRockFormation(16.4, 4.3, -18.6, 1.3, 1.75, 1.1, 2.1);
  addRockFormation(-10.6, 1.9, 16.6, 1.2, 1.45, 1.0, 0.3);
  addRockFormation(6.4, -0.4, -18.8, 1.25, 1.4, 1.1, 1.7);

  // Low sea stacks out in the surrounding dark water (purely visual map framing)
  const addSeaStack = (x: number, z: number, sx: number, sy: number, sz: number, rot: number) => {
    const geo = new THREE.DodecahedronGeometry(1.0, 0);
    disposables.push(geo);
    const rock = new THREE.Mesh(geo, pal.cliffRock);
    rock.position.set(x, WATER_Y + sy * 0.25, z);
    rock.scale.set(sx, sy, sz);
    rock.rotation.set(0.2, rot, 0.1);
    registerMesh(rock, false, false, true, true);
  };
  addSeaStack(-26, -12, 2.4, 2.8, 2.0, 0.4);
  addSeaStack(25, -8, 2.1, 2.2, 1.9, 1.5);
  addSeaStack(14, 22, 1.9, 1.6, 1.7, 2.4);
  addSeaStack(-18, 23, 2.3, 2.4, 2.1, 0.9);

  return {
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

/**
 * Generates a subtle matte 1-unit prototype grid canvas texture so elevation changes,
 * slopes, and perspective angles read effortlessly without visual noise.
 */
function createSubtlePrototypeGridTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  // Subtle prototype 1-unit grid border
  ctx.strokeStyle = 'rgba(20, 22, 20, 0.13)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);

  // Faint half-unit subdivision cross
  ctx.strokeStyle = 'rgba(20, 22, 20, 0.05)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, 0);
  ctx.lineTo(size * 0.5, size);
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Projects world-space XZ UVs onto the top face of a BoxGeometry (1 repeat = 2 world units).
 */
function applyWorldBoxUVs(
  geo: THREE.BoxGeometry,
  cx: number,
  cy: number,
  cz: number
): void {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  const scale = 0.5;

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + cx;
    const wy = pos.getY(i) + cy;
    const wz = pos.getZ(i) + cz;
    const ny = Math.abs(norm.getY(i));
    const nx = Math.abs(norm.getX(i));

    if (ny > 0.5) {
      uv.setXY(i, wx * scale, wz * scale);
    } else if (nx > 0.5) {
      uv.setXY(i, wz * scale, wy * scale);
    } else {
      uv.setXY(i, wx * scale, wy * scale);
    }
  }
  uv.needsUpdate = true;
}

/**
 * Builds outward-facing CCW geometries for a sloped 3D ramp prism.
 */
function createSlopedPrismGeometries(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  y00: number,
  y10: number,
  y11: number,
  y01: number,
  yb: number
): { topGeo: THREE.BufferGeometry; sideGeo: THREE.BufferGeometry } {
  const scale = 0.5;

  // Top sloped quad (CCW from above: p00 -> p01 -> p11 and p00 -> p11 -> p10)
  const topPositions = new Float32Array([
    x0, y00, z0,
    x0, y01, z1,
    x1, y11, z1,

    x0, y00, z0,
    x1, y11, z1,
    x1, y10, z0,
  ]);

  const topUVs = new Float32Array([
    x0 * scale, z0 * scale,
    x0 * scale, z1 * scale,
    x1 * scale, z1 * scale,

    x0 * scale, z0 * scale,
    x1 * scale, z1 * scale,
    x1 * scale, z0 * scale,
  ]);

  const topGeo = new THREE.BufferGeometry();
  topGeo.setAttribute('position', new THREE.BufferAttribute(topPositions, 3));
  topGeo.setAttribute('uv', new THREE.BufferAttribute(topUVs, 2));
  topGeo.computeVertexNormals();

  // Four vertical walls around the ramp perimeter (all wound CCW facing outward)
  const sideVerts: number[] = [];
  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number
  ) => {
    sideVerts.push(
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,

      ax, ay, az,
      cx, cy, cz,
      dx, dy, dz
    );
  };

  // -Z face (facing -Z): (x1,yb,z0) -> (x0,yb,z0) -> (x0,y00,z0) -> (x1,y10,z0)?
  // Check cross((x0-x1,0,0), (x0-x1, y00-yb, 0)): let's check outward normal = (0, 0, -1):
  // v1 = (-w, 0, 0), v2 = (-w, +h, 0) -> v1 x v2 = (0, 0, -w*h) -> points -Z!
  pushQuad(
    x1, yb, z0,
    x0, yb, z0,
    x0, y00, z0,
    x1, y10, z0
  );

  // +Z face (outward normal = (0, 0, +1)):
  // v1 = (+w, 0, 0), v2 = (+w, +h, 0) -> v1 x v2 = (0, 0, +w*h) -> points +Z!
  pushQuad(
    x0, yb, z1,
    x1, yb, z1,
    x1, y11, z1,
    x0, y01, z1
  );

  // -X face (outward normal = (-1, 0, 0)):
  // v1 = (0, 0, +d), v2 = (0, +h, +d) -> v1 x v2 = (-d*h, 0, 0) -> points -X!
  pushQuad(
    x0, yb, z0,
    x0, yb, z1,
    x0, y01, z1,
    x0, y00, z0
  );

  // +X face (outward normal = (+1, 0, 0)):
  // v1 = (0, 0, -d), v2 = (0, +h, -d) -> v1 x v2 = (+d*h, 0, 0) -> points +X!
  pushQuad(
    x1, yb, z1,
    x1, yb, z0,
    x1, y10, z0,
    x1, y11, z1
  );

  const sideGeo = new THREE.BufferGeometry();
  sideGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(sideVerts), 3)
  );
  sideGeo.computeVertexNormals();

  return { topGeo, sideGeo };
}
