'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { colorHex, countMaskColors } = require('../core/mask-stats');

test('counts mask colors and ignores pure black background', () => {
  const data = Buffer.from([
    0, 0, 0,
    255, 0, 0,
    255, 0, 0,
    24, 192, 96,
    1, 2, 3,
  ]);
  const result = countMaskColors(data);
  assert.equal(result.totalPixels, 5);
  assert.equal(result.nonBlackPixels, 4);
  assert.deepEqual(result.colors, [
    { color: '#FF0000', pixels: 2 },
    { color: '#18C060', pixels: 1 },
    { color: '#010203', pixels: 1 },
  ]);
  assert.equal(colorHex(24, 192, 96), '#18C060');
});
