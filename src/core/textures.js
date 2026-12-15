import * as THREE from './three.module.js';

// ---------------------------------------------------------------------------
// Texture helpers: decode embedded JPEGs, make them seamless (mirror blend),
// and derive normal maps from albedo luminance.
// ---------------------------------------------------------------------------

export function loadJpeg(dataUrl) {
  // The bundler inlines JPEGs as data URLs; Image + decode() is async, but
  // we can decode synchronously enough with a pre-created Image whose src
  // was set during preload. Here we expect an already-decoded HTMLImageElement
  // or ImageBitmap stored in EMBED by the preloader.
  return dataUrl;
}

export function ensureSeamless(img, blend = 0.12) {
  const w = img.width, h = img.height;
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const octx = out.getContext('2d', { willReadFrequently: true });
  octx.drawImage(img, 0, 0);
  const B = Math.round(Math.min(w, h) * blend);
  const fade = (i, n) => Math.sin((Math.PI * i) / (2 * n)) ** 2; // 0..1
  // left-right edges
  const L = sctx.getImageData(0, 0, B, h), R = sctx.getImageData(w - B, 0, B, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < B; x++) {
      const t = fade(x, B);
      const i = (y * B + x) * 4;
      for (let k = 0; k < 3; k++) {
        const a = L.data[i + k], b = R.data[i + k];
        const v = a * (1 - t) + b * t;
        L.data[i + k] = v;
      }
    }
  }
  octx.putImageData(L, 0, 0);
  // top-bottom edges
  const Tp = sctx.getImageData(0, 0, w, B), Bt = sctx.getImageData(0, h - B, w, B);
  for (let y = 0; y < B; y++) {
    const t = fade(y, B);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        const a = Tp.data[i + k], b = Bt.data[i + k];
        Tp.data[i + k] = a * (1 - t) + b * t;
      }
    }
  }
  octx.putImageData(Tp, 0, 0);
  return out;
}

// Sobel-derived normal map from albedo luminance. strength ~1.5-3.
export function normalFromAlbedo(imgOrCanvas, strength = 2.0) {
  const w = imgOrCanvas.width, h = imgOrCanvas.height;
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  const sctx = src.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(imgOrCanvas, 0, 0);
  const d = sctx.getImageData(0, 0, w, h).data;
  const lum = (i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const out = new Uint8Array(w * h * 4);
  const at = (x, y) => lum(((y + h) % h * w + ((x + w) % w)) * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * w + x) * 4;
      out[i] = (nx * 0.5 + 0.5) * 255;
      out[i + 1] = (ny * 0.5 + 0.5) * 255;
      out[i + 2] = (nz * 0.5 + 0.5) * 255;
      out[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

// Canvas-based procedural texture for masks / tiny patterns.
export function makeCanvasTexture(w, h, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  draw(canvas.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
