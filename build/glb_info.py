#!/usr/bin/env python3
"""Inspect GLB files: meshes, animations, materials, textures."""
import struct, json, sys

def glb_info(path):
    with open(path, 'rb') as f:
        data = f.read()
    if data[:4] != b'glTF':
        print(f"{path.split('/')[-1]}: NOT a GLB (magic={data[:4]!r})")
        return
    ver, length = struct.unpack('<II', data[4:12])
    i = 12
    json_str = ''
    while i + 8 <= len(data):
        clen = struct.unpack('<I', data[i:i+4])[0]
        ctype = struct.unpack('<I', data[i+4:i+8])[0]
        if ctype == 0x4E4F534A:  # 'JSON' magic
            json_str = data[i+8:i+8+clen].decode('utf-8', 'ignore')
            break
        i += 8 + clen
    if not json_str:
        print(f"{path.split('/')[-1]}: no JSON chunk found")
        return
    j = json.loads(json_str)
    anims = [a.get('name', '?') for a in j.get('animations', [])]
    meshes = len(j.get('meshes', []))
    mats = [m.get('name', '?') for m in j.get('materials', [])]
    imgs = [im.get('mimeType', '?') for im in j.get('images', [])]
    skel = len(j.get('skins', []))
    print(f"{path.split('/')[-1]}: meshes={meshes} skins={skel} anims={anims}")
    print(f"   materials={mats[:6]} images={len(imgs)}")

if __name__ == '__main__':
    for p in sys.argv[1:]:
        try:
            glb_info(p)
        except Exception as e:
            print(f"{p}: ERROR {e}")
