'use strict';

// The text behind "Copy diagnostics": everything support needs to see what a PC is doing, and
// nothing that says who its owner is. No Electron in here, so scripts/tests can load it; main.js
// gathers the facts.

const os = require('os');

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Takes the Windows account name out of paths (C:\Users\<name>\… in either slash style, also
// percent-encoded in URLs), in the log lines and anywhere else it may show up.
function scrub(text, { home = os.homedir(), user = os.userInfo().username } = {}) {
  let out = String(text);
  for (const h of new Set([home, home.replace(/\\/g, '/'), encodeURI(home.replace(/\\/g, '/'))])) {
    if (h && h.length > 3) out = out.replace(new RegExp(escapeRegExp(h), 'gi'), '%USERPROFILE%');
  }
  if (user && user.length > 1) out = out.replace(new RegExp(`([\\\\/]Users[\\\\/])${escapeRegExp(user)}(?=[\\\\/]|$)`, 'gi'), '$1%USERNAME%');
  return out;
}

// Settings as support needs them: the choices, not the contents. A web wallpaper's own properties
// can hold anything its author asked for (text, file names), so only their names are listed.
function describeSettings(settings) {
  const out = {};
  for (const [key, value] of Object.entries(settings || {})) {
    if (key === 'wallpaperOptions' && value && typeof value === 'object') {
      out[key] = Object.fromEntries(Object.entries(value).map(([id, o]) => [id, { ...o, props: o && o.props ? Object.keys(o.props) : undefined }]));
    } else {
      out[key] = value;
    }
  }
  return out;
}

const size = (r) => (r ? `${r.width}x${r.height} at ${r.x},${r.y}` : '?');

// facts: { app, system, displays, gpu, wallpaper, audio, scenes, processes, settings, log }, as
// collectFacts() in main.js gathers them. options: whose name to take out (tests).
function buildReport(facts, options) {
  const f = facts;
  const lines = [];
  const section = (title) => lines.push('', `== ${title}`);
  const row = (label, value) => lines.push(`${label}: ${value === undefined || value === null || value === '' || value === false ? '-' : value}`);

  lines.push('Machina diagnostics');
  row('Machina', `${f.app.version}${f.app.packaged ? '' : ' (development run)'}`);
  row('Electron', `${f.app.electron} (Chromium ${f.app.chrome}, Node ${f.app.node})`);
  row('Windows', `${f.system.version} build ${f.system.release} ${f.system.arch}`);
  row('Memory', `${f.system.memoryGb} GB, ${f.system.cpu}`);
  row('Running for', `${Math.round(f.app.uptime / 60)} min`);
  row('Started by', f.app.autostart ? 'Windows sign-in' : 'the user');
  row('Start with Windows', f.app.startup ? 'on' : 'off');

  section('Displays');
  for (const d of f.displays || []) {
    lines.push(`${d.primary ? '* ' : '  '}${size(d.bounds)}, scale ${d.scale}, ${d.hz} Hz${d.rotation ? `, rotated ${d.rotation}` : ''}${d.internal ? ', built-in' : ''}; work area ${size(d.workArea)}`);
  }

  section('Graphics');
  for (const g of f.gpu.devices || []) lines.push(`${g.active ? '* ' : '  '}${g.name}`);
  row('Renderer', f.gpu.renderer);
  row('Features', Object.entries(f.gpu.features || {}).map(([k, v]) => `${k}=${v}`).join(', '));

  section('Wallpaper');
  row('Showing', `${f.wallpaper.scene} (${f.wallpaper.type}), colors ${f.wallpaper.palette}`);
  row('Window', f.wallpaper.window);
  row('State', f.wallpaper.state);
  row('Failed this session', (f.wallpaper.failed || []).join('; '));
  row('Page restarts', f.wallpaper.crashes);
  row('Last status', f.wallpaper.status);

  section('Audio');
  row('Source', f.audio.source);
  row('Helper', f.audio.helper);
  row('Format', f.audio.format);
  row('Last problem', f.audio.lastError);

  section('Wallpapers');
  row('Built in', (f.scenes.builtin || []).join(', '));
  row('Added', (f.scenes.added || []).join(', '));

  section('Processes');
  for (const p of f.processes || []) lines.push(`  ${p.type.padEnd(10)} ${String(p.cpu).padStart(5)}% CPU ${String(p.memoryMb).padStart(5)} MB`);

  section('Settings');
  lines.push(JSON.stringify(describeSettings(f.settings), null, 2));

  section(`Log (last ${(f.log || []).length} lines)`);
  lines.push(...(f.log || []));

  return scrub(lines.join('\n'), options);
}

module.exports = { buildReport, scrub, describeSettings };
