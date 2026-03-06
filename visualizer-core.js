/**
 * visualizer-core.js — Three.js setup, render loop, and mode orchestrator
 *
 * Owns: WebGLRenderer, Scene, Camera, EffectComposer/UnrealBloomPass
 *       Mode switching, DOM refs, analysis event dispatch
 *
 * Imports all 5 mode modules and calls:
 *   mode.build(scene)   — once on init
 *   mode.getGroup()     — to control visibility
 *   mode.update(ts, dt, camera) — every playing frame
 *   mode.onBeat/Tatum/Bar/Segment(...) — on analysis events
 *
 * Exported API (re-exported by visualizer.js shim):
 *   initVisualizer(canvas)
 *   setAudioFeatures({ tempo, energy, valence })
 *   setAlbumArt(url)
 *   setProgress(ms)
 *   setMode('playing' | 'idle' | 'none')
 *   startRender() / stopRender()
 */

import * as THREE from 'three';
import { EffectComposer }  from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }      from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }      from 'three/addons/postprocessing/OutputPass.js';
import { getCurrentAnalysisPosition } from './spotify.js';

import { state, BAR_COUNT } from './visualizer-state.js';
import { clamp01 }           from './visualizer-utils.js';
import { notifyTrackChange, getMoodColor, oklchToCSS } from './color.js';

import * as mode1 from './visualizer-mode1.js';
import * as mode2 from './visualizer-mode2.js';
import * as mode3 from './visualizer-mode3.js';
import * as mode4 from './visualizer-mode4.js';
import * as mode5 from './visualizer-mode5.js';
import * as mode6 from './visualizer-mode6.js';

// ─── Mode registry ────────────────────────────────────────────────────────────

const MODES      = [mode1, mode2, mode3, mode4, mode5, mode6];
const MODE_KEYS  = ['radial', 'tunnel', 'sphere', 'galaxy', 'terrain', 'drive'];
const MODE_NAMES = ['Radial', 'Tunnel', 'Sphere', 'Galaxy', 'Terrain', 'Drive'];

let vizModeIndex = 0;
let vizMode      = 'radial';

// ─── Three.js core ────────────────────────────────────────────────────────────

let renderer, scene, camera, composer, bloomPass;
let rafId  = null;
let prevTs = 0;
let appMode = 'none'; // 'none' | 'idle' | 'playing'

// ─── DOM refs ─────────────────────────────────────────────────────────────────

let albumArtWrapper = null;
let albumArtImg     = null;
let modeBtnEl       = null;
let modeLabelEl     = null;
let controlsEl      = null;
let modeToastEl     = null;
let modeOverlayEl   = null;
let modeToastTimer  = null;

// ─── INIT ─────────────────────────────────────────────────────────────────────

export function initVisualizer(canvasEl) {
  // ── Renderer ──────────────────────────────────────────────────────────────
  renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping         = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setClearColor(0x000000, 0); // transparent — CSS bg-blur shows through

  // ── Scene ─────────────────────────────────────────────────────────────────
  scene = new THREE.Scene();

  // ── Camera ────────────────────────────────────────────────────────────────
  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 800);
  camera.position.set(0, 0, 7);
  camera.lookAt(0, 0, 0);

  // ── Post-processing ───────────────────────────────────────────────────────
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    1.4,   // strength — updated per frame from smoothEnergy
    0.55,  // radius
    0.08   // threshold — low so all bright objects glow
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // ── Build all mode geometries ─────────────────────────────────────────────
  for (const mode of MODES) mode.build(scene, camera);

  // All groups start hidden
  for (const mode of MODES) {
    const g = mode.getGroup();
    if (g) g.visible = false;
  }

  // ── Resize handler ────────────────────────────────────────────────────────
  window.addEventListener('resize', () => {
    const W = window.innerWidth, H = window.innerHeight;
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    renderer.setSize(W, H);
    composer.setSize(W, H);
    bloomPass.resolution.set(W, H);
  });

  // ── DOM refs ──────────────────────────────────────────────────────────────
  albumArtWrapper = document.getElementById('album-art-wrapper');
  albumArtImg     = document.getElementById('album-art-img');
  modeBtnEl       = document.getElementById('mode-btn');
  modeLabelEl     = document.getElementById('mode-label');
  controlsEl      = document.getElementById('controls');
  modeToastEl     = document.getElementById('mode-toast');
  modeOverlayEl   = document.getElementById('mode-overlay');

  // ── Controls ──────────────────────────────────────────────────────────────
  if (modeBtnEl) modeBtnEl.addEventListener('click', toggleVizMode);
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey) toggleVizMode();
  });
}

// ─── Mode toggle ──────────────────────────────────────────────────────────────

function toggleVizMode() {
  const nextIndex = (vizModeIndex + 1) % MODE_KEYS.length;
  const nextMode  = MODE_KEYS[nextIndex];

  if (modeOverlayEl) {
    modeOverlayEl.style.opacity = '0.85';
    setTimeout(() => {
      vizModeIndex = nextIndex;
      vizMode      = nextMode;
      applyVizMode();
      if (modeOverlayEl) modeOverlayEl.style.opacity = '0';
    }, 180);
  } else {
    vizModeIndex = nextIndex;
    vizMode      = nextMode;
    applyVizMode();
  }
}

function applyVizMode() {
  const isPlaying = appMode === 'playing';

  // Show only the active mode's group
  for (let i = 0; i < MODES.length; i++) {
    const g = MODES[i].getGroup();
    if (g) g.visible = isPlaying && (MODE_KEYS[i] === vizMode);
  }

  // Terrain and Drive modes need fog; all others clear it
  scene.fog = (isPlaying && vizMode === 'terrain')
    ? new THREE.FogExp2(0x000000, 0.011)
    : (isPlaying && vizMode === 'drive')
    ? new THREE.Fog(0x0a0014, 40, 180)
    : null;

  // Drive mode: show/hide CSS vignette overlay
  if (mode6.onActivate && mode6.onDeactivate) {
    if (isPlaying && vizMode === 'drive') mode6.onActivate();
    else                                  mode6.onDeactivate();
  }

  if (modeLabelEl) modeLabelEl.textContent = MODE_NAMES[vizModeIndex];

  showModeToast(MODE_NAMES[vizModeIndex]);

  // Reset analysis crossing indices so no ghost events fire on switch
  state.lastBeatIndex = state.lastTatumIndex = state.lastBarIndex = state.lastSegmentIndex = -1;
}

function showModeToast(name) {
  if (!modeToastEl) return;
  modeToastEl.textContent   = name;
  modeToastEl.style.opacity = '1';
  clearTimeout(modeToastTimer);
  modeToastTimer = setTimeout(() => { modeToastEl.style.opacity = '0'; }, 2000);
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function setAudioFeatures(features) {
  if (!features) return;
  state.tempo         = features.tempo         || 120;
  state.energy        = features.energy        ?? 0.7;
  state.valence       = features.valence       ?? 0.5;
  state.danceability  = features.danceability  ?? 0.5;
  state.key           = features.key           ?? -1;
  state.mode          = features.mode          ?? 1;
  state.timeSignature = features.timeSignature ?? 4;
  state.loudness      = features.loudness      ?? -7;
  // Trigger 3-second OKLCH color cross-fade to new track's mood
  notifyTrackChange();
}

export function setAlbumArt(url) {
  if (!url || url === albumArtImg?.src) return;
  if (albumArtImg) {
    albumArtImg.src = url;
    if (albumArtWrapper) albumArtWrapper.style.display = 'flex';
  }
}

export function setProgress(ms) {
  state.progressMs     = ms;
  state.progressAnchor = performance.now();
}

export function setMode(newMode) {
  appMode = newMode;
  const isPlaying = newMode === 'playing';

  if (albumArtWrapper) albumArtWrapper.style.display = isPlaying ? 'flex' : 'none';
  if (controlsEl)      controlsEl.style.display      = isPlaying ? 'flex' : 'none';

  if (isPlaying) {
    state.lastBeatIndex = state.lastTatumIndex = state.lastBarIndex = state.lastSegmentIndex = -1;
    state.lastBeatTime  = performance.now();
    applyVizMode();
  } else {
    for (const mode of MODES) {
      const g = mode.getGroup();
      if (g) g.visible = false;
    }
    scene.fog = null;
    if (mode6.onDeactivate) mode6.onDeactivate();
  }
}

// ─── Render loop ──────────────────────────────────────────────────────────────

export function startRender() {
  if (rafId) return;
  prevTs             = performance.now();
  state.lastBeatTime = performance.now();
  rafId = requestAnimationFrame(renderLoop);
}

export function stopRender() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
}

function renderLoop(ts) {
  rafId = requestAnimationFrame(renderLoop);
  const dt = Math.min(ts - prevTs, 64); // clamp: prevent huge jump after tab sleep
  prevTs = ts;

  if (appMode === 'idle') {
    renderIdle(ts);
  } else if (appMode === 'playing') {
    renderPlaying(ts, dt);
  }

  // Bloom strength tracks smoothEnergy; drive mode uses lower ceiling to avoid sun overbloom
  if (bloomPass) {
    if (appMode !== 'playing') {
      bloomPass.strength = 0.3;
    } else if (vizMode === 'drive') {
      bloomPass.strength = 0.4 + state.smoothEnergy * 0.6;
    } else {
      bloomPass.strength = 0.9 + state.smoothEnergy * 1.8;
    }
  }

  composer.render();
}

// ─── Idle ─────────────────────────────────────────────────────────────────────

function renderIdle(ts) {
  camera.position.x = Math.sin(ts * 0.00025) * 0.6;
  camera.position.y = Math.cos(ts * 0.00018) * 0.4;
  camera.lookAt(0, 0, 0);
}

// ─── Playing ──────────────────────────────────────────────────────────────────

function renderPlaying(ts, dt) {
  // ── Smooth audio values ──────────────────────────────────────────────────
  state.smoothEnergy  += (state.energy  - state.smoothEnergy)  * 0.04;
  state.smoothValence += (state.valence - state.smoothValence) * 0.04;
  state.smoothSegBrightness += (state.segBrightness - state.smoothSegBrightness) * 0.03;
  state.smoothSegFlatness   += (state.segFlatness   - state.smoothSegFlatness)   * 0.03;
  state.barHueShift         += (state.barHueShiftTarget - state.barHueShift)     * 0.06;
  state.smoothSegLengthMult += (state.segLengthMultTarget - state.smoothSegLengthMult) * 0.012;

  // ── Impulse decays ───────────────────────────────────────────────────────
  state.tatumFlicker  *= 0.72;
  state.beatFlash     *= 0.82;
  state.barThickBoost *= 0.84;
  state.artScaleTarget += (1.0 - state.artScaleTarget) * 0.10;
  state.artScale       += (state.artScaleTarget - state.artScale) * 0.30;

  // ── Analysis position ────────────────────────────────────────────────────
  const iProgress = state.progressMs + (ts - state.progressAnchor);
  const pos = getCurrentAnalysisPosition(iProgress);

  if (pos) {
    _checkCrossing('tatum',   pos.tatum,   3, onTatum);
    _checkCrossing('beat',    pos.beat,    3, onBeat);
    _checkCrossing('bar',     pos.bar,     2, onBar);
    _checkSegment(pos.segment);
  } else {
    // BPM fallback when audio analysis is unavailable (403/404)
    const beatMs  = (60 / state.tempo) * 1000;
    const elapsed = ts - state.lastBeatTime;
    if (elapsed >= beatMs) {
      state.lastBeatTime = ts - (elapsed % beatMs);
      onBeat(ts);
    }
  }

  // ── Bar spectrum decay ───────────────────────────────────────────────────
  const rest = state.smoothEnergy * 0.15;
  for (let i = 0; i < BAR_COUNT; i++) {
    state.bars[i]    = clamp01(state.bars[i] * 0.85 + rest * 0.15);
    state.barPeak[i] = state.barPeak[i] * 0.92;
  }

  // ── Album art beat pulse ─────────────────────────────────────────────────
  if (albumArtImg) {
    albumArtImg.style.transform = `scale(${state.artScale.toFixed(4)})`;
  }

  // ── Progress bar OKLCH mood color + beat flash ────────────────────────────
  const _mood = getMoodColor(state.smoothEnergy, state.smoothValence);
  const _pL   = Math.min(0.95, _mood[0] + state.beatFlash * 0.15);
  document.documentElement.style.setProperty(
    '--progress-color', oklchToCSS(_pL, _mood[1], _mood[2])
  );

  // ── Dispatch to active mode ──────────────────────────────────────────────
  MODES[vizModeIndex].update(ts, dt, camera);
}

// ─── Analysis crossing helpers ────────────────────────────────────────────────

function _checkCrossing(key, layer, jumpThresh, handler) {
  const lastKey = 'last' + key.charAt(0).toUpperCase() + key.slice(1) + 'Index';
  if (layer.index !== state[lastKey]) {
    const jumped = state[lastKey] >= 0 && Math.abs(layer.index - state[lastKey]) > jumpThresh;
    state[lastKey] = layer.index;
    if (!jumped) handler(performance.now());
  }
}

function _checkSegment(layer) {
  if (layer.index !== state.lastSegmentIndex) {
    state.lastSegmentIndex = layer.index;
    onSegment(layer.item);
  }
}

// ─── Analysis events ──────────────────────────────────────────────────────────

function onTatum(ts) {
  // Flicker ~30% of bars
  const amt = 0.28 + state.smoothEnergy * 0.32;
  for (let i = 0; i < BAR_COUNT; i++) {
    if (Math.random() < 0.30) state.bars[i] = Math.min(1, state.bars[i] + amt * Math.random());
  }
  state.tatumFlicker = 1.0;

  // Dispatch to active mode if it handles tatums
  const m = MODES[vizModeIndex];
  if (m.onTatum) m.onTatum();
}

function onBeat(ts) {
  for (let i = 0; i < BAR_COUNT; i++) {
    const nb    = i > 0 ? state.bars[i-1] * 0.25 : 0;
    const spike = state.smoothEnergy * (0.5 + Math.random() * 0.5) + nb;
    state.bars[i]    = Math.min(1, Math.max(state.bars[i], spike));
    state.barPeak[i] = Math.max(state.barPeak[i], state.bars[i]);
  }
  state.artScaleTarget = 1.0 + 0.08 * state.smoothEnergy;
  state.beatFlash      = 0.65 + state.smoothEnergy * 0.35;
  state.lastBeatTime   = performance.now();

  // Dispatch
  const m = MODES[vizModeIndex];
  if (m.onBeat) m.onBeat();
}

function onBar() {
  const dir = Math.random() < 0.5 ? -1 : 1;
  state.barHueShiftTarget = (state.barHueShiftTarget + dir * (30 + Math.random() * 30) + 360) % 360;
  state.barThickBoost     = 3.0 + state.smoothEnergy * 2.5;

  const m = MODES[vizModeIndex];
  if (m.onBar) m.onBar();
}

function onSegment(item) {
  if (!item) return;
  state.currentSegmentItem = item;
  const timbre = item.timbre ?? [];
  state.segBrightness     = clamp01(((timbre[1] ?? 0) + 150) / 300);
  state.segFlatness       = clamp01(((timbre[2] ?? 0) + 100) / 200);
  const loudNorm          = clamp01(((item.loudness_max ?? -15) + 40) / 40);
  state.segLengthMultTarget = 0.65 + loudNorm * 0.85;

  const m = MODES[vizModeIndex];
  if (m.onSegment) m.onSegment(item);
}
