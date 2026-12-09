'use strict';

/**
 * YOLO 标注格式解析、序列化、几何计算与类别映射纯函数模块。
 */

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatCoord(value) {
  return clamp01(value).toFixed(6);
}

/**
 * 解析 YOLO .txt 文本内容。
 * 支持 Detect (5列: classId cx cy w h) 与 Segment (>=7且为奇数列: classId x1 y1 ...)。
 * @param {string} text
 * @returns {{ items: Array, parseErrors: Array }}
 */
function parseYoloText(text) {
  const items = [];
  const parseErrors = [];
  if (typeof text !== 'string' || !text.trim()) {
    return { items, parseErrors };
  }

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;
    const parts = rawLine.split(/\s+/);
    const classId = Number(parts[0]);

    if (!Number.isInteger(classId) || classId < 0) {
      parseErrors.push({ line: i + 1, code: 'INVALID_CLASS_ID', message: `第 ${i + 1} 行类别编号无效: "${parts[0]}"` });
      continue;
    }

    const nums = parts.slice(1).map((token) => Number(token));
    if (nums.some((n) => !Number.isFinite(n))) {
      parseErrors.push({ line: i + 1, code: 'INVALID_NUMBER', message: `第 ${i + 1} 行包含非数字或 NaN 坐标` });
      continue;
    }

    if (parts.length === 5) {
      const [cx, cy, w, h] = nums;
      items.push({
        id: `yolo-${i + 1}`,
        type: 'bbox',
        classId,
        cx,
        cy,
        w,
        h,
        lineIndex: i + 1,
      });
    } else if (parts.length >= 7 && parts.length % 2 === 1) {
      const points = [];
      for (let j = 0; j < nums.length; j += 2) {
        points.push([nums[j], nums[j + 1]]);
      }
      items.push({
        id: `yolo-${i + 1}`,
        type: 'polygon',
        classId,
        points,
        lineIndex: i + 1,
      });
    } else {
      parseErrors.push({
        line: i + 1,
        code: 'INVALID_FIELD_COUNT',
        message: `第 ${i + 1} 行字段数异常（共 ${parts.length} 列，应为 5 列或 >=7 的奇数列）`,
      });
    }
  }

  return { items, parseErrors };
}

/**
 * 将结构化 YOLO 标注数组序列化为标准 .txt 字符串。
 * @param {Array} items
 * @returns {string}
 */
function serializeYoloItems(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lines = [];
  for (const item of items) {
    if (!item || !Number.isInteger(item.classId) || item.classId < 0) continue;
    if (item.type === 'bbox') {
      const clamped = clampBBox(item);
      if (clamped.w <= 0 || clamped.h <= 0) continue;
      lines.push(
        `${item.classId} ${formatCoord(clamped.cx)} ${formatCoord(clamped.cy)} ${formatCoord(clamped.w)} ${formatCoord(clamped.h)}`,
      );
    } else if (item.type === 'polygon' && Array.isArray(item.points) && item.points.length >= 3) {
      const coords = item.points.map(([x, y]) => `${formatCoord(x)} ${formatCoord(y)}`).join(' ');
      lines.push(`${item.classId} ${coords}`);
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function bboxToCorners(bbox) {
  const halfW = bbox.w / 2;
  const halfH = bbox.h / 2;
  return {
    x1: bbox.cx - halfW,
    y1: bbox.cy - halfH,
    x2: bbox.cx + halfW,
    y2: bbox.cy + halfH,
  };
}

function cornersToBBox(x1, y1, x2, y2) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  const w = maxX - minX;
  const h = maxY - minY;
  return {
    cx: minX + w / 2,
    cy: minY + h / 2,
    w,
    h,
  };
}

function clampBBox(bbox) {
  const { x1, y1, x2, y2 } = bboxToCorners(bbox);
  return cornersToBBox(clamp01(x1), clamp01(y1), clamp01(x2), clamp01(y2));
}

function isBBoxOutOfBounds(bbox, eps = 1e-6) {
  if (bbox.w <= 0 || bbox.h <= 0) return true;
  const { x1, y1, x2, y2 } = bboxToCorners(bbox);
  return x1 < -eps || y1 < -eps || x2 > 1 + eps || y2 > 1 + eps;
}

function polygonToBBox(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { cx: 0, cy: 0, w: 0, h: 0 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return cornersToBBox(minX, minY, maxX, maxY);
}

function itemToBBox(item) {
  if (item.type === 'bbox') return { cx: item.cx, cy: item.cy, w: item.w, h: item.h };
  return polygonToBBox(item.points);
}

function computeIoU(boxA, boxB) {
  const a = bboxToCorners(boxA);
  const b = bboxToCorners(boxB);
  const interX1 = Math.max(a.x1, b.x1);
  const interY1 = Math.max(a.y1, b.y1);
  const interX2 = Math.min(a.x2, b.x2);
  const interY2 = Math.min(a.y2, b.y2);
  const interW = Math.max(0, interX2 - interX1);
  const interH = Math.max(0, interY2 - interY1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const unionArea = areaA + areaB - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

function polygonArea(points) {
  if (!Array.isArray(points) || points.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

function segmentsIntersect(p1, p2, p3, p4) {
  const ccw = (a, b, c) => (c[1] - a[1]) * (b[0] - a[0]) > (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = ccw(p1, p3, p4) !== ccw(p2, p3, p4);
  const d2 = ccw(p1, p2, p3) !== ccw(p1, p2, p4);
  return d1 && d2;
}

function isSelfIntersecting(points) {
  if (!Array.isArray(points) || points.length < 4) return false;
  const n = points.length;
  for (let i = 0; i < n; i += 1) {
    const a1 = points[i];
    const a2 = points[(i + 1) % n];
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue; // 相邻首尾边共享顶点
      const b1 = points[j];
      const b2 = points[(j + 1) % n];
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

function perpendicularDistance(point, lineStart, lineEnd) {
  const [px, py] = point;
  const [x1, y1] = lineStart;
  const [x2, y2] = lineEnd;
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(px - x1, py - y1);
  return Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / Math.hypot(dx, dy);
}

/**
 * Douglas-Peucker 闭合多边形抽稀算法。
 * @param {Array<[number, number]>} points
 * @param {number} epsilon
 * @returns {Array<[number, number]>}
 */
function simplifyPolygon(points, epsilon = 0.002) {
  if (!Array.isArray(points) || points.length <= 4) return points || [];

  const rdp = (pts) => {
    if (pts.length <= 2) return pts;
    let maxDist = 0;
    let index = 0;
    const end = pts.length - 1;
    for (let i = 1; i < end; i += 1) {
      const dist = perpendicularDistance(pts[i], pts[0], pts[end]);
      if (dist > maxDist) {
        maxDist = dist;
        index = i;
      }
    }
    if (maxDist > epsilon) {
      const left = rdp(pts.slice(0, index + 1));
      const right = rdp(pts.slice(index));
      return left.slice(0, -1).concat(right);
    }
    return [pts[0], pts[end]];
  };

  // 将闭合环在最远点拆成开链抽稀再合并
  const half = Math.floor(points.length / 2);
  const firstHalf = rdp(points.slice(0, half + 1));
  const secondHalf = rdp(points.slice(half).concat([points[0]]));
  const merged = firstHalf.slice(0, -1).concat(secondHalf.slice(0, -1));
  return merged.length >= 3 ? merged : points.slice(0, 3);
}

/**
 * 基于 mask_labels.json 构建 YOLO classId <-> labelId 双向映射。
 * @param {Object} labelsConfig
 * @param {'compact'|'direct'} mode
 */
function buildClassMapping(labelsConfig, mode = 'compact') {
  const labels = labelsConfig && typeof labelsConfig === 'object' ? labelsConfig : {};
  const labelToClass = new Map();
  const classToLabel = new Map();
  const colorToClass = new Map();
  const classes = [];

  if (mode === 'direct') {
    for (let id = 0; id <= 255; id += 1) {
      const def = labels[id] || labels[String(id)];
      if (!def) continue;
      labelToClass.set(id, id);
      classToLabel.set(id, { labelId: id, ...def });
      if (def.color) colorToClass.set(def.color.toUpperCase(), id);
      classes[id] = def.name || `标签 ${id}`;
    }
    for (let i = 0; i < classes.length; i += 1) {
      if (!classes[i]) classes[i] = `class_${i}`;
    }
  } else {
    // compact 模式：筛选已自定义名称（非默认 `标签 X`）或置顶的标签
    const activeIds = [];
    for (let id = 0; id <= 255; id += 1) {
      const def = labels[id] || labels[String(id)];
      if (!def) continue;
      const defaultName = `标签 ${id}`;
      const isCustomized = def.pinned || (typeof def.name === 'string' && def.name.trim() && def.name.trim() !== defaultName);
      if (isCustomized) activeIds.push(id);
    }
    if (activeIds.length === 0) {
      activeIds.push(1);
    }
    activeIds.forEach((labelId, classId) => {
      const def = labels[labelId] || labels[String(labelId)] || { name: `标签 ${labelId}`, color: '#FF4D4F' };
      labelToClass.set(labelId, classId);
      classToLabel.set(classId, { labelId, ...def });
      if (def.color) colorToClass.set(def.color.toUpperCase(), classId);
      classes.push(def.name || `标签 ${labelId}`);
    });
  }

  return {
    mode,
    classes,
    classesText: classes.length > 0 ? `${classes.join('\n')}\n` : '',
    labelToClass,
    classToLabel,
    colorToClass,
  };
}

module.exports = {
  bboxToCorners,
  buildClassMapping,
  clamp01,
  clampBBox,
  computeIoU,
  cornersToBBox,
  isBBoxOutOfBounds,
  isSelfIntersecting,
  itemToBBox,
  parseYoloText,
  polygonArea,
  polygonToBBox,
  serializeYoloItems,
  simplifyPolygon,
};
