"""Compare independent MusicXML OMR results and combine clear note agreements."""

from __future__ import annotations

from collections import Counter
import copy
from fractions import Fraction
import xml.etree.ElementTree as ET
from typing import Any


def _child(element: ET.Element, name: str) -> ET.Element | None:
    return next(
        (item for item in element if item.tag.rsplit("}", 1)[-1] == name),
        None,
    )


def _child_text(element: ET.Element, name: str) -> str | None:
    child = _child(element, name)
    if child is None or child.text is None:
        return None
    return child.text.strip()


def _tag_name(element: ET.Element) -> str:
    return element.tag.rsplit("}", 1)[-1]


def _note_pitch(note: ET.Element) -> str:
    pitch = _child(note, "pitch")
    if pitch is None:
        return "rest" if _child(note, "rest") is not None else "unpitched"
    step = _child_text(pitch, "step") or "?"
    alter = _child_text(pitch, "alter") or "0"
    octave = _child_text(pitch, "octave") or "?"
    return f"{step}:{Fraction(alter)}:{octave}"


def _measure_data(
    root: ET.Element,
) -> tuple[
    dict[tuple[int, int], dict[str, Any]],
    list[dict[str, Any]],
    dict[str, Any],
]:
    measures_by_key: dict[tuple[int, int], dict[str, Any]] = {}
    rhythm_issues: list[dict[str, Any]] = []
    rhythm_checks: dict[str, Any] = {
        "checked": 0,
        "valid": 0,
        "invalid": 0,
        "skipped": 0,
        "skipReasons": {},
    }

    def skip_rhythm(reason: str) -> None:
        rhythm_checks["skipped"] += 1
        reasons = rhythm_checks["skipReasons"]
        reasons[reason] = reasons.get(reason, 0) + 1

    parts = [element for element in root if _tag_name(element) == "part"]
    for part_index, part in enumerate(parts, start=1):
        divisions = 1
        beats: str | None = None
        beat_type: str | None = None

        part_measures = [
            element for element in part
            if _tag_name(element) == "measure"
        ]
        for measure_index, measure in enumerate(part_measures, start=1):
            attributes = _child(measure, "attributes")
            if attributes is not None:
                new_divisions = _child_text(attributes, "divisions")
                if new_divisions is not None:
                    divisions = int(new_divisions)
                time = _child(attributes, "time")
                if time is not None:
                    beats = _child_text(time, "beats")
                    beat_type = _child_text(time, "beat-type")

            has_backup = any(
                _tag_name(item) in ("backup", "forward")
                for item in measure
            )
            events: list[dict[str, Any]] = []
            measure_ticks = 0
            voices: set[str] = set()

            for note in measure:
                if _tag_name(note) != "note":
                    continue
                if _child(note, "grace") is not None:
                    continue

                is_chord_tone = _child(note, "chord") is not None
                voice = _child_text(note, "voice")
                if voice:
                    voices.add(voice)

                duration_text = _child_text(note, "duration")
                duration = int(duration_text) if duration_text else 0
                if not is_chord_tone:
                    measure_ticks += duration
                duration_beats = Fraction(duration, divisions) if divisions > 0 else Fraction(0)
                pitch_token = _note_pitch(note)

                if is_chord_tone and events:
                    events[-1]["pitches"].append(pitch_token)
                    events[-1]["notes"].append(note)
                else:
                    events.append({
                        "pitches": [pitch_token],
                        "duration": duration_beats,
                        "notes": [note],
                        "parent": measure,
                    })

            key = (part_index, measure_index)
            if not has_backup and len(voices) <= 1:
                measures_by_key[key] = {
                    "number": measure.get("number", str(measure_index)),
                    "events": events,
                }

            if divisions <= 0:
                skip_rhythm("invalid divisions")
                continue
            if has_backup or len(voices) > 1:
                skip_rhythm("multiple voices")
                continue
            if measure.get("implicit") == "yes":
                skip_rhythm("pickup or implicit measure")
                continue
            if not beats or not beat_type:
                skip_rhythm("missing time signature")
                continue

            try:
                expected = sum(
                    (int(group) for group in beats.split("+")),
                    start=0,
                ) * Fraction(4, int(beat_type))
            except (ValueError, ZeroDivisionError):
                skip_rhythm("invalid time signature")
                continue

            actual = Fraction(measure_ticks, divisions)
            rhythm_checks["checked"] += 1
            if actual != expected:
                rhythm_checks["invalid"] += 1
                rhythm_issues.append({
                    "part": part_index,
                    "measure": measure.get("number", str(measure_index)),
                    "expectedBeats": str(expected),
                    "actualBeats": str(actual),
                })
            else:
                rhythm_checks["valid"] += 1

    return measures_by_key, rhythm_issues, rhythm_checks


def _event_signature(event: dict[str, Any]) -> tuple[tuple[str, ...], Fraction]:
    return tuple(sorted(event["pitches"])), event["duration"]


def _event_alignment_cost(
    first: dict[str, Any],
    second: dict[str, Any],
) -> Fraction:
    first_pitches = set(first["pitches"])
    second_pitches = set(second["pitches"])
    union_size = len(first_pitches | second_pitches)
    pitch_cost = (
        Fraction(9, 10)
        if not union_size
        else Fraction(9, 10)
        * Fraction(union_size - len(first_pitches & second_pitches), union_size)
    )
    duration_scale = max(first["duration"], second["duration"], Fraction(1, 4))
    duration_cost = min(
        Fraction(7, 20),
        Fraction(7, 20) * abs(first["duration"] - second["duration"]) / duration_scale,
    )
    return pitch_cost + duration_cost


def _align_event_indices(
    reference: dict[str, Any],
    candidate: dict[str, Any],
) -> list[tuple[int | None, int | None]] | None:
    """Align event sequences so inserted or omitted notes don't shift every comparison."""
    if reference["number"] != candidate["number"]:
        return None

    reference_events = reference["events"]
    candidate_events = candidate["events"]
    gap_cost = Fraction(1)
    costs = [
        [Fraction(0)] * (len(candidate_events) + 1)
        for _ in range(len(reference_events) + 1)
    ]
    steps: list[list[str | None]] = [
        [None] * (len(candidate_events) + 1)
        for _ in range(len(reference_events) + 1)
    ]
    for index in range(1, len(reference_events) + 1):
        costs[index][0] = gap_cost * index
        steps[index][0] = "reference"
    for index in range(1, len(candidate_events) + 1):
        costs[0][index] = gap_cost * index
        steps[0][index] = "candidate"

    for first_index, first_event in enumerate(reference_events, start=1):
        for second_index, second_event in enumerate(candidate_events, start=1):
            options = (
                (
                    costs[first_index - 1][second_index - 1]
                    + _event_alignment_cost(first_event, second_event),
                    "match",
                ),
                (costs[first_index - 1][second_index] + gap_cost, "reference"),
                (costs[first_index][second_index - 1] + gap_cost, "candidate"),
            )
            costs[first_index][second_index], steps[first_index][second_index] = min(
                options,
                key=lambda option: option[0],
            )

    aligned: list[tuple[int | None, int | None]] = []
    first_index = len(reference_events)
    second_index = len(candidate_events)
    while first_index or second_index:
        step = steps[first_index][second_index]
        if step == "match":
            aligned.append((first_index - 1, second_index - 1))
            first_index -= 1
            second_index -= 1
        elif step == "reference":
            aligned.append((first_index - 1, None))
            first_index -= 1
        else:
            aligned.append((None, second_index - 1))
            second_index -= 1
    aligned.reverse()
    return aligned


def _is_pitched(event: dict[str, Any]) -> bool:
    return bool(event["pitches"]) and all(
        pitch not in ("rest", "unpitched")
        for pitch in event["pitches"]
    )


def _has_tie(event: dict[str, Any]) -> bool:
    for note in event["notes"]:
        if any(_tag_name(item) == "tie" for item in note):
            return True
        notations = _child(note, "notations")
        if notations is not None and any(
            _tag_name(item) == "tied"
            for item in notations.iter()
            if item is not notations
        ):
            return True
    return False


_NOTE_CHILD_ORDER = (
    "chord",
    "pitch",
    "unpitched",
    "rest",
    "duration",
    "tie",
    "voice",
    "type",
    "dot",
    "accidental",
    "time-modification",
    "stem",
    "notehead",
    "staff",
    "beam",
    "notations",
    "lyric",
)


def _copy_note_components(
    target: ET.Element,
    source: ET.Element,
    names: set[str],
) -> None:
    for child in list(target):
        if _tag_name(child) in names:
            target.remove(child)

    for child in source:
        name = _tag_name(child)
        if name not in names:
            continue
        rank = _NOTE_CHILD_ORDER.index(name)
        insert_at = next(
            (
                index
                for index, existing in enumerate(target)
                if _tag_name(existing) in _NOTE_CHILD_ORDER
                and _NOTE_CHILD_ORDER.index(_tag_name(existing)) > rank
            ),
            len(target),
        )
        target.insert(insert_at, copy.deepcopy(child))


def _apply_event(
    target: dict[str, Any],
    source: dict[str, Any],
    copy_duration: bool,
) -> None:
    targets = list(target["notes"])
    sources = sorted(source["notes"], key=_note_pitch)
    components = {"pitch", "accidental"}
    if copy_duration:
        components.update({"duration", "type", "dot", "time-modification"})

    reusable = list(targets)
    target_notes = []
    added_notes = []
    for source_note in sources:
        target_note = next(
            (note for note in reusable if _note_pitch(note) == _note_pitch(source_note)),
            None,
        )
        if target_note is not None:
            reusable.remove(target_note)
        elif reusable:
            target_note = reusable.pop(0)
        else:
            target_note = copy.deepcopy(targets[0])
            for child in list(target_note):
                if _tag_name(child) in {"tie", "notations", "lyric"}:
                    target_note.remove(child)
            added_notes.append(target_note)

        _copy_note_components(target_note, source_note, components)
        target_notes.append(target_note)

    parent = target["parent"]
    parent_children = list(parent)
    insertion_index = max(parent_children.index(note) for note in targets) + 1
    for offset, note in enumerate(added_notes):
        parent.insert(insertion_index + offset, note)
    for note in reusable:
        parent.remove(note)

    for index, note in enumerate(target_notes):
        for child in list(note):
            if _tag_name(child) == "chord":
                note.remove(child)
        if index:
            note.insert(0, ET.Element("chord"))

    target["notes"] = target_notes
    target["pitches"] = [_note_pitch(note) for note in target_notes]


def _synthesize(
    parsed: dict[str, dict[str, Any]],
    engines: dict[str, dict[str, Any]],
) -> dict[str, Any] | None:
    if not parsed:
        return None

    base_engine = "audiveris" if "audiveris" in parsed else next(iter(parsed))
    base = parsed[base_engine]
    changed_note_events = 0
    agreed_note_events = 0
    pitch_corrections = 0
    rhythm_corrections = 0
    conflicting_note_events = 0
    unaligned_measures = 0
    contributing_engines: set[str] = set()

    for key, base_measure in base["measures"].items():
        aligned: dict[str, dict[str, Any]] = {}
        event_alignments: dict[str, dict[int, int]] = {}
        for name, data in parsed.items():
            candidate_measure = data["measures"].get(key)
            if candidate_measure is None:
                continue
            alignment = _align_event_indices(base_measure, candidate_measure)
            if alignment is None:
                continue
            aligned[name] = candidate_measure
            event_alignments[name] = {
                reference_index: candidate_index
                for reference_index, candidate_index in alignment
                if reference_index is not None and candidate_index is not None
            }
        if len(aligned) != len(parsed):
            unaligned_measures += 1
        if len(aligned) < 2:
            continue

        for event_index, base_event in enumerate(base_measure["events"]):
            if not _is_pitched(base_event):
                continue
            voters = {
                name: measure["events"][event_alignments[name][event_index]]
                for name, measure in aligned.items()
                if event_index in event_alignments[name]
                and _is_pitched(measure["events"][event_alignments[name][event_index]])
            }
            votes = Counter(_event_signature(event) for event in voters.values())
            if not votes:
                continue
            winning_signature, vote_count = votes.most_common(1)[0]
            threshold = len(voters) // 2 + 1
            if vote_count < threshold:
                conflicting_note_events += 1
                continue

            agreed_note_events += 1
            base_signature = _event_signature(base_event)
            if winning_signature == base_signature:
                continue

            source_name = next(
                name for name, event in voters.items()
                if _event_signature(event) == winning_signature
            )
            source_event = voters[source_name]
            duration_changed = winning_signature[1] != base_signature[1]
            chord_changed = len(winning_signature[0]) != len(base_signature[0])
            if (duration_changed or chord_changed) and any(
                _has_tie(event) for event in voters.values()
            ):
                conflicting_note_events += 1
                continue

            pitch_changed = winning_signature[0] != base_signature[0]
            _apply_event(base_event, source_event, duration_changed)
            changed_note_events += 1
            pitch_corrections += int(pitch_changed)
            rhythm_corrections += int(duration_changed)
            contributing_engines.update(
                name for name, event in voters.items()
                if _event_signature(event) == winning_signature
            )

    base_measure_keys = set(base["measures"])
    extra_measure_keys = set().union(
        *(data["measures"].keys() for data in parsed.values())
    ) - base_measure_keys
    unaligned_measures += len(extra_measure_keys)

    result = engines[base_engine]["result"]
    if changed_note_events:
        result = ET.tostring(base["root"], encoding="unicode")

    return {
        "engine": "combined",
        "baseEngine": base_engine,
        "result": result,
        "agreedNoteEvents": agreed_note_events,
        "changedNoteEvents": changed_note_events,
        "pitchCorrections": pitch_corrections,
        "rhythmCorrections": rhythm_corrections,
        "conflictingNoteEvents": conflicting_note_events,
        "unalignedMeasures": unaligned_measures,
        "contributingEngines": sorted(contributing_engines),
    }


def compare_engine_results(engines: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Compare completed results by aligned note groups and synthesize clear agreements."""
    parsed: dict[str, dict[str, Any]] = {}
    for name, result in engines.items():
        if result.get("status") != "done" or not result.get("result"):
            continue
        try:
            root = ET.fromstring(result["result"])
        except ET.ParseError as exc:
            result["status"] = "error"
            result["error"] = f"Engine returned invalid MusicXML: {exc}"
            continue
        if _tag_name(root) != "score-partwise":
            result["status"] = "error"
            result["error"] = "Engine result is not partwise MusicXML."
            continue
        try:
            measures, issues, checks = _measure_data(root)
            parsed[name] = {
                "root": root,
                "measures": measures,
                "rhythmIssues": issues,
                "rhythmChecks": checks,
            }
        except (ValueError, ZeroDivisionError) as exc:
            result["status"] = "error"
            result["error"] = f"Could not compare MusicXML measures: {exc}"

    pairwise: list[dict[str, Any]] = []
    names = list(parsed)
    for index, first in enumerate(names):
        for second in names[index + 1:]:
            first_measures = parsed[first]["measures"]
            second_measures = parsed[second]["measures"]
            common = first_measures.keys() & second_measures.keys()
            pair = {
                "first": first,
                "second": second,
                "comparableMeasures": 0,
                "fullyMatchingMeasures": 0,
                "measuresWithDifferences": 0,
                "unalignedMeasures": 0,
                "unmatchedMeasures": len(first_measures.keys() ^ second_measures.keys()),
                "comparedNoteGroups": 0,
                "matchingPitchGroups": 0,
                "differentPitchGroups": 0,
                "matchingDurations": 0,
                "differentDurations": 0,
                "unmatchedNoteGroups": 0,
            }
            for key in common:
                first_measure = first_measures[key]
                second_measure = second_measures[key]
                alignment = _align_event_indices(first_measure, second_measure)
                if alignment is None:
                    pair["unalignedMeasures"] += 1
                    continue

                pair["comparableMeasures"] += 1
                measure_differs = False
                for first_index, second_index in alignment:
                    if first_index is None or second_index is None:
                        pair["unmatchedNoteGroups"] += 1
                        measure_differs = True
                        continue
                    first_event = first_measure["events"][first_index]
                    second_event = second_measure["events"][second_index]
                    pair["comparedNoteGroups"] += 1
                    same_pitch = tuple(sorted(first_event["pitches"])) == tuple(
                        sorted(second_event["pitches"])
                    )
                    same_duration = first_event["duration"] == second_event["duration"]
                    pair["matchingPitchGroups" if same_pitch else "differentPitchGroups"] += 1
                    pair["matchingDurations" if same_duration else "differentDurations"] += 1
                    measure_differs |= not (same_pitch and same_duration)
                pair[
                    "measuresWithDifferences" if measure_differs else "fullyMatchingMeasures"
                ] += 1
            pairwise.append(pair)

    synthesis = _synthesize(parsed, engines)
    return {
        "pairwise": pairwise,
        "rhythmIssues": [
            {"engine": name, **issue}
            for name, data in parsed.items()
            for issue in data["rhythmIssues"]
        ],
        "rhythmChecks": {
            name: data["rhythmChecks"]
            for name, data in parsed.items()
        },
        "synthesis": synthesis,
    }
