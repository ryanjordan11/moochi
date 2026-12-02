import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createBlobCreature } from './blobCreature.js';
import { createGPUFurPhysics } from './gpuPhysics.js';
import { createGPUFurSystem } from './furSystem.js';
import { createMinimalUI, FUR_PRESETS } from './ui.js';
import { createEnvironmentManager } from './environments.js';
import {
  CHARACTER_PRESETS,
  getCharacterPreset,
  sanitizeCharacterId
} from './characters.js';

const container = document.getElementById('canvas-container');
const uiContainer = document.getElementById('ui-root');
const hudHint = document.getElementById('hud-hint');

const urlSearchParams = new URLSearchParams(window.location.search);
const forceWebGL = urlSearchParams.get('gpuFur') === '0' || urlSearchParams.get('mode') === 'webgl';
const initialGpuFur = !forceWebGL;
const initialCharId = sanitizeCharacterId(urlSearchParams.get('char'), 'mochi');
const initialCharPreset = getCharacterPreset(initialCharId);

if (hudHint) {
  hudHint.textContent = `Drag across ${initialCharPreset.name} to pet & comb fur · Click to boop · Keys 1–4 swap character`;
}

// Initial state from character signature coat + Studio environment
const simState = {
  ...FUR_PRESETS[0],
  ...initialCharPreset.coatPreset,
  character: initialCharId,
  lockCoat: false,
  keyColor: '#fff7ed',
  lightAngle: -74,
  lightIntensity: 1.35,
  rimIntensity: 1.35,
  windStrength: 0.95,
  environment: 'studio',
  gpuFurEnabled: initialGpuFur
};

// 1. Initialize WebGL2 Renderer with alpha: true so the soft CSS radial studio or AR camera backdrop shines through
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  alpha: true
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

// 2. Scene & Camera
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(
  42,
  window.innerWidth / window.innerHeight,
  0.1,
  80
);
camera.position.set(0.0, 0.45, 6.4);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 2.6;
controls.maxDistance = 15.0;
controls.maxPolarAngle = Math.PI * 0.62;
controls.target.set(0, 0.05, 0);

// 3. Synchronized 3-Point Studio Lighting Rig
const keyLight = new THREE.DirectionalLight('#fff7ed', simState.lightIntensity * 1.4);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.bias = -0.0005;
keyLight.shadow.radius = 2.5;
keyLight.shadow.camera.left = -2.2;
keyLight.shadow.camera.right = 2.2;
keyLight.shadow.camera.top = 2.2;
keyLight.shadow.camera.bottom = -2.2;
keyLight.shadow.camera.near = 0.5;
keyLight.shadow.camera.far = 10.0;
keyLight.shadow.camera.updateProjectionMatrix();
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight('#c4b5fd', simState.rimIntensity * 1.2);
rimLight.position.set(-2.4, 1.8, -3.2);
scene.add(rimLight);

const hemiLight = new THREE.HemisphereLight('#f5d0fe', '#1e1b4b', 0.85);
scene.add(hemiLight);

// 4. Create Multi-Character Creature Rig + Hybrid GPU Fur + GPGPU Physics
const creature = createBlobCreature(initialCharId);
scene.add(creature.root);

const gpuPhysics = createGPUFurPhysics(renderer);
if (simState.gpuFurEnabled && !gpuPhysics.isGPGPUActive) {
  simState.gpuFurEnabled = false;
}
const furSystem = createGPUFurSystem(
  creature.bodyGeometry,
  simState,
  initialCharId,
  initialCharPreset.follicleMask,
  initialCharPreset.groomFlow
);

// Attach the multi-character fur group (64-layer GPU shells + 60,000 instanced strands) to creature root
creature.root.add(furSystem.furGroup);

// Initialize multi-environment manager (Studio, Cloud Sky, Cozy Desk, AR Camera)
const envManager = createEnvironmentManager({
  scene,
  renderer,
  container,
  keyLight,
  rimLight,
  hemiLight,
  furSystem,
  camera
});
envManager.setCharacterType(initialCharPreset.index);

// Smooth coat interpolation targets for real-time character swaps (Zero-GC)
let coatLerpActive = false;
const targetBaseColor = new THREE.Color(simState.baseColor);
const targetTipColor = new THREE.Color(simState.tipColor);
const targetSkinColor = new THREE.Color(simState.baseColor).multiplyScalar(0.55);
let targetFurLength = simState.furLength;
let targetClumping = simState.clumping;
let targetCurliness = simState.curliness;
let targetRoughness = simState.roughness;
let targetSpecular = simState.specular;

// Pre-warm remaining character geometries & 60k-strand GPU buffers asynchronously after first frame
// so every real-time swap executes in < 0.1ms with zero stutter.
function scheduleCharacterPrewarm() {
  const remaining = CHARACTER_PRESETS.filter((c) => c.id !== initialCharId);
  let idx = 0;
  function warmNext() {
    if (idx >= remaining.length) return;
    const charPreset = remaining[idx++];
    const rig = creature.preloadCharacter(charPreset.id);
    furSystem.preloadCharacter(
      charPreset.id,
      rig.bodyGeometry,
      charPreset.follicleMask,
      charPreset.groomFlow
    );
    if (idx < remaining.length) {
      setTimeout(warmNext, 90);
    }
  }
  setTimeout(warmNext, 140);
}
scheduleCharacterPrewarm();

// Helper to synchronize Key Light angle, color & intensity between scene lights and GLSL uniforms
function updateLightingFromState() {
  const rad = (simState.lightAngle * Math.PI) / 180.0;
  const lx = Math.sin(rad) * 2.8;
  const ly = 2.1;
  const lz = Math.cos(rad) * 2.8;

  keyLight.position.set(lx, ly, lz);
  keyLight.intensity = simState.lightIntensity * 1.35;
  rimLight.intensity = simState.rimIntensity * 1.15;
  if (simState.keyColor) {
    keyLight.color.set(simState.keyColor);
    furSystem.sharedUniforms.uKeyLightColor.value.set(simState.keyColor);
  }

  furSystem.sharedUniforms.uKeyLightDir.value.set(lx, ly, lz).normalize();
  furSystem.sharedUniforms.uKeyLightIntensity.value = simState.lightIntensity;
  furSystem.sharedUniforms.uRimIntensity.value = simState.rimIntensity;

  if (!coatLerpActive) {
    creature.skinMaterial.color.set(simState.baseColor).multiplyScalar(0.55);
  }
}

function updateDefaultHudHint() {
  if (!hudHint) return;
  const activePreset = getCharacterPreset(simState.character);
  if (simState.environment === 'ar') {
    hudHint.textContent = `AR Active: Tap screen to place ${activePreset.name} · Pet or boop · Keys 1–4 swap character`;
  } else {
    hudHint.textContent = `Drag across ${activePreset.name} to pet & comb fur · Click to boop · Keys 1–4 swap character`;
  }
}

// Helper to center the camera & OrbitControls point-of-focus on the active character across environments
function applyCameraFramingForEnvironment(envId) {
  const isDesk = envId === 'highrise';
  const isAR = envId === 'ar';
  const s = (isDesk || isAR) ? 0.25 : 1.0;
  const deskX = isDesk ? -0.14 : 0.0;
  const deskZ = isDesk ? 0.42 : 0.0;
  creature.setEnvironmentScale(s, deskX, deskZ);

  const isMobile = window.matchMedia('(max-width: 768px)').matches;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const mobileZoomOut = isMobile
    ? Math.max(1.45, Math.min(1.95, 0.82 / Math.max(0.42, aspect)))
    : 1.0;

  if (isAR) {
    const targetY = -0.94 * (1.0 - s) + 0.05 * s;
    controls.target.set(0.0, targetY, 0.0);
    camera.position.set(0.0, 0.35, 6.2 * mobileZoomOut);
    controls.minDistance = 1.4;
    controls.maxDistance = 14.0 * mobileZoomOut;
    controls.update();
  } else {
    const targetY = -0.94 * (1.0 - s) + 0.05 * s;
    controls.target.set(deskX, targetY, deskZ);
    camera.position.set(deskX, targetY + 0.40 * s, deskZ + 6.4 * s * mobileZoomOut);
    controls.minDistance = 2.6 * s;
    controls.maxDistance = 15.0 * s * mobileZoomOut;
    controls.update();
  }
}

function applyEnvironmentPreset(envId) {
  const prevEnv = simState.environment;
  simState.environment = envId;

  if (typeof creature !== 'undefined' && creature.resetPlacement) {
    if ((prevEnv === 'ar' && envId !== 'ar') || (envId !== 'ar' && creature.isPlaced && creature.isPlaced())) {
      creature.resetPlacement(false);
    }
  }

  const envPreset = envManager.setEnvironment(envId);
  const u = furSystem.sharedUniforms;
  if (envPreset) {
    if (envPreset.keyColor !== undefined) {
      simState.keyColor = envPreset.keyColor;
    }
    simState.lightAngle = envPreset.lightAngle;
    simState.lightIntensity = envPreset.lightIntensity;
    simState.rimIntensity = envPreset.rimIntensity;
    simState.windStrength = envPreset.windStrength;
    u.uWindStrength.value = envPreset.windStrength;
  }
  applyCameraFramingForEnvironment(envId);
  updateLightingFromState();
  updateDefaultHudHint();
}

const ALLOWED_ENV_IDS = new Set(['studio', 'meadow', 'highrise', 'ar']);
const urlEnvParam = urlSearchParams.get('env');
const initialEnvId = urlEnvParam && ALLOWED_ENV_IDS.has(urlEnvParam) ? urlEnvParam : simState.environment;
applyEnvironmentPreset(initialEnvId);

let boopShockwave = 0.0;
let isRecordMode = false;

// Real-time Character Swap handler
function swapCharacter(charId) {
  const safeChar = sanitizeCharacterId(charId, 'mochi');
  const charPreset = getCharacterPreset(safeChar);
  simState.character = safeChar;

  // Swap 3D sculpted body, facial rig & cached 60k-strand + 64-shell GPU fur
  const rig = creature.setCharacter(safeChar);
  furSystem.setCharacter(
    safeChar,
    rig.bodyGeometry,
    charPreset.follicleMask,
    charPreset.groomFlow
  );
  envManager.setCharacterType(charPreset.index);

  // Squash & fur shockwave puff on character swap
  creature.triggerBoop(0.9);
  boopShockwave = 0.95;

  if (!simState.lockCoat) {
    const coat = charPreset.coatPreset;
    simState.baseColor = coat.baseColor;
    simState.tipColor = coat.tipColor;
    simState.furLength = coat.furLength;
    simState.furDensity = isRecordMode ? 0.48 : coat.furDensity;
    simState.roughness = coat.roughness;
    simState.specular = coat.specular;
    simState.clumping = coat.clumping;
    simState.curliness = coat.curliness;

    targetBaseColor.set(coat.baseColor);
    targetTipColor.set(coat.tipColor);
    targetSkinColor.set(coat.baseColor).multiplyScalar(0.55);
    targetFurLength = coat.furLength;
    targetClumping = coat.clumping;
    targetCurliness = coat.curliness;
    targetRoughness = coat.roughness;
    targetSpecular = coat.specular;
    coatLerpActive = true;

    furSystem.updateDensity(simState.furDensity);
  }

  ui.syncUI();
  updateDefaultHudHint();
}

// 5. Build Minimalist UI Controls
const ui = createMinimalUI(uiContainer, simState, (key, value) => {
  const u = furSystem.sharedUniforms;
  switch (key) {
    case 'character': {
      swapCharacter(value);
      break;
    }
    case 'lockCoat': {
      simState.lockCoat = Boolean(value);
      if (hudHint) {
        hudHint.textContent = simState.lockCoat
          ? 'Coat Locked · Your custom colors & fur style carry across all characters'
          : 'Auto Coat ON · Swapping characters applies each character’s signature coat';
      }
      break;
    }
    case 'environment': {
      applyEnvironmentPreset(value);
      ui.syncUI();
      break;
    }
    case 'toggleGPUFur': {
      const enabled = Boolean(value);
      simState.gpuFurEnabled = enabled;
      furSystem.setGPUFurEnabled(enabled);
      ui.setGPUFurEnabled(enabled);
      if (hudHint) {
        hudHint.textContent = enabled
          ? 'WebGPU Fur ON (Default) · 64 Volumetric Shells + 60,000 3D Strands + GPGPU Verlet Physics'
          : 'WebGL Mode ON · Lightweight Analytical WebGL Fur · Toggle WebGPU Fur anytime';
      }
      break;
    }
    case 'arToggleMirror': {
      const mirrored = envManager.toggleMirror();
      ui.setMirrorLabel(mirrored);
      break;
    }
    case 'arFlipCamera':
      envManager.flipCamera();
      break;
    case 'furLength':
      coatLerpActive = false;
      u.uFurLength.value = value;
      break;
    case 'furDensity':
      furSystem.updateDensity(value);
      break;
    case 'clumping':
      coatLerpActive = false;
      u.uClumping.value = value;
      break;
    case 'curliness':
      coatLerpActive = false;
      u.uCurliness.value = value;
      break;
    case 'baseColor':
      coatLerpActive = false;
      u.uBaseColor.value.set(value);
      creature.skinMaterial.color.set(value).multiplyScalar(0.55);
      break;
    case 'tipColor':
      coatLerpActive = false;
      u.uTipColor.value.set(value);
      break;
    case 'roughness':
      coatLerpActive = false;
      u.uRoughness.value = value;
      break;
    case 'specular':
      coatLerpActive = false;
      u.uSpecular.value = value;
      break;
    case 'keyColor':
    case 'lightAngle':
    case 'lightIntensity':
    case 'rimIntensity':
      updateLightingFromState();
      break;
    case 'windStrength':
      u.uWindStrength.value = value;
      break;
    case 'toggleRecordMode': {
      isRecordMode = Boolean(value);
      if (isRecordMode) {
        currentDPR = 1.0;
        renderer.setPixelRatio(1.0);
        document.body.classList.add('record-mode');
        furSystem.updateDensity(0.48);
        if (hudHint) {
          hudHint.textContent = 'Record Mode ON · 1x DPR · 60 FPS Lock';
        }
      } else {
        currentDPR = targetDPR;
        renderer.setPixelRatio(targetDPR);
        document.body.classList.remove('record-mode');
        furSystem.updateDensity(simState.furDensity || 0.75);
      }
      break;
    }
    case 'setDPR': {
      targetDPR = value === '1x' ? 1.0 : (value === '1.5x' ? 1.5 : Math.min(window.devicePixelRatio || 1, 2));
      currentDPR = targetDPR;
      renderer.setPixelRatio(currentDPR);
      break;
    }
    case 'toggleAutoFPSGuard': {
      autoFPSGuard = Boolean(value);
      break;
    }
    case 'arToggleTapPlace':
      tapToPlaceEnabled = Boolean(value);
      break;
    case 'arToggleLightEst': {
      const enabled = Boolean(value);
      envManager.setLightEstimationEnabled(enabled);
      if (hudHint) {
        hudHint.textContent = enabled
          ? 'AR Light Estimation ON · Sampling webcam color temperature, key direction & brightness'
          : 'AR Light Estimation OFF · Restored neutral studio AR lighting (sliders unlocked)';
      }
      break;
    }
    case 'arResetPosition':
      creature.resetPlacement();
      envManager.resetARAnchor();
      if (hudHint) {
        hudHint.textContent = 'Character reset to center position · Tap screen to place on detected surface';
      }
      break;
    default:
      break;
  }
});

let tapToPlaceEnabled = true;

envManager.onARStatusChange((statusText, isLive) => {
  ui.setARStatus(statusText, isLive);
});

envManager.onPlaneDetected((planeInfo) => {
  ui.setARPlaneStatus(
    planeInfo.surfaceType,
    planeInfo.planeY,
    planeInfo.confidence,
    planeInfo.featureCount
  );
});

envManager.onLightEstimated((lightInfo) => {
  if (simState.environment !== 'ar') return;
  if (!lightInfo.isManualReset && !envManager.isLightEstimationEnabled()) return;
  simState.keyColor = lightInfo.keyColor;
  simState.lightAngle = lightInfo.lightAngle;
  simState.lightIntensity = lightInfo.lightIntensity;
  simState.rimIntensity = lightInfo.rimIntensity;
  updateLightingFromState();
  ui.setARLightStatus(lightInfo);
});

// Keyboard shortcuts 1-4 and C for instant real-time character swapping
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  if (e.key >= '1' && e.key <= String(CHARACTER_PRESETS.length)) {
    const idx = Number(e.key) - 1;
    const chosen = CHARACTER_PRESETS[idx];
    if (chosen && chosen.id !== simState.character) {
      swapCharacter(chosen.id);
    }
  } else if (e.key === 'c' || e.key === 'C') {
    const curIdx = CHARACTER_PRESETS.findIndex((c) => c.id === simState.character);
    const nextIdx = (curIdx + 1) % CHARACTER_PRESETS.length;
    swapCharacter(CHARACTER_PRESETS[nextIdx].id);
  }
});

// 6. Interactive 3D Pointer Raycasting for Petting, Combing & Booping
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2(0, 0);
const pointerLocalPos = new THREE.Vector3(0, 0, 2);
const prevPointerLocalPos = new THREE.Vector3(0, 0, 2);
const pointerVelocity = new THREE.Vector3(0, 0, 0);
let isPointerOverCreature = false;
let pointerDownPos = { x: 0, y: 0 };

function isEventOnUIOverlay(e) {
  return Boolean(
    e.target &&
    typeof e.target.closest === 'function' &&
    (e.target.closest('#ui-root') ||
      e.target.closest('#page-nav') ||
      e.target.closest('#scene-nav') ||
      e.target.closest('#char-dock') ||
      e.target.closest('#mobile-controls-btn') ||
      e.target.closest('#mobile-sheet-backdrop'))
  );
}

window.addEventListener('pointermove', (e) => {
  if (isEventOnUIOverlay(e)) {
    isPointerOverCreature = false;
    return;
  }
  pointerNDC.x = (e.clientX / window.innerWidth) * 2.0 - 1.0;
  pointerNDC.y = -(e.clientY / window.innerHeight) * 2.0 + 1.0;

  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(creature.getActiveBodyMesh(), false);
  if (hits.length > 0) {
    prevPointerLocalPos.copy(pointerLocalPos);
    pointerLocalPos.copy(hits[0].point);
    creature.root.worldToLocal(pointerLocalPos);

    if (isPointerOverCreature) {
      pointerVelocity.subVectors(pointerLocalPos, prevPointerLocalPos).multiplyScalar(32.0);
    }
    isPointerOverCreature = true;
    container.style.cursor = 'pointer';
    if (simState.environment === 'ar') {
      envManager.updateARCursor(pointerNDC.x, pointerNDC.y, false);
    }
  } else {
    isPointerOverCreature = false;
    pointerVelocity.multiplyScalar(0.5);
    container.style.cursor = 'grab';
    if (simState.environment === 'ar' && tapToPlaceEnabled) {
      envManager.updateARCursor(pointerNDC.x, pointerNDC.y, true);
    }
  }
});

window.addEventListener('pointerdown', (e) => {
  pointerDownPos.x = e.clientX;
  pointerDownPos.y = e.clientY;
  if (isEventOnUIOverlay(e)) {
    return;
  }
  if (isPointerOverCreature) {
    controls.enabled = false;
  }
});

window.addEventListener('pointerup', (e) => {
  controls.enabled = true;
  const moveDist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (moveDist < 6) {
    if (isEventOnUIOverlay(e)) {
      return;
    }
    if (isPointerOverCreature) {
      creature.triggerBoop();
      boopShockwave = 1.0;
    } else if (simState.environment === 'ar' && tapToPlaceEnabled) {
      const planeHit = envManager.estimatePlaneAt(pointerNDC.x, pointerNDC.y);
      if (planeHit && planeHit.point) {
        const activePreset = getCharacterPreset(simState.character);
        pointerNDC.set(0, 0);
        creature.placeAt(planeHit.point, planeHit.normal, true, camera.position);
        envManager.triggerPlacementPulse(planeHit.point);
        if (hudHint) {
          hudHint.textContent = `Placed ${activePreset.name} on ${planeHit.surfaceType} · Depth: ${planeHit.depth.toFixed(2)}m (${Math.round(planeHit.confidence * 100)}% conf)`;
        }
      }
    }
  }
});

// Dynamic DPR & Framerate Guard variables (Zero GC) — Retina by default when compatible
let targetDPR = Math.min(window.devicePixelRatio || 1, 2);
let currentDPR = targetDPR;
let autoFPSGuard = false;
let lowFpsFrames = 0;
let highFpsFrames = 0;

let wasMobileViewport = window.matchMedia('(max-width: 768px)').matches;

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(currentDPR);
  renderer.setSize(window.innerWidth, window.innerHeight);

  const isMobileNow = window.matchMedia('(max-width: 768px)').matches;
  if (isMobileNow || isMobileNow !== wasMobileViewport) {
    wasMobileViewport = isMobileNow;
    applyCameraFramingForEnvironment(simState.environment);
  }
});

// 7. Zero-GC Real-Time Render Loop
const clock = new THREE.Clock();
let elapsedTime = 0.0;
const webglInertiaDisp = new THREE.Vector3(0, 0, 0);
const webglInertiaVel = new THREE.Vector3(0, 0, 0);
const webglForceTmp = new THREE.Vector3(0, 0, 0);

function animate() {
  requestAnimationFrame(animate);

  const dt = Math.min(clock.getDelta(), 0.033);
  elapsedTime += dt;

  if (autoFPSGuard && !isRecordMode) {
    if (dt > 0.024) {
      lowFpsFrames++;
      highFpsFrames = 0;
      if (lowFpsFrames > 45 && currentDPR > 1.0) {
        currentDPR = 1.0;
        renderer.setPixelRatio(1.0);
        lowFpsFrames = 0;
        if (hudHint) {
          hudHint.textContent = 'Auto-60 FPS Guard: Optimized resolution for screen recording / performance';
        }
      }
    } else if (dt < 0.018) {
      highFpsFrames++;
      if (highFpsFrames > 300 && currentDPR < targetDPR) {
        currentDPR = targetDPR;
        renderer.setPixelRatio(targetDPR);
        highFpsFrames = 0;
      }
    }
  }

  controls.update();

  // Smooth real-time coat interpolation during character swaps
  if (coatLerpActive) {
    const u = furSystem.sharedUniforms;
    const alpha = 1.0 - Math.exp(-dt * 10.5);
    u.uBaseColor.value.lerp(targetBaseColor, alpha);
    u.uTipColor.value.lerp(targetTipColor, alpha);
    creature.skinMaterial.color.lerp(targetSkinColor, alpha);
    u.uFurLength.value += (targetFurLength - u.uFurLength.value) * alpha;
    u.uClumping.value += (targetClumping - u.uClumping.value) * alpha;
    u.uCurliness.value += (targetCurliness - u.uCurliness.value) * alpha;
    u.uRoughness.value += (targetRoughness - u.uRoughness.value) * alpha;
    u.uSpecular.value += (targetSpecular - u.uSpecular.value) * alpha;

    if (
      Math.abs(targetFurLength - u.uFurLength.value) < 0.001 &&
      Math.abs(targetClumping - u.uClumping.value) < 0.001 &&
      Math.abs(targetCurliness - u.uCurliness.value) < 0.001 &&
      Math.abs(u.uBaseColor.value.r - targetBaseColor.r) < 0.002 &&
      Math.abs(u.uTipColor.value.r - targetTipColor.r) < 0.002
    ) {
      u.uBaseColor.value.copy(targetBaseColor);
      u.uTipColor.value.copy(targetTipColor);
      creature.skinMaterial.color.copy(targetSkinColor);
      u.uFurLength.value = targetFurLength;
      u.uClumping.value = targetClumping;
      u.uCurliness.value = targetCurliness;
      u.uRoughness.value = targetRoughness;
      u.uSpecular.value = targetSpecular;
      coatLerpActive = false;
    }
  }

  if (boopShockwave > 0.001) {
    boopShockwave *= Math.exp(-dt * 2.8);
  } else {
    boopShockwave = 0.0;
  }

  pointerVelocity.multiplyScalar(Math.exp(-dt * 12.0));

  creature.update(dt, pointerNDC, camera.position, simState.environment === 'ar');

  envManager.update(elapsedTime, simState.windStrength, creature.root);

  let physicsTexture = gpuPhysics.fallbackTexture;
  if (simState.gpuFurEnabled) {
    physicsTexture = gpuPhysics.step({
      time: elapsedTime,
      dt,
      windStrength: simState.windStrength,
      creatureVelocity: creature.animState.velocity,
      creatureAngularVel: creature.animState.angularVelocity,
      pointerLocalPos,
      pointerVelocity,
      pointerActive: isPointerOverCreature,
      boopShockwave
    });
  } else {
    webglForceTmp.set(0, -0.32, 0);
    webglForceTmp.addScaledVector(creature.animState.velocity, -1.65);
    if (isPointerOverCreature) {
      webglForceTmp.addScaledVector(pointerVelocity, 0.85);
    }
    webglForceTmp.addScaledVector(webglInertiaDisp, -24.0);
    webglInertiaVel.addScaledVector(webglForceTmp, dt);
    webglInertiaVel.multiplyScalar(Math.exp(-5.5 * dt));
    webglInertiaDisp.addScaledVector(webglInertiaVel, dt);
    if (webglInertiaDisp.lengthSq() > 0.64) {
      webglInertiaDisp.normalize().multiplyScalar(0.8);
    }
  }

  const u = furSystem.sharedUniforms;
  u.uPhysicsTex.value = physicsTexture;
  u.uTime.value = elapsedTime;
  u.uPointerLocalPos.value.copy(pointerLocalPos);
  u.uPointerActive.value = isPointerOverCreature ? 1.0 : 0.0;
  u.uWebGLInertia.value.copy(webglInertiaDisp);
  u.uBoopShockwave.value = boopShockwave;

  renderer.render(scene, camera);
}

animate();
