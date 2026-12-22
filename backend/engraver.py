"""Standalone drum MIDI -> MusicXML -> MuseScore SVG/mpos/spos/MSCZ/PDF engraver."""

from __future__ import annotations

import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any, Optional

import numpy as np
import pretty_midi

from .models import canonical_pitch, make_linear_time_map


def _subprocess_flags() -> int:
    if sys.platform == "win32":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return 0


def find_musescore() -> Optional[str]:
    if sys.platform == "win32":
        bases = [
            os.environ.get("ProgramFiles", r"C:\Program Files"),
            os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs"),
        ]
        cands = [
            ("MuseScore 3", "bin", "MuseScore3.exe"),
            ("MuseScore 4", "bin", "MuseScore4.exe"),
            ("MuseScore", "bin", "MuseScore3.exe"),
            ("MuseScore", "bin", "MuseScore4.exe"),
        ]
        for b in bases:
            if not b:
                continue
            for rel in cands:
                p = Path(b).joinpath(*rel)
                if p.exists():
                    return str(p)
    for name in ("mscore3", "musescore3", "MuseScore3", "mscore4", "musescore4", "MuseScore4", "mscore", "musescore"):
        found = shutil.which(name)
        if found:
            return found
    return None


def _run_mscore(mscore_bin: str, args: list[str], tmp_dir: Path, timeout: int = 90) -> subprocess.CompletedProcess:
    is_ms4 = "4" in Path(mscore_bin).name
    env = os.environ.copy()
    if sys.platform == "win32":
        if is_ms4:
            cmd = [mscore_bin, *args]
        else:
            cfg = tmp_dir / "ms_cfg"
            cfg.mkdir(parents=True, exist_ok=True)
            cmd = [mscore_bin, "-s", "-m", "-w", "-F", "-f", "-c", str(cfg), *args]
    else:
        cfg = tmp_dir / "ms_cfg"
        cfg.mkdir(parents=True, exist_ok=True)
        env["QT_QPA_PLATFORM"] = "offscreen"
        env["HOME"] = str(tmp_dir)
        env["XDG_RUNTIME_DIR"] = str(tmp_dir)
        cmd = [mscore_bin, *args] if is_ms4 else [mscore_bin, "-s", "-m", "-w", "-F", "-f", "-c", str(cfg), *args]
    return subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=timeout, creationflags=_subprocess_flags())


def _vel_to_dynamic(vel: float) -> str:
    if vel < 38:
        return "pp"
    if vel < 54:
        return "p"
    if vel < 70:
        return "mp"
    if vel < 86:
        return "mf"
    if vel < 104:
        return "f"
    return "ff"


def _insert_dynamic_in_measure(measure: ET.Element, dyn_tag: str) -> None:
    direction = ET.Element("direction", {"placement": "below"})
    dt = ET.SubElement(direction, "direction-type")
    dyns = ET.SubElement(dt, "dynamics")
    ET.SubElement(dyns, dyn_tag)
    ins_idx = next((i for i, ch in enumerate(list(measure)) if ch.tag == "note"), len(list(measure)))
    measure.insert(ins_idx, direction)


def warp_audio_to_score(time_map: list[list[float]], audio_sec: float) -> float:
    if not time_map:
        return max(0.0, audio_sec)
    xs = [p[0] for p in time_map]
    ys = [p[1] for p in time_map]
    if audio_sec <= xs[0]:
        return max(0.0, ys[0] + (audio_sec - xs[0]))
    if audio_sec >= xs[-1]:
        return max(0.0, ys[-1] + (audio_sec - xs[-1]))
    return max(0.0, float(np.interp(audio_sec, xs, ys)))


def invert_time_map(time_map: list[list[float]], score_sec: float) -> float:
    if not time_map:
        return max(0.0, score_sec)
    xs = [p[0] for p in time_map]
    ys = [p[1] for p in time_map]
    if score_sec <= ys[0]:
        return max(0.0, xs[0])
    if score_sec >= ys[-1]:
        return max(0.0, xs[-1] + (score_sec - ys[-1]))
    return max(0.0, float(np.interp(score_sec, ys, xs)))


def clean_drum_notes_for_engraving(
    notes: list[pretty_midi.Note],
    bpm: float,
    fill_gaps_beats: float = 1.0,
) -> list[pretty_midi.Note]:
    if not notes:
        return []
    beat_sec = 60.0 / max(bpm, 40.0)
    sorted_n = sorted(notes, key=lambda n: (n.start, n.pitch))
    slices: list[list[pretty_midi.Note]] = [[sorted_n[0]]]
    for n in sorted_n[1:]:
        if (n.start - slices[-1][0].start) <= 0.032:
            slices[-1].append(n)
        else:
            slices.append([n])

    snapped_b: list[float] = []
    for grp in slices:
        sb = grp[0].start / beat_sec
        s8 = round(sb * 2.0) / 2.0
        s16 = round(sb * 4.0) / 4.0
        s12 = round(sb * 3.0) / 3.0
        # Snap to 8th if close, else pick tighter between 16th and triplet 8th (only if very close to triplet!)
        if abs(sb - s8) <= 0.095:
            q_sb = s8
        elif abs(sb - s12) <= 0.035 and abs(sb - s12) * 1.4 < abs(sb - s16):
            q_sb = s12
        else:
            q_sb = s16
        if snapped_b and q_sb <= snapped_b[-1]:
            slices[len(snapped_b) - 1].extend(grp)
            snapped_b.append(-1.0)
        else:
            snapped_b.append(max(0.0, q_sb))

    valid = [(sb, grp) for sb, grp in zip(snapped_b, slices) if sb >= 0.0]
    cleaned: list[pretty_midi.Note] = []
    for i, (sb, grp) in enumerate(valid):
        next_sb = valid[i + 1][0] if i + 1 < len(valid) else None
        if next_sb is not None:
            gap = next_sb - sb
            dur_b = gap if gap <= fill_gaps_beats else (0.5 if gap >= 0.5 else 0.25)
        else:
            dur_b = 0.5
        s_sec = sb * beat_sec
        e_sec = max(s_sec + 0.03, (sb + dur_b) * beat_sec)
        by_p: dict[int, int] = {}
        for n in grp:
            by_p[n.pitch] = max(by_p.get(n.pitch, 0), n.velocity)
        for p, v in sorted(by_p.items()):
            cleaned.append(pretty_midi.Note(velocity=v, pitch=p, start=s_sec, end=e_sec))
    return cleaned


def _postprocess_drum_musicxml(xml_path: Path, title: str, composer: str, bpm: float) -> None:
    tree = ET.parse(xml_path)
    root = tree.getroot()

    if title:
        work = root.find("work") or ET.Element("work")
        if root.find("work") is None:
            root.insert(0, work)
        wt = work.find("work-title") or ET.SubElement(work, "work-title")
        wt.text = title

    if composer:
        ident = root.find("identification")
        if ident is None:
            ident = ET.Element("identification")
            root.insert(1 if root.find("work") is not None else 0, ident)
        comp = next((c for c in ident.findall("creator") if c.get("type") == "composer"), None)
        if comp is None:
            comp = ET.Element("creator", {"type": "composer"})
            ident.insert(0, comp)
        comp.text = composer

    for old_cr in list(root.findall("credit")):
        root.remove(old_cr)

    pl = root.find("part-list")
    pl_idx = list(root).index(pl) if pl is not None else len(list(root))
    if title:
        cr = ET.Element("credit", {"page": "1"})
        ET.SubElement(cr, "credit-type").text = "title"
        cw = ET.SubElement(cr, "credit-words", {
            "default-x": "595.275", "default-y": "1626.67",
            "justify": "center", "valign": "top", "font-size": "22",
        })
        cw.text = title
        root.insert(pl_idx, cr)
        pl_idx += 1
    if composer:
        cr = ET.Element("credit", {"page": "1"})
        ET.SubElement(cr, "credit-type").text = "composer"
        cw = ET.SubElement(cr, "credit-words", {
            "default-x": "1133.86", "default-y": "1536.67",
            "justify": "right", "valign": "bottom", "font-size": "11",
        })
        cw.text = composer
        root.insert(pl_idx, cr)

    if pl is not None:
        for sp in pl.findall("score-part"):
            for tag in ("part-name", "part-abbreviation"):
                el = sp.find(tag)
                if el is not None:
                    el.text = ""
                    el.set("print-object", "no")

    for pr in root.findall(".//measure/print"):
        for attr in ("new-page", "new-system"):
            if attr in pr.attrib:
                del pr.attrib[attr]

    # Single clean tempo marking in bar 1
    for p_el in root.findall("part"):
        for mi, meas in enumerate(p_el.findall("measure")):
            if mi > 0:
                for d_el in list(meas.findall("direction")):
                    if d_el.find(".//metronome") is not None:
                        meas.remove(d_el)
    fp = root.find("part")
    if fp is not None and bpm > 0:
        fm = fp.find("measure")
        if fm is not None:
            bpm_i = str(int(round(bpm)))
            ex = fm.find(".//metronome/per-minute")
            if ex is not None:
                ex.text = bpm_i
            else:
                direction = ET.Element("direction", {"placement": "above"})
                dt = ET.SubElement(direction, "direction-type")
                met = ET.SubElement(dt, "metronome", {"parentheses": "no"})
                ET.SubElement(met, "beat-unit").text = "quarter"
                ET.SubElement(met, "per-minute").text = bpm_i
                ET.SubElement(direction, "sound", {"tempo": bpm_i})
                attrs = fm.find("attributes")
                ins_i = (list(fm).index(attrs) + 1) if attrs is not None else 0
                fm.insert(ins_i, direction)

    ET.indent(tree, space="  ")
    tree.write(xml_path, encoding="utf-8", xml_declaration=True)


def _apply_drum_dynamics_xml(
    musicxml_path: Path,
    ghost_events: list[tuple[float, int]],
    accent_events: list[tuple[float, int]],
    measure_velocities: list[Optional[float]],
) -> tuple[int, int, int]:
    tree = ET.parse(musicxml_path)
    root = tree.getroot()
    part = root.find("part")
    if part is None:
        return 0, 0, 0

    id_to_pitch: dict[str, int] = {}
    for mi in root.findall(".//part-list/score-part/midi-instrument"):
        mid_id = mi.get("id") or ""
        unp = mi.findtext("midi-unpitched")
        if unp and unp.strip().isdigit():
            id_to_pitch[mid_id] = int(unp.strip()) - 1

    ghosts_left = list(ghost_events)
    accents_left = list(accent_events)

    def _match_pitch(a: int, b: int | None) -> bool:
        if b is None:
            return True
        return a == b or canonical_pitch(a) == canonical_pitch(b)

    def _pop_ev(ev_list: list[tuple[float, int]], beat: float, pitch: int | None, tol: float = 0.11) -> bool:
        for i, (b, p) in enumerate(ev_list):
            if abs(b - beat) <= tol and _match_pitch(p, pitch):
                ev_list.pop(i)
                return True
        return False

    divisions = 1
    beats_per_bar = 4.0
    score_beat = 0.0
    n_ghost = n_accent = 0

    for m in part.findall("measure"):
        div_t = m.findtext("attributes/divisions")
        if div_t and div_t.strip().isdigit():
            divisions = max(1, int(div_t.strip()))
        bt1 = m.findtext("attributes/time/beats")
        bt2 = m.findtext("attributes/time/beat-type")
        if bt1 and bt2 and bt1.strip().isdigit() and bt2.strip().isdigit():
            beats_per_bar = int(bt1.strip()) * (4.0 / max(1, int(bt2.strip())))

        pos = last_pos = 0
        accented_pos: set[tuple[str, int]] = set()
        for ch in list(m):
            if ch.tag == "backup":
                pos = max(0, pos - int(ch.findtext("duration") or 0))
            elif ch.tag == "forward":
                pos += int(ch.findtext("duration") or 0)
            elif ch.tag == "note":
                is_chord = ch.find("chord") is not None
                is_rest = ch.find("rest") is not None
                dur = int(ch.findtext("duration") or 0)
                cur_pos = last_pos if is_chord else pos
                vc = (ch.findtext("voice") or "1").strip()
                if not is_rest:
                    beat = score_beat + (cur_pos / float(divisions))
                    inst_el = ch.find("instrument")
                    mp = id_to_pitch.get(inst_el.get("id") if inst_el is not None else "")
                    if _pop_ev(ghosts_left, beat, mp):
                        nh = ch.find("notehead")
                        if nh is None:
                            nh = ET.Element("notehead")
                            nh.text = "normal"
                            ins_i = next(
                                (i for i, sub in enumerate(list(ch)) if sub.tag in ("staff", "beam", "notations")),
                                len(list(ch)),
                            )
                            ch.insert(ins_i, nh)
                        nh.set("parentheses", "yes")
                        n_ghost += 1
                    if _pop_ev(accents_left, beat, mp) and (vc, cur_pos) not in accented_pos:
                        accented_pos.add((vc, cur_pos))
                        n_el = ch.find("notations")
                        if n_el is None:
                            n_el = ET.SubElement(ch, "notations")
                        art = n_el.find("articulations")
                        if art is None:
                            art = ET.SubElement(n_el, "articulations")
                        if art.find("accent") is None:
                            ET.SubElement(art, "accent")
                            n_accent += 1
                if not is_chord:
                    last_pos = pos
                    pos += dur
        score_beat += beats_per_bar

    measures = part.findall("measure")
    n_dyn = 0
    last_dyn: Optional[str] = None
    last_v: Optional[float] = None
    n_m = min(len(measures), len(measure_velocities))
    for mi in range(n_m):
        v = measure_velocities[mi]
        if v is None:
            continue
        if last_dyn is None:
            dt = _vel_to_dynamic(v)
            _insert_dynamic_in_measure(measures[mi], dt)
            last_dyn, last_v = dt, v
            n_dyn += 1
            continue
        fut = [x for x in measure_velocities[mi: min(n_m, mi + 3)] if x is not None]
        if len(fut) >= 2:
            favg = sum(fut) / len(fut)
            cand = _vel_to_dynamic(favg)
            if cand != last_dyn and last_v is not None and abs(favg - last_v) >= 10.0:
                _insert_dynamic_in_measure(measures[mi], cand)
                last_dyn, last_v = cand, favg
                n_dyn += 1

    tree.write(musicxml_path, encoding="utf-8", xml_declaration=True)
    return n_ghost, n_accent, n_dyn


def _parse_svg_and_pos(
    svg_files: list[Path],
    mpos_path: Path,
    spos_path: Path,
) -> tuple[list[dict], list[dict], list[dict]]:
    pages: list[dict] = []
    for p in svg_files:
        vb_w, vb_h = 2976.38, 4209.45
        try:
            head = p.read_text(encoding="utf-8", errors="ignore")[:1024]
            m = re.search(r'viewBox="([^"]+)"', head)
            if m:
                parts = [float(x) for x in m.group(1).split()]
                if len(parts) == 4:
                    vb_w, vb_h = parts[2], parts[3]
        except Exception:
            pass
        pages.append({"file": p.name, "w": vb_w, "h": vb_h})

    def _parse(pos_file: Path) -> list[dict]:
        if not pos_file.exists():
            return []
        root = ET.parse(pos_file).getroot()
        els: dict[str, dict] = {}
        for el in root.findall("./elements/element"):
            eid = el.get("id") or ""
            pg = int(el.get("page") or 0)
            if pg >= len(pages):
                continue
            pw, ph = pages[pg]["w"] * 10.0, pages[pg]["h"] * 10.0
            els[eid] = {
                "x": round(float(el.get("x") or 0) / pw * 100.0, 3),
                "y": round(float(el.get("y") or 0) / ph * 100.0, 3),
                "w": round(float(el.get("sx") or 0) / pw * 100.0, 3),
                "h": round(float(el.get("sy") or 0) / ph * 100.0, 3),
                "page": pg,
            }
        out = []
        for ev in root.findall("./events/event"):
            eid = ev.get("elid") or ""
            if eid not in els:
                continue
            rec = dict(els[eid])
            rec["pos_ms"] = int(ev.get("position") or 0)
            out.append(rec)
        out.sort(key=lambda d: d["pos_ms"])
        return out

    return pages, _parse(mpos_path), _parse(spos_path)


def write_midi_raw(hits: list[dict[str, Any]], out_path: Path, bpm: float = 120.0, name: str = "") -> Path:
    pm = pretty_midi.PrettyMIDI(initial_tempo=max(40.0, float(bpm)))
    ins = pretty_midi.Instrument(program=0, is_drum=True, name=name)
    for h in sorted(hits, key=lambda x: (x["time"], x["pitch"])):
        t = max(0.0, float(h["time"]))
        ins.notes.append(pretty_midi.Note(int(max(1, min(127, h["vel"]))), int(h["pitch"]), t, t + 0.10))
    pm.instruments.append(ins)
    pm.write(str(out_path))
    return out_path


def write_midi_quantized(
    hits: list[dict[str, Any]],
    grid: dict[str, Any],
    out_path: Path,
    name: str = "",
) -> Path:
    bpm = float(grid.get("bpm") or 120.0)
    time_sig = str(grid.get("time_sig") or "4/4")
    time_map = grid.get("time_map") or []
    num, den = (int(time_sig.split("/")[0]), int(time_sig.split("/")[1])) if "/" in time_sig else (4, 4)

    warped: list[pretty_midi.Note] = []
    for h in hits:
        ws = warp_audio_to_score(time_map, float(h["time"])) if time_map else max(0.0, float(h["time"]))
        warped.append(pretty_midi.Note(int(max(1, min(127, h["vel"]))), int(h["pitch"]), ws, ws + 0.10))
    cleaned = clean_drum_notes_for_engraving(warped, bpm)
    pm = pretty_midi.PrettyMIDI(initial_tempo=bpm)
    pm.time_signature_changes.append(pretty_midi.TimeSignature(num, den, 0.0))
    ins = pretty_midi.Instrument(program=0, is_drum=True, name=name)
    ins.notes = cleaned
    pm.instruments.append(ins)
    pm.write(str(out_path))
    return out_path


def render_drum_score(
    hits: list[dict[str, Any]],
    grid: dict[str, Any],
    out_dir: Path,
    title: str = "Drum Score",
    composer: str = "",
    write_pdf: bool = False,
    duration: float = 0.0,
) -> dict[str, Any]:
    """Render hits[] using grid (bpm, time_sig, offset_sec, time_map) to MusicXML/MSCZ/SVG (+ optional PDF)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    ms = find_musescore()
    if not ms:
        raise RuntimeError("Nie znaleziono MuseScore (mscore3 / mscore4).")

    bpm = float(grid.get("bpm") or 120.0)
    time_sig = str(grid.get("time_sig") or "4/4")
    offset_sec = float(grid.get("offset_sec") or 0.0)
    time_map = grid.get("time_map") or make_linear_time_map(max(duration, 10.0), bpm, time_sig, offset_sec)
    num, den = (int(time_sig.split("/")[0]), int(time_sig.split("/")[1])) if "/" in time_sig else (4, 4)
    beat_sec = 60.0 / max(40.0, bpm)
    bar_sec = num * (4.0 / max(1, den)) * beat_sec

    # Handle empty MIDI cleanly (4 bars of rests so score viewer still renders!)
    warped: list[pretty_midi.Note] = []
    ghost_b: list[tuple[float, int]] = []
    accent_b: list[tuple[float, int]] = []
    if hits:
        for h in sorted(hits, key=lambda x: (x["time"], x["pitch"])):
            ws = warp_audio_to_score(time_map, float(h["time"]))
            warped.append(pretty_midi.Note(int(max(1, min(127, h["vel"]))), int(h["pitch"]), ws, ws + 0.10))
            sb = ws / beat_sec
            s8 = round(sb * 2.0) / 2.0
            s16 = round(sb * 4.0) / 4.0
            q_sb = s8 if abs(sb - s8) <= 0.095 else s16
            if h.get("ghost"):
                ghost_b.append((q_sb, int(h["pitch"])))
            if h.get("accent"):
                accent_b.append((q_sb, int(h["pitch"])))
        clean = clean_drum_notes_for_engraving(warped, bpm)
    else:
        clean = []

    # Remove stale SVG pages from previous renders
    for old in out_dir.glob("score*.svg"):
        try:
            old.unlink()
        except Exception:
            pass

    xml_out = out_dir / "score.musicxml"
    mscz_out = out_dir / "score.mscz"
    pdf_out = out_dir / "score.pdf"

    with tempfile.TemporaryDirectory(prefix="ds_ms_") as td:
        tdp = Path(td)
        if clean:
            prep_mid = tdp / "prep.mid"
            pm = pretty_midi.PrettyMIDI(initial_tempo=bpm)
            pm.time_signature_changes.append(pretty_midi.TimeSignature(num, den, 0.0))
            d_i = pretty_midi.Instrument(program=0, is_drum=True, name="")
            d_i.notes = clean
            pm.instruments.append(d_i)
            pm.write(str(prep_mid))
            res = _run_mscore(ms, ["-o", str(xml_out), str(prep_mid)], tdp, timeout=90)
            if res.returncode != 0 or not xml_out.exists():
                raise RuntimeError(f"MuseScore błąd importu MIDI: {res.stderr.strip()[:200]}")
        else:
            # Build minimal valid blank percussion MusicXML on MIDI channel 10 (drumset!)
            n_bars = max(4, int(math.ceil(max(duration, bar_sec * 4) / bar_sec)))
            parts_xml = []
            for bi in range(1, n_bars + 1):
                attrs = (
                    f"<attributes><divisions>1</divisions><key><fifths>0</fifths></key>"
                    f"<time><beats>{num}</beats><beat-type>{den}</beat-type></time>"
                    f"<clef><sign>percussion</sign><line>2</line></clef></attributes>"
                    if bi == 1
                    else ""
                )
                parts_xml.append(f'<measure number="{bi}">{attrs}<note><rest measure="yes"/><duration>{num}</duration></note></measure>')
            xml_out.write_text(
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                '<score-partwise version="3.1"><part-list><score-part id="P1">'
                '<part-name print-object="no"></part-name>'
                '<score-instrument id="P1-I38"><instrument-name>Acoustic Snare</instrument-name></score-instrument>'
                '<midi-instrument id="P1-I38"><midi-channel>10</midi-channel><midi-program>1</midi-program>'
                '<midi-unpitched>39</midi-unpitched></midi-instrument>'
                '</score-part></part-list>'
                f'<part id="P1">{"".join(parts_xml)}</part></score-partwise>\n',
                encoding="utf-8",
            )

        _postprocess_drum_musicxml(xml_out, title=title, composer=composer, bpm=bpm)

        # Phrase dynamics directly from MIDI velocity averages per bar
        if clean:
            total_bars = max(1, int(math.ceil(max(n.end for n in clean) / bar_sec)))
            bar_vels: list[Optional[float]] = []
            for bi in range(total_bars):
                s0, s1 = bi * bar_sec, (bi + 1) * bar_sec
                vs = [n.velocity for n in clean if s0 <= n.start < s1]
                bar_vels.append(float(np.percentile(vs, 75)) if vs else None)
            ng, na, nd = _apply_drum_dynamics_xml(xml_out, ghost_b, accent_b, bar_vels)
        else:
            ng = na = nd = 0

        _run_mscore(ms, ["-o", str(mscz_out), str(xml_out)], tdp, timeout=60)
        src_for_export = mscz_out if mscz_out.is_file() else xml_out
        _run_mscore(ms, ["-o", str(out_dir / "score.svg"), str(src_for_export)], tdp, timeout=90)
        mpos_f = tdp / "score.mpos"
        spos_f = tdp / "score.spos"
        _run_mscore(ms, ["-o", str(mpos_f), str(src_for_export)], tdp, timeout=90)
        _run_mscore(ms, ["-o", str(spos_f), str(src_for_export)], tdp, timeout=90)
        if write_pdf:
            _run_mscore(ms, ["-o", str(pdf_out), str(src_for_export)], tdp, timeout=90)

        svgs = sorted(
            out_dir.glob("score*.svg"),
            key=lambda p: (
                int(p.stem.split("-")[-1]) if "-" in p.stem and p.stem.split("-")[-1].isdigit() else 1,
                p.name,
            ),
        )
        pages, mpos, spos = _parse_svg_and_pos(svgs, mpos_f, spos_f)

    for i, m in enumerate(mpos):
        s0 = m["pos_ms"] / 1000.0
        s1 = (mpos[i + 1]["pos_ms"] / 1000.0) if (i + 1 < len(mpos)) else (s0 + bar_sec)
        m["num"] = i + 1
        m["score_start"] = round(s0, 4)
        m["score_end"] = round(s1, 4)
        m["audio_start"] = round(invert_time_map(time_map, s0), 4)
        m["audio_end"] = round(invert_time_map(time_map, s1), 4)

    for s in spos:
        sc = s["pos_ms"] / 1000.0
        s["score_sec"] = round(sc, 4)
        s["audio_sec"] = round(invert_time_map(time_map, sc), 4)

    return {
        "svg_pages": pages,
        "mpos": mpos,
        "spos": spos,
        "xml_ghosts": ng,
        "xml_accents": na,
        "xml_dynamics": nd,
    }
