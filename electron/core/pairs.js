'use strict';

const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp', '.webp']);
const LOSSLESS_MASK_EXTENSIONS = new Set(['.png', '.tif', '.tiff', '.webp']);

function isLosslessMaskPath(filePath) {
  return LOSSLESS_MASK_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function losslessMaskPath(filePath) {
  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}.png`);
}

async function imageFiles(directory) {
  if (!directory) return [];
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
      .map((entry) => path.join(directory, entry.name));
  } catch {
    return [];
  }
}

async function labelFiles(directory) {
  if (!directory) return [];
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile()
        && path.extname(entry.name).toLowerCase() === '.txt'
        && entry.name.toLowerCase() !== 'classes.txt')
      .map((entry) => path.join(directory, entry.name));
  } catch {
    return [];
  }
}

async function scanPairs(beforeDir, afterDir, maskDir, labelDir = '') {
  const [beforeFiles, afterFiles, maskFiles, yoloFiles] = await Promise.all([
    imageFiles(beforeDir), imageFiles(afterDir), imageFiles(maskDir), labelFiles(labelDir),
  ]);
  const yoloByStem = new Map();
  for (const file of yoloFiles) {
    const stem = path.parse(file).name.toLowerCase();
    if (!yoloByStem.has(stem)) yoloByStem.set(stem, file);
  }
  const beforeByName = new Map();
  for (const file of beforeFiles) {
    const name = path.basename(file);
    const key = name.toLowerCase();
    if (!beforeByName.has(key)) beforeByName.set(key, { name, path: file });
  }
  const afterEntries = afterFiles
    .map((file) => ({ name: path.basename(file), path: file }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  const maskByName = new Map(maskFiles.map((file) => [path.basename(file).toLowerCase(), file]));
  const maskByStem = new Map();
  for (const file of maskFiles) {
    const stem = path.parse(file).name.toLowerCase();
    if (!maskByStem.has(stem)) maskByStem.set(stem, []);
    maskByStem.get(stem).push(file);
  }
  for (const files of maskByStem.values()) {
    files.sort((left, right) => Number(isLosslessMaskPath(right)) - Number(isLosslessMaskPath(left))
      || left.localeCompare(right));
  }

  const pairs = [];
  const matchedBefore = new Set();
  for (const after of afterEntries) {
    const key = after.name.toLowerCase();
    const before = beforeByName.get(key);
    if (!before) continue;
    matchedBefore.add(key);
    const stem = path.parse(after.name).name.toLowerCase();
    const aliases = [`${stem}`, `${stem}_mask`, `${stem}-mask`, `${stem}_label`, `${stem}-label`, `mask_${stem}`];
    const candidates = [];
    const exact = maskByName.get(key);
    if (exact) candidates.push(exact);
    for (const alias of aliases) candidates.push(...(maskByStem.get(alias) || []));
    const unique = [...new Set(candidates)];
    const maskPath = unique.sort((left, right) => Number(isLosslessMaskPath(right)) - Number(isLosslessMaskPath(left)))[0] || null;
    const pairEntry = {
      name: after.name,
      beforePath: before.path,
      afterPath: after.path,
      maskPath,
    };
    if (labelDir) {
      pairEntry.labelPath = yoloByStem.get(stem) || labelPathForPair(labelDir, after.name);
    }
    pairs.push(pairEntry);
  }

  const onlyBefore = [...beforeByName.entries()]
    .filter(([key]) => !matchedBefore.has(key))
    .map(([, item]) => item.name)
    .sort((left, right) => left.localeCompare(right, 'zh-CN'));
  const onlyAfter = afterEntries
    .filter((item) => !beforeByName.has(item.name.toLowerCase()))
    .map((item) => item.name);

  const summary = {
    beforeCount: beforeFiles.length,
    afterCount: afterFiles.length,
    maskCount: maskFiles.length,
    pairedCount: pairs.length,
    onlyBeforeCount: onlyBefore.length,
    onlyAfterCount: onlyAfter.length,
    onlyBeforeSample: onlyBefore.slice(0, 20),
    onlyAfterSample: onlyAfter.slice(0, 20),
  };
  if (labelDir) summary.labelCount = yoloFiles.length;

  return {
    pairs,
    summary,
  };
}

async function findPairs(beforeDir, afterDir, maskDir) {
  return (await scanPairs(beforeDir, afterDir, maskDir)).pairs;
}

async function pathExists(filePath) {
  if (!filePath) return false;
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function maskPathForPair(maskDir, pairName) {
  if (!maskDir) throw new Error('Mask 保存目录不能为空');
  return path.join(maskDir, `${path.parse(path.basename(pairName)).name}.png`);
}

function labelPathForPair(labelDir, pairName) {
  if (!labelDir) throw new Error('YOLO 标签保存目录不能为空');
  return path.join(labelDir, `${path.parse(path.basename(pairName)).name}.txt`);
}

async function resolveMaskTarget({ maskPath, maskDir, pairName }) {
  const requested = maskPath || maskPathForPair(maskDir, pairName);
  if (isLosslessMaskPath(requested)) {
    return {
      sourcePath: (await pathExists(requested)) ? requested : null,
      targetPath: requested,
    };
  }
  const targetPath = losslessMaskPath(requested);
  if (await pathExists(targetPath)) {
    return { sourcePath: targetPath, targetPath };
  }
  return {
    sourcePath: (await pathExists(requested)) ? requested : null,
    targetPath,
  };
}

async function uniqueDestination(targetPath, reserved) {
  const available = async (candidate) => {
    if (reserved && reserved.has(path.resolve(candidate).toLowerCase())) return false;
    return !(await pathExists(candidate));
  };
  if (await available(targetPath)) return targetPath;
  const parsed = path.parse(targetPath);
  for (let index = 1; index < 10000; index += 1) {
    const candidate = path.join(parsed.dir, `${parsed.name}_${index}${parsed.ext}`);
    if (await available(candidate)) return candidate;
  }
  throw new Error('无法创建唯一删除目标路径');
}

async function swapPairFilesByCopy(resolvedBefore, resolvedAfter, beforeStat, afterStat) {
  const token = `${process.pid}-${randomUUID()}`;
  const beforeBackup = path.join(path.dirname(resolvedBefore), `.${path.basename(resolvedBefore)}.${token}.swap-backup`);
  const afterBackup = path.join(path.dirname(resolvedAfter), `.${path.basename(resolvedAfter)}.${token}.swap-backup`);
  let backupsReady = false;
  try {
    await fs.copyFile(resolvedBefore, beforeBackup, constants.COPYFILE_EXCL);
    await fs.copyFile(resolvedAfter, afterBackup, constants.COPYFILE_EXCL);
    backupsReady = true;

    await fs.copyFile(afterBackup, resolvedBefore);
    await fs.utimes(resolvedBefore, afterStat.atime, afterStat.mtime);
    await fs.copyFile(beforeBackup, resolvedAfter);
    await fs.utimes(resolvedAfter, beforeStat.atime, beforeStat.mtime);
  } catch (error) {
    const rollbackErrors = [];
    if (backupsReady) {
      try {
        await fs.copyFile(beforeBackup, resolvedBefore);
        await fs.utimes(resolvedBefore, beforeStat.atime, beforeStat.mtime);
      } catch (rollbackError) {
        rollbackErrors.push(`恢复 A 失败：${rollbackError.message}`);
      }
      try {
        await fs.copyFile(afterBackup, resolvedAfter);
        await fs.utimes(resolvedAfter, afterStat.atime, afterStat.mtime);
      } catch (rollbackError) {
        rollbackErrors.push(`恢复 B 失败：${rollbackError.message}`);
      }
    }
    const suffix = rollbackErrors.length ? `；${rollbackErrors.join('；')}` : '';
    throw new Error(`A、B 原始文件互换失败：${error.message}${suffix}`);
  } finally {
    await Promise.all([
      fs.rm(beforeBackup, { force: true }).catch(() => {}),
      fs.rm(afterBackup, { force: true }).catch(() => {}),
    ]);
  }
  return { beforePath: resolvedBefore, afterPath: resolvedAfter };
}

async function swapPairFiles(beforePath, afterPath) {
  if (!beforePath || !afterPath) throw new Error('A、B 文件路径不能为空');
  const resolvedBefore = path.resolve(beforePath);
  const resolvedAfter = path.resolve(afterPath);
  if (resolvedBefore.toLowerCase() === resolvedAfter.toLowerCase()) {
    throw new Error('A、B 指向同一个文件，无法互换');
  }
  if (path.basename(resolvedBefore) !== path.basename(resolvedAfter)) {
    throw new Error('只能互换文件名完全相同的 A、B 文件');
  }

  const [beforeStat, afterStat] = await Promise.all([fs.stat(resolvedBefore), fs.stat(resolvedAfter)]);
  if (!beforeStat.isFile() || !afterStat.isFile()) throw new Error('A、B 路径必须都是文件');

  const token = `${process.pid}-${randomUUID()}`;
  const temporary = path.join(
    path.dirname(resolvedBefore),
    `.${path.basename(resolvedBefore)}.${token}.swap-tmp`,
  );
  try {
    await fs.rename(resolvedBefore, temporary);
  } catch (error) {
    throw new Error(`A、B 原始文件互换失败：${error.message}`);
  }
  try {
    try {
      await fs.rename(resolvedAfter, resolvedBefore);
    } catch (error) {
      await fs.rename(temporary, resolvedBefore).catch(() => {});
      if (error.code === 'EXDEV') {
        return swapPairFilesByCopy(resolvedBefore, resolvedAfter, beforeStat, afterStat);
      }
      throw error;
    }
    try {
      await fs.rename(temporary, resolvedAfter);
    } catch (error) {
      await fs.rename(resolvedBefore, resolvedAfter).catch(() => {});
      await fs.rename(temporary, resolvedBefore).catch(() => {});
      throw error;
    }
  } catch (error) {
    throw new Error(`A、B 原始文件互换失败：${error.message}`);
  }
  return { beforePath: resolvedBefore, afterPath: resolvedAfter };
}

module.exports = {
  IMAGE_EXTENSIONS,
  LOSSLESS_MASK_EXTENSIONS,
  findPairs,
  imageFiles,
  isLosslessMaskPath,
  labelPathForPair,
  losslessMaskPath,
  maskPathForPair,
  pathExists,
  resolveMaskTarget,
  scanPairs,
  swapPairFiles,
  uniqueDestination,
};
