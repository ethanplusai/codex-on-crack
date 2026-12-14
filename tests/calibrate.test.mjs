import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'calibrate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of ['base', 'good', 'bad', 'miss', 'copy', 'outside']) {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'source'), name === 'copy' ? 'bad' : name);
  }
  fs.writeFileSync(path.join(dir, 'outside', 'extra'), 'unexpected');
  fs.writeFileSync(path.join(dir, 'plan'), JSON.stringify({
    version: 1, scope: ['source'], risk: 'routine', acceptance: 1, regression: 1,
  }));
  const judge = `const failed=require('fs').readFileSync('source','utf8')==='bad';
    console.log(JSON.stringify({acceptance:{passed:+!failed,total:1},regression:{passed:1,total:1}}))`;
  return (faults, good = 'good', script = judge) => {
    const r = spawnSync(process.execPath, [
      path.join(ROOT, 'plugins/codex-on-crack/skills/crack/scripts/calibrate.mjs'),
      'base', good, 'plan', ...faults, '--', process.execPath, '-e', script,
    ], { cwd: dir, encoding: 'utf8' });
    return { status: r.status, ...JSON.parse(r.stdout) };
  };
}
test('calibration distinguishes captured faults from misses without accepting work', t => {
  const run = fixture(t);
  const sample = run(['bad']);
  assert.equal(sample.status, 0);
  assert.equal(sample.action, 'sample-covered');
  assert.equal(sample.requiresLeadAcceptance, true);
  assert.equal(sample.dispatch, false);
  const report = run(['bad', 'miss']);
  assert.equal(report.status, 1);
  assert.equal(report.detected, 1);
  assert.deepEqual(report.missed, ['miss']);
  assert.deepEqual(report.faults[0].failures, ['acceptance']);
});
test('invalid controls, duplicates, crashed checks and unscoped changes block calibration', t => {
  const run = fixture(t);
  for (const r of [run([]), run(['bad','copy']), run(['bad','bad']), run(['outside']),
    run(['miss'], 'bad'), run(['bad'], 'good', 'process.exit(2)'),
    run(['bad'], 'good', "require('fs').writeFileSync('source','changed')")]) {
    assert.equal(r.status, 2);
    assert.equal(r.action, 'block');
  }
});
