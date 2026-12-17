// ---------------------------------------------------------------------------
// core/world.js — the infinite world: pure terrain + features (v3).
//
// Same deterministic world as v2 (analytic height, 256 m macro-cells with
// hamlets/ponds/groves/meadows) plus slope queries and day/night-aware fog.
// This module is the single source of truth for placement, physics and the
// minimap. It never imports anything except THREE.
// ---------------------------------------------------------------------------

const World = {};

World.SUN_DIR = new THREE.Vector3(0.1018, 0.9938, 0.0454).normalize();
World.MACRO = 256;               // macro-cell size (m)
World.LAYOUT = {
  spawn: { x: 0, z: 30 },
  home: { x: 40, z: -20, r: 26 },   // home hamlet, cell (0,0)
};
World.CHUNK = 48;
World.CHUNK_SEG = 40;
World.CHUNK_GRID = 5;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------- noise
const seedHash = (n) => {
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const vnoise = (x, z) => {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = seedHash(xi + zi * 57), b = seedHash(xi + 1 + zi * 57);
  const c = seedHash(xi + (zi + 1) * 57), d = seedHash(xi + 1 + (zi + 1) * 57);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};
const fbm = (x, z, oct = 4) => {
  let sum = 0, amp = 1, f = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * vnoise(x * f, z * f);
    norm += amp; amp *= 0.5; f *= 2.07;
  }
  return sum / norm;
};

// ------------------------------------------------------- macro-cell features
function cellHash(cx, cz) {
  let h = Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cz | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}
function broadHeight(x, z) {
  let h = (fbm(x * 0.0031 + 1.1, z * 0.0031 + 5.5, 2) - 0.5) * 18;
  h += (fbm(x * 0.013 + 3.7, z * 0.013 + 9.2, 4) - 0.5) * 14;
  return h;
}

const featureCache = new Map();
World.cellFeature = function (cx, cz) {
  const key = cx + ',' + cz;
  let f = featureCache.get(key);
  if (f) return f;
  const jx = (cellHash(cx + 911, cz) - 0.5) * 64;
  const jz = (cellHash(cx, cz + 337) - 0.5) * 64;
  const x = cx * World.MACRO + World.MACRO / 2 + jx;
  const z = cz * World.MACRO + World.MACRO / 2 + jz;
  const h = cellHash(cx, cz);
  if (cx === 0 && cz === 0) {
    f = { kind: 'hamlet', x: World.LAYOUT.home.x, z: World.LAYOUT.home.z, r: World.LAYOUT.home.r, home: true, base: broadHeight(World.LAYOUT.home.x, World.LAYOUT.home.z) };
  } else if (h < 0.3) {
    f = { kind: 'hamlet', x, z, r: 20 + cellHash(cx + 7, cz + 3) * 10, base: broadHeight(x, z) };
  } else if (h < 0.5) {
    f = { kind: 'pond', x, z, r: 13 + cellHash(cx + 5, cz + 11) * 9 };
  } else if (h < 0.68) {
    f = { kind: 'grove', x, z, r: 26 + cellHash(cx + 2, cz + 9) * 14 };
  } else if (h < 0.74) {
    f = { kind: 'den', x, z, r: 12 };          // wolf dens (v3)
  } else {
    f = { kind: 'meadow' };
  }
  if (featureCache.size > 512) featureCache.clear();
  featureCache.set(key, f);
  return f;
};
const featureAt = (x, z) => World.cellFeature(Math.floor(x / World.MACRO), Math.floor(z / World.MACRO));

// ------------------------------------------------------------------ terrain
World.groundHeight = function (x, z) {
  let h = broadHeight(x, z);
  h += (fbm(x * 0.052 + 7.3, z * 0.052 + 1.9, 3) - 0.5) * 2.4;
  const f = featureAt(x, z);
  if (f.kind === 'hamlet') {
    const d = Math.hypot(x - f.x, z - f.z);
    const flat = 1 - smooth(f.r * 0.55, f.r, d);
    h = h * (1 - 0.92 * flat) + f.base * flat * 0.92;
  } else if (f.kind === 'pond') {
    const d = Math.hypot(x - f.x, z - f.z);
    h -= (1 - smooth(f.r * 0.5, f.r, d)) * 3.4;
  }
  return h;
};
World.groundNormal = function (x, z) {
  const e = 0.9;
  const hx = World.groundHeight(x + e, z) - World.groundHeight(x - e, z);
  const hz = World.groundHeight(x, z + e) - World.groundHeight(x, z - e);
  const n = new THREE.Vector3(-hx, 2 * e, -hz);
  return n.normalize();
};
World.slope = function (x, z) {
  const n = World.groundNormal(x, z);
  return 1 - n.y;      // 0 flat .. 1 vertical
};

// -------------------------------------------------------------------- paths
const distToSeg = (x, z, ax, az, bx, bz) => {
  const abx = bx - ax, abz = bz - az;
  const t = clamp(((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz), 0, 1);
  return Math.hypot(x - (ax + abx * t), z - (az + abz * t));
};
World.pathFactor = function (x, z) {
  const f = featureAt(x, z);
  if (f.kind !== 'hamlet') return 0;
  const d = Math.hypot(x - f.x, z - f.z);
  if (d > f.r + 26) return 0;
  const ring = Math.abs(d - f.r * 0.72);
  const r1 = distToSeg(x, z, f.x, f.z, f.x + 130, f.z - 60);
  const r2 = distToSeg(x, z, f.x, f.z, f.x - 110, f.z + 120);
  return 1 - smooth(1.5, 3.2, Math.min(ring, r1, r2));
};

// ------------------------------------------------------------------ forests
World.forestDensity = function (x, z) {
  let d = fbm(x * 0.008 + 17.3, z * 0.008 + 4.1, 3);
  const f = featureAt(x, z);
  if (f.kind === 'grove' || f.kind === 'den') {
    const dg = Math.hypot(x - f.x, z - f.z);
    d = Math.max(d, 1 - smooth(f.r * 0.35, f.r, dg));
  }
  return clamp((d - 0.45) * 2.6, 0, 1);
};

// ------------------------------------------------------- terrain rendering
const groundVert = /* glsl */`
  attribute float splat;
  varying vec2 vUv;
  varying float vSplat;
  varying vec3 vNormalW;
  varying vec3 vWorld;
  void main() {
    vUv = uv; vSplat = splat;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const groundFrag = /* glsl */`
  varying vec2 vUv;
  varying float vSplat;
  varying vec3 vNormalW;
  varying vec3 vWorld;
  uniform sampler2D grass, grassN, dirt, dirtN;
  uniform vec3 sunDir, sunColor, fogColor, cameraPos, ambient;
  uniform float fogNear, fogFar, nightDark;

  // v7 anti-tiling: cheap hash noise + dual-scale texture blend.
  // Sample at two unrelated scales and mix by large-scale noise so the
  // repetition period becomes ~600 m instead of 2 m; per-cell hue jitter
  // kills the carpet look.
  // iq's hash — uniform 0-1 distribution (the naive fract hash clusters
  // near 0.25 and starves the smoothstep thresholds)
  float hash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
    float v = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    // value noise clusters near 0.5 after interpolation: widen it
    return clamp((v - 0.5) * 1.6 + 0.5, 0.0, 1.0);
  }

  void main() {
    // world-space UVs (per-metre), scale pairs chosen coprime
    vec2 wuv = vWorld.xz;
    vec2 uvG1 = wuv * 0.42;                 // fine detail
    vec2 uvG2 = wuv * 0.071;                // macro variation (coprime-ish)
    float macro = vnoise(wuv * 0.013);      // ~77 m patches
    vec2 uvD1 = wuv * 0.21;
    vec2 uvD2 = wuv * 0.037;

    vec3 g1 = pow(texture2D(grass, uvG1).rgb, vec3(2.2));
    vec3 g2 = pow(texture2D(grass, uvG2).rgb, vec3(2.2));
    vec3 d1 = pow(texture2D(dirt, uvD1).rgb, vec3(2.2));
    vec3 d2 = pow(texture2D(dirt, uvD2).rgb, vec3(2.2));
    vec3 albedo = mix(mix(g1, g2, macro * 0.62),
                      mix(d1, d2, macro * 0.62), vSplat);

    // per-patch hue/gain jitter (subtle, breaks uniformity)
    float pj = vnoise(wuv * 0.05) - 0.5;
    albedo *= 1.0 + pj * 0.16;
    albedo.g *= 1.0 + pj * 0.05;

    // v7.1: dry-grass + clover patch fields (applied in DISPLAY space
    // after tone mapping — the Reinhard curve crushes albedo-space tints)
    // v7.2: multi-scale dry field — a 47 m single octave is bigger than
    // the whole view at spawn (one cell = one colour). Three octaves from
    // 24 m down to 6 m give patchiness at screen scale.
    float dryN = vnoise(wuv * 0.041 + 31.7) * 0.55
               + vnoise(wuv * 0.11 + 7.3) * 0.30
               + vnoise(wuv * 0.23 + 91.2) * 0.15;
    float dry = smoothstep(0.62, 0.78, dryN);
    float clover = smoothstep(0.58, 0.78, vnoise(wuv * 0.033 + 71.3));

    vec2 nuv = mix(uvG1, uvD1, vSplat);
    vec3 nmap = mix(texture2D(grassN, nuv).rgb,
                    texture2D(dirtN, nuv).rgb, vSplat) * 2.0 - 1.0;
    vec3 N = normalize(vNormalW + nmap * 0.55);
    float diff = max(dot(N, sunDir), 0.0);
    vec3 light = ambient + sunColor * (1.55 * diff);
    vec3 col = albedo * light;
    col = col / (col + 0.42);
    vec3 disp = pow(col, vec3(1.0 / 2.2));
    // display-space patch grading: LERP toward straw / deep-green colors
    // (a multiplicative tint can't shift hue green->straw; R must exceed G)
    vec3 straw = vec3(0.78, 0.66, 0.30) * (0.55 + disp.g * 0.9);
    disp = mix(disp, straw, dry * (1.0 - vSplat) * 0.62);
    vec3 cloverC = vec3(0.16, 0.38, 0.14) * (0.5 + disp.g * 1.1);
    disp = mix(disp, cloverC, clover * (1.0 - vSplat) * 0.5);
    disp *= (1.0 - nightDark);                       // night dims the ground
    float fog = smoothstep(fogNear, fogFar, distance(vWorld.xz, cameraPos.xz));
    gl_FragColor = vec4(mix(disp, fogColor, fog), 1.0);
  }`;

// createTerrain(T, getSkyState): streaming chunk ring, day/night aware.
World.createTerrain = function (T, getSkyState) {
  const group = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      grass: { value: T.grass }, grassN: { value: T.grassN },
      dirt: { value: T.dirt }, dirtN: { value: T.dirtN },
      sunDir: { value: World.SUN_DIR.clone() },
      sunColor: { value: new THREE.Color(1.0, 0.96, 0.88) },
      ambient: { value: new THREE.Color(1.30, 1.34, 1.42) },
      fogColor: { value: new THREE.Color(0.44, 0.44, 0.42) },
      cameraPos: { value: new THREE.Vector3() },
      fogNear: { value: 92 }, fogFar: { value: 138 },
      nightDark: { value: 0 },
    },
    vertexShader: groundVert,
    fragmentShader: groundFrag,
  });
  const pool = [];
  const assign = new Map();
  const C = World.CHUNK, SEG = World.CHUNK_SEG, GRID = World.CHUNK_GRID;
  for (let i = 0; i < GRID * GRID; i++) {
    const geo = new THREE.PlaneGeometry(C, C, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    geo.setAttribute('splat', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count), 1));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.cell = null;
    group.add(mesh);
    pool.push(mesh);
  }
  function rebuild(mesh) {
    const [ci, cj] = mesh.userData.cell;
    mesh.position.set(ci * C + C / 2, 0, cj * C + C / 2);
    const pos = mesh.geometry.attributes.position;
    const splat = mesh.geometry.attributes.splat;
    for (let v = 0; v < pos.count; v++) {
      const wx = pos.getX(v) + mesh.position.x;
      const wz = pos.getZ(v) + mesh.position.z;
      pos.setY(v, World.groundHeight(wx, wz));
      splat.setX(v, World.pathFactor(wx, wz));
    }
    pos.needsUpdate = true;
    splat.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
  }
  function update(x, z) {
    // day/night uniforms
    const s = getSkyState ? getSkyState() : null;
    if (s) {
      mat.uniforms.sunDir.value.copy(s.sunDir);
      mat.uniforms.sunColor.value.copy(s.sunColor);
      mat.uniforms.ambient.value.copy(s.ambient);
      mat.uniforms.fogColor.value.copy(s.fogColor);
      mat.uniforms.fogNear.value = s.fogNear;
      mat.uniforms.fogFar.value = s.fogFar;
      mat.uniforms.nightDark.value = s.nightDark !== undefined ? s.nightDark : 0;
    }
    mat.uniforms.cameraPos.value.set(x, 0, z);
    const ccx = Math.round(x / C), ccz = Math.round(z / C);
    const half = (GRID - 1) / 2;
    const wanted = new Map();
    for (let i = -half; i <= half; i++) {
      for (let j = -half; j <= half; j++) {
        wanted.set((ccx + i) + ',' + (ccz + j), [ccx + i, ccz + j]);
      }
    }
    for (const [key, mesh] of assign) {
      if (!wanted.has(key)) { assign.delete(key); mesh.userData.cell = null; mesh.visible = false; }
    }
    for (const [key, cell] of wanted) {
      if (assign.has(key)) continue;
      const mesh = pool.find((m) => m.userData.cell === null);
      if (!mesh) break;
      mesh.userData.cell = cell;
      mesh.visible = true;
      assign.set(key, mesh);
      rebuild(mesh);
    }
  }
  // v4.1: textures decode async; initial uniforms may be undefined.
  // bindTextures() re-points the sampler uniforms at the decoded textures.
  function bindTextures(T) {
    if (T.grass) mat.uniforms.grass.value = T.grass;
    if (T.grassN) mat.uniforms.grassN.value = T.grassN;
    if (T.dirt) mat.uniforms.dirt.value = T.dirt;
    if (T.dirtN) mat.uniforms.dirtN.value = T.dirtN;
  }
  bindTextures(T);

  update(World.LAYOUT.spawn.x, World.LAYOUT.spawn.z);
  return { group, update, material: mat, bindTextures };
};

// ---------------------------------------------------------------- fog helper
World.fogFor = function (timeOfDay) {
  // v4.1: clearer bright days: 105..165; dusk/dawn: pull in; night: 46..86
  const day = 0.5 - 0.5 * Math.cos(timeOfDay * Math.PI * 2);   // 1 at noon
  const night = 1 - day;
  return {
    near: 105 - 59 * night,
    far: 165 - 79 * night,
  };
};


// ---- global aliases (legacy bare names used by grass.js and friends) ----
const groundHeight = World.groundHeight;
const groundNormal = World.groundNormal;
const pathFactor = World.pathFactor;
const cellFeature = World.cellFeature;
const forestDensity = World.forestDensity;
const MACRO = World.MACRO;
const SUN_DIR = World.SUN_DIR;
const LAYOUT = World.LAYOUT;
const fogFor = World.fogFor;
const CHUNK = World.CHUNK;
const CHUNK_GRID = World.CHUNK_GRID;
