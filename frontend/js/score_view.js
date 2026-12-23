/* MuseScore SVG sheet music viewer + direct interactive note editing (drag up/down/left/right, rest/delete, double-click add) */
import { audio } from "./audio_engine.js";
import {
  DRUM_PALETTE,
  audioToScoreSec,
  fmtTime,
  mediaUrl,
  pitchInfo,
  pushUndo,
  snapTime,
  state,
  uid,
} from "./state.js";

// Vertical staff step ladder (0 = top line F5, 8 = bottom line E4; each step = h / 8)
export const PITCH_TO_STEP = {
  57: -4, // Crash 2 (C6)
  55: -3, // Splash (B5)
  49: -2, // Crash 1 (A5)
  52: -2,
  42: -1, // HH Closed (G5)
  46: -1, // HH Open (G5)
  51: 0,  // Ride (F5)
  53: 0,  // Ride Bell (F5)
  59: 0,
  48: 1,  // High Tom (E5)
  50: 1,
  47: 2,  // Mid Tom (D5)
  45: 2,
  38: 3,  // Snare (C5)
  40: 3,
  37: 3,  // Rim (C5)
  75: 3,
  43: 5,  // Floor Tom (A4)
  41: 5,
  36: 7,  // Kick (F4)
  35: 7,
  44: 9,  // HH Pedal (D4)
};

export const VERTICAL_LADDER = [44, 36, 43, 38, 47, 48, 51, 42, 49, 55, 57];

export function stepToPitch(step) {
  let best = 38, bestD = 999;
  for (const p of VERTICAL_LADDER) {
    const d = Math.abs((PITCH_TO_STEP[p] ?? 3) - step);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

export function stepPitchOnStaff(pitch, delta) {
  const can = pitchInfo(pitch).pitch;
  let idx = VERTICAL_LADDER.indexOf(can);
  if (idx === -1) {
    const curStep = PITCH_TO_STEP[can] ?? 3;
    const nearest = stepToPitch(curStep);
    idx = VERTICAL_LADDER.indexOf(nearest);
  }
  const nxt = Math.max(0, Math.min(VERTICAL_LADDER.length - 1, idx + delta));
  return VERTICAL_LADDER[nxt];
}

function findMeasureForScoreSec(mpos, scoreSec) {
  for (let i = 0; i < mpos.length; i++) {
    if (scoreSec >= mpos[i].score_start - 0.01 && scoreSec < mpos[i].score_end) return mpos[i];
  }
  return mpos.length ? mpos[mpos.length - 1] : null;
}

function scoreSecToX(spos, m, scoreSec) {
  const scoreMs = scoreSec * 1000;
  // Find nearest spos event inside this measure & page for pixel-accurate X alignment!
  const inBar = spos.filter((s) => s.page === m.page && Math.abs(s.y - m.y) < 1.2 && s.pos_ms >= m.score_start * 1000 - 30 && s.pos_ms <= m.score_end * 1000 + 30);
  if (inBar.length) {
    let best = inBar[0], bestD = Math.abs(inBar[0].pos_ms - scoreMs);
    for (const s of inBar) {
      const d = Math.abs(s.pos_ms - scoreMs);
      if (d < bestD) { bestD = d; best = s; }
    }
    if (bestD <= 95) return best.x;
  }
  // Fallback: proportional position inside measure (skipping small clef/key left margin)
  const frac = Math.max(0, Math.min(1, (scoreSec - m.score_start) / Math.max(0.05, m.score_end - m.score_start)));
  const padL = m.num === 1 ? m.w * 0.22 : m.w * 0.09;
  const padR = m.w * 0.06;
  return m.x + padL + frac * Math.max(0.1, m.w - padL - padR);
}

function showScoreMenu(menuEl, x, y, items) {
  menuEl.innerHTML = "";
  for (const it of items) {
    if (it.sep) {
      const s = document.createElement("div"); s.className = "ctx-sep"; menuEl.appendChild(s);
    } else if (it.header) {
      const h = document.createElement("div"); h.className = "ctx-sub"; h.textContent = it.header; menuEl.appendChild(h);
    } else {
      const d = document.createElement("div");
      d.className = "ctx-item";
      d.textContent = it.label;
      d.onclick = () => { menuEl.classList.add("hidden"); it.action(); };
      menuEl.appendChild(d);
    }
  }
  menuEl.style.left = `${Math.min(window.innerWidth - 220, x)}px`;
  menuEl.style.top = `${Math.min(window.innerHeight - 360, Math.max(6, y))}px`;
  menuEl.classList.remove("hidden");
}

export function renderScorePages(els, onSeek, editorCbs = null) {
  const prevScroll = els.scoreScroll.scrollTop;
  els.scorePages.innerHTML = "";
  state.pageCursors = [];
  state.lastMeasureEl = null;
  state.activeMeasureIdx = -1;

  const r = state.project?.render;
  if (!r || !(r.svg_pages || []).length) {
    els.scorePages.innerHTML = `<div style="color:#cbd5e1;padding:20px;">Brak wyrenderowanych nut — kliknij „↻ Odśwież nuty”.</div>`;
    return;
  }

  const availW = Math.max(320, els.scoreScroll.clientWidth - 44);
  const pageW = Math.round(availW * state.scoreZoom);
  const relDir = r.rel_dir || "renders";
  const cacheBust = String(r.version || 1);
  const mpos = r.mpos || [];
  const spos = r.spos || [];

  const pageEls = [];
  r.svg_pages.forEach((pg, pgIdx) => {
    const wrap = document.createElement("div");
    wrap.className = "score-page";
    wrap.style.width = `${pageW}px`;
    wrap.style.aspectRatio = `${pg.w} / ${pg.h}`;

    const img = document.createElement("img");
    img.src = mediaUrl(`${relDir}/${pg.file}`, cacheBust);
    img.alt = `Strona ${pgIdx + 1}`;
    wrap.appendChild(img);

    mpos.forEach((m, mi) => {
      if (m.page !== pgIdx) return;
      const box = document.createElement("div");
      box.className = "measure-box";
      box.id = `meas_${mi}`;
      const padT = m.h * 0.9, padB = m.h * 1.1;
      box.style.left = `${m.x}%`;
      box.style.top = `${Math.max(0, m.y - padT)}%`;
      box.style.width = `${m.w}%`;
      box.style.height = `${m.h + padT + padB}%`;
      box.title = `Takt ${m.num} (${fmtTime(m.audio_start)}) — klik: skocz · 2× klik: dodaj nutę`;
      box.onclick = () => onSeek(m.audio_start);
      // Double-click empty measure staff to insert a new drum note right there!
      box.ondblclick = (e) => {
        if (!editorCbs?.onAddNote) return;
        e.stopPropagation();
        const wr = wrap.getBoundingClientRect();
        const xPct = ((e.clientX - wr.left) / wr.width) * 100;
        const yPct = ((e.clientY - wr.top) / wr.height) * 100;
        const padL = m.num === 1 ? m.w * 0.22 : m.w * 0.09;
        const padR = m.w * 0.06;
        const frac = Math.max(0, Math.min(0.99, (xPct - (m.x + padL)) / Math.max(0.1, m.w - padL - padR)));
        const t = snapTime(m.audio_start + frac * (m.audio_end - m.audio_start), null, e.altKey);
        const step = Math.round((yPct - m.y) / (m.h / 8.0));
        const pitch = stepToPitch(step);
        editorCbs.onAddNote(t, pitch);
      };
      wrap.appendChild(box);
    });

    const cur = document.createElement("div");
    cur.className = "score-cursor hidden";
    wrap.appendChild(cur);
    state.pageCursors.push(cur);

    pageEls.push(wrap);
    els.scorePages.appendChild(wrap);
  });

  // Render interactive draggable note handles on top of the engraved sheet music!
  if (editorCbs && mpos.length) {
    const hits = state.project?.hits || [];
    for (const h of hits) {
      const scSec = audioToScoreSec(h.time);
      const m = findMeasureForScoreSec(mpos, scSec);
      if (!m || m.page >= pageEls.length) continue;
      const wrap = pageEls[m.page];
      const xPct = scoreSecToX(spos, m, scSec);
      const step = PITCH_TO_STEP[pitchInfo(h.pitch).pitch] ?? (PITCH_TO_STEP[h.pitch] ?? 3);
      const yPct = m.y + step * (m.h / 8.0);

      const handle = document.createElement("div");
      handle.className = "score-note-handle" + (state.selectedIds.has(h.id) ? " selected" : "");
      handle.dataset.hitId = h.id;
      handle.style.left = `${xPct}%`;
      handle.style.top = `${yPct}%`;
      handle.style.width = `1.55%`;
      handle.style.aspectRatio = "1 / 1";
      const info = pitchInfo(h.pitch);
      handle.title = `${info.label} · ${h.time.toFixed(2)}s · vel ${h.vel} (przeciągnij ↕ pitch / ↔ czas · Del = pauza · PPM menu)`;

      // Click/drag on notehead
      handle.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        if (!e.ctrlKey && !e.metaKey) state.selectedIds.clear();
        state.selectedIds.add(h.id);
        editorCbs.onSelectionChange();
        onSeek(h.time);

        const wr = wrap.getBoundingClientRect();
        const startX = e.clientX, startY = e.clientY;
        let dragging = false;
        let ghostDot = null;
        let curPitch = h.pitch;
        let curTime = h.time;
        let curMode = null;

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!dragging && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
            dragging = true;
            curMode = Math.abs(dy) >= Math.abs(dx) ? "pitch" : "time";
            handle.classList.add("dragging");
            ghostDot = document.createElement("div");
            ghostDot.className = "score-ghost-dot";
            ghostDot.style.width = "1.25%";
            ghostDot.style.aspectRatio = "1 / 1";
            wrap.appendChild(ghostDot);
          }
          if (!dragging || !ghostDot) return;

          if (curMode === "pitch") {
            const yRelPct = ((ev.clientY - wr.top) / wr.height) * 100;
            const rawStep = Math.round((yRelPct - m.y) / (m.h / 8.0));
            const nextPitch = stepToPitch(rawStep);
            const nextStep = PITCH_TO_STEP[nextPitch] ?? 3;
            ghostDot.style.left = `${xPct}%`;
            ghostDot.style.top = `${m.y + nextStep * (m.h / 8.0)}%`;
            if (nextPitch !== curPitch) {
              curPitch = nextPitch;
              audio.previewHit(curPitch, h.vel);
            }
            const ni = pitchInfo(curPitch);
            els.tooltip.innerHTML = `<b style="color:${ni.color}">${ni.code} ${ni.label}</b> · przeciągnij ↕ i puść`;
            els.tooltip.style.left = `${ev.clientX + 12}px`;
            els.tooltip.style.top = `${ev.clientY - 30}px`;
            els.tooltip.classList.remove("hidden");
          } else {
            const xRelPct = ((ev.clientX - wr.left) / wr.width) * 100;
            const padL = m.num === 1 ? m.w * 0.22 : m.w * 0.09;
            const padR = m.w * 0.06;
            const frac = Math.max(0, Math.min(0.99, (xRelPct - (m.x + padL)) / Math.max(0.1, m.w - padL - padR)));
            curTime = snapTime(m.audio_start + frac * (m.audio_end - m.audio_start), null, ev.altKey);
            ghostDot.style.left = `${xRelPct}%`;
            ghostDot.style.top = `${yPct}%`;
            els.tooltip.innerHTML = `<b>${pitchInfo(h.pitch).label}</b> · ${curTime.toFixed(3)} s ${ev.altKey ? "(swobodnie)" : `(siatka ${state.snap})`}`;
            els.tooltip.style.left = `${ev.clientX + 12}px`;
            els.tooltip.style.top = `${ev.clientY - 30}px`;
            els.tooltip.classList.remove("hidden");
          }
        };

        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          handle.classList.remove("dragging");
          if (ghostDot) ghostDot.remove();
          els.tooltip.classList.add("hidden");
          if (dragging) {
            if (curMode === "pitch" && curPitch !== h.pitch) {
              pushUndo();
              h.pitch = curPitch;
              h.locked = true;
              h.manual = { ...(h.manual || {}), pitch: true };
              editorCbs.onMutate(true);
            } else if (curMode === "time" && Math.abs(curTime - h.time) > 0.002) {
              pushUndo();
              h.time = curTime;
              h.locked = true;
              h.manual = { ...(h.manual || {}), time: true };
              state.project.hits.sort((a, b) => a.time - b.time || a.pitch - b.pitch);
              editorCbs.onMutate(true);
            }
          }
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      // Right-click menu on notehead (Rest / Delete / Up / Down / Ghost / Accent / All 14 drums)
      handle.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.selectedIds.clear();
        state.selectedIds.add(h.id);
        editorCbs.onSelectionChange();
        const items = [
          { header: `${info.label} · ${h.time.toFixed(2)}s · vel ${h.vel}` },
          { label: "Zamień na pauzę (usuń nutę)", action: () => {
            pushUndo();
            state.project.hits = state.project.hits.filter((x) => x.id !== h.id);
            state.selectedIds.delete(h.id);
            editorCbs.onSelectionChange();
            editorCbs.onMutate(true);
          }},
          { label: "Przenieś wyżej na pięciolinii (↑)", action: () => {
            const np = stepPitchOnStaff(h.pitch, 1);
            pushUndo(); h.pitch = np; h.locked = true; h.manual = { ...(h.manual || {}), pitch: true };
            audio.previewHit(np, h.vel); editorCbs.onMutate(true);
          }},
          { label: "Przenieś niżej na pięciolinii (↓)", action: () => {
            const np = stepPitchOnStaff(h.pitch, -1);
            pushUndo(); h.pitch = np; h.locked = true; h.manual = { ...(h.manual || {}), pitch: true };
            audio.previewHit(np, h.vel); editorCbs.onMutate(true);
          }},
          { sep: true },
          { label: h.ghost ? "✓ Ghost (●)" : "Oznacz Ghost (●)", action: () => {
            pushUndo(); h.ghost = !h.ghost; if (h.ghost) h.accent = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true };
            editorCbs.onMutate(true);
          }},
          { label: h.accent ? "✓ Akcent >" : "Oznacz Akcent >", action: () => {
            pushUndo(); h.accent = !h.accent; if (h.accent) h.ghost = false; h.locked = true; h.manual = { ...(h.manual || {}), flags: true };
            editorCbs.onMutate(true);
          }},
          { sep: true },
          { header: "Zmień instrument na:" },
          ...DRUM_PALETTE.map((d) => ({
            label: `${d.code} — ${d.label}`,
            action: () => {
              pushUndo(); h.pitch = d.pitch; h.locked = true; h.manual = { ...(h.manual || {}), pitch: true };
              audio.previewHit(d.pitch, h.vel); editorCbs.onMutate(true);
            },
          })),
        ];
        showScoreMenu(els.ctxMenu, e.clientX, e.clientY, items);
      });

      wrap.appendChild(handle);
    }
  }

  els.scoreZoomLabel.textContent = `${Math.round(state.scoreZoom * 100)}%`;
  els.scoreScroll.scrollTop = prevScroll;
}

export function syncScoreNoteSelection(els) {
  els.scorePages.querySelectorAll(".score-note-handle").forEach((el) => {
    el.classList.toggle("selected", state.selectedIds.has(el.dataset.hitId));
  });
}

export function resizeScorePages(els) {
  const availW = Math.max(320, els.scoreScroll.clientWidth - 44);
  const pageW = Math.round(availW * state.scoreZoom);
  els.scorePages.querySelectorAll(".score-page").forEach((p) => { p.style.width = `${pageW}px`; });
  els.scoreZoomLabel.textContent = `${Math.round(state.scoreZoom * 100)}%`;
}

export function updateScoreCursor(els, audioSec, allowAutoScroll = true) {
  const r = state.project?.render;
  if (!r) return;
  const mpos = r.mpos || [];
  const scoreSecNow = audioToScoreSec(audioSec);
  const scoreMs = scoreSecNow * 1000;
  let mi = -1;
  for (let i = 0; i < mpos.length; i++) {
    const s0 = typeof mpos[i].score_start === "number" ? mpos[i].score_start : (mpos[i].pos_ms / 1000);
    const s1 = typeof mpos[i].score_end === "number" ? mpos[i].score_end : (i + 1 < mpos.length ? mpos[i + 1].pos_ms / 1000 : s0 + 4);
    if (scoreSecNow >= s0 - 0.01 && scoreSecNow < s1) { mi = i; break; }
  }
  if (mi === -1 && mpos.length) {
    const last = mpos[mpos.length - 1];
    const lastEnd = typeof last.score_end === "number" ? last.score_end : (last.pos_ms / 1000 + 4);
    if (scoreSecNow >= lastEnd) mi = mpos.length - 1;
    else if (scoreSecNow >= 0) mi = 0;
  }

  if (mi !== state.activeMeasureIdx) {
    if (state.lastMeasureEl) state.lastMeasureEl.classList.remove("active");
    state.activeMeasureIdx = mi;
    if (mi >= 0) {
      const el = document.getElementById(`meas_${mi}`);
      if (el) {
        el.classList.add("active");
        state.lastMeasureEl = el;
        if (allowAutoScroll && state.autoScroll) {
          const cont = els.scoreScroll;
          const cr = cont.getBoundingClientRect();
          const er = el.getBoundingClientRect();
          const relTop = er.top - cr.top + cont.scrollTop;
          const relBot = relTop + er.height;
          if (relTop < cont.scrollTop + 36 || relBot > cont.scrollTop + cont.clientHeight - 36) {
            cont.scrollTo({ top: Math.max(0, relTop - cont.clientHeight * 0.3), behavior: state.playing ? "smooth" : "auto" });
          }
        }
      }
      els.barLabel.textContent = `Takt ${mpos[mi].num}`;
    } else {
      state.lastMeasureEl = null;
      els.barLabel.textContent = "Takt —";
    }
  }

  const spos = r.spos || [];
  state.pageCursors.forEach((c) => c.classList.add("hidden"));
  if (spos.length && scoreMs >= 0) {
    let lo = 0, hi = spos.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (spos[mid].pos_ms <= scoreMs) lo = mid; else hi = mid;
    }
    const a = spos[lo];
    const b = spos[Math.min(spos.length - 1, lo + 1)];
    let x = a.x, y = a.y, h = a.h || 2.3;
    if (b && b.page === a.page && Math.abs(b.y - a.y) < 1.0 && b.pos_ms > a.pos_ms && scoreMs >= a.pos_ms) {
      x = a.x + (b.x - a.x) * Math.min(1, (scoreMs - a.pos_ms) / (b.pos_ms - a.pos_ms));
    }
    const cur = state.pageCursors[a.page];
    if (cur) {
      cur.style.left = `${x}%`;
      cur.style.top = `${Math.max(0, y - h * 0.85)}%`;
      cur.style.height = `${h * 2.8}%`;
      cur.classList.remove("hidden");
    }
  }
}
