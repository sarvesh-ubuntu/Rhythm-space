import unittest
import xml.etree.ElementTree as ET

from omr_consensus import compare_engine_results


def musicxml(note_events: str, measure_number: str = "1") -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
  <part id="P1">
    <measure number="{measure_number}">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      {note_events}
    </measure>
  </part>
</score-partwise>"""


def note(step: str, duration: int = 4, extra: str = "") -> str:
    return (
        f"<note>{extra}<pitch><step>{step}</step><octave>4</octave></pitch>"
        f"<duration>{duration}</duration></note>"
    )


class CompareEngineResultsTests(unittest.TestCase):
    def test_note_level_comparison_counts_agreements(self) -> None:
        xml = musicxml(note("C") + note("D") + note("E") + note("F"))
        results = {
            "audiveris": {"status": "done", "result": xml},
            "homr": {"status": "done", "result": xml},
        }

        comparison = compare_engine_results(results)

        pair = comparison["pairwise"][0]
        self.assertEqual(pair["comparableMeasures"], 1)
        self.assertEqual(pair["fullyMatchingMeasures"], 1)
        self.assertEqual(pair["comparedNoteGroups"], 4)
        self.assertEqual(pair["matchingPitchGroups"], 4)
        self.assertEqual(pair["differentPitchGroups"], 0)
        self.assertEqual(comparison["rhythmIssues"], [])

    def test_two_engine_agreement_corrects_primary_pitch(self) -> None:
        primary = musicxml(note("C") + note("G") + note("E") + note("F"))
        agreed = musicxml(note("C") + note("D") + note("E") + note("F"))
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": agreed},
            "homr": {"status": "done", "result": agreed},
        }

        comparison = compare_engine_results(results)
        synthesis = comparison["synthesis"]
        synthesized_root = ET.fromstring(synthesis["result"])
        steps = [
            element.text
            for element in synthesized_root.iter()
            if element.tag == "step"
        ]

        self.assertEqual(steps, ["C", "D", "E", "F"])
        self.assertEqual(synthesis["baseEngine"], "audiveris")
        self.assertEqual(synthesis["pitchCorrections"], 1)
        self.assertEqual(synthesis["changedNoteEvents"], 1)

    def test_two_engine_agreement_corrects_primary_duration(self) -> None:
        primary = musicxml(
            '<note><pitch><step>C</step><octave>4</octave></pitch>'
            '<duration>2</duration><type>eighth</type></note>'
        )
        agreed = musicxml(
            '<note><pitch><step>C</step><octave>4</octave></pitch>'
            '<duration>4</duration><type>quarter</type></note>'
        )
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": agreed},
            "homr": {"status": "done", "result": agreed},
        }

        synthesis = compare_engine_results(results)["synthesis"]
        synthesized_root = ET.fromstring(synthesis["result"])
        synthesized_note = next(synthesized_root.iter("note"))

        self.assertEqual(synthesized_note.findtext("duration"), "4")
        self.assertEqual(synthesized_note.findtext("type"), "quarter")
        self.assertEqual(synthesis["rhythmCorrections"], 1)

    def test_two_engine_agreement_can_correct_a_double_stop(self) -> None:
        primary = musicxml(
            note("C") + note("D", extra="<chord/>") + note("E") + note("F")
        )
        agreed = musicxml(note("C") + note("E") + note("F"))
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": agreed},
            "homr": {"status": "done", "result": agreed},
        }

        synthesis = compare_engine_results(results)["synthesis"]
        synthesized_root = ET.fromstring(synthesis["result"])
        first_event = list(synthesized_root.iter("measure"))[0]
        notes = list(first_event.iter("note"))

        self.assertEqual([note.findtext("pitch/step") for note in notes], ["C", "E", "F"])
        self.assertIsNone(notes[1].find("chord"))
        self.assertEqual(synthesis["pitchCorrections"], 1)

    def test_two_engine_agreement_can_add_a_double_stop(self) -> None:
        primary = musicxml(note("C") + note("E") + note("F"))
        agreed = musicxml(
            note("C") + note("D", extra="<chord/>") + note("E") + note("F")
        )
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": agreed},
            "homr": {"status": "done", "result": agreed},
        }

        synthesis = compare_engine_results(results)["synthesis"]
        synthesized_root = ET.fromstring(synthesis["result"])
        notes = list(synthesized_root.iter("note"))

        self.assertEqual([note.findtext("pitch/step") for note in notes], ["C", "D", "E", "F"])
        self.assertIsNotNone(notes[1].find("chord"))
        self.assertEqual(synthesis["pitchCorrections"], 1)

    def test_comparison_aligns_notes_after_an_inserted_event(self) -> None:
        original = musicxml(note("C") + note("D") + note("E") + note("F"))
        with_inserted_note = musicxml(
            note("C") + note("G") + note("D") + note("E") + note("F")
        )
        comparison = compare_engine_results({
            "audiveris": {"status": "done", "result": original},
            "homr": {"status": "done", "result": with_inserted_note},
        })

        pair = comparison["pairwise"][0]
        self.assertEqual(pair["comparableMeasures"], 1)
        self.assertEqual(pair["matchingPitchGroups"], 4)
        self.assertEqual(pair["differentPitchGroups"], 0)
        self.assertEqual(pair["unmatchedNoteGroups"], 1)

    def test_pairwise_report_shows_note_level_disagreements(self) -> None:
        single_notes = musicxml(note("C") + note("D") + note("E") + note("F"))
        double_stop = musicxml(
            note("C") + note("D", extra="<chord/>") + note("E") + note("F")
        )
        results = {
            "audiveris": {"status": "done", "result": single_notes},
            "oemer": {"status": "done", "result": double_stop},
            "homr": {"status": "done", "result": single_notes.replace("<step>E</step>", "<step>G</step>")},
        }

        comparison = compare_engine_results(results)

        audiveris_oemer = comparison["pairwise"][0]
        self.assertEqual(audiveris_oemer["comparableMeasures"], 1)
        self.assertEqual(audiveris_oemer["unmatchedNoteGroups"], 1)
        audiveris_homr = comparison["pairwise"][1]
        self.assertEqual(audiveris_homr["comparedNoteGroups"], 4)
        self.assertEqual(audiveris_homr["matchingPitchGroups"], 3)
        self.assertEqual(audiveris_homr["differentPitchGroups"], 1)

    def test_two_disagreeing_engines_do_not_change_primary(self) -> None:
        primary = musicxml(note("C") + note("D") + note("E") + note("F"))
        oemer = musicxml(note("C") + note("G") + note("E") + note("F"))
        homr = musicxml(note("C") + note("A") + note("E") + note("F"))
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": oemer},
            "homr": {"status": "done", "result": homr},
        }

        synthesis = compare_engine_results(results)["synthesis"]

        self.assertEqual(synthesis["result"], primary)
        self.assertEqual(synthesis["changedNoteEvents"], 0)
        self.assertEqual(synthesis["conflictingNoteEvents"], 1)

    def test_measure_labels_must_match_before_combining(self) -> None:
        primary = musicxml(note("C") + note("G") + note("E") + note("F"), "1")
        agreed = musicxml(note("C") + note("D") + note("E") + note("F"), "2")
        results = {
            "audiveris": {"status": "done", "result": primary},
            "oemer": {"status": "done", "result": agreed},
            "homr": {"status": "done", "result": agreed},
        }

        comparison = compare_engine_results(results)

        self.assertEqual(comparison["synthesis"]["result"], primary)
        self.assertEqual(comparison["synthesis"]["unalignedMeasures"], 1)
        self.assertEqual(comparison["pairwise"][0]["unalignedMeasures"], 1)

    def test_rhythm_mismatch_is_reported_without_discarding_engine(self) -> None:
        xml = musicxml(note("C") + note("D") + note("E"))
        results = {"audiveris": {"status": "done", "result": xml}}

        comparison = compare_engine_results(results)

        self.assertEqual(results["audiveris"]["status"], "done")
        self.assertEqual(comparison["rhythmIssues"], [{
            "engine": "audiveris",
            "part": 1,
            "measure": "1",
            "expectedBeats": "4",
            "actualBeats": "3",
        }])

    def test_rhythm_skips_explain_why_measures_were_not_checked(self) -> None:
        xml = """<score-partwise><part id="P1"><measure number="1">
        <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
        </measure></part></score-partwise>"""
        comparison = compare_engine_results({
            "audiveris": {"status": "done", "result": xml},
        })

        self.assertEqual(
            comparison["rhythmChecks"]["audiveris"]["skipReasons"],
            {"missing time signature": 1},
        )

    def test_polyphonic_measure_is_not_compared_as_one_linear_voice(self) -> None:
        xml = musicxml(
            note("C") + "<backup><duration>16</duration></backup>" + note("E")
        )
        results = {
            "audiveris": {"status": "done", "result": xml},
            "homr": {"status": "done", "result": xml},
        }

        comparison = compare_engine_results(results)

        self.assertEqual(comparison["pairwise"][0]["comparableMeasures"], 0)
        self.assertEqual(comparison["rhythmIssues"], [])

    def test_invalid_engine_xml_becomes_an_explicit_error(self) -> None:
        results = {"homr": {"status": "done", "result": "<score-partwise>"}}

        compare_engine_results(results)

        self.assertEqual(results["homr"]["status"], "error")
        self.assertIn("invalid MusicXML", results["homr"]["error"])


if __name__ == "__main__":
    unittest.main()
