"""Non-destructive beat detection, Elastic Grid warp markers, and phase-locked drum audio/video warping."""

from __future__ import annotations

import json
import math
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pretty_midi
import soundfile as sf

from .peak_detector import compute_peaks_payload
from .rhythm import analyze_audio_rhythm, build_pll_warp, estimate_bpm, free_gpu_memory


def detect_beat_markers(
    drums_wav: Path,
    hits: Optional[list[dict[str, Any]]] = None,
    device: str = "auto",
) -> dict[str, Any]:
    """Detect regularized beat markers [{audio_t, beat, is_downbeat}] via beat-this + PLL fallback."""
    notes = [
        pretty_midi.Note(int(h.get("vel", 80)), int(h.get("pitch", 38)), float(h["time"]), float(h["time"]) + 0.08)
        for h in (hits or [])
    ]
    if not notes:
        # Lightweight onset notes if project MIDI is empty
        import librosa
        y, sr = librosa.load(str(drums_wav), sr=22050, mono=True)
        onsets = librosa.onset.onset_detect(y=y, sr=sr, units="time")
        notes = [pretty_midi.Note(80, 38, float(t), float(t) + 0.08) for t in onsets]

    info = analyze_audio_rhythm(drums_wav, notes, device=device)
    beats = list(info.get("beats") or [])
    downbeats = list(info.get("downbeats") or [])
    bpb = int(info.get("beats_per_bar") or 4)
    bpm = float(info.get("bpm") or estimate_bpm(drums_wav, notes))

    if len(beats) < 4:
        # Smooth PLL fallback when beat-this misses sparse audio
        y_info = sf.info(str(drums_wav))
        dur = float(y_info.duration)
        beat_sec = 60.0 / max(40.0, bpm)
        t0 = notes[0].start if notes else 0.0
        beats = []
        t = t0
        while t < dur - 0.05:
            beats.append(t)
            t += beat_sec

    # Snap first downbeat label
    first_db = downbeats[0] if downbeats else beats[0]
    db_set = set()
    if downbeats:
        b_arr = np.asarray(beats, dtype=float)
        for d in downbeats:
            idx = int(np.argmin(np.abs(b_arr - d)))
            if abs(b_arr[idx] - d) <= 0.14:
                db_set.add(idx)

    # Ensure strictly increasing markers
    markers = []
    beat_idx = 0
    for i, bt in enumerate(sorted(beats)):
        t = round(float(bt), 4)
        if markers and t - markers[-1]["audio_t"] < 0.18:
            continue
        is_db = (i in db_set) if db_set else (beat_idx % max(1, bpb) == 0)
        markers.append({"audio_t": t, "beat": beat_idx, "is_downbeat": bool(is_db)})
        beat_idx += 1

    # Compute local median BPM for target_bpm default
    if len(markers) >= 3:
        diffs = np.diff([m["audio_t"] for m in markers])
        valid = diffs[(diffs >= 0.22) & (diffs <= 1.5)]
        if len(valid) > 0:
            bpm = round(60.0 / float(np.median(valid)), 1)

    return {
        "target_bpm": round(float(max(40.0, min(240.0, bpm))), 1),
        "time_sig": str(info.get("time_sig") or "4/4"),
        "beats_per_bar": bpb,
        "markers": markers,
        "first_downbeat": round(float(first_db), 4),
    }


def build_warp_segments(
    markers: list[dict[str, Any]],
    duration: float,
    target_bpm: float,
) -> tuple[list[tuple[float, float, float, float]], list[list[float]], float]:
    """Build contiguous (src_start, src_end, dst_start, dst_end) segments covering [0, duration].

    Returns (segments, time_map [[orig_t, warped_t], ...], warped_duration).
    Anchor: marker[0].audio_t maps to dst = 0.0 (or keeps small lead-in if > 0.05 s at target tempo).
    """
    pts = sorted(
        [(float(m["audio_t"]), int(m.get("beat", i))) for i, m in enumerate(markers) if 0.0 <= float(m["audio_t"]) <= duration + 0.05],
        key=lambda x: x[0],
    )
    # Remove duplicate/too-close markers
    clean_pts: list[tuple[float, int]] = []
    for t, b in pts:
        if not clean_pts:
            clean_pts.append((t, b))
        elif t - clean_pts[-1][0] >= 0.12 and b > clean_pts[-1][1]:
            clean_pts.append((t, b))

    if len(clean_pts) < 2:
        return [(0.0, duration, 0.0, duration)], [[0.0, 0.0], [round(duration, 4), round(duration, 4)]], duration

    beat_sec = 60.0 / max(40.0, float(target_bpm))
    # Map clean_pts[0] -> 0.0, keeping any leading silence untouched at 1.0x rate BEFORE beat 0 if significant
    lead_t = clean_pts[0][0]
    base_beat = clean_pts[0][1]
    segs: list[tuple[float, float, float, float]] = []
    dst_cur = 0.0

    # Keep pre-roll before marker 0 aligned cleanly to an integer multiple or exact natural length
    if lead_t > 0.02:
        segs.append((0.0, lead_t, 0.0, lead_t))
        dst_cur = lead_t

    for i in range(len(clean_pts) - 1):
        s0, b0 = clean_pts[i]
        s1, b1 = clean_pts[i + 1]
        d_beats = max(1, b1 - b0)
        d1 = dst_cur + d_beats * beat_sec
        segs.append((s0, s1, dst_cur, d1))
        dst_cur = d1

    # Tail after last marker at constant 1.0x rate
    tail_s0 = clean_pts[-1][0]
    if duration > tail_s0 + 0.02:
        segs.append((tail_s0, duration, dst_cur, dst_cur + (duration - tail_s0)))
        dst_cur += (duration - tail_s0)

    time_map = [[0.0, 0.0]]
    for s0, s1, d0, d1 in segs:
        if s1 > time_map[-1][0]:
            time_map.append([round(s1, 4), round(d1, 4)])
    return segs, time_map, round(dst_cur, 4)


def _warp_stem_slice(
    y: np.ndarray,
    sr: int,
    segs: list[tuple[float, float, float, float]],
    warped_duration: float,
    xfade_ms: float = 6.0,
) -> np.ndarray:
    """Ableton Beats-style transient-preserving slice warp (100% phase-locked across all stems!)."""
    out_len = int(round(warped_duration * sr)) + int(0.05 * sr)
    out = np.zeros(out_len, dtype=np.float32)
    xf = max(16, int(round(xfade_ms / 1000.0 * sr)))

    for si, (s0, s1, d0, d1) in enumerate(segs):
        i0 = max(0, min(len(y), int(round(s0 * sr))))
        i1 = max(i0 + 1, min(len(y), int(round(s1 * sr))))
        o0 = max(0, int(round(d0 * sr)))
        o1 = max(o0 + 1, min(out_len, int(round(d1 * sr))))
        src_seg = y[i0:i1]
        target_len = o1 - o0
        if len(src_seg) == 0 or target_len <= 0:
            continue

        if len(src_seg) >= target_len:
            # Tighter beat: preserve crisp attack from start, truncate quiet tail
            piece = src_seg[:target_len].copy()
        else:
            # Longer target beat: keep crisp attack untouched, gently hold/decay the tail with overlap fade
            piece = np.zeros(target_len, dtype=np.float32)
            piece[: len(src_seg)] = src_seg
            rem = target_len - len(src_seg)
            tail_fade = min(len(src_seg), max(xf, int(0.025 * sr)))
            if tail_fade > 4:
                piece[len(src_seg) - tail_fade: len(src_seg)] *= np.linspace(1.0, 0.0, tail_fade, dtype=np.float32)

        # Apply smooth equal-power edge crossfade at segment boundaries
        fade_in = min(xf, len(piece) // 3)
        fade_out = min(xf, len(piece) // 3)
        if si > 0 and fade_in > 2:
            t_f = np.linspace(0.0, math.pi * 0.5, fade_in, dtype=np.float32)
            piece[:fade_in] *= np.sin(t_f)
        if si < len(segs) - 1 and fade_out > 2:
            t_f = np.linspace(0.0, math.pi * 0.5, fade_out, dtype=np.float32)
            piece[-fade_out:] *= np.cos(t_f)

        end_o = min(out_len, o0 + len(piece))
        out[o0:end_o] += piece[: end_o - o0]

    peak = float(np.max(np.abs(out))) if len(out) else 0.0
    if peak > 0.99:
        out = out / peak * 0.98
    return out[: int(round(warped_duration * sr))]


def _warp_stem_rubberband(
    src_wav: Path,
    dst_wav: Path,
    segs: list[tuple[float, float, float, float]],
    sr: int = 44100,
) -> np.ndarray:
    """Smooth transient-aware per-segment ffmpeg rubberband warp (grouped into max ~120 chunks)."""
    # Group consecutive segments with nearly identical tempo ratio (<1.5% diff) to keep filter graph fast & clean
    grouped: list[tuple[float, float, float, float]] = []
    for s0, s1, d0, d1 in segs:
        src_d = max(1e-4, s1 - s0)
        dst_d = max(1e-4, d1 - d0)
        tempo = src_d / dst_d
        if grouped:
            ps0, ps1, pd0, pd1 = grouped[-1]
            p_tempo = (ps1 - ps0) / max(1e-4, pd1 - pd0)
            if abs(tempo - p_tempo) <= 0.015 and len(grouped) > 0:
                grouped[-1] = (ps0, s1, pd0, d1)
                continue
        grouped.append((s0, s1, d0, d1))

    # Cap graph size safely at 100 chunks (if still huge, fall back to slice warp for instant exactness)
    if len(grouped) > 100:
        y, _ = sf.read(str(src_wav), dtype="float32")
        if y.ndim > 1:
            y = y.mean(axis=1)
        out = _warp_stem_slice(y, sr, segs, segs[-1][3])
        sf.write(str(dst_wav), out, sr, subtype="PCM_16")
        return out

    fc_parts = []
    concat_in = []
    for i, (s0, s1, d0, d1) in enumerate(grouped):
        src_d = max(0.01, s1 - s0)
        dst_d = max(0.01, d1 - d0)
        ratio = max(0.5, min(2.0, src_d / dst_d))
        fc_parts.append(
            f"[0:a]atrim=start={s0:.4f}:end={s1:.4f},asetpts=PTS-STARTPTS,"
            f"rubberband=tempo={ratio:.5f}:transients=crisp:pitch=1.0[a{i}]"
        )
        concat_in.append(f"[a{i}]")
    fc = ";".join(fc_parts) + f";{''.join(concat_in)}concat=n={len(grouped)}:v=0:a=1[out]"

    try:
        res = subprocess.run(
            ["ffmpeg", "-y", "-i", str(src_wav), "-filter_complex", fc, "-map", "[out]", "-ar", str(sr), "-ac", "1", "-c:a", "pcm_s16le", str(dst_wav)],
            capture_output=True, text=True, timeout=180,
        )
        if res.returncode != 0 or not dst_wav.is_file():
            y, _ = sf.read(str(src_wav), dtype="float32")
            if y.ndim > 1:
                y = y.mean(axis=1)
            out = _warp_stem_slice(y, sr, segs, segs[-1][3])
            sf.write(str(dst_wav), out, sr, subtype="PCM_16")
            return out
    except Exception:
        y, _ = sf.read(str(src_wav), dtype="float32")
        if y.ndim > 1:
            y = y.mean(axis=1)
        out = _warp_stem_slice(y, sr, segs, segs[-1][3])
        sf.write(str(dst_wav), out, sr, subtype="PCM_16")
        return out

    y_out, _ = sf.read(str(dst_wav), dtype="float32")
    if y_out.ndim > 1:
        y_out = y_out.mean(axis=1)
    return y_out


def _warp_video_ffmpeg(
    src_video: Path,
    dst_video: Path,
    segs: list[tuple[float, float, float, float]],
    warped_audio_wav: Path,
) -> bool:
    """Optional cover video warp matching exact beat segments (grouped to stay fast)."""
    grouped: list[tuple[float, float, float, float]] = []
    for s0, s1, d0, d1 in segs:
        r = (s1 - s0) / max(1e-4, d1 - d0)
        if grouped:
            ps0, ps1, pd0, pd1 = grouped[-1]
            pr = (ps1 - ps0) / max(1e-4, pd1 - pd0)
            if abs(r - pr) <= 0.02:
                grouped[-1] = (ps0, s1, pd0, d1)
                continue
        grouped.append((s0, s1, d0, d1))
    if len(grouped) > 60:
        # Coarsen cleanly into 4-seg chunks
        new_g = []
        step = max(2, int(math.ceil(len(grouped) / 50)))
        for i in range(0, len(grouped), step):
            chunk = grouped[i: i + step]
            new_g.append((chunk[0][0], chunk[-1][1], chunk[0][2], chunk[-1][3]))
        grouped = new_g

    fc_parts = []
    v_ins = []
    for i, (s0, s1, d0, d1) in enumerate(grouped):
        scale = max(0.5, min(2.0, (d1 - d0) / max(0.01, s1 - s0)))
        fc_parts.append(f"[0:v]trim=start={s0:.4f}:end={s1:.4f},setpts={scale:.5f}*(PTS-STARTPTS)[v{i}]")
        v_ins.append(f"[v{i}]")
    fc = ";".join(fc_parts) + f";{''.join(v_ins)}concat=n={len(grouped)}:v=1:a=0[vout]"

    try:
        res = subprocess.run(
            [
                "ffmpeg", "-y", "-i", str(src_video), "-i", str(warped_audio_wav),
                "-filter_complex", fc,
                "-map", "[vout]", "-map", "1:a:0",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
                "-tune", "fastdecode", "-bf", "0",
                "-pix_fmt", "yuv420p", "-g", "10", "-keyint_min", "5", "-sc_threshold", "0", "-movflags", "+faststart",
                "-c:a", "aac", "-b:a", "192k", "-shortest",
                str(dst_video),
            ],
            capture_output=True, text=True, timeout=240,
        )
        return res.returncode == 0 and dst_video.is_file() and dst_video.stat().st_size > 1000
    except Exception:
        return False


def warp_project_audio(
    project_dir: Path,
    stems_meta: list[dict[str, str]],
    markers: list[dict[str, Any]],
    target_bpm: float,
    duration: float,
    method: str = "slice",
    warp_video: bool = True,
    video_rel: Optional[str] = None,
) -> dict[str, Any]:
    """Warp all project stems non-destructively into stems_warped/ + peaks_warped.json (+ optional video_warped.mp4)."""
    segs, time_map, warped_dur = build_warp_segments(markers, duration, target_bpm)
    out_dir = project_dir / "stems_warped"
    out_dir.mkdir(parents=True, exist_ok=True)
    sr = 44100
    warped_audio: dict[str, np.ndarray] = {}

    for st in stems_meta:
        sid = st["id"]
        src = project_dir / st["file"]
        if not src.is_file():
            continue
        dst = out_dir / f"{sid}.wav"
        if method == "rubberband":
            y_w = _warp_stem_rubberband(src, dst, segs, sr=sr)
        else:
            y, s_sr = sf.read(str(src), dtype="float32")
            if y.ndim > 1:
                y = y.mean(axis=1)
            sr = s_sr
            y_w = _warp_stem_slice(y, sr, segs, warped_dur)
            sf.write(str(dst), y_w, sr, subtype="PCM_16")
        warped_audio[sid] = y_w

    peaks = compute_peaks_payload(warped_audio, sr=sr, hop_ms=1.0)
    (project_dir / "peaks_warped.json").write_text(json.dumps(peaks), encoding="utf-8")

    has_vid = False
    warped_vid_rel: Optional[str] = None
    if warp_video and video_rel:
        src_vid = project_dir / video_rel
        ref_wav = out_dir / "original.wav"
        if not ref_wav.is_file():
            ref_wav = out_dir / "drums.wav"
        if src_vid.is_file() and ref_wav.is_file():
            dst_vid = project_dir / "video_warped.mp4"
            has_vid = _warp_video_ffmpeg(src_vid, dst_vid, segs, ref_wav)
            if has_vid:
                warped_vid_rel = dst_vid.name

    return {
        "has_warped_audio": True,
        "has_warped_video": has_vid,
        "warped_video": warped_vid_rel,
        "warped_duration": round(warped_dur, 4),
        "warped_time_map": time_map,
        "method": method,
        "target_bpm": round(float(target_bpm), 1),
        "lead_offset_sec": round(float(markers[0]["audio_t"]) if markers else 0.0, 4),
    }
