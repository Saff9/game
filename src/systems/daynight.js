// ---------------------------------------------------------------------------
// systems/daynight.js — the game clock.
//
// Full cycle = 480 real seconds (8 min: ~4.5 min day, ~3.5 min night as
// defined by the phase windows). timeOfDay 0..1 with 0 = midnight, 0.25 =
// sunrise, 0.5 = noon, 0.75 = sunset. Emits `daynight:phase` on the bus
// whenever the phase changes; `skip()` jumps to the next phase boundary
// (debug hook + the player "Nap" interact) — snapping is fine, the sky
// lerps its state smoothly.
//
// No imports — THREE-free module; the game passes the bus instance in
// (`createBus` from core/bus.js is a global when this file runs).
// ---------------------------------------------------------------------------

function createClock(bus) {
  const CYCLE = 480;                 // seconds per full day
  const START = 0.32;                // morning

  const emit = (name, payload) => {
    if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
  };

  // Wrap into 0..1 without float drift: (x % 1 + 1) % 1 turns 0.20 into
  // 0.19999999999999996 and misses the dawn boundary below.
  const wrap01 = (tod) => {
    const t = tod - Math.floor(tod);
    return t === 1 ? 0 : t;
  };

  // Phase windows (must match systems/sky.js phase boundaries):
  // dawn 0.20-0.30, day 0.30-0.70, dusk 0.70-0.80, night otherwise.
  const phaseFor = (tod) => {
    const t = wrap01(tod);
    if (t >= 0.20 && t < 0.30) return 'dawn';
    if (t >= 0.30 && t < 0.70) return 'day';
    if (t >= 0.70 && t < 0.80) return 'dusk';
    return 'night';
  };

  const clockTextFor = (tod) => {
    const t = wrap01(tod);
    const totalMin = Math.floor(t * 24 * 60);
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  };

  // Plain mutable fields so debug hooks (`window.__game` force phase) can
  // assign `clock.timeOfDay = x` directly; update() re-derives the rest.
  const clock = {
    timeOfDay: START,
    clockText: clockTextFor(START),
    phase: phaseFor(START),          // primed at boot, no emit yet
    dayNumber: 1,

    update(dt) {
      if (dt === undefined || dt === null || !(dt >= 0)) dt = 0;
      clock.timeOfDay += dt / CYCLE;
      if (clock.timeOfDay >= 1) {    // wrapped past midnight -> new day
        clock.timeOfDay -= Math.floor(clock.timeOfDay);
        clock.dayNumber += 1;
      }
      sync();
      return clock.timeOfDay;
    },

    // Advance to the START of the next phase: dawn -> day -> dusk -> night
    // -> dawn (used by debug hooks and the player "Nap" interact).
    skip() {
      const t = wrap01(clock.timeOfDay);
      const boundaries = [0.20, 0.30, 0.70, 0.80];
      let next = 0.20;               // default: next dawn
      for (let i = 0; i < boundaries.length; i++) {
        if (t < boundaries[i] - 1e-9) { next = boundaries[i]; break; }
      }
      if (next <= t) {
        // Night (>= 0.80) skipping to tomorrow's dawn crosses midnight.
        clock.dayNumber += 1;
      }
      clock.timeOfDay = next;
      sync();
      return clock.timeOfDay;
    },
  };

  // Re-derive text + phase; emit only on real changes.
  function sync() {
    clock.clockText = clockTextFor(clock.timeOfDay);
    const p = phaseFor(clock.timeOfDay);
    if (p !== clock.phase) {
      clock.phase = p;
      emit('daynight:phase', clock.phase);
    }
  }

  return clock;
}
