// ---------------------------------------------------------------------------
// game.js — Valleybound v3: wires every system into one open-world survival
// ride. The lead-authored integration module. Update order (fixed):
// input → clock → sky → player → registry → props → grass → interact →
// survival → camera → vfx → hud → render.
// ---------------------------------------------------------------------------

function createGame(opts) {
  const {
    model, horseMaterial, pipeline, panoImg, coatImg, renderer, character,
  } = opts;

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ------------------------------------------------------------------ setup
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    55, innerWidth / innerHeight, 0.1, 900,
  );
  renderer.setClearColor(0x8fae94);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  });

  const bus = createBus();
  const audio = createAudio();
  // v5: real recorded SFX layer (embedded WAVs) with synth fallback.
  const sfx = createSfx(audio);
  audio.attachSfx(sfx);

  // assets: GLBs + world textures (EMBED global holds the base64)
  const assets = createAssets(renderer);
  // the horse mesh is the reconstructed Equus pipeline mesh — register it
  // so assets.spawn('horse') / info('horse') work like the GLB animals.
  assets.registerHorse(model.rig.mesh.parent || model.rig.mesh, { height: 1.72, radius: 1.1 });

  // v4: real scene lights — terrain/horse use custom shaders, but the
  // humanoid rig + GLB props are MeshStandardMaterial and were rendering
  // near-black without any light in the scene.
  const hemi = new THREE.HemisphereLight(0xcfe8ff, 0x8a7a5a, 0.9);
  scene.add(hemi);
  // v7: scene-wide linear fog — Lambert props/trees/GLBs blend into the
  // horizon like the terrain shader already does (kills the "pasted"
  // look of distant trees)
  const sceneFog = new THREE.Fog(0x76736b, 105, 165);
  scene.fog = sceneFog;
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
  sun.position.copy(World.SUN_DIR).multiplyScalar(120);
  scene.add(sun);

  const panoTexture = new THREE.Texture(panoImg);
  panoTexture.wrapS = THREE.RepeatWrapping;
  // v4.1: pano stays a RAW passthrough — the sky ShaderMaterial does not
  // include three's output color-space chunk, so tagging the texture sRGB
  // would decode it to linear and never re-encode = a dark sky.
  panoTexture.needsUpdate = true;
  const sky = createSky(panoTexture);
  scene.add(sky.mesh);

  const clock = createClock(bus);
  const input = createInput();
  const cameraRig = createCameraRig(camera, input);
  const survival = createSurvival(bus);
  const vfx = createVFX();
  scene.add(vfx.group);
  const interact = createInteract(bus, assets, input);
  const registry = createRegistry(assets, bus, audio, vfx);
  scene.add(registry.group);

  // v4: stone projectiles (RMB) — scares wolves on landing near them.
  const projectiles = typeof createProjectiles === 'function'
    ? createProjectiles({
        scene, assets, World, vfx, audio, bus,
        getAnimals: () => registry.animals,
      })
    : null;
  if (projectiles) scene.add(projectiles.group);

  // v4.1: the 13 world textures decode async AFTER createGame returns, so
  // uniforms captured `T.grass` as undefined and the whole ground rendered
  // black. Bind the uniforms late — the moment assets.ready resolves.
  const terrain = World.createTerrain(assets.tex, () => sky.state);
  scene.add(terrain.group);
  assets.ready.then(() => {
    terrain.bindTextures && terrain.bindTextures(assets.tex);
    grass.bindTextures && grass.bindTextures(assets.tex);
    props.bindTextures && props.bindTextures(assets.tex);
  });

  const props = createProps(assets, bus, audio);
  scene.add(props.group);

  const grass = createGrass(assets.tex, scene);

  // v6: human villagers with daily schedules
  const npcs = createNPCs(assets, bus, audio, vfx);
  scene.add(npcs.group);

  // v5: wild horses — each a fresh createModel() from the embedded equus.bin
  // (own skeleton; no clone skinning bugs). EMBED.equus is the same binary
  // main.js used for the player's mount.
  // v5: gather + build system
  const gather = createGather({ props, input, audio, vfx, bus, scene });
  scene.add(gather.group);

  const wildlife = createWildlife(assets, bus, audio, vfx);
  wildlife.setHorseFactory(() => {
    try {
      const bytes = toGLBBuffer('equus');
      const m = createModel(bytes.buffer ? bytes.buffer : bytes);
      return { mesh: m.rig.mesh, animator: createHorseAnimator(m.rig) };
    } catch (e) { return null; }
  }, horseMaterial);
  scene.add(wildlife.group);

  const player = createPlayer({
    model, horseMaterial, pipeline, camera, assets, bus, input,
    survival, audio, vfx, character, wildlife,
  });
  scene.add(player.group);

  // v5: gather needs the player's collider API (created after gather)
  gather.setPlayer(player);
  const hud = createHUD({ bus, survival, clock, interact, player, assets, gather });

  // ------------------------------------------------------------- bus wiring
  bus.on('apple:collected', () => {
    audio.chime();
    player.addApples(1);
    hud.toast('Apple gathered');
  });
  bus.on('wolf:attack', (p) => {
    const dmg = p && Number.isFinite(p.dmg) ? p.dmg : 10;
    survival.damage(dmg);
    cameraRig.shake(0.5);
    audio.hurt();
    hud.flashDamage();
  });
  bus.on('player:damaged', () => hud.flashDamage());
  bus.on('player:died', () => {
    hud.showDeath(clock.dayNumber || 1);
    audio.fanfare && audio.fanfare();
  });
  bus.on('ui:respawn', () => {
    hud.hideDeath();
    player.respawn();
    survival.respawn();
    hud.toast('A new day in the valley');
  });
  bus.on('daynight:phase', (phase) => {
    if (phase === 'night') audio.cricketsStart();
    else audio.cricketsStop();
    if (phase === 'dawn') hud.toast('Dawn breaks over the valley');
    if (phase === 'dusk') hud.toast('Dusk falls — wolves stir');
  });
  // interact emits these; the player module performs the actual mount
  bus.on('mount', () => { player.mountNow(); audio.saddleUp(); hud.setGait('Walk'); });
  bus.on('dismount', () => { player.dismountNow(); hud.setGait(''); });
  // v4: wolves flee where a stone lands
  bus.on('wolf:scare', (p) => {
    registry.scareWolves && registry.scareWolves(p && (p.position || p));
  });

  // interact context, rebuilt every frame
  const interactCtx = {};

  // ---------------------------------------------------------------- helpers
  function nearestApple() {
    const spots = props.appleSpots();
    const p = player.pos;
    let best = null, bd = 2.6;
    for (const s of spots) {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }
  function nearestCampfire() {
    const p = player.pos;
    let best = null, bd = 6;
    for (const c of props.campfires()) {
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  function nearestPondEdge() {
    // is the player standing near any pond feature edge?
    const p = player.pos;
    const cx = Math.floor(p.x / World.MACRO), cz = Math.floor(p.z / World.MACRO);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const f = World.cellFeature(cx + i, cz + j);
      if (f.kind !== 'pond') continue;
      const d = Math.hypot(p.x - f.x, p.z - f.z);
      if (d < f.r + 4) return f;
    }
    return null;
  }

  // ------------------------------------------------------------------ start
  function start() {
    audio.ensure();
    sfx.decodeAll();
    bus.emit('run:start', { character });
    running = true;
    hud.hideTitle();
    input.consume();
    hud.toast('Survive. Explore. Ride.');
  }

  // ------------------------------------------------------------------ frame
  let last = performance.now();
  let t = 0;
  let running = false;
  let aimCharge = 0;            // v4: RMB stone charge 0..1

  // v6: tree/rock collision sync state (frame-loop helpers)
  const treeCols = new Map();         // harvestable key -> collider id
  const houseCols = new Map();        // v7: wall-circle -> collider id
  let treeColT = 0;                   // sync timer

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    if (!running) { renderer.render(scene, camera); return; }
    t += dt;

    // 1. clock + sky
    const timeOfDay = clock.update(dt);
    sky.update(timeOfDay);
    // v4: keep the scene sun/ambient in sync with the sky palette
    sun.intensity = Math.max(0.08, 1.7 - 1.5 * sky.state.nightDark);
    sun.color.copy(sky.state.sunColor);
    // v7: keep scene fog on the sky palette
    if (sceneFog && sky.state.fogColor) {
      sceneFog.color.copy(sky.state.fogColor);
      sceneFog.near = sky.state.fogNear || 105;
      sceneFog.far = sky.state.fogFar || 165;
    }
    sun.position.copy(sky.state.sunDir).multiplyScalar(140);
    hemi.intensity = Math.max(0.12, 0.95 - 0.72 * sky.state.nightDark);
    const phase = clock.phase;

    // 2. player (movement + horse + pipeline lighting)
    player.update(dt, t, timeOfDay, phase);

    // v6: tree/rock collision — sync physics colliders for harvestables
    // near the player (dynamic: follows streaming + chopping). Rocks get a
    // fat low sphere (steppable), trees a trunk sphere at chest height.
    treeColT -= dt;
    if (treeColT <= 0) {
      treeColT = 0.5;
      const ppos = player.pos;
      const near = props.harvestablesNear
        ? props.harvestablesNear(ppos, 45) : [];
      // v7: enterable-house wall colliders (spheres along the walls,
      // doorway span skipped — the door is the only way in)
      if (props.houseColliders) {
        for (const hw of props.houseColliders()) {
          if (houseCols.has(hw)) continue;
          if (Math.hypot(hw.x - ppos.x, hw.z - ppos.z) > 90) continue;
          houseCols.set(hw, player.addCollider(
            new THREE.Vector3(hw.x, World.groundHeight(hw.x, hw.z) + 1.0, hw.z),
            hw.r));
        }
      }
      const wanted = new Set();
      for (const h of near) {
        wanted.add(h.key);
        if (treeCols.has(h.key)) continue;
        const r = h.kind === 'rock' ? 0.9 : 0.42;
        const y = World.groundHeight(h.x, h.z) + (h.kind === 'rock' ? 0.35 : 1.0);
        treeCols.set(h.key, player.addCollider(
          new THREE.Vector3(h.x, y, h.z), r));
      }
      for (const [key, id] of treeCols) {
        if (!wanted.has(key)) { player.removeCollider(id); treeCols.delete(key); }
      }
    }

    // 3. torch — the player module handles the F edge itself (setTorch);
    //    we only mirror the state to the registry (wolves fear torches).
    registry.updateTorch(player.torchOn);

    // 4. streaming world
    const p = player.pos;
    terrain.update(p.x, p.z);
    props.update(p.x, p.z, t, phase);
    grass.update(p.x, p.z, t);
    registry.update(dt, t, p, player.state.speed, timeOfDay, phase, survival.state.hp < 40);
    // v5: wild horses — wolvesNear from the registry's live agents
    const wolvesNear = [];
    for (const a of registry.animals) {
      if (a.kind === 'wolf' && Math.hypot(a.x - p.x, a.z - p.z) < 60) {
        wolvesNear.push({ x: a.x, z: a.z });
      }
    }
    wildlife.update(dt, t, p, player.state.speed, phase, wolvesNear);
    // v6: villagers follow their daily schedule
    npcs.update(dt, t, p, timeOfDay, phase);

    // 5. night fireflies follow the player
    vfx.updateFireflies(t, p.x, p.z, phase);
    vfx.update(dt);

    // 6. interactions
    const horseDist = player.state.mounted ? 0
      : player.horsePos.distanceTo(p);
    const friendly = registry.nearestFriendly(p, 2.4);
    const apple = player.state.mounted ? null : nearestApple();
    interactCtx.pos = p;
    interactCtx.heading = player.state.heading;
    interactCtx.mounted = player.state.mounted;
    interactCtx.horseNear = !player.state.mounted && horseDist < 2.6;
    interactCtx.horseDist = horseDist;
    interactCtx.animalsNearby = friendly ? [friendly] : [];
    interactCtx.nearPond = !player.state.mounted && !!nearestPondEdge();
    interactCtx.nearCampfire = !!nearestCampfire();
    interactCtx.apples = player.appleCount;
    interactCtx.hunger = survival.state.hunger;
    interactCtx.thirst = survival.state.thirst;
    interactCtx.timeOfDay = timeOfDay;
    interactCtx.phase = phase;
    // v5: gathering/building context runs FIRST — when a harvestable is in
    // range or build mode is on, its prompt overrides the generic one.
    gather.update(dt, p, player.state.heading, phase);
    interactCtx.suppressPrompt = !!(gather.hasTarget || gather.buildMode);
    interact.update(dt, interactCtx);

    // 7. action key (E): gather/build wins when active, else interact
    if (input.state.actionEdge) {
      const gPrompt = gather.prompt;
      const gatherActive = gather.buildMode || gPrompt.indexOf('chop') >= 0 ||
        gPrompt.indexOf('mine') >= 0 || gPrompt.indexOf('break') >= 0;
      let handled = false;
      if (gatherActive) {
        handled = gather.action(p, player.state.heading);
      }
      if (!handled) {
        // v6: villager dialogue (nearest within talk range)
        const npcNear = npcs.nearest(p);
        if (npcNear && !player.state.mounted) {
          const line = npcs.talk(npcNear);
          if (line && hud.toast) hud.toast(line);
          handled = true;
        }
      }
      if (!handled) {
        const res = interact.action();
        if (res) applyInteraction(res, apple);
      }
    }
    // v5: B toggles build mode; Q cycles the build piece
    if (input.state.buildEdge) gather.toggleBuild();
    if (input.state.cycleEdge) gather.cycle(1);

    // 8. survival
    const ctx = player.survivalCtx;
    survival.update(dt, {
      speed: ctx.speed, mounted: ctx.mounted, jumping: ctx.jumping,
    });
    if (survival.state.hp < 30 && Math.floor(t * 1.2) !== Math.floor((t - dt) * 1.2)) {
      audio.heartbeat();
    }

    // 9. camera
    cameraRig.update(dt, {
      pos: player.state.mounted ? player.horsePos : p,
      heading: player.state.heading,
      speed: player.state.speed,
      mounted: player.state.mounted,
    });

    // 10. hud
    hud.setPrompt(interact.prompt);
    hud.setGait(player.state.mounted ? gaitLabel(player.state.gait) : '');
    hud.setMinimapCenter(p.x, p.z);
    hud.update(dt);

    // 11. ambient audio
    audio.setWind(clamp(player.state.speed / 6.4, 0, 1));
    if (phase === 'day' && Math.random() < dt * 0.12) audio.birdCall(0.2);
    if (phase === 'night' && Math.random() < dt * 0.05) audio.owl();
    // v5: distant wolf howls at night (sample layer, quiet)
    if (phase === 'night' && Math.random() < dt * 0.02) {
      audio.S && audio.S('wolfHowl', 0.25);
    }

    // 11.5 v4: stone throwing (RMB) — charge while held, release to throw
    if (projectiles) {
      const throwing = !!input.state.throw && !player.state.mounted;
      player.setAim(throwing ? Math.min(1, aimCharge + dt * 1.4) : 0);
      if (throwing) aimCharge = Math.min(1, aimCharge + dt * 1.4);
      if (!throwing && aimCharge > 0) {
        const from = player.pos.clone(); from.y += 1.55;
        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        projectiles.throwStone({ from, dir, power: aimCharge });
        if (typeof audio.whoosh === 'function') audio.whoosh(true);
        aimCharge = 0;
      }
      projectiles.update(dt, camera);
    }

    // 12. sky follows the camera
    sky.mesh.position.copy(camera.position);

    input.consume();
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);

  function res0(it) { return it.prompt === ''; }

  function gaitLabel(g) {
    if (!g || g === 'idle') return '';
    return g.charAt(0).toUpperCase() + g.slice(1);
  }

  function applyInteraction(res, apple) {
    if (!res) return;
    switch (res.type) {
      case 'mount':
        player.mountNow();
        audio.saddleUp();
        break;
      case 'dismount':
        player.dismountNow();
        break;
      case 'drink': {
        survival.drink(40);
        audio.drinkSound();
        hud.toast('Fresh water — thirst quenched');
        break;
      }
      case 'pet': {
        survival.heal(2);
        audio.bleat(0.4);
        hud.toast('The animal settles under your hand');
        break;
      }
      case 'eat': {
        if (player.appleCount > 0) {
          player.addApples(-1);
          survival.eat(18);
          audio.eatSound();
          vfx.healGlow(player.pos.x, player.pos.y + 1, player.pos.z);
          hud.toast('Apple eaten');
        }
        break;
      }
      case 'nap': {
        clock.skip();
        survival.rest(45);
        hud.toast('You nap by the fire');
        break;
      }
      case 'gather': {
        if (apple) {
          props.removeApple(apple.x, apple.z);
          bus.emit('apple:collected', { x: apple.x, z: apple.z });
        }
        break;
      }
      default: break;
    }
  }

  // ------------------------------------------------------------- debug API
  const game = {
    scene, camera, renderer, bus, audio, assets, sky, clock, input,
    cameraRig, survival, vfx, interact, registry, terrain, props, grass,
    player, hud, start,
    state: () => ({
      pos: { x: player.state.x, z: player.state.z },
      heading: player.state.heading, speed: player.state.speed,
      mounted: player.state.mounted, gait: player.state.gait,
      torch: player.torchOn,
      timeOfDay: clock.timeOfDay, phase: clock.phase,
      day: clock.dayNumber, clock: clock.clockText,
      stats: { ...survival.state },
      apples: player.appleCount,
      animals: registry.animals.map((a) => ({
        kind: a.kind, state: a.state, x: Math.round(a.x), z: Math.round(a.z),
      })),
      cameraMode: typeof cameraRig.mode === 'function' ? cameraRig.mode() : cameraRig.mode,
      running: running,
    }),
    // debug hooks for verification
    place: (x, z) => {
      player.state.x = x; player.state.z = z;
      player.pos.set(x, 0, z);
      player.teleport && player.teleport(x, z);
    },
    giveApples: (n) => player.addApples(n || 3),
    forcePhase: (ph) => {
      const targets = { dawn: 0.24, day: 0.5, dusk: 0.74, night: 0.02 };
      clock.skip && clock.skip();
    },
    spawnAt: (kind, x, z) => registry.spawnAt(kind, x, z),
    projectiles,               // v4 debug: the system itself (throwStone/active)
    physState: player.physState,
    rigState: player.rigState,
    toggleRun: (v) => { running = v === undefined ? !running : v; },
    camPos: () => camera.position.toArray().map((n) => Math.round(n * 10) / 10),
  };
  game.sfx = sfx;                // v5 debug/probe surface
  game.world = World;            // v6 debug/probe surface (groundHeight)
  game.gather = gather;          // v5 debug/probe surface
  game.wildlife = wildlife;      // v5 debug/probe surface
  game.npcs = npcs;              // v6 debug/probe surface
  window.__game = game;
  return game;
}
