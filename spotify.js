/**
 * spotify.js — Spotify API polling and data fetching
 *
 * Exports:
 *   startPolling(onUpdate, onError)           → begins 3s poll loop
 *   stopPolling()                             → clears the interval
 *   getAudioFeatures(trackId)                 → fetches (cached) audio features
 *   getAudioAnalysis(trackId)                 → fetches (cached) audio analysis
 *   getCurrentAnalysisPosition(progressMs)    → { beat, tatum, bar, segment }
 *                                               each: { index, item }
 *
 * onUpdate is called with a PlayerState object or null (nothing playing).
 * onError is called with 'AUTH_ERROR' when a 401 is received.
 */

import { getAccessToken } from './auth.js';

const POLL_INTERVAL_MS = 3000;
const BASE = 'https://api.spotify.com/v1';

// Per-track caches
const featuresCache      = new Map(); // trackId → features
const analysisCache      = new Map(); // trackId → analysis (real or synthetic)
const analysisUnavailable = new Set(); // trackIds where API returned 403/404 — skip retries

// The analysis for the track that is currently playing (set by getAudioAnalysis)
let currentAnalysis = null;

let pollTimer = null;

// ─── Internal fetch helper ────────────────────────────────────────────────────

async function spotifyFetch(path, token) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res;
}

// ─── Audio features ───────────────────────────────────────────────────────────

/**
 * Returns audio features for a track ID.
 * Falls back to simulated values if the endpoint fails.
 */
export async function getAudioFeatures(trackId) {
  if (featuresCache.has(trackId)) return featuresCache.get(trackId);

  const token = await getAccessToken();
  if (!token) return fallbackFeatures();

  try {
    const res = await spotifyFetch(`/audio-features/${trackId}`, token);

    if (res.status === 200) {
      const data = await res.json();
      const features = {
        tempo:         data.tempo          || 120,
        energy:        data.energy         ?? 0.7,
        valence:       data.valence        ?? 0.5,
        danceability:  data.danceability   ?? 0.5,
        key:           data.key            ?? -1,
        mode:          data.mode           ?? 1,
        timeSignature: data.time_signature ?? 4,
        loudness:      data.loudness       ?? -7,
      };
      featuresCache.set(trackId, features);
      return features;
    }
  } catch (_) { /* network error — fall through */ }

  const fb = fallbackFeatures();
  featuresCache.set(trackId, fb);
  return fb;
}

function fallbackFeatures() {
  return { tempo: 120, energy: 0.7, valence: 0.5, danceability: 0.5 };
}

// ─── Audio analysis ───────────────────────────────────────────────────────────

/**
 * Fetches the full audio analysis for a track and caches it.
 * Sets it as the current analysis so getCurrentAnalysisPosition can use it.
 * Returns null if unavailable (deprecated endpoint, 403, network error).
 */
export async function getAudioAnalysis(trackId) {
  // Cache hit — includes synthetic analysis stored by setSyntheticAnalysis
  if (analysisCache.has(trackId)) {
    currentAnalysis = analysisCache.get(trackId);
    return currentAnalysis;
  }

  // Already know this endpoint is unavailable for this track — skip the round-trip
  if (analysisUnavailable.has(trackId)) {
    return null;
  }

  const token = await getAccessToken();
  if (!token) return null;

  console.log(`[AudioAnalysis] Fetching for track ${trackId}`);

  try {
    const res = await spotifyFetch(`/audio-analysis/${trackId}`, token);
    console.log(`[AudioAnalysis] Status: ${res.status}`);

    if (res.status === 200) {
      const data = await res.json();
      const analysis = {
        beats:    data.beats    ?? [],
        tatums:   data.tatums   ?? [],
        bars:     data.bars     ?? [],
        segments: data.segments ?? [],
        sections: data.sections ?? [],
        track:    data.track    ?? null,
      };
      console.log('[AudioAnalysis] ✅ Real analysis loaded —', {
        beats: analysis.beats.length, tatums: analysis.tatums.length,
        bars:  analysis.bars.length,  segments: analysis.segments.length,
        sections: analysis.sections.length,
      });
      analysisCache.set(trackId, analysis);
      currentAnalysis = analysis;
      return analysis;
    }

    // 403 = deprecated on this plan; 404 = track not found in analysis DB
    if (res.status === 403 || res.status === 404) {
      console.warn(`[AudioAnalysis] ⚠️ ${res.status} — real analysis unavailable. ` +
                   `Call setSyntheticAnalysis() to generate BPM-based fallback.`);
      analysisUnavailable.add(trackId); // prevent retries; don't cache null
      currentAnalysis = null;
      return null;
    }

    console.warn(`[AudioAnalysis] Unexpected status ${res.status}`);
  } catch (err) {
    console.error('[AudioAnalysis] Network/parse error:', err);
  }

  return null;
}

// ─── Synthetic analysis (BPM fallback) ───────────────────────────────────────

/**
 * Builds synthetic beat/bar/tatum/segment arrays from tempo + duration.
 * Called by main.js when getAudioAnalysis() returns null (403 endpoint).
 * Stores the result in the analysis cache so subsequent calls return it directly.
 */
export function setSyntheticAnalysis(trackId, tempo, durationSec, timeSignature = 4) {
  const beatInt  = 60 / tempo;
  const tatumInt = beatInt / 2;
  const barInt   = beatInt * timeSignature;
  const segInt   = barInt * 4; // one "phrase" = 4 bars

  const beats = [], tatums = [], bars = [], segments = [], sections = [];

  for (let t = 0; t < durationSec - tatumInt * 0.5; t += tatumInt) {
    tatums.push({ start: t, duration: tatumInt, confidence: 0.8 });
  }
  for (let t = 0; t < durationSec - beatInt  * 0.5; t += beatInt) {
    beats.push({ start: t, duration: beatInt, confidence: 0.9 });
  }
  for (let t = 0; t < durationSec - barInt   * 0.5; t += barInt) {
    bars.push({ start: t, duration: barInt, confidence: 0.85 });
  }
  for (let t = 0; t < durationSec; t += segInt) {
    const dur = Math.min(segInt, durationSec - t);
    segments.push({
      start: t, duration: dur, confidence: 0.7,
      loudness_start: -10, loudness_max: -8, loudness_max_time: 0.05,
      pitches: Array.from({ length: 12 }, (_, i) => (i === 0 ? 0.9 : 0.1 + Math.random() * 0.3)),
      timbre:  Array(12).fill(0),
    });
  }
  sections.push({
    start: 0, duration: durationSec, confidence: 1.0,
    tempo, time_signature: timeSignature, key: -1, mode: 1, loudness: -7,
    tempo_confidence: 1.0, time_signature_confidence: 1.0,
  });

  const analysis = { beats, tatums, bars, segments, sections, track: sections[0] };
  analysisCache.set(trackId, analysis);
  currentAnalysis = analysis;
  console.log(`[AudioAnalysis] 🔧 Synthetic analysis built from ${tempo.toFixed(1)} BPM —`,
              `${beats.length} beats, ${bars.length} bars, ${tatums.length} tatums, ${segments.length} segs`);
  return analysis;
}

// ─── Analysis position lookup ─────────────────────────────────────────────────

/**
 * Returns the current beat, tatum, bar, and segment for a given playback
 * position. Uses the internally cached analysis for the current track.
 *
 * Returns null if no analysis is available.
 *
 * Each returned value is: { index: number, item: { start, duration, ... } }
 */
/** Returns the full cached analysis for the currently playing track (or null). */
export function getCurrentAnalysis() {
  return currentAnalysis;
}

export function getCurrentAnalysisPosition(progressMs) {
  if (!currentAnalysis) return null;

  const posSec = progressMs / 1000;

  return {
    beat:    binarySearch(currentAnalysis.beats,    posSec),
    tatum:   binarySearch(currentAnalysis.tatums,   posSec),
    bar:     binarySearch(currentAnalysis.bars,     posSec),
    segment: binarySearch(currentAnalysis.segments, posSec),
    section: binarySearch(currentAnalysis.sections, posSec),
  };
}

/**
 * Binary search: finds the last item whose `start` is <= posSec.
 * Returns { index, item } where item is the matched section object.
 */
function binarySearch(arr, posSec) {
  if (!arr || arr.length === 0) return { index: 0, item: null };

  // Before the first item — snap to index 0
  if (posSec < arr[0].start) return { index: 0, item: arr[0] };

  let lo = 0;
  let hi = arr.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid].start <= posSec) lo = mid;
    else hi = mid - 1;
  }

  return { index: lo, item: arr[lo] };
}

// ─── Currently playing ────────────────────────────────────────────────────────

async function fetchCurrentlyPlaying() {
  const token = await getAccessToken();
  if (!token) throw new Error('AUTH_ERROR');

  let res;
  try {
    res = await spotifyFetch('/me/player/currently-playing', token);
  } catch (err) {
    console.warn('Network error fetching currently-playing:', err);
    return null;
  }

  if (res.status === 204) return null;
  if (res.status === 401) throw new Error('AUTH_ERROR');
  if (!res.ok) {
    console.warn('Unexpected status from currently-playing:', res.status);
    return null;
  }

  const data = await res.json();
  if (!data || !data.item) return null;

  const track = data.item;
  return {
    trackId:    track.id,
    trackName:  track.name,
    artistName: track.artists.map((a) => a.name).join(', '),
    albumArt:   track.album.images[0]?.url ?? null,
    progressMs: data.progress_ms ?? 0,
    durationMs: track.duration_ms ?? 0,
    isPlaying:  data.is_playing ?? false,
  };
}

// ─── Poll loop ────────────────────────────────────────────────────────────────

export function startPolling(onUpdate, onError) {
  tick(onUpdate, onError);
  pollTimer = setInterval(() => tick(onUpdate, onError), POLL_INTERVAL_MS);
}

export function stopPolling() {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

async function tick(onUpdate, onError) {
  try {
    const state = await fetchCurrentlyPlaying();
    onUpdate(state);
  } catch (err) {
    if (err.message === 'AUTH_ERROR') {
      stopPolling();
      onError('AUTH_ERROR');
    }
  }
}
