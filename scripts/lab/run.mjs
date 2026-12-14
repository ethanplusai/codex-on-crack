import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { selectCandidate } from '../../plugins/codex-on-crack/skills/crack/scripts/lib/arena.mjs';
const hash = (s) => createHash('sha256').update(s).digest('hex');
const tasks = JSON.parse(fs.readFileSync(process.argv[2]));
const dest = process.argv[3];
const prompts = [
  'Restore the missing JavaScript operator.',
  'Review the surrounding logic and infer the exact missing JavaScript operator.',
  'Consider edge cases and error handling. Pick the missing JavaScript operator.',
];
const letters = 'ABCDEF';
const model = 'qwen3:8b';
const records = fs.existsSync(dest)
  ? fs
      .readFileSync(dest, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse)
  : [];
for (const t of tasks) {
  const key = hash(JSON.stringify([t, prompts, model]));
  if (records.some((r) => r.key === key)) continue;
  const attempts = [];
  for (const [i, task] of prompts.entries()) {
    const seed = parseInt(hash(t.id + '-' + i).slice(0, 7), 16);
    const order = t.choices
      .map((_, k) => k)
      .sort((a, b) => hash(seed + ':' + a).localeCompare(hash(seed + ':' + b)));
    const content =
      task +
      ' Package: ' +
      t.project +
      '\n' +
      t.snippet +
      '\nChoose the letter for [MASK]. ' +
      order.map((k, j) => letters[j] + ' = ' + t.choices[k]).join(', ');
    const body = {
      model,
      messages: [{ role: 'user', content }],
      think: false,
      stream: false,
      options: { num_predict: 6, seed, temperature: 0.4, num_ctx: 2048 },
      format: { type: 'string', enum: order.map((_, j) => letters[j]) },
    };
    const start = performance.now();
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
      redirect: 'error',
    });
    if (!response.ok) throw Error(response.status);
    const data = await response.json();
    const choice = order[letters.indexOf(JSON.parse(data.message.content))];
    if (choice === undefined) throw Error('Invalid response');
    attempts.push({
      seed,
      request: hash(JSON.stringify(body)),
      choice,
      passed: t.visible[choice],
      ms: Math.round(performance.now() - start),
      input: data.prompt_eval_count,
      cached: data.prompt_eval_cached_count ?? null,
      output: data.eval_count,
    });
  }
  const selected = selectCandidate(attempts, t.publicN);
  const vote = attempts.findIndex(
    (x) => attempts.filter((y) => y.choice === x.choice).length >= 2,
  );
  const { snippet, ...info } = t;
  const row = {
    ...info,
    key,
    model,
    attempts,
    selected,
    vote: Math.max(0, vote),
    exhaustive: selectCandidate(
      t.visible.map((passed) => ({ passed })),
      t.publicN,
    ),
  };
  fs.appendFileSync(dest, JSON.stringify(row) + '\n', { mode: 0o600 });
  console.log(t.id, selected);
}
