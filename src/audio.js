// ---------------------------------------------------------------------------
// All audio is synthesized with WebAudio at runtime: no audio files.
//  - Hoofbeats: filtered noise thumps synced to the animator's footfall
//    contact events, four legs, gait-dependent cadence and surface (grass
//    soft / dirt sharp).
//  - Wind: two detuned filtered noise loops, gain tied to speed.
//  - Birds: randomized chirp scheduler, only in the meadow.
//  - Whinny: formant-ish FM neigh on demand (H key) and on win.
//  - Chimes: pentatonic pluck per apple, fanfare arpeggio on win.
// ---------------------------------------------------------------------------

export function createAudio() {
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
  function hoof(strength, surface /* 0 grass, 1 dirt */) {
    if (!ctx || state.muted || !Number.isFinite(strength)) return;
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

  // ---- sheep bleat: wavering 'baa' with formant-ish band, vol by distance
  function bleat(vol = 0.6) {
    if (!ctx || state.muted) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(500, t);
    // the characteristic bleat wobble
    osc.frequency.setValueAtTime(430, t + 0.05);
    osc.frequency.linearRampToValueAtTime(390, t + 0.4);
    const trem = ctx.createOscillator();
    trem.type = 'sine';
    trem.frequency.value = 9;                 // bleat tremolo ~9 Hz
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
    env.gain.setValueAtTime(0.11 * vol, t + 0.3);
    env.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    osc.connect(band).connect(env).connect(buses.amb);
    osc.start(t); trem.start(t);
    osc.stop(t + 0.55); trem.stop(t + 0.55);
  }

  // ---- whinny: FM neigh, ~1.1 s
  function whinny() {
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
    if (!ctx || state.muted) return;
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

  function setMuted(m) {
    state.muted = m;
    if (master) master.gain.setTargetAtTime(m ? 0 : 0.9, ctx.currentTime, 0.05);
  }

  return {
    ensure, resume,
    hoof, setWind, whinny, chime, fanfare, whoosh, setMuted,
    birdCall, bleat,
    setBirds: (b) => { state.birds = b; },
    get muted() { return state.muted; },
    get ready() { return started; },
  };
}
