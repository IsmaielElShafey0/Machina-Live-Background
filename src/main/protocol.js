'use strict';

// Two custom schemes serve everything Machina's windows load.
//
//   machina://app/<path>        The app itself: src/, assets/ and three.js. The folder of an imported
//                               wallpaper appears at src/renderer/scenes/<id>/, so a scene made outside
//                               the app loads, and imports ../../core/…, exactly like a built-in one.
//   machina-web://<id>/<path>   A web wallpaper's own files, on an origin of its own (it runs in a
//                               sandboxed frame). Its pages get /__machina__/bridge.js, which speaks the
//                               Wallpaper Engine and Lively audio APIs, and a policy that keeps them
//                               offline.
//
// Video and audio answer byte-range requests, so <video> can stream, seek and loop large files.

const { protocol } = require('electron');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.apng': 'image/apng', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8', '.glsl': 'text/plain; charset=utf-8', '.frag': 'text/plain; charset=utf-8',
  '.vert': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.csv': 'text/csv',
};
const RANGED = /^(video|audio)\//;

// Only these parts of the app folder are reachable through machina://app (not the main process code).
const APP_PATHS = ['src/renderer/', 'src/settings/', 'src/probe/', 'assets/', 'node_modules/three/build/', 'node_modules/three/examples/jsm/'];

// Policy for web wallpaper pages: their own files, inline code and WebGL/wasm, nothing from the network.
const WEB_POLICY = [
  "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
  "connect-src 'self' data: blob:",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'machina', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
    { scheme: 'machina-web', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

const status = (code, text) => new Response(text || String(code), { status: code, headers: { 'Content-Type': 'text/plain' } });

// `rel` inside `base`, or null when it would leave it.
function inside(base, rel) {
  const full = path.resolve(base, rel);
  const root = path.resolve(base);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

async function serveFile(file, request, headers = {}) {
  let stat;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return status(404);
  }
  if (!stat.isFile()) return status(404);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const base = { 'Content-Type': type, 'Accept-Ranges': 'bytes', ...headers };
  const range = RANGED.test(type) && /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (range && (range[1] || range[2])) {
    const size = stat.size;
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...base, 'Content-Length': String(stat.size) } });
}

// The opening of an HTML page: doctype, comments, <html …>, <head …>, each optional, in that order.
const PAGE_OPENING = /^(?:\s|<!--[\s\S]*?-->|<!doctype[^>]*>)*(?:<html(?:\s[^>]*)?>)?(?:\s|<!--[\s\S]*?-->)*(?:<head(?:\s[^>]*)?>)?/i;

// Web wallpaper pages get the bridge script first thing in <head> (or right after <html> or the
// doctype when a page leaves those out, so it stays in standards mode). Only the page's opening is
// looked at: the text "<head>" further down, say inside a script, is not the tag.
function withBridge(html) {
  const tag = '<script src="/__machina__/bridge.js"></script>';
  const at = PAGE_OPENING.exec(html)[0].length;
  return html.slice(0, at) + tag + html.slice(at);
}

// The path of a request, decoded. null for a malformed escape ("%zz"), which would otherwise throw.
function pathOf(url) {
  try {
    return decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return null;
  }
}

// A wallpaper's file, or null when the path leaves its folder, by name ("../") or through a link:
// a junction or symbolic link inside a linked folder must not reach the rest of the disk.
async function wallpaperFile(dir, rel) {
  const file = inside(dir, rel);
  if (!file) return null;
  try {
    const [realDir, real] = await Promise.all([fs.promises.realpath(dir), fs.promises.realpath(file)]);
    return real === realDir || real.startsWith(realDir + path.sep) ? file : null;
  } catch {
    return file; // missing: serveFile answers 404
  }
}

// root: the app folder (may be inside app.asar). wallpaperDir(id): folder of an imported wallpaper, or
// null. bridge: path of the script web wallpapers get.
function handleProtocols({ root, wallpaperDir, bridge }) {
  protocol.handle('machina', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return status(404);
    const rel = pathOf(url);
    if (rel === null) return status(400);
    const scene = /^src\/renderer\/scenes\/([^/]+)\/(.+)$/.exec(rel);
    const dir = scene && wallpaperDir(scene[1]);
    if (dir) {
      const file = await wallpaperFile(dir, scene[2]);
      return file ? serveFile(file, request, { 'Cache-Control': 'no-cache' }) : status(403);
    }
    // Checked on the resolved path, so encoded "../" or backslashes can't step out of these folders.
    const file = inside(root, rel);
    if (!file || !APP_PATHS.some((p) => file.startsWith(path.resolve(root, p) + path.sep))) return status(403);
    return serveFile(file, request);
  });

  protocol.handle('machina-web', async (request) => {
    const url = new URL(request.url);
    const dir = wallpaperDir(url.host);
    if (!dir) return status(404);
    const rel = pathOf(url);
    if (rel === null) return status(400);
    // Every answer carries the policy, whatever the file type: an .svg or .xhtml opened as a document
    // (or a worker script) is held to the same rules as the .html pages.
    const headers = { 'Cache-Control': 'no-cache', 'Content-Security-Policy': WEB_POLICY };
    if (rel === '__machina__/bridge.js') return serveFile(bridge, request, headers);
    const file = await wallpaperFile(dir, rel || 'index.html');
    if (!file) return status(403);
    if (/\.html?$/i.test(file)) {
      let html;
      try {
        html = await fs.promises.readFile(file, 'utf8');
      } catch {
        return status(404);
      }
      return new Response(withBridge(html), { status: 200, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return serveFile(file, request, headers);
  });
}

module.exports = { registerSchemes, handleProtocols, withBridge, wallpaperFile, MIME, WEB_POLICY };
