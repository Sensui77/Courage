import * as THREE from 'three';

export interface CollisionTriangle {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  nx: number;
  ny: number;
  nz: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  isWalkableSlope: boolean;
}

export interface FloorHit {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}

const WALKABLE_MIN_NY = 0.54; // Up to ~57 deg slopes are walkable

export interface WallResolution {
  x: number;
  z: number;
  hitWall: boolean;
  wallNx: number;
  wallNz: number;
}

export interface LedgeLanding {
  x: number;
  y: number;
  z: number;
}

export class CollisionWorld {
  private cellSize = 2.5;
  private grid = new Map<string, number[]>();
  private triangles: CollisionTriangle[] = [];
  public pickableMeshes: THREE.Object3D[] = [];
  public solidMeshes: THREE.Object3D[] = [];

  private cellKey(ix: number, iz: number): string {
    return `${ix},${iz}`;
  }

  public addMesh(mesh: THREE.Mesh, pickable = true, isWater = false): void {
    mesh.updateWorldMatrix(true, false);
    if (pickable) {
      this.pickableMeshes.push(mesh);
    }
    if (!isWater) {
      this.solidMeshes.push(mesh);
    }

    const geometry = mesh.geometry;
    const posAttr = geometry.attributes.position;
    if (!posAttr) return;

    const indexAttr = geometry.index;
    const matrix = mesh.matrixWorld;

    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const normal = new THREE.Vector3();

    const triCount = indexAttr ? indexAttr.count / 3 : posAttr.count / 3;

    for (let i = 0; i < triCount; i++) {
      const i0 = indexAttr ? indexAttr.getX(i * 3) : i * 3;
      const i1 = indexAttr ? indexAttr.getX(i * 3 + 1) : i * 3 + 1;
      const i2 = indexAttr ? indexAttr.getX(i * 3 + 2) : i * 3 + 2;

      vA.fromBufferAttribute(posAttr, i0).applyMatrix4(matrix);
      vB.fromBufferAttribute(posAttr, i1).applyMatrix4(matrix);
      vC.fromBufferAttribute(posAttr, i2).applyMatrix4(matrix);

      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      normal.crossVectors(e1, e2);
      const len = normal.length();
      if (len < 1e-6) continue;
      normal.divideScalar(len);

      const minX = Math.min(vA.x, vB.x, vC.x);
      const maxX = Math.max(vA.x, vB.x, vC.x);
      const minY = Math.min(vA.y, vB.y, vC.y);
      const maxY = Math.max(vA.y, vB.y, vC.y);
      const minZ = Math.min(vA.z, vB.z, vC.z);
      const maxZ = Math.max(vA.z, vB.z, vC.z);

      const triIndex = this.triangles.length;
      this.triangles.push({
        ax: vA.x,
        ay: vA.y,
        az: vA.z,
        bx: vB.x,
        by: vB.y,
        bz: vB.z,
        cx: vC.x,
        cy: vC.y,
        cz: vC.z,
        nx: normal.x,
        ny: normal.y,
        nz: normal.z,
        minX,
        maxX,
        minY,
        maxY,
        minZ,
        maxZ,
        isWalkableSlope: normal.y >= WALKABLE_MIN_NY,
      });

      const gx0 = Math.floor(minX / this.cellSize);
      const gx1 = Math.floor(maxX / this.cellSize);
      const gz0 = Math.floor(minZ / this.cellSize);
      const gz1 = Math.floor(maxZ / this.cellSize);

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = this.cellKey(gx, gz);
          let bucket = this.grid.get(key);
          if (!bucket) {
            bucket = [];
            this.grid.set(key, bucket);
          }
          bucket.push(triIndex);
        }
      }
    }
  }

  private samplePointColumn(x: number, z: number): { floors: FloorHit[]; ceilings: number[] } {
    const gx = Math.floor(x / this.cellSize);
    const gz = Math.floor(z / this.cellSize);
    const bucket = this.grid.get(this.cellKey(gx, gz));
    const floors: FloorHit[] = [];
    const ceilings: number[] = [];

    if (!bucket) return { floors, ceilings };

    for (let i = 0; i < bucket.length; i++) {
      const tri = this.triangles[bucket[i]];
      if (x < tri.minX - 1e-4 || x > tri.maxX + 1e-4 || z < tri.minZ - 1e-4 || z > tri.maxZ + 1e-4) {
        continue;
      }

      const v0x = tri.bx - tri.ax;
      const v0z = tri.bz - tri.az;
      const v1x = tri.cx - tri.ax;
      const v1z = tri.cz - tri.az;
      const v2x = x - tri.ax;
      const v2z = z - tri.az;

      const denom = v0x * v1z - v1x * v0z;
      if (Math.abs(denom) < 1e-6) continue;

      const invDenom = 1 / denom;
      const v = (v2x * v1z - v1x * v2z) * invDenom;
      const w = (v0x * v2z - v2x * v0z) * invDenom;
      const u = 1 - v - w;

      if (u >= -1e-3 && v >= -1e-3 && w >= -1e-3) {
        const hitY = u * tri.ay + v * tri.by + w * tri.cy;
        if (tri.isWalkableSlope) {
          floors.push({ y: hitY, nx: tri.nx, ny: tri.ny, nz: tri.nz });
        } else if (tri.ny < -0.3) {
          ceilings.push(hitY);
        }
      }
    }

    floors.sort((a, b) => b.y - a.y);
    return { floors, ceilings };
  }

  public findSupportingFloor(
    x: number,
    z: number,
    maxAllowedY: number,
    minHeadroom = 1.7
  ): FloorHit | null {
    const offsets = [
      [0, 0],
      [0.16, 0],
      [-0.16, 0],
      [0, 0.16],
      [0, -0.16],
    ];

    let best: FloorHit | null = null;

    for (let o = 0; o < offsets.length; o++) {
      const sx = x + offsets[o][0];
      const sz = z + offsets[o][1];
      const { floors, ceilings } = this.samplePointColumn(sx, sz);

      for (let f = 0; f < floors.length; f++) {
        const candidate = floors[f];
        if (candidate.y > maxAllowedY) continue;

        let blockedByCeiling = false;
        for (let c = 0; c < ceilings.length; c++) {
          const cy = ceilings[c];
          if (cy > candidate.y + 0.25 && cy < candidate.y + minHeadroom) {
            blockedByCeiling = true;
            break;
          }
        }
        if (!blockedByCeiling) {
          for (let f2 = 0; f2 < floors.length; f2++) {
            const upper = floors[f2].y;
            if (upper > candidate.y + 0.55 && upper < candidate.y + minHeadroom) {
              blockedByCeiling = true;
              break;
            }
          }
        }

        if (!blockedByCeiling) {
          if (!best || candidate.y > best.y) {
            best = candidate;
          }
          break;
        }
      }
    }

    return best;
  }

  /**
   * Checks slightly past a steep cliff wall (opposite wallNormal) to find a climbable/grappleable
   * upper terrace or bridge deck so Auto Ledge-Mantle and 3D Grapple-Vaults land smoothly on top!
   */
  public findLedgeTopAbove(
    wallX: number,
    wallZ: number,
    intoWallX: number,
    intoWallZ: number,
    minY: number,
    maxY: number,
    minHeadroom = 1.65
  ): LedgeLanding | null {
    const len = Math.hypot(intoWallX, intoWallZ);
    if (len < 1e-4) return null;
    const dx = intoWallX / len;
    const dz = intoWallZ / len;

    const depths = [0.55, 0.95, 1.35];
    for (const d of depths) {
      const sx = wallX + dx * d;
      const sz = wallZ + dz * d;
      const floor = this.findSupportingFloor(sx, sz, maxY, minHeadroom);
      if (floor && floor.y >= minY && floor.y <= maxY && floor.y >= -0.85) {
        // Verify landing point isn't wedged inside a wall or rock
        const check = this.resolveHorizontalCylinderDetailed(sx, floor.y, sz, 0.34, 0.35, 1.6);
        if (!check.hitWall || Math.hypot(check.x - sx, check.z - sz) < 0.45) {
          return { x: check.x, y: floor.y, z: check.z };
        }
      }
    }
    return null;
  }

  public findCeilingAbove(x: number, z: number, footY: number): number | null {
    const { floors, ceilings } = this.samplePointColumn(x, z);
    let lowestCeiling: number | null = null;

    for (let i = 0; i < ceilings.length; i++) {
      const cy = ceilings[i];
      if (cy > footY + 0.5 && (lowestCeiling === null || cy < lowestCeiling)) {
        lowestCeiling = cy;
      }
    }
    for (let i = 0; i < floors.length; i++) {
      const fy = floors[i].y;
      if (fy > footY + 0.8 && (lowestCeiling === null || fy < lowestCeiling)) {
        lowestCeiling = fy;
      }
    }

    return lowestCeiling;
  }

  public resolveHorizontalCylinder(
    x: number,
    footY: number,
    z: number,
    radius: number,
    stepClearance: number,
    charHeight: number
  ): { x: number; z: number } {
    const res = this.resolveHorizontalCylinderDetailed(
      x,
      footY,
      z,
      radius,
      stepClearance,
      charHeight
    );
    return { x: res.x, z: res.z };
  }

  public resolveHorizontalCylinderDetailed(
    x: number,
    footY: number,
    z: number,
    radius: number,
    stepClearance: number,
    charHeight: number
  ): WallResolution {
    let curX = x;
    let curZ = z;
    let accumNx = 0;
    let accumNz = 0;
    let hitWall = false;

    const minBodyY = footY + stepClearance;
    const maxBodyY = footY + charHeight;
    const sampleHeights = [
      footY + stepClearance + 0.08,
      footY + (stepClearance + charHeight) * 0.5,
      footY + charHeight - 0.1,
    ];

    for (let iter = 0; iter < 2; iter++) {
      const gx0 = Math.floor((curX - radius - 0.1) / this.cellSize);
      const gx1 = Math.floor((curX + radius + 0.1) / this.cellSize);
      const gz0 = Math.floor((curZ - radius - 0.1) / this.cellSize);
      const gz1 = Math.floor((curZ + radius + 0.1) / this.cellSize);

      const visited = new Set<number>();

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const bucket = this.grid.get(this.cellKey(gx, gz));
          if (!bucket) continue;

          for (let i = 0; i < bucket.length; i++) {
            const triIdx = bucket[i];
            if (visited.has(triIdx)) continue;
            visited.add(triIdx);

            const tri = this.triangles[triIdx];
            if (tri.isWalkableSlope) continue;
            if (tri.maxY <= minBodyY || tri.minY >= maxBodyY) continue;
            if (
              curX + radius < tri.minX ||
              curX - radius > tri.maxX ||
              curZ + radius < tri.minZ ||
              curZ - radius > tri.maxZ
            ) {
              continue;
            }

            for (let s = 0; s < sampleHeights.length; s++) {
              const sy = sampleHeights[s];
              if (sy < tri.minY - 0.15 || sy > tri.maxY + 0.15) continue;

              const cp = closestPointOnTriangle(curX, sy, curZ, tri);
              if (Math.abs(cp.y - sy) > 0.28) continue;

              const dx = curX - cp.x;
              const dz = curZ - cp.z;
              const distSq = dx * dx + dz * dz;

              if (distSq < radius * radius) {
                hitWall = true;
                const dist = Math.sqrt(distSq);
                if (dist > 1e-5) {
                  const push = radius - dist;
                  const nx = dx / dist;
                  const nz = dz / dist;
                  curX += nx * push;
                  curZ += nz * push;
                  accumNx += nx * push;
                  accumNz += nz * push;
                } else {
                  const nLen = Math.hypot(tri.nx, tri.nz) || 1;
                  const nx = tri.nx / nLen;
                  const nz = tri.nz / nLen;
                  curX += nx * radius * 0.5;
                  curZ += nz * radius * 0.5;
                  accumNx += nx;
                  accumNz += nz;
                }
              }
            }
          }
        }
      }
    }

    const nMag = Math.hypot(accumNx, accumNz);
    return {
      x: curX,
      z: curZ,
      hitWall,
      wallNx: nMag > 1e-5 ? accumNx / nMag : 0,
      wallNz: nMag > 1e-5 ? accumNz / nMag : 1,
    };
  }

  /**
   * Raycasts against steep solid obstacles (cliffs, boulders, stone piers, posts)
   * along any 3D direction vector for the rope-hook.
   */
  public raycastSolidWall(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): { point: THREE.Vector3; normal: THREE.Vector3; dist: number } | null {
    const ray = new THREE.Raycaster(origin, dir.clone().normalize(), 0.18, maxDist);
    const hits = ray.intersectObjects(this.solidMeshes, false);
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      if (!h.face) continue;
      const worldNormal = h.face.normal
        .clone()
        .transformDirection(h.object.matrixWorld)
        .normalize();
      if (Math.abs(worldNormal.y) < 0.56) {
        return { point: h.point.clone(), normal: worldNormal, dist: h.distance };
      }
    }
    return null;
  }
}

function closestPointOnTriangle(
  px: number,
  py: number,
  pz: number,
  t: CollisionTriangle
): { x: number; y: number; z: number } {
  const abx = t.bx - t.ax;
  const aby = t.by - t.ay;
  const abz = t.bz - t.az;

  const acx = t.cx - t.ax;
  const acy = t.cy - t.ay;
  const acz = t.cz - t.az;

  const apx = px - t.ax;
  const apy = py - t.ay;
  const apz = pz - t.az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return { x: t.ax, y: t.ay, z: t.az };

  const bpx = px - t.bx;
  const bpy = py - t.by;
  const bpz = pz - t.bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return { x: t.bx, y: t.by, z: t.bz };

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return { x: t.ax + v * abx, y: t.ay + v * aby, z: t.az + v * abz };
  }

  const cpx = px - t.cx;
  const cpy = py - t.cy;
  const cpz = pz - t.cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return { x: t.cx, y: t.cy, z: t.cz };

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return { x: t.ax + w * acx, y: t.ay + w * acy, z: t.az + w * acz };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return {
      x: t.bx + w * (t.cx - t.bx),
      y: t.by + w * (t.cy - t.by),
      z: t.bz + w * (t.cz - t.bz),
    };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return {
    x: t.ax + abx * v + acx * w,
    y: t.ay + aby * v + acy * w,
    z: t.az + abz * v + acz * w,
  };
}
