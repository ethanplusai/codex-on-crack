import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  selectCandidate,
  rank,
  nextStep,
} from '../plugins/codex-on-crack/skills/crack/scripts/lib/arena.mjs';
import { ROOT } from './helpers.mjs';
test('Arena checks all 1030301 triples, stable ties, no hidden score access', () => {
  for (let a = 0; a <= 100; a++)
    for (let b = 0; b <= 100; b++)
      for (let c = 0; c <= 100; c++) {
        const scores = [a, b, c];
        assert.equal(
          selectCandidate(
            scores.map((passed) => ({ passed })),
            100,
          ),
          scores.indexOf(Math.max(...scores)),
        );
      }
  const row = {
    id: 'a',
    passed: 2,
    total: 3,
    suite: 'x',
    get hidden() {
      throw Error('leak');
    },
  };
  assert.equal(
    rank([row, { id: 'b', passed: 3, total: 3, suite: 'x' }]).selected,
    'b',
  );
  for (const change of [
    { id: 'a' },
    { total: 2 },
    { suite: 'y' },
    { passed: 4 },
    { passed: -1 },
    { passed: 1.5 },
  ])
    assert.throws(() =>
      rank([row, { id: 'b', passed: 3, total: 3, suite: 'x', ...change }]),
    );
});
test('Arena applies competing patches to separate snapshots and leaves work alone', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'contest-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (prog, ...args) =>
    execFileSync(prog, args, { cwd, encoding: 'utf8' });
  const write = (f, s) => fs.writeFileSync(path.join(cwd, f), s);
  run('git', 'init', '-q');
  write('answer', '0\n');
  run('git', 'add', 'answer');
  run(
    'git',
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'seed',
  );
  for (const i of [1, 2]) {
    write('answer', i + '\n');
    write(i + '.patch', run('git', 'diff'));
  }
  write('answer', 'pending');
  const result = JSON.parse(
    run(
      process.execPath,
      path.join(ROOT, 'plugins/codex-on-crack/skills/crack/scripts/arena.mjs'),
      'compare-trusted',
      '1.patch',
      '2.patch',
      '--',
      process.execPath,
      '-e',
      `const fs=require('fs');fs.writeFileSync('sentinel','',{flag:'wx'});console.log(JSON.stringify({passed:+fs.readFileSync('answer','utf8'),total:2}))`,
    ),
  );
  assert.equal(result.selected, 'candidate-2');
  assert.equal(fs.readFileSync(path.join(cwd, 'answer'), 'utf8'), 'pending');
  assert.equal(fs.existsSync(path.join(cwd, 'sentinel')), false);
});

test('adaptive decisions preserve the full result for every score triple out of ten', () => {
  for (let a = 0; a <= 10; a++)
    for (let b = 0; b <= 10; b++)
      for (let c = 0; c <= 10; c++) {
        const rows = [a, b, c].map((passed, i) => ({
          passed,
          total: 10,
          id: String(i),
          suite: 'same',
        }));
        let n = 0;
        while (nextStep(rows.slice(0, n), 3).action === 'request') n++;
        assert.equal(
          nextStep(rows.slice(0, n), 3).selected,
          rank(rows).selected,
        );
        assert.equal(n, rows.findIndex((x) => x.passed === 10) + 1 || 3);
      }
  for (const b of [0, -1, NaN, 1.2, 33]) assert.throws(() => nextStep([], b));
});
