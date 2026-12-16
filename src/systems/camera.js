// ---------------------------------------------------------------------------
// systems/camera.js — camera rig: third-person follow, free orbit, first-person.
//
// `createCameraRig(camera, input)` returns
//   { update(dt, target), mode(), cycle(), shake(strength), zoom(by) }
// target = { pos: THREE.Vector3 (player/horse world pos), heading (radians,
// direction of travel/facing), speed (m/s), mounted: bool }.
//
// Modes (C key cycles follow -> orbit -> first -> follow; the rig owns its
// own keydown listener, guarded against key repeat and unfocused documents):
//   follow — third person behind the target. Distance = base (5.2 foot /
//     6.0 mounted) + up to +2 at canter, times a wheel-zoom factor
//     (x0.85..x1.6), final distance clamped to [2.8..14]. Camera yaw follows
//     an exponentially-smoothed copy of `heading` (k = 4.5/s) UNLESS the
//     user drags look: dragging adds a yaw offset that re-centers after
//     1.5s of no dragging. Pitch from look.y accumulation, clamped to
//     [-0.5..1.1] rad.
//   orbit  — free orbit at distance 7, drag rotates (yaw/pitch from look),
//     no auto-follow. Screenshot mode.
//   first  — first-person at eye height (1.62 foot / 2.15 mounted), yaw and
//     pitch fully from look deltas, heading not applied. The game hides the
//     player model externally.
//
// Terrain safety (every mode, applied to the FINAL smoothed position):
//   1. floor clamp: y >= World.groundHeight(x, z) + 0.55
//   2. pull-in: 5 interior samples along cam->target-head; if terrain pokes
//      through any sample, pull the camera toward the target along that line
//      by dichotomy (max 6 iterations) until the line is clear. Skipped in
//      first-person (the eye is on the head; the floor clamp is enough).
//
// shake(strength): trauma system — trauma += strength (clamped 0..1), decays
// 2.2/s, offset = trauma^2 * incommensurate-sine mixture * 0.35 m. Called on
// wolf attack / hard landing.
//
// update() returns nothing. It sets camera.position (via lookAt on the
// camera, i.e. the quaternion) plus camera.fov = 55 + 9*speedN (the +9 only
// when mounted) + updateProjectionMatrix. Look-at aims at
// target.pos + (0, 1.5, 0) + forward lead 2.2 m * speedN (forward = heading).
//
// ALL motion is exponential-decay smoothed (1 - exp(-k*dt)) — no popping.
// Mode switches blend position over ~0.8s (k = 4). THREE and World are
// globals. `input` is the systems/input.js instance: this rig only READS
// input.state.look / input.state.wheel (per-frame deltas, reset by the
// game's input.consume() at frame end) and never calls consume().
// Assumed sign conventions: look.x > 0 = drag right, look.y > 0 = drag down,
// wheel > 0 = scroll up (zoom in).
// ---------------------------------------------------------------------------

function createCameraRig(camera, input) {
  'use strict';

  // ---- tuning ---------------------------------------------------------------
  const YAW_K = 4.5;            // follow: heading-follow smoothing rate (1/s)
  const DRAG_YAW_K = 0.35;      // follow: heading still eases while dragging
  const FOLLOW_POS_K = 7.0;     // follow: position smoothing (tight ride feel)
  const ORBIT_POS_K = 5.5;      // orbit: slow, cinematic
  const FIRST_POS_K = 22.0;     // first: near-instant head tracking
  const LOOK_K = 10.0;          // look-at target smoothing
  const FOV_K = 6.0;            // fov smoothing
  const MODE_BLEND_K = 4.0;     // mode switch: 1-e^(-4*0.8) = 96% in ~0.8s
  const MODE_BLEND_T = 0.8;     // seconds a mode switch stays "blending"
  const RECENTER_DELAY = 1.5;   // s without dragging before yaw offset decays
  const RECENTER_K = 2.2;       // yaw offset re-centering rate
  const TRAUMA_DECAY = 2.2;     // shake trauma decay (1/s)
  const SHAKE_AMP = 0.35;       // m of offset at full trauma
  const MIN_DIST = 2.8;         // final follow distance clamp (m)
  const MAX_DIST = 14.0;
  const MIN_ZOOM = 0.85;        // wheel zoom factor clamp
  const MAX_ZOOM = 1.6;
  const MIN_PITCH = -0.5;       // rad (follow/orbit camera elevation)
  const MAX_PITCH = 1.1;        // rad
  const FIRST_MIN_PITCH = -1.2; // rad — first-person view pitch needs the
  const FIRST_MAX_PITCH = 1.2;  // usual mouse-look range (spec gives none)
  const CANTER = 6.4;           // m/s — speed normalizer (v3 gait table)
  const EYE_FOOT = 1.62;        // first-person eye heights
  const EYE_MOUNT = 2.15;
  const LOOK_AT_H = 1.5;        // aim at target.pos.y + this
  const LEAD = 2.2;             // forward look-lead at full speed (m)
  const GROUND_CLEAR = 0.55;    // camera min height above ground at its XZ
  const LINE_CLEAR = 0.4;       // clearance for occlusion line samples
  const LINE_SAMPLES = 5;       // samples along cam->target for occlusion
  const LINE_ITERS = 6;         // dichotomy iterations for pull-in
  const SENS_3P = 0.004;        // rad per look px, follow/orbit
  const SENS_1P = 0.0025;       // rad per look px, first-person

  // ---- state -----------------------------------------------------------------
  const MODES = ['follow', 'orbit', 'first'];
  let mode = 'follow';
  let yaw = 0;                  // follow: smoothed copy of heading
  let orbitYaw = 0;             // follow: user yaw offset | orbit/first: view yaw
  let pitch = 0;                 // follow: camera elevation (rad), 0 = spec height
  let orbitPitch = 0.32;        // orbit: camera elevation | first: view pitch
  let zoomMul = 1.0;            // wheel zoom factor, clamped [0.85..1.6]
  let lastHeading = 0;          // most recent target.heading
  let trauma = 0;               // shake energy 0..1
  const shakeSeed = Math.random() * 100;
  let switchT = -1e9;           // clock time of the last mode switch
  let clockT = 0;               // rig-local clock (s)
  let lastDragT = -1e9;         // clock time of the last active look drag
  let dragging = false;         // look drag active this frame
  let primed = false;           // first update snaps instead of lerping from 0

  // smoothed outputs
  const posSmooth = new THREE.Vector3().copy(camera.position);
  const lookSmooth = new THREE.Vector3();
  let fovSmooth = camera.fov || 55;

  // scratch vectors (no per-frame allocation)
  const vWant = new THREE.Vector3();
  const vAim = new THREE.Vector3();
  const vShake = new THREE.Vector3();
  const vMid = new THREE.Vector3();
  const vPull = new THREE.Vector3();

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
  const shortAngle = (a) => {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  };

  function groundAt(x, z) {
    return (typeof World !== 'undefined' && World &&
            typeof World.groundHeight === 'function')
      ? World.groundHeight(x, z) : 0;
  }

  // ---- public: zoom ----------------------------------------------------------
  // `by` = signed wheel notches; each notch multiplies the zoom factor by
  // 0.85 (positive = zoom in). Factor stays within [0.85..1.6]; the final
  // follow distance is additionally clamped to [2.8..14] in poseFor().
  function zoom(by) {
    if (!by) return zoomMul;
    zoomMul = clamp(zoomMul * Math.pow(0.85, by), MIN_ZOOM, MAX_ZOOM);
    return zoomMul;
  }

  // ---- public: mode cycling ----------------------------------------------------
  function cycle() {
    setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
    return mode;
  }

  function setMode(next) {
    if (next === mode) return;
    // current total view yaw, so the new mode starts where the eye already is
    const totalYaw = (mode === 'follow') ? shortAngle(yaw + orbitYaw) : orbitYaw;
    const oldPitch = (mode === 'follow') ? pitch : orbitPitch;
    mode = next;
    switchT = clockT;
    if (next === 'follow') {
      // resume following the heading, but keep view continuity through the
      // (re-centering) user yaw offset
      yaw = lastHeading;
      orbitYaw = shortAngle(totalYaw - lastHeading);
      pitch = clamp(oldPitch, MIN_PITCH, MAX_PITCH);
    } else {
      orbitYaw = shortAngle(totalYaw);
      orbitPitch = clamp(oldPitch, MIN_PITCH, MAX_PITCH);
    }
  }

  // C key: own listener, guarded (no repeat, document must have focus).
  function onKeydown(e) {
    if (e.repeat) return;
    if (typeof document !== 'undefined' && document.hasFocus &&
        !document.hasFocus()) return;
    const k = (e.key || '').toLowerCase();
    if (k === 'c') cycle();
  }
  if (typeof addEventListener === 'function') {
    addEventListener('keydown', onKeydown, false);
  }

  // ---- public: shake -----------------------------------------------------------
  function shake(strength) {
    trauma = clamp(trauma + (strength || 0), 0, 1);
  }

  // perlin-ish offset: incommensurate sine mixture per axis, scaled by
  // trauma^2 (quadratic = small hits stay small)
  function shakeVec(out, t) {
    const e = trauma * trauma * SHAKE_AMP;
    if (e <= 1e-6) { out.set(0, 0, 0); return out; }
    const s = shakeSeed;
    out.set(
      (Math.sin(t * 31.7 + s) * 0.6 + Math.sin(t * 47.3 + s * 2.1) * 0.4) * e,
      (Math.sin(t * 39.1 + s + 2.0) * 0.6 + Math.sin(t * 53.9 + s * 1.3) * 0.4) * e,
      (Math.sin(t * 44.9 + s + 4.0) * 0.6 + Math.sin(t * 61.1 + s * 0.7) * 0.4) * e
    );
    return out;
  }

  // ---- terrain safety ------------------------------------------------------------
  // Worst occlusion "sink" (m) of the segment a->b: how far the interpolated
  // line sits below ground+LINE_CLEAR at the interior samples. 0 = clear.
  function lineBlocked(ax, ay, az, bx, by, bz) {
    let worst = 0;
    for (let i = 1; i <= LINE_SAMPLES; i++) {
      const f = i / (LINE_SAMPLES + 1);
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      const z = az + (bz - az) * f;
      const sink = (groundAt(x, z) + LINE_CLEAR) - y;
      if (sink > worst) worst = sink;
    }
    return worst;
  }

  // Mutates `want` into a terrain-safe position: above the floor at its own
  // XZ, and (unless skipLine) pulled toward the target head until the
  // cam->head line stops intersecting terrain (dichotomy, 6 iterations).
  function terrainSafe(want, target, skipLine) {
    const floor = groundAt(want.x, want.z) + GROUND_CLEAR;
    if (want.y < floor) want.y = floor;
    if (skipLine) return;

    const tx = target.pos.x, ty = target.pos.y + LOOK_AT_H, tz = target.pos.z;
    if (lineBlocked(want.x, want.y, want.z, tx, ty, tz) <= 0) return;

    // bisection on f in [0..1]: f=0 = original (blocked), f=1 = at the head.
    // Invariant: lo blocked, hi clear (the head itself is above ground in
    // practice; if not, we simply converge to the head, which is safe).
    let lo = 0, hi = 1;
    for (let it = 0; it < LINE_ITERS; it++) {
      const f = (lo + hi) * 0.5;
      vMid.set(
        want.x + (tx - want.x) * f,
        want.y + (ty - want.y) * f,
        want.z + (tz - want.z) * f
      );
      const mFloor = groundAt(vMid.x, vMid.z) + GROUND_CLEAR;
      if (vMid.y < mFloor) vMid.y = mFloor;
      if (lineBlocked(vMid.x, vMid.y, vMid.z, tx, ty, tz) <= 0) hi = f;
      else lo = f;
    }
    // apply the most-pulled-out clear candidate found (hi)
    const f = hi;
    vPull.set(
      want.x + (tx - want.x) * f,
      want.y + (ty - want.y) * f,
      want.z + (tz - want.z) * f
    );
    const pFloor = groundAt(vPull.x, vPull.z) + GROUND_CLEAR;
    if (vPull.y < pFloor) vPull.y = pFloor;
    want.copy(vPull);
  }

  // ---- per-mode desired pose --------------------------------------------------------
  // Fills vWant (desired camera position) and vAim (look-at point).
  function poseFor(m, target, speedN) {
    const px = target.pos.x, py = target.pos.y, pz = target.pos.z;

    if (m === 'first') {
      const eyeY = py + (target.mounted ? EYE_MOUNT : EYE_FOOT);
      vWant.set(px, eyeY, pz);
      const cp = Math.cos(orbitPitch);
      vAim.set(
        px + Math.sin(orbitYaw) * cp,
        eyeY + Math.sin(orbitPitch),
        pz + Math.cos(orbitYaw) * cp
      );
      return;
    }

    if (m === 'orbit') {
      const d = 7;
      const cp = Math.cos(orbitPitch);
      vWant.set(
        px - Math.sin(orbitYaw) * d * cp,
        py + 1.6 + Math.sin(orbitPitch) * d,
        pz - Math.cos(orbitYaw) * d * cp
      );
      vAim.set(px, py + 1.4, pz);
      return;
    }

    // follow: behind the target along the (smoothed + offset) view yaw
    const base = target.mounted ? 6.0 : 5.2;
    const d = clamp((base + speedN * 2.0) * zoomMul, MIN_DIST, MAX_DIST);
    const height = 2.1 + 0.35 * speedN;
    const cp = Math.cos(pitch);
    const y = shortAngle(yaw + orbitYaw);
    vWant.set(
      px - Math.sin(y) * d * cp,
      py + height + Math.sin(pitch) * d * 0.8,
      pz - Math.cos(y) * d * cp
    );
    // lead the look-at along the direction of travel, not the view yaw
    vAim.set(
      px + Math.sin(lastHeading) * LEAD * speedN,
      py + LOOK_AT_H,
      pz + Math.cos(lastHeading) * LEAD * speedN
    );
  }

  // ---- update -------------------------------------------------------------------------
  function update(dt, target) {
    if (!(dt >= 0)) dt = 0;
    if (!target || !target.pos) return;
    clockT += dt;

    const speed = target.speed || 0;
    const speedN = clamp(speed / CANTER, 0, 1);
    lastHeading = (target.heading || 0);

    if (!primed) {
      // first frame: snap the internal yaw to the heading so the camera
      // does not swing in from wherever the scene placed it
      yaw = lastHeading;
    }

    // ---- input: look drag + wheel ------------------------------------------------
    const look = (input && input.state) ? input.state.look : null;
    const lx = look ? (look.x || 0) : 0;
    const ly = look ? (look.y || 0) : 0;
    dragging = (lx !== 0 || ly !== 0);
    if (dragging) lastDragT = clockT;

    const wheel = (input && input.state && input.state.wheel !== undefined)
      ? input.state.wheel : 0;
    // wheel is a per-frame accumulated delta (from wheel events); read and
    // clear it so a value never re-applies across frames whether or not the
    // game's consume() also clears it (it is not in the input contract).
    if (input && input.state) input.state.wheel = 0;

    if (mode === 'follow') {
      if (wheel) zoom(wheel);                    // wheel zooms follow only
      // drag down (ly>0) = camera rises = look toward the ground
      if (ly !== 0) pitch = clamp(pitch + ly * SENS_3P, MIN_PITCH, MAX_PITCH);
      if (lx !== 0) orbitYaw = shortAngle(orbitYaw - lx * SENS_3P);
      // re-center the yaw offset once the user stops dragging for a while
      if (!dragging && clockT - lastDragT > RECENTER_DELAY && orbitYaw !== 0) {
        orbitYaw = shortAngle(orbitYaw * Math.exp(-RECENTER_K * dt));
        if (Math.abs(orbitYaw) < 0.01) orbitYaw = 0;
      }
    } else if (mode === 'orbit') {
      if (ly !== 0) orbitPitch = clamp(orbitPitch + ly * SENS_3P, MIN_PITCH, MAX_PITCH);
      if (lx !== 0) orbitYaw = shortAngle(orbitYaw - lx * SENS_3P);
    } else { // first: drag down = look down
      if (ly !== 0) orbitPitch = clamp(orbitPitch - ly * SENS_1P, FIRST_MIN_PITCH, FIRST_MAX_PITCH);
      if (lx !== 0) orbitYaw = shortAngle(orbitYaw - lx * SENS_1P);
    }

    // ---- follow yaw: exp-smoothed heading, slowed while the user drags -------
    if (mode === 'follow') {
      const k = dragging ? DRAG_YAW_K : YAW_K;
      yaw = shortAngle(yaw + shortAngle(lastHeading - yaw) * (1 - Math.exp(-k * dt)));
    }

    // ---- desired pose --------------------------------------------------------------
    poseFor(mode, target, speedN);

    // ---- exponential smoothing -------------------------------------------------------
    let posK = FOLLOW_POS_K;
    if (mode === 'orbit') posK = ORBIT_POS_K;
    else if (mode === 'first') posK = FIRST_POS_K;
    if (clockT - switchT < MODE_BLEND_T) posK = Math.min(posK, MODE_BLEND_K);
    if (!primed) {
      // first frame: land exactly on the desired pose (still terrain-safed)
      posSmooth.copy(vWant);
      lookSmooth.copy(vAim);
      primed = true;
    } else {
      posSmooth.lerp(vWant, 1 - Math.exp(-posK * dt));
      lookSmooth.lerp(vAim, 1 - Math.exp(-LOOK_K * dt));
    }

    // ---- terrain safety on the FINAL smoothed position --------------------------------
    terrainSafe(posSmooth, target, mode === 'first');

    // ---- shake: decay then offset -------------------------------------------------------
    trauma = Math.max(0, trauma - TRAUMA_DECAY * dt);
    shakeVec(vShake, clockT);

    // ---- apply ----------------------------------------------------------------------------
    camera.position.copy(posSmooth).add(vShake);
    camera.lookAt(
      lookSmooth.x + vShake.x * 0.25,
      lookSmooth.y + vShake.y * 0.25,
      lookSmooth.z + vShake.z * 0.25
    );

    const wantFov = 55 + (target.mounted ? 9 * speedN : 7 * speedN); // v4: sprint kick on foot too
    fovSmooth = damp(fovSmooth, wantFov, FOV_K, dt);
    camera.fov = fovSmooth;
    camera.updateProjectionMatrix();
  }

  return {
    update: update,
    mode: function () { return mode; },
    cycle: cycle,
    shake: shake,
    zoom: zoom,
  };
}
