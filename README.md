# Valleybound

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
