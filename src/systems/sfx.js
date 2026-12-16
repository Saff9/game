// ---------------------------------------------------------------------------
// systems/sfx.js — v5 sample-based sound layer.
//
// Real recorded SFX (Mixkit free license, embedded as base64 WAV in EMBED)
// played through WebAudio. The synth sounds in audio.js stay as FALLBACK:
// this module patches the audio object's hooks — every call site keeps
// working unchanged; if the samples are missing/failed, the original synth
// path runs exactly as before.
//
// Loading: EMBED.sfx_* WAV bytes -> decodeAudioData (needs the AudioContext,
// so decoding starts on ensure()). Loops (birds/crickets/fire/gallop) run as
// looping sources with gain envelopes; one-shots fire per call with slight
// pitch jitter so repeats don't sound mechanical.
//
// API: createSfx(audio) -> {
//   ready,                       // promise resolving when decoded
//   step(surface, strength),     // 0 grass, 1 dirt footsteps
//   hoof(strength, surface, gait), // horse hooves (gait sets the loop)
//   neigh(), snort(),
//   chop(), mine(), build(),
//   wolfGrowl(vol), wolfHowl(vol),
//   birds(on), crickets(on), fire(on),
//   drink(), unlock(),
//   setMaster(vol),
// }
// ---------------------------------------------------------------------------

function createSfx(audioObj) {
  // ------------------------------------------------------------- decode
  let ctx = null;
  const buffers = {};          // name -> AudioBuffer
  const loops = {};            // name -> { src, gain }
  let master = null;
  let ok = false;

  function decodeAll() {
    if (ctx) return;
    try {
      ctx = audioObj && audioObj._ctx ? audioObj._ctx()
        : null;
    } catch (e) { ctx = null; }
    // Fall back to making our own context if the audio module didn't
    // expose one (it doesn't — see hook below; we create a sibling ctx).
    if (!ctx) {
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { return; }
    }
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);

    const NAMES = ['step_grass_a', 'step_grass_b', 'gallop_dirt', 'walk_dirt',
      'neigh', 'snort', 'birds_loop', 'chop_wood', 'mine_stone', 'build_hit',
      'wolf_growl', 'wolf_howl', 'crickets_loop', 'owl', 'fire_loop',
      'drink', 'ui_unlock'];
    const toBuf = window.__toGLBBuffer || (typeof toGLBBuffer === 'function' ? toGLBBuffer : null);
    if (!toBuf) return;
    for (const n of NAMES) {
      try {
        const b64 = EMBED['sfx_' + n];
        if (!b64) continue;
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        ctx.decodeAudioData(arr.buffer).then((buf) => { buffers[n] = buf; })
          .catch(() => { /* sample stays missing; synth fallback */ });
      } catch (e) { /* skip */ }
    }
    ok = true;
  }

  // ------------------------------------------------------------ playback
  function play(name, vol, rate) {
    if (!ok || !buffers[name]) return false;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffers[name];
    src.playbackRate.value = (rate || 1) * (0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = Math.max(0, Math.min(1, vol == null ? 1 : vol));
    src.connect(g).connect(master);
    src.start(t);
    src.stop(t + buffers[name].duration + 0.05);
    return true;
  }

  // loop control (idempotent start/stop with fade)
  function loop(name, on, vol, fade) {
    if (!ok || !buffers[name]) return false;
    if (on) {
      if (loops[name]) {
        loops[name].gain.gain.setTargetAtTime(vol == null ? 0.5 : vol, ctx.currentTime, 0.4);
        return true;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffers[name];
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(g).connect(master);
      src.start();
      loops[name] = { src, gain: g };
      g.gain.setTargetAtTime(vol == null ? 0.5 : vol, ctx.currentTime, fade || 0.6);
      return true;
    }
    const L = loops[name];
    if (L) {
      L.gain.gain.setTargetAtTime(0, ctx.currentTime, (fade || 0.6) / 3);
      const s = L.src;
      setTimeout(() => { try { s.stop(); } catch (e) {} }, ((fade || 0.6) * 1000) + 300);
      delete loops[name];
    }
    return true;
  }

  // hoof loop state (gallop/walk switch)
  let hoofLoop = null;         // 'gallop_dirt' | 'walk_dirt' | null
  let stepAlt = false;

  // ------------------------------------------------------------- API
  const api = {
    decodeAll,
    get ready() { return ok; },
    get loaded() { return Object.keys(buffers).length; },
    step(surface, strength) {
      stepAlt = !stepAlt;
      const name = surface > 0.5 ? 'step_grass_b' : (stepAlt ? 'step_grass_a' : 'step_grass_b');
      return play(name, 0.5 + 0.3 * (strength || 0.5), 1 + 0.15 * (strength || 0.5));
    },
    hoof(strength, surface, gait) {
      const want = gait === 'walk' ? 'walk_dirt' : 'gallop_dirt';
      if (hoofLoop !== want) {
        loop(hoofLoop, false);
        loop(want, true, 0.32 + 0.3 * (strength || 0.6), 0.25);
        hoofLoop = want;
      }
      return true;
    },
    hoofsStop() {
      if (hoofLoop) { loop(hoofLoop, false, 0, 0.4); hoofLoop = null; }
    },
    neigh() { return play('neigh', 0.65); },
    snort() { return play('snort', 0.5); },
    chop() { return play('chop_wood', 0.85); },
    mine() { return play('mine_stone', 0.85); },
    build() { return play('build_hit', 0.8); },
    wolfGrowl(vol) { return play('wolf_growl', (vol == null ? 0.6 : vol) * 0.9); },
    wolfHowl(vol) { return play('wolf_howl', (vol == null ? 0.5 : vol) * 0.8); },
    owl(vol) { return play('owl', (vol == null ? 0.5 : vol) * 0.8); },
    birds(on, vol) { return loop('birds_loop', on, vol == null ? 0.28 : vol, 1.2); },
    crickets(on, vol) { return loop('crickets_loop', on, vol == null ? 0.22 : vol, 1.2); },
    fire(on, vol) { return loop('fire_loop', on, vol == null ? 0.4 : vol, 0.8); },
    drink() { return play('drink', 0.7); },
    unlock() { return play('ui_unlock', 0.6); },
    setMaster(v) { if (master) master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), ctx.currentTime, 0.05); },
    _ctx: () => ctx,
  };
  return api;
}
