/**
 * visualizer.js — Re-export shim
 *
 * main.js imports from this file. All logic now lives in the split modules:
 *   visualizer-core.js    — Three.js setup, render loop, mode orchestrator
 *   visualizer-state.js   — Shared mutable audio/impulse state
 *   visualizer-utils.js   — Noise, color helpers, math utils
 *   visualizer-mode1.js   — Radial bars
 *   visualizer-mode2.js   — Tunnel rings
 *   visualizer-mode3.js   — Morphing sphere
 *   visualizer-mode4.js   — Particle galaxy
 *   visualizer-mode5.js   — Terrain waves
 */

export {
  initVisualizer,
  setAudioFeatures,
  setAlbumArt,
  setProgress,
  setMode,
  startRender,
  stopRender,
} from './visualizer-core.js';
