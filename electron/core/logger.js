'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

function formatDetails(details) {
  if (!details) return '';
  try {
    return JSON.stringify(details).slice(0, 4000);
  } catch {
    return String(details).slice(0, 4000);
  }
}

function createLogger({ filePath, maxBytes = 2 * 1024 * 1024, maxFiles = 3 }) {
  let queue = Promise.resolve();

  async function rotate() {
    try {
      const stat = await fs.stat(filePath);
      if (stat.size <= maxBytes) return;
    } catch {
      return;
    }
    for (let index = maxFiles; index >= 1; index -= 1) {
      if (index === maxFiles) {
        await fs.rm(`${filePath}.${index}`, { force: true }).catch(() => {});
      } else {
        await fs.rename(`${filePath}.${index}`, `${filePath}.${index + 1}`).catch(() => {});
      }
    }
    await fs.rename(filePath, `${filePath}.1`).catch(() => {});
  }

  function write(level, message, details = null) {
    const text = `${new Date().toISOString()} [${level}] ${String(message).slice(0, 4000)}`;
    const extra = formatDetails(details);
    const line = `${text}${extra ? ` ${extra}` : ''}\n`;
    queue = queue.then(async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await rotate();
      await fs.appendFile(filePath, line, 'utf8');
    }).catch(() => {});
    return queue;
  }

  return {
    filePath,
    directory: path.dirname(filePath),
    write,
    info: (message, details) => write('info', message, details),
    warn: (message, details) => write('warn', message, details),
    error: (message, details) => write('error', message, details),
  };
}

module.exports = { createLogger, formatDetails };
