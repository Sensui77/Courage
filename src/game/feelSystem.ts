import * as THREE from 'three';
import { CollisionWorld } from './collisionWorld';

interface SlashArcEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  spinSpeed: number;
  startScale: number;
}

interface ShockRingEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  startRadius: number;
  endRadius: number;
}

interface ImpactBurstEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
}

interface KineticStreakEffect {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
}

interface DebrisParticle {
  mesh: THREE.Mesh;
  mat: THREE.MeshLambertMaterial;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  age: number;
  life: number;
  gravity: number;
  baseScale: number;
}

interface GhostEcho {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  life: number;
}

export class GameFeelSystem {
  private readonly scene: THREE.Scene;
  private hitstopTimer = 0;
  private slowMoTimer = 0;
  private slowMoDuration = 0.001;
  private slowMoMinScale = 1.0;

  private readonly slashArcs: SlashArcEffect[] = [];
  private readonly shockRings: ShockRingEffect[] = [];
  private readonly impactBursts: ImpactBurstEffect[] = [];
  private readonly streaks: KineticStreakEffect[] = [];
  private readonly particles: DebrisParticle[] = [];
  private readonly ghosts: GhostEcho[] = [];

  private readonly sharedRingGeo: THREE.RingGeometry;
  private readonly sharedImpactGeo: THREE.BufferGeometry;
  private readonly sharedChipGeo: THREE.DodecahedronGeometry;
  private readonly sharedGhostGeo: THREE.PlaneGeometry;
  private readonly sharedStreakGeo: THREE.CylinderGeometry;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.sharedRingGeo = new THREE.RingGeometry(0.76, 1.0, 28);
    this.sharedRingGeo.rotateX(-Math.PI / 2);

    this.sharedImpactGeo = createSpikyImpactStarGeometry();
    this.sharedChipGeo = new THREE.DodecahedronGeometry(0.11, 0);

    this.sharedGhostGeo = new THREE.PlaneGeometry(1.55, 1.92);
    this.sharedGhostGeo.translate(0, 0.96, 0);

    this.sharedStreakGeo = new THREE.CylinderGeometry(0.025, 0.09, 1.0, 5);
    this.sharedStreakGeo.rotateX(Math.PI / 2);
    this.sharedStreakGeo.translate(0, 0, 0.5);
  }

  public triggerHitstop(seconds: number): void {
    this.hitstopTimer = Math.max(this.hitstopTimer, seconds);
  }

  public triggerSlowMo(duration: number, minScale = 0.32): void {
    this.slowMoDuration = Math.max(0.01, duration);
    this.slowMoTimer = duration;
    this.slowMoMinScale = minScale;
  }

  public get inHitstop(): boolean {
    return this.hitstopTimer > 0;
  }

  public stepTime(rawDt: number): { simDt: number; inHitstop: boolean; timeScale: number } {
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - rawDt);
      return { simDt: 0, inHitstop: true, timeScale: 0 };
    }

    let timeScale = 1.0;
    if (this.slowMoTimer > 0) {
      this.slowMoTimer = Math.max(0, this.slowMoTimer - rawDt);
      const t = 1 - this.slowMoTimer / this.slowMoDuration;
      timeScale = THREE.MathUtils.lerp(this.slowMoMinScale, 1.0, t * t);
    }

    return { simDt: rawDt * timeScale, inHitstop: false, timeScale };
  }

  public spawnSlashArc(opts: {
    origin: THREE.Vector3;
    dirX: number;
    dirZ: number;
    radius: number;
    arcAngle: number;
    swingDir: 1 | -1;
    tiltX?: number;
    tiltZ?: number;
    color?: number;
    duration?: number;
  }): void {
    const geo = createTaperedArcGeometry(
      opts.radius,
      opts.arcAngle,
      opts.swingDir,
      opts.color ?? 0xefe6d2
    );
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(opts.origin);
    const yaw = Math.atan2(opts.dirX, opts.dirZ);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = yaw;
    mesh.rotation.x = opts.tiltX ?? 0;
    mesh.rotation.z = opts.tiltZ ?? 0;
    this.scene.add(mesh);

    this.slashArcs.push({
      mesh,
      mat,
      age: 0,
      duration: opts.duration ?? 0.135,
      spinSpeed: opts.swingDir * 4.4,
      startScale: 0.94,
    });
  }

  /**
   * Spawns a razor-sharp 3D motion smear streak between two world points.
   */
  public spawnStreak(
    from: THREE.Vector3,
    to: THREE.Vector3,
    color = 0xfaf2dc,
    thickness = 1.0,
    duration = 0.14
  ): void {
    const len = from.distanceTo(to);
    if (len < 0.08) return;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedStreakGeo, mat);
    mesh.position.copy(from);
    mesh.lookAt(to);
    mesh.scale.set(thickness, thickness, len);
    this.scene.add(mesh);

    this.streaks.push({ mesh, mat, age: 0, duration });
  }

  public spawnImpactFlash(
    pos: THREE.Vector3,
    cameraHeading: number,
    scale = 1.0,
    color = 0xfaf4e4,
    duration = 0.075
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.96,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(this.sharedImpactGeo, mat);
    mesh.position.copy(pos);
    mesh.rotation.y = cameraHeading;
    mesh.rotation.z = Math.random() * Math.PI * 2;
    mesh.scale.setScalar(scale);
    mesh.renderOrder = 10;
    this.scene.add(mesh);

    this.impactBursts.push({
      mesh,
      mat,
      age: 0,
      duration,
    });
  }

  public spawnShockRing(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    startRadius: number,
    endRadius: number,
    color = 0xe8dfc9,
    duration = 0.24
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedRingGeo, mat);
    mesh.position.copy(pos).addScaledVector(normal, 0.04);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal.clone().normalize());
    mesh.scale.setScalar(startRadius);
    this.scene.add(mesh);

    this.shockRings.push({
      mesh,
      mat,
      age: 0,
      duration,
      startRadius,
      endRadius,
    });
  }

  public spawnParticles(opts: {
    pos: THREE.Vector3;
    count: number;
    color: number;
    speedMin: number;
    speedMax: number;
    upMin?: number;
    upMax?: number;
    dirBias?: THREE.Vector3;
    spread?: number;
    scale?: number;
    gravity?: number;
    life?: number;
  }): void {
    const upMin = opts.upMin ?? 1.8;
    const upMax = opts.upMax ?? 5.6;
    const spread = opts.spread ?? 1.0;
    const baseScale = opts.scale ?? 1.0;
    const gravity = opts.gravity ?? -20.0;
    const baseLife = opts.life ?? 0.42;

    for (let i = 0; i < opts.count; i++) {
      const mat = new THREE.MeshLambertMaterial({
        color: opts.color,
        flatShading: true,
      });
      const mesh = new THREE.Mesh(this.sharedChipGeo, mat);
      mesh.position.copy(opts.pos);
      const s = baseScale * (0.65 + Math.random() * 0.7);
      mesh.scale.setScalar(s);
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      this.scene.add(mesh);

      const angle = Math.random() * Math.PI * 2;
      const spd = opts.speedMin + Math.random() * (opts.speedMax - opts.speedMin);
      let vx = Math.cos(angle) * spd * spread;
      let vz = Math.sin(angle) * spd * spread;
      let vy = upMin + Math.random() * (upMax - upMin);

      if (opts.dirBias) {
        vx += opts.dirBias.x * spd;
        vy += opts.dirBias.y * spd * 0.5;
        vz += opts.dirBias.z * spd;
      }

      this.particles.push({
        mesh,
        mat,
        vx,
        vy,
        vz,
        rx: (Math.random() - 0.5) * 14,
        ry: (Math.random() - 0.5) * 14,
        age: 0,
        life: baseLife * (0.75 + Math.random() * 0.5),
        gravity,
        baseScale: s,
      });
    }
  }

  public spawnPaperGhost(
    pos: THREE.Vector3,
    cameraHeading: number,
    texture: THREE.Texture,
    flipX: number,
    tint = 0xd8d0be,
    life = 0.16
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      map: texture,
      color: tint,
      transparent: true,
      opacity: 0.46,
      alphaTest: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sharedGhostGeo, mat);
    mesh.position.copy(pos);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.y = cameraHeading;
    mesh.rotation.x = -0.34;
    mesh.scale.set(flipX, 1, 1);
    this.scene.add(mesh);

    this.ghosts.push({ mesh, mat, age: 0, life });
  }

  public update(rawDt: number, simDt: number, world: CollisionWorld): void {
    for (let i = this.impactBursts.length - 1; i >= 0; i--) {
      const b = this.impactBursts[i];
      b.age += rawDt;
      const t = b.age / b.duration;
      if (t >= 1) {
        this.scene.remove(b.mesh);
        b.mat.dispose();
        this.impactBursts.splice(i, 1);
      } else {
        b.mesh.scale.multiplyScalar(1 + rawDt * 4.5);
        b.mat.opacity = 1 - t * t;
      }
    }

    const vfxDt = this.hitstopTimer > 0 ? rawDt * 0.22 : Math.max(simDt, rawDt * 0.5);

    for (let i = this.streaks.length - 1; i >= 0; i--) {
      const st = this.streaks[i];
      st.age += vfxDt;
      const t = st.age / st.duration;
      if (t >= 1) {
        this.scene.remove(st.mesh);
        st.mat.dispose();
        this.streaks.splice(i, 1);
      } else {
        st.mat.opacity = (1 - t) * 0.85;
        st.mesh.scale.x *= 1 - vfxDt * 4.0;
        st.mesh.scale.y *= 1 - vfxDt * 4.0;
      }
    }

    for (let i = this.slashArcs.length - 1; i >= 0; i--) {
      const s = this.slashArcs[i];
      s.age += vfxDt;
      const t = s.age / s.duration;
      if (t >= 1) {
        this.scene.remove(s.mesh);
        s.mesh.geometry.dispose();
        s.mat.dispose();
        this.slashArcs.splice(i, 1);
      } else {
        s.mesh.rotation.y += s.spinSpeed * vfxDt;
        const sc = THREE.MathUtils.lerp(s.startScale, 1.12, 1 - Math.pow(1 - t, 3));
        s.mesh.scale.set(sc, 1, sc);
        s.mat.opacity = (1 - t) * 0.92;
      }
    }

    for (let i = this.shockRings.length - 1; i >= 0; i--) {
      const r = this.shockRings[i];
      r.age += vfxDt;
      const t = r.age / r.duration;
      if (t >= 1) {
        this.scene.remove(r.mesh);
        r.mat.dispose();
        this.shockRings.splice(i, 1);
      } else {
        const ease = 1 - Math.pow(1 - t, 3);
        const rad = THREE.MathUtils.lerp(r.startRadius, r.endRadius, ease);
        r.mesh.scale.setScalar(rad);
        r.mat.opacity = (1 - t) * 0.82;
      }
    }

    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      const g = this.ghosts[i];
      g.age += vfxDt;
      const t = g.age / g.life;
      if (t >= 1) {
        this.scene.remove(g.mesh);
        g.mat.dispose();
        this.ghosts.splice(i, 1);
      } else {
        g.mat.opacity = (1 - t) * 0.44;
      }
    }

    const partDt = this.hitstopTimer > 0 ? rawDt * 0.12 : simDt;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += partDt;
      const t = p.age / p.life;
      if (t >= 1) {
        this.scene.remove(p.mesh);
        p.mat.dispose();
        this.particles.splice(i, 1);
        continue;
      }

      p.vy += p.gravity * partDt;
      p.mesh.position.x += p.vx * partDt;
      p.mesh.position.y += p.vy * partDt;
      p.mesh.position.z += p.vz * partDt;
      p.mesh.rotation.x += p.rx * partDt;
      p.mesh.rotation.y += p.ry * partDt;

      if (p.vy < 0) {
        const fl = world.findSupportingFloor(
          p.mesh.position.x,
          p.mesh.position.z,
          p.mesh.position.y + 0.25,
          0.4
        );
        if (fl && p.mesh.position.y <= fl.y + 0.05) {
          p.mesh.position.y = fl.y + 0.05;
          p.vy = -p.vy * 0.36;
          p.vx *= 0.62;
          p.vz *= 0.62;
        }
      }

      const shrink = t > 0.65 ? 1 - (t - 0.65) / 0.35 : 1;
      p.mesh.scale.setScalar(Math.max(0.001, p.baseScale * shrink));
    }
  }

  public dispose(): void {
    this.slashArcs.forEach((s) => {
      this.scene.remove(s.mesh);
      s.mesh.geometry.dispose();
      s.mat.dispose();
    });
    this.shockRings.forEach((r) => {
      this.scene.remove(r.mesh);
      r.mat.dispose();
    });
    this.impactBursts.forEach((b) => {
      this.scene.remove(b.mesh);
      b.mat.dispose();
    });
    this.streaks.forEach((st) => {
      this.scene.remove(st.mesh);
      st.mat.dispose();
    });
    this.particles.forEach((p) => {
      this.scene.remove(p.mesh);
      p.mat.dispose();
    });
    this.ghosts.forEach((g) => {
      this.scene.remove(g.mesh);
      g.mat.dispose();
    });
    this.sharedRingGeo.dispose();
    this.sharedImpactGeo.dispose();
    this.sharedChipGeo.dispose();
    this.sharedGhostGeo.dispose();
    this.sharedStreakGeo.dispose();
  }
}

function createTaperedArcGeometry(
  outerRadius: number,
  arcSpan: number,
  swingDir: 1 | -1,
  edgeHex = 0xefe6d2
): THREE.BufferGeometry {
  const segs = 20;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const outerCol = new THREE.Color(edgeHex);
  const innerCol = new THREE.Color(0x1f1d1b);

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const progress = swingDir > 0 ? u : 1 - u;
    const thickness = outerRadius * 0.44 * Math.sin(Math.pow(progress, 0.65) * Math.PI);
    const angle = (u - 0.5) * arcSpan;

    const rInner = Math.max(0.15, outerRadius - thickness);
    const rOuter = outerRadius + thickness * 0.16;

    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);

    positions.push(sinA * rInner, 0, cosA * rInner);
    positions.push(sinA * rOuter, 0, cosA * rOuter);

    const leadMix = Math.pow(progress, 0.7);
    const cIn = innerCol.clone().lerp(outerCol, leadMix * 0.35);
    const cOut = innerCol.clone().lerp(outerCol, 0.45 + leadMix * 0.55);
    colors.push(cIn.r, cIn.g, cIn.b);
    colors.push(cOut.r, cOut.g, cOut.b);

    if (i < segs) {
      const base = i * 2;
      indices.push(base, base + 1, base + 3);
      indices.push(base, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createSpikyImpactStarGeometry(): THREE.BufferGeometry {
  const spikes = 7;
  const verts: number[] = [0, 0, 0];
  const indices: number[] = [];

  for (let i = 0; i < spikes * 2; i++) {
    const angle = (i / (spikes * 2)) * Math.PI * 2;
    const isTip = i % 2 === 0;
    const r = isTip ? 0.52 + (i % 4 === 0 ? 0.16 : 0) : 0.13;
    verts.push(Math.cos(angle) * r, Math.sin(angle) * r, 0);
  }

  for (let i = 1; i <= spikes * 2; i++) {
    const next = i === spikes * 2 ? 1 : i + 1;
    indices.push(0, i, next);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  return geo;
}
