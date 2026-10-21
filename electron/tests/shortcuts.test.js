'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  eventToShortcut,
  isReservedShortcut,
  normalizeShortcut,
  RESERVED_SHORTCUTS,
} = require('../core/shortcuts');

test('normalizes shortcuts and shares one reserved set across modules', () => {
  const labels = require('../core/labels');
  assert.equal(normalizeShortcut('control+alt+f2'), 'Ctrl+Alt+F2');
  assert.equal(normalizeShortcut('shift+1'), 'Shift+1');
  assert.strictEqual(labels.RESERVED_SHORTCUTS, RESERVED_SHORTCUTS);
  for (const key of ['F', 'Shift+E', 'N', 'M', 'Ctrl+Z']) {
    assert.equal(isReservedShortcut(key), true, key);
  }
  assert.equal(isReservedShortcut('F3'), false);
});

test('converts keyboard events into normalized shortcuts', () => {
  assert.equal(eventToShortcut({ key: 'c', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }), 'C');
  assert.equal(eventToShortcut({ key: ' ', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }), 'Space');
  assert.equal(eventToShortcut({ key: 'Z', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }), 'Ctrl+Z');
  assert.equal(eventToShortcut({ key: 'E', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }), 'Shift+E');
});

test('exports shortcut utilities to the renderer window', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'core', 'shortcuts.js'), 'utf8');
  const context = { window: {}, module: { exports: {} } };
  vm.runInNewContext(source, context);
  assert.equal(typeof context.window.shortcutUtils.normalizeShortcut, 'function');
  assert.equal(context.window.shortcutUtils.RESERVED_SHORTCUTS.has('F'), true);
  assert.equal(context.module.exports.normalizeShortcut, context.window.shortcutUtils.normalizeShortcut);
});
