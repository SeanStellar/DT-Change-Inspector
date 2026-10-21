'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const { SamService, decoderPrompts, fitImageToModel, restoreMask } = require('../core/sam-service');

async function fakeService(context, maxEmbeddings = 3) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-sam-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const service = new SamService({}, { maxEmbeddings });
  service.loadSessions = async () => {};
  let encoderRuns = 0;
  service.encoder = {
    run: async () => {
      encoderRuns += 1;
      return { image_embeddings: { dims: [1, 1, 1, 1], data: new Float32Array(1) } };
    },
  };
  return {
    root,
    service,
    get encoderRuns() { return encoderRuns; },
  };
}

async function createImage(filePath) {
  await sharp({ create: { width: 16, height: 12, channels: 3, background: '#204060' } }).png().toFile(filePath);
}

test('fits a source image into the model canvas without changing aspect ratio', () => {
  assert.deepEqual(fitImageToModel({ width: 512, height: 512 }), {
    width: 1024, height: 1024, scale: 2,
  });
  assert.deepEqual(fitImageToModel({ width: 1024, height: 512 }), {
    width: 1024, height: 512, scale: 1,
  });
});

test('maps positive and negative source prompts into decoder coordinates', () => {
  const fit = { width: 1024, height: 1024, scale: 2 };
  const result = decoderPrompts([
    { x: 256, y: 256, positive: true },
    { x: 0, y: 0, positive: false },
  ], fit);
  assert.deepEqual([...result.coords], [512, 512, 0, 0]);
  assert.deepEqual([...result.labels], [1, 0]);
});

test('restores a fitted binary model mask to source dimensions', () => {
  const model = new Float32Array(4 * 4);
  for (let y = 0; y < 4; y += 1) {
    for (let x = 2; x < 4; x += 1) model[y * 4 + x] = 1;
  }
  const restored = restoreMask(model, { width: 4, height: 4 }, { width: 2, height: 2 });
  assert.deepEqual([...restored], [0, 1, 0, 1]);
});

test('caches SAM embeddings by path and file stamp', async (context) => {
  const fixture = await fakeService(context);
  const imagePath = path.join(fixture.root, 'tile.png');
  await createImage(imagePath);

  await fixture.service.prepareImage(imagePath);
  await fixture.service.prepareImage(imagePath);
  assert.equal(fixture.encoderRuns, 1);

  const future = new Date(Date.now() + 5000);
  await fs.utimes(imagePath, future, future);
  await fixture.service.prepareImage(imagePath);
  assert.equal(fixture.encoderRuns, 2);
});

test('evicts the least recently used SAM embedding', async (context) => {
  const fixture = await fakeService(context, 2);
  const paths = ['a.png', 'b.png', 'c.png'].map((name) => path.join(fixture.root, name));
  for (const imagePath of paths) await createImage(imagePath);

  for (const imagePath of paths) await fixture.service.prepareImage(imagePath);
  assert.equal(fixture.encoderRuns, 3);

  await fixture.service.prepareImage(paths[0]);
  assert.equal(fixture.encoderRuns, 4);
  assert.equal(fixture.service.embeddingCache.size, 2);
});
