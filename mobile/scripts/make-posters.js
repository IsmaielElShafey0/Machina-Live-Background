// Portrait posters of every world in every color set, for the Android live wallpaper to show the
// moment it appears, while the world itself builds (seconds on a phone). They are frames of the
// desktop renderer, made with the desktop app's own snapshot tool (scripts/snapshot.js) at a
// phone's shape, so they show exactly what the wallpaper will draw a moment later.
//   node scripts/make-posters.js [--worlds=oni,abyss] [--size=1080x2400] [--width=540]
// Writes web/posters/<world>-<palette>.jpg (ImageMagick's `magick` turns the PNGs into JPEGs).
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const MOBILE = path.join(__dirname, '..');
const ROOT = path.join(MOBILE, '..');
const OUT = path.join(MOBILE, 'web', 'posters');
const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const scenesDir = path.join(ROOT, 'src', 'renderer', 'scenes');
const all = fs.readdirSync(scenesDir).filter((id) => fs.existsSync(path.join(scenesDir, id, 'scene.json')));
const only = arg('worlds', '');
const worlds = only ? only.split(',') : all;
const size = arg('size', '1080x2400');
const width = arg('width', '540');
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'machina-posters-'));
fs.mkdirSync(OUT, { recursive: true });

for (const id of worlds) {
  const meta = JSON.parse(fs.readFileSync(path.join(scenesDir, id, 'scene.json'), 'utf8'));
  if (meta.hidden) continue;
  for (const p of meta.palettes) {
    const png = path.join(tmp, `${id}-${p.id}.png`);
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'snapshot.js'), `--scene=${id}`, `--palette=${p.id}`, `--size=${size}`, `--width=${width}`, '--quality=battery', '--nohud', `--out=${png}`], { cwd: ROOT, encoding: 'utf8' });
    if (run.status !== 0 || !fs.existsSync(png)) {
      console.error(`make-posters: ${id}/${p.id} failed\n${(run.stderr || run.stdout || '').slice(-800)}`);
      process.exitCode = 1;
      continue;
    }
    const jpg = path.join(OUT, `${id}-${p.id}.jpg`);
    execFileSync('magick', [png, '-strip', '-quality', '80', jpg]);
    console.log(`make-posters: ${path.relative(MOBILE, jpg)} (${Math.round(fs.statSync(jpg).size / 1024)} KB)`);
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
