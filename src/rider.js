import * as THREE from './three.module.js';

// ---------------------------------------------------------------------------
// The rider: a procedurally built equestrian figure. Every part is a shaped
// mesh (no images): helmet, shirt, breeches, boots, gloves, plus a subtle
// face. She rides in a forward-seat canter pose, holding reins to the
// horse's bit. Attached to the horse's back via the saddle anchor bone
// transform published by the game (HARNESS.saddle), and leans with the ride.
// ---------------------------------------------------------------------------

const V = (x, y, z) => new THREE.Vector3(x, y, z);

// Capsule with rounded caps, along Y, from a to b.
function capsuleBetween(a, b, r0, r1, mat) {
  const len = a.distanceTo(b);
  const geo = new THREE.CapsuleGeometry(r0, Math.max(0.001, len - r0 - r1), 6, 12);
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(V(0, 1, 0), V().subVectors(b, a).normalize());
  return m;
}

export function createRider(assets) {
  // Materials: fabric texture (ecru weave) tinted per garment.
  const cloth = (color, rough = 0.9) => new THREE.MeshStandardMaterial({
    map: assets.fabric, color, roughness: rough, metalness: 0.0,
  });
  const M = {
    skin: new THREE.MeshStandardMaterial({ color: 0xc9906b, roughness: 0.62 }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.32 }),
    helmetVent: new THREE.MeshStandardMaterial({ color: 0x191c21, roughness: 0.5 }),
    shirt: cloth(0x9fb6c9, 0.92),
    shirtDark: cloth(0x7d95a8, 0.92),
    vest: cloth(0x5a4632, 0.95),
    breech: cloth(0xe8e4da, 0.9),
    boot: new THREE.MeshStandardMaterial({ color: 0x3a2418, roughness: 0.35 }),
    glove: new THREE.MeshStandardMaterial({ color: 0x2d2620, roughness: 0.7 }),
    hair: new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.85 }),
  };

  const group = new THREE.Group();
  group.name = 'Rider';

  // ---- torso: sitting, leaning slightly forward, arms forward-down to reins
  const pelvis = new THREE.Group();
  pelvis.position.set(0, 0, 0);
  group.add(pelvis);

  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.093, 14, 10), M.breech);
  hips.scale.set(1.25, 0.72, 1.05);
  pelvis.add(hips);

  const chest = new THREE.Group();
  chest.position.set(0, 0.085, 0.012);
  pelvis.add(chest);

  const ribcage = new THREE.Mesh(new THREE.SphereGeometry(0.098, 14, 12), M.shirt);
  ribcage.scale.set(1.22, 1.28, 0.86);
  ribcage.position.y = 0.1;
  ribcage.rotation.x = 0.16;  // forward lean
  chest.add(ribcage);

  // vest overlay
  const vest = new THREE.Mesh(new THREE.SphereGeometry(0.101, 14, 12), M.vest);
  vest.scale.set(1.2, 1.05, 0.9);
  vest.position.set(0, 0.085, -0.004);
  vest.rotation.x = 0.16;
  chest.add(vest);

  // collar + neck + head
  const neck = capsuleBetween(V(0, 0.205, 0.03), V(0, 0.27, 0.05), 0.032, 0.028, M.skin);
  chest.add(neck);
  const head = new THREE.Group();
  head.position.set(0, 0.30, 0.055);
  chest.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 14), M.skin);
  skull.scale.set(0.88, 1.06, 0.94);
  head.add(skull);
  // hair bun at the back (below helmet)
  const bun = new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 8), M.hair);
  bun.position.set(0, -0.012, -0.043);
  head.add(bun);
  // riding helmet: sphere cap + brim + vent stripe
  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.058, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
    M.helmet,
  );
  helmet.scale.set(0.94, 0.9, 1.02);
  helmet.position.y = 0.012;
  head.add(helmet);
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.008, 18), M.helmetVent);
  brim.position.set(0, 0.012, 0);
  head.add(brim);
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.006, 8, 20, Math.PI), M.helmetVent);
  stripe.rotation.y = Math.PI;
  stripe.position.set(0, 0.03, 0.004);
  head.add(stripe);

  // ---- arms: shoulder -> elbow -> wrist, hands toward the reins
  const arm = (side) => {
    const s = side > 0 ? 1 : -1;
    const shoulder = V(s * 0.105, 0.16, 0.03);
    const elbow = V(s * 0.145, 0.055, 0.115);
    const wrist = V(s * 0.052, 0.052, 0.2);
    const upper = capsuleBetween(shoulder, elbow, 0.031, 0.026, M.shirt);
    const fore = capsuleBetween(elbow, wrist, 0.026, 0.02, M.skin);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 8), M.glove);
    hand.position.copy(wrist);
    hand.scale.set(1, 0.8, 1.3);
    const g = new THREE.Group();
    g.add(upper, fore, hand);
    chest.add(g);
    return { g, shoulder, elbow, wrist };
  };
  const armL = arm(1), armR = arm(-1);

  // ---- legs: hip -> knee (forward-down) -> ankle (down-back), short stirrup
  const leg = (side) => {
    const s = side > 0 ? 1 : -1;
    const hip = V(s * 0.062, -0.01, 0);
    const knee = V(s * 0.085, -0.135, 0.075);
    const ankle = V(s * 0.082, -0.285, 0.02);
    const thigh = capsuleBetween(hip, knee, 0.043, 0.036, M.breech);
    const calf = capsuleBetween(knee, ankle, 0.032, 0.022, M.breech);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.031, 0.105, 10), M.boot);
    boot.position.copy(ankle).add(V(0, 0.028, 0.008));
    boot.rotation.x = 0.18;
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.03, 0.1), M.boot);
    foot.position.copy(ankle).add(V(0, -0.035, 0.024));
    const g = new THREE.Group();
    g.add(thigh, calf, boot, foot);
    pelvis.add(g);
    return { g, hip, knee, ankle };
  };
  const legL = leg(1), legR = leg(-1);

  // ---- animation: breathing + follow-through driven per-frame by the game
  function update(dt, speedNorm, lean, bob, turn) {
    const t = performance.now() / 1000;
    const breathe = Math.sin(t * 1.7) * 0.006;
    // Posting + forward seat: pelvis follows the saddle, chest follows
    // momentum, head stays stable so the gaze reads as controlled.
    pelvis.position.y = bob;
    chest.position.y = 0.085 + breathe + bob * 0.4;
    chest.rotation.x = 0.16 + lean * 0.22 + speedNorm * 0.1;
    chest.rotation.z = THREE.MathUtils.clamp(-turn * 0.16, -0.16, 0.16);
    head.rotation.x = -lean * 0.1;
    head.rotation.z = -chest.rotation.z * 0.6;
    // arms: subtle follow-through on acceleration
    armL.g.rotation.x = armR.g.rotation.x = -lean * 0.08;
    armL.g.position.z = armR.g.position.z = Math.sin(t * 1.7) * 0.004 + lean * 0.01;
    // legs: grip slightly tighter at speed (visual only)
    const grip = 1 - speedNorm * 0.06;
    legL.g.scale.x = grip;
    legR.g.scale.x = grip;
  }
  return { group, update, head, chest, pelvis, armL, armR, legL, legR };
}
