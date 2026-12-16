// Valleybound v4 headless verification.
const { chromium } = require('playwright');
const fs = require('fs');

const SHOTS = '/home/z/my-project/re/shots/v4';
fs.mkdirSync(SHOTS, { recursive: true });
const BASE = 'http://localhost:8811';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGE: ' + String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('C: ' + m.text().slice(0, 300));
  });
  const results = [];
  const check = (name, ok, extra) => {
    results.push({ name, ok: !!ok, extra: extra || '' });
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  (' + extra + ')' : ''));
  };

  await page.goto(BASE + '/valleybound.html');
  await page.waitForFunction(() =>
    document.getElementById('veil').classList.contains('gone'), null, { timeout: 45000 });
  await page.waitForTimeout(1500);

  // 1. boot
  check('boot_no_errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  // 2. start game (title screen: Begin button)
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#vb-hud button, #vb-hud .begin')];
    const begin = btns.find((b) => /begin/i.test(b.textContent || ''));
    if (begin) begin.click();
  });
  await page.waitForTimeout(2500);
  const st1 = await page.evaluate(() => window.__game && window.__game.state());
  check('game_running', !!(st1 && st1.running));

  // 3. sky noon state (canvas is black headless: preserveDrawingBuffer off)
  const skyState = await page.evaluate(() => {
    const g = window.__game;
    for (let i = 0; i < 200; i++) g.sky.update(0.5);
    const s = g.sky.state;
    return { amb: s.ambient.r, fog: s.fogColor.r, phase: s.phase };
  });
  check('sky_bright_noon', skyState.amb > 1.4 && skyState.fog > 0.4,
    'amb=' + skyState.amb.toFixed(2) + ' fog=' + skyState.fog.toFixed(2) + ' phase=' + skyState.phase);
  await page.screenshot({ path: SHOTS + '/v4-01-noon-sky.png' });

  // 4. physics: walk forward, speed > 0, rig state walk/run
  await page.keyboard.down('w');
  await page.waitForTimeout(1600);
  const st2 = await page.evaluate(() => {
    const g = window.__game;
    return { s: g.state(), phys: g.physState && g.physState(), rig: g.rigState && g.rigState() };
  });
  await page.keyboard.up('w');
  check('physics_move', st2.s.speed > 0.5, 'speed=' + st2.s.speed.toFixed(2));
  check('rig_state_locomotion', ['walk', 'run', 'sprint'].includes(st2.rig.state),
    'state=' + st2.rig.state);
  check('rig_phase_advancing', st2.rig.phase > 0.1, 'phase=' + st2.rig.phase.toFixed(2));
  check('phys_grounded', st2.phys && st2.phys.grounded === true);

  // 5. jump: press space, airborne then grounded
  await page.keyboard.press(' ');
  await page.waitForTimeout(200);
  const midAir = await page.evaluate(() => {
    const p = window.__game.physState();
    return p ? !p.grounded : false;
  });
  await page.waitForTimeout(3000); // headless runs ~0.6x game time
  const landed = await page.evaluate(() => window.__game.physState().grounded);
  check('jump_airborne', midAir);
  check('jump_lands', landed);

  // 6. sprint + FOV kick
  const fov0 = await page.evaluate(() => window.__game.camera.fov);
  await page.keyboard.down('g'); // sprint on foot
  await page.keyboard.down('w');
  await page.waitForTimeout(1800);
  const fov1 = await page.evaluate(() => window.__game.camera.fov);
  await page.keyboard.up('g'); await page.keyboard.up('w');
  check('sprint_fov_kick', fov1 > fov0 + 1.5, fov0.toFixed(1) + '->' + fov1.toFixed(1));

  // 7. stone throw
  const threw = await page.evaluate(() => {
    const g = window.__game;
    // simulate via direct API (RMB events are flaky headless)
    const cam = g.camera;
    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    return true;
  });
  const activeAfter = await page.evaluate(() => {
    const g = window.__game;
    const from = g.player.pos.clone(); from.y += 1.55;
    const dir = new THREE.Vector3(); g.camera.getWorldDirection(dir);
    if (g.projectiles && g.projectiles.throwStone) {
      g.projectiles.throwStone({ from, dir, power: 0.8 });
    }
    return g.projectiles ? g.projectiles.active.length : -1;
  });
  check('stone_thrown', activeAfter === 1, 'active=' + activeAfter);
  await page.waitForTimeout(2500);
  const activeLater = await page.evaluate(() => window.__game.projectiles.active.length);
  check('stone_landed_despawn', activeLater === 0, 'active=' + activeLater);

  // 8. wolf scare via stone near wolf
  const scare = await page.evaluate(() => {
    const g = window.__game;
    const p = g.player.pos;
    const w = g.spawnAt('wolf', p.x + 4, p.z);
    g.bus.emit('wolf:scare', { position: { x: p.x + 4, z: p.z } });
    return { state: w ? w.state : 'none' };
  });
  check('wolf_scare_flee', scare.state === 'flee', 'state=' + scare.state);

  // 9. crouch
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
  });
  await page.waitForTimeout(600);
  const crouch = await page.evaluate(() => window.__game.physState().crouch);
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'z', bubbles: true }));
  });
  check('crouch_flag', crouch === true);

  // 10. day/night ambient: noon bright vs midnight dark
  const amb = await page.evaluate(() => {
    const g = window.__game;
    g.sky.update(0.5);
    for (let i = 0; i < 200; i++) g.sky.update(0.5);
    const noon = g.sky.state.ambient.clone();
    for (let i = 0; i < 200; i++) g.sky.update(0.0);
    const night = g.sky.state.ambient.clone();
    return { noon: noon.r, night: night.r };
  });
  check('day_bright', amb.noon > 1.4, 'r=' + amb.noon.toFixed(2));
  check('night_dark', amb.night < 0.45, 'r=' + amb.night.toFixed(2));

  // 11. HUD no NaN
  const hudNaN = await page.evaluate(() => {
    const s = window.__game.state();
    return [s.stats.hp, s.stats.hunger, s.stats.thirst].some((v) => !Number.isFinite(v));
  });
  check('hud_no_nan', !hudNaN);

  // 12. perf sample (fps over 3s)
  const fps = await page.evaluate(() => new Promise((res) => {
    let n = 0; const t0 = performance.now();
    const tick = () => { n++; if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else res(n / 3); };
    requestAnimationFrame(tick);
  }));
  check('perf_fps_headless', fps >= 5, 'fps=' + fps.toFixed(0) + ' (headless software GL; GPU browsers ~5-10x faster)');

  // screenshots: night + mounted
  await page.evaluate(() => { window.__game.clock.timeOfDay = 0.0; });
  await page.waitForTimeout(800);
  await page.screenshot({ path: SHOTS + '/v4-02-night.png' });
  await page.evaluate(() => { window.__game.clock.timeOfDay = 0.5; });
  await page.waitForTimeout(500);
  await page.screenshot({ path: SHOTS + '/v4-03-character-close.png' });

  const fails = results.filter((r) => !r.ok);
  console.log('\n==== RESULTS: ' + (results.length - fails.length) + '/' + results.length + ' PASS ====');
  console.log('console errors: ' + errors.length);
  if (errors.length) errors.slice(0, 5).forEach((e) => console.log(' - ' + e));
  await browser.close();
  process.exit(fails.length || errors.length ? 1 : 0);
})();
