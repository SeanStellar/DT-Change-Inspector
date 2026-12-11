'use strict';

const api = window.desktopAPI;
const { canvasBackingSize, canvasPointToImage, meetsMinimumBoxSize, minNormForPixel, panForZoomAtPoint } = window.annotationCoordinates;

window.addEventListener('error', (event) => {
  api.logRenderer?.('error', event.message || 'renderer-error', {
    source: event.filename || '',
    line: event.lineno || 0,
    column: event.colno || 0,
  });
});
window.addEventListener('unhandledrejection', (event) => {
  api.logRenderer?.('error', 'unhandled-rejection', {
    reason: String(event.reason?.stack || event.reason || ''),
  });
});
const canvas = document.getElementById('image-canvas');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
const annotationCanvas = document.getElementById('annotation-canvas');
const annotationCtx = annotationCanvas.getContext('2d', { alpha: true, desynchronized: true });
const viewer = document.getElementById('viewer');
const emptyState = document.getElementById('empty-state');
const busyIndicator = document.getElementById('busy-indicator');
const statusBar = document.getElementById('status-bar');
const toast = document.getElementById('toast');
const pathPanel = document.querySelector('.path-panel');
const pathPanelToggle = document.getElementById('path-panel-toggle');
const labelPanel = document.getElementById('label-panel');
const labelList = document.getElementById('label-list');
const maskScratch = document.createElement('canvas');
const maskScratchContext = maskScratch.getContext('2d', { willReadFrequently: true });
const samScratch = document.createElement('canvas');
const samScratchContext = samScratch.getContext('2d');
let samPreviewMask = null;
let samPreviewColor = '';
let samPreviewSizeKey = '';
let samPreviewBuilds = 0;
const MASK_ROWS_PER_CHUNK = 192;
const PREVIEW_MAX_DIMENSION = 1920;
const NAVIGATION_RENDER_INTERVAL_MS = 100;
const IMAGE_CACHE_BUDGET_BYTES = 384 * 1024 * 1024;
const IMAGE_CACHE_MAX_ENTRIES = 24;

const elements = {
  beforePath: document.getElementById('before-path'),
  afterPath: document.getElementById('after-path'),
  maskPath: document.getElementById('mask-path'),
  labelDirPath: document.getElementById('label-dir-path'),
  annotationTarget: document.getElementById('annotation-target'),
  qaPanel: document.getElementById('qa-panel'),
  qaList: document.getElementById('qa-list'),
  qaProgress: document.getElementById('qa-progress'),
  qaSummaryBadge: document.getElementById('qa-summary-badge'),
  qaFooterInfo: document.getElementById('qa-footer-info'),
  qaEnableChange: document.getElementById('qa-enable-change'),
  qaSensitivity: document.getElementById('qa-sensitivity'),
  qaFilterSeverity: document.getElementById('qa-filter-severity'),
  qaCancelScan: document.getElementById('qa-cancel-scan'),
  labelId: document.getElementById('label-id'),
  labelName: document.getElementById('label-name'),
  labelColor: document.getElementById('label-color'),
  labelShortcut: document.getElementById('label-shortcut'),
  captureShortcut: document.getElementById('capture-shortcut'),
  pinLabel: document.getElementById('pin-label'),
  maskOpacity: document.getElementById('mask-opacity'),
  maskOpacityValue: document.getElementById('mask-opacity-value'),
  fillSummary: document.getElementById('fill-summary'),
  fillButton: document.getElementById('fill-button'),
  fillPopover: document.getElementById('fill-popover'),
  blinkSpeed: document.getElementById('blink-speed'),
  blinkSpeedSummary: document.getElementById('blink-speed-summary'),
  blinkSpeedButton: document.getElementById('blink-speed-button'),
  blinkSpeedPopover: document.getElementById('blink-speed-popover'),
  moreButton: document.getElementById('more-button'),
  morePopover: document.getElementById('more-popover'),
  recentDatasets: document.getElementById('recent-datasets'),
  statsPanel: document.getElementById('stats-panel'),
  statsSubtitle: document.getElementById('stats-subtitle'),
  statsList: document.getElementById('stats-list'),
  statsTotal: document.getElementById('stats-total'),
};

const buttons = Object.fromEntries(
  [...document.querySelectorAll('[data-action]')].map((button) => [button.dataset.action, button]),
);

const toolPopovers = [
  { button: elements.fillButton, panel: elements.fillPopover },
  { button: elements.blinkSpeedButton, panel: elements.blinkSpeedPopover },
  { button: elements.moreButton, panel: elements.morePopover },
];

function closeToolPopovers(except = null) {
  for (const item of toolPopovers) {
    if (item.panel === except) continue;
    item.panel.hidden = true;
    item.button?.setAttribute('aria-expanded', 'false');
  }
}

function toggleToolPopover(item) {
  const willOpen = item.panel.hidden;
  closeToolPopovers();
  if (willOpen) {
    item.panel.hidden = false;
    item.button?.setAttribute('aria-expanded', 'true');
  }
}

const state = {
  settings: { beforeDir: '', afterDir: '', maskDir: '', labelDir: '', annotationMode: 'mask', yoloMappingMode: 'compact' },
  pairs: [],
  index: 0,
  mode: 'after',
  viewMode: 'single',
  blinking: false,
  blinkTimer: null,
  blinkIntervalMs: 350,
  showMask: true,
  maskOpacity: 46,
  annotationTarget: 'mask',
  annotationMode: false,
  annotationAction: 'add',
  eraseStyle: 'single',
  annotationPoints: [],
  annotationCursor: null,
  annotationTransformIndex: null,
  yoloItems: [],
  yoloClasses: [],
  yoloLabelToClass: {},
  yoloClassToLabel: {},
  yoloLoadedPath: '',
  yoloSelectedIndex: -1,
  yoloDrag: null,
  qaReport: null,
  qaHighlightBox: null,
  qaScanning: false,
  samMask: null,
  samMaskSize: null,
  samScore: 0,
  samRequestId: 0,
  zoom: 1,
  panX: 0,
  panY: 0,
  drag: null,
  fastRender: false,
  busy: false,
  transforms: [],
  labels: {},
  activeLabelId: 1,
  selectedLabelId: 1,
  capturingShortcut: false,
  capturedShortcut: '',
  renderSequence: 0,
  lastRenderedIndex: null,
  lastRenderError: '',
  lastDeletedIndex: null,
  lastUndoType: null,
  sizeCheck: null,
  sizeCheckPromise: null,
  sizeWarningKey: '',
  reviewEntries: {},
  reviewPath: '',
  reviewSaving: false,
  loadSummary: null,
  statsRows: [],
  statsMeta: null,
};

const imageCache = new Map();
let imageCacheBytes = 0;
let imageCacheHits = 0;
let imageCacheMisses = 0;
const MASK_OVERLAY_CACHE_MAX = 2;
const maskOverlayCache = new Map();
let maskOverlayBuilds = 0;
let toastTimer = null;
let renderFrame = null;
let renderSettleTimer = null;
let navigationRenderTimer = null;
let prefetchHandle = null;

const { normalizeShortcut, eventToShortcut, RESERVED_SHORTCUTS } = window.shortcutUtils;
const reservedShortcuts = RESERVED_SHORTCUTS;

function currentPair() {
  return state.pairs[state.index] || null;
}

function currentLabel() {
  return state.labels[state.activeLabelId] || { name: `标签 ${state.activeLabelId}`, color: '#FFFFFF', shortcut: '' };
}

function reviewEntryFor(pair) {
  return pair ? state.reviewEntries[pair.name] || null : null;
}

function reviewCounts() {
  let annotated = 0;
  let reviewed = 0;
  for (const pair of state.pairs) {
    if (pair.maskPath) annotated += 1;
    if (state.reviewEntries[pair.name]) reviewed += 1;
  }
  return { annotated, reviewed };
}

async function loadReviewState() {
  if (!state.settings.beforeDir || !state.settings.afterDir) {
    state.reviewEntries = {};
    state.reviewPath = '';
    return;
  }
  try {
    const result = await api.loadReview(state.settings);
    state.reviewEntries = result.entries || {};
    state.reviewPath = result.path || '';
  } catch {
    state.reviewEntries = {};
    state.reviewPath = '';
  }
}

async function toggleReviewed() {
  if (state.busy || state.reviewSaving) return;
  const pair = currentPair();
  if (!pair) return;
  const previous = state.reviewEntries;
  const entries = { ...previous };
  const existed = Boolean(entries[pair.name]);
  const hasAnyAnnotation = Boolean(pair.maskPath) || (isYoloVisible() && state.yoloItems.length > 0);
  if (existed) delete entries[pair.name];
  else {
    entries[pair.name] = {
      status: hasAnyAnnotation ? 'reviewed' : 'unchanged',
      updatedAt: new Date().toISOString(),
    };
  }
  state.reviewSaving = true;
  try {
    const saved = await api.saveReview({ ...state.settings, entries });
    state.reviewEntries = saved.entries || {};
    state.reviewPath = saved.path || '';
    updateStatus();
    updateButtons();
    showToast(existed
      ? '已取消检查标记'
      : (hasAnyAnnotation ? '已标记为已检查' : '已标记为已检查：无变化'));
  } catch (error) {
    state.reviewEntries = previous;
    showToast(`检查状态保存失败：${error.message}`, 4800);
  } finally {
    state.reviewSaving = false;
  }
}

function closeMaskStats() {
  elements.statsPanel.hidden = true;
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function renderMaskStats(rows, stats, pairName) {
  elements.statsSubtitle.textContent = `· ${pairName} · ${stats.width}×${stats.height}`;
  elements.statsList.replaceChildren();
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'stats-empty';
    empty.textContent = '当前 Mask 没有非黑像素';
    elements.statsList.appendChild(empty);
  } else {
    for (const row of rows) {
      const line = document.createElement('div');
      line.className = 'stats-row';
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      swatch.style.background = row.color;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${row.labelId == null ? '—' : String(row.labelId).padStart(3, '0')} ${row.name}`;
      name.title = `${row.name} ${row.color}`;
      const pixels = document.createElement('span');
      pixels.className = 'pixels';
      pixels.textContent = row.pixels.toLocaleString();
      const percent = document.createElement('span');
      percent.className = 'percent';
      percent.textContent = `${row.percent.toFixed(2)}%`;
      line.append(swatch, name, pixels, percent);
      elements.statsList.appendChild(line);
    }
  }
  const total = stats.totalPixels ? (stats.nonBlackPixels / stats.totalPixels) * 100 : 0;
  elements.statsTotal.textContent = `非黑 ${stats.nonBlackPixels.toLocaleString()} / ${stats.totalPixels.toLocaleString()}（${total.toFixed(2)}%）`;
  state.statsRows = rows;
  state.statsMeta = stats;
}

async function openMaskStats() {
  const pair = currentPair();
  if (!pair?.maskPath) {
    showToast('当前图片没有 Mask，无法统计');
    return;
  }
  if (state.busy) return;
  setBusy(true, '正在统计 Mask…');
  try {
    const stats = await api.maskStats({ maskPath: pair.maskPath });
    const labelByColor = new Map(Object.entries(state.labels).map(([id, label]) => [
      label.color.toUpperCase(),
      { labelId: Number(id), name: label.name, color: label.color },
    ]));
    const groups = new Map();
    for (const item of stats.colors) {
      const label = labelByColor.get(item.color.toUpperCase());
      const key = label ? `label-${label.labelId}` : `color-${item.color}`;
      const row = groups.get(key) || {
        labelId: label?.labelId ?? null,
        name: label?.name || '调色板外颜色',
        color: item.color,
        pixels: 0,
      };
      row.pixels += item.pixels;
      groups.set(key, row);
    }
    const rows = [...groups.values()]
      .map((row) => ({
        ...row,
        percent: stats.nonBlackPixels ? (row.pixels / stats.nonBlackPixels) * 100 : 0,
      }))
      .sort((left, right) => right.pixels - left.pixels);
    renderMaskStats(rows, stats, pair.name);
    elements.statsPanel.hidden = false;
  } catch (error) {
    showToast(`Mask 统计失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
  }
}

async function exportMaskStatsCsv() {
  if (!state.statsRows.length) {
    showToast('当前没有可导出的统计结果');
    return;
  }
  const lines = ['label_id,name,color,pixels,percent_of_mask'];
  for (const row of state.statsRows) {
    lines.push([
      row.labelId == null ? '' : row.labelId,
      csvCell(row.name),
      row.color,
      row.pixels,
      row.percent.toFixed(4),
    ].join(','));
  }
  try {
    const filePath = await api.exportMaskStats({
      csv: `${lines.join('\n')}\n`,
      defaultName: `${currentPair()?.name || 'mask'}_stats.csv`,
    });
    if (filePath) showToast(`统计已导出：${filePath}`, 4200);
  } catch (error) {
    showToast(`统计导出失败：${error.message}`, 4500);
  }
}

function nextUnreviewed() {
  if (!state.pairs.length || state.busy) return;
  const total = state.pairs.length;
  const find = (predicate) => {
    for (let offset = 1; offset <= total; offset += 1) {
      const index = (state.index + offset) % total;
      if (predicate(state.pairs[index])) return index;
    }
    return -1;
  };
  let target = find((pair) => !state.reviewEntries[pair.name] && !pair.maskPath);
  if (target < 0) target = find((pair) => !state.reviewEntries[pair.name]);
  if (target < 0) target = find((pair) => !pair.maskPath);
  if (target < 0) {
    showToast('所有图片均已检查');
    return;
  }
  state.index = target;
  closeMaskStats();
  resetAnnotation();
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  updateStatus();
  updateButtons();
  scheduleNavigationRender();
}

function pairSizeKey(pair) {
  return `${pair.beforeUrl}|${pair.afterUrl}|${pair.maskUrl || ''}`;
}

function currentSizeInfo() {
  const pair = currentPair();
  return pair && state.sizeCheck?.key === pairSizeKey(pair) ? state.sizeCheck : null;
}

function editingAfterPhase() {
  return state.viewMode === 'compare' ? state.annotationTransformIndex === 1 : state.mode === 'after';
}

function gridWriteBlocked(info) {
  if (!info) return false;
  return Boolean(info.maskMismatch || (info.mismatch && editingAfterPhase()));
}

async function ensurePairSizeInfo(pair = currentPair()) {
  if (!pair) return null;
  const key = pairSizeKey(pair);
  if (state.sizeCheck?.key === key) return state.sizeCheck;
  if (state.sizeCheckPromise?.key === key) return state.sizeCheckPromise.promise;
  const promise = (async () => {
    const [before, after, mask] = await Promise.all([
      api.imageMetadata(pair.beforePath),
      api.imageMetadata(pair.afterPath),
      pair.maskPath ? api.imageMetadata(pair.maskPath).catch(() => null) : null,
    ]);
    const mismatch = Boolean(before && after
      && (before.width !== after.width || before.height !== after.height));
    const maskMismatch = Boolean(mask && before
      && (mask.width !== before.width || mask.height !== before.height));
    const info = { key, before, after, mask, mismatch, maskMismatch };
    if (currentPair() === pair) {
      state.sizeCheck = info;
      if ((mismatch || maskMismatch) && state.sizeWarningKey !== key) {
        state.sizeWarningKey = key;
        const details = mismatch
          ? `A ${before.width}×${before.height}，B ${after.width}×${after.height}`
          : `Mask ${mask.width}×${mask.height}，A ${before.width}×${before.height}`;
        showToast(`图像尺寸不一致：${details}。请统一网格后再标注。`, 5600);
      }
      if (!state.lastRenderError) updateStatus();
    }
    return info;
  })();
  state.sizeCheckPromise = { key, promise };
  try {
    return await promise;
  } finally {
    if (state.sizeCheckPromise?.key === key) state.sizeCheckPromise = null;
  }
}

async function normalizeMaskGrid(pair, info) {
  if (!info?.before) return false;
  const confirmed = window.confirm(
    `现有 Mask 尺寸为 ${info.mask.width}×${info.mask.height}，A 图像为 ${info.before.width}×${info.before.height}。\n\n`
    + '是否按 A 尺寸最近邻缩放 Mask 并保存为无损 PNG？\n这会改变 Mask 的像素网格。',
  );
  if (!confirmed) return false;
  setBusy(true, '正在统一 Mask 尺寸…');
  try {
    const result = await api.normalizeMask({
      maskPath: pair.maskPath,
      maskDir: state.settings.maskDir,
      pairName: pair.name,
      sourceSize: { width: info.before.width, height: info.before.height },
    });
    const previousUrl = pair.maskUrl;
    pair.maskPath = result.maskPath;
    pair.maskUrl = result.maskUrl;
    removeCachedImage(previousUrl);
    closeMaskStats();
    state.sizeCheck = null;
    state.showMask = true;
    showToast('Mask 已按 A 图像尺寸转换');
    scheduleRender();
    return true;
  } catch (error) {
    showToast(`Mask 尺寸转换失败：${error.message}`, 4800);
    return false;
  } finally {
    setBusy(false);
  }
}

async function ensureWritableMaskGrid(pair = currentPair()) {
  if (!pair) return false;
  let info;
  try {
    info = await ensurePairSizeInfo(pair);
  } catch (error) {
    showToast(`无法读取图像尺寸：${error.message}`, 4800);
    return false;
  }
  if (!info) return false;
  if (info.mismatch && editingAfterPhase()) {
    showToast(`A/B 图像尺寸不一致（A ${info.before.width}×${info.before.height}，B ${info.after.width}×${info.after.height}），请在 A 时相上标注，避免 Mask 错位`, 5600);
    return false;
  }
  if (info.maskMismatch) return normalizeMaskGrid(pair, info);
  return true;
}

function setStatus(message) {
  statusBar.textContent = message;
}

function showToast(message, duration = 2600) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, duration);
}

function setBusy(busy, message = '处理中…') {
  state.busy = busy;
  busyIndicator.textContent = message;
  busyIndicator.hidden = !busy;
  updateButtons();
}

function contrastingColor(hex) {
  const red = parseInt(hex.slice(1, 3), 16);
  const green = parseInt(hex.slice(3, 5), 16);
  const blue = parseInt(hex.slice(5, 7), 16);
  return (red * 299 + green * 587 + blue * 114) / 1000 >= 145 ? '#111111' : '#FFFFFF';
}

function setButtonState(button, active, tone) {
  if (!button) return;
  button.classList.toggle('active', active);
  if (active && tone) button.dataset.tone = tone;
  else delete button.dataset.tone;
}

function updateButtons() {
  setButtonState(buttons.mask, state.showMask, 'blue');
  setButtonState(buttons.qa, Boolean(elements.qaPanel && !elements.qaPanel.hidden), 'purple');
  setButtonState(buttons.annotate, state.annotationMode && state.annotationAction === 'add', 'green');
  if (buttons.annotate) {
    buttons.annotate.textContent = state.annotationTarget === 'yolo-bbox'
      ? '画 YOLO 框'
      : (state.annotationTarget === 'yolo-seg'
        ? '画 YOLO 多边形'
        : (state.annotationTarget === 'overlay' ? '标注 (叠加)' : '彩色标注'));
  }
  setButtonState(buttons.erase, state.annotationMode && state.annotationAction === 'erase', 'orange');
  setButtonState(buttons['replace-color'], state.annotationMode && state.annotationAction === 'replace', 'teal');
  setButtonState(buttons.sam, state.annotationMode && state.annotationAction === 'sam', 'green');
  buttons.erase.textContent = state.annotationMode && state.annotationAction === 'erase'
    ? (state.eraseStyle === 'polygon' ? '区域删标注' : '单删标注')
    : '删标注';
  setButtonState(buttons.blink, state.blinking, 'amber');
  setButtonState(buttons.compare, state.viewMode === 'compare', 'purple');
  setButtonState(buttons.phase, true, state.mode === 'after' ? 'blue' : 'purple');
  buttons.phase.textContent = `时相 ${state.mode === 'after' ? 'B' : 'A'}`;
  const label = currentLabel();
  buttons.labels.textContent = `标签 ${String(state.activeLabelId).padStart(3, '0')}`;
  buttons.labels.style.background = label.color;
  buttons.labels.style.color = contrastingColor(label.color);
  buttons.labels.style.boxShadow = labelPanel.hidden ? '' : 'inset 0 0 0 2px #ffffff';
  const reviewEntry = reviewEntryFor(currentPair());
  setButtonState(buttons['mark-reviewed'], Boolean(reviewEntry), reviewEntry?.status === 'unchanged' ? 'purple' : 'green');
  if (buttons['mark-reviewed']) {
    buttons['mark-reviewed'].textContent = reviewEntry ? '已检查' : '标记检查';
  }
  canvas.classList.toggle('annotating', state.annotationMode);
  for (const button of Object.values(buttons)) button.disabled = state.busy && !['mask', 'phase', 'labels'].includes(button.dataset.action);
}

function syncPathInputs() {
  elements.beforePath.value = state.settings.beforeDir || '';
  elements.afterPath.value = state.settings.afterDir || '';
  elements.maskPath.value = state.settings.maskDir || '';
  if (elements.labelDirPath) elements.labelDirPath.value = state.settings.labelDir || '';
  if (elements.annotationTarget) elements.annotationTarget.value = state.annotationTarget || 'mask';
  updatePathPresentations();
}

function updatePathPresentation(input) {
  input.title = input.value || '尚未选择目录';
  if (document.activeElement !== input) {
    requestAnimationFrame(() => { input.scrollLeft = input.scrollWidth; });
  }
}

function updatePathPresentations() {
  for (const input of [elements.beforePath, elements.afterPath, elements.maskPath, elements.labelDirPath].filter(Boolean)) {
    updatePathPresentation(input);
  }
}

function setPathPanelExpanded(expanded) {
  pathPanel.classList.toggle('expanded', expanded);
  pathPanelToggle.setAttribute('aria-expanded', String(expanded));
  pathPanelToggle.textContent = expanded ? '收起' : '展开';
  updatePathPresentations();
}

function readPathInputs() {
  state.settings = {
    beforeDir: elements.beforePath.value.trim(),
    afterDir: elements.afterPath.value.trim(),
    maskDir: elements.maskPath.value.trim(),
    labelDir: elements.labelDirPath ? elements.labelDirPath.value.trim() : (state.settings.labelDir || ''),
    annotationMode: state.annotationTarget || 'mask',
    yoloMappingMode: state.settings.yoloMappingMode || 'compact',
    maskOpacity: state.maskOpacity,
    blinkIntervalMs: state.blinkIntervalMs,
    recentDatasets: state.settings.recentDatasets || [],
  };
  return state.settings;
}

function pathBase(value) {
  const parts = String(value || '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || String(value || '');
}

function renderRecentDatasets() {
  const select = elements.recentDatasets;
  if (!select) return;
  const recent = state.settings.recentDatasets || [];
  select.replaceChildren(new Option('选择最近数据集…', ''));
  recent.forEach((item, index) => {
    const label = `${pathBase(item.beforeDir)} ↔ ${pathBase(item.afterDir)}`;
    const option = new Option(label, String(index));
    option.title = `${item.beforeDir}\n${item.afterDir}${item.maskDir ? `\n${item.maskDir}` : ''}`;
    select.appendChild(option);
  });
  select.disabled = recent.length === 0;
}

function rememberRecentDataset() {
  if (!state.settings.beforeDir || !state.settings.afterDir) return;
  const entry = {
    beforeDir: state.settings.beforeDir,
    afterDir: state.settings.afterDir,
    maskDir: state.settings.maskDir || '',
    labelDir: state.settings.labelDir || '',
  };
  const key = `${entry.beforeDir}|${entry.afterDir}|${entry.maskDir}`.toLowerCase();
  const recent = [
    entry,
    ...(state.settings.recentDatasets || []).filter((item) => (
      `${item.beforeDir}|${item.afterDir}|${item.maskDir}`.toLowerCase() !== key
    )),
  ].slice(0, 10);
  state.settings.recentDatasets = recent;
  renderRecentDatasets();
  api.saveSettings(state.settings).catch((error) => showToast(`最近数据集保存失败：${error.message}`, 4800));
}

function imageEntryBytes(image) {
  return image.naturalWidth * image.naturalHeight * 4 + (image.__previewBytes || 0);
}

function trimImageCache() {
  while (imageCache.size > 1
    && (imageCacheBytes > IMAGE_CACHE_BUDGET_BYTES || imageCache.size > IMAGE_CACHE_MAX_ENTRIES)) {
    const oldestUrl = imageCache.keys().next().value;
    const entry = imageCache.get(oldestUrl);
    imageCache.delete(oldestUrl);
    imageCacheBytes -= entry?.bytes || 0;
  }
}

function removeCachedImage(url) {
  if (!url) return;
  const entry = imageCache.get(url);
  if (!entry) return;
  imageCache.delete(url);
  imageCacheBytes -= entry.bytes || 0;
}

function releaseCachedImage(url) {
  if (!url) return;
  const entry = imageCache.get(url);
  if (entry?.image) {
    entry.image.onload = null;
    entry.image.onerror = null;
    entry.image.src = '';
  }
  removeCachedImage(url);
}

function clearImageCache() {
  imageCache.clear();
  imageCacheBytes = 0;
}

function refreshImageEntryBytes(url, image) {
  const entry = imageCache.get(url);
  if (!entry) return;
  const nextBytes = imageEntryBytes(image);
  imageCacheBytes += nextBytes - (entry.bytes || 0);
  entry.bytes = nextBytes;
  trimImageCache();
}

function loadImage(url) {
  if (!url) return Promise.reject(new Error('图像路径为空'));
  const cached = imageCache.get(url);
  if (cached) {
    imageCacheHits += 1;
    imageCache.delete(url);
    imageCache.set(url, cached);
    return cached.promise;
  }
  imageCacheMisses += 1;
  const entry = { promise: null, bytes: 0, image: null };
  entry.promise = new Promise((resolve, reject) => {
    const image = new Image();
    entry.image = image;
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => {
      if (imageCache.get(url) === entry) {
        entry.bytes = imageEntryBytes(image);
        imageCacheBytes += entry.bytes;
        trimImageCache();
      }
      resolve(image);
    };
    image.onerror = () => {
      if (imageCache.get(url) === entry) {
        imageCache.delete(url);
        imageCacheBytes -= entry.bytes;
        entry.bytes = 0;
      }
      reject(new Error(`无法载入图像: ${url}`));
    };
    image.src = url;
  });
  imageCache.set(url, entry);
  return entry.promise;
}

async function loadImagePreview(url) {
  const image = await loadImage(url);
  if (!image.previewBitmapPromise) {
    const scale = Math.min(1, PREVIEW_MAX_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
    const resizeWidth = Math.max(1, Math.round(image.naturalWidth * scale));
    const resizeHeight = Math.max(1, Math.round(image.naturalHeight * scale));
    image.previewBitmapPromise = createImageBitmap(image, {
      resizeWidth,
      resizeHeight,
      resizeQuality: 'medium',
    }).then((bitmap) => {
      image.__previewBytes = resizeWidth * resizeHeight * 4;
      refreshImageEntryBytes(url, image);
      return bitmap;
    }).catch(() => image);
  }
  return image.previewBitmapPromise;
}

function scheduleNearbyPrefetch() {
  if (!state.pairs.length || state.busy) return;
  if (prefetchHandle !== null) cancelIdleCallback(prefetchHandle);
  const index = state.index;
  prefetchHandle = requestIdleCallback(() => {
    prefetchHandle = null;
    if (index !== state.index || state.busy) return;
    const current = state.pairs[index];
    if (current) {
      const currentUrls = [current.beforeUrl, current.afterUrl];
      if (state.showMask && current.maskUrl) currentUrls.push(current.maskUrl);
      for (const url of currentUrls) loadImagePreview(url).catch(() => {});
    }
    for (const delta of [-1, 1]) {
      const pair = state.pairs[(index + delta + state.pairs.length) % state.pairs.length];
      if (!pair) continue;
      const urls = state.viewMode === 'compare'
        ? [pair.beforeUrl, pair.afterUrl]
        : [state.mode === 'after' ? pair.afterUrl : pair.beforeUrl];
      if (state.showMask && pair.maskUrl) urls.push(pair.maskUrl);
      for (const url of urls) loadImagePreview(url).catch(() => {});
    }
  }, { timeout: 350 });
}

function pixelRatio() {
  return window.devicePixelRatio || 1;
}

function resizeCanvas() {
  const size = canvasBackingSize(viewer.clientWidth, viewer.clientHeight, pixelRatio());
  const width = size.width;
  const height = size.height;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  if (annotationCanvas.width !== width || annotationCanvas.height !== height) {
    annotationCanvas.width = width;
    annotationCanvas.height = height;
  }
}

let pixelRatioMedia = null;
function watchPixelRatio() {
  if (pixelRatioMedia) pixelRatioMedia.removeEventListener?.('change', handlePixelRatioChange);
  pixelRatioMedia = window.matchMedia(`(resolution: ${pixelRatio()}dppx)`);
  pixelRatioMedia.addEventListener?.('change', handlePixelRatioChange, { once: true });
}

function handlePixelRatioChange() {
  watchPixelRatio();
  scheduleRender();
}

function createTransform(image, clip, commonFit = null) {
  const fit = commonFit ?? Math.min(clip.width / image.naturalWidth, clip.height / image.naturalHeight);
  const scale = Math.max(0.02, fit * state.zoom);
  const displayWidth = Math.max(1, image.naturalWidth * scale);
  const displayHeight = Math.max(1, image.naturalHeight * scale);
  const centerX = clip.x + clip.width / 2 + state.panX;
  const centerY = clip.y + clip.height / 2 + state.panY;
  return {
    sourceWidth: image.naturalWidth,
    sourceHeight: image.naturalHeight,
    displayWidth,
    displayHeight,
    centerX,
    centerY,
    left: centerX - displayWidth / 2,
    top: centerY - displayHeight / 2,
    clip,
  };
}

function drawImageInTransform(image, transform) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
  ctx.clip();
  ctx.imageSmoothingEnabled = !state.fastRender;
  ctx.imageSmoothingQuality = state.fastRender ? 'low' : 'high';
  ctx.drawImage(image, transform.left, transform.top, transform.displayWidth, transform.displayHeight);
  ctx.restore();
}

function sameColor(pixels, leftOffset, rightOffset) {
  return pixels[leftOffset] === pixels[rightOffset]
    && pixels[leftOffset + 1] === pixels[rightOffset + 1]
    && pixels[leftOffset + 2] === pixels[rightOffset + 2];
}

async function yieldMaskRender(renderId) {
  await new Promise((resolve) => requestAnimationFrame(resolve));
  return renderId === state.renderSequence;
}

function clearMaskOverlayCache() {
  maskOverlayCache.clear();
}

function maskOverlayKey(maskImage, transform, geometry) {
  return [
    maskImage.src,
    maskImage.naturalWidth,
    maskImage.naturalHeight,
    transform.displayWidth,
    transform.displayHeight,
    geometry.left,
    geometry.top,
    geometry.width,
    geometry.height,
    pixelRatio(),
  ].join('|');
}

function drawMaskOverlayEntry(entry, transform) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
  ctx.clip();
  ctx.globalAlpha = Math.max(0, Math.min(1, state.maskOpacity / 100));
  ctx.drawImage(entry.fill, entry.left, entry.top);
  ctx.globalAlpha = 1;
  ctx.drawImage(entry.edge, entry.left, entry.top);
  ctx.restore();
}

async function buildMaskOverlay(maskImage, transform, geometry, renderId) {
  const { left, top, width, height } = geometry;
  const scale = pixelRatio();
  const edgeRadius = Math.max(1, Math.round(scale));
  maskScratch.width = width;
  maskScratch.height = height;
  maskScratchContext.clearRect(0, 0, width, height);
  maskScratchContext.imageSmoothingEnabled = false;
  const sourceX = (left - transform.left) * maskImage.naturalWidth / transform.displayWidth;
  const sourceY = (top - transform.top) * maskImage.naturalHeight / transform.displayHeight;
  const sourceWidth = width * maskImage.naturalWidth / transform.displayWidth;
  const sourceHeight = height * maskImage.naturalHeight / transform.displayHeight;
  maskScratchContext.drawImage(maskImage, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
  const imageData = maskScratchContext.getImageData(0, 0, width, height);
  const foreground = new Uint8Array(width * height);
  const edges = new Uint8Array(width * height);

  for (let startY = 0; startY < height; startY += MASK_ROWS_PER_CHUNK) {
    const endPixel = Math.min(height, startY + MASK_ROWS_PER_CHUNK) * width;
    for (let pixel = startY * width; pixel < endPixel; pixel += 1) {
      const offset = pixel * 4;
      const visible = imageData.data[offset] !== 0
        || imageData.data[offset + 1] !== 0
        || imageData.data[offset + 2] !== 0;
      foreground[pixel] = visible ? 1 : 0;
      imageData.data[offset + 3] = visible ? 255 : 0;
    }
    if (endPixel < foreground.length && !await yieldMaskRender(renderId)) return null;
  }

  for (let startY = 0; startY < height; startY += MASK_ROWS_PER_CHUNK) {
    const endY = Math.min(height, startY + MASK_ROWS_PER_CHUNK);
    for (let y = startY; y < endY; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (!foreground[pixel]) continue;
        const offset = pixel * 4;
        let boundary = false;
        if (x > 0) {
          const neighbor = pixel - 1;
          boundary ||= !foreground[neighbor] || !sameColor(imageData.data, offset, neighbor * 4);
        }
        if (!boundary && x + 1 < width) {
          const neighbor = pixel + 1;
          boundary ||= !foreground[neighbor] || !sameColor(imageData.data, offset, neighbor * 4);
        }
        if (!boundary && y > 0) {
          const neighbor = pixel - width;
          boundary ||= !foreground[neighbor] || !sameColor(imageData.data, offset, neighbor * 4);
        }
        if (!boundary && y + 1 < height) {
          const neighbor = pixel + width;
          boundary ||= !foreground[neighbor] || !sameColor(imageData.data, offset, neighbor * 4);
        }
        if (boundary) edges[pixel] = 1;
      }
    }
    if (endY < height && !await yieldMaskRender(renderId)) return null;
  }

  const edgeCanvas = document.createElement('canvas');
  edgeCanvas.width = width;
  edgeCanvas.height = height;
  const edgeContext = edgeCanvas.getContext('2d');
  const edgeImage = edgeContext.createImageData(width, height);
  for (let startY = 0; startY < height; startY += MASK_ROWS_PER_CHUNK) {
    const endY = Math.min(height, startY + MASK_ROWS_PER_CHUNK);
    for (let y = startY; y < endY; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (!edges[y * width + x]) continue;
        for (let dy = -edgeRadius; dy <= edgeRadius; dy += 1) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -edgeRadius; dx <= edgeRadius; dx += 1) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            const offset = (yy * width + xx) * 4;
            edgeImage.data[offset] = 255;
            edgeImage.data[offset + 1] = 0;
            edgeImage.data[offset + 2] = 0;
            edgeImage.data[offset + 3] = 255;
          }
        }
      }
    }
    if (endY < height && !await yieldMaskRender(renderId)) return null;
  }
  if (renderId !== state.renderSequence) return null;

  const fillCanvas = document.createElement('canvas');
  fillCanvas.width = width;
  fillCanvas.height = height;
  fillCanvas.getContext('2d').putImageData(imageData, 0, 0);
  edgeContext.putImageData(edgeImage, 0, 0);
  maskOverlayBuilds += 1;
  return {
    key: maskOverlayKey(maskImage, transform, geometry),
    fill: fillCanvas,
    edge: edgeCanvas,
    left: Math.round(left),
    top: Math.round(top),
  };
}

async function drawMaskOverlay(maskImage, transform, renderId) {
  if (renderId !== state.renderSequence) return;
  if (state.fastRender) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
    ctx.clip();
    ctx.globalAlpha = state.maskOpacity / 100;
    ctx.globalCompositeOperation = 'screen';
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(maskImage, transform.left, transform.top, transform.displayWidth, transform.displayHeight);
    ctx.restore();
    return;
  }
  const left = Math.max(transform.left, transform.clip.x);
  const top = Math.max(transform.top, transform.clip.y);
  const right = Math.min(transform.left + transform.displayWidth, transform.clip.x + transform.clip.width);
  const bottom = Math.min(transform.top + transform.displayHeight, transform.clip.y + transform.clip.height);
  const width = Math.max(0, Math.ceil(right - left));
  const height = Math.max(0, Math.ceil(bottom - top));
  if (!width || !height || renderId !== state.renderSequence) return;
  const geometry = { left, top, width, height };
  const key = maskOverlayKey(maskImage, transform, geometry);
  const cached = maskOverlayCache.get(key);
  if (cached) {
    maskOverlayCache.delete(key);
    maskOverlayCache.set(key, cached);
    drawMaskOverlayEntry(cached, transform);
    return;
  }
  const entry = await buildMaskOverlay(maskImage, transform, geometry, renderId);
  if (!entry || renderId !== state.renderSequence) return;
  maskOverlayCache.set(entry.key, entry);
  while (maskOverlayCache.size > MASK_OVERLAY_CACHE_MAX) {
    maskOverlayCache.delete(maskOverlayCache.keys().next().value);
  }
  drawMaskOverlayEntry(entry, transform);
}

function isYoloVisible() {
  return state.annotationTarget !== 'mask';
}

function isMaskVisible() {
  return state.annotationTarget === 'mask' || state.annotationTarget === 'overlay';
}

function isYoloEditActive() {
  return state.annotationTarget === 'yolo-bbox' || state.annotationTarget === 'yolo-seg' || state.annotationTarget === 'overlay';
}

function currentYoloGeometryMode() {
  return state.annotationTarget === 'yolo-seg' ? 'polygon' : 'bbox';
}

function yoloColorForClass(classId) {
  const mapped = state.yoloClassToLabel?.[classId];
  if (mapped?.color) return mapped.color;
  const fallback = state.labels[classId];
  return fallback?.color || '#4CC9F0';
}

function yoloNameForClass(classId) {
  const mapped = state.yoloClassToLabel?.[classId];
  if (mapped?.name) return mapped.name;
  return state.yoloClasses?.[classId] || `class_${classId}`;
}

async function loadCurrentPairYolo(force = false) {
  const pair = currentPair();
  if (!pair?.labelPath) {
    state.yoloItems = [];
    state.yoloLoadedPath = '';
    state.yoloSelectedIndex = -1;
    return;
  }
  if (!force && state.yoloLoadedPath === pair.labelPath) return;
  try {
    const res = await api.loadPairYolo({
      labelPath: pair.labelPath,
      mappingMode: state.settings.yoloMappingMode || 'compact',
    });
    state.yoloItems = res.items || [];
    state.yoloClasses = res.classes || [];
    state.yoloLabelToClass = res.labelToClass || {};
    state.yoloClassToLabel = res.classToLabel || {};
    state.yoloLoadedPath = pair.labelPath;
    state.yoloSelectedIndex = -1;
  } catch {
    state.yoloItems = [];
    state.yoloLoadedPath = '';
    state.yoloSelectedIndex = -1;
  }
}

async function saveCurrentPairYolo() {
  const pair = currentPair();
  if (!pair?.labelPath) {
    showToast('当前数据集未配置 YOLO 目录');
    return false;
  }
  await api.savePairYolo({
    labelPath: pair.labelPath,
    items: state.yoloItems,
    mappingMode: state.settings.yoloMappingMode || 'compact',
  });
  state.lastUndoType = 'yolo';
  return true;
}

function drawYoloLayerForTransform(transform) {
  if (!transform || !state.showMask || !isYoloVisible()) return;
  const scale = pixelRatio();
  annotationCtx.save();
  annotationCtx.beginPath();
  annotationCtx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
  annotationCtx.clip();

  state.yoloItems.forEach((item, index) => {
    const color = yoloColorForClass(item.classId);
    const name = yoloNameForClass(item.classId);
    const selected = index === state.yoloSelectedIndex;
    annotationCtx.strokeStyle = color;
    annotationCtx.lineWidth = (selected ? 3 : 2) * scale;

    if (item.type === 'bbox') {
      const x1 = transform.left + (item.cx - item.w / 2) * transform.displayWidth;
      const y1 = transform.top + (item.cy - item.h / 2) * transform.displayHeight;
      const w = item.w * transform.displayWidth;
      const h = item.h * transform.displayHeight;
      annotationCtx.fillStyle = selected ? `${color}38` : `${color}1C`;
      annotationCtx.fillRect(x1, y1, w, h);
      annotationCtx.strokeRect(x1, y1, w, h);

      // 标签徽章
      const fontSize = Math.round(11 * scale);
      annotationCtx.font = `600 ${fontSize}px "Microsoft YaHei UI", sans-serif`;
      const textW = annotationCtx.measureText(name).width;
      const badgeH = 16 * scale;
      const badgeY = Math.max(transform.top, y1 - badgeH);
      annotationCtx.fillStyle = color;
      annotationCtx.fillRect(x1, badgeY, textW + 8 * scale, badgeH);
      annotationCtx.fillStyle = contrastingColor(color);
      annotationCtx.fillText(name, x1 + 4 * scale, badgeY + 12 * scale);

      if (selected) {
        const hs = 4 * scale;
        const handles = [
          [x1, y1], [x1 + w / 2, y1], [x1 + w, y1],
          [x1 + w, y1 + h / 2], [x1 + w, y1 + h], [x1 + w / 2, y1 + h],
          [x1, y1 + h], [x1, y1 + h / 2],
        ];
        annotationCtx.fillStyle = '#ffffff';
        annotationCtx.strokeStyle = '#111827';
        annotationCtx.lineWidth = 1.5 * scale;
        for (const [hx, hy] of handles) {
          annotationCtx.fillRect(hx - hs, hy - hs, hs * 2, hs * 2);
          annotationCtx.strokeRect(hx - hs, hy - hs, hs * 2, hs * 2);
        }
      }
    } else if (item.type === 'polygon' && Array.isArray(item.points) && item.points.length >= 3) {
      annotationCtx.beginPath();
      item.points.forEach(([nx, ny], ptIdx) => {
        const px = transform.left + nx * transform.displayWidth;
        const py = transform.top + ny * transform.displayHeight;
        if (ptIdx === 0) annotationCtx.moveTo(px, py);
        else annotationCtx.lineTo(px, py);
      });
      annotationCtx.closePath();
      annotationCtx.fillStyle = selected ? `${color}40` : `${color}22`;
      annotationCtx.fill();
      annotationCtx.stroke();
      if (selected) {
        annotationCtx.fillStyle = '#ffffff';
        for (const [nx, ny] of item.points) {
          const px = transform.left + nx * transform.displayWidth;
          const py = transform.top + ny * transform.displayHeight;
          annotationCtx.beginPath();
          annotationCtx.arc(px, py, 3.5 * scale, 0, Math.PI * 2);
          annotationCtx.fill();
          annotationCtx.stroke();
        }
      }
    }
  });

  // 正在拉取的新矩形框预览
  if (state.yoloDrag?.mode === 'draw' && state.yoloDrag.currentNorm) {
    const { x1, y1, x2, y2 } = state.yoloDrag.currentNorm;
    const minX = transform.left + Math.min(x1, x2) * transform.displayWidth;
    const minY = transform.top + Math.min(y1, y2) * transform.displayHeight;
    const w = Math.abs(x2 - x1) * transform.displayWidth;
    const h = Math.abs(y2 - y1) * transform.displayHeight;
    const color = currentLabel().color;
    annotationCtx.strokeStyle = color;
    annotationCtx.lineWidth = 2 * scale;
    annotationCtx.setLineDash([6 * scale, 4 * scale]);
    annotationCtx.strokeRect(minX, minY, w, h);
    annotationCtx.setLineDash([]);
  }

  // 质检定位高亮框
  if (state.qaHighlightBox) {
    const b = state.qaHighlightBox;
    const rx = transform.left + (b.cx - b.w / 2) * transform.displayWidth;
    const ry = transform.top + (b.cy - b.h / 2) * transform.displayHeight;
    const rw = b.w * transform.displayWidth;
    const rh = b.h * transform.displayHeight;
    annotationCtx.strokeStyle = b.severity === 'error' ? '#ff3b30' : '#ffcc00';
    annotationCtx.lineWidth = 3 * scale;
    annotationCtx.setLineDash([8 * scale, 5 * scale]);
    annotationCtx.strokeRect(rx, ry, rw, rh);
    annotationCtx.setLineDash([]);
  }

  annotationCtx.restore();
}

function drawAnnotationPreview() {
  annotationCtx.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
  for (const transform of state.transforms) {
    drawYoloLayerForTransform(transform);
  }
  if (!state.annotationMode || !state.annotationPoints.length) return;
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!transform) return;
  if (state.annotationAction === 'sam') {
    drawSamPreview(transform);
    return;
  }
  const points = state.annotationPoints.map((point) => ({
    x: transform.left + point.x * transform.displayWidth / transform.sourceWidth,
    y: transform.top + point.y * transform.displayHeight / transform.sourceHeight,
  }));
  const cursor = state.annotationCursor ? {
    x: transform.left + state.annotationCursor.x * transform.displayWidth / transform.sourceWidth,
    y: transform.top + state.annotationCursor.y * transform.displayHeight / transform.sourceHeight,
  } : null;
  const color = state.annotationAction === 'erase' ? '#ff5c35' : currentLabel().color;
  const scale = pixelRatio();
  annotationCtx.save();
  annotationCtx.beginPath();
  annotationCtx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
  annotationCtx.clip();
  annotationCtx.strokeStyle = color;
  annotationCtx.fillStyle = '#ffffff';
  annotationCtx.lineWidth = 2 * scale;
  if (points.length >= 2) {
    annotationCtx.beginPath();
    annotationCtx.moveTo(points[0].x, points[0].y);
    for (const point of points.slice(1)) annotationCtx.lineTo(point.x, point.y);
    annotationCtx.stroke();
  }
  if (cursor) {
    const lastPoint = points[points.length - 1];
    annotationCtx.beginPath();
    annotationCtx.moveTo(lastPoint.x, lastPoint.y);
    annotationCtx.lineTo(cursor.x, cursor.y);
    annotationCtx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
    annotationCtx.lineWidth = 4 * scale;
    annotationCtx.setLineDash([7 * scale, 5 * scale]);
    annotationCtx.stroke();
    annotationCtx.beginPath();
    annotationCtx.moveTo(lastPoint.x, lastPoint.y);
    annotationCtx.lineTo(cursor.x, cursor.y);
    annotationCtx.strokeStyle = '#ffffff';
    annotationCtx.lineWidth = 2 * scale;
    annotationCtx.setLineDash([7 * scale, 5 * scale]);
    annotationCtx.stroke();
    annotationCtx.setLineDash([]);
  }
  for (const point of points) {
    annotationCtx.beginPath();
    annotationCtx.arc(point.x, point.y, 4 * scale, 0, Math.PI * 2);
    annotationCtx.fill();
    annotationCtx.strokeStyle = color;
    annotationCtx.lineWidth = 2 * scale;
    annotationCtx.stroke();
  }
  annotationCtx.restore();
}

function drawSamPreview(transform) {
  const scale = pixelRatio();
  if (state.samMask) {
    const maskSize = state.samMaskSize || {
      width: transform.sourceWidth,
      height: transform.sourceHeight,
    };
    const label = currentLabel();
    const sizeKey = `${maskSize.width}x${maskSize.height}`;
    if (state.samMask !== samPreviewMask || label.color !== samPreviewColor || sizeKey !== samPreviewSizeKey) {
      samScratch.width = maskSize.width;
      samScratch.height = maskSize.height;
      const pixels = samScratchContext.createImageData(maskSize.width, maskSize.height);
      const red = parseInt(label.color.slice(1, 3), 16);
      const green = parseInt(label.color.slice(3, 5), 16);
      const blue = parseInt(label.color.slice(5, 7), 16);
      const pixelCount = Math.min(state.samMask.length, maskSize.width * maskSize.height);
      for (let pixel = 0; pixel < pixelCount; pixel += 1) {
        if (!state.samMask[pixel]) continue;
        const offset = pixel * 4;
        pixels.data[offset] = red;
        pixels.data[offset + 1] = green;
        pixels.data[offset + 2] = blue;
        pixels.data[offset + 3] = 118;
      }
      samScratchContext.putImageData(pixels, 0, 0);
      samPreviewMask = state.samMask;
      samPreviewColor = label.color;
      samPreviewSizeKey = sizeKey;
      samPreviewBuilds += 1;
    }
    annotationCtx.save();
    annotationCtx.beginPath();
    annotationCtx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
    annotationCtx.clip();
    annotationCtx.imageSmoothingEnabled = false;
    annotationCtx.drawImage(samScratch, transform.left, transform.top, transform.displayWidth, transform.displayHeight);
    annotationCtx.restore();
  }
  annotationCtx.save();
  annotationCtx.beginPath();
  annotationCtx.rect(transform.clip.x, transform.clip.y, transform.clip.width, transform.clip.height);
  annotationCtx.clip();
  for (const point of state.annotationPoints) {
    const x = transform.left + point.x * transform.displayWidth / transform.sourceWidth;
    const y = transform.top + point.y * transform.displayHeight / transform.sourceHeight;
    annotationCtx.beginPath();
    annotationCtx.arc(x, y, 6 * scale, 0, Math.PI * 2);
    annotationCtx.fillStyle = point.positive === false ? '#ff4f67' : '#39e58c';
    annotationCtx.fill();
    annotationCtx.strokeStyle = '#ffffff';
    annotationCtx.lineWidth = 2 * scale;
    annotationCtx.stroke();
    annotationCtx.fillStyle = '#07111f';
    annotationCtx.font = `bold ${12 * scale}px sans-serif`;
    annotationCtx.textAlign = 'center';
    annotationCtx.textBaseline = 'middle';
    annotationCtx.fillText(point.positive === false ? '−' : '+', x, y);
  }
  annotationCtx.restore();
}

function updateStatus() {
  const pair = currentPair();
  if (!pair) {
    setStatus('目录不存在或没有同名配对图片，请重新选择 A 和 B 目录。');
    return;
  }
  const label = currentLabel();
  const view = state.viewMode === 'compare' ? '左右对比 A｜B' : (state.mode === 'after' ? 'B' : 'A');
  const mask = isYoloVisible()
    ? `YOLO: ${state.yoloItems.length} 个目标${state.yoloSelectedIndex >= 0 ? ` (已选 #${state.yoloSelectedIndex + 1})` : ''}`
    : (state.showMask ? (pair.maskPath ? `MASK ON: ${pair.maskPath.split(/[\\/]/).pop()}` : 'NO MASK') : 'MASK OFF');
  let annotation = '';
  if (state.annotationMode) {
    if (state.annotationAction === 'sam') {
      const score = state.samMask ? `，置信度 ${Math.round(state.samScore * 100)}%` : '';
      annotation = ` | AI 圈选：左键目标点，Shift+左键/右键排除点，Enter确认${score}`;
    } else if (state.annotationAction === 'replace') {
      annotation = ` | 替换颜色：点击已有标注区域，替换为 ${label.name} ${label.color}，成功后自动退出`;
    } else if (state.annotationAction === 'erase') {
      annotation = state.eraseStyle === 'polygon'
        ? ` | 区域删除：左键连续加点，短按右键/Enter删除区域`
        : ` | 单删标注：左键删除一个连通标注，再按 E 切换区域删除`;
    } else if (isYoloEditActive() && currentYoloGeometryMode() === 'bbox') {
      annotation = ` | ${label.name}：左键拖拽拉框，Esc退出`;
    } else annotation = ` | ${label.name}：左键加点，短按右键/Enter保存`;
    annotation += state.annotationAction === 'replace'
      ? '，按 W/Esc 取消'
      : (isYoloEditActive() && currentYoloGeometryMode() === 'bbox' && state.annotationAction === 'add'
        ? ''
        : `，Backspace撤回，Esc取消，点数 ${state.annotationPoints.length}`);
  }
  const sizeInfo = currentSizeInfo();
  const sizeWarning = sizeInfo?.mismatch
    ? ' | A/B 尺寸不一致'
    : (sizeInfo?.maskMismatch ? ' | Mask 尺寸不一致' : '');
  const { annotated, reviewed } = reviewCounts();
  const progress = `标注 ${annotated}/${state.pairs.length} 检查 ${reviewed}/${state.pairs.length}`;
  const unmatched = state.loadSummary
    && (state.loadSummary.onlyBeforeCount || state.loadSummary.onlyAfterCount)
    ? ` | 未配对 A ${state.loadSummary.onlyBeforeCount} B ${state.loadSummary.onlyAfterCount}`
    : '';
  setStatus(`${state.index + 1}/${state.pairs.length} [${progress}] | ${view} | ${pair.name} | ${mask} | 标签 ${String(state.activeLabelId).padStart(3, '0')}：${label.name} ${label.color}${annotation}${sizeWarning}${unmatched}`);
}

async function render() {
  resizeCanvas();
  const renderId = ++state.renderSequence;
  const renderIndex = state.index;
  const fastRender = state.fastRender;
  state.lastRenderError = '';
  ctx.fillStyle = '#111315';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  state.transforms = [];
  const pair = currentPair();
  emptyState.hidden = Boolean(pair);
  if (!pair) {
    updateButtons();
    updateStatus();
    return;
  }
  ensurePairSizeInfo(pair).catch(() => {});
  try {
    if (isYoloVisible()) await loadCurrentPairYolo();
    const maskPromise = state.showMask && isMaskVisible() && pair.maskUrl
      ? (fastRender ? loadImagePreview(pair.maskUrl) : loadImage(pair.maskUrl))
      : null;
    if (state.viewMode === 'compare') {
      const [before, after] = await Promise.all([loadImage(pair.beforeUrl), loadImage(pair.afterUrl)]);
      const [beforeDrawable, afterDrawable] = fastRender
        ? await Promise.all([loadImagePreview(pair.beforeUrl), loadImagePreview(pair.afterUrl)])
        : [before, after];
      if (renderId !== state.renderSequence) return;
      const half = canvas.width / 2;
      const leftClip = { x: 0, y: 0, width: half, height: canvas.height };
      const rightClip = { x: half, y: 0, width: canvas.width - half, height: canvas.height };
      const commonFit = Math.min(
        leftClip.width / before.naturalWidth,
        leftClip.height / before.naturalHeight,
        rightClip.width / after.naturalWidth,
        rightClip.height / after.naturalHeight,
      );
      state.transforms = [createTransform(before, leftClip, commonFit), createTransform(after, rightClip, commonFit)];
      drawImageInTransform(beforeDrawable, state.transforms[0]);
      drawImageInTransform(afterDrawable, state.transforms[1]);
      if (maskPromise) {
        const mask = await maskPromise;
        await drawMaskOverlay(mask, state.transforms[0], renderId);
        await drawMaskOverlay(mask, state.transforms[1], renderId);
      }
      const scale = pixelRatio();
      ctx.strokeStyle = '#3c4043';
      ctx.lineWidth = 2 * scale;
      ctx.beginPath(); ctx.moveTo(half, 0); ctx.lineTo(half, canvas.height); ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.font = `bold ${16 * scale}px "Microsoft YaHei UI"`;
      ctx.fillText('A', 14 * scale, 25 * scale); ctx.fillText('B', half + 14 * scale, 25 * scale);
    } else {
      const imageUrl = state.mode === 'after' ? pair.afterUrl : pair.beforeUrl;
      const image = await loadImage(imageUrl);
      const drawable = fastRender ? await loadImagePreview(imageUrl) : image;
      if (renderId !== state.renderSequence) return;
      const clip = { x: 0, y: 0, width: canvas.width, height: canvas.height };
      state.transforms = [createTransform(image, clip)];
      drawImageInTransform(drawable, state.transforms[0]);
      if (maskPromise) await drawMaskOverlay(await maskPromise, state.transforms[0], renderId);
    }
    if (renderId !== state.renderSequence) return;
    drawAnnotationPreview();
    state.lastRenderedIndex = renderIndex;
    if (!state.fastRender) scheduleNearbyPrefetch();
  } catch (error) {
    state.lastRenderError = error?.message || String(error);
    setStatus(`图像显示失败：${state.lastRenderError}`);
  }
  updateButtons();
  if (!state.lastRenderError) updateStatus();
}

function scheduleRender(fast = false) {
  clearTimeout(navigationRenderTimer);
  navigationRenderTimer = null;
  state.fastRender = fast;
  cancelAnimationFrame(renderFrame);
  clearTimeout(renderSettleTimer);
  renderSettleTimer = null;
  renderFrame = requestAnimationFrame(() => render());
  if (fast) {
    renderSettleTimer = setTimeout(() => {
      renderSettleTimer = null;
      state.fastRender = false;
      render();
    }, 90);
  }
}

function scheduleNavigationRender() {
  clearTimeout(navigationRenderTimer);
  navigationRenderTimer = setTimeout(() => {
    navigationRenderTimer = null;
    scheduleRender(true);
  }, NAVIGATION_RENDER_INTERVAL_MS);
}

function resetView() {
  state.zoom = 1;
  state.panX = 0;
  state.panY = 0;
  state.drag = null;
  scheduleRender();
}

function clearAnnotationDraft() {
  state.annotationPoints = [];
  state.annotationCursor = null;
  state.annotationTransformIndex = null;
  drawAnnotationPreview();
}

async function removeLastAnnotationPoint() {
  if (!state.annotationPoints.length) return false;
  state.annotationPoints.pop();
  if (state.annotationAction === 'sam') {
    state.samMask = null;
    state.samMaskSize = null;
    if (state.annotationPoints.length) await updateSamPrediction();
  }
  if (!state.annotationPoints.length) state.annotationCursor = null;
  drawAnnotationPreview();
  updateStatus();
  return true;
}

function resetAnnotation() {
  const cancelledSam = state.annotationMode && state.annotationAction === 'sam';
  state.samRequestId += 1;
  state.annotationMode = false;
  state.annotationAction = 'add';
  state.eraseStyle = 'single';
  clearAnnotationDraft();
  state.samMask = null;
  state.samMaskSize = null;
  state.samScore = 0;
  if (cancelledSam && state.busy) setBusy(false);
}

async function loadWorkspace() {
  if (state.busy) return;
  readPathInputs();
  if (!state.settings.maskDir && state.settings.beforeDir && state.settings.afterDir) {
    const suggested = await api.suggestMaskDir(state.settings).catch(() => '');
    if (suggested) {
      elements.maskPath.value = suggested;
      updatePathPresentation(elements.maskPath);
      readPathInputs();
    }
  }
  if (elements.labelDirPath && !state.settings.labelDir && state.settings.beforeDir && state.settings.afterDir) {
    const suggestedLabel = await api.suggestLabelDir(state.settings).catch(() => '');
    if (suggestedLabel) {
      elements.labelDirPath.value = suggestedLabel;
      updatePathPresentation(elements.labelDirPath);
      readPathInputs();
    }
  }
  await api.saveSettings(state.settings);
  if (!state.settings.beforeDir || !state.settings.afterDir) {
    showToast('请先选择 A 和 B 文件夹');
    return;
  }
  setBusy(true, '正在读取配对图片…');
  try {
    const loaded = await api.loadPairs(state.settings);
    state.pairs = Array.isArray(loaded) ? loaded : (loaded.pairs || []);
    state.loadSummary = Array.isArray(loaded) ? null : (loaded.summary || null);
    if (loaded.labelDir && elements.labelDirPath && !elements.labelDirPath.value.trim()) {
      elements.labelDirPath.value = loaded.labelDir;
      state.settings.labelDir = loaded.labelDir;
      updatePathPresentation(elements.labelDirPath);
    }
    state.yoloLoadedPath = '';
    state.yoloItems = [];
    state.qaHighlightBox = null;
    await loadReviewState();
    state.index = 0;
    state.lastDeletedIndex = null;
    state.lastUndoType = null;
    state.sizeCheck = null;
    state.sizeWarningKey = '';
    closeMaskStats();
    state.statsRows = [];
    state.statsMeta = null;
    clearImageCache();
    clearMaskOverlayCache();
    resetAnnotation();
    state.zoom = 1; state.panX = 0; state.panY = 0;
    rememberRecentDataset();
    const summary = state.loadSummary;
    if (summary) {
      const unmatched = summary.onlyBeforeCount + summary.onlyAfterCount;
      const detail = unmatched
        ? `，未配对 A ${summary.onlyBeforeCount} / B ${summary.onlyAfterCount}`
        : '';
      showToast(`已载入 ${state.pairs.length} 组（A ${summary.beforeCount}，B ${summary.afterCount}，Mask ${summary.maskCount}${detail}）`, unmatched ? 5600 : 2800);
    } else {
      showToast(`已载入 ${state.pairs.length} 组同名图片`);
    }
    if (state.pairs.length) setPathPanelExpanded(false);
  } catch (error) {
    state.pairs = [];
    state.loadSummary = null;
    state.reviewEntries = {};
    state.reviewPath = '';
    showToast(`载入失败：${error.message}`, 4200);
  } finally {
    setBusy(false);
    await render();
  }
}

async function chooseDirectory(kind) {
  const inputMap = {
    before: elements.beforePath,
    after: elements.afterPath,
    mask: elements.maskPath,
    labelDir: elements.labelDirPath,
  };
  const input = inputMap[kind];
  if (!input) return;
  const names = {
    before: '选择 A 图片目录',
    after: '选择 B 图片目录',
    mask: '选择 Mask 图片目录',
    labelDir: '选择 YOLO 标签目录 (labels)',
  };
  const selected = await api.chooseDirectory({ title: names[kind], defaultPath: input.value.trim() });
  if (selected) {
    input.value = selected;
    updatePathPresentation(input);
    if (kind !== 'mask' && !elements.maskPath.value.trim()) {
      const suggested = await api.suggestMaskDir({
        beforeDir: elements.beforePath.value.trim(),
        afterDir: elements.afterPath.value.trim(),
      }).catch(() => '');
      if (suggested) {
        elements.maskPath.value = suggested;
        updatePathPresentation(elements.maskPath);
      }
    }
  }
}

function navigate(delta) {
  if (!state.pairs.length || state.busy) return;
  state.index = (state.index + delta + state.pairs.length) % state.pairs.length;
  state.qaHighlightBox = null;
  state.yoloSelectedIndex = -1;
  closeMaskStats();
  resetAnnotation();
  state.zoom = 1; state.panX = 0; state.panY = 0;
  updateStatus();
  scheduleNavigationRender();
}

function togglePhase() {
  if (!state.pairs.length) return;
  state.mode = state.mode === 'after' ? 'before' : 'after';
  scheduleRender();
  if (state.annotationMode && state.annotationAction === 'sam' && state.annotationPoints.length) {
    state.samMask = null;
    state.samMaskSize = null;
    updateSamPrediction();
  }
}

function restartBlinkTimer() {
  clearInterval(state.blinkTimer);
  state.blinkTimer = null;
  if (state.blinking) state.blinkTimer = setInterval(togglePhase, state.blinkIntervalMs);
}

function toggleBlink() {
  state.blinking = !state.blinking;
  if (state.blinking) {
    if (state.viewMode === 'compare') state.viewMode = 'single';
  }
  restartBlinkTimer();
  updateButtons();
  scheduleRender();
}

function toggleCompare() {
  if (!state.pairs.length || state.busy) return;
  state.viewMode = state.viewMode === 'single' ? 'compare' : 'single';
  if (state.viewMode === 'compare' && state.blinking) toggleBlink();
  resetAnnotation();
  scheduleRender();
}

function toggleAnnotation(action, requestedEraseStyle = null) {
  if (!state.pairs.length || state.busy) return;
  const yoloMode = isYoloEditActive();
  if (!yoloMode && ['erase', 'replace'].includes(action) && !currentPair().maskPath) {
    showToast(`当前图片没有 Mask，无法${action === 'replace' ? '替换颜色' : '删除标注区域'}`);
    return;
  }
  if (yoloMode && ['erase', 'replace'].includes(action) && !state.yoloItems.length) {
    showToast(`当前图片没有 YOLO 标注，无法${action === 'replace' ? '修改类别' : '删除标注'}`);
    return;
  }
  if (state.annotationMode && state.annotationAction === action) {
    if (!yoloMode && action === 'erase' && state.eraseStyle === 'single' && requestedEraseStyle !== 'single') {
      state.eraseStyle = 'polygon';
      state.annotationPoints = [];
      state.annotationCursor = null;
      state.annotationTransformIndex = null;
      showToast('已切换为区域删除：左键连续打点，短按右键完成');
    } else resetAnnotation();
  } else {
    state.annotationMode = true;
    state.annotationAction = action;
    state.eraseStyle = action === 'erase' ? (requestedEraseStyle || 'single') : 'single';
    state.annotationPoints = [];
    state.annotationCursor = null;
    state.annotationTransformIndex = null;
    if (action === 'replace') {
      showToast(yoloMode ? `修改类别：点击已有 YOLO 标注，替换为 ${currentLabel().name}` : `替换颜色：点击已有标注区域，替换为 ${currentLabel().name}`);
    }
    if (!yoloMode && action === 'erase' && state.eraseStyle === 'polygon') {
      showToast('区域删除：左键连续打点，短按右键完成');
    }
    if (yoloMode && action === 'add') {
      showToast(currentYoloGeometryMode() === 'polygon' ? 'YOLO 多边形：左键打点，Enter/右键保存' : 'YOLO 拉框：左键按下拖拽绘制矩形框');
    }
  }
  updateButtons();
  scheduleRender();
}

function samImagePath() {
  const pair = currentPair();
  if (!pair) return null;
  if (state.viewMode === 'compare') return state.annotationTransformIndex === 0 ? pair.beforePath : pair.afterPath;
  return state.mode === 'after' ? pair.afterPath : pair.beforePath;
}

function toggleSamAnnotation() {
  if (!state.pairs.length || state.busy) return;
  if (state.annotationMode && state.annotationAction === 'sam') {
    resetAnnotation();
  } else {
    if (state.blinking) toggleBlink();
    resetAnnotation();
    state.annotationMode = true;
    state.annotationAction = 'sam';
    showToast('AI 圈选：左键点目标，Shift+左键或右键点不要的区域');
  }
  updateButtons();
  scheduleRender();
}

async function updateSamPrediction() {
  if (!state.annotationMode || state.annotationAction !== 'sam' || !state.annotationPoints.length) return;
  const imagePath = samImagePath();
  if (!imagePath) return;
  const sizeInfo = await ensurePairSizeInfo(currentPair()).catch(() => null);
  if (gridWriteBlocked(sizeInfo)) return;
  const requestId = ++state.samRequestId;
  setBusy(true, 'SAM 正在识别点击区域…');
  try {
    await api.prepareSamImage({ imagePath });
    const result = await api.predictSamMask({ imagePath, points: state.annotationPoints });
    if (requestId !== state.samRequestId) return;
    state.samMask = result.mask;
    state.samMaskSize = result.maskSize || null;
    state.samScore = result.score;
    drawAnnotationPreview();
    updateStatus();
  } catch (error) {
    if (requestId === state.samRequestId) {
      state.samMask = null;
      state.samMaskSize = null;
      showToast(`SAM 圈选失败：${error.message}；仍可使用 Q 多边形标注`, 5200);
    }
  } finally {
    if (requestId === state.samRequestId) setBusy(false);
  }
}

async function confirmSamMask() {
  if (!state.samMask || state.busy) {
    showToast('请先点击目标并等待 SAM 生成候选区域');
    return;
  }
  const pair = currentPair();
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!pair || !transform) return;

  if (isYoloEditActive()) {
    if (!pair.labelPath) {
      showToast('未配置 YOLO 标签目录');
      return;
    }
    setBusy(true, '正在将 SAM 圈选转换为 YOLO 标注…');
    try {
      const res = await api.samToYolo({
        labelPath: pair.labelPath,
        labelId: state.activeLabelId,
        yoloMode: currentYoloGeometryMode(),
        mask: state.samMask,
        maskSize: state.samMaskSize || { width: transform.sourceWidth, height: transform.sourceHeight },
        mappingMode: state.settings.yoloMappingMode || 'compact',
      });
      await loadCurrentPairYolo(true);
      state.showMask = true;
      state.lastUndoType = 'yolo';
      resetAnnotation();
      showToast(`SAM 已生成 ${res.added} 个 ${currentLabel().name} YOLO 标注`);
    } catch (error) {
      showToast(`SAM 转 YOLO 失败：${error.message}`, 4800);
    } finally {
      setBusy(false);
      scheduleRender();
    }
    return;
  }

  if (!pair.maskPath && !state.settings.maskDir) {
    showToast('请先选择 Mask 保存目录');
    return;
  }
  if (!(await ensureWritableMaskGrid(pair))) return;
  setBusy(true, '正在写入 SAM 圈选区域…');
  try {
    const result = await api.mergeBinaryMask({
      pairName: pair.name,
      maskPath: pair.maskPath,
      maskDir: state.settings.maskDir,
      sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
      mask: state.samMask,
      maskSize: state.samMaskSize || { width: transform.sourceWidth, height: transform.sourceHeight },
      color: currentLabel().color,
    });
    const previousMaskUrl = pair.maskUrl;
    pair.maskPath = result.maskPath;
    pair.maskUrl = result.maskUrl;
    removeCachedImage(previousMaskUrl);
    closeMaskStats();
    state.showMask = true;
    state.lastUndoType = 'mask';
    resetAnnotation();
    showToast(`SAM 已写入 ${result.changedPixels.toLocaleString()} 个 ${currentLabel().name} 像素`);
  } catch (error) {
    showToast(`SAM Mask 保存失败：${error.message}`, 4800);
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * canvas.width / rect.width,
    y: (event.clientY - rect.top) * canvas.height / rect.height,
  };
}

function toImagePoint(point, clampToEdge = false) {
  const transformLocked = state.annotationTransformIndex != null && state.annotationPoints.length > 0;
  const candidates = !transformLocked
    ? state.transforms.map((transform, index) => [transform, index])
    : [[state.transforms[state.annotationTransformIndex], state.annotationTransformIndex]];
  for (const [transform, index] of candidates) {
    const imagePoint = canvasPointToImage(transform, point, clampToEdge);
    if (!imagePoint) continue;
    state.annotationTransformIndex = index;
    return imagePoint;
  }
  return null;
}

function toLockedImagePoint(point, clampToEdge = false) {
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  return canvasPointToImage(transform, point, clampToEdge);
}

async function eraseConnectedAt(point) {
  const pair = currentPair();
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!pair?.maskPath || !transform) return;
  if (!(await ensureWritableMaskGrid(pair))) return;
  setBusy(true, '正在删除同色连通区域…');
  try {
    const result = await api.eraseConnected({
      maskPath: pair.maskPath,
      sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
      point,
    });
    if (result.deletedPixels) {
      const previousMaskUrl = pair.maskUrl;
      pair.maskPath = result.maskPath || pair.maskPath;
      pair.maskUrl = result.maskUrl;
      removeCachedImage(previousMaskUrl);
      closeMaskStats();
      state.showMask = true;
      state.lastUndoType = 'mask';
      resetAnnotation();
      showToast(`已删除 ${result.deletedPixels.toLocaleString()} 个 Mask 像素`);
    } else {
      state.annotationTransformIndex = null;
      showToast('点击位置是黑色背景，没有可删除标注');
    }
  } catch (error) {
    showToast(`删除标注失败：${error.message}`, 4200);
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

async function replaceConnectedColorAt(point) {
  const pair = currentPair();
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!pair?.maskPath || !transform) return;
  if (!(await ensureWritableMaskGrid(pair))) return;
  const label = currentLabel();
  setBusy(true, `正在替换为 ${label.name}…`);
  try {
    const result = await api.replaceConnectedColor({
      maskPath: pair.maskPath,
      sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
      point,
      color: label.color,
    });
    if (result.replacedPixels || result.alreadySelected) {
      const previousMaskUrl = pair.maskUrl;
      pair.maskPath = result.maskPath || pair.maskPath;
      pair.maskUrl = result.maskUrl;
      removeCachedImage(previousMaskUrl);
      closeMaskStats();
      state.showMask = true;
      if (result.replacedPixels) state.lastUndoType = 'mask';
      resetAnnotation();
      showToast(result.alreadySelected
        ? `该区域已经是 ${label.name} ${label.color}`
        : `已将 ${result.replacedPixels.toLocaleString()} 个 Mask 像素替换为 ${label.name}`);
    } else {
      state.annotationTransformIndex = null;
      showToast('点击位置是黑色背景，请点击已有标注区域');
    }
  } catch (error) {
    showToast(`替换颜色失败：${error.message}`, 4200);
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

async function finishPolygon() {
  if (state.annotationAction === 'erase' && state.eraseStyle !== 'polygon') {
    showToast('单删模式请用左键点击一个标注；再按 E 可切换区域删除');
    return;
  }
  if (!state.annotationMode || state.annotationPoints.length < 3 || state.busy) {
    if (state.annotationMode) showToast('多边形至少需要 3 个点');
    return;
  }
  const pair = currentPair();
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!pair || !transform) return;

  if (isYoloEditActive() && state.annotationAction === 'add') {
    if (!pair.labelPath) { showToast('未配置 YOLO 标签目录'); return; }
    const normPoints = state.annotationPoints.map((pt) => [
      Math.max(0, Math.min(1, pt.x / transform.sourceWidth)),
      Math.max(0, Math.min(1, pt.y / transform.sourceHeight)),
    ]);
    const classId = state.yoloLabelToClass?.[state.activeLabelId] ?? 0;
    setBusy(true, '正在保存 YOLO 多边形…');
    try {
      state.yoloItems.push({ type: 'polygon', classId, points: normPoints });
      await saveCurrentPairYolo();
      state.showMask = true;
      clearAnnotationDraft();
      showToast(`已写入 YOLO 多边形：${currentLabel().name}`);
    } catch (error) {
      showToast(`YOLO 多边形保存失败：${error.message}`, 4500);
    } finally {
      setBusy(false);
      scheduleRender();
    }
    return;
  }

  if (!pair.maskPath && !state.settings.maskDir) {
    showToast('请先选择 Mask 保存目录');
    return;
  }
  if (!(await ensureWritableMaskGrid(pair))) return;
  const points = [...state.annotationPoints];
  const erase = state.annotationAction === 'erase';
  setBusy(true, erase ? '正在删除多边形标注…' : '正在保存彩色标注…');
  try {
    const result = await api.paintPolygon({
      pairName: pair.name,
      maskPath: pair.maskPath,
      maskDir: state.settings.maskDir,
      sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
      points,
      color: currentLabel().color,
      erase,
    });
    const previousMaskUrl = pair.maskUrl;
    pair.maskPath = result.maskPath;
    pair.maskUrl = result.maskUrl;
    removeCachedImage(previousMaskUrl);
    closeMaskStats();
    state.showMask = true;
    state.lastUndoType = 'mask';
    if (erase) resetAnnotation();
    else clearAnnotationDraft();
    showToast(erase ? '多边形标注已删除' : `已写入 ${currentLabel().name} ${currentLabel().color}`);
  } catch (error) {
    showToast(`Mask 保存失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

async function deleteCurrentPair() {
  const pair = currentPair();
  if (!pair || state.busy) return;
  setBusy(true, '正在移动当前图片组…');
  try {
    const result = await api.deletePair({ pair, ...state.settings });
    state.lastDeletedIndex = state.index;
    state.lastUndoType = 'delete';
    state.pairs.splice(state.index, 1);
    state.index = Math.min(state.index, Math.max(0, state.pairs.length - 1));
    clearImageCache();
    closeMaskStats();
    resetAnnotation();
    showToast(`已移动到 ${result.deletedRoot || 'deleted_pairs'}：${pair.name}`);
  } catch (error) {
    showToast(`删除移动失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
    resetView();
  }
}

async function undoDelete() {
  if (state.busy) return false;
  setBusy(true, '正在撤销删除…');
  try {
    const pair = await api.undoDelete(state.settings);
    if (!pair) {
      showToast('没有可撤销的删除');
      return false;
    }
    const insertAt = Math.min(state.lastDeletedIndex ?? state.pairs.length, state.pairs.length);
    state.pairs.splice(insertAt, 0, pair);
    state.index = insertAt;
    state.lastDeletedIndex = null;
    state.lastUndoType = null;
    state.sizeCheck = null;
    clearImageCache();
    resetAnnotation();
    showToast(`已恢复：${pair.name}`);
    return true;
  } catch (error) {
    showToast(`撤销删除失败：${error.message}`, 4500);
    return false;
  } finally {
    setBusy(false);
    resetView();
  }
}

async function undoMaskEdit() {
  if (state.busy) return false;
  const pair = currentPair();
  if (!pair || (!pair.maskPath && !state.settings.maskDir)) return false;
  setBusy(true, '正在撤销 Mask 修改…');
  try {
    state.renderSequence += 1;
    releaseCachedImage(pair.maskUrl);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const result = await api.undoMaskEdit({
      maskPath: pair.maskPath,
      maskDir: state.settings.maskDir,
      pairName: pair.name,
    });
    if (!result) return false;
    const previousUrl = pair.maskUrl;
    pair.maskPath = result.maskPath || null;
    pair.maskUrl = result.maskUrl || null;
    removeCachedImage(previousUrl);
    removeCachedImage(pair.maskUrl);
    closeMaskStats();
    state.showMask = true;
    state.sizeCheck = null;
    state.lastUndoType = 'mask';
    resetAnnotation();
    showToast(result.maskPath ? '已撤销一次 Mask 修改' : '已撤销新建 Mask');
    scheduleRender();
    return true;
  } catch (error) {
    showToast(`撤销 Mask 失败：${error.message}`, 4800);
    return false;
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

async function undoYoloEdit() {
  const pair = currentPair();
  if (!pair?.labelPath) return false;
  try {
    const res = await api.undoPairYolo({ labelPath: pair.labelPath });
    if (!res?.undone) return false;
    await loadCurrentPairYolo(true);
    state.showMask = true;
    showToast('已撤销当前图片最近一次 YOLO 修改');
    scheduleRender();
    return true;
  } catch (error) {
    showToast(`撤销 YOLO 失败：${error.message}`, 4200);
    return false;
  }
}

async function undoLastAction() {
  if (state.busy) return;
  if (state.lastUndoType === 'delete') {
    if (await undoDelete()) return;
  }
  if (state.lastUndoType === 'yolo' || isYoloEditActive()) {
    if (await undoYoloEdit()) return;
  }
  if (await undoMaskEdit()) return;
  if (await undoYoloEdit()) return;
  if (state.lastUndoType !== 'delete') await undoDelete();
}

async function permanentDeleteCurrent() {
  const pair = currentPair();
  if (!pair || state.busy) return;
  const files = [pair.beforePath, pair.afterPath, pair.maskPath].filter(Boolean).join('\n');
  if (!window.confirm(`将永久删除这组文件，无法撤销：\n\n${pair.name}\n\n${files}\n\n确定继续吗？`)) return;
  setBusy(true, '正在彻底删除…');
  try {
    await api.permanentDelete(pair);
    state.pairs.splice(state.index, 1);
    state.index = Math.min(state.index, Math.max(0, state.pairs.length - 1));
    clearImageCache();
    closeMaskStats();
    resetAnnotation();
    showToast(`已彻底删除：${pair.name}`);
  } catch (error) {
    showToast(`彻底删除失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
    resetView();
  }
}

async function swapCurrentPairFiles() {
  const pair = currentPair();
  if (!pair || state.busy) return;
  if (state.annotationMode && state.annotationPoints.length) {
    showToast('请先保存或取消当前多边形，再互换 A、B 原始文件');
    return;
  }
  setBusy(true, '正在互换 A、B 原始文件…');
  try {
    const updated = await api.swapPairFiles(pair);
    clearImageCache();
    Object.assign(pair, updated);
    resetAnnotation();
    showToast(`A、B 原始文件已互换：${pair.name}`);
  } catch (error) {
    showToast(`互换失败：${error.message}`, 5200);
  } finally {
    setBusy(false);
    scheduleRender();
  }
}

function sortedLabelIds() {
  return Array.from({ length: 256 }, (_, index) => index).sort((left, right) => {
    const pinDiff = Number(Boolean(state.labels[right]?.pinned)) - Number(Boolean(state.labels[left]?.pinned));
    return pinDiff || left - right;
  });
}

function selectLabelEditor(labelId, scroll = false) {
  const id = Math.max(0, Math.min(255, Number(labelId) || 0));
  state.selectedLabelId = id;
  const label = state.labels[id];
  elements.labelId.value = id;
  elements.labelName.value = label.name;
  elements.labelColor.value = label.color;
  state.capturedShortcut = label.shortcut || '';
  elements.labelShortcut.value = state.capturedShortcut;
  elements.pinLabel.textContent = label.pinned ? '取消置顶' : '置顶标签';
  for (const row of labelList.children) row.classList.toggle('selected', Number(row.dataset.id) === id);
  if (scroll) labelList.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'center' });
}

function renderLabelList() {
  labelList.replaceChildren();
  for (const id of sortedLabelIds()) {
    const label = state.labels[id];
    const row = document.createElement('div');
    row.className = 'label-row';
    row.dataset.id = id;
    row.style.background = label.color;
    row.style.color = contrastingColor(label.color);
    row.innerHTML = `<span>${id === state.activeLabelId ? '▶' : ''}${label.pinned ? '★' : ''}</span>`
      + `<strong>${String(id).padStart(3, '0')}</strong><span></span><span></span><span class="shortcut"></span>`;
    row.children[2].textContent = label.name;
    row.children[3].textContent = label.color;
    row.children[4].textContent = label.shortcut ? `[${label.shortcut}]` : '';
    row.addEventListener('click', () => selectLabelEditor(id));
    row.addEventListener('dblclick', () => saveLabel(true));
    labelList.appendChild(row);
  }
  selectLabelEditor(state.selectedLabelId, true);
}

function toggleLabelPanel(force) {
  const shouldShow = force ?? labelPanel.hidden;
  labelPanel.hidden = !shouldShow;
  if (shouldShow) {
    state.selectedLabelId = state.activeLabelId;
    renderLabelList();
    labelPanel.focus?.();
  } else {
    state.capturingShortcut = false;
    elements.captureShortcut.classList.remove('capturing');
    elements.captureShortcut.textContent = '录入快捷键';
    canvas.focus();
  }
  updateButtons();
}

async function persistLabels() {
  const saved = await api.saveLabels({ activeLabelId: state.activeLabelId, labels: state.labels });
  state.labels = saved.labels;
}

async function setActiveLabel(labelId, announce = true) {
  state.activeLabelId = Number(labelId);
  state.selectedLabelId = state.activeLabelId;
  await persistLabels();
  if (isYoloEditActive() && state.yoloSelectedIndex >= 0 && !state.annotationMode && state.yoloItems[state.yoloSelectedIndex]) {
    const classId = state.yoloLabelToClass?.[state.activeLabelId];
    if (classId !== undefined) {
      state.yoloItems[state.yoloSelectedIndex].classId = classId;
      await saveCurrentPairYolo();
      if (announce) showToast(`已将选中目标改为 ${currentLabel().name}`);
    }
  } else if (announce) {
    showToast(`当前标签：${String(state.activeLabelId).padStart(3, '0')} ${currentLabel().name} ${currentLabel().color}`);
  }
  updateButtons();
  updateStatus();
  if (!labelPanel.hidden) renderLabelList();
  scheduleRender();
}

async function saveLabel(useLabel) {
  const id = state.selectedLabelId;
  const name = elements.labelName.value.trim().slice(0, 64) || `标签 ${id}`;
  const color = elements.labelColor.value.toUpperCase();
  const shortcut = normalizeShortcut(state.capturedShortcut);
  const colorChanged = Boolean(state.labels[id] && state.labels[id].color.toUpperCase() !== color);
  if (color === '#000000') {
    showToast('黑色用于未标注背景，请选择其他颜色');
    return;
  }
  for (const [otherId, other] of Object.entries(state.labels)) {
    if (Number(otherId) !== id && other.color.toUpperCase() === color) {
      showToast(`该颜色已被标签 ${String(otherId).padStart(3, '0')}“${other.name}”使用`);
      return;
    }
    if (shortcut && Number(otherId) !== id && normalizeShortcut(other.shortcut) === shortcut) {
      showToast(`快捷键 ${shortcut} 已被标签 ${String(otherId).padStart(3, '0')} 使用`);
      return;
    }
  }
  if (shortcut && reservedShortcuts.has(shortcut)) {
    showToast(`${shortcut} 是软件功能快捷键，不能分配给标签`);
    return;
  }
  state.labels[id] = { ...state.labels[id], name, color, shortcut };
  if (useLabel) state.activeLabelId = id;
  await persistLabels();
  renderLabelList();
  updateButtons();
  scheduleRender();
  showToast(`已保存标签 ${String(id).padStart(3, '0')}${useLabel ? ' 并设为当前' : ''}${colorChanged ? '；已有 Mask 不会自动改色' : ''}`, colorChanged ? 4200 : 2600);
}

async function importLabelsFromFile() {
  if (state.busy) return;
  if (!window.confirm('导入标签配置会覆盖当前 256 个标签，确定继续吗？')) return;
  try {
    const imported = await api.importLabels();
    if (!imported) return;
    state.labels = imported.labels;
    state.activeLabelId = imported.activeLabelId;
    state.selectedLabelId = imported.activeLabelId;
    closeMaskStats();
    if (!labelPanel.hidden) renderLabelList();
    updateButtons();
    updateStatus();
    scheduleRender();
    showToast(`已导入标签：${imported.importedPath || ''}`, 4200);
  } catch (error) {
    showToast(`标签导入失败：${error.message}`, 4800);
  }
}

async function exportLabelsToFile() {
  try {
    const filePath = await api.exportLabels();
    if (filePath) showToast(`标签已导出：${filePath}`, 4200);
  } catch (error) {
    showToast(`标签导出失败：${error.message}`, 4800);
  }
}

async function togglePin() {
  const label = state.labels[state.selectedLabelId];
  label.pinned = !label.pinned;
  await persistLabels();
  renderLabelList();
  showToast(label.pinned ? '标签已置顶' : '已取消置顶');
}

function beginShortcutCapture() {
  state.capturingShortcut = true;
  elements.captureShortcut.classList.add('capturing');
  elements.captureShortcut.textContent = '请按快捷键…';
  elements.labelShortcut.value = '';
  window.focus();
}

function hitTestYoloHandle(transform, item, canvasPt) {
  if (!item || item.type !== 'bbox') return -1;
  const x1 = transform.left + (item.cx - item.w / 2) * transform.displayWidth;
  const y1 = transform.top + (item.cy - item.h / 2) * transform.displayHeight;
  const w = item.w * transform.displayWidth;
  const h = item.h * transform.displayHeight;
  const handles = [
    [x1, y1], [x1 + w / 2, y1], [x1 + w, y1],
    [x1 + w, y1 + h / 2], [x1 + w, y1 + h], [x1 + w / 2, y1 + h],
    [x1, y1 + h], [x1, y1 + h / 2],
  ];
  const tol = 8 * pixelRatio();
  return handles.findIndex(([hx, hy]) => Math.abs(canvasPt.x - hx) <= tol && Math.abs(canvasPt.y - hy) <= tol);
}

function pointInPolygonNorm(nx, ny, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    const intersect = ((yi > ny) !== (yj > ny)) && (nx < ((xj - xi) * (ny - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function hitTestYoloItem(normX, normY) {
  for (let i = state.yoloItems.length - 1; i >= 0; i -= 1) {
    const item = state.yoloItems[i];
    if (item.type === 'bbox') {
      if (normX >= item.cx - item.w / 2 && normX <= item.cx + item.w / 2
        && normY >= item.cy - item.h / 2 && normY <= item.cy + item.h / 2) {
        return i;
      }
    } else if (item.type === 'polygon' && Array.isArray(item.points)) {
      if (pointInPolygonNorm(normX, normY, item.points)) return i;
    }
  }
  return -1;
}

function toggleQaPanel(force) {
  if (!elements.qaPanel) return;
  const nextHidden = force === undefined ? !elements.qaPanel.hidden : !force;
  elements.qaPanel.hidden = nextHidden;
  updateButtons();
}

function renderQaResults() {
  if (!elements.qaList) return;
  elements.qaList.replaceChildren();
  const report = state.qaReport;
  if (!report) {
    if (elements.qaSummaryBadge) elements.qaSummaryBadge.textContent = '';
    if (elements.qaFooterInfo) elements.qaFooterInfo.textContent = '点击“检查当前图”或“扫描全量”';
    return;
  }
  const filter = elements.qaFilterSeverity?.value || 'all';
  const rows = [];
  for (const entry of report.results || []) {
    for (const issue of entry.issues || []) {
      if (filter !== 'all' && issue.severity !== filter) continue;
      rows.push(issue);
    }
  }
  if (elements.qaSummaryBadge) {
    elements.qaSummaryBadge.textContent = `通过率 ${report.passRate ?? 100}% | E:${report.errorTotal || 0} W:${report.warningTotal || 0}`;
  }
  if (elements.qaFooterInfo) {
    elements.qaFooterInfo.textContent = `已扫描 ${report.scanned} 组 · 显示 ${rows.length} 条问题`;
  }
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'stats-empty';
    empty.textContent = '未发现标注质量问题';
    elements.qaList.appendChild(empty);
    return;
  }
  for (const issue of rows.slice(0, 300)) {
    const item = document.createElement('div');
    item.className = `qa-item ${issue.severity}`;
    const head = document.createElement('div');
    head.className = 'qa-item-head';
    const pairSpan = document.createElement('span');
    pairSpan.className = 'qa-item-pair';
    pairSpan.textContent = issue.pairName;
    const badge = document.createElement('span');
    badge.className = `qa-badge ${issue.severity}`;
    badge.textContent = issue.severity;
    head.append(pairSpan, badge);

    const msg = document.createElement('div');
    msg.className = 'qa-item-msg';
    msg.textContent = issue.message;

    const actions = document.createElement('div');
    actions.className = 'qa-item-actions';

    const locateBtn = document.createElement('button');
    locateBtn.textContent = '定位';
    locateBtn.addEventListener('click', () => locateQaIssue(issue));
    actions.appendChild(locateBtn);

    if (issue.fixable) {
      const fixBtn = document.createElement('button');
      fixBtn.className = 'positive';
      fixBtn.textContent = '修复';
      fixBtn.addEventListener('click', () => fixQaIssue(issue));
      actions.appendChild(fixBtn);
    }

    const ignoreBtn = document.createElement('button');
    ignoreBtn.textContent = '忽略';
    ignoreBtn.addEventListener('click', () => ignoreQaIssue(issue));
    actions.appendChild(ignoreBtn);

    item.append(head, msg, actions);
    elements.qaList.appendChild(item);
  }
}

async function locateQaIssue(issue) {
  const idx = state.pairs.findIndex((p) => p.name === issue.pairName);
  if (idx >= 0 && idx !== state.index) {
    state.index = idx;
    state.yoloLoadedPath = '';
    resetAnnotation();
    await render();
  }
  state.qaHighlightBox = issue.bbox ? { ...issue.bbox, severity: issue.severity } : null;
  if (issue.bbox && state.transforms[0]) {
    const t = state.transforms[0];
    const targetZoom = Math.min(8, Math.max(1.2, 0.45 / Math.max(0.05, Math.max(issue.bbox.w, issue.bbox.h))));
    state.zoom = targetZoom;
    const cx = (issue.bbox.cx - 0.5) * t.baseWidth * targetZoom;
    const cy = (issue.bbox.cy - 0.5) * t.baseHeight * targetZoom;
    state.panX = -cx;
    state.panY = -cy;
  }
  scheduleRender();
}

async function fixQaIssue(issue) {
  const pair = state.pairs.find((p) => p.name === issue.pairName);
  if (!pair) return;
  try {
    const res = await api.applyQaFix({ pair, issue });
    if (res?.fixed) {
      showToast(res.message);
      if (pair.name === currentPair()?.name) {
        await loadCurrentPairYolo(true);
        scheduleRender();
      }
      await runQaCurrent();
    } else {
      showToast(res?.message || '无法自动修复');
    }
  } catch (error) {
    showToast(`修复失败：${error.message}`, 4200);
  }
}

async function fixAllQaIssues() {
  if (!state.qaReport?.results?.length) {
    showToast('当前没有可修复的质检问题');
    return;
  }
  const fixableList = [];
  for (const entry of state.qaReport.results) {
    const pair = state.pairs.find((p) => p.name === entry.pairName);
    if (!pair) continue;
    // 从后往前收集，降低 itemIndex 删除时的索引偏移风险
    const items = [...(entry.issues || [])].filter((iss) => iss.fixable).sort((a, b) => (b.itemIndex ?? -1) - (a.itemIndex ?? -1));
    for (const issue of items) fixableList.push({ pair, issue });
  }
  if (!fixableList.length) {
    showToast('没有支持自动修复的问题项');
    return;
  }
  setBusy(true, `正在批量修复 ${fixableList.length} 项问题…`);
  let fixedCount = 0;
  try {
    for (const { pair, issue } of fixableList) {
      const res = await api.applyQaFix({ pair, issue }).catch(() => null);
      if (res?.fixed) fixedCount += 1;
    }
    await loadCurrentPairYolo(true);
    scheduleRender();
    showToast(`已自动修复 ${fixedCount} 项问题，正在复检…`);
  } finally {
    setBusy(false);
  }
  if (state.qaReport.scanned <= 1) await runQaCurrent();
  else await runQaScanAll();
}

async function ignoreQaIssue(issue) {
  try {
    await api.ignoreQaIssue({ issue });
    if (state.qaReport?.results) {
      for (const entry of state.qaReport.results) {
        entry.issues = entry.issues.filter((i) => i !== issue);
      }
      state.qaReport.results = state.qaReport.results.filter((e) => e.issues.length > 0);
      renderQaResults();
    }
    showToast('已忽略该告警');
  } catch (error) {
    showToast(`忽略失败：${error.message}`, 4200);
  }
}

function qaOptionsFromUI() {
  return {
    enableChangeCheck: Boolean(elements.qaEnableChange?.checked),
    changeSensitivity: elements.qaSensitivity?.value || 'medium',
    mappingMode: state.settings.yoloMappingMode || 'compact',
  };
}

async function runQaCurrent() {
  const pair = currentPair();
  if (!pair) { showToast('请先载入数据集'); return; }
  toggleQaPanel(true);
  if (elements.qaProgress) {
    elements.qaProgress.hidden = false;
    elements.qaProgress.textContent = `正在检查 ${pair.name}…`;
  }
  try {
    const res = await api.inspectPairQa({ pair, options: qaOptionsFromUI() });
    state.qaReport = {
      scanned: 1,
      cleanPairs: res.issueCount === 0 ? 1 : 0,
      passRate: res.issueCount === 0 ? 100 : 0,
      errorTotal: res.errorCount,
      warningTotal: res.warningCount,
      results: res.issueCount > 0 ? [res] : [],
    };
    renderQaResults();
  } catch (error) {
    showToast(`质检失败：${error.message}`, 4500);
  } finally {
    if (elements.qaProgress) elements.qaProgress.hidden = true;
  }
}

async function runQaScanAll() {
  if (!state.pairs.length) { showToast('请先载入数据集'); return; }
  toggleQaPanel(true);
  state.qaScanning = true;
  if (elements.qaCancelScan) elements.qaCancelScan.hidden = false;
  if (elements.qaProgress) {
    elements.qaProgress.hidden = false;
    elements.qaProgress.textContent = `准备扫描 ${state.pairs.length} 组图片…`;
  }
  const unsub = api.onQaProgress?.((progress) => {
    if (elements.qaProgress) {
      elements.qaProgress.textContent = `正在扫描 ${progress.current}/${progress.total}：${progress.pairName}`;
    }
  });
  try {
    const report = await api.scanDatasetQa({
      pairs: state.pairs,
      options: qaOptionsFromUI(),
    });
    state.qaReport = report;
    renderQaResults();
    showToast(report.aborted ? '已取消全量扫描' : `质检完成：通过率 ${report.passRate}%`);
  } catch (error) {
    showToast(`扫描失败：${error.message}`, 4500);
  } finally {
    unsub?.();
    state.qaScanning = false;
    if (elements.qaCancelScan) elements.qaCancelScan.hidden = true;
    if (elements.qaProgress) elements.qaProgress.hidden = true;
  }
}

async function exportQaReportFile(format) {
  if (!state.qaReport) { showToast('请先运行质检扫描'); return; }
  let content = '';
  if (format === 'json') {
    content = JSON.stringify(state.qaReport, null, 2);
  } else {
    const lines = ['pair_name,severity,code,message'];
    for (const entry of state.qaReport.results || []) {
      for (const iss of entry.issues || []) {
        const msg = `"${String(iss.message || '').replace(/"/g, '""')}"`;
        lines.push(`${iss.pairName},${iss.severity},${iss.code},${msg}`);
      }
    }
    content = `\uFEFF${lines.join('\n')}\n`;
  }
  try {
    const saved = await api.exportQaReport({ content, format });
    if (saved) showToast(`质检报告已导出：${saved}`, 4200);
  } catch (error) {
    showToast(`导出失败：${error.message}`, 4200);
  }
}

async function convertAllMaskToYolo() {
  if (!state.pairs.length) { showToast('请先载入数据集'); return; }
  setBusy(true, '正在将 Mask 批量转换为 YOLO 标签…');
  try {
    const res = await api.convertMaskToYolo({
      pairs: state.pairs,
      yoloMode: currentYoloGeometryMode(),
      mappingMode: state.settings.yoloMappingMode || 'compact',
    });
    await loadCurrentPairYolo(true);
    scheduleRender();
    showToast(`已转换 ${res.converted} 组 Mask → YOLO`);
  } catch (error) {
    showToast(`转换失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
  }
}

async function convertAllYoloToMask() {
  if (!state.pairs.length || !state.settings.maskDir) {
    showToast('请先载入数据集并指定 Mask 目录');
    return;
  }
  setBusy(true, '正在将 YOLO 标签批量转换为 Mask…');
  try {
    const targets = state.pairs.map((p) => ({
      ...p,
      targetMaskPath: p.maskPath || `${state.settings.maskDir.replace(/[\\/]+$/, '')}/${p.name.replace(/\.[^.]+$/, '')}.png`,
    }));
    const res = await api.convertYoloToMask({
      maskDir: state.settings.maskDir,
      pairs: targets,
      mappingMode: state.settings.yoloMappingMode || 'compact',
    });
    clearImageCache();
    showToast(`已转换 ${res.converted} 组 YOLO → Mask，建议重新载入刷新缩略图`);
  } catch (error) {
    showToast(`转换失败：${error.message}`, 4500);
  } finally {
    setBusy(false);
  }
}

async function handleAction(action) {
  const handlers = {
    mask: () => { state.showMask = !state.showMask; scheduleRender(); },
    labels: () => toggleLabelPanel(),
    stats: openMaskStats,
    qa: () => toggleQaPanel(),
    'mask-to-yolo': convertAllMaskToYolo,
    'yolo-to-mask': convertAllYoloToMask,
    annotate: () => toggleAnnotation('add'),
    erase: () => toggleAnnotation('erase'),
    'replace-color': () => toggleAnnotation('replace'),
    'sam': () => toggleSamAnnotation(),
    prev: () => navigate(-1),
    next: () => navigate(1),
    'next-unreviewed': nextUnreviewed,
    'mark-reviewed': toggleReviewed,
    phase: togglePhase,
    blink: toggleBlink,
    compare: toggleCompare,
    delete: deleteCurrentPair,
    'permanent-delete': permanentDeleteCurrent,
    undo: undoLastAction,
    reset: resetView,
    swap: swapCurrentPairFiles,
  };
  await handlers[action]?.();
}

async function handleYoloPointerDown(event, point) {
  if (!state.transforms.length) return true;
  if (!state.annotationMode && state.yoloSelectedIndex >= 0) {
    const selItem = state.yoloItems[state.yoloSelectedIndex];
    for (let tIdx = 0; tIdx < state.transforms.length; tIdx += 1) {
      const transform = state.transforms[tIdx];
      const handleIdx = hitTestYoloHandle(transform, selItem, point);
      if (handleIdx >= 0) {
        state.annotationTransformIndex = tIdx;
        state.yoloDrag = {
          mode: 'resize',
          handle: handleIdx,
          pointerId: event.pointerId,
          transformIndex: tIdx,
          originItem: { ...selItem },
        };
        canvas.setPointerCapture(event.pointerId);
        return true;
      }
    }
  }

  const imagePoint = toImagePoint(point, state.annotationMode && state.annotationAction === 'add');
  const transform = state.transforms[state.annotationTransformIndex ?? 0];
  if (!imagePoint || !transform) {
    if (!state.annotationMode) {
      state.yoloSelectedIndex = -1;
      drawAnnotationPreview();
    }
    return true;
  }
  const tIdx = state.annotationTransformIndex ?? 0;
  const normX = imagePoint.x / transform.sourceWidth;
  const normY = imagePoint.y / transform.sourceHeight;
  const hitIdx = hitTestYoloItem(normX, normY);

  if (state.annotationMode && state.annotationAction === 'erase') {
    if (hitIdx >= 0) {
      state.yoloItems.splice(hitIdx, 1);
      state.yoloSelectedIndex = -1;
      await saveCurrentPairYolo();
      drawAnnotationPreview();
      showToast('已删除 YOLO 标注');
    } else {
      showToast('未点击到 YOLO 标注');
    }
    return true;
  }

  if (state.annotationMode && state.annotationAction === 'replace') {
    if (hitIdx >= 0) {
      const classId = state.yoloLabelToClass?.[state.activeLabelId] ?? 0;
      state.yoloItems[hitIdx].classId = classId;
      await saveCurrentPairYolo();
      drawAnnotationPreview();
      showToast(`已将 YOLO 标注类别修改为 ${currentLabel().name}`);
    } else {
      showToast('未点击到 YOLO 标注');
    }
    return true;
  }

  if (state.annotationMode && state.annotationAction === 'add' && currentYoloGeometryMode() === 'bbox') {
    state.yoloDrag = {
      mode: 'draw',
      pointerId: event.pointerId,
      transformIndex: tIdx,
      startNorm: { x: normX, y: normY },
      currentNorm: { x1: normX, y1: normY, x2: normX, y2: normY },
    };
    canvas.setPointerCapture(event.pointerId);
    return true;
  }

  if (!state.annotationMode) {
    state.yoloSelectedIndex = hitIdx;
    if (hitIdx >= 0 && state.yoloItems[hitIdx].type === 'bbox') {
      state.yoloDrag = {
        mode: 'move',
        pointerId: event.pointerId,
        transformIndex: tIdx,
        startNorm: { x: normX, y: normY },
        originItem: { ...state.yoloItems[hitIdx] },
      };
      canvas.setPointerCapture(event.pointerId);
    }
    drawAnnotationPreview();
    return true;
  }
  return false;
}

canvas.addEventListener('pointerdown', async (event) => {
  if (state.busy) return;
  canvas.focus();
  const point = canvasPoint(event);
  if (event.button === 1) {
    event.preventDefault();
    state.drag = { pointerId: event.pointerId, x: point.x, y: point.y, panX: state.panX, panY: state.panY };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('dragging');
    return;
  }
  if (event.button === 0 && isYoloEditActive() && state.annotationAction !== 'sam') {
    if (await handleYoloPointerDown(event, point)) return;
  }
  if (event.button !== 0 || !state.annotationMode) return;
  if (state.annotationAction === 'sam') {
    const imagePoint = toImagePoint(point, false);
    if (!imagePoint) { showToast('点击位置在图像外'); return; }
    if (!(await ensureWritableMaskGrid(currentPair()))) {
      state.annotationTransformIndex = null;
      return;
    }
    state.annotationPoints.push({ ...imagePoint, positive: !event.shiftKey });
    state.samMask = null;
    state.samMaskSize = null;
    drawAnnotationPreview();
    updateStatus();
    await updateSamPrediction();
    return;
  }
  if (state.annotationAction === 'erase' && event.shiftKey && !state.annotationPoints.length) {
    state.eraseStyle = 'polygon';
    updateButtons();
  }
  const polygonMode = state.annotationAction === 'add'
    || (state.annotationAction === 'erase' && state.eraseStyle === 'polygon');
  const imagePoint = toImagePoint(point, polygonMode);
  if (!imagePoint) {
    showToast('点击位置在图像外');
    return;
  }
  if (state.annotationAction === 'erase' && state.eraseStyle === 'single' && !state.annotationPoints.length) {
    await eraseConnectedAt(imagePoint);
    return;
  }
  if (state.annotationAction === 'replace') {
    await replaceConnectedColorAt(imagePoint);
    return;
  }
  if (!isYoloEditActive() && !state.annotationPoints.length && !(await ensureWritableMaskGrid(currentPair()))) {
    state.annotationTransformIndex = null;
    return;
  }
  state.annotationPoints.push(imagePoint);
  state.annotationCursor = imagePoint;
  drawAnnotationPreview();
  updateStatus();
});

canvas.addEventListener('pointermove', (event) => {
  if (state.drag) {
    if (event.pointerId !== state.drag.pointerId) return;
    const point = canvasPoint(event);
    state.panX = state.drag.panX + point.x - state.drag.x;
    state.panY = state.drag.panY + point.y - state.drag.y;
    scheduleRender(true);
    return;
  }
  if (state.yoloDrag && event.pointerId === state.yoloDrag.pointerId) {
    const transform = state.transforms[state.yoloDrag.transformIndex ?? 0];
    if (transform) {
      const pt = canvasPointToImage(transform, canvasPoint(event), true);
      if (pt) {
        const nx = Math.max(0, Math.min(1, pt.x / transform.sourceWidth));
        const ny = Math.max(0, Math.min(1, pt.y / transform.sourceHeight));
        if (state.yoloDrag.mode === 'draw') {
          state.yoloDrag.currentNorm.x2 = nx;
          state.yoloDrag.currentNorm.y2 = ny;
        } else if (state.yoloDrag.mode === 'move' && state.yoloSelectedIndex >= 0) {
          const dx = nx - state.yoloDrag.startNorm.x;
          const dy = ny - state.yoloDrag.startNorm.y;
          const orig = state.yoloDrag.originItem;
          state.yoloItems[state.yoloSelectedIndex].cx = Math.max(orig.w / 2, Math.min(1 - orig.w / 2, orig.cx + dx));
          state.yoloItems[state.yoloSelectedIndex].cy = Math.max(orig.h / 2, Math.min(1 - orig.h / 2, orig.cy + dy));
        } else if (state.yoloDrag.mode === 'resize' && state.yoloSelectedIndex >= 0) {
          const orig = state.yoloDrag.originItem;
          let x1 = orig.cx - orig.w / 2;
          let y1 = orig.cy - orig.h / 2;
          let x2 = orig.cx + orig.w / 2;
          let y2 = orig.cy + orig.h / 2;
          const h = state.yoloDrag.handle;
          const minW = minNormForPixel(transform.sourceWidth);
          const minH = minNormForPixel(transform.sourceHeight);
          if ([0, 6, 7].includes(h)) x1 = Math.min(nx, x2 - minW);
          if ([2, 3, 4].includes(h)) x2 = Math.max(nx, x1 + minW);
          if ([0, 1, 2].includes(h)) y1 = Math.min(ny, y2 - minH);
          if ([4, 5, 6].includes(h)) y2 = Math.max(ny, y1 + minH);
          state.yoloItems[state.yoloSelectedIndex].cx = (x1 + x2) / 2;
          state.yoloItems[state.yoloSelectedIndex].cy = (y1 + y2) / 2;
          state.yoloItems[state.yoloSelectedIndex].w = x2 - x1;
          state.yoloItems[state.yoloSelectedIndex].h = y2 - y1;
        }
        drawAnnotationPreview();
      }
    }
    return;
  }
  if (state.annotationMode) {
    if (isYoloEditActive() && state.annotationAction === 'add' && currentYoloGeometryMode() === 'bbox') {
      canvas.style.cursor = 'crosshair';
      return;
    }
    const polygonMode = state.annotationAction === 'add'
      || (state.annotationAction === 'erase' && state.eraseStyle === 'polygon');
    if (!polygonMode) return;
    const nextCursor = state.annotationPoints.length
      ? toLockedImagePoint(canvasPoint(event), true)
      : null;
    state.annotationCursor = nextCursor;
    drawAnnotationPreview();
    return;
  }
  if (isYoloEditActive() && state.transforms.length) {
    const pt = canvasPoint(event);
    let nextCursor = '';
    if (state.yoloSelectedIndex >= 0 && state.yoloItems[state.yoloSelectedIndex]) {
      const sel = state.yoloItems[state.yoloSelectedIndex];
      const handleCursors = ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'];
      for (const transform of state.transforms) {
        const hIdx = hitTestYoloHandle(transform, sel, pt);
        if (hIdx >= 0) {
          nextCursor = handleCursors[hIdx];
          break;
        }
      }
    }
    if (!nextCursor) {
      const imgPt = toImagePoint(pt, false);
      const t = state.transforms[state.annotationTransformIndex ?? 0];
      if (imgPt && t && hitTestYoloItem(imgPt.x / t.sourceWidth, imgPt.y / t.sourceHeight) >= 0) {
        nextCursor = 'move';
      }
    }
    canvas.style.cursor = nextCursor;
  } else {
    canvas.style.cursor = '';
  }
});

canvas.addEventListener('pointerleave', () => {
  if (!state.annotationMode || !state.annotationCursor) return;
  state.annotationCursor = null;
  drawAnnotationPreview();
});

canvas.addEventListener('pointerup', async (event) => {
  if (state.yoloDrag && event.pointerId === state.yoloDrag.pointerId) {
    canvas.releasePointerCapture?.(event.pointerId);
    const drag = state.yoloDrag;
    state.yoloDrag = null;
    if (drag.mode === 'draw' && drag.currentNorm) {
      const { x1, y1, x2, y2 } = drag.currentNorm;
      const w = Math.abs(x2 - x1);
      const h = Math.abs(y2 - y1);
      const transform = state.transforms[drag.transformIndex ?? 0];
      if (meetsMinimumBoxSize(w, h, transform?.sourceWidth, transform?.sourceHeight)) {
        const classId = state.yoloLabelToClass?.[state.activeLabelId] ?? 0;
        state.yoloItems.push({
          type: 'bbox',
          classId,
          cx: (x1 + x2) / 2,
          cy: (y1 + y2) / 2,
          w,
          h,
        });
        state.yoloSelectedIndex = state.yoloItems.length - 1;
        await saveCurrentPairYolo();
        showToast(`已添加 YOLO 框：${currentLabel().name}`);
      }
    } else if ((drag.mode === 'move' || drag.mode === 'resize') && state.yoloSelectedIndex >= 0) {
      await saveCurrentPairYolo();
    }
    drawAnnotationPreview();
    return;
  }
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  canvas.releasePointerCapture?.(event.pointerId);
  state.drag = null;
  canvas.classList.remove('dragging');
  state.fastRender = false;
  scheduleRender();
});

canvas.addEventListener('pointercancel', (event) => {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  canvas.releasePointerCapture?.(event.pointerId);
  state.drag = null;
  canvas.classList.remove('dragging');
  state.fastRender = false;
  scheduleRender();
});

canvas.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (state.annotationMode && state.annotationAction === 'sam') {
    const imagePoint = toImagePoint(canvasPoint(event), false);
    if (!imagePoint) { showToast('点击位置在图像外'); return; }
    state.annotationPoints.push({ ...imagePoint, positive: false });
    state.samMask = null;
    state.samMaskSize = null;
    drawAnnotationPreview();
    updateStatus();
    updateSamPrediction();
  } else if (state.annotationMode && state.annotationAction !== 'replace') finishPolygon();
});

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  const point = canvasPoint(event);
  const center = {
    x: state.viewMode === 'compare' ? canvas.width * (point.x < canvas.width / 2 ? 0.25 : 0.75) : canvas.width / 2,
    y: canvas.height / 2,
  };
  const nextZoom = Math.max(0.05, Math.min(20, state.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
  const pan = panForZoomAtPoint(state, nextZoom, point, center);
  state.zoom = nextZoom;
  state.panX = pan.panX;
  state.panY = pan.panY;
  scheduleRender(true);
}, { passive: false });

window.addEventListener('keydown', async (event) => {
  if (event.isComposing) return;
  if (state.capturingShortcut) {
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      state.capturingShortcut = false;
      state.capturedShortcut = state.labels[state.selectedLabelId].shortcut || '';
      elements.labelShortcut.value = state.capturedShortcut;
      elements.captureShortcut.classList.remove('capturing');
      elements.captureShortcut.textContent = '录入快捷键';
      return;
    }
    const captured = eventToShortcut(event);
    if (!captured) return;
    if (reservedShortcuts.has(captured)) {
      showToast(`${captured} 是软件功能快捷键，请换一个组合`);
      return;
    }
    state.capturedShortcut = captured;
    elements.labelShortcut.value = captured;
    state.capturingShortcut = false;
    elements.captureShortcut.classList.remove('capturing');
    elements.captureShortcut.textContent = '录入快捷键';
    showToast(`已录入 ${captured}，点击保存后生效`);
    return;
  }

  const editable = event.target instanceof HTMLInputElement
    || event.target instanceof HTMLTextAreaElement
    || event.target instanceof HTMLSelectElement;
  if (editable) return;

  const shortcut = eventToShortcut(event);
  if (!labelPanel.hidden && shortcut === 'C') {
    event.preventDefault();
    toggleLabelPanel(false);
    return;
  }

  const matchedLabel = Object.entries(state.labels).find(([, label]) => label.shortcut && normalizeShortcut(label.shortcut) === shortcut);
  if (matchedLabel) {
    event.preventDefault();
    await setActiveLabel(Number(matchedLabel[0]));
    return;
  }

  const key = event.key;
  if (key === 'ArrowRight' || shortcut === 'D') { event.preventDefault(); navigate(1); return; }
  if (key === 'ArrowLeft' || shortcut === 'A') { event.preventDefault(); navigate(-1); return; }

  if (state.annotationMode) {
    if (key === ' ' || key === 'Tab') { event.preventDefault(); togglePhase(); return; }
    if (key === 'Enter' && state.annotationAction === 'sam') { event.preventDefault(); await confirmSamMask(); return; }
    if (key === 'Enter' && state.annotationAction !== 'replace') {
      event.preventDefault();
      if (isYoloEditActive() && state.annotationAction === 'add' && currentYoloGeometryMode() === 'bbox') {
        resetAnnotation();
        scheduleRender();
      } else {
        await finishPolygon();
      }
      return;
    }
    if (key === 'Backspace') {
      event.preventDefault();
      await removeLastAnnotationPoint();
      return;
    }
    if (shortcut === 'Ctrl+Z') {
      event.preventDefault();
      if (state.annotationPoints.length) await removeLastAnnotationPoint();
      else await undoLastAction();
      return;
    }
    if (key === 'Escape') { event.preventDefault(); resetAnnotation(); scheduleRender(); return; }
    if (shortcut === 'Q') { event.preventDefault(); toggleAnnotation('add'); return; }
    if (shortcut === 'Shift+E') { event.preventDefault(); toggleAnnotation('erase', 'polygon'); return; }
    if (shortcut === 'E') { event.preventDefault(); toggleAnnotation('erase'); return; }
    if (shortcut === 'W') { event.preventDefault(); toggleAnnotation('replace'); return; }
    if (shortcut === 'F') { event.preventDefault(); toggleSamAnnotation(); return; }
    if (shortcut === 'X') { event.preventDefault(); await swapCurrentPairFiles(); return; }
    if (shortcut === 'S') { event.preventDefault(); state.showMask = !state.showMask; scheduleRender(); return; }
    if (shortcut === 'C') { event.preventDefault(); toggleLabelPanel(); return; }
    return;
  }

  if (key === ' ' || key === 'Tab') { event.preventDefault(); togglePhase(); }
  else if (shortcut === 'B') toggleBlink();
  else if (shortcut === 'V') toggleCompare();
  else if (shortcut === 'X') await swapCurrentPairFiles();
  else if (shortcut === 'S') { state.showMask = !state.showMask; scheduleRender(); }
  else if (shortcut === 'C') toggleLabelPanel();
  else if (shortcut === 'Q') toggleAnnotation('add');
  else if (shortcut === 'Shift+E') toggleAnnotation('erase', 'polygon');
  else if (shortcut === 'E') toggleAnnotation('erase');
  else if (shortcut === 'W') toggleAnnotation('replace');
  else if (shortcut === 'F') toggleSamAnnotation();
  else if (shortcut === 'N') nextUnreviewed();
  else if (shortcut === 'M') await toggleReviewed();
  else if (key === 'Delete' && event.shiftKey) await permanentDeleteCurrent();
  else if ((key === 'Delete' || key === 'Backspace') && isYoloEditActive() && state.yoloSelectedIndex >= 0) {
    event.preventDefault();
    state.yoloItems.splice(state.yoloSelectedIndex, 1);
    state.yoloSelectedIndex = -1;
    await saveCurrentPairYolo();
    drawAnnotationPreview();
    showToast('已删除选中的 YOLO 标注');
  }
  else if (key === 'Delete') await deleteCurrentPair();
  else if (shortcut === 'U') await undoDelete();
  else if (shortcut === 'Ctrl+Z') await undoLastAction();
  else if (key === '+' || key === '=') { state.zoom = Math.min(20, state.zoom * 1.2); scheduleRender(true); }
  else if (key === '-') { state.zoom = Math.max(0.05, state.zoom / 1.2); scheduleRender(true); }
  else if (shortcut === 'R' || shortcut === '0') resetView();
});

for (const button of Object.values(buttons)) button.addEventListener('click', () => handleAction(button.dataset.action));
for (const item of toolPopovers) {
  item.button?.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleToolPopover(item);
  });
  item.panel?.addEventListener('click', (event) => event.stopPropagation());
}
elements.morePopover?.addEventListener('click', (event) => {
  if (event.target.closest('[data-action]')) closeToolPopovers();
});
document.addEventListener('click', () => closeToolPopovers());
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || toolPopovers.every((item) => item.panel.hidden)) return;
  event.stopPropagation();
  closeToolPopovers();
}, true);
elements.maskOpacity.addEventListener('input', () => {
  state.maskOpacity = Number(elements.maskOpacity.value);
  elements.maskOpacityValue.value = `${state.maskOpacity}%`;
  elements.fillSummary.textContent = `${state.maskOpacity}%`;
  scheduleRender();
});
elements.maskOpacity.addEventListener('change', () => {
  state.settings.maskOpacity = state.maskOpacity;
  api.saveSettings(state.settings).catch((error) => showToast(`透明度保存失败：${error.message}`));
});
elements.blinkSpeed.addEventListener('change', () => {
  state.blinkIntervalMs = Number(elements.blinkSpeed.value);
  state.settings.blinkIntervalMs = state.blinkIntervalMs;
  elements.blinkSpeedSummary.textContent = `${state.blinkIntervalMs}ms`;
  restartBlinkTimer();
  const speedName = elements.blinkSpeed.selectedOptions[0]?.textContent || `${state.blinkIntervalMs}ms`;
  showToast(`闪烁速度：${speedName}`);
  api.saveSettings(state.settings).catch((error) => showToast(`闪烁速度保存失败：${error.message}`));
});
for (const button of document.querySelectorAll('[data-load]')) button.addEventListener('click', loadWorkspace);
for (const button of document.querySelectorAll('[data-choose]')) button.addEventListener('click', () => chooseDirectory(button.dataset.choose));
pathPanelToggle.addEventListener('click', () => setPathPanelExpanded(!pathPanel.classList.contains('expanded')));
for (const input of [elements.beforePath, elements.afterPath, elements.maskPath]) {
  input.addEventListener('input', () => updatePathPresentation(input));
  input.addEventListener('blur', () => updatePathPresentation(input));
}
elements.recentDatasets.addEventListener('change', async () => {
  const index = Number(elements.recentDatasets.value);
  const item = (state.settings.recentDatasets || [])[index];
  if (!item) return;
  elements.beforePath.value = item.beforeDir;
  elements.afterPath.value = item.afterDir;
  elements.maskPath.value = item.maskDir || '';
  elements.recentDatasets.value = '';
  updatePathPresentations();
  await loadWorkspace();
});

document.addEventListener('dragover', (event) => { event.preventDefault(); });
document.addEventListener('drop', async (event) => {
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  let droppedPath = '';
  try {
    droppedPath = api.getPathForFile(file);
  } catch {
    droppedPath = '';
  }
  if (!droppedPath) {
    showToast('无法读取拖入的文件夹路径');
    return;
  }
  const dirs = await api.detectDataset(droppedPath).catch(() => null);
  if (!dirs) {
    showToast('请拖入包含 A、B（可选 Mask）的数据集根目录', 5200);
    return;
  }
  elements.beforePath.value = dirs.beforeDir;
  elements.afterPath.value = dirs.afterDir;
  elements.maskPath.value = dirs.maskDir || '';
  updatePathPresentations();
  await loadWorkspace();
});
document.getElementById('label-panel-close').addEventListener('click', () => toggleLabelPanel(false));
document.getElementById('close-label').addEventListener('click', () => toggleLabelPanel(false));
document.getElementById('label-jump').addEventListener('click', () => selectLabelEditor(elements.labelId.value, true));
elements.labelId.addEventListener('change', () => selectLabelEditor(elements.labelId.value, true));
document.getElementById('save-label').addEventListener('click', () => saveLabel(false));
document.getElementById('save-use-label').addEventListener('click', () => saveLabel(true));
elements.pinLabel.addEventListener('click', togglePin);
elements.captureShortcut.addEventListener('click', beginShortcutCapture);
document.getElementById('import-labels').addEventListener('click', importLabelsFromFile);
document.getElementById('export-labels').addEventListener('click', exportLabelsToFile);
document.getElementById('mask-stats').addEventListener('click', openMaskStats);
document.getElementById('stats-close').addEventListener('click', closeMaskStats);
document.getElementById('stats-export').addEventListener('click', exportMaskStatsCsv);
document.getElementById('clear-shortcut').addEventListener('click', () => {
  state.capturedShortcut = '';
  elements.labelShortcut.value = '';
});

elements.annotationTarget?.addEventListener('change', async () => {
  state.annotationTarget = elements.annotationTarget.value;
  state.settings.annotationMode = state.annotationTarget;
  elements.annotationTarget.blur();
  canvas.focus();
  resetAnnotation();
  state.yoloSelectedIndex = -1;
  api.saveSettings(state.settings).catch(() => {});
  await render();
});
if (elements.labelDirPath) {
  elements.labelDirPath.addEventListener('input', () => updatePathPresentation(elements.labelDirPath));
  elements.labelDirPath.addEventListener('blur', () => updatePathPresentation(elements.labelDirPath));
}
document.getElementById('qa-close')?.addEventListener('click', () => toggleQaPanel(false));
document.getElementById('qa-check-current')?.addEventListener('click', runQaCurrent);
document.getElementById('qa-scan-all')?.addEventListener('click', runQaScanAll);
document.getElementById('qa-fix-all')?.addEventListener('click', fixAllQaIssues);
elements.qaCancelScan?.addEventListener('click', () => api.cancelQaScan());
elements.qaFilterSeverity?.addEventListener('change', renderQaResults);
document.getElementById('qa-export-csv')?.addEventListener('click', () => exportQaReportFile('csv'));
document.getElementById('qa-export-json')?.addEventListener('click', () => exportQaReportFile('json'));

new ResizeObserver(() => scheduleRender()).observe(viewer);
watchPixelRatio();

async function initialize() {
  try {
    const [settings, labelData, version] = await Promise.all([
      api.loadSettings(), api.loadLabels(), api.appVersion(),
    ]);
    state.settings = settings;
    state.annotationTarget = settings.annotationMode || 'mask';
    state.maskOpacity = settings.maskOpacity;
    state.blinkIntervalMs = settings.blinkIntervalMs;
    elements.maskOpacity.value = String(state.maskOpacity);
    elements.maskOpacityValue.value = `${state.maskOpacity}%`;
    elements.fillSummary.textContent = `${state.maskOpacity}%`;
    elements.blinkSpeed.value = String(state.blinkIntervalMs);
    elements.blinkSpeedSummary.textContent = `${state.blinkIntervalMs}ms`;
    state.labels = labelData.labels;
    state.activeLabelId = labelData.activeLabelId;
    state.selectedLabelId = state.activeLabelId;
    syncPathInputs();
    renderRecentDatasets();
    updateButtons();
    setStatus(`Electron ${version} 已就绪 | 请选择目录或点击载入`);
    if (settings.beforeDir && settings.afterDir) await loadWorkspace();
    else render();
  } catch (error) {
    setStatus(`程序初始化失败：${error.message}`);
  }
}

window.__APP_SELF_TEST__ = async () => {
  const required = ['image-canvas', 'annotation-canvas', 'label-panel', 'label-shortcut', 'mask-button', 'mask-opacity', 'fill-popover', 'blink-speed', 'blink-speed-popover', 'replace-color-button', 'swap-button', 'more-popover', 'next-unreviewed-button', 'mark-reviewed-button', 'recent-datasets', 'stats-panel', 'mask-stats', 'import-labels', 'export-labels', 'status-bar', 'path-panel-toggle'];
  const domReady = required.every((id) => document.getElementById(id));
  const labelsReady = Object.keys(state.labels).length === 256;
  const wasExpanded = pathPanel.classList.contains('expanded');
  pathPanelToggle.click();
  const pathToggleReady = pathPanel.classList.contains('expanded') !== wasExpanded;
  setPathPanelExpanded(wasExpanded);
  const swapButtonReady = buttons.swap?.dataset.action === 'swap';
  const blinkSpeedReady = [...elements.blinkSpeed.options].map((option) => Number(option.value)).join(',')
    === '150,250,350,600,1000' && Number(elements.blinkSpeed.value) === state.blinkIntervalMs;
  const ratio = pixelRatio();
  const hiDpiReady = canvas.width === Math.max(1, Math.round(viewer.clientWidth * ratio))
    && canvas.height === Math.max(1, Math.round(viewer.clientHeight * ratio))
    && annotationCanvas.width === canvas.width
    && annotationCanvas.height === canvas.height;
  const shortcutModuleReady = typeof window.shortcutUtils?.normalizeShortcut === 'function'
    && window.shortcutUtils.RESERVED_SHORTCUTS.has('F')
    && window.shortcutUtils.RESERVED_SHORTCUTS.has('Shift+E')
    && window.shortcutUtils.RESERVED_SHORTCUTS.has('N')
    && window.shortcutUtils.RESERVED_SHORTCUTS.has('M');
  const bridgeReady = typeof api.getPathForFile === 'function'
    && api.webUtilsAvailable?.() === true
    && typeof api.maskStats === 'function'
    && typeof api.loadReview === 'function'
    && typeof api.exportLabels === 'function';
  const toolbar = document.querySelector('.toolbar');
  const toolbarPopoverReady = (() => {
    const moreButton = document.getElementById('more-button');
    const morePopover = document.getElementById('more-popover');
    const fillButton = document.getElementById('fill-button');
    const fillPopover = document.getElementById('fill-popover');
    moreButton.click();
    const moreOpened = !morePopover.hidden;
    moreButton.click();
    fillButton.click();
    const fillOpened = !fillPopover.hidden;
    fillButton.click();
    return moreOpened && morePopover.hidden && fillOpened && fillPopover.hidden;
  })();
  const toolbarNoScroll = toolbar.scrollWidth <= toolbar.clientWidth + 1;

  let shortcutInputReady = false;
  let composingReady = false;
  let gridCheckReady = false;
  if (labelsReady) {
    const panelWasHidden = labelPanel.hidden;
    try {
      toggleLabelPanel(true);
      const originalName = elements.labelName.value;
      elements.labelName.focus();
      elements.labelName.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
      shortcutInputReady = !labelPanel.hidden;
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'c',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }));
      composingReady = !labelPanel.hidden;
      elements.labelName.value = originalName;
    } finally {
      if (panelWasHidden) toggleLabelPanel(false);
      else toggleLabelPanel(true);
    }

    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    const originalTransformIndex = state.annotationTransformIndex;
    try {
      state.viewMode = 'single';
      state.mode = 'after';
      const blockedOnB = gridWriteBlocked({ mismatch: true, maskMismatch: false });
      state.mode = 'before';
      const allowedOnA = !gridWriteBlocked({ mismatch: true, maskMismatch: false });
      state.viewMode = 'compare';
      state.annotationTransformIndex = 1;
      const blockedCompareB = gridWriteBlocked({ mismatch: true, maskMismatch: false });
      state.annotationTransformIndex = 0;
      const allowedCompareA = !gridWriteBlocked({ mismatch: true, maskMismatch: false });
      const blockedByMask = gridWriteBlocked({ mismatch: false, maskMismatch: true });
      gridCheckReady = blockedOnB && allowedOnA && blockedCompareB && allowedCompareA && blockedByMask;
    } finally {
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      state.annotationTransformIndex = originalTransformIndex;
    }
  }

  return {
    ok: domReady && labelsReady && pathToggleReady && swapButtonReady && blinkSpeedReady
      && hiDpiReady && shortcutModuleReady && bridgeReady && toolbarPopoverReady && toolbarNoScroll
      && shortcutInputReady && composingReady && gridCheckReady,
    domReady,
    labelsReady,
    pathToggleReady,
    swapButtonReady,
    blinkSpeedReady,
    hiDpiReady,
    shortcutModuleReady,
    bridgeReady,
    toolbarPopoverReady,
    toolbarNoScroll,
    shortcutInputReady,
    composingReady,
    gridCheckReady,
  };
};

window.__APP_RENDER_TEST__ = async (settings) => {
  const waitFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  elements.beforePath.value = settings?.beforeDir || '';
  elements.afterPath.value = settings?.afterDir || '';
  elements.maskPath.value = settings?.maskDir || '';
  await loadWorkspace();
  const iterations = Math.min(state.pairs.length, Math.max(1, Number(settings?.iterations) || 1));
  const navigationStarted = performance.now();
  for (let index = 1; index < iterations; index += 1) {
    state.index = index;
    await render();
  }
  const navigationMs = performance.now() - navigationStarted;
  state.viewMode = 'compare';
  state.annotationPoints = [];
  state.annotationTransformIndex = 0;
  await render();
  const afterTransform = state.transforms[1];
  const afterPoint = afterTransform
    ? toImagePoint({ x: afterTransform.centerX, y: afterTransform.centerY })
    : null;
  const afterRoutingReady = Boolean(afterPoint) && state.annotationTransformIndex === 1;
  let auxiliaryLineReady = false;
  let auxiliaryLineAverageMs = null;
  if (afterTransform) {
    const center = { x: afterTransform.sourceWidth * 0.45, y: afterTransform.sourceHeight * 0.5 };
    state.annotationMode = true;
    state.annotationAction = 'add';
    state.annotationTransformIndex = 1;
    state.annotationPoints = [center];
    state.annotationCursor = { x: afterTransform.sourceWidth * 0.6, y: afterTransform.sourceHeight * 0.5 };
    drawAnnotationPreview();
    const startX = Math.round(afterTransform.left + center.x * afterTransform.displayWidth / afterTransform.sourceWidth);
    const endX = Math.round(afterTransform.left + state.annotationCursor.x * afterTransform.displayWidth / afterTransform.sourceWidth);
    const lineY = Math.round(afterTransform.top + center.y * afterTransform.displayHeight / afterTransform.sourceHeight);
    const sampleX = Math.max(0, Math.min(annotationCanvas.width - 1, Math.min(startX, endX)));
    const sampleWidth = Math.max(1, Math.min(annotationCanvas.width - sampleX, Math.abs(endX - startX) + 1));
    const previewPixels = annotationCtx.getImageData(sampleX, Math.max(0, lineY - 3), sampleWidth, 7).data;
    for (let offset = 3; offset < previewPixels.length; offset += 4) {
      if (previewPixels[offset] > 0) { auxiliaryLineReady = true; break; }
    }
    const previewIterations = 300;
    const previewStarted = performance.now();
    for (let index = 0; index < previewIterations; index += 1) {
      state.annotationCursor.x = afterTransform.sourceWidth * (0.5 + (index % 100) / 500);
      drawAnnotationPreview();
    }
    auxiliaryLineAverageMs = Math.round(((performance.now() - previewStarted) / previewIterations) * 1000) / 1000;
    resetAnnotation();
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const step = Math.max(4, Math.floor((canvas.width * canvas.height) / 12000)) * 4;
  let sampled = 0;
  let nonBackground = 0;
  for (let offset = 0; offset < pixels.length; offset += step) {
    sampled += 1;
    if (Math.abs(pixels[offset] - 17) + Math.abs(pixels[offset + 1] - 19) + Math.abs(pixels[offset + 2] - 21) > 18) {
      nonBackground += 1;
    }
  }
  let interaction = null;
  if (settings?.interactionTest && afterTransform) {
    const sourceWidth = afterTransform.sourceWidth;
    const sourceHeight = afterTransform.sourceHeight;
    const polygon = [
      { x: sourceWidth * 0.38, y: sourceHeight * 0.38 },
      { x: sourceWidth * 0.62, y: sourceHeight * 0.38 },
      { x: sourceWidth * 0.62, y: sourceHeight * 0.62 },
      { x: sourceWidth * 0.38, y: sourceHeight * 0.62 },
    ];

    state.showMask = false;
    state.annotationMode = true;
    state.annotationAction = 'add';
    state.annotationTransformIndex = 1;
    state.annotationPoints = polygon;
    await finishPolygon();
    const addAutoMask = state.showMask && state.annotationMode && state.annotationAction === 'add'
      && !state.annotationPoints.length && Boolean(currentPair()?.maskPath);

    state.showMask = false;
    state.annotationMode = true;
    state.annotationAction = 'erase';
    state.eraseStyle = 'single';
    state.annotationTransformIndex = 1;
    await eraseConnectedAt({ x: sourceWidth / 2, y: sourceHeight / 2 });
    const singleEraseAutoMask = state.showMask && !state.annotationMode;

    state.annotationMode = true;
    state.annotationAction = 'add';
    state.annotationTransformIndex = 1;
    state.annotationPoints = polygon;
    await finishPolygon();
    state.showMask = false;
    state.annotationMode = true;
    state.annotationAction = 'erase';
    state.eraseStyle = 'polygon';
    state.annotationTransformIndex = 1;
    state.annotationPoints = polygon;
    await finishPolygon();
    const polygonEraseAutoMask = state.showMask && !state.annotationMode;

    state.annotationMode = false;
    state.eraseStyle = 'single';
    toggleAnnotation('erase');
    const singleModeReady = state.annotationMode && state.eraseStyle === 'single';
    toggleAnnotation('erase');
    const polygonModeReady = state.annotationMode && state.eraseStyle === 'polygon';
    resetAnnotation();

    interaction = {
      ok: addAutoMask && singleEraseAutoMask && polygonEraseAutoMask
        && singleModeReady && polygonModeReady,
      addAutoMask,
      singleEraseAutoMask,
      polygonEraseAutoMask,
      singleModeReady,
      polygonModeReady,
    };
  }
  let overlayCacheTest = null;
  if (settings?.overlayCacheTest && currentPair()) {
    const pair = currentPair();
    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    const originalOpacity = state.maskOpacity;
    const originalZoom = state.zoom;
    const originalPanX = state.panX;
    const originalPanY = state.panY;
    let createdMask = false;
    try {
      resetAnnotation();
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      state.showMask = true;
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      state.fastRender = false;
      await render();
      if (!pair.maskPath && state.settings.maskDir) {
        const transform = state.transforms[0];
        const previousUrl = pair.maskUrl;
        const result = await api.paintPolygon({
          pairName: pair.name,
          maskPath: pair.maskPath,
          maskDir: state.settings.maskDir,
          sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
          points: [
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.8 },
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.8 },
          ],
          color: '#18C060',
        });
        pair.maskPath = result.maskPath;
        pair.maskUrl = result.maskUrl;
        removeCachedImage(previousUrl);
        state.showMask = true;
        createdMask = true;
      }
      clearMaskOverlayCache();
      const buildStart = maskOverlayBuilds;
      await render();
      const buildsOnce = maskOverlayBuilds - buildStart;
      let overlayPixelsReady = true;
      if (createdMask) {
        const transform = state.transforms[0];
        const centerX = Math.round(transform.left + transform.displayWidth * 0.5);
        const centerY = Math.round(transform.top + transform.displayHeight * 0.5);
        const center = ctx.getImageData(centerX, centerY, 1, 1).data;
        let edgeReady = false;
        const edgeX = Math.round(transform.left + transform.displayWidth * 0.2);
        for (let offset = -6; offset <= 6; offset += 1) {
          const sample = ctx.getImageData(edgeX + offset, centerY, 1, 1).data;
          if (sample[0] > 200 && sample[1] < 60 && sample[2] < 60) {
            edgeReady = true;
            break;
          }
        }
        overlayPixelsReady = center[1] > 100 && edgeReady;
      }
      await render();
      const buildsTwice = maskOverlayBuilds - buildStart;
      state.maskOpacity = originalOpacity === 46 ? 20 : 46;
      await render();
      const buildsAfterOpacity = maskOverlayBuilds - buildStart;
      const sizeInfo = await ensurePairSizeInfo(pair);
      if (!sizeInfo?.mismatch) {
        state.mode = 'before';
        await render();
      }
      const buildsAfterPhase = maskOverlayBuilds - buildStart;
      overlayCacheTest = {
        ok: buildsOnce > 0 && buildsTwice === buildsOnce
          && buildsAfterOpacity === buildsOnce && buildsAfterPhase === buildsOnce
          && overlayPixelsReady,
        buildsOnce,
        buildsTwice,
        buildsAfterOpacity,
        buildsAfterPhase,
        overlayPixelsReady,
        cacheSize: maskOverlayCache.size,
      };
    } finally {
      state.maskOpacity = originalOpacity;
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      state.zoom = originalZoom;
      state.panX = originalPanX;
      state.panY = originalPanY;
      resetAnnotation();
      await render();
    }
  }

  let blinkTest = null;
  const blinkIterations = Math.max(0, Number(settings?.blinkIterations) || 0);
  if (blinkIterations && currentPair()) {
    const pair = currentPair();
    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    const originalZoom = state.zoom;
    const originalPanX = state.panX;
    const originalPanY = state.panY;
    try {
      resetAnnotation();
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      state.showMask = true;
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      state.fastRender = false;
      await render();
      if (!pair.maskPath && state.settings.maskDir) {
        const transform = state.transforms[0];
        const previousUrl = pair.maskUrl;
        const result = await api.paintPolygon({
          pairName: pair.name,
          maskPath: pair.maskPath,
          maskDir: state.settings.maskDir,
          sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
          points: [
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.8 },
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.8 },
          ],
          color: '#18C060',
        });
        pair.maskPath = result.maskPath;
        pair.maskUrl = result.maskUrl;
        removeCachedImage(previousUrl);
        await render();
      }
      state.mode = 'before';
      await render();
      state.mode = 'after';
      await render();
      const buildStart = maskOverlayBuilds;
      const samples = [];
      for (let index = 0; index < blinkIterations; index += 1) {
        state.mode = index % 2 === 0 ? 'before' : 'after';
        const started = performance.now();
        await render();
        samples.push(performance.now() - started);
      }
      const builds = maskOverlayBuilds - buildStart;
      samples.sort((left, right) => left - right);
      const averageMs = samples.reduce((sum, value) => sum + value, 0) / samples.length;
      const p95Ms = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
      blinkTest = {
        ok: Boolean(pair.maskPath) && builds === 0 && p95Ms <= 150,
        iterations: blinkIterations,
        builds,
        averageMs: Math.round(averageMs * 10) / 10,
        p95Ms: Math.round(p95Ms * 10) / 10,
        maxMs: Math.round(samples[samples.length - 1] * 10) / 10,
      };
    } finally {
      resetAnnotation();
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      state.zoom = originalZoom;
      state.panX = originalPanX;
      state.panY = originalPanY;
      await render();
    }
  }

  let samPreviewTest = null;
  if (settings?.samPreviewTest && currentPair()) {
    resetAnnotation();
    state.viewMode = 'single';
    state.mode = 'after';
    state.annotationTransformIndex = 0;
    state.showMask = false;
    await render();
    const transform = state.transforms[0];
    state.annotationMode = true;
    state.annotationAction = 'sam';
    state.annotationPoints = [{
      x: transform.sourceWidth / 2,
      y: transform.sourceHeight / 2,
    }];
    state.samMask = new Uint8Array(32 * 32);
    state.samMask[0] = 1;
    state.samMaskSize = { width: 32, height: 32 };
    const buildStart = samPreviewBuilds;
    drawAnnotationPreview();
    const buildsOnce = samPreviewBuilds - buildStart;
    drawAnnotationPreview();
    const buildsTwice = samPreviewBuilds - buildStart;
    samPreviewTest = {
      ok: samScratch.width === 32 && samScratch.height === 32 && buildsOnce > 0 && buildsTwice === buildsOnce,
      previewSize: { width: samScratch.width, height: samScratch.height },
      sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
      buildsOnce,
      buildsTwice,
    };
    resetAnnotation();
    await render();
  }

  let panBenchmark = null;
  const panIterations = Math.max(0, Number(settings?.panIterations) || 0);
  if (panIterations) {
    resetAnnotation();
    state.viewMode = 'single';
    state.mode = 'after';
    state.showMask = true;
    state.zoom = Math.max(1, Number(settings?.panZoom) || 4);
    state.panX = 0;
    state.panY = 0;
    state.fastRender = false;
    await render();
    const transform = state.transforms[0];
    state.annotationMode = true;
    state.annotationAction = 'add';
    state.annotationTransformIndex = 0;
    state.annotationPoints = [
      { x: transform.sourceWidth * 0.4, y: transform.sourceHeight * 0.4 },
      { x: transform.sourceWidth * 0.6, y: transform.sourceHeight * 0.4 },
      { x: transform.sourceWidth * 0.6, y: transform.sourceHeight * 0.6 },
    ];
    for (let index = 0; index < 3; index += 1) {
      state.panX = index * 18;
      state.panY = index * 14;
      state.fastRender = true;
      await render();
    }
    const samples = [];
    for (let index = 0; index < panIterations; index += 1) {
      state.panX = (index % 12) * 18 - 99;
      state.panY = (index % 8) * 14 - 49;
      state.fastRender = true;
      const started = performance.now();
      await render();
      samples.push(performance.now() - started);
    }
    state.fastRender = false;
    await render();
    samples.sort((left, right) => left - right);
    const total = samples.reduce((sum, value) => sum + value, 0);
    panBenchmark = {
      iterations: panIterations,
      zoom: state.zoom,
      averageMs: Math.round(total / samples.length * 10) / 10,
      p95Ms: Math.round(samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] * 10) / 10,
      maxMs: Math.round(samples[samples.length - 1] * 10) / 10,
    };
    resetAnnotation();
  }
  let pageSwitchBenchmark = null;
  if (settings?.pageSwitchBenchmark && state.pairs.length > 1) {
    resetAnnotation();
    state.index = 0;
    state.viewMode = 'single';
    state.mode = 'after';
    state.showMask = true;
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.fastRender = false;
    await render();
    const target = state.pairs[1];
    await Promise.all([target.afterUrl, target.maskUrl].filter(Boolean).map((url) => loadImagePreview(url)));
    const cadenceStarted = performance.now();
    await waitFrame();
    await waitFrame();
    const idleFrameCadenceMs = performance.now() - cadenceStarted;
    const switchStarted = performance.now();
    navigate(1);
    await waitFrame();
    await waitFrame();
    const switchReadyMs = performance.now() - switchStarted;
    state.zoom = Math.max(1, Number(settings?.panZoom) || 4);
    state.panX = 72;
    state.panY = 42;
    const panStarted = performance.now();
    scheduleRender(true);
    await waitFrame();
    await waitFrame();
    const immediatePanMs = performance.now() - panStarted;
    clearTimeout(renderSettleTimer);
    renderSettleTimer = null;
    state.fastRender = false;
    await render();
    pageSwitchBenchmark = {
      idleFrameCadenceMs: Math.round(idleFrameCadenceMs * 10) / 10,
      switchReadyMs: Math.round(switchReadyMs * 10) / 10,
      immediatePanMs: Math.round(immediatePanMs * 10) / 10,
      switchBlockingMs: Math.round(Math.max(0, switchReadyMs - idleFrameCadenceMs) * 10) / 10,
      immediatePanBlockingMs: Math.round(Math.max(0, immediatePanMs - idleFrameCadenceMs) * 10) / 10,
    };
  }
  let rapidNavigationBenchmark = null;
  const rapidNavigationSteps = Math.max(0, Number(settings?.rapidNavigationSteps) || 0);
  if (rapidNavigationSteps && state.pairs.length > 2) {
    resetAnnotation();
    state.index = 0;
    state.viewMode = 'single';
    state.mode = 'after';
    state.showMask = true;
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.fastRender = false;
    await render();
    const idleSamples = [];
    for (let index = 0; index < 8; index += 1) {
      const started = performance.now();
      await waitFrame();
      idleSamples.push(performance.now() - started);
    }
    idleSamples.sort((left, right) => left - right);
    const idleFrameMs = idleSamples[Math.floor(idleSamples.length / 2)];
    const frameSamples = [];
    for (let index = 0; index < rapidNavigationSteps; index += 1) {
      const started = performance.now();
      navigate(1);
      await waitFrame();
      frameSamples.push(performance.now() - started);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    await waitFrame();
    await waitFrame();
    frameSamples.sort((left, right) => left - right);
    const p95FrameMs = frameSamples[Math.min(frameSamples.length - 1, Math.floor(frameSamples.length * 0.95))];
    rapidNavigationBenchmark = {
      steps: rapidNavigationSteps,
      idleFrameMs: Math.round(idleFrameMs * 10) / 10,
      p95FrameMs: Math.round(p95FrameMs * 10) / 10,
      p95BlockingMs: Math.round(Math.max(0, p95FrameMs - idleFrameMs) * 10) / 10,
      finalIndex: state.index,
      renderedIndex: state.lastRenderedIndex,
      expectedIndex: rapidNavigationSteps % state.pairs.length,
    };
  }
  let dimensionCheck = null;
  if (settings?.dimensionTest && currentPair()) {
    const pair = currentPair();
    const info = await ensurePairSizeInfo(pair);
    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    const originalTransformIndex = state.annotationTransformIndex;
    try {
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      const blockedOnB = !(await ensureWritableMaskGrid(pair));
      state.mode = 'before';
      const allowedOnA = await ensureWritableMaskGrid(pair);
      state.viewMode = 'compare';
      state.annotationTransformIndex = 1;
      const blockedCompareB = !(await ensureWritableMaskGrid(pair));
      state.annotationTransformIndex = 0;
      const allowedCompareA = await ensureWritableMaskGrid(pair);
      dimensionCheck = {
        ok: Boolean(info?.mismatch) && blockedOnB && allowedOnA && blockedCompareB && allowedCompareA,
        mismatch: Boolean(info?.mismatch),
        before: info?.before || null,
        after: info?.after || null,
        blockedOnB,
        allowedOnA,
        blockedCompareB,
        allowedCompareA,
      };
    } finally {
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      state.annotationTransformIndex = originalTransformIndex;
    }
  }

  let normalizeTest = null;
  if (settings?.normalizeTest && currentPair()) {
    const pair = currentPair();
    const info = await ensurePairSizeInfo(pair);
    if (info?.maskMismatch) {
      const result = await api.normalizeMask({
        maskPath: pair.maskPath,
        maskDir: state.settings.maskDir,
        pairName: pair.name,
        sourceSize: { width: info.before.width, height: info.before.height },
      });
      const after = await api.imageMetadata(result.maskPath);
      const previousUrl = pair.maskUrl;
      pair.maskPath = result.maskPath;
      pair.maskUrl = result.maskUrl;
      removeCachedImage(previousUrl);
      state.sizeCheck = null;
      state.showMask = true;
      normalizeTest = {
        ok: after.width === info.before.width && after.height === info.before.height
          && result.maskPath.toLowerCase().endsWith('.png'),
        before: info.mask,
        after,
        maskPath: result.maskPath,
      };
      await render();
    } else {
      normalizeTest = { ok: false, reason: 'no mask mismatch' };
    }
  }

  let undoTest = null;
  if (settings?.undoTest && currentPair()) {
    const pair = currentPair();
    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    try {
      resetAnnotation();
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      state.showMask = true;
      await render();
      const transform = state.transforms[0];
      state.annotationMode = true;
      state.annotationAction = 'add';
      state.annotationPoints = [
        { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.2 },
        { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.2 },
        { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.8 },
        { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.8 },
      ];
      await finishPolygon();
      const created = Boolean(pair.maskPath);
      const undone = await undoMaskEdit();
      const cleared = !pair.maskPath && !pair.maskUrl;
      const secondUndo = await undoMaskEdit();
      undoTest = { ok: created && undone && cleared && !secondUndo, created, undone, cleared, secondUndo };
    } finally {
      resetAnnotation();
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      await render();
    }
  }

  let undoExistingTest = null;
  if (settings?.undoExistingTest && currentPair() && state.settings.maskDir) {
    const pair = currentPair();
    const originalMode = state.mode;
    const originalViewMode = state.viewMode;
    try {
      resetAnnotation();
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      state.showMask = true;
      await render();
      const transform = state.transforms[0];
      const sourceSize = { width: transform.sourceWidth, height: transform.sourceHeight };
      const points = [
        { x: sourceSize.width * 0.2, y: sourceSize.height * 0.2 },
        { x: sourceSize.width * 0.8, y: sourceSize.height * 0.2 },
        { x: sourceSize.width * 0.8, y: sourceSize.height * 0.8 },
        { x: sourceSize.width * 0.2, y: sourceSize.height * 0.8 },
      ];
      let result = await api.paintPolygon({
        pairName: pair.name,
        maskPath: pair.maskPath,
        maskDir: state.settings.maskDir,
        sourceSize,
        points,
        color: '#FF0000',
      });
      removeCachedImage(pair.maskUrl);
      pair.maskPath = result.maskPath;
      pair.maskUrl = result.maskUrl;
      await render();
      const sampleMaskColor = async (url) => {
        const image = await loadImage(url);
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = image.naturalWidth;
        sampleCanvas.height = image.naturalHeight;
        const sampleContext = sampleCanvas.getContext('2d');
        sampleContext.drawImage(image, 0, 0);
        const data = sampleContext.getImageData(
          Math.floor(image.naturalWidth / 2),
          Math.floor(image.naturalHeight / 2),
          1,
          1,
        ).data;
        return [data[0], data[1], data[2]];
      };
      const beforeColor = await sampleMaskColor(pair.maskUrl);
      result = await api.paintPolygon({
        pairName: pair.name,
        maskPath: pair.maskPath,
        maskDir: state.settings.maskDir,
        sourceSize,
        points,
        color: '#00FF00',
      });
      removeCachedImage(pair.maskUrl);
      pair.maskPath = result.maskPath;
      pair.maskUrl = result.maskUrl;
      await render();
      const changedColor = await sampleMaskColor(pair.maskUrl);
      const undone = await undoMaskEdit();
      const restoredColor = await sampleMaskColor(pair.maskUrl);
      undoExistingTest = {
        ok: undone
          && beforeColor[0] > 200 && beforeColor[1] < 30
          && changedColor[1] > 200 && changedColor[0] < 30
          && restoredColor[0] > 200 && restoredColor[1] < 30,
        undone,
        beforeColor,
        changedColor,
        restoredColor,
      };
    } finally {
      resetAnnotation();
      state.mode = originalMode;
      state.viewMode = originalViewMode;
      await render();
    }
  }

  let recycleTest = null;
  if (settings?.recycleTest && currentPair()) {
    const pair = currentPair();
    const deleted = await api.deletePair({ pair, ...state.settings });
    const restored = await api.undoDelete(state.settings);
    recycleTest = {
      ok: Boolean(deleted?.deleted && restored && restored.beforePath === pair.beforePath),
      deletedRoot: deleted?.deletedRoot || '',
      restored: Boolean(restored),
    };
    await render();
  }

  let reviewTest = null;
  if (settings?.reviewTest && currentPair()) {
    const pair = currentPair();
    const originalEntries = { ...state.reviewEntries };
    try {
      if (state.reviewEntries[pair.name]) await toggleReviewed();
      const before = Boolean(state.reviewEntries[pair.name]);
      await toggleReviewed();
      const after = Boolean(state.reviewEntries[pair.name]);
      const loaded = await api.loadReview(state.settings);
      const persisted = Boolean(loaded.entries?.[pair.name]);
      await toggleReviewed();
      const reverted = !state.reviewEntries[pair.name];
      reviewTest = { ok: !before && after && persisted && reverted, before, after, persisted, reverted };
    } finally {
      state.reviewEntries = originalEntries;
      await api.saveReview({ ...state.settings, entries: originalEntries }).catch(() => {});
      updateButtons();
      updateStatus();
    }
  }

  let reviewNavTest = null;
  if (settings?.reviewNavTest && state.pairs.length >= 2) {
    const originalEntries = { ...state.reviewEntries };
    const originalIndex = state.index;
    try {
      state.index = 0;
      if (state.reviewEntries[state.pairs[0].name]) await toggleReviewed();
      await toggleReviewed();
      const markedCurrent = Boolean(state.reviewEntries[state.pairs[0].name]);
      nextUnreviewed();
      reviewNavTest = {
        ok: markedCurrent && state.index !== 0,
        markedCurrent,
        targetIndex: state.index,
      };
    } finally {
      state.reviewEntries = originalEntries;
      state.index = originalIndex;
      await api.saveReview({ ...state.settings, entries: originalEntries }).catch(() => {});
      updateButtons();
      updateStatus();
    }
  }

  let statsTest = null;
  if (settings?.statsTest && currentPair() && state.settings.maskDir) {
    const pair = currentPair();
    try {
      resetAnnotation();
      state.viewMode = 'single';
      state.mode = 'after';
      state.annotationTransformIndex = 0;
      state.showMask = true;
      await render();
      if (!pair.maskPath) {
        const transform = state.transforms[0];
        const previousUrl = pair.maskUrl;
        const result = await api.paintPolygon({
          pairName: pair.name,
          maskPath: pair.maskPath,
          maskDir: state.settings.maskDir,
          sourceSize: { width: transform.sourceWidth, height: transform.sourceHeight },
          points: [
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.2 },
            { x: transform.sourceWidth * 0.8, y: transform.sourceHeight * 0.8 },
            { x: transform.sourceWidth * 0.2, y: transform.sourceHeight * 0.8 },
          ],
          color: currentLabel().color,
        });
        removeCachedImage(previousUrl);
        pair.maskPath = result.maskPath;
        pair.maskUrl = result.maskUrl;
        await render();
      }
      await openMaskStats();
      const expectedColor = currentLabel().color.toUpperCase();
      const row = state.statsRows.find((item) => item.color.toUpperCase() === expectedColor);
      statsTest = {
        ok: !elements.statsPanel.hidden && Boolean(row) && row.pixels > 0
          && row.labelId === state.activeLabelId
          && state.statsMeta?.nonBlackPixels >= row.pixels,
        row: row || null,
        total: state.statsMeta?.nonBlackPixels || 0,
      };
      closeMaskStats();
    } finally {
      resetAnnotation();
      await render();
    }
  }

  let loadInfoTest = null;
  if (settings?.loadInfoTest) {
    const recent = state.settings.recentDatasets || [];
    const currentKey = `${state.settings.beforeDir}|${state.settings.afterDir}|${state.settings.maskDir}`.toLowerCase();
    const recentReady = recent.some((item) => (
      `${item.beforeDir}|${item.afterDir}|${item.maskDir}`.toLowerCase() === currentKey
    ));
    const detected = settings.datasetRoot
      ? await api.detectDataset(settings.datasetRoot).catch(() => null)
      : null;
    loadInfoTest = {
      ok: Boolean(state.settings.maskDir) && Boolean(state.loadSummary)
        && state.loadSummary.pairedCount === state.pairs.length
        && recentReady
        && (!settings.datasetRoot || Boolean(detected)),
      maskDir: state.settings.maskDir,
      summary: state.loadSummary,
      recentCount: recent.length,
      detected,
    };
  }

  const panBenchmarkReady = !panBenchmark || panBenchmark.p95Ms <= 16.7;
  const pageSwitchBenchmarkReady = !pageSwitchBenchmark
    || (pageSwitchBenchmark.switchBlockingMs <= 16.7 && pageSwitchBenchmark.immediatePanBlockingMs <= 16.7);
  const rapidNavigationBenchmarkReady = !rapidNavigationBenchmark
    || (rapidNavigationBenchmark.p95BlockingMs <= 16.7
      && rapidNavigationBenchmark.finalIndex === rapidNavigationBenchmark.expectedIndex
      && rapidNavigationBenchmark.renderedIndex === rapidNavigationBenchmark.expectedIndex);
  const ok = state.pairs.length > 0 && !state.lastRenderError
    && nonBackground > sampled * 0.01 && afterRoutingReady && auxiliaryLineReady
    && (!interaction || interaction.ok) && panBenchmarkReady
    && pageSwitchBenchmarkReady && rapidNavigationBenchmarkReady
    && (!dimensionCheck || dimensionCheck.ok)
    && (!normalizeTest || normalizeTest.ok)
    && (!undoTest || undoTest.ok)
    && (!undoExistingTest || undoExistingTest.ok)
    && (!recycleTest || recycleTest.ok)
    && (!reviewTest || reviewTest.ok)
    && (!reviewNavTest || reviewNavTest.ok)
    && (!loadInfoTest || loadInfoTest.ok)
    && (!statsTest || statsTest.ok)
    && (!overlayCacheTest || overlayCacheTest.ok)
    && (!blinkTest || blinkTest.ok)
    && (!samPreviewTest || samPreviewTest.ok)
    && imageCacheBytes <= IMAGE_CACHE_BUDGET_BYTES;
  return {
    ok,
    pairs: state.pairs.length,
    current: currentPair()?.name || '',
    error: state.lastRenderError,
    canvas: `${canvas.width}x${canvas.height}`,
    nonBackground,
    sampled,
    iterations,
    navigationMs: Math.round(navigationMs * 10) / 10,
    averageNavigationMs: Math.round((navigationMs / Math.max(1, iterations - 1)) * 10) / 10,
    afterRoutingReady,
    auxiliaryLineReady,
    auxiliaryLineAverageMs,
    interaction,
    panBenchmark,
    panBenchmarkReady,
    pageSwitchBenchmark,
    pageSwitchBenchmarkReady,
    rapidNavigationBenchmark,
    rapidNavigationBenchmarkReady,
    dimensionCheck,
    normalizeTest,
    undoTest,
    undoExistingTest,
    recycleTest,
    reviewTest,
    reviewNavTest,
    loadInfoTest,
    statsTest,
    overlayCacheTest,
    blinkTest,
    samPreviewTest,
    maskOverlayBuilds,
    maskOverlayCacheEntries: maskOverlayCache.size,
    imageCacheBytes,
    imageCacheEntries: imageCache.size,
    imageCacheHits,
    imageCacheMisses,
    imageCacheHitRate: imageCacheHits + imageCacheMisses
      ? Math.round((imageCacheHits / (imageCacheHits + imageCacheMisses)) * 1000) / 1000
      : 0,
    samPreviewBuilds,
  };
};

initialize();
