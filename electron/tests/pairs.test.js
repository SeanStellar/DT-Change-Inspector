'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  findPairs,
  maskPathForPair,
  resolveMaskTarget,
  scanPairs,
  swapPairFiles,
  uniqueDestination,
} = require('../core/pairs');

test('pairs exact before/after names and resolves mask aliases', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-pairs-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const before = path.join(root, 'before');
  const after = path.join(root, 'after');
  const mask = path.join(root, 'mask');
  await Promise.all([before, after, mask].map((directory) => fs.mkdir(directory)));
  await Promise.all([
    fs.writeFile(path.join(before, 'tile.png'), 'before'),
    fs.writeFile(path.join(after, 'tile.png'), 'after'),
    fs.writeFile(path.join(mask, 'tile_mask.png'), 'mask'),
    fs.writeFile(path.join(after, 'unpaired.png'), 'after'),
  ]);
  const pairs = await findPairs(before, after, mask);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].name, 'tile.png');
  assert.equal(path.basename(pairs[0].maskPath), 'tile_mask.png');
  assert.equal(maskPathForPair(mask, 'tile.jpg'), path.join(mask, 'tile.png'));

  const occupied = path.join(root, 'deleted.png');
  await fs.writeFile(occupied, 'x');
  assert.equal(path.basename(await uniqueDestination(occupied)), 'deleted_1.png');
});

test('prefers a lossless mask when both legacy and PNG masks exist', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-mask-preference-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const before = path.join(root, 'A');
  const after = path.join(root, 'B');
  const mask = path.join(root, 'Mask');
  await Promise.all([before, after, mask].map((directory) => fs.mkdir(directory)));
  await Promise.all([
    fs.writeFile(path.join(before, 'tile.jpg'), 'A'),
    fs.writeFile(path.join(after, 'tile.jpg'), 'B'),
    fs.writeFile(path.join(mask, 'tile.jpg'), 'legacy'),
    fs.writeFile(path.join(mask, 'tile.png'), 'lossless'),
  ]);

  const pairs = await findPairs(before, after, mask);
  assert.equal(path.basename(pairs[0].maskPath), 'tile.png');
});

test('pairs names case-insensitively and reports unmatched files', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-pairs-summary-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const before = path.join(root, 'A');
  const after = path.join(root, 'B');
  const mask = path.join(root, 'Mask');
  await Promise.all([before, after, mask].map((directory) => fs.mkdir(directory)));
  await Promise.all([
    fs.writeFile(path.join(before, 'TILE.PNG'), 'A'),
    fs.writeFile(path.join(before, 'only-a.png'), 'A'),
    fs.writeFile(path.join(after, 'tile.png'), 'B'),
    fs.writeFile(path.join(after, 'only-b.png'), 'B'),
    fs.writeFile(path.join(mask, 'TILE_MASK.PNG'), 'mask'),
  ]);

  const result = await scanPairs(before, after, mask);
  assert.equal(result.pairs.length, 1);
  assert.equal(result.pairs[0].name, 'tile.png');
  assert.equal(path.basename(result.pairs[0].beforePath), 'TILE.PNG');
  assert.equal(path.basename(result.pairs[0].maskPath), 'TILE_MASK.PNG');
  assert.deepEqual(result.summary, {
    beforeCount: 2,
    afterCount: 2,
    maskCount: 1,
    pairedCount: 1,
    onlyBeforeCount: 1,
    onlyAfterCount: 1,
    onlyBeforeSample: ['only-a.png'],
    onlyAfterSample: ['only-b.png'],
  });
});

test('resolves new and legacy masks to a lossless target', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-mask-target-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const mask = path.join(root, 'Mask');
  await fs.mkdir(mask);

  const empty = await resolveMaskTarget({ maskDir: mask, pairName: 'tile.jpg' });
  assert.equal(empty.sourcePath, null);
  assert.equal(path.basename(empty.targetPath), 'tile.png');

  await fs.writeFile(path.join(mask, 'tile.jpg'), 'legacy');
  const legacy = await resolveMaskTarget({ maskPath: path.join(mask, 'tile.jpg') });
  assert.equal(path.basename(legacy.sourcePath), 'tile.jpg');
  assert.equal(path.basename(legacy.targetPath), 'tile.png');

  await fs.writeFile(path.join(mask, 'tile.png'), 'lossless');
  const converted = await resolveMaskTarget({ maskPath: path.join(mask, 'tile.jpg') });
  assert.equal(path.basename(converted.sourcePath), 'tile.png');
  assert.equal(path.basename(converted.targetPath), 'tile.png');

  await fs.writeFile(path.join(mask, 'tile.tif'), 'tiff');
  const tiff = await resolveMaskTarget({ maskPath: path.join(mask, 'tile.tif') });
  assert.equal(path.basename(tiff.targetPath), 'tile.tif');

  await fs.writeFile(path.join(mask, 'tile.bmp'), 'bmp');
  const bmp = await resolveMaskTarget({ maskPath: path.join(mask, 'tile.bmp') });
  assert.equal(path.basename(bmp.targetPath), 'tile.png');
});

test('swaps same-name A and B original files and cleans backups', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-swap-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const beforeDir = path.join(root, 'A');
  const afterDir = path.join(root, 'B');
  await Promise.all([fs.mkdir(beforeDir), fs.mkdir(afterDir)]);
  const beforePath = path.join(beforeDir, 'tile.jpg');
  const afterPath = path.join(afterDir, 'tile.jpg');
  await fs.writeFile(beforePath, 'original-A');
  await fs.writeFile(afterPath, 'original-B');

  await swapPairFiles(beforePath, afterPath);

  assert.equal(await fs.readFile(beforePath, 'utf8'), 'original-B');
  assert.equal(await fs.readFile(afterPath, 'utf8'), 'original-A');
  assert.deepEqual((await fs.readdir(beforeDir)).sort(), ['tile.jpg']);
  assert.deepEqual((await fs.readdir(afterDir)).sort(), ['tile.jpg']);
});
