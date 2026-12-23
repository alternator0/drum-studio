#!/usr/bin/env python3
"""Drum Studio HTTP Range-capable REST server (zero extra dependencies)."""

from __future__ import annotations

import argparse
import hashlib
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.parse
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .engraver import render_drum_score, write_midi_quantized, write_midi_raw
from .models import DRUM_PALETTE, make_linear_time_map, normalize_hit
from .peak_detector import detect_peaks_in_range
from .pipeline import VIDEO_EXTS, build_project, download_url_with_ytdlp, migrate_legacy_manifest
from .sample_builder import ensure_samples
from .warper import build_warp_segments, detect_beat_markers, warp_project_audio

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
SAMPLES_DIR = ROOT / "samples"
DEFAULT_PROJECTS_DIR = ROOT / "projects"
UPLOADS_DIR = ROOT / "projects" / "_uploads"

AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a"}
REGISTERED_DIRS: dict[str, Path] = {}
DEFAULT_DIR: Path | None = None
IMPORT_JOBS: dict[str, dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()
RENDER_LOCK = threading.Lock()

mimetypes.add_type("audio/wav", ".wav")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("video/webm", ".webm")
mimetypes.add_type("application/javascript", ".js")


def _register_dir(path: Path) -> str:
    resolved = path.resolve()
    tok = hashlib.sha1(str(resolved).encode("utf-8")).hexdigest()[:12]
    REGISTERED_DIRS[tok] = resolved
    return tok


def _safe_child(base: Path, rel: str) -> Path | None:
    try:
        target = (base / rel).resolve()
        target.relative_to(base.resolve())
        return target
    except Exception:
        return None


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _safe_slug(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "", name.strip())
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._")
    return cleaned or f"project_{int(time.time())}"


def _load_project(folder: Path) -> dict[str, Any]:
    tok = _register_dir(folder)
    pf = folder / "project.json"
    if pf.is_file():
        data = json.loads(pf.read_text(encoding="utf-8"))
        # Ensure hits normalized
        data["hits"] = [normalize_hit(h, i) for i, h in enumerate(data.get("hits") or [])]
        # Ensure stems carry group info
        for s in data.get("stems") or []:
            if "group" not in s:
                s["group"] = "drumsep" if s["id"] in ("kick", "snare", "toms", "hh", "ride", "crash") else "main"
    elif (folder / "manifest.json").is_file():
        data = migrate_legacy_manifest(folder)
    else:
        raise FileNotFoundError(f"Brak project.json lub manifest.json w: {folder}")
    data["dir"] = str(folder.resolve())
    data["token"] = tok
    data["parent_dir"] = str(folder.resolve().parent)
    return data


def _load_draft_hits(folder: Path, draft_id: str) -> list[dict[str, Any]]:
    if draft_id == "0_empty":
        return []
    dp = folder / "drafts" / f"{draft_id}.json"
    if dp.is_file():
        obj = json.loads(dp.read_text(encoding="utf-8"))
        return [normalize_hit(h, i) for i, h in enumerate(obj.get("hits") or [])]
    lp = folder / "variants" / draft_id / "meta.json"
    if lp.is_file():
        obj = json.loads(lp.read_text(encoding="utf-8"))
        return [normalize_hit({**h, "source": "ai", "locked": False}, i) for i, h in enumerate(obj.get("hits") or [])]
    raise FileNotFoundError(f"Brak szkicu: {draft_id}")


class DrumStudioHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _send_json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path, cache_max_age: int = 0, download_name: str | None = None) -> None:
        if not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        file_size = path.stat().st_size
        ctype, _ = mimetypes.guess_type(str(path))
        ctype = ctype or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            if "charset" not in ctype:
                ctype += "; charset=utf-8"

        range_hdr = self.headers.get("Range")
        start, end = 0, file_size - 1
        status = HTTPStatus.OK
        if range_hdr:
            m = re.match(r"bytes=(\d*)-(\d*)", range_hdr.strip())
            if m:
                s_str, e_str = m.group(1), m.group(2)
                if s_str:
                    start = int(s_str)
                if e_str:
                    end = min(file_size - 1, int(e_str))
                elif s_str:
                    end = min(file_size - 1, start + 8 * 1024 * 1024 - 1 if ctype.startswith("video/") else file_size - 1)
                if start >= file_size or start > end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT

        length = max(0, end - start + 1) if file_size > 0 else 0
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.send_header("Cache-Control", f"public, max-age={cache_max_age}" if cache_max_age > 0 else "no-store")
        self.end_headers()
        if self.command == "HEAD" or length == 0:
            return
        try:
            with open(path, "rb") as fh:
                fh.seek(start)
                rem = length
                while rem > 0:
                    chunk = fh.read(min(65536, rem))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    rem -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path in ("/", "/index.html"):
            self._send_file(FRONTEND_DIR / "index.html")
            return

        if path.startswith("/static/"):
            target = _safe_child(FRONTEND_DIR, urllib.parse.unquote(path[len("/static/"):]))
            if target:
                self._send_file(target)
                return
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        if path.startswith("/samples/"):
            target = _safe_child(SAMPLES_DIR, urllib.parse.unquote(path[len("/samples/"):]))
            if target:
                self._send_file(target, cache_max_age=3600)
                return
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        if path.startswith("/media/") or path.startswith("/download/"):
            is_dl = path.startswith("/download/")
            prefix = "/download/" if is_dl else "/media/"
            parts = path[len(prefix):].split("/", 1)
            if len(parts) != 2:
                self.send_error(HTTPStatus.BAD_REQUEST)
                return
            token, rel = parts[0], urllib.parse.unquote(parts[1])
            base = REGISTERED_DIRS.get(token)
            if not base:
                self.send_error(HTTPStatus.NOT_FOUND, "Unknown token")
                return
            target = _safe_child(base, rel)
            if target:
                # Cache video locally so repeated seeking/scrubbing doesn't re-fetch HTTP ranges!
                vid_cache = 3600 if (not is_dl and target.suffix.lower() in VIDEO_EXTS) else 0
                self._send_file(target, cache_max_age=vid_cache, download_name=target.name if is_dl else None)
                return
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        if path == "/api/config":
            self._send_json({
                "default_dir": str(DEFAULT_DIR) if DEFAULT_DIR else "",
                "projects_dir": str(DEFAULT_PROJECTS_DIR),
                "home_dir": str(Path.home()),
                "palette": DRUM_PALETTE,
            })
            return

        if path == "/api/project":
            raw_dir = (qs.get("dir", [""])[0] or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": f"Folder nie istnieje: {raw_dir or '(brak)'}"}, status=404)
                return
            try:
                self._send_json(_load_project(folder))
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=404)
            return

        if path == "/api/draft":
            raw_dir = (qs.get("dir", [""])[0] or "").strip()
            draft_id = (qs.get("id", [""])[0] or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir() or not draft_id:
                self._send_json({"error": "Brak folderu lub szkicu"}, status=400)
                return
            try:
                hits = _load_draft_hits(folder, draft_id)
                self._send_json({"id": draft_id, "hits": hits})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=404)
            return

        if path == "/api/peaks":
            raw_dir = (qs.get("dir", [""])[0] or "").strip()
            warped = (qs.get("warped", ["0"])[0] or "0") == "1"
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Folder nie istnieje"}, status=404)
                return
            pf = folder / ("peaks_warped.json" if warped else "peaks.json")
            if not pf.is_file():
                pf = folder / "peaks.json"
            if pf.is_file():
                self._send_file(pf)
            else:
                self._send_json({"error": "Brak peaks.json"}, status=404)
            return

        if path == "/api/siblings":
            raw_dir = (qs.get("dir", [""])[0] or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.exists():
                self._send_json({"siblings": []})
                return
            parent = folder.parent if folder.is_dir() else folder
            sibs = []
            try:
                for d in sorted(parent.iterdir()):
                    if d.is_dir() and not d.name.startswith(".") and not d.name.startswith("_"):
                        is_proj = (d / "project.json").is_file() or (d / "manifest.json").is_file()
                        if is_proj:
                            sibs.append({
                                "name": d.name,
                                "path": str(d.resolve()),
                                "has_video": any(f.suffix.lower() in VIDEO_EXTS for f in d.iterdir() if f.is_file()),
                            })
            except PermissionError:
                pass
            self._send_json({"parent": str(parent), "siblings": sibs})
            return

        if path == "/api/browse":
            raw_dir = (qs.get("dir", [""])[0] or "").strip()
            base = Path(raw_dir).expanduser().resolve() if raw_dir else (DEFAULT_DIR.parent if DEFAULT_DIR else Path.home())
            if not base.is_dir():
                base = Path.home()
            dirs = []
            files = []
            try:
                for p in sorted(base.iterdir(), key=lambda x: x.name.lower()):
                    if p.name.startswith("."):
                        continue
                    if p.is_dir():
                        is_proj = (p / "project.json").is_file() or (p / "manifest.json").is_file()
                        dirs.append({"name": p.name, "path": str(p), "is_project": is_proj})
                    elif p.is_file() and p.suffix.lower() in (VIDEO_EXTS | AUDIO_EXTS):
                        files.append({"name": p.name, "path": str(p), "is_video": p.suffix.lower() in VIDEO_EXTS})
            except PermissionError:
                pass
            self._send_json({
                "dir": str(base),
                "parent": str(base.parent) if base.parent != base else str(base),
                "is_project": (base / "project.json").is_file() or (base / "manifest.json").is_file(),
                "dirs": dirs,
                "files": files[:120],
            })
            return

        if path == "/api/import/status":
            job_id = (qs.get("job_id", [""])[0] or "").strip()
            with JOBS_LOCK:
                job = IMPORT_JOBS.get(job_id)
            if not job:
                self._send_json({"error": "Nieznane zadanie"}, status=404)
                return
            self._send_json(job)
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/upload":
            filename = _safe_slug(Path(qs.get("filename", ["upload.mp4"])[0]).stem) + Path(qs.get("filename", ["upload.mp4"])[0]).suffix.lower()
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                self._send_json({"error": "Pusty plik"}, status=400)
                return
            UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
            dst = UPLOADS_DIR / f"{uuid.uuid4().hex[:6]}_{filename}"
            with open(dst, "wb") as out:
                rem = length
                while rem > 0:
                    chunk = self.rfile.read(min(1024 * 1024, rem))
                    if not chunk:
                        break
                    out.write(chunk)
                    rem -= len(chunk)
            self._send_json({"path": str(dst.resolve()), "name": dst.name})
            return

        try:
            body = self._read_json_body()
        except Exception as exc:
            self._send_json({"error": f"Nieprawidłowy JSON: {exc}"}, status=400)
            return

        if path == "/api/project/save":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                proj = _load_project(folder)
                proj.pop("dir", None)
                proj.pop("token", None)
                proj.pop("parent_dir", None)
                if "hits" in body and isinstance(body["hits"], list):
                    proj["hits"] = [normalize_hit(h, i) for i, h in enumerate(body["hits"])]
                if "grid" in body and isinstance(body["grid"], dict):
                    proj["grid"] = body["grid"]
                if "thresholds" in body and isinstance(body["thresholds"], dict):
                    proj["thresholds"] = body["thresholds"]
                if "ui" in body and isinstance(body["ui"], dict):
                    proj["ui"] = body["ui"]
                if "title" in body:
                    proj["title"] = str(body["title"])
                if "composer" in body:
                    proj["composer"] = str(body["composer"])
                if "active_draft" in body:
                    proj["active_draft"] = str(body["active_draft"])
                if "warp" in body and isinstance(body["warp"], dict):
                    proj["warp"] = body["warp"]
                _atomic_write_json(folder / "project.json", proj)
                self._send_json({"ok": True, "saved_hits": len(proj["hits"])})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/project/render_score":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                with RENDER_LOCK:
                    proj = _load_project(folder)
                    hits = [normalize_hit(h, i) for i, h in enumerate(body.get("hits", proj.get("hits") or []))]
                    grid = dict(body.get("grid") or proj.get("grid") or {})
                    warp = body.get("warp") or proj.get("warp") or {}
                    warp_mode = str(body.get("warp_mode") or warp.get("mode") or "constant")
                    title = str(body.get("title", proj.get("title") or folder.name))
                    composer = str(body.get("composer", proj.get("composer") or ""))
                    dur = float(proj.get("duration") or 10.0)
                    first_h = min((h["time"] for h in hits), default=None)

                    # Always build time_map from the ACTIVE grid mode (constant / elastic / warped_audio)!
                    markers = warp.get("markers") or []
                    if warp_mode == "elastic" and len(markers) >= 2:
                        target_bpm = float(warp.get("target_bpm") or grid.get("bpm") or 120.0)
                        _, raw_tm, _ = build_warp_segments(markers, dur, target_bpm)
                        m0_score = float(markers[0]["audio_t"])
                        import numpy as _np
                        shift = float(_np.interp(m0_score, [p[0] for p in raw_tm], [p[1] for p in raw_tm]))
                        render_tm = [[round(a, 4), round(max(0.0, s - shift), 4)] for a, s in raw_tm]
                        render_grid = {**grid, "time_map": render_tm, "bpm": round(target_bpm, 2)}
                    elif warp_mode == "warped_audio":
                        w_bpm = float(warp.get("target_bpm") or grid.get("bpm") or 120.0)
                        w_off = float(warp.get("lead_offset_sec") or 0.0)
                        render_tm = make_linear_time_map(
                            float(warp.get("warped_duration") or dur), w_bpm, str(grid.get("time_sig") or "4/4"), w_off, first_hit_sec=first_h
                        )
                        render_grid = {**grid, "time_map": render_tm, "bpm": round(w_bpm, 2)}
                    elif body.get("rebuild_linear_map") or not grid.get("time_map"):
                        render_tm = make_linear_time_map(
                            dur,
                            float(grid.get("bpm") or 120.0),
                            str(grid.get("time_sig") or "4/4"),
                            float(grid.get("offset_sec") or 0.0),
                            first_hit_sec=first_h,
                        )
                        grid["time_map"] = render_tm
                        render_grid = dict(grid)
                    else:
                        render_tm = grid["time_map"]
                        render_grid = dict(grid)
                    renders_dir = folder / "renders"
                    info = render_drum_score(
                        hits=hits,
                        grid=render_grid,
                        out_dir=renders_dir,
                        title="",
                        composer="",
                        write_pdf=False,
                        duration=dur,
                    )
                    new_ver = int((proj.get("render") or {}).get("version") or 1) + 1
                    render_obj = {
                        "version": new_ver,
                        "svg_pages": info["svg_pages"],
                        "mpos": info["mpos"],
                        "spos": info["spos"],
                        "time_map": render_tm,
                        "warp_mode": warp_mode,
                        "rel_dir": "renders",
                    }
                    # Persist updated render & grid cleanly
                    proj.pop("dir", None)
                    proj.pop("token", None)
                    proj.pop("parent_dir", None)
                    proj["hits"] = hits
                    proj["grid"] = grid
                    proj["render"] = render_obj
                    _atomic_write_json(folder / "project.json", proj)
                self._send_json({
                    "ok": True,
                    "render": render_obj,
                    "grid": grid,
                    "xml_ghosts": info["xml_ghosts"],
                    "xml_accents": info["xml_accents"],
                })
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/project/detect_peaks":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                stem_id = str(body.get("stem_id") or "snare")
                wav = _safe_child(folder, f"stems/{stem_id}.wav")
                if not wav or not wav.is_file():
                    wav = _safe_child(folder, "stems/drums.wav")
                if not wav or not wav.is_file():
                    self._send_json({"error": f"Brak pliku audio dla stemu: {stem_id}"}, status=404)
                    return
                hits = detect_peaks_in_range(
                    wav_path=wav,
                    pitch=int(body.get("pitch") or 38),
                    t_start=float(body.get("t_start") or 0.0),
                    t_end=float(body.get("t_end") or 10.0),
                    threshold_db=float(body.get("threshold_db") or -24.0),
                    min_gap_ms=float(body.get("min_gap_ms") or 65.0),
                    snap=str(body.get("snap") or "1/16"),
                    bpm=float(body.get("bpm") or 120.0),
                    offset_sec=float(body.get("offset_sec") or 0.0),
                )
                self._send_json({"ok": True, "hits": hits})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/project/detect_beats":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                proj = _load_project(folder)
                drums_wav = folder / "stems" / "drums.wav"
                if not drums_wav.is_file():
                    drums_wav = folder / "stems" / "original.wav"
                if not drums_wav.is_file():
                    self._send_json({"error": "Brak pliku drums.wav"}, status=404)
                    return
                res = detect_beat_markers(drums_wav, body.get("hits", proj.get("hits") or []))
                proj.pop("dir", None); proj.pop("token", None); proj.pop("parent_dir", None)
                warp = dict(proj.get("warp") or {})
                warp.update({
                    "target_bpm": res["target_bpm"],
                    "markers": res["markers"],
                    "time_sig": res["time_sig"],
                    "beats_per_bar": res["beats_per_bar"],
                })
                proj["warp"] = warp
                _atomic_write_json(folder / "project.json", proj)
                self._send_json({"ok": True, "warp": warp})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/project/warp_audio":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                proj = _load_project(folder)
                markers = list(body.get("markers") or (proj.get("warp") or {}).get("markers") or [])
                if len(markers) < 2:
                    self._send_json({"error": "Najpierw wykryj znaczniki bitów (min. 2 znaczniki)."}, status=400)
                    return
                target_bpm = float(body.get("target_bpm") or (proj.get("warp") or {}).get("target_bpm") or (proj.get("grid") or {}).get("bpm") or 120.0)
                method = str(body.get("method") or "slice")
                warp_video = bool(body.get("warp_video", True))
                res = warp_project_audio(
                    project_dir=folder,
                    stems_meta=proj.get("stems") or [],
                    markers=markers,
                    target_bpm=target_bpm,
                    duration=float(proj.get("duration") or 10.0),
                    method=method,
                    warp_video=warp_video,
                    video_rel=proj.get("video"),
                )
                proj.pop("dir", None); proj.pop("token", None); proj.pop("parent_dir", None)
                warp = dict(proj.get("warp") or {})
                warp.update(res)
                warp["markers"] = markers
                warp["warped_version"] = int(warp.get("warped_version") or 0) + 1
                proj["warp"] = warp
                _atomic_write_json(folder / "project.json", proj)
                self._send_json({"ok": True, "warp": warp})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/project/export":
            raw_dir = str(body.get("dir") or "").strip()
            folder = Path(raw_dir).expanduser().resolve() if raw_dir else DEFAULT_DIR
            if not folder or not folder.is_dir():
                self._send_json({"error": "Brak folderu projektu"}, status=404)
                return
            try:
                with RENDER_LOCK:
                    proj = _load_project(folder)
                    tok = proj["token"]
                    hits = [normalize_hit(h, i) for i, h in enumerate(body.get("hits", proj.get("hits") or []))]
                    grid = body.get("grid") or proj.get("grid") or {}
                    title = str(body.get("title") or proj.get("title") or folder.name)
                    composer = str(body.get("composer") or proj.get("composer") or "")
                    formats = list(body.get("formats") or ["mid_raw", "mid_quantized", "musicxml", "mscz", "pdf"])
                    slug = _safe_slug(title)

                    exp_dir = folder / "exports"
                    if body.get("out_dir"):
                        cand = Path(str(body["out_dir"])).expanduser().resolve()
                        cand.mkdir(parents=True, exist_ok=True)
                        exp_dir = cand
                    else:
                        exp_dir.mkdir(parents=True, exist_ok=True)
                    exp_tok = _register_dir(exp_dir)

                    outputs: list[dict[str, str]] = []
                    if "mid_raw" in formats:
                        p = exp_dir / f"{slug}_raw.mid"
                        write_midi_raw(hits, p, bpm=float(grid.get("bpm") or 120.0), name=title)
                        outputs.append({"format": "mid_raw", "name": p.name, "path": str(p), "url": f"/download/{exp_tok}/{urllib.parse.quote(p.name)}"})
                    if "mid_quantized" in formats:
                        p = exp_dir / f"{slug}_grid.mid"
                        write_midi_quantized(hits, grid, p, name=title)
                        outputs.append({"format": "mid_quantized", "name": p.name, "path": str(p), "url": f"/download/{exp_tok}/{urllib.parse.quote(p.name)}"})

                    need_score = any(f in formats for f in ("musicxml", "mscz", "pdf"))
                    if need_score:
                        tmp_render = folder / "renders"
                        render_grid = dict(grid)
                        warp = body.get("warp") or proj.get("warp") or {}
                        wm = str(body.get("warp_mode") or warp.get("mode") or "constant")
                        markers = warp.get("markers") or []
                        if wm == "elastic" and len(markers) >= 2:
                            t_bpm = float(warp.get("target_bpm") or render_grid.get("bpm") or 120.0)
                            _, raw_tm, _ = build_warp_segments(markers, float(proj.get("duration") or 10.0), t_bpm)
                            import numpy as _np
                            sh = float(_np.interp(float(markers[0]["audio_t"]), [p[0] for p in raw_tm], [p[1] for p in raw_tm]))
                            render_grid["time_map"] = [[round(a, 4), round(max(0.0, s - sh), 4)] for a, s in raw_tm]
                            render_grid["bpm"] = round(t_bpm, 2)
                        render_drum_score(
                            hits=hits,
                            grid=render_grid,
                            out_dir=tmp_render,
                            title=title,
                            composer=composer,
                            write_pdf=("pdf" in formats),
                            duration=float(proj.get("duration") or 0.0),
                        )
                        mapping = [
                            ("musicxml", "score.musicxml", f"{slug}.musicxml"),
                            ("mscz", "score.mscz", f"{slug}.mscz"),
                            ("pdf", "score.pdf", f"{slug}.pdf"),
                        ]
                        for fk, src_n, dst_n in mapping:
                            if fk in formats and (tmp_render / src_n).is_file():
                                dst_p = exp_dir / dst_n
                                if dst_p.resolve() != (tmp_render / src_n).resolve():
                                    import shutil
                                    shutil.copy2(tmp_render / src_n, dst_p)
                                outputs.append({"format": fk, "name": dst_p.name, "path": str(dst_p), "url": f"/download/{exp_tok}/{urllib.parse.quote(dst_p.name)}"})
                self._send_json({"ok": True, "export_dir": str(exp_dir), "files": outputs})
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=500)
            return

        if path == "/api/import":
            src = str(body.get("input_path") or "").strip()
            input_url = str(body.get("input_url") or "").strip()
            if not input_url and (not src or not Path(src).expanduser().is_file()):
                self._send_json({"error": "Podaj plik, pełną ścieżkę albo link (yt-dlp)."}, status=400)
                return
            title_in = str(body.get("title") or "").strip()
            if input_url:
                fallback_name = title_in or f"cover_{uuid.uuid4().hex[:5]}"
                out_dir_raw = str(body.get("out_dir") or "").strip()
                out_dir = Path(out_dir_raw).expanduser().resolve() if out_dir_raw else (DEFAULT_PROJECTS_DIR / _safe_slug(fallback_name))
                src_p: Path | None = None
            else:
                src_p = Path(src).expanduser().resolve()
                fallback_name = title_in or src_p.stem
                out_dir_raw = str(body.get("out_dir") or "").strip()
                out_dir = Path(out_dir_raw).expanduser().resolve() if out_dir_raw else (DEFAULT_PROJECTS_DIR / _safe_slug(fallback_name))
            use_sep = bool(body.get("use_bs_roformer", True))
            use_drumsep = bool(body.get("use_drumsep", True))
            variants = list(body.get("variants") or ["0_empty", "1_DSP", "4_MDX23C_DrumSep_plus_ADTOF"])
            job_id = uuid.uuid4().hex[:10]
            with JOBS_LOCK:
                IMPORT_JOBS[job_id] = {
                    "job_id": job_id,
                    "state": "running",
                    "step": "queued",
                    "progress": 0.02,
                    "message": "Startuję import...",
                    "project_dir": str(out_dir),
                    "error": None,
                }

            def _worker() -> None:
                def _cb(step: str, pct: float, msg: str) -> None:
                    with JOBS_LOCK:
                        IMPORT_JOBS[job_id].update({"step": step, "progress": round(pct, 3), "message": msg})
                try:
                    local_in = src_p
                    proj_title = title_in or (src_p.stem if src_p else fallback_name)
                    target_dir = out_dir
                    if input_url:
                        dl_dir = UPLOADS_DIR / f"dl_{job_id}"
                        local_in, yt_title = download_url_with_ytdlp(input_url, dl_dir, progress=_cb)
                        if not title_in:
                            proj_title = yt_title
                            if not str(body.get("out_dir") or "").strip():
                                target_dir = DEFAULT_PROJECTS_DIR / _safe_slug(yt_title)
                                with JOBS_LOCK:
                                    IMPORT_JOBS[job_id]["project_dir"] = str(target_dir)
                    assert local_in is not None
                    build_project(
                        input_path=local_in,
                        out_dir=target_dir,
                        variants=variants,
                        use_sep=use_sep,
                        use_drumsep=use_drumsep,
                        title=proj_title,
                        progress=_cb,
                    )
                    _register_dir(target_dir)
                    with JOBS_LOCK:
                        IMPORT_JOBS[job_id].update({"state": "done", "progress": 1.0, "message": "Import zakończony!"})
                except Exception as exc:
                    with JOBS_LOCK:
                        IMPORT_JOBS[job_id].update({"state": "error", "error": str(exc), "message": f"Błąd: {exc}"})

            threading.Thread(target=_worker, daemon=True).start()
            self._send_json({"job_id": job_id, "project_dir": str(out_dir)})
            return

        self.send_error(HTTPStatus.NOT_FOUND)


def main() -> None:
    global DEFAULT_DIR
    ap = argparse.ArgumentParser(description="Drum Studio — lokalne studio transkrypcji i edycji MIDI perkusji.")
    ap.add_argument("folder", nargs="?", default="", help="Folder projektu do otwarcia na starcie")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8770)
    args = ap.parse_args()

    ensure_samples(SAMPLES_DIR)
    DEFAULT_PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    if args.folder:
        p = Path(args.folder).expanduser().resolve()
        if p.is_dir():
            DEFAULT_DIR = p
            _register_dir(p)

    srv = ThreadingHTTPServer((args.host, args.port), DrumStudioHandler)
    print(f"Drum Studio działa pod adresem: http://{args.host}:{args.port}")
    if DEFAULT_DIR:
        print(f"Projekt startowy: {DEFAULT_DIR}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nZamykam Drum Studio.")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
