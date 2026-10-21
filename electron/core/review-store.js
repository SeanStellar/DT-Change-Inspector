'use strict';

const path = require('node:path');
const { readJson, writeJsonAtomic } = require('./json-store');
const { datasetRootFor } = require('./recycle');

const REVIEW_FILENAME = 'review_state.json';
const REVIEW_STATUSES = new Set(['reviewed', 'unchanged']);

function reviewStatePath(workspace) {
  return path.join(datasetRootFor(workspace), REVIEW_FILENAME);
}

function sanitizeReviewEntries(value) {
  const entries = {};
  if (!value || typeof value !== 'object') return entries;
  for (const [name, entry] of Object.entries(value)) {
    if (typeof name !== 'string' || !name || name.length > 512) continue;
    if (!entry || typeof entry !== 'object' || !REVIEW_STATUSES.has(entry.status)) continue;
    const updatedAt = typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString();
    entries[name] = { status: entry.status, updatedAt };
  }
  return entries;
}

async function loadReviewEntries(workspace) {
  const statePath = reviewStatePath(workspace);
  const document = await readJson(statePath);
  return {
    path: statePath,
    entries: sanitizeReviewEntries(document?.entries),
  };
}

async function saveReviewEntries(workspace, entries) {
  const statePath = reviewStatePath(workspace);
  const sanitized = sanitizeReviewEntries(entries);
  await writeJsonAtomic(statePath, { version: 1, entries: sanitized });
  return { path: statePath, entries: sanitized };
}

module.exports = {
  REVIEW_FILENAME,
  REVIEW_STATUSES,
  loadReviewEntries,
  reviewStatePath,
  sanitizeReviewEntries,
  saveReviewEntries,
};
