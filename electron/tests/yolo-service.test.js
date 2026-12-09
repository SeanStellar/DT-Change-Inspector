'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const {
  binaryMaskToYoloItems,
  clearYoloHistory,
  loadPairYolo,
  maskFileToYolo,
  savePairYolo,
  undoPairYolo,
  yoloFileToMask,
} = require('../core/yolo-service');

test('saves, loads, and undoes YOLO annotations with history stack', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yolo-svc-'));
  const labelPath = path.join(dir, 'tile_01.txt');
  clearYoloHistory();

  await savePairYolo(labelPath, [{ type: 'bbox', classId: 0, cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 }]);
  await savePairYolo(labelPath, [{ type: 'bbox', classId: 1, cx: 0.3, cy: 0.3, w: 0.1, h: 0.1 }]);

  let loaded = await loadPairYolo(labelPath);
  assert.equal(loaded.items.length, 1);
  assert.equal(loaded.items[0].classId, 1);

  const undone = await undoPairYolo(labelPath);
  assert.equal(undone.undone, true);
  assert.equal(undone.items[0].classId, 0);

  const undone2 = await undoPairYolo(labelPath);
  assert.equal(undone2.undone, true);
  assert.equal(undone2.exists, false);

  await fs.rm(dir, { recursive: true, force: true });
});

test('extracts YOLO bbox and polygon from binary mask and converts Mask <-> YOLO', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yolo-conv-'));
  const width = 64;
  const height = 64;

  const bin = new Uint8Array(width * height);
  for (let y = 16; y < 32; y += 1) {
    for (let x = 16; x < 48; x += 1) bin[y * width + x] = 1;
  }

  const boxes = binaryMaskToYoloItems(bin, width, height, 0, { mode: 'bbox', minArea: 10 });
  assert.equal(boxes.length, 1);
  assert.ok(Math.abs(boxes[0].cx - 0.5) < 0.02);
  assert.ok(Math.abs(boxes[0].w - 0.5) < 0.02);

  const polys = binaryMaskToYoloItems(bin, width, height, 0, { mode: 'polygon', minArea: 10 });
  assert.equal(polys.length, 1);
  assert.equal(polys[0].type, 'polygon');
  assert.ok(polys[0].points.length >= 3);

  // 构造真实 RGB Mask PNG 并双向转换
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 10; y < 30; y += 1) {
    for (let x = 10; x < 30; x += 1) {
      const off = (y * width + x) * 3;
      rgb[off] = 255;
      rgb[off + 1] = 0;
      rgb[off + 2] = 0;
    }
  }
  const maskPath = path.join(dir, 'sample.png');
  const labelPath = path.join(dir, 'sample.txt');
  const roundtripMaskPath = path.join(dir, 'roundtrip.png');
  await sharp(rgb, { raw: { width, height, channels: 3 } }).png().toFile(maskPath);

  const labels = { 1: { name: '变化建筑', color: '#FF0000', pinned: true } };
  const conv = await maskFileToYolo(maskPath, labelPath, labels, { mode: 'bbox' });
  assert.equal(conv.items.length, 1);

  const rt = await yoloFileToMask(labelPath, roundtripMaskPath, { width, height }, labels);
  assert.equal(rt.count, 1);
  const rtStat = await fs.stat(roundtripMaskPath);
  assert.ok(rtStat.size > 0);

  await fs.rm(dir, { recursive: true, force: true });
});
