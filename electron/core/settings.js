'use strict';

const BLINK_INTERVALS = [150, 250, 350, 600, 1000];
const BLINK_INTERVAL_SET = new Set(BLINK_INTERVALS);
const MAX_RECENT_DATASETS = 10;

function normalizeBlinkInterval(value) {
  const interval = Number(value);
  return BLINK_INTERVAL_SET.has(interval) ? interval : 350;
}

function normalizeRecentDatasets(value) {
  if (!Array.isArray(value)) return [];
  const recent = [];
  const seen = new Set();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const beforeDir = typeof item.beforeDir === 'string' ? item.beforeDir.trim() : '';
    const afterDir = typeof item.afterDir === 'string' ? item.afterDir.trim() : '';
    const maskDir = typeof item.maskDir === 'string' ? item.maskDir.trim() : '';
    const labelDir = typeof item.labelDir === 'string' ? item.labelDir.trim() : '';
    if (!beforeDir || !afterDir) continue;
    const key = `${beforeDir}|${afterDir}|${maskDir}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recent.push(labelDir ? { beforeDir, afterDir, maskDir, labelDir } : { beforeDir, afterDir, maskDir });
    if (recent.length >= MAX_RECENT_DATASETS) break;
  }
  return recent;
}

module.exports = {
  BLINK_INTERVALS,
  MAX_RECENT_DATASETS,
  normalizeBlinkInterval,
  normalizeRecentDatasets,
};
