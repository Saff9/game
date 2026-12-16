// ---------------------------------------------------------------------------
// physics/test_body.js — plain node self-test for body.js (v4).
//
// No deps: THREE is stubbed inline (Vector3 + MathUtils only — exactly the
// surface body.js touches). The loader strips nothing (body.js has no
// export statements); vm.runInContext gives it a fresh classic-script scope.
//
// Run: node test_body.js   — prints one PASS line per test, exits 0 on
// success ("test_body: ALL PASS"), non-zero on the first failure.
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

function load(rel) {
  const src = fs.readFileSync(path.join(__dirname, rel), 'utf8')
    .replace(/^export\s+/gm, '');
  const ctx = { THREE: makeTHREE(), console };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}

// ------------------------------------------------------------------ tests
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS ' + name);
}

const { THREE } = { THREE: makeTHREE() };
const ctx = load('./body.js');
const createRigidBody = ctx.createRigidBody;

// 1. gravity integration: v.y after 0.5 s of 22 m/s^2 = -11 m/s
test('gravity: vy after 0.5s at 22 m/s^2 is -11', () => {
  const b = createRigidBody({});
  for (let i = 0; i < 50; i++) b.applyGravity(0.01, 22);
  assert(Math.abs(b.velocity.y - (-11)) < 1e-9, 'vy=' + b.velocity.y);
});

// 2. terminal velocity cap -55 m/s
test('terminal: vy caps at -55 after long fall', () => {
  const b = createRigidBody({});
  for (let i = 0; i < 600; i++) b.applyGravity(0.05, 22);   // 30 s
  assert.strictEqual(b.velocity.y, -55);
});

// 3. gravityScale multiplies g
test('gravityScale: 0.5 halves the pull', () => {
  const b = createRigidBody({ gravityScale: 0.5 });
  b.applyGravity(0.5, 22);
  assert(Math.abs(b.velocity.y - (-5.5)) < 1e-9, 'vy=' + b.velocity.y);
});

// 4. semi-implicit Euler integrate: p += v*dt with updated velocity
test('integrate: semi-implicit Euler position (force -> velocity -> position)', () => {
  const b = createRigidBody({ mass: 2, position: new THREE.Vector3(0, 0, 0) });
  b.addForce(new THREE.Vector3(0, 4, 0));   // a = F/m = 2 m/s^2
  b.integrate(0.5);
  // dv = 2*0.5 = 1; p += NEW v*dt (semi-implicit): 1*0.5 = 0.5
  // (explicit Euler would leave p at 0 — v_old was 0)
  assert(Math.abs(b.velocity.y - 1) < 1e-9, 'vy=' + b.velocity.y);
  assert(Math.abs(b.position.y - 0.5) < 1e-9, 'py=' + b.position.y);
});

// 5. force accumulator cleared by integrate
test('integrate: clears the force accumulator', () => {
  const b = createRigidBody({ mass: 1 });
  b.addForce(new THREE.Vector3(10, 0, 0));
  b.integrate(1);
  b.integrate(1);
  // only the first integrate sees the force
  assert(Math.abs(b.velocity.x - 10) < 1e-9, 'vx=' + b.velocity.x);
  assert(Math.abs(b.position.x - 20) < 1e-9, 'px=' + b.position.x);
});

// 6. impulse divides by mass
test('impulse: dv = impulse / mass', () => {
  const b = createRigidBody({ mass: 78 });
  b.addImpulse(new THREE.Vector3(78, 156, 0));
  assert(Math.abs(b.velocity.x - 1) < 1e-9, 'vx=' + b.velocity.x);
  assert(Math.abs(b.velocity.y - 2) < 1e-9, 'vy=' + b.velocity.y);
  // different mass -> different dv from the same impulse
  const b2 = createRigidBody({ mass: 39 });
  b2.addImpulse(new THREE.Vector3(78, 0, 0));
  assert(Math.abs(b2.velocity.x - 2) < 1e-9, 'vx2=' + b2.velocity.x);
});

// 7. capsule-sphere overlap: true case (sphere overlapping the mid capsule)
test('overlapsSphere: true when sphere intersects capsule', () => {
  const b = createRigidBody({ radius: 0.35, height: 1.75, position: new THREE.Vector3(0, 0, 0) });
  // mid-height of the capsule: sphere centered 0.6 m to the side at y 0.875
  assert.strictEqual(b.overlapsSphere(new THREE.Vector3(0.6, 0.875, 0), 0.4), true);
  // feet sphere region
  assert.strictEqual(b.overlapsSphere(new THREE.Vector3(0, 0.35, 0.3), 0.2), true);
});

// 8. capsule-sphere overlap: false cases (clear / just out of reach)
test('overlapsSphere: false when sphere is clear of the capsule', () => {
  const b = createRigidBody({ radius: 0.35, height: 1.75, position: new THREE.Vector3(0, 0, 0) });
  // 1 m to the side: 0.35 + 0.4 = 0.75 < 1.0 apart
  assert.strictEqual(b.overlapsSphere(new THREE.Vector3(1.0, 0.875, 0), 0.4), false);
  // below the feet: sphere center under the capsule base
  assert.strictEqual(b.overlapsSphere(new THREE.Vector3(0, -0.5, 0), 0.1), false);
});

// 9. resolveSphere pushes out along the normal
test('resolveSphere: pushes out along the capsule-sphere normal', () => {
  const b = createRigidBody({ radius: 0.35, height: 1.75, position: new THREE.Vector3(0, 0, 0) });
  // sphere 0.5 m to +x at capsule mid-height: overlap 0.35 + 0.4 - 0.5 = 0.25
  // the capsule must move AWAY from the sphere: -x by exactly the overlap
  const push = b.resolveSphere(new THREE.Vector3(0.5, 0.875, 0), 0.4);
  assert(push, 'expected a push-out vector');
  assert(Math.abs(push.x - (-0.25)) < 1e-9, 'push.x=' + push.x);
  assert(Math.abs(push.y) < 1e-9 && Math.abs(push.z) < 1e-9, 'should be purely -x');
  // after applying, the capsule no longer overlaps
  b.position.add(push);
  assert.strictEqual(b.overlapsSphere(new THREE.Vector3(0.5, 0.875, 0), 0.4), false);
});

// 10. resolveSphere returns null when apart
test('resolveSphere: null when already separated', () => {
  const b = createRigidBody({ radius: 0.35, height: 1.75, position: new THREE.Vector3(0, 0, 0) });
  assert.strictEqual(b.resolveSphere(new THREE.Vector3(3, 3, 3), 0.4), null);
});

// 11. push-out from a sphere below the feet is vertical (+y)
test('resolveSphere: sphere under feet pushes the capsule up', () => {
  const b = createRigidBody({ radius: 0.35, height: 1.75, position: new THREE.Vector3(0, 0, 0) });
  // sphere centered at the feet point: closest segment point is feet+radius,
  // penetration along +y
  const push = b.resolveSphere(new THREE.Vector3(0, 0.3, 0), 0.2);
  assert(push, 'expected a push-out vector');
  assert(push.y > 0.2, 'push.y=' + push.y);
});

console.log('test_body: ALL PASS (' + passed + ' tests)');
