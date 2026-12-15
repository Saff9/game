import * as THREE from './three.module.js';
import {
  groundHeight, pathFactor, forestDensity, cellFeature, MACRO, CHUNK,
  CHUNK_GRID, SUN, FOG_COLOR, FOG_NEAR, FOG_FAR,
} from './world.js';

// ---------------------------------------------------------------------------
// Streaming props: trees, hamlets and ponds.
//
// Everything is placed deterministically per 32 m prop-cell (hash seeded by
// cell coords), and rendered with InstancedMesh pools that are re-filled
// when the horse crosses prop-cell boundaries. Instance buffers are rebuilt
// from scratch on stream - cheap (a few hundred matrix writes) and avoids
// per-instance free-lists.
// ---------------------------------------------------------------------------

const rng = (seed) => {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
};

// Fog support for built-in materials: patch onBeforeCompile once per material.
function fogify(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.fogColor = { value: FOG_COLOR };
    shader.uniforms.fogNear = { value: FOG_NEAR };
    shader.uniforms.fogFar = { value: FOG_FAR };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 fogColor;\nuniform float fogNear;\nuniform float fogFar;\nvarying vec3 vFogWorld;')
      .replace('#include <fog_fragment>', '')
      .replace('void main() {', 'void main() {\n gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, smoothstep(fogNear, fogFar, length(vFogWorld - cameraPosition)));');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFogWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vFogWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  };
  return mat;
}

// ---------------------------------------------------------------------------
// Trees: three archetypes, all instanced.
//  - Oak: tapered trunk + 4 branch cylinders + crossed leaf cards + ball
//  - Pine: narrow trunk + 3 stacked cones (conifer texture)
//  - Birch: pale slim trunk + small willow-like cards (leaves2)
// ---------------------------------------------------------------------------
const PROP_CELL = 32;

export function createTrees(T) {
  const trunkMat = fogify(new THREE.MeshLambertMaterial({ map: T.bark }));
  const oakLeafMat = fogify(new THREE.MeshLambertMaterial({
    map: T.leaves, transparent: true, alphaTest: 0.42, side: THREE.DoubleSide,
  }));
  const birchLeafMat = fogify(new THREE.MeshLambertMaterial({
    map: T.leaves2, transparent: true, alphaTest: 0.42, side: THREE.DoubleSide,
  }));
  const pineMat = fogify(new THREE.MeshLambertMaterial({ map: T.conifer }));

  // oak trunk + branches merged
  const oakTrunkGeo = (() => {
    const parts = [];
    const trunk = new THREE.CylinderGeometry(0.22, 0.42, 3.6, 7, 1);
    trunk.translate(0, 1.8, 0);
    parts.push(trunk);
    const r = rng(77);
    for (let b = 0; b < 4; b++) {
      const len = 1.6 + r() * 1.2;
      const br = new THREE.CylinderGeometry(0.05, 0.13, len, 5, 1);
      br.translate(0, len / 2, 0);
      const tiltZ = 0.6 + r() * 0.5;
      const yaw = (b / 4) * Math.PI * 2 + r();
      const m = new THREE.Matrix4().makeRotationY(yaw);
      m.multiply(new THREE.Matrix4().makeRotationZ(tiltZ));
      m.setPosition(Math.sin(yaw) * 0.55, 2.9 + r() * 0.7, Math.cos(yaw) * 0.55);
      br.applyMatrix4(m);
      parts.push(br);
    }
    return mergeGeos(parts);
  })();

  const oakBallGeo = (() => {
    const g = new THREE.IcosahedronGeometry(2.2, 1);
    g.scale(1.15, 0.85, 1.15);
    g.translate(0, 5.1, 0);
    return g;
  })();
  const oakCardGeo = (() => {
    const g = new THREE.PlaneGeometry(5.6, 4.2);
    g.translate(0, 5.2, 0);
    return g;
  })();
  const pineTrunkGeo = (() => {
    const g = new THREE.CylinderGeometry(0.12, 0.28, 3.2, 6, 1);
    g.translate(0, 1.6, 0);
    return g;
  })();
  const pineConeGeo = (() => {
    const parts = [];
    for (let i = 0; i < 3; i++) {
      const rad = 2.3 - i * 0.65;
      const cone = new THREE.ConeGeometry(rad, 2.6, 8, 1, true);
      cone.translate(0, 3.1 + i * 1.55, 0);
      parts.push(cone);
    }
    return mergeGeos(parts);
  })();
  const birchTrunkGeo = (() => {
    const g = new THREE.CylinderGeometry(0.09, 0.17, 4.6, 6, 1);
    g.translate(0, 2.3, 0);
    return g;
  })();
  const birchCardGeo = (() => {
    const g = new THREE.PlaneGeometry(3.4, 3.0);
    g.translate(0, 4.4, 0);
    return g;
  })();

  const CAP = 1400;
  const pools = {
    oakTrunk: new THREE.InstancedMesh(oakTrunkGeo, trunkMat, CAP),
    oakBall: new THREE.InstancedMesh(oakBallGeo, oakLeafMat, CAP),
    oakCard: new THREE.InstancedMesh(oakCardGeo, oakLeafMat, CAP),
    pineTrunk: new THREE.InstancedMesh(pineTrunkGeo, trunkMat, CAP),
    pineCone: new THREE.InstancedMesh(pineConeGeo, pineMat, CAP),
    birchTrunk: new THREE.InstancedMesh(birchTrunkGeo, trunkMat, CAP),
    birchCard: new THREE.InstancedMesh(birchCardGeo, birchLeafMat, CAP),
  };
  const group = new THREE.Group();
  for (const m of Object.values(pools)) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    group.add(m);
  }

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(),
    P = new THREE.Vector3(), S = new THREE.Vector3();

  function place(pool, x, y, z, ry, s, tilt) {
    const list = pools[pool];
    if (list.count >= CAP) return;
    E.set(tilt || 0, ry, tilt ? tilt * 0.6 : 0);
    Q.setFromEuler(E);
    M.compose(P.set(x, y, z), Q, S.set(s, s * (0.9 + ((Math.abs(x * 13 + z * 7) | 0) % 10) / 25), s));
    list.setMatrixAt(list.count++, M);
  }

  // Deterministic placement per prop-cell.
  function addCell(cx, cz) {
    const r = rng(((cx * 73856093) ^ (cz * 19349663) ^ 0x9e37) >>> 0);
    const wx = cx * PROP_CELL + PROP_CELL / 2;
    const wz = cz * PROP_CELL + PROP_CELL / 2;
    const density = forestDensity(wx, wz);
    if (density < 0.08) return;
    const n = Math.min(9, Math.floor(density * 6 + 2));
    for (let k = 0; k < n; k++) {
      const x = cx * PROP_CELL + r() * PROP_CELL;
      const z = cz * PROP_CELL + r() * PROP_CELL;
      if (pathFactor(x, z) > 0.2) continue;
      const dd = forestDensity(x, z);
      if (r() > dd) continue;
      const f2 = cellFeature(Math.floor(x / MACRO), Math.floor(z / MACRO));
      if (f2.kind === 'hamlet' && Math.hypot(x - f2.x, z - f2.z) < f2.r + 4) continue;
      if (f2.kind === 'pond' && Math.hypot(x - f2.x, z - f2.z) < f2.r + 3) continue;
      const y = groundHeight(x, z) - 0.08;
      const s = 0.85 + r() * 0.6;
      const kind = r();
      const tilt = (r() - 0.5) * 0.09;
      if (kind < 0.55) {          // oak
        place('oakTrunk', x, y, z, r() * 6.28, s, tilt);
        place('oakBall', x, y, z, r() * 6.28, s, 0);
        for (let c = 0; c < 2; c++) place('oakCard', x, y, z, r() * 6.28, s, 0);
      } else if (kind < 0.8) {    // pine
        place('pineTrunk', x, y, z, r() * 6.28, s, tilt);
        place('pineCone', x, y, z, r() * 6.28, s, 0);
      } else {                    // birch
        place('birchTrunk', x, y, z, r() * 6.28, s, tilt);
        for (let c = 0; c < 2; c++) place('birchCard', x, y, z, r() * 6.28, s, 0);
      }
    }
  }

  let lastCell = null;
  function update(x, z) {
    const pcx = Math.floor(x / PROP_CELL), pcz = Math.floor(z / PROP_CELL);
    if (lastCell && pcx === lastCell[0] && pcz === lastCell[1]) return;
    lastCell = [pcx, pcz];
    for (const k of Object.keys(pools)) pools[k].count = 0;
    const range = Math.ceil((CHUNK_GRID * CHUNK) / 2 / PROP_CELL) + 1;
    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        addCell(pcx + i, pcz + j);
      }
    }
    for (const m of Object.values(pools)) m.instanceMatrix.needsUpdate = true;
  }
  update(0, 30);
  return { group, update };
}

// Minimal geometry merge (positions, normals, uvs, index) without addons.
function mergeGeos(list) {
  let vTotal = 0, iTotal = 0;
  for (const g of list) {
    vTotal += g.attributes.position.count;
    iTotal += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vTotal * 3), nor = new Float32Array(vTotal * 3),
    uv = new Float32Array(vTotal * 2), idx = new Uint32Array(iTotal);
  let vo = 0, io = 0;
  for (const g of list) {
    const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
    pos.set(p.array, vo * 3);
    if (n) nor.set(n.array, vo * 3);
    if (u) uv.set(u.array, vo * 2);
    if (g.index) {
      const gi = g.index.array;
      for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
      io += gi.length;
    } else {
      for (let i = 0; i < p.count; i++) idx[io + i] = i + vo;
      io += p.count;
    }
    vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

// ---------------------------------------------------------------------------
// Hamlets: every hamlet cell gets 4-8 buildings (cottages + timber barns)
// around a ring lane plus a stone well at the centre. Built per-cell, cached,
// streamed by cell visibility.
// ---------------------------------------------------------------------------
export function createHamlets(T) {
  const plasterMat = fogify(new THREE.MeshLambertMaterial({ map: T.plaster }));
  const roofMat = fogify(new THREE.MeshLambertMaterial({ map: T.roof }));
  const woodMat = fogify(new THREE.MeshLambertMaterial({ map: T.wood }));
  const stoneMat = fogify(new THREE.MeshLambertMaterial({ map: T.stone }));
  const hayMat = fogify(new THREE.MeshLambertMaterial({ map: T.hay }));

  const built = new Map();        // "cx,cz" -> THREE.Group
  const group = new THREE.Group();
  const active = new Set();

  function buildingParts(r) {
    const w = 5 + r() * 3, d = 4.4 + r() * 2.4, h = 2.4 + r() * 0.6;
    const parts = [];
    const walls = new THREE.BoxGeometry(w, h, d);
    walls.translate(0, h / 2, 0);
    parts.push([walls, 'plaster']);
    const base = new THREE.BoxGeometry(w + 0.14, 0.5, d + 0.14);
    base.translate(0, 0.25, 0);
    parts.push([base, 'stone']);
    const pitch = Math.atan2(h * 0.65, d / 2 + 0.35);
    const slopeLen = Math.hypot(d / 2 + 0.35, h * 0.65);
    for (const s of [-1, 1]) {
      const slab = new THREE.BoxGeometry(w + 0.5, 0.14, slopeLen);
      slab.rotateX(s * pitch);
      slab.translate(0, h + h * 0.30, (s * (d / 2 + 0.35)) / 2 + s * 0.05);
      parts.push([slab, 'roof']);
    }
    const door = new THREE.BoxGeometry(0.9, 1.8, 0.1);
    door.translate(w * 0.18, 0.9, d / 2 + 0.05);
    parts.push([door, 'wood']);
    for (const wx of [-w * 0.26, w * 0.3]) {
      const win = new THREE.BoxGeometry(0.8, 0.8, 0.08);
      win.translate(wx, 1.45, d / 2 + 0.04);
      parts.push([win, 'wood']);
    }
    return { parts, w, d, h };
  }

  function buildHamlet(f, cx, cz) {
    const g = new THREE.Group();
    const r = rng(((cx * 83492791) ^ (cz * 2971215073) ^ 5) >>> 0);
    const n = 4 + Math.floor(r() * 5);
    const mats = { plaster: plasterMat, roof: roofMat, wood: woodMat, stone: stoneMat, hay: hayMat };
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.5;
      const rad = f.r * (0.45 + r() * 0.4);
      const bx = f.x + Math.cos(a) * rad;
      const bz = f.z + Math.sin(a) * rad;
      const by = groundHeight(bx, bz);
      const isBarn = r() < 0.25;
      const { parts, w, d, h } = buildingParts(r);
      const b = new THREE.Group();
      for (let pi = 0; pi < parts.length; pi++) {
        let [geo, mk] = parts[pi];
        if (isBarn) {
          geo.scale(1.35, 1.25, 1.3);
          if (mk === 'plaster') mk = 'wood';
        }
        b.add(new THREE.Mesh(geo, mats[mk]));
      }
      b.position.set(bx, by - 0.06, bz);
      b.rotation.y = -a + Math.PI / 2 + (r() - 0.5) * 0.4;
      g.add(b);
      if (isBarn && r() < 0.8) {
        const stack = new THREE.Mesh(new THREE.ConeGeometry(1.5, 2.2, 9), hayMat);
        stack.position.set(bx + Math.cos(a + 1.6) * 4, by + 1.1, bz + Math.sin(a + 1.6) * 4);
        g.add(stack);
      }
    }
    // stone well at the centre
    const wy = groundHeight(f.x, f.z);
    const wellR = 0.9;
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(wellR + 0.22, wellR + 0.28, 0.7, 12, 1, true), stoneMat);
    ring.position.set(f.x, wy + 0.35, f.z);
    g.add(ring);
    for (const s of [0, Math.PI / 2]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.7, 0.12), woodMat);
      post.position.set(f.x + Math.cos(s) * wellR, wy + 0.85, f.z + Math.sin(s) * wellR);
      g.add(post);
    }
    const wellRoof = new THREE.Mesh(new THREE.ConeGeometry(1.5, 0.8, 4), roofMat);
    wellRoof.rotation.y = Math.PI / 4;
    wellRoof.position.set(f.x, wy + 2.1, f.z);
    g.add(wellRoof);
    return g;
  }

  function update(x, z) {
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    const want = new Set();
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) want.add((ccx + i) + ',' + (ccz + j));
    }
    for (const key of [...active]) {
      if (!want.has(key)) {
        group.remove(built.get(key));
        active.delete(key);
      }
    }
    for (const key of want) {
      if (active.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      const f = cellFeature(cx, cz);
      if (f.kind !== 'hamlet') continue;
      let g = built.get(key);
      if (!g) {
        g = buildHamlet(f, cx, cz);
        built.set(key, g);
      }
      group.add(g);
      active.add(key);
    }
  }
  update(0, 30);
  return { group, update };
}

// ---------------------------------------------------------------------------
// Ponds: streaming water discs at pond-cell features.
// ---------------------------------------------------------------------------
export function createPonds() {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      sunDir: { value: SUN },
      uColor: { value: new THREE.Color(0.20, 0.31, 0.28) },
      uSky: { value: new THREE.Color(0.62, 0.75, 0.85) },
    },
    vertexShader: /* glsl */`
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vPos;
      uniform float uTime;
      uniform vec3 sunDir, uColor, uSky;
      void main() {
        vec2 p = vPos.xz * 2.2;
        float w = sin(p.x * 3.1 + uTime * 1.3) * sin(p.y * 2.7 - uTime * 1.1) * 0.5
                + sin(p.x * 7.3 - uTime * 2.1) * sin(p.y * 6.1 + uTime * 1.7) * 0.25;
        vec3 n = normalize(vec3(w * 0.22, 1.0, w * 0.19));
        vec3 view = normalize(vec3(0.3, 0.9, 1.0));
        float fres = pow(1.0 - max(dot(n, view), 0.0), 2.2);
        float glint = pow(max(dot(reflect(-sunDir, n), view), 0.0), 90.0);
        vec3 col = mix(uColor, uSky, fres * 0.7) + glint * vec3(1.0, 0.95, 0.8) * 0.9;
        col = col / (col + 0.5);
        gl_FragColor = vec4(pow(col, vec3(1.0 / 2.2)), 0.93);
      }`,
  });
  const geo = new THREE.CircleGeometry(1, 40);
  geo.rotateX(-Math.PI / 2);
  const pools = new Map();       // "cx,cz" -> mesh
  const group = new THREE.Group();
  const active = new Set();

  function update(x, z, t) {
    mat.uniforms.uTime.value = t;
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    const want = new Set();
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) want.add((ccx + i) + ',' + (ccz + j));
    }
    for (const key of [...active]) {
      if (!want.has(key)) {
        const m = pools.get(key);
        if (m) { group.remove(m); pools.delete(key); }
        active.delete(key);
      }
    }
    for (const key of want) {
      if (active.has(key)) continue;
      const [cx, cz] = key.split(',').map(Number);
      const f = cellFeature(cx, cz);
      if (f.kind !== 'pond') continue;
      let m = pools.get(key);
      if (!m) {
        m = new THREE.Mesh(geo, mat);
        m.scale.setScalar(f.r);
        m.position.set(f.x, groundHeight(f.x, f.z) + 0.55, f.z);
        pools.set(key, m);
      }
      group.add(m);
      active.add(key);
    }
  }
  update(0, 30, 0);
  return { group, update };
}
