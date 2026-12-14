#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { runWorker, waitWorker } from './lib/codex-worker.mjs';
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    request: { type: 'string' }, run: { type: 'string' }, timeout: { type: 'string' },
  } });
  if (positionals.length !== 1 || !values.run) throw new Error('Usage: worker.mjs run --request FILE --run NEW_DIR | wait --run DIR [--timeout 60]');
  const result = positionals[0] === 'run' && values.request
    ? await runWorker(JSON.parse(fs.readFileSync(values.request, 'utf8')), { runDir: values.run })
    : positionals[0] === 'wait' ? await waitWorker(values.run, { timeoutSeconds: Number(values.timeout ?? 60) })
    : (() => { throw new Error('Invalid worker command.'); })();
  console.log(JSON.stringify(result));
  if (['failed', 'cancelled', 'timed_out'].includes(result.status)) process.exitCode = 2;
} catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 2; }
