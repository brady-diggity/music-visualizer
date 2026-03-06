/**
 * visualizer-mode6.js — Synthwave Drive
 *
 * Visual structure cloned from kbooz/riding-on-the-sunset (Three.js, 2016):
 *   https://github.com/kbooz/riding-on-the-sunset
 *
 * Scene elements (mirroring reference):
 *   grids.js   → 3 × GridHelper, seamless scroll loop, hot-pink/red lines
 *   sun.js     → inner SphereGeometry (solid pink) + outer Fresnel-glow sphere
 *                (THREEx atmosphere material → replaced with custom ShaderMaterial)
 *   cubes.js   → 80 BoxGeometry EQ columns along X axis, base-pivoted, audio-scaled
 *   car.js     → wireframe box-primitive silhouette (OBJ Porsche → box primitives)
 *   lights.js  → AmbientLight(0x220022) + PointLight(0xffffff) above scene
 *   camera     → gentle sin/cos oscillation on X and Y axes
 *
 * Audio input replaced: Web Audio API FFT → Spotify data pipeline
 *   state.bars[80]      → bar column heights  (replaces audio.array[] directly)
 *   state.smoothEnergy  → grid brightness, bar scale, bloom
 *   state.smoothValence → sun hue (warm golden ↔ cold magenta)
 *   state.tempo         → grid scroll speed
 *   state.beatFlash     → sun pulse, bar tip flash, vignette spike
 *   state.tatumFlicker  → star twinkle
 *   state.barThickBoost → camera Z push
 *
 * Exports: build, getGroup, update, onBeat, onTatum, onBar, onSegment,
 *          onActivate, onDeactivate
 */

import * as THREE from 'three';
import { state }  from './visualizer-state.js';
import {
  getMoodColor, getBeatFlashColor, lerpOKLCH, oklchToRGB,
} from './color.js';
import { clamp01, lerp } from './visualizer-utils.js';

// ─── Constants ────────────────────────────────────────────────────────────────

// Grid (reference: size=3000, division=400 → same cell density at our scale)
const GRID_SIZE   = 100;     // world units per GridHelper side
const GRID_DIVS   = 28;      // subdivisions (100/28 ≈ 3.6 u/cell, reference 7.5 u/cell)
const N_GRIDS     = 3;       // three segments for seamless loop
const SCROLL_BASE = 25;      // base scroll speed (world units/s at 120 BPM)

// Sun (reference: inner SphereGeometry(40,27,27) + outer(45,27,27) at (100,80,-700))
const SUN_R_INNER = 12;      // inner solid sphere radius
const SUN_R_GLOW  = 17;      // outer fresnel-glow sphere radius
const SUN_Y       = 22;      // world height
const SUN_Z       = -180;    // depth along -Z

// EQ bars (reference: 80 CubeGeometry columns at z=-910, spread across X)
const N_BARS      = 80;      // must match BAR_COUNT in visualizer-state.js
const BAR_W       = 0.75;    // bar width and depth
const BARS_SPAN   = 78;      // total X span of bar row
const BARS_Z      = -52;     // z position of bar row (closer = more prominent in frame)
const BAR_MAX_H   = 28;      // maximum bar height (world units)

// Camera (reference: position.x=0, y=15, z=30 + sin/cos oscillation)
const CAM_Y       = 7;       // base camera height (lower = more grid visible in floor)
const CAM_Z       = 32;      // camera Z position (behind origin, looking at -Z)
const CAM_SWAY_X  = 2.5;     // max X oscillation amplitude (reference: cam.max_movement.x)
const CAM_SWAY_Y  = 1.4;     // max Y oscillation amplitude

// Stars / misc
const N_STARS     = 600;

// ─── Module state ─────────────────────────────────────────────────────────────

let driveGroup  = null;
let _scene      = null;    // stored for fog updates

// Grid
let grids       = [];      // THREE.GridHelper[]
let gridZ       = [];      // current Z positions

// Sun
let sunGroup    = null;
let sunInner    = null;    // inner MeshBasicMaterial sphere
let sunGlowMat  = null;    // outer ShaderMaterial (Fresnel glow)
let sunScaleT   = 1.0;     // target scale (beat pulse)
let sunScale    = 1.0;     // current scale (lerped)

// EQ bars (mirrors reference Cubes class)
let barMeshes   = [];
let barMats     = [];

// Wireframe car
let carGroup    = null;

// Stars
let starGeo     = null;
let starCol     = null;    // Float32Array (r,g,b per star)
let starBright  = null;    // Float32Array brightness per star

// Lights
let barLight    = null;    // mood-colored point light above bar row

// Vignette
let vigEl       = null;
let vigOpacity  = 0.35;
let vigTarget   = 0.35;

// Camera accumulator (mirrors reference params.camPos, incremented each frame)
let camAccX     = 0;
let camAccY     = 0;
let camPushZ    = 0;       // bar-event Z push

// Time
let modeTime    = 0;

// ─── Build ────────────────────────────────────────────────────────────────────

export function build(scene, camera) {
  _scene     = scene;
  driveGroup = new THREE.Group();
  scene.add(driveGroup);

  _buildGrid();
  _buildSun();
  _buildBars();
  _buildCar();
  _buildStars();
  _buildLights();
  _buildVignette();
}

export function getGroup() { return driveGroup; }

// ── Grid (mirrors reference Grids class) ──────────────────────────────────────
// Reference builds 3 GridHelper(3000, 400, 0xff0000, 0xff0000) and scrolls them
// along -Z, recycling each when it crosses z≈0 (the camera area).
// Here we scroll +Z (toward camera) and recycle when grid passes behind camera.

function _buildGrid() {
  for (let i = 0; i < N_GRIDS; i++) {
    // Reference color: 0xff0000. We start with hot pink and update per-frame.
    const g = new THREE.GridHelper(GRID_SIZE, GRID_DIVS, 0xff1060, 0x550028);
    gridZ[i] = -(i * GRID_SIZE);   // stack grids in -Z: 0, -100, -200
    g.position.z = gridZ[i];
    driveGroup.add(g);
    grids.push(g);
  }
}

// ── Sun (mirrors reference Sun class) ─────────────────────────────────────────
// Reference: inner SphereGeometry(40) MeshBasicMaterial(0xff69cc)
//          + outer SphereGeometry(45) THREEx.createAtmosphereMaterial (fresnel glow)
// THREEx atmosphere → replaced with a custom Fresnel ShaderMaterial on BackSide sphere.

function _buildSun() {
  sunGroup = new THREE.Group();
  sunGroup.position.set(0, SUN_Y, SUN_Z);
  driveGroup.add(sunGroup);

  // Inner solid sphere — reference: MeshBasicMaterial({color: 0xff69cc})
  // fog:false so the sun is always visible regardless of fog density/distance
  sunInner = new THREE.Mesh(
    new THREE.SphereGeometry(SUN_R_INNER, 32, 32),
    new THREE.MeshBasicMaterial({ color: 0xff69cc, fog: false })
  );
  sunGroup.add(sunInner);

  // Outer atmosphere glow — reference: THREEx.createAtmosphereMaterial
  // Fresnel term: bright at silhouette, transparent at center (BackSide reads outside-in)
  sunGlowMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(1.0, 0.45, 0.85) },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vNormal  = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewDir   = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        // Fresnel: bright at grazing angle (silhouette) → dims toward center
        float rim    = pow(1.0 - abs(dot(vNormal, vViewDir)), 2.0);
        float alpha  = rim * 0.90;
        gl_FragColor = vec4(uColor * (0.8 + rim * 0.4), alpha);
      }
    `,
    transparent: true,
    depthWrite:  false,
    blending:    THREE.AdditiveBlending,
    side:        THREE.BackSide,
    fog:         false,   // glow always visible beyond fog
  });

  sunGroup.add(new THREE.Mesh(
    new THREE.SphereGeometry(SUN_R_GLOW, 32, 32),
    sunGlowMat
  ));
}

// ── EQ bars (mirrors reference Cubes class) ───────────────────────────────────
// Reference: 80 CubeGeometry(2, size, 5) bars spread along X at z=-910.
//   render(audio): scale.y = audio.array[k] / 30, clamped min 1, multiplied ×5.
// Here: state.bars[80] replaces audio.array[] directly (same 80-wide structure).

function _buildBars() {
  const step   = BARS_SPAN / (N_BARS - 1);
  const startX = -BARS_SPAN / 2;

  for (let i = 0; i < N_BARS; i++) {
    // Pivot geometry at base (y=0) so scale.y grows upward — same as reference
    const geo = new THREE.BoxGeometry(BAR_W, 1, BAR_W);
    geo.translate(0, 0.5, 0);   // shift geometry up so base sits at local y=0

    const mat = new THREE.MeshStandardMaterial({
      color:             new THREE.Color(0.8, 0.05, 0.35),
      emissive:          new THREE.Color(0.5, 0.02, 0.22),
      emissiveIntensity: 0.8,
      roughness:         0.3,
      metalness:         0.55,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(startX + i * step, 0, BARS_Z);
    driveGroup.add(mesh);
    barMeshes.push(mesh);
    barMats.push(mat);
  }
}

// ── Car (mirrors reference Car class) ─────────────────────────────────────────
// Reference: OBJLoader loading porsche.obj, wireframe: true, color: 0xff69b4.
// Adapted: box-primitive silhouette (no OBJ dependency), same wireframe pink aesthetic.

function _buildCar() {
  carGroup = new THREE.Group();
  carGroup.position.set(-1.5, 0, -22);   // slightly off-center, between camera and bars
  driveGroup.add(carGroup);

  const wMat = () => new THREE.MeshBasicMaterial({ color: 0xff69b4, wireframe: true });

  // Body
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.62, 4.8), wMat());
  body.position.y = 0.5;
  carGroup.add(body);

  // Roof
  const roof = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.48, 2.3), wMat());
  roof.position.set(0, 1.11, -0.08);
  carGroup.add(roof);

  // Windshield (flat plane, wireframe)
  const ws = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.02, 0.7), wMat());
  ws.position.set(0, 0.94, 1.10);
  ws.rotation.x = -0.35;
  carGroup.add(ws);

  // Wheels (4×)
  const wGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.2, 10);
  for (const [x, y, z] of [
    [-1.1, 0.36,  1.5],
    [ 1.1, 0.36,  1.5],
    [-1.1, 0.36, -1.5],
    [ 1.1, 0.36, -1.5],
  ]) {
    const w = new THREE.Mesh(wGeo, wMat());
    w.position.set(x, y, z);
    w.rotation.z = Math.PI / 2;
    carGroup.add(w);
  }
}

// ── Stars ─────────────────────────────────────────────────────────────────────

function _buildStars() {
  const pos  = new Float32Array(N_STARS * 3);
  starCol    = new Float32Array(N_STARS * 3);
  starBright = new Float32Array(N_STARS);

  for (let i = 0; i < N_STARS; i++) {
    pos[i*3]     = (Math.random() - 0.5) * 220;
    pos[i*3 + 1] = Math.random() * 80 + CAM_Y + 4;
    pos[i*3 + 2] = -(Math.random() * 180 + 10);
    starBright[i]= Math.random();
    starCol[i*3] = starCol[i*3+1] = starCol[i*3+2] = starBright[i];
  }

  starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  starGeo.setAttribute('color',    new THREE.BufferAttribute(starCol, 3));

  driveGroup.add(new THREE.Points(starGeo, new THREE.PointsMaterial({
    size:            0.32,
    vertexColors:    true,
    sizeAttenuation: true,
    transparent:     true,
    depthWrite:      false,
    blending:        THREE.AdditiveBlending,
  })));
}

// ── Lights (mirrors reference lights.js) ──────────────────────────────────────
// Reference: AmbientLight(0x404040) + PointLight(0xffffff, 1, 0) at (0,20,20).

function _buildLights() {
  // Ambient fill (reference: 0x404040; deepened to warm dark purple)
  driveGroup.add(new THREE.AmbientLight(0x220022, 0.55));

  // Key point light (reference: PointLight(0xffffff, 1, 0) at (0,20,20))
  const pt = new THREE.PointLight(0xffffff, 1.2, 0);
  pt.position.set(0, 28, 18);
  driveGroup.add(pt);

  // Mood-reactive fill above bar row (no reference equivalent — adds depth)
  barLight = new THREE.PointLight(0xff1060, 2.0, 140);
  barLight.position.set(0, 38, BARS_Z);
  driveGroup.add(barLight);
}

// ── Vignette ──────────────────────────────────────────────────────────────────

function _buildVignette() {
  vigEl = document.createElement('div');
  vigEl.id = 'mode6-vignette';
  Object.assign(vigEl.style, {
    position:      'fixed',
    inset:         '0',
    pointerEvents: 'none',
    zIndex:        '2',
    background:    'radial-gradient(ellipse at 50% 55%, transparent 30%, rgba(0,0,0,0.82) 100%)',
    opacity:       '0.35',
    transition:    'opacity 0.12s ease',
    display:       'none',
  });
  document.body.appendChild(vigEl);
}

// ─── Update ───────────────────────────────────────────────────────────────────

export function update(ts, dt, camera) {
  const dtSec  = dt / 1000;
  const energy = state.smoothEnergy;
  const valence= state.smoothValence;
  modeTime    += dtSec;

  // ── Mood colors ──────────────────────────────────────────────────────────
  const mood     = getMoodColor(energy, valence);
  const beatMood = getBeatFlashColor(mood);
  const flash    = state.beatFlash;

  // Blend toward beat color on flash, then extract RGB
  const blended  = flash > 0.05
    ? lerpOKLCH(mood, beatMood, Math.min(1, flash * 1.5))
    : mood;
  const [mR, mG, mB] = oklchToRGB(blended[0], blended[1], blended[2]);

  // Shift palette toward the reference's hot-pink/red/magenta range.
  // The reference hard-codes 0xff0000 (red) grids and 0xff69cc (pink) sun —
  // we keep that flavour while letting OKLCH mood modulate the saturation/hue slightly.
  const pinkR = Math.max(mR, 0.55 + energy * 0.25);   // floor R → warm/red
  const pinkG = mG * 0.35;                             // suppress green → saturated
  const pinkB = Math.max(mB, 0.30 + valence * 0.28);  // floor B → blue-pink at high valence

  // ── Grid scroll (mirrors reference Grids.render()) ───────────────────────
  // Reference: grids scroll -Z, recycle when near z=0.
  // Here: scroll +Z (toward camera at z=35), recycle when past camera.
  const bpmFactor   = Math.max(0.5, state.tempo / 120);
  const scrollSpeed = SCROLL_BASE * bpmFactor * (1.0 + energy * 0.4);

  for (let i = 0; i < N_GRIDS; i++) {
    gridZ[i] += scrollSpeed * dtSec;

    // When this segment has scrolled past the camera, recycle behind the farthest one
    if (gridZ[i] > CAM_Z + GRID_SIZE * 0.5) {
      let minZ = gridZ[0];
      for (let j = 1; j < N_GRIDS; j++) if (gridZ[j] < minZ) minZ = gridZ[j];
      gridZ[i] = minZ - GRID_SIZE;
    }

    grids[i].position.z = gridZ[i];

    // Update grid line colors per frame (reference used static 0xff0000;
    // here we tint from OKLCH mood shifted to pink/red range)
    const mat = grids[i].material;
    if (Array.isArray(mat)) {
      // mat[0] = center line, mat[1] = subdivision lines
      mat[0].color.setRGB(pinkR, pinkG * 0.4, pinkB * 0.55);
      mat[1].color.setRGB(pinkR * 0.32, 0.005, pinkB * 0.16);
    }
  }

  // ── Fog: update from core's existing THREE.Fog for drive mode ─────────────
  if (_scene && _scene.fog) {
    _scene.fog.color.setRGB(pinkR * 0.06, 0, pinkB * 0.06);
    _scene.fog.near = 40 + energy * 50;
    _scene.fog.far  = 200 + energy * 80;  // floor at 200 so bars never clip
  }

  // ── Sun (mirrors reference Sun, with valence-driven hue like old mode6) ───
  // Reference: static 0xff69cc pink. We add valence-driven warm/cool shift.
  const sunWarm  = [0.78, 0.21, 30];    // golden-orange (high valence)
  const sunCold  = [0.68, 0.23, 320];   // deep magenta  (low valence)
  const sunOKLCH = lerpOKLCH(sunCold, sunWarm, valence);
  const flashL   = Math.min(0.95, sunOKLCH[0] + flash * 0.15);
  const [sr, sg, sb] = oklchToRGB(flashL, sunOKLCH[1], sunOKLCH[2]);

  if (sunInner) sunInner.material.color.setRGB(sr, sg, sb);
  if (sunGlowMat) {
    sunGlowMat.uniforms.uColor.value.setRGB(sr * 0.85 + 0.12, sg * 0.5, sb * 0.9);
  }

  // Scale pulse on beat
  sunScaleT += (1.0 - sunScaleT) * 0.09;
  sunScale  += (sunScaleT - sunScale) * 0.16;
  if (sunGroup) sunGroup.scale.setScalar(sunScale);

  // ── EQ bars (mirrors reference Cubes.render(audio)) ──────────────────────
  // Reference: scale.y = (audio.array[k] / 30 < 1 ? 1 : audio.array[k]/30) * 5
  // Here: state.bars[i] ∈ [0,1] replaces (audio.array[k]/255)
  for (let i = 0; i < N_BARS; i++) {
    const v = state.bars[i];            // 0–1, driven by beat/tatum in visualizer-core

    // Mirror reference scaling: clamp min height, multiply by energy-scaled max
    const scaleY = Math.max(0.06, v * BAR_MAX_H * (0.4 + energy * 0.7));
    barMeshes[i].scale.y = scaleY;

    // Color: base mood-pink; tips flash toward white on beat (state.beatFlash × bar height)
    const tipFlash = flash * Math.min(1, v * 2.5);
    barMats[i].color.setRGB(
      lerp(pinkR * 0.55, 1.0, tipFlash),
      lerp(pinkG * 0.25, 0.85, tipFlash),
      lerp(pinkB * 0.45, 0.95, tipFlash)
    );
    barMats[i].emissive.setRGB(
      lerp(pinkR * 0.50, 0.9, tipFlash),
      lerp(pinkG * 0.20, 0.7, tipFlash),
      lerp(pinkB * 0.40, 0.8, tipFlash)
    );
    barMats[i].emissiveIntensity = 0.55 + energy * 0.55 + tipFlash * 0.9;
  }

  // Mood-reactive bar fill light
  if (barLight) {
    barLight.color.setRGB(pinkR, pinkG * 0.4, pinkB);
    barLight.intensity = 1.2 + energy * 1.8 + flash * 2.5;
  }

  // ── Stars ─────────────────────────────────────────────────────────────────
  for (let i = 0; i < N_STARS; i++) {
    starBright[i] = clamp01(starBright[i] + (Math.random() - 0.5) * 0.014);
    const b = starBright[i];
    starCol[i*3]     = lerp(pinkR * 0.25, 1.0,  b);
    starCol[i*3 + 1] = lerp(pinkG * 0.25, 0.88, b);
    starCol[i*3 + 2] = lerp(pinkB * 0.25, 1.0,  b);
  }
  starGeo.attributes.color.needsUpdate = true;

  // ── Impulse decays ────────────────────────────────────────────────────────
  camPushZ *= Math.exp(-dtSec * 4.5);
  vigTarget  += (0.35 - vigTarget)  * 0.04;
  vigOpacity += (vigTarget - vigOpacity) * 0.10;

  // ── Camera (mirrors reference sin/cos oscillation) ────────────────────────
  // Reference: params.camPos.x += cam.velocity.x each frame, then
  //   camera.position.x = cam.position.x + cam.max_movement.x * sin(camPos.x)
  // velocity.x ≈ 0.01, max_movement.x ≈ 3, velocity.y ≈ 0.008, max_movement.y ≈ 2
  const CAM_VEL_X = 0.28;
  const CAM_VEL_Y = 0.19;
  camAccX += CAM_VEL_X * dtSec;
  camAccY += CAM_VEL_Y * dtSec;

  camera.position.set(
    Math.sin(camAccX) * CAM_SWAY_X,
    CAM_Y + Math.cos(camAccY) * CAM_SWAY_Y,
    CAM_Z + camPushZ
  );
  camera.lookAt(0, 2, -100);
  camera.fov = 58 + energy * 5;
  camera.updateProjectionMatrix();

  // ── Vignette ──────────────────────────────────────────────────────────────
  if (vigEl) vigEl.style.opacity = vigOpacity.toFixed(3);
}

// ─── Analysis event handlers ──────────────────────────────────────────────────

export function onBeat() {
  // Sun scale pulse (reference had no explicit beat handling; we add it)
  sunScaleT = 1.07 + state.smoothEnergy * 0.05;
  // Vignette spike
  vigTarget = 0.58 + state.smoothEnergy * 0.22;
}

export function onTatum() {
  // Twinkle random subset of stars (reference tatum sparkle)
  const count = 10 + Math.floor(Math.random() * 8);
  for (let k = 0; k < count; k++) {
    starBright[Math.floor(Math.random() * N_STARS)] = 1.0;
  }
}

export function onBar() {
  // Camera Z push (mirrors reference camera z oscillation bump)
  camPushZ -= 1.4 + state.smoothEnergy * 0.8;
}

export function onSegment(item) {
  if (!item) return;
  // Nudge camera accumulator on high-confidence segments for subtle sway variation
  if ((item.confidence ?? 0) > 0.65 && Math.random() < 0.35) {
    camAccX += (Math.random() - 0.5) * 0.5;
  }
}

// ─── Lifecycle (show/hide CSS vignette with mode) ─────────────────────────────

export function onActivate()   { if (vigEl) vigEl.style.display = 'block'; }
export function onDeactivate() { if (vigEl) vigEl.style.display = 'none';  }
