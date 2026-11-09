'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { readJson, writeJsonAtomic } = require('./json-store');
const { pathExists, uniqueDestination } = require('./pairs');

const MANIFEST_FILENAME = 'manifest.json';

function datasetRootFor({ beforeDir, afterDir, maskDir } = {}) {
  if (beforeDir && afterDir && path.dirname(beforeDir) === path.dirname(afterDir)) {
    return path.dirname(beforeDir);
  }
  if (maskDir) return path.dirname(maskDir);
  if (beforeDir) return path.dirname(beforeDir);
  throw new Error('无法确定数据集根目录');
}

function deletedRootFor(workspace = {}) {
  return path.join(datasetRootFor(workspace), 'deleted_pairs');
}

function manifestPath(root) {
  return path.join(root, MANIFEST_FILENAME);
}

async function readDeletedEntries(root) {
  const value = await readJson(manifestPath(root));
  return Array.isArray(value) ? value : [];
}

async function writeDeletedEntries(root, entries) {
  if (!entries.length) {
    await fs.rm(manifestPath(root), { force: true });
    return;
  }
  await fs.mkdir(root, { recursive: true });
  await writeJsonAtomic(manifestPath(root), entries);
}

async function appendDeletedEntry(root, entry) {
  const entries = await readDeletedEntries(root);
  entries.push(entry);
  await writeDeletedEntries(root, entries);
  return entries;
}

async function planDeletedMoves({ pair, beforeDir, afterDir, maskDir, deletedRoot }) {
  if (!pair) throw new Error('图片组无效');
  if (!deletedRoot) throw new Error('无法确定回收目录');
  const moves = [];
  const plannedSources = new Set();
  const reserved = new Set();
  const planMove = async (source, destination) => {
    if (!source) return;
    const sourceKey = path.resolve(source).toLowerCase();
    // A、B 指向同一目录时每个文件会被配对两次，同一个源文件只移动一次
    if (plannedSources.has(sourceKey)) return;
    plannedSources.add(sourceKey);
    const target = await uniqueDestination(destination, reserved);
    reserved.add(path.resolve(target).toLowerCase());
    moves.push([source, target]);
  };
  await planMove(pair.beforePath, path.join(deletedRoot, path.basename(beforeDir), path.basename(pair.beforePath)));
  await planMove(pair.afterPath, path.join(deletedRoot, path.basename(afterDir), path.basename(pair.afterPath)));
  if (pair.maskPath && await pathExists(pair.maskPath)) {
    await planMove(pair.maskPath, path.join(deletedRoot, path.basename(maskDir || 'mask'), path.basename(pair.maskPath)));
  }
  return moves;
}

function isInside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function validateDeletedEntry(entry, { root, beforeDir, afterDir, maskDir }) {
  if (!entry || !Array.isArray(entry.moves) || !entry.moves.length || !entry.pair) return false;
  const sourceRoots = [beforeDir, afterDir, maskDir].filter(Boolean);
  return entry.moves.every((move) => {
    if (!Array.isArray(move) || move.length !== 2) return false;
    const [source, destination] = move;
    if (typeof source !== 'string' || typeof destination !== 'string') return false;
    if (!isInside(root, destination)) return false;
    return sourceRoots.some((sourceRoot) => isInside(sourceRoot, source));
  });
}

module.exports = {
  MANIFEST_FILENAME,
  appendDeletedEntry,
  datasetRootFor,
  deletedRootFor,
  isInside,
  planDeletedMoves,
  readDeletedEntries,
  validateDeletedEntry,
  writeDeletedEntries,
};
