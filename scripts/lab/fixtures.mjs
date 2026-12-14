import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { corpus } from './corpus.mjs';
const hash = (s) => createHash('sha256').update(s).digest('hex');
const req = createRequire(resolve('panel/package.json'));
const groups = [
  ['===', '!==', '<', '>', '<=', '>='],
  ['&&', '||'],
  ['+', '-', '*', '/'],
];
function build(name) {
  const [method, inputs] = corpus[name];
  const file = req.resolve(name === 'qs' ? 'qs/lib/parse' : name);
  const code = fs.readFileSync(file, 'utf8');
  const run = (source) => {
    const mod = { exports: {} };
    Function(
      'module',
      'exports',
      'require',
      source,
    )(mod, mod.exports, createRequire(file));
    return inputs.map((input) => {
      const args = structuredClone(input);
      try {
        const api = mod.exports;
        const result = ['accepts', 'negotiator'].includes(name)
          ? new api(args[0])[method](args[1])
          : method && name !== 'qs'
            ? api[method](...args)
            : api(...args);
        return 'ok ' + JSON.stringify(result);
      } catch (e) {
        return 'error ' + e.name;
      }
    });
  };
  const original = run(code);
  if (new Set(original).size < 2) return [];
  const tasks = [];
  const lines = code.split('\n');
  for (const [i, line] of lines.entries()) {
    if (
      !/^\s*(?:if\s*\(|return |(?:var|const|let) \w+ = )/.test(line) ||
      /while\b|for\s*\(/.test(line)
    )
      continue;
    for (const m of line.matchAll(
      / (===|!==|<|>|<=|>=|&&|\|\||\+|-|\*|\/) /g,
    )) {
      const op = m[1],
        pos = m.index + 1;
      const choices = groups.find((a) => a.includes(op));
      const outputs = [];
      for (const c of choices) {
        if (c === op) {
          outputs.push(original);
          continue;
        }
        const alt = lines.slice();
        alt[i] = line.slice(0, pos) + c + line.slice(pos + op.length);
        try {
          outputs.push(run(alt.join('\n')));
        } catch {
          outputs.push(inputs.map(() => null));
        }
      }
      const indices = inputs
        .map((x, k) => k)
        .sort((a, b) => hash(name + a).localeCompare(hash(name + b)));
      const start = Math.ceil(indices.length * 0.4);
      const seen = new Set();
      const unique = (k) => {
        const key = JSON.stringify(inputs[k]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      };
      const visibleIds = indices.slice(0, start).filter(unique);
      const hiddenIds = indices.slice(start).filter(unique);
      const split = visibleIds.length;
      indices.splice(0, indices.length, ...visibleIds, ...hiddenIds);
      const checks = outputs.map((out) =>
        indices.map((k) => original[k] === out[k]),
      );
      const count = (a, b) =>
        checks.map((cs) => cs.slice(a, b).filter(Boolean).length);
      const visible = count(0, split),
        hidden = count(split);
      if (Math.min(...hidden) === indices.length - split) continue;
      const snippet = lines
        .slice(Math.max(0, i - 6), i)
        .concat(
          line.slice(0, pos) + '[MASK]' + line.slice(pos + op.length),
          lines.slice(i + 1, i + 5),
        )
        .join('\n')
        .slice(0, 1100);
      if (!snippet.includes('[MASK]')) continue;
      tasks.push({
        id: name.replace('/', '') + ':' + (i + 1) + ':' + pos,
        project: name.replace('/', ''),
        source: hash(code),
        snippet,
        choices,
        visible,
        hidden,
        publicN: split,
        hiddenN: indices.length - split,
      });
    }
  }
  return tasks
    .sort((a, b) => hash(a.id).localeCompare(hash(b.id)))
    .slice(0, 10);
}
if (process.argv[2]) console.log(JSON.stringify(build(process.argv[2])));
else {
  const all = [];
  for (const name of Object.keys(corpus).filter(
    (n) => !['cookie', 'punycode/'].includes(n),
  )) {
    const r = spawnSync(
      process.execPath,
      ['--max-old-space-size=128', fileURLToPath(import.meta.url), name],
      { timeout: 4500, encoding: 'utf8' },
    );
    if (r.status !== 0) {
      console.error(name, r.signal, r.stderr?.slice(0, 150));
      continue;
    }
    const rows = JSON.parse(r.stdout);
    console.error(name, rows.length);
    all.push(...rows);
  }
  console.log(
    JSON.stringify(
      all.sort((a, b) =>
        hash(a.id + 'order').localeCompare(hash(b.id + 'order')),
      ),
    ),
  );
}
