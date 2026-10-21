'use strict';

const { readJson, writeJsonAtomic } = require('./json-store');

const MIN_WIDTH = 960;
const MIN_HEIGHT = 640;

function normalizeWindowState(value) {
  if (!value || typeof value !== 'object') return null;
  const width = Math.round(Number(value.width));
  const height = Math.round(Number(value.height));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < MIN_WIDTH || height < MIN_HEIGHT) {
    return null;
  }
  const state = { width, height, maximized: Boolean(value.maximized) };
  const x = Math.round(Number(value.x));
  const y = Math.round(Number(value.y));
  if (Number.isFinite(x) && Number.isFinite(y)) {
    state.x = x;
    state.y = y;
  }
  return state;
}

async function loadWindowState(filePath) {
  return normalizeWindowState(await readJson(filePath));
}

async function saveWindowState(filePath, value) {
  const state = normalizeWindowState(value);
  if (!state) return null;
  await writeJsonAtomic(filePath, state);
  return state;
}

module.exports = {
  MIN_HEIGHT,
  MIN_WIDTH,
  loadWindowState,
  normalizeWindowState,
  saveWindowState,
};
