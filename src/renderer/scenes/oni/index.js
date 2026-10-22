import { Stage } from '../../core/stage.js';
import { Oni } from './character.js';
import { World } from './world.js';
import { LunarHalo } from './halo.js';
import { createSafeSignals, updateSafeSignals } from './signals.js';
import { sdfCache } from '../../core/sdf.js';
import { Precinct } from './precinct.js';
import { Aura } from './aura.js';

export async function createScene(ctx){
 const {scene,renderer,quality}=ctx;
 const stage=new Stage(renderer,scene,quality,{
  background:0x010204,fog:{color:0x04060c,density:.026},halo:false,dust:false,sparks:false,
  lights:{
   key:{position:[-3.2,5.2,5.6],target:[0,1.3,0],intensity:145},
   rims:{left:[-3.4,3.4,-2],right:[3.4,3.4,-2],target:[0,1.1,0],intensity:65},
   under:{position:[0,-1.8,3],intensity:1},core:false
  },
  beams:{positions:[[-4.3,5,-3.8],[4.3,5,-3.8]],tilt:.19,intensity:.30,colors:['primary','secondary']}
 });
 const world=new World(scene,quality),precinct=new Precinct(scene,quality),halo=new LunarHalo(scene),oni=(await sdfCache.open('oni'),new Oni({shadows:quality.shadows}));await sdfCache.close();scene.add(oni.group);const aura=new Aura(oni.body);const anchors={},safe=createSafeSignals();
 return {
  camera:{fov:30,position:[0,1.9,8.75],target:[0,1.74,0],minAspect:1.62,closeup:{position:[.35,1.95,5.4],target:[0,1.68,.25],mouth:[0,1.33,.85]}},
  setPalette(p){stage.setPalette(p);scene.environmentIntensity=.55;world.setPalette(p);precinct.setPalette(p);aura.setPalette(p);halo.setPalette(p);oni.setPalette(p);},
  setPixelScale(h){stage.setPixelScale(h);world.setPixelScale?.(h);precinct.setPixelScale(h);},
  update(dt,t,a,perf){updateSafeSignals(safe,perf,a,t);dt=Math.max(0,Math.min(.1,dt));oni.update(dt,t,a,safe);world.update(dt,t,a,safe);precinct.update(dt,t,a,safe,world.kick,ctx.camera);aura.update(dt,t,a,safe,world.kick);halo.update(dt,t,a,safe);stage.update(dt,t,a,safe,anchors);if(stage.key)stage.key.intensity*=.45+.55*safe.dim;},
  debug(flags){world.debug(flags);precinct.debug(flags);if(flags.has('nohalo'))halo.group.visible=false;if(flags.has('nobeams'))aura.mesh.visible=false;if(flags.has('nobeams'))for(const b of stage.beams)b.mesh.visible=false;}
 };
}
