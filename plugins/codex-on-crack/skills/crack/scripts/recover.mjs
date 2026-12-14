#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { CrackError } from './lib/io.mjs';
import { recordHook, recover } from './lib/recover.mjs';

const [command, ...args] = process.argv.slice(2);
const hook = command === 'hook';
try {
  const keys = hook ? ['workspace', 'state'] : ['run', 'plan', 'approval', 'failed'];
  const { values } = parseArgs({ args, options: Object.fromEntries(keys.map(k => [k, { type: 'string' }])) });
  if (hook) {
    const chunks = [];
    let size = 0;
    for await (const bytes of process.stdin) {
      size += bytes.length;
      if (size > 1024 * 1024) throw new Error('Hook too large.');
      chunks.push(bytes);
    }
    recordHook(JSON.parse(Buffer.concat(chunks).toString('utf8')), values);
    console.log('{}');
  } else {
    if (!values.run || !values.plan) throw new CrackError('usage',
      'Usage: recover.mjs preview|approve|verify --run DIR --plan FILE [--failed NEW_RUN] [--approval HASH]');
    console.log(JSON.stringify(recover(command, values)));
  }
} catch (e) {
  // Diagnostics must never interfere with the host or expose hook payloads.
  if (hook) {
    console.log('{}');
    console.error('Recovery telemetry skipped.');
  } else {
    const message = e instanceof CrackError && e.code !== 'symlink_refused'
      ? e.message : 'Cannot validate recovery inputs or write receipt.';
    console.error(JSON.stringify({ error: message }));
    process.exitCode = 2;
  }
}
