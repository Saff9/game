// ---------------------------------------------------------------------------
// core/bus.js — tiny event emitter (v3).
//
// Plain script style, no imports/exports: the build concatenates files in
// order, so every top-level declaration here is a bundle-global (bus.js
// loads before assets.js and everything else that uses it).
//
// Usage:
//   const bus = createBus();
//   const off = bus.on('apple:collected', (payload) => { ... });
//   bus.emit('apple:collected', { count: 1 });
//   off();                          // unsubscribe
// ---------------------------------------------------------------------------

// Every event name emitted anywhere in the game (see CONTRACTS.md).
// Documentation; also exposed as bus.events for HUD / debug tooling.
const BUS_EVENTS = [
  'run:start',            // a run begins (title "Begin" pressed)
  'run:finish',           // run ended
  'apple:collected',      // apple picked up
  'player:damaged',       // red vignette pulse
  'player:died',          // emitted once; game shows death screen
  'player:healed',
  'wolf:attack',          // wolf lunge landed
  'wolf:scare',           // v4: stone landed near wolves { position }
  'projectile:land',      // v4: stone hit the ground { position, kind }
  'mount',                // player mounted the horse
  'dismount',
  'feed:animal',
  'interact',             // generic interact action performed
  'daynight:phase',       // payload: 'dawn' | 'day' | 'dusk' | 'night'
  'toast',                // payload: message string for the HUD
];

function createBus() {
  const handlers = new Map();               // event -> [fn, ...]
  const listFor = (event) => {
    let arr = handlers.get(event);
    if (!arr) { arr = []; handlers.set(event, arr); }
    return arr;
  };
  function on(event, fn) {
    listFor(event).push(fn);
    return function unsubscribe() { off(event, fn); };
  }
  function off(event, fn) {
    const arr = handlers.get(event);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i !== -1) arr.splice(i, 1);
  }
  function once(event, fn) {
    const wrap = (payload) => { off(event, wrap); fn(payload); };
    return on(event, wrap);
  }
  function emit(event, payload) {
    const arr = handlers.get(event);
    if (!arr || arr.length === 0) return;
    for (const fn of arr.slice()) {          // slice(): safe if a handler unsubscribes mid-emit
      try { fn(payload); }
      catch (err) { console.warn('[bus] handler for "' + event + '" threw:', err); }
    }
  }
  return { on, off, once, emit, events: BUS_EVENTS.slice() };
}
