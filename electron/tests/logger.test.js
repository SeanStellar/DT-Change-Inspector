'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { createLogger, formatDetails } = require('../core/logger');

test('writes structured lines and rotates a small log', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dual-temporal-log-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'logs', 'app.log');
  const logger = createLogger({ filePath, maxBytes: 80, maxFiles: 2 });

  await logger.info('first message', { value: 1 });
  await logger.error('second message', { value: 2 });
  await logger.warn('third message');
  await logger.info('fourth message');

  const text = await fs.readFile(filePath, 'utf8');
  assert.match(text, /\[info\]/);
  assert.match(text, /fourth message/);
  const rotated = await fs.readFile(`${filePath}.1`, 'utf8');
  assert.match(rotated, /message/);
  assert.equal(logger.directory, path.join(root, 'logs'));
});

test('formats details defensively', () => {
  const circular = {};
  circular.self = circular;
  assert.equal(typeof formatDetails(circular), 'string');
  assert.equal(formatDetails(null), '');
});
