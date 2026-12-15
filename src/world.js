import * as THREE from './three.module.js';

// ---------------------------------------------------------------------------
// Infinite world: deterministic terrain + macro-cell features.
//
// The world has no bounds. Terrain is an analytic function of (x, z); every
// 256 m macro-cell deterministically hosts a feature (hamlet, pond, grove or
// open meadow) derived from a cell hash, so the same coordinates always
// produce the same world on every ride. The visible ground is a ring of
// recyclable terrain chunks that stream around the horse.
//
// Lighting is fitted to the horse's baked illumination (re/sun_fit.json):
// sun dir (0.1018, 0.9938, 0.0454), ambient 0.51, sun 0.60.
// ---------------------------------------------------------------------------

export const SUN = new THREE.Vector3(0.1018, 0.9938, 0.0454);
export const FOG_COLOR = new THREE.Color(0.44, 0.44, 0.42);   // matches the pano horizon
export const FOG_NEAR = 92;
export const FOG_FAR = 138;
export const CHUNK = 48;      // terrain chunk size (m)
export const CHUNK_SEG = 40;  // chunk grid resolution
export const CHUNK_GRID = 5;  // 5x5 chunks stream around the horse (240 m)
export const MACRO = 256;     // macro-cell size (m)

export const LAYOUT = {
  spawn: { x: 0, z: 30 },
  home: { x: 40, z: -20, r: 26 },   // the home village, cell (0,0)
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------
// Noise
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Macro-cell features: deterministic, cached.
// kind: 'hamlet' | 'pond' | 'grove' | 'meadow'
// ---------------------------------------------------------------------------
function cellHash(cx, cz) {
  let h = Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cz | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// Broad landform only (no feature terms) - used for plateau heights.
function broadHeight(x, z) {
  let h = (fbm(x * 0.0031 + 1.1, z * 0.0031 + 5.5, 2) - 0.5) * 18;
  h += (fbm(x * 0.013 + 3.7, z * 0.013 + 9.2, 4) - 0.5) * 14;
  return h;
}

const featureCache = new Map();   // "cx,cz" -> feature
export function cellFeature(cx, cz) {
  const key = cx + ',' + cz;
  let f = featureCache.get(key);
  if (f) return f;
  const jx = (cellHash(cx + 911, cz) - 0.5) * 64;
  const jz = (cellHash(cx, cz + 337) - 0.5) * 64;
  const x = cx * MACRO + MACRO / 2 + jx;
  const z = cz * MACRO + MACRO / 2 + jz;
  const h = cellHash(cx, cz);
  if (cx === 0 && cz === 0) {
    f = { kind: 'hamlet', x: LAYOUT.home.x, z: LAYOUT.home.z, r: LAYOUT.home.r, home: true, base: broadHeight(LAYOUT.home.x, LAYOUT.home.z) };
  } else if (h < 0.3) {
    f = { kind: 'hamlet', x, z, r: 20 + cellHash(cx + 7, cz + 3) * 10, base: broadHeight(x, z) };
  } else if (h < 0.5) {
    f = { kind: 'pond', x, z, r: 13 + cellHash(cx + 5, cz + 11) * 9 };
  } else if (h < 0.68) {
    f = { kind: 'grove', x, z, r: 26 + cellHash(cx + 2, cz + 9) * 14 };
  } else {
    f = { kind: 'meadow' };
  }
  if (featureCache.size > 512) featureCache.clear();
  featureCache.set(key, f);
  return f;
}

const featureAt = (x, z) => cellFeature(Math.floor(x / MACRO), Math.floor(z / MACRO));

// ---------------------------------------------------------------------------
// Terrain height - the single source of truth for everything.
// ---------------------------------------------------------------------------
export function groundHeight(x, z) {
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
}

export function groundNormal(x, z) {
  const e = 0.9;
  const hx = groundHeight(x + e, z) - groundHeight(x - e, z);
  const hz = groundHeight(x, z + e) - groundHeight(x, z - e);
  const n = new THREE.Vector3(-hx, 2 * e, -hz);
  return n.normalize();
}

// ---------------------------------------------------------------------------
// Paths: ring + radial dirt paths inside hamlet cells.
// ---------------------------------------------------------------------------
const distToSeg = (x, z, ax, az, bx, bz) => {
  const abx = bx - ax, abz = bz - az;
  const t = clamp(((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz), 0, 1);
  return Math.hypot(x - (ax + abx * t), z - (az + abz * t));
};
export function pathFactor(x, z) {
  const f = featureAt(x, z);
  if (f.kind !== 'hamlet') return 0;
  const d = Math.hypot(x - f.x, z - f.z);
  if (d > f.r + 26) return 0;
  const ring = Math.abs(d - f.r * 0.72);
  const r1 = distToSeg(x, z, f.x, f.z, f.x + 130, f.z - 60);   // two radial
  const r2 = distToSeg(x, z, f.x, f.z, f.x - 110, f.z + 120);
  const dmin = Math.min(ring, r1, r2);
  return 1 - smooth(1.5, 3.2, dmin);
}

// Forest density 0..1 (drives tree placement), groves boost it.
export function forestDensity(x, z) {
  let d = fbm(x * 0.008 + 17.3, z * 0.008 + 4.1, 3);
  const f = featureAt(x, z);
  if (f.kind === 'grove') {
    const dg = Math.hypot(x - f.x, z - f.z);
    d = Math.max(d, 1 - smooth(f.r * 0.35, f.r, dg));
  }
  return clamp((d - 0.45) * 2.6, 0, 1);
}

// ---------------------------------------------------------------------------
// Textures: AI-generated photoreal JPEGs (decoded images passed in).
// ---------------------------------------------------------------------------
export function buildWorldAssets(EMBED) {
  const T = {};
  for (const name of ['grass', 'dirt', 'bark', 'plaster', 'roof', 'leaves', 'leaves2',
    'conifer', 'hay', 'apple', 'wood', 'stone', 'fabric']) {
    T[name] = new THREE.Texture(EMBED[name]);
    T[name].wrapS = T[name].wrapT = THREE.RepeatWrapping;
    T[name].anisotropy = 8;
    T[name].colorSpace = THREE.SRGBColorSpace;
    T[name].needsUpdate = true;
  }
  T.grassN = normalFromAlbedo(T.grass.image, 1.6);
  T.dirtN = normalFromAlbedo(T.dirt.image, 2.2);
  return T;
}

// Sobel normal map from albedo luminance.
function normalFromAlbedo(img, strength) {
  const w = img.width, h = img.height;
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const d = sctx.getImageData(0, 0, w, h).data;
  const lum = (i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const out = new Uint8Array(w * h * 4);
  const at = (x, y) => lum((((y + h) % h) * w + ((x + w) % w)) * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      const i = (y * w + x) * 4;
      out[i] = (nx / l * 0.5 + 0.5) * 255;
      out[i + 1] = (ny / l * 0.5 + 0.5) * 255;
      out[i + 2] = (nz / l * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Terrain chunks: a ring of CHUNK_GRID^2 recyclable meshes streaming with
// the horse.
// ---------------------------------------------------------------------------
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
  uniform vec3 sunDir, sunColor, fogColor, cameraPos;
  uniform float fogNear, fogFar;
  void main() {
    vec2 uvG = vUv * 24.0;            // grass tile every 2 m
    vec2 uvD = vUv * 12.0;            // dirt tile every 4 m
    vec3 albedo = mix(pow(texture2D(grass, uvG).rgb, vec3(2.2)),
                      pow(texture2D(dirt, uvD).rgb, vec3(2.2)), vSplat);
    vec3 nmap = mix(texture2D(grassN, uvG).rgb, texture2D(dirtN, uvD).rgb, vSplat) * 2.0 - 1.0;
    vec3 N = normalize(vNormalW + nmap * 0.55);
    float diff = max(dot(N, sunDir), 0.0);
    vec3 col = albedo * (vec3(1.30, 1.34, 1.42) + sunColor * (1.55 * diff));
    col = col / (col + 0.42);
    vec3 disp = pow(col, vec3(1.0 / 2.2));
    float fog = smoothstep(fogNear, fogFar, distance(vWorld.xz, cameraPos.xz));
    gl_FragColor = vec4(mix(disp, fogColor, fog), 1.0);
  }`;

export function createTerrain(T) {
  const group = new THREE.Group();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      grass: { value: T.grass }, grassN: { value: T.grassN },
      dirt: { value: T.dirt }, dirtN: { value: T.dirtN },
      sunDir: { value: SUN },
      sunColor: { value: new THREE.Color(1.0, 0.96, 0.88) },
      fogColor: { value: FOG_COLOR }, cameraPos: { value: new THREE.Vector3() },
      fogNear: { value: FOG_NEAR }, fogFar: { value: FOG_FAR },
    },
    vertexShader: groundVert,
    fragmentShader: groundFrag,
  });
  const pool = [];
  const assign = new Map();     // "i,j" -> mesh
  for (let i = 0; i < CHUNK_GRID * CHUNK_GRID; i++) {
    const geo = new THREE.PlaneGeometry(CHUNK, CHUNK, CHUNK_SEG, CHUNK_SEG);
    geo.rotateX(-Math.PI / 2);
    const splat = new Float32Array(geo.attributes.position.count);
    geo.setAttribute('splat', new THREE.BufferAttribute(splat, 1));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.cell = null;
    group.add(mesh);
    pool.push(mesh);
  }

  function rebuild(mesh) {
    const [ci, cj] = mesh.userData.cell;
    mesh.position.set(ci * CHUNK + CHUNK / 2, 0, cj * CHUNK + CHUNK / 2);
    const pos = mesh.geometry.attributes.position;
    const splat = mesh.geometry.attributes.splat;
    // PlaneGeometry verts are centered on the mesh origin; terrain is
    // sampled in world space.
    for (let v = 0; v < pos.count; v++) {
      const wx = pos.getX(v) + mesh.position.x;
      const wz = pos.getZ(v) + mesh.position.z;
      pos.setY(v, groundHeight(wx, wz));
      splat.setX(v, pathFactor(wx, wz));
    }
    pos.needsUpdate = true;
    splat.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
  }

  function update(x, z) {
    mat.uniforms.cameraPos.value.set(x, 0, z);
    const ccx = Math.round(x / CHUNK), ccz = Math.round(z / CHUNK);
    const half = (CHUNK_GRID - 1) / 2;
    const wanted = new Map();
    for (let i = -half; i <= half; i++) {
      for (let j = -half; j <= half; j++) {
        wanted.set((ccx + i) + ',' + (ccz + j), [ccx + i, ccz + j]);
      }
    }
    for (const [key, mesh] of assign) {
      if (!wanted.has(key)) {
        assign.delete(key);
        mesh.userData.cell = null;
        mesh.visible = false;
      }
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
  update(LAYOUT.spawn.x, LAYOUT.spawn.z);
  return { group, update };
}

// ---------------------------------------------------------------------------
// Sky: the real pano on a giant sphere, rotated so the pano's sun sits at
// the fitted sun azimuth. Follows the camera so it never runs out.
// ---------------------------------------------------------------------------
export function buildSky(panoTexture) {
  const geo = new THREE.SphereGeometry(420, 48, 32);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { pano: { value: panoTexture }, offset: { value: 0.759 } },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vDir;
      uniform sampler2D pano;
      uniform float offset;
      void main() {
        vec3 d = normalize(vDir);
        float u = atan(d.x, -d.z) / 6.2831853 + 0.5 + offset;
        float v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
        vec3 col = texture2D(pano, vec2(fract(u), v)).rgb;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}
