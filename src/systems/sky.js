// ---------------------------------------------------------------------------
// systems/sky.js — pano sky sphere evolved into a full day/night cycle. (v2)
//
// v3 kept the hills pano photo as the day sky and blended it: warm
// orange/purple at dawn/dusk, a deep blue-black gradient with procedural
// hash stars and a soft moon disc at night, and a sun-disc glow riding the
// pano during the day. v2 (v4 upgrade) fixes the darkness bug and the
// parked-sun bug while keeping the same public API:
//
//   createSky(panoTexture) -> { mesh, update(timeOfDay), state }
//
// Changes vs v3 (V4_CONTRACTS.md §4):
//  1. uExposure uniform (default 1.0) multiplies the final color; the
//     dawn/dusk palettes bake a x1.06 warm boost.
//  2. Brighter day: ambDay (1.30,1.34,1.42) -> (1.55,1.58,1.65), sunDay
//     intensity ~1.15x, fogDay slightly brighter (0.46,0.46,0.44). Night
//     palettes stay DARK (gameplay: wolves, fireflies).
//  3. SUN ARC FIX: v3's sunDirFor clamped the arc to 0 all night, parking
//     the sun AT the horizon from 0.75 -> 0.25. v2 computes one continuous
//     24 h sine: elevation = sin((tod - 0.25) / 0.5 * PI) — positive from
//     0.25..0.75 (horizon -> noon -> horizon) and NEGATIVE through the
//     night (sun wheels UNDER the world). Azimuth sweeps east -> west
//     across the full day. The sun now really rises and sets.
//  4. Dawn/dusk glow is directional: the warm tint is multiplied by
//     0.5 + 0.5 * max(dot(d.xz, sunAz.xz), 0) so the orange concentrates
//     over the sun's azimuth instead of ringing the whole horizon.
//  5. Stars: threshold 0.9975 -> 0.9968 (more), brightness x1.2, and fade
//     near the horizon via smoothstep(0.0, 0.15, d.y).
//  6. Moon craters: 2-3 darker hashed circles subtracted inside the disc
//     so it is not a flat white dot.
//  7. uDayMix already fades the pano day-sky sun glow at night (kept).
//  8. state.ambient / fog keyframes follow the brighter day palette:
//     fog day near 92 -> 96, far 138 -> 150.
//  9. sky._test = { phaseFor, dayMixFor, warmFor, sunDirFor, moonDirFor }
//     exposed on the instance for headless tests.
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
  // ------------------------------------------------------------ constants
  const DAY_LEN = 0.5;                 // sunrise 0.25 -> sunset 0.75
  const SUNRISE = 0.25;
  const SUNSET = 0.75;
  const AZ_EAST = -1.05;               // sun azimuth at sunrise (rad, xz plane)
  const AZ_WEST = 1.05;                // sun azimuth at sunset
  const HORIZON_ELEV = 0.06;           // sun elevation at exact sunrise/sunset
  const NOON_SPAN = 0.90;              // noon peak elev = 0.06 + 0.90 = 0.96
  const NIGHT_SPAN = 0.68;             // midnight elev = 0.06 - 0.68 = -0.62
  const MOON_HIGH_ELEV = 0.62;

  // ------------------------------------------------------------ shader
  const uniforms = {
    pano: { value: panoTexture },
    uTime: { value: 0 },                 // seconds; drives star twinkle
    uDayMix: { value: 1 },               // 0..1 how "day" the sky looks
    uDawnDusk: { value: 0 },             // 0..1 warm dawn/dusk tint
    uSunDir: { value: new THREE.Vector3(0.1018, 0.9938, 0.0454).normalize() },
    uMoonDir: { value: new THREE.Vector3(-0.1018, 0.55, -0.0454).normalize() },
    uExposure: { value: 1.0 },           // v2: final color multiplier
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
    uniform float uTime, uDayMix, uDawnDusk, uExposure;
    uniform vec3 uSunDir, uMoonDir;

    float hash21(vec2 p) {
      p = fract(p * vec2(234.34, 435.345));
      p += dot(p, p + 34.23);
      return fract(p.x * p.y);
    }

    void main() {
      vec3 d = normalize(vDir);
      vec3 sunAz = normalize(vec3(uSunDir.x, 0.0, uSunDir.z));

      // ---- day sky: the real pano photo (sRGB-ish passthrough, as v2)
      float u = atan(d.x, -d.z) / 6.2831853 + 0.5 + 0.759;
      float v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265;
      vec3 day = texture2D(pano, vec2(fract(u), v)).rgb;
      // v2.1: brighten + cool the day photo a touch and lay a soft blue
      // haze over the horizon band so midday reads GTA-blue, not murky.
      day *= vec3(1.12, 1.11, 1.06);
      float haze = (1.0 - smoothstep(0.02, 0.38, d.y)) * 0.38;
      day = mix(day, vec3(0.58, 0.68, 0.84), haze * uDayMix);

      // sun disc + glow on the pano during daytime (uDayMix fades it at
      // night, so the glow never leaks into the night sky)
      float sd = max(dot(d, normalize(uSunDir)), 0.0);
      float disc = smoothstep(0.9993, 0.9997, sd);
      float glow = pow(sd, 180.0) * 0.55 + pow(sd, 12.0) * 0.18;
      day += (vec3(1.0, 0.92, 0.78) * (disc * 2.2 + glow)) * uDayMix;

      // ---- dawn/dusk: blend the pano toward warm orange/purple.
      // v2: the glow is DIRECTIONAL — it concentrates over the sun's
      // azimuth (0.5 + 0.5 * max(dot(d.xz, sunAz.xz), 0)) rather than
      // ringing the entire horizon.
      float h = clamp(d.y, 0.0, 1.0);                     // horizon factor
      float towardSun = 0.5 + 0.5 * max(dot(normalize(d.xz), sunAz.xz), 0.0);
      vec3 warmLo = vec3(0.62, 0.36, 0.22) * towardSun;   // orange at horizon
      vec3 warmHi = vec3(0.30, 0.24, 0.42);               // purple up high
      vec3 warm = mix(warmLo, warmHi, smoothstep(0.0, 0.55, h));
      day = mix(day, warm, uDawnDusk * (0.55 + 0.45 * (1.0 - h)));

      // ---- night: deep blue-black gradient
      vec3 nightLo = vec3(0.055, 0.075, 0.14);
      vec3 nightHi = vec3(0.012, 0.018, 0.05);
      vec3 night = mix(nightLo, nightHi, smoothstep(-0.05, 0.6, d.y));

      // ---- procedural stars: hash grid on the view direction.
      // v2: threshold 0.9968 (more stars), brightness x1.2, and they fade
      // out near the horizon (smoothstep(0.0, 0.15, d.y)) so they do not
      // sit on top of the horizon haze.
      vec3 sd3 = d / max(abs(d.y) + 0.65, 0.001);         // reduce pole pinch
      vec2 sp = floor(sd3.xz * 300.0);
      float star = step(0.9968, hash21(sp));
      vec2 fp = fract(sd3.xz * 300.0) - 0.5;
      star *= 1.0 - smoothstep(0.06, 0.5, length(fp));    // round dots
      star *= smoothstep(0.0, 0.15, d.y);                 // fade near horizon
      float tw = 0.6 + 0.4 * sin(uTime * 2.2 + hash21(sp + 7.7) * 40.0);
      night += vec3(0.9, 0.93, 1.0) * star * tw * 1.38 * (1.0 - uDayMix);

      // ---- moon: soft disc at moonDir, now with hashed crater spots so
      // the disc is not flat white. Disc-local coords: project d onto the
      // plane perpendicular to the moon dir, scaled to the disc radius.
      float md = max(dot(d, normalize(uMoonDir)), 0.0);
      float mdisc = smoothstep(0.99955, 0.99985, md);
      float mglow = pow(md, 380.0) * 0.4 + pow(md, 30.0) * 0.10;
      vec3 mnormal = normalize(uMoonDir);
      vec3 tang = normalize(cross(mnormal, vec3(0.0, 1.0, 0.0)));
      vec3 bitang = cross(mnormal, tang);
      vec2 mlocal = vec2(dot(d, tang), dot(d, bitang)) / 0.026; // disc-local
      float crater = 0.0;
      vec2 c1 = mlocal - vec2(-0.28, 0.22);
      vec2 c2 = mlocal - vec2(0.25, -0.15);
      vec2 c3 = mlocal - vec2(0.05, 0.42);
      crater += (1.0 - smoothstep(0.16, 0.24, length(c1))) * (0.30 + 0.18 * hash21(mlocal * 91.0));
      crater += (1.0 - smoothstep(0.12, 0.20, length(c2))) * (0.26 + 0.16 * hash21(mlocal * 77.0));
      crater += (1.0 - smoothstep(0.09, 0.16, length(c3))) * (0.22 + 0.14 * hash21(mlocal * 53.0));
      crater = clamp(crater, 0.0, 0.55) * step(0.99955, md);   // disc only
      night += vec3(0.82, 0.86, 0.95) * (mdisc * (1.35 - crater) + mglow) * (1.0 - uDayMix);

      // ---- compose: day <-> night (dawn tint already folded into day),
      // then the v2 exposure multiplier.
      vec3 col = mix(night, day, uDayMix);
      gl_FragColor = vec4(col * uExposure, 1.0);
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
    fogColor: new THREE.Color(0.46, 0.46, 0.44),
    fogNear: 96,
    fogFar: 150,
    ambient: new THREE.Color(1.55, 1.58, 1.65),
    sunColor: new THREE.Color(1.0, 0.96, 0.88),
    starAlpha: 0,
    moonDir: new THREE.Vector3(-0.1018, 0.55, -0.0454).normalize(),
    nightDark: 0,
    phase: 'day',
  };

  // Keyframe palette (v2: brighter day; night kept dark on purpose).
  const COL = {
    fogDay: new THREE.Color(0.58, 0.64, 0.74),
    fogWarm: new THREE.Color(0.58, 0.40, 0.31),   // x1.06 vs v3 warm fog
    fogNight: new THREE.Color(0.05, 0.06, 0.10),
    ambDay: new THREE.Color(1.55, 1.58, 1.65),
    ambNight: new THREE.Color(0.26, 0.28, 0.38),
    sunDay: new THREE.Color(1.15, 1.10, 1.00),    // ~1.15x v3 intensity
    sunWarm: new THREE.Color(1.06, 0.66, 0.37),   // x1.06 dusk boost
    sunNight: new THREE.Color(0.08, 0.09, 0.14),
    tintDay: new THREE.Color(1, 1, 1),
    tintWarm: new THREE.Color(1.0, 0.78, 0.62),
    tintNight: new THREE.Color(0.55, 0.62, 0.9),
  };
  const FOG_DAY_NEAR = 96;                // v2: 92 -> 96 (clearer days)
  const FOG_DAY_FAR = 150;                // v2: 138 -> 150
  const FOG_NIGHT_NEAR = 40;
  const FOG_NIGHT_FAR = 80;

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

  // ------------------------------------------------------ sun arc (v2 fix)
  // v3 parked the sun AT the horizon all night (arc=0 outside 0.25..0.75).
  // v2: ONE continuous 24 h sine. dayT = (tod - 0.25) / 0.5 spans the
  // sunrise->sunset half-cycle at 0..1; sin(dayT * PI) is positive over
  // 0.25..0.75 (horizon -> noon -> horizon) and the SAME sine continues
  // negative through the night (tod < 0.25 or > 0.75 — sun UNDER the
  // world, deepest at midnight: sin(-0.5 * PI) = -1):
  //
  //   elev(tod) = HORIZON_ELEV + sin((tod - 0.25) / 0.5 * PI) * span
  //               span = NOON_SPAN by day (peak elev 0.96),
  //                    = NIGHT_SPAN at night (dips to -0.62 at midnight)
  //
  // Azimuth sweeps east (AZ_EAST) -> west (AZ_WEST) linearly across the
  // full day (lerp by tod), so the sun rises in the east and sets in the
  // west. Planar magnitude is fat near the horizon and tight at noon so
  // the noon direction normalizes to y > 0.9 (a properly high sun).
  const sunDirFor = (tod) => {
    const dayT = (tod - SUNRISE) / DAY_LEN;            // 0 at sunrise, 1 at sunset
    const sinArc = Math.sin(dayT * Math.PI);           // +day / -night, continuous
    const elev = HORIZON_ELEV + sinArc * (sinArc >= 0 ? NOON_SPAN : NIGHT_SPAN);
    const az = lerp(AZ_EAST, AZ_WEST, clamp01(tod));   // east -> west sweep
    const planar = lerp(0.95, 0.34, Math.max(0, sinArc)); // fat horizon, tight noon
    const out = new THREE.Vector3(Math.sin(az) * planar, elev,
      -Math.cos(az) * planar * 0.6 - 0.2);
    return out.normalize();
  };

  // Moon: opposite-ish the sun, elevated at night; it wheels across the
  // night sky from east to west as timeOfDay goes 0.8 -> 1 -> 0.2.
  const moonDirFor = (tod) => {
    const nightT = tod >= 0.75 ? (tod - 0.75) / 0.45 : (tod + 0.25) / 0.45; // 0..1 across night
    const ang = lerp(-0.9, 0.9, clamp01(nightT));              // azimuth sweep
    const el = Math.sin(clamp01(nightT) * Math.PI) * MOON_HIGH_ELEV + 0.18; // rise + set
    const out = new THREE.Vector3(Math.sin(ang), el, -Math.cos(ang) * 0.6 - 0.25);
    return out.normalize();
  };

  // Smoothed live values (uniforms lerp toward targets each update).
  let smDayMix = 1, smWarm = 0;
  let lastTod = 0.32;
  const smSun = new THREE.Vector3().copy(sunDirFor(0.32));
  const smMoon = new THREE.Vector3().copy(moonDirFor(0.32));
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
    // uExposure stays 1.0 — the dawn/dusk x1.06 boost is baked into the
    // palette values (fogWarm/sunWarm below), per contract §4 item 8.

    // ---- state (single shared object, mutated in place)
    state.phase = phaseFor(tod);

    // Night blend for lighting/fog colors: warmth at dawn/dusk peaks
    // overrides nightness (sunrise fog is warm orange, not half-black).
    const nightBlend = (1 - smDayMix) * (1 - smWarm);

    // sunDir: a REAL directional vector — the true sun path by day; at
    // night the field carries the (dim) moon direction so terrain
    // moonlight comes from the right place. The swing happens while
    // sunColor is already near black, so it never pops.
    state.sunDir.copy(smSun).lerp(smMoon, nightBlend).normalize();

    // skyTint: white day, warm dawn/dusk, blue-ish night
    tmpColor.copy(COL.tintDay).lerp(COL.tintWarm, smWarm);
    tmpColor.lerp(COL.tintNight, nightBlend);
    state.skyTint.copy(tmpColor);

    // fogColor: day pano-horizon grey, warm at dawn/dusk, deep at night
    tmpColor.copy(COL.fogDay).lerp(COL.fogWarm, smWarm);
    tmpColor.lerp(COL.fogNight, nightBlend);
    state.fogColor.copy(tmpColor);

    // fogNear/Far: straight from World.fogFor when available, else the
    // same curve computed locally (day 96/150 -> night 40/80, smooth).
    let near = FOG_DAY_NEAR, far = FOG_DAY_FAR;
    if (typeof World !== 'undefined' && typeof World.fogFor === 'function') {
      const f = World.fogFor(tod);
      near = f.near; far = f.far;
    } else {
      const night = 1 - dayMix;
      near = lerp(FOG_DAY_NEAR, FOG_NIGHT_NEAR, night);
      far = lerp(FOG_DAY_FAR, FOG_NIGHT_FAR, night);
    }
    state.fogNear = lerp(state.fogNear, near, k);
    state.fogFar = lerp(state.fogFar, far, k);

    // ambient: bright day (v2 raised), blue-ish night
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

  const sky = { mesh, update, state };
  // headless-test surface (not part of the game contract)
  sky._test = { phaseFor, dayMixFor, warmFor, sunDirFor, moonDirFor };
  return sky;
}
