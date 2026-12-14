// Prompt-only reviewers. Use worker.mjs or lead.mjs for local workspace edits.
// A preview checks CLI syntax, never credentials, entitlement, or model availability.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const clients = { claude: 'claude', copilot: 'copilot', 'codex-cloud': 'codex' };
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
function check(ok, message) { if (!ok) throw new Error(message); }

function validate(request) {
  check(request && request.version === 1 && typeof request.provider === 'string' &&
    Object.hasOwn(clients, request.provider), 'Expected v1 claude, copilot or codex-cloud request.');
  const { provider, model, prompt, timeoutSeconds, environment } = request;
  const keys = ['version', 'provider', 'model', 'prompt', 'timeoutSeconds'];
  if (provider === 'codex-cloud') {
    keys.push('environment');
    check(validId(environment), 'Select a saved Cloud environment explicitly.');
  }
  check(Object.keys(request).every(key => keys.includes(key)), 'Unexpected adapter field.');
  check(validId(model) && !/^(auto|default)$/i.test(model), 'Select a specific model.');
  if (provider === 'claude') check(/^claude-[a-z0-9.-]+$/.test(model), 'Provide a full Claude model ID.');
  check(Number.isSafeInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= 3600, 'Deadline must be 1–3600 seconds.');
  check(typeof prompt === 'string' && prompt.trim() && !prompt.includes('\0') && Buffer.byteLength(prompt) <= 128000,
    'Provide a nonempty prompt of at most 128000 bytes.');
  check(provider !== 'copilot' || !prompt.includes('@'), 'Copilot can expand @file references. Remove @ characters.');
}

function binary(name, env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return fs.realpathSync(candidate);
    } catch { /* continue to the next PATH directory */ }
  }
  throw new Error(name + ' CLI not installed on an absolute PATH.');
}

function command(request, help) {
  const { provider, model, environment } = request;
  const has = option => new RegExp('(?:^|[\\s,])' + option + '(?=[\\s=\\[]|$)', 'm').test(help);
  let args;
  if (provider === 'claude') {
    args = ['--print', '--safe-mode', '--no-session-persistence', '--setting-sources', '',
      '--strict-mcp-config', '--disable-slash-commands', '--tools', '', '--permission-mode', 'dontAsk',
      '--model', model, '--output-format', 'json'];
  } else if (provider === 'copilot') {
    // Piped input keeps prompts out of process listings. Only view is advertised, and reads are denied.
    args = ['--model=' + model, '--no-auto-update', '--no-custom-instructions', '--no-ask-user',
      '--disable-builtin-mcps', '--available-tools=view', '--deny-tool=read,write,shell,url,memory',
      '--sync-session=off', '--silent', '--stream=off'];
  } else {
    args = ['exec', '--cloud', has('--env') ? '--env' : '--cloud-env', environment, '--model', model, '--json', '-'];
  }
  const missing = args.filter(arg => arg.startsWith('--')).map(arg => arg.split('=')[0]).filter(flag => !has(flag));
  check(!missing.length, 'Unsupported CLI. Missing ' + missing.join(', '));
  return args;
}

async function invoke(bin, args, input, timeoutMs, env, signal) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'crack-adapter-'));
  try {
    return await new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('Cancelled.'));
      const child = spawn(bin, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const chunks = [];
      let total = 0, failure;
      function stop(reason) {
        if (failure) return;
        failure = reason;
        if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      }
      const abort = () => stop('Cancelled.');
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => stop('Deadline exceeded.'), timeoutMs);
      child.once('error', () => { failure = 'Client could not run.'; });
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (failure || code !== 0) reject(new Error(failure ?? 'Client failed. Check local login and model access.'));
        else resolve(Buffer.concat(chunks).toString('utf8').trim());
      });
      for (const stream of [child.stdout, child.stderr]) {
        stream.on('data', chunk => {
          total += chunk.length;
          if (total > 4 * 1024 * 1024) stop('Client output exceeded 4 MiB.');
          else if (!failure && stream === child.stdout) chunks.push(chunk);
        });
      }
      child.stdin.on('error', () => stop('Client refused input.'));
      child.stdin.end(input);
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function decode(provider, output) {
  let answer, threadId;
  try {
    if (provider === 'copilot') answer = output;
    else if (provider === 'claude') {
      const event = JSON.parse(output);
      if (event.type === 'result' && event.subtype === 'success' && event.is_error === false) answer = event.result;
    } else {
      const events = output.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      for (const event of events) {
        if (['turn.failed', 'error'].includes(event.type)) throw new Error();
        if (event.type === 'thread.started') {
          if (threadId || !validId(event.thread_id)) throw new Error();
          threadId = event.thread_id;
        }
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') answer = event.item.text;
      }
      if (!threadId || events.at(-1)?.type !== 'turn.completed') throw new Error();
    }
    if (typeof answer !== 'string' || !answer.trim()) throw new Error();
    return { answer, ...(threadId ? { threadId } : {}) };
  } catch { throw new Error('No complete client response.'); }
}

// Re-probe on run so a changed request, binary location, file identity or flag set invalidates approval.
export async function adapter(request, { mode = 'preview', approve, allowCloud = false, env = process.env, signal } = {}) {
  validate(request);
  check(['preview', 'run'].includes(mode), 'Expected preview or run.');
  check(process.platform !== 'win32', 'POSIX worker process groups required.');
  const { provider, model, timeoutSeconds, prompt, environment } = request;
  const cloud = provider === 'codex-cloud';
  if (mode === 'run') {
    check(typeof approve === 'string' && /^[a-f0-9]{64}$/.test(approve), 'Approve an exact preview first.');
    check(!cloud || allowCloud === true, 'Cloud execution requires separate authorization.');
  }
  const bin = binary(clients[provider], env);
  const clean = Object.fromEntries(['HOME', 'PATH', 'LANG', 'LC_ALL', 'USER', 'TMPDIR', 'XDG_CONFIG_HOME',
    ...(cloud ? ['CODEX_HOME'] : provider === 'copilot' ? ['COPILOT_HOME'] : ['CLAUDE_CONFIG_DIR'])]
    .filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
  clean.PATH = clean.PATH.split(path.delimiter).filter(dir => path.isAbsolute(dir)).join(path.delimiter);
  if (provider === 'claude') clean.DISABLE_AUTOUPDATER = '1';
  const help = await invoke(bin, cloud ? ['exec', '--help'] : ['--help'], '', 5000, clean, signal);
  const args = command(request, help);
  const { dev, ino, mtimeMs, size } = fs.statSync(bin);
  const detail = { provider, model, timeoutSeconds, ...(cloud ? { environment } : {}),
    promptSha256: digest(prompt), promptBytes: Buffer.byteLength(prompt), binary: bin, args };
  const approval = digest(JSON.stringify([detail, clean, dev, ino, mtimeMs, size]));
  if (mode === 'preview') return { status: 'preview', ...detail, approval, remoteWorkspace: cloud, accessVerified: false };
  check(approval === approve, 'Preview changed. Review the request and client again.');
  const start = Date.now();
  try {
    const output = await invoke(bin, args, prompt, timeoutSeconds * 1000, clean, signal);
    return { status: 'completed', provider, requestedModel: model, runtimeModelVerified: false,
      ...decode(provider, output), elapsedMs: Date.now() - start };
  } catch (err) {
    if (cloud) throw new Error('Cloud outcome unknown. Reconcile in Codex before retrying.');
    throw err;
  }
}
