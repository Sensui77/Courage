import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CollisionWorld } from './collisionWorld';
import { GameFeelSystem } from './feelSystem';
import { sfx } from './soundEngine';

export type EnemyKind = 'hound' | 'boar' | 'stalker';
type WearLevel = 'clean' | 'scuffed' | 'tattered';
type EnemyPose = 'idle' | 'move' | 'windup' | 'lunge' | 'stagger';

const GRAVITY = -23.0;
const MIN_SAFE_LAND_Y = -0.88;
const WATER_SURFACE_Y = -1.02;

export interface ActiveEnemyAttack {
  enemy: EnemyEntity;
  x: number;
  y: number;
  z: number;
  radius: number;
  dirX: number;
  dirZ: number;
  damage: number;
  canClash: boolean;
}

export interface StrikeSpec {
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirZ: number;
  reach: number;
  cosHalfArc: number; // e.g. Math.cos(degToRad(75)) for a 150-deg cleave, or -1 for 360 radial
  damage: number;
  knockback: number;
  liftY: number;
  heavyBreakGuard: boolean;
  isTempoBoost: boolean;
  isHomeRun: boolean;
  hitstop: number;
}

interface SpawnZone {
  x: number;
  z: number;
  kinds: EnemyKind[];
  respawnTimer: number;
}

export class EnemyEntity {
  public readonly id: number;
  public readonly kind: EnemyKind;
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3();
  public facingX = 0;
  public facingZ = 1;

  public readonly radius: number;
  public readonly height: number;
  public readonly mass: number;
  public maxHp: number;
  public hp: number;

  public isGrounded = true;
  public dead = false;

  // AI & Combat State
  public state:
    | 'idle'
    | 'stalk'
    | 'windup'
    | 'attack_active'
    | 'recover'
    | 'stagger'
    | 'knockback' = 'idle';
  public stateTimer = 0;
  public attackCooldown = 0.8;
  public strafeSign = 1;
  public strafeSwitchTimer = 2.0;

  // Kinesthetic Game Feel Timers
  public hitFlashTimer = 0;
  public hitVibrateTimer = 0;
  public squash = 0; // + = squashed flat/wide, - = stretched tall/thin
  public knockbackTimer = 0;
  public staggerTimer = 0;
  public airbornePeakY = -999;
  public alreadyBowledIds = new Set<number>();
  public wallSplattedThisFlight = false;
  public attackHitPlayerThisSwing = false;

  private walkPhase = 0;
  private glintPhase = 0;

  // Scene Meshes
  public readonly group = new THREE.Group();
  private readonly pivot = new THREE.Group();
  private readonly spriteMesh: THREE.Mesh;
  private readonly spriteMat: THREE.MeshBasicMaterial;
  private readonly glintMesh: THREE.Mesh;
  private readonly glintMat: THREE.MeshBasicMaterial;
  private readonly dizzyGroup = new THREE.Group();
  private readonly dizzyStars: THREE.Mesh[] = [];
  private readonly shadowMesh: THREE.Mesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;

  private readonly texBank: Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture>;

  constructor(
    id: number,
    kind: EnemyKind,
    scene: THREE.Scene,
    texBank: Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture>,
    starGeo: THREE.BufferGeometry
  ) {
    this.id = id;
    this.kind = kind;
    this.texBank = texBank;

    if (kind === 'hound') {
      this.radius = 0.44;
      this.height = 1.25;
      this.mass = 0.82;
      this.maxHp = 48;
    } else if (kind === 'boar') {
      this.radius = 0.62;
      this.height = 1.55;
      this.mass = 1.48;
      this.maxHp = 82;
    } else {
      this.radius = 0.52;
      this.height = 2.15;
      this.mass = 1.62;
      this.maxHp = 90;
    }
    this.hp = this.maxHp;
    this.strafeSign = Math.random() < 0.5 ? -1 : 1;

    const planeW = kind === 'hound' ? 1.65 : kind === 'boar' ? 2.05 : 1.95;
    const planeH = kind === 'hound' ? 1.45 : kind === 'boar' ? 1.78 : 2.45;
    const planeGeo = new THREE.PlaneGeometry(planeW, planeH);
    planeGeo.translate(0, planeH * 0.5, 0);

    this.spriteMat = new THREE.MeshBasicMaterial({
      map: texBank.clean_idle,
      transparent: true,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
    });

    this.spriteMesh = new THREE.Mesh(planeGeo, this.spriteMat);
    this.spriteMesh.rotation.x = -0.34;
    this.pivot.add(this.spriteMesh);

    // Diegetic attack-telegraph eye/jaw spark (stark crimson-white 4-point star, zero HUD!)
    this.glintMat = new THREE.MeshBasicMaterial({
      color: 0xffede0,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
    });
    this.glintMesh = new THREE.Mesh(starGeo, this.glintMat);
    this.glintMesh.position.set(0, planeH * 0.68, 0.12);
    this.glintMesh.renderOrder = 9;
    this.pivot.add(this.glintMesh);

    // Diegetic dizzy stars when staggered or wall-splatted
    this.dizzyGroup.position.set(0, planeH + 0.16, 0);
    for (let s = 0; s < 3; s++) {
      const sMat = new THREE.MeshBasicMaterial({
        color: s % 2 === 0 ? 0xf5ecd6 : 0xd96b43,
        side: THREE.DoubleSide,
      });
      const star = new THREE.Mesh(starGeo, sMat);
      star.scale.setScalar(0.32);
      this.dizzyGroup.add(star);
      this.dizzyStars.push(star);
    }
    this.dizzyGroup.visible = false;
    this.pivot.add(this.dizzyGroup);

    this.group.add(this.pivot);
    scene.add(this.group);

    const shadowGeo = new THREE.CircleGeometry(this.radius * 1.08, 20);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      color: 0x121413,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(shadowGeo, this.shadowMat);
    scene.add(this.shadowMesh);
  }

  public get isInterruptibleWindup(): boolean {
    return this.state === 'windup';
  }

  public get isStaggered(): boolean {
    return this.state === 'stagger' || this.staggerTimer > 0;
  }

  public placeAt(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 22.0, this.height);
    const y = floor ? floor.y : 0.6;
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.airbornePeakY = y;
  }

  public applyStagger(duration: number, squashAmt = 0.28): void {
    this.state = 'stagger';
    this.staggerTimer = Math.max(this.staggerTimer, duration);
    this.stateTimer = this.staggerTimer;
    this.squash = squashAmt;
  }

  public dispose(scene: THREE.Scene): void {
    scene.remove(this.group);
    scene.remove(this.shadowMesh);
    this.spriteMesh.geometry.dispose();
    this.spriteMat.dispose();
    this.glintMat.dispose();
    this.dizzyStars.forEach((s) => (s.material as THREE.Material).dispose());
    this.shadowMesh.geometry.dispose();
    this.shadowMat.dispose();
  }

  public updateVisuals(rawDt: number, cameraHeading: number, world: CollisionWorld): void {
    this.hitFlashTimer = Math.max(0, this.hitFlashTimer - rawDt);
    this.hitVibrateTimer = Math.max(0, this.hitVibrateTimer - rawDt);
    this.squash = THREE.MathUtils.lerp(this.squash, 0, 1 - Math.exp(-13 * rawDt));
    this.glintPhase += rawDt * 24;

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.isGrounded && horizSpeed > 0.4 && this.state === 'stalk') {
      this.walkPhase += rawDt * horizSpeed * 2.5;
    }

    // Hitstop vibration right at the point of impact!
    let vibX = 0;
    let vibZ = 0;
    if (this.hitVibrateTimer > 0) {
      const mag = 0.11;
      vibX = Math.sin(this.glintPhase * 3.1) * mag;
      vibZ = Math.cos(this.glintPhase * 2.7) * mag;
    } else if (this.state === 'windup') {
      const windShake = 0.045;
      vibX = Math.sin(this.glintPhase * 2.4) * windShake;
      vibZ = Math.cos(this.glintPhase * 2.1) * windShake;
    }

    this.group.position.set(this.position.x + vibX, this.position.y, this.position.z + vibZ);
    this.pivot.rotation.y = cameraHeading;

    // Camera-relative left/right facing flip
    const camRightX = Math.cos(cameraHeading);
    const camRightZ = -Math.sin(cameraHeading);
    const dotRight = this.facingX * camRightX + this.facingZ * camRightZ;
    const flipX = dotRight >= -0.05 ? 1 : -1;

    // Diegetic health state via worn/tattered ink artwork (Zero HUD!)
    const hpRatio = this.hp / this.maxHp;
    const wear: WearLevel = hpRatio > 0.62 ? 'clean' : hpRatio > 0.28 ? 'scuffed' : 'tattered';

    let pose: EnemyPose = 'idle';
    if (this.state === 'windup') pose = 'windup';
    else if (this.state === 'attack_active') pose = 'lunge';
    else if (this.state === 'stagger' || this.state === 'knockback') pose = 'stagger';
    else if (horizSpeed > 0.5 && Math.floor(this.walkPhase) % 2 === 0) pose = 'move';

    const tex = this.texBank[`${wear}_${pose}`];
    if (this.spriteMat.map !== tex) {
      this.spriteMat.map = tex;
      this.spriteMat.needsUpdate = true;
    }

    // Crisp hit flash tint (bright parchment-crimson snap on strike)
    if (this.hitFlashTimer > 0) {
      this.spriteMat.color.setHex(0xffd8c2);
    } else if (hpRatio <= 0.28) {
      // Subtle wounded pulse when 1 hit from defeat
      const p = 0.85 + Math.sin(this.glintPhase * 0.45) * 0.12;
      this.spriteMat.color.setRGB(p, p * 0.88, p * 0.84);
    } else {
      this.spriteMat.color.setHex(0xffffff);
    }

    let bobY = 0;
    let tiltZ = 0;
    let sx = 1 + this.squash * 0.62;
    let sy = Math.max(0.45, 1 - this.squash);

    if (this.state === 'stalk' && this.isGrounded && horizSpeed > 0.4) {
      bobY = Math.abs(Math.sin(this.walkPhase * Math.PI * 0.5)) * 0.1;
      tiltZ = Math.sin(this.walkPhase * Math.PI * 0.5) * 0.08;
    } else if (this.state === 'windup') {
      // Coil back & compress before lunging!
      sx *= 1.16;
      sy *= 0.82;
      tiltZ = -flipX * 0.14;
    } else if (this.state === 'attack_active') {
      sx *= 1.12;
      sy *= 0.92;
      tiltZ = flipX * 0.18;
    } else if (this.state === 'stagger') {
      tiltZ = Math.sin(this.glintPhase * 0.35) * 0.22;
      sy *= 0.9;
    }

    this.spriteMesh.position.y = bobY;
    this.spriteMesh.rotation.z = tiltZ;
    this.spriteMesh.scale.set(flipX * sx, sy, 1);

    // Attack telegraph glint right before lunging (tells player: PARRY, DASH, OR HOOK-SNAG NOW!)
    if (this.state === 'windup') {
      this.glintMat.opacity = 0.72 + Math.sin(this.glintPhase * 1.8) * 0.28;
      const gs = 0.62 + Math.sin(this.glintPhase * 1.4) * 0.22;
      this.glintMesh.scale.setScalar(gs);
      this.glintMesh.rotation.z = this.glintPhase * 0.25;
      this.glintMat.color.setHex(this.stateTimer < 0.16 ? 0xff6a45 : 0xfaf2dc);
    } else {
      this.glintMat.opacity = 0;
    }

    // Dizzy stars orbit when staggered
    if (this.state === 'stagger') {
      this.dizzyGroup.visible = true;
      for (let i = 0; i < this.dizzyStars.length; i++) {
        const a = this.glintPhase * 0.28 + (i * Math.PI * 2) / 3;
        this.dizzyStars[i].position.set(Math.cos(a) * 0.38, Math.sin(a * 2) * 0.05, Math.sin(a) * 0.14);
        this.dizzyStars[i].rotation.z = a;
      }
    } else {
      this.dizzyGroup.visible = false;
    }

    // Ground shadow
    const shadowFloor = world.findSupportingFloor(
      this.position.x,
      this.position.z,
      this.position.y + 0.4,
      this.height
    );
    const syFloor = shadowFloor ? shadowFloor.y : this.position.y;
    const hAbove = Math.max(0, this.position.y - syFloor);
    const shScale = THREE.MathUtils.clamp(1 - hAbove * 0.13, 0.35, 1.0);
    this.shadowMesh.position.set(this.position.x, syFloor + 0.025, this.position.z);
    this.shadowMesh.scale.setScalar(shScale);
    this.shadowMat.opacity = 0.42 * shScale;
  }
}

export interface SparringTotem {
  position: THREE.Vector3;
  radius: number;
  tiltX: number;
  tiltZ: number;
  velX: number;
  velZ: number;
  hitFlash: number;
  pivot: THREE.Group;
  postMat: THREE.MeshLambertMaterial;
  headMat: THREE.MeshLambertMaterial;
}

export interface LooseBoulder {
  id: number;
  position: THREE.Vector3;
  homePos: THREE.Vector3;
  velocity: THREE.Vector3;
  radius: number;
  isGrounded: boolean;
  lethalTimer: number;
  hitIds: Set<number>;
  mesh: THREE.Mesh;
  shadow: THREE.Mesh;
}

export class EnemySystem {
  private readonly scene: THREE.Scene;
  public readonly enemies: EnemyEntity[] = [];
  public readonly totems: SparringTotem[] = [];
  public readonly boulders: LooseBoulder[] = [];

  private nextId = 1;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly textures: Record<EnemyKind, Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture>>;
  private readonly sharedDisposables: Array<{ dispose: () => void }> = [];
  private readonly spawnZones: SpawnZone[] = [];

  constructor(scene: THREE.Scene, world: CollisionWorld) {
    this.scene = scene;
    this.starGeo = createFourPointGlintGeometry();
    this.sharedDisposables.push(this.starGeo);

    this.textures = {
      hound: createEnemyTextureSet('hound'),
      boar: createEnemyTextureSet('boar'),
      stalker: createEnemyTextureSet('stalker'),
    };
    Object.values(this.textures).forEach((bank) =>
      Object.values(bank).forEach((t) => this.sharedDisposables.push(t))
    );

    // 1. Place tactile spring-mounted Sparring Totems (one right in starting meadow!)
    this.createSparringTotem(-3.2, 4.6, world);
    this.createSparringTotem(-14.2, 1.8, world);

    // 2. Place launchable / hook-yankable Loose Crag-Boulders around cliffs, bridges & arenas!
    this.createLooseBoulder(3.4, 2.2, world);
    this.createLooseBoulder(-4.6, -6.2, world);
    this.createLooseBoulder(2.6, -10.8, world);
    this.createLooseBoulder(-13.8, -10.5, world);
    this.createLooseBoulder(11.8, -8.5, world);
    this.createLooseBoulder(2.1, 13.2, world);
    this.createLooseBoulder(-18.5, 2.2, world);

    // 3. Populate natural wilderness packs across all 3D elevation zones of Courage's island!
    this.registerZoneAndSpawn(4.8, 5.8, ['hound', 'hound'], world); // East side of Central Meadow
    this.registerZoneAndSpawn(-0.5, -8.8, ['hound', 'boar', 'hound'], world); // Canyon Floor under Viaduct Bridge
    this.registerZoneAndSpawn(1.2, -18.2, ['boar', 'hound', 'hound'], world); // Northern Canyon Basin
    this.registerZoneAndSpawn(-14.2, -11.2, ['stalker', 'hound'], world); // West Highland Plateau (Bridge West)
    this.registerZoneAndSpawn(0.2, -7.5, ['boar'], world); // Right on the High Viaduct Bridge!
    this.registerZoneAndSpawn(13.2, -9.2, ['stalker', 'boar'], world); // East Highland Plateau
    this.registerZoneAndSpawn(2.2, 11.4, ['hound', 'hound'], world); // Southern Coastal Bluffs near Pier
    this.registerZoneAndSpawn(-18.8, 4.6, ['stalker', 'hound', 'boar'], world); // High Lookout Summit!
  }

  private registerZoneAndSpawn(
    x: number,
    z: number,
    kinds: EnemyKind[],
    world: CollisionWorld
  ): void {
    this.spawnZones.push({ x, z, kinds, respawnTimer: 0 });
    this.spawnPackAt(x, z, kinds, world, false);
  }

  private spawnPackAt(
    cx: number,
    cz: number,
    kinds: EnemyKind[],
    world: CollisionWorld,
    withSmoke: boolean,
    feel?: GameFeelSystem
  ): void {
    for (let i = 0; i < kinds.length; i++) {
      const angle = (i / Math.max(1, kinds.length)) * Math.PI * 2 + 0.4;
      const dist = kinds.length === 1 ? 0 : 1.35;
      const sx = cx + Math.cos(angle) * dist;
      const sz = cz + Math.sin(angle) * dist;

      const enemy = new EnemyEntity(
        this.nextId++,
        kinds[i],
        this.scene,
        this.textures[kinds[i]],
        this.starGeo
      );
      enemy.placeAt(sx, sz, world);
      enemy.squash = -0.25;
      this.enemies.push(enemy);

      if (withSmoke && feel) {
        feel.spawnParticles({
          pos: enemy.position.clone().add(new THREE.Vector3(0, 0.3, 0)),
          count: 8,
          color: 0x222422,
          speedMin: 1.5,
          speedMax: 3.8,
          scale: 0.9,
        });
      }
    }
  }

  private createSparringTotem(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 20.0, 2.0);
    const y = floor ? floor.y : 0.6;

    const root = new THREE.Group();
    root.position.set(x, y, z);

    // Base stone ring anchored in ground
    const baseGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.16, 10);
    const baseMat = new THREE.MeshLambertMaterial({ color: 0x565752, flatShading: true });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = 0.08;
    baseMesh.receiveShadow = true;
    root.add(baseMesh);
    this.sharedDisposables.push(baseGeo, baseMat);

    // Spring-pivoted timber post + burlap/straw effigy sack + crossbar arms
    const pivot = new THREE.Group();
    root.add(pivot);

    const postGeo = new THREE.CylinderGeometry(0.1, 0.12, 1.55, 7);
    postGeo.translate(0, 0.77, 0);
    const postMat = new THREE.MeshLambertMaterial({ color: 0x6b4e35, flatShading: true });
    const postMesh = new THREE.Mesh(postGeo, postMat);
    postMesh.castShadow = true;
    pivot.add(postMesh);

    const armGeo = new THREE.BoxGeometry(1.15, 0.13, 0.13);
    const armMesh = new THREE.Mesh(armGeo, postMat);
    armMesh.position.y = 1.18;
    armMesh.castShadow = true;
    pivot.add(armMesh);

    const sackGeo = new THREE.DodecahedronGeometry(0.38, 0);
    const headMat = new THREE.MeshLambertMaterial({ color: 0xcbb793, flatShading: true });
    const sackMesh = new THREE.Mesh(sackGeo, headMat);
    sackMesh.position.y = 1.28;
    sackMesh.scale.set(0.95, 1.25, 0.9);
    sackMesh.castShadow = true;
    pivot.add(sackMesh);

    // Red cloth band around dummy chest (echoing survivor's scarf!)
    const bandGeo = new THREE.CylinderGeometry(0.35, 0.36, 0.16, 8);
    const bandMat = new THREE.MeshLambertMaterial({ color: 0x8f4c3a, flatShading: true });
    const bandMesh = new THREE.Mesh(bandGeo, bandMat);
    bandMesh.position.y = 1.12;
    pivot.add(bandMesh);

    this.sharedDisposables.push(postGeo, postMat, armGeo, sackGeo, headMat, bandGeo, bandMat);
    this.scene.add(root);

    this.totems.push({
      position: new THREE.Vector3(x, y, z),
      radius: 0.52,
      tiltX: 0,
      tiltZ: 0,
      velX: 0,
      velZ: 0,
      hitFlash: 0,
      pivot,
      postMat,
      headMat,
    });
  }

  private createLooseBoulder(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 20.0, 1.5);
    const y = floor ? floor.y : 0.6;

    const geo = new THREE.DodecahedronGeometry(0.48, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0x7d7362, flatShading: true });
    const edges = new THREE.EdgesGeometry(geo, 20);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x1e201e,
      transparent: true,
      opacity: 0.42,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.add(new THREE.LineSegments(edges, lineMat));
    mesh.position.set(x, y + 0.42, z);
    this.scene.add(mesh);

    const shGeo = new THREE.CircleGeometry(0.46, 16);
    shGeo.rotateX(-Math.PI / 2);
    const shMat = new THREE.MeshBasicMaterial({
      color: 0x141615,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(shGeo, shMat);
    shadow.position.set(x, y + 0.025, z);
    this.scene.add(shadow);

    this.sharedDisposables.push(geo, mat, edges, lineMat, shGeo, shMat);

    this.boulders.push({
      id: this.nextId++,
      position: new THREE.Vector3(x, y, z),
      homePos: new THREE.Vector3(x, y, z),
      velocity: new THREE.Vector3(),
      radius: 0.5,
      isGrounded: true,
      lethalTimer: 0,
      hitIds: new Set(),
      mesh,
      shadow,
    });
  }

  /**
   * Resolves a player melee cleave, charged home-run smash, or aerial plunge against
   * all monsters, sparring totems, and launchable loose boulders!
   */
  public applyPlayerStrike(
    strike: StrikeSpec,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): { hitCount: number; clashedAttack: boolean } {
    let hitCount = 0;
    let clashedAttack = false;
    let maxHitstop = 0;

    // 1. Check Spring-Mounted Sparring Totems
    for (const t of this.totems) {
      const dx = t.position.x - strike.originX;
      const dz = t.position.z - strike.originZ;
      const dy = Math.abs(t.position.y - strike.originY);
      const dist = Math.hypot(dx, dz);
      if (dist > strike.reach + t.radius || dy > 2.1) continue;

      if (dist > 0.05 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc) continue;
      }

      const pushForce = strike.isHomeRun ? 24 : 13;
      t.velX += strike.dirX * pushForce;
      t.velZ += strike.dirZ * pushForce;
      t.hitFlash = 0.09;
      hitCount++;
      maxHitstop = Math.max(maxHitstop, strike.hitstop * 0.85);

      const contactPos = t.position.clone().add(new THREE.Vector3(0, 1.15, 0));
      feel.spawnImpactFlash(
        contactPos,
        cameraRig.heading,
        strike.isHomeRun ? 1.35 : 0.92,
        strike.isTempoBoost || strike.isHomeRun ? 0xffe4c4 : 0xfaf4e4
      );
      feel.spawnParticles({
        pos: contactPos,
        count: strike.isHomeRun ? 12 : 6,
        color: 0xcbb793,
        speedMin: 2.5,
        speedMax: 7.5,
        dirBias: new THREE.Vector3(strike.dirX, 0.3, strike.dirZ),
        scale: 0.8,
      });
      sfx.playHitImpact(strike.isHomeRun ? 1.45 : 0.95, strike.isTempoBoost);
    }

    // 2. Check Loose Crag-Boulders (Whack them into bowling cannonballs!)
    for (const b of this.boulders) {
      const dx = b.position.x - strike.originX;
      const dz = b.position.z - strike.originZ;
      const dy = Math.abs(b.position.y - strike.originY);
      const dist = Math.hypot(dx, dz);
      if (dist > strike.reach + b.radius || dy > 2.0) continue;

      if (dist > 0.05 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc) continue;
      }

      // Aim boulder along player's strike direction!
      const launchSpd = strike.isHomeRun ? 21.5 : strike.heavyBreakGuard ? 16.5 : 11.5;
      b.velocity.set(strike.dirX * launchSpd, strike.isHomeRun ? 3.6 : 1.8, strike.dirZ * launchSpd);
      b.isGrounded = false;
      b.lethalTimer = 1.15;
      b.hitIds.clear();
      hitCount++;
      maxHitstop = Math.max(maxHitstop, strike.isHomeRun ? 0.08 : 0.045);

      const hitPos = b.position.clone().add(new THREE.Vector3(0, 0.5, 0));
      feel.spawnImpactFlash(hitPos, cameraRig.heading, 1.1, 0xfaf2dc);
      feel.spawnParticles({
        pos: hitPos,
        count: 8,
        color: 0x7d7362,
        speedMin: 2.0,
        speedMax: 6.5,
        dirBias: new THREE.Vector3(strike.dirX, 0.2, strike.dirZ),
        scale: 0.85,
      });
      if (strike.isHomeRun) {
        sfx.playHomeRunLaunch();
      } else {
        sfx.playWallSplat();
      }
    }

    // 3. Check Live Monsters
    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.position.x - strike.originX;
      const dz = e.position.z - strike.originZ;
      const dy = Math.abs(e.position.y - strike.originY);
      const dist = Math.hypot(dx, dz);

      if (dist > strike.reach + e.radius || dy > 2.35) continue;

      if (dist > 0.12 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc) continue;
      }

      // Check COURAGE CLASH: striking right into an enemy's imminent windup (<0.18s) or active lunge!
      if (
        (e.state === 'attack_active' || (e.state === 'windup' && e.stateTimer < 0.22)) &&
        !e.isStaggered
      ) {
        clashedAttack = true;
      }

      // Check Boar frontal horn-guard against light uncharged front pokes
      const hitDirX = dist > 0.05 ? dx / dist : strike.dirX;
      const hitDirZ = dist > 0.05 ? dz / dist : strike.dirZ;
      const hittingFrontOfBoar =
        e.kind === 'boar' &&
        !e.isStaggered &&
        e.state !== 'windup' &&
        !strike.heavyBreakGuard &&
        !clashedAttack &&
        hitDirX * e.facingX + hitDirZ * e.facingZ < -0.35;

      const actualDamage = hittingFrontOfBoar
        ? Math.round(strike.damage * 0.35)
        : e.isStaggered
        ? Math.round(strike.damage * 1.35)
        : strike.damage;

      e.hp -= actualDamage;
      e.hitFlashTimer = 0.11;
      e.hitVibrateTimer = strike.hitstop + 0.02;
      e.squash = strike.isHomeRun ? 0.36 : 0.24;

      const kbMult = (hittingFrontOfBoar ? 0.3 : 1.0) / e.mass;
      const kbSpeed = strike.knockback * kbMult;

      // Blend knockback direction between player's swing vector (70%) and radial push (30%) for crisp bowling aim!
      let kx = strike.dirX * 0.72 + hitDirX * 0.28;
      let kz = strike.dirZ * 0.72 + hitDirZ * 0.28;
      const kLen = Math.hypot(kx, kz) || 1;
      kx /= kLen;
      kz /= kLen;

      e.velocity.x = kx * kbSpeed;
      e.velocity.z = kz * kbSpeed;
      if (strike.liftY > 0 && !hittingFrontOfBoar) {
        e.velocity.y = strike.liftY / Math.sqrt(e.mass);
        e.isGrounded = false;
        e.airbornePeakY = e.position.y;
      }

      if (kbSpeed >= 6.0 && !hittingFrontOfBoar) {
        e.state = 'knockback';
        e.knockbackTimer = strike.isHomeRun ? 0.58 : 0.32;
        e.alreadyBowledIds.clear();
        e.wallSplattedThisFlight = false;
      } else if (!hittingFrontOfBoar && (strike.heavyBreakGuard || clashedAttack)) {
        e.applyStagger(1.35, 0.26);
      } else if (!hittingFrontOfBoar && e.state !== 'windup' && e.state !== 'attack_active') {
        e.state = 'stagger';
        e.staggerTimer = 0.26;
        e.stateTimer = 0.26;
      }

      const contactPos = e.position
        .clone()
        .add(new THREE.Vector3(-kx * 0.2, e.height * 0.52, -kz * 0.2));

      feel.spawnImpactFlash(
        contactPos,
        cameraRig.heading,
        strike.isHomeRun ? 1.55 : strike.isTempoBoost ? 1.2 : 0.95,
        clashedAttack ? 0xfff6d6 : hittingFrontOfBoar ? 0xc8c6be : 0xfaf0dc,
        strike.isHomeRun ? 0.095 : 0.07
      );

      feel.spawnParticles({
        pos: contactPos,
        count: strike.isHomeRun ? 14 : 7,
        color: hittingFrontOfBoar ? 0x8f8c82 : 0x242220,
        speedMin: 2.2,
        speedMax: strike.isHomeRun ? 10.5 : 6.5,
        dirBias: new THREE.Vector3(kx, 0.25, kz),
        scale: strike.isHomeRun ? 1.05 : 0.8,
      });

      if (strike.isHomeRun && !hittingFrontOfBoar) {
        feel.spawnShockRing(
          e.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
          new THREE.Vector3(0, 1, 0),
          0.4,
          2.6,
          0xe8dcc2,
          0.24
        );
        sfx.playHomeRunLaunch();
      } else {
        sfx.playHitImpact(
          strike.isHomeRun ? 1.6 : strike.isTempoBoost ? 1.28 : 1.0,
          strike.isTempoBoost,
          hittingFrontOfBoar
        );
      }

      if (e.hp <= 0 && !strike.isHomeRun) {
        // Let Home-Run kills fly across the map and explode on wall-splat/landing!
        this.defeatEnemy(e, feel, world);
      }

      hitCount++;
      maxHitstop = Math.max(maxHitstop, clashedAttack ? 0.09 : strike.hitstop);
    }

    if (hitCount > 0) {
      feel.triggerHitstop(maxHitstop);
      const kickMag = strike.isHomeRun ? 4.8 : strike.isTempoBoost ? 2.8 : 1.9;
      cameraRig.kickDirectional(
        strike.dirX,
        strike.liftY > 3 ? -0.35 : 0,
        strike.dirZ,
        kickMag,
        strike.isHomeRun ? 0.36 : 0.14
      );
      if (strike.isHomeRun || clashedAttack) {
        cameraRig.punchZoom(-0.34);
      }
      if (clashedAttack) {
        sfx.playCourageParry();
        feel.triggerSlowMo(0.16, 0.34);
      }
    }

    return { hitCount, clashedAttack };
  }

  /**
   * Finds the best enemy, boulder, or sparring totem hit along the Rope-Hook ray!
   */
  public findHookTargetAlongSegment(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dz: number,
    maxDist: number
  ):
    | { kind: 'enemy'; enemy: EnemyEntity; dist: number; point: THREE.Vector3 }
    | { kind: 'boulder'; boulder: LooseBoulder; dist: number; point: THREE.Vector3 }
    | { kind: 'totem'; totem: SparringTotem; dist: number; point: THREE.Vector3 }
    | null {
    let bestDist = maxDist;
    let result:
      | { kind: 'enemy'; enemy: EnemyEntity; dist: number; point: THREE.Vector3 }
      | { kind: 'boulder'; boulder: LooseBoulder; dist: number; point: THREE.Vector3 }
      | { kind: 'totem'; totem: SparringTotem; dist: number; point: THREE.Vector3 }
      | null = null;

    // Generous magnetic corridor (0.85m) so rope-throws feel super snappy without pixel-hunting!
    for (const e of this.enemies) {
      if (e.dead) continue;
      const rx = e.position.x - ox;
      const rz = e.position.z - oz;
      const ry = Math.abs(e.position.y + e.height * 0.45 - oy);
      if (ry > 2.8) continue;

      const along = rx * dx + rz * dz;
      if (along < 0.3 || along > bestDist) continue;
      const perp = Math.abs(rx * -dz + rz * dx);
      if (perp <= e.radius + 0.68) {
        bestDist = along;
        result = {
          kind: 'enemy',
          enemy: e,
          dist: along,
          point: e.position.clone().add(new THREE.Vector3(0, e.height * 0.52, 0)),
        };
      }
    }

    for (const b of this.boulders) {
      const rx = b.position.x - ox;
      const rz = b.position.z - oz;
      const ry = Math.abs(b.position.y + 0.45 - oy);
      if (ry > 2.5) continue;

      const along = rx * dx + rz * dz;
      if (along < 0.3 || along > bestDist) continue;
      const perp = Math.abs(rx * -dz + rz * dx);
      if (perp <= b.radius + 0.55) {
        bestDist = along;
        result = {
          kind: 'boulder',
          boulder: b,
          dist: along,
          point: b.position.clone().add(new THREE.Vector3(0, 0.45, 0)),
        };
      }
    }

    for (const t of this.totems) {
      const rx = t.position.x - ox;
      const rz = t.position.z - oz;
      const ry = Math.abs(t.position.y + 1.0 - oy);
      if (ry > 2.6) continue;

      const along = rx * dx + rz * dz;
      if (along < 0.5 || along > bestDist) continue;
      const perp = Math.abs(rx * -dz + rz * dx);
      if (perp <= t.radius + 0.5) {
        bestDist = along;
        result = {
          kind: 'totem',
          totem: t,
          dist: along,
          point: t.position.clone().add(new THREE.Vector3(0, 1.1, 0)),
        };
      }
    }

    return result;
  }

  /**
   * Executes the physical Rope-Hook Yank on an enemy (or slingshots them toward player's steer input!).
   */
  public yankEnemyWithHook(
    enemy: EnemyEntity,
    playerPos: THREE.Vector3,
    steerXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): { interruptedAttack: boolean } {
    const wasWindup = enemy.state === 'windup' || enemy.state === 'attack_active';
    const toPlayerX = playerPos.x - enemy.position.x;
    const toPlayerZ = playerPos.z - enemy.position.z;
    const dist = Math.hypot(toPlayerX, toPlayerZ) || 1;
    let pullX = toPlayerX / dist;
    let pullZ = toPlayerZ / dist;

    // Creative Slingshot: holding WASD sideways/backward while yanking whips the enemy along that arc!
    const isSlingshot = steerXZ.lengthSq() > 0.1;
    if (isSlingshot) {
      pullX = pullX * 0.48 + steerXZ.x * 0.72;
      pullZ = pullZ * 0.48 + steerXZ.y * 0.72;
      const pLen = Math.hypot(pullX, pullZ) || 1;
      pullX /= pLen;
      pullZ /= pLen;
    }

    // Calibrated ballistic hop: straight pull lands right in front of blade (~1.25m); slingshot whips hard!
    const desiredTravel = Math.max(0.75, dist - 1.25);
    const basePullSpeed = isSlingshot
      ? Math.min(22.0, Math.max(15.5, dist * 2.5))
      : THREE.MathUtils.clamp(desiredTravel / 0.3, 4.5, 22.0);
    const yankSpeed = basePullSpeed / (isSlingshot ? Math.sqrt(enemy.mass) : 1.0);
    enemy.velocity.set(pullX * yankSpeed, 4.25, pullZ * yankSpeed);
    enemy.isGrounded = false;
    enemy.airbornePeakY = enemy.position.y;
    enemy.state = 'knockback';
    enemy.knockbackTimer = 0.42;
    enemy.alreadyBowledIds.clear();
    enemy.wallSplattedThisFlight = false;
    enemy.staggerTimer = wasWindup ? 2.1 : 1.15;
    enemy.squash = -0.26;
    enemy.hitFlashTimer = 0.1;
    enemy.hp -= wasWindup ? 14 : 6;

    if (wasWindup) {
      feel.triggerHitstop(0.085);
      feel.triggerSlowMo(0.15, 0.35);
      feel.spawnImpactFlash(
        enemy.position.clone().add(new THREE.Vector3(0, enemy.height * 0.65, 0)),
        cameraRig.heading,
        1.45,
        0xfff4d2,
        0.09
      );
      sfx.playHookLatch('interrupt');
    } else {
      feel.triggerHitstop(0.042);
      sfx.playHookYank();
    }

    cameraRig.kickDirectional(pullX, 0.1, pullZ, 2.4, 0.12);
    return { interruptedAttack: wasWindup };
  }

  public yankBoulderWithHook(
    boulder: LooseBoulder,
    playerPos: THREE.Vector3,
    steerXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    const dx = playerPos.x - boulder.position.x;
    const dz = playerPos.z - boulder.position.z;
    const dist = Math.hypot(dx, dz) || 1;
    let px = dx / dist;
    let pz = dz / dist;
    if (steerXZ.lengthSq() > 0.1) {
      px = px * 0.6 + steerXZ.x * 0.55;
      pz = pz * 0.6 + steerXZ.y * 0.55;
      const len = Math.hypot(px, pz) || 1;
      px /= len;
      pz /= len;
    }

    boulder.velocity.set(px * 19.5, 3.2, pz * 19.5);
    boulder.isGrounded = false;
    boulder.lethalTimer = 1.1;
    boulder.hitIds.clear();
    sfx.playHookYank();
    feel.triggerHitstop(0.04);
    cameraRig.kickDirectional(px, 0, pz, 2.2, 0.1);
  }

  /**
   * Soft-aim magnetism helper: gently nudges cursor aim within ±18 deg toward a nearby monster/boulder
   * so 3D diorama elevation differences never cause frustrating whiffs!
   */
  public getSoftMagnetizedAim(
    originX: number,
    originY: number,
    originZ: number,
    rawDirX: number,
    rawDirZ: number,
    maxRange: number
  ): { x: number; z: number } {
    let bestScore = 0.93; // cos(~21 deg)
    let outX = rawDirX;
    let outZ = rawDirZ;

    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.position.x - originX;
      const dz = e.position.z - originZ;
      const dy = Math.abs(e.position.y - originY);
      const dist = Math.hypot(dx, dz);
      if (dist < 0.25 || dist > maxRange || dy > 2.8) continue;

      const nx = dx / dist;
      const nz = dz / dist;
      const dot = nx * rawDirX + nz * rawDirZ;
      if (dot > bestScore) {
        bestScore = dot;
        // Blend 65% toward enemy center for natural, non-robotic assist
        outX = rawDirX * 0.35 + nx * 0.65;
        outZ = rawDirZ * 0.35 + nz * 0.65;
        const len = Math.hypot(outX, outZ) || 1;
        outX /= len;
        outZ /= len;
      }
    }

    return { x: outX, z: outZ };
  }

  private defeatEnemy(e: EnemyEntity, feel: GameFeelSystem, _world: CollisionWorld): void {
    if (e.dead) return;
    e.dead = true;
    sfx.playEnemyDefeat();

    const center = e.position.clone().add(new THREE.Vector3(0, e.height * 0.45, 0));
    feel.spawnParticles({
      pos: center,
      count: 16,
      color: 0x1d1c1a,
      speedMin: 2.2,
      speedMax: 7.8,
      upMin: 2.5,
      upMax: 6.8,
      scale: 1.05,
      life: 0.55,
    });
    feel.spawnParticles({
      pos: center,
      count: 7,
      color: 0xd9cbb0,
      speedMin: 1.8,
      speedMax: 5.5,
      scale: 0.72,
      life: 0.45,
    });
    feel.spawnShockRing(
      e.position.clone(),
      new THREE.Vector3(0, 1, 0),
      0.3,
      1.65,
      0x262523,
      0.26
    );
    e.dispose(this.scene);
  }

  public update(
    rawDt: number,
    simDt: number,
    playerPos: THREE.Vector3,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): ActiveEnemyAttack[] {
    const activeAttacks: ActiveEnemyAttack[] = [];

    // 1. Update Spring-Mounted Sparring Totems
    for (const t of this.totems) {
      t.hitFlash = Math.max(0, t.hitFlash - rawDt);
      const step = Math.min(rawDt, 0.033);
      t.velX += (-145 * t.tiltX - 8.5 * t.velX) * step;
      t.velZ += (-145 * t.tiltZ - 8.5 * t.velZ) * step;
      t.tiltX = THREE.MathUtils.clamp(t.tiltX + t.velX * step, -0.85, 0.85);
      t.tiltZ = THREE.MathUtils.clamp(t.tiltZ + t.velZ * step, -0.85, 0.85);

      t.pivot.rotation.z = -t.tiltX;
      t.pivot.rotation.x = t.tiltZ;
      t.headMat.color.setHex(t.hitFlash > 0 ? 0xfaf0dc : 0xcbb793);
    }

    // 2. Update Loose Crag-Boulders (Cannonball physics + Wall Ricochet + Monster Bowling!)
    if (simDt > 0) {
      for (const b of this.boulders) {
        if (b.lethalTimer > 0) {
          b.lethalTimer = Math.max(0, b.lethalTimer - simDt);
        }

        const hSpeed = Math.hypot(b.velocity.x, b.velocity.z);
        if (hSpeed > 0.05 || !b.isGrounded) {
          const candX = b.position.x + b.velocity.x * simDt;
          const candZ = b.position.z + b.velocity.z * simDt;
          const res = world.resolveHorizontalCylinderDetailed(
            candX,
            b.position.y,
            candZ,
            b.radius,
            0.35,
            1.1
          );
          b.position.x = res.x;
          b.position.z = res.z;

          if (res.hitWall && hSpeed > 4.5) {
            // Ricochet off 3D cliff walls!
            const dot = b.velocity.x * res.wallNx + b.velocity.z * res.wallNz;
            if (dot < 0) {
              b.velocity.x = (b.velocity.x - 2 * dot * res.wallNx) * 0.68;
              b.velocity.z = (b.velocity.z - 2 * dot * res.wallNz) * 0.68;
              sfx.playWallSplat();
              feel.spawnParticles({
                pos: b.position.clone().add(new THREE.Vector3(0, 0.45, 0)),
                count: 6,
                color: 0x7d7362,
                speedMin: 2,
                speedMax: 5,
                scale: 0.7,
              });
            }
          }

          if (!b.isGrounded) {
            b.velocity.y += GRAVITY * simDt;
            b.position.y += b.velocity.y * simDt;
          }

          const floor = world.findSupportingFloor(b.position.x, b.position.z, b.position.y + 0.48, 1.1);
          if (floor && floor.y >= MIN_SAFE_LAND_Y) {
            if (b.position.y <= floor.y + 0.06 && b.velocity.y <= 0) {
              b.position.y = floor.y;
              b.velocity.y = 0;
              b.isGrounded = true;
            } else if (b.isGrounded && b.position.y - floor.y <= 0.85) {
              b.position.y = floor.y;
            } else {
              b.isGrounded = false;
            }
          } else {
            b.isGrounded = false;
          }

          const drag = b.isGrounded ? 4.8 : 0.8;
          const damp = Math.exp(-drag * simDt);
          b.velocity.x *= damp;
          b.velocity.z *= damp;

          // Spin rolling boulder visually!
          b.mesh.rotation.z -= b.velocity.x * simDt * 1.8;
          b.mesh.rotation.x += b.velocity.z * simDt * 1.8;

          // Check Monster Bowling while boulder is moving fast!
          if (b.lethalTimer > 0 && hSpeed > 5.0) {
            for (const e of this.enemies) {
              if (e.dead || b.hitIds.has(e.id)) continue;
              const dx = e.position.x - b.position.x;
              const dz = e.position.z - b.position.z;
              const dy = Math.abs(e.position.y - b.position.y);
              const dist = Math.hypot(dx, dz);
              if (dist < b.radius + e.radius + 0.18 && dy < 1.6) {
                b.hitIds.add(e.id);
                const dirX = b.velocity.x / hSpeed;
                const dirZ = b.velocity.z / hSpeed;
                e.hp -= 38;
                e.hitFlashTimer = 0.12;
                e.squash = 0.34;
                e.velocity.set(dirX * 15.5, 4.8, dirZ * 15.5);
                e.isGrounded = false;
                e.state = 'knockback';
                e.knockbackTimer = 0.48;
                e.staggerTimer = 1.8;

                sfx.playBowlingClash();
                feel.triggerHitstop(0.06);
                feel.spawnImpactFlash(
                  e.position.clone().add(new THREE.Vector3(0, 0.8, 0)),
                  cameraRig.heading,
                  1.35,
                  0xfff0d4
                );
                cameraRig.kickDirectional(dirX, 0, dirZ, 3.2, 0.2);

                if (e.hp <= 0) {
                  this.defeatEnemy(e, feel, world);
                }
              }
            }
          }

          // Respawn boulder smoothly at home spot if launched into the ocean!
          if (b.position.y <= WATER_SURFACE_Y) {
            sfx.playWaterSplash();
            feel.spawnShockRing(
              new THREE.Vector3(b.position.x, WATER_SURFACE_Y + 0.04, b.position.z),
              new THREE.Vector3(0, 1, 0),
              0.35,
              2.2,
              0xdce6e8,
              0.38
            );
            b.position.copy(b.homePos);
            b.velocity.set(0, 0, 0);
            b.isGrounded = true;
            b.lethalTimer = 0;
          }
        }

        b.mesh.position.set(b.position.x, b.position.y + 0.42, b.position.z);
        const bFloor = world.findSupportingFloor(b.position.x, b.position.z, b.position.y + 0.4, 1.1);
        const sy = bFloor ? bFloor.y : b.position.y;
        b.shadow.position.set(b.position.x, sy + 0.025, b.position.z);
      }
    }

    // 3. Count how many enemies are currently winding up / attacking so packs coordinate organically
    let activeAttackers = 0;
    for (const e of this.enemies) {
      if (!e.dead && (e.state === 'windup' || e.state === 'attack_active')) {
        activeAttackers++;
      }
    }

    // 4. Update Live Monsters
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.dead) {
        this.enemies.splice(i, 1);
        continue;
      }

      if (simDt > 0) {
        activeAttackers = this.stepEnemySimulation(
          e,
          simDt,
          playerPos,
          activeAttackers,
          activeAttacks,
          cameraRig,
          feel,
          world
        );
      }

      if (!e.dead) {
        e.updateVisuals(rawDt, cameraRig.heading, world);
      } else {
        this.enemies.splice(i, 1);
      }
    }

    // 5. Gentle enemy separation so packs never overlap into a single flat sprite
    if (simDt > 0) {
      for (let i = 0; i < this.enemies.length; i++) {
        const a = this.enemies[i];
        if (a.state === 'knockback') continue;
        for (let j = i + 1; j < this.enemies.length; j++) {
          const b = this.enemies[j];
          if (b.state === 'knockback') continue;
          const dx = b.position.x - a.position.x;
          const dz = b.position.z - a.position.z;
          const dy = Math.abs(b.position.y - a.position.y);
          if (dy > 1.5) continue;
          const minDist = a.radius + b.radius + 0.14;
          const dist = Math.hypot(dx, dz);
          if (dist > 1e-4 && dist < minDist) {
            const push = (minDist - dist) * 0.5;
            const nx = dx / dist;
            const nz = dz / dist;
            a.position.x -= nx * push;
            a.position.z -= nz * push;
            b.position.x += nx * push;
            b.position.z += nz * push;
          }
        }
      }

      // 6. Respawn cleared zones gently when player moves away so combat playground stays alive forever
      for (const z of this.spawnZones) {
        const hasNearbyAlive = this.enemies.some(
          (e) => Math.hypot(e.position.x - z.x, e.position.z - z.z) < 11.5
        );
        if (!hasNearbyAlive) {
          const playerDist = Math.hypot(playerPos.x - z.x, playerPos.z - z.z);
          if (playerDist > 12.5) {
            z.respawnTimer += simDt;
            if (z.respawnTimer >= 11.0) {
              z.respawnTimer = 0;
              this.spawnPackAt(z.x, z.z, z.kinds, world, true, feel);
            }
          }
        } else {
          z.respawnTimer = 0;
        }
      }
    }

    return activeAttacks;
  }

  private stepEnemySimulation(
    e: EnemyEntity,
    dt: number,
    playerPos: THREE.Vector3,
    activeAttackers: number,
    activeAttacks: ActiveEnemyAttack[],
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): number {
    e.attackCooldown = Math.max(0, e.attackCooldown - dt);
    e.strafeSwitchTimer -= dt;
    if (e.strafeSwitchTimer <= 0) {
      e.strafeSwitchTimer = 1.6 + Math.random() * 1.8;
      e.strafeSign = -e.strafeSign;
    }

    const toPlayerX = playerPos.x - e.position.x;
    const toPlayerZ = playerPos.z - e.position.z;
    const toPlayerY = playerPos.y - e.position.y;
    const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);
    const dirToPlayerX = distToPlayer > 0.01 ? toPlayerX / distToPlayer : 0;
    const dirToPlayerZ = distToPlayer > 0.01 ? toPlayerZ / distToPlayer : 1;

    // =====================================================================
    // STATE MACHINE
    // =====================================================================
    if (e.state === 'knockback') {
      e.knockbackTimer -= dt;
      const damp = Math.exp(-(e.isGrounded ? 6.2 : 1.1) * dt);
      e.velocity.x *= damp;
      e.velocity.z *= damp;

      // Leave dusty skid puffs when sliding fast across ground!
      const hSpd = Math.hypot(e.velocity.x, e.velocity.z);
      if (e.isGrounded && hSpd > 6.5 && Math.random() < dt * 24) {
        feel.spawnParticles({
          pos: e.position.clone().add(new THREE.Vector3(0, 0.08, 0)),
          count: 1,
          color: 0x8c7d65,
          speedMin: 0.6,
          speedMax: 1.8,
          upMin: 0.6,
          upMax: 1.6,
          scale: 0.65,
          life: 0.28,
        });
      }

      // Check MONSTER-ON-MONSTER BOWLING COLLISIONS!
      if (hSpd > 5.8) {
        for (const other of this.enemies) {
          if (other === e || other.dead || e.alreadyBowledIds.has(other.id)) continue;
          const bx = other.position.x - e.position.x;
          const bz = other.position.z - e.position.z;
          const by = Math.abs(other.position.y - e.position.y);
          const bDist = Math.hypot(bx, bz);

          if (bDist < e.radius + other.radius + 0.16 && by < 1.55) {
            e.alreadyBowledIds.add(other.id);
            const nx = bDist > 0.01 ? bx / bDist : e.velocity.x / hSpd;
            const nz = bDist > 0.01 ? bz / bDist : e.velocity.z / hSpd;

            const transferSpd = Math.max(9.5, hSpd * 0.82) / Math.sqrt(other.mass);
            other.velocity.set(nx * transferSpd, 3.8, nz * transferSpd);
            other.isGrounded = false;
            other.airbornePeakY = other.position.y;
            other.state = 'knockback';
            other.knockbackTimer = 0.38;
            other.staggerTimer = 1.45;
            other.hp -= 22;
            other.hitFlashTimer = 0.11;
            other.squash = 0.3;

            e.hp -= 10;
            e.velocity.x *= 0.48;
            e.velocity.z *= 0.48;

            const mid = e.position
              .clone()
              .lerp(other.position, 0.5)
              .add(new THREE.Vector3(0, 0.85, 0));
            feel.triggerHitstop(0.055);
            feel.spawnImpactFlash(mid, cameraRig.heading, 1.25, 0xfff0d0);
            feel.spawnParticles({
              pos: mid,
              count: 8,
              color: 0x242220,
              speedMin: 2.0,
              speedMax: 6.5,
              scale: 0.85,
            });
            sfx.playBowlingClash();
            cameraRig.kickDirectional(nx, 0, nz, 2.6, 0.16);

            if (other.hp <= 0) {
              this.defeatEnemy(other, feel, world);
            }
          }
        }
      }

      if (e.knockbackTimer <= 0 && e.isGrounded) {
        if (e.hp <= 0) {
          this.defeatEnemy(e, feel, world);
          return activeAttackers;
        }
        if (e.staggerTimer > 0) {
          e.state = 'stagger';
          e.stateTimer = e.staggerTimer;
        } else {
          e.state = 'stalk';
        }
      }
    } else if (e.state === 'stagger') {
      e.staggerTimer = Math.max(0, e.staggerTimer - dt);
      e.velocity.x *= Math.exp(-12 * dt);
      e.velocity.z *= Math.exp(-12 * dt);
      if (e.staggerTimer <= 0) {
        e.state = 'stalk';
        e.attackCooldown = 0.55;
      }
    } else if (e.state === 'windup') {
      e.stateTimer -= dt;
      // Track player slightly during early windup, then lock aim so sidesteps feel fair & rewarding!
      if (e.stateTimer > 0.18) {
        e.facingX = THREE.MathUtils.lerp(e.facingX, dirToPlayerX, 1 - Math.exp(-9 * dt));
        e.facingZ = THREE.MathUtils.lerp(e.facingZ, dirToPlayerZ, 1 - Math.exp(-9 * dt));
        const fLen = Math.hypot(e.facingX, e.facingZ) || 1;
        e.facingX /= fLen;
        e.facingZ /= fLen;
      }
      e.velocity.x *= Math.exp(-14 * dt);
      e.velocity.z *= Math.exp(-14 * dt);

      if (e.stateTimer <= 0) {
        e.state = 'attack_active';
        e.attackHitPlayerThisSwing = false;
        if (e.kind === 'hound') {
          e.stateTimer = 0.28;
          e.velocity.set(e.facingX * 14.5, 4.6, e.facingZ * 14.5);
          e.isGrounded = false;
          e.airbornePeakY = e.position.y;
        } else if (e.kind === 'boar') {
          e.stateTimer = 0.62; // Long furious bull-rush — ripe for Matador Wall-Bonk!
          e.velocity.set(e.facingX * 13.8, 0, e.facingZ * 13.8);
        } else {
          e.stateTimer = 0.22; // Heavy overhead beak slam!
          e.velocity.set(e.facingX * 7.8, 0, e.facingZ * 7.8);
        }
      }
    } else if (e.state === 'attack_active') {
      e.stateTimer -= dt;
      if (e.kind === 'boar') {
        // Maintain fierce forward charge speed + kick up dust trail!
        e.velocity.x = e.facingX * 13.8;
        e.velocity.z = e.facingZ * 13.8;
        if (Math.random() < dt * 28) {
          feel.spawnParticles({
            pos: e.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
            count: 1,
            color: 0x82735c,
            speedMin: 1,
            speedMax: 2.5,
            scale: 0.75,
            life: 0.3,
          });
        }
      } else {
        e.velocity.x *= Math.exp(-4.5 * dt);
        e.velocity.z *= Math.exp(-4.5 * dt);
      }

      // Emit active hitbox for player collision / Courage Counter check!
      const reachOffset = e.kind === 'stalker' ? 0.95 : 0.42;
      activeAttacks.push({
        enemy: e,
        x: e.position.x + e.facingX * reachOffset,
        y: e.position.y,
        z: e.position.z + e.facingZ * reachOffset,
        radius: e.kind === 'stalker' ? 0.95 : e.kind === 'boar' ? 0.78 : 0.65,
        dirX: e.facingX,
        dirZ: e.facingZ,
        damage: e.kind === 'stalker' ? 25 : e.kind === 'boar' ? 20 : 14,
        canClash: true,
      });

      if (e.stateTimer <= 0) {
        if (e.kind === 'stalker' && e.isGrounded) {
          // Stalker beak hits the dirt with a crisp ground ring!
          const beakPt = e.position
            .clone()
            .add(new THREE.Vector3(e.facingX * 1.05, 0.05, e.facingZ * 1.05));
          feel.spawnShockRing(beakPt, new THREE.Vector3(0, 1, 0), 0.2, 1.35, 0xd8ceb8, 0.2);
          sfx.playLand(7.0);
        }
        e.state = 'recover';
        e.stateTimer = e.kind === 'boar' ? 0.52 : 0.44;
        e.attackCooldown = e.kind === 'hound' ? 1.15 : 1.55;
      }
    } else if (e.state === 'recover') {
      e.stateTimer -= dt;
      e.velocity.x *= Math.exp(-10 * dt);
      e.velocity.z *= Math.exp(-10 * dt);
      if (e.stateTimer <= 0) {
        e.state = 'stalk';
      }
    } else {
      // IDLE / STALK BEHAVIOR
      const aggroRange = 13.5;
      if (distToPlayer < aggroRange && Math.abs(toPlayerY) < 4.5) {
        e.state = 'stalk';
        e.facingX = dirToPlayerX;
        e.facingZ = dirToPlayerZ;

        const preferredRange = e.kind === 'boar' ? 4.2 : e.kind === 'hound' ? 2.8 : 2.5;
        const triggerRange = e.kind === 'boar' ? 6.2 : e.kind === 'hound' ? 3.8 : 3.2;

        // Circle-strafe dynamically instead of boring straight-line conga lines!
        const perpX = -dirToPlayerZ * e.strafeSign;
        const perpZ = dirToPlayerX * e.strafeSign;
        const radialWeight =
          distToPlayer > preferredRange + 0.6
            ? 1.0
            : distToPlayer < preferredRange - 0.7
            ? -0.45
            : 0.18;
        const strafeWeight = e.kind === 'hound' ? 0.78 : 0.42;

        let moveX = dirToPlayerX * radialWeight + perpX * strafeWeight;
        let moveZ = dirToPlayerZ * radialWeight + perpZ * strafeWeight;
        const mLen = Math.hypot(moveX, moveZ) || 1;
        moveX /= mLen;
        moveZ /= mLen;

        const moveSpd = e.kind === 'hound' ? 5.2 : e.kind === 'boar' ? 4.1 : 3.8;
        const alpha = 1 - Math.exp(-10 * dt);
        e.velocity.x = THREE.MathUtils.lerp(e.velocity.x, moveX * moveSpd, alpha);
        e.velocity.z = THREE.MathUtils.lerp(e.velocity.z, moveZ * moveSpd, alpha);

        // Initiate telegraphed attack!
        if (
          distToPlayer <= triggerRange &&
          Math.abs(toPlayerY) < 1.6 &&
          e.attackCooldown <= 0 &&
          activeAttackers < 2
        ) {
          e.state = 'windup';
          e.stateTimer = e.kind === 'hound' ? 0.38 : e.kind === 'boar' ? 0.54 : 0.52;
          e.facingX = dirToPlayerX;
          e.facingZ = dirToPlayerZ;
          sfx.playEnemyTelegraph(e.kind);
          activeAttackers++;
        }
      } else {
        e.state = 'idle';
        e.velocity.x *= Math.exp(-8 * dt);
        e.velocity.z *= Math.exp(-8 * dt);
      }
    }

    // =====================================================================
    // 3D HORIZONTAL COLLISION, WALL-SPLATS, BOAR BONKS & CLIFF SAFETY
    // =====================================================================
    const dx = e.velocity.x * dt;
    const dz = e.velocity.z * dt;
    const horizSpeed = Math.hypot(e.velocity.x, e.velocity.z);
    const allowCliffLaunch = e.state === 'knockback' || !e.isGrounded;

    if (Math.hypot(dx, dz) > 1e-5) {
      const candX = e.position.x + dx;
      const candZ = e.position.z + dz;
      const stepClearance = e.isGrounded ? 0.52 : 0.25;
      const res = world.resolveHorizontalCylinderDetailed(
        candX,
        e.position.y,
        candZ,
        e.radius,
        stepClearance,
        e.height
      );

      // Check WALL-SPLAT (flying knockback into 3D cliff/boulder/pier) OR BOAR MATADOR BONK!
      if (res.hitWall) {
        const intoWallDot = -(e.velocity.x * res.wallNx + e.velocity.z * res.wallNz);
        if (e.state === 'knockback' && !e.wallSplattedThisFlight && intoWallDot > 5.8) {
          e.wallSplattedThisFlight = true;
          e.hp -= 26;
          e.hitFlashTimer = 0.14;
          e.squash = 0.42;
          e.velocity.x = res.wallNx * 3.2;
          e.velocity.z = res.wallNz * 3.2;
          e.velocity.y = Math.max(e.velocity.y, 2.6);
          e.applyStagger(2.3, 0.42);

          const wallPoint = new THREE.Vector3(
            res.x - res.wallNx * e.radius * 0.85,
            e.position.y + e.height * 0.5,
            res.z - res.wallNz * e.radius * 0.85
          );
          const wallNormal = new THREE.Vector3(res.wallNx, 0, res.wallNz);

          feel.triggerHitstop(0.068);
          feel.spawnShockRing(wallPoint, wallNormal, 0.25, 1.85, 0xe8dfc8, 0.24);
          feel.spawnImpactFlash(wallPoint, cameraRig.heading, 1.35, 0xfff2da);
          feel.spawnParticles({
            pos: wallPoint,
            count: 11,
            color: 0x696760,
            speedMin: 2.0,
            speedMax: 6.8,
            dirBias: wallNormal,
            scale: 0.9,
          });
          sfx.playWallSplat();
          cameraRig.kickDirectional(-res.wallNx, 0, -res.wallNz, 3.6, 0.26);

          if (e.hp <= 0) {
            this.defeatEnemy(e, feel, world);
            return activeAttackers;
          }
        } else if (e.kind === 'boar' && e.state === 'attack_active' && intoWallDot > 6.5) {
          // MATADOR SELF-BONK! Boar charged headfirst into a cliff wall, boulder, or bridge pier!
          e.velocity.set(res.wallNx * 4.2, 3.2, res.wallNz * 4.2);
          e.isGrounded = false;
          e.hp -= 18;
          e.hitFlashTimer = 0.12;
          e.applyStagger(2.6, 0.38);

          const bonkPt = new THREE.Vector3(
            res.x - res.wallNx * e.radius,
            e.position.y + 0.75,
            res.z - res.wallNz * e.radius
          );
          feel.triggerHitstop(0.06);
          feel.spawnShockRing(
            bonkPt,
            new THREE.Vector3(res.wallNx, 0, res.wallNz),
            0.25,
            1.65,
            0xe8dfc8,
            0.24
          );
          feel.spawnParticles({
            pos: bonkPt,
            count: 9,
            color: 0x696760,
            speedMin: 2.0,
            speedMax: 6.0,
            scale: 0.85,
          });
          sfx.playWallSplat();
          cameraRig.kickDirectional(-res.wallNx, 0, -res.wallNz, 3.1, 0.22);
        }
      }

      if (allowCliffLaunch) {
        // Launched enemies CAN fly right off cliffs, stairs, and coastal bluffs!
        e.position.x = res.x;
        e.position.z = res.z;
      } else {
        // Normal walking AI respects cliffs & ocean edges
        const nextFloor = world.findSupportingFloor(res.x, res.z, e.position.y + 0.55, e.height);
        if (
          nextFloor &&
          nextFloor.y >= MIN_SAFE_LAND_Y &&
          e.position.y - nextFloor.y <= 1.25
        ) {
          e.position.x = res.x;
          e.position.z = res.z;
        } else if (horizSpeed > 0.2) {
          // Reverse strafe at cliff edge
          e.strafeSign = -e.strafeSign;
          e.velocity.x *= -0.25;
          e.velocity.z *= -0.25;
        }
      }
    }

    // =====================================================================
    // VERTICAL GRAVITY, HIGH-CLIFF FALL CRATERING & OCEAN SPLASHES
    // =====================================================================
    if (!e.isGrounded) {
      e.velocity.y += GRAVITY * dt;
      e.position.y += e.velocity.y * dt;
      e.airbornePeakY = Math.max(e.airbornePeakY, e.position.y);
    }

    const stepUp = e.isGrounded ? 0.52 : 0.28;
    const floor = world.findSupportingFloor(
      e.position.x,
      e.position.z,
      e.position.y + stepUp,
      e.height
    );

    if (floor) {
      const drop = e.position.y - floor.y;
      if (e.isGrounded) {
        if (drop <= 1.25 && floor.y >= MIN_SAFE_LAND_Y) {
          e.position.y = floor.y;
          e.velocity.y = 0;
          e.airbornePeakY = floor.y;
        } else {
          e.isGrounded = false;
          e.airbornePeakY = e.position.y;
        }
      } else if (e.velocity.y <= 0 && e.position.y <= floor.y + 0.08 && floor.y >= MIN_SAFE_LAND_Y) {
        const fallHeight = e.airbornePeakY - floor.y;
        e.position.y = floor.y;
        e.velocity.y = 0;
        e.isGrounded = true;

        // Knocking a monster off a high cliff/bridge deals visceral fall-slam damage!
        if (fallHeight > 2.35) {
          const fallDmg = Math.round((fallHeight - 1.5) * 12);
          e.hp -= fallDmg;
          e.hitFlashTimer = 0.12;
          e.applyStagger(1.8, 0.36);
          sfx.playLand(11);
          feel.spawnShockRing(
            e.position.clone(),
            new THREE.Vector3(0, 1, 0),
            0.25,
            1.7,
            0xd8ccb4,
            0.24
          );
          feel.spawnParticles({
            pos: e.position.clone().add(new THREE.Vector3(0, 0.15, 0)),
            count: 8,
            color: 0x7c725e,
            speedMin: 1.8,
            speedMax: 5.2,
            scale: 0.85,
          });
          cameraRig.kickDirectional(0, -1, 0, 2.2, 0.12);
        } else {
          e.squash = 0.16;
        }
        e.airbornePeakY = floor.y;

        if (e.hp <= 0) {
          this.defeatEnemy(e, feel, world);
          return activeAttackers;
        }
      }
    } else {
      e.isGrounded = false;
    }

    // Ring-out into the surrounding dark ocean!
    if (e.position.y <= WATER_SURFACE_Y) {
      sfx.playWaterSplash();
      const splashPos = new THREE.Vector3(e.position.x, WATER_SURFACE_Y + 0.04, e.position.z);
      feel.spawnShockRing(splashPos, new THREE.Vector3(0, 1, 0), 0.3, 2.4, 0xe4ecee, 0.38);
      feel.spawnShockRing(splashPos, new THREE.Vector3(0, 1, 0), 0.15, 1.35, 0xffffff, 0.26);
      feel.spawnParticles({
        pos: splashPos,
        count: 14,
        color: 0xdce8eb,
        speedMin: 1.5,
        speedMax: 5.0,
        upMin: 3.5,
        upMax: 7.5,
        scale: 0.85,
      });
      e.dead = true;
      e.dispose(this.scene);
    }

    return activeAttackers;
  }

  public dispose(): void {
    this.enemies.forEach((e) => e.dispose(this.scene));
    this.sharedDisposables.forEach((d) => d.dispose());
  }
}

function createFourPointGlintGeometry(): THREE.BufferGeometry {
  const rOut = 0.38;
  const rIn = 0.08;
  const verts: number[] = [0, 0, 0];
  const indices: number[] = [];

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const r = i % 2 === 0 ? rOut : rIn;
    verts.push(Math.cos(a) * r, Math.sin(a) * r, 0);
  }
  for (let i = 1; i <= 8; i++) {
    indices.push(0, i, i === 8 ? 1 : i + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Procedural minimalist Klei-style ink-and-parchment creature silhouettes
 * with diegetic battle-wear states (clean -> scuffed -> tattered).
 */
function createEnemyTextureSet(
  kind: EnemyKind
): Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture> {
  const wears: WearLevel[] = ['clean', 'scuffed', 'tattered'];
  const poses: EnemyPose[] = ['idle', 'move', 'windup', 'lunge', 'stagger'];
  const out = {} as Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture>;

  for (const wear of wears) {
    for (const pose of poses) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 256;
      const ctx = canvas.getContext('2d')!;
      drawKleiMonster(ctx, kind, wear, pose);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      out[`${wear}_${pose}`] = tex;
    }
  }
  return out;
}

function drawKleiMonster(
  ctx: CanvasRenderingContext2D,
  kind: EnemyKind,
  wear: WearLevel,
  pose: EnemyPose
): void {
  ctx.clearRect(0, 0, 256, 256);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const ink = '#151413';
  const bone = '#e6dcc8';
  const crimson = '#a83c2c';

  if (kind === 'hound') {
    // Scrappy spiky Don't Starve Shadow-Hound facing +X
    const bodyFill = wear === 'tattered' ? '#2c2725' : '#232220';
    const maneFill = '#191816';
    const baseY = 236;
    const stride = pose === 'move' ? 22 : pose === 'lunge' ? 34 : pose === 'windup' ? -14 : 0;

    // Legs
    ctx.strokeStyle = ink;
    ctx.lineWidth = 11;
    const legs = [
      [82, 184, 68 - stride, baseY],
      [104, 186, 98 + stride * 0.6, baseY - (pose === 'move' ? 10 : 0)],
      [158, 182, 166 - stride * 0.6, baseY - (pose === 'move' ? 10 : 0)],
      [176, 180, 192 + stride, baseY - (pose === 'lunge' ? 16 : 0)],
    ];
    for (const [x0, y0, x1, y1] of legs) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Jagged arched back & hunch
    const hunchY = pose === 'windup' ? 156 : 142;
    ctx.fillStyle = bodyFill;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(46, 178);
    ctx.lineTo(32, 156); // tail spike
    ctx.lineTo(58, 152);
    ctx.lineTo(74, hunchY - 22);
    ctx.lineTo(96, hunchY - 6);
    ctx.lineTo(118, hunchY - 30);
    ctx.lineTo(140, hunchY - 8);
    ctx.lineTo(164, hunchY - 26);
    ctx.lineTo(188, 148);
    ctx.lineTo(182, 194);
    ctx.lineTo(74, 194);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Snapping Wolf-Jaws Head (+X)
    const jawOpen = pose === 'windup' ? 18 : pose === 'lunge' ? 26 : 6;
    ctx.fillStyle = maneFill;
    ctx.beginPath();
    ctx.moveTo(156, 132);
    ctx.lineTo(176, 96); // sharp ear
    ctx.lineTo(192, 122);
    ctx.lineTo(236, 134 - jawOpen * 0.5);
    ctx.lineTo(190, 156);
    ctx.lineTo(232, 166 + jawOpen * 0.6);
    ctx.lineTo(168, 182);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Crisp white fangs
    ctx.fillStyle = bone;
    for (const fx of [198, 214, 226]) {
      ctx.beginPath();
      ctx.moveTo(fx - 5, 142 - jawOpen * 0.3);
      ctx.lineTo(fx, 154);
      ctx.lineTo(fx + 5, 142 - jawOpen * 0.3);
      ctx.fill();
    }

    // Feral glowing eye
    ctx.fillStyle = pose === 'stagger' ? bone : pose === 'windup' ? '#fff3d6' : crimson;
    ctx.beginPath();
    ctx.ellipse(190, 134, 8, pose === 'stagger' ? 3 : 9, -0.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'boar') {
    // Sturdy Bramble-Tusk Boar with heavy armored brow & curved tusks facing +X
    const hide = wear === 'tattered' ? '#4a3d33' : '#57483b';
    const armor = '#8f8470';
    const baseY = 238;
    const step = pose === 'move' ? 18 : pose === 'lunge' ? 26 : 0;

    // Stocky hooves
    ctx.strokeStyle = ink;
    ctx.lineWidth = 14;
    for (const [x0, y0, x1, y1] of [
      [78, 190, 68 - step, baseY],
      [106, 192, 108 + step, baseY],
      [158, 192, 156 - step, baseY],
      [182, 190, 194 + step, baseY],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // Massive barrel torso with bramble dorsal ridge
    ctx.fillStyle = hide;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.moveTo(46, 176);
    ctx.lineTo(54, 118);
    ctx.lineTo(86, 94);
    ctx.lineTo(106, 108);
    ctx.lineTo(132, 86);
    ctx.lineTo(156, 104);
    ctx.lineTo(198, 116);
    ctx.lineTo(212, 188);
    ctx.lineTo(180, 204);
    ctx.lineTo(68, 202);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Heavy Bony Frontal Shield-Plate & Curved Tusks (+X)
    const headDip = pose === 'windup' || pose === 'lunge' ? 14 : 0;
    ctx.fillStyle = armor;
    ctx.beginPath();
    ctx.moveTo(176, 106 + headDip);
    ctx.lineTo(222, 128 + headDip);
    ctx.lineTo(228, 184 + headDip * 0.5);
    ctx.lineTo(182, 190);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Giant upward-curving ivory tusk!
    ctx.fillStyle = bone;
    ctx.beginPath();
    ctx.moveTo(206, 178 + headDip * 0.5);
    ctx.quadraticCurveTo(246, 172 + headDip * 0.4, 244, 126 + headDip * 0.3);
    ctx.quadraticCurveTo(230, 154 + headDip * 0.4, 198, 164 + headDip * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Angry small eye under brow
    ctx.fillStyle = pose === 'windup' ? '#fff4d4' : '#faf4e6';
    ctx.beginPath();
    ctx.arc(196, 144 + headDip, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(198, 145 + headDip, 3.2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Tall, eerie Klei-inspired One-Eyed Crag-Stalker Bird!
    const plumage = wear === 'tattered' ? '#363a3b' : '#2a2f32';
    const baseY = 244;
    const legLift = pose === 'windup' ? 42 : pose === 'move' ? 22 : 0;

    // Long spindly bird legs with 3-toed claws
    ctx.strokeStyle = '#756853';
    ctx.lineWidth = 8.5;
    // Back leg
    ctx.beginPath();
    ctx.moveTo(116, 142);
    ctx.lineTo(100, 192 - legLift * 0.5);
    ctx.lineTo(112, baseY - legLift);
    ctx.stroke();
    // Front supporting leg
    ctx.beginPath();
    ctx.moveTo(136, 142);
    ctx.lineTo(124, 194);
    ctx.lineTo(142, baseY);
    ctx.stroke();

    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(128, baseY);
    ctx.lineTo(158, baseY);
    ctx.stroke();

    // Round feathered body + spiky crown
    const bodyY = pose === 'windup' ? 92 : pose === 'lunge' ? 124 : 112;
    ctx.fillStyle = plumage;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.ellipse(124, bodyY, 44, 48, pose === 'lunge' ? 0.28 : 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Crown feathers
    ctx.beginPath();
    ctx.moveTo(102, bodyY - 42);
    ctx.lineTo(92, bodyY - 74);
    ctx.lineTo(118, bodyY - 48);
    ctx.lineTo(126, bodyY - 80);
    ctx.lineTo(140, bodyY - 44);
    ctx.fill();
    ctx.stroke();

    // Heavy stone-chisel beak (+X)
    const beakDrop = pose === 'lunge' ? 24 : pose === 'windup' ? -16 : 0;
    ctx.fillStyle = '#9c927e';
    ctx.beginPath();
    ctx.moveTo(158, bodyY - 12);
    ctx.lineTo(234, bodyY + 8 + beakDrop);
    ctx.lineTo(160, bodyY + 22);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Huge iconic staring Klei cyclops eye!
    ctx.fillStyle = '#faf5e6';
    ctx.beginPath();
    ctx.ellipse(138, bodyY - 2, 22, 25, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pose === 'windup' ? crimson : ink;
    ctx.beginPath();
    ctx.arc(144, bodyY - 1, pose === 'stagger' ? 4 : 9, 0, Math.PI * 2);
    ctx.fill();
  }

  // Diegetic wear & battle-scars (jagged parchment/ash slashes across silhouette — zero HUD!)
  if (wear === 'scuffed' || wear === 'tattered') {
    ctx.strokeStyle = '#d8ccb4';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(96, 128);
    ctx.lineTo(134, 166);
    ctx.stroke();

    if (wear === 'tattered') {
      ctx.strokeStyle = crimson;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(148, 122);
      ctx.lineTo(112, 174);
      ctx.moveTo(84, 146);
      ctx.lineTo(116, 152);
      ctx.stroke();
    }
  }
}
