// ---------------------------------------------------------------------------
// systems/input.js — unified keyboard / mouse / touch controls.
//
// One place owns every listener; the game polls `state` each frame and calls
// `consume()` at frame end. Edge flags (jumpEdge, actionEdge, ...) are true
// ONLY on the frame the key/button went down — `consume()` clears them.
// Nothing is emitted on the bus; the game reads state directly (contract).
//
// Keys: WASD/arrows move · Shift run (hold) · G gallop (hold) · Space jump ·
// E action/mount (sets BOTH actionEdge and mountEdge — game decides by
// context) · F torch · Tab map (preventDefault). C (camera) is owned by the
// camera rig, NOT this module.
//
// Mouse: drag on canvas (button 0 or 2) = look; wheel accumulates into
// state.wheel for the camera; contextmenu suppressed on canvas.
//
// Touch (matchMedia '(pointer: coarse)'): body gets 'touch' class, virtual
// stick #stick (with setPointerCapture, v2 knob transform) drives move,
// #jumpbtn/#actionbtn/#mountbtn/#torchbtn are hold-buttons, and a
// one-finger drag on the canvas itself is look. All pointer listeners use
// pointer events so mouse and touch share one code path.
//
// No imports — THREE-free, DOM only. `dispose()` removes every listener.
// ---------------------------------------------------------------------------

function createInput() {
  const state = {
    move: { x: 0, z: 0 },      // -1..1; z+ = forward
    look: { x: 0, y: 0 },      // accumulated drag delta since last consume()
    wheel: 0,                  // accumulated wheel delta (camera zoom)
    run: false, gallop: false, jump: false, action: false,
    crouch: false,          // v4: Ctrl/Z — crouch on foot
    throw: false,           // v4: RMB held — stone charge; release throws
    mount: false, torch: false, map: false,
    // edges — true only on the frame the key went down:
    jumpEdge: false, actionEdge: false, mountEdge: false, torchEdge: false, mapEdge: false,
    buildEdge: false, cycleEdge: false,
  };

  // ---------------------------------------------------------------- setup
  const doc = typeof document !== 'undefined' ? document : null;
  const isTouch = !!(typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(pointer: coarse)').matches);
  if (doc && isTouch && doc.body) doc.body.classList.add('touch');

  const canvas = doc ? (doc.getElementById('gl') || doc.querySelector('canvas')) : null;

  const keys = Object.create(null);       // keyboard held map (lowercased)
  const stickVec = { x: 0, z: 0 };        // virtual stick, normalized -1..1

  // ---------------------------------------------------------------- move
  function updateMove() {
    let x = 0, z = 0;
    if (keys['w'] || keys['arrowup']) z += 1;
    if (keys['s'] || keys['arrowdown']) z -= 1;
    if (keys['a'] || keys['arrowleft']) x -= 1;
    if (keys['d'] || keys['arrowright']) x += 1;
    // stick overrides/refines keyboard; both feed the same axes
    x += stickVec.x; z += stickVec.z;
    const m = Math.hypot(x, z);
    if (m > 1) { x /= m; z /= m; }        // clamp magnitude to 1, keep direction
    state.move.x = x; state.move.z = z;
    state.run = !!keys['shift'];
    state.gallop = !!keys['g'];
    state.crouch = !!(keys['control'] || keys['z']);
  }

  // Caller filters e.repeat, so a (k, true) call here is always a fresh
  // press: set the hold flag AND its edge. keyup clears only the hold flag.
  function setKey(k, down) {
    keys[k] = down;
    if (k === ' ') { if (down) state.jumpEdge = true; state.jump = down; }
    else if (k === 'e') {
      if (down) { state.actionEdge = true; state.mountEdge = true; }
      state.action = down; state.mount = down;
    }
    else if (k === 'f') { if (down) state.torchEdge = true; state.torch = down; }
    else if (k === 'tab') { if (down) state.mapEdge = true; state.map = down; }
    else if (k === 'b') { if (down) state.buildEdge = true; }   // v5 build mode
    else if (k === 'q') { if (down) state.cycleEdge = true; }   // v5 piece cycle
  }

  // ---------------------------------------------------------------- DOM
  const bound = [];   // [target, type, fn, opts] — replayed by dispose()
  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    bound.push([target, type, fn, opts]);
  }

  if (typeof window !== 'undefined') {
    // ---- keyboard ------------------------------------------------------
    on(window, 'keydown', (e) => {
      const k = (e.key || '').toLowerCase();
      // never let the game keys bubble page scroll / focus-tab
      if (k === ' ' || k === 'tab' || k === 'arrowup' || k === 'arrowdown' ||
          k === 'arrowleft' || k === 'arrowright' || k === 'control') e.preventDefault();
      if (e.repeat) return;               // edges fire on first down only
      setKey(k, true, e);
      updateMove();
    });
    on(window, 'keyup', (e) => {
      const k = (e.key || '').toLowerCase();
      setKey(k, false, e);
      updateMove();
    });
    on(window, 'blur', () => {            // window lost focus: release all
      for (const k of Object.keys(keys)) setKey(k, false);
      updateMove();
    });
  }

  // ---- mouse look: drag on the canvas (button 0 or 2) ------------------
  let dragging = false, lastX = 0, lastY = 0, canvasTouchId = null;
  const LOOK_X = 0.0032, LOOK_Y = 0.0028, LOOK_CLAMP = 0.35;

  function lookDelta(dx, dy) {
    state.look.x += dx * LOOK_X;
    state.look.y += dy * LOOK_Y;
    state.look.x = Math.max(-LOOK_CLAMP, Math.min(LOOK_CLAMP, state.look.x));
    state.look.y = Math.max(-LOOK_CLAMP, Math.min(LOOK_CLAMP, state.look.y));
  }

  if (canvas) {
    on(canvas, 'contextmenu', (e) => e.preventDefault());
    on(canvas, 'pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        // one-finger drag on the canvas (outside stick/buttons) = look
        if (canvasTouchId !== null) return;   // second finger ignored
        canvasTouchId = e.pointerId;
        lastX = e.clientX; lastY = e.clientY;
        try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
        return;
      }
      if (e.button === 0 || e.button === 2) {
        dragging = true; lastX = e.clientX; lastY = e.clientY;
        if (e.button === 2) state.throw = true;   // v4: RMB hold = charge stone
        try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      }
    });
    on(canvas, 'pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId !== canvasTouchId) return;
        lookDelta(e.clientX - lastX, e.clientY - lastY);
        lastX = e.clientX; lastY = e.clientY;
        return;
      }
      if (!dragging) return;
      lookDelta(e.clientX - lastX, e.clientY - lastY);
      lastX = e.clientX; lastY = e.clientY;
    });
    const dragEnd = (e) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId !== canvasTouchId) return;
        canvasTouchId = null;
        return;
      }
      dragging = false;
      if (e.button === 2) state.throw = false;    // v4: RMB release = throw
    };
    on(canvas, 'pointerup', dragEnd);
    on(canvas, 'pointercancel', dragEnd);
  }

  // ---- wheel: zoom accumulates; camera reads state.wheel ----------------
  if (typeof window !== 'undefined') {
    on(window, 'wheel', (e) => {
      state.wheel += e.deltaY;
      if (canvas && e.target === canvas) e.preventDefault();
    }, { passive: false });
  }

  // ---- virtual stick (v2 wiring: capture + knob transform) -------------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let stick = null, knob = null, stickId = null;
  if (doc && isTouch) {
    stick = doc.getElementById('stick');
    knob = doc.getElementById('knob');
    if (stick) {
      const stickEnd = (e) => {
        if (e.pointerId !== stickId) return;
        stickId = null;
        stickVec.x = 0; stickVec.z = 0;
        if (knob) knob.style.transform = 'translate(-50%,-50%)';
        updateMove();
      };
      const stickMove = (e) => {
        if (e.pointerId !== stickId) return;
        const r = stick.getBoundingClientRect();
        if (!r.width) return;
        const dx = clamp((e.clientX - r.left - r.width / 2) / (r.width / 2), -1, 1);
        const dy = clamp((e.clientY - r.top - r.height / 2) / (r.height / 2), -1, 1);
        // stick screen +y (down) = world -z (back), like v2's touch.at = -dy
        stickVec.x = dx; stickVec.z = -dy;
        if (knob) knob.style.transform =
          `translate(calc(-50% + ${dx * 34}px), calc(-50% + ${dy * 34}px))`;
        updateMove();
      };
      on(stick, 'pointerdown', (e) => {
        stickId = e.pointerId;
        try { stick.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
        stickMove(e);
      });
      on(stick, 'pointermove', stickMove);
      on(stick, 'pointerup', stickEnd);
      on(stick, 'pointercancel', stickEnd);
    }

    // ---- touch buttons: hold = flag, press = edge ----------------------
    const BUTTONS = [
      ['jumpbtn', 'jump'], ['actionbtn', 'action'], ['mountbtn', 'mount'],
      ['torchbtn', 'torch'],
    ];
    for (const [id, prop] of BUTTONS) {
      const el = doc.getElementById(id);
      if (!el) continue;
      const press = (e) => {
        e.preventDefault();
        if (prop === 'action' || prop === 'mount') {
          if (!state.action) { state.actionEdge = true; state.mountEdge = true; }
          state.action = true; state.mount = true;
        } else {
          if (!state[prop]) state[prop + 'Edge'] = true;
          state[prop] = true;
        }
        try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      };
      const release = () => { state[prop] = false; };
      on(el, 'pointerdown', press);
      on(el, 'pointerup', release);
      on(el, 'pointercancel', release);
    }
  }

  updateMove();

  // ---------------------------------------------------------------- api
  return {
    state,
    isTouch,
    consume() {
      state.look.x = 0; state.look.y = 0;
      state.wheel = 0;
      state.jumpEdge = false; state.actionEdge = false; state.mountEdge = false;
      state.torchEdge = false; state.mapEdge = false; state.buildEdge = false; state.cycleEdge = false;
    },
    dispose() {
      for (const [target, type, fn, opts] of bound) {
        try { target.removeEventListener(type, fn, opts); } catch { /* gone */ }
      }
      bound.length = 0;
      if (doc && isTouch && doc.body) doc.body.classList.remove('touch');
      if (knob) knob.style.transform = 'translate(-50%,-50%)';
      stickVec.x = 0; stickVec.z = 0;
      for (const k of Object.keys(keys)) keys[k] = false;
      updateMove();
      state.jump = state.action = state.mount = state.torch = state.map = false;
    },
  };
}
