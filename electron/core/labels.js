'use strict';

const {
  eventToShortcut,
  isReservedShortcut,
  normalizeShortcut,
  RESERVED_SHORTCUTS,
} = require('./shortcuts');

const LABEL_MIN = 0;
const LABEL_MAX = 255;
const LABEL_COUNT = 256;

function defaultLabelColor(labelId) {
  if (!Number.isInteger(labelId) || labelId < LABEL_MIN || labelId > LABEL_MAX) {
    throw new RangeError('标签编号必须在 0 到 255 之间');
  }
  const code = (labelId * 73) % LABEL_COUNT;
  return [
    48 + (code & 0b111) * 29,
    48 + ((code >> 3) & 0b111) * 29,
    64 + ((code >> 6) & 0b11) * 60,
  ];
}

function rgbToHex(rgb) {
  return `#${rgb.map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function normalizeColor(value, fallback) {
  if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) {
    const normalized = value.toUpperCase();
    if (normalized !== '#000000') return normalized;
  }
  return fallback;
}

function normalizeLabelDefinitions(rawLabels) {
  const raw = rawLabels && typeof rawLabels === 'object' ? rawLabels : {};
  const legacy256 = (raw['256'] || raw[256]) && !(raw['0'] || raw[0]);
  const labels = {};
  const usedColors = new Set();
  const usedShortcuts = new Set();
  for (let labelId = LABEL_MIN; labelId <= LABEL_MAX; labelId += 1) {
    const sourceId = legacy256 && labelId === 0 ? 256 : labelId;
    const source = raw[String(sourceId)] || raw[sourceId] || {};
    let color = normalizeColor(source.color, rgbToHex(defaultLabelColor(labelId)));
    if (usedColors.has(color)) {
      for (let offset = 0; offset < LABEL_COUNT; offset += 1) {
        const fallback = rgbToHex(defaultLabelColor((labelId + offset) % LABEL_COUNT));
        if (!usedColors.has(fallback)) {
          color = fallback;
          break;
        }
      }
    }
    usedColors.add(color);
    let shortcut = normalizeShortcut(source.shortcut || '');
    if (isReservedShortcut(shortcut) || usedShortcuts.has(shortcut)) shortcut = '';
    if (shortcut) usedShortcuts.add(shortcut);
    const name = typeof source.name === 'string' && source.name.trim()
      ? source.name.trim().slice(0, 64)
      : `标签 ${labelId}`;
    labels[labelId] = { name, color, pinned: Boolean(source.pinned), shortcut };
  }
  return labels;
}

module.exports = {
  LABEL_MIN,
  LABEL_MAX,
  LABEL_COUNT,
  RESERVED_SHORTCUTS,
  defaultLabelColor,
  eventToShortcut,
  isReservedShortcut,
  normalizeColor,
  normalizeLabelDefinitions,
  normalizeShortcut,
  rgbToHex,
};
