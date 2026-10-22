'use strict';

const { app, BrowserWindow, Tray, Menu, screen, session, desktopCapturer, ipcMain, nativeImage, powerMonitor, dialog, shell: electronShell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { registerSchemes, handleProtocols } = require('./protocol');
const { Library, ImportError, VIDEO, IMAGE, ARCHIVE } = require('./library');

// Everything the windows load comes through machina:// (see protocol.js); must be set up before ready.
registerSchemes();

const args = process.argv.slice(1);
const flag = (name) => args.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const flagValue = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const SNAPSHOT = flagValue('snapshot');
const SNAPSHOT_AT = Number(flagValue('at')) || 3.4;
const SCENE_FLAG = flagValue('scene');
const PALETTE_FLAG = flagValue('palette');
// Snapshot canvas size (--size=2560x1080) to check how scenes fill other screen shapes.
const SNAPSHOT_SIZE = (flagValue('size') || '1920x1080').split('x').map((v) => Math.max(64, Math.round(Number(v)) || 0));
const WINDOWED = flag('window') || !!SNAPSHOT || process.platform !== 'win32';
const DEMO = flag('demo') || !!SNAPSHOT;
// Windows starts Machina at sign-in with --autostart (see loginItemOptions): the wallpaper only, no windows.
const AUTOSTART = flag('autostart');

// Wallpapers people add live in the real profile; snapshot runs read them from there too.
// MACHINA_LIBRARY points somewhere else (tests).
const LIBRARY_DIR = process.env.MACHINA_LIBRARY || path.join(app.getPath('userData'), 'wallpapers');

// Snapshot runs are throwaway and may run several at once next to the live wallpaper: give each its
// own profile (no cache lock fights, default settings).
const SNAPSHOT_PROFILE = SNAPSHOT ? path.join(os.tmpdir(), 'machina-snapshots', String(process.pid)) : null;
if (SNAPSHOT_PROFILE) {
  app.setPath('userData', SNAPSHOT_PROFILE);
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache'); // scripts/snapshot.js deletes the profile
}

// A wallpaper is never focused and sits under the icon layer; keep Chromium from throttling it.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Installed builds share the installer's identity (shortcuts, taskbar, the "Start with Windows" entry).
if (app.isPackaged && process.platform === 'win32') app.setAppUserModelId('com.machina.wallpaper');

// One wallpaper at a time. A second launch forwards its argv (--quit / --reload) to the first one.
const GOT_LOCK = !!SNAPSHOT || app.requestSingleInstanceLock();
if (!GOT_LOCK || flag('quit')) app.exit(0);

const desktop = process.platform === 'win32' ? require('./desktop') : null;
const { Loopback, helperPath } = require('./loopback');
const ROOT = path.join(__dirname, '..', '..');
// The .ico carries every size from 16 px up (tray sizes show the gear alone), so Windows picks a sharp
// one for each display scale instead of shrinking the 256 px PNG.
const APP_ICON = path.join(ROOT, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const appUrl = (rel) => `machina://app/${rel}`;

// ---------------------------------------------------------------- settings

const DEFAULTS = {
  scene: 'machina',
  palettes: {}, // per scene: { [sceneId]: paletteId }
  quality: 'high',
  fps: 60,
  sensitivity: 1,
  followMouse: true,
  pauseWhenCovered: true,
  hud: true,
  paused: false,
  allowSleep: true, // the character falls asleep (standby) after a stretch of silence
  sleepAfter: 20, // seconds of silence before standby
  wallpaperOptions: {}, // per added wallpaper: { effects, fit, props }
};

// Options of added wallpapers. `effects`: how much of Machina's light show plays over a video, picture or
// portrait. `fit`: fill the screen (crop) or show the whole picture. `props`: a web wallpaper's settings.
const WALLPAPER_OPTION_DEFAULTS = { effects: 'subtle', fit: 'cover' };
const optionsFor = (id) => ({ ...WALLPAPER_OPTION_DEFAULTS, ...((settings.wallpaperOptions || {})[id] || {}) });

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { ...DEFAULTS };

let firstRun = false;
function loadSettings() {
  firstRun = !fs.existsSync(settingsFile());
  try {
    settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    settings = { ...DEFAULTS };
  }
  // v1 stored the Machina color theme as "theme".
  if (settings.theme && !settings.palettes.machina) settings.palettes = { ...settings.palettes, machina: settings.theme };
  delete settings.theme;
}

// ---------------------------------------------------------------- scenes

const SCENES_DIR = path.join(ROOT, 'src', 'renderer', 'scenes');
let scenes = new Map();
let builtinIds = new Set();
const library = new Library({ dir: LIBRARY_DIR, reserved: () => builtinIds, log: (msg) => console.log(msg) });

// Every folder in src/renderer/scenes with a valid scene.json is a selectable scene, followed by the
// wallpapers people added (src/main/library.js).
function scanScenes() {
  const found = new Map();
  builtinIds = new Set();
  for (const dir of fs.readdirSync(SCENES_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    builtinIds.add(dir.name);
    const file = path.join(SCENES_DIR, dir.name, 'scene.json');
    try {
      const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!meta.id || meta.id !== dir.name || !Array.isArray(meta.palettes) || !meta.palettes.length) throw new Error('needs id (= folder name) and palettes');
      if (!fs.existsSync(path.join(SCENES_DIR, dir.name, 'index.js'))) throw new Error('missing index.js');
      if (meta.hidden && !SCENE_FLAG) continue;
      found.set(meta.id, { ...meta, type: 'scene' });
    } catch (err) {
      if (fs.existsSync(file) || process.env.MACHINA_DEBUG) console.error(`[machina] skipping scene "${dir.name}": ${err.message}`);
    }
  }
  const ordered = [...found.values()].sort((a, b) => (a.id === 'machina' ? -1 : b.id === 'machina' ? 1 : a.name.localeCompare(b.name)));
  const added = library.scan().filter((m) => !found.has(m.id)).sort((a, b) => a.name.localeCompare(b.name));
  scenes = new Map([...ordered, ...added].map((m) => [m.id, m]));
  watchLiveFolders();
}

const usable = (m) => m && m.type !== 'broken';
const currentScene = () => [SCENE_FLAG, settings.scene, 'machina'].map((id) => scenes.get(id)).find(usable);

function currentPalette(meta = currentScene()) {
  const id = (meta.id === currentScene().id && PALETTE_FLAG) || settings.palettes[meta.id] || meta.defaultPalette;
  return meta.palettes.find((p) => p.id === id) || meta.palettes[0];
}

// What the wallpaper page gets (an added scene's code runs there): no folder paths.
const pageMeta = (m) => m && { ...m, dir: undefined };

function rendererSettings(meta = currentScene()) {
  return {
    ...settings,
    covered: covered || locked,
    nativeAudio: !!(loopback && loopback.proc),
    sceneMeta: pageMeta(meta),
    palette: currentPalette(meta),
    fallbackMeta: pageMeta(scenes.get('machina')),
    wallpaperOptions: optionsFor(meta.id),
  };
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('[machina] could not save settings:', err.message);
  }
}

function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  broadcast('settings', rendererSettings());
  rebuildTray();
  notifySettingsWindow();
}

function setPalette(sceneId, paletteId) {
  setSetting('palettes', { ...settings.palettes, [sceneId]: paletteId });
}

// ---------------------------------------------------------------- windows

let win = null;
let shell = null;
let tray = null;
let quitting = false;
let covered = false; // a maximized/fullscreen app hides the desktop
let locked = false; // session locked or PC asleep
const hidden = () => covered || locked || settings.paused;
let watchdog = null;

const broadcast = (channel, payload) => {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isLoading()) return;
  try {
    win.webContents.send(channel, payload);
  } catch {
    // renderer is reloading or tearing down
  }
};

const targetDisplay = () => screen.getPrimaryDisplay();
const physicalBounds = (display) => screen.dipToScreenRect(null, display.bounds);

function createWindow() {
  const display = targetDisplay();
  const windowed = WINDOWED;
  win = new BrowserWindow({
    x: windowed ? undefined : display.bounds.x,
    y: windowed ? undefined : display.bounds.y,
    width: SNAPSHOT ? SNAPSHOT_SIZE[0] : windowed ? 1600 : display.bounds.width,
    height: SNAPSHOT ? SNAPSHOT_SIZE[1] : windowed ? 900 : display.bounds.height,
    useContentSize: true,
    show: false,
    frame: windowed && !SNAPSHOT,
    thickFrame: windowed, // a frameless window keeps an invisible 8px resize border otherwise
    resizable: windowed,
    skipTaskbar: !windowed,
    focusable: windowed,
    backgroundColor: '#000000',
    title: 'Machina',
    icon: APP_ICON,
    autoHideMenuBar: true,
    paintWhenInitiallyHidden: true,
    enableLargerThanScreen: !!SNAPSHOT,
    webPreferences: {
      offscreen: !!SNAPSHOT, // snapshots render without ever showing a window
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        `--machina-demo=${DEMO ? 1 : 0}`,
        `--machina-snapshot=${SNAPSHOT ? 1 : 0}`,
        `--machina-at=${SNAPSHOT_AT}`,
        `--machina-wallpaper=${windowed ? 0 : 1}`,
      ],
    },
  });
  win.setMenu(null);
  if (SNAPSHOT) {
    win.webContents.setFrameRate(60);
    // Windows clamps new windows to the screen; an offscreen snapshot may be any size (--size).
    win.setContentSize(SNAPSHOT_SIZE[0], SNAPSHOT_SIZE[1]);
  }
  win.loadURL(appUrl(`src/renderer/index.html#${flagValue('view') || ''}`));

  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 'warning' || process.env.MACHINA_DEBUG) {
      console.log(`[renderer:${event.level}] ${event.message}`);
    }
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[machina] renderer gone:', details.reason);
    if (!quitting) setTimeout(() => win && !win.isDestroyed() && win.reload(), 1500);
  });

  win.once('ready-to-show', () => {
    if (windowed) {
      if (!SNAPSHOT) win.show();
      return;
    }
    embed();
  });

  win.on('closed', () => {
    win = null;
    shell = null;
    // Explorer restarting destroys its children (us). Come back once it is up again.
    if (!quitting && !WINDOWED) setTimeout(createWindow, 2500);
  });
}

function embed() {
  if (!win || win.isDestroyed()) return;
  shell = desktop.attach(win);
  if (!shell) {
    console.error('[machina] could not find the desktop layer, retrying');
    setTimeout(embed, 2000);
    return;
  }
  // Electron still believes the (never shown) window is hidden, which stops requestAnimationFrame.
  // Now that it lives inside the desktop, showing it cannot pop anything onto the screen.
  win.showInactive();
  place();
  console.log('[machina] attached:', shell.mode, JSON.stringify(desktop.describe(win)));
}

function place() {
  if (!win || win.isDestroyed()) return;
  const display = targetDisplay();
  if (WINDOWED) return;
  if (!shell) return;
  desktop.place(win, shell, physicalBounds(display));
  desktop.restack(win, shell);
}

function startWatchers() {
  // Cursor → head tracking. The wallpaper never receives mouse input, so poll.
  let last = '';
  setInterval(() => {
    if (!win || win.isDestroyed() || !settings.followMouse || hidden()) return;
    const p = screen.getCursorScreenPoint();
    const b = WINDOWED ? win.getContentBounds() : targetDisplay().bounds;
    const nx = ((p.x - b.x) / b.width) * 2 - 1;
    const ny = ((p.y - b.y) / b.height) * 2 - 1;
    const key = `${nx.toFixed(3)},${ny.toFixed(3)}`;
    if (key !== last) {
      last = key;
      broadcast('cursor', { x: nx, y: ny });
    }
  }, 33);

  // Stop rendering while a maximized / fullscreen app hides the desktop; re-attach if Explorer reset.
  watchdog = setInterval(() => {
    if (!win || win.isDestroyed() || WINDOWED) return;
    const now = settings.pauseWhenCovered && !process.env.MACHINA_NOPAUSE && desktop.isMonitorCovered(physicalBounds(targetDisplay()));
    if (now !== covered) {
      covered = now;
      console.log(`[machina] desktop ${covered ? 'covered by a maximized/fullscreen app, pausing' : 'visible, resuming'}`);
      broadcast('covered', covered || locked);
    }
    if (shell && !desktop.isAttached(win, shell)) embed();
  }, 1000);

  screen.on('display-metrics-changed', place);
  screen.on('display-added', place);
  screen.on('display-removed', place);
  const setLocked = (value) => {
    locked = value;
    broadcast('covered', covered || locked);
  };
  powerMonitor.on('lock-screen', () => setLocked(true));
  powerMonitor.on('suspend', () => setLocked(true));
  powerMonitor.on('unlock-screen', () => setLocked(false));
  powerMonitor.on('resume', () => setLocked(false));
}

// ---------------------------------------------------------------- system audio

let loopback = null;

function startNativeLoopback() {
  if (process.platform !== 'win32' || DEMO) return false;
  loopback = new Loopback(helperPath(ROOT, app.isPackaged), (rate, samples) => {
    if (hidden()) return;
    broadcast('pcm', { rate, samples });
  });
  return loopback.start();
}

const fromApp = (url) => String(url || '').startsWith('machina://app');

function enableLoopbackCapture() {
  // getDisplayMedia() in the renderer resolves to the primary screen plus WASAPI loopback audio,
  // i.e. everything the speakers play. No picker, no prompt. Only Machina's own pages get it, never a
  // web wallpaper's frame.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!fromApp(request.securityOrigin) || !wallpaperFrame(request.frame) || (loopback && loopback.proc)) return callback({});
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      callback({ video: sources[0], audio: 'loopback' });
    } catch (err) {
      console.error('[machina] display media failed:', err.message);
      callback({});
    }
  });
  // getDisplayMedia asks for "media" with no device types; the camera and microphone ask for
  // "video"/"audio" and are always refused (Machina never uses them).
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) =>
    cb((permission === 'media' || permission === 'display-capture') && !(details.mediaTypes || []).length
      && fromApp(details.requestingUrl) && !!win && wc === win.webContents && details.isMainFrame !== false));
}

// The wallpaper page itself, not a frame inside it or a thumbnail render.
function wallpaperFrame(frame) {
  const main = win && !win.isDestroyed() && win.webContents.mainFrame;
  return !!(frame && main && frame.processId === main.processId && frame.routingId === main.routingId);
}

// Wallpapers people add run offline: no request leaves the machine, no window opens, no page navigates
// away, and only machina-web:// frames (sandboxed web wallpapers) may load inside a page.
function lockDown() {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] }, (_d, cb) => cb({ cancel: true }));
  // Everything else that could open a socket (WebRTC relays over TCP, host lookups) goes to a proxy
  // that isn't there. machina:// pages are served in-process and don't use it.
  session.defaultSession.setProxy({ proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' }).catch((err) => console.error('[machina] proxy:', err.message));
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.on('will-frame-navigate', (e) => {
      const ok = e.isMainFrame ? fromApp(e.url) || e.url.startsWith('devtools://') : /^(machina-web:|about:(blank|srcdoc))/.test(e.url);
      if (!ok) e.preventDefault();
    });
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  });
}

// ---------------------------------------------------------------- tray

const QUALITIES = [
  ['ultra', 'Ultra'],
  ['high', 'High'],
  ['balanced', 'Balanced'],
  ['battery', 'Battery saver'],
];

function rebuildTray() {
  if (!tray) return;
  const radio = (list, key) => list.map(([value, label]) => ({
    label, type: 'radio', checked: settings[key] === value, click: () => setSetting(key, value),
  }));
  const startup = startupOn();
  const meta = currentScene();
  const palette = currentPalette(meta);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `MACHINA · ${meta.name}`, enabled: false },
    { label: 'Open settings…', click: () => openSettings() },
    { type: 'separator' },
    { label: settings.paused ? 'Resume' : 'Pause', click: () => setSetting('paused', !settings.paused) },
    {
      label: 'Scene',
      submenu: [...scenes.values()].filter(usable).map((m) => ({
        label: m.name, type: 'radio', checked: m.id === meta.id, click: () => setSetting('scene', m.id),
      })).concat([
        { type: 'separator' },
        { label: 'Add wallpaper…', click: () => pickAndImport('files') },
        { label: 'Rescan scenes', click: () => { scanScenes(); rebuildTray(); notifySettingsWindow(); } },
      ]),
    },
    {
      label: 'Colors',
      submenu: meta.palettes.map((p) => ({
        label: p.name || p.id, type: 'radio', checked: p.id === palette.id, click: () => setPalette(meta.id, p.id),
      })),
    },
    { label: 'Quality', submenu: radio(QUALITIES, 'quality') },
    { label: 'Frame rate', submenu: radio([[30, '30 fps'], [60, '60 fps'], [120, '120 fps']], 'fps') },
    { label: 'Audio sensitivity', submenu: radio([[0.6, 'Low'], [1, 'Normal'], [1.6, 'High'], [2.4, 'Maximum']], 'sensitivity') },
    { type: 'separator' },
    { label: 'Follow mouse cursor', type: 'checkbox', checked: settings.followMouse, click: (i) => setSetting('followMouse', i.checked) },
    { label: 'Fall asleep when quiet', type: 'checkbox', checked: settings.allowSleep !== false, click: (i) => setSetting('allowSleep', i.checked) },
    { label: 'HUD overlay', type: 'checkbox', checked: settings.hud, click: (i) => setSetting('hud', i.checked) },
    { label: 'Pause behind fullscreen apps', type: 'checkbox', checked: settings.pauseWhenCovered, click: (i) => setSetting('pauseWhenCovered', i.checked) },
    {
      label: 'Start with Windows', type: 'checkbox', checked: startup,
      click: (i) => setStartup(i.checked),
    },
    { type: 'separator' },
    { label: 'Reload', click: () => win && !win.isDestroyed() && win.reload() },
    { label: 'Quit Machina', click: () => app.quit() },
  ]));
}

// The sign-in entry passes --autostart, so Windows starting Machina never opens the settings window.
// Unpackaged runs go through electron.exe and need the app folder as an argument; both paths can
// contain spaces, so they are quoted.
function loginItemOptions() {
  return app.isPackaged ? { args: ['--autostart'] } : { path: `"${process.execPath}"`, args: [`"${ROOT}"`, '--autostart'] };
}

// On when Windows will start Machina at sign-in: the entry exists and Startup apps has it switched on.
function startupOn() {
  const login = app.getLoginItemSettings(loginItemOptions());
  return login.openAtLogin && login.executableWillLaunchAtLogin;
}

// Entries written before --autostart existed start plain Machina.exe. Rewrite them in place and keep
// whether Windows has the entry switched on (Settings → Apps → Startup, Task Manager).
function upgradeLoginItem() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const old = app.getLoginItemSettings();
  if (!old.openAtLogin) return;
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: true, enabled: old.executableWillLaunchAtLogin });
}

function createTray() {
  const icon = nativeImage.createFromPath(APP_ICON);
  tray = new Tray(process.platform === 'win32' ? icon : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Machina — live wallpaper (click for settings)');
  tray.on('click', () => openSettings());
  rebuildTray();
}

// ---------------------------------------------------------------- settings window

// A regular window with every option of the tray menu (and a few more), for people who prefer a
// GUI. It talks to this process over the settings:* channels and follows changes made elsewhere.
let settingsWin = null;

// `snapshot` must be exactly true: tray and menu handlers pass event objects as their first argument.
function openSettings(snapshot = false) {
  snapshot = snapshot === true;
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    settingsWin.focus();
    return;
  }
  settingsWin = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 780,
    minHeight: 560,
    show: false,
    title: 'Machina Settings',
    backgroundColor: '#07080f',
    icon: APP_ICON,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07080f', symbolColor: '#c9d1f5', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      offscreen: snapshot, // --snapshot=… --settings captures this window instead of the wallpaper
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWin.setMenu(null);
  settingsWin.webContents.on('console-message', (event) => {
    if (event.level === 'error' || process.env.MACHINA_DEBUG) console.log(`[settings:${event.level}] ${event.message}`);
  });
  settingsWin.loadURL(appUrl(`src/settings/index.html#${snapshot ? flagValue('view') || '' : ''}`));
  if (snapshot) {
    settingsWin.webContents.once('did-finish-load', () => setTimeout(async () => {
      const image = await settingsWin.webContents.capturePage();
      fs.writeFileSync(path.resolve(SNAPSHOT), /\.jpe?g$/i.test(SNAPSHOT) ? image.toJPEG(88) : image.toPNG());
      console.log(`[machina] settings snapshot saved: ${path.resolve(SNAPSHOT)} ${JSON.stringify(image.getSize())}`);
      quitting = true;
      app.quit();
    }, 1500));
    return;
  }
  settingsWin.once('ready-to-show', () => settingsWin && settingsWin.show());
  settingsWin.webContents.on('did-finish-load', () => {
    for (const t of pendingToasts.splice(0)) settingsWin.webContents.send('settings:toast', t);
  });
  settingsWin.on('closed', () => { settingsWin = null; });
}

function settingsState() {
  const meta = currentScene();
  return {
    settings,
    scene: meta.id,
    palette: currentPalette(meta).id,
    scenes: [...scenes.values()].map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description || '',
      type: m.type,
      added: !!m.library,
      live: !!m.live,
      author: m.author || '',
      broken: m.broken || '',
      palettes: m.palettes.map((p) => ({ id: p.id, name: p.name || p.id, primary: p.primary, secondary: p.secondary, accent: p.accent })),
      // Previews of added wallpapers can change; the stamp makes the window fetch the new one.
      thumb: (m.library ? m.thumb : fs.existsSync(path.join(SCENES_DIR, m.id, 'thumb.jpg')))
        ? appUrl(`src/renderer/scenes/${encodeURIComponent(m.id)}/thumb.jpg${m.library ? `?v=${thumbStamp(m)}` : ''}`) : '',
      options: m.library ? optionsFor(m.id) : null,
      properties: m.type === 'web' ? m.properties || null : null,
      hasBackground: m.type === 'portrait' ? !!(m.layers && m.layers.background) : undefined,
    })),
    importing,
    startup: startupOn(),
    audio: loopback && loopback.proc ? 'system audio' : 'browser capture',
    version: app.getVersion(),
  };
}

function thumbStamp(meta) {
  try {
    return Math.round(fs.statSync(path.join(meta.dir, 'thumb.jpg')).mtimeMs);
  } catch {
    return 0;
  }
}

function notifySettingsWindow() {
  if (!settingsWin || settingsWin.isDestroyed() || settingsWin.webContents.isLoading()) return;
  settingsWin.webContents.send('settings:state', settingsState());
}

function setStartup(on) {
  app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: !!on });
  rebuildTray();
  notifySettingsWindow();
}

// Only known settings with sane values get through from the settings window.
const SETTING_RULES = {
  quality: (v) => QUALITIES.some(([q]) => q === v),
  fps: (v) => [30, 60, 120].includes(v),
  sensitivity: (v) => [0.6, 1, 1.6, 2.4].includes(v),
  sleepAfter: (v) => [10, 20, 60, 300].includes(v),
  followMouse: (v) => typeof v === 'boolean',
  hud: (v) => typeof v === 'boolean',
  pauseWhenCovered: (v) => typeof v === 'boolean',
  paused: (v) => typeof v === 'boolean',
  allowSleep: (v) => typeof v === 'boolean',
};

ipcMain.handle('settings:state', () => settingsState());
ipcMain.handle('settings:set', (_e, key, value) => {
  if (key === 'scene') {
    if (usable(scenes.get(value))) setSetting('scene', value);
  } else if (key === 'palette') {
    const meta = currentScene();
    if (meta.palettes.some((p) => p.id === value)) setPalette(meta.id, value);
  } else if (key === 'startup') {
    setStartup(value);
  } else if (Object.hasOwn(SETTING_RULES, key) && SETTING_RULES[key](value)) {
    setSetting(key, value);
  }
  return settingsState();
});
ipcMain.handle('settings:action', (_e, name) => {
  if (name === 'reload' && win && !win.isDestroyed()) win.reload();
  else if (name === 'rescan') { scanScenes(); rebuildTray(); }
  else if (name === 'folder') electronShell.openPath(path.dirname(settingsFile()));
  else if (name === 'library') { fs.mkdirSync(LIBRARY_DIR, { recursive: true }); electronShell.openPath(LIBRARY_DIR); }
  else if (name === 'guide') electronShell.openPath(path.join(app.isPackaged ? process.resourcesPath : ROOT, 'docs', 'WALLPAPERS.md'));
  else if (name === 'quit') app.quit();
  return settingsState();
});

// Added wallpapers: pick files or a folder, drop them on the window, build a portrait, link a folder
// live, remove one, and change its options.
ipcMain.handle('settings:import', async (_e, mode) => {
  if (mode === 'live') await pickLiveFolder();
  else await pickAndImport(mode === 'folder' ? 'folder' : 'files');
  return settingsState();
});
ipcMain.handle('settings:import-paths', async (_e, paths) => {
  if (Array.isArray(paths)) await importPaths(paths.filter((p) => typeof p === 'string'));
  return settingsState();
});
ipcMain.handle('settings:pick-picture', async (_e, video) => {
  const r = await dialog.showOpenDialog(settingsWin, {
    title: 'Choose a picture',
    properties: ['openFile'],
    filters: [{ name: video ? 'Pictures and videos' : 'Pictures', extensions: [...IMAGE, ...(video ? VIDEO : [])].map((e) => e.slice(1)) }],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('settings:portrait', async (_e, name, files) => {
  await runImport(() => library.createPortrait(String(name || ''), files || {}));
  return settingsState();
});
ipcMain.handle('settings:remove', async (_e, id) => {
  const m = scenes.get(id);
  if (!m || !m.library) return settingsState();
  const ok = await dialog.showMessageBox(settingsWin, {
    type: 'question', buttons: [m.live ? 'Unlink' : 'Remove', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
    message: m.live ? `Unlink "${m.name}"?` : `Remove "${m.name}"?`,
    detail: m.live ? 'Its folder stays where it is.' : 'Its files go to the Recycle Bin.',
  });
  if (ok.response !== 0) return settingsState();
  try {
    await library.remove(id, (dir) => electronShell.trashItem(dir));
  } catch (err) {
    toast(`Couldn't remove "${m.name}": ${err.message}`, 'error');
  }
  if (settings.wallpaperOptions && settings.wallpaperOptions[id]) {
    const { [id]: _gone, ...rest } = settings.wallpaperOptions;
    settings.wallpaperOptions = rest;
  }
  scanScenes();
  if (settings.scene === id) setSetting('scene', 'machina');
  else { saveSettings(); rebuildTray(); notifySettingsWindow(); }
  return settingsState();
});
ipcMain.handle('settings:reveal', (_e, id) => {
  const m = scenes.get(id);
  if (m && m.library) electronShell.openPath(m.dir);
  return settingsState();
});
const OPTION_RULES = {
  effects: (v) => ['off', 'subtle', 'full'].includes(v),
  fit: (v) => ['cover', 'contain'].includes(v),
  props: (v) => v && typeof v === 'object' && !Array.isArray(v) && JSON.stringify(v).length < 20000,
};
ipcMain.handle('settings:option', (_e, id, key, value) => {
  const m = scenes.get(id);
  if (m && m.library && Object.hasOwn(OPTION_RULES, key) && OPTION_RULES[key](value)) {
    const all = settings.wallpaperOptions || {};
    setSetting('wallpaperOptions', { ...all, [id]: { ...(all[id] || {}), [key]: value } });
  }
  return settingsState();
});

// ---------------------------------------------------------------- added wallpapers

let importing = 0; // imports in progress (the settings window shows it)
let pendingToasts = [];

const IMPORT_FILTERS = [
  { name: 'Wallpapers', extensions: [...ARCHIVE, ...VIDEO, ...IMAGE].map((e) => e.slice(1)) },
  { name: 'Machina packages', extensions: [...ARCHIVE].map((e) => e.slice(1)) },
  { name: 'Videos', extensions: [...VIDEO].map((e) => e.slice(1)) },
  { name: 'Pictures', extensions: [...IMAGE].map((e) => e.slice(1)) },
];

const dialogParent = () => (settingsWin && !settingsWin.isDestroyed() ? settingsWin : null);
// Dialogs sit on the settings window when it is open (the tray can ask without it).
const ask = (fn, options) => (dialogParent() ? fn(dialogParent(), options) : fn(options));

// A message in the settings window: "Added …" or why something couldn't be added.
// quiet: never a dialog (the message waits for the settings window).
function toast(message, kind = 'ok', { quiet = false } = {}) {
  if (SNAPSHOT) return console.log(`[machina] ${kind}: ${message}`);
  if (settingsWin && !settingsWin.isDestroyed() && !settingsWin.webContents.isLoading()) settingsWin.webContents.send('settings:toast', { message, kind });
  else if (!settingsWin && kind === 'error' && !quiet) dialog.showMessageBox({ type: 'error', title: 'Machina', message: "Couldn't add the wallpaper", detail: message });
  else pendingToasts.push({ message, kind });
}

async function pickAndImport(mode) {
  const r = await ask(dialog.showOpenDialog, mode === 'folder'
    ? { title: 'Add a wallpaper folder', properties: ['openDirectory'] }
    : { title: 'Add wallpapers', properties: ['openFile', 'multiSelections'], filters: IMPORT_FILTERS });
  if (!r.canceled) await importPaths(r.filePaths);
}

async function pickLiveFolder() {
  const r = await ask(dialog.showOpenDialog, { title: 'Choose the wallpaper folder you are working on', properties: ['openDirectory'] });
  if (!r.canceled) await runImport(async () => library.link(r.filePaths[0]));
}

async function importPaths(paths) {
  for (const p of paths) await runImport(() => library.add(p, { confirm: confirmCode }));
}

// Code runs inside Machina, so a scene package asks before it is added.
async function confirmCode(draft) {
  const r = await ask(dialog.showMessageBox, {
    type: 'warning', buttons: ['Add it', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true, title: 'Machina',
    message: `"${draft.name}" contains code`,
    detail: `It was made by ${draft.author || 'an unknown author'} and runs inside Machina to draw the wallpaper. `
      + "Machina keeps it offline and away from your camera and microphone, but only add wallpapers from people you trust.",
  });
  return r.response === 0;
}

// Runs one import and reports it: a message in the settings window, the new wallpaper on the desktop
// right away, then its preview and colors made in the background.
async function runImport(job) {
  importing++;
  notifySettingsWindow();
  let result = null;
  try {
    result = await job();
  } catch (err) {
    if (!(err instanceof ImportError)) console.error('[machina] import failed:', err);
    if (err.message) toast(err instanceof ImportError ? err.message : `Couldn't add it: ${err.message}`, 'error');
  } finally {
    importing--;
  }
  scanScenes();
  if (result) {
    if (!settingsWin) openSettings();
    toast(`Added "${result.name}".`, 'ok');
    setSetting('scene', result.id);
    if (!result.live) makePreview(result).then(() => { scanScenes(); broadcast('settings', rendererSettings()); rebuildTray(); notifySettingsWindow(); });
  } else {
    rebuildTray();
    notifySettingsWindow();
  }
  return result;
}

// thumb.jpg and the "From the wallpaper" colors of a newly added wallpaper.
// Pictures from added wallpapers are only ever decoded in the sandboxed probe page, never in this
// process: it hands back a finished 640×360 JPEG, which is saved as it is.
async function makePreview({ id, preview }) {
  const meta = scenes.get(id);
  if (!usable(meta)) return;
  const thumb = path.join(meta.dir, 'thumb.jpg');
  const save = (dataUrl) => {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (m && !fs.existsSync(thumb)) fs.writeFileSync(thumb, Buffer.from(m[1], 'base64'));
  };
  try {
    const media = ['video', 'image', 'portrait'].includes(meta.type);
    if (!media && preview) save((await probe({ ...meta, type: 'image', media: preview })).thumb);
    if (media) {
      const r = await probe(meta);
      if (r.error) console.error(`[machina] preview of ${id}: ${r.error}`);
      save(r.thumb);
      if (r.colors) {
        library.update(id, {
          palettes: [{ id: 'auto', name: 'From the wallpaper', ...r.colors }, ...meta.palettes.filter((p) => p.id !== 'auto')],
          defaultPalette: 'auto',
          size: r.width && r.height ? [r.width, r.height] : undefined,
        });
      }
    } else if (!fs.existsSync(thumb)) {
      await renderThumb(meta);
    }
  } catch (err) {
    console.error(`[machina] preview of ${id} failed:`, err);
  }
}

// Opens a video, picture or portrait in a hidden page (src/probe) for its first frame and colors.
function probe(meta) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      show: false, width: 640, height: 360,
      webPreferences: { offscreen: true, preload: path.join(__dirname, 'probe-preload.js'), sandbox: true, contextIsolation: true },
    });
    const job = { type: meta.type, media: meta.media, layers: meta.layers, base: appUrl(`src/renderer/scenes/${encodeURIComponent(meta.id)}/`) };
    const done = (result) => {
      clearTimeout(timer);
      ipcMain.removeListener('probe:done', onDone);
      if (!w.isDestroyed()) w.destroy();
      resolve(result || {});
    };
    const onDone = (e, result) => { if (e.sender === w.webContents) done(result); };
    const timer = setTimeout(() => done({ error: 'timed out' }), 20000);
    ipcMain.on('probe:done', onDone);
    w.loadURL(appUrl(`src/probe/probe.html#${encodeURIComponent(JSON.stringify(job))}`));
  });
}

// Renders a scene or web wallpaper off-screen with the demo song, like scripts/snapshot.js, and keeps
// a frame as its thumb.jpg.
const thumbJobs = new Map(); // webContents id → { meta, window, finish }
function renderThumb(meta) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      show: false, width: 1280, height: 720, useContentSize: true,
      webPreferences: {
        offscreen: true, preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false,
        additionalArguments: ['--machina-demo=1', '--machina-snapshot=1', '--machina-at=3.4', '--machina-wallpaper=0'],
      },
    });
    w.webContents.setFrameRate(60);
    const id = w.webContents.id;
    const finish = () => {
      clearTimeout(timer);
      thumbJobs.delete(id);
      if (!w.isDestroyed()) w.destroy();
      resolve();
    };
    const timer = setTimeout(finish, 30000);
    thumbJobs.set(id, { meta, window: w, finish });
    w.loadURL(appUrl('src/renderer/index.html#'));
  });
}

// Live folders reload the wallpaper whenever one of their files changes.
const liveWatchers = new Map(); // id → fs.FSWatcher
function watchLiveFolders() {
  if (SNAPSHOT) return;
  const live = new Map([...scenes.values()].filter((m) => m.live).map((m) => [m.id, m.dir]));
  for (const [id, w] of liveWatchers) if (live.get(id) !== w.dir) { w.close(); liveWatchers.delete(id); }
  for (const [id, dir] of live) {
    if (liveWatchers.has(id)) continue;
    let timer = null;
    try {
      const watcher = fs.watch(dir, { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          scanScenes();
          if (currentScene().id === id && win && !win.isDestroyed()) win.reload();
          rebuildTray();
          notifySettingsWindow();
        }, 300);
      });
      watcher.on('error', (err) => {
        console.error(`[machina] stopped watching ${dir}:`, err.message);
        watcher.close();
        liveWatchers.delete(id);
        scanScenes();
        rebuildTray();
        notifySettingsWindow();
      });
      watcher.dir = dir;
      liveWatchers.set(id, watcher);
    } catch (err) {
      console.error(`[machina] can't watch ${dir}:`, err.message);
    }
  }
}

// Wallpapers Machina was asked to open: `--import=<path>`, or a .machina package double-clicked in
// Explorer (the installer registers the file type).
function importArgs(argv) {
  const out = [];
  for (const a of argv) {
    if (a.startsWith('--import=')) out.push(a.slice('--import='.length));
    else if (!a.startsWith('-') && ARCHIVE.has(path.extname(a).toLowerCase()) && fs.existsSync(a)) out.push(a);
  }
  return out;
}

// ---------------------------------------------------------------- lifecycle

// Thumbnail renders ask for the scene they draw; the wallpaper asks for the current one.
ipcMain.handle('get-settings', (e) => {
  const job = thumbJobs.get(e.sender.id);
  return job ? { ...rendererSettings(job.meta), hud: false, followMouse: false, paused: false, covered: false } : rendererSettings();
});
ipcMain.on('log', (_e, msg) => console.log(`[renderer] ${msg}`));
// An added wallpaper that can't play (a codec the PC lacks, a broken page) falls back to Machina; say why.
const reportedFailures = new Set();
ipcMain.on('scene-failed', (e, id, message) => {
  const m = scenes.get(id);
  if (!win || e.sender !== win.webContents || !m || !m.library || reportedFailures.has(id)) return;
  reportedFailures.add(id);
  toast(`Couldn't play "${m.name}": ${String(message).slice(0, 300)} The desktop shows Machina until you pick another wallpaper.`, 'error', { quiet: true });
});
ipcMain.on('ready-for-snapshot', async (e) => {
  const job = thumbJobs.get(e.sender.id);
  if (job) {
    try {
      const shot = await job.window.webContents.capturePage();
      fs.writeFileSync(path.join(job.meta.dir, 'thumb.jpg'), shot.resize({ width: 640, quality: 'best' }).toJPEG(86));
    } catch (err) {
      console.error(`[machina] thumbnail of ${job.meta.id} failed:`, err.message);
    }
    job.finish();
    return;
  }
  if (!SNAPSHOT || !win) return;
  const file = path.resolve(SNAPSHOT);
  // --crop=x,y,w,h (fractions of the frame) keeps one region at full resolution, e.g. the hair.
  const crop = (flagValue('crop') || '').split(',').map(Number);
  let shot = await win.webContents.capturePage();
  if (crop.length === 4 && crop.every((v) => v >= 0 && v <= 1)) {
    const { width, height } = shot.getSize();
    shot = shot.crop({ x: Math.round(crop[0] * width), y: Math.round(crop[1] * height), width: Math.round(crop[2] * width), height: Math.round(crop[3] * height) });
  }
  const { image, data } = encodeSnapshot(shot, file);
  fs.writeFileSync(file, data);
  console.log(`[machina] snapshot saved: ${file} ${JSON.stringify(image.getSize())} ${Math.round(data.length / 1024)} KB`);
  console.log(describeSnapshot(image));
  quitting = true;
  app.quit();
});

// Agents view their working snapshots, and every image they view is re-uploaded with each later
// model request, so only the deliverables (docs/SCENES.md section 6: files directly in
// shots/<id>/) keep full size. Working shots are scaled down, and saved as JPEG when named .jpg.
const DELIVERABLE = /^(full|mouth-open|mouth-closed|standby|palette-[a-z0-9_-]+)\.png$/;
const WORKING_WIDTH = 960;

function encodeSnapshot(image, file) {
  const deliverable = DELIVERABLE.test(path.basename(file)) && path.basename(path.dirname(path.dirname(file))) === 'shots';
  if (deliverable) return { image, data: image.toPNG() };
  const small = !deliverable && image.getSize().width > WORKING_WIDTH ? image.resize({ width: WORKING_WIDTH, quality: 'best' }) : image;
  return { image: small, data: /\.jpe?g$/i.test(file) ? small.toJPEG(82) : small.toPNG() };
}

// Text summary of a snapshot for agents that work without viewing images: overall brightness,
// clipped (blown-out) and near-black share, average color, and a coarse brightness map whose
// characters run from darkest to brightest.
function describeSnapshot(image) {
  const COLS = 48, ROWS = 18, RAMP = ' .:-=+*#%@';
  const small = image.resize({ width: COLS * 8, quality: 'good' });
  const { width, height } = small.getSize();
  const px = small.toBitmap(); // BGRA
  const cells = new Float64Array(COLS * ROWS), counts = new Uint32Array(COLS * ROWS);
  let sum = 0, clipped = 0, black = 0, r = 0, g = 0, b = 0;
  for (let y = 0; y < height; y++) {
    const rowBase = Math.min(ROWS - 1, Math.floor((y * ROWS) / height)) * COLS;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const l = 0.0722 * px[i] + 0.7152 * px[i + 1] + 0.2126 * px[i + 2];
      b += px[i]; g += px[i + 1]; r += px[i + 2]; sum += l;
      if (l > 245) clipped++;
      if (l < 12) black++;
      const c = rowBase + Math.min(COLS - 1, Math.floor((x * COLS) / width));
      cells[c] += l; counts[c]++;
    }
  }
  const n = width * height, pct = (v) => `${((100 * v) / n).toFixed(1)}%`;
  const lines = [`snapshot-image luma=${Math.round(sum / n)} clipped=${pct(clipped)} black=${pct(black)} avgRGB=${[r, g, b].map((v) => Math.round(v / n)).join(',')}`];
  for (let row = 0; row < ROWS; row++) {
    let s = '';
    for (let col = 0; col < COLS; col++) {
      const k = row * COLS + col;
      s += RAMP[Math.min(9, Math.round(Math.sqrt(cells[k] / counts[k] / 255) * 9))];
    }
    lines.push(`|${s}|`);
  }
  return lines.join('\n');
}

app.on('second-instance', (_event, argv) => {
  if (argv.includes('--quit')) {
    app.quit();
    return;
  }
  if (argv.includes('--reload')) {
    if (win && !win.isDestroyed()) win.reload();
    return;
  }
  // Another copy started by Windows at sign-in (say an installed and a dev build both set to start)
  // stays quiet: the wallpaper is already running.
  if (argv.includes('--autostart')) return;
  // Launching Machina again (or the "Machina Settings" shortcut, --settings) opens the settings window;
  // opening a .machina package adds it.
  openSettings();
  const add = importArgs(argv.slice(1));
  if (add.length) importPaths(add);
});

app.whenReady().then(() => {
  handleProtocols({ root: ROOT, wallpaperDir: (id) => (builtinIds.has(id) ? null : library.dirOf(id)), bridge: path.join(ROOT, 'src', 'renderer', 'kinds', 'web-bridge.js') });
  lockDown();
  loadSettings();
  scanScenes();
  if (SNAPSHOT) settings = { ...settings, ...snapshotOverrides() };
  if (SNAPSHOT && flag('settings')) {
    openSettings(true);
    return;
  }
  enableLoopbackCapture();
  startNativeLoopback();
  createWindow();
  if (!SNAPSHOT) {
    upgradeLoginItem();
    createTray();
    startWatchers();
    // The settings window opens on request (--settings) and on the very first run, never when Windows
    // starts Machina at sign-in. Saving the defaults marks the first run as done, even if no option
    // ever gets changed.
    const welcome = firstRun && !AUTOSTART;
    const add = importArgs(args);
    if (flag('settings') || welcome || add.length) openSettings();
    if (welcome) saveSettings();
    if (add.length) importPaths(add);
  }
});

function snapshotOverrides() {
  const out = {};
  out.hud = !flag('nohud');
  out.followMouse = false;
  // --effects=off|subtle|full and --fit=cover|contain try an added wallpaper's options.
  const opts = {};
  if (OPTION_RULES.effects(flagValue('effects'))) opts.effects = flagValue('effects');
  if (OPTION_RULES.fit(flagValue('fit'))) opts.fit = flagValue('fit');
  if (SCENE_FLAG && Object.keys(opts).length) out.wallpaperOptions = { ...settings.wallpaperOptions, [SCENE_FLAG]: opts };
  return out;
}

app.on('before-quit', () => {
  quitting = true;
  clearInterval(watchdog);
  if (loopback) loopback.stop();
  if (win && !win.isDestroyed()) win.destroy();
  if (desktop && shell && shell.mode === 'legacy') desktop.refreshWallpaper();
});

app.on('window-all-closed', () => {
  if (quitting || WINDOWED) app.quit();
});
