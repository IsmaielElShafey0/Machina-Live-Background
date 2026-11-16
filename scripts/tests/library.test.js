// Adding wallpapers: the move into the library survives a file that Windows holds for a moment,
// and failures are reported in plain words.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Library, ImportError, describeError, reasonOf, renameWhenFree } = require('../../src/main/library');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'machina-library-'));
const held = (code) => Object.assign(new Error(`${code}: operation not permitted, rename 'C:\\a' -> 'C:\\b'`), { code });

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('a move that Windows refuses at first is tried again', async () => {
  let calls = 0;
  const rename = async () => { if (++calls < 3) throw held('EPERM'); };
  await renameWhenFree('a', 'b', { rename, wait: 1 });
  assert.equal(calls, 3);
});

test('EBUSY and EACCES are waited out too; other errors are not retried', async () => {
  for (const code of ['EBUSY', 'EACCES']) {
    let calls = 0;
    await renameWhenFree('a', 'b', { rename: async () => { if (++calls < 2) throw held(code); }, wait: 1 });
    assert.equal(calls, 2, code);
  }
  let calls = 0;
  await assert.rejects(renameWhenFree('a', 'b', { rename: async () => { calls++; throw held('ENOSPC'); }, wait: 1 }), { code: 'ENOSPC' });
  assert.equal(calls, 1);
});

test('a file that stays held is reported after the last try', async () => {
  let calls = 0;
  await assert.rejects(renameWhenFree('a', 'b', { rename: async () => { calls++; throw held('EBUSY'); }, tries: 4, wait: 1 }), { code: 'EBUSY' });
  assert.equal(calls, 4);
});

test('failures are described for people, without paths or error codes', () => {
  const eperm = describeError(held('EPERM'));
  assert.equal(eperm, "Machina couldn't add it: Windows blocked the files (another program, often an antivirus scan, is using them; wait a moment and try again).");
  assert.equal(/EPERM|C:\\/.test(eperm), false);
  assert.equal(describeError(Object.assign(new Error('x'), { code: 'ENOSPC' })), "Machina couldn't add it: the disk is full.");
  assert.equal(describeError(new ImportError('This file is not a zip archive.')), 'This file is not a zip archive.', 'messages written for people pass through');
  assert.equal(describeError(new Error('Something odd.')), "Machina couldn't add it: Something odd.", 'one full stop');
  assert.equal(reasonOf(Object.assign(new Error('invalid stored block lengths'), { code: 'Z_DATA_ERROR' })), 'the archive is damaged');
});

test('adding a picture puts it in the library and leaves no staging folder', async () => {
  const root = tmp();
  const source = path.join(root, 'Sunset Beach.png');
  fs.writeFileSync(source, PNG);
  const library = new Library({ dir: path.join(root, 'library') });
  const added = await library.add(source);
  assert.deepEqual({ id: added.id, name: added.name, type: added.type }, { id: 'sunset-beach', name: 'Sunset Beach', type: 'image' });
  assert.deepEqual(fs.readdirSync(path.join(root, 'library')), ['sunset-beach']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'library', 'sunset-beach')).sort(), ['media.png', 'scene.json']);
  assert.equal(library.scan().find((m) => m.id === 'sunset-beach').type, 'image');
  fs.rmSync(root, { recursive: true, force: true });
});

test('the import succeeds when the move is refused twice (an antivirus scan of the new folder)', async () => {
  const root = tmp();
  const source = path.join(root, 'clip.png');
  fs.writeFileSync(source, PNG);
  const library = new Library({ dir: path.join(root, 'library') });
  const rename = fs.promises.rename;
  let refused = 0;
  fs.promises.rename = async (...a) => {
    if (refused < 2) { refused++; throw held('EPERM'); }
    return rename(...a);
  };
  try {
    const added = await library.add(source);
    assert.equal(added.id, 'clip');
    assert.equal(refused, 2);
    assert.deepEqual(fs.readdirSync(path.join(root, 'library')), ['clip'], 'the staging folder is gone only after the move');
  } finally {
    fs.promises.rename = rename;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('two imports of the same name at once get different ids', async () => {
  const root = tmp();
  const a = path.join(root, 'a', 'Rain.png');
  const b = path.join(root, 'b', 'Rain.png');
  for (const f of [a, b]) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, PNG);
  }
  const library = new Library({ dir: path.join(root, 'library') });
  const results = await Promise.all([library.add(a), library.add(b)]);
  assert.deepEqual(results.map((r) => r.id).sort(), ['rain', 'rain-2']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'library')).sort(), ['rain', 'rain-2']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a failed import cleans up after itself and says why', async () => {
  const root = tmp();
  const source = path.join(root, 'notes.txt');
  fs.writeFileSync(source, 'hello');
  const library = new Library({ dir: path.join(root, 'library') });
  await assert.rejects(library.add(source), (err) => err instanceof ImportError && /can't add notes\.txt/.test(err.message));
  assert.deepEqual(fs.readdirSync(path.join(root, 'library')), []);
  const fake = path.join(root, 'broken.machina');
  fs.writeFileSync(fake, 'this is not a zip');
  await assert.rejects(library.add(fake), (err) => err instanceof ImportError && err.message === 'This file is not a zip archive.');
  assert.deepEqual(fs.readdirSync(path.join(root, 'library')), []);
  fs.rmSync(root, { recursive: true, force: true });
});
