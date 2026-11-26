// Run from the repository root with Node and three 0.180.0.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { runtime } from '../weapon_v6_two/runtime.mjs';
import { decode, encode } from '../qa/validate_pf89.mjs';
import { fixedGunMotions, installFixedGunMotions } from '../../web/motion-labs/diandian-classic-motion-lab/fixed-machine-gun.js';
import { rocketLabels, rocketMotions } from '../../web/motion-labs/diandian-classic-motion-lab/rocket-motion.js';
import { selectableMotions } from '../../web/motion-labs/diandian-classic-motion-lab/motion-catalog.js';

const r = await runtime('diandian');
installFixedGunMotions(r.model);
const output = path.resolve('assets/animations/diandian_equipped');
fs.mkdirSync(output, {recursive:true});
const {g: source} = decode(r.file);
const body = source.nodes.filter(n => n.name.startsWith('mixamorig:'));
const indices = new Map(body.map((n, i) => [n.name, i]));
const bones = body.map(n => r.model.bones.get(n.name));
const rifle = ['RifleIdle','RifleWalk','RifleRun','RifleAimingIdle','FiringRifle','Reloading'];
const pistol = ['PistolIdle','PistolWalk','RifleRun','PistolAimingIdle','PistolShooting','Reloading'];
const shotgun = ['ShotgunAimLevel','ShotgunAimUp','ShotgunAimDown','ShotgunPump'];
const info = JSON.parse(fs.readFileSync(r.dir+'/assets/rig_info.json'));
const labels = new Map([...info.motions,...rocketMotions,...fixedGunMotions].map(x => [x.name,x.label]));
for (const [id, label] of Object.entries({PistolShooting:'手枪射击',ShotgunAimLevel:'平视瞄准',ShotgunAimUp:'上仰瞄准',ShotgunAimDown:'下俯瞄准',ShotgunPump:'拉泵'})) labels.set(id,label);
const catalog = {};

function actions(id, type) {
  if (type === 'pistol') return pistol;
  if (type === 'rocket') return [...Object.keys(rocketLabels), ...selectableMotions(rocketMotions).map(x => x.name)];
  if (type === 'emplacement') return fixedGunMotions.map(x => x.name);
  if (type === 'shotgun') return [...rifle,...(id === 'm870' ? shotgun : ['ShotgunPump'])];
  return rifle;
}

// Reduce time samples only when all omitted intermediate samples still match
// linear translation or the actual spherical rotation within tolerance.
function simplify(values, angular, tolerance) {
  const V = angular ? THREE.Quaternion : THREE.Vector3;
  const test = new V();
  const keep = new Set([0,values.length-1]);
  const pending = [[0,values.length-1]];
  while (pending.length) {
    const [start,end] = pending.pop();
    let error = tolerance, worst = -1;
    for (let i=start+1; i<end; i++) {
      const f = (i-start)/(end-start);
      if (angular) test.slerpQuaternions(values[start],values[end],f);
      else test.lerpVectors(values[start],values[end],f);
      const delta = angular ? test.angleTo(values[i]) : test.distanceTo(values[i]);
      if (delta > error) { error=delta; worst=i; }
    }
    if (worst >= 0) { keep.add(worst); pending.push([start,worst],[worst,end]); }
  }
  const unique = [...keep].sort((a,b) => a-b);
  if (unique.length===2 && (angular ? values[0].angleTo(values.at(-1)) : values[0].distanceTo(values.at(-1))) < 1e-9) return [0];
  return unique;
}

for (const [id, spec] of Object.entries(r.cfg.weapons)) {
  const gun = r.attachment.weapons.get(id), visual = gun.children[0];
  const parts = id==='m870' ? r.attachment.pumpParts : id==='type97hawk' ? r.attachment.type97PumpParts : [];
  const nodes = body.map(n => {
    const result = {name:n.name.replace(':','_')};
    for (const field of ['translation','rotation','scale']) if(n[field]) result[field]=n[field];
    const children = (n.children || []).map(i => indices.get(source.nodes[i].name)).filter(i => i!==undefined);
    if (children.length) result.children=children;
    return result;
  });
  const anchor = nodes.push({name:'ReviewedProp'})-1;
  nodes[indices.get('mixamorig:RightHand')].children.push(anchor);
  for (const [i] of parts.entries()) nodes.push({name:'ReviewedPart'+i});
  if (parts.length) nodes[anchor].children=parts.map((_,i)=>anchor+1+i);
  const doc = {asset:{version:'2.0'},scene:0,scenes:[{nodes:[indices.get('mixamorig:Hips')]}],nodes,animations:[],accessors:[],bufferViews:[],buffers:[]};
  const chunks=[];
  let length=0;
  function append(numbers,type,count) {
    const data = Buffer.from(new Float32Array(numbers).buffer);
    chunks.push(data);
    const view = doc.bufferViews.push({buffer:0,byteOffset:length,byteLength:data.length})-1;
    length+=data.length;
    const acc = {bufferView:view,componentType:5126,count,type};
    if (type==='SCALAR') { acc.min=[numbers[0]]; acc.max=[numbers.at(-1)]; }
    return doc.accessors.push(acc)-1;
  }
  const names=actions(id,spec.type);
  catalog[id]={display_name:spec.display_name, parts:parts.map(x=>x.object.name), actions:{}};
  for (const name of names) {
    const duration = r.duration(id,name);
    const fps = /Firing|Fire|Shooting|Pump|RocketDiscard|RocketDraw/.test(name) ? 120 : 60;
    const frames = Math.max(1,Math.ceil(duration*fps));
    const tracks = nodes.map(()=>({rotation:[],translation:[],scale:[]}));
    for (let i=0; i<=frames; i++) {
      const time = i*duration/frames;
      r.poseAt(id,name,time);
      for (let b=0; b<bones.length; b++) {
        tracks[b].rotation.push(bones[b].quaternion.clone().normalize());
        tracks[b].translation.push(bones[b].position.clone());
        tracks[b].scale.push(bones[b].scale.clone());
      }
      const reg = r.attachment.bones.RightHand.matrixWorld.clone().invert().multiply(visual.matrixWorld);
      const pos=new THREE.Vector3(), rot=new THREE.Quaternion(), scale=new THREE.Vector3();
      reg.decompose(pos,rot,scale);
      tracks[anchor].translation.push(pos); tracks[anchor].rotation.push(rot.normalize()); tracks[anchor].scale.push(scale);
      parts.forEach(({object},j)=>tracks[anchor+1+j].translation.push(object.position.clone()));
    }
    const anim={name,channels:[],samplers:[]}, inputs=new Map();
    tracks.forEach((tr,b)=>{
      for (const [property,values] of Object.entries(tr)) {
        if (!values.length) continue;
        const angular=property==='rotation';
        const keys=simplify(values,angular,angular ? .0035 : .00012);
        if (b<body.length && keys.length===1 && property!=='rotation') {
          const fallback = property==='scale' ? [1,1,1] : [0,0,0];
          if (values[0].distanceTo(new THREE.Vector3().fromArray(nodes[b][property] || fallback))<1e-7 && nodes[b].name!=='mixamorig_Hips') continue;
        }
        const signature=keys.join(',');
        if(!inputs.has(signature)) inputs.set(signature,append(keys.map(k=>k*duration/frames),'SCALAR',keys.length));
        const packed=[];let previous;
        for(const k of keys){
          const value=values[k].toArray();
          if(angular && previous && value.reduce((s,x,j)=>s+x*previous[j],0)<0) for(let j=0;j<4;j++)value[j]=-value[j];
          packed.push(...value); previous=value;
        }
        const out=append(packed,angular?'VEC4':'VEC3',keys.length);
        const sampler=anim.samplers.push({input:inputs.get(signature),output:out,interpolation:'LINEAR'})-1;
        anim.channels.push({sampler,target:{node:b,path:property}});
      }
    });
    doc.animations.push(anim);
    const entry = [...info.motions,...rocketMotions,...fixedGunMotions].find(x=>x.name===name);
    const loop = entry?.loop!==false && !['PistolShooting','ShotgunPump','Reloading'].includes(name) && !(name==='FiringRifle' && ['rocket','shotgun'].includes(spec.type));
    catalog[id].actions[name]={label:(id==='pf89' && rocketLabels[name]) || labels.get(name) || name, duration, loop};
  }
  doc.buffers=[{byteLength:length}];
  fs.writeFileSync(path.join(output,id+'.glb'),encode(doc,Buffer.concat(chunks)));
}
fs.writeFileSync(path.join(output,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
