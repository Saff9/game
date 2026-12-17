// ---------------------------------------------------------------------------
// entities/player.js — player character + horse + mount system (v3).
//
// Plain script style, no imports/exports: THREE, World, createHorseAnimator
// and HORSE_GAITS are bundle globals (the build classic-izes and concatenates
// engine/ + core/ before entities/).
//
// API (task spec + CONTRACTS.md):
//   createPlayer(opts) -> {
//     update(dt, t, timeOfDay, phase),
//     group,                // add to scene: horse root + char root + blob discs
//     state: { x, z, y, heading, speed, mounted, onGround, gait, torchOn, apples },
//     pos,                  // cached Vector3(x, groundHeight+y, z)
//     horsePos,             // cached Vector3 of the horse (== pos when mounted)
//     hurt(n), respawn(), whistle(),
//     mountNow(), dismountNow(),       // game calls these on bus mount/dismount
//     appleCount, addApples(n), setCharacter(name),
//     torchOn, torch,       // torch group (PointLight + stick) in charRoot
//     gallopEnergy(),       // true if survival allows canter/gallop
//     survivalCtx,          // { speed, mounted, jumping } — game feeds survival
//   }
//
// opts = { model, horseMaterial, pipeline, camera, assets, bus, input,
//          survival, audio, vfx, character }
//   model         = createModel(equusBytes)  -> { rig, geometry, packed, count }
//   horseMaterial = equineMaterial(coatImg)
//   pipeline      = createPipeline(wasm, model, size)   (nullable)
//   camera        = THREE.PerspectiveCamera (yaw ref for on-foot movement)
//   assets        = createAssets()  (spawn/info for aryan/ruksana)
//   input         = createInput()   (state.move/run/gallop/jump/jumpEdge/...)
//   survival      = createSurvival() (canRun() gate; damage via hurt())
//   audio         = { hoof, whinny, saddleUp, whoosh, setWind }
//   vfx           = { puffDust, blobDisc }
//   character     = 'aryan' | 'ruksana'
//
// Movement evolves v2 game.js: mounted gaits walk 1.7 / trot 3.8 / canter
// 6.4 m/s with v2's cruise lerp + turn rate + slope pitch; on foot walk 1.9 /
// run 4.2 camera-relative with a small ballistic hop. The wasm pipeline
// lighting wiring is v2-exact (InterleavedBuffer 'illumination' created once,
// then array-swapped + needsUpdate).
// ---------------------------------------------------------------------------

function createPlayer(opts) {
  const o = opts || {};
  const model = o.model || null;
  const horseMaterial = o.horseMaterial || null;
  const pipeline = o.pipeline || null;
  const camera = o.camera || null;
  const assets = o.assets || null;
  const bus = o.bus || null;
  const input = o.input || null;
  const survival = o.survival || null;
  const audio = o.audio || {};
  const vfx = o.vfx || {};
  const wildlife = o.wildlife || null;       // v5: whistle calls wild horses
  const startCharacter = o.character === 'ruksana' ? 'ruksana' : 'aryan';

  // ------------------------------------------------------------- helpers
  const num = (v, dflt) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : (dflt || 0);
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * clamp(k, 0, 1);

  // Mounted gait speeds (v3 contract; v2 had walk 1.72 — rounded to 1.7).
  const GAIT_SPEED = { idle: 0, walk: 1.7, trot: 3.8, canter: 6.4 };
  const FOOT_WALK = 1.9;
  const FOOT_RUN = 4.2;
  const FOLLOW_SPEED = GAIT_SPEED.canter;   // whistle approach speed
  const FOLLOW_STOP = 2.5;                  // stop this far from the player (m)
  const FOLLOW_MAX = 120;                   // follow gives up beyond this (m)
  const DISMOUNT_SIDE = 1.2;                // dismount offset from saddle (m)

  const rig = model ? model.rig : null;

  // -------------------------------------------------------- scene graph
  // v2 game.js lines 95-115 (exact wiring):
  const group = new THREE.Group();
  group.castShadow = true;
  const horseRoot = new THREE.Group();
  group.add(horseRoot);
  if (rig && rig.mesh) {
    if (rig.mesh.parent) rig.mesh.parent.remove(rig.mesh);
    horseRoot.add(rig.mesh);
    if (horseMaterial) rig.mesh.material = horseMaterial;
  }
  const animator =
    rig && typeof createHorseAnimator === 'function'
      ? createHorseAnimator(rig)
      : null;
  // v6 saddle offset (MEASURED): the Equus bbox top (withers) sits at
  // world ~1.61 m; the v2 offset (0, 1.32, -0.32) put the rider at 0.92 —
  // 0.7 m INSIDE the horse (looked like the rider vanished). The rider's
  // hips must land at the withers. charRoot origin = the feet; seated
  // pose (glb-character setRiding) drops the hips ~0.5 m, so:
  //   saddle.y  = 1.61 (withers) - 0.42 (hips sit slightly below top)
  //             ≈ 1.19 local under the Equus mesh (origin at horseRoot
  //               ground -0.4 => world = -0.4 + 1.19 + 0.35 ≈ 1.14?)
  // Final numbers validated empirically: local y 1.19, z -0.30 places the
  // seated rider ON the back with hips at the withers line.
  const saddle = new THREE.Group();
  // CALIBRATED: char hips = saddleY + 1.06 (measured); hips must land at
  // the back line (world 1.50) => saddle local y 0.44.
  saddle.position.set(0, 0.44, -0.12);
  if (rig && rig.mesh) rig.mesh.add(saddle);

  // The player character: a persistent root that re-parents group <-> saddle.
  // modelHolder is swapped by setCharacter; the torch survives the swap.
  const charRoot = new THREE.Group();
  charRoot.name = 'charRoot';
  group.add(charRoot);
  const modelHolder = new THREE.Group();
  charRoot.add(modelHolder);

  let charName = startCharacter;
  let charRig = null;          // v4 articulated rig (replaces the GLB statue)

  // v4 palettes for the jointed rig — the GLB characters are unrigged
  // statues (0 skins/animations), so real motion comes from the rig.
  const RIG_PALETTES = {
    aryan: {
      skin: 0xc99b76, hair: 0x2a1d12, jacket: 0x9a5a2e,
      pants: 0x46403a, boots: 0x2e241a,
    },
    ruksana: {
      skin: 0xd9b48f, hair: 0x181009, jacket: 0x8c3548,
      pants: 0x51422f, boots: 0x352820,
    },
  };

  function buildCharacter(name) {
    while (modelHolder.children.length) {
      modelHolder.remove(modelHolder.children[0]);   // clone shares geo/mat
    }
    let fresh = null;
    // v4.2: prefer the real skinned GLB character (Soldier rig), then the
    // procedural box rig, then the old unrigged GLB statue. (The previous
    // `else` here OVERWROTE fresh with the statue even when the skinned
    // adapter had succeeded — the Soldier never attached.)
    if (typeof createGLBCharacter === 'function' && assets && assets.spawnGLBCharacter
        && assets.characterAnimations && assets.characterAnimations().length) {
      try {
        charRig = createGLBCharacter({ assets, onFootstep: footstep });
        if (charRig.hasModel) fresh = charRig.group;
        else charRig = null;             // hero GLB not decoded yet
      } catch (err) { charRig = null; fresh = null; }
    }
    if (!charRig && typeof createHumanoidRig === 'function') {
      charRig = createHumanoidRig({
        palette: RIG_PALETTES[name] || RIG_PALETTES.aryan,
        female: name === 'ruksana',
        onFootstep: footstep,
      });
      fresh = charRig.group;
    }
    if (!fresh) {
      try {
        fresh = assets && typeof assets.spawn === 'function'
          ? assets.spawn(name)
          : null;
      } catch (err) { fresh = null; }
    }
    modelHolder.add(fresh || new THREE.Group());
    if (charRig && charRig.joints && charRig.joints.handL) {
      charRig.joints.handL.add(torch);       // torch rides in the left hand
      torch.position.set(0, -0.04, 0.05);
      torch.rotation.set(0.15, 0, 0);
    }
    charName = name;
  }

  // ------------------------------------------------------------ torch (F)
  // Carried in the character's hand area; registry wolves fear it.
  const torch = new THREE.Group();
  torch.position.set(0.25, 1.1, 0.15);
  torch.rotation.z = 0.1;
  const torchLight = new THREE.PointLight(0xffa040, 2.2, 14);
  torchLight.position.set(0, 0.12, 0);
  torch.add(torchLight);
  const torchStick = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.03, 0.46, 6),
    new THREE.MeshBasicMaterial({ color: 0x6b4a2a }),
  );
  torchStick.position.y = -0.08;
  torch.add(torchStick);
  const torchFlame = new THREE.Mesh(
    new THREE.SphereGeometry(0.05, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xffc060 }),
  );
  torchFlame.position.y = 0.16;
  torch.add(torchFlame);
  torch.visible = false;
  charRoot.add(torch);
  // v4: spawn the articulated character now (needs torch to exist so it
  // can parent it into the rig's left hand).
  buildCharacter(charName);

  // v4.2: GLBs decode async AFTER createPlayer returns — the first
  // buildCharacter saw an empty asset store and fell back to the box rig.
  // Rebuild the moment the hero GLB is ready.
  if (assets && assets.ready && assets.spawnGLBCharacter) {
    Promise.resolve(assets.ready).then(() => {
      if (charRig && charRig.isGLB && charRig.hasModel) return;   // already upgraded
      buildCharacter(charName);
    }).catch(() => {});
  }

  // ------------------------------------------------------- blob shadows
  function makeBlob(scale, fallbackOpacity) {
    let disc = null;
    try { disc = typeof vfx.blobDisc === 'function' ? vfx.blobDisc() : null; }
    catch (err) { disc = null; }
    if (disc) {
      disc.scale.set(scale, scale, scale);      // v2 shadow.scale.set style
      if (disc.material) disc.material.opacity = fallbackOpacity;
      group.add(disc);
    }
    return disc;
  }
  const horseBlob = makeBlob(1.7, 0.9);
  const charBlob = makeBlob(0.55, 0.8);

  // -------------------------------------------------------------- state
  const spawnX = num(World.LAYOUT.spawn.x, 0);
  const spawnZ = num(World.LAYOUT.spawn.z, 0);
  const state = {
    x: spawnX,
    z: spawnZ,
    y: 0,                 // on-foot jump offset above ground (m)
    heading: Math.PI,
    speed: 0,
    mounted: false,
    onGround: true,
    gait: 'idle',         // 'idle'|'walk'|'trot'|'canter' mounted, 'foot-*' on foot
    torchOn: false,
    apples: 0,
    vy: 0,                 // v4: vertical velocity (on foot)
  };
  const horse = {
    x: spawnX + 2.4,
    z: spawnZ,
    heading: Math.PI,
    speed: 0,
    gait: 'idle',
    follow: false,        // whistle FOLLOW mode
    jumpT: -1,            // v2 mounted jump clock (s); -1 = grounded
    stampT: 9 + Math.random() * 12,   // idle hoof-stamp timer
  };
  let footVy = 0;         // on-foot vertical velocity (m/s)
  let footAir = 0;        // airtime for landing dust
  let bobPhase = 0;       // walk-bob phase (2.4 Hz * speed factor)
  let bobY = 0;
  let mountedJumpY = 0;   // v2 sin(u*PI)*0.55 horse jump offset

  // v4: kinematic physics controller + rig animation plumbing.
  const controller = typeof createCharacterController === 'function'
    ? createCharacterController(World, {})
    : null;
  if (controller) {
    controller.reset(new THREE.Vector3(
      spawnX, World.groundHeight(spawnX, spawnZ), spawnZ));
  }
  let aimT = 0;                 // stone-throw aim pose blend (game sets it)
  let rigStateName = 'idle';
  function setRigState(name) {
    if (!charRig || !name || name === rigStateName) return;
    try { charRig.setState(name); } catch (err) { /* keep last pose */ }
    rigStateName = name;
  }

  const pos = new THREE.Vector3(spawnX, World.groundHeight(spawnX, spawnZ), spawnZ);
  const horsePos = new THREE.Vector3(horse.x, World.groundHeight(horse.x, horse.z), horse.z);
  const survivalCtx = { speed: 0, mounted: false, jumping: false };

  // wasm pipeline lighting — buffer created ONCE, then array-swapped (v2).
  let lights = null;

  // ------------------------------------------------------------- apples
  function addApples(n) {
    state.apples = Math.max(0, Math.round(num(state.apples) + num(n)));
    return state.apples;
  }
  if (bus && typeof bus.on === 'function') {
    bus.on('apple:collected', (payload) => {
      addApples(payload && typeof payload.count === 'number' ? payload.count : 1);
    });
  }

  // -------------------------------------------------------------- torch
  function setTorch(on) {
    state.torchOn = !!on;
    torch.visible = state.torchOn;
    torchLight.intensity = state.torchOn ? 2.2 : 0;
    if (charRig) charRig.setTorchArm(on ? 1 : 0);   // v4: raised carry pose
  }

  // ------------------------------------------------------------ gait util
  function setGait(name) {
    if (horse.gait === name) return;
    horse.gait = name;
    if (animator) {
      try { animator.setGait(name); } catch (err) { /* bad name: keep old */ }
    }
  }
  function canGallop() {
    if (survival && typeof survival.canRun === 'function') return !!survival.canRun();
    return true;
  }

  // -------------------------------------------------------- camera yaw
  const tmpDir = new THREE.Vector3();
  function cameraYaw() {
    if (!camera || typeof camera.getWorldDirection !== 'function') return 0;
    try { camera.getWorldDirection(tmpDir); } catch (err) { return 0; }
    const yaw = Math.atan2(num(tmpDir.x), num(tmpDir.z));
    return Number.isFinite(yaw) ? yaw : 0;
  }

  // ------------------------------------------- v4 footstep audio + dust
  // Fired by the articulated rig at each phase-locked footfall.
  function footstep() {
    const surface = World.pathFactor(state.x, state.z) > 0.5 ? 1 : 0;
    if (typeof audio.hoof === 'function') {
      audio.hoof(clamp(state.speed / 9, 0.12, 0.35), surface);
    }
    if (state.speed > 4.2 && typeof vfx.puffDust === 'function') {
      vfx.puffDust(state.x, World.groundHeight(state.x, state.z), state.z, 0.15);
    }
  }

  // -------------------------------------------------- hoof audio + dust
  // v2 game.js lines 217-231: strength canter 1.0 / trot 0.85 / 0.55, dirt
  // hooves louder + dust at the landing hoof; v3 adds canter dust anywhere.
  const prevContacts = {};
  function hoofSounds(diag) {
    if (!diag || !diag.contacts) return;
    const surface = World.pathFactor(horse.x, horse.z) > 0.5 ? 1 : 0;
    for (const leg in diag.contacts) {
      const down = !!diag.contacts[leg];
      if (down && !prevContacts[leg] && horse.speed > 0.3) {
        let gait = horse.gait;
        if (animator && typeof animator.getState === 'function') {
          try { gait = animator.getState().gait || gait; } catch (err) { /* keep */ }
        }
        const strength = gait === 'canter' ? 1.0 : gait === 'trot' ? 0.85 : 0.55;
        if (audio.S && audio.S('hoof', strength, surface, horse.gait)) {
          // sample layer drives the loop; per-contact dust still runs below
        } else if (typeof audio.hoof === 'function') {
          audio.hoof(strength * clamp(horse.speed / 6, 0.4, 1.1), surface);
        }
        const canterDust = horse.gait === 'canter' && horse.speed > 4;
        if ((surface && horse.speed > 2.5) || canterDust) {
          const f = diag.feet && diag.feet[leg];
          if (f && typeof vfx.puffDust === 'function') {
            const fx = horse.x + num(f.x);
            const fz = horse.z + num(f.z);
            const s = clamp(horse.speed / 6, 0, 1) * (surface ? 1 : 0.45);
            vfx.puffDust(fx, World.groundHeight(fx, fz), fz, s);
          }
        }
      }
      prevContacts[leg] = down;
    }
  }

  // ---------------------------------------------------------- horse AI
  // Not mounted: FOLLOW after a whistle (canter toward the player, stop 2.5 m
  // away), otherwise graze idle with a rare hoof stamp.
  function updateHorseAI(dt) {
    const dx = state.x - horse.x;
    const dz = state.z - horse.z;
    const dist = Math.hypot(dx, dz);
    if (horse.follow) {
      if (dist > FOLLOW_MAX) {                 // player moved away: give up
        horse.follow = false;
        horse.speed = 0;
        setGait('idle');
        return;
      }
      if (dist > FOLLOW_STOP) {
        const targetHeading = Math.atan2(dx, dz);
        let d = targetHeading - horse.heading;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        horse.heading += clamp(d, -2.6 * dt, 2.6 * dt);
        horse.speed = lerp(horse.speed, FOLLOW_SPEED, 1 - Math.exp(-dt * 1.6));
        setGait(horse.speed > 4.5 ? 'canter' : horse.speed > 2.2 ? 'trot' : 'walk');
        horse.x += Math.sin(horse.heading) * horse.speed * dt;
        horse.z += Math.cos(horse.heading) * horse.speed * dt;
      } else {
        horse.speed = lerp(horse.speed, 0, 1 - Math.exp(-dt * 3));
        setGait(horse.speed > 0.4 ? 'walk' : 'idle');
      }
    } else {
      horse.speed = lerp(horse.speed, 0, 1 - Math.exp(-dt * 3));
      setGait(horse.speed > 0.4 ? 'walk' : 'idle');
      if (horse.speed < 0.3 && audio.S) {
        audio.S('hoofsStop');                  // v5: stop the sample hoof loop
      }
      if (horse.speed < 0.3) {                 // idle graze: rare hoof stamp
        horse.stampT -= dt;
        if (horse.stampT <= 0) {
          horse.stampT = 9 + Math.random() * 14;
          if (typeof audio.hoof === 'function') {
            audio.hoof(0.2, World.pathFactor(horse.x, horse.z) > 0.5 ? 1 : 0);
          }
        }
      }
    }
  }

  // ------------------------------------------------- horse transform (v2)
  // v2 game.js lines 387-394 EXACT: y = ground + jumpY, rotation.y = heading,
  // rotation.x = slopePitch*0.7 (+ -0.18 nose-up while jumping).
  function placeHorse(jumpY) {
    const gy = World.groundHeight(horse.x, horse.z);
    horseRoot.position.set(horse.x, gy + num(jumpY), horse.z);
    horseRoot.rotation.y = horse.heading;
    const n = World.groundNormal(horse.x, horse.z);
    const slopePitch = Math.atan2(
      num(n.x) * Math.sin(horse.heading) + num(n.z) * Math.cos(horse.heading),
      num(n.y, 1),
    );
    horseRoot.rotation.x =
      (Number.isFinite(slopePitch) ? slopePitch : 0) * 0.7 +
      (horse.jumpT >= 0 ? -0.18 : 0);
  }

  // ------------------------------------------------------------ whistle
  function whistle() {
    if (state.mounted) return false;           // can't whistle from the saddle
    // v5: the same whistle calls the nearest WILD horse over (tame bait)
    try {
      if (wildlife && typeof wildlife.callHorse === 'function') {
        wildlife.callHorse({ x: state.x, z: state.z });
      }
    } catch (err) { /* wildlife not wired in some tests */ }
    horse.follow = true;
    if (typeof audio.whinny === 'function') audio.whinny();
    return true;
  }
  function onKeydown(e) {
    if (e && e.repeat) return;
    const k = ((e && e.key) || '').toLowerCase();
    if (k === 'h') whistle();
  }
  if (typeof addEventListener === 'function') {
    addEventListener('keydown', onKeydown, false);
  }

  // ------------------------------------------------------------- mount
  // v6: mounts play a 0.65 s procedural arc — the character steps toward
  // the saddle, lifts over the horse's back and settles. A leg-swing
  // (thigh forward) sells the motion without a mount animation clip.
  // mountAnim = { t, dur, fromPos(Vector3 saddle-local), fromHeading }
  let mountAnim = null;
  let dismountAnim = null;                     // v6: hop-off blend
  const MOUNT_DUR = 0.65;

  function mountNow() {
    if (state.mounted) return;
    horse.follow = false;
    horse.speed = 0;
    setGait('idle');
    state.x = horse.x;                         // settle into the saddle
    state.z = horse.z;
    state.y = 0;
    footVy = 0;
    state.onGround = true;
    state.heading = horse.heading;
    state.speed = 0;
    state.mounted = true;
    state.gait = 'idle';
    if (saddle.parent) saddle.add(charRoot);
    // capture the world-space start pose BEFORE snapping to the seat
    const startX = charRoot.position.x, startZ = charRoot.position.z;
    const worldStartY = charRoot.getWorldPosition(new THREE.Vector3()).y;
    mountAnim = {
      t: 0, dur: MOUNT_DUR,
      // horse-local offset of the character's pre-mount position
      fromLocal: new THREE.Vector3(-Math.sin(horse.heading) * 0.55, 0, -Math.cos(horse.heading) * 0.55),
      fromWorldY: worldStartY,
    };
    charRoot.position.set(0, 0, 0);            // seat at the saddle, scale 1
    charRoot.rotation.set(-0.15, 0, 0);        // slight forward lean (sit pose)
    charRoot.scale.set(1, 1, 1);
    if (charRig) charRig.setRiding(true);      // v4: saddle pose
    setRigState('ride');
    survivalCtx.mounted = true;
    survivalCtx.jumping = false;
    if (typeof audio.saddleUp === 'function') audio.saddleUp();
  }

  // v6: drives the mount arc while mountAnim is live; blends the charRoot
  // from its pre-mount offset to the seat along an eased path.
  function updateMountAnim(dt) {
    if (!mountAnim) return;
    mountAnim.t += dt;
    const k = Math.min(1, mountAnim.t / mountAnim.dur);
    // ease-out cubic: fast hop up, gentle settle
    const e = 1 - Math.pow(1 - k, 3);
    // arc height: lift 0.55 m over the saddle mid-swing
    const lift = Math.sin(e * Math.PI) * 0.55;
    const f = mountAnim.fromLocal;
    charRoot.position.set(
      f.x * (1 - e),
      lift,
      f.z * (1 - e),
    );
    // face along the horse while swinging up
    charRoot.rotation.set(-0.15 * e, 0, 0);
    if (k >= 1) {
      mountAnim = null;
      charRoot.position.set(0, 0, 0);
      charRoot.rotation.set(-0.15, 0, 0);
    }
  }

  function dismountNow() {
    if (!state.mounted) return;
    const side = horse.heading + Math.PI / 2;  // horse's left side
    state.x = horse.x + Math.sin(side) * DISMOUNT_SIDE;
    state.z = horse.z + Math.cos(side) * DISMOUNT_SIDE;
    dismountAnim = { t: 0, dur: 0.4 };         // v6: short hop-down
    state.y = 0;
    footVy = 0;
    state.onGround = true;
    state.speed = 0;
    state.mounted = false;
    state.gait = 'idle';
    horse.speed = 0;
    setGait('idle');
    group.add(charRoot);                       // back on foot
    charRoot.position.set(
      state.x,
      World.groundHeight(state.x, state.z),
      state.z,
    );
    charRoot.rotation.set(0, horse.heading, 0);
    charRoot.scale.set(1, 1, 1);
    if (charRig) charRig.setRiding(false);     // v4: back on foot pose
    setRigState('idle');
    if (controller) {
      controller.reset(new THREE.Vector3(
        state.x, World.groundHeight(state.x, state.z), state.z));
    }
    survivalCtx.mounted = false;
  }

  // ------------------------------------------------------------ update
  function update(dtRaw, tRaw, timeOfDay, phase) {
    const dt = clamp(num(dtRaw, 0.016), 0, 0.1);
    const t = num(tRaw);
    const s = input ? input.state : null;
    const move = s && s.move ? s.move : { x: 0, z: 0 };
    const mx = clamp(num(move.x), -1, 1);
    const mz = clamp(num(move.z), -1, 1);
    const wantRun = !!(s && s.run);
    const wantGallop = !!(s && s.gallop);

    // torch toggle (F edge) — game may also call setTorch via state directly.
    if (s && s.torchEdge) setTorch(!state.torchOn);

    mountedJumpY = 0;

    if (state.mounted) {
      // ------------------------------------------------ mounted (v2 lines)
      const fwd = mz;
      const turn = -mx;                        // input 'a' (x -1) turns left (+)
      let want = 'idle';
      if (fwd > 0.05) {
        // gallop key -> canter (energy gated); Shift or full W -> trot
        // ("W hold = accelerate to trot"); gentle stick -> walk.
        want = wantGallop && canGallop()
          ? 'canter'
          : (wantRun || fwd > 0.62) ? 'trot' : 'walk';
      } else if (fwd < -0.05) {
        want = 'walk';                         // rein back at walk pace
      }
      setGait(want);
      state.gait = want;
      let cruise = GAIT_SPEED[want] || 0;
      cruise *= fwd < 0 ? 0.45 : clamp(Math.abs(fwd), 0, 1);
      horse.speed = lerp(horse.speed, cruise, 1 - Math.exp(-dt * 1.6));
      if (!Number.isFinite(horse.speed)) horse.speed = 0;
      state.speed = horse.speed;

      // v2 jump (lines 368-377): hold to leap while moving.
      const wantJump = !!(s && s.jump) && horse.jumpT < 0 && horse.speed > 2;
      if (wantJump) {
        horse.jumpT = 0;
        if (typeof audio.whoosh === 'function') audio.whoosh(true);
      }
      if (horse.jumpT >= 0) {
        horse.jumpT += dt;
        const J = 0.62;
        const u = horse.jumpT / J;
        if (u >= 1) {
          horse.jumpT = -1;
          if (typeof audio.whoosh === 'function') audio.whoosh(false);
          if (typeof vfx.puffDust === 'function') {   // landing dust
            vfx.puffDust(horse.x, World.groundHeight(horse.x, horse.z), horse.z,
              clamp(horse.speed / 6, 0, 1) * 0.7);
          }
        } else {
          mountedJumpY = Math.sin(u * Math.PI) * 0.55;
        }
      }

      // v2 turn (lines 379-380): slower steering at speed.
      const turnRate = 1.9 - clamp(horse.speed / GAIT_SPEED.canter, 0, 1) * 1.1;
      state.heading += turn * turnRate * dt * (horse.speed > 0.2 ? 1 : 0.25);
      horse.heading = state.heading;

      // v2 move (lines 382-385): heading convention dx=sin(h), dz=cos(h).
      horse.x += Math.sin(state.heading) * horse.speed * dt;
      horse.z += Math.cos(state.heading) * horse.speed * dt;
      state.x = horse.x;
      state.z = horse.z;
      state.y = 0;
      state.onGround = horse.jumpT < 0;
      bobY = 0;
    } else {
      // -------------------------------------------------- on foot (v4)
      updateHorseAI(dt);

      if (controller) {
        // v4 physics: accel/friction, gravity, jump (coyote + buffer),
        // slope slide, auto-step — physics/character.js.
        controller.move({
          moveX: mx, moveZ: mz,
          run: wantRun, sprint: wantGallop,
          jump: !!(s && s.jump), jumpEdge: !!(s && s.jumpEdge),
          crouch: !!(s && s.crouch),
          yaw: cameraYaw(),
        }, dt);
        const cs = controller.state;
        state.x = controller.body.position.x;
        state.z = controller.body.position.z;
        state.y = Math.max(0, controller.body.position.y -
          World.groundHeight(state.x, state.z));
        state.heading = cs.heading;
        state.speed = cs.planarSpeed;
        state.vy = cs.vy;
        state.onGround = cs.grounded;
        state.gait = cs.stateName === 'walk' || cs.stateName === 'crouch'
          ? 'foot-walk'
          : cs.stateName === 'idle' ? 'idle' : 'foot-run';
        charRoot.position.copy(controller.body.position);
      } else {
      // camera-relative movement: forward = camera look yaw, strafe = right.
      const yaw = cameraYaw();
      const mag = Math.min(1, Math.hypot(mx, mz));
      let target = 0;
      if (mag > 0.01) {
        const allowRun = wantRun && canGallop();
        target = (allowRun ? FOOT_RUN : FOOT_WALK) * mag;
        const vx = mz * Math.sin(yaw) - mx * Math.cos(yaw);
        const vz = mz * Math.cos(yaw) + mx * Math.sin(yaw);
        const m2 = Math.hypot(vx, vz);
        if (m2 > 1e-4) state.heading = Math.atan2(vx / m2, vz / m2);
      }
      state.speed = lerp(state.speed, target, 1 - Math.exp(-dt * 10));
      if (!Number.isFinite(state.speed)) state.speed = 0;
      state.x += Math.sin(state.heading) * state.speed * dt;
      state.z += Math.cos(state.heading) * state.speed * dt;
      state.gait = state.speed > FOOT_WALK + 0.6 ? 'foot-run'
        : state.speed > 0.25 ? 'foot-walk' : 'idle';

      // small hop: vy 2.8 up, gravity 9.8 down, grounded when y <= ground.
      if (s && s.jumpEdge && state.onGround) {
        footVy = 2.8;
        state.onGround = false;
        footAir = 0;
        if (typeof audio.whoosh === 'function') audio.whoosh(true);
      }
      if (!state.onGround) {
        footAir += dt;
        footVy -= 9.8 * dt;
        state.y += footVy * dt;
        if (state.y <= 0) {
          state.y = 0;
          state.onGround = true;
          footVy = 0;
          if (footAir > 0.16 && typeof vfx.puffDust === 'function') {
            vfx.puffDust(state.x, World.groundHeight(state.x, state.z), state.z, 0.5);
          }
          footAir = 0;
        }
      }

      // gentle walk bob: |sin| * 0.03 at 2.4 Hz * speed factor.
      const gyP = World.groundHeight(state.x, state.z);
      if (state.onGround && state.speed > 0.25) {
        const speedN = clamp(state.speed / FOOT_RUN, 0, 1);
        const prev = Math.abs(Math.sin(bobPhase));
        bobPhase += dt * Math.PI * 2 * 2.4 * speedN;
        const cur = Math.abs(Math.sin(bobPhase));
        bobY = cur * 0.03 * speedN;
        // tiny footstep dust at each footfall while running
        if (cur < prev && state.speed > 3.4 && typeof vfx.puffDust === 'function') {
          vfx.puffDust(state.x, gyP, state.z, 0.16);
        }
      } else {
        bobY *= Math.max(0, 1 - dt * 8);
      }
      charRoot.position.set(state.x, gyP + num(state.y) + bobY, state.z);
      }
      charRoot.rotation.set(0, state.heading, 0);
    }

    // v6: smooth mount arc (skips the frame we start it)
    updateMountAnim(dt);
    // v6: dismount hop — charRoot already re-parented to ground; add a
    // brief downward blend so the feet don't teleport
    if (dismountAnim) {
      dismountAnim.t += dt;
      const k = Math.min(1, dismountAnim.t / dismountAnim.dur);
      const e = 1 - Math.pow(1 - k, 2);
      charRoot.position.y += (1 - e) * 0.5;
      if (k >= 1) dismountAnim = null;
    }

    // v4: articulated rig animation — idle/walk/run/jump/fall/land/ride.
    if (charRig) {
      if (state.mounted) {
        setRigState('ride');
      } else if (controller) {
        setRigState(controller.state.stateName || 'idle');
      } else {
        setRigState(state.gait === 'foot-run' ? 'run'
          : state.gait === 'foot-walk' ? 'walk' : 'idle');
      }
      try {
        charRig.update(dt, {
          speed: state.speed,
          vy: state.vy || 0,
          grounded: state.mounted ? horse.jumpT < 0 : state.onGround,
          heading: state.heading,
          crouch: !state.mounted && !!(s && s.crouch),
          aimT: aimT,
        });
      } catch (err) { /* rig hiccup: keep last pose */ }
    }

    // -------------------------------------------------- horse transform
    placeHorse(mountedJumpY);

    // ---------------------------- animator + wasm pipeline (v2 397-408)
    if (animator) {
      let diag = null;
      // v6: stride-matched legs — hooves cover exactly 2*stride m/cycle so
      // they never slide at walk/trot/canter speeds.
      try {
        if (typeof animator.setGroundSpeed === 'function') {
          animator.setGroundSpeed(state.mounted ? horse.speed : horse.speed);
        }
      } catch (err) { /* keep default speed */ }
      try { diag = animator.update(dt) ? animator.getState() : null; }
      catch (err) { diag = null; }
      if (diag) hoofSounds(diag);
    }
    if (pipeline && camera && model && model.geometry) {
      try {
        pipeline.update(1, 1, camera, 0);
        const lightData = pipeline.lights();
        if (!lights) {
          lights = new THREE.InterleavedBuffer(lightData, 10)
            .setUsage(THREE.DynamicDrawUsage);
          model.geometry.setAttribute(
            'illumination',
            new THREE.InterleavedBufferAttribute(lights, 4, 6),
          );
        } else {
          lights.array = lightData;
          lights.needsUpdate = true;
        }
      } catch (err) { /* pipeline hiccup: keep last frame's lighting */ }
    }

    // ------------------------------------------------------------ torch
    if (state.torchOn) {
      const f = Math.sin(t * 11) * 0.5 + Math.sin(t * 17 + 1.3) * 0.3 +
        Math.sin(t * 29 + 0.7) * 0.2;
      torchLight.intensity = clamp(2.0 + f * 0.35, 0.5, 3);
      const fs = clamp(0.9 + 0.2 * f, 0.5, 1.4);
      torchFlame.scale.set(fs, fs, fs);
    }

    // ------------------------------------------------------ blob shadows
    const horseGround = World.groundHeight(horse.x, horse.z);
    if (horseBlob) {
      horseBlob.position.set(horse.x, horseGround + 0.03, horse.z);
      horseBlob.rotation.z = -horse.heading;
      const fade = 1 - clamp(mountedJumpY / 0.55, 0, 1) * 0.55;
      if (horseBlob.material) horseBlob.material.opacity = 0.9 * fade;
      horseBlob.visible = true;
    }
    if (charBlob) {
      if (state.mounted) {
        charBlob.visible = false;              // rider sits on the horse blob
      } else {
        charBlob.visible = true;
        const gyC = World.groundHeight(state.x, state.z);
        charBlob.position.set(state.x, gyC + 0.03, state.z);
        charBlob.rotation.z = -state.heading;
        const fade = 1 - clamp(num(state.y) / 0.4, 0, 1) * 0.55;
        if (charBlob.material) charBlob.material.opacity = 0.8 * fade;
      }
    }

    // --------------------------------------------------- cached vectors
    pos.set(
      state.x,
      World.groundHeight(state.x, state.z) + num(state.y) +
        (state.mounted ? mountedJumpY : 0),
      state.z,
    );
    horsePos.set(horse.x, horseGround, horse.z);

    // ----------------------------------------------------------- wind
    const speedN = state.mounted
      ? clamp(state.speed / GAIT_SPEED.canter, 0, 1)
      : 0;
    if (typeof audio.setWind === 'function') audio.setWind(speedN);

    // ---------------------------------------- survival ctx for the game
    survivalCtx.speed = num(state.speed);
    survivalCtx.mounted = !!state.mounted;
    survivalCtx.jumping = !state.onGround || horse.jumpT >= 0;

    // ---------------------------------------------------- finite guards
    if (!Number.isFinite(state.x)) state.x = spawnX;
    if (!Number.isFinite(state.z)) state.z = spawnZ;
    if (!Number.isFinite(state.y)) state.y = 0;
    if (!Number.isFinite(state.heading)) state.heading = Math.PI;
    if (!Number.isFinite(horse.x)) horse.x = spawnX + 2.4;
    if (!Number.isFinite(horse.z)) horse.z = spawnZ;
    if (!Number.isFinite(horse.heading)) horse.heading = state.heading;
    if (!Number.isFinite(bobY)) bobY = 0;
  }

  // ------------------------------------------------------------ damage
  function hurt(n) {
    if (survival && typeof survival.damage === 'function') {
      survival.damage(num(n));
    }
  }

  // ----------------------------------------------------------- respawn
  function respawn() {
    if (state.mounted) {
      state.mounted = false;
      group.add(charRoot);                     // un-parent from the saddle
    }
    state.x = spawnX;
    state.z = spawnZ;
    state.y = 0;
    footVy = 0;
    footAir = 0;
    state.onGround = true;
    state.heading = Math.PI;
    state.speed = 0;
    state.gait = 'idle';
    horse.x = spawnX + 2.4;
    horse.z = spawnZ;
    horse.heading = Math.PI;
    horse.speed = 0;
    horse.follow = false;
    horse.jumpT = -1;
    setGait('idle');
    charRoot.position.set(spawnX, World.groundHeight(spawnX, spawnZ), spawnZ);
    charRoot.rotation.set(0, state.heading, 0);
    charRoot.scale.set(1, 1, 1);
    state.vy = 0;
    if (charRig) charRig.setRiding(false);
    setRigState('idle');
    if (controller) {
      controller.reset(new THREE.Vector3(
        spawnX, World.groundHeight(spawnX, spawnZ), spawnZ));
    }
    survivalCtx.speed = 0;
    survivalCtx.mounted = false;
    survivalCtx.jumping = false;
  }

  // ------------------------------------------------------ character swap
  function setCharacter(name) {
    if (name !== 'aryan' && name !== 'ruksana') return charName;
    if (name === charName) return charName;
    buildCharacter(name);                      // charRoot parenting untouched
    rigStateName = 'idle';                     // new rig starts fresh
    if (state.torchOn && charRig) charRig.setTorchArm(1);
    return charName;
  }

  return {
    update: update,
    group: group,
    state: state,
    setAim: (t) => { aimT = clamp(num(t), 0, 1); },
    physState: () => (controller ? { ...controller.state } : null),
    // v6: customization passthrough (glb-character tint)
    setOutfitColor: (hex) => (charRig && charRig.setOutfitColor
      ? charRig.setOutfitColor(hex) : false),
    teleport: (x, z) => {
      const gy = World.groundHeight(x, z);
      state.x = x; state.z = z; state.y = 0;
      pos.set(x, gy, z);
      if (controller) controller.reset(new THREE.Vector3(x, gy, z));
    },
    // v5: build pieces register as physics colliders through the controller
    addCollider: (center, radius) => (controller && controller.addCollider
      ? controller.addCollider(center, radius) : null),
    removeCollider: (id) => (controller && controller.removeCollider
      ? controller.removeCollider(id) : false),
    rigState: () => (charRig ? { state: rigStateName, phase: charRig.phase } : null),
    get charRig() { return charRig; },
    pos: pos,
    horsePos: horsePos,
    hurt: hurt,
    respawn: respawn,
    whistle: whistle,
    mountNow: mountNow,
    dismountNow: dismountNow,
    addApples: addApples,
    setCharacter: setCharacter,
    get appleCount() { return state.apples; },
    get torchOn() { return state.torchOn; },
    torch: torch,
    gallopEnergy: canGallop,
    survivalCtx: survivalCtx,
  };
}
