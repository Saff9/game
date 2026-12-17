// ---------------------------------------------------------------------------
// props/props.js — streaming world dressing: trees, hamlets, ponds + v3
// additions (chinar groves, campfires, apple trees, dead den trees).
//
// Plain script style, no imports/exports: THREE, World and assets are
// globals / parameters (the build concatenates core/ before props/).
//
// API (CONTRACTS.md + task spec):
//   createProps(assets, bus, audio) -> {
//     group,                       // add to scene; everything is parented here
//     update(x, z, t, phase),      // stream cells + animate (no return value)
//     appleSpots() -> [{x,z}],     // ripe fallen apples near grove trunks
//     removeApple(x, z),           // game calls this after 'apple:collected'
//     campfires() -> [{x,z}],      // active campfire positions (nap/warmth)
//     setNight(dim)                // optional: dim materials at night
//   }
//
// Structure (v2 kept verbatim where it looked good):
//   - oak/pine/birch instanced trees, per-32m-cell deterministic LCG
//   - streaming hamlets (plaster cottages + stone well), cached per cell
//   - streaming ponds (ShaderMaterial water disc) + reed crosses
// v3 additions:
//   - chinar groves: pooled real GLB clones (max 12 live, grove cells only,
//     4 per grove in a ring) + cheap "great tree" crossed planes in dense
//     forest (1 per macro-cell, 1 in 2 cells, tall birch-style)
//   - apple trees: 30% of grove oaks hang apple cards; at each dawn
//     transition 1-3 ripe apples drop near the trunk (bob + glow ring)
//   - campfires: 1-2 per hamlet (stone ring, crossed logs, flickering
//     additive flames, rising smoke, phase-lerped PointLight, crackle
//     audio gated by distance)
//   - den cells: 3-5 tilted dead trees + rocks instead of living forest
// ---------------------------------------------------------------------------

function createProps(assets, bus, audio) {
  const T = (assets && assets.tex) || {};

  // ------------------------------------------------------------ rng helpers
  // Same LCG as v2 / registry — deterministic per cell.
  const rng = (seed) => {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296);
  };
  const cellSeed = (cx, cz) =>
    ((Math.imul(cx | 0, 73856093) ^ Math.imul(cz | 0, 19349663) ^ 0x9e37) >>> 0);

  const MACRO = World.MACRO || 256;
  const PROP_CELL = 32;
  const group = new THREE.Group();

  // ---------------------------------------------------------------- materials
  const hasTex = (k) => !!T[k];
  const lam = (opts) => new THREE.MeshLambertMaterial(opts);
  const trunkMat = lam({ map: T.bark || null });
  const oakLeafMat = lam({
    map: T.leaves || null, transparent: true, alphaTest: 0.42, side: THREE.DoubleSide,
  });
  const birchLeafMat = lam({
    map: T.leaves2 || null, transparent: true, alphaTest: 0.42, side: THREE.DoubleSide,
  });
  const pineMat = lam({ map: T.conifer || null });
  const appleMat = lam({
    map: T.apple || null, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide,
  });
  const plasterMat = lam({ map: T.plaster || null });
  const roofMat = lam({ map: T.roof || null });
  const woodMat = lam({ map: T.wood || null });
  const stoneMat = lam({ map: T.stone || null });
  const hayMat = lam({ map: T.hay || null });
  const deadMat = lam({ map: T.bark || null, color: 0x8a7d6a });

  // v4.2: the world textures decode async AFTER createProps returns, so
  // materials captured `map: null` and every tree/rock rendered flat white.
  // bindTextures() re-assigns the maps the moment assets.ready resolves.
  const MAT_TEX = [
    [trunkMat, 'bark'], [oakLeafMat, 'leaves'], [birchLeafMat, 'leaves2'],
    [pineMat, 'conifer'], [appleMat, 'apple'], [plasterMat, 'plaster'],
    [roofMat, 'roof'], [woodMat, 'wood'], [stoneMat, 'stone'],
    [hayMat, 'hay'], [deadMat, 'bark'],
  ];
  function bindTextures(TX) {
    for (const [m, k] of MAT_TEX) {
      if (TX[k] && m.map !== TX[k]) {
        m.map = TX[k];
        m.needsUpdate = true;   // adding a map later needs a shader recompile
      }
    }
  }
  bindTextures(T);

  // ---------------------------------------------------------------- geometries
  // oak trunk + branches merged (v2)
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
  // great tree (forest chinar impostor): birch-style crossed planes at 3x
  const greatTrunkGeo = (() => {
    const g = new THREE.CylinderGeometry(0.26, 0.5, 12.6, 7, 1);
    g.translate(0, 6.3, 0);
    return g;
  })();
  const greatCardGeo = (() => {
    const g = new THREE.PlaneGeometry(10.2, 9.0);
    g.translate(0, 12.4, 0);
    return g;
  })();
  // dead tree (den): trunk + 3 bare broken branches, no leaves
  const deadTrunkGeo = (() => {
    const parts = [];
    const trunk = new THREE.CylinderGeometry(0.07, 0.26, 4.4, 5, 1);
    trunk.translate(0, 2.2, 0);
    parts.push(trunk);
    const r = rng(918);
    for (let b = 0; b < 3; b++) {
      const len = 1.0 + r() * 1.1;
      const br = new THREE.CylinderGeometry(0.03, 0.09, len, 4, 1);
      br.translate(0, len / 2, 0);
      const tiltZ = 0.55 + r() * 0.75;
      const yaw = (b / 3) * Math.PI * 2 + r();
      const m = new THREE.Matrix4().makeRotationY(yaw);
      m.multiply(new THREE.Matrix4().makeRotationZ(tiltZ));
      m.setPosition(Math.sin(yaw) * 0.3, 2.6 + r() * 1.2, Math.cos(yaw) * 0.3);
      br.applyMatrix4(m);
      parts.push(br);
    }
    return mergeGeos(parts);
  })();
  // den rocks
  const rockGeo = (() => {
    const g = new THREE.IcosahedronGeometry(0.8, 0);
    g.scale(1.3, 0.72, 1.0);
    g.translate(0, 0.24, 0);
    return g;
  })();
  // apple cards hung in canopies (0.09 m quads... spec says ~0.09; use 0.14
  // for visibility at distance, still small) — one quad per apple.
  const appleCardGeo = (() => {
    const g = new THREE.PlaneGeometry(0.14, 0.14);
    return g;
  })();
  // fallen apple: small quad lying flat + glow ring (built per apple, cheap)
  const appleFlatGeo = (() => {
    const g = new THREE.PlaneGeometry(0.16, 0.16);
    g.rotateX(-Math.PI / 2);
    return g;
  })();

  // ---------------------------------------------------------------- pools
  const CAP = 1400;
  const pools = {
    oakTrunk: new THREE.InstancedMesh(oakTrunkGeo, trunkMat, CAP),
    oakBall: new THREE.InstancedMesh(oakBallGeo, oakLeafMat, CAP),
    oakCard: new THREE.InstancedMesh(oakCardGeo, oakLeafMat, CAP),
    pineTrunk: new THREE.InstancedMesh(pineTrunkGeo, trunkMat, CAP),
    pineCone: new THREE.InstancedMesh(pineConeGeo, pineMat, CAP),
    birchTrunk: new THREE.InstancedMesh(birchTrunkGeo, trunkMat, CAP),
    birchCard: new THREE.InstancedMesh(birchCardGeo, birchLeafMat, CAP),
    greatTrunk: new THREE.InstancedMesh(greatTrunkGeo, trunkMat, 60),
    greatCard: new THREE.InstancedMesh(greatCardGeo, birchLeafMat, 120),
    deadTrunk: new THREE.InstancedMesh(deadTrunkGeo, deadMat, 80),
    rock: new THREE.InstancedMesh(rockGeo, stoneMat, 120),
    appleCard: new THREE.InstancedMesh(appleCardGeo, appleMat, 240),
  };
  for (const m of Object.values(pools)) {
    if (m.instanceMatrix) m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false;
    m.count = 0;
    group.add(m);
  }

  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(),
    P = new THREE.Vector3(), S = new THREE.Vector3();

  // ======================================================= v7 GLB TREES
  // Real 3D Quaternius trees (flat-color stylized CC0), instanced with a
  // wind-sway vertex shader. Each GLB mesh is split by material group
  // (trunk vs leaves) into its own InstancedMesh; all parts of one tree
  // share the same instance transform index.
  const TREE_ASSETS = [
    ['birch1', 'treeBirch1'], ['birch2', 'treeBirch2'], ['birch3', 'treeBirch3'],
    ['pine1', 'treePine1'], ['pine2', 'treePine2'], ['pine3', 'treePine3'],
  ];
  let treePoolsV7 = null;  // built in initGLBTrees() when assets resolve
  let v7Ready = false;

  // v7 place: all parts of one tree share the transform (same idx)
  function placeV7(pool, x, y, z, ry, s, tilt) {
    const parts = treePoolsV7[pool];
    if (!parts) return -1;
    let idx = -1;
    for (const im of parts) {
      if (im.count >= im.instanceMatrix.count) continue;
      idx = im.count;
      E.set(tilt * 0.7, ry, tilt);
      Q.setFromEuler(E);
      P.set(x, y, z);
      S.setScalar(s);
      M.compose(P, Q, S);
      im.setMatrixAt(idx, M);
      im.count++;
      im.instanceMatrix.needsUpdate = true;
    }
    return idx;
  }

  function makeSwayMaterial(base, strength) {
    const mat = base.clone();
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = { value: 0 };
      mat.userData.shader = shader;
      // sway only above the trunk base: bend by height^2 so roots stay put
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>',
          '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>',
          '#include <begin_vertex>\n' +
          'float swayH = max(position.y, 0.0);\n' +
          'float sway = sin(uTime * 1.7 + position.x * 0.35 + position.z * 0.21) * ' +
          strength + ' * swayH * swayH * 0.01;\n' +
          'transformed.x += sway;\n' +
          'transformed.z += sway * 0.6;\n');
    };
    return mat;
  }

  // Split a multi-material geometry into per-material sub-geometries by
  // copying each group's index range into a fresh BufferGeometry (real
  // extraction, not a draw-range trick, so instancing works per part).
  function splitByGroups(geo, mats) {
    const out = [];
    if (!geo.groups || !geo.groups.length || mats.length < 2) {
      return [{ geo, mat: Array.isArray(mats) ? mats[0] : mats }];
    }
    const idx = geo.index ? geo.index.array : null;
    if (!idx) return [{ geo, mat: mats[0] }];
    for (let gi = 0; gi < mats.length; gi++) {
      const grp = geo.groups.find((g) => g.materialIndex === gi);
      if (!grp) continue;
      const sub = new THREE.BufferGeometry();
      for (const name of Object.keys(geo.attributes)) {
        const attr = geo.attributes[name];
        sub.setAttribute(name, new THREE.BufferAttribute(
          attr.array, attr.itemSize, attr.normalized));
      }
      const subIdx = idx.slice(grp.start, grp.start + grp.count);
      sub.setIndex(new THREE.BufferAttribute(subIdx, 1));
      // non-indexed attribute arrays are shared full-size: safe, extra
      // verts just aren't drawn (they belong to other groups)
      out.push({ geo: sub, mat: mats[gi] });
    }
    return out;
  }

  function initGLBTrees(A) {
    if (!A || !A.spawn || !A.info) return false;
    if (!A.info('treeBirch1')) return false;
    const CAPT = 500;
    treePoolsV7 = {};
    for (const [poolName, assetName] of TREE_ASSETS) {
      const src = A.spawn(assetName);
      if (!src || !src.isObject3D) continue;
      const built = [];
      src.updateWorldMatrix(true, true);
      src.traverse((o) => {
        if (!o.isMesh || !o.geometry) return;
        // bake world transform so the tree stands at origin, base ~y0
        const geo = o.geometry.clone();
        geo.applyMatrix4(o.matrixWorld);
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const { geo: partGeo, mat } of splitByGroups(geo, mats)) {
          const isLeaf = /green|leaf|darkgreen/i.test(mat.name || '');
          const swayMat = makeSwayMaterial(mat, isLeaf ? 1.4 : 0.5);
          const im = new THREE.InstancedMesh(partGeo, swayMat, CAPT);
          im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          im.frustumCulled = false;
          im.count = 0;
          group.add(im);
          built.push(im);
        }
      });
      if (built.length) treePoolsV7[poolName] = built;
    }
    return !!Object.keys(treePoolsV7).length;
  }


  // v5 harvestables: every placed tree/rock instance is queryable for the
  // gather system. Records survive the per-cell pool refill (keyed by
  // world position, hp persists across refills until fully harvested).
  const harvestables = new Map();    // key 'x,z' -> {kind, x, z, idx, hp, key}
  const HARVEST_KIND = {
    oakTrunk: 'tree', oakBall: 'tree', oakCard: 'tree',
    pineTrunk: 'tree', pineCone: 'tree',
    birchTrunk: 'tree', birchCard: 'tree',
    greatTrunk: 'tree', greatCard: 'tree',
    deadTrunk: 'deadwood', rock: 'rock',
  };

  function tryInitV7() {
    if (v7Ready) return;
    try {
      v7Ready = initGLBTrees(assets);
    } catch (err) {
      console.warn('[props] v7 tree init failed:', err);
      v7Ready = false;
    }
  }

  function place(pool, x, y, z, ry, s, tilt) {
    const list = pools[pool];
    if (list.count >= list.instanceMatrix.count) {
      // InstancedMesh.count can exceed capacity in the stub; guard anyway
      return false;
    }
    E.set(tilt || 0, ry, tilt ? tilt * 0.6 : 0);
    Q.setFromEuler(E);
    M.compose(P.set(x, y, z), Q, S.set(s, s * (0.9 + ((Math.abs(x * 13 + z * 7) | 0) % 10) / 25), s));
    list.setMatrixAt(list.count++, M);
    // v5: trunk pools register the harvestable (leaf pools skip — the
    // trunk record owns the whole tree; rocks register as rock)
    const hk = HARVEST_KIND[pool];
    if (hk && (pool.indexOf('Trunk') >= 0 || pool === 'rock')) {
      const key = Math.round(x) + ',' + Math.round(z);
      let rec = harvestables.get(key);
      if (!rec) {
        rec = { kind: hk, x, z, hp: hk === 'rock' ? 3 : hk === 'deadwood' ? 2 : 3,
                gone: false, pool, idx: list.count - 1, key, ry, s };
        harvestables.set(key, rec);
      } else {
        rec.pool = pool;
        rec.idx = list.count - 1;     // instance moved after a refill
        if (rec.gone) {               // re-hide after the pool refill
          M.makeScale(0, 0, 0);
          M.setPosition(rec.x, -50, rec.z);
          list.setMatrixAt(rec.idx, M);
          list.instanceMatrix.needsUpdate = true;
        }
      }
    }
    return true;
  }

  // v6 API: all live harvestables within r of pos (tree collision sync)
  function harvestablesNear(pos, r) {
    const out = [];
    const r2 = (r == null ? Infinity : r) * (r == null ? 1 : r);
    for (const h of harvestables.values()) {
      if (h.gone) continue;
      const d2 = (h.x - pos.x) * (h.x - pos.x) + (h.z - pos.z) * (h.z - pos.z);
      if (d2 <= r2) out.push(h);
    }
    return out;
  }

  // v5 API: nearest harvestable within r of pos
  function nearestHarvestable(pos, r) {
    let best = null, bd = r == null ? Infinity : r;
    for (const h of harvestables.values()) {
      if (h.gone) continue;
      const d = Math.hypot(h.x - pos.x, h.z - pos.z);
      if (d < bd) { bd = d; best = h; }
    }
    return best;
  }

  // v5 API: one hit. Returns {depleted, kind, remaining} or null.
  // On depletion the instance is shrunk to zero (visual removal) and the
  // record marked gone (never respawned until the map re-rolls).
  function harvest(rec) {
    if (!rec || rec.gone) return null;
    rec.hp -= 1;
    const pool = pools[rec.pool];
    if (rec.hp <= 0) {
      rec.gone = true;
      if (rec.parts && rec.counts) {
        // v7 GLB tree: hide every instanced part (trunk + leaves share idx)
        for (let pi = 0; pi < rec.parts.length; pi++) {
          const im = rec.parts[pi];
          const idx = rec.counts[pi];
          if (!im || idx == null || idx < 0 || idx >= im.count) continue;
          M.makeScale(0, 0, 0);
          M.setPosition(rec.x, -50, rec.z);
          im.setMatrixAt(idx, M);
          im.instanceMatrix.needsUpdate = true;
        }
      } else if (pool && rec.idx < pool.count) {
        M.makeScale(0, 0, 0);
        M.setPosition(rec.x, -50, rec.z);
        pool.setMatrixAt(rec.idx, M);
        pool.instanceMatrix.needsUpdate = true;
        // also hide leaf instances sharing the same trunk record key
        for (const lp of [rec.pool.replace('Trunk', 'Ball'),
                          rec.pool.replace('Trunk', 'Card'),
                          rec.pool.replace('Trunk', 'Cone')]) {
          const leafPool = pools[lp];
          // leaf instances are placed right after their trunk; find by pos
          if (leafPool) hideLeafAt(leafPool, rec.x, rec.z);
        }
      }
      return { depleted: true, kind: rec.kind, remaining: 0 };
    }
    return { depleted: false, kind: rec.kind, remaining: rec.hp };
  }

  function hideLeafAt(pool, x, z) {
    for (let i = 0; i < pool.count; i++) {
      pool.getMatrixAt(i, M);
      if (Math.abs(M.elements[12] - x) < 0.6 && Math.abs(M.elements[14] - z) < 0.6) {
        M.makeScale(0, 0, 0);
        M.setPosition(x, -50, z);
        pool.setMatrixAt(i, M);
        pool.instanceMatrix.needsUpdate = true;
        return true;
      }
    }
    return false;
  }

  // The apple-card pool is filled per stream pass from a static list of
  // {x, y, z, ry, s} gathered while placing grove oaks (deterministic).
  const appleCards = [];    // [{x, y, z, ry, s}] canopy apple quads

  // ---------------------------------------------------- tree cell placement
  // v2 addCell, extended: grove oaks may become apple trees (30%); den
  // macro-cells are dressed ONCE per macro-cell with 3-5 dead trees and
  // 4-6 rocks (denPlan below) instead of living forest. addCell places
  // only the plan items whose hashed position falls inside the current
  // prop cell, so the per-prop-cell pool refill reproduces the full plan
  // deterministically (32 m cells never straddle a 256 m macro boundary).
  const denPlans = new Map();      // 'mcx,mcz' -> [items]
  function denPlan(mcx, mcz) {
    const key = mcx + ',' + mcz;
    let items = denPlans.get(key);
    if (items) return items;
    items = [];
    const f = World.cellFeature(mcx, mcz);
    if (f.kind === 'den') {
      const r = rng(((Math.imul(mcx | 0, 0x9e3779b1) ^ Math.imul(mcz | 0, 0x85ebca6b) ^ 0x5bd1) >>> 0));
      const nDead = 3 + Math.floor(r() * 3);      // 3-5 dead trees
      for (let i = 0; i < nDead; i++) {
        const ang = r() * Math.PI * 2;
        const rad = f.r * (0.15 + r() * 0.8);
        items.push({
          type: 'dead',
          x: f.x + Math.cos(ang) * rad, z: f.z + Math.sin(ang) * rad,
          ry: r() * Math.PI * 2, s: 0.7 + r() * 0.6,
          tilt: (r() - 0.5) * 0.55,               // eerie tilt
        });
      }
      const nRock = 4 + Math.floor(r() * 3);      // 4-6 rocks
      for (let i = 0; i < nRock; i++) {
        const ang = r() * Math.PI * 2;
        const rad = f.r * (0.1 + r() * 0.85);
        items.push({
          type: 'rock',
          x: f.x + Math.cos(ang) * rad, z: f.z + Math.sin(ang) * rad,
          ry: r() * Math.PI * 2, s: 0.5 + r() * 0.9,
          tilt: (r() - 0.5) * 0.4,
        });
      }
    }
    denPlans.set(key, items);
    return items;
  }

  function addCell(cx, cz) {
    tryInitV7();                     // v7: one-time GLB tree pool build
    const r = rng(cellSeed(cx, cz));
    const wx = cx * PROP_CELL + PROP_CELL / 2;
    const wz = cz * PROP_CELL + PROP_CELL / 2;
    // 32 m prop cells never straddle a 256 m macro-cell boundary
    const mcx = Math.floor(wx / MACRO), mcz = Math.floor(wz / MACRO);
    const f2 = World.cellFeature(mcx, mcz);
    if (f2.kind === 'den') {
      // eerie den dressing: dead trees + rocks only, no living forest
      for (const it of denPlan(mcx, mcz)) {
        if (Math.floor(it.x / PROP_CELL) !== cx || Math.floor(it.z / PROP_CELL) !== cz) continue;
        const y = World.groundHeight(it.x, it.z) - (it.type === 'rock' ? 0.12 : 0.08);
        place(it.type === 'dead' ? 'deadTrunk' : 'rock', it.x, y, it.z, it.ry, it.s, it.tilt);
      }
      return;
    }
    const density = World.forestDensity(wx, wz);
    if (density < 0.08) return;
    const n = Math.min(14, Math.floor(density * 10 + 3));   // v7: denser forests
    for (let k = 0; k < n; k++) {
      const x = cx * PROP_CELL + r() * PROP_CELL;
      const z = cz * PROP_CELL + r() * PROP_CELL;
      if (World.pathFactor(x, z) > 0.2) continue;
      const dd = World.forestDensity(x, z);
      if (r() > dd) continue;
      const mcx = Math.floor(x / MACRO), mcz = Math.floor(z / MACRO);
      const f2 = World.cellFeature(mcx, mcz);
      if (f2.kind === 'hamlet' && Math.hypot(x - f2.x, z - f2.z) < f2.r + 4) continue;
      if (f2.kind === 'pond' && Math.hypot(x - f2.x, z - f2.z) < f2.r + 3) continue;
      if (f2.kind === 'den') continue;          // den dressing via denPlan
      const y = World.groundHeight(x, z) - 0.08;
      const s = 0.85 + r() * 0.6;
      const kind = r();
      const tilt = (r() - 0.5) * 0.09;
      if (v7Ready) {
        // v7: real 3D GLB trees, species by biome + random
        const roll = r();
        let pool;
        if (roll < 0.4) pool = 'birch' + (1 + Math.floor(r() * 3));
        else pool = 'pine' + (1 + Math.floor(r() * 3));
        const isApple = f2.kind === 'grove' && r() < 0.3;
        placeV7(pool, x, y, z, r() * 6.28, s * 0.9, tilt);
        if (treeBlobPool) placeTreeBlob(x, z, s * 0.9);
        if (isApple) {
          // keep the apple-card economy: hang apples in the GLB canopy
          appleTrees.push(makeAppleTree(x, y, z, s, r));
        }
        // harvestable bookkeeping (chop system works on any tree)
        const hkey = Math.round(x) + ',' + Math.round(z);
        if (!harvestables.has(hkey)) {
          harvestables.set(hkey, {
            kind: 'tree', x, z, hp: 3, gone: false,
            pool: 'v7tree', idx: -1, key: hkey,
            parts: treePoolsV7[pool],
            counts: treePoolsV7[pool] ? treePoolsV7[pool].map((im) => im.count - 1) : [],
          });
        }
      } else if (kind < 0.55) {    // oak (v2 fallback)
        const isApple = f2.kind === 'grove' && r() < 0.3;
        place('oakTrunk', x, y, z, r() * 6.28, s, tilt);
        if (!isApple) place('oakBall', x, y, z, r() * 6.28, s, 0);
        for (let c = 0; c < 2; c++) place('oakCard', x, y, z, r() * 6.28, s, 0);
        if (isApple) {
          appleTrees.push(makeAppleTree(x, y, z, s, r));
        }
      } else if (kind < 0.8) {    // pine
        place('pineTrunk', x, y, z, r() * 6.28, s, tilt);
        place('pineCone', x, y, z, r() * 6.28, s, 0);
      } else {                    // birch
        place('birchTrunk', x, y, z, r() * 6.28, s, tilt);
        for (let c = 0; c < 2; c++) place('birchCard', x, y, z, r() * 6.28, s, 0);
      }
    }
  }

  // =========================================================== APPLE TREES
  // 30% of grove oaks become apple trees (decided in addCell). Each has
  // 4-6 small apple quads hung in the canopy (static, part of the appleCard
  // instanced pool, refilled per stream) and drops 1-3 ripe apples on the
  // ground at every dawn phase transition. Ripe apples live as small meshes
  // (flat quad + glow ring, gentle bob) parented to the props group; the
  // game reads appleSpots() and removes gathered ones via removeApple().
  const appleTrees = [];       // [{x, y, z, s, cards:[{dx,dy,dz,ry}]}]
  const fallenApples = [];     // live ripe apples: [{x,z,y,obj,ring,phase}]

  function makeAppleTree(x, y, z, s, r) {
    const nCard = 4 + Math.floor(r() * 3);      // 4-6
    const cards = [];
    for (let i = 0; i < nCard; i++) {
      const ang = r() * Math.PI * 2;
      const rad = (0.8 + r() * 1.6) * s;
      cards.push({
        dx: Math.cos(ang) * rad,
        dy: (4.1 + r() * 1.6) * s,
        dz: Math.sin(ang) * rad,
        ry: r() * Math.PI,
      });
    }
    return { x, y, z, s, cards };
  }

  function fillAppleCards() {
    pools.appleCard.count = 0;
    for (const t of appleTrees) {
      for (const c of t.cards) {
        if (pools.appleCard.count >= pools.appleCard.instanceMatrix.count) return;
        E.set(-0.4 + 0, c.ry, 0.35);
        Q.setFromEuler(E);
        M.compose(P.set(t.x + c.dx, t.y + c.dy, t.z + c.dz), Q, S.set(1, 1, 1));
        pools.appleCard.setMatrixAt(pools.appleCard.count++, M);
      }
    }
    pools.appleCard.instanceMatrix.needsUpdate = true;
  }

  // Deterministic per-tree rng for apple drop positions (stable across
  // re-entries: seed from tree coords).
  const treeSeed = (x, z) => ((Math.imul(Math.round(x * 10) | 0, 0x9e3779b1) ^
    Math.imul(Math.round(z * 10) | 0, 0x85ebca6b)) >>> 0);

  function spawnDawnApples(dayCount) {
    for (const t of appleTrees) {
      const r = rng(treeSeed(t.x, t.z) ^ (dayCount * 0x9d2c5680));
      const n = 1 + Math.floor(r() * 3);        // 1-3
      for (let i = 0; i < n; i++) {
        const ang = r() * Math.PI * 2;
        const rad = 0.6 + r() * 1.6;            // 0.6-2.2 m from the trunk
        const x = t.x + Math.cos(ang) * rad;
        const z = t.z + Math.sin(ang) * rad;
        // skip if a live apple from this tree already sits within 0.5 m
        let dupe = false;
        for (const a of fallenApples) {
          if (a.treeX === t.x && a.treeZ === t.z &&
            Math.hypot(a.x - x, a.z - z) < 0.5) { dupe = true; break; }
        }
        if (dupe) continue;
        addFallenApple(x, z, t.x, t.z, i, r);
      }
    }
    trimFallenApples();
  }

  function addFallenApple(x, z, treeX, treeZ, dropI, r) {
    const y = World.groundHeight(x, z);
    const obj = new THREE.Mesh(appleFlatGeo, appleMat);
    obj.position.set(x, y + 0.045, z);
    obj.rotation.y = r ? r() * Math.PI : 0;
    const ring = new THREE.Mesh(appleRingGeo, appleRingMat);
    ring.position.set(x, y + 0.05, z);
    group.add(obj);
    group.add(ring);
    const a = {
      x, z, y: y + 0.045, obj, ring,
      phase: r ? r() * Math.PI * 2 : 0,
      born: tNow, treeX, treeZ, dropI,
    };
    fallenApples.push(a);
    return a;
  }

  // hard cap: never more than 60 live ripe apples (oldest go rotten)
  function trimFallenApples() {
    while (fallenApples.length > 60) {
      const a = fallenApples.shift();
      removeFallenApple(a);
    }
  }

  function removeFallenApple(a) {
    if (a.obj && a.obj.parent) a.obj.parent.remove(a.obj);
    if (a.ring && a.ring.parent) a.ring.parent.remove(a.ring);
  }

  function removeApple(x, z) {
    let best = -1, bd = 0.6;                    // snap radius 0.6 m
    for (let i = 0; i < fallenApples.length; i++) {
      const d = Math.hypot(fallenApples[i].x - x, fallenApples[i].z - z);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return false;
    removeFallenApple(fallenApples[best]);
    fallenApples.splice(best, 1);
    return true;
  }

  // ====================================================== CHINAR (GROVES)
  // Real GLB chinar clones live ONLY in grove cells, max 4 per grove in a
  // ring around the feature center (r 0.3-0.8 * f.r). Clones come from a
  // fixed pool of 12 (assets.spawn called at most 12 times EVER); a pool
  // slot is claimed per (cell, index) while its cell is in range and
  // released when the cell leaves. NEVER disposed/re-cloned per frame.
  const CHINAR_POOL = 12;
  const chinarSlots = [];      // [{obj, cellKey, idx, x, z, y, active}]
  const chinarCells = new Map();   // cellKey -> [slot refs]
  let chinarSpawnCount = 0;    // test hook: total assets.spawn('chinar') calls

  function getChinarSlot() {
    for (const s of chinarSlots) if (!s.active) return s;
    if (chinarSlots.length < CHINAR_POOL) {
      const obj = assets.spawn('chinar');
      chinarSpawnCount++;
      group.add(obj);
      const s = { obj, cellKey: null, idx: 0, x: 0, z: 0, y: 0, active: false, spin: 0 };
      chinarSlots.push(s);
      return s;
    }
    return null;                   // pool exhausted
  }

  // Build the deterministic chinar plan for a grove cell: 4 positions in a
  // ring (r 0.3-0.8 * f.r) around the feature center.
  function chinarPlan(cx, cz) {
    const f = World.cellFeature(cx, cz);
    if (!f || f.kind !== 'grove') return [];
    const r = rng(((Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cz | 0, 0x165667b1) ^ 0x7c3d) >>> 0));
    const n = 4;                     // max 4 per grove (cap from task spec)
    const plan = [];
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2 + r() * 0.9;
      const rad = f.r * (0.3 + r() * 0.5);          // 0.3-0.8 * r
      const x = f.x + Math.cos(ang) * rad;
      const z = f.z + Math.sin(ang) * rad;
      if (World.slope(x, z) > 0.45) continue;       // never on a cliff
      plan.push({ x, z, y: World.groundHeight(x, z) - 0.15, ry: r() * Math.PI * 2, s: 0.85 + r() * 0.35 });
    }
    return plan;
  }

  function releaseChinarCell(cellKey) {
    const list = chinarCells.get(cellKey);
    if (!list) return;
    for (const s of list) {
      s.active = false;
      s.obj.visible = false;
      s.cellKey = null;
    }
    chinarCells.delete(cellKey);
  }

  // ------------------------------------------------ great trees (forest)
  // Dense forest (forestDensity > 0.65): 1 tall crossed-plane great tree
  // per macro-cell at a hashed position, 1 in 2 cells. Pure instanced pool,
  // rebuilt each stream pass like the other trees.
  function addGreatTrees(pcx, pcz, range) {
    if (v7Ready) return;                     // v7: GLB trees replace chinar impostors
    const r0 = Math.ceil(range / (MACRO / PROP_CELL));
    for (let i = -r0; i <= r0; i++) {
      for (let j = -r0; j <= r0; j++) {
        const cx = pcx + i, cz = pcz + j;          // PROP-cell coords
        // macro-cell containing this prop cell's center
        const wx = cx * PROP_CELL + PROP_CELL / 2;
        const wz = cz * PROP_CELL + PROP_CELL / 2;
        const mcx = Math.floor(wx / MACRO), mcz = Math.floor(wz / MACRO);
        // one great tree per MACRO cell: place it in the prop cell that
        // contains the macro cell's hashed point
        const hr = rng(((Math.imul(mcx | 0, 0x45d9f3b) ^ Math.imul(mcz | 0, 0x9e3779b1) ^ 0x2f1a) >>> 0));
        if (hr() >= 0.5) continue;                  // 1 in 2 cells
        const gx = mcx * MACRO + 16 + hr() * (MACRO - 32);
        const gz = mcz * MACRO + 16 + hr() * (MACRO - 32);
        const pcx2 = Math.floor(gx / PROP_CELL), pcz2 = Math.floor(gz / PROP_CELL);
        if (pcx2 !== cx || pcz2 !== cz) continue;   // owned by another prop cell
        if (World.forestDensity(gx, gz) <= 0.65) continue;
        const f = World.cellFeature(mcx, mcz);
        if (f.kind === 'hamlet' && Math.hypot(gx - f.x, gz - f.z) < f.r + 10) continue;
        if (f.kind === 'pond' && Math.hypot(gx - f.x, gz - f.z) < f.r + 6) continue;
        const y = World.groundHeight(gx, gz) - 0.1;
        const s = 0.9 + hr() * 0.3;
        place('greatTrunk', gx, y, gz, hr() * 6.28, s, (hr() - 0.5) * 0.06);
        for (let c = 0; c < 2; c++) place('greatCard', gx, y, gz, hr() * 6.28, s, 0);
      }
    }
  }

  // ============================================================ CAMPFIRES
  // 1-2 per hamlet cell at hashed positions inside r*0.5. Each: stone ring
  // (6 small boxes), 2 crossed log cylinders, 3 additive flame planes, 4-6
  // rising smoke sprites, a PointLight lerp'd by phase (day 0, dusk 1.2,
  // night 2.4) and distance-gated crackle audio.
  const campfires = [];        // [{x,z,y,light,flames:[],smoke:[],cellKey}]
  const campfireCells = new Map();   // cellKey -> [campfire refs]
  let fireAudioOn = false;

  const stoneBoxGeo = new THREE.BoxGeometry(0.3, 0.22, 0.24);
  const logGeo = new THREE.CylinderGeometry(0.09, 0.11, 0.9, 6, 1);
  const flameGeo = (() => {
    const g = new THREE.PlaneGeometry(0.55, 0.8);
    g.translate(0, 0.4, 0);
    return g;
  })();
  const smokeGeo = new THREE.PlaneGeometry(0.7, 0.7);
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffa030, transparent: true, opacity: 0.85,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });
  const smokeMat = new THREE.MeshBasicMaterial({
    color: 0x9a9a96, transparent: true, opacity: 0.28, depthWrite: false,
  });

  function buildCampfire(f, cx, cz, cellKey, idx, r) {
    const ang = r() * Math.PI * 2;
    const rad = f.r * 0.5 * (0.35 + r() * 0.6);
    const x = f.x + Math.cos(ang) * rad;
    const z = f.z + Math.sin(ang) * rad;
    const y = World.groundHeight(x, z);
    const g = new THREE.Group();
    g.position.set(x, y, z);
    // stone ring: 6 small boxes in a circle
    const nStones = 5 + Math.floor(r() * 2);       // 5-6
    for (let i = 0; i < nStones; i++) {
      const a = (i / nStones) * Math.PI * 2;
      const stone = new THREE.Mesh(stoneBoxGeo, stoneMat);
      stone.position.set(Math.cos(a) * 0.55, 0.08, Math.sin(a) * 0.55);
      stone.rotation.y = -a + (r() - 0.5) * 0.5;
      g.add(stone);
    }
    // wood pile: 2 crossed logs
    for (const a of [Math.PI / 4, -Math.PI / 4]) {
      const log = new THREE.Mesh(logGeo, hayMat);
      log.rotation.z = Math.PI / 2 - 0.18;
      log.rotation.y = a;
      log.position.set(0, 0.16, 0);
      g.add(log);
    }
    // flames: 3 additive planes, flickered in update
    const flames = [];
    for (let i = 0; i < 3; i++) {
      const fm = new THREE.Mesh(flameGeo, flameMat);
      fm.rotation.y = (i / 3) * Math.PI + r();
      fm.position.y = 0.1;
      fm.userData.seed = r() * 10;
      flames.push(fm);
      g.add(fm);
    }
    // smoke: 4-6 rising sprites
    const nSmoke = 4 + Math.floor(r() * 3);
    const smoke = [];
    for (let i = 0; i < nSmoke; i++) {
      const sm = new THREE.Mesh(smokeGeo, smokeMat);
      sm.userData.seed = (i / nSmoke) + r() * 0.2;
      smoke.push(sm);
      g.add(sm);
    }
    // light
    const light = new THREE.PointLight(0xff9040, 0, 26, 2);
    light.position.set(0, 0.9, 0);
    g.add(light);
    group.add(g);
    const cf = {
      x, z, y, group: g, light, flames, smoke, cellKey,
      id: cellKey + '#' + idx, seed: r() * 100,
    };
    campfires.push(cf);
    if (!campfireCells.has(cellKey)) campfireCells.set(cellKey, []);
    campfireCells.get(cellKey).push(cf);
    return cf;
  }

  function releaseCampfireCell(cellKey) {
    const list = campfireCells.get(cellKey);
    if (!list) return;
    for (const cf of list) {
      if (cf.group && cf.group.parent) cf.group.parent.remove(cf.group);
      const i = campfires.indexOf(cf);
      if (i >= 0) campfires.splice(i, 1);
    }
    campfireCells.delete(cellKey);
  }

  // ============================================================= HAMLETS
  // v2 buildHamlet kept verbatim (plaster cottages + timber barns + hay
  // stacks + stone well). Campfires are placed by the campfire streamer.
  const built = new Map();          // "cx,cz" -> THREE.Group
  const hamletActive = new Set();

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

  // v7: ENTERABLE COTTAGE — walls with a real doorway gap + window
  // openings, plank floor, interior back wall material. The gap is the
  // ONLY way in (walls register colliders in game.js via houseColliders).
  function enterableCottageParts(r) {
    const w = 5.6 + r() * 1.6, d = 4.8 + r() * 1.4, h = 2.6;
    const t = 0.22;                          // wall thickness
    const parts = [];
    const doorW = 1.05, doorH = 2.0;
    const winW = 1.0, winH = 0.95, winY = 1.45;

    // front wall (z+): two segments beside the doorway + lintel above
    const segW = (w - doorW) / 2;
    for (const s of [-1, 1]) {
      const seg = new THREE.BoxGeometry(segW, h, t);
      seg.translate(s * (doorW / 2 + segW / 2), h / 2, d / 2);
      parts.push([seg, 'plaster']);
    }
    const lintel = new THREE.BoxGeometry(doorW + 0.3, h - doorH, t);
    lintel.translate(0, doorH + (h - doorH) / 2, d / 2);
    parts.push([lintel, 'plaster']);
    // door frame (decorative, no collision)
    const frameL = new THREE.BoxGeometry(0.1, doorH + 0.15, t + 0.06);
    frameL.translate(-doorW / 2 - 0.05, (doorH + 0.15) / 2, d / 2);
    parts.push([frameL, 'wood']);
    const frameR = frameL.clone();
    frameR.translate(doorW + 0.1, 0, 0);
    parts.push([frameR, 'wood']);

    // back wall (z-): solid + one window opening (segs + sill + header)
    const backSegW = (w - winW) / 2;
    for (const s of [-1, 1]) {
      const seg = new THREE.BoxGeometry(backSegW, h, t);
      seg.translate(s * (winW / 2 + backSegW / 2), h / 2, -d / 2);
      parts.push([seg, 'plaster']);
    }
    const below = new THREE.BoxGeometry(winW, winY, t);
    below.translate(0, winY / 2, -d / 2);
    parts.push([below, 'plaster']);
    const above = new THREE.BoxGeometry(winW, h - winY - winH, t);
    above.translate(0, winY + winH + (h - winY - winH) / 2, -d / 2);
    parts.push([above, 'plaster']);

    // side walls: each with a window
    for (const s of [-1, 1]) {
      const sideSegD = (d - winW) / 2;
      for (const e of [-1, 1]) {
        const seg = new THREE.BoxGeometry(t, h, sideSegD);
        seg.translate(s * w / 2, h / 2, e * (winW / 2 + sideSegD / 2));
        parts.push([seg, 'plaster']);
      }
      const belowS = new THREE.BoxGeometry(t, winY, winW);
      belowS.translate(s * w / 2, winY / 2, 0);
      parts.push([belowS, 'plaster']);
      const aboveS = new THREE.BoxGeometry(t, h - winY - winH, winW);
      aboveS.translate(s * w / 2, winY + winH + (h - winY - winH) / 2, 0);
      parts.push([aboveS, 'plaster']);
      // window cross-bars
      const barH = new THREE.BoxGeometry(t + 0.05, 0.06, winW);
      barH.translate(s * w / 2, winY + winH / 2, 0);
      parts.push([barH, 'wood']);
      const barV = new THREE.BoxGeometry(t + 0.05, winH, 0.06);
      barV.translate(s * w / 2, winY + winH / 2, 0);
      parts.push([barV, 'wood']);
    }

    // interior plank floor
    const floor = new THREE.BoxGeometry(w - 0.05, 0.07, d - 0.05);
    floor.translate(0, 0.035, 0);
    parts.push([floor, 'wood']);

    // base + roof (same as solid houses)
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
    // interior: a table + stool so the room isn't empty
    const table = new THREE.BoxGeometry(1.1, 0.07, 0.7);
    table.translate(-w * 0.22, 0.82, -d * 0.18);
    parts.push([table, 'wood']);
    const tLeg = new THREE.BoxGeometry(0.08, 0.8, 0.08);
    tLeg.translate(-w * 0.22, 0.4, -d * 0.18);
    parts.push([tLeg, 'wood']);
    const stool = new THREE.BoxGeometry(0.42, 0.06, 0.42);
    stool.translate(-w * 0.22 + 0.9, 0.45, -d * 0.18);
    parts.push([stool, 'wood']);
    const sLeg = new THREE.BoxGeometry(0.07, 0.42, 0.07);
    sLeg.translate(-w * 0.22 + 0.9, 0.21, -d * 0.18);
    parts.push([sLeg, 'wood']);

    return { parts, w, d, h, enterable: true, doorW };
  }

  function doorWLocal() { return 1.05; }

  // v7: enterable-house collider registry. Each wall becomes 2-3 physics
  // spheres (r ~ half wall length is too fat; use 0.9m spheres spaced
  // along the wall) EXCEPT the doorway span. game.js registers them
  // through player.addCollider like tree trunks.
  const houseWalls = [];            // {x, z, r} world-space circle colliders
  function registerEnterable(bx, bz, rotY, w, d, doorW) {
    const cos = Math.cos(rotY), sin = Math.sin(rotY);
    // local->world: the cottage's local axes rotated by rotY. Wall lines:
    // front z=+d/2 (door gap at |x|<doorW/2), back z=-d/2, sides x=±w/2.
    const toW = (lx, lz) => [bx + lx * cos + lz * sin, bz - lx * sin + lz * cos];
    const addRow = (lx0, lz0, lx1, lz1, skipMid) => {
      const len = Math.hypot(lx1 - lx0, lz1 - lz0);
      const n = Math.max(2, Math.ceil(len / 1.6));
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        if (skipMid && Math.abs(u - 0.5) < 0.18) continue;   // doorway span
        const lx = lx0 + (lx1 - lx0) * u, lz = lz0 + (lz1 - lz0) * u;
        const [x, z] = toW(lx, lz);
        houseWalls.push({ x, z, r: 0.85 });
      }
    };
    addRow(-w / 2, d / 2, w / 2, d / 2, true);       // front (with door gap)
    addRow(-w / 2, -d / 2, w / 2, -d / 2, false);    // back
    addRow(-w / 2, -d / 2, -w / 2, d / 2, false);    // left
    addRow(w / 2, -d / 2, w / 2, d / 2, false);      // right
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
      const by = World.groundHeight(bx, bz);
      const isBarn = !!(i > 0 && r() < 0.25);
      // v7: the FIRST building of every hamlet is the enterable cottage
      const isEnterable = i === 0;
      const { parts, w, d, h } = isEnterable
        ? enterableCottageParts(r) : buildingParts(r);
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
      const rotY = -a + Math.PI / 2 + (r() - 0.5) * 0.4;
      b.rotation.y = rotY;
      g.add(b);
      if (isEnterable) {
        // v7: publish wall colliders (local-space boxes -> world circles).
        // The game polls houseColliders() each sync pass and registers
        // physics spheres along each wall segment.
        registerEnterable(bx, bz, rotY, w, d, doorWLocal(w));
      }
      if (isBarn && r() < 0.8) {
        const stack = new THREE.Mesh(new THREE.ConeGeometry(1.5, 2.2, 9), hayMat);
        stack.position.set(bx + Math.cos(a + 1.6) * 4, by + 1.1, bz + Math.sin(a + 1.6) * 4);
        g.add(stack);
      }
    }
    // stone well at the centre
    const wy = World.groundHeight(f.x, f.z);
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

  // ================================================================ PONDS
  // v2 water disc + shader ripples, plus reed crosses at the edge.
  const pondMat = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      sunDir: { value: World.SUN_DIR },
      uColor: { value: new THREE.Color(0.20, 0.31, 0.28) },
      uSky: { value: new THREE.Color(0.62, 0.75, 0.85) },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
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
  const pondGeo = new THREE.CircleGeometry(1, 40);
  pondGeo.rotateX(-Math.PI / 2);
  // reeds: thin crossed planes at the pond rim, instanced
  const reedGeo = (() => {
    const parts = [];
    for (const a of [0, Math.PI / 2]) {
      const g = new THREE.PlaneGeometry(1.5, 1.7);
      g.rotateY(a);
      g.translate(0, 0.85, 0);
      parts.push(g);
    }
    return mergeGeos(parts);
  })();
  const reedMat = lam({ map: T.hay || null, side: THREE.DoubleSide, transparent: true, alphaTest: 0.35 });
  const reedPool = new THREE.InstancedMesh(reedGeo, reedMat, 220);
  if (reedPool.instanceMatrix) reedPool.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  reedPool.frustumCulled = false;
  reedPool.count = 0;
  group.add(reedPool);

  const pondPools = new Map();      // "cx,cz" -> mesh
  const pondActive = new Set();

  function addPondReeds(f) {
    const r = rng(((Math.imul(Math.round(f.x) | 0, 0x9e3779b1) ^
      Math.imul(Math.round(f.z) | 0, 0x45d9f3b) ^ 0x33) >>> 0));
    const n = 10 + Math.floor(r() * 9);           // 10-18 reeds
    for (let i = 0; i < n; i++) {
      if (reedPool.count >= reedPool.instanceMatrix.count) return;
      const a = r() * Math.PI * 2;
      const rad = f.r * (0.86 + r() * 0.2);
      const x = f.x + Math.cos(a) * rad;
      const z = f.z + Math.sin(a) * rad;
      const s = 0.6 + r() * 0.5;
      E.set(0, r() * 6.28, (r() - 0.5) * 0.15);
      Q.setFromEuler(E);
      M.compose(P.set(x, World.groundHeight(x, z) - 0.05, z), Q, S.set(s, s, s));
      reedPool.setMatrixAt(reedPool.count++, M);
    }
    reedPool.instanceMatrix.needsUpdate = true;
  }

  // ============================================================ STREAMING
  let lastPropCell = null;
  let lastMacroKey = null;
  let curPhase = 'day';
  let dayCount = 0;
  let tNow = 0;
  let lastCampDist = 1e9;

  const appleRingGeo = (() => {
    const g = new THREE.RingGeometry(0.16, 0.22, 20);
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  const appleRingMat = new THREE.MeshBasicMaterial({
    color: 0xffd070, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });

  // v2 tree stream: refill all instanced pools around the player.
  function streamTrees(x, z) {
    const pcx = Math.floor(x / PROP_CELL), pcz = Math.floor(z / PROP_CELL);
    if (lastPropCell && pcx === lastPropCell[0] && pcz === lastPropCell[1]) return;
    lastPropCell = [pcx, pcz];
    for (const k of Object.keys(pools)) pools[k].count = 0;
    if (treePoolsV7) {
      for (const parts of Object.values(treePoolsV7)) {
        for (const im of parts) im.count = 0;
      }
    }
    if (treeBlobPool) treeBlobPool.count = 0;
    ensureBlobPool();
    appleTrees.length = 0;
    reedPool.count = 0;
    const range = Math.ceil(((World.CHUNK_GRID || 5) * (World.CHUNK || 48)) / 2 / PROP_CELL) + 1;
    for (let i = -range; i <= range; i++) {
      for (let j = -range; j <= range; j++) {
        addCell(pcx + i, pcz + j);
      }
    }
    addGreatTrees(pcx, pcz, range);
    fillAppleCards();
    for (const m of Object.values(pools)) m.instanceMatrix.needsUpdate = true;
  }

  // macro-cell stream (hamlets, ponds, chinars, campfires): 3x3 neighbourhood.
  function streamMacro(x, z) {
    const ccx = Math.floor(x / MACRO), ccz = Math.floor(z / MACRO);
    const want = new Set();
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) want.add((ccx + i) + ',' + (ccz + j));
    }
    // hamlets
    for (const key of [...hamletActive]) {
      if (!want.has(key)) {
        group.remove(built.get(key));
        hamletActive.delete(key);
      }
    }
    // ponds
    for (const key of [...pondActive]) {
      if (!want.has(key)) {
        const m = pondPools.get(key);
        if (m) { group.remove(m); pondPools.delete(key); }
        pondActive.delete(key);
      }
    }
    // chinars + campfires
    for (const key of [...chinarCells.keys()]) {
      if (!want.has(key)) releaseChinarCell(key);
    }
    for (const key of [...campfireCells.keys()]) {
      if (!want.has(key)) releaseCampfireCell(key);
    }
    for (const key of want) {
      const [cx, cz] = key.split(',').map(Number);
      const f = World.cellFeature(cx, cz);
      // hamlet: buildings + campfires
      if (f.kind === 'hamlet') {
        if (!hamletActive.has(key)) {
          let g = built.get(key);
          if (!g) {
            g = buildHamlet(f, cx, cz);
            built.set(key, g);
          }
          group.add(g);
          hamletActive.add(key);
        }
        if (!campfireCells.has(key)) {
          const r = rng(((Math.imul(cx | 0, 0x165667b1) ^ Math.imul(cz | 0, 0x27d4eb2d) ^ 0x71) >>> 0));
          const n = 1 + (r() < 0.5 ? 1 : 0);      // 1-2 campfires
          for (let i = 0; i < n; i++) buildCampfire(f, cx, cz, key, i, r);
        }
      }
      // pond: water disc + reeds
      if (f.kind === 'pond' && !pondActive.has(key)) {
        let m = pondPools.get(key);
        if (!m) {
          m = new THREE.Mesh(pondGeo, pondMat);
          m.scale.setScalar(f.r);
          m.position.set(f.x, World.groundHeight(f.x, f.z) + 0.55, f.z);
          pondPools.set(key, m);
        }
        group.add(m);
        pondActive.add(key);
        addPondReeds(f);
      }
      // grove: chinar clones from the pool
      if (f.kind === 'grove' && !chinarCells.has(key)) {
        const plan = chinarPlan(cx, cz);
        const slots = [];
        for (let i = 0; i < plan.length; i++) {
          const s = getChinarSlot();
          if (!s) break;                          // pool exhausted (12 max)
          const p = plan[i];
          s.active = true;
          s.cellKey = key;
          s.idx = i;
          s.x = p.x; s.z = p.z; s.y = p.y;
          s.spin = p.ry;
          s.obj.position.set(p.x, p.y, p.z);
          s.obj.rotation.set(0, p.ry, 0);
          s.obj.scale.setScalar(p.s);
          s.obj.visible = true;
          slots.push(s);
        }
        chinarCells.set(key, slots);              // may be empty if pool dry
      }
    }
  }

  // ====================================================== PER-FRAME UPDATE
  let v7RetriedStream = false;
  // v7: tree contact shadows — instanced dark discs under every placed
  // tree, offset opposite the sun for a soft directional read (the full
  // shadow-map pipeline was reverted: blob discs are cheap and read fine)
  let treeBlobPool = null;
  const BLOB_CAP = 600;
  function ensureBlobPool() {
    if (treeBlobPool || typeof THREE === 'undefined') return;
    const geo = new THREE.CircleGeometry(1.6, 20);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0d1608, transparent: true, opacity: 0.55,
      depthWrite: false,
    });
    treeBlobPool = new THREE.InstancedMesh(geo, mat, BLOB_CAP);
    treeBlobPool.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    treeBlobPool.frustumCulled = false;
    treeBlobPool.renderOrder = 1;
    treeBlobPool.count = 0;
    group.add(treeBlobPool);
  }
  function placeTreeBlob(x, z, s) {
    if (!treeBlobPool || treeBlobPool.count >= BLOB_CAP) return;
    const gy = World.groundHeight(x, z) + 0.045;
    // offset opposite the sun (SUN_DIR points TOWARD the sun)
    const off = s * 1.15;
    M.makeTranslation(
      x - World.SUN_DIR.x * off, gy, z - World.SUN_DIR.z * off);
    // scale via compose (translation-only matrix above): bake scale in
    const S2 = new THREE.Matrix4().makeScale(s * 1.5, 1, s * 1.5);
    M.multiply(S2);
    treeBlobPool.setMatrixAt(treeBlobPool.count++, M);
    treeBlobPool.instanceMatrix.needsUpdate = true;
  }

  function update(x, z, t, phase) {
    // v7: retry GLB tree init EVERY frame until ready (cheap check; the
    // headless/low-fps boot path may only tick a few times before the
    // GLBs parse, so timer-based retries are unreliable)
    if (!v7Ready) {
      tryInitV7();
      if (v7Ready && !v7RetriedStream) {
        v7RetriedStream = true;
        lastPropCell = null;          // force streamTrees to refill with v7
        streamTrees(x, z);
      }
    }
    // v7: advance wind-sway time on all tree part materials
    if (treePoolsV7) {
      for (const parts of Object.values(treePoolsV7)) {
        for (const im of parts) {
          if (im.material && im.material.userData.shader) {
            im.material.userData.shader.uniforms.uTime.value = t;
          }
        }
      }
    }
    tNow = t || 0;

    // phase transition: dawn spawns ripe apples (once per dawn)
    if (phase && phase !== curPhase) {
      const was = curPhase;
      curPhase = phase;
      if (phase === 'dawn' && was !== 'dawn') {
        dayCount++;
        spawnDawnApples(dayCount);
      }
    }

    streamTrees(x, z);
    streamMacro(x, z);
    pondMat.uniforms.uTime.value = tNow;

    // ---- campfire lights + flames + smoke + audio (phase aware)
    // target intensity: day 0, dusk/dawn 1.2, night 2.4
    const fireI = phase === 'night' ? 2.4 : (phase === 'dusk' || phase === 'dawn') ? 1.2 : 0;
    let nearestFire = 1e9;
    let nearest = null;
    for (const cf of campfires) {
      const target = fireI;
      cf.light.intensity += (target - cf.light.intensity) * 0.08;
      for (let i = 0; i < cf.flames.length; i++) {
        const fm = cf.flames[i];
        const fl = 0.7 + Math.sin(tNow * (9 + i * 2.3) + fm.userData.seed) * 0.18
          + Math.sin(tNow * 21.7 + fm.userData.seed * 2.7) * 0.08;
        fm.scale.set(fl * (0.8 + i * 0.12), fl, 1);
        fm.material.opacity = fireI > 0.01 ? 0.55 + fl * 0.3 : Math.max(0, 0.25 + fl * 0.2 - 0.35);
        // cheap sway
        fm.rotation.z = Math.sin(tNow * 5.1 + fm.userData.seed) * 0.08;
      }
      // smoke sprites: loop up 0.9..3.4 m, fading
      for (const sm of cf.smoke) {
        const cyc = (tNow * 0.22 + sm.userData.seed) % 1;
        const yy = 0.35 + cyc * 2.9;
        sm.position.set(Math.sin(cyc * 9 + cf.seed) * 0.22 * cyc, yy, Math.cos(cyc * 7 + cf.seed) * 0.18 * cyc);
        const sc = 0.5 + cyc * 1.6;
        sm.scale.set(sc, sc, 1);
        sm.material.opacity = fireI > 0.01 ? 0.3 * (1 - cyc) : 0.16 * (1 - cyc);
      }
      const d = Math.hypot(cf.x - x, cf.z - z);
      if (d < nearestFire) { nearestFire = d; nearest = cf; }
    }
    // crackle audio: start when the nearest fire < 12 m, vol by distance
    if (nearest && nearestFire < 12) {
      const vol = Math.max(0.1, Math.min(1, 1 - nearestFire / 14));
      if (!fireAudioOn) {
        if (audio && typeof audio.campfireStart === 'function') {
          audio.campfireStart(vol);
          fireAudioOn = true;
        }
      } else if (audio && typeof audio.campfireStart === 'function' &&
        Math.abs(vol - lastCampDist) > 0.25) {
        // audio.js has no setVol; restart is the only vol update. Rare.
        audio.campfireStop();
        audio.campfireStart(vol);
      }
      lastCampDist = vol;
    } else if (fireAudioOn) {
      if (audio && typeof audio.campfireStop === 'function') audio.campfireStop();
      fireAudioOn = false;
    }

    // ---- fallen apples: gentle bob + glow pulse
    for (const a of fallenApples) {
      const bob = Math.sin(tNow * 2.1 + a.phase) * 0.02;
      a.obj.position.y = a.y + 0.02 + Math.max(0, bob);
      a.ring.position.y = a.y + 0.02;
      a.ring.material.opacity = 0.35 + 0.2 * Math.sin(tNow * 3.1 + a.phase);
      const rs = 1 + 0.12 * Math.sin(tNow * 2.6 + a.phase);
      a.ring.scale.set(rs, 1, rs);
    }
  }

  // ---------------------------------------------------------------- public
  function appleSpots() {
    const out = [];
    for (const a of fallenApples) out.push({ x: a.x, z: a.z });
    return out;
  }

  function campfireList() {
    const out = [];
    for (const cf of campfires) out.push({ x: cf.x, z: cf.z });
    return out;
  }

  // optional: dim prop materials at night (called by game with sky state)
  function setNight(dim) {
    const d = Math.max(0, Math.min(1, dim || 0));
    if (setNight._d === d) return;
    setNight._d = d;
    const mats = [trunkMat, oakLeafMat, birchLeafMat, pineMat, plasterMat,
      roofMat, woodMat, stoneMat, hayMat, deadMat, reedMat];
    for (const m of mats) {
      if (!m.color || typeof m.color.clone !== 'function' ||
        typeof m.color.multiplyScalar !== 'function') continue;
      if (!m.userData || m.userData.baseColor === undefined) {
        m.userData = m.userData || {};
        m.userData.baseColor = m.color.clone();
      }
      m.color.copy(m.userData.baseColor).multiplyScalar(1 - 0.62 * d);
    }
  }
  setNight._d = 0;

  // initial stream around spawn (v2 called update(0,30) at construct)
  update(World.LAYOUT.spawn.x, World.LAYOUT.spawn.z, 0, 'day');

  return {
    group,
    update,
    bindTextures,
    nearestHarvestable,
    harvestablesNear,
    houseColliders: () => houseWalls,
    harvest,
    appleSpots,
    removeApple,
    campfires: campfireList,
    setNight,
    // debug/testing surface (not in the contract; harmless extras)
    _chinarSpawnCount: () => chinarSpawnCount,
    _chinarSlots: chinarSlots,
    _fallen: fallenApples,
    _appleTrees: appleTrees,
    _campfires: campfires,
  };
}

// Minimal geometry merge (positions, normals, uvs, index) without addons
// (v2, kept verbatim).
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
