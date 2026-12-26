/**
 * Rhythm Space — Second Chair AI Assistant
 * Context-aware composition, continuation, editing, touch-up, and autocorrect.
 * Works offline out-of-the-box with a built-in music-theory engine, and
 * optionally connects to an LLM provider (Server Proxy, Gemini, or OpenAI).
 */
(function (global) {
  'use strict';

  const SETTINGS_KEY = 'rymspace.secondChair.settings.v1';

  const DEFAULT_SETTINGS = {
    provider: 'local', // 'local' | 'server' | 'gemini' | 'openai'
    apiKey: '',
    model: '',
    endpoint: 'https://api.openai.com/v1/chat/completions'
  };

  // Scale intervals (semitones from tonic)
  const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11];
  const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10];

  const KEY_ROOT_SEMITONE = {
    'C': 0, 'G': 7, 'D': 2, 'A': 9, 'E': 4, 'B': 11, 'F#': 6, 'C#': 1,
    'F': 5, 'Bb': 10, 'Eb': 3, 'Ab': 8, 'Db': 1, 'Gb': 6, 'Cb': 11,
    'Am': 9, 'Em': 4, 'Bm': 11, 'F#m': 6, 'C#m': 1, 'G#m': 8, 'D#m': 3, 'A#m': 10,
    'Dm': 2, 'Gm': 7, 'Cm': 0, 'Fm': 5, 'Bbm': 10, 'Ebm': 3, 'Abm': 8
  };

  const LETTER_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  const GREEDY_DURS = [
    ['whole-dotted', 6],
    ['whole', 4],
    ['half-dotted', 3],
    ['half', 2],
    ['quarter-dotted', 1.5],
    ['quarter', 1],
    ['eighth-dotted', 0.75],
    ['eighth', 0.5],
    ['sixteenth-dotted', 0.375],
    ['sixteenth', 0.25],
    ['thirty-second', 0.125]
  ];

  function uid() {
    return Date.now() + Math.random();
  }

  function getEngine() {
    return global.MusicEngine || null;
  }

  function beatOf(evOrDur) {
    const E = getEngine();
    if (E && typeof E.beatOf === 'function') return E.beatOf(evOrDur);
    const map = {
      'whole': 4, 'whole-dotted': 6,
      'half': 2, 'half-dotted': 3,
      'quarter': 1, 'quarter-dotted': 1.5, 'quarter-triplet': 1 / 3,
      'eighth': 0.5, 'eighth-dotted': 0.75,
      'sixteenth': 0.25, 'sixteenth-dotted': 0.375,
      'thirty-second': 0.125, 'thirty-second-dotted': 0.1875
    };
    if (evOrDur && typeof evOrDur === 'object') {
      if (evOrDur.grace) return 0;
      return map[evOrDur.duration] ?? 0;
    }
    return map[evOrDur] ?? 0;
  }

  function expectedMeasureBeats(timeSig) {
    const E = getEngine();
    if (E && typeof E.measureBeats === 'function') return E.measureBeats(timeSig || '4/4');
    const [num, den] = String(timeSig || '4/4').split('/').map(Number);
    if (!num || !den) return 4;
    return num * (4 / den);
  }

  function isAttr(ev) {
    const E = getEngine();
    if (E && typeof E.isAttr === 'function') return E.isAttr(ev);
    return !ev || (ev.type !== 'note' && ev.type !== 'rest');
  }

  function noteToChrom(pitch, acc, octave) {
    const E = getEngine();
    if (E && typeof E.noteToChrom === 'function') return E.noteToChrom(pitch, acc || null, octave);
    const base = LETTER_SEMITONE[pitch] ?? 0;
    const off = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
    return (octave + 1) * 12 + base + off;
  }

  function chromToPitchForKey(chrom, key) {
    const isFlatKey = /^(F|Bb|Eb|Ab|Db|Gb|Cb|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)$/.test(key || 'C');
    const sharpNames = [['C', null], ['C', '#'], ['D', null], ['D', '#'], ['E', null], ['F', null], ['F', '#'], ['G', null], ['G', '#'], ['A', null], ['A', '#'], ['B', null]];
    const flatNames  = [['C', null], ['D', 'b'], ['D', null], ['E', 'b'], ['E', null], ['F', null], ['G', 'b'], ['G', null], ['A', 'b'], ['A', null], ['B', 'b'], ['B', null]];
    const table = isFlatKey ? flatNames : sharpNames;
    const norm = Math.max(12, Math.min(108, Math.round(chrom)));
    const oct = Math.floor(norm / 12) - 1;
    const pc = ((norm % 12) + 12) % 12;
    const [pitch, acc] = table[pc];
    return { pitch, accidental: acc, octave: oct };
  }

  function keyScaleChroms(key, lowOct = 3, highOct = 6) {
    const k = key || 'C';
    const isMinor = k.endsWith('m');
    const root = KEY_ROOT_SEMITONE[k] ?? 0;
    const intervals = isMinor ? MINOR_INTERVALS : MAJOR_INTERVALS;
    const out = [];
    for (let oct = lowOct; oct <= highOct; oct++) {
      for (const iv of intervals) {
        out.push((oct + 1) * 12 + ((root + iv) % 12));
      }
    }
    return out.sort((a, b) => a - b);
  }

  function makeNoteEvent(pitch, accidental, octave, duration, extra = {}) {
    const p = { pitch, accidental: accidental || null, octave, accExplicit: Boolean(accidental) };
    return {
      _id: uid(),
      type: 'note',
      pitch,
      octave,
      duration: duration || 'quarter',
      accidental: accidental || null,
      accExplicit: Boolean(accidental),
      pitches: [p],
      ...extra
    };
  }

  function makeChordEvent(pitchObjs, duration, extra = {}) {
    const primary = pitchObjs[0];
    return {
      _id: uid(),
      type: 'note',
      pitch: primary.pitch,
      octave: primary.octave,
      duration: duration || 'quarter',
      accidental: primary.accidental || null,
      accExplicit: Boolean(primary.accidental),
      pitches: pitchObjs.map(pt => ({
        pitch: pt.pitch,
        accidental: pt.accidental || null,
        octave: pt.octave,
        accExplicit: Boolean(pt.accidental)
      })),
      ...extra
    };
  }

  function makeRestEvent(duration) {
    return { _id: uid(), type: 'rest', duration: duration || 'quarter' };
  }

  function decomposeBeatsToDurations(beats) {
    const out = [];
    let rem = Math.round(beats * 1000) / 1000;
    for (const [dur, val] of GREEDY_DURS) {
      while (rem >= val - 0.001) {
        out.push(dur);
        rem = Math.round((rem - val) * 1000) / 1000;
      }
    }
    return out;
  }

  // ── Measure Grouping Helper ─────────────────────────────────────────────────

  function groupPartMeasures(part) {
    const E = getEngine();
    if (E && typeof E.buildMeasures === 'function') {
      try {
        const ms = E.buildMeasures(part.notes || [], {
          clef: part.clef || 'treble',
          key: part.key || 'C',
          currentTimeSig: part.timeSig || '4/4',
          category: part.category || 'struck-strings'
        });
        return ms.map((m, idx) => {
          let totalBeats = 0;
          const noteEvents = [];
          for (const item of m.events || []) {
            const ev = item.ev || item;
            if (!isAttr(ev)) {
              totalBeats += beatOf(ev);
              noteEvents.push({ ev, index: item.index });
            }
          }
          const ts = m.timeSig || part.timeSig || '4/4';
          return {
            measureNumber: idx + 1,
            timeSig: ts,
            key: m.key || part.key || 'C',
            expectedBeats: expectedMeasureBeats(ts),
            actualBeats: Math.round(totalBeats * 1000) / 1000,
            events: noteEvents
          };
        });
      } catch (_) {
        // Fallback if MusicEngine.buildMeasures isn't available or throws
      }
    }

    const expected = expectedMeasureBeats(part.timeSig || '4/4');
    const measures = [];
    let cur = { measureNumber: 1, timeSig: part.timeSig || '4/4', key: part.key || 'C', expectedBeats: expected, actualBeats: 0, events: [] };
    (part.notes || []).forEach((ev, index) => {
      if (isAttr(ev)) return;
      const b = beatOf(ev);
      if (cur.actualBeats + b > cur.expectedBeats + 0.001 && cur.events.length > 0) {
        measures.push(cur);
        cur = { measureNumber: measures.length + 1, timeSig: part.timeSig || '4/4', key: part.key || 'C', expectedBeats: expected, actualBeats: 0, events: [] };
      }
      cur.events.push({ ev, index });
      cur.actualBeats = Math.round((cur.actualBeats + b) * 1000) / 1000;
      if (Math.abs(cur.actualBeats - cur.expectedBeats) < 0.001) {
        measures.push(cur);
        cur = { measureNumber: measures.length + 1, timeSig: part.timeSig || '4/4', key: part.key || 'C', expectedBeats: expected, actualBeats: 0, events: [] };
      }
    });
    if (cur.events.length > 0) measures.push(cur);
    return measures;
  }

  // ── Score Analyzer ──────────────────────────────────────────────────────────

  function analyzeScore(state) {
    const parts = state.parts || [];
    const activePartIdx = state.activePart || 0;
    const ap = parts[activePartIdx] || parts[0] || { name: 'Piano', category: 'struck-strings', clef: 'treble', key: 'C', timeSig: '4/4', notes: [] };

    let totalPlayable = 0;
    let totalNotes = 0;
    let totalRests = 0;
    for (const p of parts) {
      for (const ev of p.notes || []) {
        if (ev.type === 'note') { totalNotes++; totalPlayable++; }
        else if (ev.type === 'rest') { totalRests++; totalPlayable++; }
      }
    }

    const isBlank = totalPlayable === 0;
    const measures = groupPartMeasures(ap);
    const noteEvents = (ap.notes || []).filter(e => e.type === 'note');
    const chroms = [];
    const durs = {};
    let hasChords = false;
    let hasSlurs = (ap.slurs && ap.slurs.length > 0);
    let hasDynamics = (ap.notes || []).some(e => e.type === 'dynamic' || e.dynamic);

    for (const ev of noteEvents) {
      durs[ev.duration] = (durs[ev.duration] || 0) + 1;
      const plist = ev.pitches && ev.pitches.length ? ev.pitches : [ev];
      if (plist.length > 1) hasChords = true;
      for (const pt of plist) {
        chroms.push(noteToChrom(pt.pitch, pt.accidental, pt.octave));
      }
    }

    let minChrom = chroms.length ? Math.min(...chroms) : null;
    let maxChrom = chroms.length ? Math.max(...chroms) : null;
    const avgChrom = chroms.length ? Math.round(chroms.reduce((a, b) => a + b, 0) / chroms.length) : 60;

    // Extract recent rhythmic motif (last up to 8 playable events)
    const recentEvents = (ap.notes || []).filter(e => e.type === 'note' || e.type === 'rest').slice(-8);
    const recentDurations = recentEvents.map(e => e.duration || 'quarter');

    // Determine dominant feel
    let styleHint = 'melodic';
    if (ap.timeSig === '3/4') styleHint = 'waltz / triple-meter';
    else if (ap.timeSig === '6/8' || ap.timeSig === '9/8' || ap.timeSig === '12/8') styleHint = 'compound / lilting';
    else if (hasChords) styleHint = 'harmonic / chordal';
    else if ((durs['eighth'] || 0) + (durs['sixteenth'] || 0) > noteEvents.length * 0.55) styleHint = 'flowing / rhythmic';

    return {
      isBlank,
      partCount: parts.length,
      activePartName: ap.name || 'Part 1',
      category: ap.category || 'struck-strings',
      clef: ap.clef || 'treble',
      key: ap.key || 'C',
      timeSig: ap.timeSig || '4/4',
      bpm: state.bpm || 120,
      totalNotes,
      totalRests,
      measureCount: measures.length,
      measures,
      minChrom,
      maxChrom,
      avgChrom,
      recentDurations,
      hasChords,
      hasSlurs,
      hasDynamics,
      styleHint
    };
  }

  // ── Autocorrect / Diagnostics ───────────────────────────────────────────────

  function diagnoseScore(state, checkPlayabilityFn) {
    const parts = state.parts || [];
    const issues = [];

    parts.forEach((part, partIdx) => {
      const measures = groupPartMeasures(part);
      measures.forEach(m => {
        const diff = Math.round((m.expectedBeats - m.actualBeats) * 1000) / 1000;
        if (diff > 0.05) {
          issues.push({
            id: `under_${partIdx}_${m.measureNumber}`,
            partIdx,
            partName: part.name || `Part ${partIdx + 1}`,
            measureNumber: m.measureNumber,
            kind: 'rhythm-underflow',
            severity: 'warning',
            message: `${part.name || 'Part ' + (partIdx + 1)} M${m.measureNumber}: ${m.actualBeats}/${m.expectedBeats} beats (${diff} short)`,
            fixLabel: 'Pad rests',
            data: { missingBeats: diff, lastEventIndex: m.events.length ? m.events[m.events.length - 1].index : (part.notes || []).length - 1 }
          });
        } else if (diff < -0.05) {
          issues.push({
            id: `over_${partIdx}_${m.measureNumber}`,
            partIdx,
            partName: part.name || `Part ${partIdx + 1}`,
            measureNumber: m.measureNumber,
            kind: 'rhythm-overflow',
            severity: 'error',
            message: `${part.name || 'Part ' + (partIdx + 1)} M${m.measureNumber}: ${m.actualBeats}/${m.expectedBeats} beats (${Math.abs(diff)} over)`,
            fixLabel: 'Trim fit',
            data: { overflowBeats: Math.abs(diff), events: m.events }
          });
        }
      });

      // Playability / range checks
      if (typeof checkPlayabilityFn === 'function') {
        (part.notes || []).forEach((ev, evIdx) => {
          if (ev.type !== 'note') return;
          const res = checkPlayabilityFn(part, ev, parts);
          if (res && (res.type === 'unplayable_low' || res.type === 'unplayable_high')) {
            issues.push({
              id: `range_${partIdx}_${evIdx}`,
              partIdx,
              partName: part.name || `Part ${partIdx + 1}`,
              kind: res.type,
              severity: 'error',
              message: `${part.name || 'Part ' + (partIdx + 1)}: ${res.msg}`,
              fixLabel: 'Octave fix',
              data: { evIdx, direction: res.type === 'unplayable_low' ? 1 : -1 }
            });
          }
        });
      }
    });

    return issues;
  }

  function applyIssueFix(state, issue) {
    const part = state.parts[issue.partIdx];
    if (!part) return false;

    if (issue.kind === 'rhythm-underflow') {
      const restDurs = decomposeBeatsToDurations(issue.data.missingBeats);
      if (!restDurs.length) return false;
      const insertAt = Math.min(part.notes.length, (issue.data.lastEventIndex ?? part.notes.length - 1) + 1);
      const rests = restDurs.map(d => makeRestEvent(d));
      part.notes.splice(insertAt, 0, ...rests);
      part.cursor = Math.min(part.notes.length, insertAt + rests.length);
      return true;
    }

    if (issue.kind === 'rhythm-overflow') {
      const evs = issue.data.events || [];
      if (!evs.length) return false;
      // Shorten or trim trailing events in the measure to fit
      let over = issue.data.overflowBeats;
      for (let i = evs.length - 1; i >= 0 && over > 0.01; i--) {
        const item = evs[i];
        const b = beatOf(item.ev);
        if (b <= over + 0.001) {
          part.notes.splice(item.index, 1);
          over = Math.round((over - b) * 1000) / 1000;
        } else {
          const targetBeats = Math.max(0.125, b - over);
          const durs = decomposeBeatsToDurations(targetBeats);
          if (durs.length) {
            item.ev.duration = durs[0];
          }
          over = 0;
        }
      }
      part.cursor = Math.min(part.cursor || 0, part.notes.length);
      return true;
    }

    if (issue.kind === 'unplayable_low' || issue.kind === 'unplayable_high') {
      const ev = part.notes[issue.data.evIdx];
      if (!ev || ev.type !== 'note') return false;
      const delta = issue.data.direction;
      const plist = ev.pitches && ev.pitches.length ? ev.pitches : [ev];
      plist.forEach(pt => { pt.octave = Math.max(0, Math.min(8, (pt.octave ?? 4) + delta)); });
      ev.octave = plist[0].octave;
      return true;
    }

    return false;
  }

  // ── Prompt Parser & Local Music Theory Generator ────────────────────────────

  function parseMusicPrompt(prompt, fallback) {
    const text = String(prompt || '').toLowerCase();

    // Key detection
    let key = fallback.key || 'C';
    const keyMatch = prompt.match(/\b([A-G](?:#|b)?)\s*(major|maj|minor|min|m)?\b/i);
    // Avoid matching single common words like "a" unless preceded by "in" or "key"
    const explicitKeyMatch = prompt.match(/\b(?:in|key(?:\s+of)?)\s+([A-G](?:#|b)?)(?:\s*(major|maj|minor|min|m))?\b/i);
    const chosenKeyMatch = explicitKeyMatch || (keyMatch && (keyMatch[2] || keyMatch[1].length > 1) ? keyMatch : null);
    if (chosenKeyMatch) {
      let root = chosenKeyMatch[1].charAt(0).toUpperCase() + chosenKeyMatch[1].slice(1);
      const qual = (chosenKeyMatch[2] || '').toLowerCase();
      const isMin = qual === 'minor' || qual === 'min' || qual === 'm';
      const candidate = isMin ? `${root}m` : root;
      if (KEY_ROOT_SEMITONE[candidate] !== undefined) key = candidate;
    } else if (/\b(sad|melancholy|dark|somber|dramatic|minor)\b/.test(text) && !key.endsWith('m')) {
      key = 'Am';
    }

    // Time signature
    let timeSig = fallback.timeSig || '4/4';
    const tsMatch = prompt.match(/\b(2\/4|3\/4|4\/4|2\/2|6\/8|9\/8|12\/8|5\/4|7\/8)\b/);
    if (tsMatch) timeSig = tsMatch[1];
    else if (/\bwaltz\b/.test(text)) timeSig = '3/4';
    else if (/\b(jig|lullaby|6\/8|compound)\b/.test(text)) timeSig = '6/8';

    // Tempo / BPM
    let bpm = fallback.bpm || 120;
    const bpmMatch = prompt.match(/\b(\d{2,3})\s*bpm\b/i);
    if (bpmMatch) bpm = Math.max(30, Math.min(260, Number(bpmMatch[1])));
    else if (/\b(slow|adagio|largo|lullaby|gentle|ballad|sad|chill|lo-fi|lofi)\b/.test(text)) bpm = 76;
    else if (/\b(andante|walking|moderate)\b/.test(text)) bpm = 96;
    else if (/\b(fast|allegro|upbeat|energetic|march|presto)\b/.test(text)) bpm = 136;

    // Bar count
    let bars = 4;
    const barMatch = prompt.match(/\b(\d{1,2})\s*(?:bars?|measures?)\b/i);
    if (barMatch) bars = Math.max(1, Math.min(16, Number(barMatch[1])));

    // Style detection
    let style = 'melodic';
    if (/\b(waltz)\b/.test(text)) style = 'waltz';
    else if (/\b(baroque|bach|classical|mozart|fugue)\b/.test(text)) style = 'baroque';
    else if (/\b(jazz|swing|blues|walking)\b/.test(text)) style = 'jazz';
    else if (/\b(lullaby|gentle|calm|soft|ballad|sad|melancholy)\b/.test(text)) style = 'lyrical';
    else if (/\b(lo-fi|lofi|chill|ambient|arpeggio)\b/.test(text)) style = 'arpeggio';
    else if (/\b(epic|cinematic|march|bold|heroic)\b/.test(text)) style = 'epic';
    else if (/\b(pop|upbeat|happy|catchy|bright)\b/.test(text)) style = 'pop';

    return { key, timeSig, bpm, bars, style };
  }

  function buildRhythmBar(beatsNeeded, style, isFinalBar) {
    if (isFinalBar) {
      // Strong cadential ending
      if (beatsNeeded === 3) return ['half-dotted'];
      if (beatsNeeded === 4) return ['half', 'half'];
      const durs = decomposeBeatsToDurations(beatsNeeded);
      return durs.length ? durs : ['quarter'];
    }

    const patternsByBeats = {
      4: {
        baroque:  [['eighth', 'eighth', 'eighth', 'eighth', 'quarter', 'quarter'], ['quarter', 'eighth', 'eighth', 'eighth', 'eighth', 'quarter']],
        jazz:     [['quarter-dotted', 'eighth', 'quarter', 'quarter'], ['eighth', 'quarter', 'eighth', 'half']],
        lyrical:  [['half', 'quarter', 'quarter'], ['quarter-dotted', 'eighth', 'half']],
        arpeggio: [['eighth', 'eighth', 'eighth', 'eighth', 'eighth', 'eighth', 'quarter']],
        epic:     [['quarter', 'eighth', 'eighth', 'half'], ['quarter-dotted', 'eighth', 'quarter', 'quarter']],
        pop:      [['quarter', 'eighth', 'eighth', 'quarter', 'quarter'], ['eighth', 'eighth', 'quarter', 'half']],
        melodic:  [['quarter', 'quarter', 'eighth', 'eighth', 'quarter'], ['quarter-dotted', 'eighth', 'quarter', 'quarter']]
      },
      3: {
        waltz:    [['quarter', 'quarter', 'quarter'], ['half', 'quarter'], ['quarter-dotted', 'eighth', 'quarter']],
        lyrical:  [['half', 'quarter'], ['quarter-dotted', 'eighth', 'quarter']],
        melodic:  [['quarter', 'eighth', 'eighth', 'quarter'], ['half', 'quarter']]
      },
      2: {
        melodic:  [['quarter', 'quarter'], ['eighth', 'eighth', 'quarter']]
      }
    };

    const beatKey = Math.round(beatsNeeded * 10) / 10;
    const pool = (patternsByBeats[beatKey] && (patternsByBeats[beatKey][style] || patternsByBeats[beatKey].melodic));
    if (pool && pool.length) {
      return pool[Math.floor(Math.random() * pool.length)];
    }
    return decomposeBeatsToDurations(beatsNeeded);
  }

  function generateMusicalMeasures(opts) {
    const {
      key = 'C',
      timeSig = '4/4',
      bars = 4,
      style = 'melodic',
      clef = 'treble',
      seedDegree = 0,
      seedRhythm = null,
      withDynamics = true,
      withSlurs = true
    } = opts;

    const baseOct = clef === 'bass' ? 2 : 4;
    const scale = keyScaleChroms(key, baseOct, baseOct + 2);
    const tonicIdx = Math.min(scale.length - 1, 7); // Middle tonic in comfortable register
    const beatsPerBar = expectedMeasureBeats(timeSig);

    const events = [];
    const slurPairs = [];

    if (withDynamics) {
      const dyn = style === 'lyrical' ? 'mp' : style === 'epic' ? 'f' : 'mf';
      events.push({ _id: uid(), type: 'dynamic', dynamic: dyn });
    }

    let curIdx = Math.max(2, Math.min(scale.length - 3, tonicIdx + (seedDegree % 5)));
    let motif = seedRhythm || buildRhythmBar(beatsPerBar, style, false);

    // Melodic contour offsets per bar: antecedent -> sequence -> peak -> cadence
    for (let b = 0; b < bars; b++) {
      const isLast = b === bars - 1;
      const isHalfCadence = b === Math.floor(bars / 2) - 1 && bars >= 4;
      const rBar = isLast
        ? buildRhythmBar(beatsPerBar, style, true)
        : (b % 2 === 0 ? motif : buildRhythmBar(beatsPerBar, style, false));

      const barNoteIds = [];
      for (let i = 0; i < rBar.length; i++) {
        const dur = rBar[i];
        const isLastNote = isLast && i === rBar.length - 1;
        const isHalfCadenceEnd = isHalfCadence && i === rBar.length - 1;

        if (isLastNote) {
          // Resolve to tonic
          curIdx = tonicIdx;
        } else if (isHalfCadenceEnd) {
          // Land on dominant (5th degree)
          curIdx = tonicIdx + 4;
        } else {
          // Smooth voice-leading step or small skip
          const steps = style === 'arpeggio' ? [-2, 2, 2, -2, 3, -3] :
                        style === 'baroque'  ? [-1, 1, 1, -1, 2, -2] :
                        style === 'jazz'     ? [2, -1, 2, -3, 1] :
                                               [-1, 1, 2, -2, 1, -1];
          const step = steps[(b * 5 + i * 3) % steps.length];
          curIdx = Math.max(1, Math.min(scale.length - 2, curIdx + step));
        }

        const chrom = scale[curIdx];
        const pInfo = chromToPitchForKey(chrom, key);
        const extra = {};
        if (style === 'epic' && i === 0) {
          extra.articulations = ['accent'];
        } else if (style === 'jazz' && i % 2 === 1 && dur === 'eighth') {
          extra.articulations = ['staccato'];
          extra.staccato = true;
        }
        const ev = makeNoteEvent(pInfo.pitch, pInfo.accidental, pInfo.octave, dur, extra);
        events.push(ev);
        barNoteIds.push(ev._id);
      }

      if (withSlurs && barNoteIds.length >= 2 && (style === 'lyrical' || style === 'waltz' || style === 'melodic')) {
        slurPairs.push({ fromId: barNoteIds[0], toId: barNoteIds[barNoteIds.length - 1] });
      }
    }

    return { events, slurPairs };
  }

  // ── Editing & Touch-up Commands ─────────────────────────────────────────────

  function applyLocalEdit(host, prompt) {
    const state = host.getState();
    const ap = state.parts[state.activePart] || state.parts[0];
    if (!ap) return { reply: 'No active part found.', mutated: false };
    const text = prompt.toLowerCase();

    // 1. Autocorrect / Fix
    if (/\b(autocorrect|auto-correct|fix|repair|clean up|cleanup|check)\b/.test(text)) {
      const issues = diagnoseScore(state, host.checkNotePlayability);
      if (!issues.length) {
        return { reply: 'I scanned the entire score — rhythm, measure lengths, and instrument ranges all look clean!', mutated: false };
      }
      host.saveState();
      let fixed = 0;
      // Re-diagnose iteratively since fixing indices shifts array positions
      for (let guard = 0; guard < 40; guard++) {
        const curIssues = diagnoseScore(host.getState(), host.checkNotePlayability);
        if (!curIssues.length) break;
        if (applyIssueFix(host.getState(), curIssues[0])) fixed++;
        else break;
      }
      host.afterMutation();
      return { reply: `Autocorrected ${fixed} issue${fixed === 1 ? '' : 's'} (measure beat alignment & instrument range).`, mutated: true };
    }

    // 2. Transpose
    if (/\b(transpose|octave up|octave down|higher|lower|shift)\b/.test(text)) {
      let semitones = 0;
      if (/\boctave up\b/.test(text)) semitones = 12;
      else if (/\boctave down\b/.test(text)) semitones = -12;
      else {
        const m = text.match(/(-?\d+)\s*(?:semitones?|half\s*steps?)/);
        if (m) semitones = Number(m[1]);
        else if (/\bup\b/.test(text)) semitones = 2;
        else if (/\bdown\b/.test(text)) semitones = -2;
      }
      if (semitones !== 0) {
        host.saveState();
        let count = 0;
        for (const ev of ap.notes) {
          if (ev.type !== 'note') continue;
          const plist = ev.pitches && ev.pitches.length ? ev.pitches : [ev];
          plist.forEach(pt => {
            const c = noteToChrom(pt.pitch, pt.accidental, pt.octave) + semitones;
            const np = chromToPitchForKey(c, ap.key || 'C');
            pt.pitch = np.pitch;
            pt.accidental = np.accidental;
            pt.octave = np.octave;
            pt.accExplicit = Boolean(np.accidental);
          });
          ev.pitch = plist[0].pitch;
          ev.accidental = plist[0].accidental;
          ev.octave = plist[0].octave;
          count++;
        }
        host.afterMutation();
        return { reply: `Transposed ${count} note${count === 1 ? '' : 's'} in ${ap.name} by ${semitones > 0 ? '+' : ''}${semitones} semitone${Math.abs(semitones) === 1 ? '' : 's'}.`, mutated: true };
      }
    }

    // 3. Staccato / Legato / Phrasing / Dynamics / Touch up
    if (/\b(touch\s*up|polish|slur|legato|phrasing|dynamic|expression|staccato|accent)\b/.test(text)) {
      host.saveState();
      let changes = [];
      const notes = ap.notes.filter(e => e.type === 'note');

      if (/\bstaccato\b/.test(text)) {
        notes.forEach(n => {
          n.articulations = Array.from(new Set([...(n.articulations || []), 'staccato']));
          n.staccato = true;
        });
        changes.push('added staccato articulation');
      } else if (/\baccent\b/.test(text)) {
        const measures = groupPartMeasures(ap);
        measures.forEach(m => {
          if (m.events.length) {
            const first = m.events[0].ev;
            if (first.type === 'note') {
              first.articulations = Array.from(new Set([...(first.articulations || []), 'accent']));
            }
          }
        });
        changes.push('accented downbeats');
      } else {
        // General touch-up: add phrasing slurs per measure + ensure dynamic + fix any underfull measures
        if (!ap.notes.some(e => e.type === 'dynamic')) {
          ap.notes.unshift({ _id: uid(), type: 'dynamic', dynamic: 'mp' });
          changes.push('added initial mp dynamic');
        }
        const measures = groupPartMeasures(ap);
        let slursAdded = 0;
        ap.slurs = ap.slurs || [];
        measures.forEach(m => {
          const mNotes = m.events.map(x => x.ev).filter(e => e.type === 'note');
          if (mNotes.length >= 2) {
            const fromId = mNotes[0]._id;
            const toId = mNotes[mNotes.length - 1]._id;
            const exists = ap.slurs.some(s => s.fromId === fromId && s.toId === toId);
            if (!exists) {
              ap.slurs.push({ fromId, toId });
              slursAdded++;
            }
          }
        });
        if (slursAdded) changes.push(`added ${slursAdded} phrase slur${slursAdded === 1 ? '' : 's'}`);
      }

      host.afterMutation();
      return {
        reply: changes.length ? `Touched up ${ap.name}: ${changes.join(', ')}.` : `Polished ${ap.name}.`,
        mutated: true
      };
    }

    // 4. Harmonize in thirds
    if (/\b(harmonize|harmony|chords?|thirds?)\b/.test(text)) {
      const scale = keyScaleChroms(ap.key || 'C', 2, 6);
      host.saveState();
      let count = 0;
      for (const ev of ap.notes) {
        if (ev.type !== 'note') continue;
        const plist = ev.pitches && ev.pitches.length ? ev.pitches : [ev];
        if (plist.length > 1) continue;
        const topChrom = noteToChrom(plist[0].pitch, plist[0].accidental, plist[0].octave);
        // Find nearest scale index and step down 2 scale degrees (a diatonic 3rd below)
        let bestIdx = 0;
        let bestDist = 999;
        scale.forEach((sc, idx) => {
          const d = Math.abs(sc - topChrom);
          if (d < bestDist) { bestDist = d; bestIdx = idx; }
        });
        const harmIdx = Math.max(0, bestIdx - 2);
        const hp = chromToPitchForKey(scale[harmIdx], ap.key || 'C');
        ev.pitches = [
          { pitch: plist[0].pitch, accidental: plist[0].accidental || null, octave: plist[0].octave, accExplicit: Boolean(plist[0].accidental) },
          { pitch: hp.pitch, accidental: hp.accidental, octave: hp.octave, accExplicit: Boolean(hp.accidental) }
        ];
        count++;
      }
      host.afterMutation();
      return { reply: `Harmonized ${count} melody note${count === 1 ? '' : 's'} in diatonic thirds (${ap.key || 'C'}).`, mutated: true };
    }

    // 5. Ending cadence
    if (/\b(cadence|ending|finish|resolve)\b/.test(text)) {
      const { events, slurPairs } = generateMusicalMeasures({
        key: ap.key || 'C',
        timeSig: ap.timeSig || '4/4',
        bars: 2,
        style: 'lyrical',
        clef: ap.clef || 'treble',
        withDynamics: false,
        withSlurs: true
      });
      host.saveState();
      ap.notes.push(...events);
      ap.slurs = (ap.slurs || []).concat(slurPairs);
      ap.cursor = ap.notes.length;
      host.afterMutation();
      return { reply: `Added a 2-bar resolving cadence in ${ap.key || 'C'} at the end of ${ap.name}.`, mutated: true };
    }

    return null;
  }

  // ── Main Local Orchestrator ─────────────────────────────────────────────────

  function runLocalAssistant(host, prompt) {
    const state = host.getState();
    const analysis = analyzeScore(state);
    const ap = state.parts[state.activePart] || state.parts[0];

    if (!analysis.isBlank) {
      // Check if user is asking for an edit / touch-up / autocorrect
      const editResult = applyLocalEdit(host, prompt);
      if (editResult) return editResult;

      // Otherwise, continue in the existing style!
      const parsed = parseMusicPrompt(prompt, {
        key: analysis.key,
        timeSig: analysis.timeSig,
        bpm: analysis.bpm
      });

      host.saveState();
      let paddedInfo = '';
      // If the last measure is incomplete, finish it first so continuation aligns cleanly
      const lastM = analysis.measures[analysis.measures.length - 1];
      if (lastM && lastM.expectedBeats - lastM.actualBeats > 0.05) {
        const fillBeats = Math.round((lastM.expectedBeats - lastM.actualBeats) * 1000) / 1000;
        const fillDurs = decomposeBeatsToDurations(fillBeats);
        const scale = keyScaleChroms(ap.key || 'C', 3, 5);
        fillDurs.forEach(d => {
          const pInfo = chromToPitchForKey(scale[Math.floor(scale.length / 2)], ap.key || 'C');
          ap.notes.push(makeNoteEvent(pInfo.pitch, pInfo.accidental, pInfo.octave, d));
        });
        paddedInfo = `Completed measure ${lastM.measureNumber} and `;
      }

      const { events, slurPairs } = generateMusicalMeasures({
        key: ap.key || 'C',
        timeSig: ap.timeSig || '4/4',
        bars: parsed.bars,
        style: parsed.style !== 'melodic' ? parsed.style : (analysis.timeSig === '3/4' ? 'waltz' : 'melodic'),
        clef: ap.clef || 'treble',
        seedDegree: analysis.measureCount,
        withDynamics: false,
        withSlurs: true
      });

      ap.notes.push(...events);
      ap.slurs = (ap.slurs || []).concat(slurPairs);
      ap.cursor = ap.notes.length;
      host.afterMutation();

      return {
        reply: `${paddedInfo}Continued ${ap.name} with ${parsed.bars} new measure${parsed.bars === 1 ? '' : 's'} in ${ap.key || 'C'} (${ap.timeSig || '4/4'}), matching your ${analysis.styleHint} feel.`,
        mutated: true
      };
    }

    // Blank canvas: write from prompt
    const parsed = parseMusicPrompt(prompt, {
      key: ap.key || 'C',
      timeSig: ap.timeSig || '4/4',
      bpm: state.bpm || 120
    });

    host.saveState();
    ap.key = parsed.key;
    ap.timeSig = parsed.timeSig;
    if (host.setBpm) host.setBpm(parsed.bpm);

    const { events, slurPairs } = generateMusicalMeasures({
      key: parsed.key,
      timeSig: parsed.timeSig,
      bars: parsed.bars,
      style: parsed.style,
      clef: ap.clef || 'treble',
      withDynamics: true,
      withSlurs: true
    });

    ap.notes.push(...events);
    ap.slurs = (ap.slurs || []).concat(slurPairs);
    ap.cursor = ap.notes.length;
    host.afterMutation();

    return {
      reply: `Composed ${parsed.bars} bars in ${parsed.key} (${parsed.timeSig}, ♩=${parsed.bpm}) for ${ap.name} in a ${parsed.style} style. Want me to continue, harmonize, or touch it up?`,
      mutated: true
    };
  }

  // ── Optional LLM Integration ────────────────────────────────────────────────

  function loadSettings() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(SETTINGS_KEY);
      return raw ? Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw)) : Object.assign({}, DEFAULT_SETTINGS);
    } catch (_) {
      return Object.assign({}, DEFAULT_SETTINGS);
    }
  }

  function saveSettings(s) {
    try {
      if (global.localStorage) global.localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch (_) {}
  }

  function buildLLMSystemPrompt(analysis, issues) {
    return [
      'You are Second Chair, an expert AI music assistant inside Rhythm Space.',
      'Return ONLY valid JSON with this shape: {"reply":"short helpful message","actions":[...]}',
      'Supported actions:',
      '- {"type":"set_meta","key":"C|Am|G|...","timeSig":"4/4|3/4|...","bpm":120}',
      '- {"type":"append_events","events":[{"type":"note","pitch":"C","accidental":null,"octave":4,"duration":"quarter"},{"type":"rest","duration":"quarter"},{"type":"dynamic","dynamic":"mf"}]}',
      '- {"type":"autocorrect"}',
      `Current canvas: ${analysis.isBlank ? 'BLANK' : `${analysis.measureCount} measures, key ${analysis.key}, time ${analysis.timeSig}, bpm ${analysis.bpm}, part ${analysis.activePartName} (${analysis.clef} clef), style ${analysis.styleHint}`}.`,
      `Autocorrect issues: ${issues.length ? issues.map(i => i.message).join('; ') : 'none'}.`
    ].join('\n');
  }

  function applyLLMActions(host, actions) {
    if (!Array.isArray(actions) || !actions.length) return false;
    const state = host.getState();
    const ap = state.parts[state.activePart] || state.parts[0];
    if (!ap) return false;

    host.saveState();
    let mutated = false;

    for (const act of actions) {
      if (!act || !act.type) continue;
      if (act.type === 'set_meta') {
        if (act.key && KEY_ROOT_SEMITONE[act.key] !== undefined) ap.key = act.key;
        if (act.timeSig) ap.timeSig = act.timeSig;
        if (act.bpm && host.setBpm) host.setBpm(Number(act.bpm));
        mutated = true;
      } else if (act.type === 'append_events' && Array.isArray(act.events)) {
        for (const raw of act.events) {
          if (raw.type === 'rest') {
            ap.notes.push(makeRestEvent(raw.duration || 'quarter'));
            mutated = true;
          } else if (raw.type === 'dynamic' && raw.dynamic) {
            ap.notes.push({ _id: uid(), type: 'dynamic', dynamic: raw.dynamic });
            mutated = true;
          } else if (raw.type === 'note' && raw.pitch) {
            ap.notes.push(makeNoteEvent(raw.pitch, raw.accidental || null, Number(raw.octave ?? 4), raw.duration || 'quarter'));
            mutated = true;
          }
        }
        ap.cursor = ap.notes.length;
      } else if (act.type === 'autocorrect') {
        for (let guard = 0; guard < 40; guard++) {
          const curIssues = diagnoseScore(host.getState(), host.checkNotePlayability);
          if (!curIssues.length) break;
          if (!applyIssueFix(host.getState(), curIssues[0])) break;
          mutated = true;
        }
      }
    }

    if (mutated) host.afterMutation();
    return mutated;
  }

  async function callLLMProvider(settings, systemPrompt, userPrompt, contextPayload) {
    if (settings.provider === 'server') {
      const res = await fetch('/api/ai/second-chair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ systemPrompt, userPrompt, context: contextPayload })
      });
      if (!res.ok) throw new Error(`Server AI unavailable (${res.status})`);
      return res.json();
    }

    if (settings.provider === 'gemini') {
      if (!settings.apiKey) throw new Error('Missing Gemini API key');
      const model = settings.model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\nUser request: ${userPrompt}` }] }],
          generationConfig: { responseMimeType: 'application/json' }
        })
      });
      if (!res.ok) throw new Error(`Gemini error (${res.status})`);
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      return JSON.parse(text);
    }

    if (settings.provider === 'openai') {
      if (!settings.apiKey) throw new Error('Missing OpenAI API key');
      const endpoint = settings.endpoint || DEFAULT_SETTINGS.endpoint;
      const model = settings.model || 'gpt-4o-mini';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey}`
        },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        })
      });
      if (!res.ok) throw new Error(`OpenAI error (${res.status})`);
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content || '{}';
      return JSON.parse(text);
    }

    return null;
  }

  // ── UI Controller ───────────────────────────────────────────────────────────

  function initUI(host) {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('sc-drawer');
    const launchBtn = document.getElementById('btn-second-chair');
    if (!drawer || !launchBtn) return;

    const badgeEl = document.getElementById('sc-issue-badge');
    const engineLabel = document.getElementById('sc-engine-label');
    const settingsPanel = document.getElementById('sc-settings');
    const providerSel = document.getElementById('sc-provider');
    const byokFields = document.getElementById('sc-byok-fields');
    const apiKeyInput = document.getElementById('sc-api-key');
    const modelInput = document.getElementById('sc-model');
    const endpointRow = document.getElementById('sc-endpoint-row');
    const endpointInput = document.getElementById('sc-endpoint');

    const modeEl = document.getElementById('sc-context-mode');
    const summaryEl = document.getElementById('sc-context-summary');
    const acBar = document.getElementById('sc-autocorrect-bar');
    const acInfo = document.getElementById('sc-ac-info');
    const acList = document.getElementById('sc-ac-list');
    const chipsEl = document.getElementById('sc-chips');
    const messagesEl = document.getElementById('sc-messages');
    const formEl = document.getElementById('sc-form');
    const inputEl = document.getElementById('sc-input');

    let settings = loadSettings();
    let greetedForBlank = null;

    function syncSettingsUI() {
      providerSel.value = settings.provider || 'local';
      apiKeyInput.value = settings.apiKey || '';
      modelInput.value = settings.model || '';
      endpointInput.value = settings.endpoint || DEFAULT_SETTINGS.endpoint;
      const isByok = settings.provider === 'gemini' || settings.provider === 'openai';
      byokFields.hidden = !isByok;
      endpointRow.hidden = settings.provider !== 'openai';
      const labels = {
        local: 'Theory Engine · Live',
        server: 'Workspace Cloud AI',
        gemini: 'Google Gemini (BYOK)',
        openai: 'OpenAI-Compatible (BYOK)'
      };
      engineLabel.textContent = labels[settings.provider] || 'Theory Engine · Live';
    }

    function appendMessage(role, text, canUndo = false) {
      const div = document.createElement('div');
      div.className = `sc-msg sc-msg-${role}`;
      const body = document.createElement('div');
      body.textContent = text;
      div.appendChild(body);
      if (canUndo) {
        const meta = document.createElement('div');
        meta.className = 'sc-msg-meta';
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'btn btn-sm sc-undo-btn';
        undoBtn.textContent = '↶ Undo edit';
        undoBtn.addEventListener('click', () => {
          if (host.undo) host.undo();
          undoBtn.disabled = true;
          undoBtn.textContent = 'Undone';
        });
        meta.appendChild(undoBtn);
        div.appendChild(meta);
      }
      messagesEl.appendChild(div);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }

    function refreshContext() {
      const state = host.getState();
      const analysis = analyzeScore(state);
      const issues = diagnoseScore(state, host.checkNotePlayability);

      if (badgeEl) {
        badgeEl.textContent = String(issues.length);
        badgeEl.hidden = issues.length === 0;
      }

      if (analysis.isBlank) {
        modeEl.textContent = 'Blank Canvas';
        summaryEl.textContent = `Ready to write for ${analysis.activePartName} (${analysis.key}, ${analysis.timeSig}, ♩=${analysis.bpm}). Tell me what kind of piece you want!`;
        chipsEl.innerHTML = '';
        [
          'Gentle waltz in A minor',
          'Upbeat 4-bar pop melody',
          'Baroque motif in G major',
          'Chill lo-fi 4 bars'
        ].forEach(label => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sc-chip';
          btn.textContent = label;
          btn.addEventListener('click', () => handlePrompt(label));
          chipsEl.appendChild(btn);
        });
      } else {
        modeEl.textContent = `Canvas · ${analysis.measureCount} measure${analysis.measureCount === 1 ? '' : 's'}`;
        summaryEl.textContent = `${analysis.activePartName} · ${analysis.key} · ${analysis.timeSig} · ♩=${analysis.bpm} · ${analysis.totalNotes} note${analysis.totalNotes === 1 ? '' : 's'} (${analysis.styleHint}). What would you like to do?`;
        chipsEl.innerHTML = '';
        [
          'Continue in this style (4 bars)',
          'Touch up & add phrasing',
          'Harmonize in thirds',
          'Add ending cadence'
        ].forEach(label => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'sc-chip';
          btn.textContent = label;
          btn.addEventListener('click', () => handlePrompt(label));
          chipsEl.appendChild(btn);
        });
      }

      if (issues.length) {
        acBar.hidden = false;
        acList.hidden = false;
        acInfo.textContent = `${issues.length} autocorrect suggestion${issues.length === 1 ? '' : 's'}`;
        acList.innerHTML = '';
        issues.slice(0, 6).forEach(iss => {
          const row = document.createElement('div');
          row.className = 'sc-ac-item';
          const span = document.createElement('span');
          span.textContent = iss.message;
          const fixBtn = document.createElement('button');
          fixBtn.type = 'button';
          fixBtn.className = 'btn btn-sm';
          fixBtn.textContent = iss.fixLabel || 'Fix';
          fixBtn.addEventListener('click', () => {
            host.saveState();
            if (applyIssueFix(host.getState(), iss)) {
              host.afterMutation();
              appendMessage('ai', `Fixed: ${iss.message}`, true);
            }
          });
          row.appendChild(span);
          row.appendChild(fixBtn);
          acList.appendChild(row);
        });
      } else {
        acBar.hidden = true;
        acList.hidden = true;
      }

      if (!drawer.hidden && greetedForBlank !== analysis.isBlank) {
        greetedForBlank = analysis.isBlank;
        if (messagesEl.children.length === 0) {
          appendMessage(
            'ai',
            analysis.isBlank
              ? 'Your canvas is blank — tell me a mood, style, key, or tempo and I’ll start writing.'
              : `I took a look at your ${analysis.measureCount}-measure ${analysis.key} piece (${analysis.styleHint}). Want me to continue it, touch up the phrasing, or run autocorrect?`
          );
        }
      }
    }

    async function handlePrompt(rawText) {
      const text = String(rawText || '').trim();
      if (!text) return;
      appendMessage('user', text);

      const state = host.getState();
      const analysis = analyzeScore(state);
      const issues = diagnoseScore(state, host.checkNotePlayability);

      if (settings.provider !== 'local') {
        try {
          const sys = buildLLMSystemPrompt(analysis, issues);
          const resp = await callLLMProvider(settings, sys, text, { analysis, issues });
          if (resp && (resp.reply || resp.actions)) {
            const mutated = applyLLMActions(host, resp.actions);
            appendMessage('ai', resp.reply || 'Applied changes to your score.', mutated);
            refreshContext();
            return;
          }
        } catch (err) {
          appendMessage('ai', `Cloud AI fallback (${err.message}) — using built-in Theory Engine:`);
        }
      }

      const res = runLocalAssistant(host, text);
      appendMessage('ai', res.reply, res.mutated);
      refreshContext();
    }

    function toggleDrawer(forceOpen) {
      const nextOpen = typeof forceOpen === 'boolean' ? forceOpen : drawer.hidden;
      drawer.hidden = !nextOpen;
      launchBtn.classList.toggle('active', nextOpen);
      if (nextOpen) {
        refreshContext();
        setTimeout(() => inputEl.focus(), 40);
      }
    }

    launchBtn.addEventListener('click', () => toggleDrawer());
    document.getElementById('sc-btn-close').addEventListener('click', () => toggleDrawer(false));
    document.getElementById('sc-btn-refresh').addEventListener('click', refreshContext);
    document.getElementById('sc-btn-autocorrect').addEventListener('click', () => handlePrompt('autocorrect'));
    document.getElementById('sc-ac-fix-all').addEventListener('click', () => handlePrompt('autocorrect'));

    document.getElementById('sc-btn-settings').addEventListener('click', () => {
      settingsPanel.hidden = !settingsPanel.hidden;
    });
    providerSel.addEventListener('change', () => {
      const val = providerSel.value;
      byokFields.hidden = !(val === 'gemini' || val === 'openai');
      endpointRow.hidden = val !== 'openai';
    });
    document.getElementById('sc-save-settings').addEventListener('click', () => {
      settings = {
        provider: providerSel.value,
        apiKey: apiKeyInput.value.trim(),
        model: modelInput.value.trim(),
        endpoint: endpointInput.value.trim() || DEFAULT_SETTINGS.endpoint
      };
      saveSettings(settings);
      syncSettingsUI();
      settingsPanel.hidden = true;
      if (host.toast) host.toast('Second Chair settings saved');
    });

    const submitInput = e => {
      e.preventDefault();
      const val = inputEl.value;
      inputEl.value = '';
      handlePrompt(val);
    };
    formEl.addEventListener('submit', submitInput);
    inputEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) submitInput(e);
    });

    syncSettingsUI();
    refreshContext();

    return {
      refreshContext,
      toggleDrawer,
      isOpen: () => !drawer.hidden
    };
  }

  const SecondChair = {
    analyzeScore,
    diagnoseScore,
    applyIssueFix,
    parseMusicPrompt,
    generateMusicalMeasures,
    runLocalAssistant,
    initUI
  };

  global.RymSecondChair = SecondChair;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SecondChair;
  }
})(typeof window !== 'undefined' ? window : globalThis);
