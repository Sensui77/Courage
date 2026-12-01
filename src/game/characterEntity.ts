import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CollisionWorld } from './collisionWorld';
import { ActiveEnemyAttack, EnemyEntity, EnemySystem, LooseBoulder } from './enemySystem';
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
  | 'heavy_windup'
  | 'heavy_active'
  | 'heavy_recover'
  | 'plunge_coil'
  | 'plunge_dive'
  | 'plunge_recover'
  | 'dashing'
  | 'hook_zip'
  | 'hurt';

type BufferedCommand = 'attack' | 'dash' | 'hook' | null;

const CHAR_RADIUS = 0.38;
const CHAR_HEIGHT = 1.72;
const MAX_STEP_UP = 0.52;
const MAX_WALK_DROP = 1.25;
const MIN_SAFE_LAND_Y = -0.88; // Water surface sits at -1.05
const MOVE_SPEED = 6.9;
const GRAVITY = -22.5;
const JUMP_VELOCITY = 7.8;

const FULL_CHARGE_TIME = 0.44;
const MIN_CHARGE_HOLD = 0.17;

export class CharacterEntity {
  public readonly position = new THREE.Vector3(0, 0.6, 2.5);
  public readonly velocity = new THREE.Vector3(0, 0, 0);

  // World-space horizontal facing & aim vectors
  public facingX = 0.5;
  public facingZ = 0.866;
  public aimX = 0.5;
  public aimZ = 0.866;

  public isGrounded = true;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private ledgeVaultActive = false;

  private walkCycle = 0;
  private lastFootPhase = -1;
  private idleTime = 0;
  private landSquash = 0;

  // Combat State Machine
  public actionState: CombatActionState = 'normal';
  private stateTimer = 0;
  private comboIndex: 0 | 1 | 2 = 0;
  private comboResetTimer = 0;

  // Tempo Sweet-Spot & Charge State
  private tempoWindowActive = false;
  private tempoGlintPlayed = false;
  private currentSwingTempoBoost = false;
  private isAttackHeld = false;
  private attackHoldTime = 0;
  private chargeTickAccum = 0;
  private chargeReadyNotified = false;
  private pendingChargePower = 0;

  // Courage Surge (awarded on Perfect Clash Parry, Dash-Counter, or Windup Rope-Snag!)
  public courageSurgeTimer = 0;
  private surgeParticleAccum = 0;

  // Dash & Hurt Invulnerability
  private dashCooldown = 0;
  private invulnTimer = 0;
  private ghostSpawnAccum = 0;
  private dashDirX = 0;
  private dashDirZ = 1;
  private dashCounterTriggered = false;

  // Plunge Slam tracking
  private plungePeakY = 0;

  // Input Buffer (prevents eaten inputs — crucial for buttery Game Feel!)
  private bufferedCmd: BufferedCommand = null;
  private bufferTimer = 0;

  // Rope-Hook Projectile & Tether State
  private hookState: 'idle' | 'outbound' | 'latched_pull' | 'retract' = 'idle';
  private readonly hookPos = new THREE.Vector3();
  private readonly hookDir = new THREE.Vector3(0, 0, 1);
  private hookDist = 0;
  private hookStateTimer = 0;
  private hookCooldown = 0;
  private zipTarget = new THREE.Vector3();
  private latchedEnemy: EnemyEntity | null = null;
  private latchedBoulder: LooseBoulder | null = null;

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

  // Physical Rope-Hook Meshes
  private readonly ropeMesh: THREE.Mesh;
  private readonly ropeMat: THREE.MeshBasicMaterial;
  private readonly hookHeadMesh: THREE.Mesh;
  private readonly hookHeadMat: THREE.MeshLambertMaterial;

  private readonly textures: Record<`${FacingDir}_${AnimPose}`, THREE.CanvasTexture>;
  private readonly weaponTex: THREE.CanvasTexture;
  private currentFlipX = 1;

  constructor(scene: THREE.Scene) {
    this.textures = createCharacterSpriteTextures();
    this.weaponTex = createBillhookWeaponTexture();

    // Anchor sprite plane at bottom center (y = 0 at character's feet)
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

    // Articulated paper Survivor's Billhook-Halberd attached to character pivot
    const wepGeo = new THREE.PlaneGeometry(1.85, 0.72);
    wepGeo.translate(0.68, 0.04, 0); // Pivot at grip!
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

    // Diegetic Tempo Sweet-Spot & Charge Ready Glint right on weapon tip!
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

    // Crisp ground shadow projected onto the supporting 3D floor below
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

    // Taut Hemp Rope + Iron Gaff Hook in world space
    const ropeGeo = new THREE.CylinderGeometry(0.032, 0.032, 1.0, 6);
    ropeGeo.rotateX(Math.PI / 2);
    ropeGeo.translate(0, 0, 0.5);
    this.ropeMat = new THREE.MeshBasicMaterial({ color: 0x262019 });
    this.ropeMesh = new THREE.Mesh(ropeGeo, this.ropeMat);
    this.ropeMesh.visible = false;
    scene.add(this.ropeMesh);

    const hookGeo = new THREE.ConeGeometry(0.14, 0.36, 5);
    hookGeo.rotateX(Math.PI / 2);
    this.hookHeadMat = new THREE.MeshLambertMaterial({ color: 0xd8d0be, flatShading: true });
    this.hookHeadMesh = new THREE.Mesh(hookGeo, this.hookHeadMat);
    this.hookHeadMesh.visible = false;
    scene.add(this.hookHeadMesh);
  }

  public setAimDirection(dx: number, dz: number): void {
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      this.aimX = dx / len;
      this.aimZ = dz / len;
    }
  }

  public requestJump(): void {
    this.jumpBufferTimer = 0.15;
  }

  public onAttackPress(): void {
    this.isAttackHeld = true;
    this.attackHoldTime = 0;
    this.chargeTickAccum = 0;
    this.chargeReadyNotified = false;
    this.bufferedCmd = 'attack';
    this.bufferTimer = 0.17;
  }

  public onAttackRelease(): void {
    if (!this.isAttackHeld) return;
    this.isAttackHeld = false;

    if (this.actionState === 'charging') {
      const power = THREE.MathUtils.clamp(
        (this.attackHoldTime - MIN_CHARGE_HOLD) / (FULL_CHARGE_TIME - MIN_CHARGE_HOLD),
        0.15,
        1.0
      );
      this.startHeavySmash(power);
    }
  }

  public requestDash(): void {
    this.bufferedCmd = 'dash';
    this.bufferTimer = 0.16;
  }

  public requestHook(): void {
    this.bufferedCmd = 'hook';
    this.bufferTimer = 0.16;
  }

  public placeAt(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 20.0, CHAR_HEIGHT);
    const y = floor ? floor.y : 0.6;
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.actionState = 'normal';
    this.updateVisuals(0.016, Math.PI / 4, world);
  }

  private startComboSlash(enemies: EnemySystem): void {
    // Snap soft-magnetized aim toward cursor so melee swings feel effortless!
    const mag = enemies.getSoftMagnetizedAim(
      this.position.x,
      this.position.y,
      this.position.z,
      this.aimX,
      this.aimZ,
      4.2
    );
    this.facingX = mag.x;
    this.facingZ = mag.z;

    // If Courage Surge is active, an instant LMB tap unleashes a zero-windup Home-Run Smash!
    if (this.courageSurgeTimer > 0) {
      this.courageSurgeTimer = 0;
      this.startHeavySmash(1.0, true);
      return;
    }

    const hitSweetSpot = this.tempoWindowActive;
    this.currentSwingTempoBoost = hitSweetSpot;
    this.tempoWindowActive = false;

    if (this.comboResetTimer <= 0 && this.actionState === 'normal') {
      this.comboIndex = 0;
    }

    this.actionState = 'slash_windup';
    const baseWindup = this.comboIndex === 2 ? 0.085 : 0.052;
    this.stateTimer = hitSweetSpot ? baseWindup * 0.62 : baseWindup;
    this.landSquash = 0.12;
  }

  private startHeavySmash(power01: number, instantFromSurge = false): void {
    this.pendingChargePower = power01;
    this.facingX = this.aimX;
    this.facingZ = this.aimZ;
    this.actionState = 'heavy_windup';
    this.stateTimer = instantFromSurge ? 0.025 : 0.055;
    this.landSquash = -0.16;
  }

  private startPlungeSlam(): void {
    this.facingX = this.aimX;
    this.facingZ = this.aimZ;
    this.actionState = 'plunge_coil';
    this.stateTimer = 0.075; // Satisfying mid-air apex hang before meteoric drop!
    this.plungePeakY = this.position.y;
    this.velocity.set(this.facingX * 5.2, 2.2, this.facingZ * 5.2);
    this.landSquash = -0.22;
    sfx.playJump();
  }

  private startDash(moveDirWorldXZ: THREE.Vector2, cameraHeading: number, feel: GameFeelSystem): void {
    if (moveDirWorldXZ.lengthSq() > 0.04) {
      const len = moveDirWorldXZ.length();
      this.dashDirX = moveDirWorldXZ.x / len;
      this.dashDirZ = moveDirWorldXZ.y / len;
    } else {
      this.dashDirX = this.aimX;
      this.dashDirZ = this.aimZ;
    }

    this.facingX = this.dashDirX;
    this.facingZ = this.dashDirZ;
    this.actionState = 'dashing';
    this.stateTimer = 0.19;
    this.dashCooldown = 0.34;
    this.invulnTimer = Math.max(this.invulnTimer, 0.24);
    this.dashCounterTriggered = false;
    this.tempoWindowActive = false;
    this.ledgeVaultActive = true;

    this.velocity.x = this.dashDirX * 16.4;
    this.velocity.z = this.dashDirZ * 16.4;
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
      speedMax: 4.2,
      dirBias: new THREE.Vector3(-this.dashDirX, 0.2, -this.dashDirZ),
      scale: 0.75,
      life: 0.28,
    });
  }

  private castRopeHook(enemies: EnemySystem): void {
    const mag = enemies.getSoftMagnetizedAim(
      this.position.x,
      this.position.y,
      this.position.z,
      this.aimX,
      this.aimZ,
      10.2
    );
    this.facingX = mag.x;
    this.facingZ = mag.z;

    this.hookState = 'outbound';
    this.hookDist = 0.45;
    this.hookDir.set(mag.x, 0, mag.z).normalize();
    this.hookPos.set(
      this.position.x + mag.x * 0.45,
      this.position.y + 0.88,
      this.position.z + mag.z * 0.45
    );
    this.hookCooldown = 0.42;
    this.latchedEnemy = null;
    this.latchedBoulder = null;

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

    // If hitstop is active, only update visual tension & rope line!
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

    if (this.courageSurgeTimer > 0) {
      this.courageSurgeTimer = Math.max(0, this.courageSurgeTimer - dt);
      this.surgeParticleAccum += dt;
      if (this.surgeParticleAccum > 0.07) {
        this.surgeParticleAccum = 0;
        feel.spawnParticles({
          pos: this.position.clone().add(new THREE.Vector3(0, 0.9, 0)),
          count: 1,
          color: 0xd96142,
          speedMin: 0.6,
          speedMax: 1.6,
          upMin: 1.2,
          upMax: 2.8,
          scale: 0.6,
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
      this.coyoteTimer = 0.11;
      if (this.actionState !== 'dashing' && this.actionState !== 'hook_zip') {
        this.ledgeVaultActive = false;
      }
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // =====================================================================
    // 1. CONSUME BUFFERED COMMANDS WITH GENEROUS CANCEL HIERARCHY
    // =====================================================================
    // Dash cancels almost anything instantly (never trap the player!)
    if (
      this.bufferedCmd === 'dash' &&
      this.dashCooldown <= 0 &&
      this.actionState !== 'dashing' &&
      this.actionState !== 'plunge_dive'
    ) {
      this.bufferedCmd = null;
      this.startDash(moveDirWorldXZ, cameraHeading, feel);
    }

    // Jump cancels normal, charging, or attack recovery!
    const canJumpCancel =
      this.actionState === 'normal' ||
      this.actionState === 'charging' ||
      this.actionState === 'slash_recover' ||
      this.actionState === 'heavy_recover';

    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0 && canJumpCancel) {
      this.actionState = 'normal';
      this.tempoWindowActive = false;
      this.velocity.y = JUMP_VELOCITY;
      this.isGrounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.ledgeVaultActive = true;
      this.landSquash = -0.2;
      sfx.playJump();
    }

    // Rope-Hook can be thrown from normal, slash_recover, or heavy_recover!
    if (
      this.bufferedCmd === 'hook' &&
      this.hookCooldown <= 0 &&
      this.hookState === 'idle' &&
      (this.actionState === 'normal' ||
        this.actionState === 'slash_recover' ||
        this.actionState === 'heavy_recover')
    ) {
      this.bufferedCmd = null;
      this.tempoWindowActive = false;
      this.actionState = 'normal';
      this.castRopeHook(enemies);
    }

    // Attack command: Air Plunge if airborne, Flying Cleave if hook-zipping, Combo/Charge if grounded!
    if (this.bufferedCmd === 'attack') {
      if (this.actionState === 'hook_zip') {
        this.bufferedCmd = null;
        this.hookState = 'idle';
        this.startHeavySmash(0.85, true);
      } else if (
        !this.isGrounded &&
        this.actionState === 'normal' &&
        this.position.y - this.findGroundBelowY(world) > 0.45
      ) {
        this.bufferedCmd = null;
        this.startPlungeSlam();
      } else if (this.actionState === 'normal' || this.actionState === 'slash_recover') {
        this.bufferedCmd = null;
        this.startComboSlash(enemies);
      }
    }

    // Transition seamlessly into Charging Home-Run if player keeps holding LMB!
    if (
      this.isAttackHeld &&
      this.isGrounded &&
      this.attackHoldTime >= MIN_CHARGE_HOLD &&
      (this.actionState === 'normal' || this.actionState === 'slash_recover')
    ) {
      this.actionState = 'charging';
      this.tempoWindowActive = false;
    }

    // =====================================================================
    // 2. STEP ROPE-HOOK PROJECTILE & TETHER PHYSICS
    // =====================================================================
    this.stepRopeHook(dt, moveDirWorldXZ, cameraRig, world, enemies, feel);

    // =====================================================================
    // 3. STEP COMBAT ACTION STATE MACHINE
    // =====================================================================
    cameraRig.setChargeTension(0);

    switch (this.actionState) {
      case 'normal': {
        const inputLen = moveDirWorldXZ.length();
        const targetVx = inputLen > 0.01 ? moveDirWorldXZ.x * MOVE_SPEED : 0;
        const targetVz = inputLen > 0.01 ? moveDirWorldXZ.y * MOVE_SPEED : 0;
        const accelRate = this.isGrounded ? 22 : 11;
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
        // Allow slow shuffle-walk while coiling up a Home-Run Smash, always facing aim!
        this.facingX = this.aimX;
        this.facingZ = this.aimZ;
        const inputLen = moveDirWorldXZ.length();
        const shuffleSpeed = MOVE_SPEED * 0.42;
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
        this.landSquash = 0.14 + progress * 0.16;

        this.chargeTickAccum += dt;
        if (progress < 1.0 && this.chargeTickAccum >= 0.11) {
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
        } else if (progress >= 1.0 && !this.chargeReadyNotified) {
          this.chargeReadyNotified = true;
          sfx.playChargeReady();
          feel.spawnShockRing(
            this.position.clone(),
            new THREE.Vector3(0, 1, 0),
            0.25,
            1.25,
            0xfaf2dc,
            0.18
          );
        }

        if (!this.isAttackHeld) {
          this.startHeavySmash(Math.max(0.2, progress));
        }
        break;
      }

      case 'slash_windup': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-14 * dt);
        this.velocity.z *= Math.exp(-14 * dt);
        if (this.stateTimer <= 0) {
          this.actionState = 'slash_active';
          this.stateTimer = 0.075;

          // Tactile step-in lunge along strike direction!
          const lungeSpd =
            (this.comboIndex === 2 ? 13.8 : 11.2) * (this.currentSwingTempoBoost ? 1.18 : 1.0);
          this.velocity.x = this.facingX * lungeSpd;
          this.velocity.z = this.facingZ * lungeSpd;
          this.landSquash = -0.14;

          const swingDir: 1 | -1 = this.comboIndex === 1 ? -1 : 1;
          const isFinisher = this.comboIndex === 2;
          const boostMult = this.currentSwingTempoBoost ? 1.32 : 1.0;

          sfx.playSwing(this.comboIndex, this.currentSwingTempoBoost, false);
          feel.spawnSlashArc({
            origin: this.position
              .clone()
              .add(new THREE.Vector3(this.facingX * 0.3, 0.86, this.facingZ * 0.3)),
            dirX: this.facingX,
            dirZ: this.facingZ,
            radius: isFinisher ? 2.55 : 2.15,
            arcAngle: isFinisher ? Math.PI * 1.32 : Math.PI * 0.96,
            swingDir,
            tiltZ: this.comboIndex === 0 ? 0.14 : this.comboIndex === 1 ? -0.14 : 0.04,
            color: this.currentSwingTempoBoost
              ? 0xffd5b8
              : isFinisher
              ? 0xfaf2dc
              : 0xeae0ca,
            duration: isFinisher ? 0.16 : 0.125,
          });

          const { clashedAttack } = enemies.applyPlayerStrike(
            {
              originX: this.position.x,
              originY: this.position.y,
              originZ: this.position.z,
              dirX: this.facingX,
              dirZ: this.facingZ,
              reach: isFinisher ? 2.65 : 2.28,
              cosHalfArc: isFinisher ? -0.25 : 0.12,
              damage: Math.round((isFinisher ? 28 : 16) * boostMult),
              knockback: (isFinisher ? 14.5 : 7.6) * boostMult,
              liftY: isFinisher ? 3.8 : 0,
              heavyBreakGuard: isFinisher,
              isTempoBoost: this.currentSwingTempoBoost,
              isHomeRun: isFinisher && this.currentSwingTempoBoost,
              hitstop: isFinisher ? 0.072 : this.currentSwingTempoBoost ? 0.052 : 0.038,
            },
            cameraRig,
            feel,
            world
          );

          if (clashedAttack) {
            this.grantCourageSurge(feel);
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
          this.stateTimer = this.comboIndex === 2 ? 0.32 : 0.27;
          this.tempoGlintPlayed = false;
          this.comboIndex = ((this.comboIndex + 1) % 3) as 0 | 1 | 2;
          this.comboResetTimer = 0.55;
        }
        break;
      }

      case 'slash_recover': {
        this.stateTimer -= dt;
        this.velocity.x *= Math.exp(-16 * dt);
        this.velocity.z *= Math.exp(-16 * dt);

        // Sweet-Spot Rhythm Window opens mid-recovery!
        if (this.stateTimer <= 0.22 && this.stateTimer >= 0.04) {
          this.tempoWindowActive = true;
          if (!this.tempoGlintPlayed) {
            this.tempoGlintPlayed = true;
            sfx.playTempoGlint();
          }
        } else {
          this.tempoWindowActive = false;
        }

        // Allow early walk-out cancel near end of recovery so movement never feels sticky
        if (this.stateTimer <= 0.07 && moveDirWorldXZ.lengthSq() > 0.15) {
          this.tempoWindowActive = false;
          this.actionState = 'normal';
        } else if (this.stateTimer <= 0) {
          this.tempoWindowActive = false;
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

          // Explosive forward Home-Run lunge!
          const lunge = THREE.MathUtils.lerp(13.5, 18.0, p);
          this.velocity.x = this.facingX * lunge;
          this.velocity.z = this.facingZ * lunge;
          this.landSquash = 0.25;

          sfx.playSwing(2, true, true);
          feel.spawnSlashArc({
            origin: this.position
              .clone()
              .add(new THREE.Vector3(this.facingX * 0.4, 0.88, this.facingZ * 0.4)),
            dirX: this.facingX,
            dirZ: this.facingZ,
            radius: THREE.MathUtils.lerp(2.45, 3.05, p),
            arcAngle: Math.PI * 1.45,
            swingDir: 1,
            color: p >= 0.85 ? 0xffb088 : 0xffe4c4,
            duration: 0.19,
          });

          const { clashedAttack } = enemies.applyPlayerStrike(
            {
              originX: this.position.x,
              originY: this.position.y,
              originZ: this.position.z,
              dirX: this.facingX,
              dirZ: this.facingZ,
              reach: THREE.MathUtils.lerp(2.55, 3.1, p),
              cosHalfArc: -0.35,
              damage: Math.round(THREE.MathUtils.lerp(30, 46, p)),
              knockback: THREE.MathUtils.lerp(14.5, 22.5, p),
              liftY: THREE.MathUtils.lerp(3.6, 5.8, p),
              heavyBreakGuard: true,
              isTempoBoost: true,
              isHomeRun: p >= 0.55,
              hitstop: THREE.MathUtils.lerp(0.068, 0.098, p),
            },
            cameraRig,
            feel,
            world
          );

          if (clashedAttack) {
            this.grantCourageSurge(feel);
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
          this.stateTimer = 0.25;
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
          this.velocity.set(this.facingX * 7.2, -25.5, this.facingZ * 7.2);
          this.ledgeVaultActive = true;
          sfx.playSwing(2, false, true);
        }
        break;
      }

      case 'plunge_dive': {
        this.plungePeakY = Math.max(this.plungePeakY, this.position.y);
        this.velocity.y = -26.5;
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
        this.velocity.x *= Math.exp(-6.5 * dt);
        this.velocity.z *= Math.exp(-6.5 * dt);
        this.ghostSpawnAccum += dt;
        if (this.ghostSpawnAccum >= 0.055 && this.spriteMat.map) {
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
        }
        break;
      }

      case 'hook_zip': {
        this.stateTimer -= dt;
        const dx = this.zipTarget.x - this.position.x;
        const dy = this.zipTarget.y - this.position.y;
        const dz = this.zipTarget.z - this.position.z;
        const hDist = Math.hypot(dx, dz);

        if (hDist < 0.95 || this.stateTimer <= 0) {
          this.actionState = 'normal';
          this.hookState = 'idle';
          this.velocity.x *= 0.45;
          this.velocity.z *= 0.45;
          this.velocity.y = Math.max(this.velocity.y, 2.8);
        } else {
          const zipSpd = 20.5;
          this.velocity.x = (dx / hDist) * zipSpd;
          this.velocity.z = (dz / hDist) * zipSpd;
          this.velocity.y = THREE.MathUtils.clamp(dy * 7.5, -8, 12);
          this.ledgeVaultActive = true;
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
    // 4. HORIZONTAL & VERTICAL 3D TERRAIN COLLISION
    // =====================================================================
    const stepDx = this.velocity.x * dt;
    const stepDz = this.velocity.z * dt;
    const moveDist = Math.hypot(stepDx, stepDz);

    if (moveDist > 1e-5) {
      const moved = this.tryHorizontalMove(stepDx, stepDz, world);
      if (!moved) {
        reachedBlockedEdge = true;
        if (this.actionState === 'hook_zip') {
          this.actionState = 'normal';
          this.hookState = 'idle';
        }
      }
    }

    if (!this.isGrounded && this.actionState !== 'plunge_coil') {
      if (this.actionState !== 'plunge_dive' && this.actionState !== 'hook_zip') {
        this.velocity.y += GRAVITY * dt;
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
    const stepLimit = this.isGrounded ? MAX_STEP_UP : 0.34;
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
        } else {
          this.isGrounded = false;
        }
      } else {
        if (this.velocity.y <= 0 && this.position.y <= floor.y + 0.14 && floor.y >= MIN_SAFE_LAND_Y) {
          const impactSpeed = Math.abs(this.velocity.y);
          this.position.y = floor.y;
          this.velocity.y = 0;
          this.isGrounded = true;
          this.ledgeVaultActive = false;

          if (this.actionState === 'plunge_dive') {
            this.executePlungeLandingImpact(floor.nx, floor.ny, floor.nz, cameraRig, enemies, feel, world);
          } else if (impactSpeed > 3.5) {
            this.landSquash = Math.min(0.24, impactSpeed * 0.024);
            sfx.playLand(impactSpeed);
          }
        }
      }
    } else {
      this.isGrounded = false;
    }

    if (this.position.y < -12) {
      this.placeAt(0, 2.5, world);
    }

    // =====================================================================
    // 5. RESOLVE INCOMING ENEMY ATTACKS & COURAGE DASH-COUNTERS!
    // =====================================================================
    this.resolveEnemyHitsAndCounters(activeEnemyAttacks, cameraRig, feel);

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
    // Dropping from stairs, cliffs, or the Viaduct Bridge scales power dramatically!
    const heightScale = THREE.MathUtils.clamp(0.85 + dropHeight * 0.22, 1.0, 2.1);

    this.actionState = 'plunge_recover';
    this.stateTimer = 0.23;
    this.landSquash = 0.34;
    this.velocity.set(0, 0, 0);

    const floorNormal = new THREE.Vector3(nx, ny, nz).normalize();
    const radius = THREE.MathUtils.clamp(2.45 * Math.sqrt(heightScale), 2.4, 3.85);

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

    cameraRig.kickDirectional(0, -1, 0, 4.2 * heightScale, 0.28);
    cameraRig.punchZoom(-0.36);

    enemies.applyPlayerStrike(
      {
        originX: this.position.x,
        originY: this.position.y,
        originZ: this.position.z,
        dirX: this.facingX,
        dirZ: this.facingZ,
        reach: radius,
        cosHalfArc: -1.0, // Full 360-deg seismic slam!
        damage: Math.round(28 * heightScale),
        knockback: 13.5 * heightScale,
        liftY: 6.2 * Math.sqrt(heightScale),
        heavyBreakGuard: true,
        isTempoBoost: heightScale > 1.25,
        isHomeRun: heightScale > 1.35,
        hitstop: 0.082,
      },
      cameraRig,
      feel,
      world
    );
  }

  private resolveEnemyHitsAndCounters(
    attacks: ActiveEnemyAttack[],
    cameraRig: DontStarveCameraRig,
    feel: GameFeelSystem
  ): void {
    for (const atk of attacks) {
      if (atk.enemy.attackHitPlayerThisSwing || atk.enemy.dead) continue;

      const dx = this.position.x - atk.x;
      const dz = this.position.z - atk.z;
      const dy = Math.abs(this.position.y - atk.y);
      const dist = Math.hypot(dx, dz);

      if (dist > atk.radius + CHAR_RADIUS || dy > 1.65) continue;

      // COURAGE COUNTER: Dashing right through an enemy's active attack!
      if (this.actionState === 'dashing' && !this.dashCounterTriggered) {
        this.dashCounterTriggered = true;
        atk.enemy.attackHitPlayerThisSwing = true;
        atk.enemy.hp -= 12;
        atk.enemy.hitFlashTimer = 0.14;
        atk.enemy.velocity.set(-atk.dirX * 8.5, 2.8, -atk.dirZ * 8.5);
        atk.enemy.applyStagger(2.1, 0.36);

        this.grantCourageSurge(feel);
        sfx.playCourageParry();
        feel.triggerHitstop(0.085);
        feel.triggerSlowMo(0.18, 0.32);

        const clashPt = this.position.clone().add(new THREE.Vector3(0, 0.95, 0));
        feel.spawnImpactFlash(clashPt, cameraRig.heading, 1.55, 0xfff6d8, 0.095);
        feel.spawnShockRing(this.position, new THREE.Vector3(0, 1, 0), 0.3, 2.2, 0xffd2a8, 0.24);
        cameraRig.kickDirectional(this.dashDirX, 0.1, this.dashDirZ, 3.6, 0.24);
        cameraRig.punchZoom(-0.32);
        continue;
      }

      if (this.invulnTimer > 0 || this.actionState === 'plunge_dive') continue;

      // Player takes a tactile physical knockback tumble!
      atk.enemy.attackHitPlayerThisSwing = true;
      this.invulnTimer = 0.78;
      this.actionState = 'hurt';
      this.stateTimer = 0.22;
      this.isAttackHeld = false;
      this.tempoWindowActive = false;

      const pushX = dist > 0.05 ? dx / dist : atk.dirX;
      const pushZ = dist > 0.05 ? dz / dist : atk.dirZ;
      this.velocity.set(pushX * 11.5, 3.4, pushZ * 11.5);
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
  }

  private grantCourageSurge(feel: GameFeelSystem): void {
    this.courageSurgeTimer = 2.8;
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

  private stepRopeHook(
    dt: number,
    moveDirWorldXZ: THREE.Vector2,
    cameraRig: DontStarveCameraRig,
    world: CollisionWorld,
    enemies: EnemySystem,
    feel: GameFeelSystem
  ): void {
    if (this.hookState === 'idle') return;

    const maxRange = 9.8;
    const handOrigin = new THREE.Vector3(
      this.position.x,
      this.position.y + 0.88,
      this.position.z
    );

    if (this.hookState === 'outbound') {
      const prevDist = this.hookDist;
      this.hookDist += 30.0 * dt;
      this.hookPos.copy(handOrigin).addScaledVector(this.hookDir, this.hookDist);

      // 1. Check entity catch (enemies, loose boulders, sparring totems)
      const entityHit = enemies.findHookTargetAlongSegment(
        handOrigin.x,
        handOrigin.y,
        handOrigin.z,
        this.hookDir.x,
        this.hookDir.z,
        Math.min(this.hookDist, maxRange)
      );

      // 2. Check solid 3D cliff/boulder/pier wall along segment
      const wallHit = world.raycastSolidWall(
        handOrigin,
        this.hookDir,
        Math.min(this.hookDist, maxRange)
      );

      if (entityHit && (!wallHit || entityHit.dist <= wallHit.dist + 0.3)) {
        this.hookPos.copy(entityHit.point);
        feel.spawnImpactFlash(entityHit.point, cameraRig.heading, 1.0, 0xfaf2dc, 0.065);

        if (entityHit.kind === 'enemy') {
          const e = entityHit.enemy;
          // Heavy unstaggered Stalker -> ZIP PLAYER TO IT! Light/Medium or Windup/Staggered -> YANK ENEMY!
          if (e.kind === 'stalker' && !e.isStaggered && !e.isInterruptibleWindup) {
            sfx.playHookLatch('flesh');
            this.zipTarget.copy(e.position);
            this.actionState = 'hook_zip';
            this.stateTimer = 0.42;
            this.hookState = 'latched_pull';
            this.hookStateTimer = 0.35;
          } else {
            this.latchedEnemy = e;
            const { interruptedAttack } = enemies.yankEnemyWithHook(
              e,
              this.position,
              moveDirWorldXZ,
              cameraRig,
              feel
            );
            if (interruptedAttack) {
              this.grantCourageSurge(feel);
            }
            this.hookState = 'latched_pull';
            this.hookStateTimer = 0.18;
          }
        } else if (entityHit.kind === 'boulder') {
          sfx.playHookLatch('stone');
          this.latchedBoulder = entityHit.boulder;
          enemies.yankBoulderWithHook(
            entityHit.boulder,
            this.position,
            moveDirWorldXZ,
            cameraRig,
            feel
          );
          this.hookState = 'latched_pull';
          this.hookStateTimer = 0.18;
        } else if (entityHit.kind === 'totem') {
          sfx.playHookLatch('stone');
          entityHit.totem.velX -= this.hookDir.x * 16;
          entityHit.totem.velZ -= this.hookDir.z * 16;
          this.zipTarget.copy(entityHit.totem.position);
          this.actionState = 'hook_zip';
          this.stateTimer = 0.38;
          this.hookState = 'latched_pull';
          this.hookStateTimer = 0.32;
        }
        return;
      }

      if (wallHit && wallHit.dist >= prevDist * 0.4) {
        // Hook latched onto a solid 3D boulder, bridge pier, or cliff rock -> ZIP TOWARD IT!
        this.hookPos.copy(wallHit.point);
        sfx.playHookLatch('stone');
        feel.spawnImpactFlash(wallHit.point, cameraRig.heading, 0.85, 0xfaf2dc, 0.06);
        feel.spawnParticles({
          pos: wallHit.point,
          count: 5,
          color: 0x7c786e,
          speedMin: 1.5,
          speedMax: 4.0,
          scale: 0.65,
        });

        // Target slightly in front of wall along normal so player lands cleanly
        this.zipTarget.set(
          wallHit.point.x + wallHit.normal.x * 0.65,
          this.position.y,
          wallHit.point.z + wallHit.normal.z * 0.65
        );
        this.actionState = 'hook_zip';
        this.stateTimer = 0.36;
        this.hookState = 'latched_pull';
        this.hookStateTimer = 0.32;
        return;
      }

      if (this.hookDist >= maxRange) {
        this.hookState = 'retract';
      }
    } else if (this.hookState === 'latched_pull') {
      this.hookStateTimer -= dt;
      if (this.latchedEnemy && !this.latchedEnemy.dead) {
        this.hookPos
          .copy(this.latchedEnemy.position)
          .add(new THREE.Vector3(0, this.latchedEnemy.height * 0.5, 0));
      } else if (this.latchedBoulder) {
        this.hookPos.copy(this.latchedBoulder.position).add(new THREE.Vector3(0, 0.45, 0));
      }
      if (this.hookStateTimer <= 0 && this.actionState !== 'hook_zip') {
        this.hookState = 'idle';
      }
    } else if (this.hookState === 'retract') {
      this.hookDist -= 36.0 * dt;
      this.hookPos.copy(handOrigin).addScaledVector(this.hookDir, Math.max(0, this.hookDist));
      if (this.hookDist <= 0.4) {
        this.hookState = 'idle';
      }
    }
  }

  private updateRopeVisuals(_rawDt: number): void {
    if (this.hookState === 'idle') {
      this.ropeMesh.visible = false;
      this.hookHeadMesh.visible = false;
      return;
    }

    const start = new THREE.Vector3(
      this.position.x + this.facingX * 0.25,
      this.position.y + 0.86,
      this.position.z + this.facingZ * 0.25
    );
    const diff = new THREE.Vector3().subVectors(this.hookPos, start);
    const len = diff.length();

    if (len < 0.1) {
      this.ropeMesh.visible = false;
      this.hookHeadMesh.visible = false;
      return;
    }

    this.ropeMesh.visible = true;
    this.ropeMesh.position.copy(start);
    this.ropeMesh.lookAt(this.hookPos);
    this.ropeMesh.scale.set(1, 1, len);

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

  private tryHorizontalMove(dx: number, dz: number, world: CollisionWorld): boolean {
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
      const resolved = world.resolveHorizontalCylinder(
        candRawX,
        this.position.y,
        candRawZ,
        CHAR_RADIUS,
        stepClearance,
        CHAR_HEIGHT
      );

      const maxFloorY = this.position.y + (this.isGrounded ? MAX_STEP_UP : 0.3);
      const nextFloor = world.findSupportingFloor(
        resolved.x,
        resolved.z,
        maxFloorY,
        CHAR_HEIGHT
      );

      if (!nextFloor) continue;
      if (nextFloor.y < MIN_SAFE_LAND_Y) continue;

      const edgeCheck = world.findSupportingFloor(
        resolved.x + Math.cos(angle) * 0.22,
        resolved.z + Math.sin(angle) * 0.22,
        maxFloorY + 0.5,
        CHAR_HEIGHT
      );
      if (!edgeCheck || edgeCheck.y < MIN_SAFE_LAND_Y) continue;

      if (this.isGrounded && !this.ledgeVaultActive) {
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

    // Subtle charge tremor when holding a heavy Home-Run Smash!
    let chargeJitterX = 0;
    let chargeJitterZ = 0;
    if (this.actionState === 'charging') {
      const mag = Math.min(0.055, this.attackHoldTime * 0.09);
      chargeJitterX = Math.sin(this.idleTime * 62) * mag;
      chargeJitterZ = Math.cos(this.idleTime * 54) * mag;
    }

    this.group.position.set(
      this.position.x + chargeJitterX,
      this.position.y,
      this.position.z + chargeJitterZ
    );
    this.billboardPivot.rotation.y = cameraHeading;

    // Camera-relative facing direction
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
    if (!this.isGrounded || this.actionState === 'dashing' || this.actionState === 'hook_zip') {
      pose = 'air';
    } else if (isMoving) {
      const phase = Math.floor(this.walkCycle) % 4;
      if (phase === 0) pose = 'stepA';
      else if (phase === 2) pose = 'stepB';
      else pose = 'idle';
    } else if (
      this.actionState === 'slash_active' ||
      this.actionState === 'heavy_active'
    ) {
      pose = 'stepA';
    }

    const nextTex = this.textures[`${dir}_${pose}`];
    if (this.spriteMat.map !== nextTex) {
      this.spriteMat.map = nextTex;
      this.spriteMat.needsUpdate = true;
    }

    // Diegetic hurt blink / Courage Surge warm tint
    if (this.invulnTimer > 0 && this.actionState !== 'dashing') {
      const blink = Math.sin(this.invulnTimer * 46) > 0 ? 1.0 : 0.55;
      this.spriteMat.color.setRGB(1.0, blink * 0.86, blink * 0.82);
    } else if (this.courageSurgeTimer > 0) {
      this.spriteMat.color.setHex(0xfff0e4);
    } else {
      this.spriteMat.color.setHex(0xffffff);
    }

    // Paper-puppet hop, sway, combat lean & squash/stretch
    let bobY = 0;
    let tiltZ = 0;
    let scaleX = 1 + this.landSquash * 0.55;
    let scaleY = 1 - this.landSquash;

    if (this.actionState === 'dashing') {
      tiltZ = -flipX * 0.24;
      scaleX *= 1.14;
      scaleY *= 0.86;
    } else if (this.actionState === 'charging') {
      tiltZ = flipX * 0.14;
    } else if (this.actionState === 'slash_active' || this.actionState === 'heavy_active') {
      tiltZ = -flipX * 0.18;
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

    // 360-deg screen-projected aim angle on the camera-facing paper plane
    const baseAimAngle = Math.atan2(-aimDotCam * 0.62, aimDotRight);

    let wepAngle = sideSign > 0 ? -0.35 : Math.PI + 0.35;
    let wepScale = 1.0;

    if (this.actionState === 'charging') {
      const p = Math.min(1, this.attackHoldTime / FULL_CHARGE_TIME);
      wepAngle = baseAimAngle + sideSign * (1.75 + p * 0.48);
      wepScale = 1.06 + p * 0.15;
    } else if (this.actionState === 'slash_windup' || this.actionState === 'heavy_windup') {
      const swingSign = this.comboIndex === 1 ? -1 : 1;
      wepAngle = baseAimAngle + sideSign * swingSign * 1.62;
    } else if (
      this.actionState === 'slash_active' ||
      this.actionState === 'slash_recover'
    ) {
      const prevIdx =
        this.actionState === 'slash_active'
          ? this.comboIndex
          : (((this.comboIndex + 2) % 3) as 0 | 1 | 2);
      const swingSign = prevIdx === 1 ? -1 : 1;
      wepAngle = baseAimAngle - sideSign * swingSign * 1.55;
      wepScale = prevIdx === 2 ? 1.16 : 1.04;
    } else if (
      this.actionState === 'heavy_active' ||
      this.actionState === 'heavy_recover'
    ) {
      wepAngle = baseAimAngle - sideSign * 1.82;
      wepScale = 1.24;
    } else if (this.actionState === 'plunge_coil') {
      wepAngle = Math.PI * 0.52;
      wepScale = 1.18;
    } else if (this.actionState === 'plunge_dive') {
      wepAngle = -Math.PI * 0.52;
      wepScale = 1.22;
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

    // Diegetic Weapon Tip Glint: signals Tempo Sweet-Spot OR Full Charge OR Courage Surge!
    if (this.tempoWindowActive) {
      this.tipGlintMat.opacity = 0.95;
      this.tipGlintMat.color.setHex(0xfff8e0);
      this.tipGlintMesh.scale.setScalar(0.95);
      this.tipGlintMesh.rotation.z += dt * 12;
    } else if (this.actionState === 'charging' && this.chargeReadyNotified) {
      this.tipGlintMat.opacity = 0.92;
      this.tipGlintMat.color.setHex(0xffbe88);
      this.tipGlintMesh.scale.setScalar(1.1);
      this.tipGlintMesh.rotation.z += dt * 16;
    } else if (this.courageSurgeTimer > 0) {
      this.tipGlintMat.opacity = 0.78;
      this.tipGlintMat.color.setHex(0xff8454);
      this.tipGlintMesh.scale.setScalar(0.82);
      this.tipGlintMesh.rotation.z += dt * 10;
    } else {
      this.tipGlintMat.opacity = 0;
    }

    // Project ground shadow onto nearest supporting floor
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
    this.ropeMesh.geometry.dispose();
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

/**
 * Hand-drawn Klei-style makeshift Survivor's Billhook / Gaff-Cleaver (ash timber shaft,
 * hemp lashings, notched iron cleaver-blade with hooked tip).
 */
function createBillhookWeaponTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const ink = '#191816';

  // Slightly gnarled ash-wood handle shaft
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

  // Heavy forged iron billhook-cleaver head (+X tip)
  ctx.fillStyle = '#cfc7b4';
  ctx.beginPath();
  ctx.moveTo(154, 40);
  ctx.lineTo(222, 22);
  ctx.quadraticCurveTo(246, 26, 242, 54); // curved gaff beak
  ctx.lineTo(224, 66);
  ctx.lineTo(216, 50); // inner hook barb!
  ctx.lineTo(192, 66);
  ctx.lineTo(154, 58);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Bright sharpened bevel highlight
  ctx.strokeStyle = '#faf4e6';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(164, 38);
  ctx.lineTo(220, 26);
  ctx.lineTo(236, 48);
  ctx.stroke();

  // Criss-cross red/hemp cord lashing at socket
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

/**
 * Original Klei-inspired ink-and-parchment character sprites from Courage.
 */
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
