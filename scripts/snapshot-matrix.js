#!/usr/bin/env node
// Regression harness for the render core: renders a matrix of review frames (every scene x a fixed
// set of cases) through scripts/snapshot.js, records each frame's numbers, compares two runs and
// builds contact sheets.
//
//   node scripts/snapshot-matrix.js --label=<name> [--root=<checkout whose code renders>]
//                                   [--scenes=a,b] [--cases=default,beat] [--concurrency=2]
//                                   [--timeout=180] [--nosheet]
//   node scripts/snapshot-matrix.js --compare=<labelA>,<labelB> [--scenes=a,b] [--cases=default,beat] [--strict]
//   node scripts/snapshot-matrix.js --sheet=<label>
//
// A run writes shots/matrix/<label>/<scene>-<case>.png, logs/<scene>-<case>.log, results.json and
// sheets/<scene>.jpg + sheets/_overview.jpg. They always land in THIS checkout, whichever tree
// --root renders (say work/wt-baseline for the "before" numbers). Rendering part of the matrix again
// under the same label replaces those cells and keeps the others. Exits 1 when a frame is missing.
// --compare prints one row per cell and exits 1 when something is flagged: luma drift over 3%, a
// rise in clipped pixels, renderer or shader errors that A did not log, a missing image, draw calls
// or triangles up by more than 15%. Either side takes several runs of the same code joined with "+"
// (--compare=baseline+baseline-2,after): a cell is then judged against the range those runs measured.
// --strict drops the two allowances made because frames are not repeatable from run to run: the
// wider luma room on kick frames and the shadow-pass rule for draw calls and triangles.
'use strict';

const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const REPO = path.join(__dirname, '..');
const MATRIX = path.join(REPO, 'shots', 'matrix');
const args = process.argv.slice(2);
const get = (k) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || null;
const list = (k) => (get(k) ? get(k).split(',').map((s) => s.trim()).filter(Boolean) : null);
const caseList = () => list('cases') && list('cases').map((id) => (id === 'close+open' ? 'close-open' : id));

// Every case renders with --nohud. `size` is the canvas the frame renders at: wide and tall stand
// for 3840x1080 and 1080x1920 screens at two thirds of the pixels, to stay light.
// 3.4 s, the snapshot tool's default, lands 13 ms after a kick of the demo song: the frame catches
// the flash at its peak, a frame later or not yet, and two runs of the same code differ by 10% and more.
// Only `default` and its calm twin `nobeat` stay there; the others sit between two kicks at 3.62,
// where `beat` (a forced kick 70 ms earlier) and `midbeat` (none) make the second pair.
// `onKick` marks the two frames taken on the slope of a flash: --compare gives their luma more room.
const DEFAULT_AT = 3.4;
const DEFAULT_SIZE = '1920x1080';
const CASES = {
  default: { onKick: true },
  midbeat: { at: 3.62 },
  beat: { view: 'beat', at: 3.62, onKick: true },
  nobeat: { view: 'nobeat' },
  sleep: { view: 'sleep', at: 7 },
  'close-open': { view: 'close,open', at: 3.62 },
  wide: { size: '2560x720', at: 3.62 },
  tall: { size: '720x1280', at: 3.62 },
};
// The two flags cancel out into a gaze pinned straight ahead. Left alone, the Performer picks a
// random glance at 3 s and every frame catches the head somewhere on its way there.
const PIN = 'lookleft,lookright';
const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const LABEL = /^\w[\w.-]{0,60}$/;

// Compare thresholds.
const LUMA_DRIFT = 3; // percent of A's luma
// On a kick, two runs of the same code sit 5 to 25% apart (a frame more or less of decay), and
// 50% when one of them caught `default` before its kick registered. Those cases get more room,
// and the reference side should hold several runs. --strict holds them to 3% too.
const LUMA_DRIFT_ON_KICK = 20;
const CLIPPED_RISE = 0.05; // percentage points: half of what the snapshot-image line can show
const GEOMETRY_RISE = 15; // percent, draw calls and triangles
// Per-scene budget of the render core (docs/SCENES.md), noted in the run summary.
const BUDGET = { drawCalls: 250, triangles: 400000 };

function fail(message) {
  console.error(message);
  process.exit(2);
}

// ---------------------------------------------------------------- results

const resultsFile = (label) => path.join(MATRIX, label, 'results.json');
const caseOrder = (id) => (id in CASES ? Object.keys(CASES).indexOf(id) : 99);

function loadResults(label) {
  if (!LABEL.test(label || '')) fail(`bad label "${label}"`);
  try {
    return JSON.parse(fs.readFileSync(resultsFile(label), 'utf8'));
  } catch {
    return null;
  }
}

// Written through a temp file: an interrupted run still leaves the cells it finished.
function saveResults(results) {
  const scenes = [...new Set(results.cells.map((c) => c.scene))];
  results.cells.sort((a, b) => scenes.indexOf(a.scene) - scenes.indexOf(b.scene) || caseOrder(a.case) - caseOrder(b.case));
  results.updatedAt = new Date().toISOString();
  const file = resultsFile(results.label);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(results, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}

// The numbers of a cell that tables and sheets show. Pixel statistics measured from the saved file
// (`exact`) win over the ones the snapshot tool prints, which are rounded and taken from a reduced
// copy of the frame that reads about one level darker.
function numbers(cell, exact = true) {
  const image = (cell && ((exact && cell.pixels) || cell.image)) || {};
  const stats = (cell && cell.stats) || {};
  return { luma: image.luma, clipped: image.clipped, black: image.black, draws: stats.drawCalls, tris: stats.triangles, ms: stats.avgFrameMs };
}

const known = (v) => typeof v === 'number' && Number.isFinite(v);
const fixed = (v, digits) => (known(v) ? v.toFixed(digits) : '-');
const whole = (v) => (known(v) ? String(Math.round(v)) : '-');

function table(head, rows) {
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const last = head.length - 1;
  const line = (r) => r.map((c, i) => (i === 0 || i === last ? String(c).padEnd(width[i]) : String(c).padStart(width[i]))).join('  ').trimEnd();
  return [line(head), width.map((n) => '-'.repeat(n)).join('  '), ...rows.map(line)].join('\n');
}

// ---------------------------------------------------------------- pixels

// The snapshot tool saves 8-bit RGB(A) PNGs. Anything else returns null and the cell keeps only the
// rounded numbers of its snapshot-image line.
function readPng(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let width = 0, height = 0, channels = 0;
  const idat = [];
  for (let pos = 8; pos + 12 <= buf.length;) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || !channels || data[12]) return null;
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += length + 12;
  }
  if (!width || !height) return null;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[dst + x - channels] : 0;
      const b = y ? px[dst + x - stride] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const c = x >= channels && y ? px[dst + x - stride - channels] : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + x] = v & 255;
    }
  }
  return { width, height, channels, px };
}

// Same definitions as the snapshot-image line (src/main/main.js describeSnapshot), on every pixel
// of the saved frame and unrounded, so a 3% drift of a dark frame is measurable.
function measure(file) {
  let png;
  try {
    png = readPng(file);
  } catch {
    png = null;
  }
  if (!png) return null;
  const { width, height, channels, px } = png;
  let sum = 0, clipped = 0, black = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < px.length; i += channels) {
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    r += px[i]; g += px[i + 1]; b += px[i + 2]; sum += l;
    if (l > 245) clipped++;
    if (l < 12) black++;
  }
  const n = width * height, round = (v, digits) => Number(v.toFixed(digits));
  return { width, height, luma: round(sum / n, 2), clipped: round((100 * clipped) / n, 3), black: round((100 * black) / n, 2), avgRGB: [r, g, b].map((v) => round(v / n, 1)) };
}

// Mean absolute difference of two frames in 8-bit levels: how much a cell changed where its averages did not.
function frameDiff(fileA, fileB) {
  let a, b;
  try {
    a = readPng(fileA);
    b = readPng(fileB);
  } catch {
    return null;
  }
  if (!a || !b || a.width !== b.width || a.height !== b.height) return null;
  let sum = 0;
  for (let i = 0, j = 0; i < a.px.length; i += a.channels, j += b.channels) {
    sum += Math.abs(a.px[i] - b.px[j]) + Math.abs(a.px[i + 1] - b.px[j + 1]) + Math.abs(a.px[i + 2] - b.px[j + 2]);
  }
  return sum / (a.width * a.height * 3);
}

// ---------------------------------------------------------------- one cell

// Lines the main process prints for the renderer; a message's further lines (stacks, shader logs) follow unprefixed.
const TAGGED = /^\[(renderer|machina|settings)[^\]]*\]/;
const CHROMIUM = /^\[\d+:\d+\/[\d.]+:(ERROR|FATAL):/;
const STANDALONE = /^(snapshot-image |snapshot timed out|saved |FAILED|\|)/;
const TROUBLE = /\berrors?\b|rejection|exception|uncaught|\bfailed\b|renderer gone|timed out|context lost/i;
// Chromium reports WebGL and shader failures as console warnings.
const GL_TROUBLE = /Shader Error|GL_INVALID|INVALID_(OPERATION|VALUE|ENUM|FRAMEBUFFER)|GL_OUT_OF_MEMORY|CONTEXT_LOST/;

function parseLog(log) {
  const out = { image: null, stats: null, rendered: null, errors: [], warnings: [] };
  const entries = [];
  for (const line of log.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (!entries.length || TAGGED.test(line) || CHROMIUM.test(line) || STANDALONE.test(line)) entries.push([line]);
    else if (entries[entries.length - 1].length < 10) entries[entries.length - 1].push(line);
  }
  for (const lines of entries) {
    const first = lines[0];
    const text = lines.join('\n').replace(/\0/g, '').trim().slice(0, 1500); // shader logs end in a NUL
    let m;
    if ((m = /^snapshot-image luma=(\d+) clipped=([\d.]+)% black=([\d.]+)% avgRGB=(\d+),(\d+),(\d+)/.exec(first))) {
      out.image = { luma: +m[1], clipped: +m[2], black: +m[3], avgRGB: [+m[4], +m[5], +m[6]] };
    } else if ((m = /snapshot-stats (.+)/.exec(first))) {
      out.stats = {};
      for (const pair of m[1].trim().split(/\s+/)) {
        const [key, value] = pair.split('=');
        out.stats[key] = key === 'scene' ? value : Number(value);
      }
    } else if ((m = /started: scene=(\S+) palette=(\S+) quality=(\S+)/.exec(first))) {
      out.rendered = { scene: m[1], palette: m[2], quality: m[3] };
    } else if (/^\[renderer:warning\]/.test(first) || CHROMIUM.test(first)) {
      (GL_TROUBLE.test(text) ? out.errors : out.warnings).push(text);
    } else if ((TAGGED.test(first) && (TROUBLE.test(first) || GL_TROUBLE.test(text))) || /^snapshot timed out/.test(first)) {
      out.errors.push(text);
    }
  }
  return out;
}

const running = new Set();

// snapshot.js starts Electron, which starts its own children: take the whole tree down.
function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

function attempt(root, cell, out, timeoutMs) {
  return new Promise((resolve) => {
    // A frame left by an earlier run must not pass for this one.
    fs.rmSync(out, { force: true });
    const cmd = [path.join(root, 'scripts', 'snapshot.js'), `--scene=${cell.scene}`, `--at=${cell.at}`, `--view=${cell.view}`, `--size=${cell.size}`, '--nohud', `--out=${out}`];
    const child = spawn(process.execPath, cmd, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let log = '', timedOut = false;
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    child.on('error', (err) => { log += `\nsnapshot.js did not start: ${err.message}\n`; });
    child.on('close', (code) => {
      clearTimeout(timer);
      running.delete(child);
      resolve({ code, timedOut, log, command: `node ${cmd.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}` });
    });
  });
}

async function renderCell(root, dir, cell, timeoutMs) {
  const out = path.join(dir, cell.file);
  const started = Date.now();
  let last, log = '', attempts = 0;
  // One retry: a cell can fail for reasons that pass (a file saved mid-edit, a busy GPU).
  do {
    attempts++;
    last = await attempt(root, cell, out, timeoutMs);
    log += `--- attempt ${attempts}: ${last.command}\n${last.log}\n`;
  } while (!fs.existsSync(out) && attempts < 2);
  fs.writeFileSync(path.join(dir, 'logs', `${cell.scene}-${cell.case}.log`), log);

  const parsed = parseLog(last.log);
  const written = fs.existsSync(out);
  if (last.timedOut) parsed.errors.push(`no frame within ${timeoutMs / 1000} s: killed`);
  // A scene that fails to load is replaced by Machina, and that frame looks perfectly healthy.
  const got = (parsed.stats && parsed.stats.scene) || (parsed.rendered && parsed.rendered.scene);
  if (got && got !== cell.scene) parsed.errors.push(`rendered "${got}" instead of "${cell.scene}" (the scene fell back)`);
  return {
    ...cell,
    written,
    attempts,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    exitCode: last.code,
    timedOut: last.timedOut,
    rendered: parsed.rendered,
    image: parsed.image,
    pixels: written ? measure(out) : null,
    stats: parsed.stats,
    errors: parsed.errors,
    warnings: parsed.warnings,
    renderedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------- run

function git(root, ...cmd) {
  const r = spawnSync('git', ['-C', root, ...cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function builtinScenes(root) {
  const dir = path.join(root, 'src', 'renderer', 'scenes');
  try {
    return fs.readdirSync(dir).filter((id) => fs.existsSync(path.join(dir, id, 'scene.json'))).sort();
  } catch {
    return [];
  }
}

function cellNotes(cell) {
  const notes = [];
  if (!cell.written) notes.push(cell.timedOut ? 'NO IMAGE (timed out)' : 'NO IMAGE');
  if (cell.errors.length) notes.push(`${cell.errors.length} error${cell.errors.length > 1 ? 's' : ''}`);
  if (cell.warnings.length) notes.push(`${cell.warnings.length} warning${cell.warnings.length > 1 ? 's' : ''}`);
  if (cell.stats && cell.stats.drawCalls > BUDGET.drawCalls) notes.push(`over ${BUDGET.drawCalls} draw calls`);
  if (cell.stats && cell.stats.triangles > BUDGET.triangles) notes.push(`over ${BUDGET.triangles / 1000}k triangles`);
  if (cell.attempts > 1) notes.push('retried');
  return notes.join(', ');
}

function cellRow(cell) {
  const n = numbers(cell);
  return [`${cell.scene}-${cell.case}`, fixed(n.luma, 2), `${fixed(n.clipped, 2)}%`, `${fixed(n.black, 1)}%`, whole(n.draws), whole(n.tris), fixed(n.ms, 2), cellNotes(cell)];
}
const CELL_HEAD = ['cell', 'luma', 'clipped', 'black', 'draws', 'triangles', 'ms', 'notes'];

// One line per scene. Draw calls and triangles as a range over its cells: the low end is a frame
// without the shadow pass, the high end one with it.
function sceneRows(cells) {
  const range = (values) => (values.length ? `${Math.min(...values)}..${Math.max(...values)}` : '-');
  return [...new Set(cells.map((c) => c.scene))].map((scene) => {
    const own = cells.filter((c) => c.scene === scene), n = own.map(numbers);
    const bad = own.filter((c) => !c.written || c.errors.length).length;
    return [
      scene,
      fixed(numbers(own.find((c) => c.case === 'default')).luma, 2),
      `${fixed(Math.max(...n.map((x) => x.clipped).filter(known)), 2)}%`,
      range(n.map((x) => x.draws).filter(known)),
      range(n.map((x) => x.tris).filter(known)),
      bad ? `${bad} of ${own.length} cells failed or logged errors` : '',
    ];
  });
}
const SCENE_HEAD = ['scene', 'luma (default)', 'clipped (most)', 'draws (least..most)', 'triangles (least..most)', 'notes'];

async function run(label) {
  if (!LABEL.test(label)) fail(`bad label "${label}" (letters, digits, . _ -)`);
  const root = path.resolve(get('root') || REPO);
  if (!fs.existsSync(path.join(root, 'scripts', 'snapshot.js'))) fail(`no scripts/snapshot.js under ${root}`);
  const scenes = list('scenes') || builtinScenes(root);
  const cases = caseList() || Object.keys(CASES);
  for (const id of scenes) if (!ID.test(id)) fail(`bad scene id "${id}"`);
  for (const id of cases) if (!CASES[id]) fail(`unknown case "${id}" (have: ${Object.keys(CASES).join(', ')})`);
  if (!scenes.length) fail(`no scenes found under ${root}`);
  const concurrency = Math.max(1, Math.min(6, Math.round(Number(get('concurrency')) || 2)));
  const timeoutMs = Math.max(5, Number(get('timeout')) || 180) * 1000;

  const dir = path.join(MATRIX, label);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  // Cells of an earlier run stay, unless they came from another tree.
  const before = loadResults(label);
  const results = { label, root, commit: git(root, 'rev-parse', '--short', 'HEAD'), uncommitted: (git(root, 'status', '--porcelain') || '').split('\n').filter(Boolean).length, cases: CASES, cells: before && before.root === root ? before.cells : [] };
  if (before && before.root !== root) console.log(`label "${label}" held frames of ${before.root}: starting over`);

  const cells = [];
  for (const scene of scenes) {
    for (const id of cases) cells.push({ scene, case: id, file: `${scene}-${id}.png`, at: CASES[id].at || DEFAULT_AT, view: [CASES[id].view, PIN].filter(Boolean).join(','), size: CASES[id].size || DEFAULT_SIZE });
  }
  console.log(`matrix "${label}": ${cells.length} cells (${scenes.length} scenes x ${cases.length} cases), ${concurrency} at a time`);
  console.log(`code: ${root}${results.commit ? ` @ ${results.commit}${results.uncommitted ? ` + ${results.uncommitted} uncommitted` : ''}` : ''}`);
  console.log(`into: ${dir}`);

  const started = Date.now();
  const done = [];
  process.on('SIGINT', () => {
    for (const child of running) killTree(child);
    saveResults(results);
    console.log(`interrupted: ${done.length} of ${cells.length} cells recorded`);
    process.exit(130);
  });
  let next = 0;
  const worker = async () => {
    while (next < cells.length) {
      const cell = cells[next++];
      // Whatever goes wrong around one cell (a locked file, a full disk) is that cell's failure only.
      const record = await renderCell(root, dir, cell, timeoutMs).catch((err) => ({ ...cell, written: false, attempts: 0, timedOut: false, image: null, pixels: null, stats: null, errors: [`harness: ${err.message}`], warnings: [], renderedAt: new Date().toISOString() }));
      done.push(record);
      results.cells = results.cells.filter((c) => !(c.scene === record.scene && c.case === record.case)).concat(record);
      saveResults(results);
      const n = numbers(record);
      const tail = record.written ? `luma ${fixed(n.luma, 2)}  clipped ${fixed(n.clipped, 2)}%  ${whole(n.draws)} draws  ${whole(n.tris)} tris  ${fixed(n.ms, 2)} ms` : '';
      const notes = cellNotes(record);
      console.log(`[${String(done.length).padStart(String(cells.length).length)}/${cells.length}] ${record.written ? 'ok  ' : 'FAIL'} ${`${record.scene}-${record.case}`.padEnd(22)} ${tail}  ${record.seconds} s${notes ? `  (${notes})` : ''}`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const order = (c) => cells.findIndex((x) => x.scene === c.scene && x.case === c.case);
  done.sort((a, b) => order(a) - order(b));
  console.log(`\n${table(CELL_HEAD, done.map(cellRow))}`);
  console.log(`\n${table(SCENE_HEAD, sceneRows(done))}`);
  const failed = done.filter((c) => !c.written);
  const broken = done.filter((c) => c.errors.length);
  for (const c of broken) for (const e of c.errors) console.log(`\n${c.scene}-${c.case}: ${e.split('\n').slice(0, 4).join('\n  ')}`);
  console.log(`\n${done.length} cells in ${Math.round((Date.now() - started) / 1000)} s: ${done.length - failed.length} frames written, ${failed.length} failed, ${broken.length} with renderer errors, ${done.filter((c) => c.warnings.length).length} with warnings`);
  console.log(`results: ${resultsFile(label)}`);
  if (!args.includes('--nosheet')) buildSheets(label);
  process.exit(failed.length ? 1 : 0);
}

// ---------------------------------------------------------------- compare

const signed = (v, digits = 0) => (known(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%` : '');
// What one side measured for a cell: a single value, or least..most when the side holds several runs.
const span = (values) => {
  const v = values.filter(known);
  return v.length ? [Math.min(...v), Math.max(...v)] : null;
};
const shown = (range, digits) => {
  if (!range) return '-';
  const least = range[0].toFixed(digits), most = range[1].toFixed(digits);
  return least === most ? least : `${least}..${most}`;
};
// How far B lies outside A, in percent of A's nearer end; 0 while the two overlap.
function outside(a, b, floor = 0) {
  if (!a || !b) return null;
  if (b[0] > a[1]) return (100 * (b[0] - a[1])) / Math.max(a[1], floor);
  if (b[1] < a[0]) return (100 * (b[1] - a[0])) / Math.max(a[0], floor);
  return 0;
}

// Each side is one label, or several runs of the same code joined with "+". Two runs of the same
// code do not give the same frame: the capture lands a frame earlier or later, and `default` can
// fall on either side of its kick (Machina: luma 31 or 42). With several runs a cell is judged
// against the range they measured, so the more runs a side has, the fewer false alarms: one run
// of the 1.2.0 code against another flagged 3 cells of 56, two runs against a third 2 of 56.
function compare(labelsA, labelsB) {
  const load = (label) => {
    const results = loadResults(label);
    if (!results) fail(`no results for "${label}" (${resultsFile(label)})`);
    for (const c of results.cells) c.dir = path.join(MATRIX, label);
    return results;
  };
  const A = labelsA.map(load), B = labelsB.map(load);
  const scenes = list('scenes'), cases = caseList();
  const wanted = (c) => (!scenes || scenes.includes(c.scene)) && (!cases || cases.includes(c.case));
  const key = (c) => `${c.scene}-${c.case}`;
  const cell = (results, id) => results.cells.find((c) => key(c) === id);
  const ids = [...new Set(A.flatMap((r) => r.cells.filter(wanted).map(key)))];
  const added = [...new Set(B.flatMap((r) => r.cells.filter(wanted).map(key)))].filter((id) => !ids.includes(id));
  // The same error reads differently from two trees and two runs: drop the roots and the numbers.
  const roots = [...new Set([...A, ...B].map((r) => r.root))];
  const errorKey = (text) => roots.reduce((s, root) => s.split(root).join(''), text.split('\n')[0]).replace(/\d+/g, '#').slice(0, 200);

  // The shadow pass runs on every other frame, so the captured frame of a cell carries it in one
  // run and not in the next: the same code reads 145 or 211 draw calls for Machina. A rise fails
  // the comparison once it also clears, by the same margin, the highest count any cell of that
  // scene had in A; a smaller one is marked "draws~" / "tris~". --strict fails those too.
  const strict = args.includes('--strict');
  const peak = {};
  for (const c of A.flatMap((r) => r.cells)) {
    const top = (peak[c.scene] ||= { draws: 0, tris: 0 });
    if (c.stats) { top.draws = Math.max(top.draws, c.stats.drawCalls || 0); top.tris = Math.max(top.tris, c.stats.triangles || 0); }
  }

  const rows = [], flagged = [];
  for (const id of ids) {
    const as = A.map((r) => cell(r, id)).filter(Boolean), bs = B.map((r) => cell(r, id)).filter(Boolean);
    // Like with like: measured pixels only when every frame has them.
    const exact = [...as, ...bs].every((c) => c.pixels || !c.written);
    const na = as.map((c) => numbers(c, exact)), nb = bs.map((c) => numbers(c, exact));
    const of = (pick) => [span(na.map(pick)), span(nb.map(pick))];
    const flags = [], soft = [], why = [];

    B.forEach((r, i) => {
      const c = cell(r, id);
      if (c && c.written) return;
      if (!flags.includes('MISSING')) flags.push('MISSING');
      why.push(c ? `no image in "${labelsB[i]}"` : `not rendered in "${labelsB[i]}"`);
    });
    const recipes = new Set([...as, ...bs].map((c) => `t ${c.at}${c.view ? ` ${c.view}` : ''} ${c.size}`));
    if (recipes.size > 1) { flags.push('CASE'); why.push(`not the same frame: ${[...recipes].join(' | ')}`); }

    const luma = of((n) => n.luma);
    // Against at least 4 levels, so the last digits of a nearly black frame do not count as drift.
    const drift = outside(luma[0], luma[1], 4);
    const room = !strict && CASES[as[0].case] && CASES[as[0].case].onKick ? LUMA_DRIFT_ON_KICK : LUMA_DRIFT;
    if (known(drift) && Math.abs(drift) > room) { flags.push('LUMA'); why.push(`luma ${shown(luma[0], 2)} -> ${shown(luma[1], 2)} (${signed(drift, 1)})`); }
    else if (known(drift) && Math.abs(drift) > LUMA_DRIFT) soft.push('luma~');
    const clipped = of((n) => n.clipped);
    if (clipped[0] && clipped[1] && clipped[1][0] - clipped[0][1] > CLIPPED_RISE) { flags.push('CLIPPED'); why.push(`clipped ${shown(clipped[0], 2)}% -> ${shown(clipped[1], 2)}%`); }

    const had = new Set(as.flatMap((c) => c.errors.map(errorKey)));
    const fresh = new Map(bs.flatMap((c) => c.errors).filter((e) => !had.has(errorKey(e))).map((e) => [errorKey(e), e]));
    if (fresh.size) { flags.push('ERRORS'); for (const e of fresh.values()) why.push(`new error: ${e.split('\n')[0].slice(0, 220)}`); }

    const geometry = (what, tag, range, top) => {
      const rise = outside(range[0], range[1]);
      if (known(rise) && rise > GEOMETRY_RISE) {
        if (strict || range[1][0] > top * (1 + GEOMETRY_RISE / 100)) { flags.push(tag); why.push(`${what} ${shown(range[0], 0)} -> ${shown(range[1], 0)} (${signed(rise)}); the most any ${as[0].scene} cell had before: ${top}`); }
        else soft.push(`${tag.toLowerCase()}~`);
      }
      return rise;
    };
    const draws = of((n) => n.draws), tris = of((n) => n.tris), ms = of((n) => n.ms);
    const drawsRise = geometry('draw calls', 'DRAWS', draws, peak[as[0].scene].draws);
    const trisRise = geometry('triangles', 'TRIS', tris, peak[as[0].scene].tris);

    const frameA = as.find((c) => c.written), frameB = bs.find((c) => c.written);
    const diff = frameA && frameB ? frameDiff(path.join(frameA.dir, frameA.file), path.join(frameB.dir, frameB.file)) : null;
    rows.push([
      id,
      `${shown(luma[0], 2)} -> ${shown(luma[1], 2)}`, signed(drift, 1),
      `${shown(clipped[0], 2)} -> ${shown(clipped[1], 2)}`,
      `${shown(draws[0], 0)} -> ${shown(draws[1], 0)}`, signed(drawsRise),
      `${shown(tris[0], 0)} -> ${shown(tris[1], 0)}`, signed(trisRise),
      `${shown(ms[0], 2)} -> ${shown(ms[1], 2)}`,
      fixed(diff, 2),
      [...flags, ...soft].join(' '),
    ]);
    if (flags.length) flagged.push({ id, why });
  }

  const side = (labels, results) => labels.map((label, i) => `"${label}" (${results[i].root}${results[i].commit ? ` @ ${results[i].commit}` : ''})`).join(' + ');
  console.log(`compare ${side(labelsA, A)}\n     -> ${side(labelsB, B)}`);
  console.log(`flags: luma drift over ${LUMA_DRIFT}%${strict ? '' : ` (${LUMA_DRIFT_ON_KICK}% for ${Object.keys(CASES).filter((id) => CASES[id].onKick).join(' and ')}, taken on a kick)`}, clipped up by more than ${CLIPPED_RISE} points, new renderer errors, missing image, draw calls or triangles up by more than ${GEOMETRY_RISE}%`);
  if (A.length + B.length > 2) console.log('a side of several runs shows least..most; drift and rises are measured from that range, 0 while the two sides overlap');
  const marked = (mark) => rows.some((r) => r[r.length - 1].includes(mark));
  if (marked('luma~')) console.log(`luma~: over ${LUMA_DRIFT}% on a kick frame, where two runs of the same code differ as much; not counted, --strict counts it`);
  if (marked('draws~') || marked('tris~')) console.log(`draws~ / tris~: up by more than ${GEOMETRY_RISE}%, but inside what the scene drew before (the shadow pass landed on the captured frame); not counted, --strict counts them`);
  console.log('diff: mean absolute difference of the two frames in 8-bit levels\n');
  console.log(table(['cell', 'luma', 'drift', 'clipped %', 'draws', '', 'triangles', '', 'ms', 'diff', 'flags'], rows));
  if (added.length) console.log(`\nonly on the right: ${added.join(', ')}`);
  for (const f of flagged) console.log(`\n${f.id}\n  ${f.why.join('\n  ')}`);
  console.log(`\n${rows.length} cells compared, ${flagged.length} flagged`);
  process.exit(flagged.length ? 1 : 0);
}

// ---------------------------------------------------------------- contact sheets

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const shape = (cell) => { const [w, h] = cell.size.split('x').map(Number); return w / h; };
const TILE = 480, GAP = 10, CAPTION = 40, PAD = 18, HEAD = 56, STRIP = 150, NAME = 92;
const CSS = `
html, body { margin: 0; background: #131418; color: #d6d9e0; font: 12px/1.4 'Segoe UI', system-ui, sans-serif; overflow: hidden; }
header { position: absolute; left: ${PAD}px; top: 10px; white-space: nowrap; }
h1 { margin: 0; font-size: 18px; font-weight: 600; color: #fff; }
h1 span { color: #8b909c; font-weight: 400; }
.dim { color: #8b909c; font-size: 11px; }
figure, .label { position: absolute; margin: 0; }
img, .none { display: block; background: #000; object-fit: contain; outline: 1px solid #2b2e37; }
.bad img, .bad .none { outline: 2px solid #ff4d5e; }
.none { color: #ff6b78; text-align: center; }
figcaption { padding-top: 4px; white-space: nowrap; overflow: hidden; font-variant-numeric: tabular-nums; }
b { color: #fff; font-weight: 600; }
.err { color: #ff6b78; }
.warn { color: #e8b04a; }
`;

function tile(dir, cell, x, y, w, h, text = '') {
  const file = path.join(dir, cell.file);
  const picture = cell.written && fs.existsSync(file)
    ? `<img src="${pathToFileURL(file).href}" width="${w}" height="${h}">`
    : `<div class="none" style="width:${w}px;height:${h}px;line-height:${h}px">no image</div>`;
  return `<figure class="${!cell.written || cell.errors.length ? 'bad' : ''}" style="left:${x}px;top:${y}px;width:${w}px">${picture}${text}</figure>`;
}

function caption(cell) {
  const n = numbers(cell);
  const how = [`t ${cell.at}`, cell.view.replace(PIN, '').split(',').filter(Boolean).join(' + '), cell.size === DEFAULT_SIZE ? '' : cell.size].filter(Boolean).join(' · ');
  const stats = [];
  if (known(n.luma)) stats.push(`luma ${fixed(n.luma, 2)}`, `clipped ${fixed(n.clipped, 2)}%`, `black ${fixed(n.black, 1)}%`);
  if (known(n.draws)) stats.push(`${n.draws} draws`, `${Math.round(n.tris / 1000)}k tris`, `${fixed(n.ms, 2)} ms`);
  const marks = (cell.errors.length ? ` <span class="err">${cell.errors.length} error${cell.errors.length > 1 ? 's' : ''}</span>` : '')
    + (cell.warnings.length ? ` <span class="warn">${cell.warnings.length} warning${cell.warnings.length > 1 ? 's' : ''}</span>` : '');
  return `<figcaption><b>${esc(cell.case)}</b> <span class="dim">${esc(how)}</span>${marks}<br>${esc(stats.join(' · '))}</figcaption>`;
}

function page(width, height, title, sub, body) {
  return { width, height, html: `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body><header><h1>${title}</h1><div class="dim">${esc(sub)}</div></header>${body}</body></html>` };
}

// One scene: 16:9 cases three to a row, wide cases across that block, tall cases down its right side.
function sceneSheet(results, dir, scene) {
  const cells = results.cells.filter((c) => c.scene === scene);
  const land = cells.filter((c) => shape(c) >= 1 && shape(c) < 2.4), wide = cells.filter((c) => shape(c) >= 2.4), tall = cells.filter((c) => shape(c) < 1);
  const cols = land.length >= 3 || wide.length ? 3 : Math.max(1, land.length);
  const blockW = land.length || wide.length ? cols * TILE + (cols - 1) * GAP : 0;
  const landH = Math.round((TILE * 9) / 16);
  const tiles = [];
  let y = 0;
  land.forEach((c, i) => {
    tiles.push(tile(dir, c, PAD + (i % cols) * (TILE + GAP), HEAD + y, TILE, landH, caption(c)));
    if (i % cols === cols - 1 || i === land.length - 1) y += landH + CAPTION + GAP;
  });
  for (const c of wide) {
    const h = Math.round(blockW / shape(c));
    tiles.push(tile(dir, c, PAD, HEAD + y, blockW, h, caption(c)));
    y += h + CAPTION + GAP;
  }
  const tallH = y ? y - GAP - CAPTION : 720;
  let x = blockW ? blockW + GAP : 0;
  for (const c of tall) {
    const w = Math.round(tallH * shape(c));
    tiles.push(tile(dir, c, PAD + x, HEAD, w, tallH, caption(c)));
    x += w + GAP;
  }
  const sub = `${results.root}${results.commit ? ` @ ${results.commit}` : ''} · ${results.updatedAt} · ${cells.length} cases`;
  return page(PAD * 2 + (tall.length ? x - GAP : blockW), HEAD + tallH + CAPTION + PAD, `${esc(scene)} <span>· ${esc(results.label)}</span>`, sub, tiles.join(''));
}

// Every scene on one page: a row per scene, a column per case.
function overviewSheet(results, dir) {
  const scenes = [...new Set(results.cells.map((c) => c.scene))];
  const cases = [...new Set(results.cells.map((c) => c.case))].sort((a, b) => caseOrder(a) - caseOrder(b));
  const widths = cases.map((id) => Math.round(STRIP * shape(results.cells.find((c) => c.case === id))));
  const lefts = [];
  let x = PAD + NAME;
  for (const w of widths) { lefts.push(x); x += w + GAP; }
  const body = cases.map((id, i) => `<div class="label dim" style="left:${lefts[i]}px;top:${HEAD - 2}px">${esc(id)}</div>`);
  const top = HEAD + 18;
  scenes.forEach((scene, row) => {
    const y = top + row * (STRIP + GAP);
    body.push(`<div class="label" style="left:${PAD}px;top:${y + STRIP / 2 - 9}px"><b>${esc(scene)}</b></div>`);
    cases.forEach((id, i) => {
      const cell = results.cells.find((c) => c.scene === scene && c.case === id);
      if (cell) body.push(tile(dir, cell, lefts[i], y, widths[i], STRIP));
    });
  });
  const sub = `${results.root}${results.commit ? ` @ ${results.commit}` : ''} · ${results.updatedAt} · ${results.cells.length} cells · red outline: no image or renderer errors`;
  return page(x - GAP + PAD, top + scenes.length * (STRIP + GAP) - GAP + PAD, `all scenes <span>· ${esc(results.label)}</span>`, sub, body.join(''));
}

function buildSheets(label) {
  const results = loadResults(label);
  if (!results) fail(`no results for "${label}" (${resultsFile(label)})`);
  const dir = path.join(MATRIX, label), sheets = path.join(dir, 'sheets');
  fs.mkdirSync(sheets, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'machina-sheets-'));
  const job = { profile: path.join(tmp, 'profile'), pages: [] };
  const add = (name, sheet) => {
    const html = path.join(tmp, `${name}.html`), out = path.join(sheets, `${name}.jpg`);
    fs.writeFileSync(html, sheet.html);
    fs.rmSync(out, { force: true }); // a sheet of an earlier run must not pass for this one
    job.pages.push({ html, out, width: sheet.width, height: sheet.height });
  };
  for (const scene of new Set(results.cells.map((c) => c.scene))) add(scene, sceneSheet(results, dir, scene));
  add('_overview', overviewSheet(results, dir));
  fs.writeFileSync(path.join(tmp, 'job.json'), JSON.stringify(job));

  // The pages are composed by this same file running as an Electron app (sheetWorker below).
  const electron = path.join(REPO, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron, [__filename, `--sheet-job=${path.join(tmp, 'job.json')}`], { env, encoding: 'utf8', timeout: 180000 });
  const made = job.pages.filter((p) => fs.existsSync(p.out));
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch { /* the profile is still locked; it sits in the temp folder */ }
  if (made.length < job.pages.length) {
    console.log(`contact sheets: ${made.length} of ${job.pages.length} written${r.error ? ` (${r.error.message})` : ''}\n${`${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter((l) => /^sheet /.test(l)).join('\n')}`);
    return false;
  }
  console.log(`contact sheets: ${sheets} (${made.length} files, start with _overview.jpg)`);
  return true;
}

// Runs inside Electron: loads each page into an offscreen window of exactly its size and saves it.
function sheetWorker(jobFile) {
  const { app, BrowserWindow } = require('electron');
  const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
  app.setPath('userData', job.profile);
  // Plain pages of images: no GPU needed, and a display scaled to 150% must not scale the sheet.
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.on('window-all-closed', () => {}); // stay up between pages
  app.whenReady().then(async () => {
    let failed = 0;
    for (const p of job.pages) {
      const win = new BrowserWindow({
        show: false, useContentSize: true, width: p.width, height: p.height, enableLargerThanScreen: true, backgroundColor: '#131418',
        webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      try {
        win.setContentSize(p.width, p.height);
        await win.loadFile(p.html);
        await win.webContents.executeJavaScript('Promise.all([...document.images].map((i) => i.decode().catch(() => 0))).then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))))');
        const shot = await win.webContents.capturePage();
        if (shot.isEmpty()) throw new Error('empty capture');
        fs.writeFileSync(p.out, shot.toJPEG(88));
        console.log(`sheet saved ${p.out} ${JSON.stringify(shot.getSize())}`);
      } catch (err) {
        failed++;
        console.log(`sheet failed ${p.out}: ${err.message}`);
      }
      win.destroy();
    }
    app.exit(failed ? 1 : 0);
  });
}

// ---------------------------------------------------------------- entry

if (process.versions.electron && get('sheet-job')) sheetWorker(get('sheet-job'));
else if (get('compare')) {
  const sides = list('compare').map((side) => side.split('+').filter(Boolean));
  if (sides.length !== 2 || !sides[0].length || !sides[1].length) fail('--compare=<labelA>[+<labelA2>...],<labelB>[+<labelB2>...]');
  compare(sides[0], sides[1]);
} else if (get('sheet')) process.exit(buildSheets(get('sheet')) ? 0 : 1);
else if (get('label')) run(get('label'));
else fail('usage: node scripts/snapshot-matrix.js --label=<name> [--root=<checkout>] [--scenes=a,b] [--cases=default,beat] [--concurrency=2] [--timeout=180] [--nosheet]\n       node scripts/snapshot-matrix.js --compare=<labelA>,<labelB> [--scenes=a,b] [--cases=default,beat] [--strict]\n       node scripts/snapshot-matrix.js --sheet=<label>');
