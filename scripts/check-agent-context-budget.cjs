#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(__dirname, 'context-budget-baseline.json');
const LIMITS = { lines: 700, commentRatio: 0.45, datePer800: 8 };
const SOURCE = /^(?:apps\/(?:backend|frontend)\/src|packages\/shared)\/.*\.(?:[cm]?[jt]sx?)$/;

// Count comment-only lines; inline contracts remain code for this metric.
function measure(text) {
  const rows = text.replace(/\r\n/g, '\n').split('\n');
  if (rows.at(-1) === '') rows.pop();
  let inBlock = false;
  let comments = 0;
  let dates = 0;
  for (const row of rows) {
    const line = row.trim();
    const comment = inBlock || line.startsWith('//') || line.startsWith('/*');
    if (comment) {
      comments++;
      dates += (line.match(/\b20\d{2}-\d{2}-\d{2}\b/g) || []).length;
    }
    if (!inBlock && line.startsWith('/*') && !line.includes('*/')) inBlock = true;
    else if (inBlock && line.includes('*/')) inBlock = false;
  }
  const lines = rows.length;
  return { lines, commentRatio: comments / Math.max(lines, 1), datePer800: dates * 800 / Math.max(lines, 1) };
}

function violations(file, metrics, baseline, limits = LIMITS) {
  return Object.entries(limits).flatMap(([metric, limit]) => {
    const allowance = baseline[file]?.[metric];
    const ceiling = Math.max(limit, allowance ?? limit);
    return metrics[metric] > ceiling + 1e-9
      ? [`${file}: ${metric}=${metrics[metric].toFixed(4)} exceeds ${ceiling.toFixed(4)}`]
      : [];
  });
}

// Pin existing debt to an immutable commit; never bless the current working tree.
function loadBaseline(reference) {
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', reference], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((file) => SOURCE.test(file));
  const output = execFileSync('git', ['cat-file', '--batch'], {
    cwd: ROOT, input: files.map((file) => `${reference}:${file}\n`).join(''), maxBuffer: 64 * 1024 * 1024,
  });
  let offset = 0;
  const baseline = {};
  for (const file of files) {
    const end = output.indexOf(10, offset);
    const header = output.subarray(offset, end).toString('utf8');
    const match = /^[a-f0-9]+ blob (\d+)$/.exec(header);
    if (!match) throw new Error(`Cannot read baseline object: ${file}`);
    const size = Number(match[1]);
    const metrics = measure(output.subarray(end + 1, end + 1 + size).toString('utf8'));
    baseline[file] = Object.fromEntries(Object.entries(metrics).filter(([metric, value]) => value > LIMITS[metric]));
    offset = end + size + 2;
  }
  return baseline;
}

function main() {
  const override = process.env.CONTEXT_BUDGET_LINE_LIMIT;
  const lines = override === undefined ? LIMITS.lines : Number(override);
  if (!Number.isInteger(lines) || lines <= 0) throw new Error('CONTEXT_BUDGET_LINE_LIMIT must be a positive integer');
  const config = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  if (!/^[a-f0-9]{40}$/.test(config.reference) || !Array.isArray(config.strictFiles) || config.strictFiles.some((file) => !SOURCE.test(file))) {
    throw new Error('Invalid context budget baseline reference or strictFiles');
  }
  const baseline = loadBaseline(config.reference);
  for (const file of config.strictFiles) delete baseline[file];
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((file) => SOURCE.test(file));
  const failures = [];
  let checked = 0;
  for (const file of new Set(files)) {
    const absolute = path.join(ROOT, file);
    if (!fs.existsSync(absolute)) continue;
    failures.push(...violations(file, measure(fs.readFileSync(absolute, 'utf8')), baseline, { ...LIMITS, lines }));
    checked++;
  }
  if (failures.length) {
    console.error(`FAIL: context budget regressed (${failures.length} metrics).\n${failures.join('\n')}`);
    process.exitCode = 1;
  } else console.log(`OK: context budget checked ${checked} source files; existing debt did not regress.`);
}

module.exports = { measure, violations, LIMITS };
if (require.main === module) {
  try { main(); } catch (error) {
    console.error(`FAIL: context budget check could not run: ${error.message}`);
    process.exitCode = 2;
  }
}
