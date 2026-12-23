"""Standalone Drum Studio pipeline: media ingest, BS-RoFormer, MDX23C-DrumSep, ADTOF, OaF-ONNX, project.json builder & legacy migration."""

from __future__ import annotations

import json
import math
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Callable, Optional

import librosa
import numpy as np
import pretty_midi
import soundfile as sf
import torch
from scipy.signal import butter, sosfiltfilt

from .engraver import invert_time_map, render_drum_score, write_midi_quantized, write_midi_raw
from .models import (
    DEFAULT_THRESHOLDS,
    DEFAULT_UI,
    STEM_ORDER,
    make_linear_time_map,
    normalize_hit,
    pitch_to_lane,
)
from .peak_detector import compute_peaks_payload
from .rhythm import analyze_audio_rhythm, build_pll_warp, estimate_bpm, estimate_global_downbeat_offset, free_gpu_memory

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
ROFORMER_MODEL = "BS-Roformer-SW.ckpt"
DRUMSEP_MODEL = "MDX23C-DrumSep-aufr33-jarredou.ckpt"

CACHE_ROOT = Path.home() / ".cache" / "drum-studio" / "models"
LEGACY_DRUMSEP_DIR = Path("/tmp/drum_dyn_test/models/drumsep")
LEGACY_OAF_PATH = Path("/tmp/drum_dyn_test/models/oaf_drums_onnx/oaf_drums.onnx")

OAF_PITCHES = [36, 38, 48, 42, 51, 53, 49, 75]
DRUM_BANDS = {
    35: ("band", 35.0, 140.0),
    36: ("band", 35.0, 140.0),
    38: ("band", 220.0, 4500.0),
    47: ("band", 110.0, 380.0),
    42: ("high", 6000.0, None),
    49: ("band", 3500.0, 11000.0),
}

ProgressFn = Callable[[str, float, str], None]


def _noop_progress(_step: str, _pct: float, _msg: str) -> None:
    pass


def _resolve_drumsep_dir(override: Optional[Path] = None) -> Path:
    if override and override.exists():
        return override
    if LEGACY_DRUMSEP_DIR.exists() and (LEGACY_DRUMSEP_DIR / DRUMSEP_MODEL).is_file():
        return LEGACY_DRUMSEP_DIR
    d = CACHE_ROOT / "drumsep"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _ensure_oaf_onnx(override: Optional[Path] = None) -> Optional[Path]:
    if override and override.is_file():
        return override
    if LEGACY_OAF_PATH.is_file():
        return LEGACY_OAF_PATH
    dst_dir = CACHE_ROOT / "oaf_drums_onnx"
    dst = dst_dir / "oaf_drums.onnx"
    if dst.is_file():
        return dst
    try:
        from huggingface_hub import hf_hub_download

        dst_dir.mkdir(parents=True, exist_ok=True)
        path = hf_hub_download(
            repo_id="thebluescreen/oaf-drums-onnx",
            filename="oaf_drums.onnx",
            local_dir=str(dst_dir),
        )
        return Path(path)
    except Exception:
        return None


def download_url_with_ytdlp(url: str, out_dir: Path, progress: ProgressFn = _noop_progress) -> tuple[Path, str]:
    """Download video/audio cover URL using yt-dlp (YouTube, Instagram Reels, TikTok, etc.)."""
    import sys

    out_dir.mkdir(parents=True, exist_ok=True)
    progress("download", 0.03, "Pobieram nagranie z linku (yt-dlp)...")

    # Prefer python -m yt_dlp (cross-platform), fallback to binary in PATH
    ytdlp_bin = shutil.which("yt-dlp")
    base_cmd = [sys.executable, "-m", "yt_dlp"]
    try:
        subprocess.run([sys.executable, "-m", "yt_dlp", "--version"], check=True, capture_output=True, timeout=10)
    except Exception:
        if not ytdlp_bin:
            raise RuntimeError("Nie znaleziono yt-dlp. Zainstaluj: uv add yt-dlp")
        base_cmd = [ytdlp_bin]

    out_tmpl = str(out_dir / "downloaded.%(ext)s")
    cmd = [
        *base_cmd,
        "--no-playlist",
        "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/ba/b",
        "--merge-output-format", "mp4",
        "-o", out_tmpl,
        "--print", "after_move:filepath",
        "--print", "title",
        url.strip(),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=240)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or "").strip().splitlines()
        raise RuntimeError(f"yt-dlp błąd: {err[-1] if err else res.returncode}")

    lines = [ln.strip() for ln in (res.stdout or "").splitlines() if ln.strip()]
    media_path = None
    vid_title = "Drum Cover"
    for ln in reversed(lines):
        p = Path(ln)
        if p.exists() and p.is_file():
            media_path = p
            break
    if len(lines) >= 2 and media_path is not None and lines[0] != str(media_path):
        vid_title = lines[0]
    if media_path is None:
        cands = sorted(out_dir.glob("downloaded.*"))
        if not cands:
            raise RuntimeError("yt-dlp nie zapisał pliku.")
        media_path = cands[0]
    return media_path, vid_title


def _probe_video_info(video_path: Path) -> tuple[str, int, int, int]:
    try:
        res = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=codec_name,width,height,has_b_frames",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            capture_output=True, text=True, timeout=15,
        )
        lines = [x.strip() for x in (res.stdout or "").splitlines() if x.strip()]
        codec = lines[0].lower() if len(lines) >= 1 else ""
        w = int(lines[1]) if len(lines) >= 2 and lines[1].isdigit() else 0
        h = int(lines[2]) if len(lines) >= 3 and lines[2].isdigit() else 0
        bframes = int(lines[3]) if len(lines) >= 4 and lines[3].isdigit() else 1
        return codec, w, h, bframes
    except Exception:
        return "", 0, 0, 1


def prepare_media(input_path: Path, out_dir: Path, sr: int = 44100) -> tuple[Path, Path, Optional[str], float]:
    """Ingest video or audio -> (orig_mono_wav, tmp_stereo_wav, video_rel_name, duration_sec)."""
    stems_dir = out_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    orig_wav = stems_dir / "original.wav"
    tmp_stereo = stems_dir / "_input_stereo.wav"
    video_rel: Optional[str] = None

    if input_path.suffix.lower() in VIDEO_EXTS:
        codec, vw, vh, bframes = _probe_video_info(input_path)
        ext = input_path.suffix.lower()
        # Transcode anything heavy (VP9/AV1, >720p, B-frames) into ultra-fast-scrubbing H.264 with zero B-frames & short GOP!
        already_fast = (codec == "h264" and ext == ".mp4" and bframes == 0 and max(vw, vh) <= 1280)
        if already_fast:
            dst = out_dir / "video.mp4"
            shutil.copy2(input_path, dst)
            video_rel = dst.name
        else:
            dst = out_dir / "video.mp4"
            vf = "scale='if(gte(iw,ih),min(960,iw),-2)':'if(gte(iw,ih),-2,min(960,ih))'"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-i", str(input_path),
                    "-vf", vf,
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
                    "-tune", "fastdecode", "-bf", "0",
                    "-pix_fmt", "yuv420p", "-g", "10", "-keyint_min", "5", "-sc_threshold", "0",
                    "-movflags", "+faststart", "-c:a", "aac", "-b:a", "128k",
                    str(dst),
                ],
                check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            video_rel = dst.name
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(input_path), "-vn", "-ar", str(sr), "-ac", "2", "-c:a", "pcm_s16le", str(tmp_stereo)],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        y_st, _ = sf.read(str(tmp_stereo), dtype="float32")
        y_mono = y_st.mean(axis=1) if y_st.ndim > 1 else y_st
        sf.write(str(orig_wav), y_mono, sr, subtype="PCM_16")
        return orig_wav, tmp_stereo, video_rel, float(len(y_mono) / sr)

    y, _ = librosa.load(str(input_path), sr=sr, mono=False)
    if y.ndim == 1:
        y_st, y_mono = np.stack([y, y], axis=0), y
    else:
        y_st, y_mono = y, y.mean(axis=0)
    sf.write(str(tmp_stereo), y_st.T.astype(np.float32), sr, subtype="PCM_16")
    sf.write(str(orig_wav), y_mono.astype(np.float32), sr, subtype="PCM_16")
    return orig_wav, tmp_stereo, None, float(len(y_mono) / sr)


def _save_mono(src: Path, dst: Path, sr: int = 44100) -> np.ndarray:
    y, _ = librosa.load(str(src), sr=sr, mono=True)
    sf.write(str(dst), y.astype(np.float32), sr, subtype="PCM_16")
    return y


def _run_bs_roformer_drums(wav_path: Path, out_dir: Path) -> Path:
    from audio_separator.separator import Separator

    model_dir = CACHE_ROOT / "roformer"
    # Reuse audio-separator default cache if already downloaded (avoids re-downloading 1.5 GB!)
    sep = Separator(output_dir=str(out_dir), output_format="WAV", log_level=40)
    sep.load_model(model_filename=ROFORMER_MODEL)
    files = sep.separate(str(wav_path))
    del sep
    free_gpu_memory()
    resolved = [Path(f) if Path(f).is_absolute() else (out_dir / f) for f in files]
    for p in resolved:
        if "(drums)" in p.name.lower():
            return p
    return resolved[0]


def _run_drumsep(drums_wav: Path, out_dir: Path, model_dir: Path) -> dict[str, Path]:
    from audio_separator.separator import Separator

    sep = Separator(output_dir=str(out_dir), output_format="WAV", model_file_dir=str(model_dir), log_level=40)
    sep.load_model(model_filename=DRUMSEP_MODEL)
    files = sep.separate(str(drums_wav))
    del sep
    free_gpu_memory()
    resolved = [Path(f) if Path(f).is_absolute() else (out_dir / f) for f in files]
    stems: dict[str, Path] = {}
    for kw in ("kick", "snare", "toms", "hh", "ride", "crash"):
        for p in resolved:
            if f"({kw})" in p.name.lower():
                stems[kw] = p
                break
    return stems


def _filter_band(y: np.ndarray, sr: int, kind: str, low: float, high: Optional[float]) -> np.ndarray:
    nyq = 0.5 * sr
    if kind == "high":
        sos = butter(4, min(0.999, low / nyq), btype="high", output="sos")
    else:
        assert high is not None
        sos = butter(4, [max(1e-4, low / nyq), min(0.999, high / nyq)], btype="band", output="sos")
    return sosfiltfilt(sos, y)


def _run_adtof(wav_path: Path, device: str = "cuda"):
    from adtof_pytorch import transcribe_to_midi
    from adtof_pytorch.post_processing import FRAME_RNN_THRESHOLDS, LABELS_5, PeakPicker

    _orig_load = torch.load

    def _patched(*a, **kw):
        kw["weights_only"] = False
        return _orig_load(*a, **kw)

    torch.load = _patched
    try:
        with tempfile.TemporaryDirectory(prefix="ds_adtof_") as td:
            pred = transcribe_to_midi(wav_path, Path(td) / "t.mid", return_activations=True, device=device)
    finally:
        torch.load = _orig_load
    free_gpu_memory()
    thr = list(FRAME_RNN_THRESHOLDS)
    thr[1] = 0.14
    thr[3] = 0.20
    peaks = PeakPicker(thresholds=thr, fps=100).pick(pred, labels=LABELS_5, label_offset=0)[0]
    return pred, peaks, LABELS_5


def _run_oaf_onnx(wav_path: Path, onnx_path: Path) -> tuple[np.ndarray, np.ndarray]:
    import onnxruntime as ort

    y, _ = librosa.load(str(wav_path), sr=44100, mono=True)
    mx = float(np.max(np.abs(y)))
    if mx > 1e-5:
        y = y / max(1.0, mx)
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    in_name = sess.get_inputs()[0].name
    out_names = [o.name for o in sess.get_outputs()]
    sr = 44100
    if len(y) <= 90 * sr:
        outs = sess.run(out_names, {in_name: y.astype(np.float32)[None, :]})
        return outs[0][0], outs[1][0]
    chunk_s, ov_s = 60.0, 2.0
    step, win = int((chunk_s - ov_s) * sr), int(chunk_s * sr)
    pp, vp = [], []
    pos = 0
    while pos < len(y):
        outs = sess.run(out_names, {in_name: y[pos: min(len(y), pos + win)].astype(np.float32)[None, :]})
        p, v = outs[0][0], outs[1][0]
        t0 = 0 if pos == 0 else int(round((ov_s / 2.0) * 100))
        t1 = len(p) if (pos + win >= len(y)) else len(p) - int(round((ov_s / 2.0) * 100))
        pp.append(p[t0:t1])
        vp.append(v[t0:t1])
        pos += step
    return np.concatenate(pp, axis=0), np.concatenate(vp, axis=0)


def _mark_flags(recs: list[dict], use_db: bool = False) -> None:
    by_cls: dict[int, list[dict]] = {}
    for r in recs:
        key = 36 if r["pitch"] in (35, 36) else (42 if r["pitch"] in (42, 46) else r["pitch"])
        by_cls.setdefault(key, []).append(r)
    for cp, grp in by_cls.items():
        grp.sort(key=lambda x: x["time"])
        vals = np.asarray([r["db"] if use_db else float(r["vel"]) for r in grp], dtype=float)
        dr = float(np.percentile(vals, 90) - np.percentile(vals, 10)) if len(vals) >= 6 else 0.0
        ref = float(np.percentile(vals, 85)) if len(vals) else 0.0
        for i, r in enumerate(grp):
            loc = vals[max(0, i - 5): min(len(vals), i + 6)]
            p75 = float(np.percentile(loc, 75))
            med = float(np.median(loc))
            v = vals[i]
            if use_db:
                g = cp in (38, 42, 47, 48) and dr >= 5.5 and (
                    (cp == 38 and (v <= p75 - 5.5 or (r.get("act", 1.0) < 0.24 and v <= p75 - 4.0)))
                    or (cp in (42, 47, 48) and v <= p75 - 7.0)
                )
                a = not g and dr >= 5.0 and v >= med + 3.8 and (v - ref) >= -1.0
            else:
                g = cp in (38, 42, 47, 48) and dr >= 18.0 and v <= 64.0 and v <= p75 - 16.0
                a = not g and dr >= 16.0 and v >= med + 14.0 and v >= 92.0
            r["ghost"] = bool(g)
            r["accent"] = bool(a)


def _attach_stem_db(recs: list[dict], stem_sigs: dict[str, np.ndarray], sr: int) -> None:
    pre, post = int(0.006 * sr), int(0.032 * sr)
    for r in recs:
        sig = stem_sigs.get(pitch_to_lane(r["pitch"]))
        if sig is None:
            sig = stem_sigs.get("drums")
        if sig is None:
            continue
        c = int(round(r["time"] * sr))
        win = sig[max(0, c - pre): min(len(sig), c + post)]
        rms = float(np.sqrt(np.mean(win ** 2))) if len(win) else 1e-7
        r["stem_db"] = round(20.0 * math.log10(max(rms, 1e-7)), 2)


def _variant_dsp(y_d: np.ndarray, sr: int, pred, peaks, labels) -> list[dict]:
    bands = {p: _filter_band(y_d, sr, *DRUM_BANDS[p]) for p in labels}
    pre, post = int(0.006 * sr), int(0.030 * sr)
    recs = []
    for ci, p in enumerate(labels):
        sig, act_c, times = bands[p], pred[0, :, ci], peaks.get(int(p), [])
        dbs, acts = [], []
        for t in times:
            c = int(round(t * sr))
            win = sig[max(0, c - pre): min(len(sig), c + post)]
            dbs.append(20.0 * math.log10(max(float(np.sqrt(np.mean(win ** 2))) if len(win) else 1e-7, 1e-7)))
            fr = int(round(t * 100))
            acts.append(float(np.max(act_c[max(0, fr - 2): min(len(act_c), fr + 3)])))
        if not dbs:
            continue
        ref = float(np.percentile(dbs, 85))
        for t, db, av in zip(times, dbs, acts):
            rel = db - ref
            if p == 38 and av < 0.24 and rel < -22.0:
                continue
            out_p = 36 if p == 35 else int(p)
            recs.append({"pitch": out_p, "time": float(t), "db": round(db, 2), "vel": int(max(24, min(127, round(102.0 + rel * 3.8)))), "act": round(av, 3)})
    _mark_flags(recs, use_db=True)
    return recs


def _variant_oaf(oaf_probs: np.ndarray, oaf_vels: np.ndarray) -> list[dict]:
    from adtof_pytorch.post_processing import NotePeakPickingProcessor

    recs = []
    T = oaf_probs.shape[0]
    for ci, pitch in enumerate(OAF_PITCHES):
        thr = 0.30 if pitch == 38 else 0.42
        picker = NotePeakPickingProcessor(threshold=thr, pre_avg=0.0, post_avg=0.0, pre_max=0.02, post_max=0.02, combine=0.03, fps=100)
        for t, _ in picker.process(oaf_probs[:, ci]):
            fr = int(round(t * 100))
            vr = float(np.max(oaf_vels[max(0, fr - 1): min(T, fr + 2), ci]))
            recs.append({"pitch": int(pitch), "time": float(t), "vel": int(max(20, min(127, round(np.clip(vr, 0.0, 1.0) * 127.0)))), "act": round(float(oaf_probs[min(fr, T - 1), ci]), 3)})
    _mark_flags(recs, use_db=False)
    return recs


def _variant_adtof_oaf(pred, peaks, labels, oaf_probs: np.ndarray, oaf_vels: np.ndarray) -> list[dict]:
    a2o = {35: 0, 38: 1, 47: 2, 42: 3}
    T = oaf_vels.shape[0]
    recs = []
    for ci, p in enumerate(labels):
        act_c = pred[0, :, ci]
        for t in peaks.get(int(p), []):
            fr = int(round(t * 100))
            av = float(np.max(act_c[max(0, fr - 2): min(len(act_c), fr + 3)]))
            lo, hi = max(0, fr - 3), min(T, fr + 4)
            out_p = 36 if p == 35 else int(p)
            if p == 49:
                pr = float(np.max(oaf_probs[lo:hi, 4])) if hi > lo else 0.0
                pc = float(np.max(oaf_probs[lo:hi, 6])) if hi > lo else 0.0
                if pr > pc + 0.08:
                    out_p, vr = 51, float(np.max(oaf_vels[lo:hi, 4]))
                else:
                    out_p, vr = 49, float(np.max(oaf_vels[lo:hi, 6]))
            else:
                vr = float(np.max(oaf_vels[lo:hi, a2o[int(p)]])) if hi > lo else 0.7
                if p == 38 and av < 0.24 and vr < 0.12:
                    continue
            recs.append({"pitch": out_p, "time": float(t), "vel": int(max(22, min(127, round(np.clip(vr, 0.0, 1.0) * 127.0)))), "act": round(av, 3)})
    _mark_flags(recs, use_db=False)
    return recs


def _variant_drumsep_adtof(stem_sigs: dict[str, np.ndarray], sr: int, pred, peaks, labels) -> list[dict]:
    p2s = {35: "kick", 38: "snare", 47: "toms", 42: "hh"}
    pre, post = int(0.006 * sr), int(0.032 * sr)
    tlo, thi = int(0.045 * sr), int(0.180 * sr)
    recs = []
    for ci, p in enumerate(labels):
        act_c, times = pred[0, :, ci], peaks.get(int(p), [])
        if len(times) == 0:
            continue
        if int(p) == 49:
            yr, yc = stem_sigs.get("ride"), stem_sigs.get("crash")
            rh, ch = [], []
            for t in times:
                c = int(round(t * sr))
                rr = float(np.sqrt(np.mean(yr[max(0, c - pre): min(len(yr), c + post)] ** 2))) if yr is not None else 0.0
                cr = float(np.sqrt(np.mean(yc[max(0, c - pre): min(len(yc), c + post)] ** 2))) if yc is not None else 0.0
                fr = int(round(t * 100))
                av = float(np.max(act_c[max(0, fr - 2): min(len(act_c), fr + 3)]))
                (rh if rr > cr * 1.15 else ch).append((t, 20.0 * math.log10(max(rr if rr > cr * 1.15 else cr, 1e-7)), av))
            for sub_p, sl in [(51, rh), (49, ch)]:
                if not sl:
                    continue
                ref = float(np.percentile([d for _, d, _ in sl], 85))
                for t, db, av in sl:
                    recs.append({"pitch": sub_p, "time": float(t), "db": round(db, 2), "vel": int(max(24, min(127, round(102.0 + (db - ref) * 3.8)))), "act": round(av, 3)})
            continue
        sig = stem_sigs.get(p2s[int(p)])
        if sig is None:
            continue
        dbs, acts, trs = [], [], []
        for t in times:
            c = int(round(t * sr))
            att = sig[max(0, c - pre): min(len(sig), c + post)]
            ra = float(np.sqrt(np.mean(att ** 2))) if len(att) else 1e-7
            dbs.append(20.0 * math.log10(max(ra, 1e-7)))
            fr = int(round(t * 100))
            acts.append(float(np.max(act_c[max(0, fr - 2): min(len(act_c), fr + 3)])))
            if int(p) == 42:
                tail = sig[min(len(sig), c + tlo): min(len(sig), c + thi)]
                rt = float(np.sqrt(np.mean(tail ** 2))) if len(tail) > 50 else 0.0
                trs.append(rt / max(ra, 1e-6))
            else:
                trs.append(0.0)
        ref = float(np.percentile(dbs, 85))
        med_tr = float(np.median(trs)) if (int(p) == 42 and trs) else 0.0
        for t, db, av, tr in zip(times, dbs, acts, trs):
            rel = db - ref
            if p == 38 and av < 0.24 and rel < -22.0:
                continue
            out_p = 46 if (int(p) == 42 and tr >= max(0.42, med_tr * 1.85) and rel > -6.0) else (36 if p == 35 else int(p))
            recs.append({"pitch": out_p, "time": float(t), "db": round(db, 2), "vel": int(max(24, min(127, round(102.0 + rel * 3.8)))), "act": round(av, 3)})
    _mark_flags(recs, use_db=True)
    return recs


def build_project(
    input_path: Path,
    out_dir: Path,
    variants: Optional[list[str]] = None,
    use_sep: bool = True,
    use_drumsep: bool = True,
    title: Optional[str] = None,
    composer: str = "",
    drumsep_dir: Optional[Path] = None,
    oaf_onnx: Optional[Path] = None,
    progress: ProgressFn = _noop_progress,
) -> dict[str, Any]:
    """Create a complete standalone Drum Studio project folder."""
    t_all = time.monotonic()
    input_path = input_path.resolve()
    out_dir = out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    stems_dir = out_dir / "stems"
    drafts_dir = out_dir / "drafts"
    renders_dir = out_dir / "renders"
    drafts_dir.mkdir(parents=True, exist_ok=True)
    renders_dir.mkdir(parents=True, exist_ok=True)

    wanted = variants if variants is not None else [
        "0_empty", "1_DSP", "2_OaF_standalone", "3_ADTOF_plus_OaF", "4_MDX23C_DrumSep_plus_ADTOF"
    ]
    sr = 44100
    device = "cuda" if torch.cuda.is_available() else "cpu"
    disp_title = title or input_path.stem

    progress("media", 0.05, "Przygotowuję audio / wideo...")
    orig_wav, tmp_stereo, video_rel, duration = prepare_media(input_path, out_dir, sr=sr)
    y_orig, _ = librosa.load(str(orig_wav), sr=sr, mono=True)
    stems_audio: dict[str, np.ndarray] = {"original": y_orig}

    # 1. BS-RoFormer-SW
    drums_wav = stems_dir / "drums.wav"
    if use_sep:
        progress("sep", 0.14, "Separacja perkusji z miksu (BS-RoFormer-SW)...")
        with tempfile.TemporaryDirectory(prefix="ds_sep_") as td:
            d_src = _run_bs_roformer_drums(tmp_stereo, Path(td))
            y_d = _save_mono(d_src, drums_wav, sr=sr)
    else:
        progress("sep", 0.25, "Pomijam separację (używam oryginalnego audio)...")
        y_d = y_orig.copy()
        sf.write(str(drums_wav), y_d.astype(np.float32), sr, subtype="PCM_16")
    stems_audio["drums"] = y_d
    if tmp_stereo.exists():
        tmp_stereo.unlink()

    # 2. MDX23C-DrumSep
    stem_sigs: dict[str, np.ndarray] = {"drums": y_d}
    if use_drumsep:
        progress("drumsep", 0.42, "Rozdzielam perkusję na 6 ścieżek (MDX23C-DrumSep)...")
        ds_dir = _resolve_drumsep_dir(drumsep_dir)
        with tempfile.TemporaryDirectory(prefix="ds_ds_") as td:
            ds_map = _run_drumsep(drums_wav, Path(td), ds_dir)
            for kw in ("kick", "snare", "toms", "hh", "ride", "crash"):
                if kw in ds_map:
                    y_k = _save_mono(ds_map[kw], stems_dir / f"{kw}.wav", sr=sr)
                    stems_audio[kw] = y_k
                    stem_sigs[kw] = y_k

    # 3. Peaks
    progress("peaks", 0.65, "Generuję obwiednie fal (1 ms)...")
    peaks = compute_peaks_payload(stems_audio, sr=sr, hop_ms=1.0)
    (out_dir / "peaks.json").write_text(json.dumps(peaks), encoding="utf-8")

    stems_meta = [
        {"id": sid, "label": slbl, "group": sgrp, "file": f"stems/{sid}.wav"}
        for sid, slbl, sgrp in STEM_ORDER
        if sid in stems_audio
    ]

    # 4. Run requested AI draft models
    need_adtof = any(v in ("1_DSP", "3_ADTOF_plus_OaF", "4_MDX23C_DrumSep_plus_ADTOF") for v in wanted)
    need_oaf = any(v in ("2_OaF_standalone", "3_ADTOF_plus_OaF") for v in wanted)

    pred = pks = labels = None
    bt_info: dict[str, Any] = {"time_sig": "4/4", "bpm": None, "downbeats": [], "beats_per_bar": 4}
    if need_adtof:
        progress("ai", 0.72, "Analiza perkusji (ADTOF Frame_RNN)...")
        pred, pks, labels = _run_adtof(drums_wav, device=device)
        dummy_n = [pretty_midi.Note(80, int(p), t, t + 0.1) for p, ts in pks.items() for t in ts]
        progress("rhythm", 0.80, "Wykrywam tempo i metrum (beat-this)...")
        bt_info = analyze_audio_rhythm(drums_wav, dummy_n, device=device)
    else:
        progress("rhythm", 0.78, "Wykrywam tempo i metrum...")
        bt_info["bpm"] = estimate_bpm(drums_wav)

    oaf_probs = oaf_vels = None
    if need_oaf:
        op = _ensure_oaf_onnx(oaf_onnx)
        if op:
            progress("oaf", 0.84, "Analiza OaF-Drums (ONNX)...")
            oaf_probs, oaf_vels = _run_oaf_onnx(drums_wav, op)

    draft_labels = {
        "0_empty": "0. Puste MIDI",
        "1_DSP": "1. ADTOF + DSP",
        "2_OaF_standalone": "2. OaF-Drums",
        "3_ADTOF_plus_OaF": "3. ADTOF + OaF",
        "4_MDX23C_DrumSep_plus_ADTOF": "4. DrumSep + ADTOF",
    }

    draft_list: list[dict[str, Any]] = []
    primary_hits: list[dict[str, Any]] = []
    primary_id = "0_empty"
    grid_bpm = float(bt_info.get("bpm") or estimate_bpm(drums_wav))
    grid_ts = str(bt_info.get("time_sig") or "4/4")
    bpb = int(bt_info.get("beats_per_bar") or 4)
    grid_offset = 0.0
    grid_time_map = make_linear_time_map(duration, grid_bpm, grid_ts, 0.0)

    # Always compute clean shared PLL time map from best available ADTOF draft
    if pks:
        adtof_notes = [pretty_midi.Note(80, int(p), t, t + 0.1) for p, ts in pks.items() for t in ts]
        if adtof_notes:
            pll_warp, pll_bpm = build_pll_warp(adtof_notes, grid_bpm)
            first_t = min(n.start for n in adtof_notes)
            voted_pad, _ = estimate_global_downbeat_offset(pll_warp, bt_info.get("downbeats") or [], first_t, pll_bpm, beats_per_bar=bpb)
            grid_bpm = float(pll_bpm)
            t_grid = np.linspace(0.0, max(duration + 1.0, max(n.end for n in adtof_notes) + 1.0), 220)
            s_grid = [max(0.0, float(pll_warp(float(t)) + voted_pad)) for t in t_grid]
            for i in range(1, len(s_grid)):
                if s_grid[i] < s_grid[i - 1]:
                    s_grid[i] = s_grid[i - 1]
            grid_time_map = [[round(float(t), 4), round(float(s), 4)] for t, s in zip(t_grid, s_grid)]
            # First bar 2 beat 1 (or bar 1 beat 1) in audio time
            beat_s = 60.0 / grid_bpm
            bar_s = bpb * beat_s
            grid_offset = round(invert_time_map(grid_time_map, bar_s if voted_pad > 0.05 else 0.0), 4)

    for vid in wanted:
        recs: Optional[list[dict]] = None
        if vid == "0_empty":
            recs = []
        elif vid == "1_DSP" and pred is not None:
            recs = _variant_dsp(y_d, sr, pred, pks, labels)
        elif vid == "2_OaF_standalone" and oaf_probs is not None and oaf_vels is not None:
            recs = _variant_oaf(oaf_probs, oaf_vels)
        elif vid == "3_ADTOF_plus_OaF" and pred is not None and oaf_probs is not None and oaf_vels is not None:
            recs = _variant_adtof_oaf(pred, pks, labels, oaf_probs, oaf_vels)
        elif vid == "4_MDX23C_DrumSep_plus_ADTOF" and pred is not None and "snare" in stem_sigs:
            recs = _variant_drumsep_adtof(stem_sigs, sr, pred, pks, labels)
        if recs is None:
            continue

        _attach_stem_db(recs, stem_sigs, sr)
        norm_hits = [normalize_hit({**r, "source": "ai", "locked": False}, i) for i, r in enumerate(sorted(recs, key=lambda x: (x["time"], x["pitch"])))]
        draft_obj = {
            "id": vid,
            "label": draft_labels.get(vid, vid),
            "hits": norm_hits,
        }
        (drafts_dir / f"{vid}.json").write_text(json.dumps(draft_obj, ensure_ascii=False), encoding="utf-8")
        draft_list.append({"id": vid, "label": draft_obj["label"], "count": len(norm_hits)})
        if vid != "0_empty" or primary_id == "0_empty":
            primary_id = vid
            primary_hits = norm_hits

    grid = {
        "bpm": round(grid_bpm, 2),
        "time_sig": grid_ts,
        "offset_sec": round(grid_offset, 4),
        "time_map": grid_time_map,
        "snap": "1/16",
    }

    progress("score", 0.90, "Renderuję podgląd nut (MuseScore SVG)...")
    render_info = render_drum_score(
        hits=primary_hits,
        grid=grid,
        out_dir=renders_dir,
        title="",
        composer="",
        write_pdf=True,
        duration=duration,
    )
    write_midi_raw(primary_hits, renders_dir / "raw.mid", bpm=grid["bpm"], name="")
    write_midi_quantized(primary_hits, grid, renders_dir / "quantized.mid", name="")

    project = {
        "version": 2,
        "title": disp_title,
        "composer": composer,
        "source_file": input_path.name,
        "duration": round(duration, 4),
        "sr": sr,
        "video": video_rel,
        "peaks_file": "peaks.json",
        "stems": stems_meta,
        "drafts": draft_list,
        "active_draft": primary_id,
        "grid": grid,
        "thresholds": dict(DEFAULT_THRESHOLDS),
        "ui": dict(DEFAULT_UI),
        "hits": primary_hits,
        "render": {
            "version": 1,
            "svg_pages": render_info["svg_pages"],
            "mpos": render_info["mpos"],
            "spos": render_info["spos"],
            "rel_dir": "renders",
        },
        "elapsed_sec": round(time.monotonic() - t_all, 1),
    }
    (out_dir / "project.json").write_text(json.dumps(project, ensure_ascii=False, indent=2), encoding="utf-8")
    progress("done", 1.0, f"Gotowe ({project['elapsed_sec']} s)")
    return project


def migrate_legacy_manifest(folder: Path) -> dict[str, Any]:
    """Migrate a Drum Inspector v1 folder (manifest.json + variants/) into project.json in memory."""
    mf = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    drafts_dir = folder / "drafts"
    draft_list: list[dict[str, Any]] = []

    # Add 0_empty draft option
    draft_list.append({"id": "0_empty", "label": "0. Puste MIDI", "count": 0})

    default_vid = mf.get("default_variant")
    active_meta = None
    for v in mf.get("variants") or []:
        vid = v["id"]
        meta_p = folder / "variants" / vid / "meta.json"
        if not meta_p.is_file():
            continue
        meta = json.loads(meta_p.read_text(encoding="utf-8"))
        draft_list.append({
            "id": vid,
            "label": meta.get("label", v.get("label", vid)),
            "count": len(meta.get("hits") or []),
            "legacy_rel": f"variants/{vid}",
        })
        if vid == default_vid or active_meta is None:
            active_meta = meta
            active_vid = vid

    raw_hits = (active_meta or {}).get("hits") or []
    hits = [normalize_hit({**h, "source": "ai", "locked": False}, i) for i, h in enumerate(raw_hits)]
    st = (active_meta or {}).get("stats") or {}
    bpm = float(st.get("bpm") or mf.get("bpm") or 120.0)
    ts = str(st.get("time_sig") or mf.get("time_sig") or "4/4")
    tm = (active_meta or {}).get("time_map") or make_linear_time_map(float(mf.get("duration") or 10.0), bpm, ts, 0.0)
    mpos = (active_meta or {}).get("mpos") or []
    off = float(mpos[1]["audio_start"]) if len(mpos) >= 2 and float(st.get("voted_pad") or 0) > 0.05 else 0.0

    # Assign group metadata for collapsible DrumSep group
    stems_meta = []
    for s in mf.get("stems") or []:
        sid = s["id"]
        grp = "drumsep" if sid in ("kick", "snare", "toms", "hh", "ride", "crash") else "main"
        stems_meta.append({"id": sid, "label": s.get("label", sid), "group": grp, "file": s["file"]})

    rel_dir = f"variants/{active_vid}" if active_meta else "renders"
    return {
        "version": 2,
        "title": mf.get("title", folder.name),
        "composer": "",
        "source_file": mf.get("source_file", folder.name),
        "duration": float(mf.get("duration") or 0.0),
        "sr": int(mf.get("sr") or 44100),
        "video": mf.get("video"),
        "peaks_file": mf.get("peaks_file"),
        "stems": stems_meta,
        "drafts": draft_list,
        "active_draft": active_vid if active_meta else "0_empty",
        "grid": {
            "bpm": bpm,
            "time_sig": ts,
            "offset_sec": round(off, 4),
            "time_map": tm,
            "snap": "1/16",
        },
        "thresholds": dict(DEFAULT_THRESHOLDS),
        "ui": dict(DEFAULT_UI),
        "hits": hits,
        "render": {
            "version": 1,
            "svg_pages": (active_meta or {}).get("svg_pages") or [],
            "mpos": mpos,
            "spos": (active_meta or {}).get("spos") or [],
            "rel_dir": rel_dir,
        },
        "migrated_from_v1": True,
    }
