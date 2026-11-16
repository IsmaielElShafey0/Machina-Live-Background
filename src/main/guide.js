'use strict';

// The creator guide as web pages. The guides are written in Markdown (docs/WALLPAPERS.md,
// docs/SCENE-API.md), which a stock Windows PC has no program for: "Creator guide" would end in the
// "choose an app" dialog. So they are turned into standalone HTML files in <userData>/guide/, next
// to a copy of the example scene, and opened in the browser. The pages load nothing: styles and the
// logo are inline.
//
// The converter covers the Markdown the guides use (headings, paragraphs, lists, tables, fenced
// code, quotes, rules, links, bold, italic, code) and escapes everything else, so no text from a
// guide can become markup. No Electron in here, so scripts/tests can load it.

const fs = require('fs');
const path = require('path');

const PAGES = [
  { source: 'WALLPAPERS.md', file: 'creator-guide.html', label: 'Adding and making wallpapers' },
  { source: 'SCENE-API.md', file: 'scene-api.html', label: '3D scene API' },
];

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const slugOf = (text) => text.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'section';

// Links stay inside the guide or go to the web; anything else (file:, javascript:) is dropped.
function safeHref(href, link) {
  const mapped = link(href);
  return /^(https?:|mailto:|#)/i.test(mapped) || !/^[a-z][a-z0-9+.-]*:/i.test(mapped) ? mapped : null;
}

// Bold, italic, code and links within one block of text.
function inline(text, link) {
  const codes = [];
  let s = text.replace(/(`+)(.+?)\1(?!`)/g, (_m, _ticks, code) => `\u0000${codes.push(code.trim()) - 1}\u0000`);
  s = escapeHtml(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
    const to = safeHref(href.replace(/&amp;/g, '&'), link);
    return to === null ? label : `<a href="${escapeHtml(to)}">${label}</a>`;
  });
  s = s.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '<em>$1</em>');
  s = s.replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => `<code>${escapeHtml(codes[Number(i)])}</code>`);
}

// A table row's cells. Pipes inside `code` or written as \| belong to the cell.
function cells(row) {
  const out = [];
  let cell = '', code = false;
  const body = row.trim().replace(/^\|/, '').replace(/\|\s*$/, '');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && body[i + 1] === '|') { cell += '|'; i++; }
    else if (c === '`') { code = !code; cell += c; }
    else if (c === '|' && !code) { out.push(cell.trim()); cell = ''; }
    else cell += c;
  }
  out.push(cell.trim());
  return out;
}

const FENCE = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const blank = (line) => /^\s*$/.test(line);
const indentOf = (line) => /^\s*/.exec(line)[0].length;

// Markdown → HTML (the body only). link(href) may rewrite a link's target. headings, when given,
// collects { level, id, html, text } for a table of contents and the page title.
function markdownToHtml(md, { link = (href) => href, headings = [] } = {}) {
  const used = new Set();
  const blocks = (lines) => {
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;
      if (blank(line)) { i++; continue; }

      if ((m = FENCE.exec(line))) {
        const code = [];
        i++;
        while (i < lines.length && !(FENCE.test(lines[i]) && lines[i].trim().startsWith(m[1]))) code.push(lines[i++]);
        i++;
        out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        continue;
      }

      if ((m = HEADING.exec(line))) {
        const html = inline(m[2], link);
        let id = slugOf(html);
        for (let n = 2; used.has(id); n++) id = `${slugOf(html)}-${n}`;
        used.add(id);
        headings.push({ level: m[1].length, id, html, text: m[2].replace(/[`*]/g, '') });
        out.push(`<h${m[1].length} id="${id}">${html}</h${m[1].length}>`);
        i++;
        continue;
      }

      if (RULE.test(line)) { out.push('<hr>'); i++; continue; }

      if (line.includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && DIVIDER.test(lines[i + 1])) {
        const head = cells(line);
        const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
        const cell = (tag, text, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(text, link)}</${tag}>`;
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].includes('|') && !blank(lines[i])) rows.push(cells(lines[i++]));
        out.push(`<div class="table"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${
          rows.map((r) => `<tr>${head.map((_h, k) => cell('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }

      if (QUOTE.test(line)) {
        const inner = [];
        while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])[1]);
        out.push(`<blockquote>${blocks(inner)}</blockquote>`);
        continue;
      }

      if ((m = ITEM.exec(line))) {
        const base = m[1].length;
        const ordered = /\d/.test(m[2]);
        const items = [];
        while (i < lines.length) {
          const it = ITEM.exec(lines[i]);
          if (it && it[1].length <= base + 1 && /\d/.test(it[2]) === ordered) {
            items.push([it[3]]);
            i++;
          } else if (blank(lines[i]) ? i + 1 < lines.length && !blank(lines[i + 1]) && indentOf(lines[i + 1]) > base : indentOf(lines[i]) > base) {
            // More of the same item: a wrapped line, a nested list, or a second paragraph.
            items[items.length - 1].push(lines[i].slice(Math.min(indentOf(lines[i]), base + 2)));
            i++;
          } else {
            break;
          }
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}>${items.map((item) => {
          const box = /^\[([ xX])\]\s+(.*)$/.exec(item[0]);
          if (box) item[0] = `${box[1] === ' ' ? '☐' : '☑'} ${box[2]}`;
          const html = blocks(item);
          // An item with one paragraph (and maybe a nested list) reads as a plain line.
          return `<li>${html.split('<p>').length === 2 ? html.replace(/^<p>([\s\S]*?)<\/p>/, '$1') : html}</li>`;
        }).join('')}</${tag}>`);
        continue;
      }

      // Anything else is a paragraph, up to the next blank line or block.
      const para = [lines[i++].trim()];
      while (i < lines.length && !blank(lines[i]) && ![FENCE, HEADING, RULE, QUOTE, ITEM].some((re) => re.test(lines[i]))) para.push(lines[i++].trim());
      out.push(`<p>${inline(para.join(' '), link)}</p>`);
    }
    return out.join('\n');
  };
  return blocks(String(md).replace(/^\u{FEFF}/u, '').replace(/\r\n?/g, '\n').split('\n'));
}

const STYLE = `
:root { color-scheme: dark; --bg: #0a0b14; --panel: #11131f; --line: #262a44; --text: #e6e9f7; --muted: #a3a9c9; --link: #7fd8ff; --code: #151829; }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; scroll-padding-top: 84px; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.65 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
header { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 28px; padding: 14px 32px; background: #000; border-bottom: 1px solid var(--line); }
.brand { display: flex; align-items: center; gap: 14px; }
.brand img { height: 34px; display: block; }
.brand span { font: 600 15px/1 Bahnschrift, "Segoe UI", sans-serif; letter-spacing: 0.34em; color: #fff; }
header nav { display: flex; gap: 6px; flex-wrap: wrap; }
header nav a { padding: 7px 14px; border-radius: 8px; color: var(--muted); text-decoration: none; font-size: 14px; }
header nav a:hover { color: var(--text); background: var(--panel); }
header nav a[aria-current] { color: #fff; background: var(--panel); box-shadow: inset 0 0 0 1px var(--line); }
.page { display: grid; grid-template-columns: 250px minmax(0, 820px); gap: 56px; max-width: 1200px; margin: 0 auto; padding: 40px 32px 96px; }
.toc { position: sticky; top: 100px; align-self: start; max-height: calc(100vh - 130px); overflow: auto; font-size: 14px; }
.toc p { margin: 0 0 10px; color: var(--muted); font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; }
.toc a { display: block; padding: 5px 0 5px 14px; border-left: 2px solid var(--line); color: var(--muted); text-decoration: none; }
.toc a.sub { padding-left: 28px; font-size: 13px; }
.toc a:hover { color: var(--text); border-left-color: var(--link); }
h1 { margin: 0 0 20px; font-size: 34px; line-height: 1.2; letter-spacing: -0.01em; }
h2 { margin: 56px 0 14px; padding-top: 28px; border-top: 1px solid var(--line); font-size: 25px; line-height: 1.3; }
h3 { margin: 36px 0 10px; font-size: 19px; }
h4 { margin: 28px 0 8px; font-size: 16px; }
p, ul, ol { margin: 0 0 16px; }
ul, ol { padding-left: 24px; }
li { margin: 6px 0; }
li > ul, li > ol { margin: 6px 0 0; }
a { color: var(--link); }
strong { color: #fff; }
hr { border: 0; border-top: 1px solid var(--line); margin: 36px 0; }
blockquote { margin: 0 0 16px; padding: 4px 18px; border-left: 3px solid var(--line); color: var(--muted); }
code { padding: 2px 6px; border-radius: 5px; background: var(--code); font: 0.88em "Cascadia Mono", Consolas, monospace; overflow-wrap: anywhere; }
pre { margin: 0 0 20px; padding: 16px 18px; border: 1px solid var(--line); border-radius: 10px; background: var(--code); overflow: auto; line-height: 1.5; }
pre code { padding: 0; background: none; font-size: 13.5px; overflow-wrap: normal; }
.table { margin: 0 0 20px; overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; }
table { width: 100%; border-collapse: collapse; font-size: 14.5px; }
th, td { padding: 10px 14px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
th { background: var(--panel); color: var(--muted); font-weight: 600; white-space: nowrap; }
td:first-child code { white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
footer { max-width: 1200px; margin: 0 auto; padding: 24px 32px 48px; color: var(--muted); font-size: 13px; }
@media (max-width: 900px) { .page { grid-template-columns: minmax(0, 1fr); gap: 0; padding: 28px 20px 72px; } .toc { display: none; } header { padding: 12px 20px; gap: 14px; } }
@media print { :root { color-scheme: light; --bg: #fff; --panel: #f3f4f8; --line: #d5d8e4; --text: #111; --muted: #555; --link: #0b57d0; --code: #f3f4f8; } strong { color: #000; } header, .toc { display: none; } .page { display: block; padding: 0; } }
`;

// One guide page: the black header with the logo and the other pages, a table of contents, the text.
function renderPage({ title, body, headings, pages, current, logo, version }) {
  const toc = headings.filter((h) => h.level === 2 || h.level === 3)
    .map((h) => `<a${h.level === 3 ? ' class="sub"' : ''} href="#${h.id}">${h.html.replace(/<\/?(a|code)[^>]*>/g, '')}</a>`).join('\n');
  const nav = pages.map((p) => `<a href="${p.file}"${p.file === current ? ' aria-current="page"' : ''}>${escapeHtml(p.label)}</a>`).join('');
  const mark = logo ? `<img alt="" src="data:image/svg+xml;base64,${Buffer.from(logo).toString('base64')}">` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<header><div class="brand">${mark}<span>MACHINA</span></div><nav>${nav}</nav></header>
<div class="page">
<aside class="toc"><p>On this page</p>
${toc}
</aside>
<main>
${body}
</main>
</div>
<footer>Machina${version ? ` ${escapeHtml(version)}` : ''} creator guide. This page is a file on your PC; Machina works offline.</footer>
</body>
</html>
`;
}

// Writes the guide into outDir and returns the path of its first page.
//   docsDir  where WALLPAPERS.md, SCENE-API.md and example-scene/ are
//   logo     the text of assets/logo.svg, shown as it is on the black header
function buildGuide({ docsDir, outDir, logo = '', version = '' }) {
  const pages = PAGES.filter((p) => fs.existsSync(path.join(docsDir, p.source)));
  if (!pages.length) throw new Error(`the guide is missing from ${docsDir}`);
  const link = (href) => {
    const [target, anchor] = href.split('#');
    const page = pages.find((p) => p.source.toLowerCase() === target.replace(/^\.\//, '').toLowerCase());
    return page ? page.file + (anchor ? `#${anchor}` : '') : href;
  };
  fs.mkdirSync(outDir, { recursive: true });
  for (const page of pages) {
    const headings = [];
    const body = markdownToHtml(fs.readFileSync(path.join(docsDir, page.source), 'utf8'), { link, headings });
    const title = (headings.find((h) => h.level === 1) || { text: page.label }).text;
    fs.writeFileSync(path.join(outDir, page.file), renderPage({ title: `${title} · Machina`, body, headings, pages, current: page.file, logo, version }));
  }
  // "example-scene next to this guide": a copy creators can open and change (the installed one sits
  // in the program folder).
  const example = path.join(docsDir, 'example-scene');
  if (fs.existsSync(example)) fs.cpSync(example, path.join(outDir, 'example-scene'), { recursive: true, force: true });
  return path.join(outDir, pages[0].file);
}

module.exports = { markdownToHtml, buildGuide, PAGES };
