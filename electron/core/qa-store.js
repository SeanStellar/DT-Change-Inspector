'use strict';

const path = require('node:path');
const { readJson, writeJsonAtomic } = require('./json-store');
const { datasetRootFor } = require('./recycle');

const QA_FILENAME = 'qa_report.json';

function qaReportPath(workspace) {
  return path.join(datasetRootFor(workspace), QA_FILENAME);
}

function issueFingerprint(issue) {
  const box = issue.bbox
    ? `${issue.bbox.cx.toFixed(3)},${issue.bbox.cy.toFixed(3)},${issue.bbox.w.toFixed(3)},${issue.bbox.h.toFixed(3)}`
    : '';
  return `${issue.pairName}|${issue.code}|${box}`;
}

async function loadQaState(workspace) {
  const filePath = qaReportPath(workspace);
  const doc = await readJson(filePath);
  return {
    path: filePath,
    ignored: Array.isArray(doc?.ignored) ? doc.ignored.filter((x) => typeof x === 'string') : [],
    lastScan: doc?.lastScan || null,
  };
}

async function saveQaState(workspace, state) {
  const filePath = qaReportPath(workspace);
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    ignored: Array.isArray(state?.ignored) ? [...new Set(state.ignored)] : [],
    lastScan: state?.lastScan || null,
  };
  await writeJsonAtomic(filePath, payload);
  return { path: filePath, ...payload };
}

module.exports = {
  QA_FILENAME,
  issueFingerprint,
  loadQaState,
  qaReportPath,
  saveQaState,
};
