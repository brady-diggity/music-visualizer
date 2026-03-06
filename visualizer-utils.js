/**
 * visualizer-utils.js — Noise and math utilities
 *
 * HSL color helpers have been removed — all color logic now lives in color.js
 * using the perceptually uniform OKLCH pipeline.
 *
 * Exports:
 *   smoothNoise(x, y, z) — 3D value noise → [-1, 1]
 *   lerp(a, b, t)
 *   clamp(v, lo, hi)
 *   clamp01(v)
 */

// ─── Math ─────────────────────────────────────────────────────────────────────

export function lerp(a, b, t)   { return a + (b - a) * t; }
export function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }
export function clamp01(v)      { return Math.max(0, Math.min(1, v)); }

// ─── Value noise ──────────────────────────────────────────────────────────────

function _hashNoise(a, b, c) {
  // sin-based hash → [0, 1)
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * 3-D trilinear value noise — returns a value in [-1, 1].
 * Two-octave calls in mode shaders give organic surface motion.
 */
export function smoothNoise(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  // Smoothstep
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const ix1 = ix + 1, iy1 = iy + 1, iz1 = iz + 1;
  const v000 = _hashNoise(ix,  iy,  iz);
  const v100 = _hashNoise(ix1, iy,  iz);
  const v010 = _hashNoise(ix,  iy1, iz);
  const v110 = _hashNoise(ix1, iy1, iz);
  const v001 = _hashNoise(ix,  iy,  iz1);
  const v101 = _hashNoise(ix1, iy,  iz1);
  const v011 = _hashNoise(ix,  iy1, iz1);
  const v111 = _hashNoise(ix1, iy1, iz1);

  return lerp(
    lerp(lerp(v000, v100, ux), lerp(v010, v110, ux), uy),
    lerp(lerp(v001, v101, ux), lerp(v011, v111, ux), uy),
    uz
  ) * 2 - 1; // remap → [-1, 1]
}
