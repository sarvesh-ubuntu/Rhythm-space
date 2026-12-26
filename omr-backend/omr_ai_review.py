from __future__ import annotations

import os
import xml.etree.ElementTree as ET
from dataclasses import asdict, dataclass, field
from typing import Any

AI_REVIEW_ENABLED = os.environ.get("OMR_AI_REVIEW_ENABLED", "0").strip() not in ("", "0", "false", "no")
AI_MAX_ITERATIONS = max(1, int(os.environ.get("OMR_AI_MAX_ITERATIONS", "2")))
AUTO_APPLY_THRESHOLD = float(os.environ.get("OMR_AI_AUTO_THRESHOLD", "0.85"))


@dataclass
class AIReviewFlag:
    part: int
    measure: str
    note_index: int | None
    kind: str
    description: str
    action: str  # "auto" | "recheck" | "manual"
    corrected_pitch: str | None = None
    corrected_duration: str | None = None
    confidence: float = 1.0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class AIReviewResult:
    status: str  # "disabled" | "skipped" | "done" | "error"
    flags: list[AIReviewFlag] = field(default_factory=list)
    corrected_xml: str | None = None
    iterations: int = 0
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["flags"] = [f.to_dict() for f in self.flags]
        return d


def _run_model(xml: str, issues: list[dict[str, Any]], iteration: int) -> list[AIReviewFlag]:
    # Stub: surface consensus rhythm issues as manual-review flags until a real model is wired.
    return [
        AIReviewFlag(
            part=int(issue.get("part", 1)),
            measure=str(issue.get("measure", "?")),
            note_index=None,
            kind="rhythm-overflow" if issue.get("actualBeats", "0") > issue.get("expectedBeats", "0") else "rhythm-underflow",
            description=f"Measure {issue['measure']} (part {issue['part']}): expected {issue['expectedBeats']} beats, got {issue['actualBeats']}.",
            action="manual",
            confidence=1.0,
        )
        for issue in issues
    ]


def _apply_auto_corrections(xml: str, flags: list[AIReviewFlag]) -> tuple[str, list[AIReviewFlag]]:
    auto_flags = [f for f in flags if f.action in ("auto", "recheck") and f.confidence >= AUTO_APPLY_THRESHOLD]
    if not auto_flags:
        return xml, flags

    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return xml, flags

    parts = [el for el in root if el.tag.rsplit("}", 1)[-1] == "part"]
    applied: set[int] = set()

    for flag in auto_flags:
        p_idx = flag.part - 1
        if not (0 <= p_idx < len(parts)) or flag.note_index is None or not flag.corrected_pitch:
            continue

        pitch_parts = flag.corrected_pitch.split(":")
        if len(pitch_parts) != 3:
            continue

        m_el = next(
            (m for m in parts[p_idx] if m.tag.rsplit("}", 1)[-1] == "measure" and m.get("number") == flag.measure),
            None,
        )
        if m_el is None:
            continue

        notes = [el for el in m_el if el.tag.rsplit("}", 1)[-1] == "note"]
        if flag.note_index >= len(notes):
            continue

        pitch_el = next((c for c in notes[flag.note_index] if c.tag.rsplit("}", 1)[-1] == "pitch"), None)
        if pitch_el is None:
            continue

        step, alter, octave = pitch_parts
        pitch_map = {"step": step, "alter": alter, "octave": octave}
        for child in pitch_el:
            tag = child.tag.rsplit("}", 1)[-1]
            if tag in pitch_map:
                child.text = pitch_map[tag]
        applied.add(id(flag))

    if not applied:
        return xml, flags

    return ET.tostring(root, encoding="unicode"), [f for f in flags if id(f) not in applied]


def review_omr_result(musicxml: str, rhythm_issues: list[dict[str, Any]] | None = None) -> AIReviewResult:
    if not AI_REVIEW_ENABLED:
        return AIReviewResult(status="disabled")
    if not musicxml or not musicxml.strip():
        return AIReviewResult(status="skipped", error="Empty MusicXML; nothing to review.")

    issues = rhythm_issues or []
    cur_xml = musicxml
    all_flags: list[AIReviewFlag] = []
    iters = 0
    recheck = True

    try:
        while recheck and iters < AI_MAX_ITERATIONS:
            raw = _run_model(cur_xml, issues, iteration=iters)
            iters += 1

            for f in raw:
                if f.action in ("auto", "recheck") and f.confidence < AUTO_APPLY_THRESHOLD:
                    f.action = "manual"

            cur_xml, raw = _apply_auto_corrections(cur_xml, raw)
            all_flags.extend(raw)
            recheck = any(f.action == "recheck" and f.confidence >= AUTO_APPLY_THRESHOLD for f in raw)

        return AIReviewResult(
            status="done",
            flags=all_flags,
            corrected_xml=cur_xml if cur_xml != musicxml else None,
            iterations=iters,
        )
    except Exception as exc:
        return AIReviewResult(status="error", error=str(exc), iterations=iters)
