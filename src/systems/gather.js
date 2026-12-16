// ---------------------------------------------------------------------------
// systems/gather.js — v5 resource gathering + base building.
//
// GATHER: hold E near a tree/rock (props.nearestHarvestable) to swing.
// Each swing plays chop/mine SFX + dust VFX; hp reaches 0 -> +wood/+stone
// and the instance is hidden. Inventory: { wood, stone } capped at 99.
//
// BUILD: B toggles build mode. Q/E cycle pieces (foundation, wall, fence,
// campfire, torch post). A ghost preview sits 3 m ahead of the player
// (grid-snapped, ground-following, green when affordable + clear, red when
// not). Left-click or E places it: cost is deducted, a real mesh joins the
// buildGroup (with a simple AABB pushed into the player's collision set
// via the World.solidBoxes list), and a hammer sound plays.
//
// Campfires/torch posts are light sources at night (PointLight) and the
// campfire keeps wolves away (registry reads buildLights via the bus).
//
// Plain script style: THREE, World, props, input, audio (via game wiring)
// are injected through the opts object. No imports.
//
// API: createGather({ props, input, audio, vfx, bus, scene }) -> {
//   update(dt, playerPos, playerHeading, phase),
//   action(),            // E pressed: swing or place depending on mode
//   toggleBuild(),       // B pressed
//   cycle(dir),          // Q/E in build mode
//   get inventory() -> { wood, stone },
//   get buildMode() -> bool,
//   get prompt() -> string,
//   group,               // add to scene
//   builds,              // placed pieces (read-only)
// }
// ---------------------------------------------------------------------------

function createGather(opts) {
  const o = opts || {};
  const props = o.props;
  const input = o.input;
  const audio = o.audio;
  const vfx = o.vfx;
  const bus = o.bus;
  const scene = o.scene;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

  // ------------------------------------------------------------- inventory
  const inv = { wood: 0, stone: 0 };
  const CAP_RES = 99;

  // ------------------------------------------------------------- gathering
  const SWING_CD = 0.55;              // seconds between swings
  const RANGE = 2.8;                  // reach of a swing (m)
  let swingT = 0;                     // cooldown timer
  let target = null;                  // current harvestable under aim

  // ------------------------------------------------------------- building
  const PIECES = [
    { id: 'foundation', name: 'Foundation', cost: { wood: 2, stone: 1 },
      size: [2.4, 0.3, 2.4], color: 0x9c8a6e },
    { id: 'wall', name: 'Wall', cost: { wood: 3 },
      size: [2.4, 1.8, 0.28], color: 0xb09468 },
    { id: 'fence', name: 'Fence', cost: { wood: 1 },
      size: [1.6, 1.0, 0.16], color: 0x8a7248 },
    { id: 'campfire', name: 'Campfire', cost: { wood: 2, stone: 2 },
      size: [1.0, 0.5, 1.0], color: 0x6e5a44, light: true },
    { id: 'torch', name: 'Torch post', cost: { wood: 1, stone: 1 },
      size: [0.3, 1.7, 0.3], color: 0x6e5a44, light: true },
  ];
  let buildMode = false;
  let pieceIdx = 0;
  const group = new THREE.Group();    // placed pieces live here
  const builds = [];                  // { id, piece, mesh, x, y, z, ry, aabb }
  const GRID = 0.8;                   // snap grid (m)

  // ghost preview
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0x44ff88, transparent: true, opacity: 0.4, depthWrite: false,
  });
  const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), ghostMat);
  ghost.visible = false;
  scene.add(ghost);

  // shared placed-piece material (lit Lambert so day/night applies)
  const pieceMat = new THREE.MeshLambertMaterial({ color: 0xffffff });

  // night lights for campfire/torch pieces
  const lights = [];

  function canAfford(piece) {
    return (inv.wood >= (piece.cost.wood || 0)) && (inv.stone >= (piece.cost.stone || 0));
  }

  function pay(piece) {
    inv.wood = clamp(inv.wood - (piece.cost.wood || 0), 0, CAP_RES);
    inv.stone = clamp(inv.stone - (piece.cost.stone || 0), 0, CAP_RES);
  }

  // snap to grid, follow ground
  const GPOS = new THREE.Vector3();
  function ghostPos(playerPos, heading) {
    const d = 3.0;
    const x = Math.round((playerPos.x + Math.sin(heading) * d) / GRID) * GRID;
    const z = Math.round((playerPos.z + Math.cos(heading) * d) / GRID) * GRID;
    const y = World.groundHeight(x, z);
    GPOS.set(x, y, z);
    return GPOS;
  }

  function overlaps(x, z, halfW, halfD) {
    for (const b of builds) {
      const dx = Math.abs(b.x - x), dz = Math.abs(b.z - z);
      const hw = halfW + b.piece.size[0] / 2, hd = halfD + b.piece.size[2] / 2;
      if (dx < hw && dz < hd) return true;
    }
    return false;
  }

  function placePiece(playerPos, heading) {
    const piece = PIECES[pieceIdx];
    if (!canAfford(piece)) {
      if (audio && typeof audio.S === 'function') audio.S('unlock');  // deny click
      return false;
    }
    const p = ghostPos(playerPos, heading);
    if (overlaps(p.x, p.z, piece.size[0] / 2, piece.size[2] / 2)) {
      if (audio && typeof audio.S === 'function') audio.S('unlock');
      return false;
    }
    pay(piece);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...piece.size), pieceMat.clone());
    mesh.material.color.setHex(piece.color);
    mesh.position.set(p.x, p.y + piece.size[1] / 2, p.z);
    mesh.rotation.y = Math.round(heading / (Math.PI / 2)) * (Math.PI / 2);
    group.add(mesh);
    const rec = {
      id: piece.id, piece, mesh,
      x: p.x, y: p.y, z: p.z, ry: mesh.rotation.y,
      aabb: { minX: p.x - piece.size[0] / 2, maxX: p.x + piece.size[0] / 2,
              minZ: p.z - piece.size[2] / 2, maxZ: p.z + piece.size[2] / 2 },
    };
    builds.push(rec);
    // v5 collision: walls/fences/torch posts register a physics sphere
    // collider through the player's controller (foundations are 0.3 m
    // walk-over slabs, campfires burn low). rec.colliderId enables pickup
    // later; radius from the larger horizontal half-extent.
    if (o.player && typeof o.player.addCollider === 'function' &&
        (piece.id === 'wall' || piece.id === 'fence' || piece.id === 'torch')) {
      rec.colliderId = o.player.addCollider(
        new THREE.Vector3(p.x, p.y + piece.size[1] / 2, p.z),
        Math.max(piece.size[0], piece.size[2]) / 2 + 0.1);
    }
    // light emitters
    if (piece.light) {
      const warm = piece.id === 'campfire' ? 0xff9040 : 0xffb050;
      const L = new THREE.PointLight(warm, piece.id === 'campfire' ? 1.6 : 0.9,
        piece.id === 'campfire' ? 22 : 12);
      L.position.set(p.x, p.y + (piece.id === 'campfire' ? 0.8 : 1.9), p.z);
      group.add(L);
      lights.push({ L, rec, flicker: Math.random() * 10 });
      if (piece.id === 'campfire' && audio && typeof audio.S === 'function') {
        audio.S('fire', true, 0.35);
      }
    }
    if (audio && typeof audio.S === 'function') audio.S('build');
    if (bus && typeof bus.emit === 'function') bus.emit('build:placed', { id: piece.id });
    return true;
  }

  // ------------------------------------------------------------- actions
  function action(playerPos, heading) {
    if (buildMode) return placePiece(playerPos, heading);
    if (swingT > 0) return false;
    if (!target) return false;
    swingT = SWING_CD;
    const res = props.harvest(target);
    if (audio && typeof audio.S === 'function') {
      audio.S(target.kind === 'rock' ? 'mine' : 'chop');
    }
    if (vfx && typeof vfx.puffDust === 'function') {
      vfx.puffDust(target.x, World.groundHeight(target.x, target.z) + 0.6, target.z, 0.3);
    }
    if (res && res.depleted) {
      if (res.kind === 'rock') inv.stone = clamp(inv.stone + 3, 0, CAP_RES);
      else if (res.kind === 'deadwood') inv.wood = clamp(inv.wood + 2, 0, CAP_RES);
      else inv.wood = clamp(inv.wood + 3, 0, CAP_RES);
      if (bus && typeof bus.emit === 'function') {
        bus.emit('gather:depleted', { kind: res.kind,
          wood: inv.wood, stone: inv.stone });
      }
    }
    return true;
  }

  function toggleBuild() {
    buildMode = !buildMode;
    ghost.visible = false;
    return buildMode;
  }

  function cycle(dir) {
    if (!buildMode) return PIECES[pieceIdx].name;
    pieceIdx = (pieceIdx + (dir > 0 ? 1 : PIECES.length - 1)) % PIECES.length;
    return PIECES[pieceIdx].name;
  }

  // ------------------------------------------------------------- update
  let prompt = '';
  function update(dt, playerPos, heading, phase) {
    swingT = Math.max(0, swingT - Math.max(0, dt));

    // aim target for gathering (only when not building)
    target = null;
    if (!buildMode && props && typeof props.nearestHarvestable === 'function') {
      target = props.nearestHarvestable(playerPos, RANGE);
    }

    // ghost preview
    if (buildMode) {
      const piece = PIECES[pieceIdx];
      const p = ghostPos(playerPos, heading);
      ghost.visible = true;
      ghost.scale.set(piece.size[0], piece.size[1], piece.size[2]);
      ghost.position.set(p.x, p.y + piece.size[1] / 2, p.z);
      ghost.rotation.y = Math.round(heading / (Math.PI / 2)) * (Math.PI / 2);
      const okPlace = canAfford(piece) &&
        !overlaps(p.x, p.z, piece.size[0] / 2, piece.size[2] / 2);
      ghostMat.color.setHex(okPlace ? 0x44ff88 : 0xff4444);
      prompt = okPlace
        ? ('[B] Build: ' + piece.name + ' — wood ' + (piece.cost.wood || 0)
           + ' / stone ' + (piece.cost.stone || 0) + ' — [E] place, [Q] next')
        : ('[B] ' + piece.name + ': ' +
           (canAfford(piece) ? 'blocked' : 'not enough materials'));
    } else if (target) {
      const what = target.kind === 'rock' ? 'mine rock'
        : target.kind === 'deadwood' ? 'break deadwood' : 'chop tree';
      prompt = 'Press E to ' + what + ' (' + target.hp + ')';
    } else {
      prompt = '';
    }

    // flicker build lights
    const tNow = performance.now() / 1000;
    for (const l of lights) {
      l.L.intensity = (l.rec.piece.id === 'campfire' ? 1.6 : 0.9) *
        (0.85 + 0.15 * Math.sin(tNow * 9 + l.flicker));
    }
    void phase;
  }

  function setPlayer(p) { o.player = p; }

  return {
    update, action, toggleBuild, cycle, setPlayer,
    group, builds, ghost,
    get inventory() { return { wood: inv.wood, stone: inv.stone }; },
    get buildMode() { return buildMode; },
    get hasTarget() { return !!target; },
    get prompt() { return prompt; },
  };
}
