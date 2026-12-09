'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { applyQaFix, inspectPair, scanDataset } = require('../core/qa-engine');

test('detects YOLO bounds/tiny/duplicate/class errors and auto-fixes them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-rules-'));
  const beforePath = path.join(dir, 'A.png');
  const afterPath = path.join(dir, 'B.png');
  const labelPath = path.join(dir, 'A.txt');

  const blank = Buffer.alloc(100 * 100 * 3, 120);
  await sharp(blank, { raw: { width: 100, height: 100, channels: 3 } }).png().toFile(beforePath);
  await sharp(blank, { raw: { width: 100, height: 100, channels: 3 } }).png().toFile(afterPath);

  await fs.writeFile(
    labelPath,
    [
      '0 0.980000 0.500000 0.100000 0.100000', // 越界
      '0 0.200000 0.200000 0.010000 0.010000', // 1px 碎片
      '0 0.500000 0.500000 0.200000 0.200000', // 重复1
      '0 0.505000 0.505000 0.200000 0.200000', // 重复2 (IoU > 0.85)
      '9 0.400000 0.400000 0.100000 0.100000', // 类别越界
    ].join('\n'),
    'utf8',
  );

  const labels = { 1: { name: '建筑', color: '#FF0000', pinned: true } };
  const pair = { name: 'A.png', beforePath, afterPath, labelPath };
  const res = await inspectPair(pair, { labels });

  const codes = new Set(res.issues.map((i) => i.code));
  assert.ok(codes.has('YOLO_OUT_OF_BOUNDS'));
  assert.ok(codes.has('YOLO_TINY_BOX'));
  assert.ok(codes.has('YOLO_DUPLICATE'));
  assert.ok(codes.has('YOLO_CLASS_OUT_OF_RANGE'));

  const oobIssue = res.issues.find((i) => i.code === 'YOLO_OUT_OF_BOUNDS');
  const fixRes = await applyQaFix(pair, oobIssue);
  assert.equal(fixRes.fixed, true);

  const resAfter = await inspectPair(pair, { labels });
  assert.equal(resAfter.issues.some((i) => i.code === 'YOLO_OUT_OF_BOUNDS'), false);

  await fs.rm(dir, { recursive: true, force: true });
});

test('detects dual-temporal false positives and false negatives', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-change-'));
  const beforePath = path.join(dir, 'A.png');
  const afterPath = path.join(dir, 'B.png');
  const labelPath = path.join(dir, 'A.txt');

  const w = 128;
  const h = 128;
  const bufA = Buffer.alloc(w * h * 3, 40);
  const bufB = Buffer.alloc(w * h * 3, 40);

  // 在右下角 (80..115, 80..115) 制造显著变化，但故意不标注 -> 应检出漏标
  for (let y = 80; y < 115; y += 1) {
    for (let x = 80; x < 115; x += 1) {
      const off = (y * w + x) * 3;
      bufB[off] = 240;
      bufB[off + 1] = 240;
      bufB[off + 2] = 240;
    }
  }

  await sharp(bufA, { raw: { width: w, height: h, channels: 3 } }).png().toFile(beforePath);
  await sharp(bufB, { raw: { width: w, height: h, channels: 3 } }).png().toFile(afterPath);

  // 在左上角 (完全无变化) 标一个框 -> 应检出疑似误标
  await fs.writeFile(labelPath, '0 0.200000 0.200000 0.200000 0.200000\n', 'utf8');

  const labels = { 1: { name: '变化', color: '#FF0000', pinned: true } };
  const report = await scanDataset(
    [{ name: 'A.png', beforePath, afterPath, labelPath }],
    { labels, options: { enableChangeCheck: true, changeSensitivity: 'medium' } },
  );

  assert.equal(report.scanned, 1);
  const codes = new Set(report.results[0].issues.map((i) => i.code));
  assert.ok(codes.has('CHANGE_FALSE_POSITIVE'));
  assert.ok(codes.has('CHANGE_FALSE_NEGATIVE'));

  await fs.rm(dir, { recursive: true, force: true });
});
