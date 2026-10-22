#!/usr/bin/env node
// Snapshot service for sandboxed agents that cannot launch Electron themselves.
// Watches .snapshots/queue/*.json, renders each request with scripts/snapshot.js and writes
// <id>.done.json next to it. Clients use scripts/request-snapshot.js.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const QUEUE = path.join(ROOT, '.snapshots', 'queue');
const SHOTS = path.join(ROOT, 'shots');
const CONCURRENCY = Number(process.env.SNAPSHOT_CONCURRENCY) || 2;
fs.mkdirSync(QUEUE, { recursive: true });

const running = new Set();
const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/;

function validate(req) {
  if (!ID.test(req.scene || '')) throw new Error('bad scene id');
  if (req.palette && !ID.test(req.palette)) throw new Error('bad palette id');
  if (req.view && !/^[a-z,]{1,80}$/.test(req.view)) throw new Error('bad view flags');
  if (req.at && !(Number(req.at) > 0 && Number(req.at) < 60)) throw new Error('bad --at');
  const out = path.resolve(ROOT, req.out || path.join('shots', req.scene, `${req.scene}.png`));
  if (!out.startsWith(SHOTS + path.sep) || !/\.(png|jpe?g)$/.test(out)) throw new Error('out must be a .png or .jpg inside shots/');
  return out;
}

// Several daemons may share the queue: claim a request by renaming it (atomic) before working on it.
function claim(file) {
  const taken = `${file}.taken-${process.pid}`;
  try {
    fs.renameSync(file, taken);
    return taken;
  } catch {
    return null;
  }
}

function run(file) {
  const id = path.basename(file).replace(/\.json(\.taken-\d+)?$/, '');
  const done = path.join(QUEUE, `${id}.done.json`);
  let req;
  let out;
  try {
    req = JSON.parse(fs.readFileSync(file, 'utf8'));
    out = validate(req);
  } catch (err) {
    fs.writeFileSync(done, JSON.stringify({ ok: false, error: err.message, log: [] }));
    fs.rmSync(file, { force: true });
    return;
  }
  fs.rmSync(file, { force: true });
  running.add(id);
  const args = [path.join(__dirname, 'snapshot.js'), `--scene=${req.scene}`, `--out=${path.relative(ROOT, out)}`];
  for (const k of ['palette', 'view', 'at']) if (req[k]) args.push(`--${k}=${req[k]}`);
  if (req.nohud) args.push('--nohud');
  const log = [];
  const child = spawn(process.execPath, args, { cwd: ROOT });
  const collect = (d) => String(d).split(/\r?\n/).filter(Boolean).forEach((l) => log.push(l));
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.on('exit', (code) => {
    running.delete(id);
    const ok = code === 0 && fs.existsSync(out);
    fs.writeFileSync(done, JSON.stringify({ ok, out: path.relative(ROOT, out), log }, null, 2));
    console.log(`[snapshot-daemon] ${id} ${req.scene} ${req.view || ''} -> ${ok ? 'ok' : 'FAILED'}`);
    pump();
  });
}

function pump() {
  let files;
  try {
    files = fs.readdirSync(QUEUE).filter((f) => f.endsWith('.json') && !f.endsWith('.done.json'));
  } catch {
    return;
  }
  for (const f of files.sort()) {
    if (running.size >= CONCURRENCY) break;
    const taken = claim(path.join(QUEUE, f));
    if (taken) run(taken);
  }
}

// Clean finished results older than an hour.
setInterval(() => {
  for (const f of fs.readdirSync(QUEUE)) {
    const p = path.join(QUEUE, f);
    if (f.endsWith('.done.json') && Date.now() - fs.statSync(p).mtimeMs > 3600e3) fs.rmSync(p, { force: true });
  }
}, 600e3);

setInterval(pump, 500);
console.log(`[snapshot-daemon] watching ${QUEUE} (concurrency ${CONCURRENCY})`);
