import * as THREE from 'three';
import { RunicStage } from './stage.js';
import { Wyrm } from './wyrm.js';
import { sdfCache } from '../../core/sdf.js';
import { DragonWorld } from './world.js';
import { DragonBreath } from './breath.js';
import { Eruptions } from './eruption.js';

export async function createScene(ctx){
  const stage=new RunicStage(ctx.renderer,ctx.scene,ctx.quality);
  const world=new DragonWorld(ctx.scene,ctx.quality);
  await sdfCache.open('dragon');const dragon=new Wyrm({shadows:ctx.quality.shadows});await sdfCache.close();ctx.scene.add(dragon.group);
  const breath=new DragonBreath(ctx.scene,ctx.quality);
  const eruptions=new Eruptions(ctx.scene,ctx.quality);
  const anchors={head:new THREE.Vector3(),mouth:new THREE.Vector3(),direction:new THREE.Vector3(),nostrils:[new THREE.Vector3(),new THREE.Vector3()],emitters:[],roll:0};
  anchors.emitters=anchors.nostrils;
  ctx.log('Draco: SDF-sculpted obsidian wyrm, lava-seamed scales, sealed singing jaw, molten heart, volcanoes erupting on hard beats');
  return {
    camera:{fov:30,position:[0,2.1,8.3],target:[0,1.68,0],minAspect:1.62,closeup:{position:[0.75,2.75,4.5],target:[0,2.15,0.3],mouth:[0,1.86,0.9]}},
    setPalette(p){stage.setPalette(p);world.setPalette(p);dragon.setPalette(p);breath.setPalette(p);eruptions.setPalette(p);},
    setPixelScale(h){stage.setPixelScale(h);world.setPixelScale(h);breath.setPixelScale(h);},
    setView(v){eruptions.setView(v);},
    update(dt,t,a,p){
      // The host now clamps dt before audio/acting; a zero-delta frame must not reset them.
      if(!(dt>0) || !Number.isFinite(dt))return;
      if(a.level<0 || p.mouth.open<0)return;
      dragon.update(dt,t,a,p);dragon.anchors(anchors);anchors.roll=p.roll;stage.update(dt,t,a,p,anchors);world.update(dt,t,a,p);breath.update(dt,t,a,p,anchors);
      // Hard beats set the volcanoes off; a big eruption flares the lava across the whole valley.
      eruptions.update(dt,t,a,p);world.hell.u.uFlash.value=Math.max(world.hell.u.uFlash.value,eruptions.flash);
    },
    debug(flags){if(flags.has('nohalo'))stage.halo.visible=false;if(flags.has('nodust')){stage.dust.visible=false;stage.sparks.visible=false;}world.debug(flags);breath.debug(flags);eruptions.debug(flags);},
  };
}
