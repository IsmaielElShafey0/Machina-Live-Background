// machina-web:// pages: where the bridge script is injected, and that a wallpaper's files stay
// inside its folder.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { withBridge, wallpaperFile, WEB_POLICY } = require('../../src/main/protocol');

const TAG = '<script src="/__machina__/bridge.js"></script>';
// What comes before the bridge tag in the served page; the rest of the page must be untouched.
const injected = (html) => {
  const out = withBridge(html);
  const at = out.indexOf(TAG);
  assert.notEqual(at, -1, 'the bridge tag is there');
  assert.equal(out.indexOf(TAG, at + 1), -1, 'once');
  assert.equal(out.slice(0, at) + out.slice(at + TAG.length), html, 'nothing else changed');
  return out.slice(0, at);
};

test('plain <head>: the bridge is its first child', () => {
  assert.equal(injected('<!doctype html><html><head><title>x</title></head><body></body></html>'), '<!doctype html><html><head>');
});

test('<head> with attributes (the lost-backslash bug: it never matched)', () => {
  assert.equal(injected('<!DOCTYPE html>\n<html lang="en">\n<head data-x="1" class="a b">\n<meta charset="utf-8">'), '<!DOCTYPE html>\n<html lang="en">\n<head data-x="1" class="a b">');
  assert.equal(injected('<HTML><HEAD\n  profile="x">'), '<HTML><HEAD\n  profile="x">');
});

test('no <head>: right after <html ...>', () => {
  assert.equal(injected('<!doctype html><html lang="en"><body><canvas></canvas></body></html>'), '<!doctype html><html lang="en">');
  assert.equal(injected('<html\n\tlang="ja">\n<body>'), '<html\n\tlang="ja">\n');
});

test('no <html> either: after the doctype, so the page stays in standards mode', () => {
  assert.equal(injected('<!doctype html><canvas id="c"></canvas>'), '<!doctype html>');
  assert.equal(injected('\n  <!DOCTYPE html>\n<canvas></canvas>'), '\n  <!DOCTYPE html>\n', 'a blank line before the doctype used to put the script first');
  const strict = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">';
  assert.equal(injected(`${strict}<p>`), strict);
});

test('comments and a byte order mark before the tags are stepped over', () => {
  assert.equal(injected('<!-- made with love -->\n<!doctype html>\n<!-- v2 --><html><head><style>'), '<!-- made with love -->\n<!doctype html>\n<!-- v2 --><html><head>');
  const bom = String.fromCharCode(0xfeff);
  assert.equal(injected(`${bom}<!doctype html><html><head>`), `${bom}<!doctype html><html><head>`);
});

test('a bare fragment gets the bridge first', () => {
  assert.equal(injected('<canvas></canvas><script>draw()</script>'), '');
  assert.equal(injected(''), '');
});

test('"<head>" inside a script is text, not the tag', () => {
  const page = '<!doctype html><body><script>var s = "<head>"; document.write("<html lang=x>");</script></body>';
  assert.equal(injected(page), '<!doctype html>');
});

test('tags that only start like head or html are not them', () => {
  assert.equal(injected('<!doctype html><header>Title</header>'), '<!doctype html>');
  assert.equal(injected('<htmlx><headline>'), '');
});

test('a huge unclosed comment does not stall the server', () => {
  const page = `<!doctype html><!-- ${'x'.repeat(2e6)}`;
  const t = Date.now();
  assert.equal(injected(page), '<!doctype html>');
  assert.ok(Date.now() - t < 500);
});

test('the web policy keeps pages offline', () => {
  assert.ok(WEB_POLICY.includes("default-src 'self'"));
  assert.ok(WEB_POLICY.includes("connect-src 'self' data: blob:"));
  assert.equal(/https?:|\*/.test(WEB_POLICY), false);
});

test("a wallpaper's files: inside its folder only, by name or through a link", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machina-protocol-'));
  const dir = path.join(root, 'wallpaper');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(dir, 'index.html'), 'x');
  fs.writeFileSync(path.join(dir, 'js', 'app.js'), 'x');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');

  assert.equal(await wallpaperFile(dir, 'index.html'), path.join(dir, 'index.html'));
  assert.equal(await wallpaperFile(dir, 'js/app.js'), path.join(dir, 'js', 'app.js'));
  assert.equal(await wallpaperFile(dir, 'missing.png'), path.join(dir, 'missing.png'), 'a missing file is left for the 404');
  assert.equal(await wallpaperFile(dir, '../outside/secret.txt'), null);
  assert.equal(await wallpaperFile(dir, ['..', 'outside', 'secret.txt'].join(path.sep)), null);
  assert.equal(await wallpaperFile(dir, path.join(outside, 'secret.txt')), null, 'an absolute path');

  // A junction inside the wallpaper folder that points out of it (needs no admin rights on Windows).
  fs.symlinkSync(outside, path.join(dir, 'link'), 'junction');
  assert.equal(await wallpaperFile(dir, 'link/secret.txt'), null);
  // A junction that stays inside is fine.
  fs.symlinkSync(path.join(dir, 'js'), path.join(dir, 'scripts'), 'junction');
  assert.equal(await wallpaperFile(dir, 'scripts/app.js'), path.join(dir, 'scripts', 'app.js'));
  fs.rmSync(root, { recursive: true, force: true });
});
