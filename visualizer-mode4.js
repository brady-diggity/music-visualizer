/**
 * visualizer-mode4.js — Particle Galaxy / Nebula
 *
 * 10,000 particles distributed across 3 logarithmic spiral arms + a dense core.
 * Particles orbit the center (inner faster than outer — Keplerian-like).
 * Beat: push inner particles outward, then gravity pulls them back.
 * Tatum: random 4% of particles get a shimmer radial burst.
 * Segment: galaxy disk tilts slowly on X axis.
 * Camera: slow Y-axis orbit around the galaxy.
 *
 * THREE.AdditiveBlending gives the glowing nebula look.
 *
 * Colors driven by color.js OKLCH pipeline:
 *   - Core (r < 18%): near-white L=0.92, C=0.08, blending into mood at edge
 *   - Mid → outer arm: getMoodColor → getValleyColor radial gradient
 *   - Hue rotates at +0.5°/s for slow nebula drift
 *   - Beat: core brightens via beatFlash
 *   - Tatum: 4% of particles get a shimmer L boost
 *
 * Exports: build, getGroup, update, onBeat, onTatum, onSegment
 */

import * as THREE from 'three';
import { state } from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor, getValleyColor,
  oklchToRGB, lerpOKLCH,
} from './color.js';
import { clamp01 } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const GALAXY_COUNT = 10000;
const ARM_COUNT    = 3;
const ARM_SIZE     = Math.floor(GALAXY_COUNT * 0.85); // 8,500 arm particles
// remaining 1,500 = core

// ─── Module state ─────────────────────────────────────────────────────────────

let galaxyGroup  = null;
let galaxyPoints = null;

// Per-particle typed arrays
let gPos        = null;  // Float32Array, length GALAXY_COUNT * 3
let gAngles     = null;  // current orbital angle (radians)
let gRadii      = null;  // base orbital radius
let gSpeeds     = null;  // orbital speed factor
let gBaseY      = null;  // fixed vertical scatter (disk thickness)
let gPushOffset = null;  // radial push from beat, decays per frame
let gCol        = null;  // Float32Array, length GALAXY_COUNT * 3

let galaxyTiltX       = 0;
let galaxyTiltXTarget = 0;
let galaxyCamAngle    = 0;

// Hue rotation accumulator: +0.5°/s continuous drift
let _hueOffset = 0;

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene) {
  galaxyGroup = new THREE.Group();
  scene.add(galaxyGroup);

  gPos        = new Float32Array(GALAXY_COUNT * 3);
  gAngles     = new Float32Array(GALAXY_COUNT);
  gRadii      = new Float32Array(GALAXY_COUNT);
  gSpeeds     = new Float32Array(GALAXY_COUNT);
  gBaseY      = new Float32Array(GALAXY_COUNT);
  gPushOffset = new Float32Array(GALAXY_COUNT);
  gCol        = new Float32Array(GALAXY_COUNT * 3);

  // ── Spiral arm particles ──────────────────────────────────────────────────
  for (let i = 0; i < ARM_SIZE; i++) {
    const arm = i % ARM_COUNT;
    const t   = Math.floor(i / ARM_COUNT) / (ARM_SIZE / ARM_COUNT); // 0..1 along arm
    const r   = 0.4 + Math.pow(t, 0.6) * 9.5;
    const angle = (arm / ARM_COUNT) * Math.PI * 2
                + t * Math.PI * 4               // ~2 full spiral rotations
                + (Math.random() - 0.5) * 0.35; // scatter

    gRadii[i]  = r;
    gAngles[i] = angle;
    gSpeeds[i] = 0.55 / Math.max(r, 0.5);
    gBaseY[i]  = (Math.random() - 0.5) * r * 0.12;

    gPos[i * 3]     = Math.cos(angle) * r;
    gPos[i * 3 + 1] = gBaseY[i];
    gPos[i * 3 + 2] = Math.sin(angle) * r * 0.45;
  }

  // ── Core particles (dense bright center) ─────────────────────────────────
  for (let i = ARM_SIZE; i < GALAXY_COUNT; i++) {
    const r = Math.random() * 1.8;
    const a = Math.random() * Math.PI * 2;
    const b = (Math.random() - 0.5) * Math.PI;

    gRadii[i]  = r;
    gAngles[i] = a;
    gSpeeds[i] = 1.0 / Math.max(r, 0.1);
    gBaseY[i]  = Math.sin(b) * r * 0.4;

    gPos[i * 3]     = Math.cos(a) * Math.cos(b) * r;
    gPos[i * 3 + 1] = gBaseY[i];
    gPos[i * 3 + 2] = Math.sin(a) * Math.cos(b) * r * 0.45;
  }

  // ── Seed initial colors ───────────────────────────────────────────────────
  // Use default calm mood as starting color
  for (let i = 0; i < GALAXY_COUNT; i++) {
    const t = clamp01(gRadii[i] / 10);
    const [r, g, b] = oklchToRGB(0.92 - t * 0.50, 0.08 + t * 0.06, 195);
    gCol[i * 3]     = r;
    gCol[i * 3 + 1] = g;
    gCol[i * 3 + 2] = b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(gPos, 3));
  geo.setAttribute('color',    new THREE.BufferAttribute(gCol, 3));

  galaxyPoints = new THREE.Points(geo, new THREE.PointsMaterial({
    size:         0.09,
    vertexColors: true,
    transparent:  true,
    opacity:      0.92,
    blending:     THREE.AdditiveBlending,
    depthWrite:   false,
  }));
  galaxyGroup.add(galaxyPoints);
}

export function getGroup() { return galaxyGroup; }

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const dtSec = dt * 0.001;

  // Advance hue drift at +0.5°/s
  _hueOffset = (_hueOffset + dtSec * 0.5) % 360;

  // Compute mood colors once per frame
  const mood   = getMoodColor(state.smoothEnergy, state.smoothValence);
  const valley = getValleyColor(mood);

  // Apply hue offset; keep L and C direct for gradient math
  const moodL = mood[0];
  const moodC = mood[1];
  const mH    = (mood[2]   + _hueOffset) % 360;
  const vH    = (valley[2] + _hueOffset) % 360;

  for (let i = 0; i < GALAXY_COUNT; i++) {
    // Advance orbital angle (inner particles orbit faster)
    gAngles[i] += gSpeeds[i] * (0.35 + state.smoothEnergy * 0.4) * dtSec;

    // Beat push: push inner particles outward, then decay
    gPushOffset[i] *= 0.88;
    const r = gRadii[i] + gPushOffset[i];

    // Tatum sparkle: small random radial shimmer on ~4% of particles
    const shimmer = (state.tatumFlicker > 0.1 && Math.random() < 0.04)
      ? state.tatumFlicker * 0.6
      : 0;

    const a = gAngles[i];
    gPos[i * 3]     = Math.cos(a) * (r + shimmer);
    gPos[i * 3 + 1] = gBaseY[i] + shimmer * (Math.random() - 0.5) * 0.5;
    gPos[i * 3 + 2] = Math.sin(a) * (r + shimmer) * 0.45;

    // ── OKLCH color: core → mood → valley radial gradient ─────────────────
    const t = clamp01(gRadii[i] / 10);  // 0=core center, 1=outer edge

    let pL, pC, pH;
    if (t < 0.18) {
      // Core: bright near-white fading into mood at edge
      const coreT = t / 0.18;
      pL = 0.92   + (moodL  - 0.92)   * coreT;   // L: 0.92 → moodL
      pC = 0.08   + (moodC  - 0.08)   * coreT;   // C: 0.08 → moodC
      pH = mH;
    } else {
      // Arms: mood fading to valley at outer edge
      const armT = (t - 0.18) / 0.82;
      const blended = lerpOKLCH([moodL, moodC, mH], [valley[0], valley[1], vH], armT);
      pL = blended[0];
      pC = blended[1];
      pH = blended[2];
    }

    // Beat: boost core brightness + tatum shimmer
    const coreGlow = (1 - t) * state.beatFlash * 0.45;
    const shimmerBoost = shimmer * 0.25;
    pL = Math.min(0.97, pL + coreGlow + shimmerBoost);

    const [cr, cg, cb] = oklchToRGB(Math.max(0, pL), Math.max(0, pC), pH);
    gCol[i * 3]     = cr;
    gCol[i * 3 + 1] = cg;
    gCol[i * 3 + 2] = cb;
  }

  galaxyPoints.geometry.attributes.position.needsUpdate = true;
  galaxyPoints.geometry.attributes.color.needsUpdate    = true;

  // Segment: slowly tilt the galaxy disk on X axis
  galaxyTiltX += (galaxyTiltXTarget - galaxyTiltX) * 0.006;
  galaxyGroup.rotation.x = galaxyTiltX;

  // Camera: slow orbit around the galaxy
  galaxyCamAngle += dtSec * (0.04 + state.smoothEnergy * 0.025);
  const cr = 18 + state.smoothEnergy * 3;
  camera.position.set(
    Math.sin(galaxyCamAngle) * cr,
    5 + state.beatFlash * 1.5 + state.smoothEnergy * 1.5,
    Math.cos(galaxyCamAngle) * cr
  );
  camera.lookAt(0, 0, 0);
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  // Push inner particles (r < 3.5) outward — gPushOffset decays ×0.88 each frame
  for (let i = 0; i < GALAXY_COUNT; i++) {
    if (gRadii[i] < 3.5) {
      gPushOffset[i] = state.smoothEnergy * (3.5 - gRadii[i]) / 3.5 * 2.5;
    }
  }
}

export function onTatum() {
  // Handled per-frame in update() via Math.random() shimmer check
}

export function onSegment(item) {
  if (!item) return;
  galaxyTiltXTarget = (Math.random() - 0.5) * 0.3;
}
