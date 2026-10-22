#!/usr/bin/env node
// Same options as scripts/snapshot.js, but renders through the snapshot service
// (scripts/snapshot-daemon.js), for environments that cannot launch Electron directly.
//
//   node scripts/request-snapshot.js --scene=<id> [--palette=<id>] [--view=open,close] [--at=3.4]
//                                    [--out=shots/<id>/name.png|.jpg] [--nohud]
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const QUEUE = path.join(ROOT, '.snapshots', 'queue');
const args = process.argv.slice(2);
const get = (k) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || undefined;

const scene = get('scene') || 'machina';
const view = get('view');
const req = {
  scene,
  palette: get('palette'),
  view,
  at: get('at'),
  nohud: args.includes('--nohud'),
  out: get('out') || path.join('shots', scene, `${scene}${view ? '-' + view.replace(/,/g, '-') : ''}.png`),
};

fs.mkdirSync(QUEUE, { recursive: true });
const id = `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
const tmp = path.join(QUEUE, `${id}.tmp`);
fs.writeFileSync(tmp, JSON.stringify(req));
fs.renameSync(tmp, path.join(QUEUE, `${id}.json`));

const done = path.join(QUEUE, `${id}.done.json`);
const started = Date.now();
const timer = setInterval(() => {
  if (fs.existsSync(done)) {
    clearInterval(timer);
    const res = JSON.parse(fs.readFileSync(done, 'utf8'));
    fs.rmSync(done, { force: true });
    for (const l of res.log || []) console.log(l);
    if (res.ok) console.log(`saved ${path.resolve(ROOT, res.out)}`);
    else console.log(`FAILED: ${res.error || 'see log above'}`);
    process.exit(res.ok ? 0 : 1);
  }
  if (Date.now() - started > 240000) {
    clearInterval(timer);
    console.log('FAILED: snapshot service did not answer within 4 minutes (is scripts/snapshot-daemon.js running?)');
    process.exit(2);
  }
}, 400);
