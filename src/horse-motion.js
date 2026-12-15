import { Vector3, Quaternion } from './vendor/three.module.js';

// Footfall order follows the IFCE and University of Georgia equine gait guides.
// https://equipedia.ifce.fr/en/equipedia-the-universe-of-the-horse-ifce/equestrian-instruction-and-teaching/didactics-and-equestrian-techniques/interdisciplinary-principles/the-horses-gaits-definitions-and-figures
// https://fieldreport.caes.uga.edu/publications/B1401/evaluating-common-equine-performance-classes/
// Cadences are cycles per second. Stride is a half-stroke in metres.
// A twelve-second idle loop keeps breathing and occasional gestures independent.
export const HORSE_GAITS = Object.freeze({
  idle: { label: 'Stand', cadence: 1 / 12, stride: 0, lift: 0, stance: 1, dip: 0, bob: 0 },
  walk: {
    label: 'Walk',
    cadence: 0.94,
    stride: 0.258,
    lift: 0.083,
    stance: 0.625,
    dip: 0.021,
    bob: 0.012,
  },
  trot: {
    label: 'Trot',
    cadence: 1.34,
    stride: 0.323,
    lift: 0.143,
    stance: 0.415,
    dip: 0.053,
    bob: 0.027,
  },
  canter: {
    label: 'Canter',
    cadence: 1.38,
    stride: 0.355,
    lift: 0.17,
    stance: 0.365,
    dip: 0.049,
    bob: 0.041,
  },
});

const TAU = Math.PI * 2;
const X_AXIS = new Vector3(1, 0, 0);
const mod1 = (value) => ((value % 1) + 1) % 1;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const smooth = (n) => n * n * (3 - 2 * n);
const legKey = (leg) => `${leg.isFront ? 'front' : 'hind'}${leg.side > 0 ? 'Left' : 'Right'}`;
const OFFSETS = {
  walk: { hindLeft: 0, frontLeft: 0.25, hindRight: 0.5, frontRight: 0.75 },
  trot: { hindLeft: 0, frontRight: 0, hindRight: 0.5, frontLeft: 0.5 },
  // Left lead: right hind, left hind + right fore, left fore, suspension.
  canter: { hindRight: 0, hindLeft: 0.2, frontRight: 0.2, frontLeft: 0.4 },
};

/** Pure, deterministic trajectory in metres relative to a leg's standing hoof. */
export function sampleHorseFoot(gait, phase, leg) {
  const p = HORSE_GAITS[gait];
  if (!p) throw new RangeError(`Unknown horse gait: ${gait}`);
  if (gait === 'idle')
    return {
      z: leg.side < 0 ? (leg.isFront ? 0.115 : 0.052) : 0,
      lift: 0,
      pitch: 0,
      contact: 1,
      phase: 0,
    };
  const cycle = mod1(phase - OFFSETS[gait][legKey(leg)]);
  const stride = p.stride;
  // The model's heels stand well behind the hip. Moving the hind stroke
  // forward lets the hoof track up under the barrel without overstretching.
  const center = leg.isFront ? 0.078 : stride * 0.4;
  if (cycle < p.stance) {
    // The four legs share a single ground velocity while bearing weight.
    const u = cycle / p.stance;
    return { z: center + stride * (1 - 2 * u), lift: 0, pitch: 0, contact: 1, phase: cycle };
  }
  const u = (cycle - p.stance) / (1 - p.stance);
  // Cubic Hermite swing. Both endpoint slopes match the stance velocity:
  // a hoof passes behind the contact point during breakover, then reaches
  // ahead of the body before it touches the ground again.
  const slope = (1 - p.stance) / p.stance;
  const travel = smooth(u) - slope * u * (1 - u) * (1 - 2 * u);
  const arc = Math.sin(Math.PI * u) ** 2;
  const lift = p.lift * (leg.isFront ? 1 : 0.79) * arc * (1 + 0.57 * (0.5 - u));
  // The heel lifts early as the toe tucks under and then levels at touchdown.
  const fold = Math.sin(Math.PI * (u + 0.46 * u * (1 - u))) ** 2;
  const pitch = (leg.isFront ? 1 : 0.78) * (0.49 + 2.28 * p.lift) * fold;
  return { z: center + stride * (2 * travel - 1), lift, pitch, contact: 0, phase: cycle };
}

/** Renderer-independent, analytic animation of the actual deforming skeleton. */
export function createHorseAnimator(rig) {
  if (!rig?.root || !rig.body || !Array.isArray(rig.legs) || rig.legs.length !== 4) {
    throw new TypeError('createHorseAnimator requires a complete four-legged horse rig.');
  }

  const weights = { idle: 1, walk: 0, trot: 0, canter: 0 };
  const onePose = { idle: 1, walk: 0, trot: 0, canter: 0 };
  let gait = 'idle',
    speed = 1,
    filteredSpeed = 1,
    phase = 0,
    time = 0,
    paused = false;
  let lastDiagnostics = { contacts: {}, feet: {}, bodyHeight: 0, reachLimited: 0 };
  const tmpWorld = new Vector3(),
    tmpTarget = new Vector3(),
    tmpDirection = new Vector3();
  const rootQ = new Quaternion(),
    parentQ = new Quaternion(),
    hoofQ = new Quaternion();
  const top = new Vector3(),
    end = new Vector3(),
    axis = new Vector3();
  const bend = new Vector3(),
    knee = new Vector3(),
    hoofTarget = new Vector3();
  const pasternVector = new Vector3(),
    scapula = new Vector3();
  const floor =
    Math.max(
      0,
      Math.min(...rig.legs.map((leg) => (Number.isFinite(leg.hoofBottom) ? leg.hoofBottom : 0))),
    ) + 0.0005;

  const legData = rig.legs.map((leg) => {
    const rest = leg.rest;
    const restSegments = [
      new Vector3().subVectors(rest[1], rest[0]),
      new Vector3().subVectors(rest[2], rest[1]),
      new Vector3().subVectors(rest[3], rest[2]),
    ];
    const bounds = leg.hoofBounds;
    const corners = [];
    if (bounds?.min && bounds?.max) {
      for (const x of [bounds.min.x, bounds.max.x]) {
        for (const y of [bounds.min.y, bounds.max.y]) {
          for (const z of [bounds.min.z, bounds.max.z]) {
            corners.push(new Vector3(x, y, z).sub(rest[3]));
          }
        }
      }
    } else {
      const bottom = Number.isFinite(leg.hoofBottom) ? leg.hoofBottom : 0;
      const halfLength = leg.hoofHalfLengthZ || 0.08;
      corners.push(new Vector3(0, bottom - rest[3].y, -halfLength));
      corners.push(new Vector3(0, bottom - rest[3].y, halfLength));
    }
    return { leg, restSegments, corners, l1: restSegments[0].length(), l2: restSegments[1].length() };
  });

  function pointInRoot(bone, result) {
    bone.getWorldPosition(result);
    return rig.root.worldToLocal(result);
  }

  // Aim a segment using its original, non-axis-aligned bind vector. This avoids
  // the common assumption that horse bones run along the Three.js Y axis.
  function aimAt(bone, restVector, targetInRoot) {
    tmpWorld.copy(targetInRoot);
    rig.root.localToWorld(tmpWorld);
    tmpTarget.copy(tmpWorld);
    bone.parent.worldToLocal(tmpTarget);
    tmpDirection.subVectors(tmpTarget, bone.position).normalize();
    bone.quaternion.setFromUnitVectors(tmpWorld.copy(restVector).normalize(), tmpDirection);
    bone.updateWorldMatrix(false, true);
  }

  function setHoofOrientation(bone, pitch) {
    rig.root.getWorldQuaternion(rootQ);
    bone.parent.getWorldQuaternion(parentQ).invert();
    hoofQ.setFromAxisAngle(X_AXIS, pitch);
    bone.quaternion.copy(parentQ).multiply(rootQ).multiply(hoofQ).normalize();
    bone.updateWorldMatrix(false, true);
  }

  function applyPose(posePhase, poseTime, mix) {
    rig.resetPose();
    const moving = 1 - mix.idle;
    const a = TAU * posePhase;
    const clock = (TAU * poseTime) / 12;
    const breath = Math.sin(clock * 3);
    const pulse = (at, width) => {
      const d = ((mod1((poseTime - at) / 12 + 0.5) - 0.5) * 12) / width;
      return Math.exp(-d * d);
    };
    // Each rebound peaks in suspension. At walk the withers bob twice,
    // at trot both diagonal pairs share the same movement, and the canter
    // rocks back onto the trailing hind before rolling onto the leading fore.
    const idleHeight = mix.idle * (-0.003 + breath * 0.003);
    const bodyHeight =
      idleHeight +
      mix.walk * (-HORSE_GAITS.walk.dip + HORSE_GAITS.walk.bob * Math.cos(2 * a - 0.5)) +
      mix.trot * (-HORSE_GAITS.trot.dip + HORSE_GAITS.trot.bob * Math.cos(2 * a + 0.52)) +
      mix.canter * (-HORSE_GAITS.canter.dip + HORSE_GAITS.canter.bob * Math.cos(a + 0.72));
    rig.body.position.y += bodyHeight;
    rig.body.rotation.x +=
      mix.walk * 0.011 * Math.sin(2 * a - 0.8) +
      mix.trot * 0.009 * Math.sin(2 * a) +
      mix.canter * 0.041 * Math.sin(a - 1.56);
    rig.body.rotation.z +=
      mix.walk * 0.015 * Math.sin(a + 0.6) +
      mix.trot * 0.009 * Math.sin(a - 1.24) +
      mix.idle * 0.006 * Math.sin(clock);
    rig.body.position.x += mix.walk * 0.013 * Math.sin(a + 0.1) + mix.idle * 0.009 * Math.sin(clock);
    rig.body.rotation.y += mix.walk * 0.023 * Math.cos(a + 0.3) + mix.trot * 0.012 * Math.cos(a + 0.5);

    const regard = pulse(3.8, 0.82) - 0.68 * pulse(8.65, 1.1);
    if (rig.neck) {
      rig.neck.rotation.x +=
        mix.walk * 0.051 * Math.sin(2 * a - 0.55) +
        mix.trot * 0.018 * Math.sin(2 * a - 1.31) +
        mix.canter * 0.069 * Math.sin(a - 1.79) +
        mix.idle * (0.015 * Math.sin(clock * 2) + 0.05 * pulse(6.1, 0.8) - 0.025 * regard);
      rig.neck.rotation.y +=
        mix.idle * (0.04 * regard + 0.011 * Math.sin(clock)) - mix.walk * 0.027 * Math.cos(a - 0.12);
    }
    if (rig.head) {
      rig.head.rotation.x +=
        -0.38 * (rig.neck?.rotation.x || 0) +
        mix.idle * (0.013 * Math.sin(clock * 3 + 0.7) + 0.04 * pulse(6.36, 0.55));
      rig.head.rotation.z += mix.idle * 0.024 * regard;
      rig.head.rotation.y += mix.idle * 0.036 * regard;
    }
    const tail = Array.isArray(rig.tail) ? rig.tail : rig.tail ? [rig.tail] : [];
    tail.forEach((bone, i) => {
      const lag = 0.092 * i;
      const swish =
        pulse(2.15 + lag, 0.36) -
        0.62 * pulse(2.69 + lag, 0.33) -
        pulse(9.7 + lag, 0.32) +
        0.55 * pulse(10.17 + lag, 0.33);
      bone.rotation.z +=
        mix.idle * (0.023 * Math.sin(2 * clock - i * 0.41) + 0.087 * swish) +
        moving * 0.027 * Math.sin(a - i * 0.58);
      // Positive local X carries the tail back, clear of the moving hocks.
      bone.rotation.x +=
        (i === 0 ? 1 : i === 1 ? -0.22 : 0.05) *
          (0.12 * mix.walk + 0.18 * mix.trot + 0.22 * mix.canter + 0.048 * mix.idle * Math.abs(swish)) +
        moving * 0.021 * Math.sin(a - i * 0.6);
    });
    if (Array.isArray(rig.ears))
      rig.ears.forEach((bone, i) => {
        const flick =
          pulse(i ? 3.16 : 1.3, 0.16) +
          pulse(i ? 7.7 : 7.92, 0.18) +
          0.62 * pulse(i ? 10.8 : 4.68, 0.34);
        bone.rotation.z += (i ? -1 : 1) * mix.idle * (0.17 * flick + 0.018 * Math.sin(clock * 4 + i));
        bone.rotation.x += -0.18 * mix.idle * flick - moving * 0.03 * Math.sin(2 * a + i);
      });

    rig.root.updateWorldMatrix(true, true);
    const diagnostics = { contacts: {}, feet: {}, bodyHeight, reachLimited: 0 };

    for (const data of legData) {
      const { leg, restSegments, corners, l1, l2 } = data;
      const [upper, lower, pastern, hoof] = leg.bones;
      let stepZ = 0,
        lift = 0,
        hoofPitch = 0,
        contactWeight = 0;
      for (const name of Object.keys(HORSE_GAITS)) {
        if (mix[name] < 1e-7) continue;
        const foot = sampleHorseFoot(name, posePhase, leg),
          amount = mix[name];
        stepZ += amount * foot.z;
        lift += amount * foot.lift;
        hoofPitch += amount * foot.pitch;
        contactWeight += amount * foot.contact;
      }

      // The thigh moves the stifle. The hock then uses a separate
      // backwards-bending two-link chain, keeping equine anatomy intact.
      if (leg.thigh) {
        leg.thigh.rotation.x += clamp(-stepZ * 1.14 - lift * 0.37, -0.345, 0.38);
        leg.thigh.updateWorldMatrix(false, true);
      }
      pointInRoot(upper, top);
      hoofTarget.copy(leg.rest[3]);
      hoofTarget.z += stepZ;
      // Exact bounding-box support height for the tilted hoof. It cannot drive
      // the hoof through the floor during a swing or a crossfade between gaits.
      let bottomOffset = Infinity;
      const c = Math.cos(hoofPitch),
        s = Math.sin(hoofPitch);
      for (const corner of corners) bottomOffset = Math.min(bottomOffset, corner.y * c - corner.z * s);
      hoofTarget.y = floor - bottomOffset + lift;

      // The fetlock extends in flight. The hoof itself remains level
      // throughout stance, even as its parents and the torso rotate.
      const pasternPitch = hoofPitch * 0.82 - 0.175 * stepZ;
      pasternVector.copy(restSegments[2]).applyAxisAngle(X_AXIS, pasternPitch);
      end.copy(hoofTarget).sub(pasternVector);
      const maxReach = (l1 + l2) * 0.99992;
      if (leg.isFront) {
        // The shoulder blade glides along the rib cage. Move the top of
        // the foreleg so a planted cannon stays straight even as the trunk
        // descends. The carpus folds sharply on the return stroke.
        top.z += 0.22 * (stepZ - 0.078 * moving);
        const spanSq = maxReach ** 2 - (end.x - top.x) ** 2 - (end.z - top.z) ** 2;
        const straightY = end.y + Math.sqrt(Math.max(0, spanSq)) - 0.0009;
        top.y = Math.min(top.y + 0.065, straightY - 0.86 * lift - 0.021 * hoofPitch);
        rig.root.localToWorld(scapula.copy(top));
        upper.position.copy(upper.parent.worldToLocal(scapula));
        upper.updateWorldMatrix(false, true);
      }
      let dy = end.y - top.y,
        dx = end.x - top.x,
        dz = end.z - top.z;
      const horizontal = Math.hypot(dx, dz);
      const maxHorizontal = Math.sqrt(Math.max(0, maxReach * maxReach - dy * dy));
      if (horizontal > maxHorizontal && horizontal > 1e-8) {
        // Shorten the stride, never stretch a bone or push a planted hoof down.
        const ratio = maxHorizontal / horizontal;
        end.x = top.x + dx * ratio;
        end.z = top.z + dz * ratio;
        hoofTarget.copy(end).add(pasternVector);
        diagnostics.reachLimited++;
      }
      if (Math.abs(dy) > maxReach) {
        end.y = top.y + Math.sign(dy) * maxReach;
        hoofTarget.copy(end).add(pasternVector);
        diagnostics.reachLimited++;
      }
      axis.subVectors(end, top);
      const distance = clamp(axis.length(), Math.abs(l1 - l2) + 1e-6, maxReach);
      axis.normalize();
      const along = (l1 * l1 - l2 * l2 + distance * distance) / (2 * distance);
      const height = Math.sqrt(Math.max(0, l1 * l1 - along * along));
      bend.set(0, 0, leg.isFront ? 1 : -1).addScaledVector(axis, -(leg.isFront ? axis.z : -axis.z));
      if (bend.lengthSq() < 1e-10) bend.set(0, 1, 0);
      bend.normalize();
      knee.copy(top).addScaledVector(axis, along).addScaledVector(bend, height);
      aimAt(upper, restSegments[0], knee);
      aimAt(lower, restSegments[1], end);
      aimAt(pastern, restSegments[2], hoofTarget);
      setHoofOrientation(hoof, hoofPitch);
      diagnostics.contacts[leg.name] = contactWeight > 0.98 && lift < 0.002;
      diagnostics.feet[leg.name] = {
        x: hoofTarget.x,
        y: hoofTarget.y,
        z: hoofTarget.z,
        lift,
        pitch: hoofPitch,
        contactWeight,
        soleY: hoofTarget.y + bottomOffset,
      };
    }
    rig.root.updateWorldMatrix(true, true);
    if (rig.mesh) rig.mesh.updateWorldMatrix(true, true);
    if (rig.skeleton) rig.skeleton.update();
    lastDiagnostics = diagnostics;
    return diagnostics;
  }

  function update(delta) {
    if (paused) return false;
    if (!Number.isFinite(delta) || delta < 0) return false;
    const dt = Math.min(delta, 0.08);
    const blend = 1 - Math.exp(-dt / 0.17);
    filteredSpeed += (speed - filteredSpeed) * blend;
    let cadence = 0;
    for (const name of Object.keys(weights)) {
      weights[name] += ((gait === name ? 1 : 0) - weights[name]) * blend;
      if (Math.abs(weights[name]) < 1e-8) weights[name] = 0;
      cadence += weights[name] * HORSE_GAITS[name].cadence;
    }
    time += dt * filteredSpeed;
    phase = mod1(phase + dt * cadence * filteredSpeed);
    applyPose(phase, time, weights);
    return true;
  }

  return {
    update,
    setGait(name) {
      if (name === 'stand') name = 'idle';
      if (!Object.hasOwn(HORSE_GAITS, name)) throw new RangeError(`Unknown horse gait: ${name}`);
      gait = name;
      paused = false;
    },
    setSpeed(value) {
      const next = Number(value);
      if (Number.isFinite(next)) speed = clamp(next, 0.25, 2);
    },
    // Seek in normalized cycle units, preserving pause and playback speed.
    seek(value) {
      const next = Number(value);
      if (!Number.isFinite(next)) return;
      phase = mod1(next);
      time = phase / HORSE_GAITS[gait].cadence;
      for (const name of Object.keys(weights)) weights[name] = name === gait ? 1 : 0;
      return applyPose(phase, time, weights);
    },
    setPaused(value) {
      paused = Boolean(value);
    },
    isPaused() {
      return paused;
    },
    reset() {
      gait = 'idle';
      speed = filteredSpeed = 1;
      phase = time = 0;
      paused = false;
      for (const name of Object.keys(weights)) weights[name] = name === 'idle' ? 1 : 0;
      rig.resetPose();
      applyPose(0, 0, weights);
    },
    getState() {
      return { gait, speed, paused, phase, time, weights: { ...weights }, ...lastDiagnostics };
    },
    // Only the pose changes. Playback state stays untouched. Useful
    // for offline skinning checks and reproducible thumbnails, without WebGL.
    samplePose(atPhase, name = gait, atTime = 0) {
      if (name === 'stand') name = 'idle';
      if (!Object.hasOwn(HORSE_GAITS, name)) throw new RangeError(`Unknown horse gait: ${name}`);
      for (const key of Object.keys(onePose)) onePose[key] = key === name ? 1 : 0;
      return applyPose(mod1(Number(atPhase) || 0), Number(atTime) || 0, onePose);
    },
  };
}
