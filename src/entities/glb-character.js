// ---------------------------------------------------------------------------
// glb-character.js — v4.2 skinned GLB character adapter (Soldier/Quaternius
// style rigs). Replaces the procedural box rig with a REAL animated model:
// AnimationMixer cross-fades between the GLB's own Idle/Walk/Run clips.
//
// API-compatible with humanoid-rig.js so player.js needs zero changes:
//   createGLBCharacter({ assets, palette, female, onFootstep })
//     -> { group, joints:{handL}, setState, update, setRiding,
//          setTorchArm, dispose, phase, state }
//
// Mapping (controller stateName -> GLB clip):
//   idle -> Idle, walk -> Walk, run|sprint -> Run, jump/fall -> Run(0.6x),
//   crouch -> Walk(0.45x, lowered), ride -> Idle (posed seat by setRiding),
//   land -> Idle burst.
// Speed is applied by re-timing the mixer: timeScale = clipSpeed /
// authoredClipSpeed * (realSpeed / clipGroundSpeed). Footsteps fire on the
// same zero-crossing contract as the box rig (sin(phase) per footfall) so
// audio + dust VFX stay in sync.
//
// No imports — THREE, assets, console are globals in the bundled script.
// ---------------------------------------------------------------------------

function createGLBCharacter(opts) {
  const o = opts || {};
  const assets = o.assets;
  const onFootstep = typeof o.onFootstep === 'function' ? o.onFootstep : null;

  const group = new THREE.Group();

  // ---------------------------------------------------------------- spawn
  // assets.spawn gives a SHALLOW clone sharing geometry/materials. Skinned
  // meshes need their own skeleton binding — clone(true) keeps the skin
  // bound, which is what .clone(true) on the scene root does.
  let model = null;
  let mixer = null;
  const actions = {};          // name -> THREE.AnimationAction
  const clips = {};            // logical name -> THREE.AnimationClip
  let activeName = 'idle';
  let pending = null;          // crossfade in progress
  let phase = 0;               // gait phase (footstep sync)
  let lastStepSign = 1;
  let riding = false;
  let torchArmT = 0;
  let crouchT = 0;             // 0..1 crouch sink blend
  let timeScaleTarget = 1;
  let rideT = 0;                                // v6: riding pose blend 0..1
  const ease = (t) => t * t * (3 - 2 * t);      // smoothstep
  let hipsBone = null, handBone = null, spineBone = null;
  // v6: leg bones for the seated riding pose
  let leftThigh = null, rightThigh = null, leftCalf = null, rightCalf = null;
  const V = new THREE.Vector3();

  const CLIP_ALIAS = {
    idle: 'Idle', stand: 'Idle',
    walk: 'Walk',
    run: 'Run', sprint: 'Run', jog: 'Run',
    jump: 'Run', fall: 'Run', air: 'Run',
    crouch: 'Walk', land: 'Idle',
    ride: 'Idle',
  };
  // authored clip ground speeds (m/s at timeScale 1) — three.js Soldier
  // clips are authored near 1.6 (walk) / 5.0 (run); tuned for game feel.
  const CLIP_SPEED = { Idle: 0, Walk: 1.55, Run: 5.2 };

  function findClip(list, wanted) {
    if (!list) return null;
    const names = list.map((c) => c.name || '');
    let hit = names.find((n) => n.toLowerCase() === wanted.toLowerCase());
    if (hit) return list[names.indexOf(hit)];
    hit = names.find((n) => n.toLowerCase().indexOf(wanted.toLowerCase()) >= 0);
    return hit ? list[names.indexOf(hit)] : null;
  }

  function build() {
    try {
      model = assets && typeof assets.spawnGLBCharacter === 'function'
        ? assets.spawnGLBCharacter()
        : (assets && typeof assets.spawn === 'function' ? assets.spawn('hero') : null);
    } catch (err) { model = null; }
    if (!model) {
      console.warn('[glb-character] no model from assets; empty group');
      return;
    }
    group.add(model);
    // Facing (v6, MEASURED): heading 0 = travel toward +Z (atan2(v.x,v.z)).
    // Empirical probe: the visor center sits 0.08 m BEHIND the body center
    // at rotation 0 — the sculpt faces -Z. Rotate PI to face along travel.
    model.rotation.y = Math.PI;

    // find bones
    model.traverse((n) => {
      if (n.isBone || n.type === 'Bone' || (n.name || '').indexOf('mixamorig') >= 0) {
        const ln = (n.name || '').toLowerCase();
        if (ln.endsWith('hips')) hipsBone = n;
        if (ln.endsWith('lefthand') && !handBone) handBone = n;
        if (ln.endsWith('spine1') || ln.endsWith('spine')) spineBone = n;
        // v6: riding pose drives the thighs + calves directly
        if (ln.endsWith('leftupleg')) leftThigh = n;
        if (ln.endsWith('rightupleg')) rightThigh = n;
        if (ln.endsWith('leftleg')) leftCalf = n;
        if (ln.endsWith('rightleg')) rightCalf = n;
      }
    });

    // animations come from the assets entry (shared, not per-clone)
    const anims = assets && assets.characterAnimations
      ? assets.characterAnimations() : [];
    if (anims && anims.length && typeof THREE.AnimationMixer === 'function') {
      mixer = new THREE.AnimationMixer(model);
      for (const key of ['Idle', 'Walk', 'Run']) {
        const clip = findClip(anims, key);
        if (clip) {
          clips[key] = clip;
          actions[key] = mixer.clipAction(clip);
          actions[key].play();
          actions[key].enabled = true;
          actions[key].setEffectiveWeight(0);
        }
      }
      // start in idle
      if (actions.Idle) actions.Idle.setEffectiveWeight(1);
    }
  }
  build();

  // ------------------------------------------------------------ state API
  function setState(name) {
    const clipKey = CLIP_ALIAS[name] || 'Idle';
    if (!actions[clipKey] || clipKey === activeName) return;
    const from = actions[activeName];
    const to = actions[clipKey];
    const wasRun = activeName === 'Run';
    const wasWalk = activeName === 'Walk';
    activeName = clipKey;
    pending = { from, to, t: 0, dur: 0.18 };
    to.setEffectiveWeight(1);
    to.timeScale = 1;
    // keep the new clip's phase aligned with the old one so feet don't
    // teleport when crossfading walk<->run
    if (from && wasRun !== (clipKey === 'Run') && clips[clipKey] && clips[activeName === clipKey ? 'Walk' : 'Run']) {
      // phase continuity is best-effort; clip durations differ so we simply
      // reset to a mid-stride point that reads naturally
      to.time = to.getClip().duration * 0.25;
    }
    void wasWalk;
  }

  let ridingActionsOff = false;
  function setRiding(on) {
    riding = !!on;
    // v6.1: while riding, mute ALL clip actions — the procedural seat pose
    // drives the bones (a playing Idle clip would overwrite them every
    // frame and keep the rider standing). Restore weights on dismount.
    if (mixer) {
      try {
        for (const key of Object.keys(actions)) {
          const a = actions[key];
          if (!a) continue;
          if (on) { a.savedW = a.getEffectiveWeight(); a.setEffectiveWeight(0); }
          else if (a.savedW != null) { a.setEffectiveWeight(a.savedW); a.savedW = null; }
        }
        ridingActionsOff = on;
      } catch (err) { /* keep */ }
    }
  }

  // v6: customization — tint the body material (shirt/outfit colour).
  // The hero is the original single-instance scene, so cloning its body
  // material here is safe. Returns true if a slot was tinted.
  function setOutfitColor(hex) {
    let tinted = false;
    model.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      const mats = Array.isArray(o.material) ? o.material.slice() : [o.material];
      for (let mi = 0; mi < mats.length; mi++) {
        let m = mats[mi];
        if ((m.name || '').indexOf('Body') < 0) continue;   // body only
        if (!m.userData.ownTint) {
          m = m.clone();
          m.userData.ownTint = true;
          if (Array.isArray(o.material)) o.material[mi] = m;
          else o.material = m;
        }
        m.color = new THREE.Color(hex);
        tinted = true;
      }
    });
    return tinted;
  }

  function setTorchArm(t) {
    torchArmT = Math.max(0, Math.min(1, +t || 0));
    // torch rides the hand bone; the raised carry pose is handled by the
    // parent (player.js positions the torch itself). Arm raise blended in
    // update() as a slight shoulder lift via the hand bone offset.
  }

  function update(dt, ctx) {
    const c = ctx || {};
    if (mixer) mixer.update(Math.min(dt, 0.05));

    // ---- crossfade
    if (pending) {
      pending.t += dt;
      const k = Math.min(1, pending.t / pending.dur);
      if (pending.from) pending.from.setEffectiveWeight(1 - k);
      pending.to.setEffectiveWeight(k);
      if (k >= 1) {
        if (pending.from) pending.from.setEffectiveWeight(0);
        pending = null;
      }
    }

    // ---- speed-based timeScale (run clip at 3.4 m/s should not look
    // like the authored 5.2 m/s sprint)
    const speed = Math.abs(c.speed || 0);
    const grounded = c.grounded !== false;
    if (activeName === 'Walk' || activeName === 'Run') {
      const base = activeName === 'Walk' ? CLIP_SPEED.Walk : CLIP_SPEED.Run;
      const gaitTarget = base > 0 && speed > 0.2 ? Math.max(0.6, speed / base) : 1;
      timeScaleTarget = gaitTarget;
    } else if (activeName === 'Idle') {
      timeScaleTarget = 1;
    }
    if (actions[activeName]) {
      const cur = actions[activeName].timeScale;
      actions[activeName].timeScale = cur + (timeScaleTarget - cur) * Math.min(1, dt * 6);
    }

    // ---- crouch sink: lower the hips bone while crouching
    const crouch = c.crouch ? 1 : 0;
    crouchT += (crouch - crouchT) * Math.min(1, dt * 8);
    if (hipsBone) {
      // Hips rest height varies per rig; measure once on first frame.
      if (!hipsBone.userData.restY && hipsBone.userData.restY !== 0) {
        hipsBone.userData.restY = hipsBone.position.y;
      }
      const sink = crouchT * 0.34;
      hipsBone.position.y = hipsBone.userData.restY - sink;
    }

    // ---- footstep phase (sin zero-crossing contract)
    if (activeName === 'Walk' || activeName === 'Run') {
      const cadence = activeName === 'Run' ? 2.9 : 1.9;   // steps/sec
      phase += dt * Math.PI * cadence * (actions[activeName]
        ? Math.max(0.5, actions[activeName].timeScale) : 1);
      const s = Math.sin(phase);
      if (lastStepSign > 0 && s <= 0 || lastStepSign < 0 && s >= 0) {
        if (onFootstep && speed > 0.4 && grounded && !riding) onFootstep(activeName === 'Run' ? 'run' : 'walk');
      }
      lastStepSign = s >= 0 ? 1 : -1;
    } else {
      phase = 0;
    }

    // ---- torch arm: lift the hand bone toward a carry pose
    if (handBone && torchArmT > 0.01) {
      if (!handBone.userData.restPos) handBone.userData.restPos = handBone.position.clone();
      V.copy(handBone.userData.restPos);
      // small forward+up offset for the raised torch carry
      handBone.position.set(
        V.x, V.y + 0.05 * torchArmT, V.z - 0.04 * torchArmT);
    } else if (handBone && handBone.userData.restPos) {
      handBone.position.copy(handBone.userData.restPos);
    }

    // ---- v6 riding: full seated pose — thighs rotated forward+out around
    // the horse's barrel, knees bent ~70deg, slight forward lean. Blend in
    // over ~0.3 s so mounting eases into the seat; the mount arc in
    // player.js supplies the body motion, this supplies the legs.
    rideT += ((riding ? 1 : 0) - rideT) * Math.min(1, dt * 7);
    if (rideT > 0.003) {
      const r = ease(rideT);
      if (hipsBone && hipsBone.userData.restY !== undefined) {
        hipsBone.position.y = hipsBone.userData.restY
          - crouchT * 0.34 - 0.10 * r;
      }
      if (spineBone) {
        if (!spineBone.userData.restRot) spineBone.userData.restRot = spineBone.rotation.clone();
        spineBone.rotation.x = spineBone.userData.restRot.x + 0.12 * r;
      }
      // v6.1: Mixamo seated pose — CALIBRATED by measurement (probe_
      // legiterate): thigh X delta -0.70 puts the feet 0.41 m below the
      // hips with knees bent (delta -0.35) — a natural saddle straddle.
      // The rig's bind pose is 2.68 rad, so only additive deltas are safe.
      const seat = [
        [leftThigh, -0.62, 1.20], [rightThigh, -0.62, -1.20],
        [leftCalf, -0.35, 0], [rightCalf, -0.35, 0],
      ];
      for (const [bone, bendX, bendZ] of seat) {
        if (!bone) continue;
        if (!bone.userData.restRot) bone.userData.restRot = bone.rotation.clone();
        bone.rotation.x = bone.userData.restRot.x + bendX * r;
        bone.rotation.z = bone.userData.restRot.z + bendZ * r;
      }
    } else if (spineBone && spineBone.userData.restRot) {
      spineBone.rotation.x += (spineBone.userData.restRot.x - spineBone.rotation.x)
        * Math.min(1, dt * 8);
    }
  }

  function dispose() {
    if (mixer) mixer.stopAllAction();
    group.clear();
  }

  return {
    isGLB: true,
    get hasModel() { return !!model; },
    group,
    joints: { handL: handBone || group },
    setState,
    update,
    setRiding,
    setTorchArm,
    setOutfitColor,
    dispose,
    get phase() { return phase; },
    set phase(v) { phase = Number.isFinite(v) ? v : phase; },
    get state() { return activeName.toLowerCase(); },
    get riding() { return riding; },
  };
}
