import * as THREE from './vendor/three.module.js';
import { createHorseRig } from './horse-rig.js';

export function createModel(bytes) {
  const [count, length] = new Uint32Array(bytes, 0, 2);
  if (bytes.byteLength !== 8 + 16 * count + 4 * length) throw Error('The mesh file is incomplete.');
  const data = new Uint8Array(bytes, 8),
    signed = new Int8Array(bytes, 8),
    shorts = new Int16Array(bytes, 8),
    uv16 = new Uint16Array(bytes, 8);
  const vertices = new Float32Array(3 * count),
    normals = new Float32Array(3 * count),
    uv = new Float32Array(2 * count);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) {
      vertices[3 * i + j] = shorts[i * 8 + j] / 15000;
      normals[3 * i + j] = signed[i * 16 + 6 + j] / 127;
    }
    uv[2 * i] = uv16[8 * i + 5] / 65535;
    uv[2 * i + 1] = uv16[8 * i + 6] / 65535;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(bytes, 8 + 16 * count, length), 1));
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const horse = new THREE.Mesh(geometry);
  horse.name = 'Equus';
  const rig = createHorseRig(horse);
  const packed = new Float32Array(16 * count),
    joints = new Uint16Array(packed.buffer);
  const { skinIndex, skinWeight } = geometry.attributes;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) {
      packed[16 * i + j] = vertices[i * 3 + j];
      packed[16 * i + 3 + j] = normals[i * 3 + j];
    }
    packed[16 * i + 6] = uv[2 * i];
    packed[16 * i + 7] = uv[2 * i + 1];
    packed[16 * i + 8] = data[i * 16 + 9] / 255;
    packed[16 * i + 9] = data[i * 16 + 14] / 255;
    for (let j = 0; j < 4; j++) {
      packed[16 * i + 10 + j] = skinWeight.array[4 * i + j];
      joints[32 * i + 28 + j] = skinIndex.array[4 * i + j];
    }
  }
  return { rig, geometry, packed, count, length };
}

export function createPipeline(wasm, model, textureSize) {
  const { rig, geometry, packed, count, length } = model;
  let offset = Number(wasm.__heap_base.value);
  const alloc = (bytes) => {
    const a = offset;
    offset += Math.ceil(bytes / 16) * 16;
    return a;
  };
  const src = alloc(count * 64),
    poses = alloc(count * 40),
    shadows = alloc(count * 40),
    idx = alloc(length * 4);
  const jointFloats = rig.skeleton.bones.length * 16;
  const bones = alloc(4 * jointFloats),
    pv = alloc(64),
    eye = alloc(16),
    ray = alloc(64);
  const tex = alloc(4 * textureSize * textureSize),
    pano = alloc(4096 * 2048 * 4),
    sand = alloc(1024 * 1024 * 4);
  const pixels = alloc(0);
  function reserve(size) {
    const delta = size - wasm.memory.buffer.byteLength;
    if (delta > 0) wasm.memory.grow(Math.ceil(delta / 65536));
  }
  reserve(pixels + 1920 * 1080 * 8);
  const buffer = () => wasm.memory.buffer;
  const bytes = (ptr, n) => new Uint8ClampedArray(buffer(), ptr, n);
  const write = (ptr, arr) => new Float32Array(buffer(), ptr, arr.length).set(arr);
  write(src, packed);
  new Uint32Array(buffer(), idx, length).set(geometry.index.array);
  const projection = new THREE.Matrix4(),
    basis = new THREE.Matrix4();
  function cameraMatrices(camera) {
    camera.updateMatrixWorld();
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    write(pv, projection.elements);
    write(eye, camera.position.toArray());
    // An inverse-projected ray is affine in screen coordinates. Strip translation.
    basis.extractRotation(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
    const m = basis.elements;
    m[8] = m[12];
    m[9] = m[13];
    m[10] = m[14];
    write(ray, m);
  }
  return {
    upload(slot, arr) {
      const addr = { coat: tex, hills: pano, earth: sand }[slot];
      bytes(addr, arr.byteLength).set(arr);
    },
    landscape(w, h, camera, mode, turn, distance = 0, start = 0) {
      reserve(pixels + w * h * 4);
      cameraMatrices(camera);
      wasm.landscape(pixels, w, h, ray, eye, pano, sand, mode, turn, distance, start);
      return bytes(pixels + start * w * 4, w * (h - start) * 4);
    },
    update(w, h, camera, mode) {
      reserve(pixels + w * h * 8);
      cameraMatrices(camera);
      rig.mesh.updateMatrixWorld(true);
      rig.skeleton.update();
      // Three.js pads the texture after first render. Copy only actual joints.
      write(bones, rig.skeleton.boneMatrices.subarray(0, jointFloats));
      wasm.pose(src, poses, bones, pv, eye, count, w, h, mode);
    },
    lights() {
      return new Float32Array(buffer(), poses, count * 10);
    },
    draw(w, h, coat, mode, shadow = false) {
      reserve(pixels + w * h * 8);
      if (shadow) wasm.shadowpose(poses, shadows, count, w, h, pv);
      wasm.raster(
        pixels,
        pixels + w * h * 4,
        w,
        h,
        src,
        shadow ? shadows : poses,
        idx,
        length,
        tex,
        textureSize,
        coat,
        mode,
        Number(shadow),
        pv,
      );
      return bytes(pixels, w * h * 4);
    },
  };
}
