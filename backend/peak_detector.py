"""1 ms waveform peak envelopes & Smart Peak-to-MIDI transient detector."""

from __future__ import annotations

import base64
import math
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from .models import make_hit_id


def compute_peaks_payload(stems_audio: dict[str, np.ndarray], sr: int, hop_ms: float = 1.0) -> dict[str, Any]:
    hop = max(1, int(round(sr * hop_ms / 1000.0)))
    tracks: dict[str, Any] = {}
    for key, y in stems_audio.items():
        n_bins = int(math.ceil(len(y) / hop))
        padded = np.zeros(n_bins * hop, dtype=np.float32)
        padded[: len(y)] = np.abs(y)
        env = padded.reshape(n_bins, hop).max(axis=1)
        mx = float(env.max()) if n_bins > 0 else 0.0
        scale = max(mx, 1e-5)
        q = np.clip(np.round((env / scale) * 255.0), 0, 255).astype(np.uint8)
        tracks[key] = {
            "peak": round(mx, 5),
            "bins": n_bins,
            "b64": base64.b64encode(q.tobytes()).decode("ascii"),
        }
    return {
        "sr": sr,
        "hop_ms": hop_ms,
        "bins_per_sec": 1000.0 / hop_ms,
        "tracks": tracks,
    }


def _snap_time_to_grid(
    t: float,
    snap: str,
    bpm: float,
    offset_sec: float = 0.0,
) -> float:
    if not snap or snap.upper() == "OFF":
        return t
    beat_sec = 60.0 / max(40.0, bpm)
    divs = {
        "1/4": 1.0,
        "1/8": 2.0,
        "1/16": 4.0,
        "1/32": 8.0,
        "1/8T": 3.0,
        "1/16T": 6.0,
    }
    sub = divs.get(snap, 0.0)
    if sub <= 0:
        return t
    step = beat_sec / sub
    return max(0.0, offset_sec + round((t - offset_sec) / step) * step)


def detect_peaks_in_range(
    wav_path: Path,
    pitch: int,
    t_start: float,
    t_end: float,
    threshold_db: float = -24.0,
    min_gap_ms: float = 65.0,
    snap: str = "1/16",
    bpm: float = 120.0,
    offset_sec: float = 0.0,
) -> list[dict[str, Any]]:
    """Detect sharp drum transients in a clean stem WAV over [t_start, t_end]."""
    y, sr = sf.read(str(wav_path), dtype="float32")
    if y.ndim > 1:
        y = y.mean(axis=1)

    s0 = max(0, int(round(t_start * sr)))
    s1 = min(len(y), int(round(t_end * sr)))
    if s1 - s0 < int(0.05 * sr):
        return []
    seg = y[s0:s1]

    # Short 2 ms RMS envelope + positive onset flux
    hop = max(1, int(round(0.002 * sr)))
    n_fr = len(seg) // hop
    if n_fr < 4:
        return []
    frames = seg[: n_fr * hop].reshape(n_fr, hop)
    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    peak_env = np.max(np.abs(frames), axis=1)
    env_db = 20.0 * np.log10(np.maximum(peak_env, 1e-7))

    # Global stem ref (for sensible velocity mapping)
    all_max = float(np.max(np.abs(y))) if len(y) else 1.0
    ref_db = 20.0 * math.log10(max(all_max * 0.72, 1e-5))

    # Onset rise check (prevents sustained cymbal tails from re-triggering)
    diff = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
    min_gap_fr = max(1, int(round((min_gap_ms / 1000.0) / (hop / sr))))
    diff_floor = float(np.percentile(diff, 75)) * 0.9 if len(diff) else 0.0

    hits: list[dict[str, Any]] = []
    last_fr = -min_gap_fr
    for i in range(1, n_fr - 1):
        if i - last_fr < min_gap_fr:
            continue
        if env_db[i] < threshold_db:
            continue
        # Local maximum of peak envelope with clear attack rise
        if peak_env[i] >= peak_env[i - 1] and peak_env[i] >= peak_env[i + 1]:
            local_rise = float(np.max(diff[max(0, i - 3): i + 2]))
            if local_rise >= max(diff_floor, 0.004):
                raw_t = t_start + (i * hop) / sr
                q_t = _snap_time_to_grid(raw_t, snap=snap, bpm=bpm, offset_sec=offset_sec)
                rel = float(env_db[i]) - ref_db
                vel = int(max(24, min(127, round(104.0 + rel * 3.6))))
                hits.append({
                    "id": make_hit_id("p"),
                    "time": round(q_t, 4),
                    "pitch": int(pitch),
                    "vel": vel,
                    "ghost": vel <= 56 and int(pitch) in (38, 42, 47, 48, 43),
                    "accent": vel >= 106,
                    "source": "peak",
                    "locked": False,
                    "manual": {"time": False, "pitch": False, "vel": False, "flags": False},
                    "act": 1.0,
                    "db": round(float(env_db[i]), 2),
                    "stem_db": round(float(env_db[i]), 2),
                })
                last_fr = i

    # Deduplicate same snapped time + pitch keeping highest velocity
    dedup: dict[tuple[float, int], dict[str, Any]] = {}
    for h in hits:
        k = (round(h["time"], 3), h["pitch"])
        if k not in dedup or h["vel"] > dedup[k]["vel"]:
            dedup[k] = h
    return sorted(dedup.values(), key=lambda x: (x["time"], x["pitch"]))
