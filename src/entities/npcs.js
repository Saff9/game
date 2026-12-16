// ---------------------------------------------------------------------------
// entities/npcs.js — v6 human villagers with daily schedules.
//
// RDR2-style routine table (simplified): each villager walks between
// waypoint slots around their home hamlet based on the time of day:
//   06:00-11:00  work   (fields / well side of the hamlet)
//   11:00-17:00  social (hamlet centre, small idle clusters)
//   17:00-21:00  fire   (campfire circle at dusk)
//   21:00-06:00  sleep  (lie down near a hut, get up at dawn)
// Models: aryan / ruksana GLBs (already embedded, ~1.75 m). They use the
// glb-character adapter? No — those are static sculpts without clips, so
// movement gets the same procedural bob + leg swing the old box rig had
// (cheap, reads fine at village distance).
//
// One villager per hamlet cell + 1 extra for the home hamlet (the player's
// neighbours). Talking (E near a villager) shows a rotating line of
// dialogue in the toast — cheap but it makes the valley feel inhabited.
//
// API: createNPCs(assets, bus, audio, vfx) -> {
//   update(dt, t, playerPos, timeOfDay, phase),
//   group, npcs,
//   nearest(pos, r),          // -> npc | null (for the E-talk prompt)
//   talk(npc),                // -> line of dialogue (string)
// }
// ---------------------------------------------------------------------------

function createNPCs(assets, bus, audio, vfx) {
  const CELL = World.MACRO;
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const SPEED_WALK = 1.35;
  const TURN_RATE = 3.2;
  const TALK_RANGE = 2.6;

  const group = new THREE.Group();
  const npcs = [];
  const cells = new Map();

  const rng = (seed) => {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
  };
  const cellSeed = (cx, cz) =>
    ((Math.imul(cx | 0, 0x9e3779b1) ^ Math.imul(cz | 0, 0x85ebca6b) ^ 0x51ed) >>> 0);

  // schedule slot -> local offset around the hamlet feature centre
  // (angles are stable per villager so their posts don't overlap)
  function slotOffset(npc, slot, r) {
    const ang = npc.baseAng + (slot === 'work' ? 0 : slot === 'social' ? 2.1 : slot === 'fire' ? 4.2 : 5.5);
    const dist = slot === 'work' ? 8 + r() * 8 : slot === 'social' ? 3 + r() * 4
      : slot === 'fire' ? 2.5 + r() * 1.5 : 4 + r() * 3;
    return { ang, dist };
  }

  function scheduleSlot(timeOfDay) {
    const t = ((timeOfDay % 1) + 1) % 1;      // 0..1 (0 = midnight)
    if (t >= 0.25 && t < 0.46) return 'work';    // 06:00-11:00
    if (t >= 0.46 && t < 0.71) return 'social';  // 11:00-17:00
    if (t >= 0.71 && t < 0.875) return 'fire';   // 17:00-21:00
    return 'sleep';                              // 21:00-06:00
  }

  function makeNPC(x, z, kind, id, homeX, homeZ, r) {
    const obj3d = assets.spawn(kind);
    if (!obj3d) return null;
    group.add(obj3d);
    const npc = {
      id, kind, obj3d,
      x, z, heading: r() * TAU,
      homeX, homeZ,
      baseAng: r() * TAU,
      state: 'social',
      speed: 0, animPhase: r() * TAU,
      tx: x, tz: z,             // current waypoint
      timer: 1 + r() * 3,
      bob: 0,
      line: Math.floor(r() * 1000),
      blob: vfx && vfx.blobDisc ? vfx.blobDisc() : null,
    };
    if (npc.blob) {
      npc.blob.material.opacity = 0.5;
      npc.blob.scale.set(0.5, 0.5, 1);
      group.add(npc.blob);
    }
    npcs.push(npc);
    return npc;
  }

  function updateCells(px, pz) {
    const ccx = Math.floor(px / CELL), ccz = Math.floor(pz / CELL);
    for (let cx = ccx - 1; cx <= ccx + 1; cx++) {
      for (let cz = ccz - 1; cz <= ccz + 1; cz++) {
        const key = cx + ',' + cz;
        if (cells.has(key)) continue;
        const rec = { npcs: [] };
        cells.set(key, rec);
        const f = World.cellFeature(cx, cz);
        if (f.kind !== 'hamlet') continue;
        const r = rng(cellSeed(cx, cz));
        const n = f.home ? 3 : 1 + (r() < 0.5 ? 1 : 0);   // home: 3, else 1-2
        for (let i = 0; i < n; i++) {
          const kind = r() < 0.5 ? 'aryan' : 'ruksana';
          const ang = r() * TAU, d = 3 + r() * 8;
          const npc = makeNPC(f.x + Math.sin(ang) * d, f.z + Math.cos(ang) * d,
            kind, 'npc_' + cx + '_' + cz + '_' + i, f.x, f.z, r);
          if (npc) rec.npcs.push(npc);
        }
      }
    }
    for (const [key, rec] of cells) {
      const [cx, cz] = key.split(',').map(Number);
      if (Math.abs(cx - ccx) > 2 || Math.abs(cz - ccz) > 2) {
        for (const n of rec.npcs) removeNPC(n);
        cells.delete(key);
      }
    }
  }

  function removeNPC(n) {
    const i = npcs.indexOf(n);
    if (i >= 0) npcs.splice(i, 1);
    if (n.obj3d && n.obj3d.parent) n.obj3d.parent.remove(n.obj3d);
    if (n.blob && n.blob.parent) n.blob.parent.remove(n.blob);
  }

  function turnToward(n, tx, tz, dt) {
    const want = Math.atan2(tx - n.x, tz - n.z);
    let d = want - n.heading;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    n.heading += clamp(d, -TURN_RATE * dt, TURN_RATE * dt);
  }

  const DIALOGUE = [
    'Fine weather for the harvest, traveller.',
    'The wolves grow bold after dusk — carry a torch.',
    'Old Marek swears the deer herd doubled this spring.',
    'You look road-weary. The pond water is sweet.',
    'A fox took two hens last night. Two!',
    'They say a white horse runs the west meadow.',
    'Mind the dens north of here. Hungry things den there.',
    'My cousin built his whole cottage with his own two hands.',
    'The apples are ripe on the south grove trees.',
    'Heard a howl chorus at moonrise. Stay near the fire.',
    'A rider like you could clear the wolves out, maybe.',
    'The husky at Home thinks everyone is his friend.',
  ];

  function update(dt, t, playerPos, timeOfDay, phase) {
    updateCells(playerPos.x, playerPos.z);
    const slot = scheduleSlot(timeOfDay);
    for (const n of npcs) {
      n.state = slot;
      if (slot === 'sleep') {
        n.speed = 0;
        // lie down: rotate the model sideways (same trick as the animals)
        n.lieT = clamp((n.lieT || 0) + dt * 0.8, 0, 1);
      } else {
        n.lieT = clamp((n.lieT || 0) - dt * 1.2, 0, 1);
        // pick a waypoint for the current slot (re-rolled on a timer)
        n.timer -= dt;
        if (n.timer <= 0) {
          n.timer = 6 + Math.random() * 10;
          const r = rng((Math.floor(n.x * 7) ^ Math.floor(t)) >>> 0);
          const so = slotOffset(n, slot, r);
          n.tx = n.homeX + Math.sin(so.ang) * so.dist;
          n.tz = n.homeZ + Math.cos(so.ang) * so.dist;
        }
        const d = Math.hypot(n.tx - n.x, n.tz - n.z);
        if (d > 1.2) {
          turnToward(n, n.tx, n.tz, dt);
          n.speed = SPEED_WALK;
          n.x += Math.sin(n.heading) * n.speed * dt;
          n.z += Math.cos(n.heading) * n.speed * dt;
        } else {
          n.speed = 0;
          // idle face the player when nearby (feels social)
          const dP = Math.hypot(playerPos.x - n.x, playerPos.z - n.z);
          if (dP < 8) turnToward(n, playerPos.x, playerPos.z, dt * 0.5);
        }
      }
      // present
      const gy = World.groundHeight(n.x, n.z);
      const bob = n.speed > 0.1 ? Math.abs(Math.sin(t * 9 + n.animPhase)) * 0.04 : 0;
      n.obj3d.position.set(n.x, gy + bob, n.z);
      n.obj3d.rotation.y = n.heading;
      n.obj3d.rotation.z = (n.lieT || 0) * 1.3;
      if (n.blob) n.blob.position.set(n.x, gy + 0.02, n.z);
    }
    void phase;
  }

  function nearest(pos, r) {
    let best = null, bd = r == null ? TALK_RANGE : r;
    for (const n of npcs) {
      const d = Math.hypot(n.x - pos.x, n.z - pos.z);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }

  function talk(npc) {
    if (!npc) return null;
    const line = DIALOGUE[npc.line % DIALOGUE.length];
    npc.line++;
    return line;
  }

  return { update, group, npcs, nearest, talk };
}
