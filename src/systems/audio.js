// ---------------------------------------------------------------------------
// All audio is synthesized with WebAudio at runtime: no audio files.
// v3 — extends the v2 synth set with survival / creature / foley sounds.
//  - Hoofbeats: filtered noise thumps synced to the animator's footfall
//    contact events, four legs, gait-dependent cadence and surface (grass
//    soft / dirt sharp).
//  - Wind: two detuned filtered noise loops, gain tied to speed.
//  - Birds: randomized chirp scheduler, only in the meadow.
//  - Whinny: formant-ish FM neigh on demand (H key) and on win.
//  - Chimes: pentatonic pluck per apple, fanfare arpeggio on win.
//  - v3: wolfGrowl, cowMoo, goatBleat, sheepBaa, night crickets loop,
//    owl hoots, eat/drink foley, hurt thud, heartbeat, saddle-up creak,
//    looping campfire crackle.
// Every vol-taking entry point expects 0..1 — distance attenuation is the
// CALLER's job. Every param automation is guarded against non-finite values
// (a NaN once slipped through in v2; never again).
// ---------------------------------------------------------------------------

function createAudio() {
  let ctx = null, master = null, buses = {}, started = false;
  const state = { wind: 0, birds: true, muted: false };

  function ensure() {
    if (ctx) return true;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch { return false; }
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    for (const name of ['hoof', 'wind', 'amb', 'ui']) {
      const g = ctx.createGain();
      g.connect(master);
      buses[name] = g;
    }
    startWind();
    startBirds();
    started = true;
    return true;
  }

  function resume() { if (ctx?.state === 'suspended') ctx.resume(); }

  // ---- noise buffer (2 s, reused)
  let noiseBuf = null;
  function noise() {
    if (noiseBuf) return noiseBuf;
    const len = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return noiseBuf;
  }

  // ---- hoof: bandpassed noise burst + low thump
  // v5: if the caller marked this a PLAYER FOOTSTEP (gait omitted), the
  // sample layer serves it first; the synth runs as fallback.
  function hoof(strength, surface /* 0 grass, 1 dirt */) {
    if (S('step', strength, surface)) return;
    if (!ctx || state.muted || !Number.isFinite(strength)) return;
    if (!Number.isFinite(surface)) surface = 0;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise();
    src.playbackRate.value = 0.9 + Math.random() * 0.25;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = surface > 0.5 ? 950 : 420;
    bp.Q.value = surface > 0.5 ? 1.1 : 0.8;
    const g = ctx.createGain();
    const v = 0.5 * strength;
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(bp).connect(g).connect(buses.hoof);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 0.12);
    // low thump for weight
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(surface > 0.5 ? 110 : 78, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.08);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.42 * strength, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    osc.connect(og).connect(buses.hoof);
    osc.start(t);
    osc.stop(t + 0.12);
  }

  // ---- wind: looping filtered noise, gain by speed
  function startWind() {
    const src = ctx.createBufferSource();
    src.buffer = noise();
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 480;
    lp.Q.value = 0.4;
    const g = ctx.createGain();
    g.gain.value = 0.03;
    src.connect(lp).connect(g).connect(buses.wind);
    src.start();
    const src2 = ctx.createBufferSource();
    src2.buffer = noise();
    src2.loop = true;
    src2.playbackRate.value = 0.7;
    const lp2 = ctx.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 260;
    const g2 = ctx.createGain();
    g2.gain.value = 0.05;
    src2.connect(lp2).connect(g2).connect(buses.wind);
    src2.start();
    windGain = g;
    windLp = lp;
  }
  let windGain = null, windLp = null;
  function setWind(speedNorm) {
    if (!windGain || !Number.isFinite(speedNorm)) return;
    const target = 0.02 + speedNorm * 0.14;
    windGain.gain.setTargetAtTime(state.muted ? 0 : target, ctx.currentTime, 0.4);
    windLp.frequency.setTargetAtTime(380 + speedNorm * 700, ctx.currentTime, 0.6);
  }

  // ---- birds: random chirps (two oscillators gliding)
  function chirp() {
    if (!ctx || state.muted || !state.birds) return;
    const t = ctx.currentTime;
    const n = 2 + Math.floor(Math.random() * 3);
    const base = 2300 + Math.random() * 1800;
    for (let i = 0; i < n; i++) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const f = base * (0.9 + Math.random() * 0.25);
      const at = t + i * (0.07 + Math.random() * 0.05);
      osc.frequency.setValueAtTime(f, at);
      osc.frequency.exponentialRampToValueAtTime(f * (1.25 + Math.random() * 0.3), at + 0.05);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.05, at + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.09);
      osc.connect(g).connect(buses.amb);
      osc.start(at);
      osc.stop(at + 0.1);
    }
  }
  function startBirds() {
    // v5: real birdsong loop replaces the synth chirp scheduler (gain
    // still follows state.birds / mute via setBirds)
    if (S('birds', true, 0.24)) return;
    const schedule = () => {
      if (!state.muted && state.birds && Math.random() < 0.65) chirp();
      birdTimer = setTimeout(schedule, 2500 + Math.random() * 6000);
    };
    let birdTimer = setTimeout(schedule, 1500);
  }

  // ---- single distant bird call (used by the creature flocks)
  function birdCall() {
    if (!ctx || state.muted) return;
    chirp();
  }

  // ---- whinny: FM neigh, ~1.1 s
  function whinny() {
    if (S('neigh')) return;
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    const vibr = ctx.createOscillator();
    vibr.type = 'sine';
    vibr.frequency.value = 11;
    const vibrGain = ctx.createGain();
    vibrGain.gain.value = 55;
    vibr.connect(vibrGain).connect(carrier.frequency);
    // pitch envelope: rise, hold, fall with a shake
    carrier.frequency.setValueAtTime(310, t);
    carrier.frequency.linearRampToValueAtTime(560, t + 0.18);
    carrier.frequency.linearRampToValueAtTime(520, t + 0.55);
    carrier.frequency.linearRampToValueAtTime(330, t + 1.0);
    carrier.frequency.linearRampToValueAtTime(240, t + 1.15);
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.value = 900;
    formant.Q.value = 2.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.16, t + 0.06);
    g.gain.setValueAtTime(0.16, t + 0.75);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    carrier.connect(formant).connect(g).connect(buses.amb);
    carrier.start(t); vibr.start(t);
    carrier.stop(t + 1.25); vibr.stop(t + 1.25);
  }

  // ---- apple chime (pentatonic ladder as the count rises)
  const PENTA = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.7, 1318.5];
  function chime(index) {
    if (!ctx || state.muted || !Number.isFinite(index)) return;
    const t = ctx.currentTime;
    const f = PENTA[Math.max(0, Math.min(index, PENTA.length - 1))];
    for (const [mult, amp, dur] of [[1, 0.12, 0.5], [2.01, 0.05, 0.3], [3.02, 0.02, 0.2]]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f * mult;
      const g = ctx.createGain();
      g.gain.setValueAtTime(amp, t);
      g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
      osc.connect(g).connect(buses.ui);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  // ---- win fanfare
  function fanfare() {
    if (!ctx || state.muted) return;
    const t0 = ctx.currentTime;
    const notes = [[523.25, 0], [659.25, 0.12], [783.99, 0.24], [1046.5, 0.38], [783.99, 0.56], [1046.5, 0.68]];
    notes.forEach(([f, dt], i) => {
      const osc = ctx.createOscillator();
      osc.type = i === notes.length - 1 ? 'sawtooth' : 'triangle';
      osc.frequency.value = f;
      const g = ctx.createGain();
      const at = t0 + dt;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.14, at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, at + (i === notes.length - 1 ? 0.9 : 0.35));
      osc.connect(g).connect(buses.ui);
      osc.start(at);
      osc.stop(at + 1.0);
    });
  }

  // ---- jump whoosh + land
  function whoosh(up) {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(up ? 300 : 900, t);
    bp.frequency.exponentialRampToValueAtTime(up ? 1400 : 240, t + 0.25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.09, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    src.connect(bp).connect(g).connect(buses.ui);
    src.start(t, Math.random());
    src.stop(t + 0.35);
  }

  // ---- bleat core: wavering 'baa' with formant-ish band, vol by distance.
  // Shared by sheepBaa (430 Hz, v2 timing) and goatBleat (520 Hz, shorter).
  function bleatCore(base, tremHz, len, vol) {
    if (!ctx || state.muted || !Number.isFinite(vol)) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(base * (500 / 430), t);
    // the characteristic bleat wobble
    osc.frequency.setValueAtTime(base, t + 0.05);
    osc.frequency.linearRampToValueAtTime(base * (390 / 430), t + len);
    const trem = ctx.createOscillator();
    trem.type = 'sine';
    trem.frequency.value = tremHz;               // bleat tremolo
    const tremGain = ctx.createGain();
    tremGain.gain.value = 0.5;
    const g = ctx.createGain();
    g.gain.value = 0;
    trem.connect(tremGain).connect(g.gain);
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 700;
    band.Q.value = 1.6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.11 * vol, t + 0.04);
    env.gain.setValueAtTime(0.11 * vol, t + len * 0.75);
    env.gain.exponentialRampToValueAtTime(0.001, t + len + 0.1);
    osc.connect(band).connect(env).connect(buses.amb);
    osc.start(t); trem.start(t);
    osc.stop(t + len + 0.15); trem.stop(t + len + 0.15);
  }

  // ---- sheep bleat (v2 sound, unchanged: 430 Hz, 9 Hz tremolo, ~0.4 s)
  function bleat(vol = 0.6) { sheepBaa(vol); }
  function sheepBaa(vol = 0.6) { bleatCore(430, 9, 0.4, vol); }

  // ---- goat bleat: higher, faster wobble, shorter
  function goatBleat(vol = 0.6) { bleatCore(520, 11, 0.35, vol); }

  // ---- wolf growl: low sawtooth 70->55 Hz, lowpass sweep 300->120, 1.2 s,
  // slight 6 Hz tremolo — ominous
  function wolfGrowl(vol = 0.6) {
    if (S('wolfGrowl', vol)) return;
    if (!ctx || state.muted || !Number.isFinite(vol)) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(70, t);
    osc.frequency.linearRampToValueAtTime(55, t + 1.2);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(300, t);
    lp.frequency.linearRampToValueAtTime(120, t + 1.2);
    lp.Q.value = 2;
    const trem = ctx.createOscillator();
    trem.type = 'sine';
    trem.frequency.value = 6;
    const tremGain = ctx.createGain();
    tremGain.gain.value = 0.3;
    const g = ctx.createGain();
    g.gain.value = 0;
    trem.connect(tremGain).connect(g.gain);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.3 * vol, t + 0.15);
    env.gain.setValueAtTime(0.3 * vol, t + 0.85);
    env.gain.exponentialRampToValueAtTime(0.001, t + 1.25);
    osc.connect(lp).connect(g).connect(env).connect(buses.amb);
    osc.start(t); trem.start(t);
    osc.stop(t + 1.3); trem.stop(t + 1.3);
  }

  // ---- cow moo: sawtooth glide 160->95 Hz over 0.9 s, bandpass ~400 Q2,
  // 5 Hz vibrato — warm
  function cowMoo(vol = 0.6) {
    if (!ctx || state.muted || !Number.isFinite(vol)) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.linearRampToValueAtTime(95, t + 0.9);
    const vibr = ctx.createOscillator();
    vibr.type = 'sine';
    vibr.frequency.value = 5;
    const vibrGain = ctx.createGain();
    vibrGain.gain.value = 9;
    vibr.connect(vibrGain).connect(osc.frequency);
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 400;
    band.Q.value = 2;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(0.22 * vol, t + 0.12);
    env.gain.setValueAtTime(0.22 * vol, t + 0.6);
    env.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    osc.connect(band).connect(env).connect(buses.amb);
    osc.start(t); vibr.start(t);
    osc.stop(t + 1.05); vibr.stop(t + 1.05);
  }

  // ---- crickets: looping night ambience — two 4.2 kHz square blips 40 ms
  // apart, repeating every 0.4-0.9 s (randomized), via setInterval handle +
  // a gain node; start/stop are idempotent
  let cricketTimer = null, cricketGain = null;
  function cricketChirp() {
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const at = t + i * 0.04;
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = 4200;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.012, at + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.03);
      osc.connect(g).connect(cricketGain);
      osc.start(at);
      osc.stop(at + 0.04);
    }
  }
  function cricketsStart() {
    if (S('crickets', true, 0.5)) { cricketLoop = 'sample'; return; }
    if (!ctx || cricketTimer !== null) return;
    cricketGain = ctx.createGain();
    cricketGain.gain.value = 0.8;
    cricketGain.connect(buses.amb);
    const tick = () => {
      if (!state.muted) cricketChirp();
      cricketTimer = setTimeout(tick, 400 + Math.random() * 500);
    };
    cricketTimer = setTimeout(tick, 100);
  }
  function cricketsStop() {
    if (cricketLoop === 'sample') { S('crickets', false); cricketLoop = null; return; }
    if (cricketTimer !== null) { clearTimeout(cricketTimer); cricketTimer = null; }
    if (cricketGain) { try { cricketGain.disconnect(); } catch {} cricketGain = null; }
  }

  // ---- owl: two soft sine hoots 340->290 Hz, 0.25 s each, 0.4 s apart,
  // lowpassed
  function owl(vol = 0.5) {
    if (S('owl', vol)) return;
    if (!ctx || state.muted || !Number.isFinite(vol)) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const at = t + i * 0.4;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, at);
      osc.frequency.linearRampToValueAtTime(290, at + 0.25);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 800;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.12 * vol, at + 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.28);
      osc.connect(lp).connect(g).connect(buses.amb);
      osc.start(at);
      osc.stop(at + 0.3);
    }
  }

  // ---- eat: 2-3 short filtered noise crunches (bandpass 800-1400 Hz
  // random) 80 ms each, 150 ms apart
  function eatSound() {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const n = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < n; i++) {
      const at = t + i * 0.15;
      const src = ctx.createBufferSource();
      src.buffer = noise();
      src.playbackRate.value = 0.8 + Math.random() * 0.4;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 800 + Math.random() * 600;
      bp.Q.value = 1.2;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.14, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.08);
      src.connect(bp).connect(g).connect(buses.amb);
      src.start(at, Math.random() * 1.5);
      src.stop(at + 0.09);
    }
  }

  // ---- drink: bubbly — 3 sine blips 300->500 Hz up-glide 60 ms + a
  // lowpassed noise lap
  function drinkSound() {
    if (S('drink')) return;
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const at = t + i * 0.11;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(300 + i * 40, at);
      osc.frequency.exponentialRampToValueAtTime(500 + i * 60, at + 0.06);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.09, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.07);
      osc.connect(g).connect(buses.amb);
      osc.start(at);
      osc.stop(at + 0.08);
    }
    const src = ctx.createBufferSource();
    src.buffer = noise();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 900;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.1);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(lp).connect(g).connect(buses.amb);
    src.start(t, Math.random());
    src.stop(t + 0.5);
  }

  // ---- hurt: sharp thud — 120 Hz sine dropping to 60 Hz over 150 ms +
  // a noise burst
  function hurt() {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(60, t + 0.15);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.3, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(g).connect(buses.amb);
    osc.start(t);
    osc.stop(t + 0.2);
    const src = ctx.createBufferSource();
    src.buffer = noise();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700;
    bp.Q.value = 0.8;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.18, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(bp).connect(ng).connect(buses.amb);
    src.start(t, Math.random());
    src.stop(t + 0.14);
  }

  // ---- heartbeat: two 55 Hz sine thumps 120 ms apart (HUD calls once per
  // beat at low HP)
  function heartbeat() {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    for (let i = 0; i < 2; i++) {
      const at = t + i * 0.12;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(55, at);
      osc.frequency.exponentialRampToValueAtTime(38, at + 0.1);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.4, at);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
      osc.connect(g).connect(buses.amb);
      osc.start(at);
      osc.stop(at + 0.14);
    }
  }

  // ---- saddleUp: leather creak — 2 short bandpass noise squeaks 900 /
  // 1200 Hz + a low thump
  function saddleUp() {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const freqs = [900, 1200];
    for (let i = 0; i < freqs.length; i++) {
      const at = t + i * 0.16;
      const src = ctx.createBufferSource();
      src.buffer = noise();
      src.playbackRate.value = 1 + Math.random() * 0.3;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freqs[i], at);
      bp.frequency.linearRampToValueAtTime(freqs[i] * 1.3, at + 0.12);
      bp.Q.value = 6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.12, at + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.14);
      src.connect(bp).connect(g).connect(buses.amb);
      src.start(at, Math.random());
      src.stop(at + 0.15);
    }
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, t + 0.05);
    osc.frequency.exponentialRampToValueAtTime(50, t + 0.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.25, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    osc.connect(g).connect(buses.amb);
    osc.start(t + 0.05);
    osc.stop(t + 0.25);
  }

  // ---- campfire: gentle looping crackle — random tiny highpassed noise
  // pops (2 kHz HP, 15-40 ms, every 0.1-0.5 s) while active; start/stop
  // idempotent like crickets
  let fireTimer = null, fireGain = null;
  let cricketLoop = null;
  function firePop() {
    const t = ctx.currentTime;
    const dur = 0.015 + Math.random() * 0.025;
    const src = ctx.createBufferSource();
    src.buffer = noise();
    src.playbackRate.value = 0.9 + Math.random() * 0.5;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05 + Math.random() * 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(hp).connect(g).connect(fireGain);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.01);
  }
  function campfireStart(vol = 0.5) {
    if (S('fire', true, vol)) { fireTimer = 'sample'; return; }
    if (!ctx || fireTimer !== null) return;
    if (!Number.isFinite(vol)) vol = 0.5;
    fireGain = ctx.createGain();
    fireGain.gain.value = vol;
    fireGain.connect(buses.amb);
    const tick = () => {
      if (!state.muted) firePop();
      fireTimer = setTimeout(tick, 100 + Math.random() * 400);
    };
    fireTimer = setTimeout(tick, 80);
  }
  function campfireStop() {
    if (fireTimer === 'sample') { S('fire', false); fireTimer = null; return; }
    if (fireTimer !== null) { clearTimeout(fireTimer); fireTimer = null; }
    if (fireGain) { try { fireGain.disconnect(); } catch {} fireGain = null; }
  }
  function campfireCrackle(vol = 0.5) {
    // one-shot convenience alias: a short burst of crackle pops
    if (!ctx || state.muted || !Number.isFinite(vol)) return;
    const t = ctx.currentTime;
    const n = 4 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const at = t + Math.random() * 0.5;
      const dur = 0.015 + Math.random() * 0.025;
      const src = ctx.createBufferSource();
      src.buffer = noise();
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2000;
      const g = ctx.createGain();
      g.gain.setValueAtTime(vol * (0.04 + Math.random() * 0.04), at);
      g.gain.exponentialRampToValueAtTime(0.001, at + dur);
      src.connect(hp).connect(g).connect(buses.amb);
      src.start(at, Math.random() * 1.5);
      src.stop(at + dur + 0.01);
    }
  }

  function setMuted(m) {
    state.muted = m;
    if (master) master.gain.setTargetAtTime(m ? 0 : 0.9, ctx.currentTime, 0.05);
  }

  // v5: hand the shared AudioContext to the sample layer (sfx.js decodes
  // the embedded WAVs through it, so one context, one destination).
  function _ctx() { return ctx; }
  // v5: sample layer hook — game.js assigns createSfx(this) after boot.
  let sfxLayer = null;
  function attachSfx(s) { sfxLayer = s; }
  function S(name, ...args) {
    if (sfxLayer && typeof sfxLayer[name] === 'function' &&
        sfxLayer[name].apply(sfxLayer, args) === true) return true;
    return false;
  }

  return {
    ensure, resume,
    _ctx, attachSfx, S,
    hoof, setWind, whinny, chime, fanfare, whoosh, setMuted,
    birdCall, bleat,
    setBirds: (b) => { state.birds = b; },
    get muted() { return state.muted; },
    get ready() { return started; },
    // v3 additions
    wolfGrowl, cowMoo, goatBleat, sheepBaa,
    cricketsStart, cricketsStop,
    owl, eatSound, drinkSound, hurt, heartbeat, saddleUp,
    campfireCrackle, campfireStart, campfireStop,
  };
}
