// ---------------------------------------------------------------------------
// systems/projectiles.js — stone throwing (v4).
//
// Pool of 24 small dodecahedron stones with simple ballistic physics:
// thrown at v0 = dir * (14 + power * 10) with a slight up-aim assist,
// gravity 22 (same constant as the character controller), random spin.
// A stone despawns when it hits the terrain (dust puff + thud + bus
// 'projectile:land'), after 6 s of flight, or when it drifts more than
// 140 m from the camera. No damage numbers, no HUD — scope per contract.
//
// Animal interaction is bus-driven, matching how registry.js already
// consumes events: every ground hit emits 'projectile:land'
// { position, kind: 'stone' }; when the landing point is within 9 m of a
// wolf (positions from the optional opts.getAnimals() callback — the
// registry exposes a live `animals` array) we also emit 'wolf:scare'
// { position }, which the registry's flee AI listens for.
//
// API (V4_CONTRACTS.md §5):
//   createProjectiles({ scene, assets, World, vfx, audio, bus,
//                       getAnimals }) -> {
//     group,                          // caller adds it to the scene
//     update(dt, camera),
//     throwStone({ from, dir, power }),
//     active,                         // read-only live stones
//   }
//
// No imports — THREE and World are globals in the bundled classic script.
// ---------------------------------------------------------------------------

function createProjectiles(opts) {
  const o = opts || {};
  const WorldRef = o.World || (typeof World !== 'undefined' ? World : null);
  const vfx = o.vfx || null;
  const audio = o.audio || null;
  const bus = o.bus || null;
  const getAnimals = typeof o.getAnimals === 'function' ? o.getAnimals : null;

  // ----------------------------------------------------------- constants
  const POOL_SIZE = 24;
  const STONE_RADIUS = 0.055;          // dodecahedron radius (m)
  const STONE_COLOR = 0x8a8a86;        // untextured grey — keep it light
  const GRAVITY = 22;                  // m/s^2, matches the character ctrl
  const BASE_SPEED = 14;               // v0 = BASE + power * POWER_SPEED
  const POWER_SPEED = 10;
  const AIM_ASSIST_Y = 0.08;           // slight up-aim on the throw dir
  const GROUND_EPS = 0.03;             // hit tolerance above the terrain
  const LIFETIME = 6;                  // s in flight before despawn
  const DESPAWN_DIST = 140;            // m from camera
  const WOLF_SCARE_R = 9;              // m: stone landing near a wolf scares it
  const SPIN_MIN = 6, SPIN_MAX = 14;   // rad/s tumble

  const emit = (name, payload) => {
    if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
  };

  // -------------------------------------------------------------- pool
  // One shared geometry + material; meshes are created lazily up to
  // POOL_SIZE and recycled through a free-list (never more than 24).
  const group = new THREE.Group();
  const geo = new THREE.DodecahedronGeometry(STONE_RADIUS);
  const mat = new THREE.MeshStandardMaterial({
    color: STONE_COLOR,
    roughness: 1,
  });
  const pool = [];                     // all created meshes
  const free = [];                     // indices of idle meshes
  const active = [];                   // live stone records (read-only)

  function acquire() {
    let idx = free.pop();
    if (idx === undefined) {
      if (pool.length >= POOL_SIZE) return -1;      // pool exhausted
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      group.add(mesh);
      pool.push(mesh);
      idx = pool.length - 1;
    }
    return idx;
  }

  function release(s) {
    const mesh = pool[s.idx];
    mesh.visible = false;
    free.push(s.idx);
    const i = active.indexOf(s);
    if (i >= 0) active.splice(i, 1);
  }

  // ------------------------------------------------------------ throwing
  // from: THREE.Vector3-ish {x,y,z}; dir: throw direction (normalized or
  // not — we normalize); power: 0..1 (hold duration maps to this outside).
  function throwStone(t) {
    const p = t || {};
    const from = p.from;
    const dir = p.dir;
    if (!from || !dir) return null;
    if (!Number.isFinite(from.x) || !Number.isFinite(from.y) || !Number.isFinite(from.z)) return null;
    if (!Number.isFinite(dir.x) || !Number.isFinite(dir.y) || !Number.isFinite(dir.z)) return null;
    let power = Number.isFinite(p.power) ? p.power : 0.5;
    power = Math.max(0, Math.min(1, power));

    const idx = acquire();
    if (idx < 0) return null;                        // pool full: no throw

    const speed = BASE_SPEED + power * POWER_SPEED;
    const inv = 1 / (Math.hypot(dir.x, dir.y, dir.z) || 1);
    const dirX = dir.x * inv, dirY = dir.y * inv, dirZ = dir.z * inv;

    const s = {
      idx,
      x: from.x, y: from.y, z: from.z,
      vx: dirX * speed, vy: dirY * speed + AIM_ASSIST_Y * speed, vz: dirZ * speed,
      age: 0,
      sx: (Math.random() - 0.5) * 2,                 // spin axis (unit-ish)
      sy: (Math.random() - 0.5) * 2,
      sz: (Math.random() - 0.5) * 2,
      spin: SPIN_MIN + Math.random() * (SPIN_MAX - SPIN_MIN), // rad/s
      rx: Math.random() * Math.PI * 2,               // start rotation
      ry: Math.random() * Math.PI * 2,
      rz: Math.random() * Math.PI * 2,
    };
    const mesh = pool[idx];
    mesh.visible = true;
    mesh.position.set(s.x, s.y, s.z);
    mesh.rotation.set(s.rx, s.ry, s.rz);
    mesh.scale.setScalar(1);                         // in-hand -> air instantly
    active.push(s);

    if (audio && typeof audio.whoosh === 'function') {
      try { audio.whoosh(true); } catch (e) { /* audio must never break a throw */ }
    }
    return s;
  }

  // -------------------------------------------------------------- events
  function onLand(s, hitY) {
    if (vfx && typeof vfx.puffDust === 'function') {
      try { vfx.puffDust(s.x, hitY, s.z, 0.8); } catch (e) { /* ditto */ }
    }
    if (audio && typeof audio.hurt === 'function') {
      try { audio.hurt(); } catch (e) { /* ditto */ }
    }
    emit('projectile:land', { position: { x: s.x, y: hitY, z: s.z }, kind: 'stone' });

    // Wolf scare: landing within 9 m of any wolf. Positions come from the
    // getAnimals() callback (registry exposes a live `animals` array with
    // { kind, x, z } agents); without it we stay bus-only.
    if (getAnimals) {
      let animals = null;
      try { animals = getAnimals(); } catch (e) { animals = null; }
      if (animals && animals.length) {
        for (let i = 0; i < animals.length; i++) {
          const a = animals[i];
          if (!a || a.kind !== 'wolf') continue;
          if (!Number.isFinite(a.x) || !Number.isFinite(a.z)) continue;
          if (Math.hypot(a.x - s.x, a.z - s.z) <= WOLF_SCARE_R) {
            emit('wolf:scare', { position: { x: s.x, y: hitY, z: s.z }, wolf: a });
            break;                                   // one event per landing
          }
        }
      }
    }
  }

  // -------------------------------------------------------------- update
  function update(dt, camera) {
    if (!(dt > 0)) dt = 0;
    const cx = camera && Number.isFinite(camera.position.x) ? camera.position.x : null;
    const cy = camera && Number.isFinite(camera.position.y) ? camera.position.y : null;
    const cz = camera && Number.isFinite(camera.position.z) ? camera.position.z : null;

    for (let i = active.length - 1; i >= 0; i--) {
      const s = active[i];
      s.age += dt;
      s.vy -= GRAVITY * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;

      const mesh = pool[s.idx];
      mesh.position.set(s.x, s.y, s.z);
      s.rx += s.sx * s.spin * dt;
      s.ry += s.sy * s.spin * dt;
      s.rz += s.sz * s.spin * dt;
      mesh.rotation.set(s.rx, s.ry, s.rz);

      // ground hit (terrain heightfield, analytic — no raycast needed)
      const ground = WorldRef && typeof WorldRef.groundHeight === 'function'
        ? WorldRef.groundHeight(s.x, s.z) : 0;
      if (Number.isFinite(ground) && s.y <= ground + GROUND_EPS) {
        const hitY = Math.max(ground, s.y);
        onLand(s, hitY);
        release(s);
        continue;
      }
      // lifetime cap
      if (s.age >= LIFETIME) { release(s); continue; }
      // strayed too far from the camera
      if (cx !== null) {
        const dx = s.x - cx, dy = s.y - cy, dz = s.z - cz;
        if (dx * dx + dy * dy + dz * dz > DESPAWN_DIST * DESPAWN_DIST) {
          release(s);
          continue;
        }
      }
    }
  }

  return { group, update, throwStone, active };
}
