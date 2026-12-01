import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CharacterEntity } from './characterEntity';
import { CollisionWorld } from './collisionWorld';
import { EnemySystem } from './enemySystem';
import { GameFeelSystem } from './feelSystem';
import { sfx } from './soundEngine';
import { buildPrototypeWorld } from './worldBuilder';

export function mountPrototypeScene(container: HTMLElement): () => void {
  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x242a2e);
  scene.fog = new THREE.Fog(0x242a2e, 58, 128);

  // Clean matte lighting from original Courage prototype
  const hemiLight = new THREE.HemisphereLight(0xd8d6cc, 0x3b3d38, 0.95);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xfef6e6, 1.15);
  dirLight.position.set(24, 42, 18);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.near = 5;
  dirLight.shadow.camera.far = 115;
  const shadowExtent = 34;
  dirLight.shadow.camera.left = -shadowExtent;
  dirLight.shadow.camera.right = shadowExtent;
  dirLight.shadow.camera.top = shadowExtent;
  dirLight.shadow.camera.bottom = -shadowExtent;
  dirLight.shadow.bias = -0.0006;
  scene.add(dirLight);
  scene.add(dirLight.target);

  // Build 3D map geometry & collision acceleration structure
  const collision = new CollisionWorld();
  const world = buildPrototypeWorld(scene, collision);

  // Kinesthetic Game Feel controller & Wilderness Enemy/Prop Playground
  const feel = new GameFeelSystem(scene);
  const enemies = new EnemySystem(scene, collision);

  // Camera & Character
  const cameraRig = new DontStarveCameraRig(width / height);
  const character = new CharacterEntity(scene);
  character.placeAt(0, 3.2, collision);
  cameraRig.update(1.0, character.position);

  // Subtle diegetic ground aim-compass dot on terrain (minimalist, non-HUD spatial cue)
  const reticleGeo = new THREE.RingGeometry(0.13, 0.2, 20);
  reticleGeo.rotateX(-Math.PI / 2);
  const reticleMat = new THREE.MeshBasicMaterial({
    color: 0xe6dec8,
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const aimReticle = new THREE.Mesh(reticleGeo, reticleMat);
  scene.add(aimReticle);

  // Input state
  const keysDown = new Set<string>();
  let isOrbitDragging = false;
  let lastPointerX = 0;
  let hasPointerMoved = false;

  const pointerNDC = new THREE.Vector2(0, 0);
  const raycaster = new THREE.Raycaster();
  const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const aimIntersect = new THREE.Vector3();

  const updatePointerNDC = (clientX: number, clientY: number) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    hasPointerMoved = true;
  };

  /**
   * Projects mouse cursor onto the character's horizontal weapon plane so 3D cliffs/chasms
   * never skew melee or rope-hook angles.
   */
  const refreshCursorAim = () => {
    if (!hasPointerMoved) return;
    raycaster.setFromCamera(pointerNDC, cameraRig.camera);
    aimPlane.constant = -(character.position.y + 0.78);

    if (raycaster.ray.intersectPlane(aimPlane, aimIntersect)) {
      const dx = aimIntersect.x - character.position.x;
      const dz = aimIntersect.z - character.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.08) {
        character.setAimDirection(dx / dist, dz / dist);

        // Subtle camera look-ahead toward cursor (clamped to ~0.58m so it stays rock-steady)
        const leadDist = Math.min(0.58, dist * 0.085);
        cameraRig.setAimLead((dx / dist) * leadDist, (dz / dist) * leadDist);
      }

      // Position subtle terrain reticle on supporting ground along aim ray (clamped within hook range)
      const clampedDist = Math.min(dist, 9.6);
      const rx = character.position.x + character.aimX * clampedDist;
      const rz = character.position.z + character.aimZ * clampedDist;
      const floor = collision.findSupportingFloor(rx, rz, character.position.y + 4.5, 1.0);
      if (floor && floor.y >= -0.88) {
        aimReticle.visible = true;
        aimReticle.position.set(rx, floor.y + 0.035, rz);
        const norm = new THREE.Vector3(floor.nx, floor.ny, floor.nz).normalize();
        aimReticle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), norm);
      } else {
        aimReticle.visible = false;
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    sfx.unlock();
    const code = e.code;
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    if (!e.repeat) {
      // Classic Don't Starve Q / E 45-degree camera rotation
      if (code === 'KeyQ' || code === 'BracketLeft' || code === 'Comma') {
        cameraRig.rotateStep(-1);
      } else if (code === 'KeyE' || code === 'BracketRight' || code === 'Period') {
        cameraRig.rotateStep(1);
      } else if (code === 'Space') {
        character.requestJump();
      } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'ControlLeft') {
        character.requestDash();
      } else if (code === 'KeyF' || code === 'KeyK') {
        character.requestHook();
      } else if (code === 'KeyJ') {
        character.onAttackPress();
      }
    }

    keysDown.add(code);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keysDown.delete(e.code);
    if (e.code === 'KeyJ') {
      character.onAttackRelease();
    }
  };

  const onWindowBlur = () => {
    keysDown.clear();
    isOrbitDragging = false;
    character.onAttackRelease();
  };

  const onPointerDown = (e: PointerEvent) => {
    sfx.unlock();
    renderer.domElement.setPointerCapture(e.pointerId);
    updatePointerNDC(e.clientX, e.clientY);
    refreshCursorAim();
    lastPointerX = e.clientX;

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      // Middle-click or Alt + Left-drag: free Don't Starve camera orbit
      isOrbitDragging = true;
    } else if (e.button === 0) {
      // Left Click: Tap = Rhythmic Momentum Combo / Air Plunge | Hold & Release = Home-Run Smash!
      character.onAttackPress();
    } else if (e.button === 2) {
      // Right Click: Scrappy Rope-Hook (Yank / Slingshot / Boulder-Pull / Zip-Vault / Snare!)
      character.requestHook();
    } else if (e.button === 3 || e.button === 4) {
      // Side mouse button convenience for Dash!
      character.requestDash();
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    updatePointerNDC(e.clientX, e.clientY);
    if (isOrbitDragging) {
      const dx = e.clientX - lastPointerX;
      lastPointerX = e.clientX;
      cameraRig.orbitFree(-dx * 0.0075);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (renderer.domElement.hasPointerCapture(e.pointerId)) {
      renderer.domElement.releasePointerCapture(e.pointerId);
    }
    if (e.button === 1) {
      isOrbitDragging = false;
    }
    if (e.button === 0) {
      isOrbitDragging = false;
      character.onAttackRelease();
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = Math.sign(e.deltaY) * 0.085;
    cameraRig.zoomBy(delta);
  };

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  const onResize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    cameraRig.setAspect(w / h);
    renderer.setSize(w, h);
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('resize', onResize);

  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('pointerup', onPointerUp);
  dom.addEventListener('pointercancel', onPointerUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('contextmenu', onContextMenu);

  // Main Game Loop
  const clock = new THREE.Clock();
  const moveInputXZ = new THREE.Vector2();
  let animFrameId = 0;

  const animate = () => {
    animFrameId = requestAnimationFrame(animate);
    const rawDt = Math.min(clock.getDelta(), 0.05);

    // 1. Step Hitstop & Slow-Mo Time Modulation
    const { simDt } = feel.stepTime(rawDt);

    // 2. Gather WASD / Arrow movement & refresh 3D cursor aim
    let rightInput = 0;
    let forwardInput = 0;
    if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) rightInput += 1;
    if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) rightInput -= 1;
    if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) forwardInput += 1;
    if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) forwardInput -= 1;

    if (rightInput !== 0 || forwardInput !== 0) {
      cameraRig.inputToWorldXZ(rightInput, forwardInput, moveInputXZ);
    } else {
      moveInputXZ.set(0, 0);
    }

    refreshCursorAim();

    // 3. Step Wilderness Enemies, Sparring Totems & Loose Boulders
    const activeEnemyAttacks = enemies.update(
      rawDt,
      simDt,
      character.position,
      cameraRig,
      feel,
      collision
    );

    // 4. Step Player Movement, Combat State Machine & 3D Collisions
    character.update(
      rawDt,
      simDt,
      moveInputXZ,
      cameraRig,
      collision,
      enemies,
      activeEnemyAttacks,
      feel
    );

    // 5. Step Slash Arcs, Shockwave Rings & Tactile Debris Particles
    feel.update(rawDt, simDt, collision);

    // 6. Keep directional shadow frustum centered near player across the island
    dirLight.target.position.set(character.position.x, 0, character.position.z);
    dirLight.position.set(
      character.position.x + 24,
      42,
      character.position.z + 18
    );

    // Subtle diegetic reticle pulse when Courage Surge is active
    if (character.courageSurgeTimer > 0) {
      reticleMat.color.setHex(0xff9668);
      reticleMat.opacity = 0.48;
    } else {
      reticleMat.color.setHex(0xe6dec8);
      reticleMat.opacity = 0.25;
    }

    // 7. Update Don't Starve Camera Rig (runs on rawDt so spring kicks feel crisp during hitstop!)
    cameraRig.update(rawDt, character.position);

    // 8. Render
    renderer.render(scene, cameraRig.camera);
  };

  animate();

  return () => {
    cancelAnimationFrame(animFrameId);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('resize', onResize);

    dom.removeEventListener('pointerdown', onPointerDown);
    dom.removeEventListener('pointermove', onPointerMove);
    dom.removeEventListener('pointerup', onPointerUp);
    dom.removeEventListener('pointercancel', onPointerUp);
    dom.removeEventListener('wheel', onWheel);
    dom.removeEventListener('contextmenu', onContextMenu);

    character.dispose();
    enemies.dispose();
    feel.dispose();
    world.dispose();
    reticleGeo.dispose();
    reticleMat.dispose();
    renderer.dispose();
    if (dom.parentElement === container) {
      container.removeChild(dom);
    }
  };
}
