# Valleybound — Architecture (v6)

Single-file open-world horse-riding survival game. The source lives in
`src/` as ES modules; `build_game3.py` inlines everything (vendor THREE,
GLBs, textures, sounds as base64) into ONE self-contained
`valleybound.html` (~44 MB) that runs offline in any browser.

```
src/
  main.js                 entry: boot, asset load, createGame, frame loop
  game.js                 wiring: owns every system, the update order, input
                          dispatch, E-interaction routing, __game debug API
  core/
    world.js              deterministic LCG heightfield + macro-cell features
                          (hamlet/pond/grove/meadow/den). groundHeight(x,z)
                          is THE terrain truth for every system.
    assets.js             embedded GLB/texture registry. ASSET_TARGET_HEIGHTS
                          table = one line to add a species. Skinned animals
                          (deer/fox/husky) re-parse per spawn (own skeleton).
    bus.js                tiny event emitter (cross-system messages)
    textures.js           seamless-ify + normal-from-albedo helpers
  engine/                 (vendored, stable — rarely touch)
    three.module.js, GLTFLoader.js, BufferGeometryUtils.js
    horse-rig.js          builds the Equus mesh + skeleton (custom)
    horse-motion.js       analytic hoof trajectories per gait. GAIT table:
                          cadence (cycles/s), stride (m). KEY INVARIANT:
                          one cycle covers 2*stride metres — setGroundSpeed
                          (mps) converts so hooves NEVER slide.
    model.js, material.js wasm-lit pipeline for the horse
  physics/
    character.js          capsule controller: accel/friction, gravity, jump
                          (coyote+buffer), slope slide, auto-step, sphere
                          colliders (addCollider/removeCollider — used by
                          walls AND v6 tree/rock trunks). Pure — no audio.
  entities/
    player.js             the hero + the mount. Owns: charRoot re-parenting
                          (group <-> saddle), mount/dismount arcs, horse AI
                          (follow/graze), GAIT_SPEED table, hoof sounds.
    glb-character.js      Soldier GLB adapter: AnimationMixer crossfades,
                          footstep phase contract, RIDING seat pose (bone
                          additive deltas, calibrated — see below), outfit
                          tint (setOutfitColor).
    registry.js           streamed fauna: spawn tables per cell feature +
                          per-kind AI FSMs (wolf/deer/fox/husky/friendly).
                          presentAgent drives mixers for skinned kinds.
    wildlife.js           wild horse herds (graze/wander/flee/whistle-call).
    npcs.js               v6 human villagers: schedule table
                          (work/social/fire/sleep by timeOfDay), waypoint
                          walking, dialogue lines, E-talk.
  systems/
    camera.js             follow/orbit/first modes (C cycles), occlusion pull
    sky.js, daynight.js   sky palette + clock (phase: dawn/day/dusk/night)
    survival.js           HP/hunger/thirst/energy, eating, canRun gating
    gather.js             E on tree/rock -> wood/stone (+ collider removal)
    hud.js                HUD, minimap, full map (M) with named POIs,
                          customization panel (U), toasts
    interact.js           E-action routing (apples, water, campfire, NPCs)
    audio.js + sfx.js     synth voices + embedded samples; S(name) gate
    input.js              key mapping (WASD, Shift run, G gallop, H whistle,
                          B/Q build, F torch, U outfit, C camera, M map)
    projectiles.js        thrown stones
scripts/                  probes + build + evidence (playwright)
```

## The update order (game.js `frame()`)

clock -> sky -> player -> tree-collider sync -> torch mirror -> registry
(fauna) -> wildlife (herds) -> npcs -> vfx -> projectiles -> gather ->
survival -> camera -> hud -> audio ambience. Anything that reads positions
must come after `player.update`; anything that writes visuals before
`camera.update`.

## Adding a new animal species (15 min recipe)

1. Drop the GLB in `assets_opt/` (or point `build_game3.py` `embed_keys`
   at a path). CC0 packs verified working: Quaternius
   (`raw.githubusercontent.com/trebeljahr/quaternius-showcase/main/public/glb/...`),
   Kenney mirror (`raw.githubusercontent.com/shorepine/kenney/main/3d/...`).
2. `core/assets.js`: add to `ASSET_TARGET_HEIGHTS` (metres). If it has
   skeletal animations, also add to `SKINNED_ANIMALS` (per-spawn re-parse).
3. `entities/registry.js`: `KIND_FALLBACK` entry, a row in the spawn-table
   `switch`, and an `updateXxx(a, dt, ...)` FSM — copy `updateDeer` (prey),
   `updateFox` (prowler) or `updateHusky` (companion) as the template.
4. Sounds: mixkit mp3 -> `assets/sfx/final/<name>.wav` (ffmpeg loudnorm,
   32 kHz mono), add to `sfx.js` NAMES + an API fn, expose in `audio.js`.

## Riding pose — why the magic numbers

`player.js` saddle local `(0, 0.44, -0.12)` under the Equus mesh:
measured chain `hips_world = saddle + 1.06` and the horse back (withers)
is at world 1.61 => hips land at 1.51 (just below the back line).
`glb-character.js` seat pose thigh `-0.62 X / ±1.20 Z`, calf `-0.35 X`,
all ADDITIVE to captured rest rotations (Mixamo bind is 2.68 rad — never
write absolute rotations). Calibrated with probe scripts
(`scripts/probe_legiterate.js`, `probe_ziterate.js`): feet straddle 1.08 m
apart, 0.36 m below hips. If you change the horse mesh, re-run those.

## Facing convention (IMPORTANT — this broke twice)

`heading = atan2(v.x, v.z)`, so heading 0 = travel toward +Z. The Soldier
sculpt faces -Z at rest => `model.rotation.y = Math.PI` in
`glb-character.js`. Quaternius animals face +Z (no flip). Before touching
any rotation, run `scripts/probe_facing2.js` — it measures the visor vs
body center along travel and prints the sign.

## Foot-slide law

`horse-motion.js`: one gait cycle sweeps a hoof `2*stride` m. Playback
rate must be `groundSpeed / (2*stride*cadence)` — that is exactly
`animator.setGroundSpeed(mps)` (added v6). Both the mount (player.js) and
wild herds (wildlife.js) call it every frame. If a new vehicle/animal
animates, implement the same conversion or it WILL skate.

## Debug surface

`window.__game` exposes: player (pos/state/teleport/mountNow/dismountNow),
registry, wildlife, npcs, sfx, gather, world (groundHeight), state(),
spawnAt(kind,x,z), camPos(). Every probe in `scripts/` uses only this
surface — keep it stable when refactoring.

## Verification workflow (keep using it)

1. `python3 scripts/build_game3.py` -> `download/valleybound.html`
2. serve + `node scripts/probe_v6_smoke.js` (boot, no page errors, counts)
3. `node scripts/evidence_v6_mount.js` (screenshots) + VLM verdicts
4. `node scripts/probe_facing2.js` (facing sign), `probe_feetview.js`
   (straddle spread), `probe_gaitcheck.js` (gait FSM)
