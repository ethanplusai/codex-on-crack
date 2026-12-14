import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { selectCandidate } from '../../plugins/codex-on-crack/skills/crack/scripts/lib/arena.mjs';
const digest = (s) => createHash('sha256').update(s).digest('hex');
const cases = JSON.parse(
  fs.readFileSync(new URL('./expressions.json', import.meta.url)),
);
const model = 'qwen3:8b',
  dest = process.argv[2];
const prompts = [
  'Solve directly.',
  'Think about edge cases and boundaries before choosing a solution.',
  'Find a simple alternative solution using Python builtins.',
];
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
  if (r.status || r.signal || !/^\d+\n$/.test(r.stdout))
    throw Error('Scorer failure ' + r.signal + ' ' + r.status + ' ' + r.stderr);
  return Number(r.stdout);
}
const done = fs.existsSync(dest)
  ? fs.readFileSync(dest, 'utf8').split('\n').filter(Boolean).map(JSON.parse)
  : [];
for (const t of cases) {
  const key = digest(JSON.stringify([t, prompts, model]));
  if (done.some((r) => r.key === key)) continue;
  const attempts = [];
  for (const [i, intro] of prompts.entries()) {
    const seed = parseInt(digest(t.id + i).slice(0, 7), 16);
    const content =
      intro +
      ' ' +
      t.prompt +
      ' Examples [input,output]: ' +
      JSON.stringify(t.public) +
      '\nAnswer with a single Python expression only. No imports, loops, comprehensions, lambdas, markdown or explanations. Use basic string methods and builtins.';
    const body = {
      model,
      messages: [{ role: 'user', content }],
      think: false,
      stream: false,
      options: {
        num_predict: 96,
        seed,
        temperature: 0.4,
        num_ctx: 2048,
        stop: ['\n'],
      },
    };
    const start = performance.now();
    const res = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
      redirect: 'error',
    });
    if (!res.ok) throw Error(res.status);
    const data = await res.json(),
      expr = data.message.content.trim();
    const ms = Math.round(performance.now() - start);
    attempts.push({
      seed,
      request: digest(JSON.stringify(body)),
      choice: i,
      expr,
      passed: score(expr, t.public),
      ms,
      input: data.prompt_eval_count,
      cached: data.prompt_eval_cached_count ?? null,
      output: data.eval_count,
    });
  }
  const selected = selectCandidate(attempts, t.public.length);
  const vote = attempts.findIndex(
    (x) => attempts.filter((y) => y.expr === x.expr).length >= 2,
  );
  const hidden = attempts.map((a) => score(a.expr, t.hidden));
  const row = {
    id: t.id,
    project: t.project,
    key,
    model,
    attempts,
    hidden,
    publicN: t.public.length,
    hiddenN: t.hidden.length,
    selected,
    vote: Math.max(0, vote),
  };
  fs.appendFileSync(dest, JSON.stringify(row) + '\n', { mode: 0o600 });
  console.log(t.id, selected);
}
