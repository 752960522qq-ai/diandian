import * as THREE from 'three';
import { bodyClearance, gripAngles, gripClearance } from './grip-clearance.js';

const rad = THREE.MathUtils.degToRad;
const digits = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const sides = ['Left', 'Right'];
const v = () => new THREE.Vector3();
const q = () => new THREE.Quaternion();
const worldPosition = bone => bone.getWorldPosition(v());

/** Ease into the limit, keeping the original pose and slope below the soft range. */
function softLimit(angle, limit, margin) {
  const start = limit - margin;
  return angle <= start ? angle : limit - margin * Math.exp(-(angle - start) / margin);
}

export class HandPose {
  constructor(attachment) {
    this.attachment = attachment;
    this.fingers = [];
    const model = attachment.model;
    const rest = new Map();
    model.root.traverse(mesh => {
      if (!mesh.isSkinnedMesh) return;
      const {bones, boneInverses} = mesh.skeleton;
      for (const [i, bone] of bones.entries()) {
        if (rest.has(bone) || !/Hand(Thumb|Index|Middle|Ring|Pinky)[23]$/.test(bone.name)) continue;
        const parent = bones.indexOf(bone.parent);
        if (parent < 0) continue;
        const local = boneInverses[parent].clone().multiply(boneInverses[i].clone().invert());
        rest.set(bone, q().setFromRotationMatrix(new THREE.Matrix4().extractRotation(local)));
      }
    });
    for (const side of sides) {
      for (const digit of digits) {
        for (const segment of [2, 3]) {
          const name = 'mixamorig:' + side + 'Hand' + digit;
          const joint = model.bones.get(name + segment);
          const tip = model.bones.get(name + (segment + 1));
          if (!rest.has(joint) || !tip) continue;
          this.fingers.push({
            joint, rest: rest.get(joint), proximal: joint.position.clone().normalize(),
            distal: tip.position.clone().normalize(),
            bendLimit: rad(digit === 'Thumb' ? (segment === 2 ? 77 : 70) : (segment === 2 ? 96 : 69)),
            twistLimit: rad(digit === 'Thumb' ? 55 : 42)
          });
        }
      }
    }
  }

  fingersFollowSource() {
    for (const {joint, rest, proximal, distal, bendLimit, twistLimit} of this.fingers) {
      const rotation = joint.quaternion;
      // The twist axis is the segment leading to the next knuckle in local space.
      // Removing excess roll first leaves its endpoint in the same place.
      const delta = rest.clone().invert().multiply(rotation);
      const projection = delta.x * distal.x + delta.y * distal.y + delta.z * distal.z;
      const roll = 2 * Math.atan2(delta.w < 0 ? -projection : projection, Math.abs(delta.w));
      const residual = Math.sign(roll) * softLimit(Math.abs(roll), twistLimit, rad(5)) - roll;
      const direction = distal.clone().applyQuaternion(rotation);
      const bend = proximal.angleTo(direction);
      const excess = bend - softLimit(bend, bendLimit, rad(5));
      if (Math.abs(residual) + excess < 1e-7) continue;
      this.attachment.saveBone(joint);
      rotation.multiply(q().setFromAxisAngle(distal, residual));
      if (excess > 1e-7) {
        const towardStraight = q().setFromUnitVectors(direction, proximal);
        rotation.premultiply(q().slerp(towardStraight, excess / bend));
      }
      rotation.normalize();
      joint.updateMatrixWorld(true);
    }
  }

  // Fit a two-link chain from the *current animated elbow*. Keeping its pole
  // and the wrist's world rotation preserves the original beat of the motion.
  moveWrist(side, target, rotation, poleBlend = 0) {
    const a = this.attachment, upper = a.bones[side + 'Arm'];
    const fore = a.bones[side + 'ForeArm'], hand = a.bones[side + 'Hand'];
    const shoulder = worldPosition(upper), elbow = worldPosition(fore), wrist = worldPosition(hand);
    const upperLength = elbow.distanceTo(shoulder), lowerLength = wrist.distanceTo(elbow);
    const reach = target.clone().sub(shoulder), length = reach.length();
    if (length < 1e-6) return;
    const axis = reach.multiplyScalar(1 / length);
    const along = THREE.MathUtils.clamp(length, Math.abs(upperLength - lowerLength) + .0001, upperLength + lowerLength - .0001);
    const pole = elbow.clone().sub(shoulder).addScaledVector(axis, -elbow.clone().sub(shoulder).dot(axis));
    if (pole.lengthSq() < 1e-12) return;
    pole.normalize();
    if (poleBlend) {
      const middle = a.model.bones.get('mixamorig:' + side + 'HandMiddle1');
      const ideal = middle.position.clone().normalize().applyQuaternion(rotation).negate();
      ideal.addScaledVector(axis, -ideal.dot(axis));
      if (ideal.lengthSq() > 1e-8) {
        ideal.normalize();
        const turn = Math.atan2(v().crossVectors(pole, ideal).dot(axis), pole.dot(ideal));
        pole.applyAxisAngle(axis, THREE.MathUtils.clamp(turn, -rad(42), rad(42)) * poleBlend);
      }
    }
    const x = (upperLength ** 2 - lowerLength ** 2 + along ** 2) / (2 * along);
    const y = Math.sqrt(Math.max(0, upperLength ** 2 - x ** 2));
    const desired = axis.clone().multiplyScalar(x).addScaledVector(pole, y);
    for (const bone of [upper, fore, hand]) a.saveBone(bone);
    a.turnToward(upper, elbow.sub(shoulder), desired);
    const movedElbow = worldPosition(fore);
    a.turnToward(fore, worldPosition(hand).sub(movedElbow), shoulder.addScaledVector(axis, along).sub(movedElbow));
    a.setWorldQuaternion(hand, rotation);
  }

  relaxRunningWrist() {
    const a = this.attachment, hand = a.bones.LeftHand;
    const middle = a.model.bones.get('mixamorig:LeftHandMiddle1');
    const wrist = worldPosition(hand), rotation = hand.getWorldQuaternion(q());
    this.moveWrist('Left', wrist, rotation, 1);
    const forearm = wrist.clone().sub(worldPosition(a.bones.LeftForeArm)).normalize();
    const palm = worldPosition(middle).sub(wrist);
    const direction = palm.clone().normalize(), bend = direction.angleTo(forearm);
    const excess = bend - softLimit(bend, rad(45), rad(7));
    if (excess <= 1e-7) return;
    const swing = q().slerp(q().setFromUnitVectors(direction, forearm), excess / bend);
    // Rotate about the body of the hand so the hand stays with its animated contact.
    palm.multiplyScalar(.62);
    const target = wrist.clone().add(palm).sub(palm.clone().applyQuaternion(swing));
    this.moveWrist('Left', target, swing.multiply(rotation));
  }

  unloadWristTwist(side) {
    const a = this.attachment, fore = a.bones[side + 'ForeArm'], hand = a.bones[side + 'Hand'];
    const rest = a.bindHandQuaternions.get(hand);
    if (!rest) return;
    const delta = hand.quaternion.clone().multiply(rest.clone().invert());
    const axis = hand.position.clone().normalize();
    const projected = v().set(delta.x, delta.y, delta.z).dot(axis);
    const roll = 2 * Math.atan2(delta.w < 0 ? -projected : projected, Math.abs(delta.w));
    const excess = Math.abs(roll) - softLimit(Math.abs(roll), rad(63), rad(8));
    if (excess < 1e-6) return;
    a.saveBone(fore);
    a.saveBone(hand);
    a.distributeAxialTwist(fore, hand, hand.getWorldQuaternion(q()), excess / Math.abs(roll));
  }

  clearance(curve, side, phase) {
    const keys = curve?.[side];
    if (!keys) return v();
    if (keys.length === 1) return v().fromArray(keys[0]);
    const key = THREE.MathUtils.clamp(phase, 0, 1) * (keys.length - 1);
    const left = Math.floor(key), right = Math.min(left + 1, keys.length - 1);
    return v().fromArray(keys[left]).lerp(v().fromArray(keys[right]), THREE.MathUtils.smoothstep(key - left, 0, 1));
  }

  fitAngles(side, first, second, amount) {
    if (!first && !second) return;
    const a = this.attachment;
    const mix = THREE.MathUtils.lerp;
    const upper = a.bones[side + 'Arm'], hand = a.bones[side + 'Hand'];
    const elbow = mix(first?.[side + 'Elbow'] || 0, second?.[side + 'Elbow'] || 0, amount);
    if (elbow) {
      const axis = worldPosition(hand).sub(worldPosition(upper)).normalize();
      const handRotation = hand.getWorldQuaternion(q());
      a.saveBone(upper);
      a.saveBone(hand);
      a.setWorldQuaternion(upper, q().setFromAxisAngle(axis, rad(elbow)).multiply(upper.getWorldQuaternion(q())));
      a.setWorldQuaternion(hand, handRotation);
    }
    const knuckle = digit => a.model.bones.get('mixamorig:' + side + 'Hand' + digit + '1');
    const across = worldPosition(knuckle('Index')).sub(worldPosition(knuckle('Pinky'))).normalize();
    const normal = across.clone().cross(worldPosition(knuckle('Middle')).sub(worldPosition(hand))).normalize();
    for (const digit of digits) {
      const a0 = first?.[side + digit], a1 = second?.[side + digit];
      if (!a0 && !a1) continue;
      const bend = mix(a0?.[0] || 0, a1?.[0] || 0, amount);
      const spread = mix(a0?.[1] || 0, a1?.[1] || 0, amount);
      const joint = knuckle(digit);
      const adjustment = q().setFromAxisAngle(normal, rad(spread)).multiply(q().setFromAxisAngle(across, rad(bend)));
      a.saveBone(joint);
      a.setWorldQuaternion(joint, adjustment.multiply(joint.getWorldQuaternion(q())));
    }
  }

  clearSleeves(motion, gun) {
    const a = this.attachment, body = bodyClearance[a.selectedWeapon]?.[motion];
    if (!body) return;
    const right = worldPosition(a.bones.RightArm).sub(worldPosition(a.bones.LeftArm)).normalize();
    const up = worldPosition(a.bones.Head).sub(worldPosition(a.bones.Spine2)).normalize();
    const front = v().crossVectors(up, right).normalize();
    const offset = ([x, y, z]) => v().addScaledVector(right, x * .001)
      .addScaledVector(up, y * .001).addScaledVector(front, z * .001);
    if (body.rig) {
      const shift = offset(body.rig);
      gun.position.add(shift);
      gun.updateMatrixWorld(true);
      for (const field of ['supportTargetWorld', 'rightSurfaceTargetWorld', 'triggerTargetWorld']) {
        if (a.state[field]) a.state[field] = v().fromArray(a.state[field]).add(shift).toArray();
      }
      a.state.weaponPosition = gun.position.toArray();
    }
    for (const side of sides) {
      const shift = body[side] || body.rig;
      const hand = a.bones[side + 'Hand'];
      if (shift) this.moveWrist(side, worldPosition(hand).add(offset(shift)), hand.getWorldQuaternion(q()));
      if (body[side + 'Elbow']) this.fitAngles(side, body, body, 0);
    }
  }

  update(motion, time, animation) {
    const a = this.attachment;
    const rocketTransition = a.selectedWeapon === 'pf89' && (motion === 'RocketDraw' || motion === 'RocketDiscard');
    if (!a.state.visible && !rocketTransition) return;
    // Remember the skin contact on each palm before moving the arm.
    const palms = sides.map(side => {
      const point = a.state[side.toLowerCase() + 'PalmWorld'];
      return point && a.bones[side + 'Hand'].worldToLocal(v().fromArray(point));
    });
    if (a.config.weapons[a.selectedWeapon].type === 'pistol' && motion === 'RifleRun') this.relaxRunningWrist();
    this.fingersFollowSource();
    const gun = a.weapons.get(a.selectedWeapon), poses = gripClearance[a.selectedWeapon];
    if (!poses) return;
    const base = poses[motion];
    const activeClip = animation.activeClips?.[0]?.name || a.state.actualClip;
    const duration = a.model.actions.get(activeClip)?.getClip().duration || 1;
    const phase = time / duration;
    const pitch = a.selectedWeapon === 'm870' ? (animation.aimPitch || 0) : 0;
    const lower = Math.floor(pitch * 2) / 2, upper = Math.ceil(pitch * 2) / 2;
    const lowerPose = poses[motion + '@' + lower] || base, upperPose = poses[motion + '@' + upper] || base;
    const angles = gripAngles[a.selectedWeapon] || {};
    const lowerAngles = angles[motion + '@' + lower] || angles[motion], upperAngles = angles[motion + '@' + upper] || angles[motion];
    for (const side of sides) {
      const hand = a.bones[side + 'Hand'];
      const delta = this.clearance(lowerPose, side, phase);
      if (upper !== lower) delta.lerp(this.clearance(upperPose, side, phase), (pitch - lower) * 2);
      if (delta.lengthSq() > 1e-8) {
        const translation = delta.multiplyScalar(.001).multiply(gun.scale).applyQuaternion(gun.quaternion);
        this.moveWrist(side, worldPosition(hand).add(translation), hand.getWorldQuaternion(q()));
        const target = side === 'Left' ? 'supportTargetWorld' : 'rightSurfaceTargetWorld';
        if (a.state[target]) a.state[target] = v().fromArray(a.state[target]).add(translation).toArray();
      }
      this.fitAngles(side, lowerAngles, upperAngles, (pitch - lower) * 2);
      if (motion === 'Reloading') this.unloadWristTwist(side);
    }
    this.clearSleeves(motion, gun);
    for (const [i, side] of sides.entries()) {
      if (!palms[i]) continue;
      const prefix = side.toLowerCase();
      const palm = a.bones[side + 'Hand'].localToWorld(palms[i]);
      a.state[prefix + 'PalmWorld'] = palm.toArray();
      const target = side === 'Left' ? a.state.supportTargetWorld : a.state.rightSurfaceTargetWorld;
      if (!target) continue;
      if (a.state[prefix + 'TargetWorld']) a.state[prefix + 'TargetWorld'] = target;
      if (a.state[prefix + 'ContactErrorM'] != null) {
        a.state[prefix + 'ContactErrorM'] = palm.distanceTo(v().fromArray(target));
      }
    }
    if (a.state.triggerTargetWorld) {
      const tip = a.model.bones.get('mixamorig:RightHandIndex4');
      a.state.triggerContactErrorM = worldPosition(tip).distanceTo(v().fromArray(a.state.triggerTargetWorld));
    }
    if (a.state.shoulderTargetWorld && a.config.weapons[a.selectedWeapon].butt_contact) {
      const contact = gun.localToWorld(v().fromArray(a.config.weapons[a.selectedWeapon].butt_contact));
      a.state.shoulderContactWorld = contact.toArray();
      a.state.shoulderContactErrorM = contact.distanceTo(v().fromArray(a.state.shoulderTargetWorld));
    }
  }
}
