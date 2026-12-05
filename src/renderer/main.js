import * as THREE from 'three';
import { AudioEngine } from './audio.js';
import { Performer } from './core/performer.js';
import { KickEnvelope } from './core/glow.js';
import { resolvePalette } from './core/palette.js';
import { seedRandom, mulberry32 } from './core/random.js';
import { createPost } from './post.js';
import { Hud } from './hud.js';
import { CameraRig } from './rig.js';
import { frameDivisor, renderScale, RefreshMeter, retryDelay } from './pacing.js';

const bridge = window.machina || {
  demo: new URLSearchParams(location.search).has('demo'), snapshot: false, snapshotAt: 3.4, wallpaper: false,
  getSettings: async () => ({}), onSettings() {}, onCursor() {}, onCovered() {}, onPcm: null, log: console.log, snapshotReady() {},
};
const SNAPSHOT = !!bridge.snapshot;

window.addEventListener('error', (e) => bridge.log(`renderer error: ${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => bridge.log(`renderer rejection: ${e.reason && (e.reason.stack || e.reason)}`));

const DEBUG = new Set(location.hash.slice(1).split(',').filter(Boolean));
// Snapshot review of head turns (--view=lookleft,lookup, ...): pin the gaze, and so the head pose.
const DEBUG_LOOK = ['lookleft', 'lookright', 'lookup', 'lookdown'].some((f) => DEBUG.has(f))
  ? { x: (DEBUG.has('lookright') ? 1.2 : 0) - (DEBUG.has('lookleft') ? 1.2 : 0), y: (DEBUG.has('lookdown') ? 1 : 0) - (DEBUG.has('lookup') ? 0.6 : 0) }
  : null;
// Snapshot review of the camera rig: camlife turns it on, camleft / camright hold it at an extreme.
const DEBUG_PIN = (DEBUG.has('camright') ? 1 : 0) - (DEBUG.has('camleft') ? 1 : 0);
const CAMERA_LIFE = !SNAPSHOT || DEBUG.has('camlife') || DEBUG_PIN !== 0;

// Review frames must match from run to run: the same random numbers (the core's own stream, and a
// second one for everything that calls Math.random) and, in the loop below, fixed time steps.
if (SNAPSHOT) {
  seedRandom(0x4d414348);
  Math.random = mulberry32(0x53484f54);
}

// fx: how much optional detail a scene should build (3 everything ... 0 the bare scene).
const QUALITY = {
  ultra: { name: 'ultra', scale: 1.0, msaa: 4, shadows: true, shadowSize: 2048, dust: 2600, bloom: true, fx: 3, textureScale: 1, dof: true, rays: true, fxaa: true, bloomLevels: 7 },
  high: { name: 'high', scale: 1.0, msaa: 4, shadows: true, shadowSize: 1024, dust: 2000, bloom: true, fx: 2, textureScale: 1, dof: true, rays: true, fxaa: true, bloomLevels: 6 },
  balanced: { name: 'balanced', scale: 0.8, msaa: 2, shadows: false, shadowSize: 512, dust: 1400, bloom: true, fx: 1, textureScale: 0.75, dof: false, rays: false, fxaa: true, bloomLevels: 4 },
  battery: { name: 'battery', scale: 0.6, msaa: 0, shadows: false, shadowSize: 512, dust: 700, bloom: true, fx: 0, textureScale: 0.5, dof: false, rays: false, fxaa: true, bloomLevels: 4, maxFps: 30 },
};
// Pixels a tier renders per frame at most; a bigger screen lowers the internal render scale.
const PIXEL_BUDGET = { ultra: 8.3e6, high: 3.7e6, balanced: 2.1e6, battery: 1.0e6 };
const STANDBY_FPS = 30;
const SHADOW_STEP = 1 / 30; // the key light's shadow map is redrawn this often
const FAILURE_BUDGET = 30; // frames in a row a scene may throw before Machina takes over
// Scene time goes to shaders as float32: past a few hours its steps get coarse enough to see.
const WRAP_QUIET = 6 * 3600; // reload at the next unseen moment (covered, or asleep)
const WRAP_HARD = 24 * 3600; // reload behind the fade wherever it is

let settings = {
  quality: 'high', fps: 60, sensitivity: 1, followMouse: true, hud: true, paused: false,
  ...(await bridge.getSettings()),
};

// Notes that outlive a reload of this page. Storage can be full or blocked: never fatal.
const session = {
  get(key) { try { return sessionStorage.getItem(`machina.${key}`); } catch { return null; } },
  set(key, value) { try { sessionStorage.setItem(`machina.${key}`, value); } catch { /* go without */ } },
  take(key) {
    const value = this.get(key);
    try { sessionStorage.removeItem(`machina.${key}`); } catch { /* nothing to remove */ }
    return value;
  },
};

// ------------------------------------------------------------------ renderer

// A lost graphics context (driver reset, GPU process restart, remote desktop) leaves render
// targets empty: only a reload brings the scene back whole. Bounded, so a PC that cannot give a
// context back is not reloaded in a loop: four attempts further and further apart, then one
// every five minutes.
let recovering = false;
function recoverContext(why) {
  if (recovering) return;
  recovering = true;
  const [n = 0, at = 0] = (session.get('gl') || '').split(':').map(Number);
  const attempt = Date.now() - at > 120000 ? 1 : n + 1;
  const wait = attempt > 4 ? 300000 : retryDelay(attempt);
  session.set('gl', `${attempt}:${Date.now()}`);
  bridge.log(`WebGL context ${why}; reloading in ${wait / 1000} s (attempt ${attempt})`);
  setTimeout(() => location.reload(), wait);
}

// A phone (mobile/web/mobile/shell.js) can lighten a tier's picture pipeline for its GPU:
// tierOverrides replaces a few of the tier's values (multisampling costs a tiled phone GPU far more
// than a desktop one; and a phone sets how many pixels it renders itself, renderBudget below, so
// it asks for the tier's own scale to be 1). The tier keeps its name, which scenes use for their
// mesh detail. The desktop app sends none.
const TIER_KEYS = { msaa: [0, 4], bloomLevels: [3, 7], dust: [0, 3000], maxFps: [15, 240] };
function tierFor(name, overrides) {
  const base = QUALITY[name] || QUALITY.high;
  if (!overrides || typeof overrides !== 'object') return base;
  const out = { ...base };
  for (const [key, [lo, hi]] of Object.entries(TIER_KEYS)) {
    const v = Number(overrides[key]);
    if (overrides[key] !== undefined && Number.isFinite(v)) out[key] = Math.round(Math.max(lo, Math.min(hi, v)));
  }
  const scale = Number(overrides.scale);
  if (overrides.scale !== undefined && Number.isFinite(scale)) out.scale = Math.max(0.25, Math.min(1, scale));
  for (const key of ['dof', 'rays', 'shadows', 'fxaa', 'invalidate']) if (typeof overrides[key] === 'boolean') out[key] = overrides[key];
  return out;
}
const q = tierFor(settings.quality, settings.tierOverrides);
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
} catch (err) {
  recoverContext(`could not be created (${err && err.message})`);
  throw err;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.info.autoReset = false;
renderer.shadowMap.enabled = q.shadows;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; // refreshed at ~30 Hz in the loop
const canvas = renderer.domElement;
document.body.prepend(canvas);

let contextLost = false;
let lostTimer = 0;
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault(); // lets Chromium hand the context back
  if (contextLost) return;
  contextLost = true;
  bridge.log('WebGL context lost');
  setRunning();
  lostTimer = setTimeout(() => recoverContext('was not restored'), 6000);
});
canvas.addEventListener('webglcontextrestored', () => {
  clearTimeout(lostTimer);
  recoverContext('restored');
});

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.1, 80);
const post = createPost(renderer, scene, camera, q, DEBUG);
if (DEBUG.has('drawlog')) import('./drawlog.js').then((tool) => tool.install(renderer, bridge.log));
const hud = new Hud(document.getElementById('hud'));
const performer = new Performer();
const rig = new CameraRig(camera);
rig.pin = DEBUG_PIN;
const fade = document.getElementById('fade');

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

// Settings and cover changes that arrive while the scene is still building are kept for after it.
let booted = false;
let pending = null;
let covered = !!settings.covered;
bridge.onSettings((s) => {
  if (booted) onSettings(s);
  else pending = { ...pending, ...s };
});
bridge.onCovered((c) => { covered = c; setRunning(); });

// The scene the settings ask for; `meta` becomes Machina's if it can't load.
const requested = meta && meta.id;
const fallbackId = settings.fallbackMeta && settings.fallbackMeta.id;
try {
  // A scene that kept failing while it ran sent the page here once: straight to Machina this time
  // (the next reload tries the scene again, for people fixing their own).
  if (requested && requested !== fallbackId && session.take('failed') === requested) throw new Error('it kept failing while running');
  active = await loadScene(meta);
} catch (err) {
  bridge.log(`scene "${meta && meta.id}" failed to load, falling back to machina: ${err && (err.stack || err)}`);
  if (bridge.sceneFailed && meta) bridge.sceneFailed(meta.id, (err && err.message) || err);
  // Throw away anything the broken scene added or changed before failing.
  scene.clear();
  scene.fog = null;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  canvas.style.display = '';
  for (const frame of document.querySelectorAll('iframe')) frame.remove();
  meta = settings.fallbackMeta;
  settings.palette = meta.palettes.find((p) => p.id === meta.defaultPalette) || meta.palettes[0];
  active = await loadScene(meta);
}
if (active.debug) active.debug(DEBUG);
hud.setLabels(meta.hud || {});

// The scene cannot go on: tell the app why and come back as Machina. False when there is nothing
// to fall back to (Machina itself, or a review snapshot, which should show the failure).
function failScene(err, what) {
  bridge.log(`scene "${meta.id}" ${what}: ${err && (err.stack || err)}`);
  if (SNAPSHOT || !fallbackId || meta.id === fallbackId) return false;
  if (bridge.sceneFailed) bridge.sceneFailed(meta.id, (err && err.message) || String(err));
  session.set('failed', meta.id);
  reloadPage('the scene failed');
  return true;
}

// ------------------------------------------------------------------ settings

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// A user multiplier: missing or unreadable means "as the scene made it".
const factor = (v, lo = 0, hi = 4) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? 1 : clamp(Number(v), lo, hi));

const user = { brightness: 1, bloom: 1, grain: 1, scanlines: 1, fringe: 1, vignette: 1, flash: 1, palette: null };
let paletteKey = '';
let lookKey = '';
let hudKey = '';
let nowPlaying = null;
let onBattery = false;

// What battery power does (settings.onBattery): 'pause' stops the wallpaper, false / 'same' / 'off'
// change nothing, anything else caps it at 30 fps and the battery tier's pixel budget.
function powerMode() {
  if (!onBattery) return 'mains';
  const policy = settings.onBattery;
  if (policy === 'pause') return 'pause';
  return policy === false || policy === 'same' || policy === 'off' || policy === 'ignore' ? 'mains' : 'saver';
}

function applyHud() {
  const style = settings.hudStyle || 'full';
  const visible = settings.hud !== false; // the older on/off switch still hides it
  const key = JSON.stringify([style, visible, settings.hudInset, settings.hudCorner, settings.hudClock, settings.nowPlaying !== false && nowPlaying]);
  if (key === hudKey) return;
  hudKey = key;
  hud.setVisible(visible);
  hud.setStyle(style);
  hud.setInset(settings.hudInset || null);
  if (settings.hudCorner) hud.setCorner(settings.hudCorner);
  if (settings.hudClock) hud.setClock(settings.hudClock);
  hud.setNowPlaying(settings.nowPlaying === false ? null : nowPlaying);
}

function applySettings() {
  const raw = settings.palette || meta.palettes[0];
  const intensity = factor(settings.intensity, 0.3, 1.3);
  performer.intensity = intensity;
  KickEnvelope.gain = intensity; // one global gain reaches every KickEnvelope, the camera rig's too
  rig.motion = factor(settings.cameraMotion, 0, 1.5);

  // A palette is applied only when it changed (the stage rebuilds its reflections for it)...
  const key = JSON.stringify(raw);
  if (key !== paletteKey) {
    paletteKey = key;
    user.palette = resolvePalette(raw);
    active.setPalette(user.palette);
    hud.setColor(user.palette.primary, user.palette.secondary);
    lookKey = '';
  }
  // ...and the look is configured after it: a scene may grade each palette differently.
  const look = settings.look || {};
  const nextLook = `${intensity}|${JSON.stringify(look)}`;
  if (nextLook !== lookKey) {
    lookKey = nextLook;
    user.brightness = factor(look.brightness);
    user.bloom = factor(look.bloom);
    user.grain = factor(look.grain);
    user.scanlines = factor(look.scanlines);
    user.fringe = factor(look.fringe);
    user.vignette = factor(look.vignette);
    user.flash = intensity;
    post.configure(active.post, user);
  }

  applyHud();
  audio.sensitivity = settings.sensitivity;
  performer.canSleep = settings.allowSleep !== false;
  performer.sleepAfter = Number(settings.sleepAfter) || 20;
  resize(); // the battery saver changes the render scale
  setRunning();
}

function onSettings(s) {
  // A web wallpaper takes new settings of its own live; other option changes rebuild the scene.
  const before = settings.wallpaperOptions || {}, after = s.wallpaperOptions || before;
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  const live = changed && active.setOptions && JSON.stringify({ ...before, props: 0 }) === JSON.stringify({ ...after, props: 0 });
  // Compared with what was asked for, so a wallpaper that fell back to Machina doesn't reload on every change.
  const retier = 'tierOverrides' in s && JSON.stringify(s.tierOverrides ?? null) !== JSON.stringify(settings.tierOverrides ?? null);
  const reload = ('quality' in s && s.quality !== settings.quality) || retier || (s.sceneMeta && s.sceneMeta.id !== requested) || (changed && !live);
  settings = { ...settings, ...s };
  if (reload) reloadPage('new scene or quality');
  else {
    applySettings();
    if (live) active.setOptions(after);
    if (hold.on && settings.hold !== true) release();
  }
}

// ------------------------------------------------------------------ framing

const _pos = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _up = new THREE.Vector3();
const view = { aspect: 16 / 9, fit: 1, camera };

function frameCamera() {
  const c = active.camera || {};
  rig.restore(); // the scene frames a camera without the rig's offsets
  camera.aspect = size.w / size.h;
  camera.fov = c.fov ?? 30;
  let target = null;
  if (typeof active.frame === 'function') {
    active.frame(camera, camera.aspect, DEBUG.has('close'));
    if (Array.isArray(c.target)) target = _tgt.fromArray(c.target);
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
    target = _tgt;
  }
  view.aspect = camera.aspect;
  camera.updateProjectionMatrix();
  // The rig builds on this shot every frame; the review close-ups stay still.
  rig.enabled = CAMERA_LIFE && !DEBUG.has('close') && !DEBUG.has('mouthcam');
  rig.frame(target, c.life);
  // Scenes that place props by screen shape (wider screens show more of the world) hear about it.
  if (active.setView) active.setView(view);
}

// The canvas keeps one backing-store pixel per device pixel; the tier's scale and pixel budget set
// how many of them the scene itself renders.
const size = { w: 0, h: 0, dpr: 0, scale: 0, boxW: 0, boxH: 0 };

// A phone (mobile/web/mobile/shell.js) can ask for fewer pixels than the tier gives, and changes
// them as it goes (its dynamic resolution): maxPixelRatio caps the canvas's own resolution (the
// browser stretches it to the screen) and renderBudget caps the tier's pixel budget. The desktop
// app sets neither, so its tiers render as they always have.
const setting = (key, lo, hi) => {
  const v = Number(settings[key]);
  return Number.isFinite(v) && v > 0 ? clamp(v, lo, hi) : null;
};

function resize() {
  const native = window.devicePixelRatio || 1;
  const cap = setting('maxPixelRatio', 0.5, 8);
  const dpr = cap ? Math.min(native, cap) : native;
  // The exact device-pixel box when the browser reports one that still fits the window; otherwise
  // the window size times the pixel ratio, which fractional display scaling can leave a pixel off.
  const exact = dpr === native && size.boxW > 0 && Math.abs(size.boxW - window.innerWidth * dpr) <= dpr + 1 && Math.abs(size.boxH - window.innerHeight * dpr) <= dpr + 1;
  const w = exact ? size.boxW : Math.max(1, Math.round(window.innerWidth * dpr));
  const h = exact ? size.boxH : Math.max(1, Math.round(window.innerHeight * dpr));
  const saver = powerMode() === 'saver';
  const tierBudget = saver ? PIXEL_BUDGET.battery : PIXEL_BUDGET[q.name];
  const budget = Math.min(tierBudget, setting('renderBudget', 1e4, 1e8) ?? Infinity);
  const scale = renderScale(saver ? Math.min(q.scale, QUALITY.battery.scale) : q.scale, budget, w * h);
  if (w === size.w && h === size.h && dpr === size.dpr && scale === size.scale) return;
  size.w = w;
  size.h = h;
  size.dpr = dpr;
  size.scale = scale;
  // CSS sizes that land on exactly w x h device pixels, however the product gets rounded.
  const cw = (w + 0.25) / dpr, ch = (h + 0.25) / dpr;
  renderer.setPixelRatio(dpr);
  renderer.setSize(cw, ch, false);
  post.setSize(cw, ch, dpr, scale);
  frameCamera();
  if (active.setPixelScale) active.setPixelScale(h * scale);
}
// (Nothing to size before the scene exists; the boot sequence sizes it once it does.)
window.addEventListener('resize', () => { if (active) resize(); });
try {
  new ResizeObserver((entries) => {
    const box = entries[0].devicePixelContentBoxSize && entries[0].devicePixelContentBoxSize[0];
    if (!box || !box.inlineSize || !box.blockSize) return; // hidden canvas: a web wallpaper draws itself
    size.boxW = box.inlineSize;
    size.boxH = box.blockSize;
    if (active) resize();
  }).observe(canvas, { box: 'device-pixel-content-box' });
} catch {
  // No device-pixel boxes in this browser: the rounded window size it is.
}

// ------------------------------------------------------------------ input

const input = { look: { x: 0, y: 0 }, active: false, lastMove: 0, cursor: { x: 0, y: 0 }, click: { x: 0, y: 0, t: -1 } };
let lastCursor = null;
bridge.onCursor((p) => {
  // Characters sit around the upper middle of the screen: aim at the cursor from there.
  input.cursor = p;
  input.look = { x: Math.max(-1.2, Math.min(1.2, p.x)), y: Math.max(-1, Math.min(1, (p.y + 0.35) * 0.9)) };
  if (!lastCursor || Math.abs(lastCursor.x - p.x) + Math.abs(lastCursor.y - p.y) > 0.002) input.lastMove = performance.now();
  lastCursor = p;
});
// Clicks on the desktop, in the cursor's -1..1 screen coordinates; t is the scene time of the latest.
if (bridge.onClick) {
  bridge.onClick((p) => {
    if (!p) return;
    input.click.x = Number(p.x) || 0;
    input.click.y = Number(p.y) || 0;
    input.click.t = clock.t;
  });
}
if (bridge.onNowPlaying) {
  bridge.onNowPlaying((info) => {
    nowPlaying = info || null;
    applyHud();
  });
}
if (bridge.onPower) {
  const setPower = (battery) => {
    if (battery === onBattery) return;
    onBattery = battery;
    if (!booted) return;
    resize();
    setRunning();
  };
  bridge.onPower((p) => setPower(!!(p && p.onBattery)));
  // The app reports changes; what the PC runs on right now comes from the browser.
  if (navigator.getBattery) navigator.getBattery().then((b) => setPower(!b.charging), () => {});
}

// ------------------------------------------------------------------ transitions

// A scene or quality change reloads the page: the only way to drop a scene that has no dispose
// contract without leaking. The reload hides behind the #fade overlay. Leaving, the overlay fades
// in over the live picture showing its last frame blurred; the next page starts with that same
// poster under the logo mark (index.html) while it builds, and cross-fades into its intro.
let leaving = false;
let revealed = false;
let skipIntro = false;
let posterSaved = false;

// The frame on screen as a tiny JPEG. A WebGL canvas can only be read in the task that drew it.
function savePoster() {
  if (posterSaved || SNAPSHOT || contextLost || active.draw === false) return null;
  posterSaved = true;
  try {
    draw();
    const small = document.createElement('canvas');
    small.width = 256;
    small.height = Math.max(1, Math.round((256 * canvas.height) / canvas.width));
    const g = small.getContext('2d');
    g.imageSmoothingQuality = 'high'; // a plain shrink turns fine neon lines into stripes
    g.drawImage(canvas, 0, 0, small.width, small.height);
    const url = small.toDataURL('image/jpeg', 0.8);
    session.set('poster', url);
    return url;
  } catch {
    return null; // no poster: the plain logo screen
  }
}

function reloadPage(why, visible = true) {
  if (leaving) return;
  leaving = true;
  bridge.log(`reloading: ${why}`);
  if (SNAPSHOT || !visible || !revealed) {
    location.reload();
    return;
  }
  const poster = savePoster();
  const image = document.createElement('div');
  image.className = 'poster';
  if (poster) image.style.backgroundImage = `url("${poster}")`;
  fade.replaceChildren(image);
  fade.classList.remove('clear');
  fade.classList.add('leave');
  setTimeout(() => location.reload(), 380);
}
// A reload the app asked for (tray, a creator's saved file) cannot fade, but still leaves a poster.
window.addEventListener('beforeunload', () => { if (booted) savePoster(); });

// Lift the overlay off the first frames and start the camera's intro under it.
function reveal() {
  if (revealed) return;
  revealed = true;
  if (skipIntro) rig.settle();
  else rig.play();
  if (SNAPSHOT) {
    fade.style.display = 'none';
    return;
  }
  fade.classList.add('clear');
  // Once it has faded, drop the blurred poster and the pulsing mark: nothing left to composite.
  setTimeout(() => { if (!leaving) fade.replaceChildren(); }, 1200);
}

// Compile the scene's shaders off the main thread (the logo keeps pulsing) instead of stalling on
// each one during the first frame. Programs depend on the kind of target they draw into, so the
// compile runs against a stand-in for the HDR target the scene really renders to.
async function warmUp() {
  if (SNAPSHOT || active.draw === false || typeof renderer.compileAsync !== 'function') return;
  const standIn = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  try {
    renderer.setRenderTarget(standIn);
    const compiled = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(null);
    await Promise.race([compiled, new Promise((done) => setTimeout(done, 4000))]);
  } catch (err) {
    bridge.log(`shader warm-up skipped: ${err && err.message}`);
  } finally {
    renderer.setRenderTarget(null);
    standIn.dispose();
  }
}

// ------------------------------------------------------------------ loop

const clock = { t: 0, last: 0, tick: 0, shadow: SHADOW_STEP };
const stats = { jawMax: 0, ms: 0, frames: 0, totalMs: 0 };
const pace = new RefreshMeter(Number(settings.displayHz) > 0 ? Number(settings.displayHz) : 60);
const snap = { start: 0, steps: 0, sent: false, held: 0, scene: null, camera: null };
const forced = { at: -1, beats: null };
const extra = { exposure: 1, punch: 0, focus: 9 };
// Half-second averages and the 10 Hz report for the settings window's live meters.
const live = { since: 0, frames: 0, ms: 0, fps: 0, cpu: 0 };
const telemetry = {
  sent: 0,
  data: { status: '', source: '', level: 0, bass: 0, voice: 0, jaw: 0, beat: 0, beats: 0, silentFor: 0, sleep: 0, fps: 0, ms: 0, hz: 0, aim: 0, bars: new Array(24).fill(0) },
};
// The refresh rate frame() paces on and the frame rate that gives (every n-th refresh): reported
// with the telemetry, so a host knows what the page aims at on this display.
const pacing = { hz: 0, n: 1 };
let raf = 0;
// sparseFrame()'s timer and what it has seen (see there).
const sparse = { timer: 0, waking: false, used: false, frames: 0, late: 0, offUntil: 0, wait: 60000 };
let frames = 0;
let failures = 0;
let lastFailureLog = -1e9;
let running = null; // unknown until the first setRunning()
let idleTimer = 0;
// A phone's live wallpaper asks the page to keep its picture for a moment (settings.hold) while a
// finger drags the home screen across it: the launcher needs the whole GPU for its own frames
// then. Nothing is stepped or drawn; the loop looks again ten times a second, and at once when the
// hold ends (onSettings). The desktop app never asks.
const hold = { on: false, timer: 0 };

function holding() {
  if (settings.hold !== true || SNAPSHOT) return false;
  hold.on = true;
  raf = 0;
  clearTimeout(hold.timer);
  hold.timer = setTimeout(() => {
    hold.timer = 0;
    if (running && !raf) raf = requestAnimationFrame(frame);
  }, 100);
  return true;
}

function release() {
  clearTimeout(hold.timer);
  hold.timer = 0;
  if (running && !raf && !sparse.timer) raf = requestAnimationFrame(frame);
}

function setRunning() {
  if (!booted) return;
  const run = !settings.paused && !covered && !contextLost && powerMode() !== 'pause';
  if (run !== running) {
    running = run;
    if (run) {
      clock.last = performance.now();
      clock.tick = 0;
      pace.reset();
      live.since = clock.last;
      live.frames = 0;
      live.ms = 0;
      raf = requestAnimationFrame(frame);
    } else {
      cancelAnimationFrame(raf);
      raf = 0;
      clearTimeout(sparse.timer);
      sparse.timer = 0;
      sparse.waking = false;
      clearTimeout(hold.timer);
      hold.timer = 0;
      hold.on = false;
    }
    if (active.setRunning) active.setRunning(run); // videos and web pages play or pause with it
    // Nobody is looking: the moment to start a long session's clock over.
    if (!run && covered && clock.t > WRAP_QUIET) reloadPage('long session', false);
  }
  // The settings window's meters keep moving while the wallpaper itself is stopped (that window
  // may be what covers the desktop): listen on, at the report rate, without drawing.
  const report = !run && !contextLost && !!settings.telemetry && !!bridge.telemetry;
  if (run || report) audio.resume();
  else audio.suspend();
  if (report && !idleTimer) {
    idleTimer = setInterval(() => {
      audio.update(0.1);
      sendTelemetry(performance.now(), false);
    }, 100);
  } else if (!report && idleTimer) {
    clearInterval(idleTimer);
    idleTimer = 0;
  }
}

const round3 = (v) => Math.round((v || 0) * 1000) / 1000;

function sendTelemetry(now, drawing) {
  telemetry.sent = now;
  const d = telemetry.data;
  d.status = audio.status;
  d.source = audio.source || (audio.demo ? 'demo' : '');
  d.level = round3(audio.level);
  d.bass = round3(audio.bass);
  d.voice = round3(audio.voice);
  d.jaw = round3(audio.jaw);
  d.beat = round3(audio.beat);
  d.beats = audio.beatCount;
  d.silentFor = Math.round(Math.min(audio.silentFor, 9999) * 10) / 10;
  d.sleep = round3(performer.sleep);
  d.fps = drawing ? Math.round(live.fps * 10) / 10 : 0;
  d.ms = drawing ? Math.round(live.cpu * 100) / 100 : 0;
  d.hz = Math.round(pacing.hz * 10) / 10;
  d.aim = Math.round((pacing.hz / pacing.n) * 10) / 10;
  const spectrum = audio.spectrum, group = Math.max(1, Math.floor(spectrum.length / d.bars.length));
  for (let i = 0; i < d.bars.length; i++) {
    let peak = 0;
    for (let j = i * group, end = j + group; j < end; j++) if (spectrum[j] > peak) peak = spectrum[j];
    d.bars[i] = Math.round(peak * 100) / 100;
  }
  bridge.telemetry(d);
}

// Review flags that push a signal (--view=open, beat, snare, drop, ...). True on the frame the
// one-shot ones land, a few frames before the capture.
function forceSignals(t) {
  if (DEBUG.has('open')) audio.jaw = 0.95;
  if (DEBUG.has('closed')) audio.jaw = 0;
  if (DEBUG.has('sleep')) { audio.silentFor = 60; audio.active = false; }
  const hit = forced.at < 0 && t > bridge.snapshotAt - 0.07;
  if (hit) forced.at = t;
  // Snapshot review of beat flashes: land a strong kick a few frames before the capture.
  if (hit && DEBUG.has('beat')) { audio.beat = 1; audio.beatCount++; audio.bass = Math.max(audio.bass, 0.85); }
  // ...and its calm baseline: no kicks register at all.
  if (DEBUG.has('nobeat')) { forced.beats ??= audio.beatCount; audio.beatCount = forced.beats; audio.beat = 0; }
  if (forced.at >= 0) {
    const age = t - forced.at;
    if (DEBUG.has('snare')) {
      if (hit) audio.snareCount++;
      audio.snare = Math.max(audio.snare, 1 - age * 4.5);
    }
    if (DEBUG.has('drop')) audio.drop = Math.max(audio.drop, 1 - age / 2);
  }
  // Levels are held from a little earlier, so what follows them smoothly has arrived by the capture.
  if (t > bridge.snapshotAt - 0.3) {
    if (DEBUG.has('sub')) audio.sub = 1;
    if (DEBUG.has('bass')) audio.bass = 1;
  }
  return hit;
}

function draw() {
  if (DEBUG.has('nopost')) renderer.render(scene, camera);
  else post.render();
}

// --view=shaderlog: the driver's shader warnings name no material, so say which programs logged
// one: material type and name, the log, and how the fragment shader's main() begins.
function logShaders() {
  const gl = renderer.getContext();
  for (const program of renderer.info.programs) {
    const log = program.diagnostics && program.diagnostics.programLog;
    if (!log) continue;
    const source = gl.getShaderSource(program.fragmentShader) || '';
    const main = source.slice(Math.max(0, source.lastIndexOf('void main'))).replace(/\s+/g, ' ').slice(0, 200);
    bridge.log(`shaderlog ${program.type}${program.name ? ` "${program.name}"` : ''}: ${log.trim()} | ${main}`);
  }
}

// One frame: audio -> performer -> scene -> camera life -> picture -> HUD. `show` false advances
// everything without drawing the picture (a snapshot catching up with real time).
function step(dt, now, show = true) {
  clock.t += dt;
  const t = clock.t;
  const capture = SNAPSHOT && t > bridge.snapshotAt && !snap.sent;
  const tA = performance.now();
  renderer.info.reset();
  audio.update(dt);
  const hit = forceSignals(t);
  stats.jawMax = Math.max(stats.jawMax, audio.jaw);
  input.active = settings.followMouse && now - input.lastMove < 6000;
  if (DEBUG_LOOK) { input.look = DEBUG_LOOK; input.active = true; }
  if (hit && DEBUG.has('wake')) performer.wake = 1;
  if (DEBUG.has('happy')) performer.groove = 1;
  performer.update(dt, t, audio, input);
  if (DEBUG.has('happy')) performer.happy = 1;

  // A scene that throws must not take the wallpaper down with it: the frame is skipped, and a
  // scene that keeps throwing hands over to Machina.
  rig.restore();
  try {
    active.update(dt, t, audio, performer, input);
    rig.apply(dt, t, audio, performer, input, !!settings.followMouse);
    // A web wallpaper draws its own page: nothing to render here (active.draw === false).
    if (active.draw !== false) {
      // The lens answers a wake-up and a drop like a kick; both are squared so they let go quickly.
      const impact = Math.max(performer.wake, audio.drop);
      extra.exposure = rig.exposure;
      extra.punch = Math.min(1, impact * impact * user.flash);
      extra.focus = rig.focus;
      post.update(t, audio, performer.sleep, extra);
      clock.shadow += dt;
      // (A captured frame always gets fresh shadows, whichever steps before it were drawn.)
      if (q.shadows && (clock.shadow >= SHADOW_STEP - 1e-4 || capture)) {
        clock.shadow = Math.min(clock.shadow - SHADOW_STEP, SHADOW_STEP);
        renderer.shadowMap.needsUpdate = true;
      }
      if (show || capture) draw();
    }
    failures = 0;
  } catch (err) {
    failures++;
    if (failures === 1 && now - lastFailureLog > 5000) {
      lastFailureLog = now;
      bridge.log(`scene "${meta.id}" failed in its frame: ${err && (err.stack || err)}`);
    }
    if (failures === FAILURE_BUDGET) failScene(err, `failed ${FAILURE_BUDGET} frames in a row`);
  }
  hud.update(dt, audio, performer);

  const ms = performance.now() - tA;
  stats.ms += ms;
  if (t > 1 && show) { stats.totalMs += ms; stats.frames++; }
  live.frames++;
  live.ms += ms;
  if (now - live.since >= 500) {
    live.fps = (live.frames * 1000) / (now - live.since);
    live.cpu = live.ms / live.frames;
    live.since = now;
    live.frames = 0;
    live.ms = 0;
  }
  if (settings.telemetry && bridge.telemetry && now - telemetry.sent >= 100) sendTelemetry(now, true);

  frames++;
  if (frames === (SNAPSHOT ? 1 : 2)) reveal();
  if (capture) {
    snap.sent = true;
    // The counts reported are those of a steady frame: the captured one also redrew the shadow
    // map, so it is drawn once more without that (the same picture) and counted then.
    const info = renderer.info, fps = (frames * 1000) / Math.max(1, now - snap.start), withShadows = info.render.calls;
    if (active.draw !== false) {
      info.reset();
      draw();
    }
    bridge.log(`snapshot-stats scene=${meta.id} drawCalls=${info.render.calls} triangles=${info.render.triangles} avgFrameMs=${(stats.totalMs / Math.max(1, stats.frames)).toFixed(2)} fps=${fps.toFixed(1)} textures=${info.memory.textures} geometries=${info.memory.geometries} shadowCalls=${Math.max(0, withShadows - info.render.calls)}`);
    if (DEBUG.has('shaderlog')) logShaders();
    if (active.draw !== false) holdFrame();
  }
  // A long session starts its clock over: when the scene sleeps, or behind the fade if it never does.
  if (t > WRAP_HARD || (t > WRAP_QUIET && performer.sleep > 0.98)) reloadPage('long session');
}

function targetFps() {
  let fps = Math.min(Number(settings.fps) || 60, q.maxFps || 1000);
  if (powerMode() === 'saver') fps = Math.min(fps, QUALITY.battery.maxFps);
  // Asleep, a wallpaper nobody watches closely draws slower. A phone's app is watched, and asks
  // for its own rate (settings.standbyFps); the desktop app sends none.
  if (performer.sleep > 0.9) fps = Math.min(fps, setting('standbyFps', 15, 240) ?? STANDBY_FPS);
  return fps;
}

function frame(now) {
  if (holding()) return;
  if (hold.on) {
    // The first frame after a hold: a frame is due now, and the meters start over (the time held
    // was not a slow frame).
    hold.on = false;
    clock.last = now - 1000 / Math.max(1, targetFps());
    clock.tick = 1e6;
    pace.reset();
    sparse.waking = false;
    live.since = now;
    live.frames = 0;
    live.ms = 0;
  }
  if (settings.sparseFrames === true && !SNAPSHOT && Number(settings.displayHz) > 0 && now >= sparse.offUntil) sparseFrame(now);
  else everyRefresh(now);
}

function everyRefresh(now) {
  raf = requestAnimationFrame(frame);
  if (SNAPSHOT) {
    snapshotFrame(now);
    return;
  }
  if (sparse.used) {
    sparse.used = false;
    pace.reset(); // the last refresh it saw was frames ago
  }
  // Frame cap: render every n-th refresh of the display, an even cadence on any panel. The app's
  // figure for the display wins while the measured one agrees with it.
  const measured = pace.sample(now);
  const told = Number(settings.displayHz);
  const hz = told > 0 && Math.abs(told - measured) < told * 0.06 ? told : measured;
  pacing.hz = hz;
  pacing.n = frameDivisor(hz, targetFps());
  if (++clock.tick < pacing.n) return;
  clock.tick = 0;
  // rAF timestamps can precede the performance.now() taken in setRunning(): never step backwards.
  const dt = Math.max(0, Math.min(0.1, (now - clock.last) / 1000));
  clock.last = now;
  step(dt, now);
}

// A phone can ask the page to wake only for the refreshes it draws (settings.sparseFrames, with
// the display's rate in settings.displayHz; the desktop never asks). Drawing every n-th refresh,
// the n-1 in between still cost the browser a main-thread frame each: about a millisecond on a
// phone, where that thread is the limit. After a frame a timer asks for the next one in the middle
// of the refresh before the one to draw. A frame that comes a refresh early (a browser may start
// one at once) waits for the next refresh; a page whose timers come late, so that refreshes are
// missed, wakes for every refresh again for a while.
function sparseFrame(now) {
  raf = 0;
  const woke = sparse.waking;
  sparse.waking = false;
  sparse.used = true;
  const hz = Number(settings.displayHz);
  const gap = 1000 / hz;
  pacing.hz = hz;
  pacing.n = frameDivisor(hz, targetFps());
  if (now < clock.last + (pacing.n - 0.5) * gap) {
    raf = requestAnimationFrame(frame); // early: the refresh to draw is the next one
    return;
  }
  if (woke) {
    sparse.frames++;
    if (now - clock.last > (pacing.n + 0.5) * gap) sparse.late++;
    if (sparse.frames >= 60) {
      if (sparse.late > 3) {
        sparse.offUntil = now + sparse.wait;
        bridge.log(`frames: ${sparse.late} of ${sparse.frames} timed wake-ups came late, waking every refresh for ${Math.round(sparse.wait / 1000)} s`);
        sparse.wait = Math.min(sparse.wait * 2, 600000);
      }
      sparse.frames = 0;
      sparse.late = 0;
    }
  }
  clock.tick = 0;
  const dt = Math.max(0, Math.min(0.1, (now - clock.last) / 1000));
  clock.last = now;
  step(dt, now);
  if (!running || raf || sparse.timer) return; // stopped meanwhile, or already asked for
  if (pacing.n < 2) {
    raf = requestAnimationFrame(frame);
    return;
  }
  sparse.timer = setTimeout(() => {
    sparse.timer = 0;
    if (!running) return;
    sparse.waking = true;
    raf = requestAnimationFrame(frame);
  }, Math.max(0, now + (pacing.n - 0.5) * gap - performance.now()));
}

// The frame a snapshot captures, copied off the canvas into a texture. What the capture grabs is
// what the screen shows, and on a busy GPU that runs several frames behind the page: so the page
// goes on presenting exactly these pixels, and only asks for the capture a few frames later.
// (Drawing the scene again would not do: the post chain dithers every frame differently.)
function holdFrame() {
  const pixels = new THREE.FramebufferTexture(canvas.width, canvas.height);
  renderer.copyFramebufferToTexture(pixels);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { tMap: { value: pixels } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D tMap; varying vec2 vUv; void main() { gl_FragColor = texture2D(tMap, vUv); }',
    depthTest: false,
    depthWrite: false,
  }));
  quad.frustumCulled = false;
  snap.scene = new THREE.Scene().add(quad);
  snap.camera = new THREE.Camera();
}

// Snapshots advance in fixed 1/60 s steps, so the frame at a given --at is the same frame every
// run. On a busy PC several steps share a refresh and only the last one is drawn, which keeps a
// snapshot as quick as real time. Once the frame is drawn the scene stops, the frame is held on
// screen, and the capture is requested five refreshes later.
function snapshotFrame(now) {
  if (snap.sent) {
    if (snap.scene) renderer.render(snap.scene, snap.camera);
    if (++snap.held === 5) bridge.snapshotReady();
    return;
  }
  snap.start ||= now;
  const due = clamp(Math.floor(((now - snap.start) / 1000) * 60) - snap.steps, 1, 6);
  for (let i = 0; i < due && !snap.sent; i++) {
    snap.steps++;
    step(1 / 60, now, i === due - 1);
  }
}

// The page loaded while paused or covered: draw the scene and lift the overlay, so the desktop
// shows the wallpaper standing still instead of staying black until it resumes. A first frame,
// most of a second undrawn for the scene to settle into its pose, then the frame that stays up.
function still() {
  skipIntro = true;
  for (let i = 0; i < 48; i++) step(1 / 60, performance.now(), i === 0 || i === 47);
}

try {
  resize();
  applySettings();
} catch (err) {
  failScene(err, 'failed to start');
  throw err;
}
await warmUp();
booted = true;
if (pending) onSettings(pending);
setRunning();
if (!running && !leaving && !contextLost) still();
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
