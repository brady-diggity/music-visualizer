# Spotify Visualizer — Project Brief

## What This Is
A browser-based music visualizer that connects to a user's Spotify account and displays
a real-time animated visual experience synced to whatever is currently playing.

## Tech Stack
- **Vite** — dev server and bundler (`npx vite` to run)
- **Vanilla JS** — no frameworks, keep it simple
- **Spotify Web API** — auth, currently playing, audio features, audio analysis
- **Three.js** — WebGL renderer (replaced Canvas 2D)
- **EffectComposer + UnrealBloomPass** — post-processing bloom

## Project Structure
```
spotify-visualizer/
├── CLAUDE.md
├── vite.config.js        # host: 127.0.0.1, port: 5173
├── .env                  # VITE_SPOTIFY_CLIENT_ID=your_id_here
├── index.html
├── main.js               # App entry point, wires modules together
├── auth.js               # Spotify PKCE OAuth flow
├── spotify.js            # API polling and data fetching
└── visualizer.js         # Three.js WebGL rendering engine (2 modes)
```

## Spotify Setup
- Auth method: **PKCE** (no backend, no client secret needed)
- Redirect URI: `http://127.0.0.1:5173`
- Required scopes: `user-read-currently-playing user-read-playback-state`
- Client ID lives in `.env` as `VITE_SPOTIFY_CLIENT_ID`
- Tokens stored in `localStorage` (access token + refresh token)
- Auto-refresh token when expired using the refresh token flow

## How the Visualizer Works
Browser can't capture system audio, so the visualizer is driven by Spotify's
Audio Features endpoint instead of a microphone or system audio.

**Data used to drive animations:**
- `tempo` (BPM) — sets the beat pulse interval
- `energy` (0–1) — controls intensity/scale of visuals
- `valence` (0–1) — shifts color temperature (cool → warm)
- `progress_ms` + `duration_ms` — progress bar and beat phase calculation

**Visualizer modes (toggle with M key or on-screen button, cycles 1→2→3→4→5→6→1):**
1. **Radial** — 3D BoxGeometry bars in a circle, ripple rings on tatums, particle bursts on beats
2. **Tunnel** — 80 pitch-deformed LineLoop rings flythrough along Z axis
3. **Sphere** — Morphing IcosahedronGeometry (detail 4) driven by value noise + segment pitches; wireframe overlay
4. **Galaxy** — 10k-particle spiral galaxy (3 arms + core), orbital motion, beat push, tatum sparkle
5. **Terrain** — Synthwave wireframe PlaneGeometry (128×128), scrolling noise landscape, beat wave pulse, fog
6. **Drive** — Endless synthwave night drive; see Mode 6 section below

## App States
1. **Unauthenticated** — centered "Connect Spotify" button, dark background
2. **Authenticated, nothing playing** — show a subtle idle animation + message
3. **Authenticated, track playing** — full visualizer with album art, track info, progress bar

## Polling
- Poll `/me/player/currently-playing` every **3 seconds**
- Fetch Audio Features once per track (cache by track ID, don't re-fetch same track)
- Handle gracefully: 204 (nothing playing), 401 (token expired), network errors

## Design Direction
- Dark, immersive — near-black background (#0a0a0a or similar)
- Album art centered as the visual anchor
- Blurred/dimmed album art as the full background
- Track name + artist in clean, minimal type below the art
- Progress bar at the bottom
- Visualizer elements should feel alive but not chaotic

## Coding Conventions
- Vanilla JS only — no React, no Vue, no jQuery
- ES modules (`import/export`)
- Async/await for all API calls
- Keep each file focused on its single responsibility
- No TypeScript for the prototype — plain JS is fine

## Project Structure (updated)
```
spotify-visualizer/
├── CLAUDE.md
├── vite.config.js          # host: 127.0.0.1, port: 5173
├── .env                    # VITE_SPOTIFY_CLIENT_ID=your_id_here
├── index.html
├── main.js                 # App entry point
├── auth.js                 # Spotify PKCE OAuth
├── spotify.js              # API polling + audio analysis
├── color.js                # OKLCH color system (single source of truth)
├── dashboard.js            # Real-time analysis inspector (D key overlay)
├── visualizer.js           # Re-export shim → visualizer-core.js
├── visualizer-core.js      # Three.js setup, render loop, mode switcher
├── visualizer-state.js     # Shared mutable audio/impulse state
├── visualizer-utils.js     # Noise and math utils (smoothNoise, lerp, clamp)
├── visualizer-mode1.js     # Radial bars
├── visualizer-mode2.js     # Tunnel rings
├── visualizer-mode3.js     # Morphing sphere
├── visualizer-mode4.js     # Particle galaxy
├── visualizer-mode5.js     # Terrain waves
└── visualizer-mode6.js     # Synthwave Drive
```

## Color System (color.js)

All visualizer colors derive from a single OKLCH pipeline in `color.js`.
OKLCH avoids the perceptual non-uniformity and "muddy middle" hue artifacts
that plague HSL when interpolating across hue boundaries.

**Conversion pipeline:**
```
OKLCH → OKLab → LMS (cube) → Linear sRGB → sRGB (gamma)
```

**Mood quadrant anchors (bilinear blend by energy × valence):**
| Quadrant                  | L    | C    | H   | Description        |
|---------------------------|------|------|-----|--------------------|
| High E + High V (euphoric)| 0.78 | 0.18 |  85 | Golden yellow-green|
| High E + Low  V (intense) | 0.62 | 0.22 |  28 | Red-orange         |
| Low  E + High V (calm)    | 0.72 | 0.14 | 195 | Teal               |
| Low  E + Low  V (melancol)| 0.45 | 0.12 | 275 | Deep purple        |

Hue uses circular weighted mean (unit-circle average) to avoid wrap artifacts.

**Derived colors:**
- `getBeatFlashColor([L,C,H])` — L+0.18 (max 0.95), C+0.06 (max 0.37), H same
- `getValleyColor([L,C,H])` — L−0.25 (min 0.05), C−0.06 (min 0), H+15°

**Track change transition:**
- `notifyTrackChange()` called from `setAudioFeatures()` in visualizer-core.js
- Captures current mood as `_prevMood`, starts 3-second smoothstep cross-fade
- `getMoodColor(energy, valence)` automatically applies the transition

**Exports:**
```js
oklchToRGB(L, C, H)             // → [r, g, b] in [0,1]
oklchToThreeColor(L, C, H, out) // → THREE.Color (writes into `out`)
oklchToCSS(L, C, H, alpha)      // → 'oklch(L C H / alpha)' CSS string
lerpOKLCH(c1, c2, t)            // → [L,C,H] with shortest-arc hue lerp
getMoodColor(energy, valence)   // → [L,C,H] with 3-second track transition
getBeatFlashColor([L,C,H])      // → [L,C,H] brighter/more chromatic
getValleyColor([L,C,H])         // → [L,C,H] darker/less chromatic
notifyTrackChange()             // starts 3s cross-fade to new mood
```

**Per-mode color strategy:**
- Mode 1 (Radial): per-bar OKLCH drifts to mood at t=0.02/frame; flashes to beat color
- Mode 2 (Tunnel): ring base OKLCH set on recycle; depth fade reduces L+C per-frame
- Mode 3 (Sphere): fill = mood at reduced L; wire = mood flashing to beat; hue jump on beat
- Mode 4 (Galaxy): core=near-white → mood → valley gradient; hue rotates +0.5°/s
- Mode 5 (Terrain): valley/peak/flash RGB precomputed; shockwave ring propagates flash color

## Current Status
- [x] Project scaffold
- [x] Spotify PKCE auth flow
- [x] Currently playing polling
- [x] Audio features fetching
- [x] Audio analysis fetching (beats/tatums/bars/segments/sections)
- [x] UI polish (album art, track info, progress bar)
- [x] Three.js WebGL renderer (replaces Canvas 2D)
- [x] Mode 1: Radial bars + UnrealBloom post-processing
- [x] Mode 2: Loop waveform tunnel (pitch-deformed rings)
- [x] Mode 3: Morphing sphere (IcosahedronGeometry, noise deformation)
- [x] Mode 4: Particle galaxy (10k points, spiral arms, orbital motion)
- [x] Mode 5: Terrain waves (synthwave grid, scroll, beat pulse)
- [x] Mode 6: Synthwave Drive (night drive scene, car, sun, stars, poles, fog)
- [x] Mode toggle (M key + on-screen button, cycles all 5)
- [x] Mode name toast (bottom center, fades after 2s)
- [x] Mode transition flash overlay (black crossfade)
- [x] Beat-synced analysis layers (tatums/beats/bars/segments)
- [x] Data dashboard overlay (D key toggle, full audio analysis inspector)
- [x] OKLCH perceptually uniform color system (color.js, all 5 modes + dashboard)
- [x] Track-change 3-second color cross-fade (notifyTrackChange in setAudioFeatures)

## Visualizer Architecture (visualizer.js)

**Rendering stack:**
```
WebGLRenderer (alpha:true, transparent over CSS bg-blur)
  └─ EffectComposer
       ├─ RenderPass
       ├─ UnrealBloomPass (strength driven by smoothEnergy)
       └─ OutputPass
```

**Data flow:**
```
Spotify API → spotify.js (cache) → main.js → visualizer.js (render loop)
                    ↑                              ↓
          getCurrentAnalysisPosition()   per-frame binary search on
          called directly from           beats/tatums/bars/segments
          visualizer render loop
```

**Mode 1 — Radial Bars (visualizer-mode1.js):**
- 80 `BoxGeometry(0.07, 1, 0.07)` meshes, pivot-translated so base is at origin
- `mesh.rotation.z = angle - PI/2` aligns local +Y outward in world space
- Bar height driven by simulated spectrum + beat impulses; lerp decay ×0.85/frame
- Particle pool (50 `SphereGeometry`): burst 20–30 on beat, 400ms lifetime
- Ripple pool (8 `TorusGeometry`): ring expands outward on tatum, 500ms lifetime
- Camera: `camZTarget = CAM_Z_RADIAL (7.0) - beatFlash * 0.5`

**Mode 2 — Loop Waveform Tunnel (visualizer-mode2.js):**
- 80 `LineLoop` rings, `BufferGeometry` with RING_SEGS=128 vertices each
- Rings stacked along Z, scroll `+z` at BPM pace, recycled to back on crossing FRONT_Z
- Pitch deformation: `r = RING_BASE_R + pitches[interp] * deformScale`
- Depth fade: `opacity = (1 - tFade)^0.5`
- Camera sway on beat; Z push on bar boundary

**Mode 3 — Morphing Sphere (visualizer-mode3.js):**
- `IcosahedronGeometry(1.6, 4)` — ~15k position entries, non-indexed
- Per frame: displace each vertex along its normal using 2-octave value noise + pitch mapping + beat spike
- Solid low-opacity `MeshPhongMaterial` + wireframe `MeshBasicMaterial` share same geometry
- Continuous rotation on Y+X axes, speed boosted on bar events
- `sphereBeatSpike` set on beat, decays ×0.88/frame

**Mode 4 — Particle Galaxy (visualizer-mode4.js):**
- 10,000 particles: 8,500 in 3 logarithmic spiral arms + 1,500 core
- Per frame: angle advances at `speed / r` rate (inner = faster orbit)
- Beat: `gPushOffset[inner particles] = smoothEnergy * (3.5 - r) / 3.5 * 2.5`, decays ×0.88
- Tatum: random 4% of particles get shimmer velocity burst
- Segment: galaxy tilts on X axis (`galaxyTiltXTarget` randomized)
- Camera orbits on Y axis; `THREE.AdditiveBlending` for glowing nebula look

**Mode 5 — Terrain Waves (visualizer-mode5.js):**
- `PlaneGeometry(120, 120, 128, 128)` rotated flat in XZ plane; 129×129 = 16,641 vertices
- Per frame: 2-octave value noise sampled at `(bx*0.042, bz+scrollTime, 0)` → continuous flyover
- Pitch zones mapped across X axis (12 bands); beat wave expands radially from center
- Mirror mesh shares geometry + `scale.y = -1` for free water-reflection effect
- `FogExp2(0x000000, 0.011)` applied to scene only in terrain mode; cleared on mode switch

**Mode 6 — Synthwave Drive (visualizer-mode6.js):**
Scene structure cloned from kbooz/riding-on-the-sunset (https://github.com/kbooz/riding-on-the-sunset).
Web Audio API FFT replaced with Spotify data pipeline; `state.bars[80]` maps directly to the 80 EQ columns.
- Grid: 3 × `THREE.GridHelper(100, 28)` seamless scroll loop (mirrors reference `grids.js`); hot-pink/red lines; scrolls +Z toward camera; recycled when past camera; color updated per frame from OKLCH mood
- Sun: inner `SphereGeometry(12)` `MeshBasicMaterial` (fog:false) + outer `SphereGeometry(17)` Fresnel ShaderMaterial glow (BackSide, AdditiveBlending, fog:false); mirrors reference `sun.js` inner+atmosphere sphere pair; valence shifts hue warm↔cold via lerpOKLCH
- EQ bars: 80 `BoxGeometry(0.75,1,0.75)` columns base-pivoted at Y=0, spread across X at z=−52; `scale.y = state.bars[i] * BAR_MAX_H * energy` (replaces `audio.array[k]/30 * 5` from reference `cubes.js`); tip color flashes white on beat
- Car: wireframe box-primitive silhouette `MeshBasicMaterial({wireframe:true, color:0xff69b4})` (mirrors reference `car.js` hot-pink wireframe Porsche); body + roof + 4 wheels
- Stars: 600 `BufferGeometry` Points; per-star brightness drift; tatum twinkle
- Lights: `AmbientLight(0x220022)` + `PointLight(0xffffff)` at (0,28,18) (mirrors reference `lights.js`); mood-reactive `PointLight` above bar row
- Fog: `THREE.Fog` near/far driven by energy; fog color from OKLCH mood; sun materials have `fog:false` so always visible
- Vignette: CSS `position:fixed` radial-gradient div; opacity pulses on beat
- Camera: base `(0, 7, 32)` + sin/cos X/Y oscillation (mirrors reference camera oscillation pattern); lookAt `(0, 2, -100)`; bar-event Z push
- Music reactivity: Tempo→grid speed; Energy→bar heights/brightness/fog; Valence→sun hue; Beat→sun pulse+vignette; Tatum→star twinkle; Bar→camera Z push; Segment→camera sway nudge

**Analysis layer → visual mapping:**
| Layer    | Trigger cadence | Visual effect |
|----------|----------------|---------------|
| Tatums   | ~2× per beat   | `tatumFlicker` spike → white tip pass on bars; ripple ring spawned; tunnel scale pulse |
| Beats    | every beat     | `beatFlash` → art scale 1.08×, 20–30 particles, camera Z pull; tunnel camera sway |
| Bars     | every measure  | `barHueShift` += 30–60°; `barThickBoost` → temporary thickness impulse; tunnel Z push |
| Segments | phrase-level   | `segLengthMult` changes from `loudness_max`; `segBlooms` complementary color bloom |

**Color palette (bilinear blend of 4 corners):**
- low energy + low valence   → blue-indigo (230°)
- low energy + high valence  → teal (175°)
- high energy + low valence  → purple (280°)
- high energy + high valence → orange-red (30°)
- `barHueShift` rotates the entire palette on bar boundaries

**Fallback behavior:**
- `getAudioAnalysis` returns null on 403/404 → visualizer uses BPM timer fallback
- `getAudioFeatures` returns `{tempo:120, energy:0.7, valence:0.5}` on failure
- Seek-jump guard: skip events if `|Δindex| > 2–3` to avoid false triggers on seeks

## To Run
```bash
npm install
npx vite
# or: npm run dev
```

## Known Constraints
- System audio capture not possible in browser without extensions
- Spotify free accounts work fine for the API
- If nothing is playing in Spotify, the API returns 204 — handle gracefully
- Audio Features endpoint may be deprecated in newer API versions —
  fall back to simulating with energy=0.7, tempo=120 if unavailable

## Data Dashboard Architecture (dashboard.js)

**Toggle:** D key (or call `toggleDashboard()`). Shown only in playing state alongside mode button.

**Layout (flex column, fixed inset, z-index 20, semi-transparent black):**
```
┌─────────────────── Timeline (30s window, 120px tall) ───────────────────┐
│  SECTIONS ████████████████████████████████████████████████████████████  │
│  BARS     │   │   │   │   │   │   │   │   │   │   │   │   │   │   │    │
│  BEATS    │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │ │  │
│  TATUMS   ||||||||||||||||||||||||||||||||||||||||||||||||||||||||||||    │
└─────────────────────────────────────────────────────────────────────────┘
┌── LEFT (290px) ──────┬── CENTER (flex) ────────────┬── RIGHT (230px) ──┐
│ PITCH VECTOR         │ SECTION                      │ LIVE READOUTS     │
│ [12-axis radar]      │  §3 / 8  ████░░░░░           │ TEMPO   128.0 BPM │
│                      │  G MAJ  128BPM  4/4  -8.2dB  │ ENERGY  0.742     │
│ TIMBRE VECTOR        │  Next in 12.3s               │ VALENCE 0.581     │
│ T0 Loudness ██░░░░   │                              │ LOUDNESS -8.2 dB  │
│ T1 Brightness ████   │ ACTIVE MAPPINGS              │ KEY     G         │
│ T2 Attack ░░░░███    │ ┌────────────┬──────┬──────┐ │ MODE    MAJOR     │
│ ...                  │ │ Bar Height │ beat │ 0.84 │ │ TIME SIG 4/4     │
│                      │ │ Bloom Intn │ enrg │ 0.74 │ │ PROGRESS 2:14/…  │
│                      │ │ ...        │      │ ...  │ │ BEAT #  #47      │
└──────────────────────┴──────────────────────────────┴───────────────────┘
```

**Scan-line texture:** `#dashboard::before` — repeating 4px linear-gradient for CRT effect.

**CSS mood-color:** `--mood-h` custom property updated each frame from `hueBase()`. All
dashboard accents (`--mood-color: hsl(var(--mood-h), 75%, 68%)`) shift with the music's
energy×valence state using the same 4-corner bilinear palette as the visualizer.

**Font:** JetBrains Mono (Google Fonts) for all dashboard text.

**Timeline (Canvas 2D):**
- 30s window, `PX_PER_SEC = W / 30`, playhead fixed at center (`MID_X = W/2`)
- 4 lanes: Sections (block fills, palette-colored, current brighter), Bars/Beats/Tatums (tick marks)
- Tick height scaled by `item.confidence` (0.28–0.93 × lane height)
- Current tick (within 2s of playhead) drawn bright at 1.5px width
- Hover interaction: dashed yellow line + time tooltip
- Time ruler: 1s grid, labels every 5s

**Pitch Wheel (Canvas 2D):**
- 12-axis radar chart, `maxR = min(W,H) * 0.36`
- Reference rings at 0.25/0.5/0.75/1.0 opacity
- Polygon from `segment.pitches[12]` values; filled at 22% opacity, stroked at 100%
- Vertex dots at each pitch pole (2.5px radius)
- Axes labeled with note names (C, C#, D, … B)

**Timbre Bars (DOM):**
- 12 rows (T0–T11) with semantic labels
- Each row: negative bar (cool-hue, grows left from center) + positive bar (warm-hue, grows right)
- T0 range ±250, T1–T11 range ±150
- Color derived from `hueBase()`: pos = `h+15`, neg = `h+195`

**Mapping Table:**
- 10 rows; rows light up (background + border-left) when their trigger fires
  - `beat` fires when `state.beatFlash > 0.3`
  - `bar` fires when `state.barThickBoost > 0.5`
  - `tatum` fires when `state.tatumFlicker > 0.3`
- Value column shows live computed value (confidence, avg pitch, segment loudness, etc.)

**Live Readouts (DOM):**
- 11 readouts: TEMPO / ENERGY / VALENCE / LOUDNESS / KEY / MODE / TIME SIG / PROGRESS / BEAT# / SEGMENT# / TATUM#
- Beat and tatum readouts pulse glow color when firing

**Own RAF loop:** `dashLoop` runs only while dashboard is visible; starts on open, cancels on close.
Does not interfere with the Three.js render loop.

**Key imports:**
- `state` from `./visualizer-state.js` — reads `smoothEnergy`, `smoothValence`, `beatFlash`,
  `tatumFlicker`, `barThickBoost`, `tempo`, `loudness`, `key`, `mode`, `timeSignature`,
  `durationMs`, `progressMs`, `progressAnchor`
- `hueBase()` from `./visualizer-utils.js` — same color function as visualizer
- `getCurrentAnalysis()`, `getCurrentAnalysisPosition()` from `./spotify.js`
