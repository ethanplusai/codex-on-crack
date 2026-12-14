#!/usr/bin/env node
// Rank blind result records or test local patches on identical tracked sources.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rank, nextStep } from './lib/arena.mjs';
const hash = (s) => createHash('sha256').update(s).digest('hex');
function run(cmd, args, cwd, input) {
  const r = spawnSync(cmd, args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 2 ** 20,
    env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, CI: '1', LANG: 'C' },
  });
  if (r.status !== 0)
    throw Error(
      'Command failed: ' + cmd + ' ' + (r.signal || r.error?.code || r.status),
    );
  return r.stdout.trim();
}
function compare(patches, check) {
  if (patches.length < 2 || patches.length > 32 || !check.length)
    throw Error('Supply 2–32 patch files and one explicit test command');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crack-arena-'));
  try {
    const base = run(
      'git',
      ['rev-parse', '--verify', 'HEAD^{commit}'],
      process.cwd(),
    );
    const suite = hash(JSON.stringify([base, check]));
    const rows = patches.map((file, i) => {
      const patch = fs.readFileSync(file);
      if (!patch.length || patch.length > 2 ** 20)
        throw Error('Invalid patch size');
      const cwd = path.join(tmp, String(i));
      fs.mkdirSync(cwd);
      const archive = path.join(tmp, 'source.tar');
      run(
        'git',
        ['archive', '--format=tar', '-o', archive, base],
        process.cwd(),
      );
      run('tar', ['-xf', archive], cwd);
      run('git', ['apply', '--whitespace=nowarn', '-'], cwd, patch);
      const result = JSON.parse(run(check[0], check.slice(1), cwd));
      return {
        id: 'candidate-' + (i + 1),
        digest: hash(patch),
        suite,
        passed: result.passed,
        total: result.total,
      };
    });
    return { base, rows, ...rank(rows) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
try {
  const [cmd, ...args] = process.argv.slice(2);
  const split = args.indexOf('--');
  if (cmd === 'next' && args.length === 2)
    console.log(
      JSON.stringify(
        nextStep(JSON.parse(fs.readFileSync(args[0], 'utf8')), Number(args[1])),
      ),
    );
  else if (cmd === 'rank' && args.length === 1)
    console.log(
      JSON.stringify(rank(JSON.parse(fs.readFileSync(args[0], 'utf8')))),
    );
  else if (cmd === 'compare-trusted' && split >= 2)
    console.log(
      JSON.stringify(compare(args.slice(0, split), args.slice(split + 1))),
    );
  else
    throw Error(
      'Use arena.mjs next scores.json 3 or rank scores.json or compare-trusted a.patch b.patch -- /absolute/path/to/check',
    );
} catch (e) {
  console.error(e.message);
  process.exitCode = 2;
}
