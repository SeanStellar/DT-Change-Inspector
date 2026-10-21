'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { datasetRootFor } = require('../core/recycle');
const {
  loadReviewEntries,
  reviewStatePath,
  saveReviewEntries,
} = require('../core/review-store');

async function workspace(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-review-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const beforeDir = path.join(root, 'A');
  const afterDir = path.join(root, 'B');
  const maskDir = path.join(root, 'Mask');
  await Promise.all([beforeDir, afterDir, maskDir].map((directory) => fs.mkdir(directory)));
  return { root, beforeDir, afterDir, maskDir };
}

test('stores review state at the dataset root', async (context) => {
  const dirs = await workspace(context);
  assert.equal(datasetRootFor(dirs), dirs.root);
  assert.equal(reviewStatePath(dirs), path.join(dirs.root, 'review_state.json'));

  const saved = await saveReviewEntries(dirs, {
    'tile.png': { status: 'unchanged', updatedAt: '2026-10-21T00:00:00.000Z' },
    'other.png': { status: 'reviewed', updatedAt: '2026-10-21T00:00:00.000Z' },
    'bad.png': { status: 'unknown' },
  });
  assert.deepEqual(Object.keys(saved.entries).sort(), ['other.png', 'tile.png']);

  const loaded = await loadReviewEntries(dirs);
  assert.equal(loaded.path, path.join(dirs.root, 'review_state.json'));
  assert.equal(loaded.entries['tile.png'].status, 'unchanged');
  assert.equal(loaded.entries['other.png'].status, 'reviewed');
  assert.equal(loaded.entries['bad.png'], undefined);
});
