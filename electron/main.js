'use strict';

const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  screen,
  shell,
  Tray,
} = require('electron');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const sharp = require('sharp');

const { normalizeLabelDefinitions } = require('./core/labels');
const { readJson, writeJsonAtomic } = require('./core/json-store');
const { loadLabelDocument, saveLabelDocument } = require('./core/label-store');
const { createLogger } = require('./core/logger');
const { createMaskHistory } = require('./core/mask-history');
const {
  IMAGE_EXTENSIONS,
  pathExists,
  resolveMaskTarget,
  scanPairs,
  swapPairFiles,
} = require('./core/pairs');
const {
  clearMaskCache,
  eraseConnected,
  invalidateMaskCache,
  loadRawMask,
  mergeBinaryMask,
  paintPolygon,
  replaceConnectedColor,
  saveRawMask,
} = require('./core/mask-service');
const {
  appendDeletedEntry,
  datasetRootFor,
  deletedRootFor,
  planDeletedMoves,
  readDeletedEntries,
  validateDeletedEntry,
  writeDeletedEntries,
} = require('./core/recycle');
const { loadReviewEntries, saveReviewEntries } = require('./core/review-store');
const { countMaskColors } = require('./core/mask-stats');
const { SamService } = require('./core/sam-service');
const { normalizeBlinkInterval, normalizeRecentDatasets } = require('./core/settings');
const { loadWindowState, saveWindowState } = require('./core/window-state');
const { buildClassMapping } = require('./core/yolo-format');
const {
  binaryMaskToYoloItems,
  clearYoloHistory,
  ensureClassesFile,
  loadPairYolo,
  maskFileToYolo,
  savePairYolo,
  undoPairYolo,
  yoloFileToMask,
} = require('./core/yolo-service');
const { applyQaFix, inspectPair, scanDataset } = require('./core/qa-engine');
const { issueFingerprint, loadQaState, saveQaState } = require('./core/qa-store');

if (process.env.ELECTRON_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.ELECTRON_USER_DATA_DIR));
}

const APP_NAME = '双时相变化检查工具';
const ROOT = path.resolve(__dirname, '..');
const LABELS_FILENAME = 'mask_labels.json';
const SETTINGS_FILENAME = 'settings.json';
const IMAGE_MIME = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.tif', 'image/tiff'], ['.tiff', 'image/tiff'], ['.bmp', 'image/bmp'], ['.webp', 'image/webp'],
]);

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-image',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let mainWindow = null;
let tray = null;
let quitting = false;
let samService = null;
let maskHistory = null;
let workspaceKey = '';
let logger = null;
let windowStateTimer = null;
let trayHintShown = false;
let qaScanAbortController = null;
let activeWorkspace = { beforeDir: '', afterDir: '', maskDir: '', labelDir: '' };

function samModelPaths() {
  const directory = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.join(__dirname, 'models');
  return {
    encoder: path.join(directory, 'mobilesam.encoder.onnx'),
    decoder: path.join(directory, 'mobilesam.decoder.quant.onnx'),
  };
}

function getSamService() {
  if (!samService) samService = new SamService(samModelPaths());
  return samService;
}

function getMaskHistory() {
  if (!maskHistory) {
    maskHistory = createMaskHistory({ directory: path.join(app.getPath('userData'), 'mask-history') });
  }
  return maskHistory;
}

function getLogger() {
  if (!logger) {
    logger = createLogger({ filePath: path.join(app.getPath('userData'), 'logs', 'app.log') });
  }
  return logger;
}

function logError(message, error) {
  getLogger().error(message, {
    message: error?.message || String(error),
    stack: error?.stack || '',
  });
}

function windowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function isInside(root, target) {
  if (!root || !target) return false;
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function sameDirectory(left, right) {
  if (!left || !right) return false;
  const normalize = (value) => path.resolve(value).replace(/[\\/]+$/, '').toLowerCase();
  return normalize(left) === normalize(right);
}

function setActiveWorkspace(value = {}) {
  const beforeDir = typeof value.beforeDir === 'string' ? value.beforeDir : '';
  const afterDir = typeof value.afterDir === 'string' ? value.afterDir : '';
  const maskDir = typeof value.maskDir === 'string' ? value.maskDir : '';
  let labelDir = typeof value.labelDir === 'string' ? value.labelDir : '';
  if (!labelDir && beforeDir && afterDir) {
    labelDir = path.join(datasetRootFor({ beforeDir, afterDir, maskDir }), 'labels');
  }
  activeWorkspace = { beforeDir, afterDir, maskDir, labelDir };
}

function assertWorkspace(value = {}) {
  if (!activeWorkspace.beforeDir || !activeWorkspace.afterDir) throw new Error('尚未载入数据集');
  if (value.beforeDir && !sameDirectory(value.beforeDir, activeWorkspace.beforeDir)) throw new Error('目录不属于当前数据集');
  if (value.afterDir && !sameDirectory(value.afterDir, activeWorkspace.afterDir)) throw new Error('目录不属于当前数据集');
  if (value.maskDir && !sameDirectory(value.maskDir, activeWorkspace.maskDir)) throw new Error('Mask 目录不属于当前数据集');
  if (value.labelDir && !sameDirectory(value.labelDir, activeWorkspace.labelDir)) throw new Error('YOLO 标签目录不属于当前数据集');
}

function assertLabelAccess(labelPath) {
  if (!labelPath || !activeWorkspace.labelDir || !isInside(activeWorkspace.labelDir, labelPath)) {
    throw new Error('YOLO 标签路径不属于当前数据集');
  }
}

function assertPairAccess(pair) {
  if (!pair) throw new Error('图片组无效');
  if (!isInside(activeWorkspace.beforeDir, pair.beforePath)
    || !isInside(activeWorkspace.afterDir, pair.afterPath)) {
    throw new Error('图片组路径不属于当前数据集');
  }
  if (pair.maskPath && (!activeWorkspace.maskDir || !isInside(activeWorkspace.maskDir, pair.maskPath))) {
    throw new Error('Mask 路径不属于当前数据集');
  }
}

function assertMaskAccess(value = {}) {
  if (!activeWorkspace.maskDir) throw new Error('尚未载入 Mask 目录');
  if (value.maskDir && !sameDirectory(value.maskDir, activeWorkspace.maskDir)) {
    throw new Error('Mask 目录不属于当前数据集');
  }
  if (value.maskPath && !isInside(activeWorkspace.maskDir, value.maskPath)) {
    throw new Error('Mask 路径不属于当前数据集');
  }
}

function assertImageAccess(filePath) {
  if (!filePath || !IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return false;
  return [activeWorkspace.beforeDir, activeWorkspace.afterDir, activeWorkspace.maskDir]
    .some((root) => isInside(root, filePath));
}

function boundsVisible(state) {
  if (!state || !Number.isFinite(state.x) || !Number.isFinite(state.y)) return true;
  const rect = { x: state.x, y: state.y, width: state.width, height: state.height };
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    const width = Math.min(rect.x + rect.width, area.x + area.width) - Math.max(rect.x, area.x);
    const height = Math.min(rect.y + rect.height, area.y + area.height) - Math.max(rect.y, area.y);
    return width > 80 && height > 80;
  });
}

function persistWindowState() {
  if (!mainWindow) return;
  const bounds = mainWindow.getNormalBounds ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  saveWindowState(windowStatePath(), {
    ...bounds,
    maximized: mainWindow.isMaximized(),
  }).catch((error) => logError('window-state-save-failed', error));
}

function scheduleWindowStateSave() {
  clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(persistWindowState, 350);
}

function programDirectory() {
  return app.isPackaged ? path.dirname(process.execPath) : ROOT;
}

function settingsPath() {
  return path.join(app.getPath('userData'), SETTINGS_FILENAME);
}

function legacySettingsPath() {
  return path.join(process.env.LOCALAPPDATA || app.getPath('userData'), APP_NAME, SETTINGS_FILENAME);
}

function bundledLabelPath() {
  return path.join(programDirectory(), LABELS_FILENAME);
}

function userLabelPath() {
  return path.join(app.getPath('userData'), LABELS_FILENAME);
}

async function fileStamp(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return `${Math.round(stat.mtimeMs)}-${stat.size}`;
  } catch {
    return Date.now().toString();
  }
}

async function imageUrl(filePath, cacheToken = '') {
  if (!filePath) return null;
  const token = Buffer.from(path.resolve(filePath), 'utf8').toString('base64url');
  const stamp = `${await fileStamp(filePath)}${cacheToken ? `-${cacheToken}` : ''}`;
  return `local-image://file/${token}?v=${encodeURIComponent(stamp)}`;
}

async function serializePair(pair, cacheToken = '') {
  return {
    ...pair,
    beforeUrl: await imageUrl(pair.beforePath, cacheToken),
    afterUrl: await imageUrl(pair.afterPath, cacheToken),
    maskUrl: pair.maskPath ? await imageUrl(pair.maskPath) : null,
  };
}

async function loadSettings() {
  let value = await readJson(settingsPath());
  if (!value) value = await readJson(legacySettingsPath());
  const maskOpacity = Number(value?.maskOpacity);
  return {
    beforeDir: typeof value?.before_dir === 'string' ? value.before_dir : (value?.beforeDir || ''),
    afterDir: typeof value?.after_dir === 'string' ? value.after_dir : (value?.afterDir || ''),
    maskDir: typeof value?.mask_dir === 'string' ? value.mask_dir : (value?.maskDir || ''),
    labelDir: typeof value?.labelDir === 'string' ? value.labelDir : '',
    annotationMode: ['mask', 'yolo-bbox', 'yolo-seg', 'overlay'].includes(value?.annotationMode) ? value.annotationMode : 'mask',
    yoloMappingMode: value?.yoloMappingMode === 'direct' ? 'direct' : 'compact',
    maskOpacity: Number.isFinite(maskOpacity) ? Math.min(100, Math.max(0, Math.round(maskOpacity))) : 46,
    blinkIntervalMs: normalizeBlinkInterval(value?.blinkIntervalMs),
    recentDatasets: normalizeRecentDatasets(value?.recentDatasets),
  };
}

async function saveSettings(value) {
  const maskOpacity = Number(value?.maskOpacity);
  const normalized = {
    beforeDir: String(value?.beforeDir || ''),
    afterDir: String(value?.afterDir || ''),
    maskDir: String(value?.maskDir || ''),
    labelDir: String(value?.labelDir || ''),
    annotationMode: ['mask', 'yolo-bbox', 'yolo-seg', 'overlay'].includes(value?.annotationMode) ? value.annotationMode : 'mask',
    yoloMappingMode: value?.yoloMappingMode === 'direct' ? 'direct' : 'compact',
    maskOpacity: Number.isFinite(maskOpacity) ? Math.min(100, Math.max(0, Math.round(maskOpacity))) : 46,
    blinkIntervalMs: normalizeBlinkInterval(value?.blinkIntervalMs),
    recentDatasets: normalizeRecentDatasets(value?.recentDatasets),
  };
  await writeJsonAtomic(settingsPath(), normalized);
  return normalized;
}

async function loadLabels() {
  const { document, sourcePath } = await loadLabelDocument({
    userPath: userLabelPath(),
    seedPath: bundledLabelPath(),
  });
  const labels = normalizeLabelDefinitions(document?.labels);
  const active = Number(document?.active_label_id ?? document?.activeLabelId ?? 1);
  return {
    activeLabelId: Number.isInteger(active) && active >= 0 && active <= 255 ? active : 1,
    labels,
    sourcePath: sourcePath || userLabelPath(),
  };
}

async function saveLabels(payload) {
  const labels = normalizeLabelDefinitions(payload?.labels);
  const active = Number(payload?.activeLabelId);
  const value = {
    version: 3,
    label_range: [0, 255],
    mask_encoding: 'RGB stores selected label color',
    active_label_id: Number.isInteger(active) && active >= 0 && active <= 255 ? active : 1,
    labels,
  };
  const sourcePath = await saveLabelDocument(userLabelPath(), value);
  return { ...value, sourcePath };
}

async function isDirectory(directory) {
  try {
    const stat = await fs.stat(directory);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function suggestMaskDir({ beforeDir, afterDir } = {}) {
  const names = ['Mask', 'mask', 'Masks', 'masks', 'MASKS'];
  for (const base of [beforeDir, afterDir].filter(Boolean)) {
    const parent = path.dirname(base);
    for (const name of names) {
      const candidate = path.join(parent, name);
      if (await isDirectory(candidate)) return candidate;
    }
  }
  return '';
}

async function suggestLabelDir({ beforeDir, afterDir } = {}) {
  const names = ['labels', 'Labels', 'YOLO', 'yolo'];
  for (const base of [beforeDir, afterDir].filter(Boolean)) {
    const parent = path.dirname(base);
    for (const name of names) {
      const candidate = path.join(parent, name);
      if (await isDirectory(candidate)) return candidate;
    }
  }
  return '';
}

async function detectDataset(rootPath) {
  if (!rootPath) return null;
  const root = path.resolve(rootPath);
  for (const [beforeName, afterName] of [['A', 'B'], ['a', 'b']]) {
    const beforeDir = path.join(root, beforeName);
    const afterDir = path.join(root, afterName);
    if (!(await isDirectory(beforeDir)) || !(await isDirectory(afterDir))) continue;
    let maskDir = '';
    for (const name of ['Mask', 'mask', 'Masks', 'masks']) {
      if (await isDirectory(path.join(root, name))) {
        maskDir = path.join(root, name);
        break;
      }
    }
    let labelDir = '';
    for (const name of ['labels', 'Labels', 'YOLO', 'yolo']) {
      if (await isDirectory(path.join(root, name))) {
        labelDir = path.join(root, name);
        break;
      }
    }
    return { beforeDir, afterDir, maskDir, labelDir };
  }
  return null;
}

async function moveFile(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.rename(source, destination);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    await fs.copyFile(source, destination);
    await fs.rm(source);
  }
}

async function rollbackMoves(completed) {
  for (const [source, destination] of [...completed].reverse()) {
    if (await pathExists(destination)) await moveFile(destination, source).catch(() => {});
  }
}

async function removeFileWithRetry(filePath, attempts = 8, delayMs = 40) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await fs.rm(filePath, { force: true });
      return;
    } catch (error) {
      const retryable = ['EBUSY', 'EPERM', 'EACCES'].includes(error.code);
      if (!retryable || attempt === attempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function deletePairToRecycle({ pair, beforeDir, afterDir, maskDir }) {
  const deletedRoot = deletedRootFor({ beforeDir, afterDir, maskDir });
  const moves = await planDeletedMoves({ pair, beforeDir, afterDir, maskDir, deletedRoot });
  const completed = [];
  try {
    for (const [source, destination] of moves) {
      await moveFile(source, destination);
      completed.push([source, destination]);
    }
    await appendDeletedEntry(deletedRoot, {
      pair,
      moves,
      deletedAt: new Date().toISOString(),
    });
  } catch (error) {
    await rollbackMoves(completed);
    throw error;
  }
  await getMaskHistory().dropFor([pair.maskPath]);
  invalidateMaskCache(pair.maskPath);
  return { deleted: true, deletedRoot };
}

async function undoDelete({ beforeDir, afterDir, maskDir } = {}) {
  const deletedRoot = deletedRootFor({ beforeDir, afterDir, maskDir });
  const entries = await readDeletedEntries(deletedRoot);
  if (!entries.length) return null;
  const entry = entries[entries.length - 1];
  if (!validateDeletedEntry(entry, { root: deletedRoot, beforeDir, afterDir, maskDir })) {
    throw new Error('回收站清单与当前数据集不匹配');
  }
  const completed = [];
  try {
    for (const [source, destination] of entry.moves) {
      if (await pathExists(source)) throw new Error(`恢复目标已存在：${source}`);
      await moveFile(destination, source);
      completed.push([source, destination]);
    }
  } catch (error) {
    await rollbackMoves(completed);
    throw error;
  }
  entries.pop();
  await writeDeletedEntries(deletedRoot, entries);
  return serializePair(entry.pair);
}

async function permanentDelete(pair) {
  for (const filePath of [pair.beforePath, pair.afterPath, pair.maskPath].filter(Boolean)) {
    await fs.rm(filePath, { force: true });
  }
  await getMaskHistory().dropFor([pair.maskPath]);
  invalidateMaskCache(pair.maskPath);
  return { deleted: true };
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  const iconPath = path.join(programDirectory(), 'assets', 'icon.ico');
  const fallback = path.join(__dirname, '..', 'assets', 'icon.ico');
  const icon = nativeImage.createFromPath(app.isPackaged ? iconPath : fallback);
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示程序', click: showWindow },
    {
      label: '打开日志目录',
      click: () => { shell.openPath(getLogger().directory).catch(() => {}); },
    },
    { type: 'separator' },
    {
      label: '彻底退出',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

async function createWindow() {
  const savedState = await loadWindowState(windowStatePath()).catch(() => null);
  const options = {
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: '#111315',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (savedState) {
    options.width = savedState.width;
    options.height = savedState.height;
    if (Number.isFinite(savedState.x) && Number.isFinite(savedState.y) && boundsVisible(savedState)) {
      options.x = savedState.x;
      options.y = savedState.y;
    }
  }
  mainWindow = new BrowserWindow(options);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.argv.includes('--self-test')) {
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        mainWindow.maximize();
        await new Promise((resolve) => setTimeout(resolve, 150));
        const result = await mainWindow.webContents.executeJavaScript(`new Promise((resolve) => {
          let attempts = 0;
          const timer = setInterval(async () => {
            attempts += 1;
            const value = await window.__APP_SELF_TEST__();
            if (value.ok || attempts >= 40) {
              clearInterval(timer);
              resolve(value);
            }
          }, 100);
        })`);
        const renderTestSettings = process.env.ELECTRON_RENDER_TEST_SETTINGS
          ? JSON.parse(process.env.ELECTRON_RENDER_TEST_SETTINGS)
          : null;
        if (renderTestSettings) {
          result.renderTest = await mainWindow.webContents.executeJavaScript(
            `window.__APP_RENDER_TEST__(${JSON.stringify(renderTestSettings)})`,
          );
          result.ok = result.ok && result.renderTest.ok;
        }
        result.windowMaximized = mainWindow.isMaximized();
        result.ok = result.ok && result.windowMaximized;
        if (process.env.ELECTRON_SAM_SELF_TEST_IMAGE) {
          const startedAt = Date.now();
          const prediction = await getSamService().predict({
            imagePath: process.env.ELECTRON_SAM_SELF_TEST_IMAGE,
            points: [{ x: 256, y: 256, positive: true }],
          });
          result.sam = {
            foregroundPixels: prediction.mask.reduce((sum, value) => sum + value, 0),
            maskSize: prediction.maskSize,
            score: prediction.score,
            elapsedMs: Date.now() - startedAt,
          };
          result.ok = result.ok && result.sam.foregroundPixels > 0;
        }
        process.stdout.write(`ELECTRON_SELF_TEST=${JSON.stringify(result)}\n`);
        if (process.env.ELECTRON_SELF_TEST_OUTPUT) {
          await fs.writeFile(process.env.ELECTRON_SELF_TEST_OUTPUT, JSON.stringify(result, null, 2), 'utf8');
        }
        if (process.env.ELECTRON_SELF_TEST_SCREENSHOT) {
          const image = await mainWindow.webContents.capturePage();
          await fs.writeFile(process.env.ELECTRON_SELF_TEST_SCREENSHOT, image.toPNG());
        }
        quitting = true;
        app.exit(result.ok ? 0 : 1);
      } catch (error) {
        process.stderr.write(`ELECTRON_SELF_TEST_ERROR=${error.stack || error.message}\n`);
        quitting = true;
        app.exit(1);
      }
    });
  }
  mainWindow.once('ready-to-show', () => {
    if (!savedState || savedState.maximized || process.argv.includes('--self-test')) {
      mainWindow.maximize();
    }
    if (!process.argv.includes('--self-test')) mainWindow.show();
  });
  for (const eventName of ['resize', 'move', 'maximize', 'unmaximize']) {
    mainWindow.on(eventName, scheduleWindowStateSave);
  }
  mainWindow.on('close', (event) => {
    persistWindowState();
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayHintShown && tray) {
        trayHintShown = true;
        try {
          tray.displayBalloon?.({
            title: APP_NAME,
            content: '窗口已隐藏到系统托盘。右键托盘图标可选择“彻底退出”。',
          });
        } catch {
          // Balloon notifications are optional.
        }
      }
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

async function runMaskEdit(target, action, didWrite = () => true) {
  const history = getMaskHistory();
  const record = await history.begin(target.targetPath, target.sourcePath);
  try {
    const result = await action();
    if (didWrite(result)) await history.commit(record);
    else await history.discard(record);
    return result;
  } catch (error) {
    await history.discard(record);
    logError('mask-edit-failed', error);
    throw error;
  }
}

function registerIpc() {
  ipcMain.handle('dialog:choose-directory', async (_event, options = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: options.title || '选择文件夹',
      defaultPath: options.defaultPath || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('settings:load', loadSettings);
  ipcMain.handle('settings:save', (_event, value) => saveSettings(value));
  ipcMain.handle('paths:suggest-mask-dir', (_event, value) => suggestMaskDir(value));
  ipcMain.handle('paths:suggest-label-dir', (_event, value) => suggestLabelDir(value));
  ipcMain.handle('paths:detect-dataset', (_event, value) => detectDataset(value));
  ipcMain.on('log:renderer', (_event, value) => {
    const level = ['info', 'warn', 'error'].includes(value?.level) ? value.level : 'error';
    getLogger().write(level, `renderer: ${value?.message || ''}`, value?.details);
  });
  ipcMain.handle('labels:load', loadLabels);
  ipcMain.handle('labels:save', (_event, value) => saveLabels(value));
  ipcMain.handle('labels:export', async () => {
    const current = await loadLabels();
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出标签配置',
      defaultPath: 'mask_labels.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeJsonAtomic(result.filePath, {
      version: 3,
      label_range: [0, 255],
      mask_encoding: 'RGB stores selected label color',
      active_label_id: current.activeLabelId,
      labels: current.labels,
    });
    return result.filePath;
  });
  ipcMain.handle('labels:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '导入标签配置',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const importedPath = result.filePaths[0];
    const document = await readJson(importedPath);
    if (!document || !document.labels || typeof document.labels !== 'object' || Array.isArray(document.labels)) {
      throw new Error('标签文件格式无效');
    }
    const active = Number(document.active_label_id ?? document.activeLabelId);
    const saved = await saveLabels({
      labels: document.labels,
      activeLabelId: Number.isInteger(active) ? active : 1,
    });
    return { ...saved, importedPath };
  });
  ipcMain.handle('review:load', (_event, value) => {
    assertWorkspace(value);
    return loadReviewEntries(value);
  });
  ipcMain.handle('review:save', (_event, value) => {
    assertWorkspace(value);
    return saveReviewEntries(value, value?.entries);
  });
  ipcMain.handle('pairs:load', async (_event, value) => {
    setActiveWorkspace(value);
    const key = [value.beforeDir, value.afterDir, value.maskDir, activeWorkspace.labelDir].join('|');
    if (key !== workspaceKey) {
      workspaceKey = key;
      await getMaskHistory().clear();
      clearMaskCache();
      clearYoloHistory();
    }
    const result = await scanPairs(value.beforeDir, value.afterDir, value.maskDir, activeWorkspace.labelDir);
    getLogger().info('pairs-loaded', {
      beforeDir: value.beforeDir,
      afterDir: value.afterDir,
      maskDir: value.maskDir,
      labelDir: activeWorkspace.labelDir,
      ...result.summary,
    });
    return {
      summary: result.summary,
      labelDir: activeWorkspace.labelDir,
      pairs: await Promise.all(result.pairs.map(serializePair)),
    };
  });
  ipcMain.handle('image:metadata', async (_event, filePath) => {
    if (!assertImageAccess(filePath)) throw new Error('图像路径不属于当前数据集');
    const metadata = await sharp(filePath).metadata();
    const rotated = Number(metadata.orientation) >= 5;
    return {
      width: rotated ? metadata.height : metadata.width,
      height: rotated ? metadata.width : metadata.height,
      orientation: Number(metadata.orientation) || 1,
    };
  });
  ipcMain.handle('image:url', (_event, filePath) => {
    if (!assertImageAccess(filePath)) throw new Error('图像路径不属于当前数据集');
    return imageUrl(filePath);
  });
  ipcMain.handle('sam:prepare-image', (_event, value) => getSamService().prepareImage(value.imagePath));
  ipcMain.handle('sam:predict', (_event, value) => getSamService().predict(value));
  ipcMain.handle('mask:paint-polygon', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    await runMaskEdit(target, () => paintPolygon({
      existingMask: target.sourcePath,
      targetPath: target.targetPath,
      sourceSize: value.sourceSize,
      points: value.points,
      color: value.color,
      erase: Boolean(value.erase),
    }));
    return { maskPath: target.targetPath, maskUrl: await imageUrl(target.targetPath) };
  });
  ipcMain.handle('mask:erase-connected', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    const result = await runMaskEdit(target, () => eraseConnected({
      ...value,
      maskPath: target.targetPath,
      existingMask: target.sourcePath,
    }), (edit) => edit.deletedPixels > 0);
    return { ...result, maskUrl: await imageUrl(target.targetPath) };
  });
  ipcMain.handle('mask:replace-connected-color', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    const result = await runMaskEdit(target, () => replaceConnectedColor({
      ...value,
      maskPath: target.targetPath,
      existingMask: target.sourcePath,
    }), (edit) => edit.changedPixels > 0);
    return { ...result, maskUrl: await imageUrl(target.targetPath) };
  });
  ipcMain.handle('mask:merge-binary', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    const result = await runMaskEdit(target, () => mergeBinaryMask({
      existingMask: target.sourcePath,
      targetPath: target.targetPath,
      sourceSize: value.sourceSize,
      mask: value.mask,
      maskSize: value.maskSize,
      color: value.color,
    }), (edit) => Boolean(edit.changedPixels) || !target.sourcePath);
    return { ...result, maskUrl: await imageUrl(target.targetPath) };
  });
  ipcMain.handle('mask:stats', async (_event, value) => {
    assertMaskAccess(value);
    const maskPath = typeof value?.maskPath === 'string' ? value.maskPath : '';
    if (!maskPath || !(await pathExists(maskPath))) throw new Error('当前图片没有 Mask');
    const metadata = await sharp(maskPath).metadata();
    const width = Number(metadata.width);
    const height = Number(metadata.height);
    if (!width || !height) throw new Error('Mask 尺寸无效');
    const { data } = await loadRawMask(maskPath, { width, height });
    return { maskPath, width, height, ...countMaskColors(data) };
  });
  ipcMain.handle('mask:stats:export', async (_event, value) => {
    const csv = typeof value?.csv === 'string' ? value.csv : '';
    if (!csv || csv.length > 8 * 1024 * 1024) throw new Error('统计内容无效');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出 Mask 统计',
      defaultPath: value?.defaultName || 'mask_stats.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, csv, 'utf8');
    return result.filePath;
  });
  ipcMain.handle('mask:normalize', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    if (!target.sourcePath) throw new Error('没有可转换的 Mask');
    await fs.mkdir(path.dirname(target.targetPath), { recursive: true });
    await runMaskEdit(target, async () => {
      const { data, info } = await loadRawMask(target.sourcePath, value.sourceSize);
      await saveRawMask(data, info, target.targetPath);
      return { maskPath: target.targetPath };
    });
    return { maskPath: target.targetPath, maskUrl: await imageUrl(target.targetPath) };
  });
  ipcMain.handle('mask:undo', async (_event, value) => {
    assertMaskAccess(value);
    const target = await resolveMaskTarget(value);
    const history = getMaskHistory();
    const record = history.take(target.targetPath);
    if (!record) return null;
    try {
      if (record.existedBefore) {
        await fs.copyFile(record.snapshotPath, target.targetPath);
        invalidateMaskCache(target.targetPath);
        const maskUrl = await imageUrl(target.targetPath);
        await history.discard(record);
        return { maskPath: target.targetPath, maskUrl };
      }
      await removeFileWithRetry(target.targetPath);
      invalidateMaskCache(target.targetPath);
      const previous = record.previousMaskPath;
      const maskUrl = previous && await pathExists(previous) ? await imageUrl(previous) : null;
      await history.discard(record);
      return { maskPath: maskUrl ? previous : null, maskUrl };
    } catch (error) {
      await history.commit(record);
      throw error;
    }
  });
  ipcMain.handle('pair:delete', (_event, value) => {
    assertWorkspace(value);
    assertPairAccess(value?.pair);
    return deletePairToRecycle(value);
  });
  ipcMain.handle('pair:undo-delete', (_event, value) => {
    assertWorkspace(value);
    return undoDelete(value);
  });
  ipcMain.handle('pair:permanent-delete', (_event, pair) => {
    assertPairAccess(pair);
    return permanentDelete(pair);
  });
  ipcMain.handle('pair:swap-files', async (_event, pair) => {
    assertPairAccess(pair);
    await swapPairFiles(pair.beforePath, pair.afterPath);
    return serializePair(pair, `swap-${Date.now()}`);
  });
  ipcMain.handle('app:show', () => showWindow());
  ipcMain.handle('app:version', () => app.getVersion());

  // --- YOLO 标注与转换 IPC ---
  ipcMain.handle('yolo:load', async (_event, value) => {
    assertLabelAccess(value?.labelPath);
    const labelsDoc = await loadLabels();
    const mapping = buildClassMapping(labelsDoc.labels, value?.mappingMode || 'compact');
    const data = await loadPairYolo(value.labelPath);
    return {
      ...data,
      classes: mapping.classes,
      labelToClass: Object.fromEntries(mapping.labelToClass),
      classToLabel: Object.fromEntries(mapping.classToLabel),
    };
  });

  ipcMain.handle('yolo:save', async (_event, value) => {
    assertLabelAccess(value?.labelPath);
    const saved = await savePairYolo(value.labelPath, value.items || []);
    const labelsDoc = await loadLabels();
    const root = datasetRootFor(activeWorkspace);
    await ensureClassesFile(root, labelsDoc.labels, value?.mappingMode || 'compact');
    return saved;
  });

  ipcMain.handle('yolo:undo', async (_event, value) => {
    assertLabelAccess(value?.labelPath);
    return undoPairYolo(value.labelPath);
  });

  ipcMain.handle('yolo:sam-to-yolo', async (_event, value) => {
    assertLabelAccess(value?.labelPath);
    const { mask, maskSize, labelId, yoloMode, labelPath, mappingMode = 'compact' } = value;
    const labelsDoc = await loadLabels();
    const mapping = buildClassMapping(labelsDoc.labels, mappingMode);
    const classId = mapping.labelToClass.get(Number(labelId)) ?? 0;
    const binary = new Uint8Array(mask);
    const newItems = binaryMaskToYoloItems(binary, maskSize.width, maskSize.height, classId, {
      mode: yoloMode === 'polygon' ? 'polygon' : 'bbox',
      minArea: 12,
      epsilon: 0.002,
    });
    const existing = await loadPairYolo(labelPath);
    const merged = [...existing.items, ...newItems];
    const saved = await savePairYolo(labelPath, merged);
    await ensureClassesFile(datasetRootFor(activeWorkspace), labelsDoc.labels, mappingMode);
    return { ...saved, added: newItems.length, items: merged };
  });

  ipcMain.handle('yolo:convert-from-mask', async (_event, value) => {
    const labelsDoc = await loadLabels();
    const mappingMode = value?.mappingMode || 'compact';
    const mode = value?.yoloMode === 'polygon' ? 'polygon' : 'bbox';
    const targets = Array.isArray(value?.pairs) ? value.pairs : [];
    let converted = 0;
    for (const pair of targets) {
      if (!pair?.maskPath || !pair?.labelPath) continue;
      assertLabelAccess(pair.labelPath);
      if (await pathExists(pair.maskPath)) {
        await maskFileToYolo(pair.maskPath, pair.labelPath, labelsDoc.labels, { mode, mappingMode });
        converted += 1;
      }
    }
    await ensureClassesFile(datasetRootFor(activeWorkspace), labelsDoc.labels, mappingMode);
    return { converted };
  });

  ipcMain.handle('yolo:convert-to-mask', async (_event, value) => {
    assertMaskAccess(value);
    const labelsDoc = await loadLabels();
    const mappingMode = value?.mappingMode || 'compact';
    const targets = Array.isArray(value?.pairs) ? value.pairs : [];
    let converted = 0;
    for (const pair of targets) {
      if (!pair?.labelPath || !pair?.targetMaskPath) continue;
      assertLabelAccess(pair.labelPath);
      if (await pathExists(pair.labelPath)) {
        const meta = await sharp(pair.beforePath).metadata();
        await yoloFileToMask(
          pair.labelPath,
          pair.targetMaskPath,
          { width: meta.width, height: meta.height },
          labelsDoc.labels,
          mappingMode,
        );
        invalidateMaskCache(pair.targetMaskPath);
        converted += 1;
      }
    }
    return { converted };
  });

  // --- 质检 QA IPC ---
  ipcMain.handle('qa:load-state', () => {
    assertWorkspace(activeWorkspace);
    return loadQaState(activeWorkspace);
  });

  ipcMain.handle('qa:ignore-issue', async (_event, value) => {
    assertWorkspace(activeWorkspace);
    const state = await loadQaState(activeWorkspace);
    const fp = issueFingerprint(value.issue);
    state.ignored.push(fp);
    return saveQaState(activeWorkspace, state);
  });

  ipcMain.handle('qa:inspect-pair', async (_event, value) => {
    assertWorkspace(activeWorkspace);
    const labelsDoc = await loadLabels();
    const qaState = await loadQaState(activeWorkspace);
    const ignoredSet = new Set(qaState.ignored);
    const res = await inspectPair(value.pair, {
      labels: labelsDoc.labels,
      options: value.options,
      reviewStatus: value.reviewStatus,
      requireYoloFile: Boolean(value.requireYoloFile),
    });
    res.issues = res.issues.filter((iss) => !ignoredSet.has(issueFingerprint(iss)));
    res.issueCount = res.issues.length;
    res.errorCount = res.issues.filter((i) => i.severity === 'error').length;
    res.warningCount = res.issues.filter((i) => i.severity === 'warning').length;
    return res;
  });

  ipcMain.handle('qa:scan-dataset', async (_event, value) => {
    assertWorkspace(activeWorkspace);
    if (qaScanAbortController) qaScanAbortController.abort();
    qaScanAbortController = new AbortController();
    const labelsDoc = await loadLabels();
    const qaState = await loadQaState(activeWorkspace);
    const ignoredSet = new Set(qaState.ignored);
    const review = await loadReviewEntries(activeWorkspace);
    const pairs = Array.isArray(value?.pairs) ? value.pairs : [];

    const report = await scanDataset(
      pairs,
      {
        labels: labelsDoc.labels,
        options: value?.options,
        reviewEntries: review.entries,
        requireYoloFile: Boolean(value?.requireYoloFile),
      },
      (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('qa:scan-progress', progress);
        }
      },
      qaScanAbortController.signal,
    );

    // 过滤已忽略告警
    for (const entry of report.results) {
      entry.issues = entry.issues.filter((iss) => !ignoredSet.has(issueFingerprint(iss)));
      entry.issueCount = entry.issues.length;
      entry.errorCount = entry.issues.filter((i) => i.severity === 'error').length;
      entry.warningCount = entry.issues.filter((i) => i.severity === 'warning').length;
    }
    report.results = report.results.filter((e) => e.issueCount > 0);
    report.errorTotal = report.results.reduce((s, e) => s + e.errorCount, 0);
    report.warningTotal = report.results.reduce((s, e) => s + e.warningCount, 0);
    report.cleanPairs = report.scanned - report.results.length;
    report.passRate = report.scanned > 0 ? Number(((report.cleanPairs / report.scanned) * 100).toFixed(1)) : 100;

    if (!report.aborted) {
      await saveQaState(activeWorkspace, {
        ignored: qaState.ignored,
        lastScan: {
          scanned: report.scanned,
          cleanPairs: report.cleanPairs,
          passRate: report.passRate,
          errorTotal: report.errorTotal,
          warningTotal: report.warningTotal,
        },
      });
    }
    return report;
  });

  ipcMain.handle('qa:cancel-scan', () => {
    if (qaScanAbortController) {
      qaScanAbortController.abort();
      qaScanAbortController = null;
      return true;
    }
    return false;
  });

  ipcMain.handle('qa:apply-fix', async (_event, value) => {
    assertLabelAccess(value?.pair?.labelPath);
    return applyQaFix(value.pair, value.issue);
  });

  ipcMain.handle('qa:export-report', async (_event, value) => {
    const content = typeof value?.content === 'string' ? value.content : '';
    if (!content) throw new Error('质检报告内容为空');
    const ext = value?.format === 'json' ? 'json' : 'csv';
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '导出质检报告',
      defaultPath: value?.defaultName || `qa_report.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, content, 'utf8');
    return result.filePath;
  });
}

async function registerImageProtocol() {
  protocol.handle('local-image', async (request) => {
    try {
      const url = new URL(request.url);
      const token = url.pathname.replace(/^\//, '');
      const filePath = Buffer.from(token, 'base64url').toString('utf8');
      const extension = path.extname(filePath).toLowerCase();
      if (!assertImageAccess(filePath)) {
        return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
      }
      const metadata = await sharp(filePath).metadata();
      const actualMime = IMAGE_MIME.get(`.${metadata.format}`) || IMAGE_MIME.get(extension) || 'application/octet-stream';
      const requiresConversion = ['.tif', '.tiff'].includes(extension);
      const body = requiresConversion
        ? await sharp(filePath).png({ compressionLevel: 1 }).toBuffer()
        : Readable.toWeb(createReadStream(filePath));
      const contentLength = requiresConversion ? body.length : (await fs.stat(filePath)).size;
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': requiresConversion ? 'image/png' : actualMime,
          'Content-Length': String(contentLength),
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'private, max-age=31536000, immutable',
        },
      });
    } catch {
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }
  });
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    process.on('uncaughtException', (error) => logError('uncaught-exception', error));
    process.on('unhandledRejection', (error) => logError('unhandled-rejection', error));
    app.setAppUserModelId('com.dualtemporal.changeinspector');
    getLogger().info('app-ready', {
      version: app.getVersion(),
      packaged: app.isPackaged,
      userData: app.getPath('userData'),
    });
    await getMaskHistory().clear();
    await registerImageProtocol();
    registerIpc();
    await createWindow();
    if (!process.argv.includes('--self-test')) createTray();
  }).catch((error) => {
    logError('app-startup-failed', error);
  });
}

app.on('activate', showWindow);
app.on('before-quit', () => {
  quitting = true;
  persistWindowState();
});
app.on('window-all-closed', () => { if (quitting) app.quit(); });

module.exports = {
  imageUrl,
  loadLabels,
  loadSettings,
  programDirectory,
  serializePair,
};
