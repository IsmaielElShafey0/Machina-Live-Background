import * as THREE from 'three';
import { AlienStage } from './chamber.js';
import { Suit } from './suit.js';
import { Envoy } from './envoy.js';
import { sdfCache } from '../../core/sdf.js';
import { Nexus } from './nexus.js';
import { KickEnvelope } from '../../core/glow.js';
import { Biome } from './biome.js';

export async function createScene(ctx){
 const {scene,renderer,quality}=ctx;
 const stage=new AlienStage(renderer,scene,quality);
 stage.arches.visible=false;   // the thin ribs are replaced by the cathedral in nexus.js
 const nexus=new Nexus(scene),biome=new Biome(scene,quality),kick=new KickEnvelope(3.6);
 const body=new THREE.Group();scene.add(body);
 const suit=new Suit({shadows:quality.shadows});body.add(suit.group);
 await sdfCache.open('alien');const head=new Envoy({shadows:quality.shadows});await sdfCache.close();body.add(head.group);
 suit.bindHead(head.group);
 const anchors={head:new THREE.Vector3(),roll:0,emitters:suit.emitters.map(()=>new THREE.Vector3())};
 ctx.log('VOX-9: SDF-sculpted envoy head with a skinned mandible, almond lenses, frill, living resonance chamber');
 return {
  camera:{fov:30,position:[0,1.56,9.6],target:[0,1.43,0],minAspect:1.62,closeup:{position:[.28,2.08,4.75],target:[0,2.16,.08],mouth:[0,1.48,.52]}},
  setPalette(p){stage.setPalette(p);suit.setPalette(p);head.setPalette(p);nexus.setPalette(p);biome.setPalette(p);},
  setPixelScale(h){stage.setPixelScale(h);},
  update(dt,t,audio,perf){kick.update(dt,t,audio,perf);nexus.update(dt,t,audio,perf,kick);biome.update(dt,t,audio,perf,kick);suit.kick=head.kick=kick;body.position.y=perf.breathe*.015-audio.beat*.010;head.update(dt,t,audio,perf);suit.update(dt,t,audio,perf);body.updateWorldMatrix(true,true);anchors.head.setFromMatrixPosition(head.group.matrixWorld);anchors.roll=perf.roll;for(let i=0;i<suit.emitters.length;i++)anchors.emitters[i].setFromMatrixPosition(suit.emitters[i].matrixWorld);stage.update(dt,t,audio,perf,anchors);},
  debug(flags){stage.debug(flags);biome.debug(flags);}
 };
}
