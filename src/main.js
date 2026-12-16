// ---------------------------------------------------------------------------
// main.js — Valleybound v3 bootstrap.
//
// Decode the embedded horse + wasm renderer + GLB characters + textures,
// build the pose pipeline (with the real pano/earth/coat uploads like the
// original viewer), then hand everything to createGame. The title screen
// (with character select) starts the run.
// ---------------------------------------------------------------------------

const $vb = (id) => document.getElementById(id);
const vbSetBar = (p) => { $vb('bar').style.width = Math.round(p * 100) + '%'; };

async function vbBoot() {
  vbSetBar(0.04);

  // horse bytes + wasm module (exact premium lighting pipeline)
  const raw = atob(EMBED.equus);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const wm = Uint8Array.from(atob(EMBED.wasm), (c) => c.charCodeAt(0));
  const module = await WebAssembly.instantiate(wm, {});
  vbSetBar(0.12);

  const canvas = $vb('gl');
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: true, powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // v4: size the drawing buffer to the real viewport (was CSS-stretched
  // 300x150 default = the blur), cap DPR at 2 for perf.
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
  });

  const model = createModel(bytes.buffer);
  vbSetBar(0.2);

  const panoImg = new Image();
  panoImg.src = 'data:image/jpeg;base64,' + EMBED.hills;
  await panoImg.decode();
  const coatImg = new Image();
  coatImg.src = 'data:image/jpeg;base64,' + EMBED.bay;
  await coatImg.decode();
  const dirtImg = new Image();
  dirtImg.src = 'data:image/jpeg;base64,' + EMBED.dirt;
  await dirtImg.decode();
  vbSetBar(0.3);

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
  pipeline.upload('earth', readImage(dirtImg, 1024, 1024));
  pipeline.upload('coat', readImage(coatImg, 2048, 2048));
  vbSetBar(0.42);

  // the game (assets decode GLBs + 13 world textures in the background)
  const game = createGame({
    model, horseMaterial, pipeline, panoImg, coatImg, renderer,
    character: 'aryan',
  });
  vbSetBar(0.5);

  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');

  // wait for GLBs + textures, then reveal the title screen
  const poll = setInterval(() => {
    let p = 1;
    try {
      p = typeof game.assets.progress === 'number' ? game.assets.progress : 1;
    } catch (e) { /* getter may be a function — treat as done */ }
    vbSetBar(0.5 + Math.min(p, 1) * 0.48);
    if (p >= 1) {
      clearInterval(poll);
      openTitle();
    }
  }, 150);

  function openTitle() {
    vbSetBar(1);
    setTimeout(() => {
      $vb('veil').classList.add('gone');
      game.hud.showTitle((character) => {
        game.player.setCharacter(character);
        game.start();
      });
    }, 250);
  }

  // safety: if assets never finish (a GLB fails), still open the title
  setTimeout(() => {
    if (!$vb('veil').classList.contains('gone')) {
      clearInterval(poll);
      openTitle();
    }
  }, 45000);
}

vbBoot().catch((e) => {
  console.error('boot failed', e);
  const v = $vb('veil');
  if (v) v.innerHTML = '<h1 style="font-size:1.4rem">Failed to load<br>' +
    '<span style="font-size:0.9rem;opacity:.7">' +
    String(e && e.message || e).slice(0, 140) + '</span></h1>';
});
