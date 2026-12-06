#!/usr/bin/env node
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { analyze } = require('../src/analyze');

const HELP = `closure-context-scan — finds memory retained by dead closures

Usage:
  closure-context-scan run [options] -- <script.js> [args...]
  closure-context-scan analyze <file.heapsnapshot> [options]

Options:
  --delay <ms>        take the snapshot after this delay, then stop (for servers)
  --min-size <size>   minimum reported size (default 100kb; e.g. 500kb, 2mb)
  --fail-on <size>    exit code 1 if total wasted memory exceeds this size (CI)
  --ignore <regex>    ignore matching files (e.g. node_modules)
  --keep <file>       keep the snapshot at this path
  --json              JSON output
  -h, --help          show this help
`;

function parseSize(s) {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(String(s).trim());
  if (!m) throw new Error(`Invalid size: ${s}`);
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[(m[2] || 'b').toLowerCase()];
  return Math.round(Number(m[1]) * mult);
}
function fmt(n) {
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}
function rel(f) {
  const r = path.relative(process.cwd(), f);
  return r && !r.startsWith('..') ? r : f;
}

function parseArgs(argv) {
  const opts = { rest: [] };
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  if (sep >= 0) opts.rest = argv.slice(sep + 1);
  const pos = [];
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '--json') opts.json = true;
    else if (a === '--delay') opts.delay = Number(head[++i]);
    else if (a === '--min-size') opts.minSize = parseSize(head[++i]);
    else if (a === '--fail-on') opts.failOn = parseSize(head[++i]);
    else if (a === '--ignore') opts.ignore = new RegExp(head[++i]);
    else if (a === '--keep') opts.keep = head[++i];
    else if (a === '-h' || a === '--help') opts.help = true;
    else pos.push(a);
  }
  opts.cmd = pos[0];
  opts.target = pos[1];
  if (opts.cmd === 'run' && !opts.rest.length && pos[1]) opts.rest = pos.slice(1);
  return opts;
}

function report(res, opts) {
  const total = res.findings.reduce((s, f) => s + f.retainedSize, 0);
  if (opts.json) {
    process.stdout.write(JSON.stringify({ ...res, totalWasted: total }, null, 2) + '\n');
    return total;
  }
  const out = [];
  out.push(`\nclosure-context-scan — heap analyzed: ${fmt(res.totalHeap)}, contexts scanned: ${res.contextsScanned}\n`);
  if (!res.findings.length) {
    out.push('✔ No variable needlessly retained by a closure context.\n');
  }
  res.findings.forEach((f, i) => {
    out.push(`${i + 1}. "${f.variable}" — ${fmt(f.retainedSize)} wasted${f.instances > 1 ? ` (${f.instances} contexts)` : ''}  [${f.valueType}]`);
    out.push(`   Declared in ${f.declaredIn ?? '?'} (${rel(f.file)}:${f.declaredLine ?? '?'})`);
    const a = f.aliveClosures[0];
    out.push(`   Kept alive by closure ${a.name} (${rel(a.file)}:${a.line}:${a.column})${f.aliveCount > 1 ? ` and ${f.aliveCount - 1} other(s)` : ''}, which does not use it.`);
    if (f.deadUsers.length) {
      out.push(`   Only used by: ${f.deadUsers.map((u) => `${u.name} (line ${u.line})`).join(', ')} — function(s) no longer in memory.`);
    }
    out.push(`   → The context is shared between sibling closures. Fixes: move "${f.variable}" into a separate function, pass it as a parameter, or set it to null after use.\n`);
  });
  out.push(`Total wasted: ${fmt(total)}\n`);
  process.stdout.write(out.join('\n'));
  return total;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.cmd) { process.stdout.write(HELP); return 0; }

  let file;
  let temp = false;
  if (opts.cmd === 'analyze') {
    file = opts.target;
    if (!file || !fs.existsSync(file)) { console.error('.heapsnapshot file not found.'); return 2; }
  } else if (opts.cmd === 'run') {
    if (!opts.rest.length) { console.error('Specify the script: closure-context-scan run -- app.js'); return 2; }
    file = opts.keep ? path.resolve(opts.keep) : path.join(os.tmpdir(), `ccs-${process.pid}-${Date.now()}.heapsnapshot`);
    temp = !opts.keep;
    const env = { ...process.env, CCS_OUT: file };
    if (opts.delay) env.CCS_DELAY = String(opts.delay);
    // With --json, the target's stdout goes to stderr so that stdout stays valid JSON.
    const stdio = opts.json ? ['inherit', 2, 'inherit'] : 'inherit';
    const r = spawnSync(process.execPath, ['--require', path.join(__dirname, '../src/register.js'), ...opts.rest], { stdio, env });
    if (!fs.existsSync(file)) { console.error(`No snapshot was produced (exit code ${r.status}).`); return 2; }
  } else {
    process.stdout.write(HELP); return 2;
  }

  try {
    const res = analyze(file, { minSize: opts.minSize, ignore: opts.ignore });
    const total = report(res, opts);
    if (opts.failOn !== undefined && total > opts.failOn) {
      if (!opts.json) console.error(`✖ --fail-on threshold exceeded (${fmt(total)} > ${fmt(opts.failOn)})`);
      return 1;
    }
    return 0;
  } finally {
    if (temp) fs.rmSync(file, { force: true });
  }
}

process.exitCode = main();
