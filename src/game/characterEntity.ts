import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CollisionWorld } from './collisionWorld';
import {
  ActiveEnemyAttack,
  EnemyEntity,
  EnemySystem,
  HookTarget3D,
  LooseBoulder,
} from './enemySystem';
import { GameFeelSystem } from './feelSystem';
import { sfx } from './soundEngine';

type FacingDir = 'front' | 'back' | 'side';
type AnimPose = 'idle' | 'stepA' | 'stepB' | 'air';

type CombatActionState =
  | 'normal'
  | 'charging'
  | 'slash_windup'
  | 'slash_active'
  | 'slash_recover'
  | 'dash_strike'
  | 'air_slash'
  | 'heavy_windup'
  | 'heavy_active'
  | 'heavy_recover'
  | 'plunge_coil'
  | 'plunge_dive'
  | 'plunge_recover'
  | 'dashing'
  | 'hook_zip'
  | 'hook_reel_strike'
  | 'hook_swing'
  | 'hurt';

type BufferedCommand = 'attack' | 'dash' | 'hook' | null;

type HookState =
  | 'idle'
  | 'outbound'
  | 'latch_decide'
  | 'latched_pull'
  | 'tether_enemy'
  | 'tether_rodeo'
  | 'tether_boulder'
  | 'tether_anchor'
  | 'retract';

const CHAR_RADIUS = 0.38;
const CHAR_HEIGHT = 1.72;
const MAX_STEP_UP = 0.54;
const MAX_WALK_DROP = 1.25;
const MIN_SAFE_LAND_Y = -0.88;
const WATER_SURFACE_Y = -1.02;
const MOVE_SPEED = 7.2;
const GRAVITY = -22.5;
const JUMP_VELOCITY = 8.05;

const MIN_CHARGE_HOLD = 0.16;
const TIER1_CHARGE_TIME = 0.3;
const FULL_CHARGE_TIME = 0.56;
const MAX_HOOK_RANGE = 11.4;
const ROPE_SEGMENTS = 14;

export class CharacterEntity {
  public readonly position = new THREE.Vector3(0, 0.6, 2.5);
  public readonly velocity = new THREE.Vector3(0, 0, 0);
  private readonly lastSafePos = new THREE.Vector3(0, 0.6, 2.5);

  public facingX = 0.5;
  public facingZ = 0.866;
  public aimX = 0.5;
  public aimZ = 0.866;

  public isGrounded = true;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private postDashVaultTimer = 0;
  private ledgeVaultActive = false;
  private airSlashUsed = false;
  private airHookHangTimer = 0;
  private skidCooldown = 0;

  private walkCycle = 0;
  private lastFootPhase = -1;
  private idleTime = 0;
  private landSquash = 0;

  // Combat State Machine
  public actionState: CombatActionState = 'normal';
  private stateTimer = 0;
  private comboIndex: 0 | 1 | 2 | 3 = 0;
  private comboResetTimer = 0;

  // Tempo Sweet-Spot & 2-Tier Charge State
  private tempoWindowActive = false;
  private tempoGlintPlayed = false;
  private currentSwingTempoBoost = false;
  private isAttackHeld = false;
  private attackHoldTime = 0;
  private chargeTickAccum = 0;
  private chargeTier1Notified = false;
  private chargeReadyNotified = false;
  private pendingChargePower = 0;
  private currentAttackIsUppercut = false;

  // Courage Surge & Diegetic Combat Flow Momentum (zero HUD!)
  public courageSurgeTimer = 0;
  private surgeParticleAccum = 0;
  private flowEnergy = 0; // 0..3 athletic combat rhythm momentum
  private flowDecayTimer = 0;
  private hookYankTempoTimer = 0;

  // Dash & Hurt Invulnerability
  private dashCooldown = 0;
  private invulnTimer = 0;
  private ghostSpawnAccum = 0;
  private dashDirX = 0;
  private dashDirZ = 1;
  private dashCounterTriggered = false;

  // Plunge Slam tracking
  private plungePeakY = 0;

  // Input Buffer
  private bufferedCmd: BufferedCommand = null;
  private bufferTimer = 0;

  // Overhauled Grappling Hook ("O Gancho") State
  private isHookHeld = false;
  private hookHoldTime = 0;
  private hookState: HookState = 'idle';
  private readonly hookPos = new THREE.Vector3();
  private readonly hookDir = new THREE.Vector3(0, 0, 1);
  private hookDist = 0;
  private hookStateTimer = 0;
  private hookCooldown = 0;
  private hookWhipPhase = 0;
  private tetherTimer = 0;
  private tetherLen = 3.2;
  private tetherStrainSoundAccum = 0;
  private tetherTension01 = 0;
  private swingAngularDir = 1;
  private readonly zipTarget = new THREE.Vector3();
  private zipIsLedgeVault = false;
  private latchedEnemy: EnemyEntity | null = null;
  private latchedBoulder: LooseBoulder | null = null;
  private pendingLatchTarget: HookTarget3D | null = null;
  private pendingLatchTimer = 0;
  private lockedHookTarget: HookTarget3D | null = null;
  public previewHookTarget: HookTarget3D | null = null;

  // Scene Hierarchy
  public readonly group = new THREE.Group();
  private readonly billboardPivot = new THREE.Group();
  private readonly spriteMesh: THREE.Mesh;
  private readonly spriteMat: THREE.MeshBasicMaterial;
  private readonly weaponPivot = new THREE.Group();
  private readonly weaponMesh: THREE.Mesh;
  private readonly weaponMat: THREE.MeshBasicMaterial;
  private readonly tipGlintMesh: THREE.Mesh;
  private readonly tipGlintMat: THREE.MeshBasicMaterial;
  private readonly shadowMesh: THREE.Mesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;

  // Dynamic Multi-Segment Physics Rope + Forged Iron Gaff Hook
  private readonly ropeSegments: THREE.Mesh[] = [];
  private readonly ropeSegGeo: THREE.CylinderGeometry;
  private readonly ropeMat: THREE.MeshBasicMaterial;
  private readonly hookHeadMesh: THREE.Mesh;
  private readonly hookHeadMat: THREE.MeshLambertMaterial;

  private readonly textures: Record<`${FacingDir}_${AnimPose}`, THREE.CanvasTexture>;
  private readonly weaponTex: THREE.CanvasTexture;
  private currentFlipX = 1;

  constructor(scene: THREE.Scene) {
    this.textures = createCharacterSpriteTextures();
    this.weaponTex = createBillhookWeaponTexture();

    const planeGeo = new THREE.PlaneGeometry(1.55, 1.92);
    planeGeo.translate(0, 0.96, 0);

    this.spriteMat = new THREE.MeshBasicMaterial({
      map: this.textures.front_idle,
      transparent: true,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
    });

    this.spriteMesh = new THREE.Mesh(planeGeo, this.spriteMat);
    this.spriteMesh.rotation.x = -0.34;
    this.billboardPivot.add(this.spriteMesh);

    const wepGeo = new THREE.PlaneGeometry(1.85, 0.72);
    wepGeo.translate(0.68, 0.04, 0);
    this.weaponMat = new THREE.MeshBasicMaterial({
      map: this.weaponTex,
      transparent: true,
      alphaTest: 0.3,
      side: THREE.DoubleSide,
    });
    this.weaponMesh = new THREE.Mesh(wepGeo, this.weaponMat);
    this.weaponPivot.position.set(0.14, 0.78, 0.08);
    this.weaponPivot.rotation.x = -0.28;
    this.weaponPivot.add(this.weaponMesh);

    const glintGeo = createSparkGlintGeometry();
    this.tipGlintMat = new THREE.MeshBasicMaterial({
      color: 0xfff8e4,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
    });
    this.tipGlintMesh = new THREE.Mesh(glintGeo, this.tipGlintMat);
    this.tipGlintMesh.position.set(1.42, 0.08, 0.05);
    this.tipGlintMesh.renderOrder = 11;
    this.weaponMesh.add(this.tipGlintMesh);

    this.billboardPivot.add(this.weaponPivot);
    this.group.add(this.billboardPivot);

    const shadowGeo = new THREE.CircleGeometry(0.46, 24);
    shadowGeo.rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.MeshBasicMaterial({
      color: 0x141615,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(shadowGeo, this.shadowMat);
    scene.add(this.shadowMesh);
    scene.add(this.group);

    // Dynamic Multi-Segment Hemp Rope (allows whip waves, catenary sag & taut bowstring vibration!)
    this.ropeSegGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.0, 5);
    this.ropeSegGeo.rotateX(Math.PI / 2);
    this.ropeSegGeo.translate(0, 0, 0.5);
    this.ropeMat = new THREE.MeshBasicMaterial({ color: 0x2a231b });
    for (let i = 0; i < ROPE_SEGMENTS; i++) {
      const seg = new THREE.Mesh(this.ropeSegGeo, this.ropeMat);
      seg.visible = false;
      scene.add(seg);
      this.ropeSegments.push(seg);
    }

    const hookGeo = new THREE.ConeGeometry(0.15, 0.38, 5);
    hookGeo.rotateX(Math.PI / 2);
    this.hookHeadMat = new THREE.MeshLambertMaterial({ color: 0xded5c2, flatShading: true });
    this.hookHeadMesh = new THREE.Mesh(hookGeo, this.hookHeadMat);
    this.hookHeadMesh.visible = false;
    scene.add(this.hookHeadMesh);
  }

  public get isTetherActive(): boolean {
    return (
      this.hookState === 'tether_enemy' ||
      this.hookState === 'tether_rodeo' ||
      this.hookState === 'tether_boulder' ||
      this.hookState === 'tether_anchor'
    );
  }

  public setAimDirection(dx: number, dz: number): void {
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      this.aimX = dx / len;
      this.aimZ = dz / len;
    }
  }

  public requestJump(): void {
    this.jumpBufferTimer = 0.16;
  }

  public onAttackPress(): void {
    this.isAttackHeld = true;
    this.attackHoldTime = 0;
    this.chargeTickAccum = 0;
    this.chargeTier1Notified = false;
    this.chargeReadyNotified = false;
    this.bufferedCmd = 'attack';
    this.bufferTimer = 0.18;
  }

  public onAttackRelease(): void {
    if (!this.isAttackHeld) return;
    this.isAttackHeld = false;

    if (this.actionState === 'charging') {
      const power = THREE.MathUtils.clamp(
        (this.attackHoldTime - MIN_CHARGE_HOLD) / (FULL_CHARGE_TIME - MIN_CHARGE_HOLD),
        0.18,
        1.0
      );
      this.startHeavySmash(power);
    }
  }

  public requestDash(): void {
    this.bufferedCmd = 'dash';
    this.bufferTimer = 0.17;
  }

  public onHookPress(): void {
    this.isHookHeld = true;
    this.hookHoldTime = 0;
    this.bufferedCmd = 'hook';
    this.bufferTimer = 0.18;
  }

  public onHookRelease(): void {
    this.isHookHeld = false;
  }

  public placeAt(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 20.0, CHAR_HEIGHT);
    const y = floor ? floor.y : 0.6;
    this.position.set(x, y, z);
    this.lastSafePos.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.actionState = 'normal';
    this.releaseTetherCleanly();
    this.updateVisuals(0.016, Math.PI / 4, world);
  }

  private releaseTetherCleanly(): void {
    if (this.latchedEnemy && this.latchedEnemy.state === 'tethered') {
      this.latchedEnemy.state = 'stagger';
      this.latchedEnemy.staggerTimer = Math.max(this.latchedEnemy.staggerTimer, 0.85);
    }
    if (this.latchedBoulder) {
      this.latchedBoulder.tethered = false;
    }
    this.latchedEnemy = null;
    this.latchedBoulder = null;
    this.pendingLatchTarget = null;
    this.hookState = 'idle';
    this.tetherTension01 = 0;
    if (this.actionState === 'hook_swing') {
      this.actionState = 'normal';
    }
  }

  private boostFlow(amount: number): void {
    this.flowEnergy = THREE.MathUtils.clamp(this.flowEnergy + amount, 0, 3.0);
    this.flowDecayTimer = 4.4;
  }

  private startComboSlash(moveDirWorldXZ: THREE.Vector2, enemies: EnemySystem): void {
    const mag = enemies.getSoftMagnetizedAim(
      this.position.x,
      this.position.y,
      this.position.z,
      this.aimX,
      this.aimZ,
      4.4
    );
    this.facingX = mag.x;
    this.facingZ = mag.z;

    // Instant zero-windup Grand-Slam Home-Run when Courage Surge is active!
    if (this.courageSurgeTimer > 0) {
      this.courageSurgeTimer = 0;
      this.startHeavySmash(1.0, true);
      return;
    }

    const hitSweetSpot = this.tempoWindowActive || this.hookYankTempoTimer > 0;
    this.currentSwingTempoBoost = hitSweetSpot;
    this.tempoWindowActive = false;
    this.hookYankTempoTimer = 0;

    if (this.comboResetTimer <= 0 && this.actionState === 'normal') {
      this.comboIndex = 0;
    }

    // Unlock 4th Whirling Execution Cleave ONLY if Hit 2 (3rd hit) nailed Tempo Sweet-Spot!
    if (this.comboIndex === 3 && !hitSweetSpot) {
      this.comboIndex = 0;
    }

    this.actionState = 'slash_windup';
    const flowSpeedup = 1 - Math.min(0.14, this.flowEnergy * 0.046);
    const baseWindup =
      (this.comboIndex === 3 ? 0.08 : this.comboIndex === 2 ? 0.072 : 0.048) * flowSpeedup;
    this.stateTimer = hitSweetSpot ? baseWindup * 0.62 : baseWindup;
    this.currentAttackIsUppercut = this.comboIndex === 2;
    this.landSquash = this.currentAttackIsUppercut ? 0.2 : 0.12;

    // Store subtle directional footwork bias in velocity right during windup
    if (moveDirWorldXZ.lengthSq() > 0.05) {
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDirWorldXZ.x * 5.2, 0.5);
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDirWorldXZ.y * 5.2, 0.5);
    }
  }

  private startDashStrike(
    cameraRig: DontStarveCameraRig,
    enemies: EnemySystem,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): void {
    const mag = enemies.getSoftMagnetizedAim(
      this.position.x,
      this.position.y,
      this.position.z,
      this.aimX,
      this.aimZ,
      4.4
    );
    this.facingX = mag.x;
    this.facingZ = mag.z;
    this.actionState = 'dash_strike';
    this.stateTimer = 0.16;
    this.comboIndex = 1; // Chains directly into Hit 2 Cross-Cut!
    this.comboResetTimer = 0.58;
    this.tempoWindowActive = false;
    this.ledgeVaultActive = true;

    // Fast low skewer-slide impulse!
    this.velocity.x = this.facingX * 15.8;
    this.velocity.z = this.facingZ * 15.8;
    this.landSquash = 0.24;

    sfx.playSwing(1, true, false);
    const origin = this.position.clone().add(new THREE.Vector3(this.facingX * 0.45, 0.72, this.facingZ * 0.45));
    feel.spawnSlashArc({
      origin,
      dirX: this.facingX,
      dirZ: this.facingZ,
      radius: 2.45,
      arcAngle: Math.PI * 0.85,
      swingDir: 1,
      tiltZ: -0.06,
      color: 0xffdfbc,
      duration: 0.14,
    });
    feel.spawnStreak(
      this.position.clone().add(new THREE.Vector3(0, 0.72, 0)),
      origin.clone().add(new THREE.Vector3(this.facingX * 2.1, 0, this.facingZ * 2.1)),
      0xfff0d6,
      0.9,
      0.13
    );

    const res = enemies.applyPlayerStrike(
      {
        originX: this.position.x,
        originY: this.position.y,
        originZ: this.position.z,
        dirX: this.facingX,
        dirZ: this.facingZ,
        reach: 2.65,
        cosHalfArc: 0.15,
        damage: 20,
        knockback: 9.2,
        liftY: 2.2,
        heavyBreakGuard: false,
        ignoreArmor: true, // Low flank-skewer slides right under Boar's horn-guard!
        isTempoBoost: true,
        isHomeRun: false,
        hitstop: 0.048,
      },
      cameraRig,
      feel,
      world
    );

    if (res.clashedAttack || res.deflectedProjectile) {
      this.grantCourageSurge(feel, true);
    }
  }

  private startAirSlash(
    cameraRig: DontStarveCameraRig,
    enemies: EnemySystem,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): void {
    this.airSlashUsed = true;
    this.facingX = this.aimX;
    this.facingZ = this.aimZ;
    this.actionState = 'air_slash';
    this.stateTimer = 0.16;

    // Tactile Air-Hang stall!
    this.velocity.y = Math.max(this.velocity.y * 0.4, 3.6);
    this.velocity.x = this.velocity.x * 0.65 + this.facingX * 4.5;
    this.velocity.z = this.velocity.z * 0.65 + this.facingZ * 4.5;
    this.landSquash = -0.18;

    sfx.playAirSlash();
    feel.spawnSlashArc({
      origin: this.position.clone().add(new THREE.Vector3(0, 0.85, 0)),
      dirX: this.facingX,
      dirZ: this.facingZ,
      radius: 2.38,
      arcAngle: Math.PI * 1.65,
      swingDir: 1,
      tiltX: 0.24,
      color: 0xf4ead6,
      duration: 0.15,
    });

    const res = enemies.applyPlayerStrike(
      {
        originX: this.position.x,
        originY: this.position.y,
        originZ: this.position.z,
        dirX: this.facingX,
        dirZ: this.facingZ,
        reach: 2.5,
        cosHalfArc: -0.55,
        damage: 18,
        knockback: 7.4,
        liftY: 5.4, // Keeps juggled foes suspended for follow-up Air-Spike or Plunge!
        heavyBreakGuard: false,
        isTempoBoost: true,
        isHomeRun: false,
        isAirSlash: true,
        hitstop: 0.048,
      },
      cameraRig,
      feel,
      world
    );

    if (res.hitAirborneEnemy || res.hitAnyEnemy) {
      // Extra hang-lift when connecting an aerial juggle!
      this.velocity.y = Math.max(this.velocity.y, 4.6);
    }
    if (res.clashedAttack || res.deflectedProjectile) {
      this.grantCourageSurge(feel, true);
    }
  }

  private startHeavySmash(power01: number, instantFromSurge = false): void {
    this.pendingChargePower = power01;
    this.facingX = this.aimX;
    this.facingZ = this.aimZ;
    this.actionState = 'heavy_windup';
    this.stateTimer = instantFromSurge ? 0.024 : 0.052;
    this.landSquash = -0.18;
  }

  private startPlungeSlam(): void {
    this.facingX = this.aimX;
    this.facingZ = this.aimZ;
    this.actionState = 'plunge_coil';
    this.stateTimer = 0.072;
    this.plungePeakY = this.position.y;
    this.velocity.set(this.facingX * 5.6, 2.4, this.facingZ * 5.6);
    this.landSquash = -0.22;
    sfx.playJump(true);
  }

  private startDash(
    moveDirWorldXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    enemies: EnemySystem,
    feel: GameFeelSystem
  ): void {
    const cameraHeading = cameraRig.heading;
    if (moveDirWorldXZ.lengthSq() > 0.04) {
      const len = moveDirWorldXZ.length();
      this.dashDirX = moveDirWorldXZ.x / len;
      this.dashDirZ = moveDirWorldXZ.y / len;
    } else {
      this.dashDirX = this.aimX;
      this.dashDirZ = this.aimZ;
    }

    // WHIPLASH TETHER-DASH: Dashing while tethered to an enemy/boulder whip-slingshots them violently!
    if (this.hookState === 'tether_enemy' && this.latchedEnemy && !this.latchedEnemy.dead) {
      const whipX = this.aimX * 0.65 - this.dashDirX * 0.35;
      const whipZ = this.aimZ * 0.65 - this.dashDirZ * 0.35;
      const wLen = Math.hypot(whipX, whipZ) || 1;
      enemies.whipThrowTetheredEnemy(
        this.latchedEnemy,
        whipX / wLen,
        whipZ / wLen,
        1.15,
        cameraRig,
        feel
      );
      this.boostFlow(0.75);
      this.latchedEnemy = null;
      this.hookState = 'idle';
      this.tetherTension01 = 0;
    } else if (this.hookState === 'tether_boulder' && this.latchedBoulder) {
      enemies.whipThrowTetheredBoulder(
        this.latchedBoulder,
        this.aimX,
        this.aimZ,
        1.15,
        cameraRig,
        feel
      );
      this.boostFlow(0.75);
      this.latchedBoulder = null;
      this.hookState = 'idle';
      this.tetherTension01 = 0;
    } else if (this.isTetherActive || this.hookState === 'latch_decide') {
      this.releaseTetherCleanly();
    }

    this.facingX = this.dashDirX;
    this.facingZ = this.dashDirZ;
    this.actionState = 'dashing';
    this.stateTimer = 0.19;
    this.dashCooldown = Math.max(0.24, 0.34 - this.flowEnergy * 0.032);
    this.invulnTimer = Math.max(this.invulnTimer, 0.25);
    this.dashCounterTriggered = false;
    this.tempoWindowActive = false;
    this.ledgeVaultActive = true;

    this.velocity.x = this.dashDirX * 17.0;
    this.velocity.z = this.dashDirZ * 17.0;
    this.landSquash = 0.22;
    this.ghostSpawnAccum = 0;

    sfx.playDash();
    if (this.spriteMat.map) {
      feel.spawnPaperGhost(
        this.position,
        cameraHeading,
        this.spriteMat.map,
        this.currentFlipX,
        0xe6dcc6,
        0.18
      );
    }
    feel.spawnParticles({
      pos: this.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
      count: 6,
      color: 0x8a7d67,
      speedMin: 1.5,
      speedMax: 4.4,
      dirBias: new THREE.Vector3(-this.dashDirX, 0.2, -this.dashDirZ),
      scale: 0.75,
      life: 0.28,
    });
  }

  private castRopeHook(enemies: EnemySystem, world: CollisionWorld): void {
    const handOrigin = new THREE.Vector3(
      this.position.x,
      this.position.y + 0.88,
      this.position.z
    );

    // Lock smart 3D target (or fall back to cursor horizontal ray)
    const target = enemies.findHookTarget3D(
      handOrigin.x,
      handOrigin.y,
      handOrigin.z,
      this.aimX,
      this.aimZ,
      MAX_HOOK_RANGE,
      world
    );
    this.lockedHookTarget = target;

    if (target) {
      const diff = new THREE.Vector3().subVectors(target.point, handOrigin);
      const len = diff.length() || 1;
      this.hookDir.copy(diff).divideScalar(len);
      const hLen = Math.hypot(diff.x, diff.z) || 1;
      this.facingX = diff.x / hLen;
      this.facingZ = diff.z / hLen;
    } else {
      this.facingX = this.aimX;
      this.facingZ = this.aimZ;
      this.hookDir.set(this.aimX, 0.04, this.aimZ).normalize();
    }

    this.hookState = 'outbound';
    this.hookDist = 0.45;
    this.hookWhipPhase = 0;
    this.hookPos.copy(handOrigin).addScaledVector(this.hookDir, 0.45);
    this.hookCooldown = 0.36;
    this.latchedEnemy = null;
    this.latchedBoulder = null;

    // Brief graceful Air-Hang when casting hook mid-air!
    if (!this.isGrounded) {
      this.airHookHangTimer = 0.16;
      this.velocity.y = Math.max(this.velocity.y, 1.4);
    }

    sfx.playHookThrow();
  }

  public update(
    rawDt: number,
    simDt: number,
    moveDirWorldXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    world: CollisionWorld,
    enemies: EnemySystem,
    activeEnemyAttacks: ActiveEnemyAttack[],
    feel: GameFeelSystem
  ): { reachedBlockedEdge: boolean } {
    let reachedBlockedEdge = false;
    const cameraHeading = cameraRig.heading;

    if (this.isAttackHeld && simDt > 0) {
      this.attackHoldTime += simDt;
    }
    if (this.isHookHeld && simDt > 0) {
      this.hookHoldTime += simDt;
    }

    // Always update live 3D diegetic Hook Target preview when hook is ready!
    if (this.hookState === 'idle') {
      this.previewHookTarget = enemies.findHookTarget3D(
        this.position.x,
        this.position.y + 0.88,
        this.position.z,
        this.aimX,
        this.aimZ,
        MAX_HOOK_RANGE,
        world
      );
    } else {
      this.previewHookTarget = null;
    }

    if (simDt <= 0) {
      this.updateRopeVisuals(rawDt);
      this.updateVisuals(rawDt, cameraHeading, world);
      return { reachedBlockedEdge: false };
    }

    const dt = simDt;

    // Cooldowns & timers
    this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    this.hookCooldown = Math.max(0, this.hookCooldown - dt);
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.comboResetTimer = Math.max(0, this.comboResetTimer - dt);
    this.postDashVaultTimer = Math.max(0, this.postDashVaultTimer - dt);
    this.airHookHangTimer = Math.max(0, this.airHookHangTimer - dt);
    this.skidCooldown = Math.max(0, this.skidCooldown - dt);
    this.hookYankTempoTimer = Math.max(0, this.hookYankTempoTimer - dt);

    if (this.flowDecayTimer > 0) {
      this.flowDecayTimer = Math.max(0, this.flowDecayTimer - dt);
    } else if (this.flowEnergy > 0) {
      this.flowEnergy = Math.max(0, this.flowEnergy - dt * 0.65);
    }

    if (this.courageSurgeTimer > 0) {
      this.courageSurgeTimer = Math.max(0, this.courageSurgeTimer - dt);
      this.surgeParticleAccum += dt;
      if (this.surgeParticleAccum > 0.065) {
        this.surgeParticleAccum = 0;
        feel.spawnParticles({
          pos: this.position.clone().add(new THREE.Vector3(0, 0.9, 0)),
          count: 1,
          color: 0xe66e46,
          speedMin: 0.6,
          speedMax: 1.7,
          upMin: 1.4,
          upMax: 3.0,
          scale: 0.62,
          life: 0.28,
        });
      }
    }

    if (this.bufferTimer > 0) {
      this.bufferTimer = Math.max(0, this.bufferTimer - dt);
      if (this.bufferTimer <= 0) {
        this.bufferedCmd = null;
      }
    }

    if (this.isGrounded) {
      this.coyoteTimer = 0.13;
      this.airSlashUsed = false;
      if (
        this.actionState !== 'dashing' &&
        this.actionState !== 'dash_strike' &&
        this.actionState !== 'hook_zip' &&
        this.actionState !== 'hook_reel_strike' &&
        this.actionState !== 'hook_swing'
      ) {
        this.ledgeVaultActive = false;
      }
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // Dynamic camera framing: slightly wider view when airborne high OR spinning a tether!
    const groundBelowY = this.findGroundBelowY(world);
    const heightOffGround = Math.max(0, this.position.y - groundBelowY);
    const desiredDynZoom = this.isTetherActive
      ? 0.085
      : heightOffGround > 1.4
      ? Math.min(0.11, (heightOffGround - 1.2) * 0.035)
      : 0;
    cameraRig.setDynamicZoomOffset(desiredDynZoom);

    // =====================================================================
    // 1. CONSUME BUFFERED COMMANDS WITH EXPRESSIVE CANCEL & TETHER SYNERGY
    // =====================================================================

    // A) DASH cancels almost anything!
    if (
      this.bufferedCmd === 'dash' &&
      this.dashCooldown <= 0 &&
      this.actionState !== 'dashing' &&
      this.actionState !== 'plunge_dive'
    ) {
      this.bufferedCmd = null;
      this.startDash(moveDirWorldXZ, cameraRig, enemies, feel);
    }

    // B) JUMP: Springboard Vault-Kick (tethered enemy), Slingshot-Launch (zip/swing), Dash-Vault Long-Jump, or Ground Jump!
    if (this.jumpBufferTimer > 0) {
      if (
        (this.hookState === 'tether_enemy' || this.hookState === 'tether_rodeo') &&
        this.latchedEnemy &&
        !this.latchedEnemy.dead
      ) {
        // SPRINGBOARD VAULT-KICK OVER TETHERED ENEMY!
        const e = this.latchedEnemy;
        const dx = e.position.x - this.position.x;
        const dz = e.position.z - this.position.z;
        const dist = Math.hypot(dx, dz) || 1;
        const nx = dx / dist;
        const nz = dz / dist;
        enemies.springboardKickEnemy(e, nx, nz, cameraRig, feel);
        this.releaseTetherCleanly();
        this.actionState = 'normal';
        this.velocity.set(nx * 11.8, 10.2, nz * 11.8);
        this.isGrounded = false;
        this.ledgeVaultActive = true;
        this.airSlashUsed = false;
        this.jumpBufferTimer = 0;
        this.landSquash = -0.26;
      } else if (this.actionState === 'hook_zip' || this.actionState === 'hook_swing') {
        // SLINGSHOT VAULT-BOOST out of Grapple-Zip or Pendulum-Swing!
        this.releaseTetherCleanly();
        this.actionState = 'normal';
        const hSpd = Math.hypot(this.velocity.x, this.velocity.z);
        const boostDirX = hSpd > 0.5 ? this.velocity.x / hSpd : this.facingX;
        const boostDirZ = hSpd > 0.5 ? this.velocity.z / hSpd : this.facingZ;
        const carrySpd = THREE.MathUtils.clamp(hSpd * 0.92, 9.5, 16.5);
        this.velocity.set(boostDirX * carrySpd, 9.6, boostDirZ * carrySpd);
        this.isGrounded = false;
        this.ledgeVaultActive = true;
        this.airSlashUsed = false;
        this.jumpBufferTimer = 0;
        this.landSquash = -0.24;
        sfx.playJump(true);
        feel.spawnShockRing(this.position, new THREE.Vector3(0, 1, 0), 0.25, 1.4, 0xfaf0d8, 0.2);
      } else if (this.actionState === 'dashing' || this.postDashVaultTimer > 0) {
        // DASH -> JUMP VAULT LONG-JUMP!
        this.actionState = 'normal';
        this.tempoWindowActive = false;
        this.postDashVaultTimer = 0;
        this.velocity.x = this.dashDirX * 11.4;
        this.velocity.z = this.dashDirZ * 11.4;
        this.velocity.y = JUMP_VELOCITY * 1.07;
        this.isGrounded = false;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        this.ledgeVaultActive = true;
        this.landSquash = -0.24;
        sfx.playJump(true);
        feel.spawnParticles({
          pos: this.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
          count: 7,
          color: 0x9c8e74,
          speedMin: 1.8,
          speedMax: 4.5,
          scale: 0.72,
        });
      } else if (
        this.coyoteTimer > 0 &&
        (this.actionState === 'normal' ||
          this.actionState === 'charging' ||
          this.actionState === 'slash_recover' ||
          this.actionState === 'dash_strike' ||
          this.actionState === 'heavy_recover' ||
          this.actionState === 'plunge_recover')
      ) {
        this.actionState = 'normal';
        this.tempoWindowActive = false;
        this.velocity.y = JUMP_VELOCITY;
        this.isGrounded = false;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        this.ledgeVaultActive = true;
        this.landSquash = -0.2;
        sfx.playJump(false);
      }
    }

    // C) ROPE-HOOK: Castable from ground, air, recovery, OR after dash!
    if (
      this.bufferedCmd === 'hook' &&
      this.hookCooldown <= 0 &&
      this.hookState === 'idle' &&
      (this.actionState === 'normal' ||
        this.actionState === 'slash_recover' ||
        this.actionState === 'dash_strike' ||
        this.actionState === 'air_slash' ||
        this.actionState === 'heavy_recover' ||
        this.actionState === 'plunge_recover')
    ) {
      this.bufferedCmd = null;
      this.tempoWindowActive = false;
      this.actionState = 'normal';
      this.castRopeHook(enemies, world);
    }

    // D) ATTACK COMMAND: Context-Aware Expressive Combat!
    if (this.bufferedCmd === 'attack') {
      if (this.actionState === 'dashing') {
        // DASH-SKEWER SWEEP!
        this.bufferedCmd = null;
        this.startDashStrike(cameraRig, enemies, feel, world);
      } else if (
        (this.hookState === 'tether_enemy' || this.hookState === 'tether_rodeo') &&
        this.latchedEnemy &&
        !this.latchedEnemy.dead
      ) {
        // REEL-IN EXECUTION CLEAVE!
        this.bufferedCmd = null;
        this.zipTarget.copy(this.latchedEnemy.position);
        this.actionState = 'hook_reel_strike';
        this.stateTimer = 0.34;
        this.ledgeVaultActive = true;
        sfx.playHookYank();
      } else if (this.hookState === 'tether_boulder' && this.latchedBoulder) {
        // INSTANT MORNINGSTAR SUPER-VOLLEY LAUNCH!
        this.bufferedCmd = null;
        const b = this.latchedBoulder;
        enemies.whipThrowTetheredBoulder(b, this.aimX, this.aimZ, 1.0, cameraRig, feel);
        this.releaseTetherCleanly();
        this.startHeavySmash(0.65, true);
      } else if (this.actionState === 'hook_zip' || this.actionState === 'hook_swing') {
        // FLYING SLINGSHOT CLEAVE!
        this.bufferedCmd = null;
        this.releaseTetherCleanly();
        this.startHeavySmash(0.88, true);
      } else if (!this.isGrounded && (this.actionState === 'normal' || this.actionState === 'air_slash')) {
        // AIR-SLASH vs METEOR PLUNGE SLAM!
        const hasNearbyAirborneEnemy = enemies.enemies.some(
          (e) =>
            !e.dead &&
            !e.isGrounded &&
            Math.hypot(e.position.x - this.position.x, e.position.z - this.position.z) < 3.4
        );
        if (
          !this.airSlashUsed &&
          (this.velocity.y > -2.4 || hasNearbyAirborneEnemy) &&
          heightOffGround < 3.0
        ) {
          this.bufferedCmd = null;
          this.startAirSlash(cameraRig, enemies, feel, world);
        } else if (heightOffGround > 0.38 || this.airSlashUsed) {
          this.bufferedCmd = null;
          this.startPlungeSlam();
        }
      } else if (
        this.actionState === 'normal' ||
        this.actionState === 'slash_recover' ||
        this.actionState === 'dash_strike' ||
        this.actionState === 'plunge_recover'
      ) {
        this.bufferedCmd = null;
        this.startComboSlash(moveDirWorldXZ, enemies);
      }
    }

    // Transition into 2-Tier Charging Home-Run Smash when holding LMB!
    if (
      this.isAttackHeld &&
      this.isGrounded &&
      !this.isTetherActive &&
      this.attackHoldTime >= MIN_CHARGE_HOLD &&
      (this.actionState === 'normal' || this.actionState === 'slash_recover')
    ) {
      this.actionState = 'charging';
      this.tempoWindowActive = false;
    }

    // =====================================================================
    // 2. STEP ROPE-HOOK & LIVE TETHER PHYSICS
    // =====================================================================
    this.stepRopeHook(dt, moveDirWorldXZ, cameraRig, world, enemies, feel);

    // =====================================================================
    // 3. STEP COMBAT ACTION STATE MACHINE
    // =====================================================================
    cameraRig.setChargeTension(0);

    switch (this.actionState) {
      case 'normal': {
        const inputLen = moveDirWorldXZ.length();
        // Slope flow boost: slightly brisker downhill sprint!
        let speedMult = 1.0;
        if (this.isGrounded && inputLen > 0.1) {
          const curFl = world.findSupportingFloor(
            this.position.x,
            this.position.z,
            this.position.y + 0.3,
            CHAR_HEIGHT
          );
          if (curFl && curFl.ny < 0.98) {
            const slopeDownDot = curFl.nx * moveDirWorldXZ.x + curFl.nz * moveDirWorldXZ.y;
            if (slopeDownDot > 0.15) speedMult = 1.13;
          }
        }
        // Athletic Combat Flow speed surge (+10% at peak flow!)
        speedMult *= 1.0 + Math.min(0.1, this.flowEnergy * 0.034);
        if (this.hookState === 'tether_enemy' || this.hookState === 'tether_boulder') {
          speedMult *= 0.96;
        }

        const targetVx = inputLen > 0.01 ? moveDirWorldXZ.x * MOVE_SPEED * speedMult : 0;
        const targetVz = inputLen > 0.01 ? moveDirWorldXZ.y * MOVE_SPEED * speedMult : 0;

        // Crisp Turn-Skid Pivot when reversing sharply at speed!
        if (this.isGrounded && inputLen > 0.25 && this.skidCooldown <= 0) {
          const hSpd = Math.hypot(this.velocity.x, this.velocity.z);
          if (hSpd > 5.0) {
            const dot =
              (this.velocity.x / hSpd) * (moveDirWorldXZ.x / inputLen) +
              (this.velocity.z / hSpd) * (moveDirWorldXZ.y / inputLen);
            if (dot < -0.45) {
              this.skidCooldown = 0.26;
              this.landSquash = 0.14;
              sfx.playSkidPivot();
              feel.spawnParticles({
                pos: this.position.clone().add(new THREE.Vector3(0, 0.08, 0)),
                count: 5,
                color: 0x8a7d67,
                speedMin: 1.4,
                speedMax: 3.6,
                dirBias: new THREE.Vector3(this.velocity.x / hSpd, 0.2, this.velocity.z / hSpd),
                scale: 0.65,
                life: 0.26,
              });
            }
          }
        }

        const accelRate = this.isGrounded ? 26 : 13.5;
        const hAlpha = 1 - Math.exp(-accelRate * dt);
        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, targetVx, hAlpha);
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, targetVz, hAlpha);

        if (inputLen > 0.05) {
          this.facingX = moveDirWorldXZ.x / inputLen;
          this.facingZ = moveDirWorldXZ.y / inputLen;
        }
        break;
      }

      case 'charging': {
        this.facingX = this.aimX;
        this.facingZ = this.aimZ;
        const inputLen = moveDirWorldXZ.length();
        const shuffleSpeed = MOVE_SPEED * 0.44;
        const targetVx = inputLen > 0.01 ? moveDirWorldXZ.x * shuffleSpeed : 0;
        const targetVz = inputLen > 0.01 ? moveDirWorldXZ.y * shuffleSpeed : 0;
        const hAlpha = 1 - Math.exp(-16 * dt);
        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, targetVx, hAlpha);
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, targetVz, hAlpha);

        const progress = THREE.MathUtils.clamp(
          (this.attackHoldTime - MIN_CHARGE_HOLD) / (FULL_CHARGE_TIME - MIN_CHARGE_HOLD),
          0,
          1
        );
        cameraRig.setChargeTension(progress);
        this.landSquash = 0.14 + progress * 0.18;

        this.chargeTickAccum += dt;
        if (progress < 1.0 && this.chargeTickAccum >= 0.1) {
          this.chargeTickAccum = 0;
          sfx.playChargeTick(progress);
          feel.spawnParticles({
            pos: this.position.clone().add(new THREE.Vector3(0, 0.08, 0)),
            count: 2,
            color: 0x8c7d65,
            speedMin: 0.5,
            speedMax: 1.5,
            upMin: 1.2,
            upMax: 2.4,
            scale: 0.55,
            life: 0.25,
          });
        }

        if (this.attackHoldTime >= TIER1_CHARGE_TIME && !this.chargeTier1Notified) {
          this.chargeTier1Notified = true;
          sfx.playChargeReady(1);
          feel.spawnShockRing(
            this.position.clone(),
            new THREE.Vector3(0, 1, 0),
            0.22,
            0.95,
            0xe8dfc8,
            0.16
          );
        }

        if (progress >= 1.0 && !this.chargeReadyNotified) {
          this.chargeReadyNotified = true;
          sfx.playChargeReady(2);
          feel.spawnShockRing(
            this.position.clone(),
            new THREE.Vector3(0, 1, 0),
            0.25,
            1.45,
            0xffc68e,
            0.2
          );
        }

        if (!this.isAttackHeld) {
          this.startHeavySmash(Math.max(0.22, progress));
        }
        break;
      }

      case 'slash_windup': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-13 * dt);
        this.velocity.z *= Math.exp(-13 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'slash_active';
          this.stateTimer = 0.075;

          const isUppercut = this.comboIndex === 2;
          const isWhirlFinisher = this.comboIndex === 3;
          const isCrossCut = this.comboIndex === 1;
          const boostMult = this.currentSwingTempoBoost ? 1.3 : 1.0;

          // Directional Footwork: Holding AWAY on Hit 0 = Backstep Flick-Slash! Holding sideways/forward shapes lunge!
          const baseLunge =
            (isWhirlFinisher ? 14.8 : isUppercut ? 12.6 : 11.4) *
            (this.currentSwingTempoBoost ? 1.16 : 1.0);
          let stepX = this.facingX;
          let stepZ = this.facingZ;
          let finalLunge = baseLunge;
          if (moveDirWorldXZ.lengthSq() > 0.05) {
            const mLen = moveDirWorldXZ.length();
            const mx = moveDirWorldXZ.x / mLen;
            const mz = moveDirWorldXZ.y / mLen;
            const alignDot = mx * this.facingX + mz * this.facingZ;
            if (this.comboIndex === 0 && alignDot < -0.55) {
              // Nimble Backstep Retreat Slash!
              stepX = mx;
              stepZ = mz;
              finalLunge = 7.4;
            } else {
              stepX = this.facingX * 0.58 + mx * 0.52;
              stepZ = this.facingZ * 0.58 + mz * 0.52;
              const sLen = Math.hypot(stepX, stepZ) || 1;
              stepX /= sLen;
              stepZ /= sLen;
            }
          }
          this.velocity.x = stepX * finalLunge;
          this.velocity.z = stepZ * finalLunge;
          this.landSquash = isUppercut ? -0.22 : -0.14;

          const swingDir: 1 | -1 = isCrossCut ? -1 : 1;
          sfx.playSwing(this.comboIndex, this.currentSwingTempoBoost, false);
          feel.spawnSlashArc({
            origin: this.position
              .clone()
              .add(new THREE.Vector3(this.facingX * 0.3, isUppercut ? 0.96 : 0.86, this.facingZ * 0.3)),
            dirX: this.facingX,
            dirZ: this.facingZ,
            radius: isWhirlFinisher ? 2.85 : isUppercut ? 2.48 : 2.22,
            arcAngle: isWhirlFinisher ? Math.PI * 1.72 : isUppercut ? Math.PI * 1.18 : Math.PI * 0.98,
            swingDir,
            tiltX: isUppercut ? -0.56 : 0,
            tiltZ: this.comboIndex === 0 ? 0.14 : isCrossCut ? -0.14 : isUppercut ? 0.25 : 0.04,
            color: isWhirlFinisher
              ? 0xffbe88
              : this.currentSwingTempoBoost
              ? 0xffd5b8
              : isUppercut
              ? 0xfaf2dc
              : 0xeae0ca,
            duration: isWhirlFinisher ? 0.18 : isUppercut ? 0.15 : 0.125,
          });

          const res = enemies.applyPlayerStrike(
            {
              originX: this.position.x,
              originY: this.position.y,
              originZ: this.position.z,
              dirX: this.facingX,
              dirZ: this.facingZ,
              reach: isWhirlFinisher ? 2.95 : isUppercut ? 2.6 : 2.34,
              cosHalfArc: isWhirlFinisher ? -0.78 : isUppercut ? -0.15 : 0.1,
              damage: Math.round((isWhirlFinisher ? 34 : isUppercut ? 24 : 16) * boostMult),
              knockback: (isWhirlFinisher ? 17.5 : isUppercut ? 9.5 : 7.6) * boostMult,
              liftY: isUppercut ? 7.4 : isWhirlFinisher ? 4.8 : 0,
              pullInBias: isCrossCut ? 0.52 : 0,
              heavyBreakGuard: isUppercut || isWhirlFinisher,
              isTempoBoost: this.currentSwingTempoBoost,
              isHomeRun: isWhirlFinisher,
              hitstop: isWhirlFinisher ? 0.08 : isUppercut ? 0.062 : this.currentSwingTempoBoost ? 0.05 : 0.036,
            },
            cameraRig,
            feel,
            world
          );

          if (res.clashedAttack || res.deflectedProjectile) {
            this.grantCourageSurge(feel, true);
          }
        }
        break;
      }

      case 'slash_active': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-15 * dt);
        this.velocity.z *= Math.exp(-15 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'slash_recover';
          const wasUppercut = this.comboIndex === 2;
          const wasWhirl = this.comboIndex === 3;
          this.stateTimer = wasWhirl ? 0.3 : wasUppercut ? 0.28 : 0.26;
          this.tempoGlintPlayed = false;
          this.comboIndex = ((this.comboIndex + 1) % 4) as 0 | 1 | 2 | 3;
          this.comboResetTimer = 0.58;
        }
        break;
      }

      case 'slash_recover': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-16 * dt);
        this.velocity.z *= Math.exp(-16 * dt);

        if (this.stateTimer <= 0.22 && this.stateTimer >= 0.04) {
          this.tempoWindowActive = true;
          if (!this.tempoGlintPlayed) {
            this.tempoGlintPlayed = true;
            sfx.playTempoGlint();
          }
        } else {
          this.tempoWindowActive = false;
        }

        if (this.stateTimer <= 0.075 && moveDirWorldXZ.lengthSq() > 0.15) {
          this.tempoWindowActive = false;
          this.actionState = 'normal';
        } else if (this.stateTimer <= 0) {
          this.tempoWindowActive = false;
          this.actionState = 'normal';
        }
        break;
      }

      case 'dash_strike': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-10 * dt);
        this.velocity.z *= Math.exp(-10 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'slash_recover';
          this.stateTimer = 0.18;
          this.tempoGlintPlayed = false;
        }
        break;
      }

      case 'air_slash': {
        this.stateTimer -= dt;
        const inputLen = moveDirWorldXZ.length();
        if (inputLen > 0.05) {
          this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDirWorldXZ.x * MOVE_SPEED, 1 - Math.exp(-10 * dt));
          this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDirWorldXZ.y * MOVE_SPEED, 1 - Math.exp(-10 * dt));
        }
        if (this.stateTimer <= 0) {
          this.actionState = 'normal';
        }
        break;
      }

      case 'heavy_windup': {
        this.stateTimer -= dt;
        if (this.stateTimer <= 0) {
          this.actionState = 'heavy_active';
          this.stateTimer = 0.11;
          const p = this.pendingChargePower;
          const isGrandSlam = p >= 0.85;

          const lunge = THREE.MathUtils.lerp(13.8, 19.0, p);
          this.velocity.x = this.facingX * lunge;
          this.velocity.z = this.facingZ * lunge;
          this.landSquash = 0.26;

          sfx.playSwing(2, true, true);
          feel.spawnSlashArc({
            origin: this.position
              .clone()
              .add(new THREE.Vector3(this.facingX * 0.4, 0.88, this.facingZ * 0.4)),
            dirX: this.facingX,
            dirZ: this.facingZ,
            radius: THREE.MathUtils.lerp(2.5, 3.2, p),
            arcAngle: Math.PI * (isGrandSlam ? 1.62 : 1.42),
            swingDir: 1,
            color: isGrandSlam ? 0xffa878 : 0xffe4c4,
            duration: 0.2,
          });

          const res = enemies.applyPlayerStrike(
            {
              originX: this.position.x,
              originY: this.position.y,
              originZ: this.position.z,
              dirX: this.facingX,
              dirZ: this.facingZ,
              reach: THREE.MathUtils.lerp(2.6, 3.25, p),
              cosHalfArc: isGrandSlam ? -0.5 : -0.35,
              damage: Math.round(THREE.MathUtils.lerp(30, 52, p)),
              knockback: THREE.MathUtils.lerp(15.0, 24.5, p),
              liftY: THREE.MathUtils.lerp(3.8, 6.2, p),
              heavyBreakGuard: true,
              ignoreArmor: true,
              isTempoBoost: true,
              isHomeRun: p >= 0.48,
              hitstop: THREE.MathUtils.lerp(0.07, 0.102, p),
            },
            cameraRig,
            feel,
            world
          );

          if (res.clashedAttack || res.deflectedProjectile) {
            this.grantCourageSurge(feel, true);
          }
        }
        break;
      }

      case 'heavy_active': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-12 * dt);
        this.velocity.z *= Math.exp(-12 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'heavy_recover';
          this.stateTimer = 0.22;
        }
        break;
      }

      case 'heavy_recover': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-15 * dt);
        this.velocity.z *= Math.exp(-15 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'normal';
        }
        break;
      }

      case 'plunge_coil': {
        this.stateTimer -= dt;
        this.plungePeakY = Math.max(this.plungePeakY, this.position.y);
        if (this.stateTimer <= 0) {
          this.actionState = 'plunge_dive';
          this.velocity.set(this.facingX * 7.5, -27.0, this.facingZ * 7.5);
          this.ledgeVaultActive = true;
          sfx.playSwing(2, false, true);
        }
        break;
      }

      case 'plunge_dive': {
        this.plungePeakY = Math.max(this.plungePeakY, this.position.y);
        this.velocity.y = -27.5;
        break;
      }

      case 'plunge_recover': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-16 * dt);
        this.velocity.z *= Math.exp(-16 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'normal';
        }
        break;
      }

      case 'dashing': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-6.2 * dt);
        this.velocity.z *= Math.exp(-6.2 * dt);
        this.ghostSpawnAccum += dt;
        if (this.ghostSpawnAccum >= 0.05 && this.spriteMat.map) {
          this.ghostSpawnAccum = 0;
          feel.spawnPaperGhost(
            this.position,
            cameraHeading,
            this.spriteMat.map,
            this.currentFlipX,
            0xd8d0be,
            0.14
          );
        }
        if (this.stateTimer <= 0) {
          this.actionState = 'normal';
          this.postDashVaultTimer = 0.1; // Allows Dash -> Jump Vault Long-Jump!
        }
        break;
      }

      case 'hook_zip': {
        this.stateTimer -= dt;
        const dx = this.zipTarget.x - this.position.x;
        const targetClearY = this.zipIsLedgeVault ? this.zipTarget.y + 0.88 : this.zipTarget.y;
        const dy = targetClearY - this.position.y;
        const dz = this.zipTarget.z - this.position.z;
        const hDist = Math.hypot(dx, dz);

        if ((hDist < 0.95 && this.position.y >= this.zipTarget.y - 0.35) || this.stateTimer <= 0) {
          this.actionState = 'normal';
          this.hookState = 'idle';
          this.velocity.x *= 0.42;
          this.velocity.z *= 0.42;
          this.velocity.y = this.zipIsLedgeVault
            ? Math.max(this.velocity.y * 0.4, 3.6)
            : Math.max(this.velocity.y * 0.4, 2.6);
          this.zipIsLedgeVault = false;
        } else {
          const zipSpd = 22.5;
          const safeHDist = Math.max(0.01, hDist);
          this.velocity.x = (dx / safeHDist) * zipSpd;
          this.velocity.z = (dz / safeHDist) * zipSpd;
          const extraArc = this.zipIsLedgeVault ? 4.5 : dy > 0.3 ? 3.4 : 0.9;
          this.velocity.y = THREE.MathUtils.clamp(dy * 8.2 + extraArc, -9.5, 16.5);
          this.isGrounded = false;
          this.ledgeVaultActive = true;
        }
        break;
      }

      case 'hook_reel_strike': {
        this.stateTimer -= dt;
        if (!this.latchedEnemy || this.latchedEnemy.dead) {
          this.releaseTetherCleanly();
          this.actionState = 'normal';
          break;
        }
        this.zipTarget.copy(this.latchedEnemy.position);
        const dx = this.zipTarget.x - this.position.x;
        const dy = this.zipTarget.y - this.position.y;
        const dz = this.zipTarget.z - this.position.z;
        const hDist = Math.hypot(dx, dz);

        if (hDist < 1.85 || this.stateTimer <= 0) {
          const dirX = hDist > 0.05 ? dx / hDist : this.facingX;
          const dirZ = hDist > 0.05 ? dz / hDist : this.facingZ;
          this.facingX = dirX;
          this.facingZ = dirZ;
          this.releaseTetherCleanly();
          // Execute crisp armor-breaking Reel-In Cleave!
          this.actionState = 'heavy_active';
          this.stateTimer = 0.11;
          this.velocity.x = dirX * 14.0;
          this.velocity.z = dirZ * 14.0;
          this.landSquash = 0.24;

          sfx.playSwing(3, true, true);
          feel.spawnSlashArc({
            origin: this.position.clone().add(new THREE.Vector3(dirX * 0.35, 0.9, dirZ * 0.35)),
            dirX,
            dirZ,
            radius: 2.75,
            arcAngle: Math.PI * 1.45,
            swingDir: 1,
            color: 0xffc088,
            duration: 0.18,
          });
          const res = enemies.applyPlayerStrike(
            {
              originX: this.position.x,
              originY: this.position.y,
              originZ: this.position.z,
              dirX,
              dirZ,
              reach: 2.9,
              cosHalfArc: -0.35,
              damage: 38,
              knockback: 16.5,
              liftY: 4.8,
              heavyBreakGuard: true,
              ignoreArmor: true,
              isTempoBoost: true,
              isHomeRun: true,
              hitstop: 0.088,
            },
            cameraRig,
            feel,
            world
          );
          if (res.clashedAttack || res.deflectedProjectile) {
            this.grantCourageSurge(feel, true);
          }
        } else {
          const spd = 25.0;
          this.velocity.x = (dx / hDist) * spd;
          this.velocity.z = (dz / hDist) * spd;
          this.velocity.y = THREE.MathUtils.clamp(dy * 7.5 + 1.4, -8, 12);
          this.facingX = dx / hDist;
          this.facingZ = dz / hDist;
          this.isGrounded = false;
          this.ledgeVaultActive = true;
          this.ghostSpawnAccum += dt;
          if (this.ghostSpawnAccum >= 0.045 && this.spriteMat.map) {
            this.ghostSpawnAccum = 0;
            feel.spawnPaperGhost(
              this.position,
              cameraHeading,
              this.spriteMat.map,
              this.currentFlipX,
              0xffd0a8,
              0.14
            );
          }
        }
        break;
      }

      case 'hook_swing': {
        // High-Speed Pendulum Orbit around an Anchor Post / Totem / Wall!
        const toAnchorX = this.hookPos.x - this.position.x;
        const toAnchorZ = this.hookPos.z - this.position.z;
        const dist = Math.hypot(toAnchorX, toAnchorZ) || 1;
        const radX = toAnchorX / dist;
        const radZ = toAnchorZ / dist;

        // Tangent perpendicular to rope
        let tangX = -radZ * this.swingAngularDir;
        let tangZ = radX * this.swingAngularDir;
        if (moveDirWorldXZ.lengthSq() > 0.08) {
          const dot = moveDirWorldXZ.x * tangX + moveDirWorldXZ.y * tangZ;
          if (dot < -0.25) {
            this.swingAngularDir = -this.swingAngularDir;
            tangX = -tangX;
            tangZ = -tangZ;
          }
        }

        const swingSpeed = 14.6;
        // Gently pull player slightly inward if outside tetherLen so arc stays silky taut
        const radialPull = THREE.MathUtils.clamp((dist - this.tetherLen) * 8.5, -3.5, 9.5);
        this.velocity.x = tangX * swingSpeed + radX * radialPull;
        this.velocity.z = tangZ * swingSpeed + radZ * radialPull;
        const targetY = Math.max(this.position.y, this.hookPos.y - 1.4);
        if (this.hookPos.y > this.position.y + 1.0) {
          this.velocity.y = THREE.MathUtils.clamp((targetY - this.position.y) * 5.2, -4, 7.5);
          this.isGrounded = false;
        }
        this.facingX = tangX;
        this.facingZ = tangZ;
        this.ledgeVaultActive = true;
        this.tetherTension01 = 0.78;

        this.ghostSpawnAccum += dt;
        if (this.ghostSpawnAccum >= 0.06 && this.spriteMat.map) {
          this.ghostSpawnAccum = 0;
          feel.spawnPaperGhost(
            this.position,
            cameraHeading,
            this.spriteMat.map,
            this.currentFlipX,
            0xe8dfc8,
            0.14
          );
        }

        // Release RMB -> Tangential Slingshot-Launch!
        if (!this.isHookHeld || this.tetherTimer <= 0) {
          this.releaseTetherCleanly();
          this.actionState = 'normal';
          this.velocity.x = tangX * 14.5;
          this.velocity.z = tangZ * 14.5;
          this.velocity.y = Math.max(this.velocity.y, 6.2);
          this.isGrounded = false;
          this.ledgeVaultActive = true;
          sfx.playWhipThrow();
        }
        break;
      }

      case 'hurt': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-8 * dt);
        this.velocity.z *= Math.exp(-8 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'normal';
        }
        break;
      }
    }

    // =====================================================================
    // 4. HORIZONTAL & VERTICAL 3D TERRAIN COLLISION + AUTO LEDGE-MANTLE!
    // =====================================================================
    const stepDx = this.velocity.x * dt;
    const stepDz = this.velocity.z * dt;
    const moveDist = Math.hypot(stepDx, stepDz);

    if (moveDist > 1e-5) {
      const moved = this.tryHorizontalMove(stepDx, stepDz, world, feel);
      if (!moved) {
        reachedBlockedEdge = true;
        if (this.actionState === 'hook_zip') {
          // When ascending a steep cliff face during a 3D Ledge-Vault, KEEP RISING up the wall until clearing the rim!
          if (this.zipIsLedgeVault && this.position.y < this.zipTarget.y + 0.35) {
            this.velocity.y = Math.max(this.velocity.y, 14.5);
          } else {
            const ledge = world.findLedgeTopAbove(
              this.position.x,
              this.position.z,
              this.facingX,
              this.facingZ,
              this.position.y + 0.1,
              this.position.y + 2.2,
              CHAR_HEIGHT
            );
            if (ledge) {
              this.position.set(ledge.x, ledge.y + 0.12, ledge.z);
              this.velocity.y = 3.4;
              this.isGrounded = false;
              sfx.playMantleVault();
            }
            this.actionState = 'normal';
            this.hookState = 'idle';
            this.zipIsLedgeVault = false;
          }
        }
      }
    }

    if (!this.isGrounded && this.actionState !== 'plunge_coil') {
      if (
        this.actionState !== 'plunge_dive' &&
        this.actionState !== 'hook_zip' &&
        this.actionState !== 'hook_reel_strike' &&
        !(this.actionState === 'hook_swing' && this.hookPos.y >= this.position.y + 0.4)
      ) {
        // Gentle Air-Hang low-gravity during Air-Slash or Mid-Air Hook cast!
        const gravScale =
          this.actionState === 'air_slash' || this.airHookHangTimer > 0 ? 0.35 : 1.0;
        this.velocity.y += GRAVITY * gravScale * dt;
      }
      this.position.y += this.velocity.y * dt;

      if (this.velocity.y > 0) {
        const ceilingY = world.findCeilingAbove(
          this.position.x,
          this.position.z,
          this.position.y
        );
        if (ceilingY !== null && this.position.y + CHAR_HEIGHT > ceilingY) {
          this.position.y = ceilingY - CHAR_HEIGHT;
          this.velocity.y = 0;
        }
      }
    }

    // Ground snap / landing check
    const stepLimit = this.isGrounded ? MAX_STEP_UP : 0.36;
    const floor = world.findSupportingFloor(
      this.position.x,
      this.position.z,
      this.position.y + stepLimit,
      CHAR_HEIGHT
    );

    if (floor) {
      const diff = this.position.y - floor.y;
      if (this.isGrounded) {
        if (diff <= MAX_WALK_DROP && floor.y >= MIN_SAFE_LAND_Y) {
          this.position.y = floor.y;
          this.velocity.y = 0;
          this.lastSafePos.copy(this.position);
        } else {
          this.isGrounded = false;
        }
      } else {
        if (this.velocity.y <= 0 && this.position.y <= floor.y + 0.16 && floor.y >= MIN_SAFE_LAND_Y) {
          const impactSpeed = Math.abs(this.velocity.y);
          this.position.y = floor.y;
          this.velocity.y = 0;
          this.isGrounded = true;
          this.ledgeVaultActive = false;
          this.airSlashUsed = false;
          this.lastSafePos.copy(this.position);

          if (this.actionState === 'plunge_dive') {
            this.executePlungeLandingImpact(
              floor.nx,
              floor.ny,
              floor.nz,
              cameraRig,
              enemies,
              feel,
              world
            );
          } else if (impactSpeed > 3.5) {
            this.landSquash = Math.min(0.24, impactSpeed * 0.024);
            sfx.playLand(impactSpeed);
          }
        }
      }
    } else {
      this.isGrounded = false;
    }

    // Ocean splash rescue back onto last safe solid footing!
    if (this.position.y <= WATER_SURFACE_Y) {
      sfx.playWaterSplash();
      feel.spawnShockRing(
        new THREE.Vector3(this.position.x, WATER_SURFACE_Y + 0.04, this.position.z),
        new THREE.Vector3(0, 1, 0),
        0.3,
        2.3,
        0xe4ecee,
        0.36
      );
      this.releaseTetherCleanly();
      this.position.copy(this.lastSafePos).add(new THREE.Vector3(0, 0.35, 0));
      this.velocity.set(0, 4.2, 0);
      this.isGrounded = false;
      this.actionState = 'normal';
      this.invulnTimer = 0.65;
    }

    // =====================================================================
    // 5. RESOLVE INCOMING ENEMY ATTACKS, PROJECTILES & JUMPABLE SHOCKWAVES!
    // =====================================================================
    this.resolveEnemyHitsAndCounters(activeEnemyAttacks, enemies, cameraRig, feel);

    this.updateRopeVisuals(rawDt);
    this.updateVisuals(rawDt, cameraHeading, world);
    return { reachedBlockedEdge };
  }

  private executePlungeLandingImpact(
    nx: number,
    ny: number,
    nz: number,
    cameraRig: DontStarveCameraRig,
    enemies: EnemySystem,
    feel: GameFeelSystem,
    world: CollisionWorld
  ): void {
    const dropHeight = Math.max(0.8, this.plungePeakY - this.position.y);
    const heightScale = THREE.MathUtils.clamp(0.85 + dropHeight * 0.24, 1.0, 2.25);

    this.landSquash = 0.34;
    this.velocity.set(0, 0, 0);

    const floorNormal = new THREE.Vector3(nx, ny, nz).normalize();
    const radius = THREE.MathUtils.clamp(2.55 * Math.sqrt(heightScale), 2.5, 4.05);

    sfx.playPlungeSlam(heightScale);
    feel.spawnShockRing(this.position, floorNormal, 0.35, radius, 0xfaf0d8, 0.28);
    feel.spawnShockRing(this.position, floorNormal, 0.2, radius * 0.65, 0xd96b45, 0.2);
    feel.spawnParticles({
      pos: this.position.clone().add(new THREE.Vector3(0, 0.15, 0)),
      count: Math.round(12 * heightScale),
      color: 0x7c725f,
      speedMin: 2.5,
      speedMax: 7.5 * Math.sqrt(heightScale),
      upMin: 2.5,
      upMax: 6.5,
      scale: 0.95,
    });

    cameraRig.kickDirectional(0, -1, 0, 4.4 * heightScale, 0.28);
    cameraRig.punchZoom(-0.38);

    const res = enemies.applyPlayerStrike(
      {
        originX: this.position.x,
        originY: this.position.y,
        originZ: this.position.z,
        dirX: this.facingX,
        dirZ: this.facingZ,
        reach: radius,
        cosHalfArc: -1.0,
        damage: Math.round(30 * heightScale),
        knockback: 14.2 * heightScale,
        liftY: 6.5 * Math.sqrt(heightScale),
        heavyBreakGuard: true,
        ignoreArmor: true,
        isTempoBoost: heightScale > 1.2,
        isHomeRun: heightScale > 1.32,
        hitstop: 0.085,
      },
      cameraRig,
      feel,
      world
    );

    if (res.hitAnyEnemy) {
      // CRISP CRATER REBOUND HOP + quick hook chain on direct plunge connect!
      this.boostFlow(0.85);
      this.hookCooldown = Math.min(this.hookCooldown, 0.1);
      this.actionState = 'normal';
      this.velocity.set(-this.facingX * 3.8, 5.8, -this.facingZ * 3.8);
      this.isGrounded = false;
      this.airSlashUsed = false;
      this.ledgeVaultActive = true;
    } else {
      this.actionState = 'plunge_recover';
      this.stateTimer = 0.2;
    }
  }

  private resolveEnemyHitsAndCounters(
    attacks: ActiveEnemyAttack[],
    enemies: EnemySystem,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    // 1. Melee Enemy Attacks
    for (const atk of attacks) {
      if (atk.enemy.attackHitPlayerThisSwing || atk.enemy.dead) continue;

      const dx = this.position.x - atk.x;
      const dz = this.position.z - atk.z;
      const dy = Math.abs(this.position.y - atk.y);
      const dist = Math.hypot(dx, dz);

      if (dist > atk.radius + CHAR_RADIUS || dy > 1.65) continue;

      // PHANTOM COURAGE-COUNTER: Dashing right through an enemy's active attack!
      if (this.actionState === 'dashing' && !this.dashCounterTriggered) {
        this.dashCounterTriggered = true;
        atk.enemy.attackHitPlayerThisSwing = true;
        atk.enemy.hp -= 14;
        atk.enemy.hitFlashTimer = 0.14;
        atk.enemy.velocity.set(-atk.dirX * 9.0, 3.0, -atk.dirZ * 9.0);
        atk.enemy.applyStagger(2.2, 0.36);

        this.dashCooldown = 0; // INSTANT DASH REFUND for multi-dodge chains!
        this.grantCourageSurge(feel, true);
        sfx.playCourageParry();
        feel.triggerHitstop(0.085);
        feel.triggerSlowMo(0.18, 0.32);

        const clashPt = this.position.clone().add(new THREE.Vector3(0, 0.95, 0));
        feel.spawnImpactFlash(clashPt, cameraRig.heading, 1.55, 0xfff6d8, 0.095);
        feel.spawnShockRing(this.position, new THREE.Vector3(0, 1, 0), 0.3, 2.3, 0xffd2a8, 0.24);
        cameraRig.kickDirectional(this.dashDirX, 0.1, this.dashDirZ, 3.6, 0.24);
        cameraRig.punchZoom(-0.32);
        continue;
      }

      if (
        this.invulnTimer > 0 ||
        this.actionState === 'plunge_dive' ||
        this.actionState === 'hook_reel_strike'
      ) {
        continue;
      }

      atk.enemy.attackHitPlayerThisSwing = true;
      const pushX = dist > 0.05 ? dx / dist : atk.dirX;
      const pushZ = dist > 0.05 ? dz / dist : atk.dirZ;
      this.applyPlayerKnockbackHurt(pushX, pushZ, cameraRig, feel);
    }

    // 2. Incoming Enemy Projectiles
    for (let i = enemies.projectiles.length - 1; i >= 0; i--) {
      const p = enemies.projectiles[i];
      if (p.deflected) continue;
      const dx = this.position.x - p.position.x;
      const dz = this.position.z - p.position.z;
      const dy = Math.abs(this.position.y + 0.85 - p.position.y);
      const dist = Math.hypot(dx, dz);
      if (dist > p.radius + CHAR_RADIUS + 0.08 || dy > 0.95) continue;

      if (this.actionState === 'dashing' && !this.dashCounterTriggered) {
        // PHANTOM DASH-COUNTER THROUGH A QUILL -> Auto-Deflect + Dash Refund + Courage Surge!
        this.dashCounterTriggered = true;
        this.dashCooldown = 0;
        enemies.deflectProjectileToward(p, this.aimX, this.aimZ, cameraRig, feel);
        this.grantCourageSurge(feel, true);
        feel.triggerHitstop(0.075);
        feel.triggerSlowMo(0.16, 0.34);
        continue;
      }

      if (this.invulnTimer > 0 || this.actionState === 'plunge_dive') continue;

      const spd = Math.hypot(p.velocity.x, p.velocity.z) || 1;
      const pushX = p.velocity.x / spd;
      const pushZ = p.velocity.z / spd;
      p.life = 0; // consumed
      this.applyPlayerKnockbackHurt(pushX, pushZ, cameraRig, feel);
    }

    // 3. Jumpable Expanding Ground Shockwaves (Boar Stomp / Stalker Leap!)
    for (const w of enemies.shockwaves) {
      if (w.hitPlayer) continue;
      const dx = this.position.x - w.origin.x;
      const dz = this.position.z - w.origin.z;
      const dist = Math.hypot(dx, dz);
      const ringBand = dist >= w.prevRadius - 0.35 && dist <= w.radius + 0.35;
      if (!ringBand) continue;

      // JUMPING cleanly avoids ground shockwaves!
      const playerAboveWave = this.position.y - w.origin.y;
      if (playerAboveWave > 0.62) continue;

      if (this.actionState === 'dashing' && !this.dashCounterTriggered) {
        this.dashCounterTriggered = true;
        w.hitPlayer = true;
        this.dashCooldown = 0;
        this.grantCourageSurge(feel, true);
        sfx.playCourageParry();
        feel.triggerHitstop(0.072);
        continue;
      }

      if (this.invulnTimer > 0 || this.actionState === 'plunge_dive') continue;

      w.hitPlayer = true;
      const pushX = dist > 0.05 ? dx / dist : 1;
      const pushZ = dist > 0.05 ? dz / dist : 0;
      this.applyPlayerKnockbackHurt(pushX, pushZ, cameraRig, feel);
    }
  }

  private applyPlayerKnockbackHurt(
    pushX: number,
    pushZ: number,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    this.releaseTetherCleanly();
    this.flowEnergy = Math.max(0, this.flowEnergy - 1.4);
    this.invulnTimer = 0.78;
    this.actionState = 'hurt';
    this.stateTimer = 0.22;
    this.isAttackHeld = false;
    this.tempoWindowActive = false;

    this.velocity.set(pushX * 11.2, 3.5, pushZ * 11.2);
    this.isGrounded = false;
    this.landSquash = 0.3;

    sfx.playPlayerHurt();
    feel.triggerHitstop(0.065);
    feel.spawnImpactFlash(
      this.position.clone().add(new THREE.Vector3(0, 0.9, 0)),
      cameraRig.heading,
      1.25,
      0xff7755,
      0.085
    );
    cameraRig.kickDirectional(pushX, -0.2, pushZ, 4.2, 0.32);
  }

  private grantCourageSurge(feel: GameFeelSystem, refreshHookAndDash = false): void {
    this.courageSurgeTimer = 3.0;
    if (refreshHookAndDash) {
      this.hookCooldown = 0;
      this.dashCooldown = 0;
      sfx.playHookResetChime();
    }
    feel.spawnParticles({
      pos: this.position.clone().add(new THREE.Vector3(0, 0.95, 0)),
      count: 10,
      color: 0xe06844,
      speedMin: 1.8,
      speedMax: 5.0,
      scale: 0.78,
      life: 0.38,
    });
  }

  // =========================================================================
  // OVERHAULED GRAPPLING HOOK ("O GANCHO VIVO") — 3D ZIP, VAULT, LASSO, RODEO,
  // MORNINGSTAR FLAIL, PENDULUM SWING, AIR-SPIKE & PROJECTILE SNATCH!
  // =========================================================================
  private stepRopeHook(
    dt: number,
    moveDirWorldXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    world: CollisionWorld,
    enemies: EnemySystem,
    feel: GameFeelSystem
  ): void {
    if (this.hookState === 'idle') return;

    this.hookWhipPhase += dt * 38;
    const handOrigin = new THREE.Vector3(
      this.position.x,
      this.position.y + 0.88,
      this.position.z
    );

    if (this.hookState === 'outbound') {
      this.hookDist += 39.0 * dt;
      this.hookPos.copy(handOrigin).addScaledVector(this.hookDir, this.hookDist);

      // Re-check dynamic 3D target along outbound segment!
      let hit = this.lockedHookTarget;
      if (hit) {
        // Keep moving target position fresh
        if (hit.kind === 'enemy') {
          if (hit.enemy.dead) hit = null;
          else {
            hit.point.set(
              hit.enemy.position.x,
              hit.enemy.position.y + hit.enemy.height * 0.52,
              hit.enemy.position.z
            );
            hit.dist = handOrigin.distanceTo(hit.point);
          }
        } else if (hit.kind === 'projectile') {
          if (hit.projectile.life <= 0 || hit.projectile.deflected) hit = null;
          else {
            hit.point.copy(hit.projectile.position);
            hit.dist = handOrigin.distanceTo(hit.point);
          }
        } else if (hit.kind === 'boulder') {
          hit.point.set(hit.boulder.position.x, hit.boulder.position.y + 0.48, hit.boulder.position.z);
          hit.dist = handOrigin.distanceTo(hit.point);
        }
      }

      if (!hit) {
        hit = enemies.findHookTarget3D(
          handOrigin.x,
          handOrigin.y,
          handOrigin.z,
          this.hookDir.x,
          this.hookDir.z,
          Math.min(this.hookDist, MAX_HOOK_RANGE),
          world
        );
      }

      if (hit && this.hookDist >= hit.dist - 0.55) {
        this.hookPos.copy(hit.point);
        const instantSnapTarget =
          hit.kind === 'projectile' ||
          (hit.kind === 'enemy' && (hit.enemy.isInterruptibleWindup || !hit.enemy.isGrounded));
        if (instantSnapTarget || !this.isHookHeld) {
          this.onHookLatch(hit, false, false, moveDirWorldXZ, cameraRig, feel, enemies);
        } else if (this.hookHoldTime >= 0.11) {
          this.onHookLatch(hit, true, false, moveDirWorldXZ, cameraRig, feel, enemies);
        } else {
          this.pendingLatchTarget = hit;
          this.pendingLatchTimer = Math.max(0.03, 0.115 - this.hookHoldTime);
          this.hookState = 'latch_decide';
          sfx.playHookLatch(hit.kind === 'enemy' ? 'flesh' : 'stone');
          feel.spawnImpactFlash(hit.point, cameraRig.heading, 0.95, 0xfaf2dc, 0.06);
        }
        return;
      }

      if (this.hookDist >= MAX_HOOK_RANGE) {
        this.hookState = 'retract';
      }
      return;
    }

    if (this.hookState === 'latch_decide') {
      const target = this.pendingLatchTarget;
      if (!target || (target.kind === 'enemy' && target.enemy.dead)) {
        this.releaseTetherCleanly();
        return;
      }
      // Keep rope visually locked to target during micro-snag
      if (target.kind === 'enemy') {
        this.hookPos
          .copy(target.enemy.position)
          .add(new THREE.Vector3(0, target.enemy.height * 0.52, 0));
      } else if (target.kind === 'boulder') {
        this.hookPos.copy(target.boulder.position).add(new THREE.Vector3(0, 0.45, 0));
      }
      this.pendingLatchTimer -= dt;
      if (!this.isHookHeld) {
        this.pendingLatchTarget = null;
        this.onHookLatch(target, false, true, moveDirWorldXZ, cameraRig, feel, enemies);
      } else if (this.pendingLatchTimer <= 0) {
        this.pendingLatchTarget = null;
        this.onHookLatch(target, true, true, moveDirWorldXZ, cameraRig, feel, enemies);
      }
      return;
    }

    if (this.hookState === 'latched_pull') {
      this.hookStateTimer -= dt;
      if (this.latchedEnemy && !this.latchedEnemy.dead) {
        this.hookPos
          .copy(this.latchedEnemy.position)
          .add(new THREE.Vector3(0, this.latchedEnemy.height * 0.52, 0));
      } else if (this.latchedBoulder) {
        this.hookPos.copy(this.latchedBoulder.position).add(new THREE.Vector3(0, 0.45, 0));
      }
      if (
        this.hookStateTimer <= 0 &&
        this.actionState !== 'hook_zip' &&
        this.actionState !== 'hook_reel_strike'
      ) {
        this.hookState = 'idle';
      }
      return;
    }

    if (this.hookState === 'tether_enemy') {
      const e = this.latchedEnemy;
      if (!e || e.dead) {
        this.releaseTetherCleanly();
        return;
      }
      this.tetherTimer -= dt;
      this.hookPos.copy(e.position).add(new THREE.Vector3(0, e.height * 0.52, 0));

      // Live Lasso-Orbit Wrecking-Ball Physics!
      const rx = e.position.x - this.position.x;
      const rz = e.position.z - this.position.z;
      const dist = Math.hypot(rx, rz) || 0.01;
      const radX = rx / dist;
      const radZ = rz / dist;

      // Target orbit direction: follow cursor aim or player's strafe tangent!
      const desiredAngle = Math.atan2(this.aimZ, this.aimX);
      const currentAngle = Math.atan2(rz, rx);
      let angleDiff = desiredAngle - currentAngle;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      const tangX = -radZ;
      const tangZ = radX;
      // Combine cursor whip torque + WASD lateral tug
      const cursorSwing = THREE.MathUtils.clamp(angleDiff * 7.5, -14.5, 14.5);
      const wasdTang = (moveDirWorldXZ.x * tangX + moveDirWorldXZ.y * tangZ) * 9.5;
      const tangSpeed = THREE.MathUtils.clamp(cursorSwing + wasdTang, -18.5, 18.5) / Math.sqrt(e.mass);

      // Keep enemy pulled nicely around tetherLen (2.8..4.0m)
      const desiredDist = THREE.MathUtils.clamp(this.tetherLen, 2.5, 4.2);
      const radialCorrection = (desiredDist - dist) * 11.0;

      e.velocity.x = tangX * tangSpeed + radX * radialCorrection + this.velocity.x * 0.65;
      e.velocity.z = tangZ * tangSpeed + radZ * radialCorrection + this.velocity.z * 0.65;

      const swingIntensity = THREE.MathUtils.clamp(Math.abs(tangSpeed) / 14.0, 0.15, 1.0);
      this.tetherTension01 = swingIntensity;
      this.tetherStrainSoundAccum += dt;
      if (this.tetherStrainSoundAccum >= 0.16 && swingIntensity > 0.35) {
        this.tetherStrainSoundAccum = 0;
        sfx.playTetherStrain(swingIntensity);
      }

      // Release RMB (or timer expires) -> CENTRIFUGAL WHIP-THROW!
      if (!this.isHookHeld || this.tetherTimer <= 0) {
        let throwX = this.aimX;
        let throwZ = this.aimZ;
        if (Math.abs(tangSpeed) > 6.5) {
          const sign = Math.sign(tangSpeed);
          throwX = this.aimX * 0.55 + tangX * sign * 0.45;
          throwZ = this.aimZ * 0.55 + tangZ * sign * 0.45;
          const tLen = Math.hypot(throwX, throwZ) || 1;
          throwX /= tLen;
          throwZ /= tLen;
        }
        enemies.whipThrowTetheredEnemy(e, throwX, throwZ, swingIntensity, cameraRig, feel);
        this.latchedEnemy = null;
        this.hookState = 'idle';
        this.tetherTension01 = 0;
      }
      return;
    }

    if (this.hookState === 'tether_rodeo') {
      // MATADOR BOAR RODEO: Dig heels in & steer a charging Boar into pillars, cliffs, or packs!
      const e = this.latchedEnemy;
      if (!e || e.dead || e.state !== 'attack_active') {
        this.releaseTetherCleanly();
        return;
      }
      this.tetherTimer -= dt;
      this.hookPos.copy(e.position).add(new THREE.Vector3(0, e.height * 0.55, 0));
      this.tetherTension01 = 0.92;

      // Steer the charging Boar toward cursor / WASD!
      const steerX = moveDirWorldXZ.lengthSq() > 0.1 ? moveDirWorldXZ.x : this.aimX;
      const steerZ = moveDirWorldXZ.lengthSq() > 0.1 ? moveDirWorldXZ.y : this.aimZ;
      e.facingX = THREE.MathUtils.lerp(e.facingX, steerX, 1 - Math.exp(-5.8 * dt));
      e.facingZ = THREE.MathUtils.lerp(e.facingZ, steerZ, 1 - Math.exp(-5.8 * dt));
      const fLen = Math.hypot(e.facingX, e.facingZ) || 1;
      e.facingX /= fLen;
      e.facingZ /= fLen;

      // Boar pulls the survivor slightly while dirt sprays from heels!
      const toBoarX = e.position.x - this.position.x;
      const toBoarZ = e.position.z - this.position.z;
      const dist = Math.hypot(toBoarX, toBoarZ) || 1;
      if (dist > 3.2) {
        this.velocity.x += (toBoarX / dist) * 18 * dt;
        this.velocity.z += (toBoarZ / dist) * 18 * dt;
      }
      if (Math.random() < dt * 22) {
        feel.spawnParticles({
          pos: this.position.clone().add(new THREE.Vector3(0, 0.1, 0)),
          count: 1,
          color: 0x8a7d67,
          speedMin: 1.0,
          speedMax: 3.0,
          scale: 0.65,
          life: 0.25,
        });
      }

      this.tetherStrainSoundAccum += dt;
      if (this.tetherStrainSoundAccum >= 0.14) {
        this.tetherStrainSoundAccum = 0;
        sfx.playTetherStrain(0.9);
      }

      if (!this.isHookHeld || this.tetherTimer <= 0) {
        this.latchedEnemy = null;
        this.hookState = 'idle';
        this.tetherTension01 = 0;
        sfx.playWhipThrow();
      }
      return;
    }

    if (this.hookState === 'tether_boulder') {
      // MORNINGSTAR FLAIL ORBIT ON LOOSE BOULDER!
      const b = this.latchedBoulder;
      if (!b) {
        this.releaseTetherCleanly();
        return;
      }
      this.tetherTimer -= dt;
      this.hookPos.copy(b.position).add(new THREE.Vector3(0, 0.45, 0));

      const rx = b.position.x - this.position.x;
      const rz = b.position.z - this.position.z;
      const dist = Math.hypot(rx, rz) || 0.01;
      const radX = rx / dist;
      const radZ = rz / dist;
      const tangX = -radZ;
      const tangZ = radX;

      const desiredAngle = Math.atan2(this.aimZ, this.aimX);
      const currentAngle = Math.atan2(rz, rx);
      let angleDiff = desiredAngle - currentAngle;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      const tangSpeed = THREE.MathUtils.clamp(angleDiff * 9.5 + 8.0 * this.swingAngularDir, -20, 20);
      const radialCorr = (3.1 - dist) * 12.5;
      b.velocity.x = tangX * tangSpeed + radX * radialCorr + this.velocity.x * 0.75;
      b.velocity.z = tangZ * tangSpeed + radZ * radialCorr + this.velocity.z * 0.75;

      const intensity = THREE.MathUtils.clamp(Math.abs(tangSpeed) / 16, 0.25, 1.0);
      this.tetherTension01 = intensity;
      this.tetherStrainSoundAccum += dt;
      if (this.tetherStrainSoundAccum >= 0.15) {
        this.tetherStrainSoundAccum = 0;
        sfx.playTetherStrain(intensity);
      }

      if (!this.isHookHeld || this.tetherTimer <= 0) {
        enemies.whipThrowTetheredBoulder(b, this.aimX, this.aimZ, intensity, cameraRig, feel);
        this.latchedBoulder = null;
        this.hookState = 'idle';
        this.tetherTension01 = 0;
      }
      return;
    }

    if (this.hookState === 'tether_anchor') {
      this.tetherTimer -= dt;
      // Track live Stalker anchor if orbiting a heavy giant monster!
      if (this.latchedEnemy) {
        if (this.latchedEnemy.dead) {
          this.releaseTetherCleanly();
          return;
        }
        this.hookPos
          .copy(this.latchedEnemy.position)
          .add(new THREE.Vector3(0, this.latchedEnemy.height * 0.55, 0));
      }
      return;
    }

    if (this.hookState === 'retract') {
      this.hookDist -= 44.0 * dt;
      this.hookPos.copy(handOrigin).addScaledVector(this.hookDir, Math.max(0, this.hookDist));
      if (this.hookDist <= 0.45) {
        this.hookState = 'idle';
      }
    }
  }

  private onHookLatch(
    hit: HookTarget3D,
    wantsTether: boolean,
    alreadyNotified: boolean,
    moveDirWorldXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem,
    enemies: EnemySystem
  ): void {
    if (!alreadyNotified) {
      feel.spawnImpactFlash(hit.point, cameraRig.heading, 1.05, 0xfaf2dc, 0.068);
    }

    if (hit.kind === 'projectile') {
      enemies.deflectProjectileToward(hit.projectile, this.aimX, this.aimZ, cameraRig, feel);
      this.grantCourageSurge(feel, true);
      this.boostFlow(0.95);
      feel.triggerHitstop(0.082);
      this.hookState = 'latched_pull';
      this.hookStateTimer = 0.14;
      return;
    }

    if (hit.kind === 'enemy') {
      const e = hit.enemy;
      const isChargingBoar = e.kind === 'boar' && e.state === 'attack_active';

      // Case 1: Hold RMB on a Charging Boar -> MATADOR RODEO TETHER!
      if (wantsTether && isChargingBoar) {
        if (!alreadyNotified) sfx.playHookLatch('flesh');
        this.latchedEnemy = e;
        this.hookState = 'tether_rodeo';
        this.tetherTimer = 1.15;
        this.tetherStrainSoundAccum = 0;
        feel.triggerHitstop(0.05);
        return;
      }

      // Case 2: Heavy Unstaggered Stalker -> Hold = High-Speed Flanking Orbit-Swing! Tap = Zip straight in!
      if (e.kind === 'stalker' && !e.isStaggered && !e.isInterruptibleWindup) {
        if (!alreadyNotified) sfx.playHookLatch('flesh');
        if (wantsTether) {
          const dx = e.position.x - this.position.x;
          const dz = e.position.z - this.position.z;
          const dist = Math.hypot(dx, dz);
          this.latchedEnemy = e;
          this.tetherLen = THREE.MathUtils.clamp(dist, 2.3, 5.5);
          const cross =
            dx * (moveDirWorldXZ.y || this.velocity.z) - dz * (moveDirWorldXZ.x || this.velocity.x);
          this.swingAngularDir = cross >= 0 ? 1 : -1;
          this.hookState = 'tether_anchor';
          this.tetherTimer = 1.35;
          this.actionState = 'hook_swing';
          this.isGrounded = false;
          this.ledgeVaultActive = true;
        } else {
          this.zipTarget.copy(e.position);
          this.zipIsLedgeVault = false;
          this.actionState = 'hook_zip';
          this.stateTimer = 0.42;
          this.hookState = 'latched_pull';
          this.hookStateTimer = 0.36;
        }
        return;
      }

      // Case 3: Hold RMB on Light/Med/Staggered Enemy -> LIVE LASSO WRECKING-BALL TETHER!
      if (wantsTether && !e.isInterruptibleWindup && e.isGrounded) {
        if (!alreadyNotified) sfx.playHookLatch('flesh');
        this.latchedEnemy = e;
        e.state = 'tethered';
        e.alreadyBowledIds.clear();
        e.wallSplattedThisFlight = false;
        this.hookState = 'tether_enemy';
        this.tetherTimer = 1.65;
        this.tetherLen = THREE.MathUtils.clamp(
          Math.hypot(e.position.x - this.position.x, e.position.z - this.position.z),
          2.6,
          4.2
        );
        this.tetherStrainSoundAccum = 0;
        feel.triggerHitstop(0.045);
        return;
      }

      // Case 4: Tap RMB -> SNAP-YANK / AIR-SPIKE / WINDUP INTERRUPT!
      this.latchedEnemy = e;
      const { interruptedAttack, airSpiked } = enemies.yankEnemyWithHook(
        e,
        this.position,
        moveDirWorldXZ,
        cameraRig,
        feel
      );
      this.hookYankTempoTimer = 0.44;
      this.boostFlow(interruptedAttack || airSpiked ? 0.9 : 0.45);
      if (interruptedAttack) {
        this.grantCourageSurge(feel, true);
      } else if (airSpiked) {
        this.hookCooldown = 0.14;
      }
      this.hookState = 'latched_pull';
      this.hookStateTimer = 0.18;
      return;
    }

    if (hit.kind === 'boulder') {
      if (!alreadyNotified) sfx.playHookLatch('stone');
      this.latchedBoulder = hit.boulder;
      if (wantsTether) {
        hit.boulder.tethered = true;
        hit.boulder.hitIds.clear();
        this.hookState = 'tether_boulder';
        this.tetherTimer = 1.75;
        this.swingAngularDir = 1;
        this.tetherStrainSoundAccum = 0;
        feel.triggerHitstop(0.04);
      } else {
        enemies.yankBoulderWithHook(
          hit.boulder,
          this.position,
          moveDirWorldXZ,
          cameraRig,
          feel
        );
        this.hookState = 'latched_pull';
        this.hookStateTimer = 0.18;
      }
      return;
    }

    // Anchor Post, Totem, Climbable Ledge, or Wall!
    if (!alreadyNotified) sfx.playHookLatch('stone');
    feel.spawnParticles({
      pos: hit.point,
      count: 6,
      color: 0x7c786e,
      speedMin: 1.5,
      speedMax: 4.2,
      scale: 0.65,
    });

    if (hit.kind === 'totem') {
      hit.totem.velX -= this.hookDir.x * 18;
      hit.totem.velZ -= this.hookDir.z * 18;
    }

    if (wantsTether) {
      // HIGH-SPEED PENDULUM ORBIT SWING!
      const dx = hit.point.x - this.position.x;
      const dz = hit.point.z - this.position.z;
      const dist = Math.hypot(dx, dz);
      this.tetherLen = THREE.MathUtils.clamp(dist, 2.4, 7.5);
      // Determine natural clockwise/CCW swing direction from player's current motion/WASD
      const cross =
        dx * (moveDirWorldXZ.y || this.velocity.z) - dz * (moveDirWorldXZ.x || this.velocity.x);
      this.swingAngularDir = cross >= 0 ? 1 : -1;
      this.hookState = 'tether_anchor';
      this.tetherTimer = 1.45;
      this.actionState = 'hook_swing';
      this.isGrounded = false;
      this.ledgeVaultActive = true;
      return;
    }

    // SNAP-TAP: 3D Parabolic Zip & Auto Ledge-Vault UP onto Cliffs / Viaduct Bridge!
    if (hit.kind === 'anchor') {
      this.zipTarget.copy(hit.anchor.landingPos);
      this.zipIsLedgeVault = hit.anchor.landingPos.y > this.position.y + 0.45;
    } else if (hit.kind === 'ledge') {
      this.zipTarget.copy(hit.landing);
      this.zipIsLedgeVault = true;
    } else if (hit.kind === 'totem') {
      this.zipTarget.copy(hit.totem.position);
      this.zipIsLedgeVault = false;
    } else {
      this.zipTarget.set(
        hit.point.x + hit.normal.x * 0.65,
        this.position.y,
        hit.point.z + hit.normal.z * 0.65
      );
      this.zipIsLedgeVault = false;
    }

    this.actionState = 'hook_zip';
    this.stateTimer = 0.46;
    this.hookState = 'latched_pull';
    this.hookStateTimer = 0.42;
    this.isGrounded = false;
    this.ledgeVaultActive = true;
  }

  private updateRopeVisuals(_rawDt: number): void {
    if (this.hookState === 'idle') {
      for (let i = 0; i < ROPE_SEGMENTS; i++) this.ropeSegments[i].visible = false;
      this.hookHeadMesh.visible = false;
      return;
    }

    const start = new THREE.Vector3(
      this.position.x + this.facingX * 0.25,
      this.position.y + 0.86,
      this.position.z + this.facingZ * 0.25
    );
    const diff = new THREE.Vector3().subVectors(this.hookPos, start);
    const totalLen = diff.length();

    if (totalLen < 0.12) {
      for (let i = 0; i < ROPE_SEGMENTS; i++) this.ropeSegments[i].visible = false;
      this.hookHeadMesh.visible = false;
      return;
    }

    // Diegetic rope tension color: dark hemp -> warm ember-taut when straining!
    if (this.tetherTension01 > 0.25) {
      const baseCol = new THREE.Color(0x2a231b);
      const tautCol = new THREE.Color(0xe6844c);
      this.ropeMat.color.copy(baseCol).lerp(tautCol, this.tetherTension01);
    } else {
      this.ropeMat.color.setHex(0x2a231b);
    }

    // Perpendicular lateral vector for whip-crack waves & bowstring vibration
    const dirNorm = diff.clone().divideScalar(totalLen);
    const side = new THREE.Vector3(-dirNorm.z, 0, dirNorm.x);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    else side.normalize();

    const isWhip = this.hookState === 'outbound' || this.hookState === 'retract';
    const isTaut = this.isTetherActive || this.actionState === 'hook_zip' || this.actionState === 'hook_reel_strike';

    const prevPt = new THREE.Vector3();
    const curPt = new THREE.Vector3();

    for (let i = 0; i < ROPE_SEGMENTS; i++) {
      const t0 = i / ROPE_SEGMENTS;
      const t1 = (i + 1) / ROPE_SEGMENTS;

      const evalPt = (t: number, out: THREE.Vector3) => {
        out.copy(start).lerp(this.hookPos, t);
        const envelope = Math.sin(t * Math.PI);
        if (isWhip) {
          const wave = Math.sin(t * Math.PI * 3.0 - this.hookWhipPhase) * 0.22 * envelope;
          out.addScaledVector(side, wave);
          out.y += Math.cos(t * Math.PI * 2.0 - this.hookWhipPhase) * 0.1 * envelope;
        } else if (isTaut) {
          // Subtle bowstring vibration proportional to tension!
          const vib =
            Math.sin(this.hookWhipPhase * 2.4 + t * 8) * (0.02 + this.tetherTension01 * 0.045) * envelope;
          out.addScaledVector(side, vib);
        } else {
          // Slight natural catenary sag
          out.y -= 0.18 * envelope;
        }
      };

      evalPt(t0, prevPt);
      evalPt(t1, curPt);
      const segLen = prevPt.distanceTo(curPt);
      const segMesh = this.ropeSegments[i];
      segMesh.visible = true;
      segMesh.position.copy(prevPt);
      segMesh.lookAt(curPt);
      const thick = isTaut ? 1.0 + this.tetherTension01 * 0.3 : 1.0;
      segMesh.scale.set(thick, thick, Math.max(0.01, segLen + 0.02));
    }

    this.hookHeadMesh.visible = true;
    this.hookHeadMesh.position.copy(this.hookPos);
    this.hookHeadMesh.lookAt(this.hookPos.clone().add(diff));
  }

  private findGroundBelowY(world: CollisionWorld): number {
    const f = world.findSupportingFloor(
      this.position.x,
      this.position.z,
      this.position.y + 0.3,
      CHAR_HEIGHT
    );
    return f ? f.y : -1.05;
  }

  private tryHorizontalMove(
    dx: number,
    dz: number,
    world: CollisionWorld,
    feel: GameFeelSystem
  ): boolean {
    const baseAngle = Math.atan2(dz, dx);
    const dist = Math.hypot(dx, dz);

    const slideOffsets = [0, 0.35, -0.35, 0.72, -0.72, 1.12, -1.12, 1.42, -1.42];

    for (let i = 0; i < slideOffsets.length; i++) {
      const offset = slideOffsets[i];
      const angle = baseAngle + offset;
      const scale = Math.max(0.22, Math.cos(offset));
      const candRawX = this.position.x + Math.cos(angle) * dist * scale;
      const candRawZ = this.position.z + Math.sin(angle) * dist * scale;

      const stepClearance = this.isGrounded ? MAX_STEP_UP : 0.25;
      const resolved = world.resolveHorizontalCylinderDetailed(
        candRawX,
        this.position.y,
        candRawZ,
        CHAR_RADIUS,
        stepClearance,
        CHAR_HEIGHT
      );

      // AUTO LEDGE-MANTLE / CLAMBER when airborne & pushing into a climbable cliff lip!
      if (i === 0 && resolved.hitWall && !this.isGrounded && this.velocity.y > -8.5) {
        const ledge = world.findLedgeTopAbove(
          candRawX,
          candRawZ,
          Math.cos(angle),
          Math.sin(angle),
          this.position.y + 0.25,
          this.position.y + 1.55,
          CHAR_HEIGHT
        );
        if (ledge) {
          this.position.set(ledge.x, ledge.y + 0.08, ledge.z);
          this.velocity.y = Math.max(this.velocity.y, 4.2);
          this.landSquash = -0.18;
          sfx.playMantleVault();
          feel.spawnParticles({
            pos: new THREE.Vector3(ledge.x, ledge.y + 0.05, ledge.z),
            count: 5,
            color: 0x8a7d67,
            speedMin: 1.0,
            speedMax: 3.0,
            scale: 0.65,
            life: 0.25,
          });
          return true;
        }
      }

      const maxFloorY = this.position.y + (this.isGrounded ? MAX_STEP_UP : 0.32);
      const nextFloor = world.findSupportingFloor(
        resolved.x,
        resolved.z,
        maxFloorY,
        CHAR_HEIGHT
      );

      if (!nextFloor && !this.ledgeVaultActive) continue;
      if (nextFloor && nextFloor.y < MIN_SAFE_LAND_Y && !this.ledgeVaultActive) continue;

      if (!this.ledgeVaultActive) {
        const edgeCheck = world.findSupportingFloor(
          resolved.x + Math.cos(angle) * 0.22,
          resolved.z + Math.sin(angle) * 0.22,
          maxFloorY + 0.5,
          CHAR_HEIGHT
        );
        if (!edgeCheck || edgeCheck.y < MIN_SAFE_LAND_Y) continue;
      }

      if (this.isGrounded && !this.ledgeVaultActive && nextFloor) {
        const drop = this.position.y - nextFloor.y;
        if (drop > MAX_WALK_DROP) {
          continue;
        }
      }

      const actualMoved = Math.hypot(
        resolved.x - this.position.x,
        resolved.z - this.position.z
      );
      if (actualMoved > dist * 0.08) {
        this.position.x = resolved.x;
        this.position.z = resolved.z;
        return true;
      }
    }

    return false;
  }

  private updateVisuals(dt: number, cameraHeading: number, world: CollisionWorld): void {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const isMoving = horizSpeed > 0.45 && this.actionState === 'normal';

    this.landSquash = THREE.MathUtils.lerp(this.landSquash, 0, 1 - Math.exp(-14 * dt));

    if (isMoving && this.isGrounded) {
      this.walkCycle += dt * horizSpeed * 2.35;
      this.idleTime = 0;
      const footPhase = Math.floor(this.walkCycle) % 4;
      if ((footPhase === 0 || footPhase === 2) && footPhase !== this.lastFootPhase) {
        this.lastFootPhase = footPhase;
        const isStoneOrBridge = this.position.y > 1.8 || this.position.z < -5.5;
        sfx.playFootstep(isStoneOrBridge, 0.85);
      }
    } else {
      this.idleTime += dt;
      this.lastFootPhase = -1;
    }

    let chargeJitterX = 0;
    let chargeJitterZ = 0;
    if (this.actionState === 'charging') {
      const mag = Math.min(0.06, this.attackHoldTime * 0.095);
      chargeJitterX = Math.sin(this.idleTime * 62) * mag;
      chargeJitterZ = Math.cos(this.idleTime * 54) * mag;
    }

    this.group.position.set(
      this.position.x + chargeJitterX,
      this.position.y,
      this.position.z + chargeJitterZ
    );
    this.billboardPivot.rotation.y = cameraHeading;

    const toCamX = Math.sin(cameraHeading);
    const toCamZ = Math.cos(cameraHeading);
    const camRightX = Math.cos(cameraHeading);
    const camRightZ = -Math.sin(cameraHeading);

    const dotTowardCam = this.facingX * toCamX + this.facingZ * toCamZ;
    const dotRight = this.facingX * camRightX + this.facingZ * camRightZ;

    let dir: FacingDir = 'front';
    let flipX = 1;

    if (Math.abs(dotRight) > Math.abs(dotTowardCam) * 0.92) {
      dir = 'side';
      flipX = dotRight >= 0 ? 1 : -1;
    } else if (dotTowardCam >= 0) {
      dir = 'front';
      flipX = dotRight >= 0 ? 1 : -1;
    } else {
      dir = 'back';
      flipX = dotRight >= 0 ? 1 : -1;
    }
    this.currentFlipX = dir === 'side' ? flipX : 1;

    let pose: AnimPose = 'idle';
    if (
      !this.isGrounded ||
      this.actionState === 'dashing' ||
      this.actionState === 'hook_zip' ||
      this.actionState === 'hook_swing' ||
      this.actionState === 'hook_reel_strike'
    ) {
      pose = 'air';
    } else if (isMoving) {
      const phase = Math.floor(this.walkCycle) % 4;
      if (phase === 0) pose = 'stepA';
      else if (phase === 2) pose = 'stepB';
      else pose = 'idle';
    } else if (
      this.actionState === 'slash_active' ||
      this.actionState === 'dash_strike' ||
      this.actionState === 'heavy_active'
    ) {
      pose = 'stepA';
    }

    const nextTex = this.textures[`${dir}_${pose}`];
    if (this.spriteMat.map !== nextTex) {
      this.spriteMat.map = nextTex;
      this.spriteMat.needsUpdate = true;
    }

    if (this.invulnTimer > 0 && this.actionState !== 'dashing') {
      const blink = Math.sin(this.invulnTimer * 46) > 0 ? 1.0 : 0.55;
      this.spriteMat.color.setRGB(1.0, blink * 0.86, blink * 0.82);
    } else if (this.courageSurgeTimer > 0) {
      this.spriteMat.color.setHex(0xfff0e4);
    } else {
      this.spriteMat.color.setHex(0xffffff);
    }

    let bobY = 0;
    let tiltZ = 0;
    let scaleX = 1 + this.landSquash * 0.55;
    let scaleY = 1 - this.landSquash;

    if (this.actionState === 'dashing' || this.actionState === 'dash_strike') {
      tiltZ = -flipX * 0.26;
      scaleX *= 1.15;
      scaleY *= 0.85;
    } else if (this.actionState === 'hook_swing') {
      tiltZ = -flipX * 0.28;
      scaleX *= 1.08;
      scaleY *= 0.94;
    } else if (this.actionState === 'charging') {
      tiltZ = flipX * 0.16;
    } else if (
      this.actionState === 'slash_active' ||
      this.actionState === 'heavy_active' ||
      this.actionState === 'air_slash'
    ) {
      tiltZ = -flipX * 0.2;
    } else if (this.actionState === 'plunge_coil' || this.actionState === 'plunge_dive') {
      scaleX *= 0.88;
      scaleY *= 1.18;
    } else if (this.isGrounded && isMoving) {
      bobY = Math.abs(Math.sin(this.walkCycle * Math.PI * 0.5)) * 0.09;
      tiltZ = Math.sin(this.walkCycle * Math.PI * 0.5) * 0.065;
      scaleY *= 1 + Math.abs(Math.sin(this.walkCycle * Math.PI * 0.5)) * 0.035;
    } else if (this.isGrounded) {
      scaleY *= 1 + Math.sin(this.idleTime * 2.8) * 0.014;
    }

    const spriteFlip = dir === 'side' ? flipX : 1;
    this.spriteMesh.position.y = bobY;
    this.spriteMesh.rotation.z = tiltZ;
    this.spriteMesh.scale.set(spriteFlip * scaleX, scaleY, 1);

    // =====================================================================
    // ARTICULATED SURVIVOR'S BILLHOOK-CLEAVER POSE & DIEGETIC GLINTS
    // =====================================================================
    const aimDotCam = this.aimX * toCamX + this.aimZ * toCamZ;
    const aimDotRight = this.aimX * camRightX + this.aimZ * camRightZ;
    const sideSign = (this.actionState === 'normal' ? dotRight : aimDotRight) >= 0 ? 1 : -1;
    const baseAimAngle = Math.atan2(-aimDotCam * 0.62, aimDotRight);

    let wepAngle = sideSign > 0 ? -0.35 : Math.PI + 0.35;
    let wepScale = 1.0;

    if (this.actionState === 'charging') {
      const p = Math.min(1, this.attackHoldTime / FULL_CHARGE_TIME);
      wepAngle = baseAimAngle + sideSign * (1.75 + p * 0.52);
      wepScale = 1.06 + p * 0.18;
    } else if (this.actionState === 'slash_windup' || this.actionState === 'heavy_windup') {
      const swingSign = this.comboIndex === 1 ? -1 : 1;
      wepAngle = this.currentAttackIsUppercut
        ? baseAimAngle - sideSign * 1.45
        : baseAimAngle + sideSign * swingSign * 1.62;
    } else if (
      this.actionState === 'slash_active' ||
      this.actionState === 'slash_recover'
    ) {
      const prevIdx =
        this.actionState === 'slash_active'
          ? this.comboIndex
          : (((this.comboIndex + 3) % 4) as 0 | 1 | 2 | 3);
      const swingSign = prevIdx === 1 ? -1 : 1;
      wepAngle =
        prevIdx === 2
          ? baseAimAngle + sideSign * 1.38 // High rising billhook follow-through!
          : baseAimAngle - sideSign * swingSign * 1.58;
      wepScale = prevIdx >= 2 ? 1.18 : 1.05;
    } else if (this.actionState === 'dash_strike' || this.actionState === 'air_slash') {
      wepAngle = baseAimAngle - sideSign * 0.25;
      wepScale = 1.18;
    } else if (
      this.actionState === 'heavy_active' ||
      this.actionState === 'heavy_recover'
    ) {
      wepAngle = baseAimAngle - sideSign * 1.85;
      wepScale = 1.26;
    } else if (this.actionState === 'plunge_coil') {
      wepAngle = Math.PI * 0.52;
      wepScale = 1.18;
    } else if (this.actionState === 'plunge_dive') {
      wepAngle = -Math.PI * 0.52;
      wepScale = 1.24;
    } else if (isMoving) {
      const swing = Math.sin(this.walkCycle * Math.PI * 0.5) * 0.18;
      wepAngle = sideSign > 0 ? -0.32 + swing : Math.PI + 0.32 - swing;
    }

    this.weaponPivot.position.set(
      sideSign * 0.22,
      0.78 + bobY,
      dotTowardCam >= -0.15 ? 0.11 : -0.09
    );
    this.weaponMesh.rotation.z = wepAngle;
    this.weaponMesh.scale.set(wepScale, sideSign > 0 ? wepScale : -wepScale, 1);

    if (this.courageSurgeTimer > 0) {
      this.weaponMat.color.setHex(0xffb48a);
    } else {
      this.weaponMat.color.setHex(0xffffff);
    }

    if (this.tempoWindowActive || this.hookYankTempoTimer > 0) {
      this.tipGlintMat.opacity = 0.95;
      this.tipGlintMat.color.setHex(this.hookYankTempoTimer > 0 ? 0xffd89c : 0xfff8e0);
      this.tipGlintMesh.scale.setScalar(0.98);
      this.tipGlintMesh.rotation.z += dt * 12;
    } else if (this.actionState === 'charging' && this.chargeReadyNotified) {
      this.tipGlintMat.opacity = 0.96;
      this.tipGlintMat.color.setHex(0xffb478);
      this.tipGlintMesh.scale.setScalar(1.2);
      this.tipGlintMesh.rotation.z += dt * 18;
    } else if (this.actionState === 'charging' && this.chargeTier1Notified) {
      this.tipGlintMat.opacity = 0.72;
      this.tipGlintMat.color.setHex(0xfaf0d6);
      this.tipGlintMesh.scale.setScalar(0.85);
      this.tipGlintMesh.rotation.z += dt * 12;
    } else if (this.courageSurgeTimer > 0) {
      this.tipGlintMat.opacity = 0.82;
      this.tipGlintMat.color.setHex(0xff8454);
      this.tipGlintMesh.scale.setScalar(0.86);
      this.tipGlintMesh.rotation.z += dt * 10;
    } else {
      this.tipGlintMat.opacity = 0;
    }

    const shadowFloor = world.findSupportingFloor(
      this.position.x,
      this.position.z,
      this.position.y + 0.35,
      CHAR_HEIGHT
    );
    const shadowY = shadowFloor ? shadowFloor.y : this.position.y;
    const heightAboveFloor = Math.max(0, this.position.y - shadowY);
    const shadowScale = THREE.MathUtils.clamp(1 - heightAboveFloor * 0.14, 0.38, 1.0);

    this.shadowMesh.position.set(this.position.x, shadowY + 0.025, this.position.z);
    this.shadowMesh.scale.setScalar(shadowScale);
    this.shadowMat.opacity = 0.42 * shadowScale;

    if (shadowFloor) {
      const up = new THREE.Vector3(0, 1, 0);
      const norm = new THREE.Vector3(shadowFloor.nx, shadowFloor.ny, shadowFloor.nz).normalize();
      this.shadowMesh.quaternion.setFromUnitVectors(up, norm);
    } else {
      this.shadowMesh.quaternion.identity();
    }
  }

  public dispose(): void {
    Object.values(this.textures).forEach((t) => t.dispose());
    this.weaponTex.dispose();
    this.spriteMesh.geometry.dispose();
    this.spriteMat.dispose();
    this.weaponMesh.geometry.dispose();
    this.weaponMat.dispose();
    this.tipGlintMesh.geometry.dispose();
    this.tipGlintMat.dispose();
    this.ropeSegGeo.dispose();
    this.ropeMat.dispose();
    this.hookHeadMesh.geometry.dispose();
    this.hookHeadMat.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMat.dispose();
  }
}

function createSparkGlintGeometry(): THREE.BufferGeometry {
  const verts: number[] = [0, 0, 0];
  const indices: number[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.36 : 0.07;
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

function createBillhookWeaponTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const ink = '#191816';

  ctx.fillStyle = '#6e5036';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5.5;
  ctx.beginPath();
  ctx.moveTo(18, 44);
  ctx.quadraticCurveTo(96, 40, 168, 43);
  ctx.lineTo(168, 55);
  ctx.quadraticCurveTo(96, 52, 18, 56);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#cfc7b4';
  ctx.beginPath();
  ctx.moveTo(154, 40);
  ctx.lineTo(222, 22);
  ctx.quadraticCurveTo(246, 26, 242, 54);
  ctx.lineTo(224, 66);
  ctx.lineTo(216, 50);
  ctx.lineTo(192, 66);
  ctx.lineTo(154, 58);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#faf4e6';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(164, 38);
  ctx.lineTo(220, 26);
  ctx.lineTo(236, 48);
  ctx.stroke();

  ctx.fillStyle = '#8f4c3a';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 4.5;
  ctx.fillRect(148, 38, 20, 22);
  ctx.strokeRect(148, 38, 20, 22);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createCharacterSpriteTextures(): Record<`${FacingDir}_${AnimPose}`, THREE.CanvasTexture> {
  const dirs: FacingDir[] = ['front', 'back', 'side'];
  const poses: AnimPose[] = ['idle', 'stepA', 'stepB', 'air'];
  const out = {} as Record<`${FacingDir}_${AnimPose}`, THREE.CanvasTexture>;

  for (const dir of dirs) {
    for (const pose of poses) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 320;
      const ctx = canvas.getContext('2d')!;
      drawPaperCharacter(ctx, dir, pose);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      out[`${dir}_${pose}`] = tex;
    }
  }

  return out;
}

function drawPaperCharacter(
  ctx: CanvasRenderingContext2D,
  dir: FacingDir,
  pose: AnimPose
): void {
  ctx.clearRect(0, 0, 256, 320);

  const cx = 128;
  const footBaseY = 304;

  const ink = '#191816';
  const skin = '#ebe1cd';
  const hair = '#262422';
  const coat = '#3c3b37';
  const scarf = '#8f4c3a';
  const pants = '#252422';

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  let leftFootX = cx - 18;
  let leftFootY = footBaseY;
  let rightFootX = cx + 18;
  let rightFootY = footBaseY;

  let leftHandOffset = { x: -34, y: 215 };
  let rightHandOffset = { x: 34, y: 215 };

  if (dir === 'side') {
    if (pose === 'idle') {
      leftFootX = cx - 5;
      rightFootX = cx + 7;
    } else if (pose === 'stepA') {
      leftFootX = cx - 26;
      leftFootY = footBaseY - 8;
      rightFootX = cx + 24;
      rightFootY = footBaseY - 2;
      leftHandOffset = { x: 24, y: 210 };
      rightHandOffset = { x: -22, y: 212 };
    } else if (pose === 'stepB') {
      leftFootX = cx + 24;
      leftFootY = footBaseY - 2;
      rightFootX = cx - 26;
      rightFootY = footBaseY - 8;
      leftHandOffset = { x: -22, y: 212 };
      rightHandOffset = { x: 24, y: 210 };
    } else if (pose === 'air') {
      leftFootX = cx - 20;
      leftFootY = footBaseY - 18;
      rightFootX = cx + 22;
      rightFootY = footBaseY - 12;
      leftHandOffset = { x: -18, y: 186 };
      rightHandOffset = { x: 24, y: 184 };
    }
  } else {
    if (pose === 'stepA') {
      leftFootY = footBaseY - 16;
      rightFootY = footBaseY;
      leftHandOffset = { x: -38, y: 204 };
      rightHandOffset = { x: 36, y: 220 };
    } else if (pose === 'stepB') {
      leftFootY = footBaseY;
      rightFootY = footBaseY - 16;
      leftHandOffset = { x: -36, y: 220 };
      rightHandOffset = { x: 38, y: 204 };
    } else if (pose === 'air') {
      leftFootX = cx - 23;
      leftFootY = footBaseY - 16;
      rightFootX = cx + 23;
      rightFootY = footBaseY - 16;
      leftHandOffset = { x: -44, y: 186 };
      rightHandOffset = { x: 44, y: 186 };
    }
  }

  const drawArm = (hx: number, hy: number, shoulderX: number, shoulderY: number) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY);
    ctx.quadraticCurveTo((shoulderX + hx) * 0.5, (shoulderY + hy) * 0.5 + 8, hx, hy);
    ctx.stroke();

    ctx.fillStyle = skin;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  if (dir === 'side') {
    drawArm(cx + leftHandOffset.x, leftHandOffset.y, cx, 178);
  }

  const hipY = 242;
  const drawLeg = (hipX: number, fx: number, fy: number) => {
    ctx.strokeStyle = pants;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(fx, fy - 7);
    ctx.stroke();

    ctx.fillStyle = ink;
    ctx.beginPath();
    const bootDir = dir === 'side' ? 8 : 0;
    ctx.ellipse(fx + bootDir * 0.4, fy - 4, 11, 6.5, 0, 0, Math.PI * 2);
    ctx.fill();
  };

  if (dir === 'side') {
    drawLeg(cx - 3, leftFootX, leftFootY);
    drawLeg(cx + 3, rightFootX, rightFootY);
  } else {
    drawLeg(cx - 14, leftFootX, leftFootY);
    drawLeg(cx + 14, rightFootX, rightFootY);
  }

  if (dir !== 'side') {
    drawArm(cx + leftHandOffset.x, leftHandOffset.y, cx - 22, 178);
    drawArm(cx + rightHandOffset.x, rightHandOffset.y, cx + 22, 178);
  }

  const torsoTopW = dir === 'side' ? 20 : 25;
  const torsoBotW = dir === 'side' ? 27 : 33;
  ctx.fillStyle = coat;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(cx - torsoTopW, 170);
  ctx.lineTo(cx + torsoTopW, 170);
  ctx.lineTo(cx + torsoBotW, 246);
  ctx.lineTo(cx + torsoBotW * 0.35, 241);
  ctx.lineTo(cx, 248);
  ctx.lineTo(cx - torsoBotW * 0.35, 241);
  ctx.lineTo(cx - torsoBotW, 246);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  if (dir === 'front') {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, 182);
    ctx.lineTo(cx, 245);
    ctx.stroke();
  }

  ctx.fillStyle = scarf;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(cx, 171, torsoTopW + 4, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (dir === 'back') {
    ctx.beginPath();
    ctx.moveTo(cx + 6, 174);
    ctx.lineTo(cx + 18, 206);
    ctx.lineTo(cx + 5, 204);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  if (dir === 'side') {
    drawArm(cx + rightHandOffset.x, rightHandOffset.y, cx + 2, 179);
  }

  const headY = 122;
  ctx.fillStyle = skin;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6.5;

  ctx.beginPath();
  if (dir === 'side') {
    ctx.ellipse(cx + 4, headY, 39, 45, -0.04, 0, Math.PI * 2);
  } else {
    ctx.ellipse(cx, headY, 44, 46, 0, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.stroke();

  if (dir === 'side') {
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(cx - 12, headY + 6, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  ctx.fillStyle = hair;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;

  if (dir === 'front') {
    ctx.beginPath();
    ctx.moveTo(cx - 43, headY - 6);
    ctx.lineTo(cx - 56, headY - 26);
    ctx.lineTo(cx - 35, headY - 32);
    ctx.lineTo(cx - 42, headY - 58);
    ctx.lineTo(cx - 14, headY - 45);
    ctx.lineTo(cx - 4, headY - 72);
    ctx.lineTo(cx + 16, headY - 46);
    ctx.lineTo(cx + 44, headY - 60);
    ctx.lineTo(cx + 36, headY - 31);
    ctx.lineTo(cx + 56, headY - 24);
    ctx.lineTo(cx + 43, headY - 4);
    ctx.lineTo(cx + 26, headY - 20);
    ctx.lineTo(cx + 8, headY - 10);
    ctx.lineTo(cx - 8, headY - 22);
    ctx.lineTo(cx - 26, headY - 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const drawFrontEye = (ex: number, ey: number) => {
      ctx.fillStyle = '#faf6eb';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.ellipse(ex, ey, 9.5, 12, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(ex, ey + 1, 3.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = ink;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(ex - 10, ey - 17);
      ctx.quadraticCurveTo(ex, ey - 22, ex + 10, ey - 16);
      ctx.stroke();
    };

    drawFrontEye(cx - 16, headY + 8);
    drawFrontEye(cx + 16, headY + 8);

    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, headY + 14);
    ctx.lineTo(cx - 3, headY + 23);
    ctx.lineTo(cx + 2, headY + 24);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - 10, headY + 34);
    ctx.quadraticCurveTo(cx, headY + 31, cx + 10, headY + 34);
    ctx.stroke();
  } else if (dir === 'side') {
    ctx.beginPath();
    ctx.moveTo(cx + 34, headY - 18);
    ctx.lineTo(cx + 48, headY - 38);
    ctx.lineTo(cx + 22, headY - 42);
    ctx.lineTo(cx + 26, headY - 68);
    ctx.lineTo(cx - 4, headY - 48);
    ctx.lineTo(cx - 28, headY - 66);
    ctx.lineTo(cx - 26, headY - 38);
    ctx.lineTo(cx - 52, headY - 36);
    ctx.lineTo(cx - 34, headY - 14);
    ctx.lineTo(cx - 46, headY + 6);
    ctx.lineTo(cx - 24, headY + 12);
    ctx.lineTo(cx - 16, headY - 6);
    ctx.lineTo(cx + 10, headY - 18);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const ex = cx + 22;
    const ey = headY + 7;
    ctx.fillStyle = '#faf6eb';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.ellipse(ex, ey, 8.5, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(ex + 2.5, ey + 1, 3.8, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(ex - 9, ey - 16);
    ctx.quadraticCurveTo(ex + 1, ey - 21, ex + 9, ey - 15);
    ctx.stroke();

    ctx.fillStyle = skin;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(cx + 40, headY + 6);
    ctx.lineTo(cx + 51, headY + 16);
    ctx.lineTo(cx + 40, headY + 21);
    ctx.fill();
    ctx.stroke();

    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx + 25, headY + 32);
    ctx.lineTo(cx + 37, headY + 31);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(cx - 44, headY + 18);
    ctx.lineTo(cx - 56, headY - 18);
    ctx.lineTo(cx - 36, headY - 28);
    ctx.lineTo(cx - 42, headY - 58);
    ctx.lineTo(cx - 14, headY - 45);
    ctx.lineTo(cx - 2, headY - 72);
    ctx.lineTo(cx + 16, headY - 46);
    ctx.lineTo(cx + 44, headY - 58);
    ctx.lineTo(cx + 36, headY - 28);
    ctx.lineTo(cx + 56, headY - 18);
    ctx.lineTo(cx + 44, headY + 18);
    ctx.lineTo(cx + 26, headY + 34);
    ctx.lineTo(cx + 12, headY + 24);
    ctx.lineTo(cx, headY + 38);
    ctx.lineTo(cx - 12, headY + 24);
    ctx.lineTo(cx - 26, headY + 34);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
}
