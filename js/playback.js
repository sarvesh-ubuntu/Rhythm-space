'use strict';

window.RymPlayback = (() => {
  let _ctx = null;
  let _masterGain = null;
  let _dryGain = null;
  let _wetGain = null;
  let _reverb = null;
  let _noiseBuffer = null;
  let _pinkBuffer = null;
  let _isPlaying = false;
  let _tickTimer = null;
  let _schedTimer = null;
  let _stopTimer = null;
  let _playEvents = [];
  let _nextIdx = 0;

  const MAX_VOICES = 96;
  const _voicePool = [];
  const _waveCache = new Map();
  const _vibratos = new Map();

  const LOOKAHEAD = 0.25;
  const TICK_MS = 25;

  function getCtx() {
    if (!_ctx) {
      _ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      _buildGraph(_ctx);
    }
    if (_ctx.state === 'suspended') _ctx.resume();
    return _ctx;
  }

  function _buildGraph(ctx) {
    _masterGain = ctx.createGain();
    _masterGain.gain.value = 0.82;

    _dryGain = ctx.createGain();
    _wetGain = ctx.createGain();
    _dryGain.gain.value = 0.93;
    _wetGain.gain.value = 0.07;

    _reverb = _buildReverb(ctx, 0.75);

    _masterGain.connect(_dryGain);
    _masterGain.connect(_reverb);
    _reverb.connect(_wetGain);
    _dryGain.connect(ctx.destination);
    _wetGain.connect(ctx.destination);

    // White noise buffer (1 second)
    _noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    { const d = _noiseBuffer.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }

    // Pink noise buffer — Voss-McCartney, ~-3 dB/oct for bow friction
    _pinkBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    { const d = _pinkBuffer.getChannelData(0);
      let b0=0, b1=0, b2=0, b3=0, b4=0, b5=0, b6=0;
      for (let i = 0; i < d.length; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886*b0 + w*0.0555179; b1 = 0.99332*b1 + w*0.0750759;
        b2 = 0.96900*b2 + w*0.1538520; b3 = 0.86650*b3 + w*0.3104856;
        b4 = 0.55000*b4 + w*0.5329522; b5 = -0.7616*b5 - w*0.0168980;
        d[i] = (b0+b1+b2+b3+b4+b5+b6+w*0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    }
  }

  function _buildReverb(ctx, decaySec) {
    const conv = ctx.createConvolver();
    const rate = ctx.sampleRate;
    const len  = Math.max(1, Math.floor(rate * decaySec));
    const ir   = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      const side = ch === 0 ? -1 : 1;
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        // Faster high-frequency decay for air absorption
        const hiDecay = Math.exp(-t / (decaySec * 0.22));
        const loDecay = Math.exp(-t / (decaySec * 0.38));
        const mix = loDecay * 0.6 + hiDecay * 0.4;
        d[i] = (Math.random() * 2 - 1) * mix * 0.18 * (1 + side * 0.04);
      }
    }
    conv.buffer = ir;
    return conv;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Pitch helpers
  // ─────────────────────────────────────────────────────────────────

  function noteFreq(pitch, acc, octave) {
    const CHROM = { C:0, D:2, E:4, F:5, G:7, A:9, B:11 };
    const base  = CHROM[pitch] ?? 0;
    const alt   = acc === '#' ? 1 : acc === 'b' ? -1 : 0;
    const midi  = octave * 12 + base + alt + 12;
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function soundingFreq(pitch, acc, octave, category) {
    const f = noteFreq(pitch, acc, octave);
    return category === 'plucked-strings' ? f * 0.5 : f;
  }

  window.noteFreq = noteFreq;

  // ─────────────────────────────────────────────────────────────────
  //  Dynamics → velocity
  // ─────────────────────────────────────────────────────────────────

  const DYN_VEL = {
    pppp:0.07, ppp:0.11, pp:0.17,  p:0.27,
    mp:0.42,   mf:0.55,  f:0.68,   ff:0.80,
    fff:0.90,  ffff:0.95, sfz:0.95, sfp:0.85,
    fp:0.80,   fz:0.82,  rf:0.75,  rfz:0.82
  };
  const dynVel = d => DYN_VEL[d] ?? 0.55;

  function _getPeriodicWave(ctx, categoryKey) {
    if (_waveCache.has(categoryKey)) return _waveCache.get(categoryKey);

    const rec = RCP[categoryKey] || _defaultRcp;
    const partials = rec.partials || [{ r: 1, g: 1 }];
    const len = Math.ceil(Math.max(...partials.map(p => p.r))) + 1;
    const real = new Float32Array(len);
    const imag = new Float32Array(len);

    for (const p of partials) {
      const idx = Math.round(p.r);
      if (idx >= 1 && idx < len) imag[idx] += p.g;
    }

    const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: true });
    _waveCache.set(categoryKey, wave);
    return wave;
  }

  function _hasNonIntegerPartials(rec) {
    return !!rec.partials?.some(p => Math.abs(p.r - Math.round(p.r)) > 0.01);
  }

  function _getSharedVibrato(ctx, categoryKey, rec, t0, totalDurSec) {
    if (_vibratos.has(categoryKey)) return _vibratos.get(categoryKey);
    if (!rec.vibrato) return null;

    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.value = rec.vibrato.rate;

    const jLFO = ctx.createOscillator();
    const jGain = ctx.createGain();
    jLFO.type = 'sine';
    jLFO.frequency.value = 0.30 + Math.random() * 0.08;
    jGain.gain.value = rec.vibrato.rate * 0.06;
    jLFO.connect(jGain);
    jGain.connect(lfo.frequency);

    depth.gain.value = 1.0;
    lfo.connect(depth);

    const endTime = t0 + totalDurSec + 2;
    lfo.start(t0);
    lfo.stop(endTime);
    jLFO.start(t0);
    jLFO.stop(endTime);

    const entry = { lfo, depth, jLFO, jGain };
    _vibratos.set(categoryKey, entry);
    return entry;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Voice pool management
  // ─────────────────────────────────────────────────────────────────

  function _voiceSteal(ctx) {
    if (_voicePool.length < MAX_VOICES) return;
    // Sort by end time, steal the oldest
    _voicePool.sort((a, b) => a.endTime - b.endTime);
    while (_voicePool.length >= MAX_VOICES) {
      const v = _voicePool.shift();
      const now = ctx.currentTime;
      try {
        v.envGain.gain.cancelScheduledValues(now);
        v.envGain.gain.setValueAtTime(v.envGain.gain.value, now);
        v.envGain.gain.linearRampToValueAtTime(0, now + 0.015);
      } catch(_) {}
      for (const s of v.sources) {
        try { s.stop(now + 0.02); } catch(_) {}
      }
    }
  }

  function _registerVoice(endTime, envGain, sources) {
    const entry = { endTime, envGain, sources };
    _voicePool.push(entry);
    return entry;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Instrument recipes — same categories, tuned for PeriodicWave
  //
  //  partials:  harmonic weights (baked into PeriodicWave for integer ratios)
  //  filter:    single body resonance filter
  //  env:       ADSR envelope
  //  vibrato:   shared LFO params
  //  noise:     bow/breath/drum noise level
  //  gain:      output level
  //  bowedString: enables convex attack + portamento
  //  sustains:  true = held tone, false = decaying after strike/pluck
  // ─────────────────────────────────────────────────────────────────

  const RCP = {

    'struck-strings': {
      partials: [
        {r:1, g:1.000}, {r:2, g:0.420}, {r:3, g:0.165},
        {r:4, g:0.070}, {r:5, g:0.028}, {r:6, g:0.012}
      ],
      inharmonicity: 0.00014,
      filter: { type:'lowpass', freq:5800, Q:0.45 },
      env: { a:0.004, d:0.28, s:0.28, r:0.20 },
      sustains: false,
      staccato: { factor:0.24, r:0.05 },
      attackTransient: { gain:0.10, decay:0.004, filterType:'bandpass', freq:1400, q:0.6 },
      gain: 0.30
    },

    'sustained-keys': {
      partials: [
        {r:1, g:0.90}, {r:2, g:0.75}, {r:3, g:0.50},
        {r:4, g:0.35}, {r:5, g:0.22}, {r:6, g:0.14}, {r:8, g:0.07}
      ],
      filter: { type:'lowpass', freq:4800, Q:0.35 },
      env: { a:0.010, d:0.0, s:1.00, r:0.012 },
      sustains: true,
      staccato: { factor:0.50, r:0.012 },
      gain: 0.18
    },

    'plucked-strings': {
      partials: [
        {r:1, g:1.000}, {r:2, g:0.520}, {r:3, g:0.260},
        {r:4, g:0.130}, {r:5, g:0.065}, {r:6, g:0.035},
        {r:7, g:0.020}, {r:8, g:0.012}
      ],
      inharmonicity: 0.00016,
      filter: { type:'lowpass', freq:4800, Q:0.80 },
      spectralDecay: { freq:3000, db:12 },
      env: { a:0.004, d:0.28, s:0.22, r:0.14 },
      sustains: false,
      staccato: { factor:0.28, r:0.06 },
      attackTransient: { gain:0.13, decay:0.003, filterType:'highpass', freq:4500, q:0.5 },
      gain: 0.28
    },

    'bowed-strings': {
      // Helmholtz sawtooth-like: harmonics decay ~1/n
      partials: [
        {r:1, g:1.00}, {r:2, g:0.50}, {r:3, g:0.33},
        {r:4, g:0.25}, {r:5, g:0.20}, {r:6, g:0.17},
        {r:7, g:0.14}, {r:8, g:0.12}
      ],
      inharmonicity: 0.00010,
      filter: { type:'lowpass', freq:4000, Q:0.50 },
      env: { a:0.045, d:0.06, s:0.84, r:0.10 },
      sustains: true,
      staccato: { factor:0.30, r:0.05 },
      vibrato: { rate:5.3, depth:0.0034, delay:0.22 },
      noise: 0.040,
      noiseFreqMult: 2.5,
      usePinkNoise: true,
      bowedString: true,
      legato: true,
      gain: 0.28
    },

    // Viola gets its own recipe — darker, warmer body formants
    viola: {
      partials: [
        {r:1, g:1.00}, {r:2, g:0.52}, {r:3, g:0.35},
        {r:4, g:0.25}, {r:5, g:0.18}, {r:6, g:0.13},
        {r:7, g:0.09}, {r:8, g:0.06}
      ],
      inharmonicity: 0.00013,
      filter: { type:'lowpass', freq:3600, Q:0.48 },
      env: { a:0.048, d:0.06, s:0.84, r:0.10 },
      sustains: true,
      staccato: { factor:0.30, r:0.05 },
      vibrato: { rate:5.1, depth:0.0032, delay:0.22 },
      noise: 0.042,
      noiseFreqMult: 2.3,
      usePinkNoise: true,
      bowedString: true,
      legato: true,
      gain: 0.28
    },

    'open-winds': {
      partials: [
        {r:1, g:1.00}, {r:2, g:0.22}, {r:3, g:0.08},
        {r:4, g:0.03}, {r:5, g:0.012}
      ],
      filter: { type:'lowpass', freq:5000, Q:0.30 },
      env: { a:0.065, d:0.04, s:0.88, r:0.08 },
      sustains: true,
      staccato: { factor:0.28, r:0.04 },
      noise: 0.032,
      noiseFreqMult: 2.0,
      vibrato: { rate:5.5, depth:0.010, delay:0.20 },
      legato: true,
      gain: 0.30
    },

    'reed-winds': {
      partials: [
        {r:1, g:1.00}, {r:2, g:0.50}, {r:3, g:0.42},
        {r:4, g:0.20}, {r:5, g:0.15}, {r:6, g:0.07}
      ],
      filter: { type:'lowpass', freq:4500, Q:0.55 },
      env: { a:0.030, d:0.04, s:0.86, r:0.07 },
      sustains: true,
      staccato: { factor:0.28, r:0.04 },
      vibrato: { rate:5.2, depth:0.0045, delay:0.26 },
      noise: 0.010,
      noiseFreqMult: 3.0,
      legato: true,
      gain: 0.26
    },

    brass: {
      partials: [
        {r:1, g:1.00}, {r:2, g:0.68}, {r:3, g:0.46},
        {r:4, g:0.28}, {r:5, g:0.14}, {r:6, g:0.07}
      ],
      filter: { type:'lowpass', freq:4000, Q:0.70 },
      brightnessByVel: 0.25,
      env: { a:0.035, d:0.05, s:0.82, r:0.09 },
      sustains: true,
      staccato: { factor:0.30, r:0.05 },
      vibrato: { rate:5.4, depth:0.0042, delay:0.35 },
      noise: 0.005,
      noiseFreqMult: 3.0,
      legato: true,
      gain: 0.24
    },

    // Non-integer partials — these still use individual oscillators
    'tuned-bars': {
      partials: [
        {r:1.000, g:1.000}, {r:4.000, g:0.300}, {r:9.880, g:0.085},
        {r:2.000, g:0.045}, {r:3.000, g:0.020}
      ],
      filter: { type:'lowpass', freq:5800, Q:0.75 },
      spectralDecay: { freq:2000, db:18 },
      env: { a:0.003, d:0.14, s:0.08, r:0.32 },
      sustains: false,
      staccato: { factor:0.30, r:0.07 },
      attackTransient: { gain:0.14, decay:0.003 },
      gain: 0.27
    },

    'metal-percussion': {
      partials: [
        {r:1.000, g:1.000}, {r:2.756, g:0.380}, {r:5.404, g:0.140},
        {r:2.000, g:0.070}, {r:8.933, g:0.055}, {r:3.000, g:0.025}
      ],
      filter: { type:'lowpass', freq:9000, Q:0.50 },
      spectralDecay: { freq:4200, db:15 },
      env: { a:0.003, d:0.16, s:0.15, r:0.50 },
      sustains: false,
      staccato: { factor:0.32, r:0.09 },
      attackTransient: { gain:0.10, decay:0.002 },
      gain: 0.22
    },

    'membrane-percussion': {
      partials: [
        {r:1.000, g:1.00}, {r:1.55, g:0.30},
        {r:2.10, g:0.20}, {r:2.50, g:0.13},
        {r:2.90, g:0.08}, {r:3.20, g:0.04}
      ],
      filter: { type:'bandpass', freq:160, Q:1.6 },
      env: { a:0.003, d:0.20, s:0.05, r:0.28 },
      staccato: { factor:0.48, r:0.08 },
      noise: 0.42,
      gain: 0.36
    },

    custom: {
      partials: [{r:1, g:1.00}, {r:2, g:0.38}, {r:3, g:0.16}],
      filter: { type:'lowpass', freq:4000, Q:0.60 },
      env: { a:0.018, d:0.10, s:0.70, r:0.12 },
      staccato: { factor:0.33, r:0.05 },
      gain: 0.28
    }
  };

  // Legacy instrument-name → category
  const LEGACY_INSTRUMENT_TO_CATEGORY = {
    Piano:'struck-strings',
    Guitar:'plucked-strings', Banjo:'plucked-strings', Ukulele:'plucked-strings', Harp:'plucked-strings',
    Violin:'bowed-strings', Viola:'bowed-strings', Cello:'bowed-strings', Bass:'bowed-strings', Contrabass:'bowed-strings',
    Organ:'sustained-keys',
    Flute:'open-winds',
    Clarinet:'reed-winds', Oboe:'reed-winds', Bassoon:'reed-winds', Saxophone:'reed-winds',
    'Alto Sax':'reed-winds', 'Tenor Sax':'reed-winds',
    Trumpet:'brass', Horn:'brass', Trombone:'brass', Tuba:'brass',
    Marimba:'tuned-bars', Xylophone:'tuned-bars', Vibraphone:'tuned-bars',
    Celesta:'metal-percussion', Glockenspiel:'metal-percussion',
    Timpani:'membrane-percussion', Drums:'membrane-percussion',
    Custom:'custom'
  };

  const _defaultRcp = {
    partials: [{r:1, g:1.00}, {r:2, g:0.38}, {r:3, g:0.16}],
    filter: { type:'lowpass', freq:4000, Q:0.60 },
    env: { a:0.018, d:0.10, s:0.70, r:0.12 },
    staccato: { factor:0.33, r:0.05 },
    gain: 0.28
  };

  // ─────────────────────────────────────────────────────────────────
  //  Core synthesis — schedule one note
  // ─────────────────────────────────────────────────────────────────

  function _scheduleNote(ctx, inst, freq, t0, durSec, vel, isStacc, isAccent, isTenuto, isSlurred, prevFreq, isFermata, pedalOn, pizzMode, mutedMode, sharedVibrato) {
    if (!_masterGain || freq < 18 || freq > 18500) return;

    // Voice steal if at capacity
    _voiceSteal(ctx);

    const sources = [];

    // ── Recipe selection ──────────────────────────────────────────
    let rec = RCP[inst] || RCP[LEGACY_INSTRUMENT_TO_CATEGORY[inst]] || _defaultRcp;

    const isBowed = rec.bowedString && rec.noise && rec.noise < 0.10;
    if (pizzMode && isBowed) {
      rec = {
        ...rec,
        env: { a:0.004, d:rec.env.d * 1.3, s:0.04, r:0.25 },
        staccato: { factor:0.40, r:0.08 },
        spectralDecay: rec.spectralDecay || { freq:3000, db:11 },
        noise: null, vibrato: null, bowedString: false,
        legato: false, attackTransient: { gain:0.07, decay:0.003 }
      };
    }

    // ── Duration & envelope ──────────────────────────────────────
    const fermataMult = isFermata ? 1.8 : 1.0;
    const soundFactor = isStacc ? (rec.staccato ? rec.staccato.factor : 0.30)
                      : isTenuto ? 0.97 : 1.0;
    const rawDur = Math.max(durSec * soundFactor * fermataMult, 0.018);

    const maxAtt = rawDur * 0.30;
    const maxDec = Math.max(0, rawDur - maxAtt);
    const att = Math.min(rec.env.a, maxAtt);
    const dec = Math.min(rec.env.d, maxDec);
    const sus = rec.env.s;

    // Release: auto-scale for high tempo to prevent tail pile-up
    const baseRel = isStacc && rec.staccato ? rec.staccato.r : rec.env.r;
    const maxRelByDur = isStacc ? baseRel : Math.max(0.03, rawDur * 0.60);
    const rel = pedalOn
      ? Math.min(1.8, Math.max(baseRel, rawDur * 0.85))
      : Math.min(baseRel, maxRelByDur, 0.35);

    const accentScale = isAccent ? 1.25 : 1.0;
    const muteScale = mutedMode ? 0.60 : 1.0;
    const peak = Math.min(1.0, vel * rec.gain * accentScale * muteScale);
    const susLvl = peak * sus;

    // ── Envelope gain node ──────────────────────────────────────
    const env = ctx.createGain();

    const isLegatoCapable = !(rec.noise && rec.noise >= 0.10);
    const legatoNote = isSlurred && isLegatoCapable;

    if (legatoNote) {
      env.gain.setValueAtTime(peak * sus, t0);
      env.gain.linearRampToValueAtTime(peak * 0.96, t0 + att * 0.4);
      if (dec > 0.001 && sus < 0.999)
        env.gain.setTargetAtTime(susLvl, t0 + att * 0.4, dec / 3.5);
    } else if (isTenuto) {
      env.gain.setValueAtTime(0.0, t0);
      env.gain.linearRampToValueAtTime(peak * 1.04, t0 + att * 1.3);
      env.gain.setTargetAtTime(susLvl, t0 + att * 1.3, dec / 3.0);
    } else if (rec.bowedString) {
      // Convex bow-grip onset
      env.gain.setValueAtTime(0.0, t0);
      env.gain.setTargetAtTime(peak, t0, att / 4.0);
      if (dec > 0.001 && sus < 0.999)
        env.gain.setTargetAtTime(susLvl, t0 + att, dec / 3.5);
    } else {
      env.gain.setValueAtTime(0.0, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + att);
      if (dec > 0.001 && sus < 0.999)
        env.gain.setTargetAtTime(susLvl, t0 + att, dec / 3.5);
    }

    // Note-off → release
    const noteOff = t0 + rawDur;
    if (rec.sustains) {
      if (noteOff > t0 + att + dec + 0.004)
        env.gain.setValueAtTime(Math.max(susLvl, 0.0001), noteOff);
      env.gain.exponentialRampToValueAtTime(0.0001, noteOff + rel + 0.001);
    } else {
      const decaySettled = t0 + att + dec;
      const fadeSpan = Math.max(0.04, (noteOff + rel) - decaySettled);
      env.gain.setTargetAtTime(0.0001, decaySettled, fadeSpan / 4.0);
    }
    const tailEnd = noteOff + rel + 0.015;

    // ── Body filter ──────────────────────────────────────────────
    const filt = ctx.createBiquadFilter();
    filt.type = rec.filter.type;
    filt.Q.value = rec.filter.Q;

    const filterTarget = rec.brightnessByVel
      ? rec.filter.freq * (1.0 + (peak - 0.5) * rec.brightnessByVel)
      : rec.filter.freq;

    // Bright onset for non-bowed/non-legato lowpass instruments
    if (rec.filter.type === 'lowpass') {
      if (legatoNote || rec.bowedString) {
        filt.frequency.setValueAtTime(filterTarget, t0);
      } else {
        const brightFreq = Math.min(filterTarget * 1.35, 9500);
        filt.frequency.setValueAtTime(brightFreq, t0);
        filt.frequency.exponentialRampToValueAtTime(filterTarget, t0 + att + dec);
      }
    } else {
      filt.frequency.setValueAtTime(rec.filter.freq, t0);
      if (rec.filter.type === 'bandpass' && !isSlurred) {
        filt.frequency.setValueAtTime(rec.filter.freq * 1.15, t0);
        filt.frequency.exponentialRampToValueAtTime(rec.filter.freq, t0 + att + dec);
      }
    }

    env.connect(filt);

    // ── Spectral decay shelf (struck/plucked only) ───────────────
    let chainOut = filt;
    if (rec.spectralDecay) {
      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = rec.spectralDecay.freq;
      shelf.gain.setValueAtTime(0, t0);
      shelf.gain.linearRampToValueAtTime(-rec.spectralDecay.db, t0 + rawDur);
      filt.connect(shelf);
      chainOut = shelf;
    }

    // ── Con sord. / mute lowpass ─────────────────────────────────
    if (mutedMode) {
      const mf = ctx.createBiquadFilter();
      mf.type = 'lowpass';
      mf.frequency.value = 1700;
      mf.Q.value = 0.50;
      chainOut.connect(mf);
      chainOut = mf;
    }

    // ── Stereo panning ──────────────────────────────────────────
    if (ctx.createStereoPanner) {
      let panValue = 0;
      if (inst === 'struck-strings') {
        panValue = Math.log(freq / 27.5) / Math.log(4186 / 27.5) * 1.6 - 0.80;
        panValue = Math.max(-0.80, Math.min(0.80, panValue));
      } else if (inst === 'bowed-strings' || inst === 'viola') {
        const t = Math.log(Math.max(55, Math.min(2000, freq)) / 55) / Math.log(2000 / 55);
        panValue = 0.20 - t * 0.40 + (Math.random() * 0.05 - 0.025);
      } else {
        panValue = Math.random() * 0.14 - 0.07;
      }
      if (Math.abs(panValue) > 0.005) {
        const pan = ctx.createStereoPanner();
        pan.pan.value = panValue;
        chainOut.connect(pan);
        pan.connect(_masterGain);
      } else {
        chainOut.connect(_masterGain);
      }
    } else {
      chainOut.connect(_masterGain);
    }

    // ── Portamento ──────────────────────────────────────────────
    const usePortamento = prevFreq && prevFreq > 0 && (
      (rec.bowedString && isSlurred) || rec.alwaysPortamento
    );
    const glideTime = usePortamento
      ? (rec.alwaysPortamento
          ? Math.min(0.050, att * 0.9)
          : Math.min(0.016 + Math.abs(Math.log2(freq / prevFreq)) * 0.008, att * 0.35))
      : 0;

    // ── Oscillator(s) ───────────────────────────────────────────
    const usePeriodicWave = !_hasNonIntegerPartials(rec);

    if (usePeriodicWave) {
      // Single oscillator with PeriodicWave — the big perf win
      const wave = _getPeriodicWave(ctx, inst);
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(wave);

      if (usePortamento && prevFreq > 0) {
        osc.frequency.setValueAtTime(prevFreq, t0);
        osc.frequency.exponentialRampToValueAtTime(freq, t0 + glideTime);
      } else {
        osc.frequency.setValueAtTime(freq, t0);
      }

      // Apply inharmonicity stretch as a subtle detune
      if (rec.inharmonicity && rec.inharmonicity > 0) {
        // Stretch tuning: higher notes get sharper, lower get flatter
        // Approximate cents offset: B * (midi-49)^2 * k
        const midi = 12 * Math.log2(freq / 440) + 69;
        const stretchCents = rec.inharmonicity * Math.pow(midi - 49, 2) * 80;
        osc.detune.value = Math.max(-20, Math.min(20, stretchCents));
      }

      // Connect vibrato if available
      if (sharedVibrato && rec.vibrato && rawDur > 0.15) {
        const vScale = ctx.createGain();
        // Depth: freq * vibratoDepth, delayed onset
        vScale.gain.setValueAtTime(0, t0);
        if (rawDur > rec.vibrato.delay) {
          vScale.gain.setTargetAtTime(freq * rec.vibrato.depth, t0 + rec.vibrato.delay, 0.05);
          if (rawDur > rec.vibrato.delay + 0.06) {
            vScale.gain.setValueAtTime(freq * rec.vibrato.depth, t0 + rawDur - 0.04);
            vScale.gain.linearRampToValueAtTime(0, t0 + rawDur + 0.01);
          }
        }
        sharedVibrato.depth.connect(vScale);
        vScale.connect(osc.frequency);
      }

      osc.connect(env);
      osc.start(t0);
      osc.stop(tailEnd);
      sources.push(osc);

    } else {
      // Non-integer partials (tuned-bars, metal-perc, membrane-perc):
      // individual sine oscillators but with minimal node overhead
      for (const p of rec.partials) {
        const pf = freq * p.r;
        if (pf > 17500 || pf < 15) continue;

        const osc = ctx.createOscillator();
        const pGn = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(pf, t0);
        pGn.gain.setValueAtTime(p.g, t0);
        osc.connect(pGn);
        pGn.connect(env);
        osc.start(t0);
        osc.stop(tailEnd);
        sources.push(osc);
      }
    }

    // ── Noise component (bow / breath / drum) ────────────────────
    if (rec.noise && _noiseBuffer) {
      const noiseBuf = (rec.usePinkNoise && _pinkBuffer) ? _pinkBuffer : _noiseBuffer;
      const ns = ctx.createBufferSource();
      const nGain = ctx.createGain();
      const nFilt = ctx.createBiquadFilter();

      ns.buffer = noiseBuf;
      ns.loop = true;
      nFilt.type = 'bandpass';
      nFilt.frequency.value = rec.noiseFreqMult
        ? Math.min(freq * rec.noiseFreqMult, 7500)
        : rec.filter.freq;
      nFilt.Q.value = 1.8;

      if (rec.noise < 0.10) {
        // Sustaining bow/breath noise
        nGain.gain.setValueAtTime(0.0, t0);
        nGain.gain.linearRampToValueAtTime(rec.noise * peak, t0 + att);
        const noiseRelStart = Math.max(t0 + att, noteOff - 0.01);
        nGain.gain.setValueAtTime(rec.noise * peak * 0.78, noiseRelStart);
        nGain.gain.exponentialRampToValueAtTime(0.0001, noteOff + rel + 0.03);
      } else {
        // Percussive burst
        nGain.gain.setValueAtTime(0.0, t0);
        nGain.gain.linearRampToValueAtTime(rec.noise * peak, t0 + att);
        nGain.gain.exponentialRampToValueAtTime(0.0001, noteOff);
      }

      ns.connect(nFilt);
      nFilt.connect(nGain);
      nGain.connect(_masterGain);
      ns.start(t0);
      ns.stop(tailEnd);
      sources.push(ns);
    }

    // ── Attack transient ─────────────────────────────────────────
    if (rec.attackTransient && _noiseBuffer && !legatoNote) {
      const at = ctx.createBufferSource();
      const atG = ctx.createGain();
      const atF = ctx.createBiquadFilter();
      const atr = rec.attackTransient;

      at.buffer = _noiseBuffer;
      at.loop = false;
      atF.type = atr.filterType || 'highpass';
      atF.frequency.value = atr.freq != null ? atr.freq : 3200;
      atF.Q.value = atr.q != null ? atr.q : 0.6;

      atG.gain.setValueAtTime(atr.gain * peak, t0);
      atG.gain.exponentialRampToValueAtTime(0.0001, t0 + atr.decay);

      at.connect(atF);
      atF.connect(atG);
      atG.connect(_masterGain);
      at.start(t0);
      at.stop(t0 + atr.decay + 0.004);
      sources.push(at);
    }

    // ── Register voice & cleanup ────────────────────────────────
    const voice = _registerVoice(tailEnd, env, sources);

    if (sources.length > 0) {
      sources[0].onended = () => {
        const idx = _voicePool.indexOf(voice);
        if (idx !== -1) _voicePool.splice(idx, 1);
        try { env.disconnect(); } catch(_) {}
        try { filt.disconnect(); } catch(_) {}
      };
    }
  }

  // ─────────────────────────────────────────────────────────────────
  //  Score traversal — flatten one part into timestamped events
  //  (preserved from v10 — handles all markings)
  // ─────────────────────────────────────────────────────────────────

  function _flattenPart(part) {
    const E = window.MusicEngine;
    if (!E) return [];

    let inst = 'struck-strings';
    const nm = (part.name || '').toLowerCase();
    const rawInst = (part.instrument || (part.state && part.state.instrument) || '').toLowerCase();
    const cat = part.category || (part.state && part.state.category) || '';
    if (nm.includes('viola') || rawInst.includes('viola') || (cat === 'bowed-strings' && part.clef === 'alto')) {
      inst = 'viola';
    } else {
      inst = cat || rawInst || 'struck-strings';
    }

    // Pre-process slurs
    const slurredIds = new Set();
    if (part.slurs && part.slurs.length) {
      const notes = (part.notes || []).filter(n => n.type === 'note');
      for (const { fromId, toId } of part.slurs) {
        const i0 = notes.findIndex(n => n._id === fromId);
        const i1 = notes.findIndex(n => n._id === toId);
        if (i0 === -1 || i1 === -1) continue;
        for (let i = i0 + 1; i <= i1; i++) slurredIds.add(notes[i]._id);
      }
    }

    const evts = [];
    let beat = 0;
    let dynCur = 'mf';
    let pedalOn = false;
    let capoFret = 0;
    let pizzMode = false;
    let mutedMode = false;

    // Expand repeat barlines
    function _expandRepeats(notes) {
      const order = [];
      let spanStart = 0;
      for (let i = 0; i < notes.length; i++) {
        const ev = notes[i];
        if (ev.type === 'repeat' && ev.direction === 'start') { spanStart = i + 1; continue; }
        if (ev.type === 'repeat' && ev.direction === 'end') {
          for (let k = spanStart; k < i; k++) order.push(k);
          spanStart = i + 1; continue;
        }
        order.push(i);
      }
      return order;
    }

    const partNotes = part.notes || [];
    const playOrder = _expandRepeats(partNotes);

    for (const _idx of playOrder) {
      const ev = partNotes[_idx];

      if (E.isAttr(ev) || ev.type === 'pedal' || ev.type === 'text'
          || ev.type === 'text-mark' || ev.type === 'dynamic') {

        if (ev.type === 'dynamic' && ev.dynamic) dynCur = ev.dynamic;
        if (ev.type === 'pedal') pedalOn = (ev.pedal === 'down');

        if (ev.type === 'text' && ev.subtype === 'expression') {
          const m = ev.text && ev.text.match(/^Capo\s+(\d+)$/i);
          if (m) capoFret = parseInt(m[1]);
        }

        if (ev.type === 'text-mark') {
          const txt = (ev.text || '').toLowerCase().trim();
          if (txt === 'pizz.') pizzMode = true;
          if (txt === 'arco') pizzMode = false;
          if (txt === 'con sord.') mutedMode = true;
          if (txt === 'senza sord.') mutedMode = false;
        }
        continue;
      }

      const beats = E.beatOf(ev);

      if (ev.type === 'note') {
        const acc = ev.accidental ?? ev.acc ?? null;
        const noteVel = dynVel(ev.dynamic || dynCur);
        const arts = ev.articulations || [];

        const pitchList = Array.isArray(ev.pitches) && ev.pitches.length
          ? ev.pitches
          : [{ pitch:ev.pitch, accidental:acc, octave:ev.octave }];
        const freqs = pitchList.map(pi => {
          let f = soundingFreq(pi.pitch, pi.accidental ?? pi.acc ?? null, pi.octave, inst);
          if (capoFret > 0) f *= Math.pow(2, capoFret / 12);
          return f;
        });

        const isTied = !!(ev.tie);
        const isSlurred = slurredIds.has(ev._id);
        const isStacc = !!(ev.staccato || arts.includes('staccato'));
        const isAccent = arts.includes('accent');
        const isTenuto = arts.includes('tenuto');
        const isFermata = arts.includes('fermata');
        const isTrill = arts.includes('trill');
        const tremolo = ev.tremolo || 0;

        // Tie: extend previous note
        if (isTied && evts.length > 0 && freqs.length === 1) {
          const freq = freqs[0];
          let merged = false;
          for (let i = evts.length - 1; i >= 0; i--) {
            if (Math.abs(evts[i].freq - freq) < 0.5) {
              evts[i].durBeats += beats;
              merged = true;
              break;
            }
          }
          if (merged) { beat += beats; continue; }
        }

        freqs.forEach(freq => {
          evts.push({
            inst, freq,
            startBeat: beat,
            durBeats: beats,
            vel: noteVel / Math.sqrt(freqs.length),
            isStacc, isAccent, isTenuto, isFermata, isTrill, tremolo,
            isSlurred, pedalOn, pizzMode, mutedMode,
            noteId: ev._id
          });
        });
      }

      beat += beats;
    }

    // Back-fill prevFreq for portamento
    for (let i = 1; i < evts.length; i++) {
      const r = RCP[evts[i].inst] || RCP[LEGACY_INSTRUMENT_TO_CATEGORY[evts[i].inst]];
      if (evts[i].isSlurred || (r && r.alwaysPortamento)) {
        evts[i].prevFreq = evts[i - 1].freq;
      }
    }

    // Expand tremolo / trill
    const expanded = [];
    for (const e of evts) {
      if (!e.tremolo && !e.isTrill) { expanded.push(e); continue; }

      const subdivPerBeat = e.tremolo === 1 ? 2 :
                            e.tremolo === 2 ? 4 :
                            e.tremolo === 3 ? 8 : 9;

      const totalDur = e.durBeats;
      let count, subDur;

      if (e.isTrill) {
        count = Math.max(4, Math.round(totalDur * 16));
        subDur = totalDur / count;
      } else {
        subDur = 1 / subdivPerBeat;
        count = Math.max(2, Math.round(totalDur / subDur));
        subDur = totalDur / count;
      }

      for (let i = 0; i < count; i++) {
        const trillFreq = (e.isTrill && i % 2 === 1)
          ? e.freq * Math.pow(2, 2/12)
          : e.freq;

        expanded.push({
          ...e,
          freq: trillFreq,
          startBeat: e.startBeat + i * subDur,
          durBeats: subDur,
          isStacc: true,
          isTrill: false,
          tremolo: 0
        });
      }
    }

    return expanded;
  }

  // ─────────────────────────────────────────────────────────────────
  //  Public API
  // ─────────────────────────────────────────────────────────────────

  function stop() {
    _isPlaying = false;
    clearInterval(_tickTimer);
    clearInterval(_schedTimer);
    _schedTimer = null;
    clearTimeout(_stopTimer);
    _playEvents = [];
    _nextIdx = 0;

    if (_masterGain && _ctx) {
      const now = _ctx.currentTime;
      _masterGain.gain.cancelScheduledValues(now);
      _masterGain.gain.setValueAtTime(0.80, now);
      _masterGain.gain.linearRampToValueAtTime(0.0, now + 0.04);
    }

    const voices = _voicePool.splice(0);
    for (const [, v] of _vibratos) {
      try { v.lfo.stop(); } catch(_) {}
      try { v.jLFO.stop(); } catch(_) {}
      try { v.lfo.disconnect(); } catch(_) {}
      try { v.depth.disconnect(); } catch(_) {}
      try { v.jLFO.disconnect(); } catch(_) {}
      try { v.jGain.disconnect(); } catch(_) {}
    }
    _vibratos.clear();

    setTimeout(() => {
      for (const v of voices) {
        for (const s of v.sources) {
          try { s.stop(_ctx ? _ctx.currentTime : 0); } catch(_) {}
          try { s.disconnect(); } catch(_) {}
        }
        try { v.envGain.disconnect(); } catch(_) {}
      }
      if (_masterGain && _ctx) {
        _masterGain.gain.setValueAtTime(0.80, _ctx.currentTime);
      }
    }, 80);
  }

  function previewNote(pitch, acc, octave, instrument) {
    const ctx = getCtx();
    _scheduleNote(
      ctx, instrument, soundingFreq(pitch, acc, octave, instrument),
      ctx.currentTime + 0.02, 0.50, 0.55,
      false, false, false, false, 0, false, false, false, false, null
    );
  }

  function play(parts, options) {
    if (_isPlaying) stop();

    const ctx = getCtx();
    const bpm = (typeof options === 'number' ? options : options?.bpm) || 120;
    const onTick = typeof options === 'function' ? options : options?.onTick;
    const onEnd = options?.onEnd;
    const spb = 60 / bpm;
    const t0 = ctx.currentTime + 0.10;

    _isPlaying = true;
    _voicePool.length = 0;
    _waveCache.clear();
    _vibratos.clear();

    _masterGain.gain.cancelScheduledValues(t0);
    _masterGain.gain.setValueAtTime(0.80, t0);

    let totalBeats = 0;
    _playEvents = [];

    for (const part of parts) {
      for (const ev of _flattenPart(part)) {
        _playEvents.push(ev);
        const end = ev.startBeat + ev.durBeats;
        if (end > totalBeats) totalBeats = end;
      }
    }

    _playEvents.sort((a, b) => a.startBeat - b.startBeat);

    const totalDurSec = totalBeats * spb;
    for (const cat of new Set(_playEvents.map(e => e.inst))) {
      const rec = RCP[cat] || RCP[LEGACY_INSTRUMENT_TO_CATEGORY[cat]];
      if (rec?.vibrato) _getSharedVibrato(ctx, cat, rec, t0, totalDurSec);
    }

    _nextIdx = 0;

    function scheduleAhead() {
      const horizon = ctx.currentTime + LOOKAHEAD;
      while (_nextIdx < _playEvents.length) {
        const idx = _nextIdx;
        const ev = _playEvents[idx];
        if (!ev) { _nextIdx++; continue; }
        const startTime = t0 + ev.startBeat * spb;
        if (startTime > horizon) break;

        _nextIdx++;
        _playEvents[idx] = null;

        _scheduleNote(
          ctx,
          ev.inst,
          ev.freq,
          startTime,
          ev.durBeats * spb,
          ev.vel,
          ev.isStacc,
          ev.isAccent,
          ev.isTenuto,
          ev.isSlurred,
          ev.prevFreq || 0,
          ev.isFermata || false,
          ev.pedalOn || false,
          ev.pizzMode || false,
          ev.mutedMode || false,
          _vibratos.get(ev.inst) || null
        );
      }

      if (_nextIdx >= _playEvents.length) {
        clearInterval(_schedTimer);
        _schedTimer = null;
      }
    }

    scheduleAhead();
    if (_nextIdx < _playEvents.length) {
      _schedTimer = setInterval(scheduleAhead, TICK_MS);
    }

    if (onTick) {
      _tickTimer = setInterval(() => {
        if (_isPlaying) onTick(Math.max(0, (ctx.currentTime - t0) / spb));
      }, 80);
    }

    _stopTimer = setTimeout(() => {
      _isPlaying = false;
      clearInterval(_tickTimer);
      clearInterval(_schedTimer);
      _schedTimer = null;
      _playEvents = [];
      _nextIdx = 0;
      _vibratos.clear();
      if (onEnd) onEnd();
    }, (totalBeats * spb + 2.0) * 1000);
  }

  // ─────────────────────────────────────────────────────────────────
  //  Exports
  // ─────────────────────────────────────────────────────────────────

  return {
    getCtx,
    play,
    stop,
    previewNote,
    isPlaying: () => _isPlaying,
    noteFreq
  };

})();
