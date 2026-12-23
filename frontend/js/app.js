/* Drum Studio main orchestrator */
import { audio } from "./audio_engine.js";
import { drawRuler, drawWaves, renderGutters } from "./canvas_view.js";
import { addHitAt, wireEditor } from "./editor.js";
import { renderScorePages, resizeScorePages, stepPitchOnStaff, syncScoreNoteSelection, updateScoreCursor } from "./score_view.js";
import {
  DRUM_PALETTE,
  KEY_TO_PITCH,
  applyThresholdsToUnlockedHits,
  fmtTime,
  getBarSec,
  getGrid,
  getMeasureBoundsAt,
  getMeasureList,
  getWarp,
  mapTime,
  mediaUrl,
  pitchInfo,
  pushUndo,
  snapTime,
  state,
} from "./state.js";

const $ = (id) => document.getElementById(id);
const els = {
  importBtn: $("importBtn"), openFolderBtn: $("openFolderBtn"), folderName: $("folderName"),
  siblingPills: $("siblingPills"), draftSelect: $("draftSelect"), exportBtn: $("exportBtn"),
  prevBarBtn: $("prevBarBtn"), playBtn: $("playBtn"), recBtn: $("recBtn"), nextBarBtn: $("nextBarBtn"),
  timeLabel: $("timeLabel"), barLabel: $("barLabel"),
  audioMode: $("audioMode"), midiToggleBtn: $("midiToggleBtn"), midiMixerBtn: $("midiMixerBtn"), lrSplitBtn: $("lrSplitBtn"), speedSelect: $("speedSelect"),
  midiMixerPopover: $("midiMixerPopover"), midiMixerResetBtn: $("midiMixerResetBtn"), midiMixerList: $("midiMixerList"),
  metroBtn: $("metroBtn"), loopBarBtn: $("loopBarBtn"), toggleVideoBtn: $("toggleVideoBtn"), toggleThreshBtn: $("toggleThreshBtn"),
  toolSelectBtn: $("toolSelectBtn"), toolPencilBtn: $("toolPencilBtn"),
  snapSelect: $("snapSelect"), bpmInput: $("bpmInput"), bpmHalfBtn: $("bpmHalfBtn"), bpmDoubleBtn: $("bpmDoubleBtn"),
  timeSigSelect: $("timeSigSelect"), setDownbeatBtn: $("setDownbeatBtn"),
  offsetSlider: $("offsetSlider"), offsetVal: $("offsetVal"), offsetDecBtn: $("offsetDecBtn"), offsetIncBtn: $("offsetIncBtn"), offsetResetBtn: $("offsetResetBtn"),
  drumPalette: $("drumPalette"), undoBtn: $("undoBtn"), redoBtn: $("redoBtn"), saveStatus: $("saveStatus"),
  threshPopover: $("threshPopover"), threshEnable: $("threshEnable"),
  ghostVelSlider: $("ghostVelSlider"), ghostVelVal: $("ghostVelVal"),
  ghostDbSlider: $("ghostDbSlider"), ghostDbVal: $("ghostDbVal"),
  accentVelSlider: $("accentVelSlider"), accentVelVal: $("accentVelVal"),
  accentDbSlider: $("accentDbSlider"), accentDbVal: $("accentDbVal"),
  batchBar: $("batchBar"), batchCount: $("batchCount"), batchPitchSelect: $("batchPitchSelect"),
  batchSetPitchBtn: $("batchSetPitchBtn"), batchQuantBtn: $("batchQuantBtn"),
  batchVelDownBtn: $("batchVelDownBtn"), batchVelUpBtn: $("batchVelUpBtn"),
  batchGhostBtn: $("batchGhostBtn"), batchAccentBtn: $("batchAccentBtn"),
  batchLockBtn: $("batchLockBtn"), batchUnlockBtn: $("batchUnlockBtn"), batchDelBtn: $("batchDelBtn"),
  upperPane: $("upperPane"), videoPane: $("videoPane"), coverVideo: $("coverVideo"),
  videoPlaceholder: $("videoPlaceholder"), videoOverlay: $("videoOverlay"), videoTimeBadge: $("videoTimeBadge"),
  vSplitter: $("vSplitter"), hSplitter: $("hSplitter"),
  collapseAllBtn: $("collapseAllBtn"), toggleDrumsepBtn: $("toggleDrumsepBtn"), warpOpenBtn: $("warpOpenBtn"), peakDetectBtn: $("peakDetectBtn"),
  warpModal: $("warpModal"), closeWarpModal: $("closeWarpModal"), warpMarkerInfo: $("warpMarkerInfo"),
  warpDetectBtn: $("warpDetectBtn"), warpClearBtn: $("warpClearBtn"), warpBpmInput: $("warpBpmInput"),
  warpMethodSelect: $("warpMethodSelect"), warpVideoChk: $("warpVideoChk"),
  warpStatusMsg: $("warpStatusMsg"), warpError: $("warpError"),
  warpUseElasticBtn: $("warpUseElasticBtn"), warpRunAudioBtn: $("warpRunAudioBtn"),
  audioStatus: $("audioStatus"), loopInfo: $("loopInfo"), clearLoopBtn: $("clearLoopBtn"),
  zoomOutBtn: $("zoomOutBtn"), zoomLabel: $("zoomLabel"), zoomInBtn: $("zoomInBtn"), zoomBarBtn: $("zoomBarBtn"), zoomFitBtn: $("zoomFitBtn"),
  laneGutters: $("laneGutters"), waveBody: $("waveBody"), canvasWrap: $("canvasWrap"), rulerCanvas: $("rulerCanvas"), waveCanvas: $("waveCanvas"),
  hScroll: $("hScroll"), hScrollInner: $("hScrollInner"),
  statsBar: $("statsBar"), autoRenderChk: $("autoRenderChk"), refreshScoreBtn: $("refreshScoreBtn"),
  autoScrollChk: $("autoScrollChk"), scoreZoomOut: $("scoreZoomOut"), scoreZoomLabel: $("scoreZoomLabel"),
  scoreZoomIn: $("scoreZoomIn"), scoreFitBtn: $("scoreFitBtn"), openPdfLink: $("openPdfLink"),
  scoreScroll: $("scoreScroll"), scorePages: $("scorePages"),
  folderModal: $("folderModal"), closeFolderModal: $("closeFolderModal"), folderInput: $("folderInput"),
  goPathBtn: $("goPathBtn"), browseUpBtn: $("browseUpBtn"), browseCurrent: $("browseCurrent"),
  browseList: $("browseList"), folderModalErr: $("folderModalErr"),
  importModal: $("importModal"), closeImportModal: $("closeImportModal"), importFileInput: $("importFileInput"),
  importPathInput: $("importPathInput"), importUrlInput: $("importUrlInput"), importTitleInput: $("importTitleInput"),
  impRoformerChk: $("impRoformerChk"), impDrumsepChk: $("impDrumsepChk"),
  importProgressWrap: $("importProgressWrap"), importProgressFill: $("importProgressFill"),
  importProgressMsg: $("importProgressMsg"), importError: $("importError"), startImportBtn: $("startImportBtn"),
  exportModal: $("exportModal"), closeExportModal: $("closeExportModal"),
  expTitleInput: $("expTitleInput"), expComposerInput: $("expComposerInput"), expOutDirInput: $("expOutDirInput"),
  exportResult: $("exportResult"), exportError: $("exportError"), runExportBtn: $("runExportBtn"),
  peakModal: $("peakModal"), closePeakModal: $("closePeakModal"), peakRangeLabel: $("peakRangeLabel"),
  peakStemSelect: $("peakStemSelect"), peakPitchSelect: $("peakPitchSelect"),
  peakThrSlider: $("peakThrSlider"), peakThrVal: $("peakThrVal"),
  peakGapSlider: $("peakGapSlider"), peakGapVal: $("peakGapVal"), runPeakBtn: $("runPeakBtn"),
  ctxMenu: $("ctxMenu"), tooltip: $("tooltip"),
};

let saveTimer = null;
let renderTimer = null;
let lastVideoResyncAt = 0;
let pendingVideoSeek = null;

function requestVideoSeek(sec, force = false) {
  const v = els.coverVideo;
  if (!v || !v.src || v.readyState < 1) return;
  if (v.seeking) {
    // Queue latest position instead of cancelling the active decode!
    pendingVideoSeek = sec;
    return;
  }
  if (force || Math.abs(v.currentTime - sec) > 0.03) {
    lastVideoResyncAt = performance.now();
    try { v.currentTime = sec; } catch (_) {}
  }
}

function decodeB64(b64) {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function drawAll() {
  drawRuler(els.rulerCanvas);
  drawWaves(els.waveCanvas, els.waveBody?.clientHeight || 300);
}

function refreshGutters() {
  renderGutters(els.laneGutters, (action, id) => {
    if (action === "toggleGroup") {
      if (state.collapsedGroups.has(id)) state.collapsedGroups.delete(id);
      else state.collapsedGroups.add(id);
      updateCollapseButtons();
      scheduleSave();
    } else if (action === "toggleTrack") {
      if (state.collapsedTracks.has(id)) state.collapsedTracks.delete(id);
      else state.collapsedTracks.add(id);
      updateCollapseButtons();
      scheduleSave();
    } else if (action === "soloTrack") {
      if (state.solo.has(id)) state.solo.delete(id); else state.solo.add(id);
      audio.updateGains();
    } else if (action === "muteTrack") {
      if (state.mute.has(id)) state.mute.delete(id); else state.mute.add(id);
      audio.updateGains();
    } else if (action === "soloGroup") {
      const ids = (state.project?.stems || []).filter((s) => s.group === id).map((s) => s.id);
      const allOn = ids.every((x) => state.solo.has(x));
      ids.forEach((x) => allOn ? state.solo.delete(x) : state.solo.add(x));
      audio.updateGains();
    } else if (action === "muteGroup") {
      const ids = (state.project?.stems || []).filter((s) => s.group === id).map((s) => s.id);
      const allOn = ids.every((x) => state.mute.has(x));
      ids.forEach((x) => allOn ? state.mute.delete(x) : state.mute.add(x));
      audio.updateGains();
    }
    refreshGutters();
    drawAll();
  }, els.waveBody?.clientHeight || 300);
}

function updateCollapseButtons() {
  const dsCollapsed = state.collapsedGroups.has("drumsep");
  els.toggleDrumsepBtn.textContent = dsCollapsed ? "DrumSep ▸" : "DrumSep ▾";
  els.toggleDrumsepBtn.classList.toggle("active", dsCollapsed);
  const stems = state.project?.stems || [];
  const allCollapsed = stems.length && stems.every((s) => s.group === "drumsep" ? dsCollapsed || state.collapsedTracks.has(s.id) : state.collapsedTracks.has(s.id));
  els.collapseAllBtn.textContent = allCollapsed ? "▾ Rozwiń ścieżki" : "▸ Zwiń ścieżki";
}

function renderMidiMixer() {
  if (!els.midiMixerList) return;
  const hits = state.project?.hits || [];
  const counts = new Map();
  for (const h of hits) {
    const can = pitchInfo(h.pitch).pitch;
    counts.set(can, (counts.get(can) || 0) + 1);
  }
  // Drop stale solo/mute entries for instruments no longer in MIDI
  for (const p of Array.from(state.midiSolo)) if (!counts.has(p)) state.midiSolo.delete(p);
  for (const p of Array.from(state.midiMute)) if (!counts.has(p)) state.midiMute.delete(p);

  const hasFilter = state.midiSolo.size > 0 || state.midiMute.size > 0;
  els.midiMixerBtn.classList.toggle("active", hasFilter);
  els.midiMixerList.innerHTML = "";
  if (counts.size === 0) {
    els.midiMixerList.innerHTML = `<div class="muted" style="font-size:11px;padding:4px;">Brak nut w aktualnym MIDI.</div>`;
    return;
  }
  const ordered = Array.from(counts.keys()).sort((a, b) => a - b);
  for (const p of ordered) {
    const info = pitchInfo(p);
    const row = document.createElement("div");
    row.className = "mm-row";
    row.innerHTML = `<div class="mm-info"><span class="mm-dot" style="background:${info.color}"></span><span>${info.label}</span><span class="mm-cnt">(${counts.get(p)})</span></div>`;
    const btns = document.createElement("div");
    btns.className = "lane-btns";
    const sB = document.createElement("button");
    sB.className = "sm-btn solo" + (state.midiSolo.has(p) ? " active" : "");
    sB.textContent = "S";
    sB.onclick = () => {
      if (state.midiSolo.has(p)) state.midiSolo.delete(p); else state.midiSolo.add(p);
      renderMidiMixer();
      writeLocalCache();
    };
    const mB = document.createElement("button");
    mB.className = "sm-btn mute" + (state.midiMute.has(p) ? " active" : "");
    mB.textContent = "M";
    mB.onclick = () => {
      if (state.midiMute.has(p)) state.midiMute.delete(p); else state.midiMute.add(p);
      renderMidiMixer();
      writeLocalCache();
    };
    btns.append(sB, mB);
    row.appendChild(btns);
    els.midiMixerList.appendChild(row);
  }
}

function refreshStats() {
  if (!state.project) return;
  const hits = state.project.hits || [];
  const g = hits.filter((h) => h.ghost).length;
  const a = hits.filter((h) => h.accent).length;
  const l = hits.filter((h) => h.locked).length;
  const gr = getGrid();
  els.statsBar.innerHTML =
    `<b>${state.project.title}</b>` +
    `<span>${gr.bpm} BPM (${gr.time_sig})</span>` +
    `<span>Uderzenia: <b>${hits.length}</b></span>` +
    `<span style="color:#38bdf8">Ghost (●): <b>${g}</b></span>` +
    `<span style="color:#fb7185">Akcent &gt;: <b>${a}</b></span>` +
    `<span style="color:#fde047">Ręczne 🔒: <b>${l}</b></span>`;
  els.undoBtn.disabled = state.undoStack.length === 0;
  els.redoBtn.disabled = state.redoStack.length === 0;
  renderMidiMixer();
}

function toast(msg) {
  els.saveStatus.textContent = msg;
}

const CACHE_LAST_DIR = "drum_studio_last_dir";
const cacheKeyFor = (dir) => `drum_studio_draft:${dir}`;
let dirtyUnsaved = false;

function writeLocalCache() {
  if (!state.project || !state.dir) return;
  try {
    const payload = {
      ts: Date.now(),
      hits: state.project.hits,
      grid: state.project.grid,
      thresholds: state.thresholds,
      ui: {
        collapsed_groups: Array.from(state.collapsedGroups),
        collapsed_tracks: Array.from(state.collapsedTracks),
        overlay_mode: state.overlayMode,
      },
      view: {
        audioTime: state.audioTime,
        scrollSec: state.scrollSec,
        pxPerSec: state.pxPerSec,
        fitMode: state.fitMode,
        trackScale: state.trackScale,
        snap: state.snap,
        midiSolo: Array.from(state.midiSolo),
        midiMute: Array.from(state.midiMute),
      },
    };
    localStorage.setItem(CACHE_LAST_DIR, state.dir);
    localStorage.setItem(cacheKeyFor(state.dir), JSON.stringify(payload));
  } catch (_) {}
}

function getScoreEditorCallbacks() {
  return {
    onSelectionChange: updateSelectionUI,
    onMutate,
    onAddNote: (t, pitch) => {
      const added = addHitAt(t, pitch, 96, "user");
      if (added) {
        state.selectedIds.clear();
        state.selectedIds.add(added.id);
        updateSelectionUI();
        onMutate(true);
      }
    },
  };
}

function scheduleSave() {
  if (!state.project) return;
  dirtyUnsaved = true;
  writeLocalCache();
  clearTimeout(saveTimer);
  els.saveStatus.textContent = "Zapisuję…";
  saveTimer = setTimeout(async () => {
    try {
      const ui = {
        collapsed_groups: Array.from(state.collapsedGroups),
        collapsed_tracks: Array.from(state.collapsedTracks),
        overlay_mode: state.overlayMode,
      };
      state.project.ui = ui;
      state.project.thresholds = { ...state.thresholds };
      state.project.grid.snap = state.snap;
      const r = await fetch("/api/project/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: state.dir,
          hits: state.project.hits,
          grid: state.project.grid,
          thresholds: state.project.thresholds,
          ui,
          title: state.project.title,
          composer: state.project.composer || "",
          active_draft: state.project.active_draft || "",
          warp: state.project.warp || undefined,
        }),
      });
      if (r.ok) {
        dirtyUnsaved = false;
        try { localStorage.removeItem(cacheKeyFor(state.dir)); } catch (_) {}
        els.saveStatus.textContent = "Zapisano ✓";
      } else els.saveStatus.textContent = "Błąd zapisu";
    } catch (_) {
      els.saveStatus.textContent = "Błąd zapisu (w cache)";
    }
  }, 450);
}

function scheduleRenderScore(rebuildLinear = false) {
  if (!state.project) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => renderScoreNow(rebuildLinear), 1100);
}

async function renderScoreNow(rebuildLinear = false) {
  if (!state.project) return;
  els.saveStatus.textContent = "Renderuję nuty…";
  els.refreshScoreBtn.disabled = true;
  try {
    const r = await fetch("/api/project/render_score", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dir: state.dir,
        hits: state.project.hits,
        grid: state.project.grid,
        warp: state.project.warp || {},
        warp_mode: state.warpMode,
        title: state.project.title,
        composer: state.project.composer || "",
        rebuild_linear_map: rebuildLinear,
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "Błąd renderowania");
    state.project.render = d.render;
    state.project.grid = d.grid;
    renderScorePages(els, (sec) => seekTo(sec), getScoreEditorCallbacks());
    updateScoreCursor(els, state.audioTime, false);
    els.saveStatus.textContent = "Nuty aktualne ✓";
  } catch (err) {
    els.saveStatus.textContent = `Błąd nut: ${err.message.slice(0, 32)}`;
  } finally {
    els.refreshScoreBtn.disabled = false;
  }
}

function onMutate(reRenderScore = true) {
  if (state.playing) audio.resyncMidiCursor(state.audioTime);
  refreshGutters();
  refreshStats();
  drawAll();
  scheduleSave();
  if (reRenderScore && state.autoRender) scheduleRenderScore(false);
}

function updateSelectionUI() {
  const n = state.selectedIds.size;
  els.batchBar.classList.toggle("hidden", n === 0);
  els.batchCount.textContent = `Zaznaczono: ${n}`;
  syncScoreNoteSelection(els);
}

/* =========================================================================
   Open Project / Switch Draft
   ========================================================================= */
async function openProject(dirPath) {
  pause();
  els.audioStatus.textContent = "Ładuję projekt…";
  const r = await fetch(dirPath ? `/api/project?dir=${encodeURIComponent(dirPath)}` : "/api/project");
  const p = await r.json();
  if (!r.ok) throw new Error(p.error || "Nie udało się otworzyć projektu");

  state.dir = p.dir;
  state.token = p.token;
  state.project = p;
  state.duration = p.duration || 0;
  state.audioTime = 0;
  state.loopA = state.loopB = state.loopBarNum = null;
  state.selectedIds.clear();
  state.undoStack = [];
  state.redoStack = [];
  state.solo.clear();
  state.mute.clear();
  state.midiSolo.clear();
  state.midiMute.clear();
  // When DrumSep stems exist, mute mix/original tracks by default so S/M matches reality (user can solo/unmute either anytime!)
  const hasDrumsep = (p.stems || []).some((s) => s.group === "drumsep");
  if (hasDrumsep) {
    state.mute.add("drums");
    state.mute.add("original");
  }
  state.trackScale = 1.0;

  // Restore UI settings & keep project URL + localStorage cache synced across refreshes
  state.collapsedGroups = new Set(p.ui?.collapsed_groups || []);
  state.collapsedTracks = new Set(p.ui?.collapsed_tracks || []);
  state.overlayMode = p.ui?.overlay_mode || "per_stem";
  state.thresholds = { enabled: false, ghost_vel: 68, ghost_db: 5.5, accent_vel: 98, accent_db: 3.8, ...(p.thresholds || {}) };
  state.snap = p.grid?.snap || "1/16";
  let restoredCache = false;
  let cachedView = null;
  try {
    localStorage.setItem(CACHE_LAST_DIR, p.dir);
    history.replaceState(null, "", `?dir=${encodeURIComponent(p.dir)}`);
    const rawC = localStorage.getItem(cacheKeyFor(p.dir));
    if (rawC) {
      const c = JSON.parse(rawC);
      if (Array.isArray(c.hits)) { p.hits = c.hits; restoredCache = true; }
      if (c.grid) p.grid = c.grid;
      if (c.thresholds) state.thresholds = c.thresholds;
      if (c.ui) {
        state.collapsedGroups = new Set(c.ui.collapsed_groups || []);
        state.collapsedTracks = new Set(c.ui.collapsed_tracks || []);
        state.overlayMode = c.ui.overlay_mode || state.overlayMode;
      }
      if (c.view) {
        cachedView = c.view;
        state.snap = c.view.snap || state.snap;
        if (typeof c.view.trackScale === "number") state.trackScale = c.view.trackScale;
        if (Array.isArray(c.view.midiSolo)) state.midiSolo = new Set(c.view.midiSolo);
        if (Array.isArray(c.view.midiMute)) state.midiMute = new Set(c.view.midiMute);
      }
    }
  } catch (_) {}

  // Sync controls
  els.folderName.textContent = p.title || p.dir.split("/").pop();
  els.folderName.title = p.dir;
  document.title = `Drum Studio — ${p.title}`;
  els.snapSelect.value = state.snap;
  els.bpmInput.value = String(p.grid?.bpm || 120);
  els.timeSigSelect.value = p.grid?.time_sig || "4/4";
  syncOffsetUI(Number(p.grid?.offset_sec) || 0);
  els.threshEnable.checked = !!state.thresholds.enabled;
  els.ghostVelSlider.value = String(state.thresholds.ghost_vel); els.ghostVelVal.textContent = String(state.thresholds.ghost_vel);
  els.ghostDbSlider.value = String(state.thresholds.ghost_db); els.ghostDbVal.textContent = Number(state.thresholds.ghost_db).toFixed(1);
  els.accentVelSlider.value = String(state.thresholds.accent_vel); els.accentVelVal.textContent = String(state.thresholds.accent_vel);
  els.accentDbSlider.value = String(state.thresholds.accent_db); els.accentDbVal.textContent = Number(state.thresholds.accent_db).toFixed(1);
  els.toggleThreshBtn.classList.toggle("active", !!state.thresholds.enabled);
  document.querySelectorAll(".seg-btn[data-overlay]").forEach((b) => b.classList.toggle("active", b.dataset.overlay === state.overlayMode));
  state.warpMode = p.warp?.mode || "constant";
  if (state.warpMode === "warped_audio" && !p.warp?.has_warped_audio) state.warpMode = "constant";
  document.querySelectorAll(".seg-btn[data-warp]").forEach((b) => b.classList.toggle("active", b.dataset.warp === state.warpMode));
  updateCollapseButtons();
  updateSelectionUI();
  updateLoopUI();

  // Populate draft selector
  els.draftSelect.innerHTML = "";
  (p.drafts || []).forEach((d) => {
    const opt = document.createElement("option");
    opt.value = d.id;
    opt.textContent = `${d.label} (${d.count ?? 0})`;
    if (d.id === p.active_draft) opt.selected = true;
    els.draftSelect.appendChild(opt);
  });

  // Video setup
  if (p.video) {
    els.coverVideo.src = mediaUrl(p.video);
    els.coverVideo.classList.remove("hidden");
    els.videoPlaceholder.classList.add("hidden");
    els.videoOverlay.classList.remove("hidden");
    els.coverVideo.load();
  } else {
    els.coverVideo.removeAttribute("src");
    els.coverVideo.classList.add("hidden");
    els.videoPlaceholder.classList.remove("hidden");
    els.videoOverlay.classList.add("hidden");
  }

  // Peaks (automatically loads warped peaks if project saved in warped_audio mode)
  state.peaks = null;
  try {
    const useW = state.warpMode === "warped_audio" && !!p.warp?.has_warped_audio;
    if (useW && p.warp?.warped_duration) state.duration = p.warp.warped_duration;
    const pr = await fetch(`/api/peaks?dir=${encodeURIComponent(p.dir)}${useW ? "&warped=1" : ""}`);
    if (pr.ok) {
      const pd = await pr.json();
      const tracks = {};
      for (const [k, v] of Object.entries(pd.tracks || {})) tracks[k] = { peak: v.peak, bins: v.bins, arr: decodeB64(v.b64) };
      state.peaks = { bins_per_sec: pd.bins_per_sec || 1000, tracks };
    }
  } catch (_) {}

  // Siblings
  loadSiblings(p.dir);
  refreshGutters();
  refreshStats();
  fitWaveZoom();
  renderScorePages(els, (sec) => seekTo(sec), getScoreEditorCallbacks());
  if (cachedView) {
    if (!cachedView.fitMode && cachedView.pxPerSec) { state.pxPerSec = cachedView.pxPerSec; state.fitMode = false; state.scrollSec = cachedView.scrollSec || 0; syncHScroll(); }
    if (cachedView.audioTime) { state.audioTime = Math.min(state.duration || 0, cachedView.audioTime); }
  }
  updateScoreCursor(els, state.audioTime, false);
  if (restoredCache) {
    toast("Przywrócono zmiany z cache ✓");
    scheduleSave();
    scheduleRenderScore(true);
  } else if ((p.render?.warp_mode || "constant") !== state.warpMode) {
    scheduleRenderScore(true);
  }

  // Peak stem dropdown
  els.peakStemSelect.innerHTML = "";
  (p.stems || []).forEach((s) => {
    const opt = document.createElement("option");
    opt.value = s.id; opt.textContent = s.label;
    if (s.id === "snare") opt.selected = true;
    els.peakStemSelect.appendChild(opt);
  });

  const useWarpedInit = state.warpMode === "warped_audio" && !!p.warp?.has_warped_audio;
  if (useWarpedInit && p.warp?.has_warped_video && p.warp?.warped_video) {
    els.coverVideo.src = mediaUrl(p.warp.warped_video, String(p.warp.warped_version || 1));
  }
  audio.loadSamples();
  audio.loadStems(p, (msg) => { els.audioStatus.textContent = msg; }, useWarpedInit);
  drawAll();
}

async function loadSiblings(dirPath) {
  try {
    const r = await fetch(`/api/siblings?dir=${encodeURIComponent(dirPath)}`);
    if (!r.ok) return;
    const d = await r.json();
    els.siblingPills.innerHTML = "";
    const sibs = d.siblings || [];
    if (sibs.length <= 1) return;
    sibs.slice(0, 5).forEach((s) => {
      const b = document.createElement("button");
      b.className = "pill" + (s.path === state.dir ? " active" : "");
      b.textContent = (s.has_video ? "🎬 " : "") + s.name;
      b.onclick = () => openProject(s.path).catch((e) => alert(e.message));
      els.siblingPills.appendChild(b);
    });
  } catch (_) {}
}

/* =========================================================================
   Transport, Loop, Video Sync & Zoom
   ========================================================================= */
function seekTo(sec) {
  const c = Math.max(0, Math.min(state.duration || 0, sec));
  state.audioTime = c;
  state.playStartPos = c;
  requestVideoSeek(c, true);
  if (state.playing) {
    audio.start(c);
    if (els.coverVideo.src) { els.coverVideo.playbackRate = state.rate; els.coverVideo.play().catch(() => {}); }
  }
  ensurePlayheadVisible();
  els.timeLabel.textContent = fmtTime(c);
  if (els.coverVideo.src) els.videoTimeBadge.textContent = fmtTime(c) + c.toFixed(3).slice(-1);
  updateScoreCursor(els, c, true);
  drawAll();
}

function play() {
  if (!state.project) return;
  if (state.audioTime >= state.duration - 0.05) state.audioTime = state.loopA ?? 0;
  state.playStartPos = state.loopA !== null ? state.loopA : state.audioTime;
  state.playing = true;
  els.playBtn.textContent = "⏸";
  audio.start(state.audioTime);
  if (els.coverVideo.src) {
    requestVideoSeek(state.audioTime, false);
    els.coverVideo.playbackRate = state.rate;
    els.coverVideo.play().catch(() => {});
  }
}

function toggleAudioMidiAB() {
  if (!state.project) return;
  const goingToMidi = state.audioMode !== "midi_only";
  if (goingToMidi) {
    state.prevAudioMode = state.audioMode || "stems";
    state.audioMode = "midi_only";
    state.midiOn = true;
  } else {
    state.audioMode = state.prevAudioMode && state.prevAudioMode !== "midi_only" ? state.prevAudioMode : "stems";
    state.midiOn = false;
  }
  els.audioMode.value = state.audioMode;
  els.midiToggleBtn.classList.toggle("active", state.midiOn);
  audio.updateGains();

  const label = goingToMidi
    ? (state.midiSolo.size > 0 || state.midiMute.size > 0 ? "MIDI (mikser)" : "TYLKO MIDI")
    : `Ścieżki (${state.audioMode})`;
  if (state.playing) {
    const rewindTo = state.loopA !== null ? state.loopA : state.playStartPos;
    seekTo(rewindTo);
    toast(`A/B: ${label} · od ${fmtTime(rewindTo)}`);
  } else {
    toast(`A/B: ${label}`);
  }
}

function pause() {
  if (!state.playing) return;
  state.audioTime = audio.currentTime();
  state.playing = false;
  els.playBtn.textContent = "▶";
  audio.stop();
  if (els.coverVideo.src) {
    els.coverVideo.pause();
    try { els.coverVideo.currentTime = state.audioTime; } catch (_) {}
  }
}

function togglePlay() { if (state.playing) pause(); else play(); }

function updateLoopUI() {
  if (state.loopA !== null && state.loopB !== null) {
    els.loopInfo.textContent = state.loopBarNum
      ? `Pętla T${state.loopBarNum}`
      : `A–B: ${fmtTime(state.loopA)}–${fmtTime(state.loopB)}`;
    els.loopInfo.classList.remove("hidden");
    els.clearLoopBtn.classList.remove("hidden");
    els.loopBarBtn.classList.toggle("active", state.loopBarNum !== null);
  } else {
    els.loopInfo.classList.add("hidden");
    els.clearLoopBtn.classList.add("hidden");
    els.loopBarBtn.classList.remove("active");
  }
}

function getWaveWidth() { return Math.max(100, els.canvasWrap.clientWidth); }
function syncHScroll() {
  const w = getWaveWidth();
  const dur = Math.max(1, state.duration || 10);
  els.hScrollInner.style.width = `${Math.max(w, Math.round(dur * state.pxPerSec))}px`;
  els.hScroll.scrollLeft = Math.round(state.scrollSec * state.pxPerSec);
  const vis = w / state.pxPerSec;
  els.zoomLabel.textContent = state.fitMode ? "Całość" : `${vis.toFixed(vis < 10 ? 1 : 0)} s`;
}
function fitWaveZoom() {
  const w = getWaveWidth();
  state.pxPerSec = w / Math.max(1, state.duration || 10);
  state.fitMode = true; state.scrollSec = 0;
  syncHScroll(); drawAll();
}
function setWaveZoom(pps, anchorFrac = 0.5) {
  const w = getWaveWidth();
  const dur = Math.max(1, state.duration || 10);
  const minPps = w / dur;
  const anchorSec = state.scrollSec + (w * anchorFrac) / state.pxPerSec;
  state.pxPerSec = Math.max(minPps, Math.min(900, pps));
  state.fitMode = Math.abs(state.pxPerSec - minPps) < 0.5;
  state.scrollSec = Math.max(0, Math.min(Math.max(0, dur - w / state.pxPerSec), anchorSec - (w * anchorFrac) / state.pxPerSec));
  syncHScroll(); drawAll();
}
function ensurePlayheadVisible() {
  const vis = getWaveWidth() / state.pxPerSec;
  if (state.audioTime < state.scrollSec + vis * 0.05 || state.audioTime > state.scrollSec + vis * 0.90) {
    state.scrollSec = Math.max(0, Math.min(Math.max(0, (state.duration || 10) - vis), state.audioTime - vis * 0.15));
    syncHScroll();
  }
}

function tick() {
  if (state.playing) {
    let t = audio.currentTime();
    if (state.loopA !== null && state.loopB !== null && t >= state.loopB) {
      t = state.loopA;
      audio.start(t);
      requestVideoSeek(t, true);
    } else if (state.duration > 0 && t >= state.duration) {
      pause(); state.audioTime = state.duration;
    }
    state.audioTime = t;
    // Never interrupt an active video seek; resync only on real drift (>0.22s) with cooldown!
    const v = els.coverVideo;
    if (v.src && !v.paused && !v.seeking && (performance.now() - lastVideoResyncAt) > 450 && Math.abs(v.currentTime - t) > 0.22) {
      requestVideoSeek(t, true);
    }
    ensurePlayheadVisible();
    els.timeLabel.textContent = fmtTime(t);
    if (els.coverVideo.src) els.videoTimeBadge.textContent = fmtTime(t) + t.toFixed(3).slice(-1);
    updateScoreCursor(els, t, true);
    drawAll();
  }
  requestAnimationFrame(tick);
}

/* =========================================================================
   Palette, Undo/Redo, Batch Actions & Modals
   ========================================================================= */
function renderPalette() {
  els.drumPalette.innerHTML = "";
  els.batchPitchSelect.innerHTML = "";
  els.peakPitchSelect.innerHTML = "";
  for (const d of DRUM_PALETTE) {
    const btn = document.createElement("button");
    btn.className = "pal-chip" + (d.pitch === state.activePitch ? " active" : "");
    btn.style.color = d.color;
    btn.title = `${d.label} (MIDI ${d.pitch}, klawisz ${d.key.toUpperCase()})`;
    btn.innerHTML = `<span class="pal-swatch" style="background:${d.color}"></span><span>${d.code}</span><span class="pal-key">${d.key}</span>`;
    btn.onclick = () => {
      state.activePitch = d.pitch;
      audio.previewHit(d.pitch, 100);
      renderPalette();
    };
    els.drumPalette.appendChild(btn);

    const o1 = new Option(`${d.code} — ${d.label}`, String(d.pitch));
    els.batchPitchSelect.add(o1);
    const o2 = new Option(`${d.code} — ${d.label}`, String(d.pitch));
    if (d.pitch === 38) o2.selected = true;
    els.peakPitchSelect.add(o2);
  }
}

function doUndo() {
  if (!state.project || !state.undoStack.length) return;
  state.redoStack.push(JSON.stringify(state.project.hits));
  state.project.hits = JSON.parse(state.undoStack.pop());
  state.selectedIds.clear();
  updateSelectionUI();
  onMutate(true);
}
function doRedo() {
  if (!state.project || !state.redoStack.length) return;
  state.undoStack.push(JSON.stringify(state.project.hits));
  state.project.hits = JSON.parse(state.redoStack.pop());
  state.selectedIds.clear();
  updateSelectionUI();
  onMutate(true);
}

function syncOffsetUI(sec) {
  const v = Number(sec) || 0;
  els.offsetSlider.value = String(Math.max(-5, Math.min(5, v)));
  els.offsetVal.textContent = `${v >= 0 ? "+" : ""}${v.toFixed(2)}s`;
}

function setDownbeatAt(sec) {
  if (!state.project) return;
  const off = Math.round(Math.max(-5, sec) * 10000) / 10000;
  state.project.grid.offset_sec = off;
  syncOffsetUI(off);
  scheduleSave();
  renderScoreNow(true);
  drawAll();
  toast(`„Raz” ustawione na ${fmtTime(sec)}`);
}

function wireUI() {
  renderPalette();
  els.coverVideo.addEventListener("seeked", () => {
    if (pendingVideoSeek !== null) {
      const target = pendingVideoSeek;
      pendingVideoSeek = null;
      if (Math.abs(els.coverVideo.currentTime - target) > 0.03) {
        lastVideoResyncAt = performance.now();
        try { els.coverVideo.currentTime = target; } catch (_) {}
      }
    }
  });

  // Transport
  els.playBtn.onclick = togglePlay;
  els.recBtn.onclick = () => {
    state.recording = !state.recording;
    els.recBtn.classList.toggle("active", state.recording);
    toast(state.recording ? "NAGRYWANIE: użyj klawiszy K/X/C/V/B/A/S/D..." : "Gotowe");
    if (state.recording && !state.playing) play();
    drawAll();
  };
  els.metroBtn.onclick = () => {
    state.metronome = !state.metronome;
    els.metroBtn.classList.toggle("active", state.metronome);
  };
  els.prevBarBtn.onclick = () => {
    const list = getMeasureList();
    if (!list.length) { seekTo(Math.max(0, state.audioTime - getBarSec())); return; }
    const cur = getMeasureBoundsAt(state.audioTime);
    const idx = list.findIndex((m) => m.num === cur.num);
    if (idx > 0) seekTo(list[idx - 1].audio_start);
    else seekTo(list[0].audio_start);
  };
  els.nextBarBtn.onclick = () => {
    const list = getMeasureList();
    if (!list.length) { seekTo(state.audioTime + getBarSec()); return; }
    const cur = getMeasureBoundsAt(state.audioTime);
    const idx = list.findIndex((m) => m.num === cur.num);
    if (idx >= 0 && idx + 1 < list.length) seekTo(list[idx + 1].audio_start);
    else seekTo(cur.audio_end);
  };
  els.loopBarBtn.onclick = () => {
    if (state.loopBarNum !== null) { state.loopA = state.loopB = state.loopBarNum = null; }
    else {
      const m = getMeasureBoundsAt(state.audioTime);
      state.loopA = m.audio_start; state.loopB = m.audio_end; state.loopBarNum = m.num;
    }
    updateLoopUI(); drawAll();
  };
  els.clearLoopBtn.onclick = () => { state.loopA = state.loopB = state.loopBarNum = null; updateLoopUI(); drawAll(); };
  els.audioMode.onchange = () => {
    state.audioMode = els.audioMode.value;
    if (state.audioMode !== "midi_only") state.prevAudioMode = state.audioMode;
    audio.updateGains();
  };
  els.midiToggleBtn.onclick = () => {
    state.midiOn = !state.midiOn;
    els.midiToggleBtn.classList.toggle("active", state.midiOn);
    if (state.midiOn && state.playing) audio.resyncMidiCursor(audio.currentTime());
    audio.updateGains();
  };
  els.midiMixerBtn.onclick = (e) => {
    e.stopPropagation();
    renderMidiMixer();
    els.midiMixerPopover.classList.toggle("hidden");
  };
  els.midiMixerResetBtn.onclick = () => {
    state.midiSolo.clear();
    state.midiMute.clear();
    renderMidiMixer();
    writeLocalCache();
  };
  document.addEventListener("click", (e) => {
    if (!els.midiMixerPopover.contains(e.target) && e.target !== els.midiMixerBtn) {
      els.midiMixerPopover.classList.add("hidden");
    }
  });
  els.lrSplitBtn.onclick = () => {
    state.lrSplit = !state.lrSplit;
    if (state.lrSplit && !state.midiOn) {
      state.midiOn = true;
      els.midiToggleBtn.classList.add("active");
      if (state.playing) audio.resyncMidiCursor(audio.currentTime());
    }
    els.lrSplitBtn.classList.toggle("active", state.lrSplit);
    audio.updateGains();
  };
  els.speedSelect.onchange = () => {
    state.rate = parseFloat(els.speedSelect.value) || 1;
    if (els.coverVideo.src) els.coverVideo.playbackRate = state.rate;
    if (state.playing) audio.start(state.audioTime);
  };
  els.toggleVideoBtn.onclick = () => {
    const hide = !els.videoPane.classList.contains("hidden");
    els.videoPane.classList.toggle("hidden", hide);
    els.vSplitter.classList.toggle("hidden", hide);
    els.toggleVideoBtn.classList.toggle("active", !hide);
    setTimeout(() => state.fitMode ? fitWaveZoom() : (syncHScroll(), drawAll()), 20);
  };

  // Tools & Grid
  els.toolSelectBtn.onclick = () => { state.tool = "select"; els.toolSelectBtn.classList.add("active"); els.toolPencilBtn.classList.remove("active"); };
  els.toolPencilBtn.onclick = () => { state.tool = "pencil"; els.toolPencilBtn.classList.add("active"); els.toolSelectBtn.classList.remove("active"); };
  els.snapSelect.onchange = () => { state.snap = els.snapSelect.value; scheduleSave(); drawAll(); };
  els.bpmInput.onchange = () => {
    if (!state.project) return;
    const v = Math.max(40, Math.min(240, parseFloat(els.bpmInput.value) || 120));
    state.project.grid.bpm = v; els.bpmInput.value = String(v);
    scheduleSave(); scheduleRenderScore(true); drawAll();
  };
  els.bpmHalfBtn.onclick = () => { els.bpmInput.value = String(Math.max(40, Math.round((Number(els.bpmInput.value) || 120) / 2))); els.bpmInput.onchange(); };
  els.bpmDoubleBtn.onclick = () => { els.bpmInput.value = String(Math.min(240, Math.round((Number(els.bpmInput.value) || 120) * 2))); els.bpmInput.onchange(); };
  els.timeSigSelect.onchange = () => {
    if (!state.project) return;
    state.project.grid.time_sig = els.timeSigSelect.value;
    scheduleSave(); scheduleRenderScore(true); drawAll();
  };
  els.setDownbeatBtn.onclick = () => setDownbeatAt(state.audioTime);
  const applyOffset = (val, rerender = false) => {
    if (!state.project) return;
    const clamped = Math.round(Math.max(-10, Math.min(60, val)) * 1000) / 1000;
    state.project.grid.offset_sec = clamped;
    syncOffsetUI(clamped);
    drawAll();
    scheduleSave();
    if (rerender) scheduleRenderScore(true);
  };
  els.offsetSlider.addEventListener("input", () => applyOffset(parseFloat(els.offsetSlider.value) || 0, false));
  els.offsetSlider.addEventListener("change", () => applyOffset(parseFloat(els.offsetSlider.value) || 0, true));
  els.offsetDecBtn.onclick = (e) => applyOffset((Number(state.project?.grid?.offset_sec) || 0) - (e.shiftKey ? 0.1 : 0.01), true);
  els.offsetIncBtn.onclick = (e) => applyOffset((Number(state.project?.grid?.offset_sec) || 0) + (e.shiftKey ? 0.1 : 0.01), true);
  els.offsetResetBtn.onclick = () => applyOffset(0, true);
  els.undoBtn.onclick = doUndo;
  els.redoBtn.onclick = doRedo;

  // Draft switcher (preserves locked hits if user chooses)
  els.draftSelect.onchange = async () => {
    const vid = els.draftSelect.value;
    if (!vid || !state.project) return;
    try {
      const r = await fetch(`/api/draft?dir=${encodeURIComponent(state.dir)}&id=${encodeURIComponent(vid)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      const locked = (state.project.hits || []).filter((h) => h.locked);
      pushUndo();
      if (locked.length > 0 && confirm(`Masz ${locked.length} ręcznie edytowanych uderzeń (🔒).\n\nOK = zachowaj je i zastąp tylko AI\nAnuluj = zastąp wszystko nowym szkicem`)) {
        state.project.hits = [...locked, ...d.hits].sort((a, b) => a.time - b.time || a.pitch - b.pitch);
      } else {
        state.project.hits = d.hits;
      }
      state.project.active_draft = vid;
      state.selectedIds.clear();
      updateSelectionUI();
      onMutate(true);
    } catch (err) {
      alert(err.message);
    }
  };

  // Collapsing & Overlay mode
  els.toggleDrumsepBtn.onclick = () => {
    if (state.collapsedGroups.has("drumsep")) state.collapsedGroups.delete("drumsep");
    else state.collapsedGroups.add("drumsep");
    updateCollapseButtons(); refreshGutters(); drawAll(); scheduleSave();
  };
  els.collapseAllBtn.onclick = () => {
    const stems = state.project?.stems || [];
    const anyExpanded = stems.some((s) => !(s.group === "drumsep" ? state.collapsedGroups.has("drumsep") : state.collapsedTracks.has(s.id)));
    if (anyExpanded) {
      state.collapsedGroups.add("drumsep");
      stems.forEach((s) => { if (s.group !== "drumsep") state.collapsedTracks.add(s.id); });
    } else {
      state.collapsedGroups.delete("drumsep");
      state.collapsedTracks.clear();
    }
    updateCollapseButtons(); refreshGutters(); drawAll(); scheduleSave();
  };
  document.querySelectorAll(".seg-btn[data-overlay]").forEach((btn) => {
    btn.onclick = () => {
      state.overlayMode = btn.dataset.overlay;
      document.querySelectorAll(".seg-btn[data-overlay]").forEach((b) => b.classList.toggle("active", b === btn));
      refreshGutters(); drawAll(); scheduleSave();
    };
  });
  document.querySelectorAll(".seg-btn[data-warp]").forEach((btn) => {
    btn.onclick = () => switchWarpMode(btn.dataset.warp);
  });
  els.warpOpenBtn.onclick = openWarpModal;

  // Live Thresholds (modifies ONLY unlocked hits!)
  els.toggleThreshBtn.onclick = (e) => { e.stopPropagation(); els.threshPopover.classList.toggle("hidden"); };
  document.addEventListener("click", (e) => { if (!els.threshPopover.contains(e.target) && e.target !== els.toggleThreshBtn) els.threshPopover.classList.add("hidden"); });
  const onThresh = () => {
    state.thresholds = {
      enabled: els.threshEnable.checked,
      ghost_vel: Number(els.ghostVelSlider.value),
      ghost_db: Number(els.ghostDbSlider.value),
      accent_vel: Number(els.accentVelSlider.value),
      accent_db: Number(els.accentDbSlider.value),
    };
    els.ghostVelVal.textContent = String(state.thresholds.ghost_vel);
    els.ghostDbVal.textContent = state.thresholds.ghost_db.toFixed(1);
    els.accentVelVal.textContent = String(state.thresholds.accent_vel);
    els.accentDbVal.textContent = state.thresholds.accent_db.toFixed(1);
    els.toggleThreshBtn.classList.toggle("active", state.thresholds.enabled);
    if (state.thresholds.enabled) {
      applyThresholdsToUnlockedHits();
      onMutate(true);
    } else {
      scheduleSave();
    }
  };
  [els.threshEnable, els.ghostVelSlider, els.ghostDbSlider, els.accentVelSlider, els.accentDbSlider].forEach((el) => el.addEventListener("input", onThresh));

  // Batch bar actions
  const selHits = () => (state.project?.hits || []).filter((h) => state.selectedIds.has(h.id));
  els.batchSetPitchBtn.onclick = () => {
    const p = Number(els.batchPitchSelect.value);
    pushUndo();
    selHits().forEach((h) => { h.pitch = p; h.locked = true; h.manual = { ...(h.manual || {}), pitch: true }; });
    audio.previewHit(p, 95);
    onMutate(true);
  };
  els.batchQuantBtn.onclick = () => {
    pushUndo();
    selHits().forEach((h) => { h.time = snapTime(h.time); h.locked = true; h.manual = { ...(h.manual || {}), time: true }; });
    state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
    onMutate(true);
  };
  els.batchVelDownBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.vel = Math.max(10, h.vel - 10); h.locked = true; h.manual = { ...(h.manual || {}), vel: true }; }); onMutate(true); };
  els.batchVelUpBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.vel = Math.min(127, h.vel + 10); h.locked = true; h.manual = { ...(h.manual || {}), vel: true }; }); onMutate(true); };
  els.batchGhostBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.ghost = !h.ghost; if (h.ghost) h.accent = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true }; }); onMutate(true); };
  els.batchAccentBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.accent = !h.accent; if (h.accent) h.ghost = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true }; }); onMutate(true); };
  els.batchLockBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.locked = true; }); onMutate(false); };
  els.batchUnlockBtn.onclick = () => { pushUndo(); selHits().forEach((h) => { h.locked = false; h.manual = { time: false, pitch: false, vel: false, flags: false }; }); onMutate(false); };
  els.batchDelBtn.onclick = () => {
    pushUndo();
    state.project.hits = state.project.hits.filter((h) => !state.selectedIds.has(h.id));
    state.selectedIds.clear();
    updateSelectionUI();
    onMutate(true);
  };

  // Zoom & scroll
  els.zoomInBtn.onclick = () => setWaveZoom(state.pxPerSec * 1.6);
  els.zoomOutBtn.onclick = () => setWaveZoom(state.pxPerSec / 1.6);
  els.zoomFitBtn.onclick = fitWaveZoom;
  els.zoomBarBtn.onclick = () => {
    const two = getBarSec() * 2;
    setWaveZoom(getWaveWidth() / two);
    state.scrollSec = Math.max(0, state.audioTime - two * 0.25);
    syncHScroll(); drawAll();
  };
  els.hScroll.addEventListener("scroll", () => {
    const t = els.hScroll.scrollLeft / state.pxPerSec;
    if (Math.abs(t - state.scrollSec) > 0.001) { state.scrollSec = t; drawAll(); }
  });
  els.waveBody.addEventListener("wheel", (e) => {
    if (e.ctrlKey || e.metaKey || (e.shiftKey && state.selectedIds.size === 0)) {
      e.preventDefault();
      const r = els.waveCanvas.getBoundingClientRect();
      setWaveZoom(state.pxPerSec * (e.deltaY < 0 ? 1.28 : 1 / 1.28), Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
    } else if (e.altKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      const maxS = Math.max(0, (state.duration || 10) - getWaveWidth() / state.pxPerSec);
      state.scrollSec = Math.max(0, Math.min(maxS, state.scrollSec + delta / state.pxPerSec));
      syncHScroll(); drawAll();
    }
    // Plain vertical scroll (no Alt/Ctrl/Shift) naturally scrolls tracks up/down!
  }, { passive: false });

  // Score controls
  els.autoRenderChk.onchange = () => { state.autoRender = els.autoRenderChk.checked; };
  els.refreshScoreBtn.onclick = () => renderScoreNow(false);
  els.autoScrollChk.onchange = () => { state.autoScroll = els.autoScrollChk.checked; };
  els.scoreZoomIn.onclick = () => { state.scoreZoom = Math.min(2.2, state.scoreZoom + 0.15); resizeScorePages(els); };
  els.scoreZoomOut.onclick = () => { state.scoreZoom = Math.max(0.55, state.scoreZoom - 0.15); resizeScorePages(els); };
  els.scoreFitBtn.onclick = () => { state.scoreZoom = 1.0; resizeScorePages(els); };

  // Splitters
  let resH = false, resV = false;
  els.hSplitter.addEventListener("mousedown", (e) => { resH = true; document.body.style.userSelect = "none"; e.preventDefault(); });
  els.vSplitter.addEventListener("mousedown", (e) => { resV = true; document.body.style.userSelect = "none"; e.preventDefault(); });
  window.addEventListener("mousemove", (e) => {
    if (resH) {
      const top = els.upperPane.getBoundingClientRect().top;
      els.upperPane.style.height = `${Math.max(20, Math.min(82, ((e.clientY - top) / (window.innerHeight - top)) * 100))}%`;
      drawAll();
    } else if (resV) {
      els.videoPane.style.width = `${Math.max(170, Math.min(window.innerWidth * 0.55, e.clientX))}px`;
      if (state.fitMode) fitWaveZoom(); else { syncHScroll(); drawAll(); }
    }
  });
  window.addEventListener("mouseup", () => { resH = false; resV = false; document.body.style.userSelect = ""; });
  window.addEventListener("resize", () => { if (state.fitMode) fitWaveZoom(); else { syncHScroll(); drawAll(); } resizeScorePages(els); });

  // Editor mouse bindings
  wireEditor(els, {
    onSeek: seekTo,
    onRedraw: drawAll,
    onLoopChange: updateLoopUI,
    onSelectionChange: updateSelectionUI,
    onMutate,
    onToast: toast,
    onSetDownbeat: setDownbeatAt,
    onWarpMarkersChange: () => {
      if (state.loopBarNum !== null) {
        const list = getMeasureList();
        const m = list.find((x) => x.num === state.loopBarNum);
        if (m) { state.loopA = m.audio_start; state.loopB = m.audio_end; updateLoopUI(); }
      }
      scheduleSave();
      scheduleRenderScore(true);
      drawAll();
    },
    onPan: (targetSec) => {
      const maxS = Math.max(0, (state.duration || 10) - getWaveWidth() / state.pxPerSec);
      state.scrollSec = Math.max(0, Math.min(maxS, targetSec));
      syncHScroll();
      drawAll();
    },
    onZoom: (newPps, anchorFrac) => setWaveZoom(newPps, anchorFrac),
    onTrackScale: (newScale) => {
      state.trackScale = newScale;
      refreshGutters();
      drawAll();
    },
  });

  // Modals: Folder, Import, Export, Peaks
  wireModals();

  // Keyboard shortcuts + Tap-to-Record
  window.addEventListener("keydown", (e) => {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); return; }
    if (e.code === "Space") { e.preventDefault(); togglePlay(); return; }
    if (e.key === "1") { els.toolSelectBtn.click(); return; }
    if (e.key === "2") { els.toolPencilBtn.click(); return; }
    if (e.key === "Escape") {
      els.toolSelectBtn.click();
      document.querySelectorAll(".modal,.popover,.ctx-menu").forEach((m) => m.classList.add("hidden"));
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (state.selectedIds.size > 0) { e.preventDefault(); els.batchDelBtn.click(); }
      return;
    }
    if (e.key === "ArrowUp" && state.selectedIds.size > 0 && state.project) {
      e.preventDefault();
      pushUndo();
      let lastP = 38;
      state.project.hits.forEach((h) => {
        if (state.selectedIds.has(h.id)) {
          h.pitch = stepPitchOnStaff(h.pitch, 1); lastP = h.pitch;
          h.locked = true; h.manual = { ...(h.manual || {}), pitch: true };
        }
      });
      audio.previewHit(lastP, 95);
      onMutate(true);
      return;
    }
    if (e.key === "ArrowDown" && state.selectedIds.size > 0 && state.project) {
      e.preventDefault();
      pushUndo();
      let lastP = 38;
      state.project.hits.forEach((h) => {
        if (state.selectedIds.has(h.id)) {
          h.pitch = stepPitchOnStaff(h.pitch, -1); lastP = h.pitch;
          h.locked = true; h.manual = { ...(h.manual || {}), pitch: true };
        }
      });
      audio.previewHit(lastP, 95);
      onMutate(true);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (e.altKey) seekTo(state.audioTime - 1 / 30);
      else if (e.shiftKey) els.prevBarBtn.click();
      else seekTo(state.audioTime - 1.0);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (e.altKey) seekTo(state.audioTime + 1 / 30);
      else if (e.shiftKey) els.nextBarBtn.click();
      else seekTo(state.audioTime + 1.0);
      return;
    }
    if (e.key.toLowerCase() === "l" && !e.ctrlKey) { els.loopBarBtn.click(); return; }
    if (e.key.toLowerCase() === "z" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!e.repeat) toggleAudioMidiAB();
      return;
    }
    if (e.key.toLowerCase() === "m" && !e.ctrlKey) {
      if (e.shiftKey) els.midiToggleBtn.click();
      else els.metroBtn.click();
      return;
    }
    if (e.key.toLowerCase() === "g" && state.selectedIds.size > 0) { els.batchGhostBtn.click(); return; }

    // Tap-to-record drum keys (or brush selection when not recording!)
    const kp = KEY_TO_PITCH.get(e.key.toLowerCase());
    if (kp !== undefined && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (state.recording && state.playing && state.project) {
        const qt = snapTime(audio.currentTime());
        addHitAt(qt, kp, 100, "user");
        onMutate(true);
      } else {
        state.activePitch = kp;
        audio.previewHit(kp, 98);
        renderPalette();
      }
    }
  });
}

function wireModals() {
  // Folder Browser
  els.openFolderBtn.onclick = () => {
    els.folderModalErr.classList.add("hidden");
    els.folderInput.value = state.dir || "";
    els.folderModal.classList.remove("hidden");
    loadBrowse(state.project?.parent_dir || "");
  };
  els.closeFolderModal.onclick = () => els.folderModal.classList.add("hidden");
  els.goPathBtn.onclick = async () => {
    try { await openProject(els.folderInput.value.trim()); els.folderModal.classList.add("hidden"); }
    catch (err) { els.folderModalErr.textContent = err.message; els.folderModalErr.classList.remove("hidden"); }
  };
  els.folderInput.addEventListener("keydown", (e) => { if (e.key === "Enter") els.goPathBtn.click(); });
  els.browseUpBtn.onclick = () => loadBrowse(els.browseUpBtn.dataset.parent || "");

  async function loadBrowse(dir) {
    const r = await fetch(`/api/browse?dir=${encodeURIComponent(dir)}`);
    if (!r.ok) return;
    const d = await r.json();
    els.browseCurrent.textContent = d.dir;
    els.browseUpBtn.dataset.parent = d.parent;
    els.browseList.innerHTML = "";
    if (d.is_project) {
      const row = document.createElement("div"); row.className = "browse-item";
      row.innerHTML = `<span><b>📂 Otwórz ten folder</b></span><span class="badge">Projekt</span>`;
      row.onclick = async () => { await openProject(d.dir); els.folderModal.classList.add("hidden"); };
      els.browseList.appendChild(row);
    }
    for (const sub of d.dirs || []) {
      const row = document.createElement("div"); row.className = "browse-item";
      row.innerHTML = `<span>${sub.is_project ? "🥁" : "📁"} ${sub.name}</span>${sub.is_project ? `<span class="badge">Projekt</span>` : ""}`;
      row.onclick = async () => {
        if (sub.is_project) { await openProject(sub.path); els.folderModal.classList.add("hidden"); }
        else { els.folderInput.value = sub.path; loadBrowse(sub.path); }
      };
      els.browseList.appendChild(row);
    }
  }

  // Import Modal
  els.importBtn.onclick = () => {
    els.importError.classList.add("hidden");
    els.importProgressWrap.classList.add("hidden");
    els.startImportBtn.disabled = false;
    els.importModal.classList.remove("hidden");
  };
  els.closeImportModal.onclick = () => els.importModal.classList.add("hidden");
  els.startImportBtn.onclick = async () => {
    els.importError.classList.add("hidden");
    els.startImportBtn.disabled = true;
    try {
      let inputPath = els.importPathInput.value.trim();
      const inputUrl = els.importUrlInput.value.trim();
      const file = els.importFileInput.files?.[0];
      if (file) {
        els.importProgressWrap.classList.remove("hidden");
        els.importProgressFill.style.width = "4%";
        els.importProgressMsg.textContent = `Wysyłam plik ${file.name}…`;
        const ur = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        const ud = await ur.json();
        if (!ur.ok) throw new Error(ud.error || "Błąd wysyłania pliku");
        inputPath = ud.path;
      }
      if (!inputPath && !inputUrl) throw new Error("Wybierz plik, podaj ścieżkę albo link (yt-dlp).");
      const variants = Array.from(document.querySelectorAll(".imp-var:checked")).map((c) => c.value);
      const r = await fetch("/api/import", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          input_path: inputUrl ? "" : inputPath,
          input_url: inputUrl || undefined,
          title: els.importTitleInput.value.trim() || undefined,
          use_bs_roformer: els.impRoformerChk.checked,
          use_drumsep: els.impDrumsepChk.checked,
          variants: variants.length ? variants : ["0_empty"],
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Błąd startu importu");
      els.importProgressWrap.classList.remove("hidden");

      const poll = setInterval(async () => {
        const sr = await fetch(`/api/import/status?job_id=${encodeURIComponent(d.job_id)}`);
        const st = await sr.json();
        els.importProgressFill.style.width = `${Math.round((st.progress || 0) * 100)}%`;
        els.importProgressMsg.textContent = st.message || "";
        if (st.state === "done") {
          clearInterval(poll);
          els.importModal.classList.add("hidden");
          els.startImportBtn.disabled = false;
          await openProject(st.project_dir);
        } else if (st.state === "error") {
          clearInterval(poll);
          els.importError.textContent = st.error || "Błąd importu";
          els.importError.classList.remove("hidden");
          els.startImportBtn.disabled = false;
        }
      }, 600);
    } catch (err) {
      els.importError.textContent = err.message;
      els.importError.classList.remove("hidden");
      els.startImportBtn.disabled = false;
    }
  };

  // Export Modal
  els.exportBtn.onclick = () => {
    if (!state.project) return;
    els.expTitleInput.value = state.project.title || "";
    els.expComposerInput.value = state.project.composer || "";
    els.exportResult.classList.add("hidden");
    els.exportError.classList.add("hidden");
    els.exportModal.classList.remove("hidden");
  };
  els.closeExportModal.onclick = () => els.exportModal.classList.add("hidden");
  els.runExportBtn.onclick = async () => {
    if (!state.project) return;
    els.exportError.classList.add("hidden");
    els.exportResult.classList.add("hidden");
    els.runExportBtn.disabled = true;
    try {
      const formats = Array.from(document.querySelectorAll(".exp-fmt:checked")).map((c) => c.value);
      const r = await fetch("/api/project/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: state.dir, hits: state.project.hits, grid: state.project.grid,
          warp: state.project.warp || {}, warp_mode: state.warpMode,
          title: els.expTitleInput.value.trim() || state.project.title,
          composer: els.expComposerInput.value.trim(),
          out_dir: els.expOutDirInput.value.trim() || undefined,
          formats,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Błąd eksportu");
      els.exportResult.innerHTML = `<div class="muted">Zapisano w: <code>${d.export_dir}</code></div>` +
        (d.files || []).map((f) => `<a href="${f.url}" download="${f.name}">⬇ ${f.name}</a>`).join("");
      els.exportResult.classList.remove("hidden");
    } catch (err) {
      els.exportError.textContent = err.message;
      els.exportError.classList.remove("hidden");
    } finally {
      els.runExportBtn.disabled = false;
    }
  };

  // Smart Peak-to-MIDI Modal
  els.peakDetectBtn.onclick = () => {
    if (!state.project) return;
    const m = getMeasureBoundsAt(state.audioTime);
    const t0 = state.loopA ?? m.audio_start;
    const t1 = state.loopB ?? m.audio_end;
    els.peakRangeLabel.textContent = `Zakres: ${fmtTime(t0)} – ${fmtTime(t1)} (siatka ${state.snap})`;
    els.peakRangeLabel.dataset.t0 = String(t0);
    els.peakRangeLabel.dataset.t1 = String(t1);
    els.peakModal.classList.remove("hidden");
  };
  els.closePeakModal.onclick = () => els.peakModal.classList.add("hidden");
  els.peakThrSlider.oninput = () => { els.peakThrVal.textContent = `${els.peakThrSlider.value} dB`; };
  els.peakGapSlider.oninput = () => { els.peakGapVal.textContent = `${els.peakGapSlider.value} ms`; };
  els.runPeakBtn.onclick = async () => {
    try {
      const r = await fetch("/api/project/detect_peaks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: state.dir,
          stem_id: els.peakStemSelect.value,
          pitch: Number(els.peakPitchSelect.value),
          t_start: Number(els.peakRangeLabel.dataset.t0 || 0),
          t_end: Number(els.peakRangeLabel.dataset.t1 || 10),
          threshold_db: Number(els.peakThrSlider.value),
          min_gap_ms: Number(els.peakGapSlider.value),
          snap: state.snap,
          bpm: Number(getGrid().bpm) || 120,
          offset_sec: Number(getGrid().offset_sec) || 0,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Błąd wykrywania pików");
      pushUndo();
      state.project.hits.push(...(d.hits || []));
      state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
      els.peakModal.classList.add("hidden");
      onMutate(true);
      toast(`Dodano ${(d.hits || []).length} pików z fali`);
    } catch (err) {
      alert(err.message);
    }
  };

  // Warp / Elastic Grid Modal
  els.closeWarpModal.onclick = () => els.warpModal.classList.add("hidden");
  els.warpDetectBtn.onclick = async () => {
    if (!state.project) return;
    els.warpError.classList.add("hidden");
    els.warpStatusMsg.textContent = "Wykrywam bity (beat-this)…";
    els.warpDetectBtn.disabled = true;
    try {
      const r = await fetch("/api/project/detect_beats", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dir: state.dir, hits: state.project.hits }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Błąd wykrywania bitów");
      state.project.warp = d.warp;
      els.warpBpmInput.value = String(d.warp.target_bpm || 120);
      els.warpMarkerInfo.textContent = `Znaczniki bitów: ${(d.warp.markers || []).length} (${d.warp.target_bpm} BPM, ${d.warp.time_sig})`;
      els.warpStatusMsg.textContent = "Gotowe! Możesz teraz włączyć elastyczną siatkę albo wyprostować audio.";
    } catch (err) {
      els.warpError.textContent = err.message;
      els.warpError.classList.remove("hidden");
      els.warpStatusMsg.textContent = "";
    } finally {
      els.warpDetectBtn.disabled = false;
    }
  };
  els.warpClearBtn.onclick = () => {
    if (!state.project) return;
    getWarp().markers = [];
    els.warpMarkerInfo.textContent = "Znaczniki bitów: 0";
    if (state.warpMode === "elastic") switchWarpMode("constant");
    scheduleSave();
  };
  els.warpUseElasticBtn.onclick = async () => {
    if ((getWarp().markers || []).length < 2) {
      await els.warpDetectBtn.onclick();
    }
    if ((getWarp().markers || []).length >= 2) {
      els.warpModal.classList.add("hidden");
      await switchWarpMode("elastic");
    }
  };
  els.warpRunAudioBtn.onclick = async () => {
    if (!state.project) return;
    if ((getWarp().markers || []).length < 2) {
      await els.warpDetectBtn.onclick();
    }
    if ((getWarp().markers || []).length < 2) return;
    els.warpError.classList.add("hidden");
    els.warpRunAudioBtn.disabled = true;
    els.warpStatusMsg.textContent = "Prostuję wszystkie ścieżki audio (i wideo, jeśli zaznaczone)…";
    try {
      const r = await fetch("/api/project/warp_audio", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dir: state.dir,
          markers: getWarp().markers,
          target_bpm: parseFloat(els.warpBpmInput.value) || getWarp().target_bpm || 120,
          method: els.warpMethodSelect.value,
          warp_video: els.warpVideoChk.checked,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Błąd prostowania audio");
      state.project.warp = d.warp;
      els.warpModal.classList.add("hidden");
      els.warpStatusMsg.textContent = "";
      await switchWarpMode("warped_audio", true);
    } catch (err) {
      els.warpError.textContent = err.message;
      els.warpError.classList.remove("hidden");
      els.warpStatusMsg.textContent = "";
    } finally {
      els.warpRunAudioBtn.disabled = false;
    }
  };
}

function openWarpModal() {
  if (!state.project) return;
  const w = getWarp();
  els.warpError.classList.add("hidden");
  els.warpStatusMsg.textContent = "";
  els.warpMarkerInfo.textContent = `Znaczniki bitów: ${(w.markers || []).length}`;
  els.warpBpmInput.value = String(w.target_bpm || getGrid().bpm || 120);
  if (w.method) els.warpMethodSelect.value = w.method;
  els.warpModal.classList.remove("hidden");
}

async function switchWarpMode(nextMode, forceReloadWarped = false) {
  if (!state.project) return;
  const prevMode = state.warpMode;
  const w = getWarp();

  if (nextMode === "elastic" && (w.markers || []).length < 2) {
    openWarpModal();
    await els.warpDetectBtn.onclick();
    if ((getWarp().markers || []).length < 2) return;
    els.warpModal.classList.add("hidden");
  }
  if (nextMode === "warped_audio" && !w.has_warped_audio) {
    openWarpModal();
    return;
  }

  pause();
  const enteringWarped = nextMode === "warped_audio" && (prevMode !== "warped_audio" || forceReloadWarped);
  const leavingWarped = prevMode === "warped_audio" && nextMode !== "warped_audio";

  // Remap hit timestamps losslessly between original audio axis and warped audio axis!
  if (enteringWarped && (w.warped_time_map || []).length >= 2) {
    if (prevMode !== "warped_audio") {
      for (const h of state.project.hits) {
        if (typeof h.orig_time !== "number") h.orig_time = h.time;
        h.time = Math.round(mapTime(w.warped_time_map, h.orig_time, false) * 10000) / 10000;
      }
    }
    state.duration = w.warped_duration || state.duration;
  } else if (leavingWarped) {
    for (const h of state.project.hits) {
      if (typeof h.orig_time === "number") { h.time = h.orig_time; delete h.orig_time; }
      else if ((w.warped_time_map || []).length >= 2) h.time = Math.round(mapTime(w.warped_time_map, h.time, true) * 10000) / 10000;
    }
    state.duration = state.project.duration || state.duration;
  }

  state.warpMode = nextMode;
  w.mode = nextMode;
  document.querySelectorAll(".seg-btn[data-warp]").forEach((b) => b.classList.toggle("active", b.dataset.warp === nextMode));

  // Swap audio stems, peaks, and video when switching into/out of warped_audio!
  if (enteringWarped || leavingWarped) {
    const useW = nextMode === "warped_audio";
    try {
      const pr = await fetch(`/api/peaks?dir=${encodeURIComponent(state.dir)}${useW ? "&warped=1" : ""}`);
      if (pr.ok) {
        const pd = await pr.json();
        const tracks = {};
        for (const [k, v] of Object.entries(pd.tracks || {})) tracks[k] = { peak: v.peak, bins: v.bins, arr: decodeB64(v.b64) };
        state.peaks = { bins_per_sec: pd.bins_per_sec || 1000, tracks };
      }
    } catch (_) {}
    if (state.project.video) {
      const vSrc = (useW && w.has_warped_video && w.warped_video)
        ? mediaUrl(w.warped_video, String(w.warped_version || 1))
        : mediaUrl(state.project.video);
      els.coverVideo.src = vSrc;
      els.coverVideo.load();
    }
    audio.loadStems(state.project, (msg) => { els.audioStatus.textContent = msg; }, useW);
  }

  toast(nextMode === "elastic" ? "Elastyczna siatka włączona (oryginalne audio)" : nextMode === "warped_audio" ? `Wyprostowane audio (${w.target_bpm} BPM)` : "Stała siatka BPM");
  // Reset active bar loop bounds cleanly onto the newly active grid
  if (state.loopBarNum !== null) {
    const m = getMeasureList().find((x) => x.num === state.loopBarNum) || getMeasureBoundsAt(state.audioTime);
    if (m) { state.loopA = m.audio_start; state.loopB = m.audio_end; state.loopBarNum = m.num; }
    updateLoopUI();
  }
  scheduleSave();
  refreshGutters();
  fitWaveZoom();
  drawAll();
  renderScoreNow(true);
}

/* Boot */
window.addEventListener("beforeunload", () => {
  if (state.project && state.dir) {
    writeLocalCache();
    if (dirtyUnsaved) {
      try {
        const payload = JSON.stringify({
          dir: state.dir,
          hits: state.project.hits,
          grid: state.project.grid,
          thresholds: state.thresholds,
          ui: {
            collapsed_groups: Array.from(state.collapsedGroups),
            collapsed_tracks: Array.from(state.collapsedTracks),
            overlay_mode: state.overlayMode,
          },
          title: state.project.title,
          composer: state.project.composer || "",
          active_draft: state.project.active_draft || "",
        });
        navigator.sendBeacon("/api/project/save", new Blob([payload], { type: "application/json" }));
      } catch (_) {}
    }
  }
});

(async function init() {
  wireUI();
  requestAnimationFrame(tick);
  try {
    const cfg = await (await fetch("/api/config")).json();
    const qsDir = new URLSearchParams(window.location.search).get("dir");
    const lastDir = (() => { try { return localStorage.getItem(CACHE_LAST_DIR) || ""; } catch (_) { return ""; } })();
    const target = qsDir || lastDir || cfg.default_dir;
    if (target) {
      try { await openProject(target); return; } catch (_) {}
    }
    if (cfg.default_dir && cfg.default_dir !== target) {
      try { await openProject(cfg.default_dir); return; } catch (_) {}
    }
    els.openFolderBtn.click();
  } catch (err) {
    els.audioStatus.textContent = `Błąd: ${err.message}`;
  }
})();
