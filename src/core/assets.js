// ---------------------------------------------------------------------------
// core/assets.js — GLB + texture registry (v3).
//
// Plain script style, no imports/exports: THREE, EMBED, GLTFLoader,
// ensureSeamless and normalFromAlbedo exist as globals at runtime (the
// build classic-izes and concatenates vendor + engine + core files in
// order; core/textures.js loads before this file).
//
// API (CONTRACTS.md):
//   createAssets(renderer) -> {
//     glb:      { aryan, ruksana, cow, goat, sheep, wolf, chinar, horse },
//               // each entry { scene, animations:[], bounds:{height,radius} }
//     spawn(name)  -> fresh THREE.Group clone (geometry/material shared)
//     info(name)   -> { height, radius } in TRUE world metres
//     registerHorse(group, info)  // game.js registers the real equus mesh later
//     tex:      { grass, dirt, bark, plaster, roof, leaves, leaves2,
//                 conifer, hay, apple, wood, stone, fabric, grassN, dirtN },
//     panoImg,  // decoded hills.jpg Image
//     coatImg,  // decoded bay.jpg Image
//     ready,    // Promise, resolves when everything decoded
//     progress, // 0..1, updated as items finish (loading bar reads this)
//   }
//
// GLB scenes are pre-scaled at load so their height is TRUE world metres.
// The asset module owns normalization — never scale again downstream.
// ---------------------------------------------------------------------------

// True world-metre heights for the embedded GLB sculpts (CONTRACTS.md).
const ASSET_TARGET_HEIGHTS = {
  hero: 1.78,        // v4.2 skinned animated character (Soldier rig)
  aryan: 1.78,
  ruksana: 1.72,
  cow: 1.40,
  goat: 0.90,
  sheep: 0.95,
  wolf: 0.85,
  chinar: 9.0,
  // v6: Quaternius animated animals (13 clips each, own skeletons)
  deer: 1.45,        // stag-sized deer
  fox: 0.55,
  husky: 0.72,
  // v7: Quaternius nature pack (flat-color stylized, CC0). Height targets
  // tune the authored sizes to our world scale.
  treeBirch1: 7.0,
  treeBirch2: 6.5,
  treeBirch3: 8.0,
  treePine1: 7.5,
  treePine2: 9.0,
  treePine3: 10.0,
  bush1: 1.1,
};

const ASSET_TEXTURE_KEYS = [
  'grass', 'dirt', 'bark', 'plaster', 'roof', 'leaves', 'leaves2',
  'conifer', 'hay', 'apple', 'wood', 'stone', 'fabric',
];

// EMBED base64 -> ArrayBuffer (CONTRACTS: exposed as toGLBBuffer).
function toGLBBuffer(key) {
  const bin = atob(EMBED[key]);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr.buffer;
}

// Resolve the vendored loader class however the build exposes it.
function getGLTFLoaderClass() {
  if (typeof GLTFLoader !== 'undefined') return GLTFLoader;
  if (typeof window !== 'undefined' && window.GLTFLoader) return window.GLTFLoader;
  return null;
}

function createAssets(renderer) {
  const glb = {};
  const tex = {};
  const infos = {};
  let panoImg = null;
  let coatImg = null;
  let progress = 0;

  const TOTAL = Object.keys(ASSET_TARGET_HEIGHTS).length   // 7 GLBs
    + ASSET_TEXTURE_KEYS.length                            // 13 textures
    + 2;                                                   // pano + coat
  let done = 0;
  const tick = () => { progress = Math.min(1, ++done / TOTAL); };

  const ready = (async () => {
    // ---------------------------------------------------------- textures
    // Decode each JPEG, make it seamless, THEN build the THREE.Texture.
    const maxAniso = renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy
      ? renderer.capabilities.getMaxAnisotropy() : 8;
    await Promise.all(ASSET_TEXTURE_KEYS.map(async (key) => {
      try {
        const img = new Image();
        img.src = 'data:image/jpeg;base64,' + EMBED[key];
        await img.decode();
        const seamless = ensureSeamless(img, 0.1);
        const t = new THREE.Texture(seamless);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = Math.min(8, maxAniso);
        t.colorSpace = THREE.SRGBColorSpace;
        t.needsUpdate = true;
        tex[key] = t;
      } catch (err) {
        console.warn('[assets] texture "' + key + '" failed:', err);
      }
      tick();
    }));
    // Normal maps derived from the seamless albedo (Sobel, wrap-around).
    if (tex.grass) tex.grassN = normalFromAlbedo(tex.grass.image, 1.6);
    if (tex.dirt) tex.dirtN = normalFromAlbedo(tex.dirt.image, 2.2);

    // ------------------------------------------------------ pano + coat
    const loadImg = async (key) => {
      try {
        const img = new Image();
        img.src = 'data:image/jpeg;base64,' + EMBED[key];
        await img.decode();
        return img;
      } catch (err) {
        console.warn('[assets] image "' + key + '" failed:', err);
        return null;
      }
    };
    panoImg = await loadImg('hills');
    tick();
    coatImg = await loadImg('bay');
    tick();

    // ------------------------------------------------------------- GLBs
    const LoaderClass = getGLTFLoaderClass();
    if (!LoaderClass) {
      console.warn('[assets] GLTFLoader not found; GLB sculpts disabled');
    } else {
      const loader = new LoaderClass();
      await Promise.all(Object.keys(ASSET_TARGET_HEIGHTS).map(async (name) => {
        try {
          const buffer = toGLBBuffer(name);
          const gltf = await new Promise((resolve, reject) => {
            loader.parse(buffer, '', resolve, reject);
          });
          const scene = gltf.scene || (gltf.scenes && gltf.scenes[0]);
          // Normalize: uniform scale so the sculpt's height is TRUE metres.
          const box = new THREE.Box3().setFromObject(scene);
          const size = new THREE.Vector3();
          box.getSize(size);
          const measuredH = size.y || 1;
          const targetH = ASSET_TARGET_HEIGHTS[name];
          const s = targetH / measuredH;
          scene.scale.multiplyScalar(s);
          // Measure again post-scale for the horizontal radius.
          const box2 = new THREE.Box3().setFromObject(scene);
          const size2 = new THREE.Vector3();
          box2.getSize(size2);
          const radius = Math.max(size2.x, size2.z) / 2;
          // No shadow maps in this game (blob discs instead).
          scene.traverse((o) => {
            if (o.isMesh) {
              o.castShadow = false;
              o.receiveShadow = false;
              if (o.material) o.material.side = THREE.FrontSide;
            }
          });
          glb[name] = { scene, animations: gltf.animations || [], bounds: { height: targetH, radius } };
          infos[name] = { height: targetH, radius };
        } catch (err) {
          console.warn('[assets] GLB "' + name + '" failed:', err);
        }
        tick();
      }));
    }
    progress = 1;
  })();

  // ---------------------------------------------------------------- API
  function spawn(name) {
    const entry = glb[name];
    if (!entry || !entry.scene) {
      console.warn('[assets] spawn("' + name + '"): not loaded');
      return new THREE.Group();
    }
    // v6: skinned animals take the SkeletonUtils path
    if (SKINNED_ANIMALS[name]) {
      const sk = spawnSkinnedAnimal(name);
      if (sk) return sk;
    }
    return entry.scene.clone(true);
  }

  function info(name) {
    return infos[name] || null;
  }

  // v4.2: skinned character. Deep-cloning a SkinnedMesh without
  // SkeletonUtils leaves the skeleton bound to the ORIGINAL mesh, so the
  // safe approach for the single-instance hero is to hand out the original
  // scene itself (the player re-parents it; nothing else spawns 'hero').
  function spawnGLBCharacter() {
    const entry = glb['hero'];
    if (!entry || !entry.scene) return null;
    return entry.scene;
  }

  // v6: skinned animals (deer/fox/husky). Same skeleton-clone hazard as
  // the hero: entry.scene.clone(true) re-binds bones to the FIRST mesh.
  // The vendored THREE has no SkeletonUtils, so each spawn RE-PARSES the
  // embedded GLB bytes — every instance gets its own skeleton (parse is
  // ~10 ms for a 600 KB file; spawns are rare). Returns { scene, mixer }
  // via the async path; spawn() gives the SYNC fallback (original scene,
  // single instance) for call sites that can't await.
  const SKINNED_ANIMALS = { deer: true, fox: true, husky: true };
  const skinnedCache = {};   // name -> { bytes, scale, targetH }
  function spawnSkinnedAnimal(name) {
    const entry = glb[name];
    if (!entry || !entry.scene) return null;
    // sync path is only safe before any async spawn happened: hand out
    // the original (registry treats it as one-instance)
    return entry.scene;
  }
  async function spawnSkinnedAnimalAsync(name) {
    const entry = glb[name];
    if (!entry || !entry.scene) return null;
    const LoaderClass = getGLTFLoaderClass();
    if (!LoaderClass) return entry.scene;
    try {
      if (!skinnedCache[name]) skinnedCache[name] = { buffer: toGLBBuffer(name) };
      const gltf = await new Promise((resolve, reject) => {
        new LoaderClass().parse(skinnedCache[name].buffer, '', resolve, reject);
      });
      const scene = gltf.scene || (gltf.scenes && gltf.scenes[0]);
      // apply the SAME normalization as the preload (scale to true metres)
      scene.scale.copy(entry.scene.scale);
      scene.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = false; o.receiveShadow = false;
          if (o.material) o.material.side = THREE.FrontSide;
        }
      });
      return { scene, animations: gltf.animations || [] };
    } catch (err) {
      console.warn('[assets] skinned spawn("' + name + '") failed:', err);
      return entry.scene;
    }
  }
  function animalAnimations(name) {
    const entry = glb[name];
    return entry && entry.animations ? entry.animations : [];
  }

  // the shared AnimationClips for the hero (clone-independent)
  function characterAnimations() {
    const entry = glb['hero'];
    return entry && entry.animations ? entry.animations : [];
  }

  // The horse is unique: game.js builds it from the real equus mesh via
  // createModel + the wasm pipeline, then registers the Group here so the
  // rest of the game can reach it through the same registry.
  function registerHorse(group, heightInfo) {
    glb.horse = {
      scene: group,
      animations: [],
      bounds: heightInfo || { height: 1.65, radius: 1.1 },
    };
    if (heightInfo) infos.horse = { height: heightInfo.height, radius: heightInfo.radius };
    return group;
  }

  return {
    glb,
    tex,
    // getters: the decode IIFE assigns these after createAssets returns,
    // so a plain property would snapshot null at return time.
    get panoImg() { return panoImg; },
    get coatImg() { return coatImg; },
    ready,
    get progress() { return progress; },
    spawn,
    info,
    spawnGLBCharacter,
    spawnSkinnedAnimal, spawnSkinnedAnimalAsync, animalAnimations,
    characterAnimations,
    registerHorse,
    toGLBBuffer,
  };
}
