'use strict';

// Small questions asked of values that come from outside (the settings file, a page, a helper
// program). No Electron in here.

const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// A scene, palette or wallpaper id.
const isName = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const entriesOf = (v) => Object.entries(v).filter(([k]) => k !== '__proto__');
const inRange = (min, max) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const oneOf = (...list) => (v) => list.includes(v);

// Text for a label: no control characters, trimmed, at most `max` characters. '' for anything else.
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, max) : '');

module.exports = { isPlain, isName, entriesOf, inRange, oneOf, cleanText };
