/**
 * visualizer-mode3.js — Morphing Sphere
 *
 * IcosahedronGeometry(1.6, 4) with per-vertex displacement driven by:
 *   - 2-octave value noise (organic surface flow)
 *   - segment.pitches mapped by azimuthal angle
 *   - beat spike outward toward camera
 *   - tatum surface ripple
 *
 * Two meshes share the same geometry:
 *   sphereMesh     — MeshPhongMaterial, low-opacity solid fill
 *   sphereWireMesh — MeshBasicMaterial, wireframe overlay
 *
 * Colors driven by color.js OKLCH pipeline:
 *   - Solid fill: getMoodColor at reduced L (dim interior glow)
 *   - Wireframe: getMoodColor at full L, flashes toward getBeatFlashColor
 *   - On beat: hue shifts +20°, lerps back over 200ms via exponential decay
 *
 * Exports: build, getGroup, update, onBeat, onBar
 */

import * as THREE from 'three';
import { state } from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor,
  oklchToThreeColor, lerpOKLCH,
} from './color.js';
import { smoothNoise } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const SPHERE_BASE_R = 1.6;
const CAM_Z_SPHERE  = 6.0;

// ─── Module state ─────────────────────────────────────────────────────────────

let sphereGroup    = null;
let sphereMesh     = null;
let sphereWireMesh = null;
let sphereBasePos  = null;  // Float32Array — original flat vertex positions
let sphereBeatSpike = 0;    // impulse, decays ×0.88/frame

// Beat hue shift: +degrees on beat, decays exponentially back to 0
let sphereHueShift = 0;     // extra degrees added to mood H

// Reusable Three.js Colors
const _fillCol = new THREE.Color();
const _wireCol = new THREE.Color();
const _emissCol = new THREE.Color();

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene) {
  sphereGroup = new THREE.Group();
  scene.add(sphereGroup);

  const geo = new THREE.IcosahedronGeometry(SPHERE_BASE_R, 4);
  // Copy the base (undeformed) positions once
  sphereBasePos = geo.attributes.position.array.slice();

  // Solid low-opacity fill
  sphereMesh = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({
    color:       new THREE.Color(),
    emissive:    new THREE.Color(),
    transparent: true,
    opacity:     0.22,
    side:        THREE.DoubleSide,
  }));
  sphereGroup.add(sphereMesh);

  // Wireframe overlay — shares the same geometry so vertex updates propagate
  sphereWireMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    color:       new THREE.Color(),
    wireframe:   true,
    transparent: true,
    opacity:     0.88,
  }));
  sphereGroup.add(sphereWireMesh);
}

export function getGroup() { return sphereGroup; }

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const time    = ts * 0.0005;
  const pos     = sphereMesh.geometry.attributes.position.array;
  const pitches = state.currentSegmentItem?.pitches ?? null;
  const ampBase = 0.45 + state.smoothEnergy * 0.6;
  const spike   = sphereBeatSpike;

  for (let i = 0; i < pos.length; i += 3) {
    const ox = sphereBasePos[i], oy = sphereBasePos[i+1], oz = sphereBasePos[i+2];
    const origR = Math.sqrt(ox*ox + oy*oy + oz*oz) || 1;
    const nx = ox / origR, ny = oy / origR, nz = oz / origR;

    // 2-octave noise for organic, flowing surface
    const n1 = smoothNoise(nx * 2 + time,       ny * 2 + time * 0.7, nz * 2)              * 0.55;
    const n2 = smoothNoise(nx * 4 + time * 1.3, ny * 4,              nz * 4 + time * 0.9) * 0.25;
    let disp = (n1 + n2) * ampBase;

    // Pitch mapping by azimuthal angle around Y axis
    if (pitches) {
      const pIdx = Math.floor(((Math.atan2(nz, nx) / Math.PI + 1) * 0.5) * 12) % 12;
      disp += pitches[pIdx] * 0.28 * state.smoothEnergy;
    }

    // Tatum: fast surface ripple
    disp += state.tatumFlicker * 0.10 * Math.sin(ny * 8 + time * 5);

    // Beat spike: strongest toward +Z face (facing camera)
    disp += spike * state.smoothEnergy * (0.35 + nz * 0.65);

    pos[i]     = ox + nx * disp;
    pos[i + 1] = oy + ny * disp;
    pos[i + 2] = oz + nz * disp;
  }

  sphereMesh.geometry.attributes.position.needsUpdate = true;
  sphereMesh.geometry.computeVertexNormals();

  // Continuous rotation — speed reacts to energy and bar events
  const rotSpeed = 0.003 + state.smoothEnergy * 0.004 + state.barThickBoost * 0.008;
  sphereGroup.rotation.y += rotSpeed;
  sphereGroup.rotation.x += rotSpeed * 0.3;

  // Beat spike decay
  sphereBeatSpike *= 0.88;

  // Hue shift decay: exponential back to 0 (~200ms tau)
  sphereHueShift *= Math.exp(-dt / 200);

  // ── OKLCH colors ───────────────────────────────────────────────────────────
  const mood = getMoodColor(state.smoothEnergy, state.smoothValence);
  const [mL, mC, mH] = mood;
  const shiftedH = (mH + sphereHueShift + 360) % 360;

  // Solid fill: dark interior — use reduced L for a dim subsurface glow
  const fillL = mL * (0.28 + state.smoothEnergy * 0.18);
  oklchToThreeColor(fillL, mC * 0.9, shiftedH, _fillCol);
  sphereMesh.material.color.copy(_fillCol);

  // Emissive: very faint to add depth
  oklchToThreeColor(fillL * 0.5, mC * 0.5, shiftedH, _emissCol);
  sphereMesh.material.emissive.copy(_emissCol);

  // Wireframe: full mood L, flashes toward getBeatFlashColor on beat
  const flash    = getBeatFlashColor([mL, mC, shiftedH]);
  const wireColor = lerpOKLCH([mL, mC, shiftedH], flash, state.beatFlash * 0.7);
  oklchToThreeColor(wireColor[0], wireColor[1], wireColor[2], _wireCol);
  sphereWireMesh.material.color.copy(_wireCol);

  // Camera
  camera.position.z += (CAM_Z_SPHERE - state.beatFlash * 0.5 - camera.position.z) * 0.06;
  camera.lookAt(0, 0, 0);
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  sphereBeatSpike = 0.9 + state.smoothEnergy * 0.5;
  // Hue jump on beat: +20° toward complementary, decays back in ~200ms
  sphereHueShift += 20 + state.smoothEnergy * 15;
}

export function onBar() {
  // barThickBoost rotation boost is read directly from state in update()
}
