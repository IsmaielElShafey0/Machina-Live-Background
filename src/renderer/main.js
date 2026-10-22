import * as THREE from 'three';
import { AudioEngine } from './audio.js';
import { Performer } from './core/performer.js';
import { resolvePalette } from './core/palette.js';
import { createPost } from './post.js';
import { Hud } from './hud.js';

const bridge = window.machina || {
  demo: new URLSearchParams(location.search).has('demo'), snapshot: false, snapshotAt: 3.4, wallpaper: false,
  getSettings: async () => ({}), onSettings() {}, onCursor() {}, onCovered() {}, onPcm: null, log: console.log, snapshotReady() {},
};

window.addEventListener('error', (e) => bridge.log(`renderer error: ${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => bridge.log(`renderer rejection: ${e.reason && (e.reason.stack || e.reason)}`));

const DEBUG = new Set(location.hash.slice(1).split(',').filter(Boolean));
// Snapshot review of head turns (--view=lookleft,lookup, ...): pin the gaze, and so the head pose.
const DEBUG_LOOK = ['lookleft', 'lookright', 'lookup', 'lookdown'].some((f) => DEBUG.has(f))
  ? { x: (DEBUG.has('lookright') ? 1.2 : 0) - (DEBUG.has('lookleft') ? 1.2 : 0), y: (DEBUG.has('lookdown') ? 1 : 0) - (DEBUG.has('lookup') ? 0.6 : 0) }
  : null;

const QUALITY = {
  ultra: { name: 'ultra', scale: 1.0, msaa: 4, shadows: true, shadowSize: 2048, dust: 2600, bloom: true },
  high: { name: 'high', scale: 1.0, msaa: 4, shadows: true, shadowSize: 1024, dust: 2000, bloom: true },
  balanced: { name: 'balanced', scale: 0.8, msaa: 2, shadows: false, shadowSize: 512, dust: 1400, bloom: true },
  battery: { name: 'battery', scale: 0.6, msaa: 0, shadows: false, shadowSize: 512, dust: 700, bloom: true, maxFps: 30 },
};

let settings = {
  quality: 'high', fps: 60, sensitivity: 1, followMouse: true, hud: true, paused: false,
  ...(await bridge.getSettings()),
};

// ------------------------------------------------------------------ renderer

const q = QUALITY[settings.quality] || QUALITY.high;
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.info.autoReset = false;
renderer.shadowMap.enabled = q.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // refreshed at ~30 Hz in the loop
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 80);
const post = createPost(renderer, scene, camera, q, DEBUG);
const hud = new Hud(document.getElementById('hud'));
const performer = new Performer();

// ------------------------------------------------------------------ scene

let meta = settings.sceneMeta;
let active = null;

// Added wallpapers that aren't code play through Machina's own players (src/renderer/kinds/). Every
// wallpaper's folder is served at ./scenes/<id>/ (src/main/protocol.js), so ctx.asset() finds its files.
const KINDS = { video: './kinds/media.js', image: './kinds/media.js', web: './kinds/web.js', portrait: './kinds/portrait.js' };

async function loadScene(m) {
  const mod = await import(KINDS[m.type] || `./scenes/${m.id}/index.js`);
  const base = new URL(`./scenes/${encodeURIComponent(m.id)}/`, location.href);
  const asset = (file) => new URL(String(file).split('/').map(encodeURIComponent).join('/'), base).href;
  const ctx = { THREE, renderer, scene, camera, quality: q, debug: DEBUG, meta: m, log: bridge.log, asset, options: settings.wallpaperOptions || {} };
  return await mod.createScene(ctx);
}

// Audio starts before any scene code runs (an added scene must not be the first to ask for capture).
const audio = new AudioEngine({ demo: bridge.demo });
audio.start({ native: settings.nativeAudio });

// The scene the settings ask for; `meta` becomes Machina's if it can't load.
const requested = meta && meta.id;
try {
  active = await loadScene(meta);
} catch (err) {
  bridge.log(`scene "${meta && meta.id}" failed to load, falling back to machina: ${err && (err.stack || err)}`);
  if (bridge.sceneFailed && meta) bridge.sceneFailed(meta.id, (err && err.message) || err);
  // Throw away anything the broken scene added or changed before failing.
  scene.clear();
  scene.fog = null;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.domElement.style.display = '';
  for (const frame of document.querySelectorAll('iframe')) frame.remove();
  meta = settings.fallbackMeta;
  settings.palette = meta.palettes.find((p) => p.id === meta.defaultPalette) || meta.palettes[0];
  active = await loadScene(meta);
}
if (active.debug) active.debug(DEBUG);
post.configure(active.post);
hud.setLabels(meta.hud || {});

function applySettings() {
  const palette = resolvePalette(settings.palette || meta.palettes[0]);
  active.setPalette(palette);
  hud.setColor(palette.primary, palette.secondary);
  hud.setVisible(settings.hud);
  audio.sensitivity = settings.sensitivity;
  performer.canSleep = settings.allowSleep !== false;
  performer.sleepAfter = Number(settings.sleepAfter) || 20;
  setRunning();
}

// ------------------------------------------------------------------ framing

const _pos = new THREE.Vector3();
const _tgt = new THREE.Vector3();
function frameCamera() {
  const c = active.camera || {};
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.fov = c.fov ?? 30;
  if (typeof active.frame === 'function') {
    active.frame(camera, camera.aspect, DEBUG.has('close'));
  } else {
    const mouthcam = DEBUG.has('mouthcam') && c.closeup && c.closeup.mouth;
    const shot = (DEBUG.has('close') || mouthcam) && c.closeup ? c.closeup : c;
    _tgt.fromArray((mouthcam ? shot.mouth : shot.target) || [0, 1.3, 0]);
    _pos.fromArray(shot.position || [0, 1.4, 9]);
    // Snapshot review of the inside of the mouth: the close-up camera zoomed onto closeup.mouth.
    if (mouthcam) camera.fov *= 0.45;
    // Narrower screens pull the camera back along its view line so the subject still fits. The
    // pull-back is softened (a portrait screen crops the outer composition instead of shrinking the
    // character to a stamp), and the frame's bottom edge stays where it was, so the extra height
    // opens up above the character rather than showing where the bust ends.
    const fit = shot === c ? Math.pow(Math.max(1, (c.minAspect ?? 1.62) / camera.aspect), 0.62) : 1;
    _pos.sub(_tgt);
    const dist = _pos.length();
    camera.position.copy(_pos.multiplyScalar(fit).add(_tgt));
    camera.lookAt(_tgt);
    if (fit > 1) {
      _up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      camera.position.addScaledVector(_up, (fit - 1) * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    }
    view.fit = fit;
  }
  view.aspect = camera.aspect;
  camera.updateProjectionMatrix();
  // Scenes that place props by screen shape (wider screens show more of the world) hear about it.
  if (active.setView) active.setView(view);
}
const _up = new THREE.Vector3();
const view = { aspect: 16 / 9, fit: 1, camera };

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const pr = window.devicePixelRatio * q.scale;
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  post.setSize(w, h, pr);
  frameCamera();
  if (active.setPixelScale) active.setPixelScale(h * pr);
}
window.addEventListener('resize', resize);

// ------------------------------------------------------------------ input

const input = { look: { x: 0, y: 0 }, active: false, lastMove: 0, cursor: { x: 0, y: 0 } };
let lastCursor = null;
bridge.onCursor((p) => {
  // Characters sit around the upper middle of the screen: aim at the cursor from there.
  input.cursor = p;
  input.look = { x: Math.max(-1.2, Math.min(1.2, p.x)), y: Math.max(-1, Math.min(1, (p.y + 0.35) * 0.9)) };
  if (!lastCursor || Math.abs(lastCursor.x - p.x) + Math.abs(lastCursor.y - p.y) > 0.002) input.lastMove = performance.now();
  lastCursor = p;
});
bridge.onSettings((s) => {
  // A web wallpaper takes new settings of its own live; other option changes rebuild the scene.
  const before = settings.wallpaperOptions || {}, after = s.wallpaperOptions || before;
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  const live = changed && active.setOptions && JSON.stringify({ ...before, props: 0 }) === JSON.stringify({ ...after, props: 0 });
  // Compared with what was asked for, so a wallpaper that fell back to Machina doesn't reload on every change.
  const reload = s.quality !== settings.quality || (s.sceneMeta && s.sceneMeta.id !== requested) || (changed && !live);
  settings = { ...settings, ...s };
  if (reload) location.reload();
  else {
    applySettings();
    if (live) active.setOptions(after);
  }
});

let covered = !!settings.covered;
bridge.onCovered((c) => { covered = c; setRunning(); });

// ------------------------------------------------------------------ loop

const clock = { t: 0, last: performance.now(), acc: 1000, prevRaf: 0 };
const stats = { jawMax: 0, ms: 0, frames: 0, totalMs: 0 };
let raf = 0;
let frames = 0;

function setRunning() {
  const run = !settings.paused && !covered;
  if (run && !raf) {
    clock.last = performance.now();
    clock.prevRaf = 0;
    clock.acc = 1000;
    audio.resume();
    raf = requestAnimationFrame(frame);
    if (active.setRunning) active.setRunning(true); // videos and web pages play again
  } else if (!run && raf) {
    cancelAnimationFrame(raf);
    raf = 0;
    audio.suspend();
    if (active.setRunning) active.setRunning(false);
  }
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  // Frame cap via accumulator: exact on 60 Hz, evenly decimated on 120/144 Hz displays.
  const interval = 1000 / Math.min(settings.fps || 60, q.maxFps || 1000);
  clock.acc += now - (clock.prevRaf || now);
  clock.prevRaf = now;
  if (clock.acc + 2 < interval) return;
  clock.acc = Math.max(-interval / 2, Math.min(clock.acc - interval, interval));
  // rAF timestamps can precede the performance.now() taken in setRunning(): never step backwards.
  const dt = Math.max(0, Math.min(0.1, (now - clock.last) / 1000));
  clock.last = now;
  clock.t += dt;
  const t = clock.t;

  const tA = performance.now();
  renderer.info.reset();
  audio.update(dt);
  if (DEBUG.has('open')) audio.jaw = 0.95;
  if (DEBUG.has('closed')) audio.jaw = 0;
  if (DEBUG.has('sleep')) { audio.silentFor = 60; audio.active = false; }
  // Snapshot review of beat flashes: land a strong kick a few frames before the capture.
  if (DEBUG.has('beat') && !frame.kicked && t > bridge.snapshotAt - 0.07) {
    frame.kicked = true; audio.beat = 1; audio.beatCount++; audio.bass = Math.max(audio.bass, 0.85);
  }
  // ...and its calm baseline: no kicks register at all.
  if (DEBUG.has('nobeat')) { frame.beatCount ??= audio.beatCount; audio.beatCount = frame.beatCount; audio.beat = 0; }
  stats.jawMax = Math.max(stats.jawMax, audio.jaw);
  input.active = settings.followMouse && now - input.lastMove < 6000;
  if (DEBUG_LOOK) { input.look = DEBUG_LOOK; input.active = true; }

  performer.update(dt, t, audio, input);
  active.update(dt, t, audio, performer, input);
  // A web wallpaper draws its own page: nothing to render here (active.draw === false).
  if (active.draw !== false) {
    post.update(t, audio, performer.sleep);
    if (q.shadows && (frames & 1) === 0) renderer.shadowMap.needsUpdate = true;
    if (DEBUG.has('nopost')) renderer.render(scene, camera);
    else post.render(dt);
  }
  hud.update(dt, audio, performer);

  const ms = performance.now() - tA;
  stats.ms += ms;
  if (t > 1) { stats.totalMs += ms; stats.frames++; }

  frames++;
  if (frames === 2) document.getElementById('fade').style.opacity = '0';
  if (bridge.snapshot && t > bridge.snapshotAt && !frame.sent) {
    frame.sent = true;
    bridge.log(`snapshot-stats scene=${meta.id} drawCalls=${renderer.info.render.calls} triangles=${renderer.info.render.triangles} avgFrameMs=${(stats.totalMs / Math.max(1, stats.frames)).toFixed(2)} fps=${(frames / t).toFixed(1)} textures=${renderer.info.memory.textures} geometries=${renderer.info.memory.geometries}`);
    bridge.snapshotReady();
  }
}

resize();
applySettings();
setRunning();
bridge.log(`started: scene=${meta.id} palette=${settings.palette && settings.palette.id} quality=${settings.quality} demo=${bridge.demo}`);

// Periodic diagnostics (printed by the main process when MACHINA_DEBUG is set).
let lastFrames = 0;
setInterval(() => {
  const fps = (frames - lastFrames) / 5;
  lastFrames = frames;
  bridge.log(`fps=${fps.toFixed(1)} cpuMs=${(stats.ms / Math.max(1, fps * 5)).toFixed(2)} calls=${renderer.info.render.calls} tris=${renderer.info.render.triangles} vis=${document.visibilityState} audio=${audio.source}/${audio.status} rms=${(audio.rms || 0).toFixed(4)} level=${audio.level.toFixed(2)} jawMax=${stats.jawMax.toFixed(2)} bass=${audio.bass.toFixed(2)} beat#=${audio.beatCount} silent=${audio.silentFor.toFixed(1)}`);
  stats.jawMax = 0;
  stats.ms = 0;
}, 5000);
