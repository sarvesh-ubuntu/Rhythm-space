'use strict';

let _vfWarned = false;
function _vf() {
  const VF = (window.Vex && window.Vex.Flow) || window.VexFlow || null;
  if (!VF && !_vfWarned) {
    _vfWarned = true;
    console.error('rhythm space: VexFlow global not found. Ensure VexFlow loads before engine.js.');
  }
  return VF;
}

function _renderFallbackMessage(canvas) {
  const ctx = canvas.getContext('2d');
  canvas.width = 700;
  canvas.height = 120;
  ctx.fillStyle = '#8a2020';
  ctx.font = '14px sans-serif';
  ctx.fillText('VexFlow failed to load — check the console and the <script> tag in index.html.', 20, 40);
}

const LS = 10;
const ROW_ABOVE = 80;
const ROW_BELOW = 80;
const ROW_H = 4 * LS + ROW_ABOVE + ROW_BELOW;
const PART_GAP = 14;
const TAB_ROW_H = 100;
const SUB_GAP = 6;

const L_PAD = 14;
const R_PAD = 14;
const ROW_END_SLACK = 10;
const NOTE_COMFORT = 1.45;
const MEASURE_END_PAD = 42;
const MIN_NOTES_WIDTH = 200;
const EMPTY_MEASURE_WIDTH = 26;
const GRACE_WIDTH_ALLOWANCE = 16;

const INK = '#0f172a';
const CURSOR_C = '#f59e0b';
const SPAN_ANCHOR_C = 'rgba(99, 102, 241, 0.85)';

let _noteGeoms = new Map();
let _eventGeoms = [];
let _spanAnchor = null;
let _cssW = 700;

const DUR_KEY_MAP = {
  '1': 'thirty-second',
  '2': 'sixteenth',
  '3': 'eighth',
  '4': 'quarter',
  '5': 'half',
  '6': 'whole',
  '7': 'quarter-triplet',
};

const DUR_LABELS = {
  'whole':                'Whole',
  'whole-dotted':         'Whole.',
  'half':                 'Half',
  'half-dotted':          'Half.',
  'quarter-triplet':      'Triplet',
  'quarter':              'Quarter',
  'quarter-dotted':       'Quarter.',
  'eighth':               'Eighth',
  'eighth-dotted':        'Eighth.',
  'sixteenth':            '16th',
  'sixteenth-dotted':     '16th.',
  'thirty-second':        '32nd',
  'thirty-second-dotted': '32nd.',
};

const DUR_BEATS = {
  'whole':                4,
  'whole-dotted':         6,
  'half':                 2,
  'half-dotted':          3,
  'quarter-triplet':      1 / 3,
  'quarter':              1,
  'quarter-dotted':       1.5,
  'eighth':               0.5,
  'eighth-dotted':        0.75,
  'sixteenth':            0.25,
  'sixteenth-dotted':     0.375,
  'thirty-second':        0.125,
  'thirty-second-dotted': 0.1875,
};

const DUR_TO_VF = {
  'whole':                'w',
  'whole-dotted':         'w',
  'half':                 'h',
  'half-dotted':          'h',
  'quarter':              'q',
  'quarter-dotted':       'q',
  'quarter-triplet':      '8',
  'eighth':               '8',
  'eighth-dotted':        '8',
  'sixteenth':            '16',
  'sixteenth-dotted':     '16',
  'thirty-second':        '32',
  'thirty-second-dotted': '32',
};

const DYNAMICS = ['pppp', 'ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'ffff', 'sfz', 'sfp', 'fp', 'fz', 'rf', 'rfz'];

const ATTR_TYPES = new Set([
  'clef', 'timesig', 'key', 'repeat', 'repeat-start', 'repeat-end',
  'dynamic', 'text-mark', 'text', 'pedal', 'pedal-down', 'pedal-up',
  'rehearsal', 'segno', 'coda', 'nav', 'ds-al-coda', 'dc-al-capo',
  'ds-al-fine', 'dc-al-fine', 'fine', 'capo', 'mute',
]);

function beatOf(evOrDur) {
  if (evOrDur && typeof evOrDur === 'object' && evOrDur.grace) return 0;
  const d = typeof evOrDur === 'string' ? evOrDur : evOrDur?.duration;
  return DUR_BEATS[d] ?? 0;
}

function isBeamable(dur) {
  return dur === 'eighth' || dur === 'sixteenth' || dur === 'thirty-second' || dur === 'eighth-dotted';
}

function isAttr(ev) {
  return !!(ev && ATTR_TYPES.has(ev.type));
}

function parseTS(ts) {
  const [nStr, dStr] = String(ts || '4/4').split('/');
  const n = parseInt(nStr, 10);
  const d = parseInt(dStr, 10);
  return {
    num: Number.isFinite(n) && n > 0 ? n : 4,
    den: Number.isFinite(d) && d > 0 ? d : 4,
  };
}

function measureBeats(ts) {
  const { num, den } = parseTS(ts);
  return num * (4 / den);
}

const CHROM_VAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const CHROM_TO_NOTE = [
  { pitch: 'C', acc: null }, { pitch: 'C', acc: '#' },
  { pitch: 'D', acc: null }, { pitch: 'D', acc: '#' },
  { pitch: 'E', acc: null },
  { pitch: 'F', acc: null }, { pitch: 'F', acc: '#' },
  { pitch: 'G', acc: null }, { pitch: 'G', acc: '#' },
  { pitch: 'A', acc: null }, { pitch: 'A', acc: '#' },
  { pitch: 'B', acc: null },
];

function noteToChrom(pitch, acc, octave) {
  const alt = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
  return octave * 12 + (CHROM_VAL[pitch] ?? 0) + alt;
}

function chromToNote(c) {
  c = Math.max(0, Math.min(c, 8 * 12 + 11));
  const v = CHROM_TO_NOTE[((c % 12) + 12) % 12];
  return { pitch: v.pitch, acc: v.acc, octave: Math.floor(c / 12) };
}

const KEY_SIGS = {
  'C':  { type: 'none',  count: 0 },
  'G':  { type: 'sharp', count: 1 },
  'D':  { type: 'sharp', count: 2 },
  'A':  { type: 'sharp', count: 3 },
  'E':  { type: 'sharp', count: 4 },
  'B':  { type: 'sharp', count: 5 },
  'F#': { type: 'sharp', count: 6 },
  'C#': { type: 'sharp', count: 7 },
  'F':  { type: 'flat',  count: 1 },
  'Bb': { type: 'flat',  count: 2 },
  'Eb': { type: 'flat',  count: 3 },
  'Ab': { type: 'flat',  count: 4 },
  'Db': { type: 'flat',  count: 5 },
  'Gb': { type: 'flat',  count: 6 },
  'Cb': { type: 'flat',  count: 7 },
};

const KEY_SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const KEY_FLAT_ORDER  = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];

function normalizeAcc(acc) {
  return acc === '#' || acc === 'b' ? acc : null;
}

function keyAccidentals(key) {
  const state = { C: null, D: null, E: null, F: null, G: null, A: null, B: null };
  const def = KEY_SIGS[key];
  if (!def || def.type === 'none') return state;
  const order = def.type === 'sharp' ? KEY_SHARP_ORDER : KEY_FLAT_ORDER;
  const acc = def.type === 'sharp' ? '#' : 'b';
  for (let i = 0; i < def.count; i++) state[order[i]] = acc;
  return state;
}

function defaultAccForKey(key, pitch) {
  return keyAccidentals(key)[pitch] ?? null;
}

function hasExplicitAccidental(ev) {
  if (ev?.accExplicit === true) return true;
  if (ev?.accExplicit == null && normalizeAcc(ev?.accidental ?? ev?.acc) !== null) return true;
  return false;
}

function resolveAccidental(ev, state, key) {
  if (!ev || ev.type !== 'note') return { acc: null, displayAcc: null, explicit: false };

  const pitch = ev.pitch;
  const cur = Object.prototype.hasOwnProperty.call(state, pitch)
    ? state[pitch]
    : defaultAccForKey(key, pitch);
  const explicit = hasExplicitAccidental(ev);

  if (explicit) {
    const acc = normalizeAcc(ev.accidental ?? ev.acc);
    const displayAcc = acc === cur ? null : (acc || 'n');
    state[pitch] = acc;
    return { acc, displayAcc, explicit: true };
  }
  return { acc: cur ?? null, displayAcc: null, explicit: false };
}

function accidentalsForMeasure(measure) {
  const out = new Map();
  let key = measure.key || 'C';
  let state = keyAccidentals(key);
  const events = [...(measure.events || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  for (const ev of events) {
    if (ev.type === 'key') {
      key = ev.key || key;
      state = keyAccidentals(key);
    } else if (ev.type === 'note') {
      out.set(ev.index, resolveAccidental(ev, state, key));
    }
  }
  return out;
}

function accidentalContextAt(notes, cursor, state) {
  const EPS = 1e-9;
  let key = state.initialKey || 'C';
  let ts = state.currentTimeSig || '4/4';
  let accState = keyAccidentals(key);
  let used = 0;

  for (let i = 0; i < cursor && i < notes.length; i++) {
    const ev = notes[i];
    if (ev.type === 'key') {
      key = ev.key || key;
      accState = keyAccidentals(key);
      continue;
    }
    if (ev.type === 'timesig') {
      ts = ev.timesig || ts;
      used = 0;
      accState = keyAccidentals(key);
      continue;
    }
    if (isAttr(ev)) continue;

    const b = beatOf(ev);
    const cap = measureBeats(ts);
    if (used > EPS && used + b > cap + EPS) {
      used = 0;
      accState = keyAccidentals(key);
    }
    if (ev.type === 'note') resolveAccidental(ev, accState, key);

    used += b;
    if (Math.abs(used - cap) < EPS) {
      used = 0;
      accState = keyAccidentals(key);
    }
  }
  return { key, timeSig: ts, state: { ...accState }, used, cap: measureBeats(ts) };
}

function accidentalForNoteAt(notes, index, state) {
  if (!notes[index] || notes[index].type !== 'note') return { acc: null, displayAcc: null };
  const ctx = accidentalContextAt(notes, index, state);
  return resolveAccidental(notes[index], { ...ctx.state }, ctx.key);
}

function _newMeasure(attrs) {
  return {
    clef: attrs.clef,
    key: attrs.key,
    timeSig: attrs.timeSig,
    endClef: attrs.clef,
    endKey: attrs.key,
    endTimeSig: attrs.timeSig,
    events: [],
    showClef: false,
    showKey: false,
    showTime: false,
    x: 0,
    width: 0,
  };
}

function buildMeasures(notes, state) {
  const { currentClef, currentTimeSig, initialKey } = state;
  const measures = [];
  const EPS = 1e-9;

  let active = {
    clef: currentClef || 'treble',
    key: initialKey || 'C',
    timeSig: currentTimeSig || '4/4',
  };
  let cur = _newMeasure(active);
  let used = 0;

  const closeMeasure = () => {
    cur.endClef = active.clef;
    cur.endKey = active.key;
    cur.endTimeSig = active.timeSig;
    measures.push(cur);
    cur = _newMeasure(active);
    used = 0;
  };

  for (let i = 0; i < notes.length; i++) {
    const ev = { ...notes[i], index: i };

    if (ev.type === 'repeat') {
      ev.beat = used;
      ev.consumes = false;
      ev.attr = true;
      const freshEmpty = used <= EPS && !cur.events.some(e => e.consumes);

      if (ev.direction === 'end') {
        if (freshEmpty && measures.length > 0) {
          const prev = measures[measures.length - 1];
          ev.beat = measureBeats(prev.timeSig || cur.timeSig || '4/4');
          prev.events.push(ev);
        } else {
          cur.events.push(ev);
          closeMeasure();
        }
      } else {
        if (!freshEmpty) closeMeasure();
        cur.events.push(ev);
      }
      continue;
    }

    if (isAttr(ev)) {
      ev.beat = used;
      ev.consumes = false;
      ev.attr = true;
      ev.effectiveClef = active.clef;
      ev.effectiveKey = active.key;
      ev.effectiveTimeSig = active.timeSig;
      const atStart = used <= EPS && !cur.events.some(e => e.consumes);

      if (atStart && measures.length > 0) {
        const prev = measures[measures.length - 1];
        ev.beat = measureBeats(prev.timeSig || cur.timeSig || '4/4');
        prev.events.push(ev);
      } else {
        cur.events.push(ev);
      }

      if (ev.type === 'clef') active = { ...active, clef: ev.clef };
      if (ev.type === 'key') active = { ...active, key: ev.key };
      if (ev.type === 'timesig') active = { ...active, timeSig: ev.timesig };

      if (atStart && (ev.type === 'timesig' || ev.type === 'clef' || ev.type === 'key')) {
        cur.clef = active.clef;
        cur.key = active.key;
        cur.timeSig = active.timeSig;
      }
      continue;
    }

    const dur = beatOf(ev);
    const cap = measureBeats(active.timeSig);

    if (used > EPS && used + dur > cap + EPS) closeMeasure();

    ev.beat = used;
    ev.beats = dur;
    ev.consumes = true;
    ev.clef = active.clef;
    ev.key = active.key;
    ev.timeSig = active.timeSig;
    cur.events.push(ev);
    used += dur;

    if (Math.abs(used - cap) < EPS) closeMeasure();
  }

  cur.endClef = active.clef;
  cur.endKey = active.key;
  cur.endTimeSig = active.timeSig;
  if (cur.events.length > 0 || measures.length === 0) measures.push(cur);

  measures.forEach((m, idx) => {
    const prev = measures[idx - 1];
    m.showClef = !prev || (prev.endClef || prev.clef) !== m.clef;
    m.showKey = !prev || (prev.endKey || prev.key) !== m.key;
    m.showTime = !prev || (prev.endTimeSig || prev.timeSig) !== m.timeSig;
    m.number = idx + 1;
  });

  return measures;
}

function measureSpaceAt(notes, cursor, state) {
  const EPS = 1e-9;
  let ts = state.currentTimeSig || '4/4';
  let used = 0;

  for (let i = 0; i < cursor && i < notes.length; i++) {
    const ev = notes[i];
    if (ev.type === 'timesig') { ts = ev.timesig; used = 0; continue; }
    if (isAttr(ev)) continue;
    const b = beatOf(ev);
    const cap = measureBeats(ts);
    if (used > EPS && used + b > cap + EPS) used = 0;
    used += b;
    if (Math.abs(used - cap) < EPS) used = 0;
  }
  return { used, cap: measureBeats(ts) };
}

function systemHeight(numParts) {
  if (numParts <= 1) return ROW_H;
  return numParts * ROW_H + (numParts - 1) * PART_GAP;
}

function partStaffTop(rowIdx, partIdx, numParts) {
  return rowIdx * systemHeight(numParts) + ROW_ABOVE + partIdx * (ROW_H + PART_GAP);
}

function _partSubstaffKinds(category) {
  if (category === 'struck-strings') return ['notation', 'notation-bass'];
  if (category === 'plucked-strings') return ['notation', 'tab'];
  return ['notation'];
}

function _substaffHeight(kind) {
  return kind === 'tab' ? TAB_ROW_H : ROW_H;
}

function _stackHeight(subs) {
  return subs.reduce((sum, sh) => sum + sh, 0) + Math.max(0, subs.length - 1) * SUB_GAP;
}

function _systemHeightFor(partHeights) {
  return partHeights.reduce((sum, subs) => sum + _stackHeight(subs), 0)
    + Math.max(0, partHeights.length - 1) * PART_GAP;
}

function _partTopFor(rowIdx, partIdx, partHeights) {
  let top = rowIdx * _systemHeightFor(partHeights);
  for (let i = 0; i < partIdx; i++) {
    top += _stackHeight(partHeights[i]) + PART_GAP;
  }
  return top + ROW_ABOVE;
}

function _subStaffTop(partTop, partHeights, partIdx, subIdx) {
  let top = partTop;
  for (let j = 0; j < subIdx; j++) top += partHeights[partIdx][j] + SUB_GAP;
  return top;
}

function _splitGrandStaffEvents(measure) {
  const C4 = 48;
  const trebleEvents = [];
  const bassEvents = [];

  for (const ev of measure.events) {
    if (ev.type === 'note') {
      const pitches = Array.isArray(ev.pitches) && ev.pitches.length
        ? ev.pitches
        : [{ pitch: ev.pitch, accidental: ev.accidental ?? ev.acc ?? null, octave: ev.octave }];
      const avgChrom = pitches.reduce((s, pi) =>
        s + noteToChrom(pi.pitch, pi.accidental ?? pi.acc ?? null, pi.octave), 0) / pitches.length;
      const toTreble = avgChrom >= C4;

      if (ev.grace) {
        (toTreble ? trebleEvents : bassEvents).push(ev);
      } else {
        trebleEvents.push(toTreble ? ev : { ...ev, type: 'rest', _synthetic: true });
        bassEvents.push(!toTreble ? ev : { ...ev, type: 'rest', _synthetic: true });
      }
    } else if (ev.type === 'rest') {
      trebleEvents.push(ev);
      bassEvents.push({ ...ev, _synthetic: true });
    } else {
      trebleEvents.push(ev);
    }
  }

  return {
    treble: { ...measure, clef: 'treble', events: trebleEvents },
    bass: { ...measure, clef: 'bass', events: bassEvents },
  };
}

function _buildTabNotesForMeasure(VF, measure) {
  return measure.events
    .filter(ev => (ev.type === 'note' || ev.type === 'rest') && !ev.grace)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map(ev => {
      const isDotted = ev.duration?.endsWith('-dotted');
      const baseDur = DUR_TO_VF[ev.duration] || 'q';
      let tn;
      if (ev.type === 'rest' || !ev.tab?.positions?.length) {
        tn = new VF.GhostNote({ duration: baseDur });
      } else {
        const positions = ev.tab.positions.map(pos => ({ str: pos.stringIdx + 1, fret: String(pos.fret) }));
        tn = new VF.TabNote({ positions, duration: baseDur });
        if (ev.tab.review) {
          try { tn.setStyle({ fillStyle: '#8a2020', strokeStyle: '#8a2020' }); } catch (_) {}
        }
      }
      if (isDotted && tn.addDotToAll) tn.addDotToAll();
      return tn;
    });
}

function _vfClef(clef) {
  return clef || 'treble';
}

function _restKeyForClef(clef) {
  switch (clef) {
    case 'bass':  return 'd/3';
    case 'alto':  return 'c/4';
    case 'tenor': return 'a/3';
    default:      return 'b/4';
  }
}

function _addArticulations(VF, vexNote, ev) {
  const arts = ev.articulations || [];
  const above = VF.Modifier.Position.ABOVE;
  if (ev.staccato || arts.includes('staccato')) vexNote.addModifier(new VF.Articulation('a.').setPosition(above), 0);
  if (arts.includes('accent'))  vexNote.addModifier(new VF.Articulation('a>').setPosition(above), 0);
  if (arts.includes('tenuto'))  vexNote.addModifier(new VF.Articulation('a-').setPosition(above), 0);
  if (arts.includes('fermata')) vexNote.addModifier(new VF.Articulation('a@a').setPosition(above), 0);
  if (arts.includes('trill'))   vexNote.addModifier(new VF.Ornament('tr'), 0);
  if (ev.tremolo) {
    try { vexNote.addModifier(new VF.Tremolo(ev.tremolo), 0); }
    catch (err) { console.warn('rhythm space: tremolo draw failed', err); }
  }
}

function _buildMeasureNotes(VF, measure, tieCarry) {
  const notes = [];
  const noteMeta = [];
  const ties = [];
  const tuplets = [];
  const tupletBeams = [];
  const tupletNotes = new Set();
  const accInfoMap = accidentalsForMeasure(measure);
  const clef = measure.clef || 'treble';

  const sorted = measure.events
    .filter(ev => ev.type === 'note' || ev.type === 'rest')
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  let pendingTie = tieCarry?.pending || null;
  let pendingGrace = [];
  let tripletRun = [];

  const chordKeys = ev => {
    const list = Array.isArray(ev.pitches) && ev.pitches.length
      ? ev.pitches
      : [{ pitch: ev.pitch, accidental: ev.accidental || ev.acc || null, octave: ev.octave }];
    return list.map(pi => {
      const acc = normalizeAcc(pi.accidental || pi.acc);
      return `${pi.pitch.toLowerCase()}${acc === '#' ? '#' : acc === 'b' ? 'b' : ''}/${pi.octave}`;
    });
  };

  const flushGrace = principal => {
    if (!pendingGrace.length) return;
    try {
      const group = new VF.GraceNoteGroup(pendingGrace.map(g => g.vexNote), false).beamNotes();
      principal.addModifier(group, 0);
    } catch (err) {
      console.warn('rhythm space: grace note group attach failed', err);
    }
    pendingGrace.forEach(g => {
      noteMeta.push({ ev: g.ev, vexNote: g.vexNote, _isGrace: true, _principal: principal });
    });
    pendingGrace = [];
  };

  for (const ev of sorted) {
    const isDotted = ev.duration?.endsWith('-dotted');
    const isTriplet = ev.duration === 'quarter-triplet';
    const baseDur = DUR_TO_VF[ev.duration] || 'q';

    if (ev.type === 'note' && ev.grace) {
      try {
        const gn = new VF.GraceNote({ clef, keys: chordKeys(ev), duration: baseDur, slash: true });
        const accInfo = accInfoMap.get(ev.index);
        if (accInfo?.displayAcc) gn.addModifier(new VF.Accidental(accInfo.displayAcc), 0);
        _addArticulations(VF, gn, ev);
        if (isDotted && gn.addDotToAll) gn.addDotToAll();
        pendingGrace.push({ ev, vexNote: gn });
      } catch (err) {
        console.warn('rhythm space: grace note build failed', err);
      }
      continue;
    }

    let vexNote;
    if (ev.type === 'rest') {
      vexNote = new VF.StaveNote({ clef, keys: [_restKeyForClef(clef)], duration: baseDur + 'r' });
      pendingTie = null;
    } else {
      vexNote = new VF.StaveNote({ clef, keys: chordKeys(ev), duration: baseDur });
      const accInfo = accInfoMap.get(ev.index);
      if (accInfo?.displayAcc) vexNote.addModifier(new VF.Accidental(accInfo.displayAcc), 0);
      _addArticulations(VF, vexNote, ev);

      if (pendingTie) {
        const prev = pendingTie.ev;
        if (prev.pitch === ev.pitch && prev.octave === ev.octave) {
          try {
            ties.push({
              tie: new VF.StaveTie({
                first_note: pendingTie.vexNote,
                last_note: vexNote,
                first_indices: [0],
                last_indices: [0],
              }),
              fromId: prev._id,
              toId: ev._id,
            });
          } catch (err) {
            console.warn('rhythm space: tie draw failed', err);
          }
        }
        pendingTie = null;
      }
      if (ev.tie) pendingTie = { ev, vexNote };
    }

    if (isDotted && vexNote.addDotToAll) vexNote.addDotToAll();
    flushGrace(vexNote);
    notes.push(vexNote);
    noteMeta.push({ ev, vexNote });

    if (isTriplet) {
      tripletRun.push(vexNote);
      if (tripletRun.length === 3) {
        try {
          tuplets.push(new VF.Tuplet(tripletRun, { num_notes: 3, notes_occupied: 2 }));
          tripletRun.forEach(n => tupletNotes.add(n));
          if (tripletRun.every(n => typeof n.isRest !== 'function' || !n.isRest())) {
            tupletBeams.push(new VF.Beam(tripletRun));
          }
        } catch (err) {
          console.warn('rhythm space: triplet group build failed', err);
        }
        tripletRun = [];
      }
    } else {
      tripletRun = [];
    }
  }

  if (pendingGrace.length) {
    console.warn(`rhythm space: ${pendingGrace.length} trailing grace note(s) skipped for this render`);
  }
  if (tieCarry) tieCarry.pending = pendingTie;

  return { notes, noteMeta, ties, tuplets, tupletBeams, tupletNotes };
}

function _measureVexInfo(VF, measure, isFirst) {
  const needClef = measure.showClef || isFirst;
  const needKey = (measure.showKey || isFirst) && measure.key !== 'C';
  const needTime = measure.showTime || isFirst;

  const probe = new VF.Stave(0, 0, 400);
  if (needClef) probe.addClef(_vfClef(measure.clef));
  if (needKey) probe.addKeySignature(measure.key);
  if (needTime) probe.addTimeSignature(measure.timeSig);
  const glyphWidth = Math.max(0, probe.getNoteStartX() - probe.getX());

  const built = _buildMeasureNotes(VF, measure, null);
  let notesMinWidth = built.notes.length ? MIN_NOTES_WIDTH : EMPTY_MEASURE_WIDTH;
  if (built.notes.length) {
    try {
      const voice = new VF.Voice({ num_beats: measureBeats(measure.timeSig) || 4, beat_value: 4 })
        .setMode(VF.Voice.Mode.SOFT);
      voice.addTickables(built.notes);
      const minW = new VF.Formatter().joinVoices([voice]).preCalculateMinTotalWidth([voice]);
      notesMinWidth = Math.max(MIN_NOTES_WIDTH, minW * NOTE_COMFORT);
    } catch (err) {
      console.warn('rhythm space: width pre-calc failed, using fallback', err);
      notesMinWidth = Math.max(MIN_NOTES_WIDTH, built.notes.length * 34 * NOTE_COMFORT);
    }
  }

  const graceCount = measure.events.filter(ev => ev.type === 'note' && ev.grace).length;
  if (graceCount) notesMinWidth += graceCount * GRACE_WIDTH_ALLOWANCE;

  const probeFirst = new VF.Stave(0, 0, 400);
  probeFirst.addClef(_vfClef(measure.clef));
  if (measure.key && measure.key !== 'C') probeFirst.addKeySignature(measure.key);
  const glyphWidthIfFirst = Math.max(glyphWidth, probeFirst.getNoteStartX() - probeFirst.getX());

  return {
    needClef,
    needKey,
    needTime,
    glyphWidth,
    glyphWidthIfFirst,
    notesMinWidth,
    totalMinWidth: glyphWidth + notesMinWidth + MEASURE_END_PAD,
  };
}

function _rememberEventGeom(partIdx, ev, x, y, sTop) {
  _eventGeoms.push({
    partIdx,
    index: ev.index,
    type: ev.type,
    consumes: !!ev.consumes,
    noteId: ev._id ?? null,
    x,
    y,
    sTop,
    beat: ev.beat ?? 0,
  });
}

function _computeVisibleDynamics(notes) {
  const visible = new Set();
  let active = null;
  for (let i = 0; i < notes.length; i++) {
    const ev = notes[i];
    if (ev.type === 'dynamic') {
      active = ev.dynamic;
    } else if (ev.type === 'note' && ev.dynamic) {
      const prev = notes[i - 1];
      if (prev?.type === 'dynamic' && prev.dynamic === ev.dynamic) {
        active = ev.dynamic;
      } else if (ev.dynamic !== active) {
        visible.add(i);
        active = ev.dynamic;
      }
    }
  }
  return visible;
}

function render(canvas, parts, global) {
  if (!canvas || !parts?.length) return;
  const VF = _vf();
  if (!VF) { _renderFallbackMessage(canvas); return; }

  _noteGeoms = new Map();
  _eventGeoms = [];
  _spanAnchor = global.spanAnchor ?? (
    global.spanAnchorId != null ? { partIdx: global.activePart ?? 0, noteId: global.spanAnchorId } : null
  );

  const paper = canvas.parentElement;
  const paperW = paper ? paper.getBoundingClientRect().width : 700;
  _cssW = Math.max(480, Math.floor(paperW));

  const numParts = parts.length;
  const partMeasures = parts.map(p => buildMeasures(p.notes, p.state));
  const numMeasures = Math.max(0, ...partMeasures.map(m => m.length));

  const partKinds = parts.map(p => _partSubstaffKinds(p.state?.category || 'struck-strings'));
  const partHeights = partKinds.map(kinds => kinds.map(_substaffHeight));
  const partTieState = Array.from({ length: numParts }, () => ({}));
  const partVisibleDyn = parts.map(p => _computeVisibleDynamics(p.notes || []));
  const pendingTies = [];

  const perPartInfo = [];
  const measureWidths = new Array(numMeasures).fill(0);

  for (let pi = 0; pi < numParts; pi++) {
    perPartInfo[pi] = [];
    for (let mi = 0; mi < numMeasures; mi++) {
      const m = partMeasures[pi][mi];
      if (!m) { perPartInfo[pi][mi] = null; continue; }
      const info = _measureVexInfo(VF, m, mi === 0);
      perPartInfo[pi][mi] = info;
      measureWidths[mi] = Math.max(measureWidths[mi], info.totalMinWidth);
    }
  }

  const rowGutter = numParts > 1 ? 20 : 0;
  const rowX0 = L_PAD + rowGutter;
  const rowUsable = Math.max(200, _cssW - R_PAD - ROW_END_SLACK - rowX0);

  const rows = [];
  let curRow = [];
  let curW = 0;
  for (let mi = 0; mi < numMeasures; mi++) {
    const minW = measureWidths[mi];
    if (curRow.length > 0 && curW + minW > rowUsable) {
      rows.push(curRow);
      curRow = [];
      curW = 0;
    }
    curRow.push(mi);
    curW += minW;
  }
  if (curRow.length > 0) rows.push(curRow);
  if (!rows.length) return;

  const sysH = _systemHeightFor(partHeights);
  const cssH = sysH * rows.length + 100;

  canvas.style.width = _cssW + 'px';
  canvas.style.height = cssH + 'px';
  canvas.width = _cssW;
  canvas.height = cssH;

  if (paper) {
    paper.style.height = cssH + 'px';
    paper.style.minHeight = cssH + 'px';
  }

  const renderer = new VF.Renderer(canvas, VF.Renderer.Backends.CANVAS);
  renderer.resize(_cssW, cssH);
  const ctx = renderer.getContext();
  if (ctx.clear) ctx.clear();
  _setInk(ctx, INK);

  rows.forEach((rowIdxs, ri) => {
    const glyphWidths = rowIdxs.map((mi, k) => {
      let maxG = 0;
      for (let pi = 0; pi < numParts; pi++) {
        const info = perPartInfo[pi][mi];
        if (!info) continue;
        const gw = k === 0 ? (info.glyphWidthIfFirst || info.glyphWidth) : info.glyphWidth;
        maxG = Math.max(maxG, gw || 0);
      }
      return maxG;
    });

    const notesMinWidths = rowIdxs.map(mi => {
      let maxN = 0;
      for (let pi = 0; pi < numParts; pi++) {
        if (perPartInfo[pi][mi]) maxN = Math.max(maxN, perPartInfo[pi][mi].notesMinWidth || MIN_NOTES_WIDTH);
      }
      return maxN;
    });

    const totalGlyphsW = glyphWidths.reduce((s, g) => s + g, 0);
    const totalPad = rowIdxs.length * MEASURE_END_PAD;
    const totalNotesMin = notesMinWidths.reduce((s, n) => s + n, 0);
    const availForNotes = Math.max(40, rowUsable - totalGlyphsW - totalPad);

    const widths = rowIdxs.map((_, k) => {
      const share = totalNotesMin > 0 ? (notesMinWidths[k] / totalNotesMin) * availForNotes : (availForNotes / rowIdxs.length);
      return glyphWidths[k] + share + MEASURE_END_PAD;
    });

    const xs = [];
    for (let k = 0, x = rowX0; k < widths.length; k++) {
      xs.push(x);
      x += widths[k];
    }

    const rowFirstStave = new Array(numParts).fill(null);
    let isLastInRow = false;

    function drawStaff(pi, m, clefOv, tieKey, sTop, x, w, isRowFirst, info, repStart, repEnd) {
      const stave = new VF.Stave(x, sTop, w);
      if (info.needClef || isRowFirst) stave.addClef(_vfClef(clefOv || m.clef));
      if (info.needKey || (isRowFirst && m.key && m.key !== 'C')) stave.addKeySignature(m.key);
      if (info.needTime) stave.addTimeSignature(m.timeSig);
      if (repStart) { try { stave.setBegBarType(VF.Barline.type.REPEAT_BEGIN); } catch (_) {} }
      if (repEnd)   { try { stave.setEndBarType(VF.Barline.type.REPEAT_END); } catch (_) {} }
      if (isLastInRow && !repEnd) {
        try { stave.setEndBarType(ri === rows.length - 1 ? VF.Barline.type.END : VF.Barline.type.SINGLE); } catch (_) {}
      }
      stave.setContext(ctx).draw();

      if (!partTieState[pi][tieKey]) partTieState[pi][tieKey] = { pending: null };
      const built = _buildMeasureNotes(VF, m, partTieState[pi][tieKey]);
      const anchors = [];

      if (built.notes.length) {
        const voice = new VF.Voice({ num_beats: measureBeats(m.timeSig) || 4, beat_value: 4 })
          .setMode(VF.Voice.Mode.SOFT);
        voice.addTickables(built.notes);
        const fmtW = Math.max(20, w - (stave.getNoteStartX() - stave.getX()) - 10);
        new VF.Formatter().joinVoices([voice]).format([voice], fmtW);

        const beamables = built.notes.filter(n => !built.tupletNotes.has(n) && (typeof n.isRest !== 'function' || !n.isRest()));
        let beams = [];
        try { beams = VF.Beam.generateBeams(beamables, { beam_rests: false }); }
        catch (err) { console.warn('rhythm space: beam generation failed', err); }

        voice.draw(ctx, stave);
        beams.forEach(b => b.setContext(ctx).draw());
        built.tupletBeams.forEach(b => b.setContext(ctx).draw());
        built.tuplets.forEach(t => t.setContext(ctx).draw());
        built.ties.forEach(t => pendingTies.push({ ...t, partIdx: pi }));

        built.noteMeta.forEach(({ ev, vexNote, _principal }) => {
          if (ev._synthetic) return;
          let gx;
          try {
            gx = vexNote.getAbsoluteX();
            if (!Number.isFinite(gx) && _principal) gx = _principal.getAbsoluteX() - 6;
          } catch (_) {
            gx = _principal ? _principal.getAbsoluteX() - 6 : stave.getX();
          }
          const gy = sTop + 2 * LS;
          _rememberEventGeom(pi, ev, gx, gy, sTop);
          anchors.push({ ev, x: gx, y: gy, vexNote });

          if (ev.type === 'note' && ev._id != null) {
            let stemUp = true;
            try { stemUp = vexNote.getStemDirection ? vexNote.getStemDirection() === 1 : true; } catch (_) {}
            _noteGeoms.set(`${pi}_${ev._id}`, {
              partIdx: pi, index: ev.index, x: gx, y: gy, sTop, stemUp,
              isTriplet: ev.duration === 'quarter-triplet', noteId: ev._id, vexNote,
            });
            _drawNoteMarkers(ctx, vexNote, gx, gy, ev, pi, global);
          }
        });
      }

      _drawMeasureMarks(ctx, m, anchors, stave, x, w, pi, sTop, partVisibleDyn[pi]);
      return stave;
    }

    for (let pi = 0; pi < numParts; pi++) {
      const kinds = partKinds[pi];
      const isGrand = kinds[1] === 'notation-bass';
      const isTabbed = kinds[1] === 'tab';
      const partTop = _partTopFor(ri, pi, partHeights);
      const secondTop = (isGrand || isTabbed) ? _subStaffTop(partTop, partHeights, pi, 1) : null;

      rowIdxs.forEach((mi, k) => {
        const m = partMeasures[pi][mi];
        const info = perPartInfo[pi][mi];
        if (!m) return;

        const repStart = m.events.some(ev => ev.type === 'repeat' && ev.direction === 'start');
        const repEnd = m.events.some(ev => ev.type === 'repeat' && ev.direction === 'end');
        const isRowFirst = k === 0;
        isLastInRow = k === rowIdxs.length - 1;

        const split = isGrand ? _splitGrandStaffEvents(m) : null;
        const stave = drawStaff(
          pi, isGrand ? split.treble : m, isGrand ? 'treble' : null, isGrand ? 'treble' : 'main',
          partTop, xs[k], widths[k], isRowFirst, info, repStart, repEnd
        );
        if (!rowFirstStave[pi]) rowFirstStave[pi] = stave;

        let secondStave = null;
        if (isGrand) {
          secondStave = drawStaff(
            pi, split.bass, 'bass', 'bass',
            secondTop, xs[k], widths[k], isRowFirst, info, repStart, repEnd
          );
          if (isRowFirst) {
            try {
              const brace = new VF.StaveConnector(stave, secondStave);
              brace.setType(VF.StaveConnector.type.BRACE);
              brace.setContext(ctx).draw();
            } catch (_) {}
          }
        } else if (isTabbed) {
          secondStave = new VF.TabStave(xs[k], secondTop, widths[k]);
          if (isRowFirst) secondStave.addClef('tab');
          secondStave.setContext(ctx).draw();

          const tabNotes = _buildTabNotesForMeasure(VF, m);
          if (tabNotes.length) {
            try {
              const tVoice = new VF.Voice({ num_beats: measureBeats(m.timeSig) || 4, beat_value: 4 })
                .setMode(VF.Voice.Mode.SOFT);
              tVoice.addTickables(tabNotes);
              const tFmtW = Math.max(20, widths[k] - (secondStave.getNoteStartX() - secondStave.getX()) - 10);
              new VF.Formatter().joinVoices([tVoice]).format([tVoice], tFmtW);
              tVoice.draw(ctx, secondStave);
            } catch (err) {
              console.warn('rhythm space: TAB staff draw failed', err);
            }
          }
        }

        if ((isGrand || isTabbed) && isRowFirst && secondStave) {
          try {
            const conn = new VF.StaveConnector(stave, secondStave);
            conn.setType(VF.StaveConnector.type.SINGLE_LEFT);
            conn.setContext(ctx).draw();
          } catch (_) {}
        }
      });
    }

    if (numParts > 1) {
      for (let pi = 0; pi < numParts - 1; pi++) {
        if (!rowFirstStave[pi] || !rowFirstStave[pi + 1]) continue;
        const conn = new VF.StaveConnector(rowFirstStave[pi], rowFirstStave[pi + 1]);
        conn.setType(pi === 0 ? VF.StaveConnector.type.BRACE : VF.StaveConnector.type.SINGLE_LEFT);
        conn.setContext(ctx).draw();
      }
      if (rowFirstStave[0] && rowFirstStave[numParts - 1]) {
        const barConn = new VF.StaveConnector(rowFirstStave[0], rowFirstStave[numParts - 1]);
        barConn.setType(VF.StaveConnector.type.SINGLE_LEFT);
        barConn.setContext(ctx).draw();
      }
    }

    if (ri === 0 && numParts > 1) {
      for (let pi = 0; pi < numParts; pi++) {
        const sTop = _partTopFor(ri, pi, partHeights);
        _setFillInk(ctx, INK);
        _setFont(ctx, "italic 12px 'EB Garamond', serif");
        ctx.fillText(parts[pi].name || `Part ${pi + 1}`, L_PAD, sTop + 2 * LS);
      }
    }
  });

  _drawTies(ctx, pendingTies);
  for (let pi = 0; pi < numParts; pi++) {
    _drawPartSlurs(ctx, parts[pi].slurs || [], pi);
    _drawPartHairpins(VF, ctx, parts[pi].hairpins || [], pi);
  }
  if (global.blinkOn) _drawCursor(ctx, global);
}

function _setInk(ctx, color) {
  _setFillInk(ctx, color);
  if (ctx.setStrokeStyle) ctx.setStrokeStyle(color); else ctx.strokeStyle = color;
}

function _setFillInk(ctx, color) {
  if (ctx.setFillStyle) ctx.setFillStyle(color); else ctx.fillStyle = color;
}

function _setStrokeInk(ctx, color) {
  if (ctx.setStrokeStyle) ctx.setStrokeStyle(color); else ctx.strokeStyle = color;
}

function _setLineW(ctx, w) {
  if (ctx.setLineWidth) ctx.setLineWidth(w); else ctx.lineWidth = w;
}

function _setFont(ctx, spec) {
  if (ctx.setFont) ctx.setFont(spec); else ctx.font = spec;
}

const DRAWABLE_MARK_TYPES = new Set([
  'dynamic', 'text-mark', 'text', 'rehearsal', 'segno', 'coda', 'nav', 'pedal',
]);

const _NAV_LABELS = {
  'fine':       'Fine',
  'ds-al-coda': 'D.S. al Coda',
  'dc-al-capo': 'D.C. al Capo',
  'ds-al-fine': 'D.S. al Fine',
  'dc-al-fine': 'D.C. al Fine',
};

function _markZone(ev) {
  if (!ev) return 'below';
  if (ev.type === 'dynamic') return 'dynamic';
  if (ev.type === 'pedal') return 'pedal';
  if (ev.type === 'text-mark') return ev.subtype === 'tempo' ? 'above' : 'below';
  if (ev.type === 'text') return /^capo\b/i.test(ev.text || '') ? 'above' : 'below';
  return 'above';
}

function _markLabel(ev) {
  if (!ev) return '';
  if (ev.type === 'dynamic') return (ev.dynamicValues || [ev.dynamic]).filter(Boolean).join(' / ');
  if (ev.type === 'text-mark' || ev.type === 'text') return ev.text || '';
  if (ev.type === 'rehearsal') return ev.label || '';
  if (ev.type === 'segno') return '\uD834\uDD0B';
  if (ev.type === 'coda') return '\uD834\uDD0C';
  if (ev.type === 'pedal') return ev.pedal === 'down' ? 'Ped.' : '\u204E';
  if (ev.type === 'nav') return _NAV_LABELS[ev.nav] || ev.nav || '';
  return '';
}

function _markFont(ev) {
  if (ev.type === 'dynamic') return "italic bold 19px 'EB Garamond', serif";
  if (ev.type === 'rehearsal') return "bold 16px 'EB Garamond', serif";
  if (ev.type === 'segno' || ev.type === 'coda') return '23px serif';
  if (ev.type === 'pedal') return "italic 16px 'EB Garamond', serif";
  if (ev.type === 'text' && /^capo\b/i.test(ev.text || '')) return "600 16px 'EB Garamond', serif";
  return "italic 16px 'EB Garamond', serif";
}

function _textWidth(ctx, text, fallback = 30) {
  try {
    const m = ctx.measureText ? ctx.measureText(text) : null;
    return Math.max(1, m?.width || fallback);
  } catch (_) {
    return fallback;
  }
}

function _anchorXForMark(ev, anchors, stave, measureX, measureW) {
  if (anchors.length) {
    const anchored = anchors.find(a => a.ev._id != null && ev.anchorId === a.ev._id);
    if (anchored) return anchored.x;
    const beat = ev.beat ?? 0;
    const atOrAfter = anchors.find(a => (a.ev.beat ?? 0) >= beat - 1e-9);
    if (atOrAfter) return atOrAfter.x;
    return anchors[anchors.length - 1].x + 24;
  }

  const cap = Math.max(1, measureBeats(ev.effectiveTimeSig || ev.timeSig || '4/4') || 4);
  const noteStart = stave.getNoteStartX ? stave.getNoteStartX() : measureX + 40;
  const usable = Math.max(20, measureW - (noteStart - measureX) - MEASURE_END_PAD);
  return noteStart + Math.max(0, Math.min(1, (ev.beat ?? 0) / cap)) * usable;
}

function _collectMeasureMarks(measure, visibleDynIndices) {
  const marks = [];
  for (const ev of measure.events) {
    if (!ev.consumes && DRAWABLE_MARK_TYPES.has(ev.type)) marks.push(ev);
    if (ev.consumes && ev.type === 'note' && ev.dynamic && visibleDynIndices?.has(ev.index)) {
      marks.push({
        _id: `${ev._id || ev.index}_dynamic`,
        type: 'dynamic',
        dynamic: ev.dynamic,
        beat: ev.beat,
        index: ev.index,
        anchorId: ev._id,
        effectiveTimeSig: ev.timeSig,
      });
    }
  }

  const merged = [];
  for (const ev of marks) {
    if (ev.type !== 'dynamic') { merged.push(ev); continue; }
    const sameBeat = merged.find(m => m.type === 'dynamic' && Math.abs((m.beat ?? 0) - (ev.beat ?? 0)) < 1e-9);
    if (sameBeat) {
      if (!sameBeat.dynamicValues.includes(ev.dynamic)) sameBeat.dynamicValues.push(ev.dynamic);
    } else {
      merged.push({ ...ev, dynamicValues: [ev.dynamic] });
    }
  }
  return merged.sort((a, b) => (a.beat ?? 0) - (b.beat ?? 0) || (a.index ?? 0) - (b.index ?? 0));
}

function _layoutMeasureMarks(ctx, marks, anchors, stave, measureX, measureW) {
  const lanes = { above: [], below: [] };
  const prio = ev => (ev.type === 'dynamic' ? 0 : ev.type === 'pedal' ? 2 : 1);
  const ordered = [...marks].sort((a, b) =>
    prio(a) - prio(b) || (a.beat ?? 0) - (b.beat ?? 0) || (a.index ?? 0) - (b.index ?? 0)
  );

  return ordered.map(ev => {
    _setFont(ctx, _markFont(ev));
    const rawW = _textWidth(ctx, _markLabel(ev), ev.type === 'dynamic' ? 24 : 42);
    const w = ev.type === 'rehearsal' ? rawW + 10 : rawW;
    const zone = _markZone(ev);
    const laneZone = zone === 'above' ? 'above' : 'below';
    const anchorX = _anchorXForMark(ev, anchors, stave, measureX, measureW);
    const centered = ev.type === 'dynamic' || ev.type === 'segno' || ev.type === 'coda';
    const x = Math.max(measureX + 3, Math.min(measureX + measureW - w - 3, centered ? anchorX - w / 2 : anchorX));

    const firstLane = zone === 'pedal' ? 2 : 0;
    let lane = lanes[laneZone].findIndex((endX, idx) => idx >= firstLane && x >= endX + 8);
    if (lane === -1) {
      lane = Math.max(firstLane, lanes[laneZone].length);
      while (lanes[laneZone].length <= lane) lanes[laneZone].push(-Infinity);
    }
    lanes[laneZone][lane] = x + w;
    return { ev, x, width: w, zone, lane };
  });
}

function _belowMarkObstacle(anchors, staffBottom, markX, markW) {
  const markRight = markX + markW;
  let bottom = staffBottom;
  for (const a of anchors) {
    if (a.x + 12 < markX || a.x - 12 > markRight) continue;
    try {
      const ys = a.vexNote?.getYs?.();
      if (Array.isArray(ys) && ys.length) bottom = Math.max(bottom, ...ys.map(y => y + 6));
    } catch (_) {}
  }
  return bottom;
}

function _drawMeasureMarks(ctx, measure, anchors, stave, measureX, measureW, partIdx, sTop, visibleDynIndices) {
  const marks = _collectMeasureMarks(measure, visibleDynIndices);
  if (!marks.length) return;

  const laidOut = _layoutMeasureMarks(ctx, marks, anchors, stave, measureX, measureW);
  const staffBottom = stave.getBottomLineY ? stave.getBottomLineY() : sTop + 4 * LS;
  for (const mark of laidOut) {
    const y = mark.zone === 'above'
      ? sTop - 18 - mark.lane * 20
      : Math.max(staffBottom + 12, _belowMarkObstacle(anchors, staffBottom, mark.x, mark.width) + 5) + mark.lane * 20;
    _rememberEventGeom(partIdx, mark.ev, mark.x, y, sTop);
    _drawAttrEvent(ctx, mark.ev, mark.x, y);
  }
}

function _drawCapoGlyph(ctx, x, y, text) {
  const tw = _textWidth(ctx, text, 40);
  const cx = x + tw / 2;
  const topY = y + 4;

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  ctx.lineWidth = 0.8;
  _setStrokeInk(ctx, 'rgba(26, 16, 6, 0.35)');
  for (let i = 0; i < 3; i++) {
    const sy = topY + 2 + i * 2.8;
    ctx.beginPath();
    ctx.moveTo(cx - 10, sy);
    ctx.lineTo(cx + 10, sy);
    ctx.stroke();
  }

  _setStrokeInk(ctx, INK);
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(cx, topY);
  ctx.lineTo(cx, topY + 9.5);
  ctx.stroke();

  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(cx, topY + 0.5);
  ctx.bezierCurveTo(cx - 6, topY - 1.5, cx - 7.5, topY + 4, cx - 3.5, topY + 8.5);
  ctx.stroke();

  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(cx - 3.5, topY + 8.5);
  ctx.quadraticCurveTo(cx - 6.5, topY + 11.5, cx - 8.5, topY + 12);
  ctx.stroke();

  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(cx - 3.5, topY + 5, 0.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function _drawAttrEvent(ctx, ev, x, y) {
  if (!DRAWABLE_MARK_TYPES.has(ev.type)) return;

  _setFont(ctx, _markFont(ev));
  if (ev.type === 'dynamic') _setFillInk(ctx, '#1e1206');
  else if (ev.type === 'pedal') _setFillInk(ctx, '#3a2810');
  else _setFillInk(ctx, INK);

  if (ev.type === 'rehearsal') {
    const lbl = ev.label || '';
    const tw = _textWidth(ctx, lbl, 10);
    const pad = 4;
    const ry = y - 14;
    _setStrokeInk(ctx, INK);
    _setLineW(ctx, 1.5);
    ctx.beginPath();
    ctx.rect(x, ry, tw + pad * 2, 18);
    ctx.stroke();
    ctx.fillText(lbl, x + pad, ry + 13);
    return;
  }

  const label = _markLabel(ev);
  ctx.fillText(label, x, y);
  if (ev.type === 'text' && /^capo\b/i.test(label)) {
    _drawCapoGlyph(ctx, x, y, label);
  }
}

function _drawNoteMarkers(ctx, vexNote, x, y, ev, partIdx, global) {
  const bbox = vexNote.getBoundingBox ? vexNote.getBoundingBox() : null;
  const cy = bbox ? bbox.y + bbox.h / 2 : y;

  if (ev.index === global.cursor - 1) {
    ctx.save();
    _setStrokeInk(ctx, CURSOR_C);
    _setFillInk(ctx, 'rgba(245, 158, 11, 0.18)');
    _setLineW(ctx, 2.0);
    ctx.beginPath();
    ctx.arc(x, cy, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (_spanAnchor && _spanAnchor.partIdx === partIdx && ev._id === _spanAnchor.noteId) {
    ctx.save();
    _setStrokeInk(ctx, SPAN_ANCHOR_C);
    _setLineW(ctx, 2.4);
    ctx.beginPath();
    ctx.arc(x, cy, 12, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function _drawTies(ctx, ties) {
  for (const { tie, fromId, toId, partIdx } of ties) {
    let from = fromId != null ? _noteGeoms.get(`${partIdx}_${fromId}`) : null;
    let to = toId != null ? _noteGeoms.get(`${partIdx}_${toId}`) : null;
    if (!from || !to) {
      _noteGeoms.forEach(g => {
        if (g.partIdx !== partIdx) return;
        if (!from && g.vexNote === tie.notes.first_note) from = g;
        if (!to && g.vexNote === tie.notes.last_note) to = g;
      });
    }

    if (from && to && from.sTop !== to.sTop) {
      const [g0, g1] = from.index <= to.index ? [from, to] : [to, from];
      const side = _slurSide(g0, g1);
      _drawSlurRowEdge(ctx, g0, 'end', side);
      _drawSlurRowEdge(ctx, g1, 'start', side);
    } else {
      tie.setContext(ctx).draw();
    }
  }
}

function _drawPartSlurs(ctx, slurs, partIdx) {
  const sameRow = [];

  for (const slur of slurs) {
    const from = _noteGeoms.get(`${partIdx}_${slur.fromId}`);
    const to = _noteGeoms.get(`${partIdx}_${slur.toId}`);
    if (!from?.vexNote || !to?.vexNote) continue;
    const [g0, g1] = from.index <= to.index ? [from, to] : [to, from];

    if (g0.sTop === g1.sTop) {
      const x0 = g0.x + 2;
      const x1 = g1.x + 2;
      if (x1 > x0) sameRow.push({ g0, g1, x0, x1 });
    } else {
      const side = _slurSide(g0, g1);
      _drawSlurRowEdge(ctx, g0, 'end', side);
      _drawSlurRowEdge(ctx, g1, 'start', side);
    }
  }

  sameRow.sort((a, b) => a.x0 - b.x0 || b.x1 - a.x1);
  const laneEnds = { above: [], below: [] };
  for (const item of sameRow) {
    const span = _slurSpanBounds(partIdx, item.g0, item.g1);
    const side = _slurSideForSpan(partIdx, item.g0, item.g1);
    const ends = laneEnds[side];
    let lane = ends.findIndex(endX => item.x0 > endX + 8);
    if (lane === -1) {
      lane = ends.length;
      ends.push(item.x1);
    } else {
      ends[lane] = item.x1;
    }
    _drawSameRowSlur(ctx, partIdx, item.g0, item.g1, item.x0, item.x1, side, lane, span);
  }
}

function _drawSameRowSlur(ctx, partIdx, g0, g1, x0, x1, side, lane, span = null) {
  try {
    const y0 = _slurAttachmentY(g0, side);
    const y1 = _slurAttachmentY(g1, side);
    const bend = 8 + Math.min(lane, 2) * 3;
    const baseCtrlY = side === 'above' ? Math.min(y0, y1) - bend : Math.max(y0, y1) + bend;
    const ctrlY = _slurClearanceControlY(partIdx, g0, g1, x0, x1, y0, y1, baseCtrlY, side, span);

    _setStrokeInk(ctx, INK);
    _setLineW(ctx, 1.35);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(x0 + (x1 - x0) * 0.28, ctrlY, x0 + (x1 - x0) * 0.72, ctrlY, x1, y1);
    ctx.stroke();
  } catch (err) {
    console.warn('rhythm space: slur draw failed', err);
  }
}

function _slurSideForSpan(partIdx, g0, g1) {
  const left = Math.min(g0.x, g1.x) - 4;
  const right = Math.max(g0.x, g1.x) + 4;
  let up = 0;
  let down = 0;
  _noteGeoms.forEach(g => {
    if (g.partIdx !== partIdx || g.sTop !== g0.sTop || g.x < left || g.x > right) return;
    if (g.stemUp) up++;
    else down++;
  });
  if (up === down) return _slurSide(g0, g1);
  return up > down ? 'below' : 'above';
}

function _slurClearanceControlY(partIdx, g0, g1, x0, x1, y0, y1, ctrlY, side, span) {
  const left = Math.min(g0.x, g1.x) + 8;
  const right = Math.max(g0.x, g1.x) - 8;
  let safeY = ctrlY;

  _noteGeoms.forEach(g => {
    if (g.partIdx !== partIdx || g.sTop !== g0.sTop || g.x < left || g.x > right || g === g0 || g === g1) return;

    let ys = [];
    try {
      const noteYs = g.vexNote?.getYs?.();
      if (Array.isArray(noteYs)) ys = noteYs.filter(Number.isFinite);
    } catch (_) {}
    if (!ys.length) return;

    let obsY = side === 'above' ? Math.min(...ys) - 5 : Math.max(...ys) + 5;
    try {
      const stem = g.vexNote?.getStemExtents?.();
      if (side === 'above' && g.stemUp && Number.isFinite(stem?.topY)) obsY = Math.min(obsY, stem.topY - 3);
      else if (side === 'below' && !g.stemUp && Number.isFinite(stem?.bottomY)) obsY = Math.max(obsY, stem.bottomY + 3);
    } catch (_) {}

    if (side === 'above' && span?.hasTriplet) obsY -= 14;

    const t = _slurParameterAtX(x0, x1, g.x);
    if (t <= 0 || t >= 1) return;
    const omt = 1 - t;
    const curveY = omt ** 3 * y0 + 3 * omt ** 2 * t * ctrlY + 3 * omt * t ** 2 * ctrlY + t ** 3 * y1;
    const weight = 3 * t * omt;
    if (weight <= 0) return;

    if (side === 'above') {
      const targetY = obsY - 3;
      if (curveY > targetY) safeY = Math.min(safeY, ctrlY - (curveY - targetY) / weight);
    } else {
      const targetY = obsY + 3;
      if (curveY < targetY) safeY = Math.max(safeY, ctrlY + (targetY - curveY) / weight);
    }
  });

  return safeY;
}

function _slurParameterAtX(x0, x1, targetX) {
  const span = x1 - x0;
  const xAt = t => {
    const omt = 1 - t;
    return omt ** 3 * x0 + 3 * omt ** 2 * t * (x0 + span * 0.28) + 3 * omt * t ** 2 * (x0 + span * 0.72) + t ** 3 * x1;
  };
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (xAt(mid) < targetX) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function _slurSide(g0, g1) {
  return g0.stemUp ? 'below' : 'above';
}

function _slurAttachmentY(g, side = 'above') {
  let headTop = g.sTop - 2;
  let headBottom = g.sTop + 4 * LS + 2;
  try {
    const ys = g.vexNote.getYs?.();
    if (Array.isArray(ys) && ys.length) {
      headTop = Math.min(...ys) - 4;
      headBottom = Math.max(...ys) + 4;
    }
  } catch (_) {}
  return side === 'below' ? headBottom : headTop;
}

function _slurSpanBounds(partIdx, g0, g1) {
  const lo = Math.min(g0.x, g1.x) - 4;
  const hi = Math.max(g0.x, g1.x) + 4;
  let hasTriplet = false;
  _noteGeoms.forEach(g => {
    if (g.partIdx === partIdx && g.sTop === g0.sTop && g.x >= lo && g.x <= hi && g.isTriplet) {
      hasTriplet = true;
    }
  });
  return { hasTriplet };
}

function _drawSlurRowEdge(ctx, g, which, side = 'above') {
  const y = _slurAttachmentY(g, side);
  const x0 = which === 'end' ? g.x + 6 : L_PAD;
  const x1 = which === 'end' ? _cssW - R_PAD - ROW_END_SLACK : g.x - 6;
  if (x1 <= x0) return;

  _setStrokeInk(ctx, INK);
  _setLineW(ctx, 1.4);
  ctx.beginPath();
  ctx.moveTo(x0, y);
  ctx.quadraticCurveTo((x0 + x1) / 2, y + (side === 'above' ? -6 : 6), x1, y);
  ctx.stroke();
}

function _drawPartHairpins(VF, ctx, hairpins, partIdx) {
  for (const hp of hairpins) {
    const g0 = _noteGeoms.get(`${partIdx}_${hp.fromId}`);
    const g1 = _noteGeoms.get(`${partIdx}_${hp.toId}`);
    if (!g0?.vexNote || !g1?.vexNote) continue;
    try {
      const type = hp.type === 'decresc' ? VF.StaveHairpin.type.DECRESC : VF.StaveHairpin.type.CRESC;
      const hairpin = new VF.StaveHairpin({ first_note: g0.vexNote, last_note: g1.vexNote }, type);
      hairpin.setPosition(VF.Modifier.Position.BELOW);
      hairpin.setContext(ctx).draw();
    } catch (err) {
      console.warn('rhythm space: hairpin draw failed', err);
    }
  }
}

function _drawCursor(ctx, global) {
  const ap = global.activePart ?? 0;
  const candidates = _eventGeoms
    .filter(g => g.partIdx === ap && g.consumes)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (!candidates.length) return;

  const target = candidates.find(g => g.index >= global.cursor);
  const cx = target ? target.x : candidates[candidates.length - 1].x + 24;
  const sTop = target ? target.sTop : candidates[candidates.length - 1].sTop;

  ctx.save();
  _setStrokeInk(ctx, CURSOR_C);
  _setLineW(ctx, 2.0);
  if (ctx.shadowColor !== undefined) {
    ctx.shadowColor = 'rgba(245, 158, 11, 0.45)';
    ctx.shadowBlur = 4;
  }
  ctx.beginPath();
  ctx.moveTo(cx, sTop - 12);
  ctx.lineTo(cx, sTop + 4 * LS + 12);
  ctx.stroke();
  ctx.restore();
}

function hitTest(partIdx, x, y, opts = {}) {
  const notesOnly = !!opts.notesOnly;
  const candidates = _eventGeoms.filter(g => g.partIdx === partIdx && (notesOnly ? g.type === 'note' : g.consumes));

  let best = null;
  let bestScore = Infinity;
  for (const g of candidates) {
    const dy = Math.abs(y - (g.y ?? g.sTop + 2 * LS));
    const dx = Math.abs(x - g.x);
    if (notesOnly && (dx > 30 || dy > 34)) continue;
    const score = dx + Math.max(0, dy - 10) * 1.8;
    if (score < bestScore) {
      best = g;
      bestScore = score;
    }
  }
  if (!best) return null;
  const direct = Math.abs(x - best.x) <= 16;
  return {
    ...best,
    cursorIndex: direct ? best.index + 1 : best.index + (x > best.x + 4 ? 1 : 0),
  };
}

window.MusicEngine = {
  DUR_KEY_MAP,
  DUR_LABELS,
  DUR_BEATS,
  DYNAMICS,
  noteToChrom,
  chromToNote,
  beatOf,
  measureBeats,
  isBeamable,
  isAttr,
  buildMeasures,
  measureSpaceAt,
  keyAccidentals,
  defaultAccForKey,
  normalizeAcc,
  resolveAccidental,
  accidentalContextAt,
  accidentalForNoteAt,
  render,
  KEY_SIGS,
  systemHeight,
  partStaffTop,
  getNoteGeom: (partIdx, noteId) => _noteGeoms.get(`${partIdx}_${noteId}`),
  getAllNoteGeoms: () => _noteGeoms,
  getEventGeoms: partIdx => _eventGeoms.filter(g => partIdx == null || g.partIdx === partIdx),
  hitTest,
};
