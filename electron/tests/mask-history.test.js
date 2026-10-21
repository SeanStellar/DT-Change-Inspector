'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createMaskHistory } = require('../core/mask-history');

async function workspace(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-history-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function replaceFile(filePath, content) {
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, content, 'utf8');
  await fs.rename(temporary, filePath);
}

test('snapshots the previous mask and returns it on take', async (context) => {
  const root = await workspace(context);
  const target = path.join(root, 'Mask', 'tile.png');
  await fs.mkdir(path.dirname(target));
  await fs.writeFile(target, 'old-mask');
  const history = createMaskHistory({ directory: path.join(root, 'history') });

  const record = await history.begin(target);
  await history.commit(record);
  await replaceFile(target, 'new-mask');

  assert.equal(record.existedBefore, true);
  assert.equal(record.previousMaskPath, target);
  assert.equal(await fs.readFile(record.snapshotPath, 'utf8'), 'old-mask');

  const taken = history.take(target);
  assert.equal(taken, record);
  assert.equal(history.size, 0);
  assert.equal(await fs.readFile(taken.snapshotPath, 'utf8'), 'old-mask');
  await history.discard(taken);
  await assert.rejects(fs.access(taken.snapshotPath));
});

test('records the previous mask path for first-time writes', async (context) => {
  const root = await workspace(context);
  const target = path.join(root, 'Mask', 'tile.png');
  const legacy = path.join(root, 'Mask', 'tile.jpg');
  await fs.mkdir(path.dirname(target));
  await fs.writeFile(legacy, 'legacy');
  const history = createMaskHistory({ directory: path.join(root, 'history') });

  const record = await history.begin(target, legacy);

  assert.equal(record.existedBefore, false);
  assert.equal(record.snapshotPath, null);
  assert.equal(record.previousMaskPath, legacy);
});

test('caps history and removes evicted snapshots', async (context) => {
  const root = await workspace(context);
  const history = createMaskHistory({ directory: path.join(root, 'history'), maxEntries: 1 });
  const first = path.join(root, 'first.png');
  const second = path.join(root, 'second.png');
  await fs.writeFile(first, 'first');
  await fs.writeFile(second, 'second');

  const firstRecord = await history.begin(first);
  await history.commit(firstRecord);
  const secondRecord = await history.begin(second);
  await history.commit(secondRecord);

  assert.equal(history.size, 1);
  await assert.rejects(fs.access(firstRecord.snapshotPath));
  assert.equal(await fs.readFile(secondRecord.snapshotPath, 'utf8'), 'second');
});

test('drops history for deleted masks and clears the history directory', async (context) => {
  const root = await workspace(context);
  const history = createMaskHistory({ directory: path.join(root, 'history') });
  const target = path.join(root, 'tile.png');
  await fs.writeFile(target, 'old');
  const record = await history.begin(target);
  await history.commit(record);

  await history.dropFor([target]);
  assert.equal(history.size, 0);
  await assert.rejects(fs.access(record.snapshotPath));

  await history.begin(target).then((next) => history.commit(next));
  await history.clear();
  assert.equal(history.size, 0);
  assert.deepEqual(await fs.readdir(path.join(root, 'history')), []);
});
