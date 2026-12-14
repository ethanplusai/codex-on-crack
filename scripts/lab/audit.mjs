import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { selectCandidate } from '../../plugins/codex-on-crack/skills/crack/scripts/lib/arena.mjs';
const [fixtures, repairs, expressions, out] = process.argv.slice(2);
const read = (file) =>
  fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
const expected = JSON.parse(fs.readFileSync(fixtures));
const cases = JSON.parse(
  fs.readFileSync(new URL('./expressions.json', import.meta.url)),
);
const a = read(repairs),
  b = read(expressions);
function validate(rows, tasks) {
  assert.equal(rows.length, tasks.length);
  assert.equal(new Set(rows.map((t) => t.id)).size, rows.length);
  assert.deepEqual(
    rows.map((t) => t.id),
    tasks.map((t) => t.id),
  );
  for (const t of rows) {
    assert.equal(t.attempts.length, 3);
    assert.equal(t.selected, selectCandidate(t.attempts, t.publicN));
    assert.ok(
      t.attempts.every(
        (a) => Number.isInteger(a.ms) && a.ms > 0 && a.output > 0,
      ),
    );
  }
}
validate(a, expected);
validate(b, cases);
for (const [i, t] of a.entries()) {
  const { snippet, ...checks } = expected[i];
  for (const k of ['id', 'project', 'source', 'choices'])
    assert.deepEqual(t[k], checks[k]);
  // Rescore the original responses after dropping duplicate input values.
  for (const [j, score] of t.hidden.entries())
    assert.equal(score === t.hiddenN, checks.hidden[j] === checks.hiddenN);
  Object.assign(t, checks);
  for (const c of t.attempts) c.passed = t.visible[c.choice];
  assert.equal(t.selected, selectCandidate(t.attempts, t.publicN));
  assert.equal(
    t.exhaustive,
    selectCandidate(
      t.visible.map((passed) => ({ passed })),
      t.publicN,
    ),
  );
  for (const c of t.attempts) assert.equal(c.passed, t.visible[c.choice]);
}
function score(expr, tests) {
  const r = spawnSync(
    'python3',
    ['-I', '-B', fileURLToPath(new URL('./score.py', import.meta.url))],
    {
      input: JSON.stringify([expr, tests]),
      encoding: 'utf8',
      timeout: 15000,
      env: { PATH: process.env.PATH },
    },
  );
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^\d+\n$/);
  return Number(r.stdout);
}
const clean = b.map((raw, i) => {
  const t = structuredClone(raw);
  for (const c of t.attempts) {
    const normalized = c.expr.replace(/^`([^`]+)`$/, '$1');
    assert.equal(score(c.expr, cases[i].public), c.passed);
    assert.equal(score(c.expr, cases[i].hidden), t.hidden[c.choice]);
    c.expr = normalized;
    c.passed = score(normalized, cases[i].public);
  }
  t.selected = selectCandidate(t.attempts, t.publicN);
  t.hidden = t.attempts.map((c) => score(c.expr, cases[i].hidden));
  t.vote = Math.max(
    0,
    t.attempts.findIndex(
      (x) => t.attempts.filter((y) => y.expr === x.expr).length >= 2,
    ),
  );
  return t;
});
fs.writeFileSync(
  out,
  JSON.stringify({ repair: a, generate: clean, raw: b }) + '\n',
);
