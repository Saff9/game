import * as THREE from './vendor/three.module.js';

// The model's native frame is X lateral, Y up, +Z forward. These joint
// centers were fitted to cross-sections of this particular mesh, in meters.
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * Bind the existing detailed surface to an anatomical skeleton. No visible
 * geometry is replaced or separated. The returned mesh replaces sourceMesh
 * in its existing parent and retains its local transform and materials.
 */
export function createHorseRig(sourceMesh) {
  if (!sourceMesh?.isMesh || !sourceMesh.geometry?.attributes.position) {
    throw new TypeError('createHorseRig requires the horse mesh.');
  }
  const geometry = sourceMesh.geometry;
  const positions = geometry.attributes.position;
  const mesh = new THREE.SkinnedMesh(geometry, sourceMesh.material);
  mesh.name = sourceMesh.name || 'Horse';
  mesh.position.copy(sourceMesh.position);
  mesh.quaternion.copy(sourceMesh.quaternion);
  mesh.scale.copy(sourceMesh.scale);
  mesh.matrix.copy(sourceMesh.matrix);
  mesh.matrixAutoUpdate = sourceMesh.matrixAutoUpdate;
  mesh.visible = sourceMesh.visible;
  mesh.castShadow = sourceMesh.castShadow;
  mesh.receiveShadow = sourceMesh.receiveShadow;
  mesh.renderOrder = sourceMesh.renderOrder;
  mesh.layers.mask = sourceMesh.layers.mask;
  mesh.userData = { ...sourceMesh.userData };
  // A bind-pose bounding sphere would otherwise clip a raised head or hoof.
  mesh.frustumCulled = false;

  const bones = [];
  const boneIndex = new Map();
  const absoluteRest = new Map();
  const vector = (x, y, z) => new THREE.Vector3(x, y, z);
  const addBone = (name, parent, point) => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.copy(point);
    if (parent) {
      bone.position.sub(absoluteRest.get(parent));
      parent.add(bone);
    }
    absoluteRest.set(bone, point.clone());
    boneIndex.set(bone, bones.length);
    bones.push(bone);
    return bone;
  };

  const root = addBone('horseRoot', null, vector(0, 0, 0));
  const body = addBone('body', root, vector(0, 1.1, -0.18));
  const neck = addBone('neck', body, vector(0, 1.24, 0.36));
  const head = addBone('head', neck, vector(0, 1.75, 0.81));
  const tail = [];
  for (const [i, point] of [
    vector(0, 1.31, -1.005),
    vector(0, 1.04, -1.095),
    vector(0, 0.75, -1.125),
    vector(0, 0.45, -1.13),
  ].entries()) {
    tail.push(addBone(`tail${i}`, i ? tail[i - 1] : body, point));
  }
  const ears = [
    addBone('earLeft', head, vector(0.074, 1.885, 0.92)),
    addBone('earRight', head, vector(-0.074, 1.885, 0.92)),
  ];

  const legs = [];
  for (const isFront of [true, false]) {
    for (const side of [1, -1]) {
      const name = `${isFront ? 'front' : 'hind'}${side > 0 ? 'Left' : 'Right'}`;
      const rest = isFront
        ? [
            vector(side * 0.16, 1.02, 0.35),
            vector(side * 0.14, 0.49, 0.29),
            vector(side * 0.145, 0.19, 0.265),
            vector(side * 0.15, 0.075, 0.315),
          ]
        : [
            vector(side * 0.175, 0.89, -0.7),
            vector(side * 0.15, 0.5, -0.905),
            vector(side * 0.15, 0.19, -0.923),
            vector(side * 0.165, 0.075, -0.88),
          ];
      const hipRest = isFront ? rest[0].clone() : vector(side * 0.185, 1.22, -0.77);
      const thigh = isFront ? null : addBone(`${name}Thigh`, body, hipRest);
      const chain = [];
      for (const [i, label] of ['Upper', 'Lower', 'Pastern', 'Hoof'].entries()) {
        chain.push(addBone(name + label, i ? chain[i - 1] : thigh || body, rest[i]));
      }
      const leg = {
        name,
        isFront,
        side,
        bones: chain,
        rest,
        thigh,
        hipRest,
        jointIndices: chain.map((bone) => boneIndex.get(bone)),
        hoofBottom: Infinity,
        hoofBounds: new THREE.Box3(),
        hoofHalfLengthZ: 0,
        hoofRadius: 0,
      };
      leg.weightChain = (thigh ? [thigh, ...chain] : chain).map((bone) => boneIndex.get(bone));
      leg.weightCuts = isFront
        ? [
            [0.49, 0.065],
            [0.19, 0.04],
            [0.105, 0.02],
          ]
        : [
            [0.89, 0.085],
            [0.5, 0.065],
            [0.19, 0.04],
            [0.105, 0.02],
          ];
      legs.push(leg);
    }
  }

  const skinIndices = new Uint16Array(positions.count * 4);
  const skinWeights = new Float32Array(positions.count * 4);
  const influences = new Float64Array(bones.length);
  const bodyId = boneIndex.get(body);
  const neckId = boneIndex.get(neck);
  const headId = boneIndex.get(head);
  const tailIds = tail.map((bone) => boneIndex.get(bone));
  const earIds = ears.map((bone) => boneIndex.get(bone));
  const tailCuts = [
    [1.04, 0.09],
    [0.75, 0.09],
    [0.45, 0.1],
  ];
  const point = new THREE.Vector3();

  // Neighboring bones share a short, smooth transition at each joint. The
  // long portions of the cannon bones and the bottoms of the hooves stay rigid.
  const distribute = (ids, cuts, y, amount) => {
    if (amount <= 0) return;
    for (let i = 0; i < cuts.length; i++) {
      const [center, width] = cuts[i];
      if (y > center + width) {
        influences[ids[i]] += amount;
        return;
      }
      if (y >= center - width) {
        const upper = smooth(center - width, center + width, y);
        influences[ids[i]] += amount * upper;
        influences[ids[i + 1]] += amount * (1 - upper);
        return;
      }
    }
    influences[ids[ids.length - 1]] += amount;
  };

  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i);
    const y = positions.getY(i);
    const z = positions.getZ(i);
    const ax = Math.abs(x);
    const sideIndex = x >= 0 ? 0 : 1;
    influences.fill(0);

    // The tail hangs just behind the hocks. The narrow gap opens into
    // a broad attachment at the dock, where tail and pelvis share weight.
    const dock = smooth(0.895, 1.1, y);
    const tailCut = -0.951 - 0.056 * dock - 0.048 * (1 - dock) * smooth(0.05, 0.115, ax);
    const tailFade = 0.014 + 0.058 * dock;
    const tailAmount =
      (1 - smooth(tailCut - tailFade, tailCut + tailFade, z)) * (1 - smooth(1.26, 1.4, y));
    distribute(tailIds, tailCuts, y, tailAmount);

    const isFront = z > -0.2;
    const leg = legs[(isFront ? 0 : 2) + sideIndex];
    // The inner chest and belly remain shared by the torso. Below the groin,
    // all vertices belong to their own limb with no contralateral influence.
    // Spread motion from the sliding shoulder over the full pectoral
    // muscle. The sternum at the midline stays with the torso.
    const lateral = isFront
      ? 1 - smooth(0.57, 0.795, y) * (1 - smooth(0.003, 0.198, ax))
      : 1 - smooth(0.68, 0.8, y) * (1 - smooth(0.015, 0.14, ax));
    let legAmount = isFront
      ? (1 - smooth(0.685, 1.2, y)) * smooth(0.028, 0.217, z)
      : (1 - smooth(0.85, 1.37, y)) * (1 - smooth(-0.65, -0.36, z));
    legAmount *= lateral * (1 - tailAmount);
    distribute(leg.weightChain, leg.weightCuts, y, legAmount);

    const torsoAmount = Math.max(0, 1 - tailAmount - legAmount);
    const neckAmount = smooth(0.17, 0.5, z + 0.4 * (y - 1.25)) * smooth(1.0, 1.35, y);
    // Keep the full length of the face rigid, including the low muzzle.
    // Only the throat and poll should flex during a turn of the head.
    const headAmount =
      smooth(0.66, 0.82, z - 0.3 * (y - 1.6)) * smooth(1.35, 1.6, y + 0.7 * Math.max(0, z - 0.68));
    const earAmount = smooth(1.885, 1.94, y) * smooth(0.035, 0.065, ax) * smooth(0.78, 0.9, z);
    influences[bodyId] += torsoAmount * (1 - neckAmount);
    influences[neckId] += torsoAmount * neckAmount * (1 - headAmount);
    influences[headId] += torsoAmount * neckAmount * headAmount * (1 - earAmount);
    influences[earIds[sideIndex]] += torsoAmount * neckAmount * headAmount * earAmount;

    // Select the strongest four influences and normalize after truncation.
    // Most vertices use one or two. Attachment regions use up to four.
    let sum = 0;
    for (let slot = 0; slot < 4; slot++) {
      let best = 0;
      for (let j = 1; j < influences.length; j++) {
        if (influences[j] > influences[best]) best = j;
      }
      const amount = influences[best];
      skinIndices[i * 4 + slot] = best;
      skinWeights[i * 4 + slot] = amount;
      sum += amount;
      influences[best] = 0;
    }
    if (sum > 0) {
      for (let slot = 0; slot < 4; slot++) skinWeights[i * 4 + slot] /= sum;
    } else {
      skinIndices[i * 4] = bodyId;
      skinWeights[i * 4] = 1;
    }

    if (y <= 0.11 && ax > 0.07) {
      point.set(x, y, z);
      leg.hoofBounds.expandByPoint(point);
      leg.hoofBottom = Math.min(leg.hoofBottom, y);
    }
  }

  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  for (const leg of legs) {
    const pivot = leg.rest[3];
    leg.hoofHalfLengthZ = (leg.hoofBounds.max.z - leg.hoofBounds.min.z) / 2;
    leg.hoofRadius = Math.max(
      Math.abs(leg.hoofBounds.min.z - pivot.z),
      Math.abs(leg.hoofBounds.max.z - pivot.z),
    );
    delete leg.weightChain;
    delete leg.weightCuts;
  }

  // Binding after insertion is important: the original GLTF parent may
  // already have been rotated and centered by the viewer.
  const parent = sourceMesh.parent;
  const siblingIndex = parent ? parent.children.indexOf(sourceMesh) : -1;
  for (const child of [...sourceMesh.children]) mesh.add(child);
  mesh.add(root);
  if (parent) {
    parent.remove(sourceMesh);
    parent.add(mesh);
    if (siblingIndex >= 0 && siblingIndex !== parent.children.length - 1) {
      parent.children.splice(parent.children.indexOf(mesh), 1);
      parent.children.splice(siblingIndex, 0, mesh);
    }
    parent.updateWorldMatrix(true, false);
  }
  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);

  const restPose = new Map(
    bones.map((bone) => [
      bone,
      {
        position: bone.position.clone(),
        quaternion: bone.quaternion.clone(),
        scale: bone.scale.clone(),
      },
    ]),
  );
  const resetPose = () => {
    for (const [bone, pose] of restPose) {
      bone.position.copy(pose.position);
      bone.quaternion.copy(pose.quaternion);
      bone.scale.copy(pose.scale);
    }
    mesh.updateMatrixWorld(true);
    skeleton.update();
  };
  skeleton.update();
  return { mesh, skeleton, root, body, neck, head, tail, ears, legs, restPose, absoluteRest, resetPose };
}
