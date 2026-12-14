#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { screen, snapshot } from './lib/selective.mjs';

function check(ok, reason) {
  if (!ok) throw Error(reason);
}
try {
  const [base, control, policyFile, ...args] = process.argv.slice(2);
  const split = args.indexOf('--');
  check(split > 0 && split <= 100 && split + 1 < args.length,
    'Use calibrate.mjs BASE GOOD POLICY.json FAULT... -- /absolute/evaluator [args]');
  const stat = fs.lstatSync(policyFile);
  check(stat.isFile() && stat.size <= 65536, 'Invalid policy file');
  const plan = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
  const command = args.slice(split + 1);
  const roots = [base, control, ...args.slice(0, split)].map(p => fs.realpathSync(p));
  const names = roots.slice(2).map(p => path.basename(p));
  check(new Set(names).size === names.length, 'Use distinct fault names');
  const outside = (tree, file) => {
    const rel = path.relative(tree, file);
    return rel === '..' || rel.startsWith('..' + path.sep);
  };
  const executables = [command[0]];
  if (command.includes('--regression')) executables.push(command[command.indexOf('--regression') + 1]);
  const external = [policyFile, ...executables].map(p => fs.realpathSync(p));
  for (const [i, tree] of roots.entries()) {
    check(roots.every((p, j) => i === j || outside(tree, p)) &&
      external.every(p => outside(tree, p)), 'Separate all sources, policy and evaluator');
  }
  const hashes = roots.map(p => snapshot(p).digest);
  check(new Set(hashes).size === roots.length, 'Duplicate source snapshot');
  const measure = i => {
    const result = screen(roots[0], roots[i], plan, command);
    check(result.base === hashes[0] && result.candidate === hashes[i], 'Fixture changed');
    return result;
  };
  const good = measure(1);
  check(good.action === 'lead-check', 'Known-good control did not pass routine screening');
  const faults = names.map((name, j) => {
    const r = measure(j + 2);
    check(['request-review', 'lead-check'].includes(r.action), 'Unscorable fault ' + name);
    return { name, detected: r.action === 'request-review', digest: r.candidate, failures: r.failures };
  });
  check(roots.every((p, i) => snapshot(p).digest === hashes[i]), 'Fixture changed');
  const missed = faults.filter(f => !f.detected).map(f => f.name);
  console.log(JSON.stringify({ action: missed.length ? 'strengthen-checks' : 'sample-covered',
    dispatch: false, requiresLeadAcceptance: true, base: good.base, control: good.candidate,
    policy: good.policy, detected: faults.length - missed.length, total: faults.length, missed, faults }));
  if (missed.length) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ action: 'block', dispatch: false, requiresLeadAcceptance: true,
    reason: error.code ? 'Cannot read input' : error.message }));
  process.exitCode = 2;
}
