'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildClassMapping,
  clampBBox,
  computeIoU,
  isBBoxOutOfBounds,
  isSelfIntersecting,
  parseYoloText,
  polygonArea,
  serializeYoloItems,
  simplifyPolygon,
} = require('../core/yolo-format');

test('parses valid YOLO detect and segment lines and reports malformed lines', () => {
  const input = [
    '0 0.500000 0.500000 0.200000 0.300000',
    '1 0.1 0.1 0.3 0.1 0.3 0.3 0.1 0.3',
    'bad 0.1 0.2 0.3 0.4',
    '0 0.1 0.2 0.3',
  ].join('\n');

  const { items, parseErrors } = parseYoloText(input);
  assert.equal(items.length, 2);
  assert.equal(items[0].type, 'bbox');
  assert.equal(items[0].classId, 0);
  assert.equal(items[1].type, 'polygon');
  assert.equal(items[1].points.length, 4);
  assert.equal(parseErrors.length, 2);
  assert.equal(parseErrors[0].code, 'INVALID_CLASS_ID');
  assert.equal(parseErrors[1].code, 'INVALID_FIELD_COUNT');
});

test('serializes YOLO items with 6 decimal places and clamps out-of-bounds boxes', () => {
  const box = { type: 'bbox', classId: 2, cx: 0.95, cy: 0.5, w: 0.2, h: 0.2 };
  assert.equal(isBBoxOutOfBounds(box), true);
  const clamped = clampBBox(box);
  assert.equal(isBBoxOutOfBounds(clamped), false);

  const text = serializeYoloItems([box]);
  assert.match(text, /^2 0\.925000 0\.500000 0\.150000 0\.200000\n$/);
});

test('computes IoU, polygon area, self-intersection, and Douglas-Peucker simplification', () => {
  const a = { cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 };
  const b = { cx: 0.5, cy: 0.5, w: 0.2, h: 0.2 };
  assert.equal(computeIoU(a, b), 1);

  const square = [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]];
  assert.ok(Math.abs(polygonArea(square) - 0.04) < 1e-6);
  assert.equal(isSelfIntersecting(square), false);

  const bowtie = [[0, 0], [0.2, 0.2], [0.2, 0], [0, 0.2]];
  assert.equal(isSelfIntersecting(bowtie), true);

  const dense = [];
  for (let i = 0; i < 20; i += 1) {
    const angle = (i / 20) * Math.PI * 2;
    dense.push([0.5 + 0.2 * Math.cos(angle), 0.5 + 0.2 * Math.sin(angle)]);
  }
  const simplified = simplifyPolygon(dense, 0.02);
  assert.ok(simplified.length >= 3 && simplified.length < dense.length);
});

test('builds compact and direct class mappings from mask_labels config', () => {
  const labels = {
    0: { name: '标签 0', color: '#111111', pinned: false },
    1: { name: '新增建筑', color: '#FF0000', pinned: true },
    5: { name: '道路变化', color: '#00FF00', pinned: false },
  };
  const compact = buildClassMapping(labels, 'compact');
  assert.deepEqual(compact.classes, ['新增建筑', '道路变化']);
  assert.equal(compact.labelToClass.get(1), 0);
  assert.equal(compact.labelToClass.get(5), 1);
  assert.equal(compact.colorToClass.get('#00FF00'), 1);

  const direct = buildClassMapping(labels, 'direct');
  assert.equal(direct.labelToClass.get(5), 5);
});
