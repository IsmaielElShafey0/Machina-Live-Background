#!/usr/bin/env node
// Runs Machina for real, in a normal window and with a profile of its own (never the installed
// Machina's), and checks what the unit tests cannot: starting, second launches handing over their
// flags, settings surviving a restart, a damaged settings file, a missing or blocked audio helper,
// and a clean quit.
//
//   node scripts/tests/window-run.js --profile=<folder> [--phase=basic,edit,…]
//
// --profile: the folder for this run's settings, logs and single-instance lock (MACHINA_USER_DATA).
//            It is emptied first.
// Phases (default: basic,edit,corrupt,nohelper):
//   basic     first run with the demo signal; --set, --reload and --quit through second launches
//   edit      settings.json edited by hand between runs (a good value, a bad one, an unknown key)
//   corrupt   settings.json damaged: last session's settings come back, the bad file is kept
//   nohelper  the audio helper is missing: the wallpaper listens through Chromium instead
//   blocked   the helper cannot be started (not a program): retries, then gives up (takes ~50 s)
//   native    the real helper: the page gets its audio from it
//   flip      the helper dies right after starting, then works again: the page is switched to
//             Chromium's capture and back (needs the C# compiler that builds the real helper)
//   badscene  an added scene that throws while it loads: set aside, the desktop shows Machina
//   hang      an added scene that never returns: the page is restarted, then the scene is set aside
//             (takes ~3.5 min)
//   look      the look settings and what the page is handed, the page bridge, telemetry to the
//             settings window, the power and pause rules
//   playlist  next / previous / random, favourites, the rotation on a timer and at launch (~1.5 min)
//   palette   custom palettes: save, wear, preview, edit, delete
//   hotkeys   global hotkeys: registered, refused, reported, removed
//   window    save a picture; the settings window's welcome, texts, export / import / reset, quit
//             question, place and view (three launches, ~1.5 min)
//   ui        the settings page driven through its own controls next to a real wallpaper: meters,
//             a look slider (the picture gets darker), readout style, custom colors, next / previous
//   nowplaying  a stand-in now-playing helper: the track reaches the page, the settings start and
//             stop the helper (needs the C# compiler)
// The phases from `look` on talk to the running app over the DevTools protocol; see "looking
// inside the running app" below for the helpers (page, mainProcess, evaluate).
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const args = process.argv.slice(2);
const option = (name) => (args.find((a) => a.startsWith(`--${name}=`)) || '').slice(name.length + 3);
const profile = option('profile') && path.resolve(option('profile'));
const phases = (option('phase') || 'basic,edit,corrupt,nohelper').split(',');
if (!profile) {
  console.log('usage: node scripts/tests/window-run.js --profile=<folder> [--phase=basic,edit,corrupt,nohelper,blocked,native]');
  process.exit(2);
}

const settingsFile = path.join(profile, 'settings.json');
const logFile = path.join(profile, 'logs', 'machina.log');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`);
};

// One running Machina and what it has printed so far.
function launch(flags, env = {}) {
  const child = spawn(ELECTRON, [ROOT, ...flags], { env: { ...process.env, MACHINA_USER_DATA: profile, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const app = { child, output: '', exited: null };
  const take = (d) => { app.output += String(d); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  child.on('exit', (code) => { app.exited = code; });
  return app;
}

// Waits until the app has printed `text` (after position `from`), or gives up.
async function seen(app, text, { from = 0, timeout = 30000 } = {}) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const at = app.output.indexOf(text, from);
    if (at >= 0) return at + text.length;
    if (app.exited !== null) break;
    await sleep(100);
  }
  return -1;
}

// A second launch: hands its flags to the running Machina and leaves.
const second = (...flags) => spawnSync(ELECTRON, [ROOT, ...flags], { env: { ...process.env, MACHINA_USER_DATA: profile }, timeout: 20000 }).status;

async function quit(app) {
  second('--quit');
  const until = Date.now() + 15000;
  while (app.exited === null && Date.now() < until) await sleep(100);
  check(app.exited === 0, `--quit ends it cleanly (exit code ${app.exited})`);
  if (app.exited === null) app.child.kill();
  await sleep(700); // the helper process and the profile lock need a moment
}

// ---- looking inside the running app ------------------------------------------------------------
// The phases below ask the app's own pages and its main process questions over the DevTools
// protocol (Electron's --remote-debugging-port and --inspect), so nothing in the app exists only
// for tests. Both listen on this PC only, on ports that were free a moment ago.

const freePort = () => new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

async function debugPorts() {
  const [pages, main] = [await freePort(), await freePort()];
  return { pages, main, flags: [`--remote-debugging-port=${pages}`, `--inspect=127.0.0.1:${main}`] };
}

// One DevTools connection. evaluate(expression) runs it there and returns its value (a promise is
// awaited; the value must survive JSON).
async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`cannot connect to ${url}`));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => {
    const message = JSON.parse(e.data);
    const done = waiting.get(message.id);
    if (done) {
      waiting.delete(message.id);
      done(message);
    }
  };
  return {
    async evaluate(expression) {
      const reply = await new Promise((resolve) => {
        waiting.set(++id, resolve);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
      });
      const problem = reply.error || (reply.result && reply.result.exceptionDetails);
      if (problem) throw new Error(`evaluate failed: ${JSON.stringify(problem).slice(0, 400)}`);
      return reply.result.result.value;
    },
    close: () => ws.close(),
  };
}

async function targets(port) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch {
    return [];
  }
}

// The page whose address contains `part`: WALLPAPER or SETTINGS.
const WALLPAPER = 'src/renderer/index.html';
const SETTINGS = 'src/settings/index.html';
async function page(ports, part, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const hit = (await targets(ports.pages)).find((t) => t.type === 'page' && String(t.url).includes(part));
    if (hit) return connect(hit.webSocketDebuggerUrl);
    await sleep(200);
  }
  throw new Error(`no page ${part}`);
}

// The main process. `E` in an expression is the electron module.
async function mainProcess(ports, timeout = 20000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const [hit] = await targets(ports.main);
    if (hit) {
      const link = await connect(hit.webSocketDebuggerUrl);
      const evaluate = link.evaluate;
      link.evaluate = (expression) => evaluate(`(() => { const E = process.mainModule.require('electron'); return (${expression}); })()`);
      return link;
    }
    await sleep(200);
  }
  throw new Error('no main process to talk to');
}

// Waits until fn() gives something truthy.
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value || Date.now() > end) return value;
    await sleep(200);
  }
}

const count = (app, text, from = 0) => app.output.slice(from).split(text).length - 1;
// The scene of the latest "[renderer] started: scene=<id>" line.
const lastScene = (app) => (app.output.match(/\[renderer\] started: scene=([\w-]+)/g) || []).map((l) => l.split('=')[1]).pop();

const readSettings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
const tail = (app, lines = 25) => app.output.split(/\r?\n/).filter((l) => l.trim() && !/^\[\d+:\d+\//.test(l)).slice(-lines).map((l) => `      ${l}`).join('\n');

const PHASES = {
  async basic() {
    const app = launch(['--window', '--demo']);
    const started = await seen(app, '[renderer] started: scene=machina');
    check(started > 0, 'first run: the wallpaper page starts with the Machina scene');
    await sleep(1500);
    check(fs.existsSync(settingsFile), 'first run: settings.json is written (marks the first run as done)');

    second('--set=scene=abyss');
    check(await seen(app, '--set scene="abyss": applied', { from: started }) > 0, '--set=scene=abyss reaches the running Machina');
    const abyss = await seen(app, '[renderer] started: scene=abyss', { from: started });
    check(abyss > 0, 'the page switches to the Abyss scene');

    second('--set=fps=999');
    check(await seen(app, '--set fps=999: refused', { from: abyss }) > 0, 'a value outside the rules is refused');
    second('--set=nonsense=1');
    check(await seen(app, '--set nonsense=1: refused', { from: abyss }) > 0, 'an unknown setting is refused');
    second('--set=sensitivity=1.6');
    second('--set=hud=false');
    check(await seen(app, '--set hud=false: applied', { from: abyss }) > 0, '--set=hud=false is applied');

    second('--reload');
    const reloaded = await seen(app, 'loading the wallpaper again: asked for', { from: abyss });
    check(reloaded > 0, '--reload reloads the page');
    check(await seen(app, '[renderer] started: scene=abyss', { from: reloaded }) > 0, 'the page comes back on the same scene');
    await sleep(600);
    const saved = readSettings();
    check(saved.scene === 'abyss' && saved.sensitivity === 1.6 && saved.hud === false && saved.fps === 60, `settings.json holds the changes (scene=${saved.scene} sensitivity=${saved.sensitivity} hud=${saved.hud} fps=${saved.fps})`);
    check(!fs.existsSync(`${settingsFile}.tmp`), 'no temporary settings file left');
    await quit(app);
    const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
    check(/\[machina\] .* starting/.test(log) && log.includes('[renderer] started: scene=abyss') && log.trimEnd().endsWith('[machina] quit'), 'logs/machina.log has the start, the page lines and the quit');
    if (failed) console.log(tail(app));
  },

  async edit() {
    const s = readSettings();
    fs.writeFileSync(settingsFile, JSON.stringify({ ...s, scene: 'oni', quality: 'balanced', fps: 999, palettes: 'broken', madeUpKey: { keep: 'me' } }, null, 2));
    const app = launch(['--window', '--demo', '--autostart']);
    check(await seen(app, 'settings.json: using the default for') > 0, 'the bad values are reported');
    const started = await seen(app, '[renderer] started: scene=oni');
    check(started > 0 && /quality=balanced/.test(app.output.slice(started, started + 80)), 'the good hand-made values are used (scene=oni, quality=balanced)');
    second('--set=paused=true');
    await seen(app, '--set paused=true: applied');
    await sleep(600);
    const saved = readSettings();
    check(saved.fps === 60 && JSON.stringify(saved.palettes) === '{}', `bad values were replaced by defaults (fps=${saved.fps}, palettes=${JSON.stringify(saved.palettes)})`);
    check(saved.madeUpKey && saved.madeUpKey.keep === 'me', 'the unknown key survives a save');
    check(saved.paused === true, 'the new change is saved');
    second('--set=paused=false');
    await quit(app);
    if (failed) console.log(tail(app));
  },

  async corrupt() {
    fs.writeFileSync(settingsFile, '{ "scene": "oni", "quality": ');
    const app = launch(['--window', '--demo', '--autostart']);
    check(await seen(app, 'settings.json could not be read') > 0, 'the damaged file is reported');
    check(await seen(app, 'settings restored from settings.backup.json') > 0, "last session's settings come back");
    const started = await seen(app, '[renderer] started: scene=');
    check(started > 0, `the wallpaper starts anyway (${app.output.slice(started - 6, started + 40).split(/\r?\n/)[0]})`);
    check(fs.readdirSync(profile).some((n) => /^settings\.corrupt-\d+\.json$/.test(n)), 'the damaged file is kept as settings.corrupt-<time>.json');
    await quit(app);
    if (failed) console.log(tail(app));
  },

  async nohelper() {
    const app = launch(['--window', '--autostart'], { MACHINA_HELPER: path.join(profile, 'no-such-helper.exe') });
    check(await seen(app, 'audio helper not found') > 0, 'the missing helper is reported');
    const started = await seen(app, '[renderer] started: scene=');
    check(started > 0, 'the wallpaper starts without the helper');
    // The page prints a status line every 5 s: audio=<source>/<status>.
    const status = await seen(app, 'audio=browser/', { from: started, timeout: 20000 });
    check(status > 0, `the page listens through Chromium (${(/audio=\S+ rms=\S+/.exec(app.output.slice(Math.max(0, status - 20))) || ['no status line'])[0]})`);
    check(!/audio capture failed/.test(app.output), 'Chromium capture was granted (no "audio capture failed")');
    await quit(app);
    if (failed) console.log(tail(app));
  },

  async blocked() {
    const fake = path.join(profile, 'not-a-program.exe');
    fs.writeFileSync(fake, 'this file is not a program');
    const app = launch(['--window', '--autostart'], { MACHINA_HELPER: fake });
    check(await seen(app, 'audio helper could not start') > 0 || await seen(app, 'audio helper failed') > 0 || await seen(app, 'audio helper exited') > 0, 'the helper that cannot run is reported, not thrown');
    const started = await seen(app, '[renderer] started: scene=');
    check(started > 0, 'the wallpaper starts all the same');
    check(await seen(app, 'audio=browser/', { from: started, timeout: 20000 }) > 0, 'the page listens through Chromium meanwhile');
    check(await seen(app, 'giving up after 5 failed starts', { timeout: 70000 }) > 0, 'after five failed starts the helper is left alone');
    check((app.output.match(/starting it again in/g) || []).length === 4, `four retries with growing waits (${(app.output.match(/again in \d+ s/g) || []).join(', ')})`);
    await quit(app);
    if (failed) console.log(tail(app, 40));
  },

  async native() {
    const app = launch(['--window', '--autostart']);
    check(await seen(app, '[loopback] capturing') > 0, `the helper captures (${(/capturing [^\r\n]+/.exec(app.output) || [''])[0]})`);
    const started = await seen(app, '[renderer] started: scene=');
    check(started > 0, 'the wallpaper starts');
    const status = await seen(app, 'audio=native/', { from: started, timeout: 20000 });
    check(status > 0, `the page takes its audio from the helper (${(/audio=\S+ rms=\S+ level=\S+/.exec(app.output.slice(Math.max(0, status - 20))) || ['no status line'])[0]})`);
    await quit(app);
    // Only this checkout's helper counts: an installed Machina may be running its own.
    const helpers = spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='machina-loopback.exe'\" | ForEach-Object ExecutablePath"], { encoding: 'utf8' }).stdout || '';
    check(!helpers.toLowerCase().includes(ROOT.toLowerCase()), 'the helper process is gone after quit');
    if (failed) console.log(tail(app));
  },
};

// An added 3D scene whose code is `body`, already in the profile's library and chosen in its settings.
function addScene(id, body) {
  const dir = path.join(profile, 'wallpapers', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify({ name: `Test ${id}`, type: 'scene' }));
  fs.writeFileSync(path.join(dir, 'index.js'), `export async function createScene() { ${body} }
`);
  const s = fs.existsSync(settingsFile) ? readSettings() : {};
  fs.writeFileSync(settingsFile, JSON.stringify({ ...s, scene: id, paused: false }, null, 2));
}

PHASES.badscene = async () => {
  addScene('thrower', "throw new Error('this scene always fails');");
  const app = launch(['--window', '--demo', '--autostart']);
  check(await seen(app, '"thrower" failed (this scene always fails); showing Machina instead') > 0, 'the failure reaches the main process with its reason');
  const started = await seen(app, '[renderer] started: scene=machina');
  check(started > 0, 'the desktop shows Machina');
  await sleep(5000);
  const count = (text) => app.output.split(text).length - 1;
  check(count('"thrower" failed (') === 1 && count('[renderer] started: scene=machina') <= 2, `once: no loop of retries and reloads (${count('[renderer] started: scene=machina')} page loads)`);
  check(readSettings().scene === 'thrower', 'the choice stays saved (the next start tries it again)');
  const again = app.output.length;
  second('--set=scene=thrower');
  check(await seen(app, '"thrower" failed (this scene always fails)', { from: again }) > 0, 'picking it again gives it another try');
  await quit(app);
  if (failed) console.log(tail(app));
};

PHASES.hang = async () => {
  addScene('hanger', 'for (;;) {}');
  const app = launch(['--window', '--demo', '--autostart']);
  const t = Date.now();
  const first = await seen(app, 'the wallpaper page hangs', { timeout: 120000 });
  check(first > 0, `a page that stopped answering is noticed (after ${Math.round((Date.now() - t) / 1000)} s)`);
  check(await seen(app, 'wallpaper page gone:', { from: first, timeout: 10000 }) > 0, 'and its process is ended');
  check(await seen(app, 'loading the wallpaper again: after a crash', { from: first, timeout: 10000 }) > 0, 'the page is loaded again');
  const aside = await seen(app, '"hanger" failed (it kept crashing); showing Machina instead', { timeout: 200000 });
  check(aside > 0, `after three hangs the scene is set aside (${Math.round((Date.now() - t) / 1000)} s in all)`);
  check(await seen(app, '[renderer] started: scene=machina', { from: aside, timeout: 30000 }) > 0, 'and the desktop shows Machina');
  await quit(app);
  if (failed) console.log(tail(app, 40));
};

PHASES.flip = async () => {
  // A stand-in helper that starts fine and exits after 2.5 s without sending anything.
  const source = path.join(profile, 'sleeper.cs');
  const helper = path.join(profile, 'helper.exe');
  fs.writeFileSync(source, 'class P { static void Main() { System.Threading.Thread.Sleep(2500); } }');
  const csc = path.join(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const built = spawnSync(csc, ['/nologo', `/out:${helper}`, source], { encoding: 'utf8' });
  if (built.status !== 0 || !fs.existsSync(helper)) {
    check(false, `could not build the stand-in helper: ${built.stdout || built.error}`);
    return;
  }
  const app = launch(['--window', '--autostart'], { MACHINA_HELPER: helper });
  check(await seen(app, 'audio: listening through the helper') > 0, 'the helper is trusted when it starts');
  const down = await seen(app, 'audio: listening through Chromium');
  check(down > 0, 'when it exits at once, the page is sent to Chromium capture');
  check(await seen(app, 'loading the wallpaper again: the audio source changed', { from: down - 60, timeout: 10000 }) > 0, 'the page that was told "native" is loaded again');
  check(await seen(app, 'audio=browser/', { from: down, timeout: 20000 }) > 0, 'and listens through Chromium');
  // From now on the helper at that path is the real one (the stand-in holds the file while it runs).
  for (let tries = 0; ; tries++) {
    try {
      fs.copyFileSync(path.join(ROOT, 'bin', 'machina-loopback.exe'), helper);
      break;
    } catch (err) {
      if (tries > 40) throw err;
      await sleep(250);
    }
  }
  const up = await seen(app, 'audio: listening through the helper', { from: down, timeout: 40000 });
  check(up > 0, 'the helper that now stays up is trusted again after a few seconds');
  check(await seen(app, 'loading the wallpaper again: the audio source changed', { from: up, timeout: 10000 }) > 0, 'the page is loaded again');
  check(await seen(app, 'audio=native/', { from: up, timeout: 20000 }) > 0, 'and takes its audio from the helper');
  await quit(app);
  if (failed) console.log(tail(app, 40));
};

// The settings added for the look, what the wallpaper page is handed, the page bridge, the
// telemetry relay to the settings window, and the power and pause rules.
PHASES.look = async () => {
  const ports = await debugPorts();
  const app = launch(['--window', '--demo', '--autostart', ...ports.flags]);
  const started = await seen(app, '[renderer] started: scene=');
  check(started > 0, 'the wallpaper starts');
  const wall = await page(ports, WALLPAPER);
  const main = await mainProcess(ports);
  const pageSettings = () => wall.evaluate('machina.getSettings()');

  check(await wall.evaluate("['telemetry', 'onClick', 'onNowPlaying', 'onPower'].every((n) => typeof machina[n] === 'function')"), 'the page bridge has telemetry, onClick, onNowPlaying and onPower');
  check(await wall.evaluate('typeof machinaSettings') === 'undefined', 'the wallpaper page has no settings bridge');
  let s = await pageSettings();
  check(JSON.stringify(s.look) === JSON.stringify({ brightness: 1, bloom: 1, grain: 1, scanlines: 1, fringe: 1, vignette: 1 }) && s.intensity === 1 && s.cameraMotion === 1,
    'the page gets look, intensity and cameraMotion at their defaults');
  check(s.hudStyle === 'full' && s.hud === true && s.nowPlaying === true && s.clickRipples === true && s.telemetry === false, 'and hudStyle / hud, nowPlaying, clickRipples, telemetry=false');
  check(s.displayHz >= 24 && s.displayHz <= 1000 && JSON.stringify(s.hudInset) === JSON.stringify({ left: 0, top: 0, right: 0, bottom: 0 }), `and displayHz (${s.displayHz}) and a zero hudInset for a wallpaper in a window`);
  check(s.onBattery === false, 'the battery rule "keep" reaches the page as false (its word for "change nothing")');
  check(!['hotkeys', 'window', 'favorites', 'rotate', 'rotateBag', 'customPalettes', 'welcomed', 'lastSeenVersion'].some((k) => k in s), "the app's own settings are not handed to the page");

  const from = app.output.length;
  second('--set=look={"bloom":0.4,"scanlines":0}');
  second('--set=look={"bloom":5}');
  second('--set=look={"glow":1}');
  second('--set=intensity=0.5');
  second('--set=intensity=2');
  second('--set=cameraMotion=0');
  second('--set=hudStyle=clock');
  second('--set=hudStyle=huge');
  await seen(app, '--set hudStyle="huge": refused', { from });
  const out = app.output.slice(from);
  check(out.includes('--set look={"bloom":0.4,"scanlines":0}: applied') && out.includes('--set look={"bloom":5}: refused') && out.includes('--set look={"glow":1}: refused'), 'a part of the look is applied; a value out of range or an unknown part is refused');
  check(out.includes('--set intensity=0.5: applied') && out.includes('--set intensity=2: refused') && out.includes('--set cameraMotion=0: applied'), 'intensity and cameraMotion keep to their ranges');
  s = await pageSettings();
  check(s.look.bloom === 0.4 && s.look.scanlines === 0 && s.look.grain === 1 && s.intensity === 0.5 && s.cameraMotion === 0 && s.hudStyle === 'clock' && s.hud === true, 'the page gets the new values');

  // The switches of 1.2.0 and the choices that replaced them.
  second('--set=hud=false');
  second('--set=pauseWhenCovered=false');
  await seen(app, '--set pauseWhenCovered=false: applied', { from });
  s = await pageSettings();
  check(s.hudStyle === 'off' && s.hud === false && s.whenCovered === 'keep' && s.pauseWhenCovered === false, 'the old switches hud / pauseWhenCovered set hudStyle=off / whenCovered=keep');
  second('--set=hud=true');
  second('--set=whenCovered=slow');
  await seen(app, '--set whenCovered="slow": applied', { from });
  s = await pageSettings();
  check(s.hudStyle === 'full' && s.hud === true && s.whenCovered === 'slow' && s.pauseWhenCovered === true, 'and back: hud=true gives hudStyle=full; whenCovered=slow keeps the old switch on');
  await sleep(500);
  const saved = readSettings();
  check(saved.look.bloom === 0.4 && saved.hudStyle === 'full' && saved.hud === true && saved.whenCovered === 'slow' && saved.pauseWhenCovered === true && saved.intensity === 0.5, 'settings.json holds both the choices and the switches');

  // Telemetry: only while the settings window is on screen, cleaned on the way.
  second('--settings');
  const ui = await page(ports, SETTINGS);
  check(await until(async () => (await pageSettings()).telemetry === true), 'telemetry turns true for the page when the settings window shows');
  await ui.evaluate('window.__reports = []; machinaSettings.onTelemetry((t) => window.__reports.push(t)); 0');
  await wall.evaluate("machina.telemetry({ status: 'ok', source: 'demo', level: 0.5, bass: 7, bars: [0.25, 3], fps: 60, evil: '<b>' }); 0");
  const report = await until(() => ui.evaluate('window.__reports[0]'), 5000);
  check(report && report.level === 0.5 && report.bass === 1 && report.bars.join() === '0.25,1' && !('evil' in report) && report.status === 'ok', `the settings window receives the report, cleaned (${JSON.stringify(report).slice(0, 90)})`);
  const state = await ui.evaluate('machinaSettings.state()');
  check(state.audio && typeof state.audio.native === 'boolean' && typeof state.audio.status === 'string' && state.pausedReason === '' && state.onBattery === false, 'the state has audio { native, status } and no pause reason');
  check(Array.isArray(state.displays) && state.displays.length >= 1 && state.displays.some((d) => d.primary && d.hz > 0 && d.bounds.width > 0 && d.scale > 0 && d.label),
    `and the displays (${state.displays.map((d) => `${d.label} ${d.bounds.width}x${d.bounds.height} @${d.scale} ${d.hz} Hz`).join('; ')})`);
  await main.evaluate("E.BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Machina Settings').minimize()");
  check(await until(async () => (await pageSettings()).telemetry === false), 'and false again when the window is minimized');
  await wall.evaluate('machina.telemetry({ level: 1 }); 0');
  await sleep(400);
  check(await ui.evaluate('window.__reports.length') === 1, 'a report sent meanwhile is not passed on');

  // Power: what the page is told, and pausing on battery.
  const power = app.output.length;
  // Listen before the event: the wallpaper's own subscriber takes the pending message otherwise.
  await wall.evaluate('window.__power = new Promise((resolve) => machina.onPower((p) => { if (p && p.onBattery) resolve(p); })); 0');
  await main.evaluate("E.powerMonitor.emit('on-battery')");
  check(await seen(app, '[machina] power: on battery', { from: power, timeout: 5000 }) > 0, 'going on battery is noticed');
  const told = await wall.evaluate('window.__power');
  check(told && told.onBattery === true, "the page is told 'power' { onBattery: true }");
  check((await pageSettings()).covered === false && count(app, 'wallpaper: Paused', power) === 0, 'with the rule "keep" the wallpaper goes on');
  second('--set=onBattery=pause');
  check(await seen(app, '[machina] wallpaper: Paused (on battery)', { from: power, timeout: 8000 }) > 0, 'with the rule "pause" it stops, and says why');
  s = await pageSettings();
  check(s.covered === true && s.onBattery === 'pause', 'the page is told to stop');
  check((await ui.evaluate('machinaSettings.state()')).pausedReason === 'battery', "the state's pausedReason is 'battery'");
  await main.evaluate("E.powerMonitor.emit('on-ac')");
  check(await seen(app, '[machina] wallpaper: Live', { from: power, timeout: 5000 }) > 0, 'plugged in again: live');
  const lock = app.output.length;
  await main.evaluate("E.powerMonitor.emit('lock-screen')");
  check(await seen(app, '[machina] wallpaper: Paused (screen locked)', { from: lock, timeout: 5000 }) > 0, 'a locked screen pauses it');
  second('--set=paused=true');
  check(await seen(app, '[machina] wallpaper: Paused (by you)', { from: lock, timeout: 8000 }) > 0, "the user's own pause is the reason that is shown");
  await main.evaluate("E.powerMonitor.emit('unlock-screen')");
  second('--set=paused=false');
  check(await seen(app, '[machina] wallpaper: Live', { from: lock, timeout: 8000 }) > 0, 'unlocked and resumed: live');
  for (const link of [wall, ui, main]) link.close();
  await quit(app);
  if (failed) console.log(tail(app));
};

// Next / previous / random, favourites, the rotation on a timer (held while paused) and at launch.
PHASES.playlist = async () => {
  fs.rmSync(settingsFile, { force: true });
  // Three seconds of watching per wallpaper instead of five minutes.
  const env = { MACHINA_ROTATE_SECONDS: '3' };
  let app = launch(['--window', '--demo', '--autostart'], env);
  check(await seen(app, '[renderer] started: scene=machina') > 0, 'starts on Machina');
  const shown = ['machina'];
  // A command, then the scene the page comes back with.
  const step = async (command) => {
    const from = app.output.length;
    second(`--do=${command}`);
    const done = await seen(app, `--do ${command}: done`, { from });
    const at = await seen(app, '[renderer] started: scene=', { from });
    return done > 0 && at > 0 ? lastScene(app) : null;
  };
  for (let i = 0; i < 6; i++) shown.push(await step('next'));
  check(new Set(shown).size === 7, `six times "next" in shuffle order shows all seven scenes, none twice (${shown.join(', ')})`);
  check(await step('previous') === shown[5], '"previous" goes back to the scene before');
  check(await step('previous') === shown[4], 'and to the one before that');
  const random = await step('random');
  check(!!random && random !== shown[4], `"random" picks another scene (${random})`);

  let from = app.output.length;
  second('--do=favorite');
  await seen(app, '--do favorite: done', { from });
  second('--do=dance');
  check(await seen(app, '--do dance: unknown command', { from }) > 0, 'an unknown command is said to be one');
  second('--set=rotate={"order":"sequence","pool":"favorites"}');
  await seen(app, '"pool":"favorites"}: applied', { from });
  second('--do=next');
  check(await seen(app, '--do next: nothing to do', { from }) > 0, 'with one favourite as the pool there is nowhere to go');
  second('--set=rotate={"pool":"all"}');
  await seen(app, '--set rotate={"pool":"all"}: applied', { from });
  const before = lastScene(app);
  const after = await step('next');
  check(!!after && after !== before, `sequence order moves on (${before} → ${after})`);
  await sleep(500);
  let saved = readSettings();
  check(saved.favorites.length === 1 && saved.favorites[0] === random && saved.scene === after && saved.rotate.order === 'sequence', `settings.json holds the favourite (${saved.favorites}) and the scene`);

  // On a timer.
  from = app.output.length;
  second('--set=rotate={"mode":"interval","order":"shuffle"}');
  const first = await seen(app, '[renderer] started: scene=', { from, timeout: 15000 });
  check(first > 0 && lastScene(app) !== after, `the rotation changes the scene by itself (${lastScene(app)})`);
  check(await seen(app, '[renderer] started: scene=', { from: first, timeout: 15000 }) > 0, 'and again');
  second('--set=paused=true');
  await seen(app, '[machina] wallpaper: Paused (by you)', { from });
  await sleep(1500); // a page that was loading when the pause came in
  const paused = count(app, '[renderer] started: scene=');
  await sleep(8000);
  check(count(app, '[renderer] started: scene=') === paused, 'while paused the rotation waits');
  from = app.output.length;
  second('--set=paused=false');
  check(await seen(app, '[renderer] started: scene=', { from, timeout: 15000 }) > 0, 'and goes on after the pause');
  second('--set=rotate={"mode":"launch","palettes":"shuffle"}');
  await seen(app, '"palettes":"shuffle"}: applied', { from });
  await sleep(500);
  await quit(app);
  if (failed) console.log(tail(app));

  // At launch.
  saved = readSettings();
  app = launch(['--window', '--demo', '--autostart'], env);
  const started = await seen(app, '[renderer] started: scene=');
  check(started > 0 && lastScene(app) !== saved.scene, `"a new wallpaper at every start": ${saved.scene} → ${lastScene(app)}`);
  await sleep(600);
  const now = readSettings();
  check(now.scene === lastScene(app) && Array.isArray(now.rotateBag), 'the new scene and the rest of the shuffle round are saved');
  check(now.palettes[now.scene] && now.palettes[now.scene] !== (saved.palettes[now.scene] || ''), `with "shuffle colors" the scene comes in another palette (${now.palettes[now.scene]})`);
  check(count(app, '[renderer] started: scene=') === 1, 'one load, no rotation on a timer in this mode');
  await quit(app);
  if (failed) console.log(tail(app));
};

// Custom palettes through the settings window's bridge: save, wear, preview, delete.
PHASES.palette = async () => {
  fs.rmSync(settingsFile, { force: true });
  const ports = await debugPorts();
  const app = launch(['--window', '--demo', '--settings', ...ports.flags]);
  check(await seen(app, '[renderer] started: scene=machina') > 0, 'starts on Machina');
  const wall = await page(ports, WALLPAPER);
  const ui = await page(ports, SETTINGS);
  const shown = async () => (await wall.evaluate('machina.getSettings()')).palette;
  const machina = (state) => state.scenes.find((m) => m.id === 'machina');
  const draft = { name: 'Mine', base: 'toxic', primary: '#0AF', secondary: '#00ff00', accent: '#123456' };
  // The scene's own colours can change; what matters is that the base palette's extra keys come along.
  const basePaint = require(path.join(ROOT, 'src', 'renderer', 'scenes', 'machina', 'scene.json')).palettes.find((q) => q.id === 'toxic').paint;

  let state = await ui.evaluate(`machinaSettings.paletteSave('machina', ${JSON.stringify(draft)})`);
  const custom = machina(state).palettes.at(-1);
  check(state.palette === 'custom-1' && custom.custom === true && custom.primary === '#00aaff' && custom.base === 'toxic' && machina(state).customizable === true,
    'a saved custom palette is listed after the scene\'s own and worn at once');
  let p = await shown();
  check(p.id === 'custom-1' && p.name === 'Mine' && p.primary === '#00aaff' && p.accent === '#123456' && p.paint === basePaint, `the page gets the base palette's other keys with it (paint=${p.paint})`);

  check(await ui.evaluate(`machinaSettings.palettePreview('machina', ${JSON.stringify({ ...draft, primary: '#ff0000' })})`) === true, 'a preview is accepted');
  p = await shown();
  check(p.id === 'custom-preview' && p.primary === '#ff0000' && p.paint === basePaint, 'and shown on the desktop');
  await sleep(500);
  check((await ui.evaluate('machinaSettings.state()')).palette === 'custom-1' && readSettings().customPalettes.machina[0].primary === '#00aaff', 'without touching what is saved');
  check(await ui.evaluate("machinaSettings.palettePreview('machina', { primary: 'red' })") === false && (await shown()).id === 'custom-1', 'a preview with bad colours is refused and the saved palette is back');

  state = await ui.evaluate(`machinaSettings.paletteSave('machina', ${JSON.stringify({ ...draft, primary: 'javascript:alert(1)' })})`);
  check(machina(state).palettes.filter((q) => q.custom).length === 1, 'saving bad colours changes nothing');
  state = await ui.evaluate(`machinaSettings.paletteSave('machina', ${JSON.stringify({ ...draft, id: 'custom-1', name: 'Renamed', accent: '#fff' })})`);
  check(machina(state).palettes.at(-1).name === 'Renamed' && (await shown()).accent === '#ffffff', 'saving with its id edits the palette');
  state = await ui.evaluate("machinaSettings.set('palette', 'neon')");
  state = await ui.evaluate("machinaSettings.set('palette', { scene: 'abyss', palette: 'nope' })");
  check(state.palette === 'neon', 'a built-in palette can be chosen again; an unknown one for another scene is refused');
  state = await ui.evaluate("machinaSettings.set('palette', 'custom-1')");
  check(state.palette === 'custom-1' && machina(state).palette === 'custom-1', 'and the custom one through the usual palette setting');

  state = await ui.evaluate("machinaSettings.paletteDelete('machina', 'custom-1')");
  check(state.palette === 'neon' && machina(state).palettes.every((q) => !q.custom) && (await shown()).id === 'neon', "deleting it puts the scene back in its default palette");
  await sleep(500);
  check(!('machina' in readSettings().customPalettes), 'and removes it from settings.json');
  for (const link of [wall, ui]) link.close();
  await quit(app);
  if (failed) console.log(tail(app));
};

// Global hotkeys: registered, refused, reported, removed.
PHASES.hotkeys = async () => {
  fs.rmSync(settingsFile, { force: true });
  const ports = await debugPorts();
  const app = launch(['--window', '--demo', '--settings', ...ports.flags]);
  check(await seen(app, '[renderer] started: scene=') > 0, 'the wallpaper starts');
  const main = await mainProcess(ports);
  const ui = await page(ports, SETTINGS);
  // A combination nothing else is likely to use, held for a few seconds only.
  const KEYS = 'Ctrl+Alt+Shift+F11';
  const registered = () => main.evaluate(`E.globalShortcut.isRegistered('${KEYS}')`);
  check(await registered() === false && JSON.stringify((await ui.evaluate('machinaSettings.state()')).settings.hotkeys) === '{"next":"","previous":"","pause":"","settings":""}', 'no hotkeys by default');

  let state = await ui.evaluate("machinaSettings.set('hotkeys', { next: 'shift+alt+ctrl+f11' })");
  check(state.settings.hotkeys.next === KEYS && await registered() === true && Object.keys(state.hotkeyErrors).length === 0, `a hotkey is stored in its registered form and registered (${KEYS})`);
  check(await seen(app, `[machina] hotkeys: next=${KEYS}`, { timeout: 3000 }) > 0, 'and logged');
  state = await ui.evaluate(`machinaSettings.set('hotkeys', { previous: '${KEYS}' })`);
  check(state.hotkeyErrors.previous === 'duplicate' && await registered() === true, 'the same keys for a second action are reported as a duplicate');
  for (const bad of ['N', 'Shift+N', 'Ctrl+C', 'Ctrl+Alt+Banana']) {
    state = await ui.evaluate(`machinaSettings.set('hotkeys', { pause: '${bad}' })`);
    check(state.settings.hotkeys.pause === '', `"${bad}" is refused`);
  }
  // What another program already holds: taken here by registering it behind the app's back.
  await main.evaluate("E.globalShortcut.register('Ctrl+Alt+Shift+F12', () => {})");
  state = await ui.evaluate("machinaSettings.set('hotkeys', { settings: 'Ctrl+Alt+Shift+F12' })");
  await main.evaluate("E.globalShortcut.unregister('Ctrl+Alt+Shift+F12')");
  check(state.hotkeyErrors.settings === 'taken', 'keys that cannot be registered are reported as taken');
  state = await ui.evaluate("machinaSettings.set('hotkeys', { next: '', previous: '', settings: '' })");
  check(await registered() === false && Object.keys(state.hotkeyErrors).length === 0, 'clearing a hotkey unregisters it');
  second('--set=hotkeys={"pause":"Ctrl+Alt+Shift+F11"}');
  check(await until(registered), 'hotkeys can be set from the command line too');
  for (const link of [main, ui]) link.close();
  await quit(app);
  await sleep(300);
  check(readSettings().hotkeys.pause === KEYS, 'and are saved');
  if (failed) console.log(tail(app));
};

// Save a picture, and the plumbing for the settings window: its place and view, the welcome,
// what's new, the texts, export / import / reset, and the quit question.
PHASES.window = async () => {
  fs.rmSync(settingsFile, { force: true });
  const pictures = path.join(profile, 'pictures');
  const exported = path.join(profile, 'exported.json');
  const ports = await debugPorts();
  let app = launch(['--window', '--demo', ...ports.flags]);
  check(await seen(app, '[renderer] started: scene=machina') > 0, 'first run: starts on Machina');
  let main = await mainProcess(ports);
  let ui = await page(ports, SETTINGS);
  // Dialogs answered and folders pointed elsewhere for this run: nothing may open on the desktop
  // or land in the real Pictures folder.
  const stub = (m) => m.evaluate(`(() => {
    const getPath = E.app.getPath.bind(E.app);
    E.app.getPath = (name) => (name === 'pictures' ? ${JSON.stringify(pictures)} : getPath(name));
    E.shell.showItemInFolder = (file) => { globalThis.revealed = file; };
    globalThis.answer = 1;
    globalThis.asked = [];
    E.dialog.showMessageBox = async (...a) => { globalThis.asked.push(a.at(-1).message); return { response: globalThis.answer }; };
    E.dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(exported)} });
    E.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(exported)}] });
    return true;
  })()`);
  await stub(main);
  const settingsWindow = "E.BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Machina Settings')";
  await ui.evaluate('window.__toasts = []; machinaSettings.onToast((t) => window.__toasts.push(t)); 0');
  const toasts = () => ui.evaluate('window.__toasts.splice(0)');

  let state = await ui.evaluate('machinaSettings.state()');
  check(state.welcome === true && state.whatsNew === false, 'a new installation: welcome, and nothing "new" to read');
  check(/^\d+\.\d+\.\d+/.test(state.version) && state.maxCustomPalettes === 12 && typeof state.features.nowPlaying === 'boolean' && state.rotateIn === null, 'the state has the version, the palette cap, the features and no rotation countdown');
  state = await ui.evaluate("machinaSettings.action('welcome-done')");
  check(state.welcome === false, "'welcome-done' ends the welcome");

  // A picture. Asked for while the scene still fades in from black: it waits for the fade.
  state = await ui.evaluate("machinaSettings.action('save-picture')");
  const files = fs.existsSync(pictures) ? fs.readdirSync(path.join(pictures, 'Machina')) : [];
  const picture = files[0] ? fs.readFileSync(path.join(pictures, 'Machina', files[0])) : Buffer.alloc(0);
  check(files.length === 1 && /^machina-\d{4}-\d\d-\d\d-\d{6}\.png$/.test(files[0]) && picture.subarray(1, 4).toString() === 'PNG' && picture.length > 20000, `"Save a picture" writes Pictures\\Machina\\${files[0]} (${Math.round(picture.length / 1024)} KB)`);
  check(await main.evaluate('globalThis.revealed') === path.join(pictures, 'Machina', files[0] || ''), 'and shows it in Explorer');
  check((await toasts()).some((t) => t.kind === 'ok' && t.message.includes(files[0])), 'and says so');
  await ui.evaluate("machinaSettings.set('paused', true)");
  await ui.evaluate("machinaSettings.action('save-picture')");
  const polite = await toasts();
  check(fs.readdirSync(path.join(pictures, 'Machina')).length === 1 && polite.some((t) => t.kind === 'info' && /paused \(by you\)/.test(t.message)), `while paused there is no picture, and a word about why ("${(polite[0] || {}).message}")`);
  await ui.evaluate("machinaSettings.set('paused', false)");

  // Texts by name only.
  const licenses = await ui.evaluate("machinaSettings.doc('licenses')");
  check(typeof licenses === 'string' && licenses.length > 500, `the licences can be read (${String(licenses).length} characters)`);
  check(await ui.evaluate("machinaSettings.doc('../../package.json')") === null && await ui.evaluate("machinaSettings.doc('settings')") === null, 'nothing else can');

  // Favourites and the playlist buttons.
  state = await ui.evaluate("machinaSettings.action('toggle-favorite', 'oni')");
  state = await ui.evaluate("machinaSettings.action('toggle-favorite')");
  check(state.settings.favorites.join() === 'oni,machina' && state.scenes.find((m) => m.id === 'oni').favorite === true, "'toggle-favorite' stars a scene by id, or the one showing");
  state = await ui.evaluate("machinaSettings.action('toggle-favorite', 'no-such-scene')");
  check(state.settings.favorites.length === 2, 'an unknown scene is not starred');
  state = await ui.evaluate("machinaSettings.action('next')");
  check(state.scene !== 'machina', `'next' changes the scene (${state.scene})`);
  state = await ui.evaluate("machinaSettings.action('previous')");
  check(state.scene === 'machina', "'previous' goes back");
  state = await ui.evaluate("machinaSettings.set('rotate', { mode: 'interval', minutes: 5 })");
  check(state.rotateIn > 290 && state.rotateIn <= 300, `with the rotation on a timer the state counts down (${state.rotateIn} s)`);

  // Export, import, reset.
  await ui.evaluate("machinaSettings.set('look', { bloom: 0.3 })");
  await ui.evaluate("machinaSettings.action('export-settings')");
  const file = fs.existsSync(exported) ? JSON.parse(fs.readFileSync(exported, 'utf8')) : {};
  check(file.look && file.look.bloom === 0.3 && file.scene === 'machina' && !('window' in file) && !('welcomed' in file), 'export writes the settings, without what belongs to this PC');
  fs.writeFileSync(exported, JSON.stringify({ ...file, scene: 'oni', fps: 999, intensity: 0.6, madeUp: true, window: { view: 'evil' } }));
  let from = app.output.length;
  state = await ui.evaluate("machinaSettings.action('import-settings')");
  check(state.settings.scene === 'oni' && state.settings.fps === 60 && state.settings.intensity === 0.6 && !('madeUp' in state.settings) && state.settings.window.view !== 'evil', 'import takes the good values, defaults the bad one, drops unknown keys');
  check(await seen(app, '[renderer] started: scene=oni', { from }) > 0 && (await toasts()).some((t) => /Settings imported\. 1 of them/.test(t.message)), 'the wallpaper follows, and the toast counts what was not usable');
  fs.writeFileSync(exported, '{ "not": "settings" }');
  await ui.evaluate("machinaSettings.action('import-settings')");
  check((await toasts()).some((t) => t.kind === 'error'), 'a file without settings is refused with a message');
  state = await ui.evaluate("machinaSettings.action('reset-settings')");
  check(state.settings.scene === 'oni' && (await main.evaluate('globalThis.asked')).includes('Reset all settings?'), 'reset asks first; "Cancel" changes nothing');
  await main.evaluate('globalThis.answer = 0');
  state = await ui.evaluate("machinaSettings.action('reset-settings')");
  check(state.settings.scene === 'machina' && state.settings.look.bloom === 1 && state.settings.favorites.length === 0 && state.settings.rotate.mode === 'off', 'confirmed: everything is back to its default');
  check(fs.existsSync(path.join(profile, 'settings.before-reset.json')), 'and the settings as they were are kept as settings.before-reset.json');

  // Quit asks; then the place and the view of the window are remembered.
  await main.evaluate('globalThis.answer = 1');
  await ui.evaluate("machinaSettings.action('quit')");
  await sleep(500);
  check(app.exited === null && (await main.evaluate('globalThis.asked')).includes('Quit Machina?'), 'quit from the window asks; "Cancel" keeps Machina running');
  await ui.evaluate("machinaSettings.view('look')");
  await ui.evaluate("machinaSettings.view('../evil')");
  const area = await main.evaluate('E.screen.getPrimaryDisplay().workArea');
  // Whole pixels at any usual display scale (100, 125, 150, 200 %), so it reads back exactly.
  const place = { x: area.x + 40, y: area.y + 32, width: 900, height: 640 };
  await main.evaluate(`${settingsWindow}.setContentBounds(${JSON.stringify(place)})`);
  for (const link of [ui, main]) link.close();
  await quit(app);
  await sleep(300);
  let saved = readSettings();
  check(JSON.stringify(saved.window) === JSON.stringify({ bounds: place, maximized: false, view: 'look' }), `settings.json remembers the window (${JSON.stringify(saved.window)})`);

  // Second run: no welcome, what's new after an update, the window back in its place, deep links.
  fs.writeFileSync(settingsFile, JSON.stringify({ ...saved, lastSeenVersion: '1.2.0-test' }, null, 2));
  app = launch(['--window', '--demo', '--settings', ...ports.flags]);
  await seen(app, '[renderer] started: scene=');
  main = await mainProcess(ports);
  ui = await page(ports, SETTINGS);
  state = await ui.evaluate('machinaSettings.state()');
  check(state.welcome === false && state.whatsNew === true, "an update: no welcome, but what's new");
  state = await ui.evaluate("machinaSettings.action('whats-new-seen')");
  check(state.whatsNew === false, "'whats-new-seen' ends it");
  check(JSON.stringify(await main.evaluate(`${settingsWindow}.getContentBounds()`)) === JSON.stringify(place) && await ui.evaluate('location.hash') === '#look', 'the window opens exactly where it was left, on the view it was left on');
  await ui.evaluate('window.__views = []; machinaSettings.onView((v) => window.__views.push(v)); 0');
  second('--settings=about');
  second('--settings=../evil');
  check(await until(() => ui.evaluate("window.__views.join() === 'about'"), 5000), 'a second launch with --settings=<view> switches the open window to that view');
  for (const link of [ui, main]) link.close();
  await quit(app);
  // A display that is gone: the window comes back on one that exists.
  saved = readSettings();
  fs.writeFileSync(settingsFile, JSON.stringify({ ...saved, window: { ...saved.window, bounds: { x: 9000, y: 9000, width: 900, height: 640 }, view: '' } }, null, 2));
  app = launch(['--window', '--demo', '--settings=about', ...ports.flags]);
  await seen(app, '[renderer] started: scene=');
  main = await mainProcess(ports);
  ui = await page(ports, SETTINGS);
  const back = await main.evaluate(`${settingsWindow}.getContentBounds()`);
  check(back.x >= area.x && back.y >= area.y && back.x + back.width <= area.x + area.width && back.y + back.height <= area.y + area.height, `a window left on a display that is gone opens on one that is there (${JSON.stringify(back)})`);
  check(await ui.evaluate('location.hash') === '#about', 'a first launch with --settings=about opens on that view');
  for (const link of [ui, main]) link.close();
  await quit(app);
  if (failed) console.log(tail(app));
};

// The settings window next to a real wallpaper: what a buyer does in it, through its own controls
// (clicks and input events on the page), and what reaches the wallpaper.
PHASES.ui = async () => {
  const ports = await debugPorts();
  const app = launch(['--window', '--demo', '--autostart', ...ports.flags]);
  check(await seen(app, '[renderer] started: scene=') > 0, 'the wallpaper starts');
  const wall = await page(ports, WALLPAPER);
  const main = await mainProcess(ports);
  const pageSettings = () => wall.evaluate('machina.getSettings()');
  second('--settings=sound');
  const ui = await page(ports, SETTINGS);
  const q = (expression) => ui.evaluate(expression);
  const row = (view, label) => `[...document.querySelectorAll('#${view} .row')].find((r) => r.querySelector('.row-label').textContent === '${label}')`;
  check(await until(() => q("!!document.body && document.body.classList.contains('ready') && document.body.dataset.view")) === 'sound', '--settings=sound opens the window on Sound');
  check(await q("['scene', 'character', 'display', 'general', 'palettes', 'colors', 'about'].map(viewName).join()") === 'library,sound,performance,system,colors,colors,about', 'the old section names and the tray\'s views lead somewhere');

  // The meters.
  check(await until(() => q("document.getElementById('meter').dataset.tone === 'ok' && [...document.querySelectorAll('#meter .spectrum i')].some((b) => parseFloat(b.style.transform.slice(7)) > 0.15)"), 10000),
    `telemetry reaches the meter: green, with moving bars ("${await q("document.querySelector('#meter .hears-text').textContent")}")`);
  check(await q("[...document.querySelectorAll('#meter .level output')].some((o) => Number(o.textContent) > 0)"), 'level, voice and bass show numbers');
  await q("showView('performance')");
  check(await until(() => q("Number(document.getElementById('perfFps').textContent) > 5"), 8000), `Performance shows the frame rate (${await q("document.getElementById('perfFps').textContent")} fps, ${await q("document.getElementById('perfMs').textContent")} ms)`);

  // A look slider: the wallpaper itself gets darker, before anything is written to disk.
  const light = async () => {
    let sum = 0;
    for (let i = 0; i < 4; i++) {
      sum += await main.evaluate(`(async () => {
        const w = E.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('${WALLPAPER}'));
        const b = (await w.webContents.capturePage()).resize({ width: 96 }).toBitmap();
        let s = 0;
        for (let i = 0; i < b.length; i += 4) s += b[i] + b[i + 1] + b[i + 2];
        return s / (b.length / 4 * 3);
      })()`);
      await sleep(250);
    }
    return sum / 4;
  };
  await q("showView('look')");
  const before = await light();
  check(await q(`(() => { const r = ${row('look', 'Brightness')}; const input = r.querySelector('input'); input.value = '0.3'; input.dispatchEvent(new Event('input', { bubbles: true })); return r.querySelector('output').textContent; })()`) === '30%', 'dragging Brightness shows 30% beside the slider');
  check(await until(async () => (await pageSettings()).look.brightness === 0.3), 'the wallpaper page is handed the new brightness');
  await sleep(1200);
  const after = await light();
  check(after < before * 0.7, `and the picture on screen gets darker at once (average ${before.toFixed(1)} → ${after.toFixed(1)} of 255)`);
  await q(`${row('look', 'Brightness')}.querySelector('.slider').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  check(await until(async () => (await pageSettings()).look.brightness === 1), 'a double-click puts the slider back to 100%');
  check(await until(async () => readSettings().look.brightness === 1, 4000), 'and the settings file follows a moment later');

  // The readout style.
  await q("[...document.querySelectorAll('.hud-tiles .radio-item')].find((b) => b.querySelector('.hud-name').textContent === 'Clock').click()");
  check(await until(() => wall.evaluate("!!document.getElementById('hud') && document.getElementById('hud').dataset.style === 'clock'")), 'choosing the Clock readout changes the HUD on the wallpaper');
  check(await q("document.querySelector('.hud-tiles .radio-item[aria-checked=\"true\"] .hud-name').textContent") === 'Clock', 'and the Clock tile is the chosen one');
  await q("[...document.querySelectorAll('.hud-tiles .radio-item')].find((b) => b.querySelector('.hud-name').textContent === 'Full').click()");
  check(await until(() => wall.evaluate("document.getElementById('hud').dataset.style === 'full'")), 'and back to Full');

  // Custom colors: tried on the desktop, then saved.
  await q("showView('library')");
  await q("document.querySelector('#insColors .chip-new').click()");
  check(await q("!document.getElementById('popover').hidden && document.activeElement.id === 'edName'"), 'Custom opens the color editor with the name ready to type over');
  await q("(() => { const c = document.querySelector('#popover input[type=\"color\"]'); c.value = '#ff8800'; c.dispatchEvent(new Event('input', { bubbles: true })); })()");
  check(await until(async () => { const p = (await pageSettings()).palette; return p && p.id === 'custom-preview' && p.primary === '#ff8800'; }), 'a color being picked shows on the wallpaper before it is saved');
  check(!Object.keys(readSettings().customPalettes || {}).length, 'nothing is saved while trying');
  await q("document.querySelector('#popover .btn.primary').click()");
  check(await until(async () => { const p = (await pageSettings()).palette; return p && p.id === 'custom-1' && p.primary === '#ff8800'; }), 'Save keeps the colors and the wallpaper wears them');
  check(await until(() => q("document.getElementById('popover').hidden && (document.querySelector('#insColors .chip[aria-checked=\"true\"]') || {}).textContent")) === 'My colors 1', 'the editor closes and the new set is the chosen chip');
  check(await q(`(async () => {
    const chip = [...document.querySelectorAll('#insColors .chip[role="radio"]')].find((c) => c.getAttribute('aria-checked') === 'false');
    chip.focus();
    chip.click();
    await new Promise((resolve) => setTimeout(resolve, 700));
    return document.activeElement === chip && chip.getAttribute('aria-checked') === 'true';
  })()`), 'choosing a color keeps the focus on its chip');
  check(await q(`(async () => {
    const edit = document.querySelector('#insColors .chip-edit:not([hidden])');
    edit.click();
    document.querySelector('#popover input[type="color"]').value = '#00ff00';
    document.querySelector('#popover input[type="color"]').dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return document.getElementById('popover').hidden && document.activeElement === edit;
  })()`), 'Escape closes the editor and the focus returns to its button');
  check(await until(async () => (await pageSettings()).palette.id !== 'custom-preview'), 'and the wallpaper goes back to the saved colors');

  // Next and Previous.
  let from = app.output.length;
  await q("document.querySelector('.transport [data-action=\"next\"]').click()");
  const next = await until(() => q("state.scene !== 'machina' && state.scene"));
  check(!!next && await seen(app, `[renderer] started: scene=${next}`, { from }) > 0, `Next shows another wallpaper (${next})`);
  check(await q("document.querySelector('.card.is-active').dataset.id") === next && await q("document.getElementById('insName').textContent !== ''"), 'its card is the active one and the inspector names it');
  from = app.output.length;
  await q("document.querySelector('.transport [data-action=\"previous\"]').click()");
  check(await until(() => q("state.scene === 'machina'")) && await seen(app, '[renderer] started: scene=machina', { from }) > 0, 'Previous goes back to Machina');
  await q("showView('performance')");
  await sleep(4000);
  console.log(`  note the wallpaper reports ${await q("document.getElementById('perfFps').textContent")} fps and ${await q("document.getElementById('perfMs').textContent")} ms of work per frame, ${Math.round(process.uptime())} s into the run`);
  check(!app.output.includes('[settings:error]'), 'the settings page logged no errors');
  for (const link of [wall, ui, main]) link.close();
  await quit(app);
  if (failed) console.log(tail(app));
};

// The now-playing helper: a stand-in that names a track, switched off and on by the settings.
PHASES.nowplaying = async () => {
  fs.rmSync(settingsFile, { force: true });
  const source = path.join(profile, 'track.cs');
  const helper = path.join(profile, 'track.exe');
  fs.writeFileSync(source, 'class P { static void Main() { System.Console.WriteLine("{\\"title\\":\\"Test \\\\u0007Song\\",\\"artist\\":\\"Test Band\\",\\"playing\\":true}"); System.Console.Out.Flush(); System.Console.In.ReadLine(); } }');
  const csc = path.join(process.env.WINDIR || 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const built = spawnSync(csc, ['/nologo', `/out:${helper}`, source], { encoding: 'utf8' });
  if (built.status !== 0 || !fs.existsSync(helper)) {
    check(false, `could not build the stand-in helper: ${built.stdout || built.error}`);
    return;
  }
  const ports = await debugPorts();
  const app = launch(['--window', '--demo', '--autostart', ...ports.flags], { MACHINA_NOWPLAYING: helper });
  check(await seen(app, '[renderer] started: scene=') > 0, 'the wallpaper starts');
  const wall = await page(ports, WALLPAPER);
  // The wallpaper's own HUD is the listener for what was sent before this test looked: read it there.
  const onHud = (link) => link.evaluate("(document.getElementById('hud') || {}).textContent || ''");
  const first = await until(async () => { const text = await onHud(wall); return /Test\s+Song/.test(text) && text.includes('Test Band') && !text.includes(String.fromCharCode(7)) && text; }, 8000);
  check(!!first, 'the HUD shows the track, tidied');
  await wall.evaluate('window.__tracks = []; machina.onNowPlaying((t) => window.__tracks.push(t)); 0');
  const tracks = () => wall.evaluate('window.__tracks');
  second('--set=nowPlaying=false');
  check(await until(async () => (await tracks()).at(-1) === null, 8000), 'switching the setting off tells the page "nothing" …');
  const running = () => (spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='track.exe'\" | ForEach-Object ExecutablePath"], { encoding: 'utf8' }).stdout || '').toLowerCase().includes(helper.toLowerCase());
  check(await until(async () => !running(), 8000), '… and stops the helper');
  second('--set=nowPlaying=true');
  check(await until(async () => ((await tracks()).at(-1) || {}).title === 'Test  Song', 8000) && running(), 'switching it on starts it again');
  second('--set=hudStyle=off');
  check(await until(async () => (await tracks()).at(-1) === null && !running(), 8000), 'without a HUD there is nothing to show it on: the helper stops');
  second('--set=hudStyle=minimal');
  check(await until(async () => ((await tracks()).at(-1) || {}).title === 'Test  Song', 8000), 'and starts with the HUD');
  const from = app.output.length;
  second('--reload');
  await seen(app, '[renderer] started: scene=', { from });
  const again = await page(ports, WALLPAPER);
  check(await until(async () => /Test\s+Song/.test(await onHud(again)), 8000), 'a page loaded again shows the track that is playing');
  check(!app.output.includes('Test Band') && !fs.readFileSync(logFile, 'utf8').includes('Test Band'), 'the track is never written to the log');
  for (const link of [wall, again]) link.close();
  await quit(app);
  check(await until(async () => !running(), 5000), 'the helper is gone after quit');
  if (failed) console.log(tail(app));
};

(async () => {
  // The profile is emptied for every run, so it has to be a folder made by this script (or a new one).
  const marker = path.join(profile, '.machina-test-profile');
  if (fs.existsSync(profile) && fs.readdirSync(profile).length && !fs.existsSync(marker)) {
    console.log(`${profile} is not empty and was not made by this script; choose another folder`);
    process.exit(2);
  }
  fs.rmSync(profile, { recursive: true, force: true });
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(marker, '');
  for (const name of phases) {
    if (!PHASES[name]) { console.log(`unknown phase "${name}"`); process.exit(2); }
    console.log(`${name}:`);
    await PHASES[name]();
  }
  console.log(failed ? `FAILED: ${failed} check(s)` : 'OK');
  process.exit(failed ? 1 : 0);
})();
