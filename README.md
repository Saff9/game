# Equus · Ride

A full 3D horse-riding game in a single HTML file, built on the
reconstructed bun.dev **Equus** engine — the real 95,415-vertex horse with
its anatomical skeleton, IK gaits and photographic coat, ridden through an
**infinite** procedural valley.

**Play:** open `dist/equus-ride.html` (or build it, below). No server, no
network, no install. Works on desktop and mobile (touch controls).

## Features

- **The exact premium horse** — the wasm pose pipeline computes per-vertex
  illumination (ambient / sun glint / sky bounce / ground bounce) every
  frame for the actual camera, exactly like the original viewer. The coat
  shader supports **Bay / Black / Chestnut / Grey** (press `1`–`4` or use
  the picker on the title screen).
- **Infinite world** — terrain is an analytic function of (x, z); every
  256 m macro-cell deterministically hosts a hamlet, pond, grove or open
  meadow. Ground chunks, trees, hamlets, ponds, grass and creatures all
  stream around the rider. Ride forever in any direction.
- **Distributed villages** — every hamlet cell gets 4–8 buildings (plaster
  cottages, timber barns, haystacks) around a ring lane with a stone well;
  the home village sits at the spawn meadow.
- **Trees** — three archetypes (branching oaks with leaf-card canopies,
  pines with stacked cones, birches), placed by forest-density noise, all
  instanced.
- **Creatures** — bird flocks circling groves and ponds (90 birds),
  butterflies fluttering near the rider, sheep flocks that graze, drift
  home and flee when you gallop at them.
- **Rider** — procedural equestrian (helmet, vest, shirt, breeches, boots)
  who posts at the trot, leans into acceleration and turns with the reins.
- **Audio** — 100% synthesized WebAudio: hoofbeats synced to the actual
  footfall contacts of each of the four legs (soft on grass, sharp on
  dirt), speed-coupled wind, birds, sheep bleats, FM whinny (`H`),
  pentatonic apple chimes and a win fanfare.
- **Game** — collect 20 apples (a beacon marks the nearest one; collected
  apples respawn far away, so the run works anywhere in the infinite
  world), timer + local best time, minimap, gait bar, jump with dust VFX,
  three camera modes, blob shadow, distance fog matched to the sky pano.

## Controls

| Key | Action |
| --- | --- |
| `W` / `S` | speed up (walk → trot → canter) / slow |
| `A` / `D` | steer |
| `Space` | jump |
| `H` | whinny |
| `C` | camera mode (follow / side / cinematic) |
| `M` | mute |
| `1`–`4` | coat: Bay / Black / Chestnut / Grey |
| `R` | reset run |

Touch devices get a virtual stick + JUMP / 🐎 buttons automatically.

## Build

Requires Python 3.8+ (stdlib only):

```bash
python3 build/build_game.py
# -> dist/equus-ride.html
```

## Repo layout

```
src/                  engine + game (ES modules, see architecture below)
  three.module.js     three.js r16x (MIT)
  horse-rig.js        anatomical skeleton + skinning of the real mesh
  horse-motion.js     analytic gait animator (walk/trot/canter, IK legs)
  model.js            equus.bin decoder + wasm pose pipeline
  material.js         coat shader (Bay/Black/Chestnut/Grey)
  world.js            infinite terrain, macro-cell features, sky, fog
  textures.js         seamless-ify + normal-map helpers
  props.js            streaming trees / hamlets / ponds
  grass.js            instanced wind-blown grass ring
  creatures.js        birds, butterflies, sheep
  rider.js            procedural rider + seat animation
  audio.js            WebAudio synth (hoofs, wind, birds, bleats, whinny…)
  vfx.js              dust + sparkle particle pools
  game.js             game loop, controls, camera, apples, HUD, minimap
  main.js             bootstrap: decode, wasm pipeline, renderer
  index.html          UI shell (title, HUD, coat picker, touch controls)
art/                  equus.bin, render.wasm, bay/hills JPEGs, 13 world textures
build/build_game.py   single-file bundler
dist/                 built game (output)
evidence/             verification screenshots
```

## Architecture: how to add more stuff

Everything streams through one contract — the world is a pure function of
`(x, z)`:

1. **`world.js`** — `groundHeight(x, z)`, `pathFactor`, `forestDensity`,
   `cellFeature(cx, cz)`. Macro-cells (256 m) pick their feature kind by a
   deterministic hash, so the world is stable across rides and devices.
2. **Streaming pattern** — every prop system is a `createX(T)` factory that
   returns `{ group, update(x, z, t?) }`. The game calls `update` with the
   horse position each frame; the system decides which cells to build,
   show or hide (see `props.js` for the simplest complete example).
3. **To add a new prop** (windmill, bridge, castle…):
   - add a feature kind in `cellFeature` (or reuse `meadow` with a new
     density function),
   - write `createWindmill(T)` in a new `src/windmill.js` following the
     `update(x, z)` streaming pattern,
   - `import`/instantiate it in `game.js` next to `createHamlets`,
   - add the file to `order` in `build/build_game.py`.
4. **To add a creature** — follow `creatures.js`: one instanced pool per
   body part, per-instance state in a plain array, deterministic refresh
   when the macro-cell changes, and an audio hook if it should call.
5. **To add a coat** — extend the `coat` branch chain in `material.js`
   (`coat == 4`, …) and add a button in `index.html` + `COATS` in `game.js`.
6. **Textures** — drop new JPEGs into `art/`, add them to `embed_keys` in
   the build script and to `buildWorldAssets` in `world.js`.

The horse itself is untouched engine code — `model.js` + `material.js` +
`horse-rig.js` + `horse-motion.js` decode, skin, light and animate the real
mesh, and `render.wasm` (the original pose/lighting pipeline) runs per
frame. Nothing about the horse is procedural except the rider.

## Verification

Headless Chromium with the network fully blocked: 0 page errors, 0 network
requests, full 20-apple run completes (finish + best time + restart), coat
switching verified, creature pools verified live (90 birds, sheep flocks
with 4-leg walk cycles), streaming verified with a 1500 m teleport, touch
controls verified on a 390×844 viewport. See `evidence/`.

Note: the sandbox used for verification has no GPU (SwiftShader ~2 fps);
on any real device the game runs at full speed.

## Credits & licensing

- The horse mesh (`equus.bin`), coat texture, sky panorama and
  `render.wasm` are reconstructed from bun.dev's Equus for engineering
  study.
- World textures are AI-generated photoreal PBR albedos made for this
  project.
- three.js is MIT-licensed.
- Everything else (world, props, creatures, rider, audio, VFX, game) is
  original code written for this repo.
