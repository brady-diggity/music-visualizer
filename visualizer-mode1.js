/**
 * visualizer-mode1.js — Radial Bars
 *
 * 80 BoxGeometry bars arranged in a circle around album art.
 * Beat: 20-30 particle burst. Tatum: expanding TorusGeometry ripple ring.
 * Bar: thickness impulse. Segment: bar-length scale change.
 *
 * Colors driven entirely by color.js OKLCH pipeline:
 *   - Bars drift toward getMoodColor each frame (t=0.02 lerp)
 *   - On beat/tatum peak: lerp toward getBeatFlashColor
 *   - Particles spawn at getBeatFlashColor
 *   - Ripple rings: getBeatFlashColor
 *
 * Exports: build, getGroup, update, onBeat, onTatum, onBar
 */

import * as THREE from 'three';
import { state, BAR_COUNT } from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor,
  oklchToThreeColor, lerpOKLCH, oklchToRGB,
} from './color.js';
import { clamp01 } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const INNER_R          = 1.3;
const CAM_Z_RADIAL     = 7.0;
const M1_PARTICLE_POOL = 50;

// ─── Module state ─────────────────────────────────────────────────────────────

let barGroup    = null;
const barMeshes = [];       // 80 BoxGeometry Mesh
const m1Particles = [];     // { mesh, vx, vy, vz, born, life, oklch }
const m1Ripples   = [];     // { mesh, born }

// Per-bar current OKLCH — smoothly drift toward target each frame
const barColors = Array.from({ length: BAR_COUNT }, () => [0.72, 0.14, 195]);

// Reusable Three.js Color — avoid per-frame allocation
const _c1 = new THREE.Color();

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene) {
  barGroup = new THREE.Group();
  scene.add(barGroup);

  // Shared bar geometry — pivot translated to base so scale.y grows outward
  const geo = new THREE.BoxGeometry(0.07, 1, 0.07);
  geo.translate(0, 0.5, 0);

  for (let i = 0; i < BAR_COUNT; i++) {
    const mat  = new THREE.MeshBasicMaterial({ color: new THREE.Color() });
    const mesh = new THREE.Mesh(geo, mat);
    barMeshes.push(mesh);
    barGroup.add(mesh);
  }

  // Particle pool
  const sGeo = new THREE.SphereGeometry(0.07, 6, 4);
  for (let i = 0; i < M1_PARTICLE_POOL; i++) {
    const mat  = new THREE.MeshBasicMaterial({ color: new THREE.Color(), transparent: true, opacity: 1 });
    const mesh = new THREE.Mesh(sGeo, mat);
    mesh.visible = false;
    barGroup.add(mesh);
    m1Particles.push({ mesh, vx: 0, vy: 0, vz: 0, born: 0, life: 500, oklch: [0.88, 0.22, 85] });
  }

  // Tatum ripple ring pool
  const rGeo = new THREE.TorusGeometry(1, 0.012, 6, 64);
  for (let i = 0; i < 8; i++) {
    const mat  = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0 });
    const mesh = new THREE.Mesh(rGeo, mat);
    mesh.visible = false;
    barGroup.add(mesh);
    m1Ripples.push({ mesh, born: -9999 });
  }
}

export function getGroup() { return barGroup; }

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const MAX_H   = 3.0 * (0.5 + state.smoothEnergy * 0.5) * state.smoothSegLengthMult;
  const thickSc = 1.0 + state.barThickBoost * 0.14;

  // Beat envelope — peak right after beat, fades over one beat duration
  const beatDurMs  = (60 / state.tempo) * 1000;
  const beatPhase  = Math.min(1, (ts - state.lastBeatTime) / beatDurMs);
  const pulseFactor = Math.exp(-beatPhase * 4) * state.smoothEnergy;

  // Compute mood + flash colors once per frame
  const mood  = getMoodColor(state.smoothEnergy, state.smoothValence);
  const flash = getBeatFlashColor(mood);

  for (let i = 0; i < BAR_COUNT; i++) {
    const angle = (i / BAR_COUNT) * Math.PI * 2;
    const h     = Math.max(0.02, state.bars[i] * MAX_H * (1 + pulseFactor * 0.3));

    const mesh = barMeshes[i];
    mesh.position.set(Math.cos(angle) * INNER_R, Math.sin(angle) * INNER_R, 0);
    mesh.rotation.z = angle - Math.PI * 0.5;
    mesh.scale.set(thickSc, h, thickSc);

    // Target color: blend toward flash during beat peaks and tatum flicker
    const flashWeight = clamp01(pulseFactor * 0.85 + state.tatumFlicker * state.bars[i] * 0.55);
    const target = lerpOKLCH(mood, flash, flashWeight);

    // Smooth per-bar color drift (t=0.02 → ~1 second to 70% convergence)
    barColors[i] = lerpOKLCH(barColors[i], target, 0.02);

    oklchToThreeColor(barColors[i][0], barColors[i][1], barColors[i][2], _c1);
    mesh.material.color.copy(_c1);
  }

  // ── Ripple rings ───────────────────────────────────────────────────────────
  const now = performance.now();
  for (const rip of m1Ripples) {
    if (!rip.mesh.visible) continue;
    const age = now - rip.born;
    if (age > 500) { rip.mesh.visible = false; continue; }
    const t = age / 500;
    rip.mesh.scale.setScalar(INNER_R + MAX_H * 0.9 * (1 - Math.pow(1 - t, 2)));
    rip.mesh.material.opacity = Math.pow(1 - t, 1.6) * 0.85;
    // Rings flash at beat color, fade toward mood as they expand
    const ringColor = lerpOKLCH(flash, mood, t * 0.7);
    oklchToThreeColor(ringColor[0], ringColor[1], ringColor[2], _c1);
    rip.mesh.material.color.copy(_c1);
  }

  // ── Particles ──────────────────────────────────────────────────────────────
  for (const p of m1Particles) {
    if (!p.mesh.visible) continue;
    const age = now - p.born;
    if (age > p.life) { p.mesh.visible = false; continue; }
    const t = age / p.life;
    p.mesh.position.x += p.vx * (1 - t * 0.5);
    p.mesh.position.y += p.vy * (1 - t * 0.5);
    p.mesh.position.z += p.vz;
    p.mesh.material.opacity = Math.pow(1 - t, 1.5) * 0.95;
    // Fade from spawn color toward mood over lifetime
    const pColor = lerpOKLCH(p.oklch, mood, t * 0.6);
    oklchToThreeColor(pColor[0], pColor[1], pColor[2], _c1);
    p.mesh.material.color.copy(_c1);
  }

  // ── Camera ─────────────────────────────────────────────────────────────────
  camera.position.z += (CAM_Z_RADIAL - state.beatFlash * 0.5 - camera.position.z) * 0.06;
  camera.lookAt(0, 0, 0);
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  const count  = Math.round(20 + state.smoothEnergy * 10);
  const mood   = getMoodColor(state.smoothEnergy, state.smoothValence);
  const flash  = getBeatFlashColor(mood);
  let spawned  = 0;

  for (const p of m1Particles) {
    if (p.mesh.visible || spawned >= count) continue;
    const angle = Math.random() * Math.PI * 2;
    const r     = INNER_R + Math.random() * 0.3;
    const spd   = (0.025 + Math.random() * 0.07) * state.smoothEnergy;
    p.mesh.position.set(Math.cos(angle) * r, Math.sin(angle) * r, (Math.random() - 0.5) * 0.4);
    p.vx   = Math.cos(angle) * spd;
    p.vy   = Math.sin(angle) * spd;
    p.vz   = (Math.random() - 0.5) * 0.015;
    p.born = performance.now();
    p.life = 420 + Math.random() * 180;
    // Spawn at beat flash color with slight hue variation per particle
    const hueVar = (Math.random() - 0.5) * 20;
    p.oklch = [flash[0], flash[1], (flash[2] + hueVar + 360) % 360];
    p.mesh.visible = true;
    spawned++;
  }
}

export function onTatum() {
  const rip = m1Ripples.find(r => !r.mesh.visible);
  if (!rip) return;
  rip.born = performance.now();
  rip.mesh.scale.setScalar(1.3);
  rip.mesh.visible = true;
}

export function onBar() {
  // barThickBoost is set in core's onBar(); no extra action needed here
}
