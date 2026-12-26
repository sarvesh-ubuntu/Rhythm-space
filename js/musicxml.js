'use strict';

const DIVISIONS = 8;

const RYM_TO_MXL_TYPE = {
  'whole':                'whole',
  'whole-dotted':         'whole',
  'half':                 'half',
  'half-dotted':          'half',
  'quarter':              'quarter',
  'quarter-dotted':       'quarter',
  'quarter-triplet':      'eighth',
  'eighth':               'eighth',
  'eighth-dotted':        'eighth',
  'sixteenth':            '16th',
  'sixteenth-dotted':     '16th',
  'thirty-second':        '32nd',
  'thirty-second-dotted': '32nd',
};

const RYM_TO_MXL_DIVS = {
  'whole':                32,
  'whole-dotted':         48,
  'half':                 16,
  'half-dotted':          24,
  'quarter':               8,
  'quarter-dotted':       12,
  'quarter-triplet':       Math.round(4 * 2 / 3),
  'eighth':                4,
  'eighth-dotted':         6,
  'sixteenth':             2,
  'sixteenth-dotted':      3,
  'thirty-second':         1,
  'thirty-second-dotted':  Math.round(1 * 1.5),
};

const MXL_TYPE_TO_RYM = {
  'whole':   'whole',
  'half':    'half',
  'quarter': 'quarter',
  'eighth':  'eighth',
  '16th':    'sixteenth',
  '32nd':    'thirty-second',
  '64th':    'thirty-second',
};

// MXL_ prefix avoids top-level const collisions with engine.js in classic <script> scope.
const MXL_DUR_BEATS = {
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

const MXL_KEY_SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const MXL_KEY_FLAT_ORDER  = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
const _CHROM_VAL = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const _KNOWN_DYNAMICS = new Set(
  window.MusicEngine?.DYNAMICS || [
    'pppp', 'ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'ffff',
    'sfz', 'sfp', 'fp', 'fz', 'rf', 'rfz',
  ]
);

const NAV_LABELS = {
  'fine':       'Fine',
  'ds-al-coda': 'D.S. al Coda',
  'dc-al-capo': 'D.C. al Capo',
  'ds-al-fine': 'D.S. al Fine',
  'dc-al-fine': 'D.C. al Fine',
};
const NAV_LABELS_REV = Object.fromEntries(Object.entries(NAV_LABELS).map(([k, v]) => [v, k]));

const NAV_SOUND_ATTR = {
  'fine':       'fine="yes"',
  'dc-al-capo': 'dacapo="yes"',
  'dc-al-fine': 'dacapo="yes"',
  'ds-al-coda': 'dalsegno="segno1"',
  'ds-al-fine': 'dalsegno="segno1"',
};

function _uid() { return Date.now() + Math.random(); }

function _escXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function _measureBeats(ts) {
  const [n, d] = String(ts || '4/4').split('/');
  return (parseInt(n, 10) || 4) * (4 / (parseInt(d, 10) || 4));
}

function _durationDivsToRym(durText, divisions) {
  const raw = parseFloat(durText || '');
  const divs = parseFloat(divisions || 1);
  if (!Number.isFinite(raw) || !Number.isFinite(divs) || divs <= 0) return null;

  const beats = raw / divs;
  let best = null;
  let bestDiff = Infinity;
  for (const [dur, durBeats] of Object.entries(MXL_DUR_BEATS)) {
    const diff = Math.abs(durBeats - beats);
    if (diff < bestDiff) {
      best = dur;
      bestDiff = diff;
    }
  }
  return bestDiff <= 0.03 ? best : null;
}

function _clefSign(clef) {
  if (clef === 'bass') return 'F';
  if (clef === 'alto' || clef === 'tenor') return 'C';
  return 'G';
}

function _clefLine(clef) {
  if (clef === 'bass' || clef === 'tenor') return 4;
  if (clef === 'alto') return 3;
  return 2;
}

function _fifthsToKey(fifths) {
  const map = {
    '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#',
    '-1': 'F', '-2': 'Bb', '-3': 'Eb', '-4': 'Ab', '-5': 'Db', '-6': 'Gb', '-7': 'Cb',
  };
  return map[String(fifths)] || 'C';
}

function _keyToFifths(key) {
  const ks = window.MusicEngine?.KEY_SIGS?.[key];
  if (ks) return ks.type === 'sharp' ? ks.count : ks.type === 'flat' ? -ks.count : 0;
  const table = {
    C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7,
    F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
  };
  return table[key] ?? 0;
}

function _normalizeDynamicTag(tag) {
  if (_KNOWN_DYNAMICS.has(tag)) return tag;
  console.warn(`rhythm space: unrecognized dynamic marking "${tag}" — imported as mf`);
  return 'mf';
}

function _mxlToRymClef(sign, line) {
  if (sign === 'F') return 'bass';
  if (sign === 'C') return line === '3' ? 'alto' : 'tenor';
  if (sign !== 'G') console.warn(`rhythm space: unrecognized clef sign "${sign}" — imported as treble`);
  return 'treble';
}

function _categoryFromMidiProgram(prog) {
  const p = parseInt(prog, 10);
  if (!p || isNaN(p)) return null;
  if (p <= 8)   return 'struck-strings';
  if (p <= 16)  return 'metal-percussion';
  if (p <= 24)  return 'sustained-keys';
  if (p <= 40)  return 'plucked-strings';
  if (p <= 55)  return 'bowed-strings';
  if (p <= 64)  return 'brass';
  if (p <= 72)  return 'reed-winds';
  if (p <= 80)  return 'open-winds';
  if (p <= 104) return 'sustained-keys';
  if (p <= 112) return 'plucked-strings';
  if (p <= 120) return 'tuned-bars';
  if (p <= 128) return 'membrane-percussion';
  return null;
}

function _matchCategory(name) {
  const lower = (name || '').toLowerCase();
  const legacy = {
    piano: 'struck-strings',
    guitar: 'plucked-strings', banjo: 'plucked-strings', ukulele: 'plucked-strings', harp: 'plucked-strings',
    violin: 'bowed-strings', viola: 'bowed-strings', cello: 'bowed-strings', bass: 'bowed-strings', contrabass: 'bowed-strings',
    organ: 'sustained-keys',
    flute: 'open-winds', piccolo: 'open-winds',
    clarinet: 'reed-winds', oboe: 'reed-winds', bassoon: 'reed-winds', saxophone: 'reed-winds', sax: 'reed-winds',
    trumpet: 'brass', horn: 'brass', trombone: 'brass', tuba: 'brass', cornet: 'brass', euphonium: 'brass',
    marimba: 'tuned-bars', xylophone: 'tuned-bars', vibraphone: 'tuned-bars',
    celesta: 'metal-percussion', glockenspiel: 'metal-percussion', bell: 'metal-percussion',
    timpani: 'membrane-percussion', drum: 'membrane-percussion', drums: 'membrane-percussion', percussion: 'membrane-percussion',
  };
  for (const key in legacy) {
    if (lower.includes(key)) return legacy[key];
  }
  if (lower.includes('string')) return 'bowed-strings';
  if (lower.includes('brass')) return 'brass';
  if (lower.includes('wind') || lower.includes('reed')) return 'reed-winds';
  if (lower.includes('key') || lower.includes('synth')) return 'sustained-keys';
  return 'struck-strings';
}

function _newAccidentalCtx(key) {
  const state = { C: null, D: null, E: null, F: null, G: null, A: null, B: null };
  const fifths = _keyToFifths(key);
  if (fifths) {
    const order = fifths > 0 ? MXL_KEY_SHARP_ORDER : MXL_KEY_FLAT_ORDER;
    const acc = fifths > 0 ? '#' : 'b';
    for (let i = 0; i < Math.abs(fifths); i++) state[order[i]] = acc;
  }
  return { state };
}

function _normAcc(a) { return a === '#' || a === 'b' ? a : null; }

function _accidentalNeedsDisplay(ctx, pi) {
  const letter = pi.pitch;
  const sounding = _normAcc(pi.accidental ?? pi.acc ?? null);
  const inForce = Object.prototype.hasOwnProperty.call(ctx.state, letter) ? ctx.state[letter] : null;
  const needed = sounding !== (inForce ?? null);
  ctx.state[letter] = sounding;
  return needed;
}

function _chromOf(pi) {
  const alt = pi.accidental === '#' ? 1 : pi.accidental === 'b' ? -1 : 0;
  return (pi.octave ?? 4) * 12 + (_CHROM_VAL[pi.pitch] ?? 0) + alt;
}

const _DECORATION_TYPES = new Set([
  'dynamic', 'text-mark', 'text', 'rehearsal', 'pedal', 'segno', 'coda', 'nav',
]);

function _buildExportMeasures(part) {
  const EPS = 1e-9;
  const measures = [];
  let beat = 0;
  let clef = part.clef || 'treble';
  let key = part.key || 'C';
  let timeSig = part.timeSig || '4/4';
  let cap = _measureBeats(timeSig);

  const pushMeasure = () => {
    const m = { number: measures.length + 1, startClef: clef, startKey: key, startTimeSig: timeSig, events: [] };
    cap = _measureBeats(timeSig);
    beat = 0;
    measures.push(m);
    return m;
  };
  const hasNotes = m => m.events.some(e => e.type === 'note' || e.type === 'rest');

  let cur = pushMeasure();

  for (const ev of part.notes || []) {
    if (ev.type === 'clef')    { clef = ev.clef;       cur.events.push({ ...ev, _attrChange: true }); continue; }
    if (ev.type === 'key')     { key = ev.key;         cur.events.push({ ...ev, _attrChange: true }); continue; }
    if (ev.type === 'timesig') { timeSig = ev.timesig; cap = _measureBeats(timeSig); cur.events.push({ ...ev, _attrChange: true }); continue; }

    if (ev.type === 'repeat') {
      if (ev.direction === 'end') {
        if (beat <= EPS && !hasNotes(cur) && measures.length > 0) {
          measures[measures.length - 1].events.push(ev);
        } else {
          cur.events.push(ev);
          cur = pushMeasure();
        }
      } else {
        if (beat > EPS || hasNotes(cur)) cur = pushMeasure();
        cur.events.push(ev);
      }
      continue;
    }

    if (_DECORATION_TYPES.has(ev.type)) {
      cur.events.push(ev);
      continue;
    }
    if (ev.type !== 'note' && ev.type !== 'rest') continue;

    const b = MXL_DUR_BEATS[ev.duration] ?? 0;
    if (beat > EPS && beat + b > cap + EPS) cur = pushMeasure();
    cur.events.push(ev);
    beat += b;
    if (Math.abs(beat - cap) < EPS) cur = pushMeasure();
  }

  if (cur.events.length === 0 && measures.length > 1) measures.pop();
  if (measures.length === 0) {
    measures.push({ number: 1, startClef: clef, startKey: key, startTimeSig: timeSig, events: [] });
  }
  return measures;
}

function _computeSlurLayout(part) {
  const layout = new Map();
  const raw = part.slurs || [];
  if (!raw.length) return layout;

  const notesOnly = (part.notes || []).filter(n => n.type === 'note');
  const idxOf = id => notesOnly.findIndex(n => n._id === id);

  const slurs = raw
    .map(s => ({ fromId: s.fromId, toId: s.toId, startIdx: idxOf(s.fromId), endIdx: idxOf(s.toId) }))
    .filter(s => s.startIdx !== -1 && s.endIdx !== -1 && s.startIdx < s.endIdx)
    .sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
  if (!slurs.length) return layout;

  const events = [];
  slurs.forEach((s, i) => {
    events.push({ pos: s.startIdx, isStart: true, i });
    events.push({ pos: s.endIdx, isStart: false, i });
  });
  // Close finishing slurs before opening new ones at the same index so numbers can be reused.
  events.sort((a, b) => a.pos - b.pos || (a.isStart === b.isStart ? 0 : a.isStart ? 1 : -1));

  const freeNums = [1, 2, 3, 4, 5, 6];
  const numOf = new Map();
  const ensure = id => {
    if (!layout.has(id)) layout.set(id, { starts: [], stops: [] });
    return layout.get(id);
  };

  for (const e of events) {
    const s = slurs[e.i];
    if (e.isStart) {
      const num = freeNums.length ? freeNums.shift() : 1;
      numOf.set(e.i, num);
      ensure(s.fromId).starts.push(num);
    } else {
      const num = numOf.get(e.i) || 1;
      ensure(s.toId).stops.push(num);
      if (!freeNums.includes(num)) {
        freeNums.push(num);
        freeNums.sort((a, b) => a - b);
      }
    }
  }
  return layout;
}

function _computeTieLinks(part) {
  const starts = new Set();
  const stops = new Set();
  const stream = (part.notes || []).filter(ev => ev.type === 'note' || ev.type === 'rest');

  for (let i = 0; i < stream.length - 1; i++) {
    const ev = stream[i];
    const next = stream[i + 1];
    if (ev.type !== 'note' || !ev.tie || next.type !== 'note') continue;
    const p0 = (Array.isArray(ev.pitches) && ev.pitches[0]) || ev;
    const n0 = (Array.isArray(next.pitches) && next.pitches[0]) || next;
    if (p0.pitch === n0.pitch && p0.octave === n0.octave) {
      starts.add(ev._id);
      stops.add(next._id);
    }
  }
  return { starts, stops };
}

function _pitchToXmlLines(pi, indent) {
  const alt = pi.accidental === '#' ? 1 : pi.accidental === 'b' ? -1 : null;
  const lines = [`${indent}<pitch>`, `${indent}  <step>${pi.pitch}</step>`];
  if (alt !== null) lines.push(`${indent}  <alter>${alt}</alter>`);
  lines.push(`${indent}  <octave>${pi.octave}</octave>`, `${indent}</pitch>`);
  return lines;
}

function _noteEventToXmlLines(ev, indent, slurLayout, tieLinks, accCtx) {
  const I = indent;
  const I2 = indent + '  ';
  const dur = ev.duration || 'quarter';
  const divs = RYM_TO_MXL_DIVS[dur] ?? 8;
  const mxlType = RYM_TO_MXL_TYPE[dur] || 'quarter';
  const isDotted = dur.endsWith('-dotted');
  const isTriplet = dur.includes('triplet');

  const pushTypeLines = target => {
    target.push(`${I2}<type>${mxlType}</type>`);
    if (isDotted) target.push(`${I2}<dot/>`);
    if (isTriplet) {
      target.push(
        `${I2}<time-modification>`,
        `${I2}  <actual-notes>3</actual-notes>`,
        `${I2}  <normal-notes>2</normal-notes>`,
        `${I2}</time-modification>`
      );
    }
  };

  if (ev.type === 'rest') {
    const out = [`${I}<note>`, `${I2}<rest/>`, `${I2}<duration>${divs}</duration>`];
    pushTypeLines(out);
    out.push(`${I}</note>`);
    return out;
  }

  const pitches = Array.isArray(ev.pitches) && ev.pitches.length
    ? ev.pitches
    : [{ pitch: ev.pitch || 'C', accidental: ev.accidental ?? ev.acc ?? null, octave: ev.octave ?? 4 }];

  const slur = slurLayout.get(ev._id) || { starts: [], stops: [] };
  const tieStart = tieLinks.starts.has(ev._id);
  const tieStop = tieLinks.stops.has(ev._id);
  const lines = [];

  pitches.forEach((pi, pIdx) => {
    lines.push(`${I}<note>`);
    if (pIdx > 0) lines.push(`${I2}<chord/>`);
    lines.push(..._pitchToXmlLines(pi, I2), `${I2}<duration>${divs}</duration>`);

    if (tieStop) lines.push(`${I2}<tie type="stop"/>`);
    if (tieStart) lines.push(`${I2}<tie type="start"/>`);
    pushTypeLines(lines);

    if (_accidentalNeedsDisplay(accCtx, pi)) {
      const accType = pi.accidental === '#' ? 'sharp' : pi.accidental === 'b' ? 'flat' : 'natural';
      lines.push(`${I2}<accidental>${accType}</accidental>`);
    }

    if (pIdx === 0) {
      const nots = [];
      if (tieStop) nots.push(`${I2}  <tied type="stop"/>`);
      if (tieStart) nots.push(`${I2}  <tied type="start"/>`);
      slur.stops.forEach(n => nots.push(`${I2}  <slur type="stop" number="${n}"/>`));
      slur.starts.forEach(n => nots.push(`${I2}  <slur type="start" number="${n}"/>`));

      const arts = ev.articulations || [];
      const artTags = [];
      if (ev.staccato || arts.includes('staccato')) artTags.push('<staccato/>');
      if (arts.includes('accent')) artTags.push('<accent/>');
      if (arts.includes('tenuto')) artTags.push('<tenuto/>');
      if (arts.includes('marcato')) artTags.push('<strong-accent type="up"/>');
      if (artTags.length) nots.push(`${I2}  <articulations>${artTags.join('')}</articulations>`);

      if (arts.includes('fermata')) nots.push(`${I2}  <fermata type="upright"/>`);

      const orns = [];
      if (arts.includes('trill')) orns.push('<trill-mark/>');
      if (ev.tremolo) orns.push(`<tremolo type="single">${ev.tremolo}</tremolo>`);
      if (orns.length) nots.push(`${I2}  <ornaments>${orns.join('')}</ornaments>`);

      if (ev.dynamic) nots.push(`${I2}  <dynamics><${_escXml(ev.dynamic)}/></dynamics>`);

      if (nots.length) {
        lines.push(`${I2}<notations>`, ...nots, `${I2}</notations>`);
      }
    }
    lines.push(`${I}</note>`);
  });

  return lines;
}

function _dirXml(indent, placement, inner, soundLine = null) {
  const I2 = indent + '  ';
  const out = [
    `${indent}<direction placement="${placement}">`,
    `${I2}<direction-type>`,
    ...inner.map(l => `${I2}  ${l}`),
    `${I2}</direction-type>`,
  ];
  if (soundLine) out.push(`${I2}${soundLine}`);
  out.push(`${indent}</direction>`);
  return out;
}

const _EXPORT_DISPATCH = {
  'dynamic':   (ev, ind) => _dirXml(ind, 'below', [`<dynamics><${_escXml(ev.dynamic)}/></dynamics>`]),
  'text-mark': (ev, ind) => _dirXml(ind, ev.subtype === 'tempo' ? 'above' : 'below', [`<words font-style="italic">${_escXml(ev.text)}</words>`]),
  'text':      (ev, ind) => _dirXml(ind, 'above', [`<words>${_escXml(ev.text || '')}</words>`]),
  'rehearsal': (ev, ind) => _dirXml(ind, 'above', [`<rehearsal>${_escXml(ev.label || '')}</rehearsal>`]),
  'segno':     (_ev, ind) => _dirXml(ind, 'above', ['<segno/>'], '<sound segno="segno1"/>'),
  'coda':      (_ev, ind) => _dirXml(ind, 'above', ['<coda/>'], '<sound coda="coda1"/>'),
  'pedal':     (ev, ind) => _dirXml(ind, 'below', [`<pedal type="${ev.pedal === 'down' ? 'start' : 'stop'}" line="yes"/>`]),
  'nav':       (ev, ind) => _dirXml(
    ind,
    'above',
    [`<words>${_escXml(NAV_LABELS[ev.nav] || ev.nav || '')}</words>`],
    NAV_SOUND_ATTR[ev.nav] ? `<sound ${NAV_SOUND_ATTR[ev.nav]}/>` : null
  ),
  'repeat': (ev, ind) => {
    const isStart = ev.direction === 'start';
    return [
      `${ind}<barline location="${isStart ? 'left' : 'right'}">`,
      `${ind}  <bar-style>light-heavy</bar-style>`,
      `${ind}  <repeat direction="${isStart ? 'forward' : 'backward'}"/>`,
      `${ind}</barline>`,
    ];
  },
};

function exportMusicXML(parts, title) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC',
    '  "-//Recordare//DTD MusicXML 4.0 Partwise//EN"',
    '  "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    '  <work>',
    `    <work-title>${_escXml(title || 'Untitled')}</work-title>`,
    '  </work>',
    '  <identification>',
    '    <encoding>',
    '      <software>Rymspace</software>',
    '    </encoding>',
    '  </identification>',
    '  <part-list>',
  ];

  parts.forEach((p, i) => {
    const pid = `P${i + 1}`;
    lines.push(
      `    <score-part id="${pid}">`,
      `      <part-name>${_escXml(p.name)}</part-name>`,
      `      <score-instrument id="${pid}-I1">`,
      `        <instrument-name>${_escXml(p.name)}</instrument-name>`,
      `      </score-instrument>`,
      `    </score-part>`
    );
  });
  lines.push('  </part-list>');

  parts.forEach((p, i) => {
    lines.push(`  <part id="P${i + 1}">`);
    const measures = _buildExportMeasures(p);
    const slurLayout = _computeSlurLayout(p);
    const tieLinks = _computeTieLinks(p);
    let prevClef = null, prevKey = null, prevTS = null;

    for (const m of measures) {
      lines.push(`    <measure number="${m.number}">`);
      const needAttrs = m.number === 1 || m.startClef !== prevClef || m.startKey !== prevKey || m.startTimeSig !== prevTS;
      if (needAttrs) {
        lines.push('      <attributes>', `        <divisions>${DIVISIONS}</divisions>`);
        if (m.number === 1 || m.startKey !== prevKey) {
          lines.push(`        <key><fifths>${_keyToFifths(m.startKey)}</fifths></key>`);
        }
        if (m.number === 1 || m.startTimeSig !== prevTS) {
          const [n, d] = (m.startTimeSig || '4/4').split('/');
          lines.push('        <time>', `          <beats>${n}</beats>`, `          <beat-type>${d}</beat-type>`, '        </time>');
        }
        if (m.number === 1 || m.startClef !== prevClef) {
          lines.push('        <clef>', `          <sign>${_clefSign(m.startClef)}</sign>`, `          <line>${_clefLine(m.startClef)}</line>`, '        </clef>');
        }
        lines.push('      </attributes>');
      }

      let accCtx = _newAccidentalCtx(m.startKey);
      let runClef = m.startClef, runKey = m.startKey, runTS = m.startTimeSig;

      for (const ev of m.events) {
        if (ev._attrChange) {
          lines.push('      <attributes>', `        <divisions>${DIVISIONS}</divisions>`);
          if (ev.type === 'key') {
            lines.push(`        <key><fifths>${_keyToFifths(ev.key)}</fifths></key>`);
            accCtx = _newAccidentalCtx(ev.key);
            runKey = ev.key;
          } else if (ev.type === 'timesig') {
            const [n, d] = (ev.timesig || '4/4').split('/');
            lines.push(`        <time><beats>${n}</beats><beat-type>${d}</beat-type></time>`);
            runTS = ev.timesig;
          } else if (ev.type === 'clef') {
            lines.push(`        <clef><sign>${_clefSign(ev.clef)}</sign><line>${_clefLine(ev.clef)}</line></clef>`);
            runClef = ev.clef;
          }
          lines.push('      </attributes>');
          continue;
        }

        if (ev.type === 'note' || ev.type === 'rest') {
          lines.push(..._noteEventToXmlLines(ev, '      ', slurLayout, tieLinks, accCtx));
        } else if (_EXPORT_DISPATCH[ev.type]) {
          lines.push(..._EXPORT_DISPATCH[ev.type](ev, '      '));
        }
      }

      lines.push('    </measure>');
      prevClef = runClef; prevKey = runKey; prevTS = runTS;
    }
    lines.push('  </part>');
  });

  lines.push('</score-partwise>');
  return lines.join('\n');
}

const _DOUBLE_DOT_FILLER = {
  whole: 'quarter',
  half: 'eighth',
  quarter: 'sixteenth',
  eighth: 'thirty-second',
};

function _resolveImportDuration(nEl, mxlType, divisions) {
  const typeEl = nEl.querySelector('type');
  const durEl = nEl.querySelector('duration');
  const dotEls = nEl.querySelectorAll('dot');
  const timeMod = nEl.querySelector('time-modification');
  const isGrace = !!nEl.querySelector('grace');

  let rymDur = MXL_TYPE_TO_RYM[mxlType] || 'quarter';
  if (!typeEl && durEl) {
    rymDur = _durationDivsToRym(durEl.textContent, divisions) || rymDur;
  }

  let ddFiller = null;
  if (timeMod) {
    const actual = parseInt(timeMod.querySelector('actual-notes')?.textContent, 10);
    const normal = parseInt(timeMod.querySelector('normal-notes')?.textContent, 10);
    if (actual === 3 && normal === 2) {
      if (mxlType === 'eighth') rymDur = 'quarter-triplet';
      else if (mxlType === 'quarter') console.warn("rhythm space: quarter-note triplet has no exact duration slot — imported as plain quarter");
      else console.warn(`rhythm space: unsupported triplet type "${mxlType}" — imported without triplet timing`);
      if (dotEls.length > 0) console.warn('rhythm space: dotted triplet is not supported — imported without dot');
    } else {
      console.warn(`rhythm space: ${actual}:${normal} tuplet is not supported — imported at plain timing`);
    }
    return { rymDur, ddFiller, isGrace };
  }

  if (dotEls.length === 1) {
    const dotted = rymDur + '-dotted';
    if (MXL_DUR_BEATS[dotted] !== undefined) rymDur = dotted;
    else console.warn(`rhythm space: dotted ${mxlType} has no matching duration — imported without dot`);
  } else if (dotEls.length >= 2) {
    if (dotEls.length > 2) console.warn(`rhythm space: ${dotEls.length}-dot note — extra dots ignored`);
    const dotted = rymDur + '-dotted';
    const filler = isGrace ? null : _DOUBLE_DOT_FILLER[rymDur];
    if (MXL_DUR_BEATS[dotted] !== undefined) {
      rymDur = dotted;
      if (filler) ddFiller = filler;
      else console.warn(`rhythm space: double-dotted ${mxlType} approximated as single-dotted`);
    } else {
      console.warn(`rhythm space: double-dotted ${mxlType} has no matching duration — imported without dot`);
    }
  }

  return { rymDur, ddFiller, isGrace };
}

function importMusicXML(xmlString) {
  const doc = new DOMParser().parseFromString(xmlString, 'application/xml');
  const err = doc.querySelector('parsererror');
  if (err) throw new Error('MusicXML parse error: ' + err.textContent.slice(0, 200));
  if (!doc.querySelector('score-partwise')) {
    throw new Error('Only score-partwise MusicXML is supported. (Score-timewise requires pre-conversion.)');
  }

  const title = doc.querySelector('work-title, movement-title')?.textContent?.trim() || '';
  const scoreParts = [...doc.querySelectorAll('part-list > score-part')];
  const partEls = [...doc.querySelectorAll('score-partwise > part')];

  const parts = partEls.map((partEl, i) => {
    const pid = partEl.getAttribute('id') || `P${i + 1}`;
    const sp = scoreParts.find(el => el.getAttribute('id') === pid) || scoreParts[i];
    const partName = sp?.querySelector('part-name')?.textContent?.trim() || `Part ${i + 1}`;
    const instrName = sp?.querySelector('instrument-name')?.textContent?.trim() || partName || 'Piano';
    const midiProg = sp?.querySelector('midi-instrument > midi-program')?.textContent;
    const category = _categoryFromMidiProgram(midiProg) || _matchCategory(instrName) || _matchCategory(partName);

    const notes = [];
    const slurs = [];
    const openSlurs = {};
    let divisions = 1, clef = 'treble', key = 'C', timeSig = '4/4';
    let initClef = null, initKey = null, initTS = null;
    let chordHead = null;
    let m1End = null;

    [...partEl.querySelectorAll('measure')].forEach((mEl, mIdx) => {
      let skipVoice = false;
      let warnedVoice = false;

      for (const child of mEl.children) {
        const tag = child.tagName;

        if (tag === 'backup') {
          skipVoice = true;
          if (!warnedVoice) {
            console.warn('rhythm space: measure has a second voice (<backup>) — only the first voice was imported.');
            warnedVoice = true;
          }
          continue;
        }
        if (tag === 'forward') continue;

        if (tag === 'attributes') {
          const divEl = child.querySelector('divisions');
          if (divEl) divisions = parseInt(divEl.textContent, 10) || 1;

          const fifthsEl = child.querySelector('key > fifths');
          if (fifthsEl) {
            const k = _fifthsToKey(parseInt(fifthsEl.textContent, 10) || 0);
            if (initKey === null) { key = k; initKey = k; }
            else if (k !== key) { notes.push({ _id: _uid(), type: 'key', key: k }); key = k; }
          }

          const bEl = child.querySelector('time > beats');
          const btEl = child.querySelector('time > beat-type');
          if (bEl && btEl) {
            const ts = `${bEl.textContent.trim()}/${btEl.textContent.trim()}`;
            if (initTS === null) { timeSig = ts; initTS = ts; }
            else if (ts !== timeSig) { notes.push({ _id: _uid(), type: 'timesig', timesig: ts }); timeSig = ts; }
          }

          const signEl = child.querySelector('clef > sign');
          const lineEl = child.querySelector('clef > line');
          if (signEl) {
            const c = _mxlToRymClef(signEl.textContent.toUpperCase(), lineEl?.textContent?.trim());
            if (initClef === null) { clef = c; initClef = c; }
            else if (c !== clef) { notes.push({ _id: _uid(), type: 'clef', clef: c }); clef = c; }
          }
          continue;
        }

        if (tag === 'direction') {
          const dynEl = child.querySelector('dynamics');
          if (dynEl?.firstElementChild) {
            notes.push({ _id: _uid(), type: 'dynamic', dynamic: _normalizeDynamicTag(dynEl.firstElementChild.tagName) });
            continue;
          }
          const rehEl = child.querySelector('direction-type > rehearsal');
          if (rehEl) { notes.push({ _id: _uid(), type: 'rehearsal', label: rehEl.textContent.trim() }); continue; }
          if (child.querySelector('direction-type > segno')) { notes.push({ _id: _uid(), type: 'segno' }); continue; }
          if (child.querySelector('direction-type > coda')) { notes.push({ _id: _uid(), type: 'coda' }); continue; }
          const pedEl = child.querySelector('direction-type > pedal');
          if (pedEl) {
            notes.push({ _id: _uid(), type: 'pedal', pedal: pedEl.getAttribute('type') === 'stop' ? 'up' : 'down' });
            continue;
          }
          const wordsEl = child.querySelector('direction-type > words');
          if (wordsEl) {
            const text = wordsEl.textContent.trim();
            if (NAV_LABELS_REV[text]) {
              notes.push({ _id: _uid(), type: 'nav', nav: NAV_LABELS_REV[text] });
            } else if (/^Capo\s+\d+$/i.test(text)) {
              notes.push({ _id: _uid(), type: 'text', text, subtype: 'expression' });
            } else {
              const placement = child.getAttribute('placement') || 'above';
              notes.push({ _id: _uid(), type: 'text-mark', text, subtype: placement === 'above' ? 'tempo' : 'expression' });
            }
          }
          continue;
        }

        if (tag === 'barline') {
          const repEl = child.querySelector('repeat');
          if (repEl) {
            notes.push({ _id: _uid(), type: 'repeat', direction: repEl.getAttribute('direction') === 'forward' ? 'start' : 'end' });
          }
          continue;
        }

        if (tag !== 'note' || skipVoice) continue;

        const isRest = !!child.querySelector('rest');
        const isChord = !!child.querySelector('chord');

        if (isChord && !isRest && chordHead) {
          const pitch = child.querySelector('pitch > step')?.textContent?.trim() || 'C';
          const octave = parseInt(child.querySelector('pitch > octave')?.textContent, 10) || 4;
          const alter = parseFloat(child.querySelector('pitch > alter')?.textContent || '0');
          const accidental = alter === 1 ? '#' : alter === -1 ? 'b' : null;
          const accExplicit = !!child.querySelector('accidental');
          chordHead.pitches.push({ pitch, accidental, octave, accExplicit });
          continue;
        }

        const mxlType = child.querySelector('type')?.textContent?.trim() || 'quarter';
        const { rymDur, ddFiller, isGrace } = _resolveImportDuration(child, mxlType, divisions);

        if (isRest) {
          notes.push({ _id: _uid(), type: 'rest', duration: rymDur });
          if (ddFiller) notes.push({ _id: _uid(), type: 'rest', duration: ddFiller });
          chordHead = null;
          continue;
        }

        const pitch = child.querySelector('pitch > step')?.textContent?.trim() || 'C';
        const octave = parseInt(child.querySelector('pitch > octave')?.textContent, 10) || 4;
        const alter = parseFloat(child.querySelector('pitch > alter')?.textContent || '0');
        if (alter !== 0 && alter !== 1 && alter !== -1) {
          console.warn(`rhythm space: pitch alteration of ${alter} has no equivalent — imported as natural`);
        }
        const accidental = alter === 1 ? '#' : alter === -1 ? 'b' : null;
        const accExplicit = !!child.querySelector('accidental');

        const ev = {
          _id: _uid(),
          type: 'note',
          duration: rymDur,
          pitch,
          octave,
          accidental,
          pitches: [{ pitch, accidental, octave, accExplicit }],
        };
        if (accExplicit) ev.accExplicit = true;
        if (isGrace) ev.grace = true;

        const hasTieStart = [...child.querySelectorAll('tie')].some(t => t.getAttribute('type') === 'start');
        const notEl = child.querySelector('notations');
        if (notEl) {
          const arts = [];
          if (notEl.querySelector('articulations staccato'))      arts.push('staccato');
          if (notEl.querySelector('articulations accent'))        arts.push('accent');
          if (notEl.querySelector('articulations tenuto'))        arts.push('tenuto');
          if (notEl.querySelector('articulations strong-accent')) arts.push('marcato');
          if (notEl.querySelector('fermata'))                     arts.push('fermata');
          if (notEl.querySelector('ornaments trill-mark'))        arts.push('trill');
          if (arts.length) ev.articulations = arts;

          const tremEl = notEl.querySelector('ornaments tremolo');
          if (tremEl) ev.tremolo = parseInt(tremEl.textContent, 10) || 1;

          notEl.querySelectorAll('slur').forEach(sEl => {
            const sType = sEl.getAttribute('type');
            const sNum = sEl.getAttribute('number') || '1';
            if (sType === 'start') openSlurs[sNum] = ev._id;
            else if (sType === 'stop' && openSlurs[sNum]) {
              slurs.push({ fromId: openSlurs[sNum], toId: ev._id });
              delete openSlurs[sNum];
            }
          });

          const dynEl = notEl.querySelector('dynamics');
          if (dynEl?.firstElementChild) ev.dynamic = _normalizeDynamicTag(dynEl.firstElementChild.tagName);
        }

        if (!ev.dynamic) {
          const looseDyn = child.querySelector('dynamics');
          if (looseDyn?.firstElementChild) ev.dynamic = _normalizeDynamicTag(looseDyn.firstElementChild.tagName);
        }

        if (ddFiller) {
          ev.tie = true;
          notes.push(ev);
          const fillerEv = {
            _id: _uid(),
            type: 'note',
            duration: ddFiller,
            pitch: ev.pitch,
            octave: ev.octave,
            accidental: ev.accidental,
            pitches: ev.pitches.map(p => ({ ...p, accExplicit: false })),
          };
          if (hasTieStart) fillerEv.tie = true;
          notes.push(fillerEv);
          chordHead = ev;
          continue;
        }

        if (hasTieStart) ev.tie = true;
        notes.push(ev);
        chordHead = ev;
      }

      if (mIdx === 0) m1End = notes.length;
    });

    // Wrap short pickup measure 1 in temporary timesig tokens so buildMeasures() preserves barlines.
    if (m1End != null && m1End > 0) {
      const nomTS = initTS ?? timeSig;
      const nomCap = _measureBeats(nomTS);
      let m1Beats = 0;
      for (let k = 0; k < m1End; k++) {
        const ev = notes[k];
        if ((ev.type === 'note' && !ev.grace) || ev.type === 'rest') {
          m1Beats += MXL_DUR_BEATS[ev.duration] ?? 0;
        }
      }
      if (m1Beats > 1e-6 && m1Beats < nomCap - 1e-6) {
        const pickupNum = Math.round(m1Beats * 8);
        if (pickupNum > 0) {
          const pickupTS = `${pickupNum}/32`;
          notes.splice(m1End, 0, { _id: _uid(), type: 'timesig', timesig: nomTS });
          notes.splice(0, 0, { _id: _uid(), type: 'timesig', timesig: pickupTS });
          console.warn(`rhythm space: measure 1 has ${m1Beats} beats (${nomTS} expects ${nomCap}) — imported as pickup (${pickupTS}).`);
        }
      }
    }

    for (const ev of notes) {
      if (ev.type !== 'note' || !Array.isArray(ev.pitches) || !ev.pitches.length) continue;
      if (ev.pitches.length > 1) ev.pitches.sort((a, b) => _chromOf(a) - _chromOf(b));
      const p0 = ev.pitches[0];
      ev.pitch = p0.pitch;
      ev.octave = p0.octave;
      ev.accidental = p0.accidental;
      ev.accExplicit = !!p0.accExplicit;
    }

    return {
      id: i + 1,
      name: partName,
      category,
      clef: initClef ?? clef,
      key: initKey ?? key,
      timeSig: initTS ?? timeSig,
      cursor: notes.length,
      notes,
      slurs,
      hairpins: [],
      accidentals: {},
    };
  });

  return { title, parts };
}

window.MusicXML = { exportMusicXML, importMusicXML };
