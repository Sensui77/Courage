import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CollisionWorld } from './collisionWorld';
import { GameFeelSystem } from './feelSystem';
import { sfx } from './soundEngine';
import { HookAnchor } from './worldBuilder';

export type EnemyKind = 'hound' | 'boar' | 'stalker' | 'spitter';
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

export interface GroundShockwaveHazard {
  id: number;
  origin: THREE.Vector3;
  radius: number;
  prevRadius: number;
  maxRadius: number;
  expandSpeed: number;
  hitPlayer: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

export interface EnemyProjectile {
  id: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  radius: number;
  life: number;
  deflected: boolean;
  ownerId: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  trailAccum: number;
}

export interface StrikeSpec {
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirZ: number;
  reach: number;
  cosHalfArc: number;
  damage: number;
  knockback: number;
  liftY: number;
  heavyBreakGuard: boolean;
  ignoreArmor?: boolean;
  pullInBias?: number; // 0..1: pulls wide enemies subtly inward toward strike axis (Combo Hit 2!)
  isTempoBoost: boolean;
  isHomeRun: boolean;
  isAirSlash?: boolean;
  hitstop: number;
}

export interface StrikeResult {
  hitCount: number;
  clashedAttack: boolean;
  deflectedProjectile: boolean;
  superVolleyedBoulder: boolean;
  hitAirborneEnemy: boolean;
  hitAnyEnemy: boolean;
}

export type HookTarget3D =
  | { kind: 'projectile'; projectile: EnemyProjectile; dist: number; point: THREE.Vector3 }
  | { kind: 'enemy'; enemy: EnemyEntity; dist: number; point: THREE.Vector3 }
  | { kind: 'boulder'; boulder: LooseBoulder; dist: number; point: THREE.Vector3 }
  | { kind: 'totem'; totem: SparringTotem; dist: number; point: THREE.Vector3 }
  | { kind: 'anchor'; anchor: HookAnchor; dist: number; point: THREE.Vector3 }
  | {
      kind: 'ledge';
      point: THREE.Vector3;
      landing: THREE.Vector3;
      normal: THREE.Vector3;
      dist: number;
    }
  | { kind: 'wall'; point: THREE.Vector3; normal: THREE.Vector3; dist: number };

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

  public state:
    | 'idle'
    | 'stalk'
    | 'windup'
    | 'attack_active'
    | 'recover'
    | 'stagger'
    | 'knockback'
    | 'tethered' = 'idle';
  public attackVariant: 'primary' | 'stomp' | 'leap' = 'primary';
  public stateTimer = 0;
  public attackCooldown = 0.8;
  public strafeSign = 1;
  public strafeSwitchTimer = 2.0;

  // Kinesthetic Game Feel Timers
  public hitFlashTimer = 0;
  public hitVibrateTimer = 0;
  public squash = 0;
  public knockbackTimer = 0;
  public staggerTimer = 0;
  public airbornePeakY = -999;
  public alreadyBowledIds = new Set<number>();
  public wallSplattedThisFlight = false;
  public attackHitPlayerThisSwing = false;
  public airSpiked = false;
  public tetherBashCooldown = 0;
  public windupTelegraphEmitted = false;

  private walkPhase = 0;
  private glintPhase = 0;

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
      this.mass = 0.8;
      this.maxHp = 50;
    } else if (kind === 'boar') {
      this.radius = 0.62;
      this.height = 1.55;
      this.mass = 1.48;
      this.maxHp = 88;
    } else if (kind === 'spitter') {
      this.radius = 0.46;
      this.height = 1.3;
      this.mass = 0.78;
      this.maxHp = 44;
    } else {
      this.radius = 0.52;
      this.height = 2.15;
      this.mass = 1.62;
      this.maxHp = 94;
    }
    this.hp = this.maxHp;
    this.strafeSign = Math.random() < 0.5 ? -1 : 1;

    const planeW =
      kind === 'hound' ? 1.65 : kind === 'boar' ? 2.05 : kind === 'spitter' ? 1.65 : 1.95;
    const planeH =
      kind === 'hound' ? 1.45 : kind === 'boar' ? 1.78 : kind === 'spitter' ? 1.52 : 2.45;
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

    let vibX = 0;
    let vibZ = 0;
    if (this.hitVibrateTimer > 0) {
      const mag = 0.11;
      vibX = Math.sin(this.glintPhase * 3.1) * mag;
      vibZ = Math.cos(this.glintPhase * 2.7) * mag;
    } else if (this.state === 'windup' || this.state === 'tethered') {
      const windShake = this.state === 'tethered' ? 0.055 : 0.045;
      vibX = Math.sin(this.glintPhase * 2.4) * windShake;
      vibZ = Math.cos(this.glintPhase * 2.1) * windShake;
    }

    this.group.position.set(this.position.x + vibX, this.position.y, this.position.z + vibZ);
    this.pivot.rotation.y = cameraHeading;

    const camRightX = Math.cos(cameraHeading);
    const camRightZ = -Math.sin(cameraHeading);
    const dotRight = this.facingX * camRightX + this.facingZ * camRightZ;
    const flipX = dotRight >= -0.05 ? 1 : -1;

    const hpRatio = this.hp / this.maxHp;
    const wear: WearLevel = hpRatio > 0.62 ? 'clean' : hpRatio > 0.28 ? 'scuffed' : 'tattered';

    let pose: EnemyPose = 'idle';
    if (this.state === 'windup') pose = 'windup';
    else if (this.state === 'attack_active') pose = 'lunge';
    else if (this.state === 'stagger' || this.state === 'knockback' || this.state === 'tethered') {
      pose = 'stagger';
    } else if (horizSpeed > 0.5 && Math.floor(this.walkPhase) % 2 === 0) {
      pose = 'move';
    }

    const tex = this.texBank[`${wear}_${pose}`];
    if (this.spriteMat.map !== tex) {
      this.spriteMat.map = tex;
      this.spriteMat.needsUpdate = true;
    }

    if (this.hitFlashTimer > 0) {
      this.spriteMat.color.setHex(0xffd8c2);
    } else if (this.state === 'tethered') {
      this.spriteMat.color.setHex(0xffe8d6);
    } else if (hpRatio <= 0.28) {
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
      sx *= this.attackVariant === 'stomp' ? 1.24 : 1.16;
      sy *= this.attackVariant === 'stomp' ? 0.74 : 0.82;
      tiltZ = -flipX * 0.14;
    } else if (this.state === 'attack_active') {
      sx *= 1.12;
      sy *= 0.92;
      tiltZ = flipX * 0.18;
    } else if (this.state === 'stagger' || this.state === 'tethered') {
      tiltZ = Math.sin(this.glintPhase * 0.35) * 0.24;
      sy *= 0.9;
    }

    this.spriteMesh.position.y = bobY;
    this.spriteMesh.rotation.z = tiltZ;
    this.spriteMesh.scale.set(flipX * sx, sy, 1);

    if (this.state === 'windup') {
      this.glintMat.opacity = 0.72 + Math.sin(this.glintPhase * 1.8) * 0.28;
      const gs = 0.66 + Math.sin(this.glintPhase * 1.4) * 0.24;
      this.glintMesh.scale.setScalar(gs);
      this.glintMesh.rotation.z = this.glintPhase * 0.25;
      this.glintMat.color.setHex(
        this.attackVariant === 'stomp' || this.attackVariant === 'leap'
          ? 0xffb347
          : this.stateTimer < 0.18
          ? 0xff6240
          : 0xfaf2dc
      );
    } else {
      this.glintMat.opacity = 0;
    }

    if (this.state === 'stagger') {
      this.dizzyGroup.visible = true;
      for (let i = 0; i < this.dizzyStars.length; i++) {
        const a = this.glintPhase * 0.28 + (i * Math.PI * 2) / 3;
        this.dizzyStars[i].position.set(
          Math.cos(a) * 0.38,
          Math.sin(a * 2) * 0.05,
          Math.sin(a) * 0.14
        );
        this.dizzyStars[i].rotation.z = a;
      }
    } else {
      this.dizzyGroup.visible = false;
    }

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
  superVolley: boolean;
  recentlyHookedTimer: number;
  tethered: boolean;
  tetherHitResetTimer: number;
  hitIds: Set<number>;
  mesh: THREE.Mesh;
  mat: THREE.MeshLambertMaterial;
  shadow: THREE.Mesh;
}

export class EnemySystem {
  private readonly scene: THREE.Scene;
  public readonly enemies: EnemyEntity[] = [];
  public readonly totems: SparringTotem[] = [];
  public readonly boulders: LooseBoulder[] = [];
  public readonly projectiles: EnemyProjectile[] = [];
  public readonly shockwaves: GroundShockwaveHazard[] = [];
  public readonly hookAnchors: HookAnchor[];

  private nextId = 1;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly quillGeo: THREE.ConeGeometry;
  private readonly waveRingGeo: THREE.RingGeometry;
  private readonly textures: Record<EnemyKind, Record<`${WearLevel}_${EnemyPose}`, THREE.CanvasTexture>>;
  private readonly sharedDisposables: Array<{ dispose: () => void }> = [];
  private readonly spawnZones: SpawnZone[] = [];

  constructor(scene: THREE.Scene, world: CollisionWorld, hookAnchors: HookAnchor[]) {
    this.scene = scene;
    this.hookAnchors = hookAnchors;
    this.starGeo = createFourPointGlintGeometry();
    this.quillGeo = new THREE.ConeGeometry(0.14, 0.72, 5);
    this.quillGeo.rotateX(Math.PI / 2);
    this.waveRingGeo = new THREE.RingGeometry(0.84, 1.0, 32);
    this.waveRingGeo.rotateX(-Math.PI / 2);
    this.sharedDisposables.push(this.starGeo, this.quillGeo, this.waveRingGeo);

    this.textures = {
      hound: createEnemyTextureSet('hound'),
      boar: createEnemyTextureSet('boar'),
      stalker: createEnemyTextureSet('stalker'),
      spitter: createEnemyTextureSet('spitter'),
    };
    Object.values(this.textures).forEach((bank) =>
      Object.values(bank).forEach((t) => this.sharedDisposables.push(t))
    );

    // 1. Tactile Spring-Mounted Sparring Totems
    this.createSparringTotem(-3.2, 4.6, world);
    this.createSparringTotem(-14.2, 1.8, world);

    // 2. Launchable / Hook-Volleyable / Tether-Flailable Loose Crag-Boulders
    this.createLooseBoulder(3.4, 2.2, world);
    this.createLooseBoulder(-4.6, -6.2, world);
    this.createLooseBoulder(-2.6, -7.5, world); // High Viaduct Bridge boulder for vertical drops!
    this.createLooseBoulder(2.6, -10.8, world);
    this.createLooseBoulder(-13.8, -10.5, world);
    this.createLooseBoulder(11.8, -8.5, world);
    this.createLooseBoulder(2.1, 13.2, world);
    this.createLooseBoulder(-18.5, 2.2, world);

    // 3. Natural wilderness combat encounters across every 3D elevation!
    this.registerZoneAndSpawn(4.8, 5.8, ['hound', 'spitter'], world); // Central Meadow East (instant melee + deflect demo!)
    this.registerZoneAndSpawn(-0.5, -8.8, ['hound', 'boar', 'hound'], world); // Canyon Floor under Bridge
    this.registerZoneAndSpawn(1.2, -18.2, ['boar', 'spitter', 'hound'], world); // Northern Canyon Basin
    this.registerZoneAndSpawn(-14.2, -11.2, ['stalker', 'spitter'], world); // West Highland Plateau
    this.registerZoneAndSpawn(0.2, -7.5, ['boar'], world); // Right on the High Viaduct Bridge!
    this.registerZoneAndSpawn(13.2, -9.2, ['stalker', 'boar'], world); // East Highland Plateau
    this.registerZoneAndSpawn(2.2, 11.4, ['hound', 'hound', 'spitter'], world); // Southern Coastal Bluffs
    this.registerZoneAndSpawn(-18.8, 4.6, ['stalker', 'boar', 'spitter'], world); // High Lookout Summit!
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
      const dist = kinds.length === 1 ? 0 : 1.45;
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

    const baseGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.16, 10);
    const baseMat = new THREE.MeshLambertMaterial({ color: 0x565752, flatShading: true });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = 0.08;
    baseMesh.receiveShadow = true;
    root.add(baseMesh);
    this.sharedDisposables.push(baseGeo, baseMat);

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
      superVolley: false,
      recentlyHookedTimer: 0,
      tethered: false,
      tetherHitResetTimer: 0,
      hitIds: new Set(),
      mesh,
      mat,
      shadow,
    });
  }

  private spawnQuillProjectile(
    owner: EnemyEntity,
    targetPos: THREE.Vector3
  ): void {
    const start = owner.position.clone().add(new THREE.Vector3(owner.facingX * 0.5, 0.85, owner.facingZ * 0.5));
    const goal = targetPos.clone().add(new THREE.Vector3(0, 0.85, 0));
    const diff = new THREE.Vector3().subVectors(goal, start);
    const len = diff.length() || 1;
    diff.divideScalar(len);
    // Keep projectile readable & fair (~11.5 m/s — ideal for Baseball Deflect & Hook-Snatch!)
    const speed = 11.4;

    const mat = new THREE.MeshBasicMaterial({ color: 0xf4e8c8 });
    const mesh = new THREE.Mesh(this.quillGeo, mat);
    mesh.position.copy(start);
    mesh.lookAt(start.clone().add(diff));
    this.scene.add(mesh);

    this.projectiles.push({
      id: this.nextId++,
      position: start,
      velocity: diff.multiplyScalar(speed),
      radius: 0.34,
      life: 2.35,
      deflected: false,
      ownerId: owner.id,
      mesh,
      mat,
      trailAccum: 0,
    });
    sfx.playProjectileSpit();
  }

  private spawnGroundShockwave(
    origin: THREE.Vector3,
    maxRadius: number,
    expandSpeed: number,
    color = 0xe87b4c
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.86,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.waveRingGeo, mat);
    mesh.position.set(origin.x, origin.y + 0.06, origin.z);
    mesh.scale.setScalar(0.45);
    this.scene.add(mesh);

    this.shockwaves.push({
      id: this.nextId++,
      origin: origin.clone(),
      radius: 0.45,
      prevRadius: 0.45,
      maxRadius,
      expandSpeed,
      hitPlayer: false,
      mesh,
      mat,
    });
    sfx.playShockwaveStomp();
  }

  /**
   * Resolves a player melee swing (combo, uppercut, dash-skewer, air-slash, heavy smash, plunge, reel-cleave)
   * against projectiles (Baseball Deflect!), boulders (Super-Volley!), totems, and monsters!
   */
  public applyPlayerStrike(
    strike: StrikeSpec,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): StrikeResult {
    let hitCount = 0;
    let clashedAttack = false;
    let deflectedProjectile = false;
    let superVolleyedBoulder = false;
    let hitAirborneEnemy = false;
    let hitAnyEnemy = false;
    let maxHitstop = 0;

    // 0. BASEBALL-DEFLECT INCOMING ENEMY PROJECTILES!
    for (const proj of this.projectiles) {
      if (proj.deflected) continue;
      const dx = proj.position.x - strike.originX;
      const dz = proj.position.z - strike.originZ;
      const dy = Math.abs(proj.position.y - (strike.originY + 0.88));
      const dist = Math.hypot(dx, dz);
      // Generous deflection reach so batting quills back feels electric and reliable!
      if (dist > strike.reach + 0.95 || dy > 1.85) continue;

      if (dist > 0.1 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc - 0.25) continue;
      }

      this.deflectProjectileToward(proj, strike.dirX, strike.dirZ, cameraRig, feel);
      deflectedProjectile = true;
      hitCount++;
      maxHitstop = Math.max(maxHitstop, 0.088);
    }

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

      const pushForce = strike.isHomeRun ? 26 : 14;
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

    // 2. Check Loose Crag-Boulders (Whack OR Mid-Air SUPER-VOLLEY!)
    for (const b of this.boulders) {
      const dx = b.position.x - strike.originX;
      const dz = b.position.z - strike.originZ;
      const dy = Math.abs(b.position.y - strike.originY);
      const dist = Math.hypot(dx, dz);
      if (dist > strike.reach + b.radius + 0.35 || dy > 2.2) continue;

      if (dist > 0.05 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc - 0.12) continue;
      }

      const movingSpeed = Math.hypot(b.velocity.x, b.velocity.z);
      const isSuperVolley =
        movingSpeed > 3.2 || b.recentlyHookedTimer > 0 || !b.isGrounded || strike.isHomeRun;

      const launchSpd = isSuperVolley ? 26.5 : strike.heavyBreakGuard ? 17.5 : 12.8;
      b.velocity.set(
        strike.dirX * launchSpd,
        isSuperVolley ? 4.2 : 2.1,
        strike.dirZ * launchSpd
      );
      b.isGrounded = false;
      b.tethered = false;
      b.superVolley = isSuperVolley;
      b.recentlyHookedTimer = 0;
      b.lethalTimer = isSuperVolley ? 1.55 : 1.15;
      b.hitIds.clear();
      hitCount++;
      if (isSuperVolley) superVolleyedBoulder = true;
      maxHitstop = Math.max(maxHitstop, isSuperVolley ? 0.088 : 0.048);

      const hitPos = b.position.clone().add(new THREE.Vector3(0, 0.5, 0));
      feel.spawnImpactFlash(
        hitPos,
        cameraRig.heading,
        isSuperVolley ? 1.5 : 1.1,
        isSuperVolley ? 0xffc688 : 0xfaf2dc
      );
      if (isSuperVolley) {
        feel.spawnShockRing(
          hitPos,
          new THREE.Vector3(strike.dirX, 0, strike.dirZ),
          0.3,
          1.75,
          0xffb67a,
          0.22
        );
        feel.spawnStreak(
          hitPos,
          hitPos.clone().add(new THREE.Vector3(strike.dirX * 3.2, 0.4, strike.dirZ * 3.2)),
          0xffcf96,
          1.4,
          0.16
        );
        sfx.playSuperVolley();
      } else {
        sfx.playWallSplat();
      }
      feel.spawnParticles({
        pos: hitPos,
        count: isSuperVolley ? 12 : 8,
        color: isSuperVolley ? 0xe08a52 : 0x7d7362,
        speedMin: 2.5,
        speedMax: isSuperVolley ? 9.0 : 6.5,
        dirBias: new THREE.Vector3(strike.dirX, 0.2, strike.dirZ),
        scale: 0.85,
      });
    }

    // 3. Check Live Monsters
    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.position.x - strike.originX;
      const dz = e.position.z - strike.originZ;
      const dy = Math.abs(e.position.y - strike.originY);
      const dist = Math.hypot(dx, dz);

      if (dist > strike.reach + e.radius || dy > 2.55) continue;

      if (dist > 0.12 && strike.cosHalfArc > -0.95) {
        const dot = (dx / dist) * strike.dirX + (dz / dist) * strike.dirZ;
        if (dot < strike.cosHalfArc) continue;
      }

      hitAnyEnemy = true;
      const wasAirborne = !e.isGrounded;
      if (wasAirborne) hitAirborneEnemy = true;

      // COURAGE CLASH: striking right into an enemy's imminent windup or active lunge!
      if (
        (e.state === 'attack_active' || (e.state === 'windup' && e.stateTimer < 0.25)) &&
        !e.isStaggered
      ) {
        clashedAttack = true;
      }

      const hitDirX = dist > 0.05 ? dx / dist : strike.dirX;
      const hitDirZ = dist > 0.05 ? dz / dist : strike.dirZ;
      const hittingFrontOfBoar =
        e.kind === 'boar' &&
        !e.isStaggered &&
        e.state !== 'windup' &&
        !strike.heavyBreakGuard &&
        !strike.ignoreArmor &&
        !clashedAttack &&
        hitDirX * e.facingX + hitDirZ * e.facingZ < -0.35;

      // Airborne juggle & Mid-Air Pounce Snipe bonus!
      const midAirSnipe = wasAirborne && e.state === 'attack_active';
      if (midAirSnipe) {
        clashedAttack = true;
      }

      let actualDamage = strike.damage;
      if (hittingFrontOfBoar) {
        actualDamage = Math.round(strike.damage * 0.35);
      } else if (midAirSnipe) {
        actualDamage = Math.round(strike.damage * 1.5);
      } else if (e.isStaggered || wasAirborne) {
        actualDamage = Math.round(strike.damage * 1.32);
      }

      e.hp -= actualDamage;
      e.hitFlashTimer = 0.11;
      e.hitVibrateTimer = strike.hitstop + 0.025;
      e.squash = strike.isHomeRun ? 0.38 : strike.liftY > 5.0 ? -0.32 : 0.24;

      const kbMult = (hittingFrontOfBoar ? 0.3 : midAirSnipe ? 1.35 : 1.0) / e.mass;
      const kbSpeed = strike.knockback * kbMult;

      let kx = strike.dirX * 0.72 + hitDirX * 0.28;
      let kz = strike.dirZ * 0.72 + hitDirZ * 0.28;
      const kLen = Math.hypot(kx, kz) || 1;
      kx /= kLen;
      kz /= kLen;

      // Combo Hit 2 Cross-Cut Pull-In: gently gathers scattered enemies toward the center of your strike line!
      if (strike.pullInBias && strike.pullInBias > 0 && !hittingFrontOfBoar) {
        const focusX = strike.originX + strike.dirX * (strike.reach * 0.65);
        const focusZ = strike.originZ + strike.dirZ * (strike.reach * 0.65);
        const toFocusX = focusX - e.position.x;
        const toFocusZ = focusZ - e.position.z;
        const fLen = Math.hypot(toFocusX, toFocusZ) || 1;
        kx = kx * (1 - strike.pullInBias) + (toFocusX / fLen) * strike.pullInBias;
        kz = kz * (1 - strike.pullInBias) + (toFocusZ / fLen) * strike.pullInBias;
        const nk = Math.hypot(kx, kz) || 1;
        kx /= nk;
        kz /= nk;
      }

      e.velocity.x = kx * kbSpeed;
      e.velocity.z = kz * kbSpeed;

      // Vertical juggle launch or air-slash pop!
      const effectiveLift =
        strike.isAirSlash && wasAirborne ? Math.max(strike.liftY, 5.2) : strike.liftY;
      if (effectiveLift > 0 && !hittingFrontOfBoar) {
        e.velocity.y = effectiveLift / Math.sqrt(e.mass);
        e.isGrounded = false;
        e.airbornePeakY = e.position.y;
      }

      if ((kbSpeed >= 5.6 || effectiveLift >= 5.0) && !hittingFrontOfBoar) {
        e.state = 'knockback';
        e.knockbackTimer = strike.isHomeRun ? 0.62 : effectiveLift >= 5.0 ? 0.45 : 0.34;
        e.alreadyBowledIds.clear();
        e.wallSplattedThisFlight = false;
        if (clashedAttack || midAirSnipe) {
          e.staggerTimer = Math.max(e.staggerTimer, 1.85);
        }
      } else if (!hittingFrontOfBoar && (strike.heavyBreakGuard || clashedAttack)) {
        e.applyStagger(1.5, 0.28);
      } else if (!hittingFrontOfBoar && e.state !== 'windup' && e.state !== 'attack_active') {
        e.state = 'stagger';
        e.staggerTimer = 0.28;
        e.stateTimer = 0.28;
      }

      const contactPos = e.position
        .clone()
        .add(new THREE.Vector3(-kx * 0.2, e.height * 0.52, -kz * 0.2));

      feel.spawnImpactFlash(
        contactPos,
        cameraRig.heading,
        strike.isHomeRun || midAirSnipe ? 1.58 : strike.isTempoBoost ? 1.22 : 0.96,
        clashedAttack ? 0xfff6d6 : hittingFrontOfBoar ? 0xc8c6be : 0xfaf0dc,
        strike.isHomeRun ? 0.095 : 0.07
      );

      feel.spawnParticles({
        pos: contactPos,
        count: strike.isHomeRun ? 14 : 7,
        color: hittingFrontOfBoar ? 0x8f8c82 : 0x242220,
        speedMin: 2.2,
        speedMax: strike.isHomeRun ? 10.5 : 6.5,
        dirBias: new THREE.Vector3(kx, effectiveLift > 4 ? 0.65 : 0.25, kz),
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
        feel.spawnStreak(
          contactPos,
          contactPos.clone().add(new THREE.Vector3(kx * 2.8, 0.5, kz * 2.8)),
          0xffdfba,
          1.15,
          0.14
        );
        sfx.playHomeRunLaunch();
      } else if (effectiveLift >= 6.0 && !hittingFrontOfBoar) {
        sfx.playUppercutLaunch();
      } else {
        sfx.playHitImpact(
          strike.isHomeRun ? 1.6 : strike.isTempoBoost ? 1.28 : 1.0,
          strike.isTempoBoost,
          hittingFrontOfBoar
        );
      }

      if (e.hp <= 0 && !strike.isHomeRun && effectiveLift < 5.5) {
        this.defeatEnemy(e, feel, world);
      }

      hitCount++;
      maxHitstop = Math.max(maxHitstop, clashedAttack ? 0.092 : strike.hitstop);
    }

    if (hitCount > 0) {
      feel.triggerHitstop(maxHitstop);
      const kickMag =
        strike.isHomeRun || superVolleyedBoulder || deflectedProjectile
          ? 4.9
          : strike.isTempoBoost
          ? 2.9
          : 1.9;
      cameraRig.kickDirectional(
        strike.dirX,
        strike.liftY > 3 ? -0.35 : 0,
        strike.dirZ,
        kickMag,
        strike.isHomeRun || superVolleyedBoulder ? 0.36 : 0.14
      );
      if (strike.isHomeRun || clashedAttack || deflectedProjectile || superVolleyedBoulder) {
        cameraRig.punchZoom(-0.36);
        cameraRig.addRollImpulse((Math.random() < 0.5 ? -1 : 1) * 0.22);
      }
      if (clashedAttack) {
        sfx.playCourageParry();
        feel.triggerSlowMo(0.16, 0.34);
      }
    }

    return {
      hitCount,
      clashedAttack,
      deflectedProjectile,
      superVolleyedBoulder,
      hitAirborneEnemy,
      hitAnyEnemy,
    };
  }

  public deflectProjectileToward(
    proj: EnemyProjectile,
    aimX: number,
    aimZ: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    // Softly home toward nearest enemy near player's aim cone so baseball deflects feel GODLIKE!
    let dirX = aimX;
    let dirZ = aimZ;
    let dirY = 0;
    let bestDot = 0.68;
    for (const e of this.enemies) {
      if (e.dead) continue;
      const rx = e.position.x - proj.position.x;
      const rz = e.position.z - proj.position.z;
      const dist = Math.hypot(rx, rz);
      if (dist < 0.4 || dist > 18) continue;
      const dot = (rx / dist) * aimX + (rz / dist) * aimZ;
      if (dot > bestDot) {
        bestDot = dot;
        const ry = e.position.y + e.height * 0.52 - proj.position.y;
        const len3 = Math.hypot(rx, ry, rz) || 1;
        dirX = rx / len3;
        dirY = ry / len3;
        dirZ = rz / len3;
      }
    }

    const speed = 25.5;
    proj.deflected = true;
    proj.life = 1.6;
    proj.velocity.set(dirX * speed, dirY * speed, dirZ * speed);
    proj.mat.color.setHex(0xffb470);
    proj.mesh.scale.setScalar(1.38);

    feel.spawnImpactFlash(proj.position, cameraRig.heading, 1.45, 0xfff5d4, 0.09);
    feel.spawnShockRing(
      proj.position,
      new THREE.Vector3(dirX, 0, dirZ),
      0.2,
      1.35,
      0xffcb8c,
      0.2
    );
    feel.spawnStreak(
      proj.position,
      proj.position.clone().add(new THREE.Vector3(dirX * 3.5, dirY * 3.5, dirZ * 3.5)),
      0xffe2b0,
      1.2,
      0.16
    );
    sfx.playProjectileDeflect();
  }

  /**
   * True 3D Smart Hook Target Finder: scans Projectiles, Enemies, Boulders, Totems,
   * Grapple Anchor Posts, and Climbable Cliff Ledges across vertical elevations!
   */
  public findHookTarget3D(
    ox: number,
    oy: number,
    oz: number,
    aimDirX: number,
    aimDirZ: number,
    maxRange: number,
    world: CollisionWorld
  ): HookTarget3D | null {
    let bestScore = Infinity;
    let best: HookTarget3D | null = null;

    // Helper: smaller score = better match (favors alignment with cursor + close distance)
    const evalCone = (
      tx: number,
      ty: number,
      tz: number,
      extraRadius: number,
      maxDeltaY: number,
      priorityBonus = 0
    ): { dist: number; score: number } | null => {
      const rx = tx - ox;
      const rz = tz - oz;
      const ry = ty - oy;
      if (Math.abs(ry) > maxDeltaY) return null;

      const horizAlong = rx * aimDirX + rz * aimDirZ;
      if (horizAlong < 0.45) return null;
      const dist3 = Math.hypot(rx, ry, rz);
      if (dist3 > maxRange) return null;

      const perp = Math.abs(rx * -aimDirZ + rz * aimDirX);
      const coneAllowance = extraRadius + horizAlong * 0.14;
      if (perp > coneAllowance) return null;

      const score = perp * 2.4 + dist3 * 0.22 - priorityBonus;
      return { dist: dist3, score };
    };

    // 1. Incoming Enemy Projectiles (Hook-Snatch & Whip-Back!)
    for (const proj of this.projectiles) {
      if (proj.deflected) continue;
      const m = evalCone(proj.position.x, proj.position.y, proj.position.z, 0.85, 2.5, 0.7);
      if (m && m.score < bestScore) {
        bestScore = m.score;
        best = {
          kind: 'projectile',
          projectile: proj,
          dist: m.dist,
          point: proj.position.clone(),
        };
      }
    }

    // 2. Live Enemies (works across elevations ±5.2m!)
    for (const e of this.enemies) {
      if (e.dead) continue;
      const ty = e.position.y + e.height * 0.52;
      const bonus = e.state === 'windup' ? 0.9 : !e.isGrounded ? 0.6 : 0.35;
      const m = evalCone(e.position.x, ty, e.position.z, e.radius + 0.65, 5.2, bonus);
      if (m && m.score < bestScore) {
        bestScore = m.score;
        best = {
          kind: 'enemy',
          enemy: e,
          dist: m.dist,
          point: new THREE.Vector3(e.position.x, ty, e.position.z),
        };
      }
    }

    // 3. Loose Boulders
    for (const b of this.boulders) {
      const ty = b.position.y + 0.48;
      const m = evalCone(b.position.x, ty, b.position.z, b.radius + 0.55, 4.5, 0.15);
      if (m && m.score < bestScore) {
        bestScore = m.score;
        best = {
          kind: 'boulder',
          boulder: b,
          dist: m.dist,
          point: new THREE.Vector3(b.position.x, ty, b.position.z),
        };
      }
    }

    // 4. Tactical Grapple Anchor Posts (high priority when aiming toward elevated posts!)
    for (const a of this.hookAnchors) {
      const m = evalCone(a.position.x, a.position.y, a.position.z, a.radius + 0.72, 6.2, 0.35);
      if (m && m.score < bestScore) {
        bestScore = m.score;
        best = {
          kind: 'anchor',
          anchor: a,
          dist: m.dist,
          point: a.position.clone(),
        };
      }
    }

    // 5. Sparring Totems
    for (const t of this.totems) {
      const ty = t.position.y + 1.1;
      const m = evalCone(t.position.x, ty, t.position.z, t.radius + 0.52, 3.8, 0.05);
      if (m && m.score < bestScore) {
        bestScore = m.score;
        best = {
          kind: 'totem',
          totem: t,
          dist: m.dist,
          point: new THREE.Vector3(t.position.x, ty, t.position.z),
        };
      }
    }

    // 6. Solid Cliff Walls & Auto-Detected Climbable Upper Ledges!
    const origin = new THREE.Vector3(ox, oy, oz);
    // Cast two rays: horizontal (for walls/piers/low cliffs) and slightly upward (for Viaduct Bridge & high cliffs!)
    const horizHit = world.raycastSolidWall(
      origin,
      new THREE.Vector3(aimDirX, 0.02, aimDirZ),
      maxRange
    );
    const upHit = world.raycastSolidWall(
      origin,
      new THREE.Vector3(aimDirX, 0.36, aimDirZ),
      maxRange
    );
    const wallHit =
      horizHit && upHit
        ? horizHit.dist <= upHit.dist + 0.8
          ? horizHit
          : upHit
        : horizHit || upHit;

    if (wallHit && (!best || wallHit.dist < best.dist - 0.6)) {
      // Inspect whether a climbable upper terrace or bridge deck exists right above this wall face!
      const ledge = world.findLedgeTopAbove(
        wallHit.point.x,
        wallHit.point.z,
        -wallHit.normal.x,
        -wallHit.normal.z,
        oy - 0.2,
        oy + 4.8,
        1.65
      );
      if (ledge) {
        return {
          kind: 'ledge',
          point: new THREE.Vector3(wallHit.point.x, ledge.y, wallHit.point.z),
          landing: new THREE.Vector3(ledge.x, ledge.y, ledge.z),
          normal: wallHit.normal.clone(),
          dist: wallHit.dist,
        };
      }
      return {
        kind: 'wall',
        point: wallHit.point.clone(),
        normal: wallHit.normal.clone(),
        dist: wallHit.dist,
      };
    }

    return best;
  }

  /**
   * Executes Tap-Hook Yank on an enemy (or Air-Spike Slam if enemy is mid-air!).
   */
  public yankEnemyWithHook(
    enemy: EnemyEntity,
    playerPos: THREE.Vector3,
    steerXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): { interruptedAttack: boolean; airSpiked: boolean } {
    const wasWindup = enemy.state === 'windup' || enemy.state === 'attack_active';
    const wasAirborne = !enemy.isGrounded && enemy.position.y > playerPos.y + 0.35;

    // AIR-SPIKE SLAM: Hooking an airborne/juggled enemy violently spikes them into the earth!
    if (wasAirborne && !wasWindup) {
      const toPlayerX = playerPos.x - enemy.position.x;
      const toPlayerZ = playerPos.z - enemy.position.z;
      const dist = Math.hypot(toPlayerX, toPlayerZ) || 1;
      enemy.velocity.set((toPlayerX / dist) * 6.5, -18.5, (toPlayerZ / dist) * 6.5);
      enemy.state = 'knockback';
      enemy.knockbackTimer = 0.42;
      enemy.staggerTimer = 2.0;
      enemy.airSpiked = true;
      enemy.hp -= 18;
      enemy.hitFlashTimer = 0.12;
      enemy.squash = -0.3;

      feel.triggerHitstop(0.068);
      feel.spawnStreak(
        enemy.position.clone().add(new THREE.Vector3(0, 0.8, 0)),
        enemy.position.clone().add(new THREE.Vector3(0, -1.6, 0)),
        0xffd2a0,
        1.25,
        0.16
      );
      sfx.playWhipThrow();
      cameraRig.kickDirectional(0, -1, 0, 3.2, 0.18);
      return { interruptedAttack: false, airSpiked: true };
    }

    const toPlayerX = playerPos.x - enemy.position.x;
    const toPlayerZ = playerPos.z - enemy.position.z;
    const dist = Math.hypot(toPlayerX, toPlayerZ) || 1;
    let pullX = toPlayerX / dist;
    let pullZ = toPlayerZ / dist;

    // Directional Whip: holding WASD sideways/backward slingshots them along that arc!
    const isSlingshot = steerXZ.lengthSq() > 0.1;
    if (isSlingshot) {
      pullX = pullX * 0.44 + steerXZ.x * 0.78;
      pullZ = pullZ * 0.44 + steerXZ.y * 0.78;
      const pLen = Math.hypot(pullX, pullZ) || 1;
      pullX /= pLen;
      pullZ /= pLen;
    }

    const desiredTravel = Math.max(0.75, dist - 1.25);
    const basePullSpeed = isSlingshot
      ? Math.min(23.5, Math.max(16.0, dist * 2.55))
      : THREE.MathUtils.clamp(desiredTravel / 0.29, 5.2, 22.5);
    const yankSpeed = basePullSpeed / (isSlingshot ? Math.sqrt(enemy.mass) : 1.0);
    // Add slight vertical lift so hooking enemies from lower ground pulls them cleanly up ledges!
    const yDiff = Math.max(0, playerPos.y - enemy.position.y);
    enemy.velocity.set(pullX * yankSpeed, 4.4 + Math.min(5.2, yDiff * 2.4), pullZ * yankSpeed);
    enemy.isGrounded = false;
    enemy.airbornePeakY = enemy.position.y;
    enemy.state = 'knockback';
    enemy.knockbackTimer = 0.44;
    enemy.alreadyBowledIds.clear();
    enemy.wallSplattedThisFlight = false;
    enemy.staggerTimer = wasWindup ? 2.25 : 1.25;
    enemy.squash = -0.28;
    enemy.hitFlashTimer = 0.1;
    enemy.hp -= wasWindup ? 16 : 8;

    if (wasWindup) {
      feel.triggerHitstop(0.088);
      feel.triggerSlowMo(0.16, 0.34);
      feel.spawnImpactFlash(
        enemy.position.clone().add(new THREE.Vector3(0, enemy.height * 0.65, 0)),
        cameraRig.heading,
        1.5,
        0xfff4d2,
        0.095
      );
      sfx.playHookLatch('interrupt');
    } else {
      feel.triggerHitstop(0.042);
      sfx.playHookYank();
    }

    cameraRig.kickDirectional(pullX, 0.1, pullZ, 2.5, 0.13);
    return { interruptedAttack: wasWindup, airSpiked: false };
  }

  /**
   * Centrifugal Whip-Throw when releasing Hold-RMB Tether on an enemy!
   */
  public whipThrowTetheredEnemy(
    enemy: EnemyEntity,
    throwDirX: number,
    throwDirZ: number,
    speedBoost: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    const baseSpeed = THREE.MathUtils.clamp(17.5 + speedBoost * 6.5, 17.5, 25.5);
    const launchSpd = baseSpeed / Math.sqrt(enemy.mass);
    enemy.velocity.set(throwDirX * launchSpd, 4.8, throwDirZ * launchSpd);
    enemy.isGrounded = false;
    enemy.airbornePeakY = enemy.position.y;
    enemy.state = 'knockback';
    enemy.knockbackTimer = 0.6;
    enemy.staggerTimer = 2.0;
    enemy.alreadyBowledIds.clear();
    enemy.wallSplattedThisFlight = false;
    enemy.squash = -0.32;
    enemy.hitFlashTimer = 0.1;
    enemy.hp -= 12;

    const pt = enemy.position.clone().add(new THREE.Vector3(0, enemy.height * 0.5, 0));
    feel.triggerHitstop(0.055);
    feel.spawnStreak(
      pt,
      pt.clone().add(new THREE.Vector3(throwDirX * 3.4, 0.5, throwDirZ * 3.4)),
      0xffd6a6,
      1.3,
      0.16
    );
    feel.spawnImpactFlash(pt, cameraRig.heading, 1.2, 0xfff0d4, 0.075);
    sfx.playWhipThrow();
    cameraRig.kickDirectional(throwDirX, 0, throwDirZ, 3.6, 0.22);
    cameraRig.addRollImpulse((Math.random() < 0.5 ? -1 : 1) * 0.18);
  }

  /**
   * Springboard Vault-Kick when player presses Space while tethered to an enemy!
   */
  public springboardKickEnemy(
    enemy: EnemyEntity,
    kickDirX: number,
    kickDirZ: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    enemy.hp -= 14;
    enemy.hitFlashTimer = 0.12;
    enemy.velocity.set(-kickDirX * 7.5, 1.8, -kickDirZ * 7.5);
    enemy.applyStagger(1.85, 0.42);
    const pt = enemy.position.clone().add(new THREE.Vector3(0, enemy.height * 0.72, 0));
    feel.spawnImpactFlash(pt, cameraRig.heading, 1.25, 0xfff2d6, 0.08);
    feel.spawnShockRing(pt, new THREE.Vector3(0, 1, 0), 0.25, 1.5, 0xfaf0d8, 0.2);
    sfx.playSpringboardKick();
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

    // Sweet volley arc right across player's batting zone!
    const pullSpd = THREE.MathUtils.clamp(dist * 2.25, 11.5, 19.5);
    boulder.velocity.set(px * pullSpd, 3.6, pz * pullSpd);
    boulder.isGrounded = false;
    boulder.tethered = false;
    boulder.superVolley = false;
    boulder.recentlyHookedTimer = 0.75; // Primed for LMB SUPER-VOLLEY!
    boulder.lethalTimer = 1.15;
    boulder.hitIds.clear();
    sfx.playHookYank();
    feel.triggerHitstop(0.04);
    cameraRig.kickDirectional(px, 0, pz, 2.2, 0.1);
  }

  public whipThrowTetheredBoulder(
    boulder: LooseBoulder,
    throwDirX: number,
    throwDirZ: number,
    speedBoost: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    const speed = THREE.MathUtils.clamp(21.0 + speedBoost * 6.0, 21.0, 28.0);
    boulder.velocity.set(throwDirX * speed, 3.8, throwDirZ * speed);
    boulder.isGrounded = false;
    boulder.tethered = false;
    boulder.superVolley = true;
    boulder.lethalTimer = 1.5;
    boulder.hitIds.clear();

    const pt = boulder.position.clone().add(new THREE.Vector3(0, 0.45, 0));
    feel.triggerHitstop(0.055);
    feel.spawnStreak(
      pt,
      pt.clone().add(new THREE.Vector3(throwDirX * 3.5, 0.4, throwDirZ * 3.5)),
      0xffc482,
      1.35,
      0.16
    );
    sfx.playSuperVolley();
    cameraRig.kickDirectional(throwDirX, 0, throwDirZ, 3.8, 0.24);
  }

  /**
   * Triggers a radial boulder shatter shockwave when a Super-Volley boulder connects!
   */
  private triggerSuperVolleyShockwave(
    center: THREE.Vector3,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): void {
    feel.spawnShockRing(center, new THREE.Vector3(0, 1, 0), 0.35, 3.1, 0xffbe7a, 0.28);
    feel.spawnParticles({
      pos: center.clone().add(new THREE.Vector3(0, 0.4, 0)),
      count: 14,
      color: 0xb88652,
      speedMin: 3.0,
      speedMax: 9.5,
      scale: 0.9,
    });
    sfx.playPlungeSlam(1.1);
    cameraRig.kickDirectional(0, -1, 0, 3.4, 0.26);

    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.position.x - center.x;
      const dz = e.position.z - center.z;
      const dy = Math.abs(e.position.y - center.y);
      const dist = Math.hypot(dx, dz);
      if (dist > 3.15 || dy > 2.2) continue;
      const nx = dist > 0.05 ? dx / dist : 1;
      const nz = dist > 0.05 ? dz / dist : 0;
      e.hp -= 24;
      e.hitFlashTimer = 0.12;
      e.velocity.set(nx * 12.5, 5.2, nz * 12.5);
      e.isGrounded = false;
      e.state = 'knockback';
      e.knockbackTimer = 0.45;
      e.staggerTimer = 1.9;
      if (e.hp <= 0) {
        this.defeatEnemy(e, feel, world);
      }
    }
  }

  public getSoftMagnetizedAim(
    originX: number,
    originY: number,
    originZ: number,
    rawDirX: number,
    rawDirZ: number,
    maxRange: number
  ): { x: number; z: number } {
    let bestScore = 0.92;
    let outX = rawDirX;
    let outZ = rawDirZ;

    for (const e of this.enemies) {
      if (e.dead) continue;
      const dx = e.position.x - originX;
      const dz = e.position.z - originZ;
      const dy = Math.abs(e.position.y - originY);
      const dist = Math.hypot(dx, dz);
      if (dist < 0.25 || dist > maxRange || dy > 3.2) continue;

      const nx = dx / dist;
      const nz = dz / dist;
      const dot = nx * rawDirX + nz * rawDirZ;
      if (dot > bestScore) {
        bestScore = dot;
        outX = rawDirX * 0.35 + nx * 0.65;
        outZ = rawDirZ * 0.35 + nz * 0.65;
        const len = Math.hypot(outX, outZ) || 1;
        outX /= len;
        outZ /= len;
      }
    }

    return { x: outX, z: outZ };
  }

  public defeatEnemy(e: EnemyEntity, feel: GameFeelSystem, _world: CollisionWorld): void {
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

    // 2. Update Ground Shockwave Rings (Jumpable!)
    if (simDt > 0) {
      for (let i = this.shockwaves.length - 1; i >= 0; i--) {
        const w = this.shockwaves[i];
        w.prevRadius = w.radius;
        w.radius += w.expandSpeed * simDt;
        const t = w.radius / w.maxRadius;
        if (t >= 1) {
          this.scene.remove(w.mesh);
          w.mat.dispose();
          this.shockwaves.splice(i, 1);
        } else {
          w.mesh.scale.setScalar(w.radius);
          w.mat.opacity = (1 - t * t) * 0.88;
        }
      }
    }

    // 3. Update Enemy & Deflected Projectiles
    if (simDt > 0) {
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const p = this.projectiles[i];
        p.life -= simDt;
        const prevPos = p.position.clone();
        p.position.addScaledVector(p.velocity, simDt);
        p.mesh.position.copy(p.position);
        p.mesh.lookAt(p.position.clone().add(p.velocity));

        p.trailAccum += simDt;
        if (p.trailAccum >= (p.deflected ? 0.025 : 0.055)) {
          p.trailAccum = 0;
          feel.spawnStreak(
            prevPos,
            p.position,
            p.deflected ? 0xffbf7a : 0xe6dcc8,
            p.deflected ? 0.9 : 0.45,
            0.12
          );
        }

        let remove = p.life <= 0;

        // Solid wall / cliff collision
        if (!remove) {
          const stepVec = new THREE.Vector3().subVectors(p.position, prevPos);
          const stepLen = stepVec.length();
          if (stepLen > 0.01) {
            const wallHit = world.raycastSolidWall(prevPos, stepVec, stepLen + 0.25);
            if (wallHit) {
              remove = true;
              feel.spawnParticles({
                pos: wallHit.point,
                count: 5,
                color: p.deflected ? 0xffb470 : 0xe6dcc8,
                speedMin: 1.8,
                speedMax: 4.5,
                scale: 0.65,
              });
            }
          }
        }

        // Boulder & Tethered-Enemy Body-Shield Block!
        if (!remove && !p.deflected) {
          for (const b of this.boulders) {
            const dist = p.position.distanceTo(
              new THREE.Vector3(b.position.x, b.position.y + 0.48, b.position.z)
            );
            if (dist < b.radius + p.radius + 0.15) {
              remove = true;
              sfx.playHitImpact(0.8, false, true);
              feel.spawnImpactFlash(p.position, cameraRig.heading, 0.9, 0xe6dcc8, 0.06);
              break;
            }
          }
          if (!remove) {
            for (const e of this.enemies) {
              if (e.dead || e.state !== 'tethered') continue;
              const dist = Math.hypot(p.position.x - e.position.x, p.position.z - e.position.z);
              if (dist < e.radius + p.radius + 0.2 && Math.abs(p.position.y - (e.position.y + 0.8)) < 1.2) {
                remove = true;
                e.hp -= 24;
                e.hitFlashTimer = 0.12;
                e.squash = 0.3;
                sfx.playHitImpact(1.1, false);
                feel.spawnImpactFlash(p.position, cameraRig.heading, 1.15, 0xfff0d0, 0.07);
                if (e.hp <= 0) this.defeatEnemy(e, feel, world);
                break;
              }
            }
          }
        }

        // Deflected Projectile Strikes ANY Enemy!
        if (!remove && p.deflected) {
          for (const e of this.enemies) {
            if (e.dead) continue;
            const dx = e.position.x - p.position.x;
            const dz = e.position.z - p.position.z;
            const dy = Math.abs(e.position.y + e.height * 0.5 - p.position.y);
            if (Math.hypot(dx, dz) < e.radius + p.radius + 0.35 && dy < 1.4) {
              remove = true;
              const spd = Math.hypot(p.velocity.x, p.velocity.z) || 1;
              const nx = p.velocity.x / spd;
              const nz = p.velocity.z / spd;
              e.hp -= 44;
              e.hitFlashTimer = 0.14;
              e.squash = 0.38;
              e.velocity.set(nx * 16.5, 4.5, nz * 16.5);
              e.isGrounded = false;
              e.state = 'knockback';
              e.knockbackTimer = 0.52;
              e.staggerTimer = 2.2;
              e.alreadyBowledIds.clear();
              e.wallSplattedThisFlight = false;

              feel.triggerHitstop(0.072);
              feel.spawnImpactFlash(p.position, cameraRig.heading, 1.55, 0xfff5d4, 0.09);
              feel.spawnShockRing(
                e.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
                new THREE.Vector3(0, 1, 0),
                0.3,
                2.2,
                0xffbe7a,
                0.24
              );
              sfx.playHomeRunLaunch();
              cameraRig.kickDirectional(nx, 0, nz, 3.6, 0.24);
              if (e.hp <= 0) this.defeatEnemy(e, feel, world);
              break;
            }
          }
        }

        if (remove) {
          this.scene.remove(p.mesh);
          p.mat.dispose();
          this.projectiles.splice(i, 1);
        }
      }
    }

    // 4. Update Loose Crag-Boulders (Cannonball, Super-Volley & Morningstar Flail!)
    if (simDt > 0) {
      for (const b of this.boulders) {
        if (b.lethalTimer > 0) b.lethalTimer = Math.max(0, b.lethalTimer - simDt);
        if (b.recentlyHookedTimer > 0) {
          b.recentlyHookedTimer = Math.max(0, b.recentlyHookedTimer - simDt);
        }
        if (b.tethered) {
          b.tetherHitResetTimer -= simDt;
          if (b.tetherHitResetTimer <= 0) {
            b.tetherHitResetTimer = 0.28;
            b.hitIds.clear();
          }
        }

        const hSpeed = Math.hypot(b.velocity.x, b.velocity.z);
        // Subtle warm glow on Super-Volley or Tether-Flail boulder (pure diegetic!)
        if (b.superVolley && b.lethalTimer > 0) {
          b.mat.color.setHex(0xb88454);
        } else if (b.tethered || b.recentlyHookedTimer > 0) {
          b.mat.color.setHex(0x9b8c72);
        } else {
          b.mat.color.setHex(0x7d7362);
        }

        if (hSpeed > 0.05 || !b.isGrounded || b.tethered) {
          const prevB = b.position.clone();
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

          if (b.superVolley && hSpeed > 9 && Math.random() < simDt * 35) {
            feel.spawnStreak(
              prevB.add(new THREE.Vector3(0, 0.45, 0)),
              b.position.clone().add(new THREE.Vector3(0, 0.45, 0)),
              0xffc480,
              0.9,
              0.12
            );
          }

          if (res.hitWall && hSpeed > 4.5 && !b.tethered) {
            const dot = b.velocity.x * res.wallNx + b.velocity.z * res.wallNz;
            if (dot < 0) {
              b.velocity.x = (b.velocity.x - 2 * dot * res.wallNx) * 0.72;
              b.velocity.z = (b.velocity.z - 2 * dot * res.wallNz) * 0.72;
              if (b.superVolley) {
                b.superVolley = false;
                this.triggerSuperVolleyShockwave(b.position, cameraRig, feel, world);
              } else {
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
          }

          if (!b.isGrounded && !b.tethered) {
            b.velocity.y += GRAVITY * simDt;
            b.position.y += b.velocity.y * simDt;
          }

          const floor = world.findSupportingFloor(b.position.x, b.position.z, b.position.y + 0.52, 1.1);
          if (floor && floor.y >= MIN_SAFE_LAND_Y) {
            if (b.position.y <= floor.y + 0.08 && b.velocity.y <= 0) {
              b.position.y = floor.y;
              b.velocity.y = 0;
              b.isGrounded = true;
            } else if (b.isGrounded && b.position.y - floor.y <= 0.85) {
              b.position.y = floor.y;
            } else if (!b.tethered) {
              b.isGrounded = false;
            }
          } else if (!b.tethered) {
            b.isGrounded = false;
          }

          if (!b.tethered) {
            const drag = b.isGrounded ? 4.4 : 0.75;
            const damp = Math.exp(-drag * simDt);
            b.velocity.x *= damp;
            b.velocity.z *= damp;
          }

          b.mesh.rotation.z -= b.velocity.x * simDt * 1.9;
          b.mesh.rotation.x += b.velocity.z * simDt * 1.9;

          // Monster Bowling when boulder is launched OR swung as a Morningstar Tether-Flail!
          const isLethal = (b.lethalTimer > 0 && hSpeed > 4.8) || (b.tethered && hSpeed > 5.2);
          if (isLethal) {
            for (const e of this.enemies) {
              if (e.dead || b.hitIds.has(e.id)) continue;
              const dx = e.position.x - b.position.x;
              const dz = e.position.z - b.position.z;
              const dy = Math.abs(e.position.y - b.position.y);
              const dist = Math.hypot(dx, dz);
              if (dist < b.radius + e.radius + 0.24 && dy < 1.75) {
                b.hitIds.add(e.id);
                const dirX = b.velocity.x / (hSpeed || 1);
                const dirZ = b.velocity.z / (hSpeed || 1);
                e.hp -= b.superVolley ? 52 : 36;
                e.hitFlashTimer = 0.14;
                e.squash = 0.36;
                const launch = b.superVolley ? 19.5 : 15.5;
                e.velocity.set(dirX * launch, b.superVolley ? 6.0 : 4.8, dirZ * launch);
                e.isGrounded = false;
                e.state = 'knockback';
                e.knockbackTimer = 0.54;
                e.staggerTimer = 2.0;

                if (b.superVolley) {
                  b.superVolley = false;
                  this.triggerSuperVolleyShockwave(e.position, cameraRig, feel, world);
                } else {
                  sfx.playBowlingClash();
                  feel.triggerHitstop(0.06);
                  feel.spawnImpactFlash(
                    e.position.clone().add(new THREE.Vector3(0, 0.8, 0)),
                    cameraRig.heading,
                    1.35,
                    0xfff0d4
                  );
                  cameraRig.kickDirectional(dirX, 0, dirZ, 3.2, 0.2);
                }

                if (e.hp <= 0) {
                  this.defeatEnemy(e, feel, world);
                }
              }
            }
          }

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
            b.tethered = false;
            b.superVolley = false;
            b.lethalTimer = 0;
          }
        }

        b.mesh.position.set(b.position.x, b.position.y + 0.42, b.position.z);
        const bFloor = world.findSupportingFloor(b.position.x, b.position.z, b.position.y + 0.4, 1.1);
        const sy = bFloor ? bFloor.y : b.position.y;
        b.shadow.position.set(b.position.x, sy + 0.025, b.position.z);
      }
    }

    // 5. Count active attackers for organic pack pacing
    let activeAttackers = 0;
    for (const e of this.enemies) {
      if (!e.dead && (e.state === 'windup' || e.state === 'attack_active')) {
        activeAttackers++;
      }
    }

    // 6. Step Live Monsters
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

    // 7. Gentle enemy separation
    if (simDt > 0) {
      for (let i = 0; i < this.enemies.length; i++) {
        const a = this.enemies[i];
        if (a.state === 'knockback' || a.state === 'tethered') continue;
        for (let j = i + 1; j < this.enemies.length; j++) {
          const b = this.enemies[j];
          if (b.state === 'knockback' || b.state === 'tethered') continue;
          const dx = b.position.x - a.position.x;
          const dz = b.position.z - a.position.z;
          const dy = Math.abs(b.position.y - a.position.y);
          if (dy > 1.5) continue;
          const minDist = a.radius + b.radius + 0.16;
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

      // 8. Respawn cleared zones gently when player moves away
      for (const z of this.spawnZones) {
        const hasNearbyAlive = this.enemies.some(
          (e) => Math.hypot(e.position.x - z.x, e.position.z - z.z) < 11.5
        );
        if (!hasNearbyAlive) {
          const playerDist = Math.hypot(playerPos.x - z.x, playerPos.z - z.z);
          if (playerDist > 12.5) {
            z.respawnTimer += simDt;
            if (z.respawnTimer >= 10.5) {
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
      e.strafeSwitchTimer = 1.5 + Math.random() * 1.7;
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
    if (e.tetherBashCooldown > 0) {
      e.tetherBashCooldown = Math.max(0, e.tetherBashCooldown - dt);
    }

    if (e.state === 'tethered') {
      // Velocity driven live by CharacterEntity's rope orbit / lasso / rodeo physics!
      const hSpd = Math.hypot(e.velocity.x, e.velocity.z);
      if (e.tetherBashCooldown <= 0) {
        e.alreadyBowledIds.clear();
        e.wallSplattedThisFlight = false;
      }
      if (hSpd > 5.5) {
        this.checkMonsterBowling(e, hSpd, cameraRig, feel, world);
        if (e.isGrounded && Math.random() < dt * 26) {
          feel.spawnParticles({
            pos: e.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
            count: 1,
            color: 0x8c7d65,
            speedMin: 0.8,
            speedMax: 2.2,
            scale: 0.65,
            life: 0.26,
          });
        }
      }
    } else if (e.state === 'knockback') {
      e.knockbackTimer -= dt;
      const damp = Math.exp(-(e.isGrounded ? 6.0 : 1.05) * dt);
      e.velocity.x *= damp;
      e.velocity.z *= damp;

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

      if (hSpd > 5.6) {
        this.checkMonsterBowling(e, hSpd, cameraRig, feel, world);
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
      if (e.stateTimer > 0.18) {
        e.facingX = THREE.MathUtils.lerp(e.facingX, dirToPlayerX, 1 - Math.exp(-9 * dt));
        e.facingZ = THREE.MathUtils.lerp(e.facingZ, dirToPlayerZ, 1 - Math.exp(-9 * dt));
        const fLen = Math.hypot(e.facingX, e.facingZ) || 1;
        e.facingX /= fLen;
        e.facingZ /= fLen;
      } else if (!e.windupTelegraphEmitted) {
        // Crisp diegetic ground lock-in cue right before attack executes!
        e.windupTelegraphEmitted = true;
        if (e.kind === 'boar' && e.attackVariant === 'primary') {
          const from = e.position.clone().add(new THREE.Vector3(0, 0.14, 0));
          const to = from.clone().add(new THREE.Vector3(e.facingX * 4.4, 0, e.facingZ * 4.4));
          feel.spawnStreak(from, to, 0xe8d9be, 0.75, 0.22);
        } else if (e.attackVariant === 'stomp' || e.attackVariant === 'leap') {
          feel.spawnShockRing(
            e.position.clone().add(new THREE.Vector3(0, 0.04, 0)),
            new THREE.Vector3(0, 1, 0),
            1.65,
            0.35,
            0xffa868,
            0.22
          );
        }
      }
      e.velocity.x *= Math.exp(-14 * dt);
      e.velocity.z *= Math.exp(-14 * dt);

      if (e.stateTimer <= 0) {
        e.state = 'attack_active';
        e.attackHitPlayerThisSwing = false;
        e.alreadyBowledIds.clear();

        if (e.kind === 'hound') {
          e.stateTimer = 0.3;
          e.velocity.set(e.facingX * 14.8, 4.8, e.facingZ * 14.8);
          e.isGrounded = false;
          e.airbornePeakY = e.position.y;
        } else if (e.kind === 'boar') {
          if (e.attackVariant === 'stomp') {
            e.stateTimer = 0.24;
            e.velocity.set(0, 0, 0);
            e.squash = 0.4;
            this.spawnGroundShockwave(e.position, 4.4, 7.6, 0xe87b4c);
            cameraRig.kickDirectional(0, -1, 0, 2.2, 0.14);
          } else {
            e.stateTimer = 0.66;
            e.velocity.set(e.facingX * 14.2, 0, e.facingZ * 14.2);
          }
        } else if (e.kind === 'spitter') {
          e.stateTimer = 0.18;
          e.velocity.set(-e.facingX * 3.8, 1.8, -e.facingZ * 3.8);
          e.isGrounded = false;
          this.spawnQuillProjectile(e, playerPos);
        } else {
          // Stalker: beak cleave OR leaping ground shockwave!
          if (e.attackVariant === 'leap') {
            e.stateTimer = 0.42;
            e.velocity.set(e.facingX * 10.5, 7.2, e.facingZ * 10.5);
            e.isGrounded = false;
            e.airbornePeakY = e.position.y;
          } else {
            e.stateTimer = 0.24;
            e.velocity.set(e.facingX * 8.2, 0, e.facingZ * 8.2);
          }
        }
      }
    } else if (e.state === 'attack_active') {
      e.stateTimer -= dt;
      if (e.kind === 'boar' && e.attackVariant === 'primary') {
        e.velocity.x = e.facingX * 14.2;
        e.velocity.z = e.facingZ * 14.2;
        // FRIENDLY-FIRE BOAR BULL-RUSH: plows through other monsters!
        this.checkMonsterBowling(e, 14.2, cameraRig, feel, world);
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
      } else if (e.kind !== 'spitter') {
        e.velocity.x *= Math.exp(-4.2 * dt);
        e.velocity.z *= Math.exp(-4.2 * dt);
      }

      if (e.kind !== 'spitter' && !(e.kind === 'boar' && e.attackVariant === 'stomp')) {
        const reachOffset = e.kind === 'stalker' ? 0.95 : 0.44;
        activeAttacks.push({
          enemy: e,
          x: e.position.x + e.facingX * reachOffset,
          y: e.position.y,
          z: e.position.z + e.facingZ * reachOffset,
          radius: e.kind === 'stalker' ? 0.95 : e.kind === 'boar' ? 0.8 : 0.65,
          dirX: e.facingX,
          dirZ: e.facingZ,
          damage: e.kind === 'stalker' ? 25 : e.kind === 'boar' ? 20 : 14,
          canClash: true,
        });
      }

      if (e.stateTimer <= 0) {
        if (e.kind === 'stalker' && e.isGrounded) {
          const beakPt = e.position
            .clone()
            .add(new THREE.Vector3(e.facingX * 1.05, 0.05, e.facingZ * 1.05));
          if (e.attackVariant === 'leap') {
            this.spawnGroundShockwave(e.position, 4.1, 7.2, 0xe8d0a4);
          } else {
            feel.spawnShockRing(beakPt, new THREE.Vector3(0, 1, 0), 0.2, 1.35, 0xd8ceb8, 0.2);
            sfx.playLand(7.0);
          }
        }
        // Hound agile feint-backhop if it whiffed! (Invites Hook-Yank!)
        if (e.kind === 'hound' && !e.attackHitPlayerThisSwing && e.isGrounded) {
          e.velocity.set(-dirToPlayerX * 6.8, 3.4, -dirToPlayerZ * 6.8);
          e.isGrounded = false;
        }
        e.state = 'recover';
        e.stateTimer = e.kind === 'boar' ? 0.54 : e.kind === 'spitter' ? 0.6 : 0.42;
        e.attackCooldown =
          e.kind === 'hound' ? 1.05 : e.kind === 'spitter' ? 1.85 : 1.45;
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
      const aggroRange = e.kind === 'spitter' ? 16.5 : 14.0;
      if (distToPlayer < aggroRange && Math.abs(toPlayerY) < 5.5) {
        e.state = 'stalk';
        e.facingX = dirToPlayerX;
        e.facingZ = dirToPlayerZ;

        const preferredRange =
          e.kind === 'spitter'
            ? 7.2
            : e.kind === 'boar'
            ? 4.2
            : e.kind === 'hound'
            ? 2.8
            : 2.6;
        const triggerRange =
          e.kind === 'spitter'
            ? 12.2
            : e.kind === 'boar'
            ? 6.4
            : e.kind === 'hound'
            ? 3.9
            : 4.0;

        const perpX = -dirToPlayerZ * e.strafeSign;
        const perpZ = dirToPlayerX * e.strafeSign;
        const radialWeight =
          distToPlayer > preferredRange + 0.7
            ? 1.0
            : distToPlayer < preferredRange - 0.9
            ? e.kind === 'spitter'
              ? -0.95
              : -0.45
            : 0.15;
        const strafeWeight = e.kind === 'hound' ? 0.85 : e.kind === 'spitter' ? 0.65 : 0.42;

        let moveX = dirToPlayerX * radialWeight + perpX * strafeWeight;
        let moveZ = dirToPlayerZ * radialWeight + perpZ * strafeWeight;
        const mLen = Math.hypot(moveX, moveZ) || 1;
        moveX /= mLen;
        moveZ /= mLen;

        const moveSpd =
          e.kind === 'hound' ? 5.4 : e.kind === 'spitter' ? 4.3 : e.kind === 'boar' ? 4.2 : 3.9;
        const alpha = 1 - Math.exp(-10 * dt);
        e.velocity.x = THREE.MathUtils.lerp(e.velocity.x, moveX * moveSpd, alpha);
        e.velocity.z = THREE.MathUtils.lerp(e.velocity.z, moveZ * moveSpd, alpha);

        const maxVerticalTrigger = e.kind === 'spitter' ? 4.5 : 1.75;
        if (
          distToPlayer <= triggerRange &&
          Math.abs(toPlayerY) < maxVerticalTrigger &&
          e.attackCooldown <= 0 &&
          activeAttackers < 2
        ) {
          e.state = 'windup';
          e.attackVariant = 'primary';
          e.windupTelegraphEmitted = false;

          if (e.kind === 'boar' && distToPlayer < 3.4 && (e.hp < e.maxHp * 0.65 || Math.random() < 0.32)) {
            e.attackVariant = 'stomp';
            e.stateTimer = 0.56;
          } else if (e.kind === 'stalker' && distToPlayer > 2.4 && Math.random() < 0.42) {
            e.attackVariant = 'leap';
            e.stateTimer = 0.54;
          } else {
            e.stateTimer =
              e.kind === 'hound'
                ? 0.36
                : e.kind === 'spitter'
                ? 0.52
                : e.kind === 'boar'
                ? 0.52
                : 0.5;
          }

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
    const allowCliffLaunch = e.state === 'knockback' || e.state === 'tethered' || !e.isGrounded;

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

      if (res.hitWall) {
        const intoWallDot = -(e.velocity.x * res.wallNx + e.velocity.z * res.wallNz);
        if (
          (e.state === 'knockback' || e.state === 'tethered') &&
          !e.wallSplattedThisFlight &&
          intoWallDot > 5.6
        ) {
          e.wallSplattedThisFlight = true;
          if (e.state === 'tethered') {
            e.tetherBashCooldown = 0.34;
          }
          e.hp -= 28;
          e.hitFlashTimer = 0.14;
          e.squash = 0.44;
          e.velocity.x = res.wallNx * 3.8;
          e.velocity.z = res.wallNz * 3.8;
          e.velocity.y = Math.max(e.velocity.y, 2.8);
          if (e.state !== 'tethered') {
            e.applyStagger(2.35, 0.42);
          }

          const wallPoint = new THREE.Vector3(
            res.x - res.wallNx * e.radius * 0.85,
            e.position.y + e.height * 0.5,
            res.z - res.wallNz * e.radius * 0.85
          );
          const wallNormal = new THREE.Vector3(res.wallNx, 0, res.wallNz);

          feel.triggerHitstop(0.068);
          feel.spawnShockRing(wallPoint, wallNormal, 0.25, 1.9, 0xe8dfc8, 0.24);
          feel.spawnImpactFlash(wallPoint, cameraRig.heading, 1.38, 0xfff2da);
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
          cameraRig.kickDirectional(-res.wallNx, 0, -res.wallNz, 3.8, 0.26);

          if (e.hp <= 0) {
            this.defeatEnemy(e, feel, world);
            return activeAttackers;
          }
        } else if (e.kind === 'boar' && e.state === 'attack_active' && intoWallDot > 6.2) {
          // MATADOR SELF-BONK!
          e.velocity.set(res.wallNx * 4.5, 3.5, res.wallNz * 4.5);
          e.isGrounded = false;
          e.hp -= 22;
          e.hitFlashTimer = 0.14;
          e.applyStagger(2.8, 0.4);

          const bonkPt = new THREE.Vector3(
            res.x - res.wallNx * e.radius,
            e.position.y + 0.75,
            res.z - res.wallNz * e.radius
          );
          feel.triggerHitstop(0.065);
          feel.spawnShockRing(
            bonkPt,
            new THREE.Vector3(res.wallNx, 0, res.wallNz),
            0.25,
            1.75,
            0xe8dfc8,
            0.24
          );
          feel.spawnParticles({
            pos: bonkPt,
            count: 10,
            color: 0x696760,
            speedMin: 2.0,
            speedMax: 6.2,
            scale: 0.85,
          });
          sfx.playWallSplat();
          cameraRig.kickDirectional(-res.wallNx, 0, -res.wallNz, 3.3, 0.22);
        }
      }

      if (allowCliffLaunch) {
        e.position.x = res.x;
        e.position.z = res.z;
      } else {
        const nextFloor = world.findSupportingFloor(res.x, res.z, e.position.y + 0.55, e.height);
        if (
          nextFloor &&
          nextFloor.y >= MIN_SAFE_LAND_Y &&
          e.position.y - nextFloor.y <= 1.25
        ) {
          e.position.x = res.x;
          e.position.z = res.z;
        } else if (horizSpeed > 0.2) {
          e.strafeSign = -e.strafeSign;
          e.velocity.x *= -0.25;
          e.velocity.z *= -0.25;
        }
      }
    }

    // =====================================================================
    // VERTICAL GRAVITY, AIR-SPIKE CRATERS, HIGH-CLIFF FALLS & OCEAN RING-OUTS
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

        // Stalker Leap-Slam lands with a jumpable shockwave!
        if (e.kind === 'stalker' && e.state === 'attack_active' && e.attackVariant === 'leap') {
          this.spawnGroundShockwave(e.position, 4.1, 7.2, 0xe8d0a4);
          cameraRig.kickDirectional(0, -1, 0, 2.4, 0.16);
        } else if (e.airSpiked || fallHeight > 2.25) {
          const isSpike = e.airSpiked;
          e.airSpiked = false;
          const fallDmg = isSpike ? 22 : Math.round((fallHeight - 1.4) * 13);
          e.hp -= fallDmg;
          e.hitFlashTimer = 0.13;
          e.applyStagger(2.1, 0.42);
          sfx.playPlungeSlam(isSpike ? 1.05 : 0.85);
          feel.spawnShockRing(
            e.position.clone(),
            new THREE.Vector3(0, 1, 0),
            0.25,
            isSpike ? 2.4 : 1.75,
            isSpike ? 0xffcb90 : 0xd8ccb4,
            0.26
          );
          feel.spawnParticles({
            pos: e.position.clone().add(new THREE.Vector3(0, 0.15, 0)),
            count: isSpike ? 12 : 8,
            color: 0x7c725e,
            speedMin: 2.0,
            speedMax: 5.8,
            scale: 0.85,
          });
          cameraRig.kickDirectional(0, -1, 0, isSpike ? 3.0 : 2.2, 0.16);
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

    // Ring-out into surrounding dark ocean!
    if (e.position.y <= WATER_SURFACE_Y) {
      sfx.playWaterSplash();
      const splashPos = new THREE.Vector3(e.position.x, WATER_SURFACE_Y + 0.04, e.position.z);
      feel.spawnShockRing(splashPos, new THREE.Vector3(0, 1, 0), 0.3, 2.5, 0xe4ecee, 0.38);
      feel.spawnShockRing(splashPos, new THREE.Vector3(0, 1, 0), 0.15, 1.4, 0xffffff, 0.26);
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

  private checkMonsterBowling(
    e: EnemyEntity,
    hSpd: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): void {
    for (const other of this.enemies) {
      if (other === e || other.dead || e.alreadyBowledIds.has(other.id)) continue;
      const bx = other.position.x - e.position.x;
      const bz = other.position.z - e.position.z;
      const by = Math.abs(other.position.y - e.position.y);
      const bDist = Math.hypot(bx, bz);

      if (bDist < e.radius + other.radius + 0.2 && by < 1.65) {
        e.alreadyBowledIds.add(other.id);
        const nx = bDist > 0.01 ? bx / bDist : e.velocity.x / (hSpd || 1);
        const nz = bDist > 0.01 ? bz / bDist : e.velocity.z / (hSpd || 1);

        const transferSpd = Math.max(10.0, hSpd * 0.85) / Math.sqrt(other.mass);
        other.velocity.set(nx * transferSpd, 4.2, nz * transferSpd);
        other.isGrounded = false;
        other.airbornePeakY = other.position.y;
        other.state = 'knockback';
        other.knockbackTimer = 0.42;
        other.staggerTimer = 1.65;
        other.hp -= 24;
        other.hitFlashTimer = 0.12;
        other.squash = 0.32;

        if (e.state !== 'attack_active') {
          e.hp -= 10;
          if (e.state === 'tethered') {
            e.tetherBashCooldown = 0.3;
          } else {
            e.velocity.x *= 0.5;
            e.velocity.z *= 0.5;
          }
        }

        const mid = e.position
          .clone()
          .lerp(other.position, 0.5)
          .add(new THREE.Vector3(0, 0.85, 0));
        feel.triggerHitstop(0.055);
        feel.spawnImpactFlash(mid, cameraRig.heading, 1.3, 0xfff0d0);
        feel.spawnParticles({
          pos: mid,
          count: 8,
          color: 0x242220,
          speedMin: 2.0,
          speedMax: 6.5,
          scale: 0.85,
        });
        sfx.playBowlingClash();
        cameraRig.kickDirectional(nx, 0, nz, 2.7, 0.16);

        if (other.hp <= 0) {
          this.defeatEnemy(other, feel, world);
        }
      }
    }
  }

  public dispose(): void {
    this.enemies.forEach((e) => e.dispose(this.scene));
    this.projectiles.forEach((p) => {
      this.scene.remove(p.mesh);
      p.mat.dispose();
    });
    this.shockwaves.forEach((w) => {
      this.scene.remove(w.mesh);
      w.mat.dispose();
    });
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
    const bodyFill = wear === 'tattered' ? '#2c2725' : '#232220';
    const maneFill = '#191816';
    const baseY = 236;
    const stride = pose === 'move' ? 22 : pose === 'lunge' ? 34 : pose === 'windup' ? -14 : 0;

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

    const hunchY = pose === 'windup' ? 156 : 142;
    ctx.fillStyle = bodyFill;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(46, 178);
    ctx.lineTo(32, 156);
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

    const jawOpen = pose === 'windup' ? 18 : pose === 'lunge' ? 26 : 6;
    ctx.fillStyle = maneFill;
    ctx.beginPath();
    ctx.moveTo(156, 132);
    ctx.lineTo(176, 96);
    ctx.lineTo(192, 122);
    ctx.lineTo(236, 134 - jawOpen * 0.5);
    ctx.lineTo(190, 156);
    ctx.lineTo(232, 166 + jawOpen * 0.6);
    ctx.lineTo(168, 182);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = bone;
    for (const fx of [198, 214, 226]) {
      ctx.beginPath();
      ctx.moveTo(fx - 5, 142 - jawOpen * 0.3);
      ctx.lineTo(fx, 154);
      ctx.lineTo(fx + 5, 142 - jawOpen * 0.3);
      ctx.fill();
    }

    ctx.fillStyle = pose === 'stagger' ? bone : pose === 'windup' ? '#fff3d6' : crimson;
    ctx.beginPath();
    ctx.ellipse(190, 134, 8, pose === 'stagger' ? 3 : 9, -0.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'boar') {
    const hide = wear === 'tattered' ? '#4a3d33' : '#57483b';
    const armor = '#8f8470';
    const baseY = 238;
    const step = pose === 'move' ? 18 : pose === 'lunge' ? 26 : 0;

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

    ctx.fillStyle = bone;
    ctx.beginPath();
    ctx.moveTo(206, 178 + headDip * 0.5);
    ctx.quadraticCurveTo(246, 172 + headDip * 0.4, 244, 126 + headDip * 0.3);
    ctx.quadraticCurveTo(230, 154 + headDip * 0.4, 198, 164 + headDip * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pose === 'windup' ? '#fff4d4' : '#faf4e6';
    ctx.beginPath();
    ctx.arc(196, 144 + headDip, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(198, 145 + headDip, 3.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'spitter') {
    // Hunched Klei-inspired Bristle-Quill Spitter (spiny arachnid-urchin facing +X!)
    const shell = wear === 'tattered' ? '#465242' : '#3a4638';
    const baseY = 236;
    const skitter = pose === 'move' ? 14 : pose === 'windup' ? -10 : 0;

    // 4 spindly arachnid legs
    ctx.strokeStyle = ink;
    ctx.lineWidth = 9;
    for (const [hx, hy, kx, ky, fx] of [
      [88, 178, 56, 166, 46 - skitter],
      [110, 182, 86, 188, 76 + skitter],
      [148, 182, 174, 188, 184 - skitter],
      [168, 176, 202, 164, 212 + skitter],
    ]) {
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(kx, ky);
      ctx.lineTo(fx, baseY);
      ctx.stroke();
    }

    // Spiky bone quills bristling from its back
    const puff = pose === 'windup' ? 14 : 0;
    ctx.fillStyle = bone;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    for (const [qx, qy, tx, ty] of [
      [96, 128, 66 - puff, 76 - puff],
      [120, 118, 114, 58 - puff],
      [146, 124, 164 + puff, 70 - puff],
      [76, 152, 34 - puff, 124],
    ]) {
      ctx.beginPath();
      ctx.moveTo(qx - 9, qy);
      ctx.lineTo(tx, ty);
      ctx.lineTo(qx + 9, qy + 6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Bulbous thorny carapace
    const bodyY = pose === 'windup' ? 156 : 150;
    ctx.fillStyle = shell;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.ellipse(126, bodyY, 54, 42, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Snout/Spitter Maw (+X)
    const open = pose === 'windup' || pose === 'lunge' ? 14 : 5;
    ctx.fillStyle = '#242923';
    ctx.beginPath();
    ctx.moveTo(164, bodyY - 12);
    ctx.lineTo(206, bodyY - open);
    ctx.lineTo(194, bodyY + 4);
    ctx.lineTo(206, bodyY + open + 6);
    ctx.lineTo(164, bodyY + 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Cluster of 3 beady yellow-bone spider eyes!
    const eyeCol = pose === 'windup' ? '#ff7c4d' : '#f4e6b8';
    for (const [ex, ey, er] of [
      [152, bodyY - 10, 8.5],
      [170, bodyY - 4, 6],
      [160, bodyY + 6, 5.5],
    ]) {
      ctx.fillStyle = eyeCol;
      ctx.beginPath();
      ctx.arc(ex, ey, er, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  } else {
    // Tall Klei-inspired One-Eyed Crag-Stalker Bird
    const plumage = wear === 'tattered' ? '#363a3b' : '#2a2f32';
    const baseY = 244;
    const legLift = pose === 'windup' ? 42 : pose === 'move' ? 22 : 0;

    ctx.strokeStyle = '#756853';
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.moveTo(116, 142);
    ctx.lineTo(100, 192 - legLift * 0.5);
    ctx.lineTo(112, baseY - legLift);
    ctx.stroke();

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

    const bodyY = pose === 'windup' ? 92 : pose === 'lunge' ? 124 : 112;
    ctx.fillStyle = plumage;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.ellipse(124, bodyY, 44, 48, pose === 'lunge' ? 0.28 : 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(102, bodyY - 42);
    ctx.lineTo(92, bodyY - 74);
    ctx.lineTo(118, bodyY - 48);
    ctx.lineTo(126, bodyY - 80);
    ctx.lineTo(140, bodyY - 44);
    ctx.fill();
    ctx.stroke();

    const beakDrop = pose === 'lunge' ? 24 : pose === 'windup' ? -16 : 0;
    ctx.fillStyle = '#9c927e';
    ctx.beginPath();
    ctx.moveTo(158, bodyY - 12);
    ctx.lineTo(234, bodyY + 8 + beakDrop);
    ctx.lineTo(160, bodyY + 22);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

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
