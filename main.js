/**
 * main.js — App entry point. Wires auth, polling, and visualizer together.
 *
 * App States:
 *   'unauthenticated'  → show #auth-screen
 *   'idle'             → authenticated but nothing playing
 *   'playing'          → track is active, full visualizer
 */

import {
  initiateLogin,
  handleCallback,
  isAuthenticated,
  logout,
} from './auth.js';

import {
  startPolling,
  stopPolling,
  getAudioFeatures,
  getAudioAnalysis,
  setSyntheticAnalysis,
} from './spotify.js';

import {
  initVisualizer,
  setAudioFeatures,
  setAlbumArt,
  setProgress,
  setMode,
  startRender,
} from './visualizer.js';

import { initDashboard, toggleDashboard } from './dashboard.js';
import { state as vizState } from './visualizer-state.js';

// ─── DOM refs ──────────────────────────────────────────────────────────────────

const elAuthScreen   = document.getElementById('auth-screen');
const elIdleScreen   = document.getElementById('idle-screen');
const elTrackName    = document.getElementById('track-name');
const elArtistName   = document.getElementById('artist-name');
const elProgressBar  = document.getElementById('progress-bar-bg');
const elProgressFill = document.getElementById('progress-bar-fill');
const elBgBlur       = document.getElementById('bg-blur');
const elConnectBtn   = document.getElementById('connect-btn');
const elCanvas       = document.getElementById('visualizer-canvas');

// ─── App state ─────────────────────────────────────────────────────────────────

let currentAppState = null; // 'unauthenticated' | 'idle' | 'playing'
let currentTrackId = null;
let progressInterpolator = null;

// ─── State transitions ─────────────────────────────────────────────────────────

function setState(newState) {
  if (newState === currentAppState) return;
  currentAppState = newState;

  // Hide all screens first
  elAuthScreen.style.display  = 'none';
  elIdleScreen.style.display  = 'none';
  elProgressBar.style.display = 'none';

  switch (newState) {
    case 'unauthenticated':
      elAuthScreen.style.display = 'flex';
      setMode('none');
      stopProgressInterpolator();
      break;

    case 'idle':
      elIdleScreen.style.display = 'flex';
      setMode('idle');
      stopProgressInterpolator();
      elBgBlur.style.backgroundImage = '';
      break;

    case 'playing':
      elProgressBar.style.display = 'block';
      setMode('playing'); // shows albumArtWrapper + controls via visualizer-core
      break;
  }
}

// ─── Progress interpolation ────────────────────────────────────────────────────

let progressMs = 0;
let durationMs = 0;
let lastProgressUpdate = 0;

function startProgressInterpolator() {
  stopProgressInterpolator();
  progressInterpolator = setInterval(tickProgress, 250);
}

function stopProgressInterpolator() {
  if (progressInterpolator) {
    clearInterval(progressInterpolator);
    progressInterpolator = null;
  }
}

function tickProgress() {
  // Advance progress by real elapsed time since last poll
  const now = Date.now();
  const delta = now - lastProgressUpdate;
  if (delta > 0 && lastProgressUpdate > 0) {
    progressMs = Math.min(progressMs + 250, durationMs);
  }
  setProgress(progressMs);
  renderProgress();
}

function renderProgress() {
  if (durationMs <= 0) return;
  const pct = Math.min(100, (progressMs / durationMs) * 100);
  elProgressFill.style.width = pct + '%';
}

// ─── Poll handler ──────────────────────────────────────────────────────────────

async function onPlayerUpdate(playerState) {
  if (!playerState || !playerState.isPlaying) {
    setState('idle');
    return;
  }

  // Update progress sync data
  progressMs = playerState.progressMs;
  durationMs = playerState.durationMs;
  vizState.durationMs = playerState.durationMs;  // dashboard reads this
  lastProgressUpdate = Date.now();
  setProgress(progressMs);

  if (currentAppState !== 'playing') {
    setState('playing');
    startProgressInterpolator();
  }

  // Update track info
  elTrackName.textContent = playerState.trackName;
  elArtistName.textContent = playerState.artistName;

  // Album art
  if (playerState.albumArt) {
    setAlbumArt(playerState.albumArt);
    elBgBlur.style.backgroundImage = `url(${playerState.albumArt})`;
  }

  // Fetch audio features + analysis if track changed
  if (playerState.trackId !== currentTrackId) {
    currentTrackId = playerState.trackId;
    // Fire both in parallel; analysis may return null if endpoint is 403
    const [features, analysis] = await Promise.all([
      getAudioFeatures(playerState.trackId),
      getAudioAnalysis(playerState.trackId),
    ]);
    setAudioFeatures(features);
    // If Spotify's analysis endpoint is unavailable (403), build synthetic
    // beat/bar/tatum arrays from the track's tempo so the dashboard + visualizer
    // still get accurate timing data.
    if (!analysis && features?.tempo) {
      setSyntheticAnalysis(
        playerState.trackId,
        features.tempo,
        playerState.durationMs / 1000,
        features.timeSignature ?? 4,
      );
    }
  }
}

function onAuthError() {
  stopPolling();
  stopProgressInterpolator();
  logout();
  setState('unauthenticated');
}

// ─── Boot ──────────────────────────────────────────────────────────────────────

async function boot() {
  // Set up canvas + dashboard
  initVisualizer(elCanvas);
  startRender();
  initDashboard();

  // Connect button
  elConnectBtn.addEventListener('click', () => initiateLogin());

  // Dashboard button
  document.getElementById('dash-btn')?.addEventListener('click', toggleDashboard);

  // Handle OAuth callback
  const callbackHandled = await handleCallback();

  if (isAuthenticated() || callbackHandled) {
    setState('idle'); // optimistic; will update on first poll
    startPolling(onPlayerUpdate, onAuthError);
  } else {
    setState('unauthenticated');
  }
}

boot();
