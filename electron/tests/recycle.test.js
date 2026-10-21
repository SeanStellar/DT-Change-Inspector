'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  appendDeletedEntry,
  datasetRootFor,
  deletedRootFor,
  readDeletedEntries,
  validateDeletedEntry,
  writeDeletedEntries,
} = require('../core/recycle');

test('chooses a writable dataset-level recycle directory', () => {
  assert.equal(
    datasetRootFor({ beforeDir: 'D:/data/A', afterDir: 'D:/data/B', maskDir: 'D:/data/Mask' }),
    'D:/data',
  );
  assert.equal(
    deletedRootFor({ beforeDir: 'D:/data/A', afterDir: 'D:/data/B', maskDir: 'D:/data/Mask' }),
    path.join('D:/data', 'deleted_pairs'),
  );
  assert.equal(
    deletedRootFor({ beforeDir: 'D:/one/A', afterDir: 'E:/two/B', maskDir: 'D:/dataset/Mask' }),
    path.join('D:/dataset', 'deleted_pairs'),
  );
  assert.equal(
    deletedRootFor({ beforeDir: 'D:/one/A', afterDir: 'E:/two/B', maskDir: '' }),
    path.join('D:/one', 'deleted_pairs'),
  );
});

test('persists and reads deleted entries', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-recycle-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const deletedRoot = path.join(root, 'deleted_pairs');
  const entry = {
    pair: { name: 'tile.png', beforePath: path.join(root, 'A', 'tile.png') },
    moves: [[path.join(root, 'A', 'tile.png'), path.join(deletedRoot, 'A', 'tile.png')]],
    deletedAt: new Date().toISOString(),
  };

  await appendDeletedEntry(deletedRoot, entry);
  assert.deepEqual(await readDeletedEntries(deletedRoot), [entry]);

  await appendDeletedEntry(deletedRoot, { ...entry, deletedAt: 'later' });
  assert.equal((await readDeletedEntries(deletedRoot)).length, 2);

  await writeDeletedEntries(deletedRoot, []);
  await assert.rejects(fs.access(path.join(deletedRoot, 'manifest.json')));
});

test('validates manifest entries against the current workspace', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-recycle-validation-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const beforeDir = path.join(root, 'A');
  const afterDir = path.join(root, 'B');
  const maskDir = path.join(root, 'Mask');
  const deletedRoot = path.join(root, 'deleted_pairs');
  const valid = {
    pair: { name: 'tile.png' },
    moves: [
      [path.join(beforeDir, 'tile.png'), path.join(deletedRoot, 'A', 'tile.png')],
      [path.join(afterDir, 'tile.png'), path.join(deletedRoot, 'B', 'tile.png')],
      [path.join(maskDir, 'tile.png'), path.join(deletedRoot, 'Mask', 'tile.png')],
    ],
  };

  assert.equal(validateDeletedEntry(valid, { root: deletedRoot, beforeDir, afterDir, maskDir }), true);
  assert.equal(validateDeletedEntry({
    ...valid,
    moves: [[path.join(beforeDir, 'tile.png'), path.join(root, 'outside', 'tile.png')]],
  }, { root: deletedRoot, beforeDir, afterDir, maskDir }), false);
  assert.equal(validateDeletedEntry({
    ...valid,
    moves: [[path.join(root, 'outside', 'tile.png'), path.join(deletedRoot, 'A', 'tile.png')]],
  }, { root: deletedRoot, beforeDir, afterDir, maskDir }), false);
});
