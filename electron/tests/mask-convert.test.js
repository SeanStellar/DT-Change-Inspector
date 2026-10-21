'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  auditRawMask,
  buildPalette,
  convertRawMaskToPalette,
  nearestPaletteColor,
} = require('../core/mask-convert');

const palette = [[255, 0, 0], [0, 255, 0], [0, 0, 255]];

test('maps shifted colors to the nearest palette entry', () => {
  assert.deepEqual(nearestPaletteColor(254, 0, 0, palette, new Map()), [255, 0, 0]);
  assert.deepEqual(nearestPaletteColor(0, 0, 254, palette, new Map()), [0, 0, 255]);
  assert.deepEqual(buildPalette({ 1: { color: '#18C060' } }), [[24, 192, 96]]);
});

test('audits black, palette and off-palette pixels', () => {
  const data = Buffer.from([
    0, 0, 0,
    255, 0, 0,
    254, 0, 0,
    254, 1, 0,
    0, 255, 0,
  ]);
  const result = auditRawMask(data, palette);
  assert.equal(result.totalPixels, 5);
  assert.equal(result.blackPixels, 1);
  assert.equal(result.palettePixels, 2);
  assert.equal(result.offPalettePixels, 2);
  assert.equal(result.uniqueOffPaletteColors, 2);
  assert.deepEqual(result.topOffPalette[0], { color: '254,0,0', pixels: 1 });
});

test('converts off-palette pixels without touching black or exact colors', () => {
  const data = Buffer.from([
    0, 0, 0,
    255, 0, 0,
    254, 0, 0,
    0, 254, 0,
  ]);
  const result = convertRawMaskToPalette(data, palette);
  assert.equal(result.changedPixels, 2);
  assert.deepEqual([...data], [
    0, 0, 0,
    255, 0, 0,
    255, 0, 0,
    0, 255, 0,
  ]);
});
