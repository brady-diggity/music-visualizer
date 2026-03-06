/**
 * visualizer-mode2.js — Loop Waveform Tunnel
 *
 * 80 LineLoop rings stacked along Z axis, scrolling toward camera at BPM pace.
 * Each ring is deformed by segment.pitches. Beat: camera sway. Bar: Z push.
 *
 * Colors driven by color.js OKLCH pipeline:
 *   - Each ring stores its base OKLCH, assigned fresh from getMoodColor on recycle
 *   - Depth fade reduces L and C for distant rings (plus opacity)
 *   - Beat flash blends ring colors toward getBeatFlashColor
 *
 * Exports: build, getGroup, update, onBeat, onBar
 */

import * as THREE from 'three';
import { state } from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor,
  oklchToThreeColor, lerpOKLCH,
} from './color.js';
import { clamp01 } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const RING_COUNT   = 80;
const RING_SEGS    = 128;
const RING_BASE_R  = 3.0;
const RING_SPACING = 2.4;
const CAM_Z_TUNNEL = 10.0;

// ─── Module state ─────────────────────────────────────────────────────────────

let tunnelGroup = null;
const ringMeshes = [];

// Per-ring base OKLCH color (assigned fresh on recycle)
const ringBaseColors = Array.from({ length: RING_COUNT }, () => [0.72, 0.14, 195]);

let camSwayX = 0, camSwayY = 0;
let camSwayXTarget = 0, camSwayYTarget = 0;
let camZPush = 0;

// Reusable Three.js Color
const _rc = new THREE.Color();

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene) {
  tunnelGroup = new THREE.Group();
  scene.add(tunnelGroup);

  for (let i = 0; i < RING_COUNT; i++) {
    const geo = _makeRingGeo(null, 0, 0);
    const mat = new THREE.LineBasicMaterial({
      color:       new THREE.Color(),
      transparent: true,
      opacity:     1.0,
    });
    const mesh = new THREE.LineLoop(geo, mat);
    mesh.position.z = -i * RING_SPACING;
    ringMeshes.push(mesh);
    tunnelGroup.add(mesh);
  }
}

export function getGroup() { return tunnelGroup; }

// ─── Ring geometry helpers ────────────────────────────────────────────────────

function _makeRingGeo(pitches, loudNorm, tatumBoost) {
  const pos = new Float32Array(RING_SEGS * 3);
  _writeRingPositions(pos, pitches, loudNorm, tatumBoost);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return geo;
}

function _writeRingPositions(pos, pitches, loudNorm, tatumBoost) {
  const deformScale = (1.6 + tatumBoost * 0.8) * (loudNorm ?? 0);
  for (let i = 0; i < RING_SEGS; i++) {
    const angle = (i / RING_SEGS) * Math.PI * 2;
    let r = RING_BASE_R;
    if (pitches && pitches.length >= 12) {
      const pp   = (angle / (Math.PI * 2)) * 12;
      const p0   = Math.floor(pp) % 12;
      const p1   = (p0 + 1) % 12;
      const frac = pp - Math.floor(pp);
      r += (pitches[p0] * (1 - frac) + pitches[p1] * frac) * deformScale;
    }
    pos[i * 3]     = Math.cos(angle) * r;
    pos[i * 3 + 1] = Math.sin(angle) * r;
    pos[i * 3 + 2] = 0;
  }
}

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const beatsPerSec = state.tempo / 60;
  const scrollDelta = RING_SPACING * beatsPerSec * 0.38 * (dt / 1000);
  const FRONT_Z = CAM_Z_TUNNEL + RING_SPACING * 0.5;
  const BACK_Z  = -(RING_COUNT - 1) * RING_SPACING;

  const seg      = state.currentSegmentItem;
  const pitches  = seg?.pitches ?? null;
  const loudNorm = clamp01(((seg?.loudness_max ?? -15) + 40) / 40);

  const mood  = getMoodColor(state.smoothEnergy, state.smoothValence);
  const flash = getBeatFlashColor(mood);

  for (let i = 0; i < RING_COUNT; i++) {
    const mesh = ringMeshes[i];
    mesh.position.z += scrollDelta;

    // Recycle ring: snap to back and rebake geometry with current pitch data
    if (mesh.position.z > FRONT_Z) {
      mesh.position.z = BACK_Z;
      _writeRingPositions(
        mesh.geometry.attributes.position.array,
        pitches, loudNorm, state.tatumFlicker
      );
      mesh.geometry.attributes.position.needsUpdate = true;

      // Set new base OKLCH from current mood, modulated by loudness
      const brightL = Math.min(0.92, mood[0] * (0.55 + loudNorm * 0.5 + state.tatumFlicker * 0.08));
      ringBaseColors[i] = [brightL, mood[1], mood[2]];
    }

    // Depth fade: reduce L, C, and opacity for distant rings
    const dist  = CAM_Z_TUNNEL - mesh.position.z;
    const tFade = clamp01(dist / (RING_COUNT * RING_SPACING * 0.85));
    mesh.material.opacity = Math.pow(1 - tFade, 0.5);

    // Beat flash blends ring toward flash color; depth fade darkens L+C
    const [bL, bC, bH] = lerpOKLCH(ringBaseColors[i], flash, state.beatFlash * 0.35 * (1 - tFade));
    const fadedL = bL * (1 - tFade * 0.75);
    const fadedC = bC * (1 - tFade * 0.55);
    oklchToThreeColor(Math.max(0, fadedL), Math.max(0, fadedC), bH, _rc);
    mesh.material.color.copy(_rc);
  }

  // Tatum: transient scale pop on the whole group
  const wobble = 1 + state.tatumFlicker * 0.03;
  tunnelGroup.scale.set(wobble, wobble, 1);

  // Smooth camera sway (beat-driven)
  camSwayX += (camSwayXTarget - camSwayX) * 0.07;
  camSwayY += (camSwayYTarget - camSwayY) * 0.07;
  camSwayXTarget *= 0.93;
  camSwayYTarget *= 0.93;

  // Bar Z push decay
  camZPush *= 0.88;
  const targetZ = CAM_Z_TUNNEL + camZPush;
  camera.position.z += (targetZ - camera.position.z) * 0.06;
  camera.lookAt(camSwayY * 0.9, camSwayX * 0.9, -300);
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  camSwayXTarget = (Math.random() - 0.5) * 0.5 * state.smoothEnergy;
  camSwayYTarget = (Math.random() - 0.5) * 0.5 * state.smoothEnergy;
}

export function onBar() {
  camZPush = 1.8 * state.smoothEnergy;
}
