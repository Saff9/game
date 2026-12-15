import * as THREE from './three.module.js';

// ---------------------------------------------------------------------------
// VFX: GPU-friendly instanced particle systems.
//  - Dust: hoof puffs on dirt paths at speed (instanced billboards, soft
//    radial sprite, rise + drift + fade).
//  - Sparkles: apple pickup bursts (additive star sprites).
//  - Ripples: expanding rings on the pond where the horse steps in shallow.
//  - GrassWave: uniform-driven wind in the grass shader is in world.js; here
//    we only hold the shared wind clock.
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

export function createVFX() {
  const dustTex = spriteTexture('soft');
  const starTex = spriteTexture('star');

  // ---- generic instanced sprite pool -------------------------------
  function makePool(tex, cap, additive) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.instanceCount = 0;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4); // never cull
    const quad = new THREE.PlaneGeometry(1, 1);
    geo.index = quad.index;
    geo.attributes.position = quad.attributes.position;
    geo.attributes.uv = quad.attributes.uv;
    const seeds = new Float32Array(cap * 4);    // x,y,z, size
    const anim = new Float32Array(cap * 4);     // vx,vy,vz, life0
    geo.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.setAttribute('anim', new THREE.InstancedBufferAttribute(anim, 4));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: {
        map: { value: tex },
        uTime: { value: 0 },
        uTint: { value: new THREE.Color(1, 1, 1) },
        uOpacity: { value: 0.55 },
      },
      vertexShader: /* glsl */`
        attribute vec4 seed;
        attribute vec4 anim;
        uniform float uTime;
        varying vec2 vUv;
        varying float vLife;
        void main() {
          vUv = uv;
          float age = uTime - seed.w;           // seconds since spawn
          float life = anim.w;
          float t = clamp(age / life, 0.0, 1.0);
          vLife = t;
          vec3 p = seed.xyz + anim.xyz * age;
          p.y += sin(t * 3.1416) * 0.12;        // gentle arc
          float size = seed.w > 0.0 ? fract(seed.w) * 0.0 : 0.0; // unused
          vec4 mv = viewMatrix * vec4(p, 1.0);
          mv.xy += position.xy * mix(0.18, 0.55, t);   // grow
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map;
        uniform vec3 uTint;
        uniform float uOpacity;
        varying vec2 vUv;
        varying float vLife;
        void main() {
          vec4 s = texture2D(map, vUv);
          float a = s.a * (1.0 - vLife) * uOpacity;
          if (a < 0.004) discard;
          gl_FragColor = vec4(uTint * s.rgb, a);
        }`,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return { mesh, geo, mat, seeds, anim, cap, next: 0 };
  }

  const dust = makePool(dustTex, 96, false);
  dust.mat.uniforms.uTint.value.set(0.72, 0.62, 0.48);
  const spark = makePool(starTex, 64, true);
  spark.mat.uniforms.uTint.value.set(1.0, 0.9, 0.55);
  spark.mat.uniforms.uOpacity.value = 0.9;

  const group = new THREE.Group();
  group.add(dust.mesh, spark.mesh);

  // note: seed.w doubles as spawn time; size channel unused in shader v1
  function spawn(pool, x, y, z, vx, vy, vz, life, size) {
    const i = pool.next;
    pool.next = (pool.next + 1) % pool.cap;
    pool.geo.instanceCount = Math.max(pool.geo.instanceCount, i + 1);
    pool.seeds[i * 4] = x; pool.seeds[i * 4 + 1] = y; pool.seeds[i * 4 + 2] = z;
    pool.seeds[i * 4 + 3] = clock;   // spawn time
    pool.anim[i * 4] = vx; pool.anim[i * 4 + 1] = vy; pool.anim[i * 4 + 2] = vz;
    pool.anim[i * 4 + 3] = life;
    pool.geo.attributes.seed.needsUpdate = true;
    pool.geo.attributes.anim.needsUpdate = true;
    if (size) pool.seeds[i * 4 + 3] = clock; // size folded later
  }

  let clock = 0;
  function update(dt) {
    clock += dt;
    dust.mat.uniforms.uTime.value = clock;
    spark.mat.uniforms.uTime.value = clock;
  }

  return {
    group, update,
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
  };
}
