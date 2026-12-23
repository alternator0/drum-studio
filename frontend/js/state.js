/* Central state, 14-drum GM palette, snap grid math, Undo/Redo & threshold engine */
export const DRUM_PALETTE = [
  { pitch: 36, code: "K",  label: "Kick",       lane: "kick",  band: 0, color: "#a78bfa", shape: "circle",   key: "k", canGhost: false },
  { pitch: 38, code: "S",  label: "Snare",      lane: "snare", band: 1, color: "#60a5fa", shape: "square",   key: "x", canGhost: true },
  { pitch: 37, code: "Rm", label: "Rim / Side", lane: "snare", band: 1, color: "#93c5fd", shape: "diamond",  key: "q", canGhost: true },
  { pitch: 48, code: "T1", label: "High Tom",   lane: "toms",  band: 1, color: "#34d399", shape: "diamond",  key: "a", canGhost: true },
  { pitch: 47, code: "T2", label: "Mid Tom",    lane: "toms",  band: 1, color: "#10b981", shape: "diamond",  key: "s", canGhost: true },
  { pitch: 43, code: "FT", label: "Floor Tom",  lane: "toms",  band: 1, color: "#059669", shape: "diamond",  key: "d", canGhost: true },
  { pitch: 42, code: "H",  label: "HH Closed",  lane: "hh",    band: 2, color: "#fbbf24", shape: "x",        key: "c", canGhost: true },
  { pitch: 44, code: "Hp", label: "HH Pedal",   lane: "hh",    band: 2, color: "#d97706", shape: "x",        key: "w", canGhost: true },
  { pitch: 46, code: "Ho", label: "HH Open",    lane: "hh",    band: 2, color: "#fde047", shape: "ox",       key: "e", canGhost: false },
  { pitch: 51, code: "R",  label: "Ride",       lane: "ride",  band: 2, color: "#2dd4bf", shape: "triangle", key: "b", canGhost: true },
  { pitch: 53, code: "Rb", label: "Ride Bell",  lane: "ride",  band: 2, color: "#5eead4", shape: "diamond",  key: "r", canGhost: false },
  { pitch: 49, code: "C1", label: "Crash 1",    lane: "crash", band: 2, color: "#f472b6", shape: "star",     key: "v", canGhost: false },
  { pitch: 57, code: "C2", label: "Crash 2",    lane: "crash", band: 2, color: "#e879f9", shape: "star",     key: "t", canGhost: false },
  { pitch: 55, code: "Sp", label: "Splash",     lane: "crash", band: 2, color: "#fb7185", shape: "star",     key: "f", canGhost: false },
];

export const PITCH_MAP = new Map(DRUM_PALETTE.map((d) => [d.pitch, d]));
export const KEY_TO_PITCH = new Map(DRUM_PALETTE.map((d) => [d.key.toLowerCase(), d.pitch]));
export const LANE_COLORS = {
  drums: "#7c8aa5",
  kick: "#a78bfa",
  snare: "#60a5fa",
  toms: "#34d399",
  hh: "#fbbf24",
  ride: "#2dd4bf",
  crash: "#f472b6",
  original: "#64748b",
};

export function pitchInfo(pitch) {
  const p = Number(pitch);
  if (PITCH_MAP.has(p)) return PITCH_MAP.get(p);
  if (p === 35) return PITCH_MAP.get(36);
  if (p === 40) return PITCH_MAP.get(38);
  if (p === 41 || p === 45) return PITCH_MAP.get(43);
  if (p === 50) return PITCH_MAP.get(48);
  if (p === 59) return PITCH_MAP.get(51);
  if (p === 75) return PITCH_MAP.get(37);
  return { pitch: p, code: String(p), label: `MIDI ${p}`, lane: "drums", band: 1, color: "#94a3b8", shape: "circle", canGhost: true };
}

export function laneDefaultPitch(laneId) {
  return ({ kick: 36, snare: 38, toms: 47, hh: 42, ride: 51, crash: 49 })[laneId] || null;
}

export function uid(prefix = "u") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export const SNAP_DIVS = { "1/4": 1, "1/8": 2, "1/16": 4, "1/32": 8, "1/8T": 3, "1/16T": 6, "OFF": 0 };

export const state = {
  dir: "",
  token: "",
  project: null,
  peaks: null,
  duration: 0,
  audioTime: 0,
  playing: false,
  recording: false,
  metronome: false,
  rate: 1.0,
  audioMode: "stems",
  midiOn: false,
  lrSplit: false,
  prevAudioMode: "stems",
  playStartPos: 0,
  solo: new Set(),
  mute: new Set(),
  // Independent MIDI mixer (decoupled from DrumSep audio stems!)
  midiSolo: new Set(),     // canonical pitches soloed in MIDI
  midiMute: new Set(),     // canonical pitches muted in MIDI
  // UI collapsing & overlay mode
  collapsedGroups: new Set(),
  collapsedTracks: new Set(),
  overlayMode: "per_stem", // per_stem | master | all_every
  // Editor
  tool: "select",          // select | pencil
  activePitch: 38,
  snap: "1/16",
  selectedIds: new Set(),
  marquee: null,           // { x0, y0, x1, y1 } in wave canvas px
  clipboardBar: null,      // { barSec, hits: [{ relTime, pitch, vel, ghost, accent }] }
  // Waveform viewport
  pxPerSec: 60,
  trackScale: 1.0,
  fitMode: true,
  scrollSec: 0,
  loopA: null,
  loopB: null,
  loopBarNum: null,
  // Score
  scoreZoom: 1.0,
  autoScroll: true,
  autoRender: true,
  activeMeasureIdx: -1,
  lastMeasureEl: null,
  pageCursors: [],
  // Live Undo/Redo
  undoStack: [],
  redoStack: [],
  // Live threshold sliders
  thresholds: { enabled: false, ghost_vel: 68, ghost_db: 5.5, accent_vel: 98, accent_db: 3.8 },
  // Warp modes: constant | elastic | warped_audio
  warpMode: "constant",
  // Current layout rects for hit-testing in editor.js
  laneRects: [],           // [{ id, label, group, collapsed, yTop, height }]
};

export function getWarp() {
  if (!state.project) return { mode: "constant", target_bpm: 120, markers: [], has_warped_audio: false, method: "slice" };
  if (!state.project.warp) state.project.warp = { mode: "constant", target_bpm: getGrid().bpm || 120, markers: [], has_warped_audio: false, method: "slice" };
  return state.project.warp;
}

export function isElasticMode() {
  return state.warpMode === "elastic" && (getWarp().markers || []).length >= 2;
}

export function mapTime(map, t, inverse = false) {
  if (!map || map.length < 2) return t;
  const xs = inverse ? 1 : 0;
  const ys = inverse ? 0 : 1;
  if (t <= map[0][xs]) return Math.max(0, map[0][ys] + (t - map[0][xs]));
  const last = map[map.length - 1];
  if (t >= last[xs]) return Math.max(0, last[ys] + (t - last[xs]));
  let lo = 0, hi = map.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (map[mid][xs] <= t) lo = mid; else hi = mid;
  }
  const a0 = map[lo][xs], a1 = map[hi][xs];
  const b0 = map[lo][ys], b1 = map[hi][ys];
  return b0 + (a1 > a0 ? (t - a0) / (a1 - a0) : 0) * (b1 - b0);
}

export function getElasticBeatTimes() {
  const m = getWarp().markers || [];
  return m.slice().sort((a, b) => a.audio_t - b.audio_t);
}

export function snapTimeElastic(t, div) {
  const ms = getElasticBeatTimes();
  if (ms.length < 2 || div <= 0) return t;
  // Find segment containing t
  let i = 0;
  while (i < ms.length - 2 && ms[i + 1].audio_t <= t) i++;
  const a = ms[i].audio_t, b = ms[i + 1].audio_t;
  const span = Math.max(0.05, b - a);
  const step = span / div;
  const q = a + Math.round((t - a) / step) * step;
  return Math.max(0, Math.min(state.duration || 9999, Math.round(q * 10000) / 10000));
}

export function mediaUrl(relPath, cacheBust = "") {
  if (!state.token || !relPath) return "";
  const enc = relPath.split("/").map(encodeURIComponent).join("/");
  return `/media/${encodeURIComponent(state.token)}/${enc}${cacheBust ? `?v=${cacheBust}` : ""}`;
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(2)}`;
}

export function getGrid() {
  return state.project?.grid || { bpm: 120, time_sig: "4/4", offset_sec: 0, time_map: [], snap: "1/16" };
}

export function getBeatsPerBar() {
  const ts = String(getGrid().time_sig || "4/4");
  const [n, d] = ts.split("/").map(Number);
  if (!n || !d) return 4;
  return n * (4 / d);
}

export function getBarSec() {
  return getBeatsPerBar() * (60 / Math.max(40, Number(getGrid().bpm) || 120));
}

export function snapTime(t, overrideSnap = null, disable = false) {
  if (disable) return Math.max(0, Math.min(state.duration || 9999, t));
  const snap = overrideSnap ?? state.snap;
  const div = SNAP_DIVS[snap] || 0;
  if (!div) return Math.max(0, Math.min(state.duration || 9999, t));
  if (isElasticMode()) return snapTimeElastic(t, div);
  const bpm = state.warpMode === "warped_audio" ? Math.max(40, Number(getWarp().target_bpm) || 120) : Math.max(40, Number(getGrid().bpm) || 120);
  const beatSec = 60 / bpm;
  const step = beatSec / div;
  const off = state.warpMode === "warped_audio" ? (Number(getWarp().lead_offset_sec) || 0) : (Number(getGrid().offset_sec) || 0);
  const snapped = off + Math.round((t - off) / step) * step;
  return Math.max(0, Math.min(state.duration || 9999, Math.round(snapped * 10000) / 10000));
}

export function getMeasureList() {
  if (isElasticMode()) {
    const ms = getElasticBeatTimes();
    const bpb = Math.max(1, Math.round(getBeatsPerBar()));
    const dbIdxs = [];
    ms.forEach((mk, i) => { if (mk.is_downbeat) dbIdxs.push(i); });
    const starts = dbIdxs.length >= 2
      ? dbIdxs
      : ms.map((_, i) => i).filter((i) => i % bpb === 0);
    const out = [];
    for (let k = 0; k < starts.length; k++) {
      const i0 = starts[k];
      const t0 = ms[i0].audio_t;
      let t1;
      if (k + 1 < starts.length) {
        t1 = ms[starts[k + 1]].audio_t;
      } else {
        const lastDiff = (out.length ? (out[out.length - 1].audio_end - out[out.length - 1].audio_start) : getBarSec());
        t1 = Math.min(state.duration || (t0 + lastDiff), t0 + lastDiff);
        if (t1 <= t0 + 0.05) t1 = t0 + Math.max(0.25, lastDiff);
      }
      out.push({ num: k + 1, audio_start: t0, audio_end: t1 });
    }
    return out;
  }

  const bpm = state.warpMode === "warped_audio"
    ? Math.max(40, Number(getWarp().target_bpm) || 120)
    : Math.max(40, Number(getGrid().bpm) || 120);
  const off = state.warpMode === "warped_audio"
    ? (Number(getWarp().lead_offset_sec) || 0)
    : (Number(getGrid().offset_sec) || 0);
  const barSec = getBeatsPerBar() * (60 / bpm);

  if (state.warpMode !== "warped_audio") {
    const mpos = state.project?.render?.mpos || [];
    if (mpos.length) return mpos;
  }
  const dur = Math.max(state.duration || barSec, barSec);
  const out = [];
  let idx = 0;
  for (let t = off; t < dur - 0.01; t += barSec) {
    if (t + barSec <= 0) continue;
    out.push({ num: ++idx, audio_start: Math.max(0, t), audio_end: t + barSec });
  }
  return out;
}

export function getMeasureBoundsAt(audioSec) {
  if (isElasticMode() || state.warpMode === "warped_audio") {
    const list = getMeasureList();
    if (list.length) {
      if (audioSec < list[0].audio_start) {
        return { num: 0, audio_start: 0, audio_end: Math.max(0.05, list[0].audio_start) };
      }
      for (let i = 0; i < list.length; i++) {
        if (audioSec >= list[i].audio_start - 0.01 && audioSec < list[i].audio_end) {
          return list[i];
        }
      }
      return list[list.length - 1];
    }
  }
  const mpos = state.project?.render?.mpos || [];
  for (let i = 0; i < mpos.length; i++) {
    if (audioSec >= mpos[i].audio_start - 0.01 && audioSec < mpos[i].audio_end) {
      return mpos[i];
    }
  }
  const barSec = getBarSec();
  const off = Number(getGrid().offset_sec) || 0;
  const idx = Math.floor((audioSec - off) / barSec);
  const start = Math.max(0, off + idx * barSec);
  return { num: Math.max(1, idx + 1), audio_start: start, audio_end: start + barSec };
}

export function audioToScoreSec(t) {
  // Single source of truth: always use the exact time_map that rendered the visible SVG/mpos/spos!
  const tm = state.project?.render?.time_map || getGrid().time_map;
  if (!tm || tm.length < 2) return t;
  if (t <= tm[0][0]) return tm[0][1];
  const last = tm[tm.length - 1];
  if (t >= last[0]) return last[1] + (t - last[0]);
  let lo = 0, hi = tm.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (tm[mid][0] <= t) lo = mid; else hi = mid;
  }
  const [a0, s0] = tm[lo], [a1, s1] = tm[hi];
  return s0 + (a1 > a0 ? (t - a0) / (a1 - a0) : 0) * (s1 - s0);
}

export function pushUndo() {
  if (!state.project) return;
  const snap = JSON.stringify(state.project.hits);
  if (state.undoStack.length && state.undoStack[state.undoStack.length - 1] === snap) return;
  state.undoStack.push(snap);
  if (state.undoStack.length > 120) state.undoStack.shift();
  state.redoStack = [];
}

export function applyThresholdsToUnlockedHits() {
  if (!state.project || !state.thresholds.enabled) return 0;
  const { ghost_vel, ghost_db, accent_vel, accent_db } = state.thresholds;
  const hits = state.project.hits;
  const groups = new Map();
  hits.forEach((h, i) => {
    const p = pitchInfo(h.pitch).pitch;
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(i);
  });
  let changed = 0;
  for (const [p, idxs] of groups.entries()) {
    const info = pitchInfo(p);
    const dbs = idxs.map((i) => {
      const h = hits[i];
      return typeof h.stem_db === "number" ? h.stem_db : (typeof h.db === "number" ? h.db : null);
    });
    const hasDb = dbs.every((v) => v !== null);
    for (let pos = 0; pos < idxs.length; pos++) {
      const h = hits[idxs[pos]];
      // CRITICAL: never overwrite manually edited or user-added locked hits!
      if (h.locked || h.manual?.flags) continue;
      let g = false, a = false;
      if (hasDb) {
        const lo = Math.max(0, pos - 5), hi = Math.min(idxs.length, pos + 6);
        const loc = dbs.slice(lo, hi).sort((x, y) => x - y);
        const p75 = loc[Math.min(loc.length - 1, Math.floor(loc.length * 0.75))];
        const med = loc[Math.floor(loc.length / 2)];
        const v = dbs[pos];
        if (info.canGhost && h.vel <= ghost_vel && v <= p75 - ghost_db) g = true;
        else if (h.vel >= accent_vel && v >= med + accent_db) a = true;
      } else {
        if (info.canGhost && h.vel <= ghost_vel) g = true;
        else if (h.vel >= accent_vel) a = true;
      }
      if (h.ghost !== g || h.accent !== a) {
        h.ghost = g;
        h.accent = a;
        changed++;
      }
    }
  }
  return changed;
}
