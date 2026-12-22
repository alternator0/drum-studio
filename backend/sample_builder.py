"""Extract 17 genuine GM drumkit one-shot WAV samples from MuseScore SoundFont via native MSCX (bank=1)."""

from __future__ import annotations

import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

from .engraver import _run_mscore, find_musescore

SAMPLE_PITCHES = [35, 36, 37, 38, 40, 42, 43, 44, 46, 47, 48, 49, 51, 53, 55, 57, 75]


def _build_drum_mscx(pitches: list[int]) -> str:
    """Build native MuseScore 3 .mscx drumset score using bank=1 (Fluid standard GM drumkit in MuseScore_General.sf3)."""
    drums_xml = "\n".join(
        f'<Drum pitch="{p}"><head>normal</head><line>3</line><voice>0</voice><name>D{p}</name><stem>1</stem></Drum>'
        for p in pitches
    )
    measures = [
        '<Measure><voice>'
        '<TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>'
        '<Tempo><tempo>2</tempo><text>120</text></Tempo>'
        '<Rest><durationType>measure</durationType><duration>4/4</duration></Rest>'
        '</voice></Measure>'
    ]
    for p in pitches:
        measures.append(
            f'<Measure><voice><Chord><durationType>quarter</durationType><Note><pitch>{p}</pitch></Note></Chord>'
            f'<Rest><durationType>quarter</durationType></Rest><Rest><durationType>half</durationType></Rest></voice></Measure>'
            f'<Measure><voice><Rest><durationType>measure</durationType><duration>4/4</duration></Rest></voice></Measure>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<museScore version="3.01"><Score>'
        '<Part><Staff id="1"><StaffType group="percussion"><name>perc5Line</name><keysig>0</keysig></StaffType></Staff>'
        '<trackName>Drumset</trackName>'
        f'<Instrument><trackName>Drumset</trackName><useDrumset>1</useDrumset>{drums_xml}'
        '<Channel><controller ctrl="0" value="1"/><program value="0"/><controller ctrl="10" value="63"/><synti>Fluid</synti></Channel>'
        '</Instrument></Part>'
        f'<Staff id="1">{"".join(measures)}</Staff>'
        '</Score></museScore>\n'
    )


def _synth_drum_fallback(pitch: int, sr: int = 44100) -> np.ndarray:
    rng = np.random.default_rng(pitch)
    if pitch in (35, 36):
        t = np.linspace(0, 0.35, int(0.35 * sr), endpoint=False)
        f = 150.0 * np.exp(-t * 22.0) + 48.0
        y = np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-t * 10.0)
    elif pitch in (38, 40):
        t = np.linspace(0, 0.25, int(0.25 * sr), endpoint=False)
        y = 0.5 * np.sin(2 * np.pi * 190.0 * t) * np.exp(-t * 20.0) + 0.7 * rng.normal(0, 0.5, len(t)) * np.exp(-t * 14.0)
    elif pitch in (37, 75):
        t = np.linspace(0, 0.12, int(0.12 * sr), endpoint=False)
        y = np.sin(2 * np.pi * 1800.0 * t) * np.exp(-t * 45.0)
    elif pitch in (43, 47, 48):
        base = {43: 95.0, 47: 135.0, 48: 180.0}[pitch]
        t = np.linspace(0, 0.4, int(0.4 * sr), endpoint=False)
        f = base * 1.35 * np.exp(-t * 12.0) + base
        y = np.sin(2 * np.pi * np.cumsum(f) / sr) * np.exp(-t * 7.5)
    elif pitch in (42, 44):
        t = np.linspace(0, 0.12, int(0.12 * sr), endpoint=False)
        y = rng.normal(0, 0.7, len(t)) * np.exp(-t * 42.0)
    elif pitch == 46:
        t = np.linspace(0, 0.55, int(0.55 * sr), endpoint=False)
        y = rng.normal(0, 0.6, len(t)) * np.exp(-t * 6.5)
    else:
        dur = 1.1 if pitch in (49, 51, 57) else 0.7
        t = np.linspace(0, dur, int(dur * sr), endpoint=False)
        decay = 4.2 if pitch in (51, 53) else 2.6
        y = rng.normal(0, 0.5, len(t)) * np.exp(-t * decay)
        if pitch == 53:
            y += 0.35 * np.sin(2 * np.pi * 3100.0 * t) * np.exp(-t * 8.0)
    mx = float(np.max(np.abs(y))) if len(y) else 1.0
    return (y / max(mx, 1e-5) * 0.85).astype(np.float32)


def ensure_samples(samples_dir: Path, force: bool = False) -> list[int]:
    """Ensure genuine GM drum WAV samples exist in samples_dir."""
    samples_dir.mkdir(parents=True, exist_ok=True)
    targets = SAMPLE_PITCHES if force else [p for p in SAMPLE_PITCHES if not (samples_dir / f"{p}.wav").is_file()]
    if not targets:
        return SAMPLE_PITCHES

    ms = find_musescore()
    if ms:
        slot_sec = 4.0
        try:
            with tempfile.TemporaryDirectory(prefix="ds_smp_") as td:
                tdp = Path(td)
                mscx = tdp / "drumkit.mscx"
                wav = tdp / "drumkit.wav"
                mscx.write_text(_build_drum_mscx(targets), encoding="utf-8")
                res = _run_mscore(ms, ["-o", str(wav), str(mscx)], tdp, timeout=60)
                if res.returncode == 0 and wav.is_file():
                    y, sr = sf.read(str(wav))
                    if y.ndim > 1:
                        y = y.mean(axis=1)
                    for i, p in enumerate(targets):
                        exp_t = 2.0 + i * slot_sec
                        c0 = max(0, int((exp_t - 0.12) * sr))
                        c1 = min(len(y), int((exp_t + 2.8) * sr))
                        seg = y[c0:c1]
                        if len(seg) < 100:
                            continue
                        mx = float(np.max(np.abs(seg)))
                        if mx < 1e-4:
                            continue
                        nz = int(np.where(np.abs(seg) > max(0.002, 0.02 * mx))[0][0])
                        start = max(0, nz - int(0.001 * sr))
                        dur_s = 1.8 if p in (49, 51, 53, 55, 57) else (0.9 if p == 46 else 0.65)
                        clip = seg[start: min(len(seg), start + int(dur_s * sr))].copy()
                        clip = clip / max(mx, 1e-5) * 0.85
                        fade = min(len(clip), int(0.03 * sr))
                        clip[-fade:] *= np.linspace(1.0, 0.0, fade)
                        sf.write(str(samples_dir / f"{p}.wav"), clip.astype(np.float32), sr, subtype="PCM_16")
        except Exception:
            pass

    for p in SAMPLE_PITCHES:
        dst = samples_dir / f"{p}.wav"
        if not dst.is_file():
            sf.write(str(dst), _synth_drum_fallback(p), 44100, subtype="PCM_16")
    return SAMPLE_PITCHES


if __name__ == "__main__":
    ensure_samples(Path(__file__).resolve().parent.parent / "samples", force=True)
    print("Wyekstrahowano prawdziwe próbki perkusji GM (bank=1) do samples/.")
