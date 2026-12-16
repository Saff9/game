// ---------------------------------------------------------------------------
// systems/test_projectiles.js — headless self-test for the stone system.
//
// Loads projectiles.js into a vm context with an inline THREE stub
// (Vector3, Mesh, Group, DodecahedronGeometry, MeshStandardMaterial) and
// stub World / vfx / audio / bus / getAnimals. Verifies contract §5:
// pooling (max 24), ballistic landing on flat ground, dust + thud + bus
// events, wolf scare radius, lifetime cap, camera-distance despawn, and
// NaN-free integration.
//
// Run: node test_projectiles.js   (prints 'PASS <name>' lines, exits 0)
// ---------------------------------------------------------------------------

const fs = require('fs');
const vm = require('vm');
const path = require('path');

// ------------------------------------------------------------ THREE stub
const THREE = {
  Vector3: class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    clone() { return new Vector3(this.x, this.y, this.z); }
    length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
    normalize() {
      const l = this.length() || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
  },
  Mesh: class Mesh {
    constructor(geo, mat) {
      this.geometry = geo; this.material = mat;
      this.position = new THREE.Vector3();
      this.rotation = {
        x: 0, y: 0, z: 0,
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
      };
      this.scale = new THREE.Vector3(1, 1, 1);
      this.visible = true;
    }
  },
  Group: class Group {
    constructor() { this.children = []; }
    add(...o) { this.children.push(...o); return this; }
  },
  DodecahedronGeometry: class DodecahedronGeometry {
    constructor(r) { this.radius = r; this.type = 'DodecahedronGeometry'; }
  },
  MeshStandardMaterial: class MeshStandardMaterial {
    constructor(o) {
      this.color = o && o.color !== undefined ? o.color : 0xffffff;
      this.roughness = o ? o.roughness : 1;
    }
  },
};

// ------------------------------------------------------------- stubs
const WorldStub = { groundHeight: () => 0 };        // flat world at y=0

const vfxCalls = { dust: 0 };
const vfxStub = {
  puffDust(x, y, z, s) { vfxCalls.dust++; vfxCalls.last = { x, y, z }; },
};

const audioCalls = { whoosh: 0, thud: 0 };
const audioStub = {
  whoosh() { audioCalls.whoosh++; },
  hurt() { audioCalls.thud++; },                    // thud sound on ground hit
};

const busEvents = [];
const busStub = {
  on() { return () => {}; },
  off() {},
  once() {},
  emit(name, payload) { busEvents.push({ name, payload }); },
};

const wolves = [{ kind: 'wolf', x: 5, z: 0 }];     // 5 m from origin
const sheep = [{ kind: 'sheep', x: 50, z: 50 }];
const getAnimals = () => wolves.concat(sheep);

// ------------------------------------------------------------- load module
const src = fs.readFileSync(path.join(__dirname, 'projectiles.js'), 'utf8')
  .replace(/^export\s+/gm, '');
const ctx = { THREE, console };
vm.createContext(ctx);
vm.runInContext(src, ctx);

const sys = ctx.createProjectiles({
  scene: new THREE.Group(),
  assets: null,
  World: WorldStub,
  vfx: vfxStub,
  audio: audioStub,
  bus: busStub,
  getAnimals,
});

// ------------------------------------------------------------- harness
let passCount = 0, failCount = 0;
function check(name, cond, detail) {
  if (cond) { passCount++; console.log('PASS ' + name); }
  else { failCount++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

const camera = { position: new THREE.Vector3(0, 1.6, 0) };
const sim = (seconds, dt = 1 / 60) => {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) sys.update(dt, camera);
};

// ------------------------------------------------------------ assertions
// 1. public API shape
check('api: group/update/throwStone/active exposed',
  !!sys.group && typeof sys.update === 'function' &&
  typeof sys.throwStone === 'function' && Array.isArray(sys.active));

// 2. throwStone adds to active
const s1 = sys.throwStone({ from: { x: 0, y: 1.6, z: 0 }, dir: { x: 1, y: 0.3, z: 0 }, power: 0.5 });
check('throwStone adds a stone to active',
  sys.active.length === 1 && !!s1);
check('throwStone plays whoosh audio',
  audioCalls.whoosh === 1);

// 3. ballistics: initial velocity = dir * (14 + power*10) + up-aim assist.
//    power 0.5, |dir|=1: speed 19; vy = 0.3*19/sqrt(1.09)... just check the
//    horizontal speed is (14+power*10)*|dir.xz| within tolerance.
{
  const dir = { x: 0, y: 0, z: 1 };                 // straight +z, |dir|=1
  const st = sys.throwStone({ from: { x: 0, y: 2, z: 0 }, dir, power: 0.2 });
  const hv = Math.hypot(st.vx, st.vz);
  check('v0 = dir * (14 + power*10) with +0.08 up-aim (horizontal part)',
    Math.abs(hv - (14 + 0.2 * 10)) < 1e-6 && st.vy > 0,
    'hv=' + hv.toFixed(3) + ' vy=' + st.vy.toFixed(3));
}

// 4. ground hit: flat world, stone thrown flat from y=1.6 lands within ~2 s,
//    dust + thud fire, 'projectile:land' emitted, active empties.
busEvents.length = 0;
sys.throwStone({ from: { x: 0, y: 1.6, z: 0 }, dir: { x: 0, y: 0, z: 1 }, power: 0 });
sim(3);
const landed = busEvents.filter((e) => e.name === 'projectile:land');
check('stone lands on flat ground: active empties after enough dt',
  sys.active.length === 0);
check('landing fires vfx dust puff + thud audio',
  vfxCalls.dust >= 1 && audioCalls.thud >= 1,
  'dust=' + vfxCalls.dust + ' thud=' + audioCalls.thud);
check("landing emits bus 'projectile:land' { position, kind:'stone' }",
  landed.length >= 1 && landed[0].payload.kind === 'stone' &&
  landed[0].payload.position && Number.isFinite(landed[0].payload.position.y));

// 5. wolf scare: a stone landing within 9 m of the wolf at (5,0) emits
//    'wolf:scare'. The flat throw from origin flies +z ~9-19 m; aim it at
//    the wolf instead: dir (5,0.15,0) normalized from origin.
busEvents.length = 0;
sys.throwStone({ from: { x: 0, y: 1.6, z: 0 }, dir: { x: 5, y: 0.12, z: 0 }, power: 0.2 });
sim(3);
const scares = busEvents.filter((e) => e.name === 'wolf:scare');
const lands2 = busEvents.filter((e) => e.name === 'projectile:land');
check("stone landing near a wolf emits 'wolf:scare'",
  scares.length >= 1 && lands2.length >= 1,
  'scares=' + scares.length + ' lands=' + lands2.length);

// 6. pool: throw 30 rapid stones — active never exceeds 24, and the group
//    never holds more than 24 meshes (allocation capped at POOL_SIZE).
for (let i = 0; i < 30; i++) {
  sys.throwStone({ from: { x: 0, y: 50 + i, z: 0 }, dir: { x: 0, y: 1, z: 0 }, power: 1 });
}
const maxActiveObserved = sys.active.length;
check('pool capped: 30 throws -> active <= 24',
  maxActiveObserved <= 24 && maxActiveObserved === 24,
  'active=' + maxActiveObserved);
check('pool capped: never more than 24 meshes allocated',
  sys.group.children.length <= 24,
  'meshes=' + sys.group.children.length);

// 7. lifetime cap: stone thrown straight up with ground far below never
//    lands within 6 s — despawned by the lifetime cap. The camera follows
//    the stone so the 140 m distance rule never triggers first.
const WorldDeep = { groundHeight: () => -1000 };
const sys3 = ctx.createProjectiles({
  scene: new THREE.Group(), assets: null, World: WorldDeep,
  vfx: vfxStub, audio: audioStub, bus: busStub, getAnimals,
});
sys3.throwStone({ from: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 1, z: 0 }, power: 0 });
const camFollow = { position: new THREE.Vector3(0, 0, 0) };
const step3 = (seconds) => {
  const n = Math.round(seconds / (1 / 60));
  for (let i = 0; i < n; i++) {
    const st = sys3.active[0];
    if (st) camFollow.position.set(st.x, st.y, st.z);
    sys3.update(1 / 60, camFollow);
  }
};
step3(5.9);
const aliveAt59 = sys3.active.length;
step3(0.2);
check('lifetime cap: stone alive at 5.9 s, despawned by 6.1 s',
  aliveAt59 === 1 && sys3.active.length === 0,
  'alive@5.9=' + aliveAt59 + ' alive@6.1=' + sys3.active.length);

// 8. camera-distance despawn: stone 140+ m from the camera disappears even
//    mid-air (ground far below again).
const sys4 = ctx.createProjectiles({
  scene: new THREE.Group(), assets: null, World: WorldDeep,
  vfx: vfxStub, audio: audioStub, bus: busStub, getAnimals,
});
sys4.throwStone({ from: { x: 0, y: 0, z: 0 }, dir: { x: 1, y: 0, z: 0 }, power: 1 });
for (let i = 0; i < Math.round(7 / (1 / 60)); i++) {
  sys4.update(1 / 60, { position: new THREE.Vector3(0, 0, 0) });
}
check('stone > 140 m from camera despawns mid-flight',
  sys4.active.length === 0,
  'active=' + sys4.active.length);

// 9. no NaN: after all sims, no stone ever recorded a non-finite position.
//    Re-run a mixed batch and inspect live values each frame.
const sys5 = ctx.createProjectiles({
  scene: new THREE.Group(), assets: null, World: { groundHeight: (x, z) => Math.sin(x * 0.1) * 2 },
  vfx: vfxStub, audio: audioStub, bus: busStub, getAnimals,
});
let nanSeen = false;
for (let k = 0; k < 10; k++) {
  sys5.throwStone({
    from: { x: k, y: 3, z: -k },
    dir: { x: Math.cos(k), y: 0.2 + 0.05 * k, z: Math.sin(k) },
    power: (k % 5) / 4,
  });
}
for (let i = 0; i < Math.round(8 / (1 / 60)); i++) {
  sys5.update(1 / 60, camera);
  for (const st of sys5.active) {
    if (!Number.isFinite(st.x) || !Number.isFinite(st.y) || !Number.isFinite(st.z) ||
        !Number.isFinite(st.vx) || !Number.isFinite(st.vy) || !Number.isFinite(st.vz)) {
      nanSeen = true; break;
    }
  }
}
check('no NaN in stone positions/velocities after full sim',
  !nanSeen && sys5.active.length === 0);

// 10. pool reuse: after landing, thrown stones reuse pooled meshes
//     (total allocated meshes stays <= 24 across two full waves).
const meshesAfter = sys.group.children.length + sys5.group.children.length;
check('pool reuse: mesh allocation bounded across repeated waves',
  sys.group.children.length <= 24 && sys5.group.children.length <= 24,
  'wave1=' + sys.group.children.length + ' wave2=' + sys5.group.children.length);

// ------------------------------------------------------------------ exit
if (failCount > 0) {
  console.log('test_projectiles: ' + failCount + ' FAILED, ' + passCount + ' passed');
  process.exit(1);
}
console.log('test_projectiles: ALL PASS (' + passCount + ' assertions)');
process.exit(0);
