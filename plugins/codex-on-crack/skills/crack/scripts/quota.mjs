#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import { requireValid, claude, codex, delta } from './lib/windows.mjs';
export { validate, claude, codex, delta } from './lib/windows.mjs';

async function readCodex(executable) {
  const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: Object.fromEntries(['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR']
      .filter(k => process.env[k]).map(k => [k, process.env[k]])),
  });
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
  const send = (id, method, params) =>
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  try {
    send(1, 'initialize', { clientInfo: { name: 'crack_quota', version: '1.0.0' } });
    for await (const line of createInterface({ input: child.stdout })) {
      const msg = JSON.parse(line);
      requireValid(!msg.error, 'Account request failed');
      if (msg.id === 1) {
        send(undefined, 'initialized');
        send(2, 'account/read', {});
      } else if (msg.id === 2) {
        requireValid(msg.result?.account?.type === 'chatgpt', 'ChatGPT login required');
        send(3, 'account/rateLimits/read', {});
      } else if (msg.id === 3) {
        return codex(msg.result, Math.floor(Date.now() / 1000));
      }
    }
    throw Error('Codex client unavailable');
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
    child.kill('SIGKILL');
  }
}
async function main([mode, ...args]) {
  if (mode === 'codex' && args.length <= 1) return readCodex(args[0] || 'codex');
  if (mode === 'claude' && args.length === 1) {
    let last;
    for await (const line of createInterface({ input: fs.createReadStream(args[0]) })) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.type === 'rate_limit_event') last = e;
    }
    return claude(last, Math.floor(fs.statSync(args[0]).mtimeMs / 1000));
  }
  if (mode === 'delta' && args.length === 2) {
    const [a, b] = args.map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
    requireValid(Array.isArray(a) && a.length && Array.isArray(b) && a.length === b.length,
      'Missing or changed windows');
    const key = v => v.provider + '/' + v.minutes;
    requireValid(new Set(a.map(key)).size === a.length, 'Duplicate windows');
    return a.map(x => delta(x, b.find(y => key(y) === key(x))));
  }
  throw Error('Use quota.mjs codex [CLI] | claude STREAM.jsonl | delta BEFORE.json AFTER.json');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(r => console.log(JSON.stringify(r))).catch(e => {
    console.error(e instanceof SyntaxError || e.code ? 'Cannot read quota input' : e.message);
    process.exitCode = 2;
  });
}
