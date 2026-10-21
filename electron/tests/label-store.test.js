'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { loadLabelDocument, saveLabelDocument } = require('../core/label-store');

async function workspace(context) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-labels-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  return {
    root,
    userPath: path.join(root, 'userData', 'mask_labels.json'),
    seedPath: path.join(root, 'install', 'mask_labels.json'),
  };
}

async function writeJson(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

test('seeds user configuration from the bundled file on first launch', async (context) => {
  const paths = await workspace(context);
  await writeJson(paths.seedPath, { active_label_id: 7, labels: { '7': { name: '种子' } } });

  const result = await loadLabelDocument(paths);

  assert.equal(result.sourcePath, paths.userPath);
  assert.equal(result.document.active_label_id, 7);
  assert.deepEqual(JSON.parse(await fs.readFile(paths.userPath, 'utf8')), result.document);
});

test('keeps an existing user configuration even when the bundled seed changes', async (context) => {
  const paths = await workspace(context);
  await writeJson(paths.userPath, { active_label_id: 3, labels: { '3': { name: '用户配置' } } });
  await writeJson(paths.seedPath, { active_label_id: 1, labels: { '1': { name: '新版默认' } } });

  const result = await loadLabelDocument(paths);

  assert.equal(result.sourcePath, paths.userPath);
  assert.equal(result.document.active_label_id, 3);
  assert.equal(result.document.labels['3'].name, '用户配置');
});

test('saves only to the user configuration path', async (context) => {
  const paths = await workspace(context);
  await writeJson(paths.seedPath, { active_label_id: 1, labels: {} });
  await loadLabelDocument(paths);

  const saved = { version: 3, active_label_id: 9, labels: { '9': { name: '保存' } } };
  assert.equal(await saveLabelDocument(paths.userPath, saved), paths.userPath);
  assert.deepEqual(JSON.parse(await fs.readFile(paths.userPath, 'utf8')), saved);
  assert.deepEqual(JSON.parse(await fs.readFile(paths.seedPath, 'utf8')), { active_label_id: 1, labels: {} });
});

test('falls back to the bundled file when the user file is not valid JSON', async (context) => {
  const paths = await workspace(context);
  await fs.mkdir(path.dirname(paths.userPath), { recursive: true });
  await fs.writeFile(paths.userPath, '{ broken', 'utf8');
  await writeJson(paths.seedPath, { active_label_id: 4, labels: { '4': { name: '回退' } } });

  const result = await loadLabelDocument(paths);

  assert.equal(result.document.active_label_id, 4);
  assert.equal(result.sourcePath, paths.userPath);
  const backups = (await fs.readdir(path.dirname(paths.userPath))).filter((name) => name.includes('.corrupt-'));
  assert.equal(backups.length, 1);
});
