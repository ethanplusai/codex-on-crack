#!/usr/bin/env node
import fs from 'node:fs';
import { screen, snapshot } from './lib/selective.mjs';
try {
  const [stage, base, candidate, policy, sep, ...command] =
    process.argv.slice(2);
  if (stage === 'verify') {
    if (process.argv.length !== 5 || !/^[a-f0-9]{64}$/.test(candidate))
      throw Error('Use review.mjs verify CANDIDATE SHA256');
    if (snapshot(fs.realpathSync(base)).digest !== candidate)
      throw Error('Evidence is stale');
    console.log(
      JSON.stringify({
        action: 'unchanged',
        dispatch: false,
        requiresLeadAcceptance: true,
      }),
    );
  } else {
    if (
      !['worker', 'reviewed'].includes(stage) ||
      sep !== '--' ||
      !command.length
    )
      throw Error(
        'Use review.mjs worker|reviewed BASE CANDIDATE POLICY.json -- /absolute/trusted-check [args]',
      );
    const p = fs.lstatSync(policy);
    if (!p.isFile() || p.size > 65536) throw Error('Invalid policy file');
    let plan;
    try {
      plan = JSON.parse(fs.readFileSync(policy, 'utf8'));
    } catch {
      throw Error('Malformed policy');
    }
    const out = screen(base, candidate, plan, command, stage);
    console.log(JSON.stringify(out));
    if (out.action !== 'lead-check')
      process.exitCode = out.action === 'block' ? 2 : 1;
  }
} catch (error) {
  console.log(
    JSON.stringify({
      action: 'block',
      dispatch: false,
      requiresLeadAcceptance: true,
      reason: error.code ? 'Cannot read input' : error.message,
    }),
  );
  process.exitCode = 2;
}
