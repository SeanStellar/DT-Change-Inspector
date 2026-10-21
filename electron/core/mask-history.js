'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function createMaskHistory({ directory, maxEntries = 20 }) {
  let entries = [];

  async function ensureDirectory() {
    await fs.mkdir(directory, { recursive: true });
  }

  async function begin(targetPath, previousMaskPath = null) {
    await ensureDirectory();
    const id = `${Date.now()}-${randomUUID()}`;
    const existedBefore = await pathExists(targetPath);
    let snapshotPath = null;
    if (existedBefore) {
      snapshotPath = path.join(directory, `${id}${path.extname(targetPath) || '.png'}`);
      try {
        await fs.link(targetPath, snapshotPath);
      } catch {
        await fs.copyFile(targetPath, snapshotPath);
      }
    }
    return {
      targetPath,
      previousMaskPath: existedBefore ? targetPath : (previousMaskPath || null),
      snapshotPath,
      existedBefore,
      createdAt: Date.now(),
    };
  }

  async function discard(record) {
    if (record?.snapshotPath) await fs.rm(record.snapshotPath, { force: true }).catch(() => {});
  }

  async function commit(record) {
    entries.push(record);
    while (entries.length > maxEntries) {
      await discard(entries.shift());
    }
  }

  function take(targetPath) {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index].targetPath === targetPath) return entries.splice(index, 1)[0];
    }
    return null;
  }

  async function dropFor(targetPaths) {
    const targets = new Set(targetPaths.filter(Boolean));
    const kept = [];
    for (const entry of entries) {
      if (targets.has(entry.targetPath)) await discard(entry);
      else kept.push(entry);
    }
    entries = kept;
  }

  async function clear() {
    entries = [];
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    await ensureDirectory().catch(() => {});
  }

  return {
    begin,
    clear,
    commit,
    discard,
    dropFor,
    take,
    get size() { return entries.length; },
  };
}

module.exports = { createMaskHistory };
