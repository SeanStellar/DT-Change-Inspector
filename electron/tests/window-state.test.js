'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  loadWindowState,
  normalizeWindowState,
  saveWindowState,
} = require('../core/window-state');

test('normalizes window bounds and rejects unusable sizes', () => {
  assert.deepEqual(normalizeWindowState({ x: 100, y: 80, width: 1440, height: 900, maximized: true }), {
    x: 100, y: 80, width: 1440, height: 900, maximized: true,
  });
  assert.deepEqual(normalizeWindowState({ width: 1200, height: 700 }), {
    width: 1200, height: 700, maximized: false,
  });
  assert.equal(normalizeWindowState({ width: 100, height: 100 }), null);
  assert.equal(normalizeWindowState(null), null);
});

test('persists and loads window state', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-window-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'window-state.json');
  await saveWindowState(filePath, { x: 10, y: 20, width: 1280, height: 720, maximized: false });
  assert.deepEqual(await loadWindowState(filePath), {
    x: 10, y: 20, width: 1280, height: 720, maximized: false,
  });
});
