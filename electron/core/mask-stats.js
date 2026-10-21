'use strict';

function colorHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function countMaskColors(data) {
  const counts = new Map();
  let nonBlackPixels = 0;
  for (let offset = 0; offset < data.length; offset += 3) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    if (!red && !green && !blue) continue;
    nonBlackPixels += 1;
    const key = (red << 16) | (green << 8) | blue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const colors = [...counts.entries()]
    .map(([key, pixels]) => ({
      color: colorHex((key >> 16) & 0xff, (key >> 8) & 0xff, key & 0xff),
      pixels,
    }))
    .sort((left, right) => right.pixels - left.pixels);
  return {
    totalPixels: Math.floor(data.length / 3),
    nonBlackPixels,
    colors,
  };
}

module.exports = { colorHex, countMaskColors };
