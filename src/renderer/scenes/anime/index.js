import * as THREE from 'three';
import { Aiko } from './character.js';
import { IdolWorld } from './world.js';

export function createScene(ctx){
  const world=new IdolWorld(ctx.renderer,ctx.scene,ctx.quality);
  const idol=new Aiko();ctx.scene.add(idol.group);
  const anchors={head:new THREE.Vector3(),roll:0,emitters:[]};
  ctx.log('AIKO: original procedural vector layers, continuous shader visemes, pooled concert effects');
  return {
    camera:{fov:30,position:[0,1.35,8.8],target:[0,1.33,0],minAspect:1.62,closeup:{position:[.10,2.11,4.25],target:[0,2.10,0]}},
    setPalette(p){idol.setPalette(p);world.setPalette(p);},
    setPixelScale(h){world.setPixelScale(h);},
    update(dt,t,audio,perf){idol.update(dt,t,audio,perf);idol.headWorldPosition(anchors.head);anchors.roll=perf.roll;world.update(dt,t,audio,perf,anchors);},
    debug(flags){world.debug(flags);},
  };
}
