// ---------------------------------------------------------------------------
// physics/test_character.js — plain node self-test for character.js (v4).
//
// No deps: THREE is stubbed inline (Vector3 + MathUtils). Loads body.js and
// character.js as classic scripts into one vm context (character.js expects
// createRigidBody as a bundle global, which is exactly what the build does).
//
// Fake world: groundHeight = 2 + 0.1*sin(x*0.5) with an analytic
// groundNormal derived from the same height function (finite-difference,
// matching core/world.js's approach).
//
// Run: node test_character.js   — prints one PASS line per test, exits 0 on
// success ("test_character: ALL PASS"), non-zero on the first failure.
// ---------------------------------------------------------------------------

const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');

function makeTHREE() {
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
    sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
    multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
    dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
    length() { return Math.hypot(this.x, this.y, this.z); }
    lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
    normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  }
  return {
    Vector3,
    MathUtils: {
      clamp: (x, a, b) => Math.max(a, Math.min(b, x)),
      lerp: (a, b, t) => a + (b - a) * t,
      degToRad: (d) => d * Math.PI / 180,
    },
  };
}

function loadFile(ctx, rel) {
  const src = fs.readFileSync(path.join(__dirname, rel), 'utf8')
    .replace(/^export\s+/gm, '');
  vm.runInContext(src, ctx);
}

const THREE = makeTHREE();
const ctx = { THREE, console };
vm.createContext(ctx);
loadFile(ctx, './body.js');
loadFile(ctx, './character.js');
const createCharacterController = ctx.createCharacterController;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ------------------------------------------------------------ fake world
// Analytic heightfield: 2 + 0.1*sin(x*0.5); normal derived from the height
// function by central differences exactly like core/world.js groundNormal.
function makeWorld(steep) {
  if (steep) {
    // 60-degree slope via unit normal (cos30, sin30 -> 60 deg from up):
    // angle = acos(n.y); n.y = 0.5 -> 60 deg > maxSlope 50 deg. Downhill is -x.
    return {
      groundHeight: (x, z) => 2,
      groundNormal: (x, z) => V3(Math.sin(Math.PI / 3), 0.5, 0),
    };
  }
  const h = (x, z) => 2 + 0.1 * Math.sin(x * 0.5);
  return {
    groundHeight: h,
    groundNormal: (x, z) => {
      const e = 0.9;
      const hx = h(x + e, z) - h(x - e, z);
      const hz = h(x, z + e) - h(x, z - e);
      return V3(-hx, 2 * e, -hz).normalize();
    },
  };
}

// ------------------------------------------------------------------ tests
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS ' + name);
}
const DT = 1 / 60;
const IDLE_INPUT = { moveX: 0, moveZ: 0, run: false, sprint: false, jump: false, jumpEdge: false, yaw: 0 };
const input = (over) => Object.assign({}, IDLE_INPUT, over || {});

// 1. falls from spawn and lands grounded on the heightfield
test('fall + land: spawned above ground -> grounded, vy 0, on terrain', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, 6, 0));
  let landed = false;
  for (let i = 0; i < 240; i++) {          // 4 s
    ctrl.move(input(), DT);
    if (ctrl.state.grounded) { landed = true; break; }
  }
  assert(landed, 'never landed');
  assert.strictEqual(ctrl.state.grounded, true);
  assert.strictEqual(ctrl.body.velocity.y, 0);
  const gy = w.groundHeight(ctrl.body.position.x, ctrl.body.position.z);
  assert(Math.abs(ctrl.body.position.y - gy) < 1e-6, 'y=' + ctrl.body.position.y + ' gy=' + gy);
  // a 4 m drop hits at ~13 m/s: that is a hard landing (test 15 covers it);
  // here just confirm the state is one of the grounded names
  assert(['land', 'idle'].includes(ctrl.state.stateName), 'state=' + ctrl.state.stateName);
});

// 2. jump: leaves ground (vy > 0, airborne) then lands again
test('jump: vy > 0.5 while rising, airborne, then lands grounded', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  ctrl.move(input(), DT);                  // settle one grounded frame
  assert(ctrl.state.grounded, 'should start grounded');
  ctrl.move(input({ jump: true, jumpEdge: true }), DT);
  assert.strictEqual(ctrl.state.grounded, false, 'should be airborne on takeoff');
  assert(ctrl.state.vy > 0.5, 'vy=' + ctrl.state.vy);
  assert.strictEqual(ctrl.state.stateName, 'jump');
  let relanded = false;
  for (let i = 0; i < 240; i++) {
    ctrl.move(input({ jump: false }), DT);
    if (ctrl.state.grounded) { relanded = true; break; }
  }
  assert(relanded, 'never re-landed');
});

// 3. coyote time: walk off a cliff, jump within 0.1 s still works
test('coyote: jump 0.1 s after walking off an edge still takes off', () => {
  // cliff world: ground at y=2 for x < 0, drops to y=-30 for x >= 0
  const h = (x, z) => (x < 0 ? 2 + 0.1 * Math.sin(x * 0.5) : -30);
  const w = {
    groundHeight: h,
    groundNormal: (x, z) => V3(0, 1, 0),
  };
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(-1, h(-1, 0), 0));
  ctrl.move(input(), DT);
  assert(ctrl.state.grounded, 'should start grounded');
  // walk toward +x (off the cliff edge at x=0): yaw pi/2 -> forward +x
  let airborneAt = -1;
  for (let i = 0; i < 90; i++) {
    ctrl.move(input({ moveZ: 1, yaw: Math.PI / 2 }), DT);
    if (!ctrl.state.grounded) { airborneAt = i; break; }
  }
  assert(airborneAt >= 0, 'never walked off the edge (x=' + ctrl.body.position.x.toFixed(2) + ')');
  // ~0.083 s airborne (4 frames + this one) — inside the 0.12 s coyote
  // window and inside the contract's "jump within 0.1 s works" guarantee
  for (let i = 0; i < 4; i++) ctrl.move(input(), DT);
  assert.strictEqual(ctrl.state.grounded, false);
  ctrl.move(input({ jump: true, jumpEdge: true }), DT);
  assert.strictEqual(ctrl.state.grounded, false, 'airborne after jump');
  assert(ctrl.state.vy > 0.5, 'coyote jump failed, vy=' + ctrl.state.vy);
  assert.strictEqual(ctrl.state.stateName, 'jump');
});

// 4. coyote expiry: jumping too late (0.2 s after leaving ground) fails
test('coyote expiry: jump 0.2 s after leaving ground does NOT take off', () => {
  const h = (x, z) => (x < 0 ? 2 + 0.1 * Math.sin(x * 0.5) : -30);
  const w = { groundHeight: h, groundNormal: (x, z) => V3(0, 1, 0) };
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(-1, h(-1, 0), 0));
  ctrl.move(input(), DT);
  for (let i = 0; i < 90; i++) {
    ctrl.move(input({ moveZ: 1, yaw: Math.PI / 2 }), DT);
    if (!ctrl.state.grounded) break;
  }
  for (let i = 0; i < 12; i++) ctrl.move(input(), DT);   // 0.2 s airborne
  assert.strictEqual(ctrl.state.grounded, false);
  ctrl.move(input({ jump: true, jumpEdge: true }), DT);
  assert(ctrl.state.vy < 0, 'jump fired outside coyote window, vy=' + ctrl.state.vy);
});

// 5. jump buffer: press jump shortly before landing -> takeoff on touch-down
test('jump buffer: pressed 5 frames before landing fires on touch-down', () => {
  const w = makeWorld(false);
  const DT = 1 / 60;
  // pass 1: measure the jump arc length in frames
  const probe = createCharacterController(w, {});
  probe.reset(V3(0, w.groundHeight(0, 0), 0));
  probe.move(input(), DT);
  probe.move(input({ jump: true, jumpEdge: true }), DT);
  let landFrame = -1;
  for (let i = 0; i < 240; i++) {
    probe.move(input(), DT);
    if (probe.state.grounded) { landFrame = i; break; }
  }
  assert(landFrame > 10, 'arc too short to test, landFrame=' + landFrame);

  // pass 2: same arc, but press jump 5 frames (0.083 s) before touch-down
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  ctrl.move(input(), DT);
  ctrl.move(input({ jump: true, jumpEdge: true }), DT);
  let sawJumpAfterLand = false;
  for (let i = 0; i < 240; i++) {
    const pressNow = i === landFrame - 5;   // buffered press mid-air
    ctrl.move(input({ jump: pressNow, jumpEdge: pressNow }), DT);
    if (i >= landFrame && ctrl.state.stateName === 'jump') sawJumpAfterLand = true;
    if (sawJumpAfterLand) break;
  }
  assert(sawJumpAfterLand, 'buffered jump never fired after touch-down');
  assert(ctrl.state.vy > 0.5, 'buffered takeoff has no upward vy, vy=' + ctrl.state.vy);
});

// 6. slope slide: steep normal (> maxSlope 50°) -> slopeSlide, slides downhill
test('slope slide: steep ground sets slopeSlide and slides downhill', () => {
  const w = makeWorld(true);   // flat height but 60° tilted normal
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, 2, 0));
  ctrl.move(input(), DT);
  assert(ctrl.state.grounded, 'should be grounded');
  assert.strictEqual(ctrl.state.slopeSlide, true);
  // normal (0.5, 0.5, 0): downhill is -x; velocity must gain -x over time
  const x0 = ctrl.body.position.x;
  for (let i = 0; i < 30; i++) ctrl.move(input(), DT);   // 0.5 s
  assert(ctrl.body.position.x < x0 - 0.05, 'did not slide downhill, dx=' + (ctrl.body.position.x - x0));
});

// 7. no slide on walkable slopes: gentle terrain keeps slopeSlide false
test('walkable slope: gentle terrain never sets slopeSlide', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  for (let i = 0; i < 120; i++) ctrl.move(input(), DT);
  assert(ctrl.state.grounded);
  assert.strictEqual(ctrl.state.slopeSlide, false);
});

// 8. push-out from a sphere collider
test('collider push-out: sphere overlap pushes the capsule away', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  const gy = w.groundHeight(0, 0);
  ctrl.reset(V3(0, gy, 0));
  ctrl.move(input(), DT);
  assert(ctrl.state.grounded);
  // sphere buried 0.3 m into the capsule side at chest height, radius 0.6
  const id = ctrl.addCollider(V3(0.34 + 0.6 - 0.3, gy + 1.0, 0), 0.6);
  assert(ctrl.colliders.length === 1);
  ctrl.move(input(), DT);
  // capsule feet-center should have been pushed to -x (away from sphere)
  const px = ctrl.body.position.x;
  assert(px < -0.25, 'push-out failed, px=' + px);
  // no longer overlapping
  assert.strictEqual(ctrl.body.overlapsSphere(V3(0.64, gy + 1.0, 0), 0.6), false);
  ctrl.removeCollider(id);
  assert.strictEqual(ctrl.colliders.length, 0);
});

// 9. auto-step: low collider gets stepped over, not pushed out
test('auto-step: collider top below feet + stepHeight is lifted over', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  const gy = w.groundHeight(0, 0);
  ctrl.reset(V3(0, gy, 0));
  ctrl.move(input(), DT);
  assert(ctrl.state.grounded);
  const feetY = ctrl.body.position.y;
  // low rock: top at feet + 0.3 (below stepHeight 0.42), blocking the path
  const top = feetY + 0.3;
  ctrl.addCollider(V3(0.7, top - 0.25, 0), 0.25);
  // walk toward +x (yaw 0: forward = (sin 0, cos 0) = +z; use yaw so +x:
  // heading atan2(1,0) = pi/2 -> yaw pi/2 forward = (1, 0))
  const yaw = Math.PI / 2;
  let stepped = false;
  for (let i = 0; i < 90; i++) {
    ctrl.move(input({ moveZ: 1, yaw }), DT);
    if (ctrl.body.position.x > 0.9) { stepped = true; break; }
  }
  assert(stepped, 'never crossed the low obstacle, x=' + ctrl.body.position.x);
  assert(ctrl.state.grounded, 'should stay grounded through the step');
});

// 10. stateName transitions idle -> walk -> run by input intensity
test('stateName: idle -> walk -> run -> sprint as speed rises', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  ctrl.move(input(), DT);
  assert.strictEqual(ctrl.state.stateName, 'idle');
  // walk (no run flag): target 3.4 -> crosses 0.35 quickly, then 2.2
  let sawWalk = false, sawRun = false, sawSprint = false;
  for (let i = 0; i < 180; i++) {
    ctrl.move(input({ moveZ: 1, run: true, sprint: i > 60 }), DT);
    const n = ctrl.state.stateName;
    if (n === 'walk') sawWalk = true;
    if (n === 'run') sawRun = true;
    if (n === 'sprint') sawSprint = true;
  }
  assert(sawWalk, 'never saw walk');
  assert(sawRun, 'never saw run');
  assert(sawSprint, 'never saw sprint');
  assert(ctrl.state.planarSpeed > 6.4, 'planarSpeed=' + ctrl.state.planarSpeed);
});

// 11. run speed target: held run reaches ~runSpeed planar
test('run target: sustained run input converges to runSpeed (6.4)', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  for (let i = 0; i < 300; i++) ctrl.move(input({ moveZ: 1, run: true }), DT);
  assert(Math.abs(ctrl.state.planarSpeed - 6.4) < 0.3, 'planarSpeed=' + ctrl.state.planarSpeed);
});

// 12. heading eases toward the movement direction (orient-to-movement)
test('heading: eases toward velocity direction, player.js atan2(vx,vz) convention', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  ctrl.move(input(), DT);
  // move toward +x: yaw pi/2 -> v = (1, 0) -> heading should ease to pi/2
  for (let i = 0; i < 60; i++) ctrl.move(input({ moveZ: 1, yaw: Math.PI / 2 }), DT);
  const target = Math.PI / 2;
  const err = Math.abs(ctrl.state.heading - target);
  assert(err < 0.05, 'heading=' + ctrl.state.heading + ' err=' + err);
  // flip direction: eases back (never snaps)
  const h0 = ctrl.state.heading;
  ctrl.move(input({ moveZ: 1, yaw: -Math.PI / 2 }), DT);
  const moved = Math.abs(ctrl.state.heading - h0);
  assert(moved > 0 && moved < 1.0, 'heading snapped instead of easing, moved=' + moved);
});

// 13. crouch: speed multiplier 0.45 applied to walk target
test('crouch: capsule shrinks and planar speed is scaled by 0.45', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0), 0));
  ctrl.state.crouch = true;
  for (let i = 0; i < 300; i++) ctrl.move(input({ moveZ: 1 }), DT);
  assert.strictEqual(ctrl.body.height, 1.05, 'crouch capsule height');
  assert(Math.abs(ctrl.state.planarSpeed - 3.4 * 0.45) < 0.25, 'planarSpeed=' + ctrl.state.planarSpeed);
  assert.strictEqual(ctrl.state.stateName, 'crouch');
});

// 14. air control: acceleration is weaker while airborne
test('air control: airborne accel is scaled by 0.35 vs grounded', () => {
  const w = makeWorld(false);
  const groundCtrl = createCharacterController(w, {});
  groundCtrl.reset(V3(0, w.groundHeight(0, 0), 0));
  groundCtrl.move(input(), DT);
  groundCtrl.move(input({ moveZ: 1 }), DT);   // 1 grounded accel frame
  const g0 = groundCtrl.state.planarSpeed;

  const airCtrl = createCharacterController(w, {});
  airCtrl.reset(V3(0, w.groundHeight(0, 0) + 2, 0));
  airCtrl.move(input(), DT);                  // airborne
  assert.strictEqual(airCtrl.state.grounded, false);
  airCtrl.move(input({ moveZ: 1 }), DT);      // 1 airborne accel frame
  const a0 = airCtrl.state.planarSpeed;
  assert(a0 < g0, 'air accel not weaker: air=' + a0 + ' ground=' + g0);
  assert(a0 > 0, 'air accel produced no movement');
});

// 15. landing detect: hard fall (vy < -9) triggers 'land' for 0.25 s
test('landing: hard impact (vy < -9) shows stateName land for 0.25 s', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(0, w.groundHeight(0, 0) + 4, 0));   // drop: impact ~ -11
  let sawFall = false;
  for (let i = 0; i < 240; i++) {
    ctrl.move(input(), DT);
    if (ctrl.state.stateName === 'fall') sawFall = true;
    if (ctrl.state.stateName === 'land') break;
  }
  assert(sawFall, 'never saw fall state');
  assert.strictEqual(ctrl.state.stateName, 'land', 'never saw land state');
  assert.strictEqual(ctrl.state.grounded, true);
  // 0.25 s later it is idle again
  for (let i = 0; i < 16; i++) ctrl.move(input(), DT);   // 0.267 s
  assert.strictEqual(ctrl.state.stateName, 'idle');
});

// 16. reset(): clears motion and places the body
test('reset: clears velocity/state and teleports', () => {
  const w = makeWorld(false);
  const ctrl = createCharacterController(w, {});
  ctrl.reset(V3(5, 8, -3));
  for (let i = 0; i < 30; i++) ctrl.move(input({ moveZ: 1, run: true }), DT);
  const moving = ctrl.state.planarSpeed > 1;
  ctrl.reset(V3(-7, 1, 2));
  assert(moving, 'was not moving before reset');
  assert.strictEqual(ctrl.body.position.x, -7);
  assert.strictEqual(ctrl.body.position.y, 1);
  assert.strictEqual(ctrl.body.position.z, 2);
  assert.strictEqual(ctrl.body.velocity.lengthSq(), 0);
  assert.strictEqual(ctrl.state.stateName, 'idle');
});

console.log('test_character: ALL PASS (' + passed + ' tests)');
