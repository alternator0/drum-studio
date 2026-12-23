/* Sample-accurate Web Audio engine: stems S/M, real MuseScore GM MIDI, L/R split, metronome & preview */
import { getBeatsPerBar, getElasticBeatTimes, getGrid, getWarp, isElasticMode, mediaUrl, pitchInfo, state } from "./state.js";

const SAMPLE_PITCHES = [35, 36, 37, 38, 40, 42, 43, 44, 46, 47, 48, 49, 51, 53, 55, 57, 75];

export const audio = {
  ctx: null,
  stemBuffers: new Map(),
  sampleBuffers: new Map(),
  samplesLoaded: false,
  stemSources: new Map(),
  midiGain: null,
  midiPan: null,
  midiTimer: null,
  midiCursorIdx: 0,
  metroNextBeat: 0,
  anchorAudioTime: 0,
  anchorCtxTime: 0,
  loadSeq: 0,

  ensureCtx() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.midiGain = this.ctx.createGain();
      this.midiPan = this.ctx.createStereoPanner();
      this.midiGain.connect(this.midiPan);
      this.midiPan.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },

  async loadSamples() {
    if (this.samplesLoaded) return;
    const ctx = this.ensureCtx();
    await Promise.all(
      SAMPLE_PITCHES.map(async (p) => {
        try {
          const r = await fetch(`/samples/${p}.wav?v=2`);
          if (!r.ok) return;
          this.sampleBuffers.set(p, await ctx.decodeAudioData(await r.arrayBuffer()));
        } catch (_) {}
      })
    );
    this.samplesLoaded = true;
  },

  async loadStems(project, onStatus, useWarped = false) {
    const seq = ++this.loadSeq;
    this.stemBuffers.clear();
    const ctx = this.ensureCtx();
    const stems = project.stems || [];
    const wVer = useWarped ? String(project.warp?.warped_version || 1) : "";
    onStatus?.(`Ładuję audio${useWarped ? " (wyprostowane)" : ""} (0/${stems.length})…`);
    let done = 0;
    await Promise.all(
      stems.map(async (st) => {
        try {
          const rel = useWarped ? `stems_warped/${st.id}.wav` : st.file;
          const r = await fetch(mediaUrl(rel, wVer));
          if (!r.ok) return;
          const arr = await r.arrayBuffer();
          if (seq !== this.loadSeq) return;
          const buf = await ctx.decodeAudioData(arr);
          if (seq !== this.loadSeq) return;
          this.stemBuffers.set(st.id, buf);
          done++;
          onStatus?.(`Ładuję audio (${done}/${stems.length})…`);
        } catch (_) {}
      })
    );
    if (seq === this.loadSeq) onStatus?.(done ? `Audio gotowe (${done}${useWarped ? ", wyprostowane" : ""})` : "Brak audio");
  },

  previewHit(pitch, vel = 100) {
    const ctx = this.ensureCtx();
    const info = pitchInfo(pitch);
    const buf = this.sampleBuffers.get(pitch) || this.sampleBuffers.get(info.pitch) || this.sampleBuffers.get(38);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = Math.pow(Math.max(0.08, Math.min(1, vel / 127)), 1.5) * 0.9;
    src.connect(g);
    g.connect(ctx.destination);
    src.start();
  },

  _midiPitchAudible(pitch) {
    const can = pitchInfo(pitch).pitch;
    if (state.midiSolo.size > 0) return state.midiSolo.has(can);
    return !state.midiMute.has(can);
  },

  _laneAudible(laneId) {
    if (state.solo.size > 0) return state.solo.has(laneId);
    return !state.mute.has(laneId);
  },

  updateGains() {
    if (!this.ctx) return;
    const mode = state.audioMode;
    const wantDrums = mode === "drums";
    const wantOrig = mode === "original";
    const audioMuted = mode === "midi_only";
    const audioPan = state.lrSplit ? -0.9 : 0;
    const midiPan = state.lrSplit ? 0.9 : 0;
    const wantMidi = !!state.midiOn || audioMuted;

    for (const [sid, obj] of this.stemSources.entries()) {
      let g = 0;
      if (audioMuted) {
        g = 0.0;
      } else if (state.solo.size > 0) {
        // Explicit Solo works on ANY track including Perkusja (mix) and Oryginał (mix)!
        g = state.solo.has(sid) ? 1.0 : 0.0;
      } else if (wantDrums) {
        g = (sid === "drums" || (!this.stemBuffers.has("drums") && sid === "original")) && !state.mute.has(sid) ? 1.0 : 0.0;
      } else if (wantOrig) {
        g = sid === "original" && !state.mute.has(sid) ? 1.0 : 0.0;
      } else {
        // stems: every track obeys its own Mute button directly!
        g = !state.mute.has(sid) ? 1.0 : 0.0;
      }
      obj.gain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.01);
      obj.pan.pan.setTargetAtTime(audioPan, this.ctx.currentTime, 0.01);
    }
    this.midiGain.gain.setTargetAtTime(wantMidi ? 0.95 : 0, this.ctx.currentTime, 0.01);
    this.midiPan.pan.setTargetAtTime(midiPan, this.ctx.currentTime, 0.01);
  },

  _stopSources() {
    for (const obj of this.stemSources.values()) {
      try { obj.src.stop(); } catch (_) {}
      try { obj.src.disconnect(); obj.gain.disconnect(); obj.pan.disconnect(); } catch (_) {}
    }
    this.stemSources.clear();
    if (this.midiTimer) {
      clearInterval(this.midiTimer);
      this.midiTimer = null;
    }
  },

  resyncMidiCursor(fromSec) {
    const hits = state.project?.hits || [];
    let i = 0;
    while (i < hits.length && hits[i].time < fromSec - 0.005) i++;
    this.midiCursorIdx = i;
  },

  start(fromSec) {
    this._stopSources();
    const ctx = this.ensureCtx();
    const t0 = ctx.currentTime + 0.03;
    this.anchorCtxTime = t0;
    this.anchorAudioTime = fromSec;

    for (const [sid, buf] of this.stemBuffers.entries()) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = state.rate;
      const gain = ctx.createGain();
      const pan = ctx.createStereoPanner();
      src.connect(gain);
      gain.connect(pan);
      pan.connect(ctx.destination);
      const off = Math.max(0, Math.min(buf.duration - 0.005, fromSec));
      if (off < buf.duration - 0.01) src.start(t0, off);
      this.stemSources.set(sid, { src, gain, pan });
    }
    this.updateGains();
    this.resyncMidiCursor(fromSec);

    // Initialize metronome beat cursor
    if (isElasticMode()) {
      const ms = getElasticBeatTimes();
      let idx = 0;
      while (idx < ms.length && ms[idx].audio_t < fromSec - 0.01) idx++;
      this.metroNextBeat = idx;
    } else {
      const bpm = state.warpMode === "warped_audio" ? Math.max(40, Number(getWarp().target_bpm) || 120) : Math.max(40, Number(getGrid().bpm) || 120);
      const beatSec = 60 / bpm;
      const off = state.warpMode === "warped_audio" ? (Number(getWarp().lead_offset_sec) || 0) : (Number(getGrid().offset_sec) || 0);
      this.metroNextBeat = Math.ceil((fromSec - off - 0.005) / beatSec);
    }

    this.midiTimer = setInterval(() => this._tickScheduler(), 20);
    this._tickScheduler();
  },

  _playClick(when, isAccent) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = isAccent ? 1320 : 880;
    osc.type = "triangle";
    g.gain.setValueAtTime(isAccent ? 0.22 : 0.12, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(when);
    osc.stop(when + 0.05);
  },

  _tickScheduler() {
    if (!state.playing || !this.ctx || !state.project) return;
    const nowCtx = this.ctx.currentTime;
    const curAudio = this.anchorAudioTime + (nowCtx - this.anchorCtxTime) * state.rate;
    const winEnd = curAudio + 0.14 * state.rate;

    // Metronome
    if (state.metronome) {
      if (isElasticMode()) {
        const ms = getElasticBeatTimes();
        while (this.metroNextBeat < ms.length) {
          const mk = ms[this.metroNextBeat];
          if (mk.audio_t > winEnd) break;
          if (mk.audio_t >= curAudio - 0.02 && (state.loopB === null || mk.audio_t < state.loopB)) {
            const when = Math.max(nowCtx, this.anchorCtxTime + (mk.audio_t - this.anchorAudioTime) / state.rate);
            this._playClick(when, !!mk.is_downbeat);
          }
          this.metroNextBeat++;
        }
      } else {
        const bpm = state.warpMode === "warped_audio" ? Math.max(40, Number(getWarp().target_bpm) || 120) : Math.max(40, Number(getGrid().bpm) || 120);
        const beatSec = 60 / bpm;
        const off = state.warpMode === "warped_audio" ? (Number(getWarp().lead_offset_sec) || 0) : (Number(getGrid().offset_sec) || 0);
        const bpb = Math.max(1, Math.round(getBeatsPerBar()));
        while (true) {
          const bt = off + this.metroNextBeat * beatSec;
          if (bt > winEnd) break;
          if (bt >= curAudio - 0.02 && (state.loopB === null || bt < state.loopB)) {
            const when = Math.max(nowCtx, this.anchorCtxTime + (bt - this.anchorAudioTime) / state.rate);
            const isOne = ((this.metroNextBeat % bpb) + bpb) % bpb === 0;
            this._playClick(when, isOne);
          }
          this.metroNextBeat++;
        }
      }
    }

    // MIDI hits (strictly uses independent MIDI mixer — NEVER affected by DrumSep audio S/M!)
    if (!state.midiOn && state.audioMode !== "midi_only") return;
    const hits = state.project.hits || [];
    while (this.midiCursorIdx < hits.length && hits[this.midiCursorIdx].time <= winEnd) {
      const h = hits[this.midiCursorIdx++];
      if (h.time < curAudio - 0.03) continue;
      if (state.loopB !== null && h.time >= state.loopB) break;
      const info = pitchInfo(h.pitch);
      if (!this._midiPitchAudible(h.pitch)) continue;
      const buf = this.sampleBuffers.get(h.pitch) || this.sampleBuffers.get(info.pitch);
      if (!buf) continue;
      const when = Math.max(nowCtx, this.anchorCtxTime + (h.time - this.anchorAudioTime) / state.rate);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const g = this.ctx.createGain();
      g.gain.value = Math.pow(Math.max(0.08, Math.min(1, (h.vel || 80) / 127)), 1.55);
      src.connect(g);
      g.connect(this.midiGain);
      src.start(when);
    }
  },

  currentTime() {
    if (!state.playing || !this.ctx) return state.audioTime;
    return this.anchorAudioTime + (this.ctx.currentTime - this.anchorCtxTime) * state.rate;
  },

  stop() {
    this._stopSources();
  },
};
