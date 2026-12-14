#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { adapter } from './lib/adapter.mjs';

async function readRequest() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 256000) throw new Error('Request exceeds 256000 bytes.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Expected a JSON request on stdin.'); }
}

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    approve: { type: 'string' }, 'allow-cloud': { type: 'boolean' },
  } });
  if (positionals.length !== 1 || !['preview', 'run'].includes(positionals[0]) || process.stdin.isTTY)
    throw new Error('Usage: adapter.mjs preview | run --approve SHA256 [--allow-cloud] < request.json');
  const request = await readRequest();
  const controller = new AbortController();
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => controller.abort());
  const result = await adapter(request, { mode: positionals[0], approve: values.approve,
    allowCloud: values['allow-cloud'], signal: controller.signal });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ status: 'blocked', error: error.message }));
  process.exitCode = 2;
}
