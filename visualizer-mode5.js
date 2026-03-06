/**
 * visualizer-mode5.js — Terrain / Landscape Waves (Synthwave)
 *
 * PlaneGeometry(120, 120, 128, 128) rotated flat in XZ plane.
 *
 * Per-frame vertex Y displacement:
 *   - 2-octave value noise; frequency scales with danceability
 *     (high dance = low freq smooth waves, low dance = high freq chaos)
 *   - Energy maps directly to max wave amplitude (quadratic scale):
 *       energy 0.3 → ampMax ≈  5 units (gentle hills)
 *       energy 0.9 → ampMax ≈ 25 units (violent spikes)
 *   - Scroll speed tied to BPM so fast songs feel fast
 *   - Segment pitches modulate across the X axis (12 chromatic bands)
 *
 * Beat shockwave:
 *   - Gaussian ring pulse originates from centre, propagates at 45 units/s
 *   - Amplitude 3–5× the baseline ampMax; decays exponentially in ~0.4 s
 *   - Up to 4 simultaneous pulses so rapid beats don't cancel each other
 *
 * Vertex colours (per-frame):
 *   - Valley (y ≤ 0) → deep dark mood colour (l ≈ 0.06)
 *   - Peak   (y = ampMax) → near-white bright colour (l ≈ 0.82)
 *   - On beat: `peakBrightness` spikes → peaks flash to l ≈ 0.95
 *
 * Mirror mesh shares geometry + scale.y = -1 → free water-reflection effect.
 * Scene fog is set by core when entering this mode and cleared on leave.
 *
 * Exports: build, getGroup, update, onBeat
 */

import * as THREE from 'three';
import { state } from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor, getValleyColor,
  oklchToRGB, lerpOKLCH,
} from './color.js';
import { smoothNoise, clamp01, lerp } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const TERRAIN_SEGS = 128;
const TERRAIN_SIZE = 120;
const HALF         = TERRAIN_SIZE * 0.5;

// Beat pulse ring propagation speed (world units / second)
const PULSE_SPEED    = 45;
// Exponential time-decay rate for beat pulses (higher = faster fade)
const PULSE_T_DECAY  = 7.5;
// Gaussian width of the ring cross-section (larger = wider ring band)
const PULSE_RING_SIG_LEAD  = 0.015; // tight leading edge
const PULSE_RING_SIG_TRAIL = 0.040; // softer trailing wake
// Far-field spatial attenuation (units⁻¹)
const PULSE_SPATIAL  = 0.013;

// ─── Module state ─────────────────────────────────────────────────────────────

let terrainGroup      = null;
let terrainMesh       = null;
let terrainMirrorMesh = null;
let terrainBasePos    = null; // flat (y=0) vertex XZ after rotateX

let terrainTime    = 0;

// Beat pulse pool — each entry: { amp, age }
// amp = multiplier against ampMax (3–5 per beat)
const beatPulses = [];

// Camera shake (eases back after each beat)
let camShakeX = 0;
let camShakeY = 0;

// Peak brightness flash (spikes on beat, decays ×0.84/frame)
let peakBrightness = 0;

// No Three.js Color objects needed — OKLCH colors precomputed as [r,g,b] arrays

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene) {
  terrainGroup = new THREE.Group();
  scene.add(terrainGroup);

  // PlaneGeometry lies in XY; rotateX(-PI/2) lays it flat in XZ
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGS, TERRAIN_SEGS);
  geo.rotateX(-Math.PI / 2);

  // Snapshot flat base positions for per-frame displacement
  terrainBasePos = geo.attributes.position.array.slice();

  // Vertex colour attribute — updated every frame based on height
  const vCount = geo.attributes.position.count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));

  terrainMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true,
    wireframe:    true,
    transparent:  true,
    opacity:      0.94,
  }));
  terrainGroup.add(terrainMesh);

  // Mirror: same geometry, lower opacity makes it look naturally darker
  terrainMirrorMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    vertexColors: true,
    wireframe:    true,
    transparent:  true,
    opacity:      0.20,
    side:         THREE.DoubleSide,
  }));
  terrainMirrorMesh.scale.y    = -1;
  terrainMirrorMesh.position.y = -0.2;
  terrainGroup.add(terrainMirrorMesh);
}

export function getGroup() { return terrainGroup; }

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const dtSec      = dt / 1000;
  const energy     = state.smoothEnergy;
  const dance      = clamp01(state.danceability ?? 0.5);
  const bpmFactor  = Math.max(0.5, state.tempo / 120); // 1.0 at 120 BPM

  // ── Scroll speed: tempo drives the flyover pace ─────────────────────────
  // 120 BPM = baseline; 80 BPM = 0.67×; 180 BPM = 1.5×
  terrainTime += dtSec * (0.30 + energy * 0.20) * bpmFactor;

  // ── Impulse decays ───────────────────────────────────────────────────────
  camShakeX      *= 0.80;
  camShakeY      *= 0.80;
  peakBrightness *= 0.84;

  // Age all beat pulses; discard expired ones
  for (let i = beatPulses.length - 1; i >= 0; i--) {
    beatPulses[i].age += dtSec;
    if (beatPulses[i].age > 1.0) beatPulses.splice(i, 1);
  }

  // ── Amplitude envelope: quadratic energy mapping ─────────────────────────
  // energy 0.3 → ~5 units; energy 0.9 → ~25 units; energy 1.0 → ~30 units
  const ampMax = 3 + energy * energy * 27;

  // ── Noise frequencies: danceability blends smooth ↔ chaotic ─────────────
  // High dance → low freq (large smooth waves)
  // Low  dance → high freq (jagged chaotic turbulence)
  const fx1 = lerp(0.095, 0.032, dance);
  const fz1 = lerp(0.080, 0.026, dance);
  const fx2 = lerp(0.190, 0.065, dance);
  const fz2 = lerp(0.160, 0.052, dance);

  // ── Per-frame valley/peak/flash colours in OKLCH (computed once) ─────────
  // All per-vertex ops use precomputed RGB to avoid 16k OKLCH conversions.
  const mood         = getMoodColor(state.smoothEnergy, state.smoothValence);
  const peakOKLCH    = lerpOKLCH(mood, getBeatFlashColor(mood), peakBrightness);
  const valleyOKLCH  = getValleyColor(mood);
  const flashOKLCH   = getBeatFlashColor(mood);

  const [vr, vg, vb] = oklchToRGB(valleyOKLCH[0], valleyOKLCH[1], valleyOKLCH[2]);
  const [pr, pg, pb] = oklchToRGB(peakOKLCH[0],   peakOKLCH[1],   peakOKLCH[2]);
  const [fr, fg, fb] = oklchToRGB(flashOKLCH[0],  flashOKLCH[1],  flashOKLCH[2]);

  const pos    = terrainMesh.geometry.attributes.position.array;
  const colors = terrainMesh.geometry.attributes.color.array;
  const pitches = state.currentSegmentItem?.pitches ?? null;

  for (let vi = 0; vi < pos.length; vi += 3) {
    const bx   = terrainBasePos[vi];
    const bz   = terrainBasePos[vi + 2];
    const dist = Math.sqrt(bx * bx + bz * bz);

    // ── Base terrain: noise scrolled along Z → continuous flyover ──────────
    const scrollZ = bz + terrainTime * (11 + bpmFactor * 5);
    let y = smoothNoise(bx * fx1, scrollZ * fz1, 0) * ampMax
          + smoothNoise(bx * fx2, scrollZ * fz2, 1) * ampMax * 0.38;

    // ── Pitch zones: 12 chromatic bands across X axis ──────────────────────
    if (pitches) {
      const pIdx = Math.floor(((bx + HALF) / TERRAIN_SIZE) * 12) % 12;
      y += pitches[pIdx] * energy * 3.5;
    }

    // ── Beat shockwave pulses ───────────────────────────────────────────────
    // Each pulse fires a Gaussian ring that propagates outward and decays.
    // Amplitude is 3–5× the baseline, fading in ~0.4 s.
    // Also tracks peak color boost at this vertex for the shockwave flash.
    let pulseColorBoost = 0;
    for (let pi = 0; pi < beatPulses.length; pi++) {
      const pulse     = beatPulses[pi];
      const timeDecay = Math.exp(-pulse.age * PULSE_T_DECAY);
      if (timeDecay < 0.005) continue; // skip negligible pulses

      const waveFront = pulse.age * PULSE_SPEED;
      const ringDist  = dist - waveFront;

      // Asymmetric Gaussian: sharper leading edge, softer trailing wake
      const sigma     = ringDist < 0 ? PULSE_RING_SIG_TRAIL : PULSE_RING_SIG_LEAD;
      const ringShape = Math.exp(-ringDist * ringDist * sigma);

      // Attenuate far from terrain centre so edges stay grounded
      const spatialAtten = Math.exp(-dist * PULSE_SPATIAL);

      const contrib = pulse.amp * timeDecay * ringShape * spatialAtten;
      y += contrib * ampMax;
      // Track shockwave color boost (ring passing through → flash toward beat color)
      pulseColorBoost = Math.max(pulseColorBoost, timeDecay * ringShape * spatialAtten);
    }

    pos[vi + 1] = y;

    // ── Vertex colour: valley → peak → shockwave flash ─────────────────────
    const t  = clamp01(y / Math.max(1, ampMax * 0.75));
    const tc = t * t; // quadratic: more low-value darkness, sharper peaks

    // Base blend: valley → peak by height
    const r0 = vr + (pr - vr) * tc;
    const g0 = vg + (pg - vg) * tc;
    const b0 = vb + (pb - vb) * tc;

    // Shockwave ring: blend toward flash color as the ring passes through
    const pb2 = clamp01(pulseColorBoost * 2.0);
    colors[vi]     = r0 + (fr - r0) * pb2;
    colors[vi + 1] = g0 + (fg - g0) * pb2;
    colors[vi + 2] = b0 + (fb - b0) * pb2;
  }

  terrainMesh.geometry.attributes.position.needsUpdate = true;
  terrainMesh.geometry.attributes.color.needsUpdate    = true;
  // Mirror shares the same BufferGeometry — both meshes update automatically

  // ── Camera: BPM-synced sway + beat shake ─────────────────────────────────
  camera.position.set(
    Math.sin(terrainTime * 0.06) * 5.5 + camShakeX,
    13 + energy * 3.5 + state.beatFlash * 2.0 + camShakeY,
    24
  );
  camera.lookAt(0, -2, -45);
  camera.fov = 66 + energy * 6;
  camera.updateProjectionMatrix();
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  // Amplitude: 3.5× at low energy → 5× at full energy (relative to ampMax)
  const amp = 3.5 + state.smoothEnergy * 1.5;
  beatPulses.push({ amp, age: 0 });
  if (beatPulses.length > 4) beatPulses.shift(); // cap pool size

  // Camera shake: random X jitter + upward Y kick, eases back in ~6 frames
  camShakeX = (Math.random() - 0.5) * 1.4;
  camShakeY =  Math.random()        * 0.9;

  // Peak brightness flash
  peakBrightness = 0.75 + state.smoothEnergy * 0.25;
}
