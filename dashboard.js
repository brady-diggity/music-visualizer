/**
 * dashboard.js — Real-time Audio Analysis Inspector
 *
 * Full-screen semi-transparent overlay (toggled with D key) that shows all
 * Spotify Audio Analysis data flowing through the song in real-time.
 *
 * Layout:
 *   TOP:    Timeline lanes (Sections / Bars / Beats / Tatums) — 30s window
 *   LEFT:   Pitch wheel (radar) + Timbre bars
 *   CENTER: Current section info + Active mappings table
 *   RIGHT:  Live numeric readouts (cockpit panel style)
 *
 * Exports: initDashboard(), toggleDashboard()
 */

import { state } from './visualizer-state.js';
import { getMoodColor, oklchToCSS } from './color.js';
import { getCurrentAnalysis, getCurrentAnalysisPosition } from './spotify.js';

// ─── Constants ────────────────────────────────────────────────────────────────

const PITCH_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const KEY_NAMES   = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const TL_WINDOW   = 30;   // seconds of timeline visible

const SECTION_PALETTE = [
  [240, 70], [280, 65], [210, 70], [195, 70],
  [170, 65], [140, 60], [30,  70], [10,  70],
];

// Mapping table rows definition
const MAPPING_ROWS = [
  { id: 'r-barh',   label: 'Bar Height',        source: 'beat.confidence',     trigger: 'beat' },
  { id: 'r-hue',    label: 'Bar Color Hue',      source: 'valence',             trigger: null   },
  { id: 'r-bloom',  label: 'Bloom Intensity',    source: 'energy',              trigger: null   },
  { id: 'r-pulse',  label: 'Pulse Scale',        source: 'beat',                trigger: 'beat' },
  { id: 'r-ring',   label: 'Tunnel Ring Shape',  source: 'segment.pitches avg', trigger: null   },
  { id: 'r-terr',   label: 'Terrain Amplitude',  source: 'loudness_max',        trigger: null   },
  { id: 'r-speed',  label: 'Particle Speed',     source: 'tempo',               trigger: null   },
  { id: 'r-sway',   label: 'Camera Sway',        source: 'bar',                 trigger: 'bar'  },
  { id: 'r-temp',   label: 'Color Temperature',  source: 'timbre[1]',           trigger: null   },
  { id: 'r-wave',   label: 'Wave Frequency',     source: 'tatum',               trigger: 'tatum'},
];

// ─── Module state ─────────────────────────────────────────────────────────────

let dashEl      = null;
let tlCanvas    = null;
let tlCtx       = null;
let pitchCanvas = null;
let pitchCtx    = null;

let dashVisible = false;
let dashRafId   = null;

// Timeline hover (click to inspect moment)
let tlHoverX    = -1;
let tlHoverSec  = null;  // hovered time offset, null = off

// Timbre bar DOM elements (T0–T11)
const timbreBars = [];  // { fill, label }

// Readout DOM elements
const readoutEls = {};  // key → { label, value }

// Mapping table row elements
const mappingRowEls = {}; // id → <tr>

// Section info elements
let secNumEl = null, secProgFillEl = null, secMetaEl = null, secNextEl = null;

// ─── Init ─────────────────────────────────────────────────────────────────────

export function initDashboard() {
  dashEl = document.getElementById('dashboard');
  if (!dashEl) return;

  // ── Timeline canvas ──────────────────────────────────────────────────────
  tlCanvas = document.getElementById('db-timeline');
  tlCtx    = tlCanvas?.getContext('2d');

  // Timeline mouse interaction (click to inspect)
  if (tlCanvas) {
    tlCanvas.addEventListener('mousemove', (e) => {
      const rect = tlCanvas.getBoundingClientRect();
      tlHoverX   = e.clientX - rect.left;
      const pct  = tlHoverX / tlCanvas.width - 0.5; // -0.5 to 0.5
      tlHoverSec = pct * TL_WINDOW;
    });
    tlCanvas.addEventListener('mouseleave', () => {
      tlHoverX = -1; tlHoverSec = null;
    });
  }

  // ── Pitch canvas ─────────────────────────────────────────────────────────
  pitchCanvas = document.getElementById('db-pitch');
  pitchCtx    = pitchCanvas?.getContext('2d');

  // ── Timbre bars ──────────────────────────────────────────────────────────
  const timbreWrap = document.getElementById('db-timbre');
  const TIMBRE_LABELS = [
    'T0 Loudness','T1 Brightness','T2 Attack','T3 Harmonics',
    'T4 Spectral','T5 Shape','T6 Env','T7 Tonal',
    'T8 Texture','T9 Depth','T10 Balance','T11 Warmth',
  ];
  for (let i = 0; i < 12; i++) {
    const row = document.createElement('div');
    row.className = 'db-timbre-row';

    const lbl = document.createElement('span');
    lbl.className   = 'db-timbre-label';
    lbl.textContent = TIMBRE_LABELS[i];

    const track = document.createElement('div');
    track.className = 'db-timbre-track';

    const neg = document.createElement('div');
    neg.className = 'db-timbre-neg';

    const pos = document.createElement('div');
    pos.className = 'db-timbre-pos';

    track.appendChild(neg);
    track.appendChild(pos);
    row.appendChild(lbl);
    row.appendChild(track);
    timbreWrap.appendChild(row);
    timbreBars.push({ neg, pos });
  }

  // ── Mapping table ─────────────────────────────────────────────────────────
  const tbody = document.getElementById('db-mapping-body');
  for (const row of MAPPING_ROWS) {
    const tr = document.createElement('tr');
    tr.id = row.id;
    tr.innerHTML = `
      <td class="db-map-param">${row.label}</td>
      <td class="db-map-source">${row.source}</td>
      <td class="db-map-value" id="${row.id}-val">—</td>
    `;
    tbody.appendChild(tr);
    mappingRowEls[row.id] = tr;
  }

  // ── Section info elements ─────────────────────────────────────────────────
  secNumEl      = document.getElementById('db-section-num');
  secProgFillEl = document.getElementById('db-section-progress');
  secMetaEl     = document.getElementById('db-section-meta');
  secNextEl     = document.getElementById('db-section-next');

  // ── Live readouts ─────────────────────────────────────────────────────────
  const readoutsWrap = document.getElementById('db-readouts');
  const READOUT_DEFS = [
    { key: 'tempo',   label: 'TEMPO',    unit: ' BPM' },
    { key: 'energy',  label: 'ENERGY',   unit: '' },
    { key: 'valence', label: 'VALENCE',  unit: '' },
    { key: 'loudness',label: 'LOUDNESS', unit: ' dB' },
    { key: 'key',     label: 'KEY',      unit: '' },
    { key: 'mode',    label: 'MODE',     unit: '' },
    { key: 'timesig', label: 'TIME SIG', unit: '' },
    { key: 'progress',label: 'PROGRESS', unit: '' },
    { key: 'beat',    label: 'BEAT #',   unit: '' },
    { key: 'segment', label: 'SEGMENT #',unit: '' },
    { key: 'tatum',   label: 'TATUM #',  unit: '' },
  ];
  for (const def of READOUT_DEFS) {
    const el = document.createElement('div');
    el.className = 'db-readout';
    el.innerHTML = `
      <span class="db-ro-label">${def.label}</span>
      <span class="db-ro-value" id="dbv-${def.key}">—${def.unit}</span>
    `;
    readoutsWrap.appendChild(el);
    readoutEls[def.key] = document.getElementById(`dbv-${def.key}`);
  }

  // ── D key toggle ─────────────────────────────────────────────────────────
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'd' || e.key === 'D') && !e.ctrlKey && !e.metaKey) {
      toggleDashboard();
    }
  });
}

export function toggleDashboard() {
  dashVisible = !dashVisible;
  if (!dashEl) return;
  dashEl.style.display = dashVisible ? 'flex' : 'none';

  if (dashVisible) {
    resizeCanvases();
    dashRafId = requestAnimationFrame(dashLoop);
  } else {
    if (dashRafId) { cancelAnimationFrame(dashRafId); dashRafId = null; }
  }
}

function resizeCanvases() {
  if (tlCanvas) {
    tlCanvas.width  = tlCanvas.clientWidth  * window.devicePixelRatio;
    tlCanvas.height = tlCanvas.clientHeight * window.devicePixelRatio;
    if (tlCtx) tlCtx.scale(window.devicePixelRatio, window.devicePixelRatio);
  }
  if (pitchCanvas) {
    const s = Math.min(pitchCanvas.clientWidth, pitchCanvas.clientHeight);
    pitchCanvas.width  = s * window.devicePixelRatio;
    pitchCanvas.height = s * window.devicePixelRatio;
    if (pitchCtx) pitchCtx.scale(window.devicePixelRatio, window.devicePixelRatio);
  }
}

// ─── Main dashboard render loop ───────────────────────────────────────────────

function dashLoop(ts) {
  dashRafId = requestAnimationFrame(dashLoop);

  const iProgress = state.progressMs + (performance.now() - state.progressAnchor);
  const analysis  = getCurrentAnalysis();
  const pos       = analysis ? getCurrentAnalysisPosition(iProgress) : null;
  const posSec    = iProgress / 1000;

  // Single OKLCH mood color for all sub-draws this tick
  const mood = getMoodColor(state.smoothEnergy, state.smoothValence);
  const [mL, mC, mH] = mood;

  // Update CSS mood-color variable (oklch() supported in modern browsers)
  dashEl.style.setProperty('--mood-color', oklchToCSS(mL, mC, mH));
  // Keep --mood-h for any legacy CSS still referencing it
  dashEl.style.setProperty('--mood-h', mH.toFixed(0));

  if (tlCtx)    drawTimeline(posSec, analysis);
  if (pitchCtx) drawPitchWheel(pos, mood);

  updateTimbre(pos, mood);
  updateSectionInfo(posSec, analysis, pos);
  updateMappingTable(pos, analysis, mood);
  updateReadouts(iProgress, pos, mood);
}

// ─── Timeline ─────────────────────────────────────────────────────────────────

function drawTimeline(posSec, analysis) {
  const W = tlCanvas.clientWidth;
  const H = tlCanvas.clientHeight;
  tlCtx.clearRect(0, 0, W, H);

  if (!analysis) {
    tlCtx.fillStyle = 'rgba(255,255,255,0.15)';
    tlCtx.font = '11px JetBrains Mono, monospace';
    tlCtx.textAlign = 'center';
    tlCtx.fillText('No audio analysis available', W / 2, H / 2);
    return;
  }

  const PX_PER_SEC = W / TL_WINDOW;
  const MID_X      = W / 2;

  function timeToX(t) { return MID_X + (t - posSec) * PX_PER_SEC; }
  function xToTime(x) { return posSec + (x - MID_X) / PX_PER_SEC; }

  // Lane definitions
  const lanes = [
    { key: 'sections', label: 'SECTIONS', arr: analysis.sections, y: 0,  h: 26, type: 'block' },
    { key: 'bars',     label: 'BARS',     arr: analysis.bars,     y: 26, h: 24, type: 'tick'  },
    { key: 'beats',    label: 'BEATS',    arr: analysis.beats,    y: 50, h: 34, type: 'tick'  },
    { key: 'tatums',   label: 'TATUMS',   arr: analysis.tatums,   y: 84, h: 36, type: 'tick'  },
  ];

  const LABEL_W = 56;

  for (const lane of lanes) {
    // Lane background
    tlCtx.fillStyle = 'rgba(255,255,255,0.015)';
    tlCtx.fillRect(LABEL_W, lane.y, W - LABEL_W, lane.h);

    // Bottom border
    tlCtx.strokeStyle = 'rgba(255,255,255,0.06)';
    tlCtx.lineWidth   = 1;
    tlCtx.beginPath();
    tlCtx.moveTo(0, lane.y + lane.h);
    tlCtx.lineTo(W, lane.y + lane.h);
    tlCtx.stroke();

    // Lane label
    tlCtx.fillStyle  = 'rgba(255,255,255,0.3)';
    tlCtx.font       = '9px JetBrains Mono, monospace';
    tlCtx.textAlign  = 'left';
    tlCtx.textBaseline = 'middle';
    tlCtx.fillText(lane.label, 4, lane.y + lane.h / 2);

    if (lane.type === 'block') {
      // Section blocks
      analysis.sections.forEach((sec, idx) => {
        const x1 = Math.max(LABEL_W, timeToX(sec.start));
        const x2 = Math.min(W, timeToX(sec.start + sec.duration));
        if (x2 < LABEL_W || x1 > W) return;

        const isCurrent = xToTime(MID_X) >= sec.start &&
                          xToTime(MID_X) <  sec.start + sec.duration;
        const [hue, sat] = SECTION_PALETTE[idx % SECTION_PALETTE.length];
        const lum = isCurrent ? 45 : 22;
        const alpha = isCurrent ? 0.85 : 0.45;
        tlCtx.fillStyle = `hsla(${hue},${sat}%,${lum}%,${alpha})`;
        tlCtx.fillRect(x1, lane.y + 2, x2 - x1, lane.h - 4);

        // Section label
        const tw = x2 - x1;
        if (tw > 20) {
          tlCtx.fillStyle = `rgba(255,255,255,${isCurrent ? 0.9 : 0.4})`;
          tlCtx.font      = `${isCurrent ? 'bold ' : ''}9px JetBrains Mono, monospace`;
          tlCtx.textAlign = 'center';
          tlCtx.fillText(`§${idx + 1}`, x1 + tw / 2, lane.y + lane.h / 2, tw - 4);
        }
      });

    } else {
      // Tick marks
      for (const item of lane.arr) {
        const x = timeToX(item.start);
        if (x < LABEL_W || x > W) continue;

        const conf = item.confidence ?? 0.5;
        const tickH = lane.h * (0.28 + conf * 0.65);

        // Current beat/tatum pops bright
        const isCurrent = Math.abs(x - MID_X) < 2 * PX_PER_SEC;
        const alpha = isCurrent ? 0.95 : 0.30 + conf * 0.35;
        tlCtx.strokeStyle = `rgba(255,255,255,${alpha})`;
        tlCtx.lineWidth   = isCurrent ? 1.5 : 0.8;

        tlCtx.beginPath();
        tlCtx.moveTo(x, lane.y + lane.h - tickH);
        tlCtx.lineTo(x, lane.y + lane.h);
        tlCtx.stroke();
      }
    }
  }

  // Playhead
  tlCtx.strokeStyle = 'rgba(255,255,255,0.9)';
  tlCtx.lineWidth   = 1;
  tlCtx.beginPath();
  tlCtx.moveTo(MID_X, 0);
  tlCtx.lineTo(MID_X, H);
  tlCtx.stroke();

  // Hover line + tooltip
  if (tlHoverX >= LABEL_W && tlHoverSec !== null) {
    const hx = tlHoverX;
    tlCtx.strokeStyle = 'rgba(255,255,100,0.5)';
    tlCtx.lineWidth   = 1;
    tlCtx.setLineDash([3, 3]);
    tlCtx.beginPath();
    tlCtx.moveTo(hx, 0);
    tlCtx.lineTo(hx, H);
    tlCtx.stroke();
    tlCtx.setLineDash([]);

    const hoverTime = posSec + tlHoverSec;
    const label     = `${hoverTime.toFixed(2)}s`;
    tlCtx.fillStyle  = 'rgba(255,255,100,0.8)';
    tlCtx.font       = '9px JetBrains Mono, monospace';
    tlCtx.textAlign  = hx > W * 0.75 ? 'right' : 'left';
    tlCtx.fillText(label, hx + (hx > W * 0.75 ? -4 : 4), 10);
  }

  // Time ruler ticks (every 1 second)
  tlCtx.fillStyle  = 'rgba(255,255,255,0.18)';
  tlCtx.font       = '8px JetBrains Mono, monospace';
  tlCtx.textAlign  = 'center';
  const startSecFloor = Math.ceil(posSec - TL_WINDOW / 2);
  const endSec        = posSec + TL_WINDOW / 2;
  for (let t = startSecFloor; t < endSec; t++) {
    const x = timeToX(t);
    if (x < LABEL_W || x > W) continue;
    if (t % 5 === 0) {
      tlCtx.fillStyle  = 'rgba(255,255,255,0.35)';
      tlCtx.fillText(formatSec(t), x, H - 3);
    }
    tlCtx.strokeStyle = `rgba(255,255,255,${t % 5 === 0 ? 0.2 : 0.06})`;
    tlCtx.lineWidth   = 0.5;
    tlCtx.beginPath();
    tlCtx.moveTo(x, 0);
    tlCtx.lineTo(x, 4);
    tlCtx.stroke();
  }
}

// ─── Pitch wheel ──────────────────────────────────────────────────────────────

function drawPitchWheel(pos, mood) {
  const W  = pitchCanvas.clientWidth;
  const H  = pitchCanvas.clientHeight;
  const cx = W / 2, cy = H / 2;
  const maxR = Math.min(W, H) * 0.36;

  pitchCtx.clearRect(0, 0, W, H);

  const pitches = pos?.segment?.item?.pitches ?? null;
  const [mL, mC, mH] = mood;

  // Reference rings
  for (let ring = 0.25; ring <= 1.01; ring += 0.25) {
    pitchCtx.strokeStyle = `rgba(255,255,255,${ring * 0.10})`;
    pitchCtx.lineWidth   = 0.5;
    pitchCtx.beginPath();
    for (let i = 0; i <= 12; i++) {
      const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(angle) * maxR * ring;
      const y = cy + Math.sin(angle) * maxR * ring;
      i === 0 ? pitchCtx.moveTo(x, y) : pitchCtx.lineTo(x, y);
    }
    pitchCtx.closePath();
    pitchCtx.stroke();
  }

  // Axes + labels
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
    pitchCtx.strokeStyle = 'rgba(255,255,255,0.08)';
    pitchCtx.lineWidth   = 0.5;
    pitchCtx.beginPath();
    pitchCtx.moveTo(cx, cy);
    pitchCtx.lineTo(cx + Math.cos(angle) * maxR, cy + Math.sin(angle) * maxR);
    pitchCtx.stroke();

    const lx = cx + Math.cos(angle) * (maxR + 11);
    const ly = cy + Math.sin(angle) * (maxR + 11);
    pitchCtx.fillStyle    = 'rgba(255,255,255,0.42)';
    pitchCtx.font         = '8px JetBrains Mono, monospace';
    pitchCtx.textAlign    = 'center';
    pitchCtx.textBaseline = 'middle';
    pitchCtx.fillText(PITCH_NAMES[i], lx, ly);
  }

  // Pitch polygon
  if (pitches) {
    pitchCtx.beginPath();
    for (let i = 0; i <= 12; i++) {
      const pi    = i % 12;
      const angle = (pi / 12) * Math.PI * 2 - Math.PI / 2;
      const r     = pitches[pi] * maxR;
      const x     = cx + Math.cos(angle) * r;
      const y     = cy + Math.sin(angle) * r;
      i === 0 ? pitchCtx.moveTo(x, y) : pitchCtx.lineTo(x, y);
    }
    pitchCtx.closePath();
    pitchCtx.fillStyle   = oklchToCSS(mL * 0.8, mC, mH, 0.22);
    pitchCtx.strokeStyle = oklchToCSS(Math.min(0.92, mL + 0.1), mC, mH);
    pitchCtx.lineWidth   = 1.5;
    pitchCtx.fill();
    pitchCtx.stroke();

    // Dots at each pitch vertex
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2 - Math.PI / 2;
      const r     = pitches[i] * maxR;
      const x     = cx + Math.cos(angle) * r;
      const y     = cy + Math.sin(angle) * r;
      pitchCtx.fillStyle = oklchToCSS(Math.min(0.95, mL + 0.15), mC * 0.9, mH);
      pitchCtx.beginPath();
      pitchCtx.arc(x, y, 2.5, 0, Math.PI * 2);
      pitchCtx.fill();
    }
  } else {
    pitchCtx.fillStyle    = 'rgba(255,255,255,0.15)';
    pitchCtx.font         = '9px JetBrains Mono, monospace';
    pitchCtx.textAlign    = 'center';
    pitchCtx.textBaseline = 'middle';
    pitchCtx.fillText('waiting…', cx, cy);
  }
}

// ─── Timbre bars ──────────────────────────────────────────────────────────────

function updateTimbre(pos, mood) {
  const timbre    = pos?.segment?.item?.timbre ?? null;
  const [mL, mC, mH] = mood;

  for (let i = 0; i < 12; i++) {
    const { neg, pos: posBar } = timbreBars[i];
    const val     = timbre ? timbre[i] : 0;
    const range   = i === 0 ? 250 : 150;
    const normPos = Math.min(1, Math.max(0, val / range));
    const normNeg = Math.min(1, Math.max(0, -val / range));

    posBar.style.width = `${normPos * 100}%`;
    neg.style.width    = `${normNeg * 100}%`;

    // Each timbre row gets a slightly rotated hue (30° per index → full spectrum over 12 rows)
    const posH = (mH + i * 30) % 360;
    const negH = (mH + i * 30 + 180) % 360;
    posBar.style.background = oklchToCSS(Math.min(0.88, mL + 0.05), mC, posH);
    neg.style.background    = oklchToCSS(Math.max(0.25, mL - 0.12), mC * 0.85, negH);
  }
}

// ─── Section info ─────────────────────────────────────────────────────────────

function updateSectionInfo(posSec, analysis, pos) {
  if (!analysis || !pos?.section?.item) {
    if (secNumEl)  secNumEl.textContent  = 'Section —';
    if (secMetaEl) secMetaEl.textContent = '';
    if (secNextEl) secNextEl.textContent = '';
    return;
  }

  const sec  = pos.section.item;
  const idx  = pos.section.index;
  const prog = Math.max(0, Math.min(1, (posSec - sec.start) / sec.duration));

  // Section number
  if (secNumEl) secNumEl.textContent = `Section ${idx + 1} / ${analysis.sections.length}`;

  // Mini progress bar
  if (secProgFillEl) secProgFillEl.style.width = `${(prog * 100).toFixed(1)}%`;

  // Metadata line
  const keyName  = sec.key >= 0 ? KEY_NAMES[sec.key] : '?';
  const modeName = sec.mode === 1 ? 'MAJ' : 'MIN';
  const bpm      = sec.tempo?.toFixed(0) ?? '?';
  const ts       = sec.time_signature ?? '?';
  const loud     = sec.loudness?.toFixed(1) ?? '?';
  if (secMetaEl) {
    secMetaEl.textContent = `${keyName} ${modeName}  ${bpm}BPM  ${ts}/4  ${loud}dB`;
  }

  // Time to next section
  const nextSec = analysis.sections[idx + 1];
  if (secNextEl) {
    if (nextSec) {
      const remaining = (nextSec.start - posSec).toFixed(1);
      secNextEl.textContent = `Next in ${remaining}s`;
    } else {
      secNextEl.textContent = 'Final section';
    }
  }
}

// ─── Mapping table ────────────────────────────────────────────────────────────

function updateMappingTable(pos, analysis, mood) {
  const seg = pos?.segment?.item;
  const [mL, mC, mH] = mood;

  // Compute row values
  const vals = {
    'r-barh':  (pos?.beat?.item?.confidence ?? 0).toFixed(3),
    'r-hue':   state.smoothValence.toFixed(3),
    'r-bloom': state.smoothEnergy.toFixed(3),
    'r-pulse': state.beatFlash > 0.3 ? '● BEAT' : '—',
    'r-ring':  seg?.pitches
                 ? (seg.pitches.reduce((a,b) => a+b, 0) / 12).toFixed(3)
                 : '—',
    'r-terr':  seg?.loudness_max?.toFixed(1) ?? '—',
    'r-speed': `${state.tempo.toFixed(0)} BPM`,
    'r-sway':  state.barThickBoost > 0.5 ? '● BAR' : '—',
    'r-temp':  seg?.timbre?.[1]?.toFixed(1) ?? '—',
    'r-wave':  state.tatumFlicker > 0.3 ? '● TATUM' : '—',
  };

  // Determine which triggers are firing
  const firing = {
    beat:  state.beatFlash     > 0.3,
    bar:   state.barThickBoost > 0.5,
    tatum: state.tatumFlicker  > 0.3,
  };

  for (const row of MAPPING_ROWS) {
    const tr    = mappingRowEls[row.id];
    const valEl = document.getElementById(`${row.id}-val`);
    if (!tr || !valEl) continue;

    valEl.textContent = vals[row.id] ?? '—';

    const lit = row.trigger && firing[row.trigger];
    tr.style.background   = lit ? oklchToCSS(mL * 0.55, mC * 0.8, mH, 0.35) : '';
    tr.style.borderColor  = lit ? oklchToCSS(mL,        mC,       mH, 0.50) : '';
    valEl.style.color     = lit ? oklchToCSS(Math.min(0.94, mL + 0.18), mC, mH) : '';
    valEl.style.fontWeight = lit ? 'bold' : '';
  }
}

// ─── Live readouts ────────────────────────────────────────────────────────────

function updateReadouts(iProgress, pos, mood) {
  const [mL, mC, mH] = mood;
  const set = (key, val) => {
    if (readoutEls[key]) readoutEls[key].textContent = val;
  };

  set('tempo',    `${state.tempo.toFixed(1)} BPM`);
  set('energy',   state.smoothEnergy.toFixed(3));
  set('valence',  state.smoothValence.toFixed(3));
  set('loudness', `${state.loudness.toFixed(1)} dB`);
  set('key',      state.key >= 0 ? KEY_NAMES[state.key] : '—');
  set('mode',     state.mode === 1 ? 'MAJOR' : 'MINOR');
  set('timesig',  `${state.timeSignature}/4`);
  set('progress', `${formatMs(iProgress)} / ${formatMs(state.durationMs)}`);
  set('beat',     pos?.beat?.index  != null ? `#${pos.beat.index + 1}`    : '—');
  set('segment',  pos?.segment?.index != null ? `#${pos.segment.index + 1}` : '—');
  set('tatum',    pos?.tatum?.index != null ? `#${pos.tatum.index + 1}`   : '—');

  // Pulse the beat readout when firing
  if (readoutEls.beat) {
    const beatColor = oklchToCSS(Math.min(0.95, mL + 0.2), mC, mH);
    readoutEls.beat.style.color      = state.beatFlash > 0.3 ? beatColor : '';
    readoutEls.beat.style.textShadow = state.beatFlash > 0.3
      ? `0 0 8px ${oklchToCSS(mL, mC, mH, 0.7)}`
      : '';
  }
  if (readoutEls.tatum) {
    readoutEls.tatum.style.color = state.tatumFlicker > 0.3
      ? oklchToCSS(Math.min(0.93, mL + 0.16), mC * 0.9, mH)
      : '';
  }
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function formatMs(ms) {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

function formatSec(sec) {
  if (sec < 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m}:${s.toString().padStart(2,'0')}` : `${s}`;
}
