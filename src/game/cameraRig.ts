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

  constructor(aspect: number) {
    // Narrow ~32 deg FOV gives Don't Starve's flat paper-diorama depth compression
    // while preserving genuine 3D parallax across real multi-elevation terrain.
    this.camera = new THREE.PerspectiveCamera(32, aspect, 0.5, 220);
  }

  public setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  public rotateStep(direction: -1 | 1): void {
    // Snap to clean 45-degree increments just like Don't Starve
    const currentStep = Math.round(this.targetHeading / STEP_ANGLE);
    this.targetHeading = (currentStep + direction) * STEP_ANGLE;
  }

  public orbitFree(deltaRadians: number): void {
    this.targetHeading += deltaRadians;
  }

  public zoomBy(delta: number): void {
    this.targetZoom = THREE.MathUtils.clamp(this.targetZoom + delta, 0.0, 1.0);
  }

  /**
   * Converts screen-space (right, up/forward) input in [-1, 1] into world XZ unit vector.
   */
  public inputToWorldXZ(rightInput: number, forwardInput: number, out = new THREE.Vector2()): THREE.Vector2 {
    // Camera sits at offset (+sin(heading), +cos(heading)) * horizDist from focus,
    // so looking FROM camera TO focus points along (-sin(heading), -cos(heading)).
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

    if (!this.initialized) {
      this.focus.set(targetPosition.x, desiredFocusY, targetPosition.z);
      this.heading = this.targetHeading;
      this.zoom = this.targetZoom;
      this.initialized = true;
    } else {
      const xzAlpha = 1 - Math.exp(-12 * dt);
      const yAlpha = 1 - Math.exp(-8.5 * dt);
      const rotAlpha = 1 - Math.exp(-11 * dt);
      const zoomAlpha = 1 - Math.exp(-10 * dt);

      this.focus.x = THREE.MathUtils.lerp(this.focus.x, targetPosition.x, xzAlpha);
      this.focus.z = THREE.MathUtils.lerp(this.focus.z, targetPosition.z, xzAlpha);
      this.focus.y = THREE.MathUtils.lerp(this.focus.y, desiredFocusY, yAlpha);

      this.heading = THREE.MathUtils.lerp(this.heading, this.targetHeading, rotAlpha);
      this.zoom = THREE.MathUtils.lerp(this.zoom, this.targetZoom, zoomAlpha);
    }

    // Authentic Klei FollowCamera behavior: closer zoom pitches slightly flatter (~35 deg),
    // wider zoom pitches slightly steeper (~48 deg) for superior terrain legibility.
    const distance = THREE.MathUtils.lerp(15.5, 39.0, this.zoom);
    const pitchDeg = THREE.MathUtils.lerp(35.0, 48.0, this.zoom);
    const pitchRad = THREE.MathUtils.degToRad(pitchDeg);

    const horizDist = Math.cos(pitchRad) * distance;
    const vertDist = Math.sin(pitchRad) * distance;

    const camX = this.focus.x + Math.sin(this.heading) * horizDist;
    const camY = this.focus.y + vertDist;
    const camZ = this.focus.z + Math.cos(this.heading) * horizDist;

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.focus);
  }
}
