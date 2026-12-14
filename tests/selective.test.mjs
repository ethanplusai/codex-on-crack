import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  decide,
  policy,
  screen,
} from '../plugins/codex-on-crack/skills/crack/scripts/lib/selective.mjs';
import { ROOT } from './helpers.mjs';
const plan = {
  version: 1,
  scope: ['a.js'],
  risk: 'routine',
  acceptance: 1,
  regression: 1,
};
const scores = (a, b, total = 1) => ({
  acceptance: { passed: a, total },
  regression: { passed: b, total },
});
const pass = [
  process.execPath,
  '-e',
  'console.log(' + JSON.stringify(JSON.stringify(scores(1, 1))) + ')',
];
function dirs(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'selective-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, 'original'),
    b = path.join(root, 'revision'),
    p = path.join(root, 'policy.json');
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  fs.writeFileSync(p, JSON.stringify(plan));
  fs.writeFileSync(path.join(a, 'a.js'), 'initial');
  fs.writeFileSync(path.join(b, 'a.js'), 'fixed');
  const cli = (...args) => {
    const r = spawnSync(
      process.execPath,
      [
        path.join(
          ROOT,
          'plugins/codex-on-crack/skills/crack/scripts/review.mjs',
        ),
        ...args,
      ],
      { encoding: 'utf8' },
    );
    return { code: r.status, ...JSON.parse(r.stdout) };
  };
  return { a, b, p, cli };
}
test('review decisions across both stages for 20,402 complete score pairs', () => {
  for (const stage of ['worker', 'reviewed'])
    for (let a = 0; a <= 100; a++)
      for (let b = 0; b <= 100; b++) {
        const r = decide(
          { ...plan, acceptance: 100, regression: 100 },
          plan.scope,
          scores(a, b, 100),
          stage,
        );
        assert.equal(
          r.action,
          a === 100 && b === 100
            ? 'lead-check'
            : stage === 'worker'
              ? 'request-review'
              : 'resolve',
        );
        assert.ok(!r.dispatch && r.requiresLeadAcceptance);
      }
});
test('no shortcut for unknown policy, bad counts, unsupported paths or required review', () => {
  for (const change of [
    { version: 2 },
    { scope: [] },
    { scope: ['../x'] },
    { scope: ['a', 'a'] },
    { scope: ['c:/a'] },
    { scope: ['.git/a'] },
    { scope: ['a\\b'] },
    { risk: 'low' },
    { regression: 0 },
    { acceptance: NaN },
    { override: true },
  ])
    assert.throws(() => policy({ ...plan, ...change }));
  for (const evidence of [
    {},
    scores(0, 2),
    scores(-1, 0),
    scores(1, 1, 2),
    scores(1, 0.5),
    scores(1, '1'),
    { ...scores(1, 1), hidden: true },
  ])
    assert.throws(() => decide(plan, plan.scope, evidence));
  for (const f of [
    'auth/logic.js',
    '.env',
    '.github/workflows/test.yml',
    'db/migrations/1.sql',
    'billing.py',
    'src/permissions.ts',
  ])
    assert.equal(
      decide({ ...plan, scope: [f] }, [f], scores(1, 1)).action,
      'manual-review',
    );
  assert.equal(
    decide({ ...plan, risk: 'sensitive' }, plan.scope, scores(0, 1)).action,
    'manual-review',
  );
});
test('real CLI binds a result to contents and rejects a one-byte follow-up', (t) => {
  const { a, b, p, cli } = dirs(t);
  const result = cli('worker', a, b, p, '--', ...pass);
  assert.equal(result.action, 'lead-check');
  assert.equal(result.code, 0);
  assert.equal(cli('verify', b, result.candidate).action, 'unchanged');
  fs.appendFileSync(path.join(b, 'a.js'), '!');
  assert.equal(cli('verify', b, result.candidate).code, 2);
});
test('separate commands support ordinary suites and one correction only', (t) => {
  const { a, b, p, cli } = dirs(t);
  const run = (stage, status) =>
    cli(
      stage,
      a,
      b,
      p,
      '--',
      process.execPath,
      '-e',
      'console.log("private")',
      '--regression',
      process.execPath,
      '-e',
      'process.exit(' + status + ')',
    );
  const result = run('worker', 1);
  assert.equal(result.code, 1);
  assert.equal(result.action, 'request-review');
  assert.deepEqual(result.failures, ['regression']);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.equal(run('reviewed', 1).action, 'resolve');
  assert.equal(run('reviewed', 0).action, 'lead-check');
  assert.equal(run('worker', 2).code, 2);
  assert.throws(() => screen(a, b, plan, [...pass, '--regression', ...pass]));
});
test('out-of-scope and identical trees stop before any checker invocation', (t) => {
  const { a, b } = dirs(t);
  fs.writeFileSync(path.join(b, 'unrelated'), 'x');
  assert.equal(screen(a, b, plan, []).reason, 'outside-scope');
  fs.unlinkSync(path.join(b, 'unrelated'));
  fs.copyFileSync(path.join(a, 'a.js'), path.join(b, 'a.js'));
  assert.equal(screen(a, b, plan, []).reason, 'empty-patch');
  assert.throws(() => screen(a, a, plan, pass));
});
test('unsafe snapshots, stale results and malformed or noisy evaluators fail closed', (t) => {
  const { a, b } = dirs(t);
  const f = path.join(b, 'a.js');
  for (const cmd of [
    'console.log("not-json")',
    'console.log("x".repeat(70000))',
    'process.exit(2)',
    'console.log("{}")',
    'require("fs").appendFileSync("a.js","!");' + pass[2],
  ])
    assert.throws(() => screen(a, b, plan, [process.execPath, '-e', cmd]));
  assert.throws(() => screen(a, b, plan, [f]));
  fs.unlinkSync(f);
  assert.equal(screen(a, b, plan, pass).action, 'manual-review');
  fs.symlinkSync(path.join(a, 'a.js'), f);
  assert.throws(() => screen(a, b, plan, pass));
  fs.unlinkSync(f);
  fs.linkSync(path.join(a, 'a.js'), f);
  assert.throws(() => screen(a, b, plan, pass));
});
