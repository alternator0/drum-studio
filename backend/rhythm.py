"""Standalone rhythm analysis (beat-this, PLL Zero-Drift, downbeat offset voting)."""

from __future__ import annotations

import gc
import math
from pathlib import Path
from typing import Any, Callable, Optional

import librosa
import numpy as np
import pretty_midi


def free_gpu_memory() -> None:
    gc.collect()
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            if hasattr(torch.cuda, "ipc_collect"):
                torch.cuda.ipc_collect()
    except Exception:
        pass


def _regularize_beats(beats: np.ndarray) -> np.ndarray:
    if len(beats) < 4:
        return beats
    beats = np.sort(beats)
    diffs = np.diff(beats)
    valid = diffs[(diffs >= 0.22) & (diffs <= 1.50)]
    if len(valid) < 2:
        return beats
    med = float(np.median(valid))
    min_gap = 0.65 * med
    cleaned = [float(beats[0])]
    for b in beats[1:]:
        if float(b) - cleaned[-1] >= min_gap:
            cleaned.append(float(b))
    return np.asarray(cleaned, dtype=float)


def _regularize_downbeats(downbeats: np.ndarray, med_ibi: float) -> np.ndarray:
    if len(downbeats) < 2:
        return downbeats
    dbs = np.sort(downbeats)
    min_gap = max(0.35, 1.45 * med_ibi)
    cleaned = [float(dbs[0])]
    for d in dbs[1:]:
        if float(d) - cleaned[-1] >= min_gap:
            cleaned.append(float(d))
    return np.asarray(cleaned, dtype=float)


def _subdivide_beats_2x(beats: np.ndarray) -> np.ndarray:
    if len(beats) < 2:
        return beats
    out = np.empty(len(beats) * 2 - 1, dtype=float)
    out[0::2] = beats
    out[1::2] = 0.5 * (beats[:-1] + beats[1:])
    return out


def estimate_bpm(audio_path: Optional[Path], notes: Optional[list[pretty_midi.Note]] = None) -> float:
    candidates: list[float] = []
    if audio_path is not None and audio_path.exists():
        try:
            y, sr = librosa.load(str(audio_path), sr=22050, mono=True)
            tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
            raw = float(tempo[0]) if hasattr(tempo, "__len__") else float(tempo)
            if 30.0 <= raw <= 260.0:
                for mult in (1.0, 1.5, 2.0, 0.5):
                    c = raw * mult
                    if 55.0 <= c <= 200.0:
                        candidates.append(c)
        except Exception:
            pass
    if candidates:
        return round(candidates[0])
    if notes and len(notes) >= 8:
        onsets = sorted(n.start for n in notes)
        iois = [onsets[i + 1] - onsets[i] for i in range(min(400, len(onsets) - 1)) if 0.08 <= onsets[i + 1] - onsets[i] <= 1.2]
        if iois:
            med = float(np.median(iois))
            bpm = 60.0 / max(med, 0.1)
            while bpm < 60.0:
                bpm *= 2.0
            while bpm > 190.0:
                bpm /= 2.0
            return round(bpm)
    return 120.0


def analyze_audio_rhythm(
    audio_path: Optional[Path],
    notes: list,
    device: str = "auto",
) -> dict[str, Any]:
    """Analyze audio via beat-this (ISMIR 2024) for meter, BPM, beats/downbeats."""
    result: dict[str, Any] = {
        "time_sig": "4/4",
        "bpm": None,
        "beats": [],
        "downbeats": [],
        "beats_per_bar": 4,
    }
    if not notes or audio_path is None or not Path(audio_path).exists():
        return result

    try:
        import soundfile as sf
        import torch
        from beat_this.inference import Audio2Beats

        data, sr = sf.read(str(audio_path), dtype="float32")
        if data.ndim == 2:
            data = data.mean(axis=1)
        bt_device = ("cuda" if torch.cuda.is_available() else "cpu") if device == "auto" else device
        try:
            tracker = Audio2Beats(checkpoint_path="final0", device=bt_device, dbn=False)
            beats_raw, dbs_raw = tracker(data, sr)
        except Exception:
            if bt_device != "cpu":
                free_gpu_memory()
                tracker = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
                beats_raw, dbs_raw = tracker(data, sr)
            else:
                raise
        del tracker
        free_gpu_memory()
        beats_arr = _regularize_beats(np.asarray(beats_raw, dtype=float))
        dbs_arr = np.asarray(dbs_raw, dtype=float)
    except Exception:
        free_gpu_memory()
        return result

    if len(beats_arr) < 4:
        return result
    ibi = np.diff(beats_arr)
    ibi_valid = ibi[(ibi >= 0.22) & (ibi <= 1.5)]
    if len(ibi_valid) == 0:
        return result

    med_ibi = float(np.median(ibi_valid))
    if len(dbs_arr) >= 2:
        dbs_arr = _regularize_downbeats(dbs_arr, med_ibi)

    bpm = 60.0 / med_ibi
    halved_or_doubled = 0
    while bpm < 58.0:
        bpm *= 2.0
        halved_or_doubled += 1
    while bpm > 195.0:
        bpm /= 2.0
        halved_or_doubled -= 1
    if halved_or_doubled > 0:
        for _ in range(halved_or_doubled):
            beats_arr = _subdivide_beats_2x(beats_arr)
            med_ibi *= 0.5
    elif halved_or_doubled < 0:
        beats_arr = beats_arr[:: (2 ** (-halved_or_doubled))]
        med_ibi *= 2 ** (-halved_or_doubled)

    beats_per_bar = 4
    time_sig = "4/4"
    if len(dbs_arr) >= 3:
        ratios = np.diff(dbs_arr) / max(med_ibi, 1e-4)
        valid_r = ratios[(ratios >= 1.7) & (ratios <= 6.4)]
        if len(valid_r) >= 2:
            counts: dict[int, int] = {}
            for r in valid_r:
                k = int(round(r))
                counts[k] = counts.get(k, 0) + 1
            best_bpb, best_cnt = max(counts.items(), key=lambda x: x[1])
            share = best_cnt / len(valid_r)
            if best_bpb == 3 and share >= 0.55:
                beats_per_bar, time_sig = 3, "3/4"
            elif best_bpb == 6 and share >= 0.55:
                beats_per_bar, time_sig = 6, "6/8"
            elif best_bpb == 2 and share >= 0.55 and bpm < 98.0:
                bpm *= 2.0
                beats_arr = _subdivide_beats_2x(beats_arr)
                beats_per_bar, time_sig = 4, "4/4"
            elif best_bpb == 2 and share >= 0.78 and (counts.get(4, 0) / len(valid_r)) < 0.15:
                beats_per_bar, time_sig = 2, "2/4"

    result["bpm"] = float(bpm)
    result["time_sig"] = time_sig
    result["beats_per_bar"] = beats_per_bar
    result["beats"] = [float(x) for x in beats_arr]
    result["downbeats"] = [float(x) for x in dbs_arr]
    return result


def build_pll_warp(
    notes: list[pretty_midi.Note],
    est_bpm: float,
) -> tuple[Callable[[float], float], float]:
    """Smooth Phase-Locked Loop (PLL Zero-Drift) tracker mapping live audio -> steady beat grid."""
    if len(notes) < 12:
        t0 = min(n.start for n in notes) if notes else 0.0
        return (lambda t: max(0.0, t - t0)), float(max(40, min(220, round(est_bpm))))

    sorted_notes = sorted(notes, key=lambda n: (n.start, n.pitch))
    onsets = [sorted_notes[0].start]
    for n in sorted_notes[1:]:
        if n.start - onsets[-1] >= 0.04:
            onsets.append(n.start)
    if len(onsets) < 8:
        t0 = onsets[0]
        return (lambda t: max(0.0, t - t0)), float(max(40, min(220, round(est_bpm))))

    iois = np.diff(onsets)
    exp_8th = 60.0 / (max(est_bpm, 40.0) * 2.0)
    valid = iois[(iois >= 0.65 * exp_8th) & (iois <= 1.45 * exp_8th)]
    pulse0 = float(np.median(valid)) if len(valid) >= 8 else exp_8th
    bpm0 = float(max(40, min(220, round(60.0 / (pulse0 * 2.0)))))

    t_cur = onsets[0]
    pulse = pulse0
    tick_times = [t_cur]
    oi = 1
    t_end = max(n.end for n in sorted_notes) + 1.0
    while t_cur < t_end:
        t_pred = t_cur + pulse
        while oi < len(onsets) - 1 and onsets[oi] < t_pred - 0.5 * pulse:
            oi += 1
        best_err: Optional[float] = None
        for j in (oi - 1, oi, oi + 1):
            if 0 <= j < len(onsets):
                err = onsets[j] - t_pred
                if abs(err) <= 0.30 * pulse and (best_err is None or abs(err) < abs(best_err)):
                    best_err = err
        if best_err is not None:
            t_cur = t_pred + 0.25 * best_err
            pulse = float(np.clip(pulse + 0.04 * best_err, 0.85 * pulse0, 1.15 * pulse0))
        else:
            t_cur = t_pred
        tick_times.append(t_cur)

    tick_arr = np.asarray(tick_times, dtype=float)
    target_beat_sec = 60.0 / bpm0
    tick_targets = np.arange(len(tick_arr), dtype=float) * 0.5 * target_beat_sec

    def _warp(t: float) -> float:
        return max(0.0, float(np.interp(t, tick_arr, tick_targets)))

    return _warp, bpm0


def estimate_global_downbeat_offset(
    pll_warp: Callable[[float], float],
    downbeats: list[float],
    first_note_sec: float,
    target_bpm: float,
    beats_per_bar: int = 4,
) -> tuple[float, float]:
    """Circular-mean vote across ALL regularized downbeats on smooth PLL axis for global pickup offset."""
    if not downbeats or len(downbeats) < 4 or target_bpm <= 0 or beats_per_bar < 2:
        return 0.0, 0.0
    beat_sec = 60.0 / target_bpm
    bar_beats = float(beats_per_bar)
    phases = [pll_warp(db) / beat_sec % bar_beats for db in downbeats if db >= first_note_sec - 0.12]
    if len(phases) < 4:
        return 0.0, 0.0
    angles = np.asarray([2.0 * math.pi * (p / bar_beats) for p in phases], dtype=float)
    mean_vec = np.mean(np.exp(1j * angles))
    conc = float(np.abs(mean_vec))
    if conc < 0.50:
        return 0.0, conc
    ang = float(np.angle(mean_vec))
    if ang < 0.0:
        ang += 2.0 * math.pi
    phi_snap = round(((ang / (2.0 * math.pi)) * bar_beats) * 2.0) / 2.0
    if phi_snap <= 0.25 or phi_snap >= bar_beats - 0.25:
        return 0.0, conc
    return (bar_beats - phi_snap) * beat_sec, conc
