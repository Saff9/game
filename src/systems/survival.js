// ---------------------------------------------------------------------------
// systems/survival.js — player stats + needs (HP, hunger, thirst, energy).
//
// Drain rates (v3 contract):
//   hunger  100 per 10 min  ->  0.167/s
//   thirst  100 per  7 min  ->  0.238/s
//   energy  exertion-based: gallop -6/s, canter -2.5/s, trot -0.8/s,
//           jump -4 one-shot (caller passes ctx.speed + ctx.jumping);
//           regen +3.5/s idle (speed < 0.5), +1.5/s walking.
//           Mounted riding costs 40% less energy (ctx.mounted).
// Zero-stat penalties: hunger 0 -> hp -0.8/s, thirst 0 -> hp -1.2/s,
// energy 0 -> cannot run/gallop (canRun() = energy > 12).
// Passive hp regen +0.15/s ONLY when hunger > 60 AND thirst > 60.
//
// update(dt, ctx) emits NOTHING per frame — only real events on the bus:
//   'player:damaged' { amount, hp }   on damage()
//   'player:died'                    once, when hp reaches 0
//   'player:healed' { amount, hp }    whenever hp increases
//
// No imports — `bus` is passed in (createBus global at runtime).
// NaN-guarded: every setter sanitizes with num() so a bad frame never
// corrupts state.
// ---------------------------------------------------------------------------

function createSurvival(bus) {
  const emit = (name, payload) => {
    if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
  };
  // NaN/Infinity guard — treat anything non-finite as 0.
  const num = (v, dflt) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : (dflt || 0);
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const state = {
    hp: 100, maxHp: 100,
    hunger: 100, maxHunger: 100,
    thirst: 100, maxThirst: 100,
    energy: 100, maxEnergy: 100,
    daysSurvived: 0,
    lowHealth: false,        // hp < 30 — HUD heartbeat flag
  };

  let dead = false;

  // Gait thresholds (m/s) used to pick the exertion drain — they match the
  // mounted gait speeds (walk 1.7 / trot 3.8 / canter 6.4) with a little
  // slack so on-foot running (4.2) lands in "canter" effort.
  const GALLOP_SPEED = 7.5;
  const CANTER_SPEED = 4.6;
  const TROT_SPEED = 2.6;
  const IDLE_SPEED = 0.5;

  function recomputeLowHealth() {
    state.lowHealth = state.hp < 30;
  }

  // ---------------------------------------------------------------- health
  function damage(n) {
    if (dead) return;                        // no corpse-poking
    const amount = Math.max(0, num(n));
    if (amount <= 0) return;
    const before = state.hp;
    state.hp = clamp(num(state.hp) - amount, 0, state.maxHp);
    emit('player:damaged', { amount: amount, hp: state.hp });
    recomputeLowHealth();
    if (state.hp <= 0 && !dead) {
      dead = true;
      emit('player:died');
    }
    void before;
  }

  function heal(n) {
    const amount = Math.max(0, num(n));
    if (amount <= 0 || dead) return;
    const before = state.hp;
    state.hp = clamp(num(state.hp) + amount, 0, state.maxHp);
    if (state.hp > before) {
      emit('player:healed', { amount: state.hp - before, hp: state.hp });
    }
    recomputeLowHealth();
  }

  // ---------------------------------------------------------------- needs
  function eat(n) {
    const amount = Math.max(0, num(n));
    if (amount <= 0 || dead) return;
    state.hunger = clamp(num(state.hunger) + amount, 0, state.maxHunger);
  }

  function drink(n) {
    const amount = Math.max(0, num(n));
    if (amount <= 0 || dead) return;
    state.thirst = clamp(num(state.thirst) + amount, 0, state.maxThirst);
  }

  function rest(n) {
    const amount = Math.max(0, num(n));
    if (amount <= 0 || dead) return;
    state.energy = clamp(num(state.energy) + amount, 0, state.maxEnergy);
    // small hp regen alongside resting: +0.5 * n
    const before = state.hp;
    state.hp = clamp(num(state.hp) + 0.5 * amount, 0, state.maxHp);
    if (state.hp > before) {
      emit('player:healed', { amount: state.hp - before, hp: state.hp });
    }
    recomputeLowHealth();
  }

  // ---------------------------------------------------------------- queries
  // Energy 0 penalty: cannot run/gallop. Exposed for player.js gating.
  function canRun() {
    return num(state.energy) > 12;
  }

  // ---------------------------------------------------------------- update
  // ctx: { speed, mounted, jumping, timeOfDay, phase } — speed m/s, all
  // optional (missing/NaN treated as 0 / false).
  function update(dt, ctx) {
    const step = clamp(num(dt), 0, 0.1);     // hard cap like the engine
    if (!(step > 0)) return;
    if (dead) { recomputeLowHealth(); return; }
    const c = ctx || {};
    const speed = Math.max(0, num(c.speed));
    const mounted = !!c.mounted;
    const jumping = !!c.jumping;

    // --- hunger / thirst: constant drains
    state.hunger = clamp(num(state.hunger) - 0.167 * step, 0, state.maxHunger);
    state.thirst = clamp(num(state.thirst) - 0.238 * step, 0, state.maxThirst);

    // --- energy: exertion drain or idle/walk regen
    let energyDelta;
    if (speed >= GALLOP_SPEED) energyDelta = -6.0;
    else if (speed >= CANTER_SPEED) energyDelta = -2.5;
    else if (speed >= TROT_SPEED) energyDelta = -0.8;
    else if (speed < IDLE_SPEED) energyDelta = 3.5;   // idle regen
    else energyDelta = 1.5;                           // walking regen
    if (mounted) energyDelta = energyDelta < 0 ? energyDelta * 0.6 : energyDelta;
    state.energy = clamp(num(state.energy) + energyDelta * step, 0, state.maxEnergy);
    if (jumping) {
      state.energy = clamp(num(state.energy) - 4.0, 0, state.maxEnergy);
    }

    // --- zero-stat hp penalties (stack)
    let hpDelta = 0;
    if (state.hunger <= 0) hpDelta -= 0.8;
    if (state.thirst <= 0) hpDelta -= 1.2;
    // --- passive regen only when well-fed AND hydrated
    if (state.hunger > 60 && state.thirst > 60 && hpDelta === 0) hpDelta += 0.15;
    if (hpDelta !== 0) {
      state.hp = clamp(num(state.hp) + hpDelta * step, 0, state.maxHp);
      if (state.hp <= 0 && !dead) {
        dead = true;
        recomputeLowHealth();
        emit('player:died');
        return;
      }
    }
    recomputeLowHealth();
  }

  // ---------------------------------------------------------------- respawn
  // Clock owns daysSurvived — this resets vitals only.
  function respawn() {
    state.hp = state.maxHp;
    state.hunger = state.maxHunger;
    state.thirst = state.maxThirst;
    state.energy = state.maxEnergy;
    dead = false;
    recomputeLowHealth();
  }

  return {
    state: state,
    update: update,
    damage: damage,
    heal: heal,
    eat: eat,
    drink: drink,
    rest: rest,
    canRun: canRun,
    get dead() { return dead; },
    set dead(v) { dead = !!v; },
    respawn: respawn,
  };
}
