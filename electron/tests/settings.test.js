'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BLINK_INTERVALS,
  MAX_RECENT_DATASETS,
  normalizeBlinkInterval,
  normalizeRecentDatasets,
} = require('../core/settings');

test('normalizes blink speed to the five supported intervals', () => {
  assert.deepEqual(BLINK_INTERVALS, [150, 250, 350, 600, 1000]);
  for (const interval of BLINK_INTERVALS) {
    assert.equal(normalizeBlinkInterval(interval), interval);
    assert.equal(normalizeBlinkInterval(String(interval)), interval);
  }
  for (const invalid of [undefined, null, '', 0, 149, 351, 5000, 'fast']) {
    assert.equal(normalizeBlinkInterval(invalid), 350);
  }
});

test('normalizes recent dataset entries, removes duplicates and caps the list', () => {
  const entries = [
    { beforeDir: 'D:/data/A', afterDir: 'D:/data/B', maskDir: 'D:/data/Mask' },
    { beforeDir: 'D:/data/A', afterDir: 'D:/data/B', maskDir: 'D:/data/Mask' },
    { beforeDir: 'D:/other/A', afterDir: 'D:/other/B', maskDir: '' },
    { beforeDir: '', afterDir: 'D:/bad/B' },
    null,
  ];
  const normalized = normalizeRecentDatasets(entries);
  assert.equal(normalized.length, 2);
  assert.deepEqual(normalized[0], { beforeDir: 'D:/data/A', afterDir: 'D:/data/B', maskDir: 'D:/data/Mask' });
  assert.deepEqual(normalized[1], { beforeDir: 'D:/other/A', afterDir: 'D:/other/B', maskDir: '' });

  const many = Array.from({ length: MAX_RECENT_DATASETS + 5 }, (_, index) => ({
    beforeDir: `D:/d${index}/A`,
    afterDir: `D:/d${index}/B`,
    maskDir: `D:/d${index}/Mask`,
  }));
  assert.equal(normalizeRecentDatasets(many).length, MAX_RECENT_DATASETS);
});
