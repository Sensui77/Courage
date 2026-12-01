import * as THREE from 'three';
import { DontStarveCameraRig } from './cameraRig';
import { CharacterEntity } from './characterEntity';
import { CollisionWorld } from './collisionWorld';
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

  // Clean matte lighting so 3D cliff faces, stairs, ramps, and viaduct bridge depth read clearly
  const hemiLight = new THREE.HemisphereLight(0xd8d6cc, 0x3b3d38, 0.95);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xfef6e6, 1.15);
  dirLight.position.set(24, 42, 18);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.camera.near = 5;
  dirLight.shadow.camera.far = 110;
  const shadowExtent = 34;
  dirLight.shadow.camera.left = -shadowExtent;
  dirLight.shadow.camera.right = shadowExtent;
  dirLight.shadow.camera.top = shadowExtent;
  dirLight.shadow.camera.bottom = -shadowExtent;
  dirLight.shadow.bias = -0.0006;
  scene.add(dirLight);

  // Build 3D map geometry & collision acceleration structure
  const collision = new CollisionWorld();
  const world = buildPrototypeWorld(scene, collision);

  // Camera & Character
  const cameraRig = new DontStarveCameraRig(width / height);
  const character = new CharacterEntity(scene);
  character.placeAt(0, 3.2, collision);
  cameraRig.update(1.0, character.position);

  // Minimalist ground click target ring (subtle dark/parchment ring on terrain when click-moving)
  const markerGeo = new THREE.RingGeometry(0.24, 0.34, 24);
  markerGeo.rotateX(-Math.PI / 2);
  const markerMat = new THREE.MeshBasicMaterial({
    color: 0xe6dec8,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const clickMarker = new THREE.Mesh(markerGeo, markerMat);
  scene.add(clickMarker);

  // Input state
  const keysDown = new Set<string>();
  let moveTarget: THREE.Vector3 | null = null;
  let moveTargetNormal = new THREE.Vector3(0, 1, 0);
  let blockedTimer = 0;

  let isLeftMouseDown = false;
  let isOrbitDragging = false;
  let lastPointerX = 0;
  const pointerNDC = new THREE.Vector2();
  const raycaster = new THREE.Raycaster();

  const updatePointerNDC = (clientX: number, clientY: number) => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  };

  const pickTerrainTarget = (clientX: number, clientY: number) => {
    updatePointerNDC(clientX, clientY);
    raycaster.setFromCamera(pointerNDC, cameraRig.camera);
    const hits = raycaster.intersectObjects(collision.pickableMeshes, false);

    for (let i = 0; i < hits.length; i++) {
      const hit = hits[i];
      if (!hit.face) continue;
      const worldNormal = hit.face.normal
        .clone()
        .transformDirection(hit.object.matrixWorld)
        .normalize();

      if (worldNormal.y >= 0.54 && hit.point.y >= -0.88) {
        moveTarget = hit.point.clone();
        moveTargetNormal.copy(worldNormal);
        blockedTimer = 0;

        clickMarker.position.copy(hit.point).addScaledVector(worldNormal, 0.03);
        clickMarker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), worldNormal);
        markerMat.opacity = 0.65;
        return;
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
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
      }
    }

    keysDown.add(code);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keysDown.delete(e.code);
  };

  const onWindowBlur = () => {
    keysDown.clear();
    isLeftMouseDown = false;
    isOrbitDragging = false;
  };

  const onPointerDown = (e: PointerEvent) => {
    renderer.domElement.setPointerCapture(e.pointerId);
    lastPointerX = e.clientX;

    if (e.button === 2 || e.button === 1 || (e.button === 0 && e.altKey)) {
      isOrbitDragging = true;
    } else if (e.button === 0) {
      isLeftMouseDown = true;
      pickTerrainTarget(e.clientX, e.clientY);
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (isOrbitDragging) {
      const dx = e.clientX - lastPointerX;
      lastPointerX = e.clientX;
      cameraRig.orbitFree(-dx * 0.0075);
    } else if (isLeftMouseDown) {
      pickTerrainTarget(e.clientX, e.clientY);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (renderer.domElement.hasPointerCapture(e.pointerId)) {
      renderer.domElement.releasePointerCapture(e.pointerId);
    }
    if (e.button === 2 || e.button === 1) {
      isOrbitDragging = false;
    }
    if (e.button === 0) {
      isLeftMouseDown = false;
      isOrbitDragging = false;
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
    const dt = Math.min(clock.getDelta(), 0.05);

    // 1. Gather keyboard WASD / Arrow movement
    let rightInput = 0;
    let forwardInput = 0;
    if (keysDown.has('KeyD') || keysDown.has('ArrowRight')) rightInput += 1;
    if (keysDown.has('KeyA') || keysDown.has('ArrowLeft')) rightInput -= 1;
    if (keysDown.has('KeyW') || keysDown.has('ArrowUp')) forwardInput += 1;
    if (keysDown.has('KeyS') || keysDown.has('ArrowDown')) forwardInput -= 1;

    if (rightInput !== 0 || forwardInput !== 0) {
      // Manual keyboard steering cancels active point-and-click target
      moveTarget = null;
      cameraRig.inputToWorldXZ(rightInput, forwardInput, moveInputXZ);
    } else if (moveTarget) {
      const dx = moveTarget.x - character.position.x;
      const dz = moveTarget.z - character.position.z;
      const horizDist = Math.hypot(dx, dz);

      if (horizDist < 0.16) {
        moveTarget = null;
        moveInputXZ.set(0, 0);
      } else {
        moveInputXZ.set(dx / horizDist, dz / horizDist);
      }
    } else {
      moveInputXZ.set(0, 0);
    }

    // 2. Step character physics & 3D map collisions
    const { reachedBlockedEdge } = character.update(
      dt,
      moveInputXZ,
      cameraRig.heading,
      collision
    );

    if (moveTarget && !isLeftMouseDown) {
      if (reachedBlockedEdge) {
        blockedTimer += dt;
        if (blockedTimer > 0.22) {
          moveTarget = null;
        }
      } else {
        blockedTimer = Math.max(0, blockedTimer - dt * 0.5);
      }
    }

    // 3. Update subtle click ring marker
    if (moveTarget) {
      const pulse = 0.92 + Math.sin(clock.elapsedTime * 7.0) * 0.08;
      clickMarker.scale.setScalar(pulse);
    } else if (markerMat.opacity > 0.005) {
      markerMat.opacity = THREE.MathUtils.lerp(markerMat.opacity, 0, 1 - Math.exp(-12 * dt));
    } else {
      markerMat.opacity = 0;
    }

    // 4. Update Don't Starve camera rig
    cameraRig.update(dt, character.position);

    // 5. Render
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
    world.dispose();
    markerGeo.dispose();
    markerMat.dispose();
    renderer.dispose();
    if (dom.parentElement === container) {
      container.removeChild(dom);
    }
  };
}
