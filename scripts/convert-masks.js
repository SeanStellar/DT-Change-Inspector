#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const { normalizeLabelDefinitions } = require('../electron/core/labels');
const { auditRawMask, buildPalette, convertRawMaskToPalette } = require('../electron/core/mask-convert');
const { saveRawMask } = require('../electron/core/mask-service');
const { IMAGE_EXTENSIONS } = require('../electron/core/pairs');

const LEGACY_EXTENSIONS = new Set(['.jpg', '.jpeg', '.bmp']);

function usage() {
  console.log(`用法：
  node scripts/convert-masks.js <Mask目录> [选项]

选项：
  --labels <文件>      标签配置，默认项目根目录 mask_labels.json
  --dry-run            只审计，不写文件
  --overwrite          目标 PNG 已存在时覆盖
  --remove-original    转换成功后删除旧 JPG/BMP Mask
  --help               显示本说明

说明：
  - 对 .jpg/.jpeg/.bmp Mask 输出同名主干 .png，并把偏离调色板的像素映射到最近标签色。
  - 对 PNG/TIF/WebP Mask 只做调色板审计，不改写文件。
  - 默认保留旧文件；findPairs 会优先使用 PNG。`);
}

function parseArgs(argv) {
  const args = { maskDir: '', labels: path.resolve(__dirname, '..', 'mask_labels.json'), dryRun: false, overwrite: false, removeOriginal: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--help' || value === '-h') return { help: true };
    if (value === '--dry-run') args.dryRun = true;
    else if (value === '--overwrite') args.overwrite = true;
    else if (value === '--remove-original') args.removeOriginal = true;
    else if (value === '--labels') {
      index += 1;
      if (!argv[index]) throw new Error('--labels 需要文件路径');
      args.labels = path.resolve(argv[index]);
    } else if (!value.startsWith('-') && !args.maskDir) {
      args.maskDir = path.resolve(value);
    } else {
      throw new Error(`未知参数：${value}`);
    }
  }
  if (!args.maskDir) throw new Error('请提供 Mask 目录');
  return args;
}

async function loadPalette(labelsPath) {
  const document = JSON.parse(await fs.readFile(labelsPath, 'utf8'));
  const labels = normalizeLabelDefinitions(document?.labels);
  return buildPalette(labels);
}

async function readMask(filePath) {
  const result = await sharp(filePath)
    .flatten({ background: { r: 0, g: 0, b: 0 } })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (result.info.channels !== 3) {
    throw new Error(`不支持的通道数：${result.info.channels}`);
  }
  return { data: result.data, width: result.info.width, height: result.info.height };
}

function formatAudit(audit) {
  const top = audit.topOffPalette.map((item) => `${item.color}×${item.pixels}`).join('，') || '无';
  return `非黑像素 ${audit.totalPixels - audit.blackPixels}，调色板外 ${audit.offPalettePixels}（${audit.uniqueOffPaletteColors} 种），主要：${top}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const palette = await loadPalette(args.labels);
  const entries = await fs.readdir(args.maskDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => path.join(args.maskDir, entry.name))
    .sort();

  let converted = 0;
  let skipped = 0;
  let offPaletteTotal = 0;
  let failed = 0;

  for (const filePath of files) {
    const extension = path.extname(filePath).toLowerCase();
    try {
      const { data, width, height } = await readMask(filePath);
      const audit = auditRawMask(data, palette);
      offPaletteTotal += audit.offPalettePixels;
      console.log(`\n${path.basename(filePath)}  ${width}×${height}`);
      console.log(`  ${formatAudit(audit)}`);

      if (!LEGACY_EXTENSIONS.has(extension)) {
        if (audit.offPalettePixels) console.log('  提示：这是无损 Mask，但存在调色板外颜色；脚本不会改写它。');
        continue;
      }

      const targetPath = path.join(path.dirname(filePath), `${path.parse(filePath).name}.png`);
      const targetExists = await fs.access(targetPath).then(() => true).catch(() => false);
      if (targetExists && !args.overwrite) {
        console.log(`  跳过：目标已存在 ${path.basename(targetPath)}（使用 --overwrite 可覆盖）`);
        skipped += 1;
        continue;
      }
      if (args.dryRun) {
        console.log(`  预览：将转换为 ${path.basename(targetPath)}，预计修正 ${audit.offPalettePixels} 个像素`);
        continue;
      }

      const { changedPixels } = convertRawMaskToPalette(data, palette);
      await saveRawMask(data, { width, height, channels: 3 }, targetPath);
      converted += 1;
      console.log(`  已转换：${path.basename(targetPath)}，修正 ${changedPixels} 个像素`);
      if (args.removeOriginal) {
        await fs.rm(filePath, { force: true });
        console.log(`  已删除旧文件：${path.basename(filePath)}`);
      }
    } catch (error) {
      failed += 1;
      console.error(`  失败：${error.message}`);
    }
  }

  console.log(`\n完成：扫描 ${files.length} 个 Mask，转换 ${converted}，跳过 ${skipped}，失败 ${failed}，调色板外像素 ${offPaletteTotal}。`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
