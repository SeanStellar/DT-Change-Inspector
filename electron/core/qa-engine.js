'use strict';

const sharp = require('sharp');
const {
  bboxToCorners,
  buildClassMapping,
  clampBBox,
  computeIoU,
  cornersToBBox,
  isBBoxOutOfBounds,
  isSelfIntersecting,
  itemToBBox,
  polygonArea,
} = require('./yolo-format');
const { loadPairYolo, savePairYolo } = require('./yolo-service');
const { colorHex } = require('./mask-stats');

const DEFAULT_QA_OPTIONS = {
  minBoxPx: 4,
  minPolyAreaPx: 16,
  duplicateIoU: 0.85,
  crossModalIoUMin: 0.3,
  crossModalIoUWarn: 0.6,
  enableMaskCheck: true,
  enableCrossModalCheck: true,
  enableChangeCheck: false,
  changeSensitivity: 'medium', // 'low' | 'medium' | 'high'
  mappingMode: 'compact',
};

function sensitivityConfig(level) {
  if (level === 'high') return { fpMaxDiff: 12, fnSigma: 1.6, fnAbsMin: 20, fnMinRatio: 0.001 };
  if (level === 'low') return { fpMaxDiff: 6, fnSigma: 2.8, fnAbsMin: 36, fnMinRatio: 0.003 };
  return { fpMaxDiff: 9, fnSigma: 2.2, fnAbsMin: 28, fnMinRatio: 0.0018 };
}

function extractMaskComponents(maskData, width, height, minArea = 16) {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const components = [];

  for (let i = 0; i < total; i += 1) {
    const off = i * 3;
    if ((!maskData[off] && !maskData[off + 1] && !maskData[off + 2]) || visited[i]) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let area = 0;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const neighbors = [
        x > 0 ? cur - 1 : -1,
        x + 1 < width ? cur + 1 : -1,
        y > 0 ? cur - width : -1,
        y + 1 < height ? cur + width : -1,
      ];
      for (const n of neighbors) {
        if (n < 0 || visited[n]) continue;
        const nOff = n * 3;
        if (maskData[nOff] || maskData[nOff + 1] || maskData[nOff + 2]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (area >= minArea) {
      components.push({
        area,
        bbox: cornersToBBox(minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height),
      });
    }
  }
  return components;
}

/**
 * 计算 A/B 双时相下采样灰度图与归一化差分图。
 */
async function computeChangeMap(beforePath, afterPath, maxDim = 512) {
  const [metaA, metaB] = await Promise.all([
    sharp(beforePath).metadata(),
    sharp(afterPath).metadata(),
  ]);
  const targetW = Math.max(16, Math.min(maxDim, metaA.width || maxDim));
  const targetH = Math.max(16, Math.round(((metaA.height || maxDim) / (metaA.width || maxDim)) * targetW));

  const [bufA, bufB] = await Promise.all([
    sharp(beforePath).resize(targetW, targetH, { fit: 'fill' }).greyscale().raw().toBuffer(),
    sharp(afterPath).resize(targetW, targetH, { fit: 'fill' }).greyscale().raw().toBuffer(),
  ]);

  const len = targetW * targetH;
  // 使用像素差直方图的中位数做全局亮度偏移对齐，避免被局部真实变化拉偏
  const deltaHist = new Int32Array(511);
  for (let i = 0; i < len; i += 1) {
    deltaHist[bufA[i] - bufB[i] + 255] += 1;
  }
  let acc = 0;
  let shift = 0;
  const halfLen = len / 2;
  for (let idx = 0; idx < 511; idx += 1) {
    acc += deltaHist[idx];
    if (acc >= halfLen) {
      shift = idx - 255;
      break;
    }
  }

  const diff = new Float32Array(len);
  let sumDiff = 0;
  for (let i = 0; i < len; i += 1) {
    const d = Math.abs(bufA[i] - Math.max(0, Math.min(255, bufB[i] + shift)));
    diff[i] = d;
    sumDiff += d;
  }
  const meanDiff = sumDiff / len;
  let sqSum = 0;
  for (let i = 0; i < len; i += 1) {
    const delta = diff[i] - meanDiff;
    sqSum += delta * delta;
  }
  const stdDiff = Math.sqrt(sqSum / len);

  return {
    width: targetW,
    height: targetH,
    diff,
    meanDiff,
    stdDiff,
    sizeMismatch: metaA.width !== metaB.width || metaA.height !== metaB.height,
    widthA: metaA.width,
    heightA: metaA.height,
  };
}

function regionMeanDiff(changeMap, bbox) {
  const { width, height, diff } = changeMap;
  const { x1, y1, x2, y2 } = bboxToCorners(bbox);
  const px1 = Math.max(0, Math.floor(x1 * width));
  const py1 = Math.max(0, Math.floor(y1 * height));
  const px2 = Math.min(width - 1, Math.ceil(x2 * width) - 1);
  const py2 = Math.min(height - 1, Math.ceil(y2 * height) - 1);
  if (px2 < px1 || py2 < py1) return 0;
  let sum = 0;
  let count = 0;
  for (let y = py1; y <= py2; y += 1) {
    for (let x = px1; x <= px2; x += 1) {
      sum += diff[y * width + x];
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function findUnannotatedChangeCandidates(changeMap, coveredBoxes, sens) {
  const { width, height, diff, meanDiff, stdDiff } = changeMap;
  const threshold = Math.max(sens.fnAbsMin, meanDiff + sens.fnSigma * stdDiff);
  const total = width * height;
  const binary = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    if (diff[i] >= threshold) binary[i] = 1;
  }

  // 挖除已被标注覆盖的区域
  for (const box of coveredBoxes) {
    const { x1, y1, x2, y2 } = bboxToCorners(box);
    const px1 = Math.max(0, Math.floor(x1 * width));
    const py1 = Math.max(0, Math.floor(y1 * height));
    const px2 = Math.min(width - 1, Math.ceil(x2 * width) - 1);
    const py2 = Math.min(height - 1, Math.ceil(y2 * height) - 1);
    for (let y = py1; y <= py2; y += 1) {
      for (let x = px1; x <= px2; x += 1) {
        binary[y * width + x] = 0;
      }
    }
  }

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const minPixels = Math.max(24, Math.floor(total * sens.fnMinRatio));
  const candidates = [];

  for (let i = 0; i < total; i += 1) {
    if (!binary[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let area = 0;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const neighbors = [
        x > 0 ? cur - 1 : -1,
        x + 1 < width ? cur + 1 : -1,
        y > 0 ? cur - width : -1,
        y + 1 < height ? cur + width : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && binary[n] && !visited[n]) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    if (area >= minPixels) {
      candidates.push({
        area,
        bbox: cornersToBBox(minX / width, minY / height, (maxX + 1) / width, (maxY + 1) / height),
      });
    }
  }

  candidates.sort((a, b) => b.area - a.area);
  return candidates.slice(0, 5);
}

/**
 * 对单对图像及其 YOLO/Mask 标注执行全维度质检。
 */
async function inspectPair(pair, context = {}) {
  const opts = { ...DEFAULT_QA_OPTIONS, ...(context.options || {}) };
  const labelsConfig = context.labels || {};
  const mapping = buildClassMapping(labelsConfig, opts.mappingMode);
  const issues = [];
  const pairName = pair.name;

  const pushIssue = (issue) => {
    issues.push({
      id: `${pairName}-${issues.length + 1}`,
      pairName,
      ...issue,
    });
  };

  // 1. 获取影像尺寸与 A/B 一致性
  let widthA = pair.width || 0;
  let heightA = pair.height || 0;
  let changeMap = null;

  if (opts.enableChangeCheck && pair.beforePath && pair.afterPath) {
    changeMap = await computeChangeMap(pair.beforePath, pair.afterPath);
    widthA = changeMap.widthA || widthA;
    heightA = changeMap.heightA || heightA;
    if (changeMap.sizeMismatch) {
      pushIssue({
        code: 'PAIR_SIZE_MISMATCH',
        severity: 'warning',
        message: 'A/B 两期图像尺寸不一致，标注坐标可能存在偏移风险',
        fixable: false,
      });
    }
  } else if ((!widthA || !heightA) && pair.beforePath) {
    try {
      const meta = await sharp(pair.beforePath).metadata();
      widthA = meta.width || 1000;
      heightA = meta.height || 1000;
    } catch {
      widthA = 1000;
      heightA = 1000;
    }
  }

  // 2. YOLO 规则检查
  let yoloData = { exists: false, items: [], parseErrors: [] };
  if (pair.labelPath) {
    yoloData = await loadPairYolo(pair.labelPath);
    for (const err of yoloData.parseErrors) {
      pushIssue({
        code: 'YOLO_PARSE_ERROR',
        severity: 'error',
        lineIndex: err.line,
        message: err.message,
        fixable: false,
      });
    }

    if (!yoloData.exists && context.reviewStatus !== 'unchanged' && context.requireYoloFile) {
      pushIssue({
        code: 'MISSING_LABEL_FILE',
        severity: 'warning',
        message: '缺少对应的 YOLO .txt 标注文件（且未标记为无变化）',
        fixable: true,
      });
    }

    const yoloBoxes = yoloData.items.map((item) => ({ item, bbox: itemToBBox(item) }));

    for (let i = 0; i < yoloBoxes.length; i += 1) {
      const { item, bbox } = yoloBoxes[i];
      if (item.classId >= mapping.classes.length) {
        pushIssue({
          code: 'YOLO_CLASS_OUT_OF_RANGE',
          severity: 'error',
          itemIndex: i,
          bbox,
          message: `第 ${item.lineIndex || i + 1} 行类别编号 ${item.classId} 超出当前 classes.txt 范围 (0–${mapping.classes.length - 1})`,
          fixable: false,
        });
      }

      if (item.type === 'bbox') {
        if (isBBoxOutOfBounds(item)) {
          pushIssue({
            code: 'YOLO_OUT_OF_BOUNDS',
            severity: 'error',
            itemIndex: i,
            bbox,
            message: `第 ${item.lineIndex || i + 1} 行边界框坐标越界（超出 [0, 1]）`,
            fixable: true,
          });
        }
        const pxW = item.w * widthA;
        const pxH = item.h * heightA;
        if (pxW < opts.minBoxPx || pxH < opts.minBoxPx) {
          pushIssue({
            code: 'YOLO_TINY_BOX',
            severity: 'warning',
            itemIndex: i,
            bbox,
            message: `第 ${item.lineIndex || i + 1} 行边界框过小（${pxW.toFixed(1)}×${pxH.toFixed(1)} px），疑似碎片噪点`,
            fixable: true,
          });
        }
      } else if (item.type === 'polygon') {
        const outOfBounds = item.points.some(([x, y]) => x < -1e-6 || x > 1 + 1e-6 || y < -1e-6 || y > 1 + 1e-6);
        if (outOfBounds) {
          pushIssue({
            code: 'YOLO_OUT_OF_BOUNDS',
            severity: 'error',
            itemIndex: i,
            bbox,
            message: `第 ${item.lineIndex || i + 1} 行多边形顶点坐标越界`,
            fixable: true,
          });
        }
        const pxArea = polygonArea(item.points) * widthA * heightA;
        if (pxArea < opts.minPolyAreaPx) {
          pushIssue({
            code: 'YOLO_TINY_BOX',
            severity: 'warning',
            itemIndex: i,
            bbox,
            message: `第 ${item.lineIndex || i + 1} 行多边形面积过小（${pxArea.toFixed(1)} px²）`,
            fixable: true,
          });
        }
        if (isSelfIntersecting(item.points)) {
          pushIssue({
            code: 'YOLO_SELF_INTERSECT',
            severity: 'warning',
            itemIndex: i,
            bbox,
            message: `第 ${item.lineIndex || i + 1} 行多边形存在边界自交`,
            fixable: false,
          });
        }
      }
    }

    // 重复框检测
    for (let i = 0; i < yoloBoxes.length; i += 1) {
      for (let j = i + 1; j < yoloBoxes.length; j += 1) {
        if (yoloBoxes[i].item.classId !== yoloBoxes[j].item.classId) continue;
        const iou = computeIoU(yoloBoxes[i].bbox, yoloBoxes[j].bbox);
        if (iou >= opts.duplicateIoU) {
          pushIssue({
            code: 'YOLO_DUPLICATE',
            severity: 'warning',
            itemIndex: j,
            bbox: yoloBoxes[j].bbox,
            message: `第 ${i + 1} 与第 ${j + 1} 个同类标注高度重叠（IoU=${iou.toFixed(2)}），疑似重复标注`,
            fixable: true,
          });
        }
      }
    }
  }

  // 3. Mask 调色板外杂色检查 & 跨模态对齐检查
  let maskComponents = [];
  if (pair.maskPath && (opts.enableMaskCheck || opts.enableCrossModalCheck)) {
    try {
      const { data, info } = await sharp(pair.maskPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (opts.enableMaskCheck) {
        const validColors = new Set(
          Object.values(labelsConfig).map((def) => def?.color?.toUpperCase()).filter(Boolean),
        );
        let offPaletteCount = 0;
        for (let i = 0; i < data.length; i += 3) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (!r && !g && !b) continue;
          if (!validColors.has(colorHex(r, g, b))) offPaletteCount += 1;
        }
        if (offPaletteCount > 0) {
          pushIssue({
            code: 'MASK_OFF_PALETTE',
            severity: 'warning',
            message: `Mask 存在 ${offPaletteCount} 个调色板外杂色像素（可使用“规范化”修复）`,
            fixable: false,
          });
        }
      }

      if (opts.enableCrossModalCheck && pair.labelPath) {
        maskComponents = extractMaskComponents(data, info.width, info.height, opts.minPolyAreaPx);
        const yoloBBoxes = yoloData.items.map((item) => itemToBBox(item));

        for (const comp of maskComponents) {
          let bestIoU = 0;
          for (const yBox of yoloBBoxes) {
            const iou = computeIoU(comp.bbox, yBox);
            if (iou > bestIoU) bestIoU = iou;
          }
          if (bestIoU < opts.crossModalIoUMin) {
            pushIssue({
              code: 'CROSS_MODAL_YOLO_MISSING',
              severity: 'warning',
              bbox: comp.bbox,
              message: `Mask 存在明显标注区域，但无对应 YOLO 框覆盖（最佳 IoU=${bestIoU.toFixed(2)}）`,
              fixable: false,
            });
          } else if (bestIoU < opts.crossModalIoUWarn) {
            pushIssue({
              code: 'CROSS_MODAL_LOW_IOU',
              severity: 'warning',
              bbox: comp.bbox,
              message: `Mask 与 YOLO 框贴合度偏低（IoU=${bestIoU.toFixed(2)}），建议核对边界`,
              fixable: false,
            });
          }
        }

        for (let i = 0; i < yoloBBoxes.length; i += 1) {
          const yBox = yoloBBoxes[i];
          let bestIoU = 0;
          for (const comp of maskComponents) {
            const iou = computeIoU(yBox, comp.bbox);
            if (iou > bestIoU) bestIoU = iou;
          }
          if (bestIoU < opts.crossModalIoUMin) {
            pushIssue({
              code: 'CROSS_MODAL_MASK_MISSING',
              severity: 'warning',
              itemIndex: i,
              bbox: yBox,
              message: `YOLO 第 ${i + 1} 个目标区域缺少对应 Mask 标注（IoU=${bestIoU.toFixed(2)}）`,
              fixable: false,
            });
          }
        }
      }
    } catch {
      // Mask 读取失败忽略或记为错误
    }
  }

  // 4. 双时相变化一致性检查
  if (changeMap) {
    const sens = sensitivityConfig(opts.changeSensitivity);
    const allBoxes = [
      ...yoloData.items.map((item, idx) => ({ bbox: itemToBBox(item), label: `YOLO #${idx + 1}` })),
      ...maskComponents.map((comp, idx) => ({ bbox: comp.bbox, label: `Mask 区域 #${idx + 1}` })),
    ];

    for (const target of allBoxes) {
      const mDiff = regionMeanDiff(changeMap, target.bbox);
      if (mDiff < sens.fpMaxDiff) {
        pushIssue({
          code: 'CHANGE_FALSE_POSITIVE',
          severity: 'warning',
          bbox: target.bbox,
          message: `${target.label} 区域 A/B 影像差异极小（均值 ${mDiff.toFixed(1)}），疑似误标或无变化`,
          fixable: false,
        });
      }
    }

    const candidates = findUnannotatedChangeCandidates(
      changeMap,
      allBoxes.map((b) => b.bbox),
      sens,
    );
    for (const cand of candidates) {
      pushIssue({
        code: 'CHANGE_FALSE_NEGATIVE',
        severity: 'warning',
        bbox: cand.bbox,
        message: '该区域 A/B 影像存在显著变化但尚未标注，疑似漏标',
        fixable: false,
      });
    }
  }

  return {
    pairName,
    issueCount: issues.length,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
    issues,
  };
}

/**
 * 针对支持自动修复的 YOLO 问题执行修复。
 */
async function applyQaFix(pair, issue) {
  if (!pair?.labelPath) throw new Error('缺少 YOLO 标注路径');
  if (issue.code === 'MISSING_LABEL_FILE') {
    await savePairYolo(pair.labelPath, [], { recordHistory: true });
    return { fixed: true, message: '已创建空 YOLO 标注文件' };
  }

  const { items } = await loadPairYolo(pair.labelPath);
  if (issue.code === 'YOLO_OUT_OF_BOUNDS') {
    const next = items.map((item) => {
      if (item.type === 'bbox') return { ...item, ...clampBBox(item) };
      if (item.type === 'polygon') {
        return {
          ...item,
          points: item.points.map(([x, y]) => [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))]),
        };
      }
      return item;
    });
    await savePairYolo(pair.labelPath, next, { recordHistory: true });
    return { fixed: true, message: '已裁剪越界坐标至 [0, 1]' };
  }

  if ((issue.code === 'YOLO_TINY_BOX' || issue.code === 'YOLO_DUPLICATE') && Number.isInteger(issue.itemIndex)) {
    const next = items.filter((_, idx) => idx !== issue.itemIndex);
    await savePairYolo(pair.labelPath, next, { recordHistory: true });
    return { fixed: true, message: '已移除异常/重复标注项' };
  }

  return { fixed: false, message: '该问题类型需人工确认处理' };
}

async function scanDataset(pairs, context = {}, onProgress = null, signal = null) {
  const results = [];
  const total = pairs.length;
  let errorTotal = 0;
  let warningTotal = 0;
  let cleanPairs = 0;

  for (let i = 0; i < total; i += 1) {
    if (signal?.aborted) {
      return { aborted: true, scanned: i, total, cleanPairs, errorTotal, warningTotal, results };
    }
    const pair = pairs[i];
    const reviewStatus = context.reviewEntries?.[pair.name]?.status || null;
    const res = await inspectPair(pair, { ...context, reviewStatus });
    if (res.issueCount === 0) cleanPairs += 1;
    errorTotal += res.errorCount;
    warningTotal += res.warningCount;
    if (res.issueCount > 0) results.push(res);

    if (onProgress) {
      onProgress({ current: i + 1, total, pairName: pair.name, issueCount: res.issueCount });
    }
  }

  return {
    aborted: false,
    scanned: total,
    total,
    cleanPairs,
    passRate: total > 0 ? Number(((cleanPairs / total) * 100).toFixed(1)) : 100,
    errorTotal,
    warningTotal,
    results,
  };
}

module.exports = {
  DEFAULT_QA_OPTIONS,
  applyQaFix,
  inspectPair,
  scanDataset,
};
