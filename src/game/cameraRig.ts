import * as THREE from 'three';

const STEP_ANGLE = Math.PI / 4; // 45 degrees, exact Don't Starve Q/E step

export class DontStarveCameraRig {
  public readonly camera: THREE.PerspectiveCamera;

  public heading = Math.PI / 4;
  public targetHeading = Math.PI / 4;

  // 0 = zoomed in close, 1 = zoomed out wide
  public zoom = 0.42;
  public targetZoom = 0.42;

  public readonly focus = new THREE.Vector3(0, 1.2, 2);
  private initialized = false;

  // 2nd-order damped harmonic springs for directional Game Feel impulses
  private readonly springOffset = new THREE.Vector3();
  private readonly springVel = new THREE.Vector3();
  private zoomPunch = 0;
  private zoomPunchVel = 0;
  private dynamicZoomOffset = 0;
  private targetDynamicZoomOffset = 0;
  private chargeTension = 0;
  private rollAngle = 0;
  private rollVel = 0;
  private trauma = 0;
  private traumaPhase = 0;
  private readonly aimLead = new THREE.Vector2();
  private readonly targetAimLead = new THREE.Vector2();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(32, aspect, 0.5, 220);
  }

  public kickDirectional(dx: number, dy: number, dz: number, impulse: number, addTrauma = 0): void {
    this.springVel.x += dx * impulse;
    this.springVel.y += dy * impulse;
    this.springVel.z += dz * impulse;
    if (addTrauma > 0) {
      this.trauma = Math.min(1.0, this.trauma + addTrauma);
    }
  }

  public punchZoom(velImpulse: number): void {
    this.zoomPunchVel += velImpulse;
  }

  public addRollImpulse(radVel: number): void {
    this.rollVel += radVel;
  }

  public setDynamicZoomOffset(offset: number): void {
    this.targetDynamicZoomOffset = THREE.MathUtils.clamp(offset, -0.06, 0.16);
  }

  public setChargeTension(tension01: number): void {
    this.chargeTension = THREE.MathUtils.clamp(tension01, 0, 1);
  }

  public setAimLead(leadX: number, leadZ: number): void {
    this.targetAimLead.set(leadX, leadZ);
  }

  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public rotateStep(direction: -1 | 1): void {
    const currentStep = Math.round(this.targetHeading / STEP_ANGLE);
    this.targetHeading = (currentStep + direction) * STEP_ANGLE;
  }

  public orbitFree(deltaRadians: number): void {
    this.targetHeading += deltaRadians;
  }

  public zoomBy(delta: number): void {
    this.targetZoom = THREE.MathUtils.clamp(this.targetZoom + delta, 0.0, 1.0);
  }

  public inputToWorldXZ(rightInput: number, forwardInput: number, out = new THREE.Vector2()): THREE.Vector2 {
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);

    const forwardX = -sinH;
    const forwardZ = -cosH;
    const rightX = cosH;
    const rightZ = -sinH;

    const wx = rightX * rightInput + forwardX * forwardInput;
    const wz = rightZ * rightInput + forwardZ * forwardInput;
    out.set(wx, wz);
    if (out.lengthSq() > 1) {
      out.normalize();
    }
    return out;
  }

  public update(dt: number, targetPosition: THREE.Vector3): void {
    const desiredFocusY = targetPosition.y + 0.85;
    const leadAlpha = 1 - Math.exp(-10 * dt);
    this.aimLead.lerp(this.targetAimLead, leadAlpha);

    const goalX = targetPosition.x + this.aimLead.x;
    const goalZ = targetPosition.z + this.aimLead.y;

    if (!this.initialized) {
      this.focus.set(goalX, desiredFocusY, goalZ);
      this.heading = this.targetHeading;
      this.zoom = this.targetZoom;
      this.initialized = true;
    } else {
      const xzAlpha = 1 - Math.exp(-13 * dt);
      const yAlpha = 1 - Math.exp(-9.5 * dt);
      const rotAlpha = 1 - Math.exp(-11 * dt);
      const zoomAlpha = 1 - Math.exp(-10 * dt);

      this.focus.x = THREE.MathUtils.lerp(this.focus.x, goalX, xzAlpha);
      this.focus.z = THREE.MathUtils.lerp(this.focus.z, goalZ, xzAlpha);
      this.focus.y = THREE.MathUtils.lerp(this.focus.y, desiredFocusY, yAlpha);

      this.heading = THREE.MathUtils.lerp(this.heading, this.targetHeading, rotAlpha);
      this.zoom = THREE.MathUtils.lerp(this.zoom, this.targetZoom, zoomAlpha);
    }

    const dynAlpha = 1 - Math.exp(-5.5 * dt);
    this.dynamicZoomOffset = THREE.MathUtils.lerp(
      this.dynamicZoomOffset,
      this.targetDynamicZoomOffset,
      dynAlpha
    );

    const stepDt = Math.min(dt, 0.033);
    const kSpring = 285;
    const damp = 23;
    this.springVel.x += (-kSpring * this.springOffset.x - damp * this.springVel.x) * stepDt;
    this.springVel.y += (-kSpring * this.springOffset.y - damp * this.springVel.y) * stepDt;
    this.springVel.z += (-kSpring * this.springOffset.z - damp * this.springVel.z) * stepDt;
    this.springOffset.addScaledVector(this.springVel, stepDt);

    this.zoomPunchVel += (-215 * this.zoomPunch - 19 * this.zoomPunchVel) * stepDt;
    this.zoomPunch += this.zoomPunchVel * stepDt;

    this.rollVel += (-260 * this.rollAngle - 24 * this.rollVel) * stepDt;
    this.rollAngle = THREE.MathUtils.clamp(this.rollAngle + this.rollVel * stepDt, -0.045, 0.045);

    this.trauma = Math.max(0, this.trauma - dt * 3.0);
    this.traumaPhase += dt * 58;
    const vibAmt = this.trauma * this.trauma * 0.14 + this.chargeTension * 0.018;
    const jitterX = Math.sin(this.traumaPhase * 1.7) * vibAmt;
    const jitterY = Math.cos(this.traumaPhase * 2.3) * vibAmt * 0.65;
    const jitterZ = Math.cos(this.traumaPhase * 1.3) * vibAmt;

    const effectiveZoom = THREE.MathUtils.clamp(
      this.zoom + this.dynamicZoomOffset + this.zoomPunch - this.chargeTension * 0.035,
      0.0,
      1.0
    );

    const distance = THREE.MathUtils.lerp(15.5, 39.0, effectiveZoom);
    const pitchDeg = THREE.MathUtils.lerp(35.0, 48.0, effectiveZoom);
    const pitchRad = THREE.MathUtils.degToRad(pitchDeg);

    const horizDist = Math.cos(pitchRad) * distance;
    const vertDist = Math.sin(pitchRad) * distance;

    const fx = this.focus.x + this.springOffset.x + jitterX;
    const fy = this.focus.y + this.springOffset.y + jitterY;
    const fz = this.focus.z + this.springOffset.z + jitterZ;

    const camX = fx + Math.sin(this.heading) * horizDist;
    const camY = fy + vertDist;
    const camZ = fz + Math.cos(this.heading) * horizDist;

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(fx, fy, fz);
    if (Math.abs(this.rollAngle) > 1e-4) {
      this.camera.rotateZ(this.rollAngle);
    }
  }
}
