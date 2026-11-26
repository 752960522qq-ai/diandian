// Run from the repository root with the same Three dependency as bake.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { appHarness } from '../weapon_v6_two/app_state_harness.mjs';

const lab = await appHarness('diandian', 'production');
const { r } = lab;
const bank = JSON.parse(fs.readFileSync(new URL('../../assets/animations/diandian_equipped/catalog.json', import.meta.url)));
assert.deepEqual(Object.keys(bank).sort(), Object.keys(r.cfg.weapons).sort());
const bone = name => r.model.bones.get('mixamorig:' + name);
const position = joint => joint.getWorldPosition(new THREE.Vector3());
const chains = [];
for (const side of ['Left', 'Right']) {
  for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
    chains.push([1, 2, 3, 4].map(i => bone(side + 'Hand' + finger + i)));
  }
}
let actions = 0, frames = 0;
for (const [id, item] of Object.entries(bank)) {
  for (const [motion, spec] of Object.entries(item.actions)) {
    lab.selectWeapon(id);
    lab.setMotion(motion);
    lab.frame(.005);
    const state = r.attachment.getState();
    assert.equal(state.selectedWeapon, id);
    assert.equal(state.motion, motion);
    assert.equal(state.visible, motion !== 'RocketDraw');
    assert.ok(Math.abs(spec.duration - r.duration(id, motion)) < 1e-5);
    const steps = Math.max(1, Math.ceil(spec.duration * 60));
    for (let i = 0; i <= steps; i++) {
      const t = spec.duration * i / steps;
      const pose = r.poseAt(id, motion, t);
      if (!pose.visible) continue;
      for (const chain of chains) {
        const [a, b, c, d] = chain.map(position);
        const first = b.clone().sub(a), second = c.clone().sub(b), third = d.clone().sub(c);
        const near = THREE.MathUtils.radToDeg(first.angleTo(second));
        const far = THREE.MathUtils.radToDeg(second.angleTo(third));
        assert.ok(near < 97 && far < 71, `${id}/${motion} at ${t} — ${chain[1].name} bends ${near}, ${far}`);
      }
      if (r.cfg.weapons[id].type === 'pistol' && motion === 'RifleRun') {
        const wrist = position(bone('LeftHand'));
        const elbow = position(bone('LeftForeArm'));
        const knuckle = position(bone('LeftHandMiddle1'));
        const angle = THREE.MathUtils.radToDeg(wrist.clone().sub(elbow).angleTo(knuckle.sub(wrist)));
        assert.ok(angle < 52, `${id}: support wrist ${angle} at ${t}`);
      }
      frames++;
    }
    actions++;
  }
}
// Scrubbing back to an identical time after another weapon must restore the same pose.
function poseSignature() {
  r.poseAt('m870', 'ShotgunPump', .408);
  return chains.flatMap(chain => chain.flatMap(joint => position(joint).toArray()));
}
const first = poseSignature();
r.poseAt('pf89', 'RocketDiscard', .27);
const replay = poseSignature();
assert.ok(first.every((number, i) => Math.abs(number - replay[i]) < 1e-6));
console.log(`Verified ${Object.keys(bank).length} weapons, ${actions} selectable actions and ${frames} visible poses.`);
