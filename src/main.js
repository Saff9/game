import * as THREE from './three.module.js';
import { createModel, createPipeline } from './model.js';
import { equineMaterial } from './material.js';
import { createGame } from './game.js';

// ---------------------------------------------------------------------------
// Bootstrap: decode the embedded horse + wasm renderer, preload the JPEGs,
// build the wasm pose pipeline (the horse's exact premium lighting), then
// hand everything to the game.
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const setBar = (p) => { $('bar').style.width = Math.round(p * 100) + '%'; };

async function decodeJpegs(keys) {
  const out = {};
  await Promise.all(keys.map(async (key) => {
    const img = new Image();
    img.src = 'data:image/jpeg;base64,' + EMBED[key];
    await img.decode();
    out[key] = img;
  }));
  return out;
}

async function boot() {
  setBar(0.06);
  const imgs = await decodeJpegs([
    'grass', 'dirt', 'bark', 'plaster', 'roof', 'leaves', 'leaves2',
    'conifer', 'hay', 'apple', 'wood', 'stone', 'fabric',
  ]);
  setBar(0.3);

  // horse bytes + wasm module
  const raw = atob(EMBED.equus);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const wm = Uint8Array.from(atob(EMBED.wasm), (c) => c.charCodeAt(0));
  const module = await WebAssembly.instantiate(wm, {});
  setBar(0.5);

  const canvas = $('gl');
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x8fae94);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const model = createModel(bytes.buffer);
  setBar(0.65);

  const panoImg = new Image();
  panoImg.src = 'data:image/jpeg;base64,' + EMBED.hills;
  await panoImg.decode();
  const coatImg = new Image();
  coatImg.src = 'data:image/jpeg;base64,' + EMBED.bay;
  await coatImg.decode();
  setBar(0.8);

  // the exact premium look: coat shader + wasm pose pipeline with the real
  // pano/earth textures uploaded, exactly like the original viewer.
  const horseMaterial = equineMaterial(coatImg);
  const pipeline = createPipeline(module.instance.exports, model, 2048);
  const readImage = (image, w, h) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    c.width = c.height = 1;
    return pixels;
  };
  pipeline.upload('hills', readImage(panoImg, 4096, 2048));
  pipeline.upload('earth', readImage(imgs.dirt, 1024, 1024));
  pipeline.upload('coat', readImage(coatImg, 2048, 2048));
  setBar(0.92);

  const game = createGame(model, horseMaterial, pipeline, panoImg, imgs, renderer);

  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');

  $('veil').classList.add('gone');
  const title = $('title');
  title.style.display = 'flex';
  requestAnimationFrame(() => title.classList.remove('gone'));
  for (const id of ['hud', 'gaitbar']) $(id).hidden = false;
  updateGaitBar(game);

  game.start();
  window.__game = game;   // verification hook
}

// Gait bar reflects the current gait from the game state each frame.
function updateGaitBar(game) {
  const bars = [...document.querySelectorAll('#gaitbar .g')];
  const order = ['walk', 'trot', 'canter'];
  const apply = () => {
    const g = game.S.targetGait;
    const idx = order.indexOf(g);
    bars.forEach((b, i) => b.classList.toggle('on', i <= idx && idx >= 0));
    requestAnimationFrame(apply);
  };
  apply();
}

boot().catch((err) => {
  console.error(err);
  $('veil').querySelector('.sub').textContent = 'Failed to start: ' + err.message;
});
