import * as THREE from './three.module.js';
import { groundHeight, forestDensity, cellFeature, MACRO } from './world.js';

// ---------------------------------------------------------------------------
// Creatures: ambient life around the rider.
//
//  - Birds: 2-3 flocks circling above groves; each bird is a tiny two-triangle
//    flapper in one instanced pool, following a smooth circular path with
//    per-bird phase offsets. Occasional distant calls.
//  - Butterflies: flutter near the horse in meadows, wander with a noise
//    path, wings flap via shader-less scale animation on instanced quads.
//  - Sheep: small flocks in meadow cells; graze (head down), drift slowly,
//    flee if the horse gallops close, with synthesized bleats.
// All pools stream around the horse like the other props.
// ---------------------------------------------------------------------------

const rng = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
};

export function createCreatures(T, audio) {
  const group = new THREE.Group();

  // ------------------------------------------------------------------ birds
  const birdMat = new THREE.MeshBasicMaterial({
    color: 0x2b2b30, side: THREE.DoubleSide, fog: false,
  });
  const birdGeo = (() => {
    // simple gull silhouette: two wings + a body sliver
    const g = new THREE.BufferGeometry();
    const v = new Float32Array([
      0, 0, 0.16, -0.5, 0.05, -0.1, -0.14, 0, -0.04,
      0, 0, 0.16, 0.14, 0, -0.04, 0.5, 0.05, -0.1,
    ]);
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.computeVertexNormals();
    return g;
  })();
  const BIRDS = 90;
  const birds = new THREE.InstancedMesh(birdGeo, birdMat, BIRDS);
  birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  birds.frustumCulled = false;
  group.add(birds);
  // flock anchor per bird: { cx, cz, r, h, w, phase, speed }
  const flockData = [];
  const birdOf = [];      // flock index per bird slot
  const flocks = [];      // active flock anchors

  function refreshFlocks(x, z) {
    flocks.length = 0;
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    const r = rng((ccx * 31 + ccz * 17 + 7) >>> 0);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const f = cellFeature(ccx + i, ccz + j);
        if (f.kind === 'grove' || f.kind === 'pond') {
          flocks.push({
            x: f.x, z: f.z,
            r: (f.kind === 'grove' ? f.r : f.r * 1.6) * (0.7 + r() * 0.5),
            h: groundHeight(f.x, f.z) + 14 + r() * 8,
            w: (r() * 0.5 + 0.6) * (r() < 0.5 ? 1 : -1),   // angular dir
          });
        }
      }
    }
    if (flocks.length === 0) {
      flocks.push({ x: x + 40, z: z - 30, r: 26, h: groundHeight(x, z) + 20, w: 1 });
    }
    // assign birds to flocks
    for (let b = 0; b < BIRDS; b++) birdOf[b] = b % flocks.length;
    flockData.length = 0;
    for (let b = 0; b < BIRDS; b++) {
      const fr = rng((b * 2654435761) >>> 0);
      flockData.push({ phase: fr() * 6.283, rr: 0.75 + fr() * 0.5, hh: fr() * 5, flap: 0.6 + fr() * 0.8 });
    }
  }

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(),
    P = new THREE.Vector3(), S = new THREE.Vector3();
  let lastFlockCell = null;

  function updateBirds(t, dt, x, z) {
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    if (!lastFlockCell || lastFlockCell[0] !== ccx || lastFlockCell[1] !== ccz) {
      lastFlockCell = [ccx, ccz];
      refreshFlocks(x, z);
    }
    for (let b = 0; b < BIRDS; b++) {
      const fi = birdOf[b];
      const f = flocks[fi];
      const d = flockData[b];
      const ang = t * 0.14 * f.w + d.phase;
      const rr = f.r * d.rr;
      const bx = f.x + Math.cos(ang) * rr;
      const bz = f.z + Math.sin(ang) * rr;
      const by = f.h + d.hh + Math.sin(t * 0.5 + d.phase) * 1.4;
      // face travel direction (tangent)
      const tang = ang + (f.w > 0 ? Math.PI / 2 : -Math.PI / 2);
      const flap = Math.sin(t * (7 + d.flap * 4) + d.phase) * 0.55;
      E.set(flap * 0.5, -tang, 0, 'YXZ');
      Q.setFromEuler(E);
      M.compose(P.set(bx, by, bz), Q, S.set(1.6, 1.6, 1.6));
      birds.setMatrixAt(b, M);
    }
    birds.instanceMatrix.needsUpdate = true;
    // occasional distant call
    if (Math.random() < dt * 0.05) audio.birdCall();
  }

  // ------------------------------------------------------------- butterflies
  const flutterMat = new THREE.MeshBasicMaterial({
    color: 0xffd27f, side: THREE.DoubleSide, transparent: true, opacity: 0.95,
  });
  const FLUT = 40;
  const flutterGeo = new THREE.PlaneGeometry(0.12, 0.10);
  const flutter = new THREE.InstancedMesh(flutterGeo, flutterMat, FLUT);
  flutter.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  flutter.frustumCulled = false;
  group.add(flutter);
  const flutSeeds = [];
  for (let i = 0; i < FLUT; i++) {
    const r = rng((i * 40503 + 91) >>> 0);
    flutSeeds.push({ a: r() * 6.283, w: 0.4 + r() * 0.8, ph: r() * 6.283, r0: 3 + r() * 9, h: 0.6 + r() * 1.6 });
  }
  function updateFlutter(t, x, z, speed) {
    const near = speed < 4.5;     // butterflies scatter at a gallop
    for (let i = 0; i < FLUT; i++) {
      const s = flutSeeds[i];
      const ang = s.a + t * s.w;
      const rr = s.r0 + Math.sin(t * 0.7 + s.ph) * 2.2;
      const bx = x + Math.cos(ang) * rr;
      const bz = z + Math.sin(ang) * rr * 0.8;
      const by = groundHeight(bx, bz) + s.h + Math.sin(t * 3 + s.ph) * 0.22 + (near ? 0 : 1.4);
      const flap = Math.abs(Math.sin(t * 14 + s.ph));
      Q.setFromEuler(E.set(-0.4, ang, 0));
      M.compose(P.set(bx, by, bz), Q, S.set(0.3 + flap * 0.7, 1, 1));
      flutter.setMatrixAt(i, M);
    }
    flutter.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ sheep
  const woolMat = new THREE.MeshLambertMaterial({ map: T.hay, color: 0xe8e4dc });
  const faceMat = new THREE.MeshLambertMaterial({ color: 0x2f2a26 });
  const SHEEP = 24;
  const sheepBody = new THREE.SphereGeometry(0.42, 10, 8);
  sheepBody.scale(1.25, 0.95, 0.95);
  const sheepHead = new THREE.BoxGeometry(0.17, 0.19, 0.3);
  const sheepLeg = new THREE.CylinderGeometry(0.045, 0.04, 0.42, 5);
  const bodies = new THREE.InstancedMesh(sheepBody, woolMat, SHEEP);
  const heads = new THREE.InstancedMesh(sheepHead, faceMat, SHEEP);
  const legs = new THREE.InstancedMesh(sheepLeg, faceMat, SHEEP * 4);
  for (const m of [bodies, heads, legs]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    group.add(m);
  }
  const sheep = [];     // { x, z, dir, speed, graze, phase }
  let lastSheepCell = null;

  function refreshSheep(x, z) {
    sheep.length = 0;
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const f = cellFeature(ccx + i, ccz + j);
        if (f.kind !== 'meadow') continue;
        const r = rng(((ccx + i) * 2654435761 ^ (ccz + j) * 40503 ^ 99) >>> 0);
        if (r() > 0.6) continue;                 // not every meadow has sheep
        const fx = f.x !== undefined ? f.x : (ccx + i) * MACRO + MACRO / 2;
        const fz = f.z !== undefined ? f.z : (ccz + j) * MACRO + MACRO / 2;
        const n = 3 + Math.floor(r() * 4);
        for (let k = 0; k < n && sheep.length < SHEEP; k++) {
          sheep.push({
            x: fx + (r() - 0.5) * 30, z: fz + (r() - 0.5) * 30,
            dir: r() * 6.283, speed: 0,
            graze: r() < 0.6, phase: r() * 6.283,
            home: { x: fx, z: fz },
            bleat: 2 + r() * 20,
          });
        }
      }
    }
  }

  function updateSheep(t, dt, x, z, speed) {
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    if (!lastSheepCell || lastSheepCell[0] !== ccx || lastSheepCell[1] !== ccz) {
      lastSheepCell = [ccx, ccz];
      refreshSheep(x, z);
    }
    for (let i = 0; i < sheep.length; i++) {
      const s = sheep[i];
      // flee the horse
      const dx = s.x - x, dz = s.z - z;
      const d = Math.hypot(dx, dz);
      if (d < 14 && speed > 3) {
        s.dir = Math.atan2(dx, dz);
        s.speed = Math.min(4.2, s.speed + dt * 6);
        s.graze = false;
      } else {
        s.speed = Math.max(0, s.speed - dt * 1.5);
        if (s.speed < 0.05 && Math.random() < dt * 0.06) {
          s.graze = !s.graze;
          if (!s.graze) s.dir += (Math.random() - 0.5) * 1.2;
        }
      }
      // drift home
      const hd = Math.hypot(s.home.x - s.x, s.home.z - s.z);
      if (hd > 26 && s.speed < 0.1) s.dir = Math.atan2(s.home.x - s.x, s.home.z - s.z);
      if (!s.graze) {
        s.x += Math.sin(s.dir) * s.speed * dt;
        s.z += Math.cos(s.dir) * s.speed * dt;
      }
      const gy = groundHeight(s.x, s.z);
      const bob = s.speed > 0.1 ? Math.abs(Math.sin(t * 8 + s.phase)) * 0.06 : 0;
      const grazeDip = s.graze ? 0.28 : 0;
      // body
      E.set(0, s.dir, s.speed > 0.1 ? Math.sin(t * 8 + s.phase) * 0.05 : 0);
      Q.setFromEuler(E);
      M.compose(P.set(s.x, gy + 0.62 + bob, s.z), Q, S.set(1, 1, 1));
      bodies.setMatrixAt(i, M);
      // head (dips when grazing)
      const hx = s.x + Math.sin(s.dir) * 0.52;
      const hz = s.z + Math.cos(s.dir) * 0.52;
      const hy = gy + 0.78 + bob - grazeDip * 1.4;
      E.set(grazeDip * 0.9, s.dir, 0);
      Q.setFromEuler(E);
      M.compose(P.set(hx, hy, hz), Q, S.set(1, 1, 1));
      heads.setMatrixAt(i, M);
      // legs
      for (let l = 0; l < 4; l++) {
        const lx = s.x + Math.sin(s.dir) * (l < 2 ? 0.28 : -0.28) + Math.cos(s.dir) * (l % 2 ? 0.2 : -0.2);
        const lz = s.z + Math.cos(s.dir) * (l < 2 ? 0.28 : -0.28) - Math.sin(s.dir) * (l % 2 ? 0.2 : -0.2);
        const step = s.speed > 0.1 ? Math.sin(t * 8 + s.phase + l * 1.7) * 0.08 : 0;
        M.compose(P.set(lx, gy + 0.21 + step, lz), Q, S.set(1, 1, 1));
        legs.setMatrixAt(i * 4 + l, M);
      }
      // bleat
      s.bleat -= dt;
      if (s.bleat < 0) {
        s.bleat = 6 + Math.random() * 26;
        if (d < 46) audio.bleat(Math.max(0.15, 1 - d / 46));
      }
    }
    bodies.count = heads.count = sheep.length;
    legs.count = sheep.length * 4;
    bodies.instanceMatrix.needsUpdate = true;
    heads.instanceMatrix.needsUpdate = true;
    legs.instanceMatrix.needsUpdate = true;
  }

  function update(t, dt, x, z, speed) {
    updateBirds(t, dt, x, z);
    updateFlutter(t, x, z, speed);
    updateSheep(t, dt, x, z, speed);
  }
  update(0, 0.016, 0, 30, 0);
  return { group, update };
}
