// ---------------------------------------------------------------------------
// entities/registry.js — streaming animal entity manager with AI (v3).
//
// Plain script style, no imports/exports: THREE and World are globals (the
// build concatenates core/ before entities/).
//
// API (CONTRACTS.md + task spec):
//   createRegistry(assets, bus, audio, vfx) -> {
//     update(dt, t, playerPos, playerSpeed, timeOfDay, phase, playerHurt),
//     updateTorch(bool),          // wolves flee torches while on
//     group,                      // add to scene (bodies + blob shadows)
//     animals,                    // live agents (read-only for others)
//     nearestFriendly(pos, r),    // -> { kind, x, z, dist } | null
//     spawnAt(kind, x, z),        // manual spawn (debug/quests) -> agent
//   }
//
// Conventions:
//   heading = atan2(dx, dz)  =>  dx = sin(h), dz = cos(h). Models are assumed
//   to face +Z at rotation.y = 0, so obj3d.rotation.y = heading points them
//   along their motion. (If the GLB sculpts turn out to face -Z the lead
//   applies ONE global pi offset at asset load — not per-instance here.)
//
// Streaming: macro-cells within 1 cell of the player (3x3). Spawns are
// DETERMINISTIC per cell (LCG seeded from cell coords, props.js pattern), so
// a cell that re-enters range respawns the same animals (same ids, kinds and
// positions). Caps: 24 friendly + 8 wolves live at once; when a cap is hit
// the farthest active cell (that owns an animal of the needed type) is
// dropped first and suppressed until it leaves range (no thrash).
//
// Agents: { id, kind, obj3d, x, z, heading, speed, state, hp, homeX, homeZ,
//           timer, bobPhase, blob, cellKey } plus private behaviour fields.
// ---------------------------------------------------------------------------

function createRegistry(assets, bus, audio, vfx) {
  // ----------------------------------------------------------- constants
  const CELL = World.MACRO;              // 256 m macro-cell
  const CAP_FRIENDLY = 24;
  const CAP_WOLF = 8;
  const GALLOP = 5;                      // player m/s that counts as gallop
  const R_FLEE_WOLF = 14;                // friendly flees a wolf inside this
  const R_FLEE_PLAYER = 10;              // ...or a galloping player inside this
  const R_HEAR = 46;                     // animal sound audible range (m)
  const R_CHASE = 60;                    // wolf chase trigger (m)
  const R_ATTACK = 1.7;                  // wolf lunge range (m)
  const R_TORCH = 18;                    // wolves fear a torch inside this (m)
  const R_WAKE = 25;                     // sleeping wolf wakes inside this (m)
  const TERRITORY = 400;                 // wolf territory around den (m)
  const TERRITORY_GIVEUP = 480;          // chase gives up beyond this (m)
  const SOUND_GATE = 0.8;                // max 1 animal sound / 0.8 s (global)
  const TURN_RATE = 2.5;                 // heading slew (rad/s)
  const LIE_ANGLE = 1.35;                // lying-down rotation.z
  const LIE_RATE = LIE_ANGLE / 1.5;      // lie down / get up over 1.5 s
  const ORBIT_R = 3;                     // wolf circles the player at this (m)

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const volByDist = (d) => clamp(1 - d / R_HEAR, 0.15, 1);
  const KIND_FALLBACK = {
    cow: { height: 1.4, radius: 0.7 },
    goat: { height: 0.9, radius: 0.35 },
    sheep: { height: 0.95, radius: 0.4 },
    wolf: { height: 0.85, radius: 0.35 },
  };

  // Deterministic per-cell rng — same LCG pattern as props.js.
  const rng = (seed) => {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
  };
  const cellSeed = (cx, cz) =>
    ((Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 2971215073) ^ 0x51ab) >>> 0);

  // --------------------------------------------------------------- state
  const group = new THREE.Group();
  const animals = [];
  const cells = new Map();         // 'cx,cz' -> { key, cx, cz, dist, agents }
  const manualCells = new Map();   // 'manual_cx,cz' -> { key, cx, cz, agents }
  const suppressed = new Set();    // cells dropped by caps; retried once out of range
  let torchOn = false;
  let tNow = 0;
  let lastSoundT = -1e9;
  let playerCellKey = '0,0';
  let idSeq = 0;

  // -------------------------------------------------------- spawn helpers
  function infoFor(kind) {
    const i = assets && assets.info ? assets.info(kind) : null;
    return i || KIND_FALLBACK[kind] || { height: 1, radius: 0.5 };
  }

  // Find a named head/neck node once (subtle nod; skipped when absent).
  function findHeadNode(obj3d) {
    if (!obj3d || !obj3d.traverse) return null;
    let found = null;
    obj3d.traverse((o) => {
      if (found || !o.name) return;
      if (/head|neck/i.test(o.name) && o !== obj3d) found = o;
    });
    return found;
  }

  function makeAgent(kind, x, z, cellKey, cellCx, cellZ, id, homeX, homeZ, rand) {
    const obj3d = assets.spawn(kind);
    const inf = infoFor(kind);
    let blob = null;
    if (vfx && vfx.blobDisc) {
      blob = vfx.blobDisc();
      blob.material.opacity = 0.55;
      const s = inf.radius * 1.6;
      blob.scale.set(s, s, 1);
      group.add(blob);               // parented to the registry group, NOT the
    }                                // body: stays flat while the body bobs
    group.add(obj3d);
    const heading = rand() * TAU;
    const a = {
      id, kind, obj3d, x, z,
      heading, desiredHeading: heading,
      speed: 0, animSpeed: 0,
      state: kind === 'wolf' ? 'wander' : 'graze',
      hp: kind === 'wolf' ? 40 : 30,
      homeX, homeZ,
      timer: 3 + rand() * 6,          // first graze / direction-change timer
      bobPhase: rand() * TAU,
      blob, cellKey, cellCx, cellZ,
      // private behaviour fields
      wanderSpeed: 0.6,
      sleepZ: 0, pitch: 0,
      soundT: tNow + 3 + rand() * 9,
      growled: false, attackCd: 0, lungeT: 0, circleT: 0,
      provoked: 0, drinkCd: 0,
      tx: 0, tz: 0,                   // drink target
      circleDir: rand() < 0.5 ? 1 : -1,
      headNode: findHeadNode(obj3d),
    };
    animals.push(a);
    return a;
  }

  function despawnAgent(a) {
    const i = animals.indexOf(a);
    if (i >= 0) animals.splice(i, 1);
    if (a.obj3d && a.obj3d.parent) a.obj3d.parent.remove(a.obj3d);
    if (a.blob && a.blob.parent) a.blob.parent.remove(a.blob);
  }

  function despawnCellAgents(rec) {
    for (const a of rec.agents.slice()) despawnAgent(a);
    rec.agents.length = 0;
  }

  // ------------------------------------------------------------ placement
  // Random point in a cell that is not inside a pond (retry a few times).
  function jitterInCell(cx, cz, r, f) {
    const ccx = cx * CELL + CELL / 2;
    const ccz = cz * CELL + CELL / 2;
    for (let tries = 0; tries < 8; tries++) {
      const x = ccx + (r() - 0.5) * (CELL - 40);
      const z = ccz + (r() - 0.5) * (CELL - 40);
      if (!f || f.kind !== 'pond') return { x, z };
      if (Math.hypot(x - f.x, z - f.z) > f.r + 3) return { x, z };
    }
    const ang = r() * TAU;                     // last resort: pond ring
    const cxp = f ? f.x : ccx, czp = f ? f.z : ccz;
    const d = (f ? f.r : 0) + 6;
    return { x: cxp + Math.sin(ang) * d, z: czp + Math.cos(ang) * d };
  }

  function spawnCell(cx, cz, dist) {
    const key = cx + ',' + cz;
    const r = rng(cellSeed(cx, cz));
    const f = World.cellFeature(cx, cz);
    const rec = { key, cx, cz, dist, agents: [] };
    cells.set(key, rec);                       // record kept even when empty:
                                               // a no-flock meadow must not
                                               // re-roll every frame

    // ---- deterministic spawn plan for this cell kind
    const plan = [];                           // [{ kind, x, z, homeX, homeZ }]
    if (f.kind === 'meadow') {
      if (r() < 0.55) {                        // one flock per cell, one kind
        const pick = r();
        let kind, n;
        if (pick < 0.40) { kind = 'sheep'; n = 3 + Math.floor(r() * 3); }   // 3-5
        else if (pick < 0.72) { kind = 'goat'; n = 2 + Math.floor(r() * 2); } // 2-3
        else { kind = 'cow'; n = 2 + Math.floor(r() * 2); }                // 2-3
        const base = jitterInCell(cx, cz, r, null);
        for (let i = 0; i < n; i++) {
          const p = jitterInCell(cx, cz, r, null);
          // flock members loosely clustered around the base point
          const x = clamp(base.x + (p.x - (cx * CELL + CELL / 2)) * 0.25,
            cx * CELL + 8, (cx + 1) * CELL - 8);
          const z = clamp(base.z + (p.z - (cz * CELL + CELL / 2)) * 0.25,
            cz * CELL + 8, (cz + 1) * CELL - 8);
          plan.push({ kind, x, z, homeX: x, homeZ: z });
        }
      }
    } else if (f.kind === 'den') {
      const n = 2 + Math.floor(r() * 3);       // 2-4 wolves around the den
      for (let i = 0; i < n; i++) {
        const ang = r() * TAU;
        const d = 4 + r() * 10;
        plan.push({
          kind: 'wolf',
          x: f.x + Math.sin(ang) * d,
          z: f.z + Math.cos(ang) * d,
          homeX: f.x, homeZ: f.z,              // territory anchor = den center
        });
      }
    } else if (f.kind === 'grove' || f.kind === 'pond' || f.kind === 'hamlet') {
      if (r() < 0.20) {                        // small mixed group
        const n = 1 + Math.floor(r() * 2);     // 1-2 of any friendly kind
        for (let i = 0; i < n; i++) {
          const pick = r();
          const kind = pick < 0.34 ? 'sheep' : pick < 0.67 ? 'goat' : 'cow';
          const p = jitterInCell(cx, cz, r, f);
          plan.push({ kind, x: p.x, z: p.z, homeX: p.x, homeZ: p.z });
        }
      }
    }

    // ---- spawn the plan under the caps (drop farthest cells first).
    // ids use the plan index, so a cell respawns with identical ids even
    // if cap skips changed which members made it in last time.
    for (let pi = 0; pi < plan.length; pi++) {
      const p = plan[pi];
      const wolf = p.kind === 'wolf';
      const cap = wolf ? CAP_WOLF : CAP_FRIENDLY;
      let count = 0;
      for (const a of animals) if ((a.kind === 'wolf') === wolf) count++;
      while (count >= cap && evictFarthest(dist, wolf)) {
        count = 0;
        for (const a of animals) if ((a.kind === 'wolf') === wolf) count++;
      }
      if (count >= cap) continue;              // nothing farther to drop
      const id = p.kind + '_' + cx + '_' + cz + '_' + pi;
      const a = makeAgent(p.kind, p.x, p.z, key, cx, cz, id, p.homeX, p.homeZ, r);
      rec.agents.push(a);
    }
    return rec;
  }

  // Drop the active cell farthest from the player that owns an animal of the
  // needed type (never the player's own cell, never one at or inside minDist).
  // Returns true if one was dropped.
  function evictFarthest(minDist, wantWolf) {
    let worst = null;
    let wd = minDist;
    for (const rec of cells.values()) {
      if (rec.key === playerCellKey) continue;
      let hasType = false;
      for (const a of rec.agents) { if ((a.kind === 'wolf') === wantWolf) { hasType = true; break; } }
      if (!hasType) continue;
      if (rec.dist > wd) { wd = rec.dist; worst = rec; }
    }
    if (!worst) return false;
    despawnCellAgents(worst);
    cells.delete(worst.key);
    suppressed.add(worst.key);               // no thrash: retry once out of range
    return true;
  }

  // ------------------------------------------------------------- streaming
  function updateCells(px, pz) {
    const pcx = Math.floor(px / CELL);
    const pcz = Math.floor(pz / CELL);
    playerCellKey = pcx + ',' + pcz;

    // wanted: 3x3 neighbourhood with each cell's distance to the player
    const wanted = new Map();
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const cx = pcx + i, cz = pcz + j;
        const ccx = cx * CELL + CELL / 2, ccz = cz * CELL + CELL / 2;
        wanted.set(cx + ',' + cz, Math.hypot(ccx - px, ccz - pz));
      }
    }

    // despawn cells that left range; refresh distances
    for (const [key, rec] of Array.from(cells)) {
      if (!wanted.has(key)) {
        despawnCellAgents(rec);
        cells.delete(key);
      } else {
        rec.dist = wanted.get(key);
      }
    }
    // suppressed cells get a fresh chance once they leave range
    for (const key of Array.from(suppressed)) {
      if (!wanted.has(key)) suppressed.delete(key);
    }
    // manual (spawnAt) cells stream like normal ones
    for (const [key, rec] of Array.from(manualCells)) {
      if (Math.max(Math.abs(rec.cx - pcx), Math.abs(rec.cz - pcz)) > 1) {
        despawnCellAgents(rec);
        manualCells.delete(key);
      }
    }

    // spawn missing cells, nearest first (caps keep the nearest animals)
    const missing = [];
    for (const [key] of wanted) {
      if (!cells.has(key) && !suppressed.has(key)) missing.push(key);
    }
    missing.sort((a, b) => wanted.get(a) - wanted.get(b));
    for (const key of missing) {
      const c = key.split(',');
      spawnCell(+c[0], +c[1], wanted.get(key));
    }
  }

  // ------------------------------------------------------------ audio gate
  // Global rate limit: max one animal sound per SOUND_GATE across everyone.
  // Per animal: 6-14 s (soundT) unless force (one-shot signals like growls).
  // vol attenuates with distance to the player: clamp(1 - d/46, 0.15, 1).
  // Returns true when the sound actually played.
  function trySound(a, px, pz, fn, force) {
    if (tNow - lastSoundT < SOUND_GATE) return false;
    if (!force && tNow < a.soundT) return false;
    const d = Math.hypot(a.x - px, a.z - pz);
    if (d > R_HEAR) return false;
    lastSoundT = tNow;
    if (!force) a.soundT = tNow + 6 + (a.bobPhase / TAU) * 8;
    if (fn && audio) fn(volByDist(d));
    return true;
  }

  const SOUND_FN = {
    cow: (v) => { if (audio && audio.cowMoo) audio.cowMoo(v); },
    sheep: (v) => { if (audio && audio.sheepBaa) audio.sheepBaa(v); },
    goat: (v) => { if (audio && audio.goatBleat) audio.goatBleat(v); },
    wolf: (v) => { if (audio && audio.wolfGrowl) audio.wolfGrowl(v); },
  };

  // -------------------------------------------------------------- helpers
  function steerTo(a, tx, tz) {
    a.desiredHeading = Math.atan2(tx - a.x, tz - a.z);
  }

  // Turn away from water: if the next position lands in a pond, reflect the
  // desired heading away from the pond center.
  function avoidWater(a, nx, nz) {
    const f = World.cellFeature(Math.floor(nx / CELL), Math.floor(nz / CELL));
    if (f.kind !== 'pond') return;
    if (Math.hypot(nx - f.x, nz - f.z) > f.r - 1) return;
    a.desiredHeading = Math.atan2(a.x - f.x, a.z - f.z) + (Math.PI / 2) * a.circleDir;
  }

  function moveAgent(a, dt, speed) {
    a.speed = speed;
    a.animSpeed = speed;
    if (speed <= 0.001) return;
    // smooth heading toward desired (max TURN_RATE rad/s)
    let dh = a.desiredHeading - a.heading;
    while (dh > Math.PI) dh -= TAU;
    while (dh < -Math.PI) dh += TAU;
    const maxTurn = TURN_RATE * dt;
    a.heading += clamp(dh, -maxTurn, maxTurn);
    const nx = a.x + Math.sin(a.heading) * speed * dt;
    const nz = a.z + Math.cos(a.heading) * speed * dt;
    avoidWater(a, nx, nz);
    a.x += Math.sin(a.heading) * speed * dt;
    a.z += Math.cos(a.heading) * speed * dt;
  }

  // ---------------------------------------------------------------- wolf AI
  function updateWolf(a, dt, px, pz, playerSpeed, phase, playerHurt) {
    const dPlayer = Math.hypot(a.x - px, a.z - pz);
    const night = phase === 'night';
    // chase trigger (spec): player within 60 m AND (night OR hurt OR gallop)
    const chaseTrigger = dPlayer < R_CHASE &&
      (night || playerHurt || playerSpeed > GALLOP);

    // panic: torch nearby or badly hurt → flee regardless of state
    if (a.state !== 'flee' && ((torchOn && dPlayer < R_TORCH) || a.hp < 25)) {
      a.state = 'flee';
      a.timer = 5;                            // run away 6 m/s for 5 s
      a.growled = false;
      a.provoked = 1;
      a.desiredHeading = Math.atan2(a.x - px, a.z - pz);
      // whimper: quiet growl, best effort (may lose the global sound gate)
      trySound(a, px, pz, () => { if (audio && audio.wolfGrowl) audio.wolfGrowl(0.3); }, true);
    }

    if (a.kind === 'wolf' && a.scaredT > 0 && a.state !== 'flee') {
      a.state = 'flee'; a.timer = a.scaredT;
    }
    if (a.scaredT > 0) a.scaredT -= dt;
    switch (a.state) {
      case 'sleep':
        // day sleeper: wakes when the player comes within 25 m, or at dusk
        if (dPlayer < R_WAKE) { a.state = 'wander'; a.timer = 1; a.provoked = 1; break; }
        if (phase !== 'day') { a.state = 'wander'; a.timer = 1; break; }
        if (chaseTrigger) { a.state = 'chase'; a.growled = false; a.provoked = 1; break; }
        moveAgent(a, dt, 0);
        break;

      case 'wander': {
        if (a.provoked > 0 && dPlayer > R_CHASE) a.provoked = 0;
        // sleep at day unless provoked (player within 25 m keeps them up)
        if (phase === 'day' && a.provoked <= 0 && dPlayer >= R_WAKE) {
          a.state = 'sleep';
          break;
        }
        if (chaseTrigger) { a.state = 'chase'; a.growled = false; break; }
        a.timer -= dt;
        if (a.timer <= 0) {                   // direction change every 4-8 s
          a.timer = 4 + Math.random() * 4;
          a.desiredHeading = Math.random() * TAU;
        }
        // territory: steer back toward the den when beyond 400 m
        if (Math.hypot(a.x - a.homeX, a.z - a.homeZ) > TERRITORY) steerTo(a, a.homeX, a.homeZ);
        moveAgent(a, dt, 1.2);                // lope
        break;
      }

      case 'chase': {
        const dHome = Math.hypot(a.x - a.homeX, a.z - a.homeZ);
        if (dPlayer > R_CHASE + 12 || dHome > TERRITORY_GIVEUP ||
            (!chaseTrigger && dPlayer > 20)) {   // trigger conditions lapsed
          a.state = 'wander';
          a.timer = 1;
          break;
        }
        if (!a.growled) a.growled = trySound(a, px, pz, SOUND_FN.wolf, true); // once per chase
        if (dPlayer < R_ATTACK) {
          a.state = 'attack';
          a.attackCd = 0;
          a.lungeT = 0;
          a.circleT = 0;
          break;
        }
        steerTo(a, px, pz);
        moveAgent(a, dt, 5.2);                // straight at the player
        break;
      }

      case 'attack': {
        if (Math.hypot(a.x - px, a.z - pz) > R_CHASE + 12) { a.state = 'wander'; a.timer = 1; break; }
        a.attackCd = Math.max(0, a.attackCd - dt);
        if (a.circleT > 0) a.circleT = Math.max(0, a.circleT - dt);
        if (a.attackCd > 0 || a.circleT > 0) {
          // cooldown 1.2 s then circle ~2 s at 3 m before the next lunge
          const ang = Math.atan2(a.x - px, a.z - pz);
          steerTo(a, px + Math.sin(ang + a.circleDir * 0.9) * ORBIT_R,
                  pz + Math.cos(ang + a.circleDir * 0.9) * ORBIT_R);
          moveAgent(a, dt, 2.4);
          break;
        }
        // lunge: quick burst; land the hit when close enough
        steerTo(a, px, pz);
        moveAgent(a, dt, 7.5);
        a.lungeT += dt;
        const close = Math.hypot(a.x - px, a.z - pz) <= R_ATTACK + 0.4;
        if (close || a.lungeT > 1.0) {
          if (close) {
            bus.emit('wolf:attack', { dmg: 8 + Math.random() * 7, x: a.x, z: a.z });
            if (vfx && vfx.hitSpark) vfx.hitSpark(px, World.groundHeight(px, pz) + 1, pz);
          }
          a.attackCd = 1.2;                   // cooldown, then 2 s circle
          a.circleT = 2;
          a.lungeT = 0;
        }
        break;
      }

      case 'flee': {
        a.timer -= dt;
        a.desiredHeading = Math.atan2(a.x - px, a.z - pz);   // straight away
        const dHome = Math.hypot(a.x - a.homeX, a.z - a.homeZ);
        if (dHome > TERRITORY) {              // bend back toward territory
          a.desiredHeading = (a.desiredHeading +
            Math.atan2(a.homeX - a.x, a.homeZ - a.z)) / 2;
        }
        moveAgent(a, dt, 6);
        if (a.timer <= 0) { a.state = 'wander'; a.timer = 1; }
        break;
      }
    }
  }

  // ----------------------------------------------------------- friendly AI
  function updateFriendly(a, dt, px, pz, playerSpeed, phase) {
    const dPlayer = Math.hypot(a.x - px, a.z - pz);

    // --- flee triggers: wolf within 14 m OR galloping player within 10 m
    if (a.state !== 'flee') {
      let wx = 0, wz = 0, wd = R_FLEE_WOLF;
      for (const o of animals) {
        if (o.kind !== 'wolf') continue;
        const d = Math.hypot(a.x - o.x, a.z - o.z);
        if (d < wd) { wd = d; wx = o.x; wz = o.z; }
      }
      const gallopNear = playerSpeed > GALLOP && dPlayer < R_FLEE_PLAYER;
      if (wd < R_FLEE_WOLF || gallopNear) {
        a.state = 'flee';                     // run 3.2 m/s away for 4 s
        a.timer = 4;
        const fromPlayer = gallopNear || wd >= R_FLEE_WOLF;
        a.desiredHeading = Math.atan2(
          a.x - (fromPlayer ? px : wx),
          a.z - (fromPlayer ? pz : wz));
      }
    }

    // --- night sleep / dawn wake (fleeing animals finish fleeing first)
    if (phase === 'night') {
      if (a.state !== 'flee' && a.state !== 'sleep') a.state = 'sleep';
    } else if (a.state === 'sleep') {
      a.state = 'wander';
      a.timer = 1 + Math.random() * 2;
    }

    // --- dawn/dusk drink at the pond in their own cell
    a.drinkCd = Math.max(0, a.drinkCd - dt);
    if ((phase === 'dawn' || phase === 'dusk') && a.drinkCd <= 0 &&
        a.state !== 'flee' && a.state !== 'sleep' && a.state !== 'drink') {
      const f = World.cellFeature(a.cellCx, a.cellZ);
      if (f.kind === 'pond') {
        // nearest point on the pond edge; approach stays outside the water
        const ang = Math.atan2(a.x - f.x, a.z - f.z);
        a.tx = f.x + Math.sin(ang) * (f.r + 1.5);
        a.tz = f.z + Math.cos(ang) * (f.r + 1.5);
        a.state = 'drink';
        a.timer = 0;
      }
    }

    if (a.kind === 'wolf' && a.scaredT > 0 && a.state !== 'flee') {
      a.state = 'flee'; a.timer = a.scaredT;
    }
    switch (a.state) {
      case 'sleep':
        moveAgent(a, dt, 0);
        break;

      case 'graze':
        a.timer -= dt;                        // stationary 3-9 s
        moveAgent(a, dt, 0);
        if (a.timer <= 0) {
          a.state = 'wander';
          a.timer = 4 + Math.random() * 6;    // walk 4-10 s
          a.desiredHeading = a.heading + (Math.random() - 0.5) * 2.4;
          a.wanderSpeed = a.kind === 'cow' ? 0.4 : 0.5 + Math.random() * 0.4;
        }
        break;

      case 'wander': {
        a.timer -= dt;
        if (Math.hypot(a.x - a.homeX, a.z - a.homeZ) > 60) steerTo(a, a.homeX, a.homeZ);
        moveAgent(a, dt, a.wanderSpeed);      // cows 0.4, others 0.5-0.9
        if (a.timer <= 0) {
          a.state = 'graze';
          a.timer = 3 + Math.random() * 6;
        }
        break;
      }

      case 'flee':
        a.timer -= dt;
        moveAgent(a, dt, 3.2);
        if (a.timer <= 0) {
          a.state = 'wander';
          a.timer = 2 + Math.random() * 3;
          a.wanderSpeed = a.kind === 'cow' ? 0.4 : 0.5 + Math.random() * 0.4;
        }
        break;

      case 'drink': {
        const dTarget = Math.hypot(a.x - a.tx, a.z - a.tz);
        if (dTarget > 1.2) {
          steerTo(a, a.tx, a.tz);
          moveAgent(a, dt, 0.8);              // walk to the pond edge
        } else {
          moveAgent(a, dt, 0);
          a.timer += dt;
          if (a.timer >= 6) {                 // stand and drink 6 s
            a.state = 'graze';
            a.timer = 3 + Math.random() * 4;
            a.drinkCd = 120;                  // once per dawn/dusk window
          }
        }
        break;
      }
    }

    // idle vocalizing (any awake state), rate-limited per animal + globally
    if (a.state !== 'sleep' && SOUND_FN[a.kind]) {
      trySound(a, px, pz, SOUND_FN[a.kind]);
    }
  }

  // ----------------------------------------------------------- presentation
  function presentAgent(a, dt) {
    const y = World.groundHeight(a.x, a.z);
    const bobHz = 5 + clamp(a.animSpeed, 0, 4) * 0.5;   // ~5-7, speed scaled
    const bob = a.animSpeed > 0.05
      ? Math.abs(Math.sin(tNow * bobHz + a.bobPhase)) * 0.05 *
          clamp(a.animSpeed / 3.2, 0.4, 1.2)
      : 0;
    a.obj3d.position.set(a.x, y + bob, a.z);
    a.obj3d.rotation.y = a.heading;

    // lie down / get up over ~1.5 s (rotation.z toward 1.35)
    a.sleepZ = clamp(a.sleepZ + (a.state === 'sleep' ? 1 : -1) * LIE_RATE * dt,
      0, LIE_ANGLE);
    a.obj3d.rotation.z = a.sleepZ;

    // body pitch: lean into motion; grazing = gentle head-bob ±0.04
    if (a.state === 'graze') a.pitch = Math.sin(tNow * 1.7 + a.bobPhase) * 0.04;
    else if (a.state === 'sleep') a.pitch *= Math.max(0, 1 - dt * 4);
    else a.pitch = -a.animSpeed * 0.02;
    a.obj3d.rotation.x = a.pitch;

    // subtle head-node nod for friendly models that expose a named node
    if (a.headNode && a.kind !== 'wolf' && a.animSpeed > 0.05) {
      a.headNode.rotation.x = Math.sin(tNow * bobHz + a.bobPhase) * 0.08;
    }

    // blob shadow: flat, parented to the registry group (not the body)
    if (a.blob) a.blob.position.set(a.x, y + 0.03, a.z);
  }

  // ---------------------------------------------------------------- public
  function nearestFriendly(pos, r) {
    let best = null, bd = r;
    for (const a of animals) {
      if (a.kind === 'wolf') continue;
      const d = Math.hypot(a.x - pos.x, a.z - pos.z);
      if (d <= bd) { bd = d; best = a; }
    }
    if (!best) return null;
    return { kind: best.kind, x: best.x, z: best.z, dist: bd };
  }

  function spawnAt(kind, x, z) {
    // manual spawn (debug/quests): bypasses the streaming caps, but still
    // despawns when its cell leaves the 3x3 range (no leaks)
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    const key = 'manual_' + cx + ',' + cz;
    let rec = manualCells.get(key);
    if (!rec) {
      rec = { key, cx, cz, agents: [] };
      manualCells.set(key, rec);
    }
    const r = rng((++idSeq) >>> 0);
    const id = kind + '_manual_' + idSeq;
    const a = makeAgent(kind, x, z, key, cx, cz, id, x, z, r);
    rec.agents.push(a);
    return a;
  }

  function updateTorch(on) { torchOn = !!on; }

  // v4: wolves flee where a stone lands (bus 'wolf:scare' { position }).
  function scareWolves(p) {
    if (!p) return;
    const sx = p.x, sz = p.z;
    for (const a of animals) {
      if (a.kind !== 'wolf') continue;
      if (Math.hypot(a.x - sx, a.z - sz) < 14) {
        a.state = 'flee';
        a.timer = 8;                       // flee state counts down in update()
        a.scaredT = 8;                     // v4: sticky — state machine can't re-wander while > 0
        a.desiredHeading = Math.atan2(a.x - sx, a.z - sz);
      }
    }
  }

  function update(dt, t, playerPos, playerSpeed, timeOfDay, phase, playerHurt) {
    tNow = t;
    if (!playerPos) return;

    updateCells(playerPos.x, playerPos.z);

    for (const a of animals) {
      if (a.kind === 'wolf') {
        updateWolf(a, dt, playerPos.x, playerPos.z, playerSpeed, phase, playerHurt);
      } else {
        updateFriendly(a, dt, playerPos.x, playerPos.z, playerSpeed, phase);
      }
    }
    for (const a of animals) presentAgent(a, dt);
  }

  return {
    update,
    updateTorch,
    group,
    animals,
    nearestFriendly,
    spawnAt,
    scareWolves,
    // debug/testing surface (not in contract; harmless extras)
    cells,
    caps: { friendly: CAP_FRIENDLY, wolf: CAP_WOLF },
  };
}
