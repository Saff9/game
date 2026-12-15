// ---------------------------------------------------------------------------
// systems/sky.js — pano sky sphere evolved into a full day/night cycle.
//
// v2 sampled the hills pano photo directly. v3 keeps that pano as the day
// sky and blends it: warm orange/purple at dawn/dusk, a deep blue-black
// gradient with procedural hash stars and a soft moon disc at night, and a
// sun-disc glow riding the pano during the day.
//
// The game adds `mesh` to the scene and moves it to the camera each frame;
// this module only owns the shader + the smoothly-lerped `state` object
// that terrain/fog/props read every frame (World.createTerrain consumes it
// via `getSkyState`).
//
// timeOfDay 0..1: 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset.
// No imports — THREE and World are globals in the bundled classic script.
// ---------------------------------------------------------------------------

function createSky(panoTexture) {
  // ------------------------------------------------------------ shader
  const uniforms = {
    pano: { value: panoTexture },
    uTime: { value: 0 },                 // seconds; drives star twinkle
    uDayMix: { value: 1 },               // 0..1 how "day" the sky looks
    uDawnDusk: { value: 0 },             // 0..1 warm dawn/dusk tint
    uSunDir: { value: new THREE.Vector3(0.1018, 0.9938, 0.0454).normalize() },
    uMoonDir: { value: new THREE.Vector3(-0.1018, 0.55, -0.0454).normalize() },
  };
  const skyVert = /* glsl */`
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
    }`;
  const skyFrag = /* glsl */`
    varying vec3 vDir;
    uniform sampler2D pano;
    uniform float uTime, uDayMix, uDawnDusk;
    uniform vec3 uSunDir, uMoonDir;

    float hash21(vec2 p) {
      p = fract(p * vec2(234.34, 435.345));
      p += dot(p, p + 34.23);
      return fract(p.x * p.y);
    }

    void main() {
      vec3 d = normalize(vDir);

      // ---- day sky: the real pano photo (sRGB-ish passthrough, as v2)
      float u = atan(d.x, -d.z) / 6.2831853 + 0.5 + 0.759;
      float v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
      vec3 day = texture2D(pano, vec2(fract(u), v)).rgb;

      // sun disc + glow on the pano during daytime
      float sd = max(dot(d, normalize(uSunDir)), 0.0);
      float disc = smoothstep(0.9993, 0.9997, sd);
      float glow = pow(sd, 180.0) * 0.55 + pow(sd, 12.0) * 0.18;
      day += (vec3(1.0, 0.92, 0.78) * (disc * 2.2 + glow)) * uDayMix;

      // ---- dawn/dusk: blend the pano toward warm orange/purple
      float h = clamp(d.y, 0.0, 1.0);                     // horizon factor
      vec3 warmLo = vec3(0.62, 0.36, 0.22);               // orange at horizon
      vec3 warmHi = vec3(0.30, 0.24, 0.42);               // purple up high
      vec3 warm = mix(warmLo, warmHi, smoothstep(0.0, 0.55, h));
      day = mix(day, warm, uDawnDusk * (0.55 + 0.45 * (1.0 - h)));

      // ---- night: deep blue-black gradient
      vec3 nightLo = vec3(0.055, 0.075, 0.14);
      vec3 nightHi = vec3(0.012, 0.018, 0.05);
      vec3 night = mix(nightLo, nightHi, smoothstep(-0.05, 0.6, d.y));

      // ---- procedural stars: hash grid on the view direction
      vec3 sd3 = d / max(abs(d.y) + 0.65, 0.001);         // reduce pole pinch
      vec2 sp = floor(sd3.xz * 300.0);
      float star = step(0.9975, hash21(sp));
      vec2 fp = fract(sd3.xz * 300.0) - 0.5;
      star *= 1.0 - smoothstep(0.06, 0.5, length(fp));    // round dots
      float tw = 0.6 + 0.4 * sin(uTime * 2.2 + hash21(sp + 7.7) * 40.0);
      night += vec3(0.9, 0.93, 1.0) * star * tw * 1.15 * (1.0 - uDayMix);

      // ---- moon: soft disc at moonDir
      float md = max(dot(d, normalize(uMoonDir)), 0.0);
      float mdisc = smoothstep(0.99955, 0.99985, md);
      float mglow = pow(md, 380.0) * 0.4 + pow(md, 30.0) * 0.10;
      night += vec3(0.82, 0.86, 0.95) * (mdisc * 1.35 + mglow) * (1.0 - uDayMix);

      // ---- compose: day <-> night (dawn tint already folded into day)
      vec3 col = mix(night, day, uDayMix);
      gl_FragColor = vec4(col, 1.0);
    }`;

  const geo = new THREE.SphereGeometry(440, 48, 32);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms,
    vertexShader: skyVert,
    fragmentShader: skyFrag,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;

  // ------------------------------------------------------------- state
  // Everything downstream (terrain uniforms, fog, props, registry) reads
  // this one object; fields are lerped in place so there is never a pop.
  const state = {
    sunDir: new THREE.Vector3().copy(World.SUN_DIR),
    skyTint: new THREE.Color(1, 1, 1),
    fogColor: new THREE.Color(0.44, 0.44, 0.42),
    fogNear: 92,
    fogFar: 138,
    ambient: new THREE.Color(1.30, 1.34, 1.42),
    sunColor: new THREE.Color(1.0, 0.96, 0.88),
    starAlpha: 0,
    moonDir: new THREE.Vector3(-0.1018, 0.55, -0.0454).normalize(),
    nightDark: 0,
    phase: 'day',
  };

  // Keyframe palette (values from the v3 spec).
  const NOON_SUN = World.SUN_DIR ? World.SUN_DIR.clone() : new THREE.Vector3(0.1018, 0.9938, 0.0454).normalize();
  const HORIZON_SUN = new THREE.Vector3(NOON_SUN.x, 0, NOON_SUN.z).normalize().setY(0.06).normalize();
  const MOON_HIGH = new THREE.Vector3(-NOON_SUN.x, 0.62, -NOON_SUN.z).normalize();

  const COL = {
    fogDay: new THREE.Color(0.44, 0.44, 0.42),
    fogWarm: new THREE.Color(0.55, 0.38, 0.30),
    fogNight: new THREE.Color(0.05, 0.06, 0.10),
    ambDay: new THREE.Color(1.30, 1.34, 1.42),
    ambNight: new THREE.Color(0.28, 0.30, 0.42),
    sunDay: new THREE.Color(1.0, 0.96, 0.88),
    sunWarm: new THREE.Color(1.0, 0.62, 0.35),
    sunNight: new THREE.Color(0.08, 0.09, 0.14),
    tintDay: new THREE.Color(1, 1, 1),
    tintWarm: new THREE.Color(1.0, 0.78, 0.62),
    tintNight: new THREE.Color(0.55, 0.62, 0.9),
  };

  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const smooth01 = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const lerp = (a, b, t) => a + (b - a) * t;

  // phase boundaries (must match systems/daynight.js)
  const phaseFor = (tod) =>
    tod >= 0.20 && tod < 0.30 ? 'dawn'
      : tod >= 0.30 && tod < 0.70 ? 'day'
      : tod >= 0.70 && tod < 0.80 ? 'dusk'
      : 'night';

  // How "day" it is: ramps up through dawn (0.20 -> 0.30), down through dusk.
  const dayMixFor = (tod) => smooth01(0.20, 0.30, tod) * (1 - smooth01(0.70, 0.80, tod));
  // Dawn/dusk warmth: peaks exactly at 0.25 / 0.75.
  const warmFor = (tod) => {
    const a = 1 - Math.min(1, Math.abs(tod - 0.25) / 0.075);   // sunrise bump
    const b = 1 - Math.min(1, Math.abs(tod - 0.75) / 0.075);   // sunset bump
    return clamp01(Math.max(a, b));
  };

  // Sun elevation: horizon (y~0.06) at 0.25/0.75, noon dir at 0.5.
  const sunDirFor = (tod) => {
    // arc: 0 at sunrise -> 1 at noon -> 0 at sunset (horizon through night)
    let arc = 0;
    if (tod >= 0.25 && tod <= 0.75) arc = 1 - Math.abs((tod - 0.5) / 0.25);
    const out = new THREE.Vector3();
    out.copy(HORIZON_SUN).lerp(NOON_SUN, smooth01(0, 1, arc)).normalize();
    return out;
  };

  // Moon: opposite-ish the sun, elevated at night; it wheels across the
  // night sky from east to west as timeOfDay goes 0.8 -> 1 -> 0.2.
  const moonDirFor = (tod) => {
    const nightT = tod >= 0.75 ? (tod - 0.75) / 0.45 : (tod + 0.25) / 0.45; // 0..1 across night
    const ang = lerp(-0.9, 0.9, clamp01(nightT));              // azimuth sweep
    const el = Math.sin(clamp01(nightT) * Math.PI) * 0.55 + 0.18; // rise + set
    const out = new THREE.Vector3(Math.sin(ang), el, -Math.cos(ang) * 0.6 - 0.25);
    return out.normalize();
  };

  // Smoothed live values (uniforms lerp toward targets each update).
  let smDayMix = 1, smWarm = 0;
  let lastTod = 0.32;
  const smSun = new THREE.Vector3().copy(NOON_SUN);
  const smMoon = new THREE.Vector3().copy(MOON_HIGH);
  const tmpColor = new THREE.Color();

  // ------------------------------------------------------------ update
  function update(timeOfDay) {
    const tod = clamp01(timeOfDay === undefined ? lastTod : timeOfDay);
    lastTod = tod;

    // targets for this instant
    const dayMix = dayMixFor(tod);
    const warm = warmFor(tod);
    const sunT = sunDirFor(tod);
    const moonT = moonDirFor(tod);

    // smooth toward targets (no popping when the clock skips phases)
    const k = 0.06;                                   // per-frame smoothing
    smDayMix = lerp(smDayMix, dayMix, k);
    smWarm = lerp(smWarm, warm, k);
    smSun.lerp(sunT, k).normalize();
    smMoon.lerp(moonT, k).normalize();

    // ---- uniforms
    uniforms.uTime.value += 1 / 60;                   // twinkle clock
    uniforms.uDayMix.value = smDayMix;
    uniforms.uDawnDusk.value = smWarm;
    uniforms.uSunDir.value.copy(smSun);
    uniforms.uMoonDir.value.copy(smMoon);

    // ---- state (single shared object, mutated in place)
    state.phase = phaseFor(tod);

    // Night blend for lighting/fog colors: warmth at dawn/dusk peaks
    // overrides nightness (sunrise fog is warm orange, not half-black).
    const nightBlend = (1 - smDayMix) * (1 - smWarm);

    // sunDir: a REAL directional vector — noon dir by day; at night the
    // field carries the (dim) moon direction so terrain moonlight comes
    // from the right place. The swing happens while sunColor is already
    // near black, so it never pops.
    state.sunDir.copy(smSun).lerp(smMoon, nightBlend).normalize();

    // skyTint: white day, warm dawn/dusk, blue-ish night
    tmpColor.copy(COL.tintDay).lerp(COL.tintWarm, smWarm);
    tmpColor.lerp(COL.tintNight, nightBlend);
    state.skyTint.copy(tmpColor);

    // fogColor: day pano-horizon grey, warm at dawn/dusk, deep at night
    tmpColor.copy(COL.fogDay).lerp(COL.fogWarm, smWarm);
    tmpColor.lerp(COL.fogNight, nightBlend);
    state.fogColor.copy(tmpColor);

    // fogNear/Far: straight from World.fogFor when available (day 92/138 ->
    // night 40/80, smooth), else the same curve computed locally.
    let near = 92, far = 138;
    if (typeof World !== 'undefined' && typeof World.fogFor === 'function') {
      const f = World.fogFor(tod);
      near = f.near; far = f.far;
    } else {
      const night = 1 - dayMix;
      near = 92 - 52 * night; far = 138 - 58 * night;
    }
    state.fogNear = lerp(state.fogNear, near, k);
    state.fogFar = lerp(state.fogFar, far, k);

    // ambient: bright day, blue-ish night
    tmpColor.copy(COL.ambDay).lerp(COL.ambNight, nightBlend);
    tmpColor.lerp(COL.ambNight, smWarm * 0.15);       // slightly dim at dusk peak
    state.ambient.copy(tmpColor);

    // sunColor: warm at dawn/dusk peak, near-black blue at night (moonlight)
    tmpColor.copy(COL.sunDay).lerp(COL.sunWarm, smWarm);
    tmpColor.lerp(COL.sunNight, nightBlend);
    state.sunColor.copy(tmpColor);

    // starAlpha + nightDark + moonDir
    state.starAlpha = clamp01(1 - smDayMix) * clamp01(1 - smWarm * 0.6);
    state.nightDark = clamp01((1 - smDayMix) * (1 - smWarm)) * 0.72;
    state.moonDir.copy(smMoon);

    return state;
  }

  update(0.32);   // prime the state at the game's starting morning

  return { mesh, update, state };
}
