/* Interactive MIDI editor on waveforms: pencil add, drag time/velocity, marquee, context menus, copy/paste bars */
import { audio } from "./audio_engine.js";
import {
  DRUM_PALETTE,
  SNAP_DIVS,
  getBarSec,
  getGrid,
  getMeasureBoundsAt,
  getMeasureList,
  getWarp,
  isElasticMode,
  laneDefaultPitch,
  pitchInfo,
  pushUndo,
  snapTime,
  state,
  uid,
} from "./state.js";

function hitCoordsOnCanvas(hit, laneRect) {
  const t0 = state.scrollSec;
  const hx = (hit.time - t0) * state.pxPerSec;
  const info = pitchInfo(hit.pitch);
  const vFrac = Math.max(0.15, Math.min(1.0, (hit.vel || 64) / 127));
  let yBot, yHead;
  if (state.overlayMode === "master" && laneRect.id === "drums") {
    const bandH = laneRect.height / 3;
    const bandIdx = info.band === 2 ? 0 : info.band === 1 ? 1 : 2;
    yBot = laneRect.yTop + (bandIdx + 1) * bandH - 4;
    yHead = yBot - vFrac * (bandH - 16);
  } else {
    yBot = laneRect.yTop + laneRect.height - 3;
    yHead = yBot - vFrac * Math.max(12, laneRect.height - 14);
  }
  return { hx, yHead, yBot };
}

function visibleHitsInLane(laneRect) {
  const hits = state.project?.hits || [];
  if (state.overlayMode === "master") return laneRect.id === "drums" ? hits : [];
  if (state.overlayMode === "all_every") return hits;
  if (laneRect.id === "drums" && state.collapsedGroups.has("drumsep")) return hits;
  return hits.filter((h) => pitchInfo(h.pitch).lane === laneRect.id);
}

export function findHitAt(mx, my) {
  const lane = state.laneRects.find((r) => r.kind === "stem" && !r.collapsed && my >= r.yTop && my <= r.yTop + r.height);
  if (!lane) return null;
  const cands = visibleHitsInLane(lane);
  let best = null, bestDist = 11;
  for (const h of cands) {
    const { hx, yHead, yBot } = hitCoordsOnCanvas(h, lane);
    if (Math.abs(mx - hx) <= 9 && my >= yHead - 10 && my <= yBot + 4) {
      const d = Math.hypot(mx - hx, my - yHead);
      if (d < bestDist || (!best && Math.abs(mx - hx) <= 6)) {
        best = h;
        bestDist = Math.min(d, 10.9);
      }
    }
  }
  return best ? { hit: best, lane } : null;
}

export function pickPitchForClick(lane, my) {
  if (state.overlayMode === "master" && lane.id === "drums") {
    return state.activePitch;
  }
  if (lane.id === "drums" || lane.id === "original") return state.activePitch;
  // If user already has a matching sub-instrument selected (e.g. Open HH on hh lane), keep it!
  if (pitchInfo(state.activePitch).lane === lane.id) return state.activePitch;
  return laneDefaultPitch(lane.id) || state.activePitch;
}

export function addHitAt(timeSec, pitch, vel = 96, source = "user") {
  if (!state.project) return null;
  pushUndo();
  const hit = {
    id: uid(source === "user" ? "u" : "h"),
    time: Math.round(Math.max(0, Math.min(state.duration || 9999, timeSec)) * 10000) / 10000,
    pitch: Number(pitch),
    vel: Math.max(1, Math.min(127, Math.round(vel))),
    ghost: false,
    accent: false,
    source,
    locked: source === "user",
    manual: { time: source === "user", pitch: source === "user", vel: source === "user", flags: source === "user" },
    act: 1.0,
    db: null,
    stem_db: null,
  };
  state.project.hits.push(hit);
  state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
  if (state.playing) audio.resyncMidiCursor(state.audioTime);
  audio.previewHit(hit.pitch, hit.vel);
  return hit;
}

export function wireEditor(els, cb) {
  const { waveCanvas, rulerCanvas, ctxMenu, tooltip } = els;
  let drag = null; // { mode: 'move'|'vel'|'marquee'|'loop'|'scrub', ... }

  const hideCtx = () => ctxMenu.classList.add("hidden");
  document.addEventListener("click", (e) => { if (!ctxMenu.contains(e.target)) hideCtx(); });

  const xToSec = (clientX, el) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(state.duration || 0, state.scrollSec + (clientX - r.left) / state.pxPerSec));
  };

  // Snap loop edges/moves discretely to the active grid (defaults to 1/4 beat when Snap=OFF unless Alt is held)
  const loopSnap = (t, altFree = false) => {
    if (altFree) return Math.max(0, Math.min(state.duration || 9999, t));
    const effSnap = (state.snap && state.snap !== "OFF") ? state.snap : "1/4";
    return snapTime(t, effSnap, false);
  };
  const loopMinStep = () => {
    const effSnap = (state.snap && state.snap !== "OFF") ? state.snap : "1/4";
    const div = SNAP_DIVS[effSnap] || 1;
    const bpm = state.warpMode === "warped_audio"
      ? Math.max(40, Number(getWarp().target_bpm) || 120)
      : Math.max(40, Number(getGrid().bpm) || 120);
    return (60 / bpm) / div;
  };
  const hitTestLoopOnRuler = (s) => {
    if (state.loopA === null || state.loopB === null) return null;
    const edgeTol = 7 / state.pxPerSec;
    if (Math.abs(s - state.loopA) <= edgeTol) return "loop_edge_a";
    if (Math.abs(s - state.loopB) <= edgeTol) return "loop_edge_b";
    if (s > state.loopA + edgeTol && s < state.loopB - edgeTol) return "loop_move";
    return null;
  };

  // Prevent browser middle-click autoscroll circle everywhere on timeline
  const blockAux = (e) => { if (e.button === 1) e.preventDefault(); };
  waveCanvas.addEventListener("auxclick", blockAux);
  rulerCanvas.addEventListener("auxclick", blockAux);

  // Ruler mouse interactions (scrub, middle-drag pan/zoom, Shift+drag A-B loop, right-click bar ops)
  rulerCanvas.addEventListener("mousedown", (e) => {
    if (!state.project) return;
    hideCtx();
    if (e.button === 1) {
      e.preventDefault();
      const rect = rulerCanvas.getBoundingClientRect();
      drag = {
        mode: e.shiftKey ? "mid_zoom" : "mid_pan",
        startX: e.clientX, startY: e.clientY,
        startScroll: state.scrollSec,
        startPps: state.pxPerSec,
        startScale: state.trackScale || 1.0,
        anchorFrac: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      };
      return;
    }
    if (e.button !== 0) return;
    const s = xToSec(e.clientX, rulerCanvas);
    // In Elastic mode, grab any nearby Warp Marker diamond on the ruler to drag it!
    if (isElasticMode() && !e.shiftKey) {
      const ms = getWarp().markers || [];
      const tol = 8 / state.pxPerSec;
      let hitIdx = -1, bestD = tol;
      for (let i = 0; i < ms.length; i++) {
        const d = Math.abs(ms[i].audio_t - s);
        if (d < bestD) { bestD = d; hitIdx = i; }
      }
      if (hitIdx >= 0) {
        drag = { mode: "warp_marker", idx: hitIdx };
        return;
      }
    }
    if (e.shiftKey) {
      const qs = loopSnap(s, e.altKey);
      drag = { mode: "loop", startSec: qs };
      state.loopA = qs; state.loopB = Math.min(state.duration || qs + loopMinStep(), qs + loopMinStep());
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }
    // Resize or slide existing A-B / Bar loop discretely on the grid!
    const lHit = hitTestLoopOnRuler(s);
    if (lHit === "loop_edge_a" || lHit === "loop_edge_b") {
      drag = { mode: lHit };
      return;
    }
    if (lHit === "loop_move") {
      drag = {
        mode: "loop_move",
        grabOffset: s - state.loopA,
        loopLen: state.loopB - state.loopA,
        wasBarLoop: state.loopBarNum !== null,
      };
      return;
    }
    drag = { mode: "scrub" };
    cb.onSeek(s);
  });

  // Update ruler cursor when hovering loop edges / body
  rulerCanvas.addEventListener("mousemove", (e) => {
    if (drag || !state.project) return;
    const s = xToSec(e.clientX, rulerCanvas);
    if (isElasticMode()) {
      const ms = getWarp().markers || [];
      if (ms.some((m) => Math.abs(m.audio_t - s) <= 8 / state.pxPerSec)) {
        rulerCanvas.style.cursor = "col-resize";
        return;
      }
    }
    const lHit = hitTestLoopOnRuler(s);
    rulerCanvas.style.cursor = (lHit === "loop_edge_a" || lHit === "loop_edge_b")
      ? "ew-resize"
      : (lHit === "loop_move" ? "grab" : "pointer");
  });

  // Double-click ruler in Elastic mode adds a new Warp Marker!
  rulerCanvas.addEventListener("dblclick", (e) => {
    if (!isElasticMode()) return;
    const s = xToSec(e.clientX, rulerCanvas);
    const ms = getWarp().markers;
    let ins = ms.findIndex((m) => m.audio_t > s);
    if (ins === -1) ins = ms.length;
    ms.splice(ins, 0, { audio_t: Math.round(s * 10000) / 10000, beat: ins, is_downbeat: false });
    ms.forEach((m, i) => { m.beat = i; });
    cb.onWarpMarkersChange?.();
    cb.onRedraw();
  });

  rulerCanvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!state.project) return;
    const s = xToSec(e.clientX, rulerCanvas);
    if (isElasticMode()) {
      const ms = getWarp().markers || [];
      const tol = 9 / state.pxPerSec;
      const idx = ms.findIndex((m) => Math.abs(m.audio_t - s) <= tol);
      if (idx >= 0) {
        const mk = ms[idx];
        showMenu(ctxMenu, e.clientX, e.clientY, [
          { header: `Znacznik bitu #${idx + 1} (${mk.audio_t.toFixed(3)} s)` },
          { label: mk.is_downbeat ? "Zwykły bit (zdejmij Raz)" : "Oznacz jako „Raz” (początek taktu)", action: () => {
            mk.is_downbeat = !mk.is_downbeat;
            cb.onWarpMarkersChange?.(); cb.onRedraw();
          }},
          { label: "Usuń znacznik bitu", action: () => {
            if (ms.length <= 2) return;
            ms.splice(idx, 1);
            ms.forEach((m, i) => { m.beat = i; });
            cb.onWarpMarkersChange?.(); cb.onRedraw();
          }},
        ]);
        return;
      }
    }
    const meas = getMeasureBoundsAt(s);
    showMenu(ctxMenu, e.clientX, e.clientY, [
      { header: `Takt ${meas.num} (${meas.audio_start.toFixed(2)} s)` },
      { label: "Kopiuj takt", action: () => {
        const hits = (state.project.hits || []).filter((h) => h.time >= meas.audio_start - 0.01 && h.time < meas.audio_end - 0.005);
        state.clipboardBar = { barSec: meas.audio_end - meas.audio_start, hits: hits.map((h) => ({ rel: h.time - meas.audio_start, pitch: h.pitch, vel: h.vel, ghost: h.ghost, accent: h.accent })) };
        cb.onToast(`Skopiowano takt ${meas.num} (${hits.length} uderz.)`);
      }},
      { label: `Wklej tutaj (Takt ${meas.num})`, disabled: !state.clipboardBar, action: () => {
        if (!state.clipboardBar) return;
        pushUndo();
        for (const h of state.clipboardBar.hits) {
          state.project.hits.push({
            id: uid("cp"), time: Math.round((meas.audio_start + h.rel) * 10000) / 10000,
            pitch: h.pitch, vel: h.vel, ghost: !!h.ghost, accent: !!h.accent,
            source: "user", locked: true, manual: { time: true, pitch: true, vel: true, flags: true }, act: 1, db: null, stem_db: null,
          });
        }
        state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
        cb.onMutate(true);
      }},
      { label: "Powiel takt × 3 następne", action: () => {
        const srcHits = (state.project.hits || []).filter((h) => h.time >= meas.audio_start - 0.01 && h.time < meas.audio_end - 0.005);
        if (!srcHits.length) return;
        const bSec = meas.audio_end - meas.audio_start || getBarSec();
        pushUndo();
        for (let k = 1; k <= 3; k++) {
          const base = meas.audio_start + k * bSec;
          if (base >= (state.duration || 9999)) break;
          for (const h of srcHits) {
            state.project.hits.push({
              id: uid("dp"), time: Math.round((base + (h.time - meas.audio_start)) * 10000) / 10000,
              pitch: h.pitch, vel: h.vel, ghost: !!h.ghost, accent: !!h.accent,
              source: "user", locked: true, manual: { time: true, pitch: true, vel: true, flags: true }, act: 1, db: null, stem_db: null,
            });
          }
        }
        state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
        cb.onMutate(true);
      }},
      { sep: true },
      { label: "Wyczyść takt", action: () => {
        pushUndo();
        state.project.hits = state.project.hits.filter((h) => !(h.time >= meas.audio_start - 0.01 && h.time < meas.audio_end - 0.005));
        cb.onMutate(true);
      }},
      { label: "Ustaw „Raz” tutaj", action: () => cb.onSetDownbeat(s) },
    ]);
  });

  // Waveform mouse interactions
  waveCanvas.addEventListener("mousedown", (e) => {
    if (!state.project) return;
    hideCtx();
    const rect = waveCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const rawT = xToSec(e.clientX, waveCanvas);

    // Middle-mouse drag: Pan left/right + Resize tracks up/down; Shift + Middle-drag: Zoom time!
    if (e.button === 1) {
      e.preventDefault();
      drag = {
        mode: e.shiftKey ? "mid_zoom" : "mid_pan_scale",
        startX: e.clientX, startY: e.clientY,
        startScroll: state.scrollSec,
        startPps: state.pxPerSec,
        startScale: state.trackScale || 1.0,
        anchorFrac: Math.max(0, Math.min(1, mx / Math.max(1, rect.width))),
      };
      return;
    }
    if (e.button !== 0) return;

    if (e.shiftKey) {
      const qs = loopSnap(rawT, e.altKey);
      drag = { mode: "loop", startSec: qs };
      state.loopA = qs; state.loopB = Math.min(state.duration || qs + loopMinStep(), qs + loopMinStep());
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }

    // Ctrl + Left-drag: ALWAYS additive marquee / sweep select bars!
    if (e.ctrlKey || e.metaKey) {
      const hitUnder = findHitAt(mx, my);
      if (hitUnder) state.selectedIds.add(hitUnder.hit.id);
      drag = { mode: "ctrl_select", x0: mx, y0: my, x1: mx, y1: my, startT: rawT, baseSelected: new Set(state.selectedIds), toggledStart: hitUnder?.hit?.id || null };
      state.marquee = { x0: mx, y0: my, x1: mx, y1: my };
      cb.onSelectionChange();
      cb.onRedraw();
      return;
    }

    const found = findHitAt(mx, my);
    if (found) {
      const h = found.hit;
      if (!state.selectedIds.has(h.id)) {
        state.selectedIds.clear();
        state.selectedIds.add(h.id);
      }
      audio.previewHit(h.pitch, h.vel);
      drag = {
        mode: "pending_hit",
        hit: h,
        lane: found.lane,
        startX: mx, startY: my,
        origTime: h.time,
        origVel: h.vel,
        undoSaved: false,
      };
      cb.onSelectionChange();
      cb.onRedraw();
      return;
    }

    const lane = state.laneRects.find((r) => r.kind === "stem" && !r.collapsed && my >= r.yTop && my <= r.yTop + r.height);
    if (state.tool === "pencil" && lane) {
      const qt = snapTime(rawT, null, e.altKey);
      const pitch = pickPitchForClick(lane, my);
      const added = addHitAt(qt, pitch, 96, "user");
      if (added) {
        state.selectedIds.clear();
        state.selectedIds.add(added.id);
        cb.onSelectionChange();
        cb.onMutate(true);
      }
      return;
    }

    // Marquee selection in Select mode
    state.selectedIds.clear();
    cb.onSelectionChange();
    drag = { mode: "marquee", x0: mx, y0: my, x1: mx, y1: my, startT: rawT };
    state.marquee = { x0: mx, y0: my, x1: mx, y1: my };
    cb.onRedraw();
  });

  // Double-click adds a hit quickly even in Select mode
  waveCanvas.addEventListener("dblclick", (e) => {
    if (!state.project) return;
    const rect = waveCanvas.getBoundingClientRect();
    const my = e.clientY - rect.top;
    const lane = state.laneRects.find((r) => r.kind === "stem" && !r.collapsed && my >= r.yTop && my <= r.yTop + r.height);
    if (!lane) return;
    const qt = snapTime(xToSec(e.clientX, waveCanvas), null, e.altKey);
    const added = addHitAt(qt, pickPitchForClick(lane, my), 96, "user");
    if (added) {
      state.selectedIds.clear();
      state.selectedIds.add(added.id);
      cb.onSelectionChange();
      cb.onMutate(true);
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const rect = waveCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (drag.mode === "mid_pan" || drag.mode === "mid_pan_scale") {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      // Horizontal drag: pan time left/right
      const targetScroll = drag.startScroll - dx / state.pxPerSec;
      cb.onPan(targetScroll);
      // Vertical drag on waveform body: expand / shrink track heights
      if (drag.mode === "mid_pan_scale" && Math.abs(dy) > 4) {
        const nextScale = Math.max(0.55, Math.min(3.5, drag.startScale + dy * 0.006));
        cb.onTrackScale(nextScale);
      }
      return;
    }
    if (drag.mode === "mid_zoom") {
      const dx = e.clientX - drag.startX;
      const dy = drag.startY - e.clientY;
      const delta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
      const factor = Math.pow(1.0085, delta);
      cb.onZoom(drag.startPps * factor, drag.anchorFrac);
      return;
    }
    if (drag.mode === "ctrl_select") {
      drag.x1 = mx; drag.y1 = my;
      state.marquee = { x0: drag.x0, y0: drag.y0, x1: mx, y1: my };
      const xMin = Math.min(drag.x0, mx), xMax = Math.max(drag.x0, mx);
      const yMin = Math.min(drag.y0, my), yMax = Math.max(drag.y0, my);
      // Keep previously selected + live add everything inside box / swept under cursor!
      state.selectedIds = new Set(drag.baseSelected);
      for (const lane of state.laneRects) {
        if (lane.kind !== "stem" || lane.collapsed) continue;
        if (lane.yTop + lane.height < yMin || lane.yTop > yMax) continue;
        for (const h of visibleHitsInLane(lane)) {
          const { hx, yHead, yBot } = hitCoordsOnCanvas(h, lane);
          if (hx >= xMin - 4 && hx <= xMax + 4 && yBot >= yMin && yHead <= yMax) {
            state.selectedIds.add(h.id);
          }
        }
      }
      cb.onSelectionChange();
      cb.onRedraw();
      return;
    }
    if (drag.mode === "warp_marker") {
      const ms = getWarp().markers;
      const i = drag.idx;
      if (ms[i]) {
        const minT = i > 0 ? ms[i - 1].audio_t + 0.08 : 0.0;
        const maxT = i < ms.length - 1 ? ms[i + 1].audio_t - 0.08 : (state.duration || 9999);
        ms[i].audio_t = Math.round(Math.max(minT, Math.min(maxT, xToSec(e.clientX, rulerCanvas))) * 10000) / 10000;
        tooltip.innerHTML = `<b>Znacznik bitu #${i + 1}</b> · ${ms[i].audio_t.toFixed(3)} s ${ms[i].is_downbeat ? "(Raz)" : ""}`;
        tooltip.style.left = `${e.clientX + 12}px`; tooltip.style.top = `${e.clientY + 12}px`;
        tooltip.classList.remove("hidden");
        cb.onRedraw();
      }
      return;
    }
    if (drag.mode === "scrub") {
      cb.onSeek(xToSec(e.clientX, rulerCanvas));
      return;
    }
    if (drag.mode === "loop") {
      const s = loopSnap(xToSec(e.clientX, waveCanvas), e.altKey);
      const minS = loopMinStep();
      state.loopA = Math.min(drag.startSec, s);
      state.loopB = Math.max(drag.startSec, s);
      if (state.loopB - state.loopA < minS * 0.9) {
        state.loopB = Math.min(state.duration || (state.loopA + minS), state.loopA + minS);
      }
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }
    if (drag.mode === "loop_edge_a") {
      const s = loopSnap(xToSec(e.clientX, rulerCanvas), e.altKey);
      state.loopA = Math.max(0, Math.min(state.loopB - loopMinStep(), s));
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }
    if (drag.mode === "loop_edge_b") {
      const s = loopSnap(xToSec(e.clientX, rulerCanvas), e.altKey);
      state.loopB = Math.min(state.duration || s, Math.max(state.loopA + loopMinStep(), s));
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }
    if (drag.mode === "loop_move") {
      const rawA = xToSec(e.clientX, rulerCanvas) - drag.grabOffset;
      if (drag.wasBarLoop && !e.altKey) {
        // Snap full-bar loop discretely from bar to bar (works on constant, elastic, AND warped grids!)
        const list = getMeasureList();
        if (list.length) {
          let best = list[0], bestD = Math.abs(list[0].audio_start - rawA);
          for (const m of list) {
            const d = Math.abs(m.audio_start - rawA);
            if (d < bestD) { bestD = d; best = m; }
          }
          state.loopA = best.audio_start;
          state.loopB = best.audio_end;
          state.loopBarNum = best.num;
          cb.onLoopChange();
          cb.onRedraw();
          return;
        }
      }
      const maxA = Math.max(0, (state.duration || drag.loopLen) - drag.loopLen);
      const qA = Math.max(0, Math.min(maxA, loopSnap(rawA, e.altKey)));
      state.loopA = qA;
      state.loopB = Math.min(state.duration || (qA + drag.loopLen), qA + drag.loopLen);
      state.loopBarNum = null;
      cb.onLoopChange();
      cb.onRedraw();
      return;
    }
    if (drag.mode === "marquee") {
      drag.x1 = mx; drag.y1 = my;
      state.marquee = { x0: drag.x0, y0: drag.y0, x1: mx, y1: my };
      cb.onRedraw();
      return;
    }
    if (drag.mode === "pending_hit") {
      const dx = Math.abs(mx - drag.startX);
      const dy = Math.abs(my - drag.startY);
      if (dx > 4 || dy > 4) {
        drag.mode = dy > dx ? "vel" : "move";
        if (!drag.undoSaved) { pushUndo(); drag.undoSaved = true; }
      }
      return;
    }
    if (drag.mode === "move") {
      const rawT = xToSec(e.clientX, waveCanvas);
      drag.hit.time = snapTime(rawT, null, e.altKey);
      drag.hit.locked = true;
      drag.hit.manual = { ...(drag.hit.manual || {}), time: true };
      tooltip.innerHTML = `<b>${pitchInfo(drag.hit.pitch).label}</b> · ${drag.hit.time.toFixed(3)} s ${e.altKey ? "(swobodnie)" : `(siatka ${state.snap})`}`;
      tooltip.style.left = `${e.clientX + 12}px`; tooltip.style.top = `${e.clientY - 34}px`;
      tooltip.classList.remove("hidden");
      cb.onRedraw();
    } else if (drag.mode === "vel") {
      const dv = Math.round((drag.startY - my) * 0.9);
      const nv = Math.max(12, Math.min(127, drag.origVel + dv));
      drag.hit.vel = nv;
      drag.hit.locked = true;
      drag.hit.manual = { ...(drag.hit.manual || {}), vel: true };
      tooltip.innerHTML = `<b>${pitchInfo(drag.hit.pitch).label}</b> · velocity: <b>${nv}</b>`;
      tooltip.style.left = `${e.clientX + 12}px`; tooltip.style.top = `${e.clientY - 34}px`;
      tooltip.classList.remove("hidden");
      cb.onRedraw();
    }
  });

  window.addEventListener("mouseup", () => {
    if (!drag) return;
    if (drag.mode === "warp_marker") {
      tooltip.classList.add("hidden");
      cb.onWarpMarkersChange?.();
    } else if (drag.mode === "ctrl_select") {
      state.marquee = null;
      cb.onSelectionChange();
      cb.onRedraw();
    } else if (drag.mode === "marquee") {
      const xMin = Math.min(drag.x0, drag.x1), xMax = Math.max(drag.x0, drag.x1);
      const yMin = Math.min(drag.y0, drag.y1), yMax = Math.max(drag.y0, drag.y1);
      if (xMax - xMin < 5 && yMax - yMin < 5) {
        // Simple click on empty canvas -> seek playhead!
        cb.onSeek(drag.startT);
      } else {
        for (const lane of state.laneRects) {
          if (lane.kind !== "stem" || lane.collapsed) continue;
          if (lane.yTop + lane.height < yMin || lane.yTop > yMax) continue;
          for (const h of visibleHitsInLane(lane)) {
            const { hx, yHead } = hitCoordsOnCanvas(h, lane);
            if (hx >= xMin && hx <= xMax && yHead >= yMin - 6 && yHead <= yMax + 6) {
              state.selectedIds.add(h.id);
            }
          }
        }
        cb.onSelectionChange();
      }
      state.marquee = null;
      cb.onRedraw();
    } else if (drag.mode === "move" || drag.mode === "vel") {
      if (drag.mode === "move") state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
      else audio.previewHit(drag.hit.pitch, drag.hit.vel);
      tooltip.classList.add("hidden");
      cb.onMutate(true);
    }
    drag = null;
  });

  // Right-click context menu on hit
  waveCanvas.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!state.project) return;
    const rect = waveCanvas.getBoundingClientRect();
    const found = findHitAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!found) return;
    const h = found.hit;
    if (!state.selectedIds.has(h.id)) { state.selectedIds.clear(); state.selectedIds.add(h.id); cb.onSelectionChange(); }
    const info = pitchInfo(h.pitch);
    const items = [
      { header: `${info.label} · ${h.time.toFixed(3)} s · vel ${h.vel}` },
      { label: h.ghost ? "✓ Ghost (●)" : "Oznacz Ghost (●)", action: () => { pushUndo(); h.ghost = !h.ghost; if (h.ghost) h.accent = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true }; cb.onMutate(true); } },
      { label: h.accent ? "✓ Akcent >" : "Oznacz Akcent >", action: () => { pushUndo(); h.accent = !h.accent; if (h.accent) h.ghost = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true }; cb.onMutate(true); } },
      { label: h.locked ? "🔓 Odblokuj (pozwól progom)" : "🔒 Zablokuj przed progami", action: () => { pushUndo(); h.locked = !h.locked; cb.onMutate(false); } },
      { sep: true },
      { header: "Zmień instrument na:" },
      ...DRUM_PALETTE.slice(0, 12).map((d) => ({
        label: `${d.code} — ${d.label}`,
        action: () => { pushUndo(); h.pitch = d.pitch; h.locked = true; h.manual = { ...(h.manual || {}), pitch: true }; audio.previewHit(d.pitch, h.vel); cb.onMutate(true); },
      })),
      { sep: true },
      { label: "Usuń uderzenie", action: () => { pushUndo(); state.project.hits = state.project.hits.filter((x) => x.id !== h.id); state.selectedIds.delete(h.id); cb.onSelectionChange(); cb.onMutate(true); } },
    ];
    showMenu(ctxMenu, e.clientX, e.clientY, items);
  });

  // Hover tooltip (when not dragging)
  waveCanvas.addEventListener("mousemove", (e) => {
    if (drag || !state.project) return;
    const rect = waveCanvas.getBoundingClientRect();
    const found = findHitAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!found) { tooltip.classList.add("hidden"); return; }
    const h = found.hit;
    const info = pitchInfo(h.pitch);
    const flags = [h.ghost ? "GHOST (●)" : "", h.accent ? "AKCENT >" : "", h.locked ? "🔒 ręczne" : "AI"].filter(Boolean).join(" · ");
    const dbStr = typeof h.stem_db === "number" ? `stem: ${h.stem_db.toFixed(1)} dB` : "";
    tooltip.innerHTML =
      `<b style="color:${info.color}">${info.code} ${info.label}</b> · ${flags}<br>` +
      `Czas: ${h.time.toFixed(3)} s · vel: <b>${h.vel}</b>${dbStr ? ` · ${dbStr}` : ""}<br>` +
      `<span class="muted">Przeciągnij ↔ czas · ↕ velocity · PPM menu</span>`;
    tooltip.style.left = `${Math.min(window.innerWidth - 240, e.clientX + 12)}px`;
    tooltip.style.top = `${Math.max(8, e.clientY - 58)}px`;
    tooltip.classList.remove("hidden");
  });
  waveCanvas.addEventListener("mouseleave", () => { if (!drag) tooltip.classList.add("hidden"); });

  // Shift+Wheel on canvas adjusts velocity of selected hits
  waveCanvas.addEventListener("wheel", (e) => {
    if (e.shiftKey && state.selectedIds.size > 0) {
      e.preventDefault();
      pushUndo();
      const delta = e.deltaY < 0 ? 5 : -5;
      for (const h of state.project.hits) {
        if (state.selectedIds.has(h.id)) {
          h.vel = Math.max(10, Math.min(127, h.vel + delta));
          h.locked = true;
          h.manual = { ...(h.manual || {}), vel: true };
        }
      }
      cb.onMutate(true);
    }
  }, { passive: false });
}

function showMenu(menuEl, x, y, items) {
  menuEl.innerHTML = "";
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement("div"); s.className = "ctx-sep"; menuEl.appendChild(s);
    } else if (it.header) {
      const h = document.createElement("div"); h.className = "ctx-sub"; h.textContent = it.header; menuEl.appendChild(h);
    } else {
      const d = document.createElement("div");
      d.className = "ctx-item";
      d.style.opacity = it.disabled ? "0.4" : "1";
      d.textContent = it.label;
      if (!it.disabled) {
        d.onclick = () => { menuEl.classList.add("hidden"); it.action(); };
      }
      menuEl.appendChild(d);
    }
  }
  menuEl.style.left = `${Math.min(window.innerWidth - 210, x)}px`;
  menuEl.style.top = `${Math.min(window.innerHeight - 360, Math.max(6, y))}px`;
  menuEl.classList.remove("hidden");
}
