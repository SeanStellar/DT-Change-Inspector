'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const {
  buildClassMapping,
  cornersToBBox,
  parseYoloText,
  serializeYoloItems,
  simplifyPolygon,
} = require('./yolo-format');
const { colorHex } = require('./mask-stats');

const MAX_YOLO_HISTORY = 30;
const yoloHistory = new Map();

async function writeTextAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  await fs.writeFile(tempPath, content, 'utf8');
  await fs.rename(tempPath, filePath);
}

function pushYoloHistory(labelPath, previousText) {
  if (!labelPath) return;
  const resolved = path.resolve(labelPath);
  const stack = yoloHistory.get(resolved) || [];
  stack.push(previousText);
  if (stack.length > MAX_YOLO_HISTORY) stack.shift();
  yoloHistory.set(resolved, stack);
}

function clearYoloHistory(labelPath) {
  if (!labelPath) {
    yoloHistory.clear();
    return;
  }
  yoloHistory.delete(path.resolve(labelPath));
}

async function readYoloRaw(labelPath) {
  if (!labelPath) return null;
  try {
    return await fs.readFile(labelPath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function loadPairYolo(labelPath) {
  const raw = await readYoloRaw(labelPath);
  if (raw === null) {
    return { exists: false, items: [], parseErrors: [], raw: '' };
  }
  const { items, parseErrors } = parseYoloText(raw);
  return { exists: true, items, parseErrors, raw };
}

async function savePairYolo(labelPath, items, { recordHistory = true } = {}) {
  if (!labelPath) throw new Error('YOLO 标签路径不能为空');
  if (recordHistory) {
    const prev = await readYoloRaw(labelPath);
    pushYoloHistory(labelPath, prev);
  }
  const text = serializeYoloItems(items);
  await writeTextAtomic(labelPath, text);
  return {
    path: labelPath,
    count: Array.isArray(items) ? items.length : 0,
    raw: text,
  };
}

async function undoPairYolo(labelPath) {
  if (!labelPath) return { undone: false, items: [], parseErrors: [] };
  const resolved = path.resolve(labelPath);
  const stack = yoloHistory.get(resolved);
  if (!stack || stack.length === 0) {
    return { undone: false, items: [], parseErrors: [] };
  }
  const previousText = stack.pop();
  if (previousText === null) {
    try {
      await fs.unlink(resolved);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    return { undone: true, exists: false, items: [], parseErrors: [] };
  }
  await writeTextAtomic(resolved, previousText);
  const { items, parseErrors } = parseYoloText(previousText);
  return { undone: true, exists: true, items, parseErrors };
}

async function ensureClassesFile(datasetRoot, labelsConfig, mode = 'compact') {
  if (!datasetRoot) return null;
  const mapping = buildClassMapping(labelsConfig, mode);
  const classesPath = path.join(datasetRoot, 'classes.txt');
  await writeTextAtomic(classesPath, mapping.classesText);
  return { classesPath, mapping };
}

/**
 * Moore-Neighbor 轮廓追踪：从二值连通域（或单目标掩码）提取外边界点集（像素坐标）。
 */
function traceMaskBoundary(mask, width, height, minX, minY, maxX, maxY, targetValue = 1) {
  let startX = -1;
  let startY = -1;
  outer: for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      if (mask[y * width + x] === targetValue) {
        startX = x;
        startY = y;
        break outer;
      }
    }
  }
  if (startX < 0) return [];

  const dirs = [
    [0, -1], [1, -1], [1, 0], [1, 1],
    [0, 1], [-1, 1], [-1, 0], [-1, -1],
  ];
  const boundary = [[startX, startY]];
  let cx = startX;
  let cy = startY;
  let dir = 7;
  const maxSteps = Math.max(64, (maxX - minX + maxY - minY + 4) * 6);

  for (let step = 0; step < maxSteps; step += 1) {
    let found = false;
    const startDir = (dir + 5) % 8;
    for (let offset = 0; offset < 8; offset += 1) {
      const nextDir = (startDir + offset) % 8;
      const nx = cx + dirs[nextDir][0];
      const ny = cy + dirs[nextDir][1];
      if (nx >= minX && nx <= maxX && ny >= minY && ny <= maxY && mask[ny * width + nx] === targetValue) {
        if (nx === startX && ny === startY && boundary.length > 2) {
          return boundary;
        }
        boundary.push([nx, ny]);
        cx = nx;
        cy = ny;
        dir = nextDir;
        found = true;
        break;
      }
    }
    if (!found) break;
  }
  return boundary;
}

/**
 * 从二值掩码提取 YOLO Detect 框或 YOLO Segment 多边形。
 */
function binaryMaskToYoloItems(binaryMask, width, height, classId, { mode = 'bbox', minArea = 16, epsilon = 0.002 } = {}) {
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const items = [];

  for (let idx = 0; idx < width * height; idx += 1) {
    if (!binaryMask[idx] || visited[idx]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let area = 0;
    const componentPixels = [];

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area += 1;
      if (mode === 'polygon') componentPixels.push(cur);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && binaryMask[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (x + 1 < width && binaryMask[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (y > 0 && binaryMask[cur - width] && !visited[cur - width]) {
        visited[cur - width] = 1;
        queue[tail++] = cur - width;
      }
      if (y + 1 < height && binaryMask[cur + width] && !visited[cur + width]) {
        visited[cur + width] = 1;
        queue[tail++] = cur + width;
      }
    }

    if (area < minArea) continue;

    if (mode === 'polygon') {
      const compMask = new Uint8Array(width * height);
      for (const p of componentPixels) compMask[p] = 1;
      const rawBoundary = traceMaskBoundary(compMask, width, height, minX, minY, maxX, maxY, 1);
      if (rawBoundary.length >= 3) {
        const normPts = rawBoundary.map(([px, py]) => [(px + 0.5) / width, (py + 0.5) / height]);
        const simplified = simplifyPolygon(normPts, epsilon);
        if (simplified.length >= 3) {
          items.push({ type: 'polygon', classId, points: simplified });
          continue;
        }
      }
    }

    const box = cornersToBBox(minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height);
    items.push({ type: 'bbox', classId, ...box });
  }

  return items;
}

/**
 * 将 RGB Mask PNG 文件转换为 YOLO 标注列表并落盘。
 */
async function maskFileToYolo(maskPath, labelPath, labelsConfig, options = {}) {
  const { mode = 'bbox', minArea = 16, epsilon = 0.002, mappingMode = 'compact' } = options;
  const mapping = buildClassMapping(labelsConfig, mappingMode);
  const { data, info } = await sharp(maskPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const total = width * height;

  // 按颜色分组像素索引，避免重复扫描
  const colorMasks = new Map();
  for (let i = 0; i < total; i += 1) {
    const off = i * 3;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    if (!r && !g && !b) continue;
    const hex = colorHex(r, g, b);
    const classId = mapping.colorToClass.get(hex);
    if (classId === undefined) continue;
    let buf = colorMasks.get(classId);
    if (!buf) {
      buf = new Uint8Array(total);
      colorMasks.set(classId, buf);
    }
    buf[i] = 1;
  }

  const allItems = [];
  for (const [classId, binaryMask] of colorMasks.entries()) {
    const items = binaryMaskToYoloItems(binaryMask, width, height, classId, { mode, minArea, epsilon });
    allItems.push(...items);
  }

  if (labelPath) {
    await savePairYolo(labelPath, allItems);
  }
  return { items: allItems, width, height };
}

function hexToRgbTuple(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function fillPolygonScanline(buffer, width, height, pointsPx, rgb) {
  if (pointsPx.length < 3) return;
  let minY = height;
  let maxY = 0;
  for (const [, y] of pointsPx) {
    if (y < minY) minY = Math.floor(y);
    if (y > maxY) maxY = Math.ceil(y);
  }
  minY = Math.max(0, minY);
  maxY = Math.min(height - 1, maxY);

  const n = pointsPx.length;
  for (let y = minY; y <= maxY; y += 1) {
    const scanY = y + 0.5;
    const nodes = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [xi, yi] = pointsPx[i];
      const [xj, yj] = pointsPx[j];
      if ((yi <= scanY && yj > scanY) || (yj <= scanY && yi > scanY)) {
        const x = xi + ((scanY - yi) / (yj - yi)) * (xj - xi);
        nodes.push(x);
      }
    }
    nodes.sort((a, b) => a - b);
    for (let i = 0; i + 1 < nodes.length; i += 2) {
      const xStart = Math.max(0, Math.floor(nodes[i]));
      const xEnd = Math.min(width - 1, Math.ceil(nodes[i + 1]) - 1);
      for (let x = xStart; x <= xEnd; x += 1) {
        const off = (y * width + x) * 3;
        buffer[off] = rgb[0];
        buffer[off + 1] = rgb[1];
        buffer[off + 2] = rgb[2];
      }
    }
  }
}

/**
 * 将 YOLO .txt 标注栅格化为无损 RGB PNG Mask。
 */
async function yoloFileToMask(labelPath, maskPath, imageSize, labelsConfig, mappingMode = 'compact') {
  const { width, height } = imageSize;
  const { items } = await loadPairYolo(labelPath);
  const mapping = buildClassMapping(labelsConfig, mappingMode);
  const buffer = Buffer.alloc(width * height * 3);

  for (const item of items) {
    const labelDef = mapping.classToLabel.get(item.classId);
    const color = labelDef?.color || '#FF4D4F';
    const rgb = hexToRgbTuple(color);
    if (item.type === 'bbox') {
      const x1 = Math.max(0, Math.floor((item.cx - item.w / 2) * width));
      const y1 = Math.max(0, Math.floor((item.cy - item.h / 2) * height));
      const x2 = Math.min(width - 1, Math.ceil((item.cx + item.w / 2) * width) - 1);
      const y2 = Math.min(height - 1, Math.ceil((item.cy + item.h / 2) * height) - 1);
      for (let y = y1; y <= y2; y += 1) {
        for (let x = x1; x <= x2; x += 1) {
          const off = (y * width + x) * 3;
          buffer[off] = rgb[0];
          buffer[off + 1] = rgb[1];
          buffer[off + 2] = rgb[2];
        }
      }
    } else if (item.type === 'polygon') {
      const ptsPx = item.points.map(([nx, ny]) => [nx * width, ny * height]);
      fillPolygonScanline(buffer, width, height, ptsPx, rgb);
    }
  }

  await fs.mkdir(path.dirname(maskPath), { recursive: true });
  await sharp(buffer, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 9, palette: false })
    .toFile(maskPath);

  return { maskPath, count: items.length };
}

module.exports = {
  binaryMaskToYoloItems,
  clearYoloHistory,
  ensureClassesFile,
  loadPairYolo,
  maskFileToYolo,
  savePairYolo,
  undoPairYolo,
  yoloFileToMask,
};
