import * as THREE from 'three';
import { CollisionWorld } from './collisionWorld';

const SEA_FLOOR_Y = -2.2;
const WATER_Y = -1.05;

export interface HookAnchor {
  id: number;
  position: THREE.Vector3; // exact iron-ring grapple point
  landingPos: THREE.Vector3; // walkable spot right beside/behind post on high ledge
  radius: number;
  ringMesh: THREE.Mesh;
}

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
  ironRing: THREE.MeshLambertMaterial;
  edgeLine: THREE.LineBasicMaterial;
}

export function buildPrototypeWorld(
  scene: THREE.Scene,
  collision: CollisionWorld
): { anchors: HookAnchor[]; dispose: () => void } {
  const disposables: Array<{ dispose: () => void }> = [];
  const anchors: HookAnchor[] = [];
  let nextAnchorId = 1;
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
    ironRing: makeMat(0xd5ccb8, false),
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

    const mats = [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
    const mesh = new THREE.Mesh(boxGeo, mats);
    mesh.position.set(cx, cy, cz);
    registerMesh(mesh, true, true, true, true);
  };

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
    const y00 = yAtMin;
    const y10 = axis === 'x' ? yAtMax : yAtMin;
    const y11 = yAtMax;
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
  collision.addMesh(waterMesh, false, true);

  // =========================================================================
  // 2. CENTRAL CROSSROADS MEADOW (y = 0.6)
  // =========================================================================
  addTerrainBlock(-7.5, -2.8, -3.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(-2.8, 2.8, 0.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(2.8, 7.5, -3.5, 8.5, 0.6, pal.lowTurf);
  addTerrainBlock(7.5, 13.5, 4.5, 11.5, 0.6, pal.lowTurf);
  addTerrainBlock(-2.2, 2.2, 1.4, 5.4, 0.72, pal.dirtPath, pal.cutStone, 0.5);

  // =========================================================================
  // 3. SUNKEN CANYON TRENCH & NORTHERN BASIN (y = -0.4)
  // =========================================================================
  addRamp(-2.8, 2.8, -3.5, 0.5, 'z', -0.4, 0.6, pal.dirtPath);
  addTerrainBlock(-7.5, 7.5, -14.0, -3.5, -0.4, pal.canyonFloor);
  addTerrainBlock(-9.5, 9.5, -21.5, -14.0, -0.4, pal.canyonFloor);
  addTerrainBlock(-6.0, 6.5, -24.5, -21.5, -0.65, pal.shoreShale);

  // =========================================================================
  // 4. WESTERN CITADEL STAIRS, TERRACES & HIGH LOOKOUT SUMMIT (y = 2.0 -> 3.4 -> 5.6)
  // =========================================================================
  addStaircase(-12.0, -7.5, 1.5, 5.5, '-x', 0.6, 2.0, 5, pal.cutStone);
  addTerrainBlock(-16.5, -12.0, -3.5, 6.5, 2.0, pal.midTurf);
  addTerrainBlock(-12.0, -7.5, 5.5, 8.5, 2.0, pal.midTurf);
  addStaircase(-16.0, -12.2, -8.0, -3.5, '-z', 2.0, 3.4, 5, pal.cutStone);
  addTerrainBlock(-16.5, -16.0, -8.0, -3.5, 3.1, pal.cutStone);
  addTerrainBlock(-16.5, -7.5, -14.0, -8.0, 3.4, pal.highTurf);
  addTerrainBlock(-12.2, -7.5, -8.0, 1.5, 3.4, pal.highTurf);
  addStaircase(-16.5, -9.5, -18.0, -14.0, '-x', -0.4, 3.4, 11, pal.cutStone);
  addTerrainBlock(-21.0, -16.5, -18.0, -8.0, 3.4, pal.highTurf);
  addRamp(-21.0, -16.5, -8.0, 0.5, 'z', 3.4, 5.6, pal.dirtPath);
  addTerrainBlock(-22.5, -15.5, 0.5, 8.0, 5.6, pal.summitSlate);
  addTerrainBlock(-20.5, -17.5, 2.8, 5.8, 5.95, pal.cutStone, pal.cliffRock, 5.5);

  // =========================================================================
  // 5. HIGH TIMBER & STONE VIADUCT BRIDGE (Spans x: -7.5 .. +7.5 over Canyon!)
  // =========================================================================
  addTerrainBlock(-7.6, 7.6, -9.2, -5.8, 3.42, pal.timber, pal.darkTimber, 3.06);

  for (let px = -6.8; px <= 6.8; px += 1.36) {
    const plankGeo = new THREE.BoxGeometry(0.45, 0.04, 3.25);
    disposables.push(plankGeo);
    const plank = new THREE.Mesh(plankGeo, pal.darkTimber);
    plank.position.set(px, 3.43, -7.5);
    registerMesh(plank, false, false, false, false);
  }

  const addBridgeRail = (zCenter: number) => {
    const railGeo = new THREE.BoxGeometry(15.0, 0.62, 0.28);
    disposables.push(railGeo);
    const rail = new THREE.Mesh(railGeo, pal.darkTimber);
    rail.position.set(0, 3.42 + 0.31, zCenter);
    registerMesh(rail, true, false, true, true);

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

  const addBridgePier = (px: number) => {
    addTerrainBlock(px - 0.75, px + 0.75, -9.25, -5.75, 3.08, pal.cutStone, pal.cutStone, -0.5);
  };
  addBridgePier(-5.7);
  addBridgePier(5.7);

  // =========================================================================
  // 6. EASTERN HIGHLAND PLATEAU, EARTHEN RAMP & BASALT STEPPING CASCADE
  // =========================================================================
  addRamp(7.5, 12.5, -4.5, 4.5, 'z', 3.4, 0.6, pal.dirtPath);
  addTerrainBlock(7.5, 18.5, -13.5, -4.5, 3.4, pal.highTurf);
  addStaircase(10.5, 16.5, -15.3, -13.5, '-z', 3.4, 4.3, 3, pal.cutStone);
  addTerrainBlock(9.5, 18.0, -20.5, -15.3, 4.3, pal.summitSlate);
  addTerrainBlock(12.5, 18.8, -4.5, -0.5, 2.6, pal.midTurf);
  addTerrainBlock(12.5, 19.2, -0.5, 3.8, 1.75, pal.midTurf);
  addTerrainBlock(13.5, 19.0, 3.8, 8.8, 0.95, pal.lowTurf);

  // =========================================================================
  // 7. SOUTHERN COASTAL BLUFFS, SHORELINE & TIMBER PIER
  // =========================================================================
  addTerrainBlock(-3.5, 7.5, 8.5, 13.5, 0.2, pal.lowTurf);
  addTerrainBlock(-4.5, 9.5, 13.5, 16.8, -0.22, pal.shoreShale);
  addTerrainBlock(0.6, 3.6, 16.4, 24.5, 0.08, pal.timber, pal.darkTimber, -0.22);

  for (const pz of [18.0, 21.0, 24.0]) {
    for (const px of [0.85, 3.35]) {
      const pileGeo = new THREE.CylinderGeometry(0.18, 0.2, 2.3, 8);
      disposables.push(pileGeo);
      const pile = new THREE.Mesh(pileGeo, pal.darkTimber);
      pile.position.set(px, -1.05, pz);
      registerMesh(pile, true, false, true, true);
    }
  }

  addRamp(-7.5, -3.5, 8.5, 13.5, 'z', 0.6, 1.9, pal.dirtPath);
  addTerrainBlock(-12.5, -3.5, 13.5, 18.5, 1.9, pal.midTurf);

  // =========================================================================
  // 8. MINIMALIST 3D ROCK MONOLITHS & BOULDERS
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

  addRockFormation(-5.6, 0.6, 6.2, 1.1, 1.25, 0.95, 0.5);
  addRockFormation(5.8, 0.6, -1.5, 0.95, 1.1, 0.9, 1.2);
  addRockFormation(-20.8, 5.6, 6.4, 1.35, 1.9, 1.15, 0.8);
  addRockFormation(16.4, 4.3, -18.6, 1.3, 1.75, 1.1, 2.1);
  addRockFormation(-10.6, 1.9, 16.6, 1.2, 1.45, 1.0, 0.3);
  addRockFormation(6.4, -0.4, -18.8, 1.25, 1.4, 1.1, 1.7);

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

  // =========================================================================
  // 9. TACTICAL GRAPPLE ANCHOR POSTS (Vertical Cliff Vaults & Pendulum Swings!)
  // =========================================================================
  const postGeo = new THREE.CylinderGeometry(0.14, 0.17, 1.25, 7);
  postGeo.translate(0, 0.625, 0);
  const ringGeo = new THREE.TorusGeometry(0.22, 0.048, 6, 14);
  disposables.push(postGeo, ringGeo);

  const addHookAnchor = (
    x: number,
    yBase: number,
    z: number,
    landOffsetX = 0,
    landOffsetZ = 0
  ) => {
    const post = new THREE.Mesh(postGeo, pal.darkTimber);
    post.position.set(x, yBase, z);
    registerMesh(post, true, false, true, true);

    const ring = new THREE.Mesh(ringGeo, pal.ironRing);
    ring.position.set(x, yBase + 1.12, z);
    ring.rotation.x = Math.PI * 0.5;
    ring.castShadow = true;
    mapGroup.add(ring);

    anchors.push({
      id: nextAnchorId++,
      position: new THREE.Vector3(x, yBase + 1.12, z),
      landingPos: new THREE.Vector3(x + landOffsetX, yBase, z + landOffsetZ),
      radius: 0.42,
      ringMesh: ring,
    });
  };

  // Bridge Mid-Span & Rim Anchors (zip straight UP onto the Viaduct Bridge from Canyon or swing beneath!)
  addHookAnchor(0.0, 3.42, -6.0, 0, -1.2);
  addHookAnchor(0.0, 3.42, -9.0, 0, 1.2);
  // West Highland Rim & Summit Edge (vertical cliff vaults + pendulum arena orbits)
  addHookAnchor(-8.1, 3.4, -4.2, -1.1, 0);
  addHookAnchor(-8.1, 3.4, -10.4, -1.1, 0);
  addHookAnchor(-16.1, 5.6, 1.2, -1.0, 0.9);
  // East Highland Rim & Overlook Spur
  addHookAnchor(8.2, 3.4, -5.2, 1.1, -0.6);
  addHookAnchor(8.2, 3.4, -11.5, 1.1, 0);
  addHookAnchor(10.4, 4.3, -16.0, 1.0, -0.6);
  // Central Meadow & Coastal Bluff swing anchors (awesome for lasso/pendulum combat!)
  addHookAnchor(6.6, 0.6, 5.8, -0.9, 0);
  addHookAnchor(-6.8, 0.6, -1.8, 0.9, 0.6);
  addHookAnchor(-4.2, 1.9, 14.0, -1.0, 0.8);
  addHookAnchor(2.1, 0.08, 23.6, 0, -1.4);

  return {
    anchors,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

function createSubtlePrototypeGridTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(20, 22, 20, 0.13)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);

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

  pushQuad(x1, yb, z0, x0, yb, z0, x0, y00, z0, x1, y10, z0);
  pushQuad(x0, yb, z1, x1, yb, z1, x1, y11, z1, x0, y01, z1);
  pushQuad(x0, yb, z0, x0, yb, z1, x0, y01, z1, x0, y00, z0);
  pushQuad(x1, yb, z1, x1, yb, z0, x1, y10, z0, x1, y11, z1);

  const sideGeo = new THREE.BufferGeometry();
  sideGeo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array(sideVerts), 3)
  );
  sideGeo.computeVertexNormals();

  return { topGeo, sideGeo };
}
