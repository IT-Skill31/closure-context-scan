'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const CLI = path.join(__dirname, '../bin/cli.js');
function scan(fixture, extra = []) {
  const r = spawnSync(process.execPath, [CLI, 'run', '--json', ...extra, '--', path.join(__dirname, '../fixtures', fixture)], { encoding: 'utf8' });
  return { code: r.status, res: JSON.parse(r.stdout) };
}

test('detects a variable retained by a dead sibling closure', () => {
  const { res } = scan('leak.js');
  assert.strictEqual(res.findings.length, 1);
  assert.strictEqual(res.findings[0].variable, 'big');
  assert.deepStrictEqual(res.findings[0].deadUsers.map((u) => u.name), ['unused']);
  assert.ok(res.findings[0].retainedSize > 10 * 1024 * 1024);
  assert.strictEqual(res.findings[0].variableLine, 3);
});

test('--json output stays valid when the target writes to stdout', () => {
  assert.strictEqual(scan('noisy.js').res.findings[0].variable, 'big');
});

test('no false positive when the live closure uses the variable', () => {
  assert.strictEqual(scan('clean.js').res.findings.length, 0);
});

test('groups repeated contexts', () => {
  const f = scan('many.js').res.findings[0];
  assert.strictEqual(f.variable, 'payload');
  assert.strictEqual(f.instances, 300);
});

test('chained leak (setInterval) without double counting', () => {
  const { res } = scan('interval.js', ['--delay', '400']);
  const f = res.findings[0];
  assert.strictEqual(f.variable, 'originalThing');
  assert.ok(f.retainedSize < res.totalHeap);
});

test('draws no conclusion when eval is present', () => {
  assert.strictEqual(scan('eval.js').res.findings.length, 0);
});

test('ESM, and a same-named property does not hide the variable', () => {
  assert.strictEqual(scan('esm.mjs').res.findings[0].variable, 'cache');
});

test('--fail-on returns exit code 1 for CI', () => {
  assert.strictEqual(scan('leak.js', ['--fail-on', '1mb']).code, 1);
  assert.strictEqual(scan('clean.js', ['--fail-on', '1mb']).code, 0);
});
