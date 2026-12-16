#!/usr/bin/env python3
"""Bundle Valleybound v3 into one self-contained HTML file.

Inlines: three.js r170, the GLTFLoader (classic-ized), the reconstructed
Equus engine (model/horse-rig/horse-motion/material), all v3 modules
(core/world, core/*, systems/*, entities/*, props, grass, game, main),
the 95,415-vertex horse mesh + wasm renderer, the pano + 13 world
textures, the 7 optimized GLB characters (15 MB) and the woff2 fonts.
Output runs from a double-click with zero network.
"""
import base64
import re
from pathlib import Path

ROOT = Path('/home/z/my-project/re')
SITE = ROOT / 're_site'
G3 = ROOT / 'game3'
ART = ROOT / 'game_art'
GLBS = Path('/home/z/my-project/assets_opt')
OUT = Path('/home/z/my-project/download/valleybound.html')


def read(p):
    return p.read_text()


def asset_b64(p):
    return base64.b64encode(p.read_bytes()).decode()


# ------------------------------------------------------------------ three.js
three = read(SITE / 'vendor/three.module.js')
marker = '\nexport {'
cut = three.rfind(marker)
assert cut != -1
three = three[:cut] + '\nconst THREE = {' + three[cut + len(marker):]
assert not re.search(r'^\s*export\b', three, re.M)

# ---------------------------------------------------- vendor: GLTFLoader etc.
def classicize(src, rel):
    """Convert a vendored ES module into a classic script using the THREE
    global. Handles `import { a, b } from 'three'` and local imports."""
    # import { x } from 'three'  ->  nothing (use globals)
    def strip_three(m):
        return ''
    src = re.sub(r"import\s*\{[^}]*\}\s*from\s*'[^']*three[^']*';\n?", '', src)
    # local module imports (relative paths)
    def strip_local(m):
        return ''
    src = re.sub(r"import\s*(?:\*\s*as\s*\w+\s*)?(?:\{[^}]*\})?\s*from\s*'\./[^']*';\n?", '', src)
    # export { X };  ->  const X = X; (no-op for classic) — actually just drop
    src = re.sub(r'^export\s*\{[^}]*\};\n', '', src, flags=re.M)
    # export class X -> class X
    src = re.sub(r'^export\s+(?=class\b)', '', src, flags=re.M)
    # export function X -> function X
    src = re.sub(r'^export\s+(?=function\b)', '', src, flags=re.M)
    # export const X -> const X
    src = re.sub(r'^export\s+(?=const\b)', '', src, flags=re.M)
    assert not re.search(r'^\s*(import|export)\b', src, re.M), rel + ': leftover import/export'
    return src


gltf_loader = classicize(read(G3 / 'vendor/GLTFLoader.js'), 'GLTFLoader')
buf_utils = classicize(read(G3 / 'vendor/BufferGeometryUtils.js'), 'BufferGeometryUtils')

# The vendored files share private top-level identifiers with three.js
# itself (e.g. _identityMatrix). Wrap each in an IIFE that exports only
# the public names via a namespace object.
gltf_loader = ('const GLTFLoaderNS = (function () {\n' + gltf_loader
               + '\nreturn { GLTFLoader: (typeof GLTFLoader !== "undefined" ? GLTFLoader : null) };\n})();\n'
               + 'const GLTFLoader = GLTFLoaderNS.GLTFLoader;')
buf_utils = ('const BGUNS = (function () {\n' + buf_utils
             + '\nreturn { mergeGeometries: (typeof mergeGeometries !== "undefined" ? mergeGeometries : null) };\n})();')


# ------------------------------------------------------- module -> classic
# Each v3 module is wrapped in an IIFE; its PUBLIC names (manifest below)
# are assigned onto globalThis so later modules can use them. Private
# helpers (clamp, lerp, rng...) stay module-scoped — no collisions.
#
# `import {X} from '...three...'` becomes `const {X} = THREE` destructuring;
# other named imports are stripped (the names arrive via earlier globals).
PUBLICS = {
    'horse-rig.js': ['createHorseRig'],
    'horse-motion.js': ['HORSE_GAITS', 'sampleHorseFoot', 'createHorseAnimator'],
    'model.js': ['createModel', 'createPipeline'],
    'material.js': ['equineMaterial'],
    'world.js': ['World', 'groundHeight', 'groundNormal', 'pathFactor',
                 'cellFeature', 'forestDensity', 'MACRO', 'SUN_DIR',
                 'LAYOUT', 'fogFor', 'CHUNK', 'CHUNK_GRID'],
    'textures.js': ['loadJpeg', 'ensureSeamless', 'normalFromAlbedo', 'makeCanvasTexture'],
    'bus.js': ['createBus', 'BUS_EVENTS'],
    'assets.js': ['createAssets', 'toGLBBuffer'],
    'grass.js': ['createGrass'],
    'sky.js': ['createSky'],
    'daynight.js': ['createClock'],
    'audio.js': ['createAudio'],
    'vfx.js': ['createVFX'],
    'input.js': ['createInput'],
    'camera.js': ['createCameraRig'],
    'survival.js': ['createSurvival'],
    'interact.js': ['createInteract'],
    'hud.js': ['createHUD'],
    'registry.js': ['createRegistry'],
    'player.js': ['createPlayer'],
    'body.js': ['createRigidBody'],
    'character.js': ['createCharacterController'],
    'humanoid-rig.js': ['createHumanoidRig'],
    'sfx.js': ['createSfx'],
    'gather.js': ['createGather'],
    'glb-character.js': ['createGLBCharacter'],
    'wildlife.js': ['createWildlife'],
    'projectiles.js': ['createProjectiles'],
    'props.js': ['createProps'],
    'game.js': ['createGame'],
}


def convert_src(src, rel):
    # three.js named imports -> destructuring from the THREE global
    three_named = re.findall(
        r"import\s*\{([^}]*)\}\s*from\s*'[^']*three[^']*';", src)
    src = re.sub(r"^import\s+[^;]+;\n", '', src, flags=re.M)
    src = re.sub(r'^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)', '', src, flags=re.M)
    src = re.sub(r'^export\s*\{[^}]*\};\n', '', src, flags=re.M)
    assert not re.search(r'^\s*(import|export)\b', src, re.M), rel + ': leftover import/export'
    pre = ''
    for group in three_named:
        names = [p.strip() for p in group.split(',') if p.strip()]
        if names:
            pre += 'const { ' + ', '.join(names) + ' } = THREE;\n'
    if rel in PUBLICS:
        pub = PUBLICS[rel]
        tail = ('Object.assign(globalThis, { ' +
                ', '.join('%s: (typeof %s !== "undefined" ? %s : undefined)' % (n, n, n)
                          for n in pub) + ' });' % ())
        src = '(function () {\n' + pre + src + '\n' + tail + '\n})();'
    else:
        # main.js: plain top-level boot code, no wrapper
        src = pre + src
    return src


# ------------------------------------------------------------------- assets
embed_keys = [
    ('equus', SITE / 'art/equus.bin'),
    ('wasm', SITE / 'render.wasm'),
    ('hills', SITE / 'art/hills.jpg'),
    ('bay', SITE / 'art/bay.jpg'),
    ('earth', SITE / 'art/earth.jpg'),
] + [(n, ART / f'{n}.jpg') for n in
     ['grass', 'dirt', 'bark', 'plaster', 'roof', 'leaves', 'leaves2',
      'conifer', 'hay', 'apple', 'wood', 'stone', 'fabric']] + [
    ('aryan', GLBS / 'aryancharacter.glb'),
    ('ruksana', GLBS / 'ruksanacharacter.glb'),
    ('cow', GLBS / 'cow.glb'),
    ('goat', GLBS / 'goat.glb'),
    ('sheep', GLBS / 'sheep.glb'),
    ('wolf', GLBS / 'wolf.glb'),
    ('chinar', GLBS / 'chinar.glb'),
    ('hero', Path('/home/z/my-project/re/game3/assets/tmp/Soldier.glb')),
] + [(f'sfx_{n}', Path(f'/home/z/my-project/re/game3/assets/sfx/final/{n}.wav')) for n in [
    'step_grass_a', 'step_grass_b', 'gallop_dirt', 'walk_dirt', 'neigh',
    'snort', 'birds_loop', 'chop_wood', 'mine_stone', 'build_hit',
    'wolf_growl', 'wolf_howl', 'crickets_loop', 'owl', 'fire_loop',
    'drink', 'ui_unlock',
]]
embed = 'const EMBED = {\n'
for key, p in embed_keys:
    embed += '  %s: "%s",\n' % (key, asset_b64(p))
embed += '};'

# --------------------------------------------------------------------- HTML
html = read(G3 / 'index.html')

# fonts -> inline
font_css = ''
for fam, weight, fname in [
    ('Cormorant Garamond', 600, 'cormorant-garamond-latin-600-normal.woff2'),
    ('DM Sans', 500, 'dm-sans-latin-500-normal.woff2'),
    ('DM Sans', 600, 'dm-sans-latin-600-normal.woff2'),
]:
    uri = 'data:font/woff2;base64,' + asset_b64(SITE / 'fonts' / fname)
    font_css += ("@font-face{font-family:'%s';font-style:normal;font-weight:%d;"
                 "src:url(%s) format('woff2');}\n") % (fam, weight, uri)
html = html.replace('<style>', '<style>\n' + font_css)

# JS bundle — ORDER MATTERS:
# three (defines THREE global) -> vendor (GLTFLoader uses THREE) -> engine
# (horse) -> EMBED -> core (world first: grass/props use its functions) ->
# grass -> systems -> entities -> props -> game -> main.
js_parts = [
    "'use strict';",
    '/* Valleybound v4 — three.js r170 (MIT) + reconstructed Equus engine\n'
    '   + open-world survival modules + 7 GLB characters. One file, zero network. */',
    three,
    '/* ---- vendored GLTFLoader + BufferGeometryUtils (three r170 examples) ---- */',
    buf_utils,
    gltf_loader,
    convert_src(read(G3 / 'engine/horse-rig.js'), 'horse-rig.js'),
    convert_src(read(G3 / 'engine/horse-motion.js'), 'horse-motion.js'),
    convert_src(read(G3 / 'engine/model.js'), 'model.js'),
    convert_src(read(G3 / 'engine/material.js'), 'material.js'),
    '/* Embedded binary assets (horse mesh, wasm, textures, 7 GLBs). */',
    embed,
    '/* ---- core ---- */',
    convert_src(read(G3 / 'core/world.js'), 'world.js'),
    convert_src(read(G3 / 'core/textures.js'), 'textures.js'),
    convert_src(read(G3 / 'core/bus.js'), 'bus.js'),
    convert_src(read(G3 / 'core/assets.js'), 'assets.js'),
    convert_src(read(G3 / 'grass.js'), 'grass.js'),
    '/* ---- v4 physics ---- */',
    convert_src(read(G3 / 'physics/body.js'), 'body.js'),
    convert_src(read(G3 / 'physics/character.js'), 'character.js'),
    '/* ---- systems ---- */',
    convert_src(read(G3 / 'systems/sky.js'), 'sky.js'),
    convert_src(read(G3 / 'systems/daynight.js'), 'daynight.js'),
    convert_src(read(G3 / 'systems/audio.js'), 'audio.js'),
    convert_src(read(G3 / 'systems/sfx.js'), 'sfx.js'),
    convert_src(read(G3 / 'systems/gather.js'), 'gather.js'),
    convert_src(read(G3 / 'systems/vfx.js'), 'vfx.js'),
    convert_src(read(G3 / 'systems/input.js'), 'input.js'),
    convert_src(read(G3 / 'systems/camera.js'), 'camera.js'),
    convert_src(read(G3 / 'systems/survival.js'), 'survival.js'),
    convert_src(read(G3 / 'systems/interact.js'), 'interact.js'),
    convert_src(read(G3 / 'systems/hud.js'), 'hud.js'),
    convert_src(read(G3 / 'systems/projectiles.js'), 'projectiles.js'),
    '/* ---- entities + props ---- */',
    convert_src(read(G3 / 'entities/humanoid-rig.js'), 'humanoid-rig.js'),
    convert_src(read(G3 / 'entities/glb-character.js'), 'glb-character.js'),
    convert_src(read(G3 / 'entities/wildlife.js'), 'wildlife.js'),
    convert_src(read(G3 / 'entities/registry.js'), 'registry.js'),
    convert_src(read(G3 / 'entities/player.js'), 'player.js'),
    convert_src(read(G3 / 'props/props.js'), 'props.js'),
    '/* ---- game + bootstrap ---- */',
    convert_src(read(G3 / 'game.js'), 'game.js'),
    convert_src(read(G3 / 'main.js'), 'main.js'),
]
js = '\n\n'.join(js_parts)
assert '</script' not in js.lower()

old_tag = '<script src="game-bundle.js"></script>'
assert old_tag in html
html = html.replace(old_tag, '<script>\n' + js + '\n</script>')

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(html)
print('wrote %s (%.1f MB)' % (OUT, OUT.stat().st_size / 1e6))
