
// ---------------------------------------------------------------------------
// Instanced grass: ~28k crossed cards with per-blade colour variation and
// wind in the vertex shader. Cards fade out on dirt paths and inside the
// pond. Density falls off with distance from the horse; a ring allocator
// keeps the instance buffer small while coverage follows the rider.
// ---------------------------------------------------------------------------

const rng = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
};

export function createGrass(T, scene) {
  const CAP = 26000;
  const bladeH = 0.42;
  // One crossed pair (2 quads) per instance via a 4-vertex geometry trick:
  // use a single plane but rotate half the instances 90 deg.
  const geo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(0.34, bladeH, 1, 2);
  quad.translate(0, bladeH / 2, 0);
  geo.index = quad.index;
  geo.attributes.position = quad.attributes.position;
  geo.attributes.uv = quad.attributes.uv;
  geo.instanceCount = 0;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

  const aRoot = new Float32Array(CAP * 3);   // world root position
  const aRand = new Float32Array(CAP * 3);   // phase, height scale, colour shift
  const aWind = new Float32Array(CAP);       // wind weight (path/pond aware)
  geo.setAttribute('aRoot', new THREE.InstancedBufferAttribute(aRoot, 3));
  geo.setAttribute('aRand', new THREE.InstancedBufferAttribute(aRand, 3));
  geo.setAttribute('aWind', new THREE.InstancedBufferAttribute(aWind, 1));

  const mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      map: { value: T.grass },
      grassN: { value: T.grassN },
      uTime: { value: 0 },
      uSun: { value: new THREE.Vector3(0.1018, 0.9938, 0.0454) },
      uHorse: { value: new THREE.Vector3(0, 0, 30) },
    },
    vertexShader: /* glsl */`
      attribute vec3 aRoot;
      attribute vec3 aRand;
      attribute float aWind;
      uniform float uTime;
      uniform vec3 uHorse;
      varying vec2 vUv;
      varying float vShade;
      varying vec3 vTint;
      float vhash(vec2 p) {
        return fract(sin(dot(floor(p), vec2(127.1, 311.7))) * 43758.5453);
      }
      float vnoise2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = vhash(i), b = vhash(i + vec2(1.0, 0.0));
        float c = vhash(i + vec2(0.0, 1.0)), d = vhash(i + vec2(1.0, 1.0));
        float v = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        return clamp((v - 0.5) * 1.6 + 0.5, 0.0, 1.0);
      }
      void main() {
        vUv = uv;
        float hscale = aRand.y;
        float phase = aRand.x;
        // wind: two travelling waves, stronger toward the tip
        float h = uv.y;
        float sway = sin(uTime * 1.9 + phase + aRoot.x * 0.35 + aRoot.z * 0.22) * 0.5
                   + sin(uTime * 3.7 + phase * 1.7) * 0.22;
        sway *= aWind * h * h;
        vec3 p = aRoot + position * vec3(1.0, hscale, 1.0);
        p.x += sway * 0.16;
        p.z += sway * 0.1;
        // part around the horse's legs
        vec2 d = p.xz - uHorse.xz;
        float dist = length(d);
        vec2 dir = dist > 0.0001 ? d / dist : vec2(0.0, 1.0);
        float push = smoothstep(0.75, 0.0, dist) * 0.34;
        p.xz += dir * push * h;
        // camera-facing tilt for coverage: none needed, cards are crossed
        vShade = 0.55 + 0.45 * h;                       // tip lighter
        // multi-octave dry field matching the terrain shader (0.041 base)
        float gv1 = vnoise2(aRoot.xz * 0.041 + 31.7);
        float gv2 = vnoise2(aRoot.xz * 0.11 + 7.3);
        float gv3 = vnoise2(aRoot.xz * 0.23 + 91.2);
        float dryN = gv1 * 0.55 + gv2 * 0.30 + gv3 * 0.15;
        float dryP = smoothstep(0.62, 0.78, dryN);
        // per-blade jitter so patch edges aren't hard
        dryP = clamp(dryP + (aRand.z - 0.5) * 0.35, 0.0, 1.0);
        // lerp blade albedo toward straw (R>G) for a real hue shift
        vec3 baseTint = mix(vec3(0.94, 1.02, 0.80), vec3(1.95, 1.55, 0.45), dryP);
        vTint = baseTint * (0.85 + aRand.z * 0.3);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D map;
      uniform vec3 uSun;
      varying vec2 vUv;
      varying float vShade;
      varying vec3 vTint;
      void main() {
        // sample a horizontal slice of the grass texture for colour
        vec3 tex = pow(texture2D(map, vec2(vUv.x, fract(vUv.y * 0.25 + 0.38))).rgb, vec3(2.2));
        float edge = smoothstep(0.0, 0.28, vUv.x) * smoothstep(1.0, 0.72, vUv.x);
        float tip = smoothstep(0.0, 0.18, vUv.y);
        float a = edge * tip;
        if (a < 0.35) discard;
        vec3 col = tex * vTint * vShade * 2.6;
        col = col / (col + 0.42);
        gl_FragColor = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.receiveShadow = true;      // v7: blades take tree/char shadows
  if (scene) scene.add(mesh);    // v7 fix: the mesh was built but never
                                 // attached — grass never rendered

  // ---- ring allocator: fill cells around the horse --------------------
  const CELL = 1.9;                       // metres per cell
  const radius = 34;                      // grass ring radius
  const rand = rng(424242);
  const slots = new Map();                // cellKey -> array of instance ids
  const free = [];                        // recycled instance ids
  let live = 0;                           // instances in use

  function key(cx, cz) { return cx * 100003 + cz; }

  function release(i) {
    aRoot[3 * i + 1] = -100;              // park underground
    free.push(i);
  }

  function acquire() {
    return free.length ? free.pop() : live < CAP ? live++ : -1;
  }

  function refill(cx, cz) {
    const n = Math.ceil(radius / CELL);
    // release cells that left the ring
    for (const [k, ids] of slots) {
      const gx = Math.round(k / 100003), gz = k - gx * 100003;
      if (Math.abs(gx - cx) <= n && Math.abs(gz - cz) <= n &&
          (gx - cx) * (gx - cx) + (gz - cz) * (gz - cz) <= n * n) continue;
      for (const i of ids) release(i);
      slots.delete(k);
    }
    // populate new cells
    for (let iz = -n; iz <= n; iz++) {
      for (let ix = -n; ix <= n; ix++) {
        if (ix * ix + iz * iz > n * n) continue;
        const gx = cx + ix, gz = cz + iz;
        const k = key(gx, gz);
        if (slots.has(k)) continue;
        const ids = [];
        const wx = gx * CELL, wz = gz * CELL;
        const path = pathFactor(wx, wz);
        // no grass inside ponds; sparse inside hamlets (yards + lanes)
        const f = cellFeature(Math.floor(wx / MACRO), Math.floor(wz / MACRO));
        let density = 1;
        if (f.kind === 'pond' && Math.hypot(wx - f.x, wz - f.z) < f.r * 0.95) density = 0;
        else if (f.kind === 'hamlet' && Math.hypot(wx - f.x, wz - f.z) < f.r * 0.8) density = 0;
        else if (path > 0.4) density = 0;
        if (density === 0) {
          slots.set(k, ids);              // remember empty so we don't retry
          continue;
        }
        // v7: 3 blades per cell with stronger scale/rotation variety —
        // breaks the visible grid pattern
        for (let b = 0; b < 3; b++) {
          const i = acquire();
          if (i < 0) break;
          ids.push(i);
          const bx = wx + (rand() - 0.5) * CELL * 1.15;
          const bz = wz + (rand() - 0.5) * CELL * 1.15;
          aRoot[3 * i] = bx; aRoot[3 * i + 1] = groundHeight(bx, bz); aRoot[3 * i + 2] = bz;
          aRand[3 * i] = rand() * 6.283;
          aRand[3 * i + 1] = 0.45 + rand() * 1.15;   // wider height range
          aRand[3 * i + 2] = rand();
          aWind[i] = (1 - path * 0.85) * (0.6 + rand() * 0.4);
        }
        slots.set(k, ids);
      }
    }
    geo.instanceCount = live;
    geo.attributes.aRoot.needsUpdate = true;
    geo.attributes.aRand.needsUpdate = true;
    geo.attributes.aWind.needsUpdate = true;
  }

  let lastCell = null;
  function update(x, z, t) {
    mat.uniforms.uTime.value = t;
    mat.uniforms.uHorse.value.set(x, 0, z);
    const cx = Math.round(x / CELL), cz = Math.round(z / CELL);
    if (lastCell === null || cx !== lastCell[0] || cz !== lastCell[1]) {
      refill(cx, cz);
      lastCell = [cx, cz];
    }
  }
  // initial fill at spawn
  refill(Math.round(LAYOUT.spawn.x / CELL), Math.round(LAYOUT.spawn.z / CELL));
  lastCell = [Math.round(LAYOUT.spawn.x / CELL), Math.round(LAYOUT.spawn.z / CELL)];

  // v4.1: textures decode async — re-point the sampler once they exist.
  function bindTextures(T) {
    if (T.grass) mat.uniforms.map.value = T.grass;
  }
  bindTextures(T);
  return { mesh, update, bindTextures };
}
