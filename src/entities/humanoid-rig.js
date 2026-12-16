// ---------------------------------------------------------------------------
// entities/humanoid-rig.js — articulated humanoid rig + procedural animation
// (Valleybound v4, contract V4_CONTRACTS.md §3).
//
// Plain script style, no imports/exports: THREE is a bundle global (the
// build classic-izes and concatenates engine/ + core/ before entities/).
//
// API:
//   createHumanoidRig(opts) -> rig
//     opts = { palette: { skin, hair, jacket, pants, boots },  // hex numbers
//             scale: 1, female: false, onFootstep: fn(stateName) }
//     rig = {
//       group,                    // THREE.Group, origin at FEET, forward -Z
//       joints: { hips, spine, chest, neck, head, upperLegL, lowerLegL,
//                 footL, upperLegR, lowerLegR, footR, upperArmL, forearmL,
//                 handL, upperArmR, forearmR, handR },          // 17 joints
//       setState(name),           // idle|walk|run|sprint|jump|fall|land|crouch|ride
//       update(dt, ctx),          // ctx = { speed, vy, grounded, heading,
//                                 //          crouch, lookAt?, aimT?, accel? }
//       phase, state,             // exposed for audio footstep sync
//       setRiding(riding),        // saddle pose (legs bent, arms forward)
//       setTorchArm(t),           // 0..1 left-arm raise blend (torch in handL)
//       dispose() }
//
// Forward convention: the character faces -Z at rotation.y = 0 (three.js
// camera-style). player.js's heading uses dx=sin(h), dz=cos(h) facing +Z at
// h=0, so the caller applies a PI offset on the charRoot — the rig itself
// stays pure -Z. Joint chains rotate around X for pitch (swing forward =
// negative X when facing -Z: a leg swinging toward -Z rotates -X), knees
// bend only backward (+X), elbows bend only forward (-X).
//
// Gait biomechanics (real references, see walk/run literature):
//   - legs alternate exactly PI out of phase (left leg phase, right phase+PI)
//   - arms counter-swing OPPOSITE to the same-side leg (left arm with right
//     leg), elbow flexes as the arm swings forward (bend lag)
//   - knee flexion peaks during swing (recovery), never hyperextends:
//     lowerLeg rotation = max(0, -sin(phase + 0.5)) * kneeAmp
//   - vertical bob has 2 beats per stride cycle (|sin(2*phase)|-shaped)
//   - pelvis yaw ±0.04 counter to legs; torso leans into acceleration:
//     lean = clamp(accel * 0.04) + speed-proportional pitch
//   - head counter-pitches 30% of torso lean (vestibulo-collic stabilization)
//
// Phase-locked footsteps: sin(phase) crosses 0 every PI (each footfall),
// firing opts.onFootstep(stateName) for audio + dust VFX, exactly like
// engine/horse-motion.js fires on contact transitions.
// ---------------------------------------------------------------------------

const HUMANOID_STRIDE = Object.freeze({
  // cycle length in meters (phase advances 2*PI per cycle): strideFactor =
  // TAU / cycleLength, so phase += speed * strideFactor * dt is physically
  // locked to ground speed — no foot sliding when speed changes.
  walk:   { cycle: 1.4, swing: 0.55, knee: 1.05, arm: 0.45, bob: 0.020, lean: 0.052 },
  run:    { cycle: 1.9, swing: 0.80, knee: 1.45, arm: 0.75, bob: 0.035, lean: 0.122 },
  sprint: { cycle: 2.4, swing: 0.95, knee: 1.65, arm: 0.90, bob: 0.045, lean: 0.209 },
});
const HUMANOID_STATES = Object.freeze({
  idle: 1, walk: 1, run: 1, sprint: 1, jump: 1, fall: 1, land: 1, crouch: 1, ride: 1,
});

// skeleton rest offsets (meters, 1.75 m human)
const HIP_Y = 0.98;
const SPINE_UP = 0.14, CHEST_UP = 0.16, NECK_UP = 0.14, HEAD_UP = 0.10;
const LEG_X = 0.105, UPPER_LEG_DOWN = 0.44, LOWER_LEG_DOWN = 0.42;
const SHOULDER_X = 0.21, SHOULDER_UP = 0.10, UPPER_ARM_DOWN = 0.30, FOREARM_DOWN = 0.28;

const LERP_RATE = 10;          // pose-parameter smoothing (per second)

function createHumanoidRig(opts) {
  const o = opts || {};
  const palette = o.palette || {};
  const colors = {
    skin:   palette.skin   != null ? palette.skin   : 0xd9a37a,
    hair:   palette.hair   != null ? palette.hair   : 0x2c2320,
    jacket: palette.jacket != null ? palette.jacket : 0x8a4b2d,
    pants:  palette.pants  != null ? palette.pants  : 0x3d4a5c,
    boots:  palette.boots  != null ? palette.boots  : 0x35281e,
  };
  const female = !!o.female;
  const onFootstep = typeof o.onFootstep === 'function' ? o.onFootstep : null;
  const userScale = Number.isFinite(o.scale) && o.scale > 0 ? o.scale : 1;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;

  const group = new THREE.Group();
  group.name = 'humanoidRig';

  const materials = [];
  const mkMat = (color) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
    materials.push(m);
    return m;
  };
  const skinMat = mkMat(colors.skin);
  const hairMat = mkMat(colors.hair);
  const jacketMat = mkMat(colors.jacket);
  const pantsMat = mkMat(colors.pants);
  const bootMat = mkMat(colors.boots);

  // Cylinder along Y with sphere caps = capsule limb segment. The mesh is a
  // child of its joint, offset half a segment down, so the joint group's
  // rotation pivots at the anatomical joint center.
  const limb = (r, len, mat, capR) => {
    const g = new THREE.Group();
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat);
    cyl.position.y = -len / 2;
    g.add(cyl);
    const cr = capR != null ? capR : r;
    const top = new THREE.Mesh(new THREE.SphereGeometry(cr, 10, 8), mat);
    top.position.y = 0;
    const bot = new THREE.Mesh(new THREE.SphereGeometry(cr, 10, 8), mat);
    bot.position.y = -len;
    g.add(top); g.add(bot);
    return g;
  };

  const joint = (name, parent, x, y, z) => {
    const j = new THREE.Group();
    j.name = name;
    j.position.set(x, y, z);
    parent.add(j);
    return j;
  };

  // ------------------------------------------------------------ joints
  const hips = joint('hips', group, 0, HIP_Y, 0);
  const spine = joint('spine', hips, 0, SPINE_UP, 0);
  const chest = joint('chest', spine, 0, CHEST_UP, 0);
  const neck = joint('neck', chest, 0, NECK_UP, 0);
  const head = joint('head', neck, 0, HEAD_UP, 0);

  const legs = {};
  const arms = {};
  for (const side of [1, -1]) {
    const S = side > 0 ? 'L' : 'R';
    const upperLeg = joint('upperLeg' + S, hips, side * LEG_X, -0.06, 0);
    const lowerLeg = joint('lowerLeg' + S, upperLeg, 0, -UPPER_LEG_DOWN, 0);
    const foot = joint('foot' + S, lowerLeg, 0, -LOWER_LEG_DOWN, 0);
    legs[S] = { upperLeg, lowerLeg, foot };

    const upperArm = joint('upperArm' + S, chest, side * SHOULDER_X, SHOULDER_UP, 0);
    const forearm = joint('forearm' + S, upperArm, 0, -FOREARM_DOWN, 0);
    const hand = joint('hand' + S, forearm, 0, -FOREARM_DOWN, 0);
    arms[S] = { upperArm, forearm, hand };
  }

  const joints = {
    hips, spine, chest, neck, head,
    upperLegL: legs.L.upperLeg, lowerLegL: legs.L.lowerLeg, footL: legs.L.foot,
    upperLegR: legs.R.upperLeg, lowerLegR: legs.R.lowerLeg, footR: legs.R.foot,
    upperArmL: arms.L.upperArm, forearmL: arms.L.forearm, handL: arms.L.hand,
    upperArmR: arms.R.upperArm, forearmR: arms.R.forearm, handR: arms.R.hand,
  };

  // ------------------------------------------------------------- meshes
  // Torso: jacket box on the chest, slightly rounded feel via scaled
  // spheres at shoulders; hips box = pants. Female palette: slimmer jacket,
  // longer hair + ponytail joint child of head.
  const jacketW = female ? 0.30 : 0.34;
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(jacketW, 0.42, female ? 0.18 : 0.20), jacketMat);
  torso.position.y = 0.12;
  chest.add(torso);
  // hips / pelvis block (pants color)
  const pelvis = new THREE.Mesh(
    new THREE.BoxGeometry(0.30, 0.16, 0.19), pantsMat);
  pelvis.position.y = -0.02;
  hips.add(pelvis);
  // skirt-ish coat tail so the hips gap is not visible
  const seat = new THREE.Mesh(
    new THREE.BoxGeometry(jacketW * 0.92, 0.12, 0.17), jacketMat);
  seat.position.y = 0.05;
  hips.add(seat);

  // head + hair cap (hemisphere slightly larger than the skull)
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 12), skinMat);
  skull.position.y = 0.075;
  head.add(skull);
  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.125, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), hairMat);
  hairCap.position.y = 0.078;
  hairCap.rotation.x = -0.25;                    // cap tips forward over brow
  head.add(hairCap);
  let ponytail = null;
  if (female) {
    ponytail = joint('ponytail', head, 0, 0.10, 0.09);
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.014, 0.22, 8), hairMat);
    tail.position.y = -0.11;
    ponytail.add(tail);
  }

  // limbs: capsules per contract radii; forearms + lower legs get slim boots
  for (const side of [1, -1]) {
    const S = side > 0 ? 'L' : 'R';
    legs[S].upperLeg.add(limb(0.075, UPPER_LEG_DOWN, pantsMat));
    legs[S].lowerLeg.add(limb(0.060, LOWER_LEG_DOWN, pantsMat));
    const boot = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.09, 0.11), bootMat);
    boot.position.set(0, -0.045, -0.06);         // toe toward -Z (forward)
    legs[S].foot.add(boot);
    arms[S].upperArm.add(limb(0.050, UPPER_ARM_DOWN, jacketMat));
    arms[S].forearm.add(limb(0.045, FOREARM_DOWN, skinMat));
    const fist = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 8), skinMat);
    arms[S].hand.add(fist);
  }

  group.traverse((obj) => {
    if (obj.isMesh || (obj.geometry && obj.material)) obj.castShadow = true;
  });

  // ---------------------------------------------------- pose parameters
  // Every pose knob is a smoothed scalar (targetPose -> pose, rate LERP_RATE)
  // so setState transitions never pop. Angles in radians, positions in m.
  const P_NAMES = [
    'hipsY', 'hipsRotX', 'hipsRotY', 'hipsRotZ',
    'spineRotX', 'spineRotY', 'chestRotX', 'chestRotY', 'chestRotZ', 'chestScaleY',
    'neckRotX', 'neckRotY',
    'headRotX', 'headRotY',
    'ulLegXL', 'ulLegXR', 'ulLegZL', 'ulLegZR',
    'llLegXL', 'llLegXR',
    'footXL', 'footXR',
    'uArmXL', 'uArmXR', 'uArmZL', 'uArmZR',
    'fArmXL', 'fArmXR',
    'bobY',
  ];
  const pose = {};          // current smoothed values
  const target = {};        // per-frame targets written by state functions
  for (const k of P_NAMES) { pose[k] = 0; target[k] = 0; }
  pose.chestScaleY = 1; target.chestScaleY = 1;
  pose.hipsY = HIP_Y; target.hipsY = HIP_Y;

  let state = 'idle';
  let phase = 0;            // gait cycle phase (rad); PI per step
  let time = 0;             // wall clock for idle breathing etc.
  let riding = false;
  let torchT = 0;           // smoothed torch-arm blend
  let aimBlend = 0;         // smoothed aim/throw blend
  let landTimer = 0;        // 'land' absorb window (0.25 s)
  let lastStepIndex = 0;    // floor(phase / PI) — footstep lock counter
  let prevSpeed = 0;        // for accel-based lean

  const strideFor = (name) => HUMANOID_STRIDE[name] || HUMANOID_STRIDE.walk;

  // ------------------------------------------------------------ poses
  // Each writer fills `target` from gait math; update() then eases pose ->
  // target and applies to joints. Facing -Z: rotating a limb -X swings its
  // distal end toward -Z (forward); +X swings backward. Knees: the shank
  // trails the thigh, so knee flex is +X (backward bend) — never negative.
  function poseIdle() {
    const breath = Math.sin((time / 4.2) * Math.PI * 2);
    const shift = Math.sin((time / 7) * Math.PI * 2);
    target.chestScaleY = 1 + breath * 0.015;
    target.hipsRotZ = shift * 0.02;
    target.hipsY = HIP_Y - 0.005 + Math.abs(breath) * 0.002;
    target.spineRotX = 0.02 + breath * 0.004;
    target.chestRotX = 0.015;
    target.chestRotY = shift * 0.012;
    target.headRotX = -0.01 + breath * 0.006;
    target.headRotY = shift * 0.02;
    // arms relaxed, slight natural bend
    target.uArmXL = 0.06; target.uArmXR = 0.06;
    target.uArmZL = 0.08; target.uArmZR = -0.08;
    target.fArmXL = -0.18; target.fArmXR = -0.18;
    target.ulLegXL = 0.0; target.ulLegXR = 0.0;
    target.llLegXL = 0.02; target.llLegXR = 0.02;
    target.footXL = 0.0; target.footXR = 0.0;
    target.bobY = 0;
  }

  function poseGait(name) {
    const p = strideFor(name);
    const sinPh = Math.sin(phase);
    const cosPh = Math.cos(phase);
    const bob = Math.abs(Math.sin(phase * 2)) * p.bob;

    // legs: left leads, right exactly PI out of phase; forward swing = -X
    const swingL = -sinPh * p.swing;
    const swingR = -Math.sin(phase + Math.PI) * p.swing;
    target.ulLegXL = swingL;
    target.ulLegXR = swingR;
    // knee: bends only backward (+X), flexes during swing recovery with lag
    target.llLegXL = Math.max(0, -Math.sin(phase + 0.5)) * p.knee * 0.55;
    target.llLegXR = Math.max(0, -Math.sin(phase + Math.PI + 0.5)) * p.knee * 0.55;
    // feet: heel strike / toe off shading
    target.footXL = clamp(-sinPh * 0.25 + 0.08, -0.3, 0.5);
    target.footXR = clamp(-Math.sin(phase + Math.PI) * 0.25 + 0.08, -0.3, 0.5);

    // arms counter-swing (opposite same-side leg => same sign as other leg)
    const armAmp = p.arm * 0.7;
    target.uArmXL = Math.sin(phase + Math.PI) * armAmp;   // counter to left leg
    target.uArmXR = Math.sin(phase) * armAmp;             // counter to right leg
    // elbows: bend (-X, forward) as arm swings forward, lagging the humerus
    target.fArmXL = -0.25 + Math.max(0, Math.sin(phase + Math.PI)) * 0.55;
    target.fArmXR = -0.25 + Math.max(0, Math.sin(phase)) * 0.55;

    // pelvis: bob (2 beats/cycle) + yaw counter to legs + slight drop
    target.bobY = bob;
    target.hipsY = HIP_Y - p.bob * 0.55;
    target.hipsRotY = cosPh * 0.04 * -1;
    target.hipsRotZ = 0;
    // torso lean: speed pitch + accel lean (accel passed via ctx, filtered)
    target.spineRotX = p.lean;
    target.chestRotX = p.lean * 0.6;
    target.chestRotY = cosPh * 0.06;
    target.chestRotZ = sinPh * 0.02;
    target.chestScaleY = 1;
    // head stabilization: counter-pitch 30% of total torso pitch
    const totalLean = p.lean * 1.6;
    target.neckRotX = -totalLean * 0.3 * 0.5;
    target.headRotX = -totalLean * 0.3 * 0.5;
    target.headRotY = -target.chestRotY * 0.4;
    return p;
  }

  function poseJump() {
    target.ulLegXL = -0.6; target.ulLegXR = -0.45;   // tucked, one leg leads
    target.llLegXL = 1.2;  target.llLegXR = 1.0;
    target.footXL = 0.35;  target.footXR = 0.25;
    target.uArmXL = -0.9;  target.uArmXR = -0.9;     // arms up-back
    target.uArmZL = 0.35;  target.uArmZR = -0.35;
    target.fArmXL = -0.5;  target.fArmXR = -0.5;
    target.spineRotX = 0.06; target.chestRotX = 0.04;
    target.hipsRotY = 0; target.hipsRotZ = 0;
    target.hipsY = HIP_Y; target.bobY = 0;
    target.headRotX = -0.04; target.headRotY = 0;
    target.chestScaleY = 1;
  }

  function poseFall() {
    const wobble = Math.sin(time * Math.PI * 2 * 6);
    target.ulLegXL = -0.25 + wobble * 0.06;
    target.ulLegXR = 0.15 - wobble * 0.06;           // legs trail, split
    target.llLegXL = 0.5;  target.llLegXR = 0.35;
    target.footXL = 0.3;   target.footXR = 0.3;
    target.uArmXL = -1.5 + wobble * 0.12;            // arms out flailing
    target.uArmXR = -1.5 - wobble * 0.12;
    target.uArmZL = 0.9 + wobble * 0.08;
    target.uArmZR = -0.9 - wobble * 0.08;
    target.fArmXL = -0.35; target.fArmXR = -0.35;
    target.spineRotX = -0.05; target.chestRotX = -0.04;
    target.hipsRotY = wobble * 0.02; target.hipsRotZ = 0;
    target.hipsY = HIP_Y; target.bobY = 0;
    target.headRotX = 0.06; target.headRotY = 0;
    target.chestScaleY = 1;
  }

  function poseLand(u) {
    // 0.25 s knees-bent absorb, arms forward for balance
    const k = 1 - Math.abs(1 - 2 * u);              // ease in-out over window
    const depth = k * 0.75;
    target.ulLegXL = -0.55 * depth; target.ulLegXR = -0.55 * depth;
    target.llLegXL = 1.1 * depth;   target.llLegXR = 1.1 * depth;
    target.footXL = -0.2 * depth;   target.footXR = -0.2 * depth;
    target.uArmXL = -0.85 * depth;  target.uArmXR = -0.85 * depth;
    target.uArmZL = 0.15; target.uArmZR = -0.15;
    target.fArmXL = -0.35; target.fArmXR = -0.35;
    target.spineRotX = 0.14 * depth; target.chestRotX = 0.10 * depth;
    target.hipsY = HIP_Y - 0.16 * depth;
    target.hipsRotY = 0; target.hipsRotZ = 0;
    target.bobY = 0;
    target.headRotX = -0.05 * depth; target.headRotY = 0;
    target.chestScaleY = 1;
  }

  function poseCrouch(moving) {
    target.hipsY = HIP_Y - 0.45;
    target.spineRotX = 0.22;
    target.chestRotX = 0.16;
    if (moving) {
      // slow gait cycle while crouch-walking
      const p = HUMANOID_STRIDE.walk;
      const sinPh = Math.sin(phase);
      target.ulLegXL = -sinPh * p.swing * 0.5;
      target.ulLegXR = -Math.sin(phase + Math.PI) * p.swing * 0.5;
      target.llLegXL = Math.max(0, -Math.sin(phase + 0.5)) * 0.6 + 0.9;
      target.llLegXR = Math.max(0, -Math.sin(phase + Math.PI + 0.5)) * 0.6 + 0.9;
      target.footXL = 0.15; target.footXR = 0.15;
      target.bobY = Math.abs(Math.sin(phase * 2)) * 0.01;
      target.uArmXL = Math.sin(phase + Math.PI) * 0.2;
      target.uArmXR = Math.sin(phase) * 0.2;
    } else {
      // L-shape legs at rest
      target.ulLegXL = -1.2; target.ulLegXR = -1.2;
      target.llLegXL = 1.5;  target.llLegXR = 1.5;
      target.footXL = -0.3;  target.footXR = -0.3;
      target.bobY = 0;
      target.uArmXL = 0.05;  target.uArmXR = 0.05;
    }
    target.uArmZL = 0.12; target.uArmZR = -0.12;
    target.fArmXL = -0.35; target.fArmXR = -0.35;
    target.hipsRotY = moving ? Math.cos(phase) * -0.03 : 0;
    target.hipsRotZ = 0;
    target.chestScaleY = 1;
    target.headRotX = -0.12; target.headRotY = 0;
  }

  function poseRide() {
    // legs bent around the horse's barrel: thighs forward, knees out
    target.ulLegXL = -1.2; target.ulLegXR = -1.2;
    target.llLegXL = 1.5;  target.llLegXR = 1.5;
    target.ulLegZL = 0.25; target.ulLegZR = -0.25;  // knees grip out
    target.footXL = 0.4;   target.footXR = 0.4;
    // upright torso, slight bob synced to horse speed from ctx
    const horseBob = Math.abs(Math.sin(phase)) * clamp(speedInput / 6.4, 0, 1) * 0.03;
    target.hipsY = HIP_Y + horseBob;
    target.spineRotX = 0.03;
    target.chestRotX = 0.02;
    // arms forward holding reins
    target.uArmXL = -0.95; target.uArmXR = -0.95;
    target.uArmZL = 0.18;  target.uArmZR = -0.18;
    target.fArmXL = -0.9;  target.fArmXR = -0.9;
    target.hipsRotY = 0; target.hipsRotZ = 0;
    target.bobY = 0;
    target.headRotX = -0.02; target.headRotY = 0;
    target.chestScaleY = 1;
    target.neckRotX = 0;
  }

  // ------------------------------------------------------------ blends
  // Aim/throw (right arm) and torch (left arm) override a portion of the
  // gait arm channels after the base pose is written. Both ease with the
  // same 10/s smoothing as the pose so the override never pops either.
  function applyArmOverrides() {
    if (aimBlend > 0.001) {
      // right arm raises toward lookAt/forward: humerus forward-up,
      // forearm straightens along the throw line
      const aimPitch = clamp(aimPitchRad, -1.1, 1.1);
      const raise = -1.45 + aimPitch * 0.5;
      target.uArmXR = lerp(target.uArmXR, raise, aimBlend);
      target.uArmZR = lerp(target.uArmZR, -0.05, aimBlend);
      target.fArmXR = lerp(target.fArmXR, -0.35, aimBlend);
      target.chestRotY = lerp(target.chestRotY, -0.12, aimBlend * 0.7);
    }
    if (torchT > 0.001) {
      // left arm holds a torch up-forward (torch parented to handL)
      target.uArmXL = lerp(target.uArmXL, -1.35, torchT);
      target.uArmZL = lerp(target.uArmZL, 0.22, torchT);
      target.fArmXL = lerp(target.fArmXL, -0.55, torchT);
    }
  }

  // Head look-At: yaw/pitch toward target clamped ±60°, weight 0.8,
  // applied on top of (and partially damping) the animation channels.
  // player.js's heading is atan2(dx, dz) (world +Z at 0) while this rig
  // faces -Z at rotation.y = 0, so the caller rotates the group by
  // heading + PI — the local head yaw therefore subtracts heading + PI.
  function applyLookAt(lookAt) {
    if (!lookAt || typeof lookAt.x !== 'number') return;
    // head world position approx: group transform + rest offsets
    const hx = group.position.x;
    const hy = group.position.y + (HIP_Y + SPINE_UP + CHEST_UP + NECK_UP + HEAD_UP + 0.08) * userScale * (pose.hipsY / HIP_Y);
    const hz = group.position.z;
    const dx = lookAt.x - hx;
    const dy = lookAt.y - hy;
    const dz = lookAt.z - hz;
    const distSq = dx * dx + dz * dz;
    if (distSq < 1e-6) return;
    const yaw = Math.atan2(-dx, -dz);              // forward -Z at yaw 0
    let yawLocal = yaw - ((headingInput || 0) + Math.PI);
    while (yawLocal > Math.PI) yawLocal -= Math.PI * 2;
    while (yawLocal < -Math.PI) yawLocal += Math.PI * 2;
    yawLocal = clamp(yawLocal, -Math.PI / 3, Math.PI / 3);   // ±60°
    const flat = Math.sqrt(distSq);
    const pitch = clamp(Math.atan2(dy, flat), -0.9, 0.9);
    const w = 0.8;
    target.headRotY = lerp(target.headRotY, yawLocal, w);
    target.headRotX = lerp(target.headRotX, -pitch * 0.6, w);
    target.neckRotY = lerp(0, yawLocal * 0.4, w * 0.6);
  }

  // -------------------------------------------------------------- input
  let speedInput = 0;
  let vyInput = 0;
  let groundedInput = true;
  let headingInput = 0;
  let accelFiltered = 0;
  let aimPitchRad = 0;

  function footstepCheck() {
    // Phase-locked footfalls: the gait phase advances 2*PI per stride cycle,
    // so sin(phase) crosses zero every PI — one footfall per PI. Counting
    // floor(phase / PI) increments is exact and immune to sample-rate edge
    // cases (a sign test can skip when a frame lands near the zero).
    const idx = Math.floor(phase / Math.PI);
    if (idx !== lastStepIndex) {
      const wrapped = idx < lastStepIndex;     // phase accumulator wrap
      lastStepIndex = idx;
      if (!wrapped && onFootstep && stepGate()) onFootstep(state);
    }
  }
  const gaitStates = { walk: 1, run: 1, sprint: 1, crouch: 1, ride: 0 };
  function stepGate() {
    if (state === 'crouch') return speedInput > 0.3;
    if (gaitStates[state]) return speedInput > 0.25;
    return false;
  }

  // -------------------------------------------------------------- update
  function update(dt, ctx) {
    const c = ctx || {};
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (step <= 0) return;
    time += step;

    speedInput = Number.isFinite(c.speed) ? Math.max(0, c.speed) : 0;
    vyInput = Number.isFinite(c.vy) ? c.vy : 0;
    groundedInput = c.grounded !== false;
    headingInput = Number.isFinite(c.heading) ? c.heading : headingInput;

    // accel-based lean (exp-smoothed derivative of speed)
    const accel = (speedInput - prevSpeed) / step;
    prevSpeed = speedInput;
    accelFiltered = lerp(accelFiltered, clamp(accel, -20, 20), 0.25);

    // aim blend + pitch
    aimBlend = lerp(aimBlend, clamp(Number.isFinite(c.aimT) ? c.aimT : 0, 0, 1), 1 - Math.exp(-step * LERP_RATE));
    if (aimBlend > 0.001) {
      aimPitchRad = Number.isFinite(c.vy) ? clamp(vyInput * 0.02, -0.2, 0.2) : 0;
    }

    // state machine: land window decays back to previous grounded state
    let effective = state;
    if (state === 'land') {
      landTimer -= step;
      if (landTimer <= 0) {
        state = 'idle';
        effective = 'idle';
      } else {
        effective = 'land';
      }
    }

    // phase advance: phase += speed * strideFactor * dt (ground-speed locked)
    const strideName = state === 'sprint' ? 'sprint' : state === 'run' ? 'run' : 'walk';
    if (state === 'walk' || state === 'run' || state === 'sprint' || state === 'crouch') {
      const cycle = state === 'crouch' ? HUMANOID_STRIDE.walk.cycle * 1.6 : strideFor(strideName).cycle;
      const strideFactor = (Math.PI * 2) / cycle;
      phase += speedInput * strideFactor * step;
      if (phase > Math.PI * 2 * 1000) phase -= Math.PI * 2 * 1000;
    } else if (state === 'ride') {
      phase += speedInput * 0.9 * step;            // horse-sync bob cadence
    }

    // write the base pose for the effective state. Channels a pose writer
    // does not mention decay back to neutral here, so no channel leaks
    // across state switches (e.g. ride's splayed knees into walk).
    target.neckRotY = 0;
    target.ulLegZL = 0; target.ulLegZR = 0;
    target.spineRotY = 0;
    if (effective === 'idle') poseIdle();
    else if (effective === 'walk' || effective === 'run' || effective === 'sprint') {
      poseGait(effective);
      // lean INTO acceleration on top of the speed lean
      const accelLean = clamp(accelFiltered * 0.04, -0.22, 0.22);
      target.spineRotX += accelLean;
      target.chestRotX += accelLean * 0.5;
    }
    else if (effective === 'jump') poseJump();
    else if (effective === 'fall') poseFall();
    else if (effective === 'land') poseLand(1 - landTimer / 0.25);
    else if (effective === 'crouch') poseCrouch(speedInput > 0.25);
    else if (effective === 'ride') poseRide();

    applyArmOverrides();
    if (c.lookAt) applyLookAt(c.lookAt);

    // smooth every pose param toward target (~10/s exponential ease)
    const k = 1 - Math.exp(-step * LERP_RATE);
    for (const key of P_NAMES) pose[key] = lerp(pose[key], target[key], k);

    // ---------------------------------------------------- apply to joints
    // bob rides the hips channel (2 beats per cycle, added to state hipsY)
    hips.position.y = pose.hipsY + pose.bobY;
    hips.rotation.set(pose.hipsRotX, pose.hipsRotY, pose.hipsRotZ);
    spine.rotation.set(pose.spineRotX, pose.spineRotY, 0);
    chest.rotation.set(pose.chestRotX, pose.chestRotY, pose.chestRotZ);
    chest.scale.y = pose.chestScaleY;
    neck.rotation.set(pose.neckRotX, pose.neckRotY || 0, 0);
    head.rotation.set(pose.headRotX, pose.headRotY, 0);

    joints.upperLegL.rotation.set(pose.ulLegXL, 0, pose.ulLegZL);
    joints.upperLegR.rotation.set(pose.ulLegXR, 0, pose.ulLegZR);
    joints.lowerLegL.rotation.x = pose.llLegXL;
    joints.lowerLegR.rotation.x = pose.llLegXR;
    joints.footL.rotation.x = pose.footXL;
    joints.footR.rotation.x = pose.footXR;

    joints.upperArmL.rotation.set(pose.uArmXL, 0, pose.uArmZL);
    joints.upperArmR.rotation.set(pose.uArmXR, 0, pose.uArmZR);
    joints.forearmL.rotation.x = pose.fArmXL;
    joints.forearmR.rotation.x = pose.fArmXR;

    if (ponytail) {
      ponytail.rotation.x = 0.25 + Math.sin(time * 2.2) * 0.05 +
        clamp(speedInput * 0.04, 0, 0.35);
      ponytail.rotation.z = Math.sin(time * 1.7) * 0.04;
    }

    footstepCheck();
  }

  // ------------------------------------------------------------- publics
  function setState(name) {
    if (!Object.hasOwn(HUMANOID_STATES, name)) return;
    if (name === 'land') landTimer = 0.25;        // re-armable impact window
    if (name === state) return;
    state = name;
  }

  function setRiding(v) {
    riding = !!v;
    if (riding) setState('ride');
    else if (state === 'ride') setState('idle');
  }

  function setTorchArm(t) {
    torchT = clamp(Number.isFinite(t) ? t : 0, 0, 1);
  }

  function dispose() {
    group.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
    });
    for (const m of materials) {
      if (typeof m.dispose === 'function') m.dispose();
    }
    if (group.parent && typeof group.parent.remove === 'function') group.parent.remove(group);
    materials.length = 0;
  }

  // rest pose application so frame 0 is not a T-pose flash
  poseIdle();
  for (const key of P_NAMES) pose[key] = target[key];
  update(0.016, { speed: 0, vy: 0, grounded: true, heading: 0 });

  group.scale.setScalar(userScale);

  return {
    group,
    joints,
    setState,
    update,
    setRiding,
    setTorchArm,
    dispose,
    get phase() { return phase; },
    set phase(v) { phase = Number.isFinite(v) ? v : phase; },
    get state() { return state; },
    get riding() { return riding; },
  };
}

if (typeof globalThis !== 'undefined') {
  globalThis.createHumanoidRig = createHumanoidRig;
}
