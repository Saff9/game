#!/usr/bin/env python3
"""Bundle the Equus ride game into one self-contained HTML file.

Repo layout (this script lives in build/):
  src/   engine + game modules (ES modules) and index.html shell
  art/   horse mesh (equus.bin), wasm renderer, coat/pano JPEGs, world textures
  build/ this script

Output: dist/equus-ride.html - one file, no server, no network.

Everything is inlined: three.js, the reconstructed Equus engine, all game
modules, the 95k-vertex horse mesh, the wasm pose pipeline, the sky pano,
13 AI-generated photoreal textures and the woff2 fonts.
"""
import base64
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'
ART = ROOT / 'art'
OUT = ROOT / 'dist' / 'equus-ride.html'


def read(p):
    return p.read_text()


def asset_b64(p):
    return base64.b64encode(p.read_bytes()).decode()


# ------------------------------------------------------------------ three.js
three = read(SRC / 'three.module.js')
marker = '\nexport {'
cut = three.rfind(marker)
assert cut != -1
three = three[:cut] + '\nconst THREE = {' + three[cut + len(marker):]
assert not re.search(r'^\s*export\b', three, re.M)

# ------------------------------------------------------- ES module -> classic
IMPORT_RE = re.compile(r"import\s+(?:\*\s+as\s+(\w+)|\{([^}]*)\})\s+from\s+'([^']+)';\n")


def convert_src(src, rel):
    params, args, names = [], [], []
    for m in IMPORT_RE.finditer(src):
        if m.group(1):
            params.append(m.group(1))
            args.append(m.group(1))
        else:
            for part in m.group(2).split(','):
                part = part.strip()
                if not part:
                    continue
                if ' as ' in part:
                    orig, alias = [p.strip() for p in part.split(' as ')]
                else:
                    orig = alias = part
                params.append(alias)
                args.append('THREE.' + orig if m.group(3).endswith('three.module.js') else orig)
    for m in re.finditer(r'^export\s+(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+))', src, re.M):
        names.append(m.group(1) or m.group(2))
    for m in re.finditer(r'^export\s*\{([^}]*)\};\n', src, re.M):
        names += [p.strip().split(' as ')[-1].strip() for p in m.group(1).split(',') if p.strip()]
    src = IMPORT_RE.sub('', src)
    src = re.sub(r'^export\s*\{[^}]*\};\n', '', src, flags=re.M)
    src = re.sub(r'^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)', '', src, flags=re.M)
    assert not re.search(r'^\s*(import|export)\b', src, re.M), rel + ': leftover import/export'
    if names:
        decl = names[0] if len(names) == 1 else '{ ' + ', '.join(names) + ' }'
        head = 'const ' + decl + ' = '
        ret = 'return ' + decl + ';'
    else:
        head = ret = ''
    return '%s(function (%s) {\n%s\n%s\n})(%s);' % (head, ', '.join(params), src, ret, ', '.join(args))


# ------------------------------------------------------------------- assets
embed_keys = [
    ('equus', ART / 'equus.bin'),
    ('wasm', ART / 'render.wasm'),
    ('hills', ART / 'hills.jpg'),
    ('bay', ART / 'bay.jpg'),
    ('earth', ART / 'grass.jpg'),   # ground albedo for the wasm pipeline
] + [(n, ART / f'{n}.jpg') for n in
     ['grass', 'dirt', 'bark', 'plaster', 'roof', 'leaves', 'leaves2',
      'conifer', 'hay', 'apple', 'wood', 'stone', 'fabric']]
embed = 'const EMBED = {\n'
for key, p in embed_keys:
    embed += '  %s: "%s",\n' % (key, asset_b64(p))
embed += '};'

# --------------------------------------------------------------------- HTML
html = read(SRC / 'index.html')

font_css = ''
for fam, weight, fname in [
    ('Cormorant Garamond', 600, 'cormorant-garamond-latin-600-normal.woff2'),
    ('DM Sans', 500, 'dm-sans-latin-500-normal.woff2'),
    ('DM Sans', 600, 'dm-sans-latin-600-normal.woff2'),
]:
    fpath = ROOT / 'src' / 'fonts' / fname
    if not fpath.exists():
        continue
    uri = 'data:font/woff2;base64,' + asset_b64(fpath)
    font_css += ("@font-face{font-family:'%s';font-style:normal;font-weight:%d;"
                 "src:url(%s) format('woff2');}\n") % (fam, weight, uri)
html = html.replace('<style>', '<style>\n' + font_css)

order = [
    'world.js', 'textures.js', 'props.js', 'grass.js', 'rider.js',
    'audio.js', 'vfx.js', 'creatures.js', 'game.js', 'main.js',
]
js_parts = [
    "'use strict';",
    '/* three.js r16x (MIT) + reconstructed Equus engine + game modules, all\n'
    '   converted from ES modules into one classic script. */',
    three,
    convert_src(read(SRC / 'horse-rig.js'), 'horse-rig.js'),
    convert_src(read(SRC / 'horse-motion.js'), 'horse-motion.js'),
    convert_src(read(SRC / 'model.js'), 'model.js'),
    convert_src(read(SRC / 'material.js'), 'material.js'),
    '/* Embedded binary assets. */',
    embed,
]
for name in order:
    js_parts.append(convert_src(read(SRC / name), name))
js = '\n\n'.join(js_parts)
assert '</script' not in js.lower()

old_tag = '<script src="game-bundle.js"></script>'
assert old_tag in html
html = html.replace(old_tag, '<script>\n' + js + '\n</script>')

banner = ('<!-- Equus . Ride - a single-file 3D riding game built on the reconstructed\n'
          '     bun.dev Equus engine (real 95k-vertex horse). Infinite procedural world,\n'
          '     AI-generated photoreal textures, synthesized audio. three.js is MIT. -->\n')
html = html.replace('<html lang="en">', '<html lang="en">\n' + banner, 1)

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(html)
print('wrote', OUT)
print('total: %.2f MB' % (OUT.stat().st_size / 1e6))
