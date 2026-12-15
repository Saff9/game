import * as THREE from './three.module.js';
import { createHorseAnimator } from './horse-motion.js';
import { createRider } from './rider.js';
import { createVFX } from './vfx.js';
import { createAudio } from './audio.js';
import { createGrass } from './grass.js';
import {
  SUN, LAYOUT, MACRO, groundHeight, groundNormal, pathFactor,
  buildWorldAssets, createTerrain, buildSky, cellFeature, forestDensity,
} from './world.js';
import { createTrees, createHamlets, createPonds } from './props.js';
import { createCreatures } from './creatures.js';
import { ensureSeamless } from './textures.js';

// ---------------------------------------------------------------------------
// The game: the real 95k-vertex horse in an infinite streaming world.
//
// The horse keeps its EXACT premium look: the wasm pose pipeline computes
// per-vertex illumination (ambient / sun glint / sky bounce / ground bounce)
// every frame for the actual camera, exactly like the original viewer, and
// the coat shader picks Bay / Black / Chestnut / Grey (1-4 keys or picker).
//
// Controls: W/S speed, A/D turn, Space jump, H whinny, C camera, M mute,
// 1-4 coat, R reset. Collect 20 apples as fast as you can.
// ---------------------------------------------------------------------------

const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

const GAIT_SPEED = { idle: 0, walk: 1.72, trot: 3.8, canter: 6.4 };
const GAIT_LABEL = { idle: 'Stand', walk: 'Walk', trot: 'Trot', canter: 'Canter' };
export const COATS = [
  { name: 'Bay', css: '#7a4a21' },
  { name: 'Black', css: '#26221f' },
  { name: 'Chestnut', css: '#8f3d16' },
  { name: 'Grey', css: '#b8b6b1' },
];

// soft blob shadow sprite
function blobShadowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(20,14,10,0.42)');
  g.addColorStop(0.5, 'rgba(20,14,10,0.25)');
  g.addColorStop(1, 'rgba(20,14,10,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export function createGame(model, horseMaterial, pipeline, panoImg, EMBED, renderer) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 520);
  const audio = createAudio();
  const vfx = createVFX();

  // ---- assets -------------------------------------------------------------
  const T = buildWorldAssets(EMBED);
  for (const name of ['grass', 'dirt', 'bark', 'plaster', 'roof', 'wood', 'stone', 'hay']) {
    if (T[name] && T[name].image) {
      T[name].image = ensureSeamless(T[name].image, 0.1);
      T[name].needsUpdate = true;
    }
  }

  const panoTexture = new THREE.Texture(panoImg);
  panoTexture.wrapS = THREE.RepeatWrapping;
  panoTexture.needsUpdate = true;

  // ---- lights (for rider/props/apples; the horse uses baked wasm light) --
  scene.add(new THREE.AmbientLight(0xdfe8f0, 2.0));
  const sun = new THREE.DirectionalLight(0xfff3e0, 2.6);
  sun.position.copy(SUN).multiplyScalar(120);
  scene.add(sun);
  const sun2 = new THREE.DirectionalLight(0xcfe0ef, 0.8);
  sun2.position.set(-SUN.x * 80, 60, -SUN.z * 80);
  scene.add(sun2);

  // ---- world ---------------------------------------------------------------
  const sky = buildSky(panoTexture);
  scene.add(sky);
  const terrain = createTerrain(T);
  scene.add(terrain.group);
  const trees = createTrees(T);
  scene.add(trees.group);
  const hamlets = createHamlets(T);
  scene.add(hamlets.group);
  const ponds = createPonds();
  scene.add(ponds.group);
  const grass = createGrass(T);
  scene.add(grass.mesh);
  const creatures = createCreatures(T, audio);
  scene.add(creatures.group);

  // ---- horse + rider ---------------------------------------------------------
  const rig = model.rig;
  const horseRoot = new THREE.Group();
  scene.add(horseRoot);
  if (rig.mesh.parent) rig.mesh.parent.remove(rig.mesh);
  horseRoot.add(rig.mesh);
  if (horseMaterial) rig.mesh.material = horseMaterial;
  const animator = createHorseAnimator(rig);
  // illumination attribute from the wasm pipeline (exact premium look)
  let lights = null;

  const rider = createRider(T);
  const saddle = new THREE.Group();
  saddle.position.set(0, 1.32, -0.32);
  rig.mesh.add(saddle);
  saddle.add(rider.group);
  rider.group.position.set(0, 0.06, 0.02);

  // blob shadow under the horse
  const shadowTex = blobShadowTexture();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex, transparent: true, depthWrite: false,
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 3.4), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 1;
  scene.add(shadow);

  // ---- apples: 20 live targets around the rider, respawned when collected -
  const APPLE_N = 20;
  const rngS = (seed) => { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0), s / 4294967296); };
  const arand = rngS(777);
  const appleGeo = new THREE.SphereGeometry(0.16, 16, 12);
  appleGeo.translate(0, 0.16, 0);
  const appleMat = new THREE.MeshLambertMaterial({ map: T.apple, color: 0xd8543a });
  const apples = new THREE.InstancedMesh(appleGeo, appleMat, APPLE_N);
  apples.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  apples.frustumCulled = false;
  scene.add(apples);
  const stemGeo = new THREE.CylinderGeometry(0.012, 0.018, 0.08, 5);
  const stems = new THREE.InstancedMesh(stemGeo, new THREE.MeshLambertMaterial({ color: 0x4a3520 }), APPLE_N);
  stems.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  stems.frustumCulled = false;
  scene.add(stems);
  // beacon: vertical light shaft over the nearest apple
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.3, 0.55, 26, 12, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0xffe6a3, transparent: true, opacity: 0.16, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }),
  );
  beacon.renderOrder = 4;
  scene.add(beacon);

  const applePos = [];    // world positions of live apples
  function spawnApple(i, x, z) {
    applePos[i] = { x, z, y: groundHeight(x, z) + 0.02, born: performance.now() / 1000 };
  }
  function scatterApples(cx, cz) {
    for (let i = 0; i < APPLE_N; i++) {
      const a = arand() * Math.PI * 2;
      const r = 26 + arand() * 92;
      let x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      const f = cellFeature(Math.floor(x / MACRO), Math.floor(z / MACRO));
      if (f.kind === 'pond' && Math.hypot(x - f.x, z - f.z) < f.r + 3) {
        x = f.x + (f.r + 8) * Math.sign(x - f.x || 1);
      }
      if (pathFactor(x, z) > 0.3) {
        x += 4.5 * Math.sign(x - cx || 1);
      }
      spawnApple(i, x, z);
    }
  }
  scatterApples(LAYOUT.spawn.x, LAYOUT.spawn.z);

  // ---- state ----------------------------------------------------------------
  const S = {
    phase: 'title', coat: 0,
    heading: Math.PI,
    speed: 0,
    targetGait: 'idle',
    x: LAYOUT.spawn.x, z: LAYOUT.spawn.z,
    jumpT: -1,
    apples: 0,
    time: 0,
    best: Number(localStorage.getItem('equus_best') || 0) || null,
    camMode: 0,
    muted: false,
    odometer: 0,
  };
  if (horseMaterial) horseMaterial.uniforms.coat.value = S.coat;
  if (horseMaterial) horseMaterial.uniforms.setting.value = 0;

  const keys = Object.create(null);
  const touch = { ax: 0, at: 0, jump: false };

  // ---- input -----------------------------------------------------------------
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    keys[k] = true;
    if (k === ' ') e.preventDefault();
    if (k === 'h') audio.whinny();
    if (k === 'm') { S.muted = !S.muted; audio.setMuted(S.muted); updateHUD(); }
    if (k === 'c') { S.camMode = (S.camMode + 1) % 3; toast('Camera: ' + ['Follow', 'Side', 'Cinematic'][S.camMode]); }
    if (k === 'r' && S.phase === 'riding') resetRun();
    if (k >= '1' && k <= '4') setCoat(Number(k) - 1);
  });
  addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });

  function setCoat(i) {
    S.coat = i;
    if (horseMaterial) horseMaterial.uniforms.coat.value = i;
    document.querySelectorAll('#coats button').forEach((b, bi) => b.classList.toggle('on', bi === i));
    toast('Coat: ' + COATS[i].name);
  }

  // ---- hoof audio + dust --------------------------------------------------
  const prevContacts = {};
  function hoofSounds(diag) {
    const surface = pathFactor(S.x, S.z) > 0.5 ? 1 : 0;
    for (const [leg, down] of Object.entries(diag.contacts)) {
      if (down && !prevContacts[leg] && S.speed > 0.3) {
        const gait = animator.getState().gait;
        const strength = gait === 'canter' ? 1.0 : gait === 'trot' ? 0.85 : 0.55;
        audio.hoof(strength * clamp(S.speed / 6, 0.4, 1.1), surface);
        if (surface && S.speed > 2.5) {
          const f = diag.feet[leg];
          if (f) vfx.puffDust(S.x + f.x, groundHeight(S.x + f.x, S.z + f.z), S.z + f.z, clamp(S.speed / 6, 0, 1));
        }
      }
      prevContacts[leg] = down;
    }
  }

  // ---- camera ---------------------------------------------------------------
  const camPos = new THREE.Vector3(0, 3, 40);
  const camLook = new THREE.Vector3();
  function updateCamera(dt) {
    const speedN = clamp(S.speed / GAIT_SPEED.canter, 0, 1);
    const hd = S.heading;
    let want, look;
    const gy = groundHeight(S.x, S.z);
    if (S.camMode === 0) {
      const d = 5.2 + speedN * 1.8;
      want = new THREE.Vector3(S.x - Math.sin(hd) * d, gy + 2.1 + speedN * 0.35, S.z - Math.cos(hd) * d);
      look = new THREE.Vector3(S.x + Math.sin(hd) * 2.2, gy + 1.55, S.z + Math.cos(hd) * 2.2);
    } else if (S.camMode === 1) {
      want = new THREE.Vector3(S.x + Math.cos(hd) * 6.5, gy + 1.7, S.z - Math.sin(hd) * 6.5);
      look = new THREE.Vector3(S.x, gy + 1.4, S.z);
    } else {
      const t = (performance.now() / 1000) * 0.15;
      want = new THREE.Vector3(S.x + Math.sin(t) * 9, gy + 2.6, S.z + Math.cos(t) * 9);
      look = new THREE.Vector3(S.x, gy + 1.3, S.z);
    }
    camPos.lerp(want, 1 - Math.exp(-dt * (S.camMode === 2 ? 2.2 : 6.5)));
    camLook.lerp(look, 1 - Math.exp(-dt * 8));
    // keep the camera above the terrain
    const camGround = groundHeight(camPos.x, camPos.z) + 0.65;
    if (camPos.y < camGround) camPos.y = camGround;
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    camera.fov = 55 + speedN * 9;
    camera.updateProjectionMatrix();
    // sky follows so it never clips
    sky.position.set(camPos.x, 0, camPos.z);
  }

  // ---- apple pickup ----------------------------------------------------------
  const mTmp = new THREE.Matrix4(), qTmp = new THREE.Quaternion(), vTmp = new THREE.Vector3(),
    sTmp = new THREE.Vector3();
  function updateApples(t) {
    let nearest = null, nd = 1e9;
    for (let i = 0; i < APPLE_N; i++) {
      const p = applePos[i];
      const dx = p.x - S.x, dz = p.z - S.z;
      const d = Math.hypot(dx, dz);
      if (d < nd) { nd = d; nearest = p; }
      const bob = Math.sin(t * 2.2 + i * 1.7) * 0.05;
      const spin = t * 0.8 + i;
      qTmp.setFromEuler(new THREE.Euler(0, spin, 0));
      mTmp.compose(vTmp.set(p.x, p.y + bob, p.z), qTmp, sTmp.set(1, 1, 1));
      apples.setMatrixAt(i, mTmp);
      mTmp.compose(vTmp.set(p.x, p.y + bob + 0.16, p.z), qTmp, sTmp.set(1, 1, 1));
      stems.setMatrixAt(i, mTmp);
      if (S.phase === 'riding' && d < 1.35) {
        audio.chime(S.apples - 1);
        vfx.burst(p.x, p.y + 0.3, p.z);
        S.apples++;
        updateHUD();
        // respawn far away: the run stays infinite
        const a = arand() * Math.PI * 2;
        const r = 70 + arand() * 60;
        spawnApple(i, S.x + Math.cos(a) * r, S.z + Math.sin(a) * r);
        if (S.apples >= 20) finish();
      }
    }
    apples.instanceMatrix.needsUpdate = true;
    stems.instanceMatrix.needsUpdate = true;
    if (nearest) {
      beacon.position.set(nearest.x, groundHeight(nearest.x, nearest.z) + 13, nearest.z);
      beacon.material.opacity = 0.10 + 0.05 * Math.sin(t * 2.0);
    }
  }

  // ---- run control -------------------------------------------------------------
  function startRun() {
    S.phase = 'riding';
    S.time = 0;
    S.apples = 0;
    S.x = LAYOUT.spawn.x; S.z = LAYOUT.spawn.z;
    S.heading = Math.PI;
    S.speed = 0;
    scatterApples(S.x, S.z);
    audio.ensure();
    audio.resume();
    hideTitle();
    updateHUD();
  }
  function resetRun() {
    S.time = 0; S.apples = 0; S.speed = 0;
    S.x = LAYOUT.spawn.x; S.z = LAYOUT.spawn.z; S.heading = Math.PI;
    scatterApples(S.x, S.z);
    toast('Run reset');
    updateHUD();
  }
  function finish() {
    S.phase = 'finished';
    audio.fanfare();
    audio.whinny();
    if (!S.best || S.time < S.best) {
      S.best = S.time;
      localStorage.setItem('equus_best', String(S.time));
    }
    $('finish-time').textContent = S.time.toFixed(1) + 's';
    $('finish-best').textContent = S.best ? S.best.toFixed(1) + 's' : '—';
    $('finish').classList.remove('gone');
    updateHUD();
  }

  // ---- main update --------------------------------------------------------------
  let lastT = performance.now();
  function tick() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    const t = now / 1000;

    if (S.phase === 'riding') S.time += dt;

    let fwd = 0, turn = 0;
    if (S.phase === 'riding') {
      fwd = (keys['w'] ? 1 : 0) - (keys['s'] ? 1 : 0) + touch.at;
      turn = (keys['a'] ? 1 : 0) - (keys['d'] ? 1 : 0) + touch.ax;
      fwd = clamp(fwd, -1, 1);
      turn = clamp(turn, -1, 1);
    }
    let want = 'idle';
    if (fwd > 0.05) want = fwd > 0.62 ? 'canter' : fwd > 0.3 ? 'trot' : 'walk';
    else if (fwd < -0.05) want = 'walk';
    if (want !== S.targetGait) {
      S.targetGait = want;
      animator.setGait(want);
    }
    let cruise = GAIT_SPEED[S.targetGait] ?? 0;
    if (!Number.isFinite(cruise)) cruise = 0;
    cruise *= fwd < 0 ? 0.45 : 1;
    S.speed = lerp(S.speed, cruise, 1 - Math.exp(-dt * 1.6));
    if (!Number.isFinite(S.speed)) S.speed = 0;

    const wantJump = (keys[' '] || touch.jump) && S.jumpT < 0 && S.phase === 'riding' && S.speed > 2;
    if (wantJump) { S.jumpT = 0; audio.whoosh(true); }
    let jumpY = 0;
    if (S.jumpT >= 0) {
      S.jumpT += dt;
      const J = 0.62;
      const u = S.jumpT / J;
      if (u >= 1) { S.jumpT = -1; audio.whoosh(false); }
      else jumpY = Math.sin(u * Math.PI) * 0.55;
    }

    const turnRate = 1.9 - clamp(S.speed / 6.4, 0, 1) * 1.1;
    S.heading += turn * turnRate * dt * (S.speed > 0.2 ? 1 : 0.25);

    const nx = S.x + Math.sin(S.heading) * S.speed * dt;
    const nz = S.z + Math.cos(S.heading) * S.speed * dt;
    S.odometer += Math.hypot(nx - S.x, nz - S.z);
    S.x = nx; S.z = nz;      // infinite: no bounds

    const gy = groundHeight(S.x, S.z);
    horseRoot.position.set(S.x, gy + jumpY, S.z);
    horseRoot.rotation.y = S.heading;
    const n = groundNormal(S.x, S.z);
    const slopePitch = Math.atan2(
      n.x * Math.sin(S.heading) + n.z * Math.cos(S.heading), n.y,
    );
    horseRoot.rotation.x = slopePitch * 0.7 + (S.jumpT >= 0 ? -0.18 : 0);

    // animate + premium lighting via the wasm pipeline
    const diag = animator.update(dt) ? animator.getState() : null;
    if (diag) hoofSounds(diag);
    if (pipeline) {
      pipeline.update(1, 1, camera, 0);
      const lightData = pipeline.lights();
      if (!lights) {
        lights = new THREE.InterleavedBuffer(lightData, 10).setUsage(THREE.DynamicDrawUsage);
        model.geometry.setAttribute('illumination', new THREE.InterleavedBufferAttribute(lights, 4, 6));
      } else {
        lights.array = lightData;
        lights.needsUpdate = true;
      }
    }

    const speedN = clamp(S.speed / GAIT_SPEED.canter, 0, 1);
    rider.update(dt, speedN, (S.speed - cruise) * 0.2, Math.sin(t * 8) * 0.004 * speedN, turn);

    // blob shadow tracks the horse
    shadow.position.set(S.x, gy + 0.03, S.z);
    shadow.rotation.z = -S.heading;
    const sh = 1 - clamp(jumpY / 0.55, 0, 1) * 0.55;
    shadowMat.opacity = 0.9 * sh;

    // streaming systems
    terrain.update(S.x, S.z);
    trees.update(S.x, S.z);
    hamlets.update(S.x, S.z);
    ponds.update(S.x, S.z, t);
    grass.update(S.x, S.z, t);
    creatures.update(t, dt, S.x, S.z, S.speed);
    vfx.update(dt);
    updateApples(t);
    audio.setWind(speedN);
    updateCamera(dt);
    updateHUDTimer();

    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }

  // ---- HUD ---------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  function updateHUD() {
    $('hud-apples').textContent = S.apples + ' / 20';
    $('hud-gait').textContent = GAIT_LABEL[S.targetGait];
    $('hud-best').textContent = S.best ? S.best.toFixed(1) + 's' : '—';
    $('hud-mute').setAttribute('aria-pressed', String(S.muted));
  }
  let lastHudSec = -1;
  function updateHUDTimer() {
    const sec = Math.floor(S.time * 10);
    if (sec !== lastHudSec) {
      lastHudSec = sec;
      $('hud-time').textContent = S.time.toFixed(1) + 's';
    }
  }
  let toastId;
  function toast(msg) {
    $('toast').textContent = msg;
    $('toast').hidden = false;
    clearTimeout(toastId);
    toastId = setTimeout(() => { $('toast').hidden = true; }, 1500);
  }
  function hideTitle() { $('title').classList.add('gone'); }

  // ---- minimap (dynamic, follows the horse) ---------------------------------
  const mm = $('minimap');
  const MM_RANGE = 140;      // metres shown
  function drawMinimap() {
    const x = mm.getContext('2d');
    const w = mm.width, h = mm.height;
    x.clearRect(0, 0, w, h);
    x.fillStyle = 'rgba(28,34,26,0.78)';
    x.fillRect(0, 0, w, h);
    const toPx = (wx, wz) => [
      (wx - S.x) / MM_RANGE * w + w / 2,
      (wz - S.z) / MM_RANGE * h + h / 2,
    ];
    // feature hints from surrounding macro cells
    const ccx = Math.floor(S.x / MACRO), ccz = Math.floor(S.z / MACRO);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const f = cellFeature(ccx + i, ccz + j);
        if (f.kind === 'pond') {
          const [px, py] = toPx(f.x, f.z);
          x.fillStyle = '#3d5a63';
          x.beginPath(); x.arc(px, py, (f.r / MM_RANGE) * w, 0, 7); x.fill();
        } else if (f.kind === 'hamlet') {
          const [px, py] = toPx(f.x, f.z);
          x.fillStyle = '#a3805a';
          x.fillRect(px - 6, py - 6, 12, 12);
        } else if (f.kind === 'grove') {
          const [px, py] = toPx(f.x, f.z);
          x.fillStyle = 'rgba(66,96,52,0.9)';
          x.beginPath(); x.arc(px, py, (f.r / MM_RANGE) * w, 0, 7); x.fill();
        }
      }
    }
    // apples
    x.fillStyle = '#e0512e';
    for (const p of applePos) {
      const [ax, az] = toPx(p.x, p.z);
      x.beginPath(); x.arc(ax, az, 2.6, 0, 7); x.fill();
    }
    // horse arrow
    x.save();
    x.translate(w / 2, h / 2);
    x.rotate(Math.atan2(Math.sin(S.heading), Math.cos(S.heading)) * -1 + Math.PI);
    x.fillStyle = '#ffe9c9';
    x.beginPath(); x.moveTo(0, -5); x.lineTo(3.4, 4); x.lineTo(-3.4, 4); x.closePath(); x.fill();
    x.restore();
  }

  // ---- UI wiring ----------------------------------------------------------------
  $('start').addEventListener('click', startRun);
  $('again').addEventListener('click', () => {
    resetRun();
    S.phase = 'riding';
    $('finish').classList.add('gone');
  });
  $('hud-mute').addEventListener('click', () => { S.muted = !S.muted; audio.setMuted(S.muted); updateHUD(); });
  document.querySelectorAll('#coats button').forEach((b, i) => {
    b.addEventListener('click', () => setCoat(i));
  });

  // touch controls
  const stick = $('stick'), knob = $('knob');
  let stickId = null;
  stick.addEventListener('pointerdown', (e) => {
    stickId = e.pointerId;
    try { stick.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    stickMove(e);
  });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === stickId) stickMove(e); });
  const stickEnd = (e) => {
    if (e.pointerId !== stickId) return;
    stickId = null; touch.ax = touch.at = 0;
    knob.style.transform = 'translate(-50%,-50%)';
  };
  stick.addEventListener('pointerup', stickEnd);
  stick.addEventListener('pointercancel', stickEnd);
  function stickMove(e) {
    const r = stick.getBoundingClientRect();
    const dx = clamp((e.clientX - r.left - r.width / 2) / (r.width / 2), -1, 1);
    const dy = clamp((e.clientY - r.top - r.height / 2) / (r.height / 2), -1, 1);
    touch.ax = -dx; touch.at = -dy;
    knob.style.transform = `translate(calc(-50% + ${dx * 34}px), calc(-50% + ${dy * 34}px))`;
  }
  $('jumpbtn').addEventListener('pointerdown', () => { touch.jump = true; });
  $('jumpbtn').addEventListener('pointerup', () => { touch.jump = false; });
  $('whinnybtn').addEventListener('click', () => audio.whinny());

  function resize() {
    const w = innerWidth, h = innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  }
  addEventListener('resize', resize);
  resize();

  // ---- public --------------------------------------------------------------------
  const api = {
    scene, camera, animator, S,
    start: () => { lastT = performance.now(); tick(); },
    startRun, resetRun, drawMinimap, setCoat,
    setTouch(v) { Object.assign(touch, v); },
    get pos() {
      return { x: S.x, z: S.z, heading: S.heading, speed: S.speed, jump: S.jumpT, odo: S.odometer };
    },
    nearestApple() {
      let best = null;
      applePos.forEach((p, i) => {
        const d = Math.hypot(p.x - S.x, p.z - S.z);
        if (!best || d < best.d) best = { d, x: p.x, z: p.z, i };
      });
      return best;
    },
    place(x, z, heading) { S.x = x; S.z = z; if (heading !== undefined) S.heading = heading; },
    // verification helper: simulate riding to each apple and picking it up
    // (SwiftShader renders ~2 fps; real-time waits would take minutes)
    fastPickupAll() {
      let guard = 0;
      while (S.apples < 20 && guard++ < 100) {
        const t = api.nearestApple();
        if (!t) break;
        S.x = t.x; S.z = t.z;
        updateApples(performance.now() / 1000);
      }
      return S.apples;
    },
  };
  setInterval(() => { if (S.phase !== 'title') drawMinimap(); }, 250);
  updateHUD();
  return api;
}
