'use strict';

function rgbKey(red, green, blue) {
  return (red << 16) | (green << 8) | blue;
}

function buildPalette(labels) {
  return Object.values(labels || {}).map((label) => {
    const value = String(label.color || '').toUpperCase();
    return [
      parseInt(value.slice(1, 3), 16),
      parseInt(value.slice(3, 5), 16),
      parseInt(value.slice(5, 7), 16),
    ];
  });
}

function nearestPaletteColor(red, green, blue, palette, cache) {
  const key = rgbKey(red, green, blue);
  if (cache.has(key)) return cache.get(key);
  let best = palette[0];
  let bestDistance = Infinity;
  for (const color of palette) {
    const dr = red - color[0];
    const dg = green - color[1];
    const db = blue - color[2];
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = color;
    }
  }
  cache.set(key, best);
  return best;
}

function auditRawMask(data, palette) {
  const paletteKeys = new Set(palette.map(([red, green, blue]) => rgbKey(red, green, blue)));
  const offPaletteColors = new Map();
  let blackPixels = 0;
  let palettePixels = 0;
  let offPalettePixels = 0;
  for (let offset = 0; offset < data.length; offset += 3) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    if (!red && !green && !blue) {
      blackPixels += 1;
      continue;
    }
    const key = rgbKey(red, green, blue);
    if (paletteKeys.has(key)) {
      palettePixels += 1;
      continue;
    }
    offPalettePixels += 1;
    const label = `${red},${green},${blue}`;
    offPaletteColors.set(label, (offPaletteColors.get(label) || 0) + 1);
  }
  const topOffPalette = [...offPaletteColors.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 5)
    .map(([color, pixels]) => ({ color, pixels }));
  return {
    totalPixels: Math.floor(data.length / 3),
    blackPixels,
    palettePixels,
    offPalettePixels,
    uniqueOffPaletteColors: offPaletteColors.size,
    topOffPalette,
  };
}

function convertRawMaskToPalette(data, palette) {
  const paletteKeys = new Set(palette.map(([red, green, blue]) => rgbKey(red, green, blue)));
  const cache = new Map();
  let changedPixels = 0;
  for (let offset = 0; offset < data.length; offset += 3) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    if (!red && !green && !blue) continue;
    if (paletteKeys.has(rgbKey(red, green, blue))) continue;
    const [nextRed, nextGreen, nextBlue] = nearestPaletteColor(red, green, blue, palette, cache);
    data[offset] = nextRed;
    data[offset + 1] = nextGreen;
    data[offset + 2] = nextBlue;
    changedPixels += 1;
  }
  return { changedPixels };
}

module.exports = {
  auditRawMask,
  buildPalette,
  convertRawMaskToPalette,
  nearestPaletteColor,
  rgbKey,
};
