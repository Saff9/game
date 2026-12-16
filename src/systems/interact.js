// ---------------------------------------------------------------------------
// systems/interact.js — proximity interactions: one prompt at a time.
//
// The game builds a context object every frame and hands it to update():
//   ctx = { pos: Vector3, heading, mounted, horseNear, horseDist,
//           animalsNearby: [{ kind, dist, state }], nearPond, nearCampfire,
//           apples, hunger, thirst, timeOfDay, phase }
// Priority list (first match wins — exactly one prompt, or ''):
//   1. mounted                    -> 'Press E to dismount'  emit 'dismount'
//   2. horseNear && !mounted      -> 'Press E to mount'     emit 'mount'
//   3. nearPond && thirst < 95    -> 'Press E to drink'     emit 'interact' {type:'drink'}
//   4. friendly (cow/sheep/goat)
//      dist < 2.2                 -> 'Press E to pet'       emit 'feed:animal' {kind, dist}
//   5. nearCampfire && night      -> 'Press E to nap'       emit 'interact' {type:'nap'}
//   6. apples > 0 && hunger < 70  -> 'Press E to eat apple' emit 'interact' {type:'eat'}
//
// action() performs the CURRENT prompt: emits the bus event AND returns the
// {type} info object so the game can apply effects directly (it returns null
// for pure bus-driven actions mount/dismount). A 0.4 s cooldown stops E-spam
// double-fires; update(dt) ticks the cooldown down.
//
// No imports — bus / assets / input are passed in (globals at runtime).
// Legacy call shape update(dt, playerPos, mounted, animalsNearby) from the
// older contract is still accepted and adapted.
// ---------------------------------------------------------------------------

function createInteract(bus, assets, input) {
  const emit = (name, payload) => {
    if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
  };
  const num = (v, dflt) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : (dflt || 0);
  };

  const FRIENDLY = { cow: true, sheep: true, goat: true };
  const COOLDOWN = 0.4;               // seconds between actions

  let prompt = '';                    // current prompt ('' = nothing)
  let current = null;                 // { key, run } for the current prompt
  let cooldown = 0;                   // seconds remaining before next action

  // Normalize the per-frame context. Tolerates the legacy positional
  // signature update(dt, playerPos, mounted, animalsNearby).
  function normalize(a, b, c) {
    if (!a) return null;
    const legacy = a.isVector3 === true ||
      (typeof a.x === 'number' && typeof a.y === 'number' &&
       typeof a.z === 'number' && !('mounted' in a) && !('horseNear' in a));
    if (legacy) {
      return {
        pos: a,
        mounted: !!b,
        horseNear: false,
        horseDist: Infinity,
        animalsNearby: Array.isArray(c) ? c : [],
        nearPond: false,
        nearCampfire: false,
        apples: 0,
        hunger: 100,
        thirst: 100,
        timeOfDay: 0.5,
        phase: 'day',
      };
    }
    return a;
  }

  function update(dt, ctxA, legacyMounted, legacyAnimals) {
    // tick the action cooldown
    cooldown = Math.max(0, cooldown - Math.max(0, num(dt)));

    const ctx = normalize(ctxA, legacyMounted, legacyAnimals);
    if (!ctx) { prompt = ''; current = null; return; }

    const mounted = !!ctx.mounted;
    const horseNear = !!ctx.horseNear;
    const nearPond = !!ctx.nearPond;
    const nearCampfire = !!ctx.nearCampfire;
    const apples = num(ctx.apples);
    const hunger = num(ctx.hunger, 100);
    const thirst = num(ctx.thirst, 100);
    const phase = ctx.phase || 'day';
    const animals = Array.isArray(ctx.animalsNearby) ? ctx.animalsNearby : [];

    // nearest friendly animal within pet range
    let pet = null;
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (!a || !FRIENDLY[a.kind]) continue;
      const d = num(a.dist, Infinity);
      if (d < 2.2 && (!pet || d < pet.dist)) pet = a;
    }

    // ---- priority list: first match wins
    // v5: when the gather system has a harvestable in range (or build mode
    // is on), suppress our prompt so E reaches the swing/placement.
    const suppressed = !!ctx.suppressPrompt;
    if (suppressed) {
      prompt = '';
      current = null;
      return;
    }
    if (mounted) {
      prompt = 'Press E to dismount';
      current = {
        key: 'dismount',
        run: () => { emit('dismount'); return null; },
      };
      return;
    }
    if (horseNear && !mounted) {
      prompt = 'Press E to mount';
      current = {
        key: 'mount',
        run: () => { emit('mount'); return null; },
      };
      return;
    }
    if (nearPond && thirst < 95) {
      prompt = 'Press E to drink';
      current = {
        key: 'drink',
        run: () => { emit('interact', { type: 'drink' }); return { type: 'drink' }; },
      };
      return;
    }
    if (pet) {
      prompt = 'Press E to pet';
      current = {
        key: 'pet',
        run: () => {
          emit('feed:animal', { kind: pet.kind, dist: pet.dist });
          return { type: 'pet', kind: pet.kind };
        },
      };
      return;
    }
    if (nearCampfire && phase === 'night') {
      prompt = 'Press E to nap';
      current = {
        key: 'nap',
        run: () => { emit('interact', { type: 'nap' }); return { type: 'nap' }; },
      };
      return;
    }
    if (apples > 0 && hunger < 70) {
      prompt = 'Press E to eat apple';
      current = {
        key: 'eat',
        run: () => { emit('interact', { type: 'eat' }); return { type: 'eat' }; },
      };
      return;
    }

    prompt = '';
    current = null;
  }

  // Perform the current prompt. Returns the {type} info object (or null for
  // bus-driven actions / when nothing is available / while cooling down).
  function action() {
    if (!current || cooldown > 0) return null;
    const result = current.run();
    cooldown = COOLDOWN;
    return result;
  }

  return {
    update: update,
    action: action,
    get prompt() { return prompt; },
    set prompt(v) { prompt = String(v == null ? '' : v); },
  };
}
