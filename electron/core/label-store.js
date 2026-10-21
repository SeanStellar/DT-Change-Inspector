'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { writeJsonAtomic } = require('./json-store');

async function readDocument(filePath) {
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch {
    return { exists: false, invalid: false, value: null };
  }
  try {
    return { exists: true, invalid: false, value: JSON.parse(raw) };
  } catch {
    return { exists: true, invalid: true, value: null };
  }
}

async function loadLabelDocument({ userPath, seedPath }) {
  const existing = await readDocument(userPath);
  if (existing.exists && !existing.invalid) return { document: existing.value, sourcePath: userPath };
  if (existing.invalid) {
    await fs.rename(userPath, `${userPath}.corrupt-${Date.now()}`).catch(() => {});
  }

  const seed = await readDocument(seedPath);
  if (!seed.exists || seed.invalid) return { document: null, sourcePath: null };

  try {
    await fs.mkdir(path.dirname(userPath), { recursive: true });
    await writeJsonAtomic(userPath, seed.value);
    return { document: seed.value, sourcePath: userPath };
  } catch {
    return { document: seed.value, sourcePath: seedPath };
  }
}

async function saveLabelDocument(userPath, value) {
  await writeJsonAtomic(userPath, value);
  return userPath;
}

module.exports = { loadLabelDocument, saveLabelDocument };
