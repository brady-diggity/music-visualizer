/**
 * visualizer-state.js — Shared mutable audio/impulse state
 *
 * Imported by visualizer-core.js, visualizer-utils.js, and all mode files.
 * All modules read and write directly to the `state` object so no prop-drilling
 * or circular dependency problems arise.
 */

export const BAR_COUNT = 80;

export const state = {
  // ── Raw audio features (set by setAudioFeatures) ──────────────────────────
  tempo:        120,
  energy:       0.7,
  valence:      0.5,
  danceability: 0.5,

  // ── Smoothed / interpolated audio values ──────────────────────────────────
  smoothEnergy:  0.7,
  smoothValence: 0.5,

  // ── Progress interpolation ─────────────────────────────────────────────────
  progressMs:     0,
  progressAnchor: 0,

  // ── Bar spectrum (Float32Array, length = BAR_COUNT) ───────────────────────
  bars:    new Float32Array(BAR_COUNT),
  barPeak: new Float32Array(BAR_COUNT),

  // ── Per-layer impulse state ───────────────────────────────────────────────
  tatumFlicker:  0,   // spikes on tatum, decays ×0.72/frame
  beatFlash:     0,   // spikes on beat,  decays ×0.82/frame
  barThickBoost: 0,   // spikes on bar,   decays ×0.84/frame

  // Album art beat pulse (driven by main visualizer loop)
  artScaleTarget: 1.0,
  artScale:       1.0,

  // ── Hue rotation (bar-event driven) ───────────────────────────────────────
  barHueShift:       0,
  barHueShiftTarget: 0,

  // ── Segment state ─────────────────────────────────────────────────────────
  segBrightness:       0.5,
  segFlatness:         0.5,
  smoothSegBrightness: 0.5,
  smoothSegFlatness:   0.5,
  segLengthMultTarget: 1.0,
  smoothSegLengthMult: 1.0,
  currentSegmentItem:  null,

  // ── Track metadata (from audio features / analysis) ──────────────────────
  key:           -1,   // Spotify pitch class (0=C … 11=B, -1=unknown)
  mode:           1,   // 0=minor, 1=major
  timeSignature:  4,   // beats per bar
  loudness:      -7,   // dB (track-level)
  durationMs:     0,   // track duration in ms

  // ── Analysis crossing tracking ────────────────────────────────────────────
  lastBeatIndex:    -1,
  lastTatumIndex:   -1,
  lastBarIndex:     -1,
  lastSegmentIndex: -1,
  lastBeatTime:     0,
};
