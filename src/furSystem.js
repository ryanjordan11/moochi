import * as THREE from 'three';
import {
  SHELL_VERTEX_SHADER,
  SHELL_FRAGMENT_SHADER,
  STRAND_VERTEX_SHADER,
  STRAND_FRAGMENT_SHADER
} from './furShaders.js';
import { evaluateFollicleMask, evaluateGroomFlow } from './blobCreature.js';

export const SHELL_COUNT = 64;
export const WEBGL_SHELL_COUNT = 32;
export const WEBGL_STRAND_COUNT = 26000;
export const MAX_STRAND_COUNT = 60000;

/**
 * Builds a 20-segment high-resolution hair strand ribbon along Y in [0..1].
 * position.x in [-1, +1] stores the cross-strand ribbon coordinate for
 * smooth camera-aligned cylindrical billboarding in the vertex shader.
 */
function createHairBladeTemplateGeometry(segments = 20) {
  const positions = [];
  const indices = [];

  for (let s = 0; s <= segments; s++) {
    const h = s / segments;
    positions.push(-1.0, h, 0.0);
    positions.push(1.0, h, 0.0);
  }

  for (let s = 0; s < segments; s++) {
    const row0 = s * 2;
    const row1 = row0 + 2;
    indices.push(row0, row0 + 1, row1);
    indices.push(row0 + 1, row1 + 1, row1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Creates the Hybrid Dual-Pipeline GPU Fur System with multi-character caching:
 * - Default WebGPU / GPU Fur Mode: 64-Layer Volumetric GPU Shell Mesh + 60,000 GPU-Instanced 3D Tapered Hair Strands + GPGPU Verlet
 * - Fallback / Toggleable WebGL Mode: Lightweight analytical WebGL fur (32 shells + 26k plush strands, zero GPGPU RTT)
 * - Real-Time Character Swap: Shares compiled ShaderMaterials and caches per-character shell & strand geometries
 *   so switching characters happens in < 0.1ms with zero shader recompilation or frame stutter.
 */
export function createGPUFurSystem(
  initialGeometry,
  initialParams,
  initialCharacterId = 'mochi',
  initialMaskFn = evaluateFollicleMask,
  initialGroomFn = evaluateGroomFlow
) {
  let gpuFurEnabled =
    initialParams.gpuFurEnabled !== undefined ? Boolean(initialParams.gpuFurEnabled) : true;

  const sharedUniforms = {
    uPhysicsTex: { value: null },
    uFurLength: { value: initialParams.furLength },
    uFurDensity: { value: initialParams.furDensity },
    uClumping: { value: initialParams.clumping },
    uCurliness: { value: initialParams.curliness ?? 0.32 },
    uBaseColor: { value: new THREE.Color(initialParams.baseColor) },
    uTipColor: { value: new THREE.Color(initialParams.tipColor) },
    uRoughness: { value: initialParams.roughness },
    uSpecular: { value: initialParams.specular },
    uKeyLightDir: { value: new THREE.Vector3(0.6, 0.8, 0.7).normalize() },
    uKeyLightColor: { value: new THREE.Color('#fff7ed') },
    uKeyLightIntensity: { value: initialParams.lightIntensity },
    uRimLightDir: { value: new THREE.Vector3(-0.6, 0.4, -0.85).normalize() },
    uRimLightColor: { value: new THREE.Color('#c4b5fd') },
    uRimIntensity: { value: initialParams.rimIntensity },
    uAmbientIntensity: { value: 0.62 },
    uEnvSkyColor: { value: new THREE.Color('#f5d0fe') },
    uEnvGroundColor: { value: new THREE.Color('#1e1b4b') },
    uEnvTintStrength: { value: 0.0 },
    uTime: { value: 0.0 },
    uWindStrength: { value: initialParams.windStrength },
    uPointerLocalPos: { value: new THREE.Vector3(0, 0, 2) },
    uPointerActive: { value: 0.0 },
    uGpuFurMode: { value: gpuFurEnabled ? 1.0 : 0.0 },
    uShellCountScale: { value: gpuFurEnabled ? 1.0 : SHELL_COUNT / WEBGL_SHELL_COUNT },
    uWebGLInertia: { value: new THREE.Vector3(0, 0, 0) },
    uBoopShockwave: { value: 0.0 }
  };

  // Shared GPU resources reused across every swapped character
  const shellIndices = new Float32Array(SHELL_COUNT);
  for (let i = 0; i < SHELL_COUNT; i++) {
    shellIndices[i] = (i + 1) / SHELL_COUNT;
  }
  const sharedShellIndexAttr = new THREE.InstancedBufferAttribute(shellIndices, 1);

  const shellMaterial = new THREE.ShaderMaterial({
    vertexShader: SHELL_VERTEX_SHADER,
    fragmentShader: SHELL_FRAGMENT_SHADER,
    uniforms: sharedUniforms,
    transparent: false,
    depthWrite: true,
    side: THREE.FrontSide
  });

  const templateGeo = createHairBladeTemplateGeometry(20);
  const strandMaterial = new THREE.ShaderMaterial({
    vertexShader: STRAND_VERTEX_SHADER,
    fragmentShader: STRAND_FRAGMENT_SHADER,
    uniforms: sharedUniforms,
    transparent: false,
    depthWrite: true,
    side: THREE.DoubleSide
  });

  // Shared strand seed attribute (identical across all characters)
  const sharedStrandSeedArray = new Float32Array(MAX_STRAND_COUNT);
  for (let i = 0; i < MAX_STRAND_COUNT; i++) {
    sharedStrandSeedArray[i] = i / MAX_STRAND_COUNT;
  }
  const sharedStrandSeedAttr = new THREE.InstancedBufferAttribute(sharedStrandSeedArray, 1);

  const furGroup = new THREE.Group();
  furGroup.name = 'GPUFurSystemGroup';

  const characterFurCache = new Map();
  let activeCharacterId = initialCharacterId;
  let activeFurEntry = null;

  // Scratch vectors reused when sampling follicle surfaces
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const edge1 = new THREE.Vector3();
  const edge2 = new THREE.Vector3();
  const crossVec = new THREE.Vector3();

  function buildFurForCharacter(characterId, baseGeometry, maskFn, groomFn) {
    if (characterFurCache.has(characterId)) {
      return characterFurCache.get(characterId);
    }

    const effectiveMaskFn = maskFn || evaluateFollicleMask;
    const effectiveGroomFn = groomFn || evaluateGroomFlow;

    // 1. Volumetric Shell Geometry
    const shellGeometry = new THREE.InstancedBufferGeometry();
    shellGeometry.index = baseGeometry.index;
    shellGeometry.attributes.position = baseGeometry.attributes.position;
    shellGeometry.attributes.normal = baseGeometry.attributes.normal;
    shellGeometry.attributes.uv = baseGeometry.attributes.uv;
    shellGeometry.attributes.aFollicleMask = baseGeometry.attributes.aFollicleMask;
    shellGeometry.attributes.aGroomTangent = baseGeometry.attributes.aGroomTangent;
    shellGeometry.setAttribute('aShellIndex', sharedShellIndexAttr);
    shellGeometry.instanceCount = gpuFurEnabled ? SHELL_COUNT : WEBGL_SHELL_COUNT;

    const shellMesh = new THREE.Mesh(shellGeometry, shellMaterial);
    shellMesh.name = `GPUFurShells64_${characterId}`;
    shellMesh.frustumCulled = false;
    shellMesh.renderOrder = 1;

    // 2. Area-Weighted Triangle CDF & 60,000 3D Tapered Hair Strands
    const posAttr = baseGeometry.attributes.position;
    const normAttr = baseGeometry.attributes.normal;
    const idxAttr = baseGeometry.index;
    const triCount = idxAttr.count / 3;

    const cumulativeAreas = new Float32Array(triCount);
    let totalArea = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = idxAttr.getX(t * 3);
      const i1 = idxAttr.getX(t * 3 + 1);
      const i2 = idxAttr.getX(t * 3 + 2);
      vA.fromBufferAttribute(posAttr, i0);
      vB.fromBufferAttribute(posAttr, i1);
      vC.fromBufferAttribute(posAttr, i2);
      edge1.subVectors(vB, vA);
      edge2.subVectors(vC, vA);
      const area = crossVec.crossVectors(edge1, edge2).length() * 0.5;
      totalArea += area;
      cumulativeAreas[t] = totalArea;
    }

    // Generate 420 macro-clump tuft centroids sorted by Y for fast accurate nearest-clump lookup
    const CLUMP_COUNT = 420;
    const rawClumps = new Array(CLUMP_COUNT);
    for (let c = 0; c < CLUMP_COUNT; c++) {
      const rArea = ((c + 0.5) / CLUMP_COUNT) * totalArea;
      let lo = 0;
      let hi = triCount - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulativeAreas[mid] < rArea) lo = mid + 1;
        else hi = mid;
      }
      const i0 = idxAttr.getX(lo * 3);
      rawClumps[c] = [posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0)];
    }
    rawClumps.sort((a, b) => a[1] - b[1]);

    const clumpX = new Float32Array(CLUMP_COUNT);
    const clumpY = new Float32Array(CLUMP_COUNT);
    const clumpZ = new Float32Array(CLUMP_COUNT);
    for (let c = 0; c < CLUMP_COUNT; c++) {
      clumpX[c] = rawClumps[c][0];
      clumpY[c] = rawClumps[c][1];
      clumpZ[c] = rawClumps[c][2];
    }

    const rootPosArray = new Float32Array(MAX_STRAND_COUNT * 3);
    const rootNormalArray = new Float32Array(MAX_STRAND_COUNT * 3);
    const groomDirArray = new Float32Array(MAX_STRAND_COUNT * 3);
    const clumpOffsetArray = new Float32Array(MAX_STRAND_COUNT * 3);
    const maskValueArray = new Float32Array(MAX_STRAND_COUNT);

    let validCount = 0;
    let prngState = 133742;
    const nextRand = () => {
      prngState = (prngState * 1664525 + 1013904223) >>> 0;
      return prngState / 4294967296;
    };

    while (validCount < MAX_STRAND_COUNT) {
      const targetArea = nextRand() * totalArea;
      let lo = 0;
      let hi = triCount - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulativeAreas[mid] < targetArea) lo = mid + 1;
        else hi = mid;
      }

      const i0 = idxAttr.getX(lo * 3);
      const i1 = idxAttr.getX(lo * 3 + 1);
      const i2 = idxAttr.getX(lo * 3 + 2);

      const r1 = Math.sqrt(nextRand());
      const r2 = nextRand();
      const w0 = 1.0 - r1;
      const w1 = r1 * (1.0 - r2);
      const w2 = r1 * r2;

      const px = posAttr.getX(i0) * w0 + posAttr.getX(i1) * w1 + posAttr.getX(i2) * w2;
      const py = posAttr.getY(i0) * w0 + posAttr.getY(i1) * w1 + posAttr.getY(i2) * w2;
      const pz = posAttr.getZ(i0) * w0 + posAttr.getZ(i1) * w1 + posAttr.getZ(i2) * w2;

      const mask = effectiveMaskFn(px, py, pz);
      if (mask < 0.04) {
        continue;
      }

      let nx = normAttr.getX(i0) * w0 + normAttr.getX(i1) * w1 + normAttr.getX(i2) * w2;
      let ny = normAttr.getY(i0) * w0 + normAttr.getY(i1) * w1 + normAttr.getY(i2) * w2;
      let nz = normAttr.getZ(i0) * w0 + normAttr.getZ(i1) * w1 + normAttr.getZ(i2) * w2;
      const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1.0;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const [gx, gy, gz] = effectiveGroomFn(px, py, pz, nx, ny, nz);

      // Binary search sorted Y clumps, then search local Y window
      let cLo = 0;
      let cHi = CLUMP_COUNT - 1;
      while (cLo < cHi) {
        const mid = (cLo + cHi) >> 1;
        if (clumpY[mid] < py) cLo = mid + 1;
        else cHi = mid;
      }
      const searchStart = Math.max(0, cLo - 28);
      const searchEnd = Math.min(CLUMP_COUNT, cLo + 28);

      let nearestIdx = searchStart;
      let minDistSq = Infinity;
      for (let c = searchStart; c < searchEnd; c++) {
        const dx = clumpX[c] - px;
        const dy = clumpY[c] - py;
        const dz = clumpZ[c] - pz;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < minDistSq) {
          minDistSq = dSq;
          nearestIdx = c;
        }
      }

      let cx = clumpX[nearestIdx] - px;
      let cy = clumpY[nearestIdx] - py;
      let cz = clumpZ[nearestIdx] - pz;
      const dotCN = cx * nx + cy * ny + cz * nz;
      cx -= dotCN * nx;
      cy -= dotCN * ny;
      cz -= dotCN * nz;

      const idx3 = validCount * 3;
      rootPosArray[idx3] = px;
      rootPosArray[idx3 + 1] = py;
      rootPosArray[idx3 + 2] = pz;

      rootNormalArray[idx3] = nx;
      rootNormalArray[idx3 + 1] = ny;
      rootNormalArray[idx3 + 2] = nz;

      groomDirArray[idx3] = gx;
      groomDirArray[idx3 + 1] = gy;
      groomDirArray[idx3 + 2] = gz;

      clumpOffsetArray[idx3] = cx;
      clumpOffsetArray[idx3 + 1] = cy;
      clumpOffsetArray[idx3 + 2] = cz;

      maskValueArray[validCount] = mask;
      validCount++;
    }

    const strandGeometry = new THREE.InstancedBufferGeometry();
    strandGeometry.index = templateGeo.index;
    strandGeometry.attributes.position = templateGeo.attributes.position;
    strandGeometry.setAttribute('aRootPos', new THREE.InstancedBufferAttribute(rootPosArray, 3));
    strandGeometry.setAttribute('aRootNormal', new THREE.InstancedBufferAttribute(rootNormalArray, 3));
    strandGeometry.setAttribute('aGroomDir', new THREE.InstancedBufferAttribute(groomDirArray, 3));
    strandGeometry.setAttribute('aClumpOffset', new THREE.InstancedBufferAttribute(clumpOffsetArray, 3));
    strandGeometry.setAttribute('aStrandSeed', sharedStrandSeedAttr);
    strandGeometry.setAttribute('aMaskValue', new THREE.InstancedBufferAttribute(maskValueArray, 1));

    const activeMaxStrands = gpuFurEnabled ? MAX_STRAND_COUNT : WEBGL_STRAND_COUNT;
    strandGeometry.instanceCount = Math.floor(activeMaxStrands * sharedUniforms.uFurDensity.value);

    const strandMesh = new THREE.Mesh(strandGeometry, strandMaterial);
    strandMesh.name = `GPUFurStrands60k_${characterId}`;
    strandMesh.frustumCulled = false;
    strandMesh.renderOrder = 2;

    const charGroup = new THREE.Group();
    charGroup.name = `FurRig_${characterId}`;
    charGroup.visible = false;
    charGroup.add(shellMesh);
    charGroup.add(strandMesh);
    furGroup.add(charGroup);

    const entry = {
      id: characterId,
      group: charGroup,
      shellMesh,
      strandMesh,
      shellGeometry,
      strandGeometry
    };
    characterFurCache.set(characterId, entry);
    return entry;
  }

  function setCharacter(characterId, baseGeometry, maskFn, groomFn) {
    const nextEntry = buildFurForCharacter(characterId, baseGeometry, maskFn, groomFn);
    if (activeFurEntry && activeFurEntry !== nextEntry) {
      activeFurEntry.group.visible = false;
    }
    nextEntry.group.visible = true;
    activeFurEntry = nextEntry;
    activeCharacterId = characterId;
    return nextEntry;
  }

  function preloadCharacter(characterId, baseGeometry, maskFn, groomFn) {
    return buildFurForCharacter(characterId, baseGeometry, maskFn, groomFn);
  }

  // Build initial character immediately
  setCharacter(initialCharacterId, initialGeometry, initialMaskFn, initialGroomFn);

  function updateDensity(density) {
    const clamped = Math.max(0.1, Math.min(1.0, density));
    sharedUniforms.uFurDensity.value = clamped;
    const cap = gpuFurEnabled ? MAX_STRAND_COUNT : WEBGL_STRAND_COUNT;
    const count = Math.floor(cap * clamped);
    characterFurCache.forEach((entry) => {
      entry.strandGeometry.instanceCount = count;
    });
  }

  function setGPUFurEnabled(enabled) {
    gpuFurEnabled = Boolean(enabled);
    sharedUniforms.uGpuFurMode.value = gpuFurEnabled ? 1.0 : 0.0;
    sharedUniforms.uShellCountScale.value = gpuFurEnabled ? 1.0 : SHELL_COUNT / WEBGL_SHELL_COUNT;
    const shellCount = gpuFurEnabled ? SHELL_COUNT : WEBGL_SHELL_COUNT;
    const cap = gpuFurEnabled ? MAX_STRAND_COUNT : WEBGL_STRAND_COUNT;
    const strandCount = Math.floor(cap * sharedUniforms.uFurDensity.value);
    characterFurCache.forEach((entry) => {
      entry.shellGeometry.instanceCount = shellCount;
      entry.strandGeometry.instanceCount = strandCount;
    });
  }

  return {
    furGroup,
    get shellMesh() {
      return activeFurEntry.shellMesh;
    },
    get strandMesh() {
      return activeFurEntry.strandMesh;
    },
    sharedUniforms,
    updateDensity,
    setGPUFurEnabled,
    isGPUFurEnabled: () => gpuFurEnabled,
    setCharacter,
    preloadCharacter,
    hasCharacter: (id) => characterFurCache.has(id),
    getCharacterId: () => activeCharacterId
  };
}
