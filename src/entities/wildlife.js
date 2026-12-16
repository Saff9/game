// ---------------------------------------------------------------------------
// entities/wildlife.js — v5 wild horses.
//
// Multiple horse instances roam the valley: each is a REAL Equus mesh built
// from the embedded equus.bin via createModel() (own skeleton — no clone
// skinning bugs), with its own createHorseAnimator. Behaviour: graze /
// wander / flee (galloping player or wolves nearby) / approach when the
// player stands still with an apple in hand (tame bait).
//
// One of them (closest within whistle range) can be CALLED with the
// player's whistle — it walks over so the player can mount. Mounting a
// wild horse swaps the player's mount reference (game.js handles that via
// the bus event 'wildhorse:mount').
//
// Plain script style: THREE, World, createModel, createHorseAnimator,
// createHorseRig are globals in the bundle (engine/ builds before
// entities/). No imports.
//
// API: createWildlife(assets, bus, audio, vfx) -> {
//   update(dt, t, playerPos, playerSpeed, phase),
//   group,                       // add to scene
//   horses,                      // live agents (read-only)
//   nearestHorse(pos, r),        // -> agent | null
//   callHorse(pos),              // whistle bait: nearest horse walks over
//   dispose(),
// }
// ---------------------------------------------------------------------------

function createWildlife(assets, bus, audio, vfx) {
  const CELL = World.MACRO;              // 256 m
  const CAP = 8;                         // live wild horses
  const R_FLEE_PLAYER = 12;              // galloping player inside -> flee
  const R_FLEE_WOLF = 16;
  const R_APPROACH = 22;                 // still player w/ apple -> approach
  const FLEE_SPEED = 7.2;
  const WANDER_SPEED = 0.7;             // v6: gentle amble, not marching
  const TURN_RATE = 1.9;                 // rad/s
  const GRAZE_MIN = 18, GRAZE_MAX = 40;  // v6: herds graze long (calm)
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const group = new THREE.Group();
  const horses = [];
  const cells = new Map();               // cellKey -> { horses: [] }

  // deterministic LCG (props.js pattern)
  function rng(seed) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
  }
  const cellSeed = (cx, cz) =>
    ((Math.imul(cx | 0, 0x9e3779b1) ^ Math.imul(cz | 0, 0x85ebca6b) ^ 0x7f4a) >>> 0);

  // ------------------------------------------------------------ builder
  // One shared geometry via createModel per horse is wasteful — but
  // createModel builds geometry+rig together. We call it once per horse
  // (equus.bin is ~1.2 MB decoded; six horses is fine memory-wise) and
  // reuse the SHARED horseMaterial the game already made.
  let sharedMat = null;
  function buildHorseMesh(mat) {
    try {
      const buf = assets.toGLBBuffer
        ? null
        : null;
      return null;
    } catch (e) { return null; }
  }
  void buildHorseMesh;

  // The mesh factory: game.js passes its own createHorseMesh() (built on
  // the same pipeline as the player's mount) so this module stays decoupled
  // from the model pipeline details.
  let horseFactory = null;
  function setHorseFactory(fn, material) {
    horseFactory = fn;
    sharedMat = material || null;
  }

  function makeHorse(x, z, coat, id) {
    if (!horseFactory) return null;
    const rig = horseFactory();          // { mesh, animator } or null
    if (!rig || !rig.mesh) return null;
    const root = new THREE.Group();
    root.add(rig.mesh);
    if (sharedMat) rig.mesh.material = sharedMat;
    group.add(root);
    const heading = Math.random() * TAU;
    const h = {
      id: id || ('wild_' + Math.floor(Math.random() * 1e6)),
      root, mesh: rig.mesh, animator: rig.animator || null,
      x, z, heading, desiredHeading: heading,
      speed: 0, animSpeed: 0,
      state: 'graze',                    // graze | wander | flee | approach | called
      timer: 2 + Math.random() * 4,
      animPhase: Math.random(),
      coat: coat || 'bay',
      bobPhase: Math.random() * TAU,
      soundT: 6 + Math.random() * 20,
      fleeFrom: null,
      blob: vfx && vfx.blobDisc ? vfx.blobDisc() : null,
    };
    if (h.blob) {
      h.blob.material.opacity = 0.5;
      const s = 1.0;
      h.blob.scale.set(s, s, 1);
      group.add(h.blob);
    }
    horses.push(h);
    return h;
  }

  // ------------------------------------------------------------ streaming
  // Spawn 0-2 wild horses per meadow cell (deterministic), cap CAP live.
  function updateCells(px, pz) {
    const ccx = Math.floor(px / CELL), ccz = Math.floor(pz / CELL);
    for (let cx = ccx - 2; cx <= ccx + 2; cx++) {
      for (let cz = ccz - 2; cz <= ccz + 2; cz++) {
        const key = cx + ',' + cz;
        if (cells.has(key)) continue;
        const rec = { horses: [] };
        cells.set(key, rec);
        const f = World.cellFeature(cx, cz);
        if (f.kind !== 'meadow' && f.kind !== 'grove') continue;
        const r = rng(cellSeed(cx, cz));
        // every meadow/grove in range hosts horses (count varies 1-2);
        // the first LCG draw of neighbouring cells correlates badly, so
        // the presence roll is skipped entirely — variety comes from count.
        const n = 1 + Math.floor(r() * 2);   // 1-2
        for (let i = 0; i < n && horses.length < CAP; i++) {
          const x = cx * CELL + 30 + r() * (CELL - 60);
          const z = cz * CELL + 30 + r() * (CELL - 60);
          const h = makeHorse(x, z, r() < 0.3 ? 'grey' : 'bay',
            'wild_' + cx + '_' + cz + '_' + i);
          if (h) rec.horses.push(h);
        }
      }
    }
    // despawn far cells (beyond 1.5 cells)
    for (const [key, rec] of cells) {
      const [cx, cz] = key.split(',').map(Number);
      if (Math.abs(cx - ccx) > 3 || Math.abs(cz - ccz) > 3) {
        for (const h of rec.horses) removeHorse(h);
        cells.delete(key);
      }
    }
  }

  function removeHorse(h) {
    const i = horses.indexOf(h);
    if (i >= 0) horses.splice(i, 1);
    if (h.root.parent) h.root.parent.remove(h.root);
    if (h.blob && h.blob.parent) h.blob.parent.remove(h.blob);
  }

  // ---- proximity guarantee: keep at least one horse within call range
  // (whistle) of the player. The deterministic cell layout can leave every
  // meadow outside the ring, especially early in the run.
  let guaranteeT = 0;
  let firstRun = true;
  function ensureNearby(dt, px, pz) {
    guaranteeT -= dt;
    if (guaranteeT > 0 && !firstRun) return;
    guaranteeT = 5;
    firstRun = false;
    let bd = Infinity;
    for (const h of horses) {
      const d = Math.hypot(h.x - px, h.z - pz);
      if (d < bd) bd = d;
    }
    if (bd < 90) return;
    // CAP hit: evict the FARTHEST horse, then spawn a nearer one
    if (horses.length >= CAP) {
      let far = null, fd = -1;
      for (const h of horses) {
        const d = Math.hypot(h.x - px, h.z - pz);
        if (d > fd) { fd = d; far = h; }
      }
      if (far && fd > 140) {
        // remove from its cell record too
        for (const rec of cells.values()) {
          const i = rec.horses.indexOf(far);
          if (i >= 0) rec.horses.splice(i, 1);
        }
        removeHorse(far);
      } else return;
    }
    // spawn toward a random nearby offset (70-90 m), avoiding ponds
    const ang = Math.random() * TAU;
    const dist = 70 + Math.random() * 20;
    let x = px + Math.sin(ang) * dist, z = pz + Math.cos(ang) * dist;
    const ccx = Math.floor(x / CELL), ccz = Math.floor(z / CELL);
    const f = World.cellFeature(ccx, ccz);
    if (f.kind === 'pond') { guaranteeT = 0.5; return; }   // quick retry
    const h = makeHorse(x, z, 'bay', 'wild_near_' + Math.floor(tNow / 5));
    if (h) h.state = 'wander';
  }
  let tNow = 0;

  // ---------------------------------------------------------------- AI
  function turnToward(h, tx, tz, dt, rate) {
    const want = Math.atan2(tx - h.x, tz - h.z);
    let d = want - h.heading;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    h.heading += clamp(d, -(rate || TURN_RATE) * dt, (rate || TURN_RATE) * dt);
  }

  function update(dt, t, playerPos, playerSpeed, phase, wolvesNear) {
    tNow = t;
    updateCells(playerPos.x, playerPos.z);
    ensureNearby(dt, playerPos.x, playerPos.z);
    for (const h of horses) {
      // ---- flee triggers
      const dP = Math.hypot(playerPos.x - h.x, playerPos.z - h.z);
      if (h.state !== 'flee' && h.state !== 'called') {
        let flee = false, fx = 0, fz = 0;
        if (playerSpeed > 4.5 && dP < R_FLEE_PLAYER) {
          flee = true; fx = playerPos.x; fz = playerPos.z;
        }
        if (Array.isArray(wolvesNear)) {
          for (const w of wolvesNear) {
            const d = Math.hypot(w.x - h.x, w.z - h.z);
            if (d < R_FLEE_WOLF) { flee = true; fx = w.x; fz = w.z; break; }
          }
        }
        if (flee) {
          h.state = 'flee';
          h.timer = 3.5 + Math.random() * 2.5;
          h.fleeFrom = { x: fx, z: fz };
          if (audio && typeof audio.whinny === 'function' && Math.random() < 0.6) {
            audio.whinny();
          }
        }
      }

      // ---- state machine
      h.timer -= dt;
      if (h.state === 'graze') {
        h.speed = 0;
        // v6: subtle head-turn drift while grazing (no walking)
        h.heading += Math.sin(t * 0.3 + h.bobPhase) * 0.04 * dt;
        if (h.timer <= 0) {
          h.state = 'wander';
          h.timer = 2.5 + Math.random() * 3;   // v6: brief strolls only
          h.desiredHeading = Math.random() * TAU;
        }
      } else if (h.state === 'wander') {
        h.speed = WANDER_SPEED;
        h.heading += (h.desiredHeading - h.heading) * Math.min(1, dt * 1.2);
        if (h.timer <= 0) {
          h.state = 'graze';
          h.timer = GRAZE_MIN + Math.random() * (GRAZE_MAX - GRAZE_MIN);
        }
      } else if (h.state === 'flee') {
        h.speed = FLEE_SPEED;
        if (h.fleeFrom) {
          // run away from the threat
          const away = Math.atan2(h.x - h.fleeFrom.x, h.z - h.fleeFrom.z);
          let d = away - h.heading;
          while (d > Math.PI) d -= TAU;
          while (d < -Math.PI) d += TAU;
          h.heading += clamp(d, -2.6 * dt, 2.6 * dt);
        }
        if (h.timer <= 0) {
          h.state = 'graze';
          h.timer = 3 + Math.random() * 4;
          h.fleeFrom = null;
        }
      } else if (h.state === 'approach' || h.state === 'called') {
        h.speed = WANDER_SPEED * 1.6;
        turnToward(h, playerPos.x, playerPos.z, dt, 2.2);
        const d = Math.hypot(playerPos.x - h.x, playerPos.z - h.z);
        if (d < 3.2) { h.state = 'graze'; h.timer = 5 + Math.random() * 4; }
        if (h.timer <= 0) { h.state = 'graze'; h.timer = 3; }
      }

      // ---- integrate motion
      if (h.speed > 0.01) {
        h.x += Math.sin(h.heading) * h.speed * dt;
        h.z += Math.cos(h.heading) * h.speed * dt;
      }
      h.animSpeed += (h.speed - h.animSpeed) * Math.min(1, dt * 4);

      // ---- place + animate
      const gy = World.groundHeight(h.x, h.z);
      h.root.position.set(h.x, gy, h.z);
      h.root.rotation.y = h.heading;
      if (h.animator) {
        try {
          // v6: stride-matched playback for wild horses too
          if (typeof h.animator.setGroundSpeed === 'function') {
            h.animator.setGroundSpeed(h.animSpeed);
          } else h.animator.setSpeed(h.animSpeed);
          h.animator.update(dt);
        } catch (e) { /* keep last pose */ }
      } else if (h.mesh && h.mesh.material) {
        // cheap fallback: shader-phase bob (not used when factory gives animators)
      }
      if (h.blob) {
        h.blob.position.set(h.x, gy + 0.02, h.z);
      }

      // ---- ambient sounds (snort/whinny when the player is near)
      h.soundT -= dt;
      if (h.soundT <= 0) {
        h.soundT = 14 + Math.random() * 26;
        if (dP < 30 && audio && typeof audio.S === 'function') {
          audio.S(Math.random() < 0.4 ? 'neigh' : 'snort');
        }
      }
    }
  }

  function nearestHorse(pos, r) {
    let best = null, bd = r == null ? Infinity : r;
    for (const h of horses) {
      const d = Math.hypot(h.x - pos.x, h.z - pos.z);
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }

  function callHorse(pos) {
    const h = nearestHorse(pos, 100);
    if (!h) return false;
    h.state = 'called';
    h.timer = 12;
    return true;
  }

  return {
    update, group, horses,
    nearestHorse, callHorse,
    setHorseFactory,
    get cellsCount() { return cells.size; },
  };
}
