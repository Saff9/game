# v4 Module Contracts — Physics, Humanoid Rig, Sky v2, Projectiles

These contracts extend CONTRACTS.md for the v4 upgrade (GTA-style character
motion, real physics, daytime-looking sky). Working copy: `/home/z/my-project/re/game3`.
All modules are classic scripts (no imports; THREE + World are globals), each
wrapped in an IIFE by the build, exposing publics on `globalThis`.

## Directory slots (new)

```
physics/          body.js, character.js        — physics layer
entities/         humanoid-rig.js              — articulated character rig
systems/          sky.js (v2 rewrite), projectiles.js
```

## 1. physics/body.js — RigidBody (kinematic + simple dynamics)

Factory: `createRigidBody(opts)` → `body`

```js
opts = { radius: 0.35, height: 1.75, mass: 78,
         position: THREE.Vector3, friction: 10, gravityScale: 1 }
body = {
  position: Vector3,        // feet-center (capsule base center at position.y + radius)
  velocity: Vector3,
  radius, height, mass,
  grounded: false,          // updated by character controller
  groundNormal: Vector3,    // last ground contact normal
  addForce(f), addImpulse(i),              // accumulate (impulse = mass-divided)
  applyGravity(dt, g = 22),                 // v.y -= g * gravityScale * dt (cap -55)
  integrate(dt),                            // p += v*dt (semi-implicit Euler)
  overlapsSphere(c, r): bool,               // capsule-vs-sphere analytic
  resolveSphere(c, r): Vector3|null,        // push-out vec vs sphere collider
  dispose() }
```

Pure math, no THREE scene objects. Units meters/seconds. `overlapsSphere` and
`resolveSphere` treat the capsule as a segment (feet+radius → head-radius)
vs sphere — standard capsule-sphere test.

## 2. physics/character.js — Kinematic character controller

Factory: `createCharacterController(world, opts)` → `ctrl` — `world` param is
our World module (has `groundHeight(x,z)`, `groundNormal(x,z)`).

```js
opts = { radius: 0.34, height: 1.72, walkSpeed: 3.4, runSpeed: 6.4,
         sprintSpeed: 8.6, jumpSpeed: 8.4, gravity: 22, airControl: 0.35,
         coyoteTime: 0.12, jumpBuffer: 0.12, stepHeight: 0.42,
         maxSlope: 50°, snapDown: 0.5, accelTime: 0.18 }

ctrl = {
  state: { grounded, jumping, speed, planarSpeed, heading, vy,
           crouch: false, slopeSlide: false, stateName },   // stateName: 'idle'|'walk'|'run'|'sprint'|'jump'|'fall'|'land'|'crouch'
  move(input, dt)   // input = { moveX, moveZ, run, sprint, jump, jumpEdge, yaw }
                    // full pipeline: input → accel toward target vel (exp
                    // smoothing, air uses airControl) → gravity → jump
                    // (buffer+coyote) → integrate → ground snap via World
                    // heightfield (analytic, no raycast needed!) → slope
                    // limit (>maxSlope → project vel on plane, slide) →
                    // auto-step (if horizontal blocked & stepHeight <
                    // ground rise → lift) → resolve prop colliders →
                    // landing detect (impactVy < -9 → 'land' 0.25s)
  heading smoothing: heading eases toward velocity dir (orient-to-movement)
  colliders: [ {center, radius} spheres ] — register via addCollider(c, r)
  addCollider(center, radius), removeCollider(id)
  reset(position) }
```

Uses World's **analytic heightfield** `groundHeight(x,z)` (already smooth
noise terrain — no raycasting needed; that's our advantage). Crouch: speed
× 0.45, capsule height 1.05. Sprint drains... (survival integration is
player.js's job, controller stays pure).

## 3. entities/humanoid-rig.js — Articulated character rig + animation

Factory: `createHumanoidRig(opts)` → `rig` — a THREE.Group containing a
fully jointed character built from primitives with the character-texture
look (head sphere, torso box, jacket colors from GLB palette). 17 joints:

hips → spine → chest → neck → head; hips → (upperLegL/R → lowerLegL/R →
footL/R); chest → (upperArmL/R → forearmL/R → handL/R).

```js
opts = { palette: { skin, hair, jacket, pants, boots }, scale: 1 }
rig = {
  group: THREE.Group,          // add to scene; origin at feet
  joints: { hips, spine, chest, neck, head, upperLegL, ... },
  setState(name),              // 'idle'|'walk'|'run'|'sprint'|'jump'|'fall'|'land'|'crouch'|'ride'
  update(dt, ctx)              // ctx = { speed, vy, grounded, heading, crouch, phase, lookAt? }
                              // procedural animation: gait cycle (leg/arm
                              // swing from phase += speed * strideFactor *
                              // dt), arm counter-swing, spine bob & lean
                              // into acceleration, head look-At with 0.8
                              // weight, jump/fall poses, crouch pose,
                              // idle breathing (chest scale y ±1.5%,
                              4.2s), walk phase lock to footstep events
  phase, state                 // exposed for audio footstep sync
  setRiding(riding)            // toggles saddle pose (legs bent, arms forward)
  setTorchArm(t)               // 0..1 raise-arm pose blend
  dispose() }
```

**Key requirement — motion quality**: walk/run leg swing with knee bend
(lowerLeg lags upperLeg), arm counter-swing with elbow bend, torso lean
proportional to acceleration + speed, vertical bob synced to gait (2 beats
per cycle), head stabilized (counter-rotate 30% of torso pitch). Sprint =
longer stride + faster cycle + forward lean 12°. Jump pose: legs tucked,
arms up; fall: arms flail slightly; land: knees bend on impact (0.25s).
**Phase lock**: `rig.phase` passes through 0/π every step → emit
`'footstep'` callback via opts.onFootstep(state) for audio + dust VFX.

## 4. systems/sky.js v2 — Pano-based sky with TRUE daytime look

**Problem**: v3 sky looks dark because the pano texture is uploaded without
`colorSpace = SRGBColorSpace`, so the sRGB photo is decoded as linear →
dark. Also renderer output was sRGB. Fix + upgrade:

```js
createSky(panoTexture) → sky (same API as v3: { mesh, update(timeOfDay), state, setDebugTime? })
sky.state = { sunDir, skyTint, fogColor, fogNear, fogFar, ambient, sunColor, starAlpha, moonDir, nightDark, phase }
```

Changes in v2:
1. **colorSpace fix**: caller sets `panoTexture.colorSpace = THREE.SRGBColorSpace`
   (game.js change); sky shader keeps sampling straight `.rgb` (sRGB→linear
   happens in sampler). Add uniform `uExposure` (default 1.0) for tuning.
2. **Day brightness**: day ambient palette raised — `ambDay` from
   (1.30,1.34,1.42) → (1.55,1.58,1.65); `sunDay` intensity from ~1.0 → 1.15.
   Night palettes kept (night should stay dark for gameplay).
3. **Sun elevation fix**: current sunDirFor arcs horizon→noon→horizon but
   **night has no sun path** (arc=0 → sun sits at horizon all night —
   wrong!). v2: continuous arc — sun below horizon at night (elevation
   negative), computed as `elev = sin(dayT * π)` where dayT spans
   sunrise 0.25→sunset 0.75; at night elev < 0 (sun under terrain, disc
   invisible, glow leaks below horizon only at dawn/dusk edges).
4.-under-horizon behavior folded into #3.
5. **Dawn/dusk horizon glow** stronger near the sun azimuth: multiply
   warm tint by `0.5 + 0.5*max(dot(d.xz, sunAz.xz),0)` so the glow sits
   over where the sun rises/sets, not everywhere.
6. **Stars**: keep hash-grid stars; increase count slightly (threshold
   0.9975→0.9968), brightness ×1.2 at night; fade near horizon.
7. **Moon**: keep v3 disc; add subtle craters (2-3 darker spots via
   hash circles in the disc, cheap: subtract hashed circle from disc).
8. **uExposure**: final color × exposure before gl_FragColor; dawn/dusk
   ×1.06 warm boost.
9. **state.ambient/fog colors updated** to brighter day palettes.

Keep: phaseFor/dayMixFor/warmFor helpers, keyframe palette structure,
uniform names (terrain uniforms read them), `update(timeOfDay)` signature,
renderOrder -10, frustumCulled false.

## 5. systems/projectiles.js — Stone throwing (RMB)

`createProjectiles({ scene, assets, World, vfx, audio, bus })` → `sys`

```js
sys = { group, update(dt, camera), throwStone({ from, dir, power }),
         active: [] // read-only
         }
```

- Pool of ~24 stone meshes (small dodecahedron, stone.jpg texture, pooled).
- Ballistics: v0 = dir * (14 + power*10), gravity 22, spin. On ground hit
  (y < World.groundHeight) → dust puff + 'thud' audio + despawn.
- On animal hit (distance to registry animal < 1.2): startle (existing flee
  AI) + despawn. No damage system (keep scope tight).
- RMB throws; power from hold duration (0.2s→1.2s), HUD power arc? (no —
  keep HUD clean; use crosshair dot + arm pose on the rig).
- RMB hold: rig.setTorchArm-style throw pose via `aimPose(t)` callback;
  release: throw. Empty-hand damage 0; stone pickup not needed (infinite,
  says "stones: ∞" in HUD? no — just infinite, no UI).
- Wolves: stone hit → flee 8s (registry handles via bus event
  'wolf:scare').

## 6. player.js v2 changes (integration module — done by me, not subagents)

- Uses `createCharacterController` + `createHumanoidRig` (on-foot mode).
- Mounted mode: existing horse engine + `rig.setRiding(true)` (character
  legs bent around horse, arms forward on neck).
- Camera: follow mode gets spring-arm behavior — collision probe raycast
  toward camera pos, pull in on hit (already partially there); FOV kick on
  sprint/gallop (68→76 lerp).
- Input additions: RMB = aim/throw stone, Shift = run, double-tap-W or
  hold = sprint (G stays gallop on horse). `input.state.throw` +
  `throwEdge`.
- Torch arm: rig.setTorchArm(1) when torch lit.
- Footstep audio: rig.onFootstep → audio.footstep(state) (grass/dirt
  variation by pathFactor).

## 7. Grass wind + terrain already read sky.state — no changes needed.

## 8. Build & test

- `build/build_game3.py` unchanged except: PUBLICS += physics/body.js
  ['createRigidBody'], physics/character.js ['createCharacterController'],
  entities/humanoid-rig.js ['createHumanoidRig'], systems/projectiles.js
  ['createProjectiles'].
- Each new module ships with `test_*.js` (plain node, THREE stubbed) —
  same pattern as v3 modules' inline self-tests if any.
- Headless verify: build/verify_v3.js extended with v4 checks (see below).

## 9. verify_v4.js checks (headless playwright)

1. boot: no console errors, title screen reachable
2. sky brightness: read canvas pixels at noon via toDataURL sampling —
   average sky RGB > 0.45 (was dark bug)
3. character rig: `window.__game.debug.rig.state` transitions idle→walk→
   run after simulated W/Shift input, phase advancing
4. physics: spawn player at y+3 → falls, lands, grounded=true; jump:
   vy>0 then airborne; slope: place on 40° slope → slides (slopeSlide)
5. projectiles: throw stone → active.length 1 → after 1.2s 0 + vfx dust
6. camera FOV kick: sprint 1s → camera.fov > 71
7. wolf scare: stone near wolf → wolf flee state
8. HUD: stats visible, no NaN
9. day/night: force timeOfDay 0.5 (noon) → ambient bright; 0.0 → dark
10. perf: fps ≥ 24 over 5s window on the verify machine

Acceptance: ≥ 26/29 style PASS list, 0 console errors.

## 10. Repo sync (final step)

1. rsync `re/game3` (minus three.module.js copy) → `download/game-repo-v3/src/...`
2. Update repo README (v4 section) + CONTRACTS.md append §v4.
3. commit `Valleybound v4: GTA-style character motion...` push.
