// The creator guide: Markdown to HTML for the subset the guides use, and the pages written to disk.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { markdownToHtml, buildGuide } = require('../../src/main/guide');

const ROOT = path.join(__dirname, '..', '..');
const html = (md, options) => markdownToHtml(md, options).replace(/\n/g, '');

test('headings get ids, and repeated titles get different ones', () => {
  const headings = [];
  assert.equal(html('# Making a wallpaper\n\n## Options\n\n### Options', { headings }),
    '<h1 id="making-a-wallpaper">Making a wallpaper</h1><h2 id="options">Options</h2><h3 id="options-2">Options</h3>');
  assert.deepEqual(headings.map((h) => [h.level, h.id, h.text]), [[1, 'making-a-wallpaper', 'Making a wallpaper'], [2, 'options', 'Options'], [3, 'options-2', 'Options']]);
});

test('paragraphs join their lines; bold, italic and code are marked up', () => {
  assert.equal(html('Open the **settings window**\nand use *Add wallpaper* or `Ctrl+V`.'),
    '<p>Open the <strong>settings window</strong> and use <em>Add wallpaper</em> or <code>Ctrl+V</code>.</p>');
});

test('text from a guide can never become markup', () => {
  assert.equal(html('Use <video> & "quotes" <script>alert(1)</script>'),
    '<p>Use &lt;video&gt; &amp; &quot;quotes&quot; &lt;script&gt;alert(1)&lt;/script&gt;</p>');
  assert.equal(html('`<head>` and `a*b*c` and `**not bold**`'), '<p><code>&lt;head&gt;</code> and <code>a*b*c</code> and <code>**not bold**</code></p>');
});

test('fenced code keeps its text exactly', () => {
  assert.equal(markdownToHtml('```json\n{ "name": "<x>",\n  "a": [1, 2] }\n```\nafter'),
    '<pre><code>{ &quot;name&quot;: &quot;&lt;x&gt;&quot;,\n  &quot;a&quot;: [1, 2] }</code></pre>\n<p>after</p>');
  assert.equal(markdownToHtml('```\n# not a heading\n- not a list\n```'), '<pre><code># not a heading\n- not a list</code></pre>');
});

test('tables: header, alignment, empty cells, pipes inside code', () => {
  const out = html('| Layer | Picture | |\n| --- | :---: | ---: |\n| `idle` | mouth closed | required |\n| `a|b` | x |\n');
  assert.equal(out, '<div class="table"><table><thead><tr><th>Layer</th><th style="text-align:center">Picture</th><th style="text-align:right"></th></tr></thead>'
    + '<tbody><tr><td><code>idle</code></td><td style="text-align:center">mouth closed</td><td style="text-align:right">required</td></tr>'
    + '<tr><td><code>a|b</code></td><td style="text-align:center">x</td><td style="text-align:right"></td></tr></tbody></table></div>');
});

test('lists: bullets, numbers, nesting, wrapped lines, check boxes', () => {
  assert.equal(html('- one\n- two\n  wrapped\n- three'), '<ul><li>one</li><li>two wrapped</li><li>three</li></ul>');
  assert.equal(html('1. first\n2. second'), '<ol><li>first</li><li>second</li></ol>');
  assert.equal(html('- parent\n  - child a\n  - child b\n- next'), '<ul><li>parent<ul><li>child a</li><li>child b</li></ul></li><li>next</li></ul>');
  assert.equal(html('- [ ] todo\n- [x] done'), '<ul><li>☐ todo</li><li>☑ done</li></ul>');
  assert.equal(html('Intro:\n- a\n- b\n\nAfter'), '<p>Intro:</p><ul><li>a</li><li>b</li></ul><p>After</p>');
});

test('quotes and rules', () => {
  assert.equal(html('> a note\n> on two lines\n\n---\n\ntext'), '<blockquote><p>a note on two lines</p></blockquote><hr><p>text</p>');
});

test('links: guide pages are rewritten, the web is kept, anything else is plain text', () => {
  const link = (href) => (href === 'SCENE-API.md' ? 'scene-api.html' : href);
  assert.equal(html('[the API](SCENE-API.md) and [three.js](https://threejs.org/docs/) and [top](#adding-a-wallpaper)', { link }),
    '<p><a href="scene-api.html">the API</a> and <a href="https://threejs.org/docs/">three.js</a> and <a href="#adding-a-wallpaper">top</a></p>');
  assert.equal(html('[run](javascript:alert(1)) [file](file:///C:/Windows/win.ini)'), '<p>run) file</p>');
});

test('odd input ends: unclosed fence, a lone marker, Windows line ends', () => {
  assert.equal(markdownToHtml('```\nnever closed'), '<pre><code>never closed</code></pre>');
  assert.equal(html('#\n\n-\n\n|'), '<p>#</p><p>-</p><p>|</p>');
  assert.equal(html('## Title\r\n\r\ntext\r\nmore'), '<h2 id="title">Title</h2><p>text more</p>');
  assert.equal(markdownToHtml(''), '');
});

test('the real guides become standalone pages next to the example scene', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'machina-guide-'));
  const logo = fs.readFileSync(path.join(ROOT, 'assets', 'logo.svg'), 'utf8');
  const first = buildGuide({ docsDir: path.join(ROOT, 'docs'), outDir: out, logo, version: '1.2.0' });
  assert.equal(first, path.join(out, 'creator-guide.html'));
  assert.deepEqual(fs.readdirSync(out).sort(), ['creator-guide.html', 'example-scene', 'scene-api.html']);
  assert.ok(fs.existsSync(path.join(out, 'example-scene', 'index.js')));

  const page = fs.readFileSync(first, 'utf8');
  assert.ok(page.startsWith('<!doctype html>'));
  assert.ok(page.includes('<h1 id="adding-and-making-machina-wallpapers">'));
  assert.ok(page.includes('href="scene-api.html"'), 'the link to SCENE-API.md points at its page');
  assert.ok(page.includes(Buffer.from(logo).toString('base64')), 'the logo is the file as it is');
  // Standalone and offline: no scripts, nothing loaded from anywhere.
  assert.equal(/<script|<link|src="(?!data:)|url\(|@import/i.test(page), false);
  // Buyer-facing: no build commands.
  assert.equal(/npm (run|install|start)/.test(page), false);
  // Every block of the source made it: no Markdown syntax left in the text.
  const text = page.slice(page.indexOf('<main>')).replace(/<pre>[\s\S]*?<\/pre>/g, '').replace(/<code>[\s\S]*?<\/code>/g, '');
  assert.equal(/^\s*(#{1,6} |\|.*\||```)/m.test(text), false);
  assert.equal(/\*\*[^*]+\*\*/.test(text), false);

  const api = fs.readFileSync(path.join(out, 'scene-api.html'), 'utf8');
  assert.ok(api.includes('aria-current="page">3D scene API</a>'));
  fs.rmSync(out, { recursive: true, force: true });
});

test('a missing guide is an error to report, not a blank page', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'machina-guide-'));
  assert.throws(() => buildGuide({ docsDir: empty, outDir: path.join(empty, 'out') }), /guide is missing/);
  fs.rmSync(empty, { recursive: true, force: true });
});
