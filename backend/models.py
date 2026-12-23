"""Canonical GM 14-drum palette and hit schema helpers for Drum Studio."""

from __future__ import annotations

import uuid
from typing import Any

# Full 14-instrument GM drum palette (matches samples/*.wav and MuseScore drumset)
DRUM_PALETTE: list[dict[str, Any]] = [
    {"pitch": 36, "code": "K",  "label": "Kick",       "lane": "kick",  "band": 0, "color": "#a78bfa", "shape": "circle",   "key": "z", "can_ghost": False},
    {"pitch": 38, "code": "S",  "label": "Snare",      "lane": "snare", "band": 1, "color": "#60a5fa", "shape": "square",   "key": "x", "can_ghost": True},
    {"pitch": 37, "code": "Rm", "label": "Rim / Side", "lane": "snare", "band": 1, "color": "#93c5fd", "shape": "diamond",  "key": "q", "can_ghost": True},
    {"pitch": 48, "code": "T1", "label": "High Tom",   "lane": "toms",  "band": 1, "color": "#34d399", "shape": "diamond",  "key": "a", "can_ghost": True},
    {"pitch": 47, "code": "T2", "label": "Mid Tom",    "lane": "toms",  "band": 1, "color": "#10b981", "shape": "diamond",  "key": "s", "can_ghost": True},
    {"pitch": 43, "code": "FT", "label": "Floor Tom",  "lane": "toms",  "band": 1, "color": "#059669", "shape": "diamond",  "key": "d", "can_ghost": True},
    {"pitch": 42, "code": "H",  "label": "HH Closed",  "lane": "hh",    "band": 2, "color": "#fbbf24", "shape": "x",        "key": "c", "can_ghost": True},
    {"pitch": 44, "code": "Hp", "label": "HH Pedal",   "lane": "hh",    "band": 2, "color": "#d97706", "shape": "x",        "key": "w", "can_ghost": True},
    {"pitch": 46, "code": "Ho", "label": "HH Open",    "lane": "hh",    "band": 2, "color": "#fde047", "shape": "ox",       "key": "e", "can_ghost": False},
    {"pitch": 51, "code": "R",  "label": "Ride",       "lane": "ride",  "band": 2, "color": "#2dd4bf", "shape": "triangle", "key": "b", "can_ghost": True},
    {"pitch": 53, "code": "Rb", "label": "Ride Bell",  "lane": "ride",  "band": 2, "color": "#5eead4", "shape": "diamond",  "key": "r", "can_ghost": False},
    {"pitch": 49, "code": "C1", "label": "Crash 1",    "lane": "crash", "band": 2, "color": "#f472b6", "shape": "star",     "key": "v", "can_ghost": False},
    {"pitch": 57, "code": "C2", "label": "Crash 2",    "lane": "crash", "band": 2, "color": "#e879f9", "shape": "star",     "key": "t", "can_ghost": False},
    {"pitch": 55, "code": "Sp", "label": "Splash",     "lane": "crash", "band": 2, "color": "#fb7185", "shape": "star",     "key": "f", "can_ghost": False},
]

PITCH_INFO: dict[int, dict[str, Any]] = {d["pitch"]: d for d in DRUM_PALETTE}

# Extra GM aliases -> canonical pitch
PITCH_ALIASES: dict[int, int] = {
    35: 36, 40: 38, 41: 43, 45: 47, 50: 48, 59: 51, 52: 49, 75: 37,
}

P_LABEL: dict[int, str] = {
    35: "Kick", 36: "Kick", 37: "Rim", 38: "Snare", 40: "Snare",
    41: "Floor Tom", 43: "Floor Tom", 45: "Tom", 47: "Mid Tom", 48: "High Tom", 50: "High Tom",
    42: "HH Closed", 44: "HH Pedal", 46: "HH Open",
    49: "Crash 1", 55: "Splash", 57: "Crash 2",
    51: "Ride", 53: "Ride Bell", 59: "Ride", 75: "Clave",
}

STEM_ORDER: list[tuple[str, str, str]] = [
    # (id, label, group)
    ("drums",    "Perkusja (mix)", "main"),
    ("kick",     "Stopa (Kick)",   "drumsep"),
    ("snare",    "Werbel (Snare)", "drumsep"),
    ("toms",     "Tomy (Toms)",    "drumsep"),
    ("hh",       "Hi-Hat",         "drumsep"),
    ("ride",     "Ride",           "drumsep"),
    ("crash",    "Crash",          "drumsep"),
    ("original", "Oryginał (mix)", "main"),
]

DEFAULT_THRESHOLDS: dict[str, Any] = {
    "enabled": False,
    "ghost_vel": 68,
    "ghost_db": 5.5,
    "accent_vel": 98,
    "accent_db": 3.8,
}

DEFAULT_UI: dict[str, Any] = {
    "collapsed_groups": [],
    "collapsed_tracks": [],
    "overlay_mode": "per_stem",  # per_stem | master | all_every
}


def canonical_pitch(pitch: int) -> int:
    p = int(pitch)
    return PITCH_ALIASES.get(p, p)


def pitch_to_lane(pitch: int) -> str:
    p = int(pitch)
    if p in (35, 36):
        return "kick"
    if p in (37, 38, 40, 75):
        return "snare"
    if p in (41, 43, 45, 47, 48, 50):
        return "toms"
    if p in (42, 44, 46):
        return "hh"
    if p in (51, 53, 59):
        return "ride"
    if p in (49, 52, 55, 57):
        return "crash"
    return "drums"


def make_hit_id(prefix: str = "h") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def normalize_hit(raw: dict[str, Any], idx: int = 0) -> dict[str, Any]:
    pitch = int(raw.get("pitch", 38))
    src = str(raw.get("source") or "ai")
    locked = bool(raw.get("locked", src == "user"))
    manual_raw = raw.get("manual") or {}
    manual = {
        "time": bool(manual_raw.get("time", src == "user")),
        "pitch": bool(manual_raw.get("pitch", src == "user")),
        "vel": bool(manual_raw.get("vel", src == "user")),
        "flags": bool(manual_raw.get("flags", src == "user")),
    }
    return {
        "id": str(raw.get("id") or f"h_{idx:06d}"),
        "time": round(max(0.0, float(raw.get("time", 0.0))), 4),
        "pitch": pitch,
        "vel": int(max(1, min(127, int(round(float(raw.get("vel", 80))))))),
        "ghost": bool(raw.get("ghost", False)),
        "accent": bool(raw.get("accent", False)),
        "source": src,
        "locked": locked,
        "manual": manual,
        "act": round(float(raw.get("act", 1.0)), 3),
        "db": round(float(raw["db"]), 2) if raw.get("db") is not None else None,
        "stem_db": round(float(raw["stem_db"]), 2) if raw.get("stem_db") is not None else None,
    }


def make_linear_time_map(
    duration: float,
    bpm: float,
    time_sig: str = "4/4",
    offset_sec: float = 0.0,
    first_hit_sec: float | None = None,
) -> list[list[float]]:
    """Build a clean linear audio_sec -> score_sec map anchored to offset_sec.

    Avoids inserting a phantom empty Bar 1 when offset_sec is just a small leading silence:
    only adds a pickup measure if an actual hit precedes offset_sec.
    """
    num, den = 4, 4
    if "/" in time_sig:
        try:
            num, den = int(time_sig.split("/")[0]), int(time_sig.split("/")[1])
        except Exception:
            num, den = 4, 4
    beat_sec = 60.0 / max(40.0, float(bpm))
    bar_sec = num * (4.0 / max(1, den)) * beat_sec
    off = float(offset_sec)

    has_pickup = first_hit_sec is not None and off > 0.15 * beat_sec and first_hit_sec < off - 0.15 * beat_sec
    if abs(off) <= 0.02:
        shift = 0.0
    elif has_pickup:
        rem = off % bar_sec
        shift = (bar_sec - rem) if rem > 0.05 else 0.0
    else:
        # Map downbeat at `off` directly to score_sec = 0.0 (Bar 1 beat 1 — NO phantom rest bar!)
        shift = -off

    end_t = max(float(duration) + 2.0, bar_sec * 4.0)
    pts = []
    for k in range(21):
        t = end_t * (k / 20.0)
        pts.append([round(t, 4), round(max(0.0, t + shift), 4)])
    return pts
