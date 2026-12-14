// A separate CLI worker: provider overrides never touch the desktop lead.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseToml } from './toml.mjs';

const MAX_OUTPUT = 16 * 1024 * 1024;
const terminal = new Set(['completed', 'failed', 'timed_out', 'cancelled']);
function requireThat(condition, message) { if (!condition) throw new Error(message); }
function save(dir, value) {
  const tmp = path.join(dir, '.status-' + randomUUID());
  fs.writeFileSync(tmp, JSON.stringify(value) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, path.join(dir, 'status.json'));
}
export function prepareWorker(request, { env = process.env } = {}) {
  requireThat(request && request.version === 1, 'Expected a version 1 worker request.');
  requireThat(typeof request.prompt === 'string' && request.prompt.trim() && Buffer.byteLength(request.prompt) <= 128000, 'Provide a bounded task prompt.');
  requireThat(/^[a-zA-Z0-9_-]+$/.test(request.provider ?? '') && !['openai', 'oss'].includes(request.provider), 'Select an explicitly configured external provider.');
  requireThat(typeof request.model === 'string' && /^[a-zA-Z0-9._:/-]+$/.test(request.model), 'Specify the exact worker model.');
  requireThat(['read-only', 'workspace-write'].includes(request.sandbox), 'Explicitly select read-only or workspace-write.');
  requireThat(Number.isInteger(request.timeoutSeconds) && request.timeoutSeconds >= 1 && request.timeoutSeconds <= 14400, 'Set a deadline between 1 and 14400 seconds.');
  requireThat(path.isAbsolute(request.workspace ?? ''), 'Workspace must be absolute.');
  const workspace = fs.realpathSync(request.workspace);
  requireThat(fs.statSync(workspace).isDirectory(), 'Workspace must be a directory.');
  const home = fs.realpathSync(env.CODEX_HOME || path.join(os.homedir(), '.codex'));
  const config = parseToml(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'), 'config');
  const provider = config.model_providers?.[request.provider];
  requireThat(provider?.wire_api === 'responses', 'Worker provider must already be configured with wire_api=responses.');
  let url; try { url = new URL(provider.base_url); } catch { throw new Error('Worker provider needs a configured loopback Router endpoint.'); }
  requireThat(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash, 'Only an existing loopback Router endpoint is supported.');
  requireThat(!config.profile, 'An implicit profile is configured; use a worker CODEX_HOME without an active profile.');
  requireThat(!config.openai_base_url, 'Remove the global Router override first; keep the lead direct.');
  const args = ['--ask-for-approval', 'never', 'exec', '--json', '--model', request.model, '--sandbox', request.sandbox, '--cd', workspace,
    '-c', `model_provider=${JSON.stringify(request.provider)}`, '-c', 'agents.enabled=false'];
  requireThat(request.toolProfile === undefined || ['inherit', 'workspace'].includes(request.toolProfile), 'Invalid worker tool profile.');
  if (request.toolProfile === 'workspace') {
    args.push('-c', 'features.apps=false', '-c', 'features.plugins=false');
    for (const name of Object.keys(config.mcp_servers ?? {})) {
      requireThat(/^[A-Za-z0-9_-]+$/.test(name), 'Workspace tool mode cannot safely override this MCP server name; use inherit.');
      args.push('-c', `mcp_servers.${name}.enabled=false`);
    }
  }
  if (request.effort !== undefined) {
    requireThat(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(request.effort), 'Invalid effort.');
    args.push('-c', `model_reasoning_effort=${JSON.stringify(request.effort)}`);
  }
  if (request.catalog !== undefined) {
    requireThat(path.isAbsolute(request.catalog), 'Worker catalog must be absolute.');
    const catalog = fs.realpathSync(request.catalog);
    const data = JSON.parse(fs.readFileSync(catalog, 'utf8'));
    requireThat(Array.isArray(data.models) && data.models.some(m => (m.slug || m.id) === request.model), 'Worker model is absent from the selected catalog.');
    args.push('-c', `model_catalog_json=${JSON.stringify(catalog)}`);
  }
  args.push('-');
  const childEnv = { ...env, CODEX_HOME: home };
  for (const key of ['OPENAI_BASE_URL', 'CODEX_OPENAI_BASE_URL', 'CODEX_CHATGPT_BASE_URL']) delete childEnv[key];
  const prompt = 'You are a scoped implementation worker. Do not delegate, spawn another coding agent, change providers, or expand the task. Follow repository instructions and preserve existing work. Implement and run the required checks. Return changed files, commands and outcomes, unresolved risks, and blockers. Do not claim host-only visual validation.\n\n' + request.prompt;
  return { args, env: childEnv, prompt, workspace };
}
export async function runWorker(request, { runDir, bin = 'codex', env = process.env, signal } = {}) {
  const prepared = prepareWorker(request, { env });
  requireThat(path.isAbsolute(runDir ?? ''), 'Run directory must be absolute and new.');
  const parent = fs.realpathSync(path.dirname(runDir));
  runDir = path.join(parent, path.basename(runDir));
  fs.mkdirSync(runDir, { mode: 0o700 }); // exclusive: never overwrite a run
  const state = { version: 1, id: randomUUID(), status: 'running', model: request.model, provider: request.provider,
    toolProfile: request.toolProfile ?? 'inherit', modelSource: 'requested', runtimeModelVerified: false, workspace: prepared.workspace,
    startedAt: new Date().toISOString(), finishedAt: null, elapsedMs: null, usage: null, threadId: null, exitCode: null };
  save(runDir, state);
  const start = Date.now(); let child; let timer; let killTimer; let bytes = 0; let pending = ''; let completed = false; let final = ''; let reason = null; let stopping = false;
  const log = fs.openSync(path.join(runDir, 'events.jsonl'), 'wx', 0o600);
  const stop = (why) => {
    if (stopping) return; stopping = true; reason = why;
    // Signal only the process group created and owned by this invocation.
    const kill = sig => { try { if (process.platform !== 'win32') process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
    kill('SIGTERM'); killTimer = setTimeout(() => kill('SIGKILL'), 2000); killTimer.unref();
  };
  const abort = () => stop('cancelled');
  const onSignal = () => stop('cancelled');
  try {
    child = spawn(bin, prepared.args, { cwd: prepared.workspace, env: prepared.env, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    const parse = line => {
      let event; try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') state.threadId = event.thread_id;
      if (event.type === 'turn.completed') { completed = true; state.usage = event.usage ?? null; }
      if (event.type === 'turn.failed' || event.type === 'error') reason ||= 'failed';
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') final = event.item.text || '';
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      bytes += Buffer.byteLength(chunk); if (bytes > MAX_OUTPUT) { stop('output_limit'); return; }
      fs.writeSync(log, chunk); pending += chunk.toString('utf8');
      let end; while ((end = pending.indexOf('\n')) >= 0) { parse(pending.slice(0, end)); pending = pending.slice(end + 1); }
    });
    // Do not echo provider stderr (it can contain credentials or source).
    child.stderr.on('data', chunk => { bytes += Buffer.byteLength(chunk); if (bytes > MAX_OUTPUT) stop('output_limit'); });
    child.stdin.on('error', () => {});
    signal?.addEventListener('abort', abort, { once: true });
    process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
    timer = setTimeout(() => stop('timed_out'), request.timeoutSeconds * 1000);
    if (signal?.aborted) abort();
    child.stdin.end(prepared.prompt);
    state.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    if (pending.trim()) parse(pending);
    state.status = reason === 'timed_out' || reason === 'cancelled' ? reason : !reason && state.exitCode === 0 && completed && final.trim() ? 'completed' : 'failed';
    state.failure = reason || (state.status === 'failed' ? 'incomplete_or_nonzero_exit' : null);
    if (final) fs.writeFileSync(path.join(runDir, 'report.txt'), final, { mode: 0o600 });
  } catch {
    state.status = 'failed'; state.failure = 'worker_start_or_transport_failed';
  } finally {
    clearTimeout(timer); clearTimeout(killTimer);
    if (stopping && child?.pid && process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    signal?.removeEventListener('abort', abort);
    process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
    fs.closeSync(log); state.finishedAt = new Date().toISOString(); state.elapsedMs = Date.now() - start; save(runDir, state);
  }
  return state;
}
export async function waitWorker(runDir, { timeoutSeconds = 60, intervalMs = 250 } = {}) {
  requireThat(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 0 && timeoutSeconds <= 60, 'Wait must be 0–60 seconds.');
  const end = Date.now() + timeoutSeconds * 1000;
  while (true) {
    const state = JSON.parse(fs.readFileSync(path.join(runDir, 'status.json'), 'utf8'));
    if (terminal.has(state.status) || Date.now() >= end) return state;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
}
