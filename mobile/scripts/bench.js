// GPU cost benchmark for the phone app, on this PC. It opens the built www/ in Electron at a
// phone's screen (412 x 915 CSS pixels at 2.625 device pixels per CSS pixel, a 1080 x 2400 panel)
// and reads the renderer's own GPU timer queries (#postlog: milliseconds of GPU time per frame for
// the scene and for the picture pipeline). A desktop GPU is many times faster than a phone's, so
// the numbers are for comparing settings and changes, not a phone's frame rate.
// --swiftshader renders in software instead, where the frame rate itself shows the cost.
//   node scripts/bench.js [--worlds=machina,oni|all] [--quality=balanced,battery] [--seconds=10]
//                         [--size=412x915] [--dpr=2.625] [--settings={"fps":30}] [--swiftshader]
//                         [--www=DIR] [--hash=nobloom,nofxaa] [--render={"renderBudget":600000}]
// --www benches another build (scripts/build-web.js --out=DIR); --hash adds the renderer's review
// flags (src/renderer/main.js DEBUG) to every run, to cost one part of the picture.
// Needs `npm install` in the repository root (Electron) and `npm run build` here.
'use strict';

const path = require('path');
const fs = require('fs');

const MOBILE = path.join(__dirname, '..');
const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const WWW = path.resolve(arg('www', path.join(MOBILE, 'www')));

if (!process.versions.electron) {
  // Under node: start Electron on this same file.
  const { spawnSync } = require('child_process');
  let electron;
  try {
    electron = require(path.join(MOBILE, '..', 'node_modules', 'electron'));
  } catch {
    console.error('bench: Electron is missing. Run "npm install" in the repository root.');
    process.exit(1);
  }
  if (!fs.existsSync(path.join(WWW, 'index.html'))) {
    console.error('bench: www/ is not built. Run "npm run build" first.');
    process.exit(1);
  }
  const run = spawnSync(electron, [__filename, ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(run.status ?? 1);
}

// ------------------------------------------------------------------ under Electron

const { app, BrowserWindow } = require('electron');
const http = require('http');

const [cssW, cssH] = arg('size', '412x915').split('x').map(Number);
const dpr = Number(arg('dpr', '2.625'));
const seconds = Number(arg('seconds', '10'));
const scenes = JSON.parse(fs.readFileSync(path.join(WWW, 'mobile', 'scenes.json'), 'utf8')).map((s) => s.id);
const worldsArg = arg('worlds', 'all');
const worlds = worldsArg === 'all' ? scenes : worldsArg.split(',');
const qualities = arg('quality', 'balanced').split(',');
const extra = JSON.parse(arg('settings', '{}')); // more settings for every run, e.g. {"fps":30}
// Resolutions to compare, e.g. {"renderBudget":600000};{"maxPixelRatio":1.5}. The default {} is the full
// panel at the tier's own budget; "auto" lets the phone's resolution ladder (render.js) choose.
const renders = arg('render', '{}').split(';');
const hash = ['postlog', ...arg('hash', '').split(',').filter(Boolean)].join(',');

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// GPU timer queries for #postlog.
app.commandLine.appendSwitch('enable-webgl-draft-extensions');
app.commandLine.appendSwitch('enable-privileged-webgl-extensions');
const SOFTWARE = process.argv.includes('--swiftshader');
if (SOFTWARE) {
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.normalize(path.join(WWW, rel === '/' ? 'index.html' : rel));
      if (!file.startsWith(WWW)) return res.writeHead(403).end();
      fs.readFile(file, (err, data) => {
        if (err) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function measure(win, origin, world, quality, render) {
  const settings = { welcomed: true, source: 'demo', scene: world, quality, hudStyle: 'minimal', keepAwake: false, ...extra };
  await win.loadURL(`${origin}/mobile/build.json`);
  await win.webContents.executeJavaScript(`localStorage.setItem('machina.settings.v1', ${JSON.stringify(JSON.stringify(settings))})`);
  const lines = [];
  const onConsole = (...args) => {
    const message = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
    if (typeof message === 'string' && (message.includes('[renderer]') || message.includes('[machina] resolution') || message.startsWith('postlog '))) lines.push({ at: Date.now(), message });
  };
  win.webContents.on('console-message', onConsole);
  const t0 = Date.now();
  await win.loadURL(`${origin}/index.html${render === 'auto' ? '' : `?render=${encodeURIComponent(render)}`}#${hash}`);
  // Wait for the world to start, then let it settle and sample.
  while (!lines.some((l) => l.message.includes('started:')) && Date.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 250));
  const started = lines.find((l) => l.message.includes('started:'));
  const build = started ? (started.at - t0) / 1000 : NaN;
  await new Promise((r) => setTimeout(r, (seconds + 6) * 1000));
  win.webContents.off('console-message', onConsole);
  const fps = lines.filter((l) => started && l.at > started.at + 5500 && /fps=/.test(l.message)).map((l) => Number(/fps=([\d.]+)/.exec(l.message)[1]));
  const mean = fps.length ? fps.reduce((a, b) => a + b, 0) / fps.length : NaN;
  const cpu = lines.filter((l) => /cpuMs=/.test(l.message)).map((l) => Number(/cpuMs=([\d.]+)/.exec(l.message)[1])).pop();
  if (process.env.BENCH_DEBUG) for (const l of lines) console.log('  ', l.message.slice(0, 300));
  // --hash=drawlog: the renderer's per-draw GPU times (src/renderer/drawlog.js), as they came.
  for (const l of lines) if (l.message.includes('drawlog ')) console.log('  ', l.message.replace(/^.*?drawlog /, '').slice(0, 220));
  const post = lines.filter((l) => l.message.startsWith('postlog ') && started && l.at > started.at + 3000).pop();
  const g = (k) => {
    const m = post && new RegExp(`${k}=([0-9.]+)`).exec(post.message);
    return m ? Number(m[1]) : NaN;
  };
  const chain = post ? (/^postlog (.*?) passes=/.exec(post.message) || [])[1] : '';
  return { world, quality, render, build, fps: Math.round(mean * 10) / 10, cpuMs: cpu, gpuSceneMs: g('gpuSceneMs'), gpuPostMs: g('gpuPostMs'), passes: g('passes'), chain, samples: fps.length };
}

app.whenReady().then(async () => {
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Offscreen, so the window may be taller than this PC's screen (Windows clamps shown windows).
  // Offscreen windows ignore the device scale factor, so the window is the panel's size in device
  // pixels and a page zoom of `dpr` makes it the phone's CSS viewport at the phone's pixel ratio.
  const devW = Math.round(cssW * dpr), devH = Math.round(cssH * dpr);
  const win = new BrowserWindow({ width: devW, height: devH, useContentSize: true, show: false, enableLargerThanScreen: true, paintWhenInitiallyHidden: true, backgroundColor: '#000', webPreferences: { offscreen: true, backgroundThrottling: false, zoomFactor: dpr } });
  win.webContents.setFrameRate(240);
  win.setContentSize(devW, devH);
  win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(dpr));
  const gpu = await app.getGPUFeatureStatus();
  console.log(`bench: ${cssW}x${cssH} CSS px at ${dpr} = ${Math.round(cssW * dpr)}x${Math.round(cssH * dpr)} device px, ${SOFTWARE ? 'SwiftShader' : 'GPU'} (webgl2: ${gpu.webgl2}), ${seconds} s per run`);
  const results = [];
  for (const render of renders) for (const quality of qualities) {
    for (const world of worlds) {
      const r = await measure(win, origin, world, quality, render);
      results.push(r);
      const gpuMs = r.gpuSceneMs + r.gpuPostMs;
      console.log(`bench: ${render === '{}' ? 'panel ' : `${render} `}${quality.padEnd(9)} ${world.padEnd(9)} gpu ${Number.isFinite(gpuMs) ? gpuMs.toFixed(2).padStart(6) : '   n/a'} ms (scene ${r.gpuSceneMs} + post ${r.gpuPostMs})  ${String(r.fps).padStart(5)} fps  cpu ${r.cpuMs ?? '?'} ms  built ${r.build.toFixed(1)} s  [${r.chain}]`);
    }
  }
  const out = path.join(MOBILE, 'dist', 'bench.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ size: `${cssW}x${cssH}`, dpr, software: SOFTWARE, settings: extra, results }, null, 1));
  console.log(`bench: wrote ${path.relative(MOBILE, out)}`);
  server.close();
  app.quit();
});
