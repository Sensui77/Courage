import * as THREE from 'three';
import { CollisionWorld } from './collisionWorld';

type FacingDir = 'front' | 'back' | 'side';
type AnimPose = 'idle' | 'stepA' | 'stepB' | 'air';

const CHAR_RADIUS = 0.38;
const CHAR_HEIGHT = 1.72;
const MAX_STEP_UP = 0.52;
const MAX_WALK_DROP = 1.25;
const MIN_SAFE_LAND_Y = -0.88; // Water surface sits at -1.05
const MOVE_SPEED = 6.8;
const GRAVITY = -22.0;
const JUMP_VELOCITY = 7.6;

export class CharacterEntity {
  public readonly position = new THREE.Vector3(0, 0.6, 2.5);
  public readonly velocity = new THREE.Vector3(0, 0, 0);

  // World-space horizontal facing vector (starts facing toward camera / South-East)
  public facingX = 0.5;
  public facingZ = 0.866;

  public isGrounded = true;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private ledgeVaultActive = false;

  private walkCycle = 0;
  private idleTime = 0;
  private landSquash = 0;

  public readonly group = new THREE.Group();
  private readonly billboardPivot = new THREE.Group();
  private readonly spriteMesh: THREE.Mesh;
  private readonly spriteMat: THREE.MeshBasicMaterial;
  private readonly shadowMesh: THREE.Mesh;
  private readonly shadowMat: THREE.MeshBasicMaterial;

  private readonly textures: Record<`${FacingDir}_${AnimPose}`, THREE.CanvasTexture>;

  constructor(scene: THREE.Scene) {
    this.textures = createCharacterSpriteTextures();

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
    // Slight backward pitch prevents flat foreshortening from the elevated Don't Starve camera
    this.spriteMesh.rotation.x = -0.34;
    this.billboardPivot.add(this.spriteMesh);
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
  }

  public requestJump(): void {
    this.jumpBufferTimer = 0.14;
  }

  public placeAt(x: number, z: number, world: CollisionWorld): void {
    const floor = world.findSupportingFloor(x, z, 20.0, CHAR_HEIGHT);
    const y = floor ? floor.y : 0.6;
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.isGrounded = true;
    this.updateVisuals(0.016, Math.PI / 4, world);
  }

  public update(
    dt: number,
    moveDirWorldXZ: THREE.Vector2,
    cameraHeading: number,
    world: CollisionWorld
  ): { reachedBlockedEdge: boolean } {
    let reachedBlockedEdge = false;

    if (this.isGrounded) {
      this.coyoteTimer = 0.1;
      this.ledgeVaultActive = false;
    } else {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    // Execute jump if buffered and grounded / within coyote window
    if (this.jumpBufferTimer > 0 && this.coyoteTimer > 0) {
      this.velocity.y = JUMP_VELOCITY;
      this.isGrounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      this.ledgeVaultActive = true;
      this.landSquash = -0.18; // Stretch upward on takeoff
    }

    // Desired horizontal velocity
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

    // Horizontal movement with wall sliding and cliff-brink safety
    const stepDx = this.velocity.x * dt;
    const stepDz = this.velocity.z * dt;
    const moveDist = Math.hypot(stepDx, stepDz);

    if (moveDist > 1e-5) {
      const moved = this.tryHorizontalMove(stepDx, stepDz, world);
      if (!moved) {
        reachedBlockedEdge = true;
      }
    }

    // Vertical movement & gravity
    if (!this.isGrounded) {
      this.velocity.y += GRAVITY * dt;
      this.position.y += this.velocity.y * dt;

      // Clamp upward jump against overhead bridge ceilings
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
    const stepLimit = this.isGrounded ? MAX_STEP_UP : 0.28;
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
          // Smoothly follow slopes & stairs downward/upward
          this.position.y = floor.y;
          this.velocity.y = 0;
        } else {
          // Stepped off a ledge into air
          this.isGrounded = false;
        }
      } else {
        // Airborne: land if falling onto or passing floor
        if (this.velocity.y <= 0 && this.position.y <= floor.y + 0.08 && floor.y >= MIN_SAFE_LAND_Y) {
          const impactSpeed = Math.abs(this.velocity.y);
          this.position.y = floor.y;
          this.velocity.y = 0;
          this.isGrounded = true;
          this.ledgeVaultActive = false;
          if (impactSpeed > 3.5) {
            this.landSquash = Math.min(0.24, impactSpeed * 0.024);
          }
        }
      }
    } else {
      this.isGrounded = false;
    }

    // Safety net if character somehow falls out of bounds
    if (this.position.y < -12) {
      this.placeAt(0, 2.5, world);
    }

    this.updateVisuals(dt, cameraHeading, world);
    return { reachedBlockedEdge };
  }

  private tryHorizontalMove(dx: number, dz: number, world: CollisionWorld): boolean {
    const baseAngle = Math.atan2(dz, dx);
    const dist = Math.hypot(dx, dz);

    // Probe straight ahead first, then progressive wall/brink slide angles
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

      // Check floor validity at resolved (x, z)
      const maxFloorY = this.position.y + (this.isGrounded ? MAX_STEP_UP : 0.3);
      const nextFloor = world.findSupportingFloor(
        resolved.x,
        resolved.z,
        maxFloorY,
        CHAR_HEIGHT
      );

      if (!nextFloor) continue;

      // Never allow walking or jumping over deep ocean water
      if (nextFloor.y < MIN_SAFE_LAND_Y) continue;

      // Also verify water safety slightly around foot radius so character doesn't stand half in sea
      const edgeCheck = world.findSupportingFloor(
        resolved.x + Math.cos(angle) * 0.22,
        resolved.z + Math.sin(angle) * 0.22,
        maxFloorY + 0.5,
        CHAR_HEIGHT
      );
      if (!edgeCheck || edgeCheck.y < MIN_SAFE_LAND_Y) continue;

      // When walking normally (not jumping/vaulting), guard against accidental high cliff plunges
      if (this.isGrounded && !this.ledgeVaultActive) {
        const drop = this.position.y - nextFloor.y;
        if (drop > MAX_WALK_DROP) {
          continue;
        }
      }

      // Ensure we actually made meaningful forward progress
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
    const isMoving = horizSpeed > 0.45;

    this.landSquash = THREE.MathUtils.lerp(this.landSquash, 0, 1 - Math.exp(-14 * dt));

    if (isMoving && this.isGrounded) {
      this.walkCycle += dt * horizSpeed * 2.35;
      this.idleTime = 0;
    } else {
      this.idleTime += dt;
    }

    // Position character root
    this.group.position.copy(this.position);

    // Orient paper cutout squarely toward camera azimuth
    this.billboardPivot.rotation.y = cameraHeading;

    // Determine camera-relative facing direction (front, back, side-left, side-right)
    // Camera sits at (+sin(H), +cos(H)), so vector toward camera is (+sin(H), +cos(H))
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
      flipX = 1;
    } else {
      dir = 'back';
      flipX = 1;
    }

    // Choose animation frame
    let pose: AnimPose = 'idle';
    if (!this.isGrounded) {
      pose = 'air';
    } else if (isMoving) {
      const phase = Math.floor(this.walkCycle) % 4;
      if (phase === 0) pose = 'stepA';
      else if (phase === 2) pose = 'stepB';
      else pose = 'idle';
    }

    const nextTex = this.textures[`${dir}_${pose}`];
    if (this.spriteMat.map !== nextTex) {
      this.spriteMat.map = nextTex;
      this.spriteMat.needsUpdate = true;
    }

    // Paper-puppet hop, sway, and squash/stretch (classic Klei feel)
    let bobY = 0;
    let tiltZ = 0;
    let scaleX = 1 + this.landSquash * 0.55;
    let scaleY = 1 - this.landSquash;

    if (this.isGrounded && isMoving) {
      bobY = Math.abs(Math.sin(this.walkCycle * Math.PI * 0.5)) * 0.09;
      tiltZ = Math.sin(this.walkCycle * Math.PI * 0.5) * 0.065;
      scaleY *= 1 + Math.abs(Math.sin(this.walkCycle * Math.PI * 0.5)) * 0.035;
    } else if (this.isGrounded) {
      scaleY *= 1 + Math.sin(this.idleTime * 2.8) * 0.014;
    }

    this.spriteMesh.position.y = bobY;
    this.spriteMesh.rotation.z = tiltZ;
    this.spriteMesh.scale.set(flipX * scaleX, scaleY, 1);

    // Project ground shadow onto the nearest floor directly underneath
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
    this.spriteMesh.geometry.dispose();
    this.spriteMat.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMat.dispose();
  }
}

/**
 * Draws clean, minimalist ink-and-parchment paper-cutout character sprites inspired by
 * Don't Starve's hand-drawn aesthetic (no glossy/fancy effects — pure readable prototype figure).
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

  // Leg positions based on pose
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

  // Helper for back arm (in side view)
  const drawArm = (hx: number, hy: number, shoulderX: number, shoulderY: number) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY);
    ctx.quadraticCurveTo((shoulderX + hx) * 0.5, (shoulderY + hy) * 0.5 + 8, hx, hy);
    ctx.stroke();

    // Hand dot
    ctx.fillStyle = skin;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(hx, hy, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  // Back arm if side view
  if (dir === 'side') {
    drawArm(cx + leftHandOffset.x, leftHandOffset.y, cx, 178);
  }

  // Legs
  const hipY = 242;
  const drawLeg = (hipX: number, fx: number, fy: number) => {
    ctx.strokeStyle = pants;
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(fx, fy - 7);
    ctx.stroke();

    // Boot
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

  // Arms behind coat in front/back views
  if (dir !== 'side') {
    drawArm(cx + leftHandOffset.x, leftHandOffset.y, cx - 22, 178);
    drawArm(cx + rightHandOffset.x, rightHandOffset.y, cx + 22, 178);
  }

  // Torso / Tunic Coat (tapered trapezoid with ragged hem)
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

  // Coat center seam / buttons in front view
  if (dir === 'front') {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx, 182);
    ctx.lineTo(cx, 245);
    ctx.stroke();
  }

  // Collar / Scarf
  ctx.fillStyle = scarf;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(cx, 171, torsoTopW + 4, 10, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (dir === 'back') {
    // Scarf tail hanging on back
    ctx.beginPath();
    ctx.moveTo(cx + 6, 174);
    ctx.lineTo(cx + 18, 206);
    ctx.lineTo(cx + 5, 204);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Front arm in side view
  if (dir === 'side') {
    drawArm(cx + rightHandOffset.x, rightHandOffset.y, cx + 2, 179);
  }

  // Head (expressive slightly angular oval, classic Klei silhouette)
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

  // Ear
  if (dir === 'side') {
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(cx - 12, headY + 6, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // Spiky messy ink hair (signature silhouette)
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
    // Forehead hairline peaks
    ctx.lineTo(cx + 26, headY - 20);
    ctx.lineTo(cx + 8, headY - 10);
    ctx.lineTo(cx - 8, headY - 22);
    ctx.lineTo(cx - 26, headY - 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Eyes (white ovals with dark pupils + sketched brows)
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

      // Eyebrow
      ctx.strokeStyle = ink;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(ex - 10, ey - 17);
      ctx.quadraticCurveTo(ex, ey - 22, ex + 10, ey - 16);
      ctx.stroke();
    };

    drawFrontEye(cx - 16, headY + 8);
    drawFrontEye(cx + 16, headY + 8);

    // Subtle nose & stitched/ink mouth line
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
    // Side hair swept back with spiky tufts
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

    // Side eye looking right (+X)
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

    // Brow
    ctx.beginPath();
    ctx.moveTo(ex - 9, ey - 16);
    ctx.quadraticCurveTo(ex + 1, ey - 21, ex + 9, ey - 15);
    ctx.stroke();

    // Pointed nose silhouette bump
    ctx.fillStyle = skin;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(cx + 40, headY + 6);
    ctx.lineTo(cx + 51, headY + 16);
    ctx.lineTo(cx + 40, headY + 21);
    ctx.fill();
    ctx.stroke();

    // Mouth line
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx + 25, headY + 32);
    ctx.lineTo(cx + 37, headY + 31);
    ctx.stroke();
  } else {
    // Back of head covered in spiky hair silhouette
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
    // Lower nape jagged hairline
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
