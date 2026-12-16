// ---------------------------------------------------------------------------
// entities/test_humanoid_rig.js — self-contained node test for
// humanoid-rig.js (V4_CONTRACTS.md §3). Plain node, THREE stubbed inline.
//
// Run: cd /home/z/my-project/re/game3/entities && node test_humanoid_rig.js
// ---------------------------------------------------------------------------

const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

// ------------------------------------------------------------ THREE stub
// Minimal but faithful subset: Vector3 full, Euler, Quaternion (identity +
// slerp stub), Object3D base with position/rotation/scale/add/remove/
// traverse/getWorldPosition, Group, Mesh (isMesh), geometries as empty
// classes, materials storing params with dispose().
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() { const l = this.length() || 1; return this.multiplyScalar(1 / l); }
  lerp(v, a) { this.x += (v.x - this.x) * a; this.y += (v.y - this.y) * a; this.z += (v.z - this.z) * a; return this; }
  setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
}
class Euler {
  constructor(x = 0, y = 0, z = 0) { this._x = x; this._y = y; this._z = z; this._order = 'XYZ'; }
  get x() { return this._x; } set x(v) { this._x = v; }
  get y() { return this._y; } set y(v) { this._y = v; }
  get z() { return this._z; } set z(v) { this._z = v; }
  set(x, y, z) { this._x = x; this._y = y; this._z = z; return this; }
  copy(e) { this._x = e._x; this._y = e._y; this._z = e._z; return this; }
  clone() { return new Euler(this._x, this._y, this._z); }
}
class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  slerp(qb, t) {
    // cheap stub: linear interpolation normalized ( adequate for API shape )
    this.x += (qb.x - this.x) * t; this.y += (qb.y - this.y) * t;
    this.z += (qb.z - this.z) * t; this.w += (qb.w - this.w) * t;
    const l = Math.hypot(this.x, this.y, this.z, this.w) || 1;
    this.x /= l; this.y /= l; this.z /= l; this.w /= l;
    return this;
  }
  setFromAxisAngle() { return this; }
  setFromEuler() { return this; }
}
class Object3D {
  constructor() {
    this.isObject3D = true;
    this.name = '';
    this.parent = null;
    this.children = [];
    this.position = new Vector3();
    this.rotation = new Euler();
    this.quaternion = new Quaternion();
    this.scale = new Vector3(1, 1, 1);
    this.visible = true;
    this.castShadow = false;
    this.receiveShadow = false;
    this.userData = {};
    this.matrixWorldNeedsUpdate = true;
  }
  add(...objs) {
    for (const o of objs) {
      if (!o || o === this) continue;
      if (o.parent) o.parent.remove(o);
      o.parent = this;
      this.children.push(o);
    }
    return this;
  }
  remove(...objs) {
    for (const o of objs) {
      const i = this.children.indexOf(o);
      if (i >= 0) this.children.splice(i, 1);
      if (i >= 0) o.parent = null;
    }
    return this;
  }
  traverse(fn) {
    fn(this);
    for (const c of [...this.children]) c.traverse(fn);
  }
  getWorldPosition(target) {
    // approximate: walk parents summing positions (rotation not needed here)
    let x = this.position.x, y = this.position.y, z = this.position.z;
    let p = this.parent;
    while (p) { x += p.position.x; y += p.position.y; z += p.position.z; p = p.parent; }
    return target ? target.set(x, y, z) : new Vector3(x, y, z);
  }
  updateWorldMatrix() {}
}
class Group extends Object3D {
  constructor() { super(); this.isGroup = true; }
}
class Mesh extends Object3D {
  constructor(geometry, material) {
    super();
    this.isMesh = true;
    this.geometry = geometry || null;
    this.material = material || null;
  }
}
class SphereGeometry { constructor() { this.disposed = false; this.dispose = () => { this.disposed = true; }; } }
class BoxGeometry { constructor() { this.disposed = false; this.dispose = () => { this.disposed = true; }; } }
class CylinderGeometry { constructor() { this.disposed = false; this.dispose = () => { this.disposed = true; }; } }
class CapsuleGeometry { constructor() { this.disposed = false; this.dispose = () => { this.disposed = true; }; } }
class MeshStandardMaterial {
  constructor(params) { this.params = params || {}; this.disposed = false; }
  dispose() { this.disposed = true; }
}
class MeshBasicMaterial {
  constructor(params) { this.params = params || {}; this.disposed = false; }
  dispose() { this.disposed = true; }
}
const MathUtils = {
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  lerp: (a, b, t) => a + (b - a) * t,
  degToRad: (d) => (d * Math.PI) / 180,
  radToDeg: (r) => (r * 180) / Math.PI,
  PI: Math.PI,
};
const THREE = {
  Vector3, Euler, Quaternion, Object3D, Group, Mesh,
  SphereGeometry, BoxGeometry, CylinderGeometry, CapsuleGeometry,
  MeshStandardMaterial, MeshBasicMaterial, MathUtils,
};

// ---------------------------------------------------------- load module
const src = fs.readFileSync(__dirname + '/humanoid-rig.js', 'utf8')
  .replace(/^export\s+/gm, '');
const ctx = { THREE, console, performance: { now: () => Date.now() } };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const createHumanoidRig = ctx.createHumanoidRig || globalThis.createHumanoidRig;
assert.strictEqual(typeof createHumanoidRig, 'function', 'createHumanoidRig exported');

let passed = 0;
function ok(name, cond) {
  if (!cond) { console.error('FAIL ' + name); process.exit(1); }
  passed++;
  console.log('PASS ' + name);
}

const PALETTE = {
  skin: 0xd9a37a, hair: 0x2c2320, jacket: 0x8a4b2d, pants: 0x3d4a5c, boots: 0x35281e,
};
const ALL_JOINTS = [
  'hips', 'spine', 'chest', 'neck', 'head',
  'upperLegL', 'lowerLegL', 'footL',
  'upperLegR', 'lowerLegR', 'footR',
  'upperArmL', 'forearmL', 'handL',
  'upperArmR', 'forearmR', 'handR',
];

function isDescendant(node, ancestor) {
  let p = node;
  while (p) { if (p === ancestor) return true; p = p.parent; }
  return false;
}

// ------------------------------------------------------------- fixtures
let steps = [];
const rig = createHumanoidRig({
  palette: PALETTE,
  scale: 1,
  onFootstep: (s) => steps.push({ s, t: steps.length, phase: rig ? rig.phase : 0 }),
});
assert.ok(rig && rig.group && rig.joints, 'rig created');

// Test 1: 17 joints present
ok('joints_17_present', ALL_JOINTS.every((n) => rig.joints[n]) && Object.keys(rig.joints).length === 17);

// Test 2: hierarchy — handL descends from chest via upperArmL -> forearmL
const j = rig.joints;
ok('hierarchy_handL_chain',
  j.handL.parent === j.forearmL &&
  j.forearmL.parent === j.upperArmL &&
  j.upperArmL.parent === j.chest);
ok('hierarchy_torso_chain',
  j.head.parent === j.neck && j.neck.parent === j.chest &&
  j.chest.parent === j.spine && j.spine.parent === j.hips &&
  j.hips.parent === rig.group);
ok('hierarchy_leg_chain',
  j.footL.parent === j.lowerLegL && j.lowerLegL.parent === j.upperLegL &&
  j.upperLegL.parent === j.hips && isDescendant(j.handR, j.chest));

// Test 3: joint rest offsets (hips y ~0.98 with idle breathing tolerance,
// shoulder x ±0.21 etc. — other joints keep exact bind offsets)
ok('rest_offsets',
  Math.abs(j.hips.position.y - 0.98) < 0.01 &&
  Math.abs(j.spine.position.y - 0.14) < 1e-6 &&
  Math.abs(j.chest.position.y - 0.16) < 1e-6 &&
  Math.abs(j.neck.position.y - 0.14) < 1e-6 &&
  Math.abs(j.head.position.y - 0.10) < 1e-6 &&
  Math.abs(j.upperArmL.position.x - 0.21) < 1e-6 &&
  Math.abs(j.upperArmR.position.x + 0.21) < 1e-6 &&
  Math.abs(j.upperArmL.position.y - 0.10) < 1e-6 &&
  Math.abs(j.upperLegL.position.x - 0.105) < 1e-6 &&
  Math.abs(j.upperLegR.position.x + 0.105) < 1e-6 &&
  Math.abs(j.lowerLegL.position.y + 0.44) < 1e-6 &&
  Math.abs(j.footL.position.y + 0.42) < 1e-6 &&
  Math.abs(j.forearmL.position.y + 0.28) < 1e-6);

// Test 4: setState('walk') + update loop advances phase
rig.setState('walk');
const phase0 = rig.phase;
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 1.4, vy: 0, grounded: true, heading: 0 });
ok('walk_phase_advances', rig.phase > phase0 && rig.state === 'walk');

// Test 5: phase locks to ground speed (cycle 1.4 m at walk: 3 s @ 1.4 m/s = 3
// cycles = 6 steps... count via callback next)
steps = [];
rig.update(1 / 60, { speed: 3, vy: 0, grounded: true, heading: 0 });
for (let t = 0; t < 3; t += 1 / 60) {
  rig.update(1 / 60, { speed: 3, vy: 0, grounded: true, heading: 0 });
}
ok('footsteps_fire_3s_at_speed3', steps.length >= 4, 'got ' + steps.length + ' steps in 3s');

// Test 6: footstep states carry the animation state name
ok('footstep_carries_state', steps.every((s) => s.s === 'walk'));

// Test 7: legs exactly PI out of phase during gait — sample mid-walk
rig.setState('run');
for (let i = 0; i < 120; i++) rig.update(1 / 60, { speed: 6, vy: 0, grounded: true, heading: 0 });
const legDelta = Math.abs(j.upperLegL.rotation.x - j.upperLegR.rotation.x);
ok('legs_alternate_gait', legDelta > 0.15, 'leg delta ' + legDelta.toFixed(3));

// Test 8: knee never hyperextends (lowerLeg x >= -0.01 across simulation)
let minKnee = Infinity;
for (let i = 0; i < 300; i++) {
  rig.update(1 / 60, { speed: 6.5, vy: 0, grounded: true, heading: 0 });
  minKnee = Math.min(minKnee, j.lowerLegL.rotation.x, j.lowerLegR.rotation.x);
}
ok('knee_never_hyperextends', minKnee >= -0.01, 'min knee ' + minKnee.toFixed(3));

// Test 9: no NaN in any joint rotation after 5 s mixed-state simulation
rig.setState('idle');
for (let i = 0; i < 30; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
rig.setState('walk');
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 1.4, vy: 0, grounded: true, heading: 0.3 });
rig.setState('run');
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 6, vy: 0, grounded: true, heading: -0.2 });
rig.setState('jump');
for (let i = 0; i < 40; i++) rig.update(1 / 60, { speed: 2, vy: 5, grounded: false, heading: 0 });
rig.setState('fall');
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 2, vy: -9, grounded: false, heading: 0 });
rig.setState('land');
for (let i = 0; i < 15; i++) rig.update(1 / 60, { speed: 1, vy: -9, grounded: true, heading: 0 });
rig.setState('idle');
for (let i = 0; i < 30; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
let nanFree = true;
const nanJoints = [];
for (const name of ALL_JOINTS) {
  const jt = rig.joints[name];
  const vals = [jt.rotation.x, jt.rotation.y, jt.rotation.z, jt.position.x, jt.position.y, jt.position.z];
  if (vals.some((v) => !Number.isFinite(v))) { nanFree = false; nanJoints.push(name); }
}
ok('no_nan_mixed_states', nanFree, 'NaN in: ' + nanJoints.join(','));

// Test 10: land auto-decays back to idle after 0.25 s
rig.setState('land');
for (let i = 0; i < 20; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
ok('land_decays_to_idle', rig.state === 'idle');

// Test 11: crouch lowers hips
rig.setState('idle');
for (let i = 0; i < 40; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
const hipYStand = rig.joints.hips.position.y;
rig.setState('crouch');
for (let i = 0; i < 90; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0, crouch: true });
const hipYCrouch = rig.joints.hips.position.y;
ok('crouch_lowers_hips', hipYCrouch < hipYStand - 0.3, 'stand ' + hipYStand.toFixed(3) + ' crouch ' + hipYCrouch.toFixed(3));

// Test 12: setRiding bends legs (upperLeg forward, knee bent)
rig.setRiding(true);
ok('riding_sets_state', rig.state === 'ride' && rig.riding === true);
for (let i = 0; i < 90; i++) rig.update(1 / 60, { speed: 3.8, vy: 0, grounded: false, heading: 0 });
ok('riding_bends_legs',
  j.upperLegL.rotation.x < -0.6 && j.lowerLegL.rotation.x > 0.8,
  'thigh ' + j.upperLegL.rotation.x.toFixed(2) + ' knee ' + j.lowerLegL.rotation.x.toFixed(2));
rig.setRiding(false);
ok('riding_off_restores', rig.state !== 'ride' && rig.riding === false);

// Test 13: aimT overrides right arm toward forward raise
rig.setState('idle');
for (let i = 0; i < 30; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
const armIdleX = j.upperArmR.rotation.x;
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0, aimT: 1 });
const armAimX = j.upperArmR.rotation.x;
ok('aim_overrides_right_arm', armAimX < armIdleX - 0.6, 'idle ' + armIdleX.toFixed(2) + ' aim ' + armAimX.toFixed(2));

// Test 14: setTorchArm raises left arm
const armLIdleX = j.upperArmL.rotation.x;
rig.setTorchArm(1);
for (let i = 0; i < 60; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
ok('torch_arm_raises_left', j.upperArmL.rotation.x < armLIdleX - 0.6);

// Test 15: lookAt clamps head yaw to ±60°
rig.setTorchArm(0);
rig.setState('idle');
for (let i = 0; i < 30; i++) rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
// target directly BEHIND the character relative to heading 0 (facing -Z):
// lookAt at +Z behind => yaw clamps at +60° (PI/3)
for (let i = 0; i < 60; i++) {
  rig.update(1 / 60, {
    speed: 0, vy: 0, grounded: true, heading: 0,
    lookAt: { x: 0, y: 1.7, z: 10 },
  });
}
const yawBehind = j.head.rotation.y;
// target far to the side: 90° to the left of facing => clamps at -60°
for (let i = 0; i < 60; i++) {
  rig.update(1 / 60, {
    speed: 0, vy: 0, grounded: true, heading: 0,
    lookAt: { x: 10, y: 1.7, z: 0.01 },
  });
}
const yawSide = j.head.rotation.y;
ok('lookat_clamps_yaw',
  yawBehind < Math.PI / 3 + 0.05 && yawSide > -Math.PI / 3 - 0.05 &&
  Math.abs(yawBehind) <= Math.PI / 3 + 0.01 && Math.abs(yawSide) <= Math.PI / 3 + 0.01,
  'behind ' + yawBehind.toFixed(3) + ' side ' + yawSide.toFixed(3));

// Test 16: idle breathing (chest scaleY oscillates)
rig.setState('idle');
let chestMin = Infinity, chestMax = -Infinity;
for (let i = 0; i < 60 * 5; i++) {
  rig.update(1 / 60, { speed: 0, vy: 0, grounded: true, heading: 0 });
  chestMin = Math.min(chestMin, j.chest.scale.y);
  chestMax = Math.max(chestMax, j.chest.scale.y);
}
ok('idle_breathing', chestMax - chestMin > 0.01 && Math.abs(chestMax - 1) < 0.05, 'min ' + chestMin.toFixed(4) + ' max ' + chestMax.toFixed(4));

// Test 17: torso lean grows with gait speed (walk vs sprint)
rig.setState('walk');
for (let i = 0; i < 90; i++) rig.update(1 / 60, { speed: 1.4, vy: 0, grounded: true, heading: 0 });
const leanWalk = j.spine.rotation.x + j.chest.rotation.x;
rig.setState('sprint');
for (let i = 0; i < 90; i++) rig.update(1 / 60, { speed: 8.6, vy: 0, grounded: true, heading: 0 });
const leanSprint = j.spine.rotation.x + j.chest.rotation.x;
ok('lean_scales_with_speed', leanSprint > leanWalk + 0.1, 'walk ' + leanWalk.toFixed(3) + ' sprint ' + leanSprint.toFixed(3));

// Test 18: head counter-pitch (stabilization) during sprint
const headPitch = j.head.rotation.x + j.neck.rotation.x;
ok('head_counter_pitch', headPitch < 0, 'head+neck pitch ' + headPitch.toFixed(3));

// Test 19: jump pose tucks legs (upperLeg forward, big knee bend)
rig.setState('jump');
for (let i = 0; i < 30; i++) rig.update(1 / 60, { speed: 1, vy: 6, grounded: false, heading: 0 });
ok('jump_tucks_legs', j.upperLegL.rotation.x < -0.3 && j.lowerLegL.rotation.x > 0.7);

// Test 20: female palette adds ponytail
const rigF = createHumanoidRig({ palette: PALETTE, female: true });
let ponytail = null;
rigF.group.traverse((o) => { if (o.name === 'ponytail') ponytail = o; });
ok('female_ponytail', !!ponytail && ponytail.parent === rigF.joints.head);

// Test 21: dispose runs clean (geometries + materials disposed)
const scene = new Group();
scene.add(rigF.group);
const geoList = [], matList = [];
rigF.group.traverse((o) => {
  if (o.geometry) geoList.push(o.geometry);
  if (o.material) matList.push(o.material);
});
rigF.dispose();
ok('dispose_cleans_resources',
  geoList.length > 0 && matList.length > 0 &&
  geoList.every((g) => g.disposed) && matList.every((m) => m.disposed) &&
  rigF.group.parent === null);

// Test 22: scale option applied to group
const rigS = createHumanoidRig({ palette: PALETTE, scale: 1.25 });
ok('scale_applied', Math.abs(rigS.group.scale.x - 1.25) < 1e-9);
rigS.dispose();

console.log('test_humanoid_rig: ALL PASS (' + passed + ' assertions)');
process.exit(0);
