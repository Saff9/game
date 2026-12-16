// ---------------------------------------------------------------------------
// physics/body.js — pure-math capsule rigid body (v4).
//
// Plain script style, no imports/exports: THREE is a bundle global (the build
// classic-izes and concatenates engine/ + core/ before physics/).
//
// API (V4_CONTRACTS.md §1):
//   createRigidBody(opts) -> body
//   opts = { radius, height, mass, position, friction, gravityScale }
//   body = {
//     position, velocity,                 // feet-center Vector3s
//     radius, height, mass, friction, gravityScale,
//     grounded, groundNormal,             // written by character controller
//     addForce(f), addImpulse(i),         // impulse is mass-divided
//     applyGravity(dt, g = 22),           // v.y -= g*gravityScale*dt, cap -55
//     integrate(dt),                      // semi-implicit Euler, clears forces
//     overlapsSphere(c, r): bool,         // capsule-vs-sphere analytic
//     resolveSphere(c, r): Vector3|null,  // push-out vector, null if apart
//     dispose() }
//
// The capsule is analytic only (no THREE scene objects): a segment from
// feet + radius to head - radius swept by `radius` — the standard
// capsule-sphere test is a closest-point-on-segment vs sphere check.
// Only stub-safe THREE.Vector3 methods are used (set/copy/clone/add/sub/
// addScaledVector/multiplyScalar/dot/length/lengthSq/normalize) so the plain
// node self-tests can run against a minimal THREE stub.
// Units are meters/seconds; gravity follows the v4 character feel (22 m/s^2,
// terminal -55 m/s).
// ---------------------------------------------------------------------------

const RIGID_TERMINAL_VELOCITY = -55;   // m/s cap on fall speed
const RIGID_DEFAULT_GRAVITY = 22;      // m/s^2 — v4 game feel (not 9.8)

function createRigidBody(opts) {
  const o = opts || {};
  const radius = o.radius !== undefined ? o.radius : 0.35;
  const height = o.height !== undefined ? o.height : 1.75;
  const mass = o.mass !== undefined ? o.mass : 78;
  const friction = o.friction !== undefined ? o.friction : 10;
  const gravityScale = o.gravityScale !== undefined ? o.gravityScale : 1;

  const body = {
    position: (o.position ? o.position.clone() : new THREE.Vector3()),
    velocity: new THREE.Vector3(),
    radius, height, mass, friction, gravityScale,
    grounded: false,
    groundNormal: new THREE.Vector3(0, 1, 0),
  };

  // force accumulator (cleared by integrate); impulses apply immediately
  const forceAcc = new THREE.Vector3();

  // scratch vectors for the capsule-vs-sphere math (never escape)
  const segA = new THREE.Vector3();
  const segB = new THREE.Vector3();
  const segAB = new THREE.Vector3();
  const segAP = new THREE.Vector3();
  const closest = new THREE.Vector3();
  const push = new THREE.Vector3();
  const dvec = new THREE.Vector3();

  // Closest point on the capsule segment to point p. The body origin is the
  // feet-center, so the segment runs up the spine: feet + radius .. head -
  // radius, swept by `radius` (standard capsule-sphere core test).
  function closestOnSegment(p, out) {
    segA.set(body.position.x, body.position.y + radius, body.position.z);
    segB.set(body.position.x, body.position.y + height - radius, body.position.z);
    segAB.copy(segB).sub(segA);
    segAP.copy(p).sub(segA);
    const lenSq = segAB.lengthSq() || 1e-9;
    const t = Math.max(0, Math.min(1, segAP.dot(segAB) / lenSq));
    return out.copy(segA).addScaledVector(segAB, t);
  }

  // --------------------------------------------------------------- forces
  function addForce(f) {
    if (f) forceAcc.add(f);
    return body;
  }

  // impulse = momentum change: dv = impulse / mass (immediate, not accumulated)
  function addImpulse(i) {
    if (i) body.velocity.addScaledVector(i, 1 / mass);
    return body;
  }

  function applyGravity(dt, g) {
    const grav = (g !== undefined ? g : RIGID_DEFAULT_GRAVITY) * body.gravityScale;
    body.velocity.y -= grav * dt;
    if (body.velocity.y < RIGID_TERMINAL_VELOCITY) body.velocity.y = RIGID_TERMINAL_VELOCITY;
    return body;
  }

  // ----------------------------------------------------------- integrate
  // Semi-implicit Euler: velocity gets the accumulated force first, then
  // position advances with the updated velocity. The force accumulator is
  // cleared here (one-shot per integrate call).
  function integrate(dt) {
    if (dt <= 0) return body;
    if (mass > 0) body.velocity.addScaledVector(forceAcc, dt / mass);
    body.position.addScaledVector(body.velocity, dt);
    forceAcc.set(0, 0, 0);
    return body;
  }

  // --------------------------------------------------- capsule vs sphere
  function overlapsSphere(c, r) {
    if (!c) return false;
    const rr = r !== undefined ? r : 0;
    closestOnSegment(c, closest);
    dvec.copy(closest).sub(c);
    const minDist = rr + radius;
    return dvec.lengthSq() < minDist * minDist - 1e-9;   // touching = apart
  }

  // Push-out vector separating the capsule from sphere (c, r); null when
  // already apart. Points AWAY from the sphere center: add it to
  // body.position to resolve the overlap (this is how the character
  // controller consumes it).
  function resolveSphere(c, r) {
    if (!c) return null;
    const rr = r !== undefined ? r : 0;
    closestOnSegment(c, closest);
    push.copy(closest).sub(c);   // sphere center -> capsule surface
    const d = push.length();
    const minDist = rr + radius;
    if (d >= minDist) return null;
    if (d < 1e-6) {
      // Fully overlapping / concentric: push straight up as a safe default.
      return push.set(0, minDist, 0).clone();
    }
    push.multiplyScalar((minDist - d) / d);   // unit normal * penetration
    return push.clone();
  }

  function dispose() {
    forceAcc.set(0, 0, 0);
    body.velocity.set(0, 0, 0);
  }

  body.addForce = addForce;
  body.addImpulse = addImpulse;
  body.applyGravity = applyGravity;
  body.integrate = integrate;
  body.overlapsSphere = overlapsSphere;
  body.resolveSphere = resolveSphere;
  body.dispose = dispose;
  return body;
}
