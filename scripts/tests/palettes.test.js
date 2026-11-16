// Custom palettes: validation, the cap, and what the wallpaper page gets for one.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const palettes = require('../../src/main/palettes');

const anime = {
  id: 'anime', type: 'scene', defaultPalette: 'sakura',
  palettes: [
    { id: 'night', name: 'Night', primary: '#111111', secondary: '#222222', accent: '#333333', skin: '#ffe0d0', hair: '#201030' },
    { id: 'sakura', name: 'Sakura', primary: '#ff88aa', secondary: '#88ffee', accent: '#ffffff', skin: '#ffd8c8', hair: '#ff66aa' },
  ],
};
const draft = { name: 'Mine', base: 'night', primary: '#0AF', secondary: '#00FF00', accent: '#123456' };

test('hex colours: #rgb and #rrggbb only, stored lowercase and long', () => {
  assert.equal(palettes.hex('#0AF'), '#00aaff');
  assert.equal(palettes.hex('#00AAff'), '#00aaff');
  for (const bad of ['0af', '#0af0', '#gggggg', 'red', 'rgb(0,0,0)', '', null, 7, '#00aaff; x']) assert.equal(palettes.hex(bad), null, String(bad));
});

test('saving: a new palette gets the next free id, an existing one is replaced', () => {
  const first = palettes.save(anime, [], draft);
  assert.equal(first.id, 'custom-1');
  assert.deepEqual(first.list, [{ id: 'custom-1', name: 'Mine', base: 'night', primary: '#00aaff', secondary: '#00ff00', accent: '#123456' }]);
  const second = palettes.save(anime, first.list, { ...draft, name: 'Other' });
  assert.equal(second.id, 'custom-2');
  const edited = palettes.save(anime, second.list, { ...draft, id: 'custom-1', name: 'Renamed', accent: '#fff' });
  assert.deepEqual(edited.list.map((p) => [p.id, p.name, p.accent]), [['custom-1', 'Renamed', '#ffffff'], ['custom-2', 'Other', '#123456']]);
  // A hole left by a deleted palette is filled; an id the scene itself uses is skipped.
  assert.equal(palettes.save(anime, edited.list.slice(1), draft).id, 'custom-1');
  const clash = { ...anime, palettes: [...anime.palettes, { id: 'custom-1', name: 'Scene own', primary: '#000', secondary: '#000', accent: '#000' }] };
  assert.equal(palettes.save(clash, [], draft).id, 'custom-2');
});

test('saving is refused for bad colours, unknown ids, a full list and web wallpapers', () => {
  assert.equal(palettes.save(anime, [], { ...draft, primary: 'blue' }), null);
  assert.equal(palettes.save(anime, [], { ...draft, accent: undefined }), null);
  assert.equal(palettes.save(anime, [], { ...draft, id: 'custom-9' }), null, 'an id that is not in the list');
  assert.equal(palettes.save(anime, [], { ...draft, id: 'sakura' }), null, "one of the scene's own");
  assert.equal(palettes.save(anime, [], 'x'), null);
  let list = [];
  for (let i = 0; i < palettes.MAX_CUSTOM; i++) list = palettes.save(anime, list, draft).list;
  assert.equal(list.length, palettes.MAX_CUSTOM);
  assert.equal(palettes.save(anime, list, draft), null, 'the list is full');
  assert.notEqual(palettes.save(anime, list, { ...draft, id: 'custom-3', name: 'Still editable' }), null);
  assert.equal(palettes.save({ ...anime, type: 'web' }, [], draft), null);
  assert.equal(palettes.save({ ...anime, type: 'broken' }, [], draft), null);
});

test('names are tidied and a base the scene does not have is dropped', () => {
  const saved = palettes.save(anime, [], { ...draft, name: `  A\u0007 name ${'x'.repeat(80)}`, base: 'gone' }).list[0];
  assert.equal(saved.name.length, 40);
  assert.equal(saved.name.startsWith('A  name'), true);
  assert.equal(saved.base, '');
  assert.equal(palettes.save(anime, [], { ...draft, name: '' }).list[0].name, 'Custom');
});

test('the page gets the base palette with three colours replaced: skin and hair survive', () => {
  const { list } = palettes.save(anime, [], draft);
  assert.deepEqual(palettes.resolve(anime, 'custom-1', list), {
    id: 'custom-1', name: 'Mine', primary: '#00aaff', secondary: '#00ff00', accent: '#123456', skin: '#ffe0d0', hair: '#201030',
  });
  // Without a base (or with one that is gone) the scene's default palette lends the rest.
  const loose = palettes.resolve(anime, 'custom-1', [{ ...list[0], base: '' }]);
  assert.deepEqual([loose.skin, loose.hair, loose.primary], ['#ffd8c8', '#ff66aa', '#00aaff']);
});

test('resolve: own palettes first, then custom, then the default', () => {
  const { list } = palettes.save(anime, [], draft);
  assert.equal(palettes.resolve(anime, 'night', list), anime.palettes[0]);
  assert.equal(palettes.resolve(anime, 'custom-7', list).id, 'sakura', 'a deleted custom palette');
  assert.equal(palettes.resolve(anime, undefined).id, 'sakura');
  assert.equal(palettes.resolve({ ...anime, defaultPalette: 'gone' }, 'nope').id, 'night');
});

test('preview: the same mix, nothing stored, refused like a save', () => {
  const p = palettes.preview(anime, draft);
  assert.deepEqual([p.id, p.primary, p.skin], ['custom-preview', '#00aaff', '#ffe0d0']);
  assert.equal(palettes.preview(anime, { ...draft, secondary: '#12' }), null);
  assert.equal(palettes.preview({ ...anime, type: 'web' }, draft), null);
  assert.equal(palettes.preview(anime, null), null);
});

test('the settings file: bad entries, duplicates and the overflow are dropped', () => {
  const good = { id: 'custom-1', name: 'A', base: '', primary: '#000000', secondary: '#111111', accent: '#222222' };
  const many = Array.from({ length: 20 }, (_, i) => ({ ...good, id: `custom-${i + 1}` }));
  const cleaned = palettes.cleanCustomPalettes(JSON.parse(JSON.stringify({
    anime: [good, { ...good, name: 'duplicate id' }, { ...good, id: 'custom-0' }, { ...good, id: 'custom-2', primary: 'x' }, 'text'],
    oni: many,
    empty: [],
    bad: { id: 'custom-1' },
  })));
  assert.deepEqual(cleaned.anime, [good]);
  assert.equal(cleaned.oni.length, palettes.MAX_CUSTOM);
  assert.deepEqual(Object.keys(cleaned), ['anime', 'oni']);
  assert.equal(palettes.cleanCustomPalettes([]), undefined);
});
