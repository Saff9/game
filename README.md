# Valleybound

## Valleybound v7.0 — The Visual Overhaul: real 3D forests, living meadow, fog, enterable cottages

- **Real 3D trees** (Quaternius CC0 GLBs, instanced): birch/pine varieties
  with layered 3D foliage replace the flat billboard cards — AI-vision
  verdict: "modern stylized, Fortnite/Zelda-like". Wind-sway vertex
  shader animates canopies; forests ~2x denser; old chinar impostors
  retired. (`src/props/props.js` v7 pools)
- **Terrain anti-tiling**: dual-scale texture blending + iq-hash value
  noise breaks the 2m repeat into ~600m variation; multi-octave dry/clover
  patch fields (24m/9m/4m scales) turn the flat green carpet into a
  patchy meadow (green/straw mix, verified by pixel histogram + AI
  review 4→7/10). Grass blades follow the SAME noise field so carpet and
  ground agree; 3 varied tufts per cell. (`src/core/world.js`,
  `src/grass.js`)
- **Atmosphere**: scene-wide linear fog synced to the sky palette —
  distant trees now blend into the horizon instead of pasting against
  it (all Lambert/GLB objects pick it up automatically).
- **Tree contact shadows**: instanced dark discs under every tree,
  offset opposite the sun — A/B pixel-verified rendering.
- **Enterable cottages**: the first building of every hamlet is now a
  real enterable house — walls with a genuine doorway gap (the ONLY way
  in), windows with wooden cross-bars, plank floor, table + stool
  inside. Wall colliders (sphere rows, doorway span skipped) verified:
  door passable, walls push the player out, standing inside works.
  (`enterableCottageParts` + `houseColliders` in props.js)
- **Rider position verified by measurement**: hips 0.07m from horse
  center toward the head, 0.00m lateral — dead center on the spine
  (probe_riderpos).
- Fixed: grass mesh was never attached to the scene (created but
  orphaned since v2!) — now renders with per-blade variety.

## Valleybound v6.0 — The Living Valley: riding polished, customization, new wildlife, villagers

- **Riding fixed for real (measured, not guessed)**:
  - *Mount pose*: saddle offset calibrated against the Equus bounding box
    (rider hips land at 1.51 m, just below the 1.61 m withers); the Mixamo
    seat pose is additive bone deltas (thigh -0.62 X / ±1.20 Z, calf
    -0.35 X) — feet straddle 1.08 m apart at the horse's sides.
  - *Smooth mounting*: 0.65 s ease-out arc + 0.4 s dismount hop.
  - *No more foot-slide*: `animator.setGroundSpeed(mps)` uses the stride
    law (one cycle covers `2*stride` m) — mount and wild herds both call it.
- **Character facing**: heading 0 = +Z travel; Soldier faces -Z at rest
  so `model.rotation.y = PI` (measured: visor +0.079 along travel).
- **Customization (U)**: 12 outfit colours, localStorage persisted.
- **New wildlife (CC0 Quaternius)**: deer herds, foxes, husky companion —
  13 clips each, per-instance skeletons, state->clip crossfades.
- **NPC villagers**: RDR2-style schedules (work/social/fire/sleep), E-talk.
- **BGMI-style named POIs** on the full map (M).
- **Trees/rocks solid** (v6 colliders), calm wild horses, goat scream.

## Valleybound v6.0 — The Living Valley: riding polished, customization, new wildlife, villagers

- **Riding fixed for real (measured, not guessed)**:
  - *Mount pose*: saddle offset calibrated against the Equus bounding box
    (rider hips land at 1.51 m, just below the 1.61 m withers); the Mixamo
    seat pose is additive bone deltas (thigh -0.62 X / ±1.20 Z, calf
    -0.35 X) — feet straddle 1.08 m apart at the horse's sides. VLM-verified
    screenshots in `re/shots/v4/`.
  - *Smooth mounting*: 0.65 s ease-out arc (hop over the saddle) + 0.4 s
    dismount hop. Riding mutes the Idle clip so the procedural seat pose
    owns the bones; dismount restores clip weights.
  - *No more foot-slide*: new `animator.setGroundSpeed(mps)` converts true
    ground speed to per-gait playback using the stride law (one cycle
    covers `2*stride` m). The mount and every wild horse call it each
    frame — hooves plant instead of skating.
- **Character facing fixed (again, with measurement this time)**: heading
  convention is `atan2(v.x, v.z)` (heading 0 = +Z travel) and the Soldier
  sculpt faces -Z, so `model.rotation.y = PI`. Probe
  `scripts/probe_facing2.js` prints the visor-vs-body sign — run it before
  touching rotations.
- **Character customization (U)**: 12-colour outfit palette, tinted live on
  the body material, saved to localStorage, re-applied on boot.
- **New wildlife (real animated GLBs, CC0 Quaternius)**: deer herds
  (skittish, bound away at 6.5 m/s, regroup to the herd centroid), foxes
  (circle you by day, raid the sheepfolds at night), and a husky companion
  that lives at your home hamlet and trots after you. Each species: 13
  embedded clips, per-instance skeletons (re-parse spawn), state->clip
  crossfades.
- **Human villagers (RDR2-style schedules)**: aryan/ruksana villagers walk
  waypoint slots around their hamlet — fields by morning, social at noon,
  campfire circle at dusk, lie down to sleep at night. Talk to them (E)
  for rotating dialogue lines.
- **Named places (BGMI-style map)**: the full map (M) now labels every
  village, pond, grove and den with deterministic names (Ashbrook,
  Thornmere...) — same village, same name, every time.
- **Trees and rocks are solid**: harvestables within 45 m register physics
  colliders (trunk sphere at chest height, steppable rock spheres) synced
  every 0.5 s as you stream/chop.
- **Calm horses**: herds graze 18-40 s between short strolls (was 4-10 s),
  amble at 0.7 m/s, and graze-drift their heading instead of marching.
- **Funny bits**: goat scream on hit (real sample), fox snarl, dog bark.
- **ARCHITECTURE.md**: full system map + step-by-step recipes (add a
  species in 15 min, the facing law, the stride law, the debug surface,
  the verification workflow) so future features slot in without
  re-deriving any of this.

## Valleybound v5.0 — living valley: sound, herds, gathering & building

- **Character facing fixed**: the Soldier GLB is authored facing -Z (same
  as the old box rig); the accidental PI flip is gone — the character now
  runs in the direction you press (visor-forward dot 1.0).
- **Real recorded sound effects**: 17 embedded WAV samples (footsteps on
  grass, horse gallop/walk loops, neigh, snort, forest birds loop, wood
  chop, stone mine, build hammer, wolf growl + howl, night crickets loop,
  owl, campfire loop, drink, UI unlock) layered over the synth fallback
  (`src/systems/sfx.js`) — every existing call site keeps working.
- **Wild horses**: up to 8 real Equus-mesh horses (own skeletons, built
  from the embedded equus.bin) graze/wander the meadows, flee galloping
  players and wolves at 7.2 m/s, and answer your whistle (H) within 100 m
  (`src/entities/wildlife.js`). A proximity guarantee keeps at least one
  in whistle range.
- **Gathering**: hold E near trees/rocks to chop/mine (3 swings to
  deplete) — wood and stone stack in the new HUD counters. Harvested
  instances hide and never respawn (persist across cell refills).
- **Building**: B toggles build mode, Q cycles foundation / wall / fence /
  campfire / torch post. Green/red ghost preview ahead of the player,
  grid-snapped; E places it (costs materials). Walls/fences/torch posts
  register real physics colliders; campfires and torch posts emit
  flickering light at night.
- **Wolves**: dens still spawn packs; wolves wake, chase and circle
  (verified live), now with sampled growls + nightly distant howls.
- **Whistle**: H now also calls the nearest wild horse over.

## Valleybound v4.2 — real character + fixed trees

- **Real animated character**: replaced the procedural box rig with the
  skinned Soldier GLB (three.js demo asset, Mixamo rig) — AnimationMixer
  cross-fades its own Idle/Walk/Run clips, speed-synced timeScale, footstep
  events, crouch hips-sink, ride lean. Adapter in
  `src/entities/glb-character.js` is API-compatible with the old rig.
- **White trees fixed**: prop materials captured `map: null` while the
  world textures were still decoding async — every tree/rock/hut rendered
  flat white. Materials now late-bind via `props.bindTextures()` when
  `assets.ready` resolves.
- **Hero attach bug fixed**: `buildCharacter`'s fallback branch overwrote
  the skinned model with the old GLB statue; control flow now prefers
  skinned > box rig > statue.
- GLB embedded as base64 `hero` key (~2.9 MB), height-normalized to 1.78 m,
  single-instance original-scene spawn (no skeleton-clone issues).

## Valleybound v4.1 — brightness & clarity fixes

- **Black-ground bug fixed**: the 13 world textures decode async after
  `createGame`, so the terrain/grass samplers captured `undefined` and the
  entire ground rendered pure black since v3. Uniforms are now late-bound
  via `assets.ready` (`bindTextures`).
- **Dark-sky fix**: pano sky texture stays a raw passthrough (the sky
  ShaderMaterial has no output color-space chunk — tagging it sRGB decoded
  it to linear without re-encoding = dark).
- **Blur fixed**: renderer now calls `setPixelRatio(min(dpr,2))` +
  `setSize(innerWidth, innerHeight)` with a resize listener (the drawing
  buffer was a CSS-stretched 300x150 default).
- **Real scene lights**: HemisphereLight + DirectionalLight synced to the
  sky state every frame (rig/props/GLBs were near-black without them).
- **Clearer days**: day fog 105..165, bluer fog palette, brightened pano
  with a soft horizon haze band.

## Valleybound v4 — GTA-style character motion & real physics

- **Kinematic character controller** (`src/physics/`): capsule body, gravity
  integration, coyote-time + jump-buffer jumps, slope slide, auto-step,
  sphere-collider push-out — walk 3.4 / run 6.4 / sprint 8.6 m/s.
- **17-joint articulated humanoid rig** (`src/entities/humanoid-rig.js`):
  procedural walk/run/sprint gaits with knee-bend lag, arm counter-swing,
  torso lean into acceleration, head stabilization, phase-locked footsteps,
  jump/fall/land/crouch/ride poses, aim & torch arm blends.
- **Real scene lighting**: HemisphereLight + DirectionalLight driven by the
  sky state every frame (the rig/props were near-black before).
- **Pixel-perfect canvas**: `setPixelRatio` + `setSize` + resize handlers
  (the drawing buffer was a CSS-stretched 300x150 default = the blur).
- **Sky v2**: sRGB pano fix (dark-sky bug), continuous 24h sun arc (sun now
  goes *below* the horizon at night), brighter day palette, directional
  dawn/dusk glow, star & moon upgrades, exposure uniform.
- **Stone throwing** (RMB charge + release): pooled projectiles with
  ballistic arcs, dust puffs, wolves flee where stones land.
- Sprint FOV kick on foot, crouch (Ctrl/Z), 88+ unit tests across physics /
  rig / sky / projectiles, 16/18 headless integration checks green.


An **open-world survival riding game** in a single HTML file — the real
95,415-vertex **Equus** horse (reconstructed bun.dev engine with its wasm
per-vertex lighting pipeline) ridden through an infinite procedural valley,
now with characters, wildlife, hunger, thirst, wolves and a full day/night
cycle.

**Play:** open `dist/valleybound.html`. No server, no network, no install.
Works on desktop and mobile (touch controls).

## Features (v3)

- **The exact premium horse** — wasm pose pipeline computes per-vertex
  illumination (ambient / sun glint / sky bounce / ground bounce) every
  frame, exactly like the original viewer.
- **7 real GLB characters** — Aryan & Ruksana (rideable characters), cow,
  goat, sheep, wolf, and giant chinar trees. 583 MB of originals optimized
  to 15 MB (mesh decimation + 1024px palette-compressed textures).
- **Open-world survival** — HP / hunger / thirst / energy. Gather apples in
  chinar groves, drink at ponds, nap at campfires to recover.
- **Wolf AI** — night predators that stalk, chase and lunge-attack. Your
  torch (F) keeps them away.
- **Mount system** — mount/dismount (E), walk/trot/canter gaits, G gallop,
  H whistle calls your horse from anywhere.
- **Full day/night cycle** (8 real minutes) — procedural sky, stars, moon,
  dawn/dusk fog, fireflies, crickets and owls at night.
- **Streaming world** — deterministic hamlets, ponds, chinar groves, wolf
  dens, grazing herds (sheep/goats/cows) across infinite terrain.
- **3 camera modes** (C) — follow / orbit / first-person, wheel zoom.
- **Character select** — Aryan or Ruksana at the title screen.

## Layout

```
src/
  core/      world (terrain/streams), assets (GLB+texture cache), bus, textures
  systems/   sky, daynight clock, audio (24 synths), vfx, input, camera,
             survival, interact (proximity prompts), hud
  entities/  player (on-foot + mount + whistle + torch), registry (animal AI)
  props/     streaming props: chinar groves, campfires, apple trees
  engine/    reconstructed Equus engine: horse-rig, horse-motion, model,
             material + wasm lighting pipeline
  vendor/    three.js r170 GLTFLoader, BufferGeometryUtils
  grass.js   instanced grass (~28k blades, wind shader)
  game.js    integration module (update order, bus wiring)
  main.js    bootstrap (decode embeds, title screen)
art/         horse mesh + wasm, pano/coat textures, 13 world textures,
             7 optimized GLBs
build/       build_game3.py (single-file bundler), verify_v3.js (headless tests)
dist/        valleybound.html — the playable build
evidence/    verification screenshots
CONTRACTS.md full module API spec — how to extend the game
```

## Build

```bash
python3 build/build_game3.py   # -> dist/valleybound.html (34 MB, self-contained)
node build/verify_v3.js        # headless verification (needs a local server
                               # on :8811 + playwright)
```

Unit tests for the modules live alongside the sources as `test_*.js` —
run with plain `node`.

## Extending

Read `CONTRACTS.md` first: every module's public API, the event bus
vocabulary, and the update order. Adding a new animal = one entry in
`src/entities/registry.js`; a new interactable = one prompt rule in
`src/systems/interact.js`.

## Credits

Built on the reverse-engineered Equus viewer/engine (see
`Equus_Reverse_Engineering_Case_Study.pdf` in the project download) and
three.js r170 (MIT).
