// ---------------------------------------------------------------------------
// systems/vfx.js — particle pools + shared blob shadows + night fireflies.
//
// v2 behavior kept verbatim: `puffDust` (gallop dust), `burst` (apple
// sparkle) and the pooled instanced-billboard pattern (seed/anim rows written
// into ring buffers, one shared uTime uniform per pool — zero allocation at
// spawn time, GPU does the motion).
//
// v3 adds:
//  - `hitSpark(x,y,z)`  wolf attack: 8-12 orange/red embers + white flash.
//  - `healGlow(x,y,z)`  10 green motes spiraling upward for ~1.2 s.
//  - `sleepZ(x,y,z)`    optional per contract: drifting "Z" glyph.
//  - `blobDisc()`       factory: flat CircleGeometry r=1 disc with a shared
//                       module-level radial-gradient shadow texture; the
//                       caller scales/positions it (animal blob shadows).
//  - `fireflies(t,x,z,phase)` 40 additive THREE.Points on lissajous wander
//                       paths within 26 m of the anchor, riding
//                       World.groundHeight+0.5..2.2, per-firefly blink phase,
//                       opacity faded in only at dusk/night (exposed both as
//                       `fireflies` and `updateFireflies`).
//
// No imports — THREE and World are globals in the bundled classic script.
// ---------------------------------------------------------------------------

function spriteTexture(kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  if (kind === 'soft') {
    const g = x.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,0.85)');
    g.addColorStop(0.4, 'rgba(255,255,255,0.38)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
  } else if (kind === 'star') {
    x.translate(32, 32);
    x.fillStyle = 'rgba(255,255,255,1)';
    const spikes = 4;
    for (let i = 0; i < spikes; i++) {
      x.rotate(Math.PI / 2);
      x.beginPath();
      x.moveTo(0, 0);
      x.lineTo(4, -12);
      x.lineTo(0, -30);
      x.lineTo(-4, -12);
      x.closePath();
      x.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function glyphTexture(ch) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d');
  x.font = 'bold 46px sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = 'rgba(255,255,255,1)';
  x.fillText(ch, 32, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// firefly dot sprite — module-level cache, ONE texture for the whole game.
let _dotTex = null;
function dotTexture() {
  if (_dotTex) return _dotTex;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(16, 16, 1, 16, 16, 15);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,220,0.7)');
  g.addColorStop(1, 'rgba(255,255,200,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 32, 32);
  _dotTex = new THREE.CanvasTexture(c);
  _dotTex.colorSpace = THREE.SRGBColorSpace;
  return _dotTex;
}

// blob shadow disc texture — module-level cache, shared across EVERY disc.
let _blobTex = null;
function blobTexture() {
  if (_blobTex) return _blobTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(20,14,10,0.42)');   // dark center...
  g.addColorStop(0.5, 'rgba(20,14,10,0.25)');
  g.addColorStop(1, 'rgba(20,14,10,0)');      // ...fading out
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  _blobTex = new THREE.CanvasTexture(c);
  return _blobTex;
}

function createVFX() {
  const dustTex = spriteTexture('soft');
  const starTex = spriteTexture('star');
  const zTex = glyphTexture('Z');

  // ---- generic instanced sprite pool (v2 pattern) ----------------------
  // v2 layout kept: seed = (x, y, z, spawnTime), anim = (vx, vy, vz, life).
  // v3 additions, backwards compatible:
  //   extra.rgb  per-instance tint multiplier (1,1,1 = exact v2 output)
  //   extra.w    spiral start angle (spiral pools only)
  //   uSize0/uSize1  per-pool quad size ramp (defaults = v2 0.18 -> 0.55)
  //   opts.spiral    anim = (angVel, riseSpeed, radius, life): the particle
  //                  spins around the spawn point while climbing.
  function makePool(tex, cap, additive, opts = {}) {
    const spiral = !!opts.spiral;
    const geo = new THREE.InstancedBufferGeometry();
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4); // never cull
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index;
    geo.attributes.position = quad.attributes.position;
    geo.attributes.uv = quad.attributes.uv;
    const seeds = new Float32Array(cap * 4);    // x,y,z, spawn time
    const anim = new Float32Array(cap * 4);     // vx,vy,vz, life0
    const extra = new Float32Array(cap * 4);    // tintR,G,B, spiral angle
    geo.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.setAttribute('anim', new THREE.InstancedBufferAttribute(anim, 4));
    geo.setAttribute('extra', new THREE.InstancedBufferAttribute(extra, 4));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        map: { value: tex },
        uTime: { value: 0 },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uOpacity: { value: 0.55 },
        uSize0: { value: opts.size0 !== undefined ? opts.size0 : 0.18 },
        uSize1: { value: opts.size1 !== undefined ? opts.size1 : 0.55 },
      },
      vertexShader: /* glsl */`
        attribute vec4 seed;
        attribute vec4 anim;
        attribute vec4 extra;
        uniform float uTime;
        uniform vec3 uTint;
        uniform float uSize0;
        uniform float uSize1;
        varying vec2 vUv;
        varying float vLife;
        varying vec3 vTint;
        void main() {
          vUv = uv;
          float age = uTime - seed.w;           // seconds since spawn
          float life = max(anim.w, 0.0001);
          float t = clamp(age / life, 0.0, 1.0);
          vLife = t;
          vTint = uTint * extra.rgb;
          ${spiral ? /* glsl */`
          float ang = extra.w + anim.x * age;   // spin
          float r = anim.z * (1.0 - 0.35 * t);  // slow inward pull
          vec3 p = seed.xyz + vec3(cos(ang) * r, anim.y * age, sin(ang) * r);
          ` : /* glsl */`
          vec3 p = seed.xyz + anim.xyz * age;
          `}
          p.y += sin(t * 3.1416) * 0.12;        // gentle arc
          vec4 mv = viewMatrix * vec4(p, 1.0);
          mv.xy += position.xy * mix(uSize0, uSize1, t);   // grow
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map;
        uniform float uOpacity;
        varying vec2 vUv;
        varying float vLife;
        varying vec3 vTint;
        void main() {
          vec4 s = texture2D(map, vUv);
          float a = s.a * (1.0 - vLife) * uOpacity;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vTint * s.rgb, a);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return { mesh, geo, mat, seeds, anim, extra, cap, next: 0 };
  }

  // v2 pools (identical tints/opacities/behaviour)
  const dust = makePool(dustTex, 96, false);
  dust.mat.uniforms.uTint.value.set(0.72, 0.62, 0.48);
  const spark = makePool(starTex, 64, true);
  spark.mat.uniforms.uTint.value.set(1.0, 0.9, 0.55);
  spark.mat.uniforms.uOpacity.value = 0.9;

  // v3 pools
  const hit = makePool(dustTex, 64, true, { size0: 0.08, size1: 0.3 });
  hit.mat.uniforms.uOpacity.value = 0.95;               // ember colors ride extra.rgb
  const flash = makePool(dustTex, 8, true, { size0: 0.55, size1: 1.5 });
  flash.mat.uniforms.uOpacity.value = 1.0;              // quick white pop
  const heal = makePool(dustTex, 48, true, { spiral: true, size0: 0.05, size1: 0.16 });
  heal.mat.uniforms.uTint.value.set(0.45, 1.0, 0.55);   // soft green
  heal.mat.uniforms.uOpacity.value = 0.8;
  const sleep = makePool(zTex, 16, false, { size0: 0.14, size1: 0.24 });
  sleep.mat.uniforms.uTint.value.set(0.8, 0.85, 1.0);
  sleep.mat.uniforms.uOpacity.value = 0.8;

  const group = new THREE.Group();
  group.add(dust.mesh, spark.mesh, hit.mesh, flash.mesh, heal.mesh, sleep.mesh);

  // note: seed.w doubles as spawn time; the `size` arg is kept for v2 call
  // signature compatibility (per-pool size is a uniform now).
  function spawn(pool, x, y, z, vx, vy, vz, life, size, tint) {
    const i = pool.next;
    pool.next = (pool.next + 1) % pool.cap;
    const i4 = i * 4;
    pool.seeds[i4] = x; pool.seeds[i4 + 1] = y; pool.seeds[i4 + 2] = z;
    pool.seeds[i4 + 3] = clock;   // spawn time
    pool.anim[i4] = vx; pool.anim[i4 + 1] = vy; pool.anim[i4 + 2] = vz;
    pool.anim[i4 + 3] = life;
    if (tint) {
      pool.extra[i4] = tint[0]; pool.extra[i4 + 1] = tint[1]; pool.extra[i4 + 2] = tint[2];
    } else {
      pool.extra[i4] = 1; pool.extra[i4 + 1] = 1; pool.extra[i4 + 2] = 1;
    }
    pool.extra[i4 + 3] = Math.random() * Math.PI * 2;   // spiral start angle
    pool.geo.instanceCount = Math.max(pool.geo.instanceCount, i + 1);
    pool.geo.attributes.seed.needsUpdate = true;
    pool.geo.attributes.anim.needsUpdate = true;
    pool.geo.attributes.extra.needsUpdate = true;
  }

  let clock = 0;
  function update(dt) {
    clock += dt;
    dust.mat.uniforms.uTime.value = clock;
    spark.mat.uniforms.uTime.value = clock;
    hit.mat.uniforms.uTime.value = clock;
    flash.mat.uniforms.uTime.value = clock;
    heal.mat.uniforms.uTime.value = clock;
    sleep.mat.uniforms.uTime.value = clock;
  }

  // ---- blob shadow discs (animals) — texture shared module-level --------
  function blobDisc() {
    const mat = new THREE.MeshBasicMaterial({
      map: blobTexture(),
      transparent: true,
      depthWrite: false,
    });
    const disc = new THREE.Mesh(new THREE.CircleGeometry(1, 24), mat);
    disc.rotation.x = -Math.PI / 2;   // flat on the ground; caller scales it
    disc.renderOrder = 1;
    return disc;
  }

  // ---- fireflies: 40 additive Points, night/dusk only ------------------
  const FCOUNT = 40;
  const fPos = new Float32Array(FCOUNT * 3);
  const fCol = new Float32Array(FCOUNT * 3);
  const fGeo = new THREE.BufferGeometry();
  fGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
  fGeo.setAttribute('color', new THREE.BufferAttribute(fCol, 3));
  const fMat = new THREE.PointsMaterial({
    map: dotTexture(),
    size: 0.18,
    sizeAttenuation: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexColors: true,              // per-point brightness = blink pulse
  });
  fMat.opacity = 0;
  const fPts = new THREE.Points(fGeo, fMat);
  fPts.frustumCulled = false;        // positions move every frame
  fPts.renderOrder = 6;
  fPts.visible = false;              // until dusk fades them in
  group.add(fPts);

  const fParam = [];
  for (let i = 0; i < FCOUNT; i++) {
    fParam.push({
      a1: Math.random() * Math.PI * 2,
      a2: Math.random() * Math.PI * 2,
      a3: Math.random() * Math.PI * 2,
      w1: 0.05 + Math.random() * 0.08,   // slow lissajous frequencies
      w2: 0.07 + Math.random() * 0.09,
      w3: 0.05 + Math.random() * 0.07,
      hFreq: 0.15 + Math.random() * 0.2, // height bob rate
      bFreq: 1.2 + Math.random() * 2.2,  // blink rate
      bPhase: Math.random() * Math.PI * 2,
      r1: 8 + Math.random() * 8,         // 8..16 m
      r2: 3 + Math.random() * 7,         // 3..10 m  (r1 + r2 <= 26 m)
    });
  }

  let ffLast = -1;
  let ffAlpha = 0;
  function fireflies(t, x, z, phase) {
    let dt = ffLast < 0 ? 0.016 : Math.min(Math.max(t - ffLast, 0), 0.1);
    ffLast = t;
    // smooth fade in/out — fully visible only at dusk and night
    const target = (phase === 'night' || phase === 'dusk') ? 1 : 0;
    ffAlpha += (target - ffAlpha) * Math.min(1, dt * 1.6);
    if (Math.abs(target - ffAlpha) < 0.003) ffAlpha = target;
    fMat.opacity = ffAlpha;
    fPts.visible = ffAlpha > 0.004;
    // positions refresh even while fading so a fade-in starts in the right spot
    for (let i = 0; i < FCOUNT; i++) {
      const p = fParam[i], i3 = i * 3;
      const fx = x + Math.sin(t * p.w1 + p.a1) * p.r1 + Math.sin(t * p.w2 + p.a2) * p.r2;
      const fz = z + Math.cos(t * p.w3 + p.a3) * p.r1 + Math.cos(t * p.w1 + p.a2) * p.r2;
      const gy = World.groundHeight(fx, fz);
      const h = 0.5 + 1.7 * (0.5 + 0.5 * Math.sin(t * p.hFreq + p.bPhase)); // 0.5..2.2
      fPos[i3] = fx; fPos[i3 + 1] = gy + h; fPos[i3 + 2] = fz;
      let pulse = 0.5 + 0.5 * Math.sin(t * p.bFreq + p.bPhase);
      pulse = 0.15 + 0.85 * pulse * pulse;   // individual blink phase
      fCol[i3] = 0.72 * pulse; fCol[i3 + 1] = pulse; fCol[i3 + 2] = 0.28 * pulse;
    }
    fGeo.attributes.position.needsUpdate = true;
    fGeo.attributes.color.needsUpdate = true;
  }

  return {
    group, update,
    fireflies,
    updateFireflies: fireflies,   // alias — contract lists both spellings
    puffDust(x, y, z, strength) {
      const n = Math.round(2 + strength * 3);
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 0.4 + Math.random() * 0.8;
        spawn(dust, x + (Math.random() - 0.5) * 0.25, y + 0.05, z + (Math.random() - 0.5) * 0.25,
          Math.cos(a) * sp * 0.4, 0.5 + Math.random() * 0.7, Math.sin(a) * sp * 0.4,
          0.8 + Math.random() * 0.7);
      }
    },
    burst(x, y, z) {
      for (let k = 0; k < 10; k++) {
        const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI;
        const sp = 1.2 + Math.random() * 1.6;
        spawn(spark, x, y, z,
          Math.cos(a) * Math.sin(e) * sp, Math.cos(e) * sp + 1.2, Math.sin(a) * Math.sin(e) * sp,
          0.7 + Math.random() * 0.4);
      }
    },
    hitSpark(x, y, z) {
      const n = 8 + Math.floor(Math.random() * 5);   // 8..12 embers
      for (let k = 0; k < n; k++) {
        const a = Math.random() * Math.PI * 2;
        const e = Math.random() * Math.PI;
        const sp = 1.4 + Math.random() * 2.2;
        const hot = Math.random() < 0.55;            // orange or red
        spawn(hit, x, y, z,
          Math.cos(a) * Math.sin(e) * sp,
          Math.abs(Math.cos(e)) * sp * 0.6 + 0.35,   // upward bias
          Math.sin(a) * Math.sin(e) * sp,
          0.25 + Math.random() * 0.25, 0,
          hot ? [1.0, 0.55, 0.18] : [1.0, 0.28, 0.12]);
      }
      // quick white flash sprite on top
      spawn(flash, x, y + 0.15, z, 0, 0.05, 0, 0.18, 0, [1, 1, 1]);
    },
    healGlow(x, y, z) {
      for (let k = 0; k < 10; k++) {
        const b = 0.75 + Math.random() * 0.25;       // brightness variation
        spawn(heal, x, y + 0.15 + Math.random() * 0.4, z,
          1.6 + Math.random() * 1.4,      // angular velocity (rad/s)
          0.4 + Math.random() * 0.35,     // rise speed
          0.14 + Math.random() * 0.22,    // spiral radius
          1.1 + Math.random() * 0.2,      // ~1.2 s life
          0, [b, b, b]);
      }
    },
    sleepZ(x, y, z) {
      spawn(sleep, x + 0.12, y + 0.15, z,
        (Math.random() - 0.5) * 0.12, 0.3, 0,
        1.5 + Math.random() * 0.4);
    },
    blobDisc,
  };
}
