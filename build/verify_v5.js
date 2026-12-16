const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errs = [];
  const fails = [];
  const passes = [];
  const check = (name, cond, extra) => {
    if (cond) passes.push(name + (extra ? `  (${extra})` : ''));
    else fails.push(name + (extra ? `  (${extra})` : ''));
  };
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 150)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('C: ' + m.text().slice(0, 150)); });

  await page.goto('http://localhost:8811/valleybound.html', { waitUntil: 'networkidle' });
  const gone = await page.waitForFunction(() =>
    document.getElementById('veil').classList.contains('gone'), null, { timeout: 60000 }).then(() => true).catch(() => false);
  check('boot_no_errors', gone && errs.length === 0);
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#vb-hud button, #vb-hud .begin')];
    const begin = btns.find((b) => /begin/i.test(b.textContent || ''));
    if (begin) begin.click();
  });
  await page.waitForTimeout(6000);

  // --- v5: sfx layer
  const sfxInfo = await page.evaluate(() => {
    const s = window.__game.sfx;
    return { ready: s.ready, loaded: s.loaded };
  });
  check('sfx_decoded', sfxInfo.ready && sfxInfo.loaded === 17, `buffers=${sfxInfo.loaded}`);

  // --- v5: facing (visor forward dot)
  const facing = await page.evaluate(() => {
    const g = window.__game;
    const rig = g.player.charRig;
    let visor = null, head = null;
    rig.group.traverse((o) => {
      if (o.isSkinnedMesh && (o.name || '').indexOf('visor') >= 0) visor = o;
      if ((o.name || '').endsWith('Head') && !head) head = o;
    });
    g.scene.updateMatrixWorld(true);
    const vp = visor.getWorldPosition(new THREE.Vector3());
    const hp = head.getWorldPosition(new THREE.Vector3());
    const fwd = vp.clone().sub(hp); fwd.y = 0; fwd.normalize();
    const h = g.player.state.heading;
    const mov = new THREE.Vector3(Math.sin(h), 0, Math.cos(h));
    return +fwd.dot(mov).toFixed(2);
  });
  check('character_facing', facing > 0.5, `dot=${facing}`);

  // --- v5: wild horses
  const wl = await page.evaluate(() => {
    const g = window.__game;
    const w = g.wildlife;
    const p = g.player.pos;
    const nearest = Math.min(...w.horses.map((h) => Math.hypot(h.x - p.x, h.z - p.z)), 9999);
    return { count: w.horses.length, nearest: Math.round(nearest) };
  });
  check('wild_horses_spawned', wl.count >= 4, `n=${wl.count}`);
  check('wild_horse_nearby', wl.nearest < 120, `${wl.nearest}m`);

  // --- v5: gather flow (chop a tree fully)
  const gatherRes = await page.evaluate(() => {
    const g = window.__game;
    const p = g.player.pos;
    const t = g.props.nearestHarvestable(p, 300);
    if (!t) return { err: 'no tree' };
    g.player.state.x = t.x + 1.5; g.player.state.z = t.z + 1.5;
    g.player.pos.set(t.x + 1.5, 0, t.z + 1.5);
    let swings = 0;
    while (swings < 6) {
      g.gather.update(0.7, g.player.pos, 0, 'day');
      if (!g.gather.action(g.player.pos, 0)) break;
      swings++;
    }
    return { wood: g.gather.inventory.wood, swings, kind: t.kind };
  });
  check('gather_chop_tree', !gatherRes.err && gatherRes.wood >= 3, `wood=${gatherRes.wood}, swings=${gatherRes.swings}`);

  // --- v5: build flow (place a fence with the wood)
  const buildRes = await page.evaluate(() => {
    const g = window.__game;
    const gath = g.gather;
    // move to an open spot so the ghost ahead is clear of the chopped tree
    g.player.state.x += 6; g.player.pos.set(g.player.state.x, 0, g.player.state.z);
    for (let i = 0; i < 3; i++) {
      const t = g.props.nearestHarvestable(g.player.pos, 6);
      if (!t) break;
      g.player.state.x += 4; g.player.pos.set(g.player.state.x, 0, g.player.state.z);
    }
    gath.toggleBuild();          // on
    gath.cycle(1); gath.cycle(1);   // fence (idx 2)
    gath.update(0.1, g.player.pos, 0, 'day');
    const ok = gath.action(g.player.pos, 0);
    gath.toggleBuild();          // off
    return { placed: ok, builds: gath.builds.map((b) => b.id), inv: gath.inventory };
  });
  check('build_place_fence', buildRes.placed, JSON.stringify(buildRes.builds));

  // --- v5: whistle calls a wild horse
  const whistle = await page.evaluate(() => {
    const g = window.__game;
    const ok = g.wildlife.callHorse(g.player.pos);
    const called = g.wildlife.horses.find((h) => h.state === 'called');
    return { ok, called: !!called };
  });
  check('whistle_calls_horse', whistle.ok && whistle.called);

  // --- v5: wolves wake and react
  const wolf = await page.evaluate(() => {
    const g = window.__game;
    const p = g.player.pos;
    const w = g.spawnAt('wolf', p.x + 10, p.z + 10);
    if (!w) return { spawned: false };
    for (let i = 0; i < 30; i++) {
      g.registry.update(0.2, i * 0.2, g.player.pos, 0, 0.5, 'day', false);
    }
    return { spawned: true, state: w.state, moving: w.state !== 'sleep' };
  });
  check('wolf_ai_active', wolf.spawned && wolf.moving, wolf.state);

  // --- regression: basic movement + HUD
  await page.keyboard.down('w');
  await page.waitForTimeout(1500);
  await page.keyboard.up('w');
  const move = await page.evaluate(() => {
    const g = window.__game;
    return { speed: +g.state().speed.toFixed(2), running: g.state().running };
  });
  check('movement_regression', move.running && move.speed > 0.5, `speed=${move.speed}`);

  const hudRes = await page.evaluate(() => ({
    wood: document.getElementById('vb-wood') ? document.getElementById('vb-wood').textContent : '?',
    resPanel: !!document.getElementById('vb-res'),
  }));
  check('hud_resources', hudRes.resPanel && parseInt(hudRes.wood) >= 2, `wood=${hudRes.wood}`);

  console.log('---- RESULTS ----');
  for (const p of passes) console.log('PASS  ' + p);
  for (const f of fails) console.log('FAIL  ' + f);
  console.log(`---- ${passes.length}/${passes.length + fails.length} PASS ----`);
  console.log('page errors:', errs.length ? errs : 'none');
  await browser.close();
  process.exit(fails.length ? 1 : 0);
})();
