/* HiDPI virtual-viewport waveform canvas, collapsing groups/tracks, snap grid & 3 overlay modes */
import {
  LANE_COLORS,
  SNAP_DIVS,
  fmtTime,
  getBeatsPerBar,
  getElasticBeatTimes,
  getGrid,
  getWarp,
  isElasticMode,
  pitchInfo,
  state,
} from "./state.js";

function drawShape(ctx, shape, x, y, r, isGhost, color, isSelected) {
  ctx.save();
  ctx.beginPath();
  if (shape === "square") {
    ctx.rect(x - r, y - r, r * 2, r * 2);
  } else if (shape === "diamond") {
    ctx.moveTo(x, y - r - 0.8);
    ctx.lineTo(x + r + 0.8, y);
    ctx.lineTo(x, y + r + 0.8);
    ctx.lineTo(x - r - 0.8, y);
    ctx.closePath();
  } else if (shape === "triangle") {
    ctx.moveTo(x, y - r - 0.9);
    ctx.lineTo(x + r + 0.8, y + r * 0.85);
    ctx.lineTo(x - r - 0.8, y + r * 0.85);
    ctx.closePath();
  } else if (shape === "x" || shape === "star") {
    ctx.strokeStyle = isSelected ? "#fff" : (isGhost ? "#38bdf8" : color);
    ctx.lineWidth = isSelected ? 2.2 : 1.7;
    ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r);
    ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r);
    if (shape === "star") {
      ctx.moveTo(x, y - r - 1); ctx.lineTo(x, y + r + 1);
      ctx.moveTo(x - r - 1, y); ctx.lineTo(x + r + 1, y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  } else if (shape === "ox") {
    ctx.arc(x, y, r + 0.6, 0, Math.PI * 2);
    ctx.strokeStyle = isSelected ? "#fff" : color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - r * 0.65, y - r * 0.65); ctx.lineTo(x + r * 0.65, y + r * 0.65);
    ctx.moveTo(x + r * 0.65, y - r * 0.65); ctx.lineTo(x - r * 0.65, y + r * 0.65);
    ctx.stroke();
    ctx.restore();
    return;
  } else {
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }

  if (isGhost) {
    ctx.fillStyle = "#0c0f15";
    ctx.fill();
    ctx.lineWidth = isSelected ? 2.2 : 1.7;
    ctx.strokeStyle = isSelected ? "#fff" : "#38bdf8";
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
    if (isSelected) {
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function buildVisibleRows() {
  const stems = state.project?.stems || [];
  const rows = [];
  let dsHeaderAdded = false;
  const dsCollapsed = state.collapsedGroups.has("drumsep");

  for (const st of stems) {
    if (st.group === "drumsep") {
      if (!dsHeaderAdded) {
        rows.push({ kind: "group", id: "drumsep", label: "DrumSep (6 ścieżek)", collapsed: dsCollapsed });
        dsHeaderAdded = true;
      }
      if (dsCollapsed) continue;
    }
    rows.push({
      kind: "stem",
      id: st.id,
      label: st.label,
      group: st.group || "main",
      collapsed: state.collapsedTracks.has(st.id),
    });
  }
  return rows;
}

export function computeTotalWaveHeight(viewportH) {
  const rows = buildVisibleRows();
  let fixedH = 0;
  let flexSum = 0;
  for (const r of rows) {
    if (r.kind === "group") fixedH += 22;
    else if (r.collapsed) fixedH += 20;
    else flexSum += (state.overlayMode === "master" && r.id === "drums") ? 2.4 : 1.0;
  }
  const baseUnit = flexSum > 0 ? Math.max(26, (viewportH - fixedH) / flexSum) : 0;
  const scaledUnit = Math.max(20, Math.min(260, baseUnit * (state.trackScale || 1.0)));
  return Math.max(viewportH, Math.round(fixedH + flexSum * scaledUnit));
}

export function renderGutters(containerEl, onAction, viewportH = 300) {
  containerEl.innerHTML = "";
  const rows = buildVisibleRows();
  const hits = state.project?.hits || [];
  const totalH = computeTotalWaveHeight(viewportH);
  const rects = computeLaneRects(totalH);

  const counts = {};
  for (const h of hits) {
    const ln = pitchInfo(h.pitch).lane;
    const b = (counts[ln] = counts[ln] || { n: 0, g: 0, a: 0 });
    b.n++;
    if (h.ghost) b.g++;
    if (h.accent) b.a++;
  }

  const dsIds = (state.project?.stems || []).filter((s) => s.group === "drumsep").map((s) => s.id);
  const dsAllSolo = dsIds.length && dsIds.every((id) => state.solo.has(id));
  const dsAllMute = dsIds.length && dsIds.every((id) => state.mute.has(id));

  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri];
    const rowH = Math.round(rects[ri]?.height || 36);
    if (row.kind === "group") {
      const hdr = document.createElement("div");
      hdr.className = "group-header";
      hdr.style.height = `${rowH}px`;
      hdr.style.flex = `0 0 ${rowH}px`;
      const tgl = document.createElement("button");
      tgl.className = "group-toggle";
      tgl.textContent = `${row.collapsed ? "▸" : "▾"} ${row.label}`;
      tgl.onclick = () => onAction("toggleGroup", row.id);
      const btns = document.createElement("div");
      btns.className = "lane-btns";
      const sB = document.createElement("button");
      sB.className = "sm-btn solo" + (dsAllSolo ? " active" : "");
      sB.textContent = "S";
      sB.title = "Solo cała grupa DrumSep";
      sB.onclick = () => onAction("soloGroup", row.id);
      const mB = document.createElement("button");
      mB.className = "sm-btn mute" + (dsAllMute ? " active" : "");
      mB.textContent = "M";
      mB.title = "Wycisz całą grupę DrumSep";
      mB.onclick = () => onAction("muteGroup", row.id);
      btns.append(sB, mB);
      hdr.append(tgl, btns);
      containerEl.appendChild(hdr);
      continue;
    }

    const div = document.createElement("div");
    div.className = "lane-gutter" + (row.collapsed ? " collapsed" : "");
    div.dataset.stem = row.id;
    div.style.borderLeft = `3px solid ${LANE_COLORS[row.id] || "#64748b"}`;
    div.style.height = `${rowH}px`;
    div.style.flex = `0 0 ${rowH}px`;

    const meta = document.createElement("div");
    meta.className = "lane-meta";
    const tRow = document.createElement("div");
    tRow.className = "lane-title-row";
    const cBtn = document.createElement("button");
    cBtn.className = "col-btn";
    cBtn.textContent = row.collapsed ? "▸" : "▾";
    cBtn.title = row.collapsed ? "Rozwiń ścieżkę" : "Zwiń ścieżkę";
    cBtn.onclick = () => onAction("toggleTrack", row.id);
    const lbl = document.createElement("span");
    lbl.className = "lane-title";
    lbl.textContent = row.label;
    tRow.append(cBtn, lbl);
    meta.appendChild(tRow);

    if (!row.collapsed) {
      const cnt = document.createElement("div");
      cnt.className = "lane-count";
      if (row.id === "drums" || row.id === "original") {
        cnt.textContent = `${hits.length} uderz.`;
      } else {
        const b = counts[row.id] || { n: 0, g: 0, a: 0 };
        cnt.textContent = b.n ? `${b.n} (g:${b.g} a:${b.a})` : "0";
      }
      meta.appendChild(cnt);
    }

    const btns = document.createElement("div");
    btns.className = "lane-btns";
    const sB = document.createElement("button");
    sB.className = "sm-btn solo" + (state.solo.has(row.id) ? " active" : "");
    sB.textContent = "S";
    sB.onclick = () => onAction("soloTrack", row.id);
    const mB = document.createElement("button");
    mB.className = "sm-btn mute" + (state.mute.has(row.id) ? " active" : "");
    mB.textContent = "M";
    mB.onclick = () => onAction("muteTrack", row.id);
    btns.append(sB, mB);
    div.append(meta, btns);
    containerEl.appendChild(div);
  }
}

export function computeLaneRects(totalH) {
  const rows = buildVisibleRows();
  let fixedH = 0;
  let flexSum = 0;
  for (const r of rows) {
    if (r.kind === "group") fixedH += 22;
    else if (r.collapsed) fixedH += 20;
    else flexSum += (state.overlayMode === "master" && r.id === "drums") ? 2.4 : 1.0;
  }
  const remH = Math.max(0, totalH - fixedH);
  const unit = flexSum > 0 ? remH / flexSum : 0;
  const rects = [];
  let y = 0;
  for (const r of rows) {
    let h = 0;
    if (r.kind === "group") h = 22;
    else if (r.collapsed) h = 20;
    else h = ((state.overlayMode === "master" && r.id === "drums") ? 2.4 : 1.0) * unit;
    rects.push({ ...r, yTop: y, height: h });
    y += h;
  }
  state.laneRects = rects;
  return rects;
}

export function drawRuler(cvs) {
  const dpr = window.devicePixelRatio || 1;
  const w = cvs.clientWidth;
  const h = cvs.clientHeight;
  if (w <= 0 || h <= 0) return;
  cvs.width = Math.round(w * dpr);
  cvs.height = Math.round(h * dpr);
  const ctx = cvs.getContext("2d");
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#141923";
  ctx.fillRect(0, 0, w, h);

  const t0 = state.scrollSec;
  const pps = state.pxPerSec;
  const t1 = t0 + w / pps;

  if (state.loopA !== null && state.loopB !== null) {
    const lx0 = (state.loopA - t0) * pps;
    const lx1 = (state.loopB - t0) * pps;
    ctx.fillStyle = "rgba(251, 191, 36, 0.24)";
    ctx.fillRect(lx0, 0, lx1 - lx0, h);
    ctx.fillStyle = "#fbbf24";
    ctx.fillRect(lx0, 0, 2, h);
    ctx.fillRect(lx1 - 2, 0, 2, h);
  }

  // Time ticks
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30];
  let step = 5;
  for (const s of steps) if (s * pps >= 65) { step = s; break; }
  ctx.strokeStyle = "#334155";
  ctx.fillStyle = "#7f8ba3";
  ctx.font = "9.5px ui-monospace, monospace";
  for (let t = Math.floor(t0 / step) * step; t <= t1; t += step) {
    if (t < 0) continue;
    const x = (t - t0) * pps;
    ctx.beginPath(); ctx.moveTo(x, h - 5); ctx.lineTo(x, h); ctx.stroke();
    ctx.fillText(step < 1 ? `${t.toFixed(1)}s` : fmtTime(t).replace(/\.00$/, ""), x + 3, h - 2);
  }

  // Measure markers: elastic warp markers OR constant grid (Stała / Wyprostowane)
  if (isElasticMode()) {
    const ms = getElasticBeatTimes();
    let barNum = 0;
    ctx.font = "600 10.5px sans-serif";
    let lastLblX = -80;
    for (let i = 0; i < ms.length; i++) {
      const mk = ms[i];
      if (mk.is_downbeat) barNum++;
      if (mk.audio_t < t0 - 0.5 || mk.audio_t > t1 + 0.5) continue;
      const x = (mk.audio_t - t0) * pps;
      ctx.strokeStyle = mk.is_downbeat ? "rgba(56, 189, 248, 0.85)" : "rgba(251, 191, 36, 0.55)";
      ctx.lineWidth = mk.is_downbeat ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      // Draggable diamond Warp Marker handle on ruler
      ctx.fillStyle = mk.is_downbeat ? "#38bdf8" : "#fbbf24";
      ctx.beginPath();
      const dy = mk.is_downbeat ? 6 : 11;
      const dr = mk.is_downbeat ? 4.5 : 3.2;
      ctx.moveTo(x, dy - dr); ctx.lineTo(x + dr, dy); ctx.lineTo(x, dy + dr); ctx.lineTo(x - dr, dy);
      ctx.closePath(); ctx.fill();
      if (mk.is_downbeat && x - lastLblX >= 28) {
        ctx.fillStyle = "#bae6fd";
        ctx.fillText(`T${barNum}`, x + 6, 10);
        lastLblX = x;
      }
    }
  } else {
    const grid = getGrid();
    const bpm = state.warpMode === "warped_audio" ? Math.max(40, Number(getWarp().target_bpm) || 120) : Math.max(40, Number(grid.bpm) || 120);
    const beatSec = 60 / bpm;
    const barSec = getBeatsPerBar() * beatSec;
    const off = state.warpMode === "warped_audio" ? (Number(getWarp().lead_offset_sec) || 0) : (Number(grid.offset_sec) || 0);
    const firstBar = Math.floor((t0 - off) / barSec) - 1;
    ctx.fillStyle = state.warpMode === "warped_audio" ? "#86efac" : "#7dd3fc";
    ctx.font = "600 10.5px sans-serif";
    let lastLblX = -80;
    for (let bi = firstBar; ; bi++) {
      const bt = off + bi * barSec;
      if (bt > t1 + barSec) break;
      if (bt < 0) continue;
      const x = (bt - t0) * pps;
      ctx.strokeStyle = state.warpMode === "warped_audio" ? "rgba(74, 222, 128, 0.55)" : "rgba(125, 211, 252, 0.45)";
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      if (x - lastLblX >= 28) {
        ctx.fillText(`T${bi + 1}`, x + 3, 10);
        lastLblX = x;
      }
    }
  }

  // Playhead cap
  const px = (state.audioTime - t0) * pps;
  if (px >= -5 && px <= w + 5) {
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.moveTo(px - 5, h); ctx.lineTo(px + 5, h); ctx.lineTo(px, h - 7);
    ctx.closePath(); ctx.fill();
  }
}

export function drawWaves(cvs, viewportH = null) {
  const dpr = window.devicePixelRatio || 1;
  const w = cvs.clientWidth;
  const vpH = viewportH || cvs.parentElement?.parentElement?.clientHeight || 300;
  const h = computeTotalWaveHeight(vpH);
  if (w <= 0 || h <= 0) return;
  cvs.style.height = `${h}px`;
  if (cvs.parentElement) cvs.parentElement.style.height = `${h}px`;
  cvs.width = Math.round(w * dpr);
  cvs.height = Math.round(h * dpr);
  const ctx = cvs.getContext("2d");
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#0c0f15";
  ctx.fillRect(0, 0, w, h);

  const rects = computeLaneRects(h);
  if (!rects.length) return;

  const t0 = state.scrollSec;
  const pps = state.pxPerSec;
  const t1 = t0 + w / pps;
  const peaks = state.peaks;
  const bps = peaks?.bins_per_sec || 1000;

  // A-B loop background
  if (state.loopA !== null && state.loopB !== null) {
    ctx.fillStyle = "rgba(251, 191, 36, 0.08)";
    ctx.fillRect((state.loopA - t0) * pps, 0, (state.loopB - state.loopA) * pps, h);
  }

  // Grid: barlines, beats, and active SNAP subdivisions (elastic OR constant/warped)
  const snapDiv = SNAP_DIVS[state.snap] || 0;
  if (isElasticMode()) {
    const ms = getElasticBeatTimes();
    for (let i = 0; i < ms.length; i++) {
      const mk = ms[i];
      if (mk.audio_t >= t0 - 0.1 && mk.audio_t <= t1 + 0.1) {
        const x = (mk.audio_t - t0) * pps;
        ctx.strokeStyle = mk.is_downbeat ? "rgba(56, 189, 248, 0.36)" : "rgba(251, 191, 36, 0.15)";
        ctx.lineWidth = mk.is_downbeat ? 1.2 : 1;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      }
      if (snapDiv > 1 && i < ms.length - 1) {
        const a = mk.audio_t, b = ms[i + 1].audio_t;
        if (b < t0 || a > t1) continue;
        if (((b - a) / snapDiv) * pps >= 10) {
          ctx.strokeStyle = "rgba(148, 163, 184, 0.06)";
          ctx.lineWidth = 1;
          for (let si = 1; si < snapDiv; si++) {
            const tt = a + (b - a) * (si / snapDiv);
            const sx = (tt - t0) * pps;
            ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke();
          }
        }
      }
    }
  } else {
    const grid = getGrid();
    const bpm = state.warpMode === "warped_audio" ? Math.max(40, Number(getWarp().target_bpm) || 120) : Math.max(40, Number(grid.bpm) || 120);
    const beatSec = 60 / bpm;
    const bpb = getBeatsPerBar();
    const barSec = bpb * beatSec;
    const off = state.warpMode === "warped_audio" ? (Number(getWarp().lead_offset_sec) || 0) : (Number(grid.offset_sec) || 0);
    const firstBar = Math.floor((t0 - off) / barSec) - 1;
    for (let bi = firstBar; ; bi++) {
      const barT = off + bi * barSec;
      if (barT > t1 + barSec) break;
      if (barT >= 0) {
        const bx = (barT - t0) * pps;
        ctx.strokeStyle = state.warpMode === "warped_audio" ? "rgba(74, 222, 128, 0.28)" : "rgba(125, 211, 252, 0.24)";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(bx, 0); ctx.lineTo(bx, h); ctx.stroke();
      }
      if (beatSec * pps >= 20) {
        for (let bt = 1; bt < bpb; bt++) {
          const tt = barT + bt * beatSec;
          if (tt < t0 || tt > t1) continue;
          const x = (tt - t0) * pps;
          ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
      }
      if (snapDiv > 1 && (beatSec / snapDiv) * pps >= 10) {
        ctx.strokeStyle = "rgba(148, 163, 184, 0.055)";
        const totalSub = Math.round(bpb * snapDiv);
        for (let si = 1; si < totalSub; si++) {
          if (si % snapDiv === 0) continue;
          const tt = barT + si * (beatSec / snapDiv);
          if (tt < t0 || tt > t1) continue;
          const x = (tt - t0) * pps;
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
        }
      }
    }
  }

  // Filter visible hits once
  const allVisHits = (state.project?.hits || []).filter((hit) => hit.time >= t0 - 0.05 && hit.time <= t1 + 0.05);
  const showLabels = pps >= 75;

  for (const r of rects) {
    if (r.kind === "group") {
      ctx.fillStyle = "#191f2d";
      ctx.fillRect(0, r.yTop, w, r.height);
      ctx.strokeStyle = "#2b3447";
      ctx.beginPath(); ctx.moveTo(0, r.yTop + r.height - 0.5); ctx.lineTo(w, r.yTop + r.height - 0.5); ctx.stroke();
      continue;
    }

    const muted = (state.solo.size > 0 && !state.solo.has(r.id)) || (state.solo.size === 0 && state.mute.has(r.id));
    ctx.fillStyle = r.collapsed ? "#11151d" : (r.id === "drums" && state.overlayMode === "master" ? "rgba(59,130,246,0.035)" : "rgba(255,255,255,0.008)");
    ctx.fillRect(0, r.yTop, w, r.height);
    ctx.strokeStyle = "#202634";
    ctx.beginPath(); ctx.moveTo(0, r.yTop + r.height - 0.5); ctx.lineTo(w, r.yTop + r.height - 0.5); ctx.stroke();

    if (r.collapsed) continue;

    // Master overlay band guide lines
    if (state.overlayMode === "master" && r.id === "drums") {
      ctx.strokeStyle = "rgba(148,163,184,0.12)";
      ctx.setLineDash([3, 5]);
      for (const f of [0.33, 0.67]) {
        const yy = r.yTop + r.height * f;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(w, yy); ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.fillStyle = "rgba(148,163,184,0.38)";
      ctx.font = "9px sans-serif";
      ctx.fillText("TALERZE / HH", 6, r.yTop + 11);
      ctx.fillText("WERBEL / TOMY", 6, r.yTop + r.height * 0.33 + 11);
      ctx.fillText("STOPA", 6, r.yTop + r.height * 0.67 + 11);
    }

    // Center line & waveform peaks
    const yMid = r.yTop + r.height * 0.5;
    const maxAmp = r.height * (state.overlayMode === "master" && r.id === "drums" ? 0.36 : 0.42);
    const tr = peaks?.tracks?.[r.id];
    if (tr) {
      const arr = tr.arr;
      const baseCol = LANE_COLORS[r.id] || "#64748b";
      ctx.fillStyle = muted ? "rgba(100,116,139,0.18)" : baseCol + "4d";
      for (let x = 0; x < w; x++) {
        const bA = Math.max(0, Math.floor((t0 + x / pps) * bps));
        const bB = Math.min(arr.length, Math.max(bA + 1, Math.ceil((t0 + (x + 1) / pps) * bps)));
        if (bA >= arr.length) break;
        let pk = 0;
        for (let bi = bA; bi < bB; bi++) if (arr[bi] > pk) pk = arr[bi];
        const amp = (pk / 255) * maxAmp;
        if (amp > 0.3) ctx.fillRect(x, yMid - amp, 1, amp * 2);
      }
    }

    // Draw MIDI bars according to overlay mode
    const mode = state.overlayMode;
    let laneHits = [];
    if (mode === "master") {
      if (r.id === "drums") laneHits = allVisHits;
    } else if (mode === "all_every") {
      laneHits = allVisHits;
    } else {
      // per_stem: show each hit on its matching stem; if DrumSep is collapsed, fall back to showing on drums!
      const dsCollapsed = state.collapsedGroups.has("drumsep");
      if (r.id === "drums" && dsCollapsed) {
        laneHits = allVisHits;
      } else {
        laneHits = allVisHits.filter((hit) => pitchInfo(hit.pitch).lane === r.id);
      }
    }

    for (const hit of laneHits) {
      const info = pitchInfo(hit.pitch);
      const isNative = info.lane === r.id || r.id === "drums" || r.id === "original";
      const isSel = state.selectedIds.has(hit.id);
      const hx = (hit.time - t0) * pps;
      const vFrac = Math.max(0.15, Math.min(1.0, (hit.vel || 64) / 127));

      let yBot, yHead;
      if (mode === "master" && r.id === "drums") {
        // 3 horizontal bands: top=2 (cymbals/hh), mid=1 (snare/toms), bot=0 (kick)
        const bandH = r.height / 3;
        const bandIdx = info.band === 2 ? 0 : info.band === 1 ? 1 : 2;
        yBot = r.yTop + (bandIdx + 1) * bandH - 4;
        yHead = yBot - vFrac * (bandH - 16);
      } else {
        yBot = r.yTop + r.height - 3;
        yHead = yBot - vFrac * Math.max(12, r.height - 14);
      }

      const alpha = muted ? 0.2 : (mode === "all_every" && !isNative ? (isSel ? 0.9 : 0.36) : 0.95);
      const col = info.color;

      ctx.globalAlpha = alpha;
      ctx.strokeStyle = isSel ? "#ffffff" : (hit.ghost ? "#38bdf8" : col);
      ctx.lineWidth = isSel ? 2.4 : (hit.accent ? 2.1 : 1.45);
      if (hit.ghost) ctx.setLineDash([2.5, 2]);
      ctx.beginPath();
      ctx.moveTo(hx, yBot);
      ctx.lineTo(hx, yHead);
      ctx.stroke();
      ctx.setLineDash([]);

      const rad = hit.accent ? 4.3 : (hit.ghost ? 3.8 : 3.5);
      drawShape(ctx, info.shape, hx, yHead, rad, !!hit.ghost, col, isSel);

      if (hit.accent) {
        ctx.strokeStyle = "#fda4af";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(hx - 3.5, yHead - 9.5);
        ctx.lineTo(hx + 3.5, yHead - 7);
        ctx.lineTo(hx - 3.5, yHead - 4.5);
        ctx.stroke();
      }

      // Subtle lock dot (protects from live threshold sliders!)
      if (hit.locked) {
        ctx.fillStyle = "#fde047";
        ctx.beginPath();
        ctx.arc(hx, yBot - 1.5, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Crisp short drum code badge (K, S, H, Ho, R, C1, T1...)
      if (showLabels || isSel || (mode === "master" && r.id === "drums" && pps >= 38)) {
        ctx.fillStyle = isSel ? "#fff" : col;
        ctx.font = "bold 9px ui-monospace, monospace";
        ctx.fillText(info.code, hx + 5.5, yHead + 3);
      }
      ctx.globalAlpha = 1.0;
    }
  }

  // Marquee selection box
  if (state.marquee) {
    const { x0, y0, x1, y1 } = state.marquee;
    ctx.fillStyle = "rgba(59, 130, 246, 0.16)";
    ctx.strokeStyle = "#60a5fa";
    ctx.lineWidth = 1.2;
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  }

  // Playhead
  const px = (state.audioTime - t0) * pps;
  if (px >= -2 && px <= w + 2) {
    ctx.strokeStyle = state.recording ? "#ef4444" : "#f8fafc";
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
  }
}
