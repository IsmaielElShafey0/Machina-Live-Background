import * as THREE from 'three';
import { Calavera } from './singer.js';
import { Retablo } from './retablo.js';
import { Ofrenda } from './world.js';
import { Performer } from '../../core/performer.js';
import { sdfCache } from '../../core/sdf.js';
import { Courtyard } from './courtyard.js';
import { KickEnvelope } from '../../core/glow.js';

export async function createScene(ctx) {
  const { scene, renderer, quality } = ctx;
  const stage = new Retablo(renderer, scene, quality);
  await sdfCache.open('calavera');
  const singer = new Calavera(quality);
  await sdfCache.close();
  scene.add(singer.group);
  const world = new Ofrenda(scene, quality);
  const yard = new Courtyard(scene), kick = new KickEnvelope(3.6);
  world.kick = singer.kick = kick;
  const anchors = { head: new THREE.Vector3(), roll: 0, emitters: [] };
  const fallbackPerformer = new Performer();
  const safeAudio = { spectrum: new Float32Array(96), peaks: new Float32Array(96) };
  const channels = ['jaw','voice','sibilance','sub','bass','lowMid','mid','high','level','energy','beat'];
  let fallback = false;
  const bounded = (v, lo = 0, hi = 1) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;
  ctx.log('Calavera: procedural porcelain, hinged mandible, flower eyes and candlelit ofrenda.');
  return {
    camera: {
      fov: 30, position: [0, 1.38, 9.6], target: [0, 1.32, 0], minAspect: 1.62,
      closeup: { position: [0.32, 2.15, 5.1], target: [0, 2.13, 0.25], mouth: [0, 1.55, 0.55] },
    },
    setPalette(p) { singer.setPalette(p); stage.setPalette(p); world.setPalette(p); yard.setPalette(p); },
    setPixelScale(h) { stage.setPixelScale(h); },
    update(dt, t, audio, perf, input) {
      // A first RAF can predate scene initialization. Keep negative startup time
      // from destabilizing the upstream spring; no shared state is modified.
      const step = bounded(dt, 0, .1);
      for (let i=0; i<channels.length; i++) { const key=channels[i]; safeAudio[key]=bounded(audio[key]); }
      safeAudio.tone=bounded(audio.tone,-1,1);safeAudio.active=audio.active;
      safeAudio.silentFor=Number.isFinite(audio.silentFor)?Math.max(0,audio.silentFor):0;
      safeAudio.beatCount=audio.beatCount;
      for(let i=0;i<96;i++){safeAudio.spectrum[i]=bounded(audio.spectrum[i]);safeAudio.peaks[i]=bounded(audio.peaks[i]);}
      fallbackPerformer.update(step,t,safeAudio,input);
      if (!fallback && (dt<0 || !Number.isFinite(perf.nod) || Math.abs(perf.nod)>1 || Math.abs(perf.pitch)>.5)) {
        fallback=true; ctx.log('Calavera: recovered invalid startup performer with bounded-time shared Performer.');
      }
      if(fallback) perf=fallbackPerformer;
      audio=safeAudio;dt=step;
      kick.update(dt, t, audio, perf); yard.update(dt, t, audio, perf, kick);
      singer.update(dt, t, audio, perf);
      singer.head.getWorldPosition(anchors.head);
      anchors.roll = perf.roll;
      stage.update(dt, t, audio, perf, anchors);
      world.update(dt, t, audio, perf);
    },
    debug(flags) {
      if (flags.has('nohalo')) stage.halo.visible = false;
      if (flags.has('nobeams')) for (const b of stage.beams || []) b.mesh.visible = false;
      world.debug(flags);
    },
  };
}
