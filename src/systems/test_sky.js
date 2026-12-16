// ---------------------------------------------------------------------------
// systems/test_sky.js — headless self-test for the sky v2 module.
//
// Loads sky.js into a vm context with an inline THREE stub (Vector3, Color,
// Texture, ShaderMaterial, Mesh, Group, SphereGeometry, MathUtils, the
// BackSide/depthWrite constants) and a World stub (SUN_DIR + fogFor).
// Verifies the v4 contract §4 items: phase boundaries, dayMix edges, the
// sun-arc fix (sun BELOW the horizon at midnight, high at noon, at the
// horizon at sunrise), brighter day ambient, dark night ambient, uExposure
// uniform, and the _test hook.
//
// Run: node test_sky.js   (prints 'PASS <name>' lines, exits 0 on success)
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
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
    length() { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); }
    normalize() {
      const l = this.length() || 1;
      this.x /= l; this.y /= l; this.z /= l;
      return this;
    }
    lerp(v, t) {
      this.x += (v.x - this.x) * t;
      this.y += (v.y - this.y) * t;
      this.z += (v.z - this.z) * t;
      return this;
    }
  },
  Color: class Color {
    constructor(r = 1, g = 1, b = 1) {
      if (typeof r === 'number') { this.r = r; this.g = g; this.b = b; }
      else if (r && typeof r === 'object') { this.r = r.r; this.g = r.g; this.b = r.b; }
    }
    set(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
    setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
    copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
    clone() { return new Color(this.r, this.g, this.b); }
    lerp(c, t) {
      this.r += (c.r - this.r) * t;
      this.g += (c.g - this.g) * t;
      this.b += (c.b - this.b) * t;
      return this;
    }
  },
  Texture: class Texture {
    constructor(img) { this.image = img; this.colorSpace = null; }
  },
  ShaderMaterial: class ShaderMaterial {
    constructor(o) {
      this.uniforms = o.uniforms || {};
      this.vertexShader = o.vertexShader || '';
      this.fragmentShader = o.fragmentShader || '';
      this.side = o.side;
      this.depthWrite = o.depthWrite;
      this.transparent = !!o.transparent;
    }
  },
  Mesh: class Mesh {
    constructor(geo, mat) {
      this.geometry = geo; this.material = mat;
      this.position = new THREE.Vector3();
      this.rotation = { x: 0, y: 0, z: 0 };
      this.scale = new THREE.Vector3(1, 1, 1);
      this.visible = true;
      this.frustumCulled = true;
      this.renderOrder = 0;
    }
  },
  Group: class Group {
    constructor() { this.children = []; }
    add(...o) { this.children.push(...o); return this; }
  },
  SphereGeometry: class SphereGeometry { constructor() {} },
  MathUtils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) },
  BackSide: 1,
  FrontSide: 0,
  DoubleSide: 2,
  SRGBColorSpace: 'srgb',
};

// World stub: SUN_DIR + a fogFor matching core/world.js (day 96/150,
// night 40/80 — v2 raised the day fog distances).
const World = {
  SUN_DIR: new THREE.Vector3(0.1018, 0.9938, 0.0454).normalize(),
  fogFor(tod) {
    const day = 0.5 - 0.5 * Math.cos(tod * Math.PI * 2);
    const night = 1 - day;
    return { near: 96 - 56 * night, far: 150 - 70 * night };
  },
};

// ------------------------------------------------------------- load sky
const src = fs.readFileSync(path.join(__dirname, 'sky.js'), 'utf8')
  .replace(/^export\s+/gm, '');
const ctx = { THREE, World, console };
vm.createContext(ctx);
vm.runInContext(src, ctx);

const sky = ctx.createSky(new THREE.Texture({ width: 4, height: 4 }));
const T = sky._test;

// ------------------------------------------------------------- harness
let passCount = 0, failCount = 0;
function check(name, cond, detail) {
  if (cond) { passCount++; console.log('PASS ' + name); }
  else { failCount++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;

// ------------------------------------------------------------ assertions
// 1. public API shape
check('api: mesh/update/state exposed',
  !!sky.mesh && typeof sky.update === 'function' && !!sky.state);
check('api: _test hook exposed with all helpers',
  !!T && ['phaseFor', 'dayMixFor', 'warmFor', 'sunDirFor', 'moonDirFor']
    .every((k) => typeof T[k] === 'function'));

// 2. phase boundaries (dawn 0.20-0.30, day 0.30-0.70, dusk 0.70-0.80)
check('phaseFor boundaries',
  T.phaseFor(0.19) === 'night' && T.phaseFor(0.20) === 'dawn' &&
  T.phaseFor(0.299) === 'dawn' && T.phaseFor(0.30) === 'day' &&
  T.phaseFor(0.50) === 'day' && T.phaseFor(0.699) === 'day' &&
  T.phaseFor(0.70) === 'dusk' && T.phaseFor(0.799) === 'dusk' &&
  T.phaseFor(0.80) === 'night' && T.phaseFor(0.0) === 'night' &&
  T.phaseFor(1.0) === 'night');

// 3. dayMix: noon 1, midnight 0, phase edges ~0.25/0.75 mid
check('dayMixFor noon=1 midnight=0',
  T.dayMixFor(0.5) === 1 && T.dayMixFor(0.0) === 0);
check('dayMixFor edges 0.25/0.75 are mid',
  near(T.dayMixFor(0.25), 0.5, 0.01) && near(T.dayMixFor(0.75), 0.5, 0.01));

// 4. warm peaks at sunrise/sunset
check('warmFor peaks at 0.25/0.75, zero at noon/midnight',
  T.warmFor(0.25) === 1 && T.warmFor(0.75) === 1 &&
  T.warmFor(0.5) === 0 && T.warmFor(0.0) === 0);

// 5. THE SUN ARC FIX: v3 parked the sun at the horizon all night.
//    v2: negative elevation at midnight, high at noon.
const midnightSun = T.sunDirFor(0.0);
const noonSun = T.sunDirFor(0.5);
const sunriseSun = T.sunDirFor(0.25);
const sunsetSun = T.sunDirFor(0.75);
check('sunDirFor(0.0).y < 0 — sun BELOW horizon at midnight (v3 bug fixed)',
  midnightSun.y < 0, 'got y=' + midnightSun.y);
check('sunDirFor(0.5).y > 0.9 — sun high at noon',
  noonSun.y > 0.9, 'got y=' + noonSun.y);
check('sunDirFor(0.25).y in [0.02,0.1] — horizon at sunrise',
  sunriseSun.y >= 0.02 && sunriseSun.y <= 0.1, 'got y=' + sunriseSun.y);
check('sunDirFor(0.75).y in [0.02,0.1] — horizon at sunset',
  sunsetSun.y >= 0.02 && sunsetSun.y <= 0.1, 'got y=' + sunsetSun.y);
check('sun azimuth sweeps east->west (sunrise.x < noon.x is fine, sunset differs from sunrise)',
  !(near(sunriseSun.x, sunsetSun.x, 1e-3) && near(sunriseSun.z, sunsetSun.z, 1e-3)));

// 6. sun path continuity: no jump between 0.749 (day) and 0.751 (night)
const a75 = T.sunDirFor(0.749), b75 = T.sunDirFor(0.751);
const jump = Math.hypot(a75.x - b75.x, a75.y - b75.y, a75.z - b75.z);
check('sunDirFor continuous across the 0.75 day/night sine crossover',
  jump < 0.05, 'jump=' + jump);

// 7. moon: normalized, above horizon at midnight
const moon = T.moonDirFor(0.0);
check('moonDirFor(0.0) normalized and elevated',
  near(moon.length(), 1, 1e-6) && moon.y > 0.1,
  'len=' + moon.length() + ' y=' + moon.y);

// 8. uExposure uniform exists, default 1.0
const uni = sky.mesh.material.uniforms;
check('uExposure uniform exists and defaults to 1.0',
  !!uni.uExposure && uni.uExposure.value === 1.0);

// 9. update(0.5) converges to a bright day ambient (> 1.4 all channels)
for (let i = 0; i < 200; i++) sky.update(0.5);
const amb = sky.state.ambient;
check('update(0.5) ambient bright day > (1.4,1.4,1.4)',
  amb.r > 1.4 && amb.g > 1.4 && amb.b > 1.4,
  'got (' + amb.r.toFixed(3) + ',' + amb.g.toFixed(3) + ',' + amb.b.toFixed(3) + ')');
check('update(0.5) sunColor bright (~1.15x v3)',
  sky.state.sunColor.r > 1.0);

// 10. update(0.0) converges to a dark night ambient (< 0.4 all channels)
for (let i = 0; i < 200; i++) sky.update(0.0);
const ambN = sky.state.ambient;
check('update(0.0) ambient dark night < 0.4 all channels',
  ambN.r < 0.4 && ambN.g < 0.4 && ambN.b < 0.4,
  'got (' + ambN.r.toFixed(3) + ',' + ambN.g.toFixed(3) + ',' + ambN.b.toFixed(3) + ')');
check('update(0.0) nightDark > 0.5 (night stays dark for gameplay)',
  sky.state.nightDark > 0.5 && sky.state.phase === 'night');

// 11. fog distances follow the v2 day keyframes (96/150 local curve)
for (let i = 0; i < 200; i++) sky.update(0.5);
check('update(0.5) fog near/far near the 96/150 day keyframes',
  near(sky.state.fogNear, 96, 2) && near(sky.state.fogFar, 150, 2),
  'got ' + sky.state.fogNear.toFixed(1) + '/' + sky.state.fogFar.toFixed(1));

// 12. shader contains the v2 upgrades
const frag = sky.mesh.material.fragmentShader;
check('shader has directional dawn/dusk glow + horizon star fade + moon craters',
  frag.includes('towardSun') && frag.includes('smoothstep(0.0, 0.15, d.y)') &&
  frag.includes('crater'));
check('shader star threshold raised to 0.9968',
  frag.includes('0.9968') && !frag.includes('0.9975,'));

// ------------------------------------------------------------------ exit
if (failCount > 0) {
  console.log('test_sky: ' + failCount + ' FAILED, ' + passCount + ' passed');
  process.exit(1);
}
console.log('test_sky: ALL PASS (' + passCount + ' assertions)');
process.exit(0);
