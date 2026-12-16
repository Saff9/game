// ---------------------------------------------------------------------------
// physics/character.js — kinematic character controller (v4).
//
// Plain script style, no imports/exports: THREE, World and createRigidBody
// are bundle globals (the build classic-izes and concatenates engine/ +
// core/ before physics/, so createRigidBody from body.js is in scope).
//
// API (V4_CONTRACTS.md §2):
//   createCharacterController(world, opts) -> ctrl
//   world = { groundHeight(x,z), groundNormal(x,z) }   (core/world.js World)
//   opts = { radius, height, walkSpeed, runSpeed, sprintSpeed, jumpSpeed,
//            gravity, airControl, coyoteTime, jumpBuffer, stepHeight,
//            maxSlope (deg), snapDown, accelTime, crouchSpeedMul,
//            crouchHeight, headingRate }
//   ctrl = {
//     body,                       // underlying createRigidBody capsule
//     state: { grounded, jumping, speed, planarSpeed, heading, vy,
//              crouch, slopeSlide, stateName },
//     move(input, dt),            // input = { moveX, moveZ, run, sprint,
//                                 //           jump, jumpEdge, yaw }
//     addCollider(center, radius) -> id, removeCollider(id),
//     colliders,                  // live { id, center, radius } list
//     reset(position) }
//
// Pipeline per move() (V4_CONTRACTS.md §2, one call per frame):
//   input -> target velocity (walk 3.4 / run 6.4 / sprint 8.6, crouch x0.45,
//   rotated by camera yaw, player.js heading convention atan2(vx, vz))
//   -> exponential accel toward target (rate 1/accelTime; air x airControl)
//   -> gravity (v.y -= 22*dt, terminal -55)
//   -> jump (coyote 0.12s OR jumpBuffer 0.12s alive; consume both on takeoff)
//   -> integrate (body.integrate, semi-implicit Euler)
//   -> ground resolve via analytic heightfield (groundHeight + skin 0.08;
//      snap, grounded=true, groundNormal from world, v.y=0)
//   -> landing detect (impact vy < -9 -> 'land' 0.25s)
//   -> slope limit (angle from groundNormal.y > maxSlope 50 deg ->
//      slopeSlide, velocity projected onto slope plane, slides downhill)
//   -> auto-step (blocked horizontally by a sphere collider whose top is
//      below feet + stepHeight 0.42 -> lift feet over it)
//   -> prop collider push-out (capsule-sphere via body.resolveSphere)
//   -> heading ease toward velocity direction (rate ~10/s, GTA orient-to-
//      movement) -> stateName
//
// stateName priority: 'land' (timer) > 'jump' (v.y > 0.5 airborne) > 'fall'
// (airborne) > 'crouch' (crouch flag & slow) > 'sprint'/'run'/'walk' by
// planar speed thresholds (4.5 / 2.2 / 0.35) > 'idle'. Sprint drains are
// player.js's job — the controller stays pure (no survival, no audio).
//
// Only stub-safe THREE.Vector3 methods are used (set/copy/clone/add/sub/
// addScaledVector/multiplyScalar/dot/length/lengthSq/normalize) so the plain
// node self-tests can run against a minimal THREE stub.
// ---------------------------------------------------------------------------

const CHAR_SKIN = 0.08;             // ground snap skin width (m)
const CHAR_TERMINAL_VELOCITY = -55; // m/s fall cap
const CHAR_DEFAULT_GRAVITY = 22;    // m/s^2
const CHAR_CROUCH_SPEED_MUL = 0.45; // contract: crouch speed multiplier
const CHAR_CROUCH_HEIGHT = 1.05;    // contract: crouch capsule height
const CHAR_HEADING_RATE = 10;       // heading ease rate (1/s)
const CHAR_LAND_IMPACT_VY = -9;     // landing detect threshold (m/s)
const CHAR_LAND_TIME = 0.25;        // 'land' state duration (s)
const CHAR_SLIDE_SPEED = 10;        // slope slide speed cap (m/s)
const CHAR_SPEED_EPS = 1e-4;

function createCharacterController(world, opts) {
  const o = opts || {};
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

  // ------------------------------------------------------------ options
  const P = {
    radius: num(o.radius, 0.34),
    height: num(o.height, 1.72),
    walkSpeed: num(o.walkSpeed, 3.4),
    runSpeed: num(o.runSpeed, 6.4),
    sprintSpeed: num(o.sprintSpeed, 8.6),
    jumpSpeed: num(o.jumpSpeed, 8.4),
    gravity: num(o.gravity, CHAR_DEFAULT_GRAVITY),
    airControl: num(o.airControl, 0.35),
    coyoteTime: num(o.coyoteTime, 0.12),
    jumpBuffer: num(o.jumpBuffer, 0.12),
    stepHeight: num(o.stepHeight, 0.42),
    maxSlope: THREE.MathUtils.degToRad(num(o.maxSlope, 50)),   // deg -> rad
    snapDown: num(o.snapDown, 0.5),
    accelTime: Math.max(1e-3, num(o.accelTime, 0.18)),
    crouchSpeedMul: num(o.crouchSpeedMul, CHAR_CROUCH_SPEED_MUL),
    crouchHeight: num(o.crouchHeight, CHAR_CROUCH_HEIGHT),
    headingRate: num(o.headingRate, CHAR_HEADING_RATE),
    slideSpeed: num(o.slideSpeed, CHAR_SLIDE_SPEED),
  };
  const accelRate = 1 / P.accelTime;   // exponential smoothing rate (1/s)

  // -------------------------------------------------------------- body
  const body = createRigidBody({
    radius: P.radius,
    height: P.height,
    mass: num(o.mass, 78),
    position: o.position || null,
  });

  // ------------------------------------------------------------ state
  const state = {
    grounded: false,
    jumping: false,
    speed: 0,
    planarSpeed: 0,
    heading: 0,
    vy: 0,
    crouch: false,
    slopeSlide: false,
    stateName: 'idle',
  };

  let coyote = 0;        // seconds of walk-off-airtime left (jump grace)
  let jumpBuf = 0;       // seconds a buffered press stays alive
  let landTimer = 0;     // 'land' state countdown
  let colliderSeq = 0;   // addCollider id sequence
  const colliders = [];  // live { id, center, radius }

  // scratch vectors (reused every frame; never escape the closure)
  const vTarget = new THREE.Vector3();
  const vFlat = new THREE.Vector3();
  const slopeN = new THREE.Vector3();
  const slideDir = new THREE.Vector3();
  const resolve = new THREE.Vector3();
  const colCenter = new THREE.Vector3();

  const groundHeightAt = (x, z) =>
    (world && typeof world.groundHeight === 'function' ? world.groundHeight(x, z) : 0);
  const groundNormalAt = (x, z, out) => {
    if (world && typeof world.groundNormal === 'function') {
      const n = world.groundNormal(x, z);
      if (n && Number.isFinite(n.x)) return out.copy(n);
    }
    return out.set(0, 1, 0);
  };

  // ------------------------------------------------------------ colliders
  function addCollider(center, radius) {
    const c = (center && typeof center.clone === 'function')
      ? center.clone()
      : new THREE.Vector3(num(center && center.x, 0), num(center && center.y, 0), num(center && center.z, 0));
    const r = Math.max(0, num(radius, 0.5));
    const id = ++colliderSeq;
    colliders.push({ id, center: c, radius: r });
    return id;
  }

  function removeCollider(id) {
    const i = colliders.findIndex((k) => k.id === id);
    if (i >= 0) colliders.splice(i, 1);
    return i >= 0;
  }

  // ------------------------------------------------------------- heading
  // Ease heading toward the velocity direction (shortest arc), GTA-style
  // orient-to-movement. Convention matches player.js: dx = sin(h),
  // dz = cos(h) -> heading = atan2(vx, vz).
  function easeHeading(targetHeading, dt) {
    let d = targetHeading - state.heading;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    const step = d * Math.min(1, P.headingRate * dt);
    state.heading += step;
    while (state.heading > Math.PI) state.heading -= Math.PI * 2;
    while (state.heading < -Math.PI) state.heading += Math.PI * 2;
  }

  // ------------------------------------------------------------- crouch
  // Crouch swaps the capsule height (smooth crouch-in-place handled by
  // caller's animation; the collider is instant, like v3 horse mounts).
  function setCapsuleHeight(h) {
    body.height = h;
  }

  // ---------------------------------------------------------- stateName
  function pickStateName() {
    if (landTimer > 0) return 'land';
    if (!state.grounded) {
      if (state.vy > 0.5) return 'jump';
      return 'fall';
    }
    if (state.crouch && state.planarSpeed < P.walkSpeed * 0.9) return 'crouch';
    if (state.planarSpeed > 4.5) return 'sprint';
    if (state.planarSpeed > 2.2) return 'run';
    if (state.planarSpeed > 0.35) return 'walk';
    return 'idle';
  }

  // ------------------------------------------------------------- resolve
  // ------------------------------------------------- move (full pipeline)
  function move(input, dt) {
    const i = input || {};
    const d = Math.min(dt, 0.05);
    state.crouch = (input && input.crouch !== undefined)
      ? !!input.crouch : state.crouch;   // v4: crouch gate (undefined = keep)   // clamp: never integrate huge frames
    const moveX = num(i.moveX, 0);
    const moveZ = num(i.moveZ, 0);
    const yaw = num(i.yaw, 0);
    const wantRun = !!i.run;
    const wantSprint = !!i.sprint;
    const jumpHeld = !!i.jump;
    const jumpEdge = !!i.jumpEdge;
    const mag = Math.min(1, Math.hypot(moveX, moveZ));

    // timers decay first so an expired coyote/buffer cannot fire this frame
    coyote = Math.max(0, coyote - d);
    jumpBuf = Math.max(0, jumpBuf - d);
    if (landTimer > 0) landTimer = Math.max(0, landTimer - d);
    const slopeSlidePrev = state.slopeSlide;

    // ------------------------------------------------ 1. target velocity
    // Camera-relative, player.js convention (lines 474-479):
    // forward = (sin(yaw), cos(yaw)), right = (cos(yaw), -sin(yaw)) for the
    // moveX strafe axis used there (vx = mz*sin - mx*cos, vz = mz*cos + mx*sin).
    let base = P.walkSpeed;
    if (wantSprint && mag > 0.01) base = P.sprintSpeed;
    else if (wantRun && mag > 0.01) base = P.runSpeed;
    const targetSpeed = (state.crouch ? base * P.crouchSpeedMul : base) * mag;
    const vx = moveZ * Math.sin(yaw) - moveX * Math.cos(yaw);
    const vz = moveZ * Math.cos(yaw) + moveX * Math.sin(yaw);
    const vm = Math.hypot(vx, vz);
    vTarget.set(0, 0, 0);
    if (vm > CHAR_SPEED_EPS) {
      vTarget.set((vx / vm) * targetSpeed, 0, (vz / vm) * targetSpeed);
    }

    // ---------------------------------------------------- 2. acceleration
    // Exponential smoothing toward target: k = 1 - exp(-rate*dt). In air the
    // rate is scaled by airControl (less steer while falling, GTA feel).
    // While sliding off a too-steep slope the feet have lost grip: input
    // smoothing is suspended so it cannot fight the slide accel below.
    if (!slopeSlidePrev) {
      const rate = state.grounded ? accelRate : accelRate * P.airControl;
      const k = 1 - Math.exp(-rate * d);
      body.velocity.x += (vTarget.x - body.velocity.x) * k;
      body.velocity.z += (vTarget.z - body.velocity.z) * k;
    }

    // --------------------------------------------------------- 3. gravity
    body.applyGravity(d, P.gravity);

    // ------------------------------------------------------------ 4. jump
    // Buffer semantics: jumpEdge refreshes the press memory (jumpBuf). The
    // takeoff gate is positional — grounded or inside the coyote window —
    // so a press landing early in a fall waits for touch-down (buffered)
    // instead of double-jumping mid-air.
    if (jumpEdge) jumpBuf = P.jumpBuffer;
    const canJump = state.grounded || coyote > 0;
    const wantJump = jumpEdge || jumpBuf > 0;
    if (wantJump && canJump) {
      body.velocity.y = P.jumpSpeed;
      state.grounded = false;
      state.jumping = true;
      coyote = 0;      // consume both on takeoff
      jumpBuf = 0;
      landTimer = 0;
    }
    if (!jumpHeld && !state.grounded && body.velocity.y > 0) {
      state.jumping = false;   // released early: no more "jumping" flavor
    }

    // ------------------------------------------------------- 5. integrate
    const impactVy = body.velocity.y;   // vy just before ground snap
    body.integrate(d);

    // -------------------------------------------------- 6. ground resolve
    // Effective floor = analytic terrain height, raised by steppable sphere
    // tops (auto-step): a collider whose top is within stepHeight above the
    // feet acts as floor while horizontally overlapping the capsule, so the
    // player steps up onto it and stands on it while crossing — instead of
    // being pushed out. Tall colliders (top above feet + stepHeight) are
    // left to the push-out pass below.
    const terrainY = groundHeightAt(body.position.x, body.position.z);
    let floorY = terrainY;
    let floorFromCollider = false;
    const moving = Math.hypot(body.velocity.x, body.velocity.z) > 0.1;
    for (let ci = 0; ci < colliders.length; ci++) {
      const col = colliders[ci];
      const dx = body.position.x - col.center.x;
      const dz = body.position.z - col.center.z;
      const horizOverlap = dx * dx + dz * dz <
        (col.radius + body.radius) * (col.radius + body.radius);
      if (!horizOverlap) continue;
      const top = col.center.y + col.radius;
      const onTop = top >= body.position.y - CHAR_SKIN;      // standing on it
      const steppable = top > floorY &&                       // above terrain
        top <= body.position.y + P.stepHeight &&              // low enough
        (onTop || moving);                                    // blocked or crossing
      if (steppable) {
        floorY = top;
        floorFromCollider = true;
      }
    }

    const wasGrounded = state.grounded;
    state.grounded = false;
    state.slopeSlide = false;
    if (body.position.y <= floorY + CHAR_SKIN && body.velocity.y <= 0) {
      body.position.y = floorY;
      body.velocity.y = 0;
      state.grounded = true;
      if (floorFromCollider) body.groundNormal.set(0, 1, 0);
      else groundNormalAt(body.position.x, body.position.z, body.groundNormal);
      // landing detect: hard impact -> 'land' for 0.25s
      if (!wasGrounded && impactVy < CHAR_LAND_IMPACT_VY) {
        landTimer = CHAR_LAND_TIME;
        state.jumping = false;
      }
      if (wasGrounded) state.jumping = false;
    } else if (
      wasGrounded && body.velocity.y <= 0 &&
      body.position.y <= floorY + CHAR_SKIN + P.snapDown &&
      body.position.y > floorY
    ) {
      // walking downhill (or off a stepped collider): snap down within
      // snapDown so slopes and step-downs don't launch the player
      body.position.y = floorY;
      body.velocity.y = 0;
      state.grounded = true;
      if (floorFromCollider) body.groundNormal.set(0, 1, 0);
      else groundNormalAt(body.position.x, body.position.z, body.groundNormal);
      state.jumping = false;
    }
    if (state.grounded) coyote = P.coyoteTime;   // refresh on every grounded frame

    // ----------------------------------------------------- 7. slope limit
    // Steep ground (angle from groundNormal.y > maxSlope): the feet have no
    // grip — project velocity onto the slope plane so the player accelerates
    // downhill (gravity component along the slope), capped at slideSpeed.
    if (state.grounded) {
      const ny = THREE.MathUtils.clamp(body.groundNormal.y, -1, 1);
      const slopeAngle = Math.acos(ny);
      if (slopeAngle > P.maxSlope) {
        state.slopeSlide = true;
        slopeN.copy(body.groundNormal).normalize();
        // gravity projected onto the slope plane = a - (a.n)n, a = (0,-g,0)
        const an = -P.gravity * slopeN.y;
        slideDir.set(-slopeN.x, 0, -slopeN.z);         // downhill fall line
        slideDir.y = -(slopeN.x * slideDir.x + slopeN.z * slideDir.z) / Math.max(slopeN.y, 1e-4);
        const accel = 22 * Math.sin(slopeAngle);       // g * sin(theta)
        const dl = slideDir.length() > 1e-6 ? slideDir.length() : 1;
        body.velocity.x += (slideDir.x / dl) * accel * d;
        body.velocity.y += (slideDir.y / dl) * accel * d;
        body.velocity.z += (slideDir.z / dl) * accel * d;
        // keep the slide ON the plane: remove any normal component
        const vn = body.velocity.dot(slopeN);
        if (vn !== 0) body.velocity.addScaledVector(slopeN, -vn);
        // cap the slide
        vFlat.set(body.velocity.x, 0, body.velocity.z);
        const hs = vFlat.length();
        if (hs > P.slideSpeed) {
          const s = P.slideSpeed / hs;
          body.velocity.x *= s;
          body.velocity.z *= s;
        }
      }
    }

    // ------------------------------------------- 8. colliders + auto-step
    resolveSphereColliders();

    // ------------------------------------------------ 9. crouch + heading
    setCapsuleHeight(state.crouch ? P.crouchHeight : P.height);

    vFlat.set(body.velocity.x, 0, body.velocity.z);
    const planar = vFlat.length();
    if (planar > CHAR_SPEED_EPS && !state.slopeSlide) {
      easeHeading(Math.atan2(vFlat.x, vFlat.z), d);
    } else if (planar > 0.75 && state.slopeSlide) {
      // keep facing roughly downhill motion while sliding
      easeHeading(Math.atan2(vFlat.x, vFlat.z), d);
    }

    // -------------------------------------------------- 10. publish state
    state.speed = body.velocity.length();
    state.planarSpeed = planar;
    state.vy = body.velocity.y;
    state.stateName = pickStateName();
    return state;
  }

  // Sphere colliders: push-out along the capsule-sphere normal. Steppable
  // low colliders never reach here as blockers — the ground resolve treats
  // their tops as floor (auto-step) — but a collider overlapped high on the
  // capsule (or while airborne) is a wall: push out and kill the velocity
  // component entering it.
  function resolveSphereColliders() {
    if (!colliders.length) return;
    const feetY = body.position.y;
    for (let ci = 0; ci < colliders.length; ci++) {
      const col = colliders[ci];
      colCenter.copy(col.center);
      if (!body.overlapsSphere(colCenter, col.radius)) continue;

      // steppable collider (its top is the floor we may be standing on)
      const top = colCenter.y + col.radius;
      const dx = body.position.x - colCenter.x;
      const dz = body.position.z - colCenter.z;
      const horizontallyOverlapping =
        dx * dx + dz * dz < (col.radius + body.radius) * (col.radius + body.radius);
      if (state.grounded && horizontallyOverlapping && top <= feetY + P.stepHeight) {
        continue;   // handled as floor by the ground resolve (auto-step)
      }

      const push = body.resolveSphere(colCenter, col.radius);
      if (!push) continue;

      body.position.add(push);
      // kill the velocity component INTO the collider (push points away
      // from the sphere; velocity moving against push is entering it)
      resolve.set(push.x, 0, push.z);
      if (resolve.lengthSq() > 1e-9) {
        const rn = Math.sqrt(resolve.lengthSq());
        const nx = resolve.x / rn, nz = resolve.z / rn;
        const vn = body.velocity.x * nx + body.velocity.z * nz;   // signed
        if (vn < 0) {   // moving into the collider
          body.velocity.x -= nx * vn;
          body.velocity.z -= nz * vn;
        }
      }
      // vertical head bumps: cancel upward velocity into the sphere
      if (push.y > 1e-4 && body.velocity.y > 0) body.velocity.y = 0;
    }
  }

  // ------------------------------------------------------------- reset
  function reset(position) {
    const p = position || { x: 0, y: 0, z: 0 };
    body.position.set(num(p.x, 0), num(p.y, 0), num(p.z, 0));
    body.velocity.set(0, 0, 0);
    body.groundNormal.set(0, 1, 0);
    body.grounded = false;
    coyote = 0;
    jumpBuf = 0;
    landTimer = 0;
    state.grounded = false;
    state.jumping = false;
    state.speed = 0;
    state.planarSpeed = 0;
    state.vy = 0;
    state.slopeSlide = false;
    state.crouch = false;
    state.stateName = 'idle';
    state.heading = num(o.heading, 0);
  }

  // wire initial state (spawn on the ground if no explicit position)
  const startPos = o.position
    ? { x: o.position.x, y: o.position.y, z: o.position.z }
    : null;
  if (startPos) {
    reset(startPos);
  } else {
    state.heading = num(o.heading, 0);
  }

  return {
    body,
    state,
    move,
    addCollider,
    removeCollider,
    colliders,
    reset,
    opts: P,
  };
}
