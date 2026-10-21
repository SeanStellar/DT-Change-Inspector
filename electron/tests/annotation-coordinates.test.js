'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { canvasBackingSize, canvasPointToImage, panForZoomAtPoint } = require('../core/annotation-coordinates');

const transform = {
  clip: { x: 0, y: 0, width: 200, height: 200 },
  left: 50,
  top: 25,
  displayWidth: 100,
  displayHeight: 150,
  sourceWidth: 1000,
  sourceHeight: 600,
};

test('coordinate helper exports to the renderer window even when CommonJS globals exist', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'core', 'annotation-coordinates.js'), 'utf8');
  const context = { window: {}, module: { exports: {} } };
  vm.runInNewContext(source, context);
  assert.equal(typeof context.window.annotationCoordinates.canvasPointToImage, 'function');
  assert.equal(context.module.exports.canvasPointToImage, context.window.annotationCoordinates.canvasPointToImage);
});

test('coordinate helper and renderer binding coexist as classic scripts', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'core', 'annotation-coordinates.js'), 'utf8');
  const context = { window: {}, module: { exports: {} } };
  vm.createContext(context);
  vm.runInContext(source, context);
  assert.doesNotThrow(() => vm.runInContext(
    'const { canvasPointToImage, panForZoomAtPoint } = window.annotationCoordinates;',
    context,
  ));
});

test('canvas backing size honors 100/125/150/200 percent Windows scaling', () => {
  assert.deepEqual(canvasBackingSize(1525, 837, 1), { width: 1525, height: 837 });
  assert.deepEqual(canvasBackingSize(1525, 837, 1.25), { width: 1906, height: 1046 });
  assert.deepEqual(canvasBackingSize(1525, 837, 1.5), { width: 2288, height: 1256 });
  assert.deepEqual(canvasBackingSize(1525, 837, 2), { width: 3050, height: 1674 });
  assert.deepEqual(canvasBackingSize(0, 0, 0), { width: 1, height: 1 });
});

test('pointer anchor stays at the same canvas location when zooming in and out', () => {
  const current = { zoom: 1, panX: 12, panY: -8 };
  const anchor = { x: 75, y: 140 };
  for (const nextZoom of [1.15, 1 / 1.15]) {
    const pan = panForZoomAtPoint(current, nextZoom, anchor, { x: 100, y: 100 });
    const before = {
      x: (anchor.x - 100 - current.panX) / current.zoom,
      y: (anchor.y - 100 - current.panY) / current.zoom,
    };
    assert.ok(Math.abs((anchor.x - 100 - pan.panX) / nextZoom - before.x) < 1e-10);
    assert.ok(Math.abs((anchor.y - 100 - pan.panY) / nextZoom - before.y) < 1e-10);
  }
});

test('clamped no-op zoom keeps pan unchanged at zoom limits', () => {
  const atMaximum = { zoom: 20, panX: 7, panY: -4 };
  assert.deepEqual(panForZoomAtPoint(atMaximum, 20, { x: 90, y: 40 }, { x: 100, y: 100 }), { panX: 7, panY: -4 });
  assert.deepEqual(panForZoomAtPoint({ zoom: 0.05, panX: 7, panY: -4 }, 0.05, { x: 90, y: 40 }, { x: 100, y: 100 }), { panX: 7, panY: -4 });
  const nearMaximum = { zoom: 19, panX: 7, panY: -4 };
  const anchor = { x: 90, y: 40 };
  const pan = panForZoomAtPoint(nearMaximum, 20, anchor, { x: 100, y: 100 });
  assert.ok(Math.abs((anchor.x - 100 - pan.panX) / 20 - (anchor.x - 100 - nearMaximum.panX) / 19) < 1e-10);
  assert.ok(Math.abs((anchor.y - 100 - pan.panY) / 20 - (anchor.y - 100 - nearMaximum.panY) / 19) < 1e-10);
});

test('strict mapping accepts only points inside the displayed image', () => {
  assert.deepEqual(canvasPointToImage(transform, { x: 100, y: 100 }), { x: 500, y: 300 });
  assert.equal(canvasPointToImage(transform, { x: 20, y: 100 }), null);
  assert.equal(canvasPointToImage(transform, { x: 100, y: 10 }), null);
});



test('edge snapping clamps letterbox margins to image edges and corners', () => {
  assert.deepEqual(canvasPointToImage(transform, { x: 20, y: 100 }, true), { x: 0, y: 300 });
  assert.deepEqual(canvasPointToImage(transform, { x: 180, y: 100 }, true), { x: 999, y: 300 });
  assert.deepEqual(canvasPointToImage(transform, { x: 100, y: 10 }, true), { x: 500, y: 0 });
  assert.deepEqual(canvasPointToImage(transform, { x: 100, y: 190 }, true), { x: 500, y: 599 });
  assert.deepEqual(canvasPointToImage(transform, { x: 10, y: 5 }, true), { x: 0, y: 0 });
  assert.deepEqual(canvasPointToImage(transform, { x: 190, y: 195 }, true), { x: 999, y: 599 });
});

test('edge snapping never accepts points outside the active viewport clip', () => {
  assert.equal(canvasPointToImage(transform, { x: -1, y: 100 }, true), null);
  assert.equal(canvasPointToImage(transform, { x: 201, y: 100 }, true), null);
  assert.equal(canvasPointToImage(transform, { x: 100, y: -1 }, true), null);
  assert.equal(canvasPointToImage(transform, { x: 100, y: 201 }, true), null);
});
