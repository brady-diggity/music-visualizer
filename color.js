/**
 * color.js — Perceptually uniform OKLCH color system
 *
 * All visualizer modes derive their colors from this single module.
 * OKLCH gives perceptually uniform interpolation without the "muddy middle"
 * artifact that HSL suffers when crossing hue boundaries.
 *
 * Conversion pipeline:
 *   OKLCH → OKLab → LMS (cube) → Linear sRGB → sRGB (gamma)
 *   Reference: https://bottosson.github.io/posts/oklab/
 *
 * Mood corners (bilinear blend of 4 quadrants):
 *   High E + High V (euphoric)   — L=0.78, C=0.18, H=85  (golden yellow-green)
 *   High E + Low  V (intense)    — L=0.62, C=0.22, H=28  (red-orange)
 *   Low  E + High V (calm)       — L=0.72, C=0.14, H=195 (teal)
 *   Low  E + Low  V (melancholic)— L=0.45, C=0.12, H=275 (deep purple)
 *
 * Exports:
 *   oklchToRGB(L, C, H)             → [r, g, b] each in [0,1]
 *   oklchToThreeColor(L, C, H, out) → THREE.Color (writes into `out` if given)
 *   oklchToCSS(L, C, H, alpha)      → 'oklch(L C H / alpha)' CSS string
 *   lerpOKLCH(c1, c2, t)            → [L, C, H] shortest-arc hue lerp
 *   getMoodColor(energy, valence)   → [L, C, H] with 3-second track transition
 *   getBeatFlashColor([L,C,H])      → brighter / more chromatic version
 *   getValleyColor([L,C,H])         → darker / less chromatic version
 *   notifyTrackChange()             → starts 3-second cross-fade to new mood
 */

import * as THREE from 'three';

// ─── Mood quadrant anchors (OKLCH) ────────────────────────────────────────────

const MOOD_EUPHORIC    = [0.78, 0.18,  85];  // high energy + high valence
const MOOD_INTENSE     = [0.62, 0.22,  28];  // high energy + low  valence
const MOOD_CALM        = [0.72, 0.14, 195];  // low  energy + high valence
const MOOD_MELANCHOLIC = [0.45, 0.12, 275];  // low  energy + low  valence

// ─── Track transition state ───────────────────────────────────────────────────

let _prevMood       = [...MOOD_CALM];   // mood captured when last track started
let _curMood        = [...MOOD_CALM];   // most recently returned mood (for capture)
let _transStartTime = -99_999;          // performance.now() at last track change
const TRANS_DUR_MS  = 3000;             // 3-second cross-fade

// ─── OKLCH → RGB ──────────────────────────────────────────────────────────────

/**
 * Full OKLCH → OKLab → Linear sRGB → sRGB conversion.
 * Returns [r, g, b], each clamped to [0, 1].
 */
export function oklchToRGB(L, C, H) {
  // 1. OKLCH → OKLab
  const H_rad = H * (Math.PI / 180);
  const a     = C * Math.cos(H_rad);
  const b     = C * Math.sin(H_rad);

  // 2. OKLab → LMS (cube-root space)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  // 3. Cube to recover true LMS
  const lv = l_ * l_ * l_;
  const mv = m_ * m_ * m_;
  const sv = s_ * s_ * s_;

  // 4. LMS → Linear sRGB
  let r  =  4.0767416621 * lv - 3.3077115913 * mv + 0.2309699292 * sv;
  let g  = -1.2684380046 * lv + 2.6097574011 * mv - 0.3413193965 * sv;
  let bl = -0.0041960863 * lv - 0.7034186147 * mv + 1.7076147010 * sv;

  // 5. Linear sRGB → sRGB (gamma)
  return [
    Math.max(0, Math.min(1, _toSRGB(r))),
    Math.max(0, Math.min(1, _toSRGB(g))),
    Math.max(0, Math.min(1, _toSRGB(bl))),
  ];
}

function _toSRGB(x) {
  if (x <= 0) return 0;
  return x < 0.0031308
    ? 12.92 * x
    : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

// ─── THREE.Color helper ───────────────────────────────────────────────────────

/**
 * Write OKLCH color into a THREE.Color.
 * Pass an existing Color as `out` to avoid allocation (reuse module-level Color).
 * Returns the Color.
 */
export function oklchToThreeColor(L, C, H, out) {
  const [r, g, b] = oklchToRGB(L, C, H);
  const col = out ?? new THREE.Color();
  col.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
  return col;
}

// ─── CSS helper ───────────────────────────────────────────────────────────────

/**
 * Returns an `oklch()` CSS string.
 * Supported in Chrome 111+, Firefox 113+, Safari 15.4+ — safe for local dev.
 * alpha defaults to 1 (fully opaque).
 */
export function oklchToCSS(L, C, H, alpha = 1) {
  if (alpha < 1) {
    return `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${H.toFixed(1)} / ${alpha.toFixed(3)})`;
  }
  return `oklch(${L.toFixed(3)} ${C.toFixed(3)} ${H.toFixed(1)})`;
}

// ─── Interpolation ────────────────────────────────────────────────────────────

/**
 * Linearly interpolate between two OKLCH tuples [L, C, H].
 * Hue travels the shortest arc on the color wheel (handles 0°/360° wrap).
 */
export function lerpOKLCH([L1, C1, H1], [L2, C2, H2], t) {
  return [
    L1 + (L2 - L1) * t,
    C1 + (C2 - C1) * t,
    _lerpHue(H1, H2, t),
  ];
}

/** Shortest-arc hue interpolation. */
function _lerpHue(h1, h2, t) {
  const delta = ((h2 - h1 + 540) % 360) - 180;
  return ((h1 + delta * t) + 360) % 360;
}

// ─── Mood color ───────────────────────────────────────────────────────────────

/**
 * Bilinear blend of the 4 mood corners in OKLCH.
 * L and C are blended linearly; H uses a circular weighted average
 * (unit-circle mean) to avoid shortest-arc artifacts across 4 poles.
 */
function _rawMoodColor(energy, valence) {
  const e = Math.max(0, Math.min(1, energy));
  const v = Math.max(0, Math.min(1, valence));

  const we = e * v;                   // weight: euphoric
  const wi = e * (1 - v);             // weight: intense
  const wc = (1 - e) * v;             // weight: calm
  const wm = (1 - e) * (1 - v);       // weight: melancholic

  const L = we * MOOD_EUPHORIC[0]    + wi * MOOD_INTENSE[0]
          + wc * MOOD_CALM[0]        + wm * MOOD_MELANCHOLIC[0];

  const C = we * MOOD_EUPHORIC[1]    + wi * MOOD_INTENSE[1]
          + wc * MOOD_CALM[1]        + wm * MOOD_MELANCHOLIC[1];

  // Circular mean for hue (avoids naive averaging across 0° boundary)
  const toRad = Math.PI / 180;
  const hx = we * Math.cos(MOOD_EUPHORIC[2]    * toRad)
           + wi * Math.cos(MOOD_INTENSE[2]     * toRad)
           + wc * Math.cos(MOOD_CALM[2]        * toRad)
           + wm * Math.cos(MOOD_MELANCHOLIC[2] * toRad);
  const hy = we * Math.sin(MOOD_EUPHORIC[2]    * toRad)
           + wi * Math.sin(MOOD_INTENSE[2]     * toRad)
           + wc * Math.sin(MOOD_CALM[2]        * toRad)
           + wm * Math.sin(MOOD_MELANCHOLIC[2] * toRad);
  const H = ((Math.atan2(hy, hx) * 180 / Math.PI) + 360) % 360;

  return [L, C, H];
}

/**
 * Returns the current mood OKLCH [L, C, H], cross-fading from the previous
 * mood when a track just changed (3-second smoothstep transition).
 *
 * @param {number} energy  — smoothed energy (0–1)
 * @param {number} valence — smoothed valence (0–1)
 * @returns {[number, number, number]} OKLCH tuple
 */
export function getMoodColor(energy, valence) {
  const raw = _rawMoodColor(energy, valence);

  const elapsed = performance.now() - _transStartTime;
  const t       = Math.min(1, elapsed / TRANS_DUR_MS);

  let result;
  if (t >= 1.0) {
    result = raw;
  } else {
    // Smoothstep ease-in-out for the transition
    const st = t * t * (3 - 2 * t);
    result = lerpOKLCH(_prevMood, raw, st);
  }

  _curMood = result;
  return result;
}

// ─── Derived colors ───────────────────────────────────────────────────────────

/**
 * Beat flash: L +0.18 (max 0.95), C +0.06 (max 0.37), H unchanged.
 * Use for on-beat highlights, ripple rings, particle bursts.
 */
export function getBeatFlashColor([L, C, H]) {
  return [
    Math.min(0.95, L + 0.18),
    Math.min(0.37, C + 0.06),
    H,
  ];
}

/**
 * Valley / shadow: L −0.25 (min 0.05), C −0.06 (min 0), H +15°.
 * Use for troughs, deep-space areas, distant particles.
 */
export function getValleyColor([L, C, H]) {
  return [
    Math.max(0.05, L - 0.25),
    Math.max(0.00, C - 0.06),
    (H + 15) % 360,
  ];
}

// ─── Track change notification ────────────────────────────────────────────────

/**
 * Call from visualizer-core.js setAudioFeatures() when a new track begins.
 * Captures the current mood and starts a 3-second cross-fade to the new mood.
 */
export function notifyTrackChange() {
  _prevMood       = [..._curMood];
  _transStartTime = performance.now();
}
