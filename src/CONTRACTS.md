# v3 Module Contracts (SINGLE SOURCE OF TRUTH)

Target: **open-world survival riding game**, single-file build, three.js r170
classic script (ES modules converted by the build). Read this fully before
writing any module. Every module MUST follow these signatures exactly —
they are wired together verbatim by `game.js`.

## Global environment

- `THREE` global (r170 classic).
- `EMBED` global: `{ equus, wasm, hills, bay, earth, grass, dirt, bark,
  plaster, roof, leaves, leaves2, conifer, hay, apple, wood, stone, fabric,
  aryan, ruksana, cow, goat, sheep, wolf, chinar }` — **base64 strings**.
  GLB values decode via `toGLBBuffer(key)` from `core/assets.js`.
- No ES `import`/`export` inside module bodies (build converts them away —
  write plain functions, take deps as parameters).
- All world queries go through `core/world.js` — never reimplement terrain.
- Time: `t` = seconds since boot (float), `dt` = frame delta (0..0.1).

## core/world.js (written by lead — import as namespace)

```js
World.SUN_DIR            // THREE.Vector3, noon sun
World.MACRO              // 256 (macro-cell metres)
World.LAYOUT             // { spawn:{x,z}, home:{x,z,r} }
World.groundHeight(x, z) // -> metres
World.groundNormal(x, z) // -> THREE.Vector3 (unit)
World.slope(x, z)        // -> 0..1 steepness
World.pathFactor(x, z)   // -> 0..1 dirt-lane blend
World.forestDensity(x,z) // -> 0..1
World.cellFeature(cx,cz) // -> { kind:'hamlet'|'pond'|'grove'|'meadow',
                         //      x, z, r, home?, base? }
World.fogFor TOD(timeOfDay) -> { color:THREE.Color, near, far }  // named export below
```
Day/night: `getSkyState(timeOfDay)` (0..1 day fraction) → `{ sunDir,
skyTint, fogColor, fogNear, fogFar, ambient, sunColor, starAlpha, moonDir }`
exported from `systems/sky.js`; world re-exports nothing of it.

## core/bus.js — tiny event emitter

```js
const bus = createBus();
bus.on('apple:collected', fn)     // returns unsubscribe
bus.emit('apple:collected', payload)
```
Events used (emit exactly these names): `run:start`, `run:finish`,
`apple:collected`, `player:damaged`, `player:died`, `player:healed`,
`wolf:attack`, `mount`, `dismount`, `feed:animal`, `interact`,
`daynight:phase`, `toast`.

## core/assets.js — GLB + texture registry

```js
createAssets(renderer) -> {
  glb: { aryan, ruksana, cow, goat, sheep, wolf, chinar,
         horse /* the 95k mesh wrapped like a GLB scene */ },
  tex: { grass, dirt, bark, plaster, roof, leaves, leaves2,
         conifer, hay, apple, wood, stone, fabric,
         grassN, dirtN /* normal maps */ },
  panoImg,   // decoded hills.jpg Image
  coatImg,   // decoded bay.jpg Image
  ready: Promise,   // resolves when everything is decoded
}
```
GLB entries: `{ scene, animations: [], bounds: { height, radius } }` where
`scene` is a fresh THREE.Group **clone** per call of `Assets.spawn(name)`
— see below. Use `Assets.spawn('wolf')` to get an independent instance
(cheap: geometry/material shared, Object3D tree cloned).
`Assets.info(name)` -> `{ height, radius }` (metres, measured at load).
Normalization: every GLB scene is pre-scaled so `height` is TRUE world
metres (cow ≈ 1.4, wolf ≈ 0.85, goat ≈ 0.9, sheep ≈ 0.95, chinar ≈ 9.0,
aryan/ruksana ≈ 1.75). Asset module owns ALL of this — never scale again.

## systems/sky.js — pano sky + full day/night cycle

```js
createSky(panoTexture) -> {
  mesh,               // giant sky sphere; game adds to scene, moves to camera
  update(timeOfDay),  // 0..1; drives sun position, sky tint, fog uniforms
  state,              // { sunDir, skyTint, fogColor, fogNear, fogFar,
                      //   ambient, sunColor, starAlpha, moonDir, phase }
}
```
`phase`: 'dawn' | 'day' | 'dusk' | 'night'. Emits `daynight:phase` on the
bus when it changes. Terrain shader + all fog uniforms read `state` — the
game passes the same state object to every system's `update`.

## systems/daynight.js — game clock

```js
createClock(bus) -> {
  update(dt) -> timeOfDay /*0..1*/,
  timeOfDay,          // current
  clockText,          // "07:42" style for HUD
  phase,              // 'dawn'|'day'|'dusk'|'night'
  skip()              // advance to next phase boundary (debug + player nap)
}
```
Full cycle = 8 real minutes (day 4.5 min, night 3.5 min).

## systems/audio.js — WebAudio synth (extends v2, no samples)

Keep ALL v2 synths (hoof, wind, whinny, chime, fanfare, whoosh, bleat,
birdCall) plus add: `wolfGrowl(vol)`, `cowMoo(vol)`, `goatBleat(vol)`,
`sheepBaa(vol)` (can reuse v2 bleat with pitch variants), `crickets()`
(night ambience loop, start/stop on phase), `owl()`, `eatSound()`,
`drinkSound()`, `hurt()`, `heartbeat()` (low health), `saddleUp()`,
`campfireCrackle(vol)` optional. All distance-attenuated by caller: pass
`vol = 0..1`. Same singleton shape as v2: `ensure(), resume(), setMuted()`.

## systems/vfx.js — particle pools (extends v2)

Keep v2: `puffDust`, `burst` (apple sparkle), `update(dt)`. Add:
`bloodPuff` no — keep it friendly: `hitSpark(x,y,z)`, `healGlow(x,y,z)`,
`sleepZ(x,y,z)` optional, `fireflies(x, z, radius, t)` handled by
sky/creatures instead. Blob shadows: game owns the player/horse blob;
each animal instance gets a cheap disc mesh from `vfx.blobDisc()` factory.

## systems/input.js — unified controls

```js
createInput() -> {
  state: { move: {x,z},  // -1..1 each (wasd/arrows + stick)
           look: {x,y},  // mouse drag delta accumulation, reset each frame
           run: bool, gallop: bool, jump: bool(edge), action: bool(edge),
           mount: bool(edge), torch: bool(edge), map: bool(edge) },
  consume(),            // call at end of frame: clears look + edges
  isTouch,              // bool
}
```
Keys: WASD/arrows move, Shift run, Space jump, E action/mount, F torch,
Tab map. Right-drag / one-finger drag = look. Stick + buttons on touch.
Emit nothing on the bus — game reads state directly.

## systems/camera.js — controller rig

```js
createCameraRig(camera, input) -> {
  update(dt, target /* { pos:Vector3, heading, speed, mounted } */),
  mode(),          // 'follow' | 'orbit' | 'first'
  cycle(),         // C key
  shake(strength), // hit feedback
}
```
Third-person follow with smart terrain clamp + collision-aware pull-in,
orbit (drag to rotate around player), first-person. Mouse wheel zoom.
Camera NEVER below `groundHeight+0.5` at its XZ.

## systems/survival.js — stats + needs

```js
createSurvival(bus) -> {
  state: { hp, maxHp:100, hunger, maxHunger:100, thirst, maxThirst:100,
           energy, maxEnergy:100, bodyHeat? no — keep 4 stats },
  update(dt, ctx /* { speed, mounted, timeOfDay, phase } */),
  damage(n), heal(n), eat(n /*hunger*/), drink(n), rest(n),
  dead,   // bool
}
```
Drain: hunger ~100 per 10 min, thirst ~100 per 7 min, energy drains with
gallop/jump, regenerates when idle. At 0: hp drains. Wolf attack →
`damage(8..15)`. Eating apples: hunger +18. Drinking at ponds: thirst +40.
`bus.emit('player:died')` once; game shows death screen + respawn.

## systems/interact.js — proximity interactions

```js
createInteract(bus, assets, world) -> {
  update(dt, playerPos, mounted, animalsNearby /* from registry */),
  prompt,   // current prompt string or '' (game renders)
  action(), // perform the current prompt (E key)
}
```
Prompts: `Mount` (near horse), `Dismount`, `Pet` (near friendly animal),
`Gather` (near chinar/apple tree → apples), `Drink` (near pond edge),
`Eat apple [n]` (has apples + hunger low), `Nap` (night + near hamlet).
Cool, discoverable, minimal UI: one line above the action key hint.

## entities/registry.js — streaming entity manager

```js
createRegistry(assets, bus, world /* namespace import */) -> {
  update(dt, t, playerPos, playerSpeed, timeOfDay, phase),
  group,                    // add to scene
  animals: [],              // live agents (read-only for others)
  nearestFriendly(pos, r),  // nearest petable animal
  spawnAt(kind, x, z),      // debug/quests
}
```
Each animal agent: `{ id, kind, obj3d, pos, heading, speed, state
('graze'|'wander'|'flee'|'chase'|'sleep'|'drink'), hp, fleeFrom,
homeCell, timer }`. Behaviours per kind:
- **cow/sheep/goat**: graze → wander → flee (wolf OR galloping horse < 12m),
  drink at ponds at dawn/dusk, sleep at night (lay down: rotate X 90°).
- **wolf**: territory 400m around den cell, wander; if player within 60m
  AND (night OR player hp < 40): chase; lunge-attack at 1.6m with 1.2s cd
  (`bus.emit('wolf:attack')` + vfx + damage via survival); flees if player
  holds torch. 2-4 wolves per den cell, max 2 dens active.
- Instances: GLB `Assets.spawn(kind)` clones; cap ~24 animals total.
- Procedural animation (static sculpts): bob/sway while moving, leg-less
  glide is NOT ok — use whole-body trot bob + heading lean; sheep/cow also
  get subtle head-node nod if the model has named child nodes (check
  `obj3d.children` names at runtime; skip if absent).
- Night: all animals fade sleep state (opacity? no — just stop + lay flat).

## entities/player.js — player + horse + mount system

```js
createPlayer(assets, bus, input, survival, cameraRig, audio, world) -> {
  update(dt, t, timeOfDay, phase),
  group,          // add to scene (contains player + horse roots)
  state: { x, z, heading, speed, mounted, onGround },
  pos: Vector3 (cached),
  gallopEnergy(), // true if energy allows gallop
  hurt(n), respawn(),
  appleCount,     // inventory (also feeds survival eat)
}
```
- **On foot**: move with input move vector relative to camera yaw, walk
  1.9 m/s, run 4.2 m/s (energy), jump small hop. Player model = aryan
  (or ruksana via character select at title: pass choice to factory).
- **Horse**: the real equus mesh + wasm pipeline lighting (keep v2 exact
  wiring: `pipeline.update(1,1,camera,0)` → `pipeline.lights()` →
  InterleavedBuffer 'illumination'). Follows player when whistled (E near
  horse = mount; long-range whistle on `H` → horse pathfinds to player,
  simple straight-line with terrain slope). Gaits as v2.
- **Mounted**: speed walk 1.7 / trot 3.8 / canter 6.4, jump, horse head
  bob, rider seat = attach player model to saddle bone position (v2
  saddle offset), hide player's ground blob shadow, show horse blob.
- Damage flash: red vignette via HUD (`bus.emit('player:damaged')`).

## systems/hud.js — HUD + menus

```js
createHUD(bus, survival, clock, interact, player, assets) -> {
  root,                 // DOM root (append to body)
  update(dt),           // bars, clock, prompt, minimap draw
  toast(msg),
  showDeath(), hideDeath(),
  showTitle(character /* 'aryan'|'ruksana' */, onStart),
}
```
- Stats: HP / hunger / thirst / energy bars (left), clock + day counter
  (top right), apples count, minimap (bottom right, 140px canvas, v2
  style but follows player; icons: pond square, hamlet blob, grove dark
  circle, wolf den red dot if known, apple dots, horse icon).
- Prompt line above hotkeys: from `interact.prompt`.
- Damage vignette: red radial overlay pulses on `player:damaged`,
  heartbeat audio at hp<30.
- Title screen: game name "Valleybound", character select (aryan /
  ruksana portrait buttons using their GLB renders — render both to small
  offscreen canvases at load), "Begin" button, controls help.
- Death screen: "You survived N days" + respawn button.
- Keep ALL v2 polish: gait bar, toast, veil loading with progress bar.

## props/props.js — chinar trees + world dressing (extends v2 props)

Keep v2 streaming hamlets + ponds + oak/pine/birch. Add:
- **Chinar groves**: `Assets.spawn('chinar')` instances (giant 9m trees)
  placed in grove cells + scattered singles in forest cells (1 in 6).
  Static instances: one shared scene clone per placement, added to a
  per-cell Group in the registry pattern. LOD optional.
- **Apple trees**: oak variants in groves drop apples near trunk at dawn
  (game collects via interact `Gather`).
- **Campfires** in hamlet cells (1-2): point-light + fireflies at night,
  crackle audio, `Nap` interact point.
- Torch: player-held point light (F), wolves fear it.

## game.js + main.js + index.html (written by lead)

Bootstrap: veil → assets.ready → title (character select) → run. Fixed
update order: input → clock → sky.update → player.update → registry.update
→ interact.update → survival.update → camera.update → vfx.update →
audio listeners → hud.update → render. Bus wired: apple:collected →
audio.chime + hud toast + inventory; wolf:attack → survival.damage +
camera.shake; player:died → death screen; daynight:phase → crickets on/
off. Debug hooks on window.__game for verification (place, state dump,
give apple, force phase, spawnAt).

## Build (build/build_game.py — lead owns)

Bundles: three.module.js (classic-ized), vendor files (classic-ized),
engine/*, core/*, systems/*, entities/*, props/*, game.js, main.js + EMBED
(26 keys incl. 7 GLBs). Single <script>, no imports. GLBs are ~15MB
base64 → total HTML ~40MB. Acceptable: it's the whole world offline.
