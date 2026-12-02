import * as THREE from 'three';

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0.0, Math.min(1.0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3.0 - 2.0 * t);
}

function normalize3(x, y, z) {
  const l = Math.sqrt(x * x + y * y + z * z) || 1.0;
  return [x / l, y / l, z / l];
}

// Helper to project a direction (u, v, w) through a character's sculpt function
// so facial features & horns sit flush on the exact sculpted skin surface.
function sampleSurfaceAlongDir(sculptFn, dirX, dirY, dirZ) {
  const [u, v, w] = normalize3(dirX, dirY, dirZ);
  return sculptFn(u, v, w);
}

// ============================================================================
// 1. MOCHI-PUFF (Classic Plush Blob Sprite)
// ============================================================================

function sculptMochiPosition(u, v, w) {
  let x = u;
  let y = v;
  let z = w;

  const bellyWidth = 1.0 + 0.22 * Math.exp(-Math.pow((y + 0.24) / 0.55, 2.0));
  const cheekPuff = 1.0 + 0.14 * Math.exp(-Math.pow((y + 0.05) / 0.38, 2.0)) * Math.max(0, z);
  x *= bellyWidth * cheekPuff;
  z *= 0.94 + 0.12 * Math.exp(-Math.pow((y + 0.22) / 0.6, 2.0));
  y *= 0.96;

  if (y < -0.55) {
    const t = (-0.55 - y) / 0.45;
    y = -0.55 - Math.tanh(t * 1.15) * 0.32;
  }

  const leftEarDir = normalize3(-0.46, 0.86, 0.06);
  const rightEarDir = normalize3(0.46, 0.86, 0.06);
  const dotLEar = Math.max(0.0, u * leftEarDir[0] + v * leftEarDir[1] + w * leftEarDir[2]);
  const dotREar = Math.max(0.0, u * rightEarDir[0] + v * rightEarDir[1] + w * rightEarDir[2]);
  const earProfile = Math.pow(Math.max(dotLEar, dotREar), 14.0) * 0.44;
  x += u * earProfile * 0.75;
  y += v * earProfile * 1.15;
  z += w * earProfile * 0.55;

  const leftArmDir = normalize3(-0.94, -0.08, 0.28);
  const rightArmDir = normalize3(0.94, -0.08, 0.28);
  const dotLArm = Math.max(0.0, u * leftArmDir[0] + v * leftArmDir[1] + w * leftArmDir[2]);
  const dotRArm = Math.max(0.0, u * rightArmDir[0] + v * rightArmDir[1] + w * rightArmDir[2]);
  const armProfile = Math.pow(Math.max(dotLArm, dotRArm), 18.0) * 0.24;
  x += u * armProfile * 1.1;
  y += v * armProfile * 0.6;
  z += w * armProfile * 0.9;

  const lx = x + 0.33;
  const rx = x - 0.33;
  const ey = y - 0.17;
  const ez = z - 0.86;
  const dEye = Math.min(
    Math.sqrt(lx * lx + ey * ey + ez * ez),
    Math.sqrt(rx * rx + ey * ey + ez * ez)
  );
  if (dEye < 0.32) {
    const indent = (1.0 - smoothstep(0.0, 0.32, dEye)) * 0.065;
    z -= indent;
  }

  return [x, y, z];
}

function evaluateMochiFollicleMask(x, y, z) {
  const lx = x + 0.31;
  const rx = x - 0.31;
  const ey = y - 0.16;
  const ez = z - 0.88;

  const distLeftEye = Math.sqrt(lx * lx + ey * ey * 1.1 + ez * ez);
  const distRightEye = Math.sqrt(rx * rx + ey * ey * 1.1 + ez * ez);
  const minEyeDist = Math.min(distLeftEye, distRightEye);

  if (minEyeDist < 0.145) {
    return 0.0;
  }
  const eyeMask = 0.28 + 0.72 * smoothstep(0.145, 0.25, minEyeDist);

  const mx = x / 1.25;
  const my = (y - 0.04) * 1.4;
  const mz = z - 0.96;
  const distMouth = Math.sqrt(mx * mx + my * my + mz * mz);
  const mouthMask = 0.22 + 0.78 * smoothstep(0.065, 0.16, distMouth);

  const bottomMask = smoothstep(-1.05, -0.72, y);

  const cheekDist = Math.min(
    Math.hypot(x + 0.56, y - 0.02, z - 0.68),
    Math.hypot(x - 0.56, y - 0.02, z - 0.68)
  );
  const cheekFluff = 1.0 + 0.22 * (1.0 - smoothstep(0.0, 0.42, cheekDist));

  return Math.max(0.0, Math.min(1.25, eyeMask * mouthMask * bottomMask * cheekFluff));
}

function evaluateMochiGroomFlow(x, y, z, nx, ny, nz) {
  let fx = x * 0.25;
  let fy = -0.85;
  let fz = (z - 0.15) * 0.25;

  const eyeCenters = [
    [-0.33, 0.17, 0.86],
    [0.33, 0.17, 0.86]
  ];
  for (let i = 0; i < 2; i++) {
    const [ex, ey, ez] = eyeCenters[i];
    const dx = x - ex;
    const dy = y - ey;
    const dz = z - ez;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-5;
    if (d < 0.48) {
      const influence = (1.0 - d / 0.48) * 0.85;
      fx += (dx / d) * influence;
      fy += (dy / d) * influence * 0.6;
      fz += (dz / d) * influence * 0.3;
    }
  }

  const dotFN = fx * nx + fy * ny + fz * nz;
  let tx = fx - dotFN * nx;
  let ty = fy - dotFN * ny;
  let tz = fz - dotFN * nz;
  const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (len > 1e-5) {
    tx /= len;
    ty /= len;
    tz /= len;
  } else {
    tx = 1.0;
    ty = 0.0;
    tz = 0.0;
  }
  return [tx, ty, tz];
}

// ============================================================================
// 2. KITSUNE FOX (Tall Pointed Ears, Sleek Snout, Fluffy Ruff & Bushy Tail)
// ============================================================================

function sculptKitsunePosition(u, v, w) {
  let x = u;
  let y = v;
  let z = w;

  // Sleek fox torso with puffy cheek ruffs & chest mane
  const cheekRuff = 1.0 + 0.20 * Math.exp(-Math.pow((y - 0.08) / 0.28, 2.0)) * (1.0 - Math.abs(w) * 0.35);
  const torsoProfile = 0.86 + 0.16 * Math.exp(-Math.pow((y + 0.26) / 0.46, 2.0));
  x *= torsoProfile * cheekRuff;
  z *= 0.88 + 0.10 * Math.exp(-Math.pow((y + 0.20) / 0.50, 2.0));
  y *= 0.98;

  // Cozy grounded base
  if (y < -0.56) {
    const t = (-0.56 - y) / 0.44;
    y = -0.56 - Math.tanh(t * 1.15) * 0.30;
  }

  // Sleek tapered fox muzzle projecting forward
  const snoutDir = normalize3(0.0, -0.02, 1.0);
  const dotSnout = Math.max(0.0, u * snoutDir[0] + v * snoutDir[1] + w * snoutDir[2]);
  const snoutProfile = Math.pow(dotSnout, 11.0) * 0.42;
  x *= 1.0 - Math.pow(dotSnout, 10.0) * 0.18;
  y -= snoutProfile * 0.12;
  z += snoutProfile;

  // Tall pointed triangular fox ears
  const leftEarDir = normalize3(-0.48, 0.86, 0.04);
  const rightEarDir = normalize3(0.48, 0.86, 0.04);
  const dotLEar = Math.max(0.0, u * leftEarDir[0] + v * leftEarDir[1] + w * leftEarDir[2]);
  const dotREar = Math.max(0.0, u * rightEarDir[0] + v * rightEarDir[1] + w * rightEarDir[2]);
  const earProfile = Math.pow(Math.max(dotLEar, dotREar), 12.5) * 0.78;
  x += u * earProfile * 0.74;
  y += v * earProfile * 1.32;
  z += w * earProfile * 0.40;

  // Front paw nubs
  const leftPawDir = normalize3(-0.66, -0.56, 0.50);
  const rightPawDir = normalize3(0.66, -0.56, 0.50);
  const dotLPaw = Math.max(0.0, u * leftPawDir[0] + v * leftPawDir[1] + w * leftPawDir[2]);
  const dotRPaw = Math.max(0.0, u * rightPawDir[0] + v * rightPawDir[1] + w * rightPawDir[2]);
  const pawProfile = Math.pow(Math.max(dotLPaw, dotRPaw), 18.0) * 0.19;
  x += u * pawProfile * 0.9;
  y += v * pawProfile * 0.5;
  z += w * pawProfile * 1.1;

  // Big sweeping upward-curling bushy fox tail on the back-right
  const tailDir = normalize3(0.42, -0.24, -0.87);
  const dotTail = Math.max(0.0, u * tailDir[0] + v * tailDir[1] + w * tailDir[2]);
  const tailProfile = Math.pow(dotTail, 5.8);
  x += tailProfile * 0.62;
  y += tailProfile * (0.26 + 0.34 * tailProfile);
  z -= tailProfile * 0.92;

  // Subtle eye socket recess behind the muzzle bridge
  const lx = x + 0.29;
  const rx = x - 0.29;
  const ey = y - 0.21;
  const ez = z - 0.85;
  const dEye = Math.min(
    Math.sqrt(lx * lx + ey * ey + ez * ez),
    Math.sqrt(rx * rx + ey * ey + ez * ez)
  );
  if (dEye < 0.28) {
    z -= (1.0 - smoothstep(0.0, 0.28, dEye)) * 0.055;
  }

  return [x, y, z];
}

function evaluateKitsuneFollicleMask(x, y, z) {
  // Eye sockets
  const lx = x + 0.29;
  const rx = x - 0.29;
  const ey = y - 0.21;
  const ez = z - 0.88;
  const minEyeDist = Math.min(
    Math.sqrt(lx * lx + ey * ey * 1.15 + ez * ez),
    Math.sqrt(rx * rx + ey * ey * 1.15 + ez * ez)
  );
  if (minEyeDist < 0.13) return 0.0;
  const eyeMask = 0.26 + 0.74 * smoothstep(0.13, 0.23, minEyeDist);

  // Sleek muzzle tip & wet nose
  const distSnoutTip = Math.hypot(x * 1.1, (y - 0.01) * 1.2, z - 1.24);
  const snoutMask = 0.16 + 0.84 * smoothstep(0.07, 0.24, distSnoutTip);

  // Inner ear short velvety trim on front of ears
  const earInnerDist = Math.min(
    Math.hypot(x + 0.56, y - 1.15, z - 0.18),
    Math.hypot(x - 0.56, y - 1.15, z - 0.18)
  );
  const earInnerMask = 0.30 + 0.70 * smoothstep(0.06, 0.22, earInnerDist);

  // Bottom contact taper
  const bottomMask = smoothstep(-1.05, -0.72, y);

  // Extra fluffy cheek ruffs, chest mane & bushy tail
  const cheekDist = Math.min(
    Math.hypot(x + 0.62, y - 0.05, z - 0.52),
    Math.hypot(x - 0.62, y - 0.05, z - 0.52)
  );
  const chestDist = Math.hypot(x, y + 0.24, z - 0.82);
  const tailDist = Math.hypot(x - 0.65, y - 0.10, z + 1.20);
  const fluffBoost =
    1.0 +
    0.20 * (1.0 - smoothstep(0.0, 0.42, cheekDist)) +
    0.22 * (1.0 - smoothstep(0.0, 0.45, chestDist)) +
    0.24 * (1.0 - smoothstep(0.0, 0.75, tailDist));

  return Math.max(0.0, Math.min(1.26, eyeMask * snoutMask * earInnerMask * bottomMask * fluffBoost));
}

function evaluateKitsuneGroomFlow(x, y, z, nx, ny, nz) {
  let fx = x * 0.28;
  let fy = -0.82;
  let fz = (z - 0.25) * 0.22;

  // Snout fur sweeps backward along bridge & down cheeks
  if (z > 0.78) {
    fx += x * 0.45;
    fy -= 0.35;
    fz -= 0.55;
  }

  // Tail fur sweeps backward & upward toward tail tip
  if (z < -0.55 && x > 0.05) {
    fx += 0.45;
    fy += 0.38;
    fz -= 0.72;
  }

  // Sweep around eyes
  for (const ex of [-0.29, 0.29]) {
    const dx = x - ex;
    const dy = y - 0.21;
    const dz = z - 0.88;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-5;
    if (d < 0.42) {
      const inf = (1.0 - d / 0.42) * 0.8;
      fx += (dx / d) * inf;
      fy += (dy / d) * inf * 0.6;
    }
  }

  const dotFN = fx * nx + fy * ny + fz * nz;
  let tx = fx - dotFN * nx;
  let ty = fy - dotFN * ny;
  let tz = fz - dotFN * nz;
  const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (len > 1e-5) {
    return [tx / len, ty / len, tz / len];
  }
  return [1.0, 0.0, 0.0];
}

// ============================================================================
// 3. LOP BUNNY (Long Drooping Lop Ears, Puffy Cheeks & Fluffy Cottontail)
// ============================================================================

function sculptBunnyPosition(u, v, w) {
  let x = u;
  let y = v;
  let z = w;

  // Plump rounded bunny body & extra chubby lower cheeks
  const bellyWidth = 1.02 + 0.24 * Math.exp(-Math.pow((y + 0.28) / 0.52, 2.0));
  const cheekPuff = 1.0 + 0.18 * Math.exp(-Math.pow((y - 0.01) / 0.34, 2.0)) * Math.max(0, z);
  x *= bellyWidth * cheekPuff;
  z *= 0.94 + 0.12 * Math.exp(-Math.pow((y + 0.24) / 0.56, 2.0));
  y *= 0.94;

  if (y < -0.56) {
    const t = (-0.56 - y) / 0.44;
    y = -0.56 - Math.tanh(t * 1.15) * 0.31;
  }

  // Long floppy drooping lop ears framing the cheeks
  const leftEarDir = normalize3(-0.74, 0.64, 0.10);
  const rightEarDir = normalize3(0.74, 0.64, 0.10);
  const dotLEar = Math.max(0.0, u * leftEarDir[0] + v * leftEarDir[1] + w * leftEarDir[2]);
  const dotREar = Math.max(0.0, u * rightEarDir[0] + v * rightEarDir[1] + w * rightEarDir[2]);
  const sideSign = dotLEar >= dotREar ? -1.0 : 1.0;
  const earLobe = Math.pow(Math.max(dotLEar, dotREar), 7.8);

  // Arch slightly up at the root, then drape smoothly outward & downward past the cheeks
  x += sideSign * earLobe * 0.56;
  y += earLobe * (0.12 - 1.04 * earLobe);
  z += earLobe * 0.22;

  // Cute round front paws
  const leftPawDir = normalize3(-0.52, -0.58, 0.62);
  const rightPawDir = normalize3(0.52, -0.58, 0.62);
  const dotLPaw = Math.max(0.0, u * leftPawDir[0] + v * leftPawDir[1] + w * leftPawDir[2]);
  const dotRPaw = Math.max(0.0, u * rightPawDir[0] + v * rightPawDir[1] + w * rightPawDir[2]);
  const pawProfile = Math.pow(Math.max(dotLPaw, dotRPaw), 20.0) * 0.18;
  x += u * pawProfile * 0.95;
  y += v * pawProfile * 0.5;
  z += w * pawProfile * 1.1;

  // Puffy round cottontail at lower back
  const tailDir = normalize3(0.0, -0.36, -0.93);
  const dotTail = Math.max(0.0, u * tailDir[0] + v * tailDir[1] + w * tailDir[2]);
  const tailProfile = Math.pow(dotTail, 12.0) * 0.36;
  x += u * tailProfile * 0.9;
  y += v * tailProfile * 0.8;
  z += w * tailProfile * 1.22;

  // Subtle eye socket indentation
  const lx = x + 0.31;
  const rx = x - 0.31;
  const ey = y - 0.17;
  const ez = z - 0.87;
  const dEye = Math.min(
    Math.sqrt(lx * lx + ey * ey + ez * ez),
    Math.sqrt(rx * rx + ey * ey + ez * ez)
  );
  if (dEye < 0.30) {
    z -= (1.0 - smoothstep(0.0, 0.30, dEye)) * 0.06;
  }

  return [x, y, z];
}

function evaluateBunnyFollicleMask(x, y, z) {
  const lx = x + 0.31;
  const rx = x - 0.31;
  const ey = y - 0.16;
  const ez = z - 0.88;
  const minEyeDist = Math.min(
    Math.sqrt(lx * lx + ey * ey * 1.1 + ez * ez),
    Math.sqrt(rx * rx + ey * ey * 1.1 + ez * ez)
  );
  if (minEyeDist < 0.145) return 0.0;
  const eyeMask = 0.28 + 0.72 * smoothstep(0.145, 0.24, minEyeDist);

  const distMouth = Math.hypot(x / 1.2, (y - 0.04) * 1.35, z - 0.97);
  const mouthMask = 0.22 + 0.78 * smoothstep(0.065, 0.16, distMouth);

  const bottomMask = smoothstep(-1.05, -0.72, y);

  // Extra fluffy cottontail & lop ear tips
  const tailDist = Math.hypot(x, y + 0.44, z + 1.18);
  const earTipDist = Math.min(
    Math.hypot(x + 1.24, y + 0.22, z - 0.28),
    Math.hypot(x - 1.24, y + 0.22, z - 0.28)
  );
  const fluffBoost =
    1.0 +
    0.25 * (1.0 - smoothstep(0.0, 0.45, tailDist)) +
    0.18 * (1.0 - smoothstep(0.0, 0.45, earTipDist));

  return Math.max(0.0, Math.min(1.25, eyeMask * mouthMask * bottomMask * fluffBoost));
}

function evaluateBunnyGroomFlow(x, y, z, nx, ny, nz) {
  let fx = x * 0.22;
  let fy = -0.88;
  let fz = (z - 0.12) * 0.22;

  // Sweep downward & outward along the drooping lop ears
  if (Math.abs(x) > 0.72) {
    fx += Math.sign(x) * 0.25;
    fy -= 0.95;
  }

  for (const ex of [-0.31, 0.31]) {
    const dx = x - ex;
    const dy = y - 0.16;
    const dz = z - 0.88;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-5;
    if (d < 0.44) {
      const inf = (1.0 - d / 0.44) * 0.85;
      fx += (dx / d) * inf;
      fy += (dy / d) * inf * 0.6;
    }
  }

  const dotFN = fx * nx + fy * ny + fz * nz;
  let tx = fx - dotFN * nx;
  let ty = fy - dotFN * ny;
  let tz = fz - dotFN * nz;
  const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (len > 1e-5) {
    return [tx / len, ty / len, tz / len];
  }
  return [1.0, 0.0, 0.0];
}

// ============================================================================
// 4. FROST YETI (Broad Shaggy Shoulders, Heavy Brow & Glossy Curved Horns)
// ============================================================================

function sculptYetiPosition(u, v, w) {
  let x = u;
  let y = v;
  let z = w;

  // Broad, sturdy huggable shoulders & wide round belly
  const shoulderBroad = 1.08 + 0.18 * Math.exp(-Math.pow((y - 0.08) / 0.48, 2.0));
  const bellyWidth = 1.0 + 0.14 * Math.exp(-Math.pow((y + 0.28) / 0.50, 2.0));
  x *= shoulderBroad * bellyWidth;
  z *= 0.96 + 0.11 * Math.exp(-Math.pow((y + 0.12) / 0.54, 2.0));
  y *= 1.03;

  if (y < -0.57) {
    const t = (-0.57 - y) / 0.43;
    y = -0.57 - Math.tanh(t * 1.15) * 0.31;
  }

  // Shaggy brow ridge above the eyes
  const browMask =
    Math.exp(-Math.pow((y - 0.34) / 0.15, 2.0)) *
    Math.exp(-Math.pow(x / 0.58, 2.0)) *
    Math.max(0.0, w);
  z += browMask * 0.13;
  y += browMask * 0.04;

  // Chunky wide yeti arms
  const leftArmDir = normalize3(-0.94, -0.12, 0.24);
  const rightArmDir = normalize3(0.94, -0.12, 0.24);
  const dotLArm = Math.max(0.0, u * leftArmDir[0] + v * leftArmDir[1] + w * leftArmDir[2]);
  const dotRArm = Math.max(0.0, u * rightArmDir[0] + v * rightArmDir[1] + w * rightArmDir[2]);
  const armProfile = Math.pow(Math.max(dotLArm, dotRArm), 11.0) * 0.30;
  x += u * armProfile * 1.12;
  y += v * armProfile * 0.55;
  z += w * armProfile * 0.88;

  // Deep cozy eye socket recess under the shaggy brow
  const lx = x + 0.33;
  const rx = x - 0.33;
  const ey = y - 0.13;
  const ez = z - 0.87;
  const dEye = Math.min(
    Math.sqrt(lx * lx + ey * ey + ez * ez),
    Math.sqrt(rx * rx + ey * ey + ez * ez)
  );
  if (dEye < 0.32) {
    z -= (1.0 - smoothstep(0.0, 0.32, dEye)) * 0.07;
  }

  return [x, y, z];
}

function evaluateYetiFollicleMask(x, y, z) {
  // Eye sockets
  const lx = x + 0.32;
  const rx = x - 0.32;
  const ey = y - 0.13;
  const ez = z - 0.90;
  const minEyeDist = Math.min(
    Math.sqrt(lx * lx + ey * ey * 1.15 + ez * ez),
    Math.sqrt(rx * rx + ey * ey * 1.15 + ez * ez)
  );
  if (minEyeDist < 0.14) return 0.0;
  const eyeMask = 0.26 + 0.74 * smoothstep(0.14, 0.24, minEyeDist);

  // Horn socket cutouts at crown temples so horns emerge cleanly from fur
  const hornDist = Math.min(
    Math.hypot(x + 0.54, y - 0.72, z - 0.14),
    Math.hypot(x - 0.54, y - 0.72, z - 0.14)
  );
  if (hornDist < 0.14) return 0.0;
  const hornMask = 0.32 + 0.68 * smoothstep(0.14, 0.25, hornDist);

  // Wide friendly grin mouth mask
  const distMouth = Math.hypot(x / 1.45, (y - 0.01) * 1.45, z - 0.98);
  const mouthMask = 0.20 + 0.80 * smoothstep(0.08, 0.20, distMouth);

  const bottomMask = smoothstep(-1.05, -0.72, y);

  // Extra shaggy brow & shoulder fluff
  const browFluff = 1.0 + 0.24 * Math.exp(-Math.pow((y - 0.36) / 0.22, 2.0)) * Math.max(0, z);
  const shoulderDist = Math.min(
    Math.hypot(x + 1.05, y + 0.05, z - 0.1),
    Math.hypot(x - 1.05, y + 0.05, z - 0.1)
  );
  const shoulderFluff = 1.0 + 0.18 * (1.0 - smoothstep(0.0, 0.45, shoulderDist));

  return Math.max(0.0, Math.min(1.26, eyeMask * hornMask * mouthMask * bottomMask * browFluff * shoulderFluff));
}

function evaluateYetiGroomFlow(x, y, z, nx, ny, nz) {
  let fx = x * 0.24;
  let fy = -0.88;
  let fz = (z - 0.10) * 0.22;

  for (const ex of [-0.32, 0.32]) {
    const dx = x - ex;
    const dy = y - 0.13;
    const dz = z - 0.90;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-5;
    if (d < 0.45) {
      const inf = (1.0 - d / 0.45) * 0.85;
      fx += (dx / d) * inf;
      fy += (dy / d) * inf * 0.6;
    }
  }

  const dotFN = fx * nx + fy * ny + fz * nz;
  let tx = fx - dotFN * nx;
  let ty = fy - dotFN * ny;
  let tz = fz - dotFN * nz;
  const len = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (len > 1e-5) {
    return [tx / len, ty / len, tz / len];
  }
  return [1.0, 0.0, 0.0];
}

// ============================================================================
// CHARACTER ROSTER METADATA & PRESETS
// ============================================================================

export const CHARACTER_PRESETS = [
  {
    id: 'mochi',
    index: 0,
    name: 'Mochi-Puff',
    subtitle: 'Plush Sprite',
    sculpt: sculptMochiPosition,
    follicleMask: evaluateMochiFollicleMask,
    groomFlow: evaluateMochiGroomFlow,
    coatPreset: {
      baseColor: '#5e2bff',
      tipColor: '#ff9ec7',
      furLength: 0.31,
      furDensity: 0.75,
      roughness: 0.77,
      specular: 0.24,
      clumping: 0.35,
      curliness: 0.23
    }
  },
  {
    id: 'kitsune',
    index: 1,
    name: 'Kitsune',
    subtitle: 'Spirit Fox',
    sculpt: sculptKitsunePosition,
    follicleMask: evaluateKitsuneFollicleMask,
    groomFlow: evaluateKitsuneGroomFlow,
    coatPreset: {
      baseColor: '#8c2210',
      tipColor: '#fbbf64',
      furLength: 0.36,
      furDensity: 0.86,
      roughness: 0.68,
      specular: 0.38,
      clumping: 0.56,
      curliness: 0.26
    }
  },
  {
    id: 'bunny',
    index: 2,
    name: 'Lop Bunny',
    subtitle: 'Floppy Ears',
    sculpt: sculptBunnyPosition,
    follicleMask: evaluateBunnyFollicleMask,
    groomFlow: evaluateBunnyGroomFlow,
    coatPreset: {
      baseColor: '#7c4e32',
      tipColor: '#fef3c7',
      furLength: 0.34,
      furDensity: 0.88,
      roughness: 0.80,
      specular: 0.22,
      clumping: 0.48,
      curliness: 0.44
    }
  },
  {
    id: 'yeti',
    index: 3,
    name: 'Frost Yeti',
    subtitle: 'Horned Puff',
    sculpt: sculptYetiPosition,
    follicleMask: evaluateYetiFollicleMask,
    groomFlow: evaluateYetiGroomFlow,
    coatPreset: {
      baseColor: '#1e3a8a',
      tipColor: '#bae6fd',
      furLength: 0.42,
      furDensity: 0.90,
      roughness: 0.74,
      specular: 0.30,
      clumping: 0.64,
      curliness: 0.62
    }
  }
];

const ALLOWED_CHARACTER_IDS = new Set(CHARACTER_PRESETS.map((c) => c.id));

export function getCharacterPreset(characterId) {
  return CHARACTER_PRESETS.find((c) => c.id === characterId) || CHARACTER_PRESETS[0];
}

export function sanitizeCharacterId(val, fallback = 'mochi') {
  if (typeof val === 'string' && ALLOWED_CHARACTER_IDS.has(val)) {
    return val;
  }
  return fallback;
}

/**
 * Builds the continuous organic geometry for a given character archetype with baked:
 * - `aFollicleMask`: float [0..1.26] controlling fur length & density mask
 * - `aGroomTangent`: vec3 biological fur flow direction
 */
export function createCharacterGeometry(characterId = 'mochi', widthSegments = 96, heightSegments = 72) {
  const preset = getCharacterPreset(characterId);
  const geom = new THREE.SphereGeometry(1.0, widthSegments, heightSegments);
  const posAttr = geom.attributes.position;
  const count = posAttr.count;

  for (let i = 0; i < count; i++) {
    const u = posAttr.getX(i);
    const v = posAttr.getY(i);
    const w = posAttr.getZ(i);
    const [sx, sy, sz] = preset.sculpt(u, v, w);
    posAttr.setXYZ(i, sx, sy, sz);
  }

  geom.computeVertexNormals();

  const normAttr = geom.attributes.normal;
  const follicleMaskArray = new Float32Array(count);
  const groomTangentArray = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);

    follicleMaskArray[i] = preset.follicleMask(x, y, z);
    const [tx, ty, tz] = preset.groomFlow(x, y, z, nx, ny, nz);
    groomTangentArray[i * 3] = tx;
    groomTangentArray[i * 3 + 1] = ty;
    groomTangentArray[i * 3 + 2] = tz;
  }

  geom.setAttribute('aFollicleMask', new THREE.BufferAttribute(follicleMaskArray, 1));
  geom.setAttribute('aGroomTangent', new THREE.BufferAttribute(groomTangentArray, 3));

  return geom;
}

/**
 * Builds the character-specific facial rig (eyes, irises, catchlights, blush, nose, mouth,
 * plus unique accessories like Yeti horns or Kitsune snout/fangs) flush against the sculpted body.
 */
export function buildCharacterFaceRig(characterId = 'mochi') {
  const preset = getCharacterPreset(characterId);
  const faceGroup = new THREE.Group();
  faceGroup.name = `FacialFeatures_${preset.id}`;

  const eyes = [];

  const eyeMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#120d1a'),
    roughness: 0.04,
    metalness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    reflectivity: 1.0
  });

  const irisColorMap = {
    mochi: '#3d285c',
    kitsune: '#d97706',
    bunny: '#4f46e5',
    yeti: '#0284c7'
  };

  const irisMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color(irisColorMap[preset.id] || '#3d285c')
  });

  const highlightMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffffff')
  });

  const warmHighlightMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffe4f2')
  });

  const eyeSides = [-1, 1];

  // Eye placement tailored per character silhouette
  const eyeSpec = {
    mochi: { x: 0.31, y: 0.16, z: 0.94, rotY: 0.22, rotX: -0.06, rotZ: 0.0, sx: 0.96, sy: 1.08, sz: 0.68, r: 0.17 },
    kitsune: { x: 0.29, y: 0.21, z: 0.91, rotY: 0.28, rotX: -0.08, rotZ: -0.14, sx: 1.08, sy: 0.88, sz: 0.65, r: 0.155 },
    bunny: { x: 0.31, y: 0.16, z: 0.94, rotY: 0.22, rotX: -0.05, rotZ: 0.0, sx: 0.95, sy: 1.12, sz: 0.68, r: 0.17 },
    yeti: { x: 0.32, y: 0.13, z: 0.95, rotY: 0.20, rotX: -0.04, rotZ: 0.0, sx: 0.98, sy: 1.02, sz: 0.68, r: 0.165 }
  }[preset.id];

  for (const side of eyeSides) {
    const eyePivot = new THREE.Group();
    eyePivot.position.set(side * eyeSpec.x, eyeSpec.y, eyeSpec.z);
    eyePivot.rotation.y = side * eyeSpec.rotY;
    eyePivot.rotation.x = eyeSpec.rotX;
    eyePivot.rotation.z = side * eyeSpec.rotZ;

    const eyeballGeo = new THREE.SphereGeometry(eyeSpec.r, 32, 24);
    eyeballGeo.scale(eyeSpec.sx, eyeSpec.sy, eyeSpec.sz);
    const eyeball = new THREE.Mesh(eyeballGeo, eyeMaterial);
    eyePivot.add(eyeball);

    const irisGeo = new THREE.SphereGeometry(eyeSpec.r * 0.70, 24, 16);
    irisGeo.scale(eyeSpec.sx * 0.94, eyeSpec.sy * 0.90, 0.38);
    const iris = new THREE.Mesh(irisGeo, irisMaterial);
    iris.position.set(0, -0.018, eyeSpec.r * 0.50);
    eyePivot.add(iris);

    const catchlightMainGeo = new THREE.SphereGeometry(eyeSpec.r * 0.26, 16, 12);
    catchlightMainGeo.scale(1.0, 1.18, 0.32);
    const catchlightMain = new THREE.Mesh(catchlightMainGeo, highlightMat);
    catchlightMain.position.set(-side * 0.040, 0.048, eyeSpec.r * 0.65);
    eyePivot.add(catchlightMain);

    const catchlightSubGeo = new THREE.SphereGeometry(eyeSpec.r * 0.135, 14, 10);
    catchlightSubGeo.scale(1.0, 1.0, 0.32);
    const catchlightSub = new THREE.Mesh(catchlightSubGeo, warmHighlightMat);
    catchlightSub.position.set(side * 0.046, -0.048, eyeSpec.r * 0.64);
    eyePivot.add(catchlightSub);

    faceGroup.add(eyePivot);
    eyes.push({
      pivot: eyePivot,
      basePos: eyePivot.position.clone(),
      catchlightMain,
      catchlightSub,
      side
    });
  }

  // Blush patches
  const blushColors = {
    mochi: '#ff5c93',
    kitsune: '#fb7185',
    bunny: '#fda4af',
    yeti: '#7dd3fc'
  };
  const blushMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(blushColors[preset.id] || '#ff5c93'),
    transparent: true,
    opacity: preset.id === 'yeti' ? 0.38 : 0.55,
    depthWrite: false
  });
  const blushPos = {
    mochi: [0.49, 0.0, 0.96],
    kitsune: [0.48, 0.05, 0.88],
    bunny: [0.51, -0.01, 0.97],
    yeti: [0.53, -0.02, 0.96]
  }[preset.id];

  for (const side of eyeSides) {
    const blushGeo = new THREE.SphereGeometry(0.12, 20, 16);
    blushGeo.scale(1.4, 0.75, 0.35);
    const blush = new THREE.Mesh(blushGeo, blushMat);
    blush.position.set(side * blushPos[0], blushPos[1], blushPos[2]);
    blush.rotation.y = side * 0.34;
    blush.rotation.z = -side * 0.1;
    faceGroup.add(blush);
  }

  // Nose & Mouth per character, sampled cleanly onto the sculpted surface
  if (preset.id === 'kitsune') {
    const [, snoutY, snoutZ] = sampleSurfaceAlongDir(preset.sculpt, 0.0, -0.02, 1.0);
    const noseMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#1c1018'),
      roughness: 0.15,
      clearcoat: 0.9
    });
    const noseGeo = new THREE.SphereGeometry(0.055, 18, 14);
    noseGeo.scale(1.22, 0.92, 0.95);
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, snoutY + 0.025, snoutZ + 0.015);
    faceGroup.add(nose);

    // Cheeky W-smile tucked under the fox muzzle
    const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#2d1218') });
    for (const side of [-1, 1]) {
      const arcGeo = new THREE.TorusGeometry(0.044, 0.012, 10, 20, Math.PI * 0.92);
      const arc = new THREE.Mesh(arcGeo, mouthMat);
      arc.position.set(side * 0.042, snoutY - 0.028, snoutZ - 0.045);
      arc.rotation.x = Math.PI + 0.25;
      arc.rotation.y = side * 0.26;
      faceGroup.add(arc);
    }
  } else if (preset.id === 'bunny') {
    const [, noseY, noseZ] = sampleSurfaceAlongDir(preset.sculpt, 0.0, 0.075, 1.0);
    const noseMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fb7185') });
    const noseGeo = new THREE.SphereGeometry(0.050, 18, 14);
    noseGeo.scale(1.35, 0.85, 0.78);
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, noseY + 0.005, noseZ + 0.032);
    faceGroup.add(nose);

    const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#4a1d34') });
    for (const side of [-1, 1]) {
      const arcGeo = new THREE.TorusGeometry(0.042, 0.012, 10, 20, Math.PI * 0.9);
      const arc = new THREE.Mesh(arcGeo, mouthMat);
      arc.position.set(side * 0.040, noseY - 0.036, noseZ + 0.026);
      arc.rotation.x = Math.PI + 0.16;
      arc.rotation.y = side * 0.14;
      faceGroup.add(arc);
    }
  } else if (preset.id === 'yeti') {
    const [, noseY, noseZ] = sampleSurfaceAlongDir(preset.sculpt, 0.0, 0.075, 1.0);
    const noseMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#334155'),
      roughness: 0.35,
      clearcoat: 0.4
    });
    const noseGeo = new THREE.SphereGeometry(0.060, 18, 14);
    noseGeo.scale(1.38, 0.86, 0.80);
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, noseY + 0.008, noseZ + 0.025);
    faceGroup.add(nose);

    // Wide cheerful grin + two tiny rounded ivory fangs
    const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#0f172a') });
    const smileGeo = new THREE.TorusGeometry(0.11, 0.016, 10, 24, Math.PI * 0.82);
    const smile = new THREE.Mesh(smileGeo, mouthMat);
    smile.position.set(0, noseY - 0.025, noseZ + 0.016);
    smile.rotation.x = Math.PI + 0.12;
    smile.rotation.z = Math.PI * 0.09;
    faceGroup.add(smile);

    const fangMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#f8fafc'),
      roughness: 0.25
    });
    for (const side of [-1, 1]) {
      const fangGeo = new THREE.ConeGeometry(0.024, 0.052, 12);
      const fang = new THREE.Mesh(fangGeo, fangMat);
      fang.position.set(side * 0.068, noseY - 0.048, noseZ + 0.028);
      fang.rotation.z = -side * 0.16;
      faceGroup.add(fang);
    }

    // Two sculpted glossy curved yeti horns sprouting from the temples
    const hornMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#e2e8f0'),
      roughness: 0.18,
      metalness: 0.10,
      clearcoat: 0.88,
      clearcoatRoughness: 0.10
    });
    for (const side of [-1, 1]) {
      const hornCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.48, 0.66, 0.14),
        new THREE.Vector3(side * 0.72, 0.90, 0.16),
        new THREE.Vector3(side * 0.84, 1.16, 0.24),
        new THREE.Vector3(side * 0.72, 1.34, 0.34)
      ]);
      const hornGeo = new THREE.TubeGeometry(hornCurve, 22, 0.085, 14, false);
      // Taper horn smoothly from broad base to rounded tip
      const hPos = hornGeo.attributes.position;
      const centerTmp = new THREE.Vector3();
      const ptTmp = new THREE.Vector3();
      for (let i = 0; i < hPos.count; i++) {
        const ringIdx = Math.floor(i / 15);
        const t = Math.min(1.0, ringIdx / 22);
        hornCurve.getPoint(t, centerTmp);
        ptTmp.fromBufferAttribute(hPos, i);
        const taper = 1.15 - 0.90 * Math.pow(t, 1.15);
        ptTmp.sub(centerTmp).multiplyScalar(taper).add(centerTmp);
        hPos.setXYZ(i, ptTmp.x, ptTmp.y, ptTmp.z);
      }
      hornGeo.computeVertexNormals();
      const hornMesh = new THREE.Mesh(hornGeo, hornMat);
      hornMesh.castShadow = true;
      faceGroup.add(hornMesh);
    }
  } else {
    // Mochi-Puff default nose & W-smile
    const noseMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff94b8') });
    const noseGeo = new THREE.SphereGeometry(0.048, 18, 14);
    noseGeo.scale(1.3, 0.88, 0.75);
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.position.set(0, 0.075, 1.05);
    faceGroup.add(nose);

    const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#3a102e') });
    for (const side of [-1, 1]) {
      const arcGeo = new THREE.TorusGeometry(0.046, 0.013, 10, 20, Math.PI * 0.92);
      const arc = new THREE.Mesh(arcGeo, mouthMat);
      arc.position.set(side * 0.043, 0.035, 1.045);
      arc.rotation.x = Math.PI + 0.15;
      arc.rotation.y = side * 0.14;
      faceGroup.add(arc);
    }
  }

  return { faceGroup, eyes };
}
