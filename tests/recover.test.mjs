import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordHook, recover } from '../plugins/codex-on-crack/skills/crack/scripts/lib/recover.mjs';

const cli = fileURLToPath(new URL('../plugins/codex-on-crack/skills/crack/scripts/recover.mjs', import.meta.url));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crack-recover-')));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const [workspace, state, run, plan] = ['src', 'events', 'run', 'plan.json'].map(n => path.join(root, n));
  for (const dir of [workspace, state, run]) fs.mkdirSync(dir, { mode: 0o700 });
  const file = path.join(workspace, 'work.txt');
  fs.writeFileSync(file, 'private contents');
  const status = { version: 1, id: 'orig', workspace, status: 'failed', model: 'm1',
    provider: 'router', finishedAt: new Date().toISOString(), failure: 'secret error' };
  write(path.join(run, 'status.json'), status);
  const request = { version: 1, workspace, provider: 'router', model: 'm2', sandbox: 'read-only',
    files: ['work.txt', 'new.txt'], remaining: ['finish', 'test'] };
  write(plan, request);
  return { root, file, request, status, workspace, state, run, plan };
}
function approve(f) {
  const { fingerprint } = recover('preview', f);
  return recover('approve', { ...f, approval: fingerprint });
}
function retry(f, first) {
  const failed = first.handoff.nextRun;
  fs.mkdirSync(failed);
  const now = new Date().toISOString();
  write(path.join(failed, 'status.json'), { ...f.status, id: 'retry', model: 'm2', status: 'timed_out', startedAt: now, finishedAt: now });
  return { ...f, failed };
}

test('preview, approval and verification remain local and preserve the original files', t => {
  const f = fixture(t);
  const preview = recover('preview', f);
  assert.equal(preview.status, 'needs_approval');
  assert.equal(preview.handoff.files[1].sha256, null);
  assert.deepEqual(fs.readdirSync(f.run), ['status.json']);
  assert.doesNotMatch(JSON.stringify(preview), /private contents|secret error/);
  assert.throws(() => recover('approve', f), /approval/);
  assert.throws(() => recover('verify', { ...f, approval: preview.fingerprint }), /latest/);
  const first = approve(f);
  assert.equal(first.launched, false);
  assert.equal(recover('verify', { ...f, approval: first.fingerprint }).status, 'verified');
  assert.throws(() => recover('approve', { ...f, approval: first.fingerprint }), /distinct/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), 'private contents');
  assert.equal(fs.existsSync(first.handoff.nextRun), false);
});

test('stale file contents, new file, route, sandbox, task, and run changes invalidate approval', t => {
  for (const mutate of [
    f => fs.writeFileSync(f.file, 'new'),
    f => fs.writeFileSync(path.join(f.workspace, 'new.txt'), 'new'),
    f => write(f.plan, { ...f.request, provider: 'other' }),
    f => write(f.plan, { ...f.request, sandbox: 'workspace-write' }),
    f => write(f.plan, { ...f.request, remaining: ['other'] }),
    f => write(path.join(f.run, 'status.json'), { ...f.status, id: 'different' }),
  ]) {
    const f = fixture(t);
    const first = approve(f);
    mutate(f);
    assert.throws(() => recover('verify', { ...f, approval: first.fingerprint }), /Stale/);
  }
});

test('only failed runs may trigger recovery, with no implicit workspace selection or extra instructions', t => {
  const f = fixture(t);
  for (const status of ['cancelled', 'completed', 'running', 'unknown']) {
    write(path.join(f.run, 'status.json'), { ...f.status, status });
    assert.throws(() => recover('preview', f), /eligible/);
  }
  write(path.join(f.run, 'status.json'), f.status);
  for (const change of [{ workspace: f.root }, { prompt: 'do something' }, { remaining: [] },
    { remaining: ['hello world'] }, { sandbox: 'unsafe' }, { provider: 'x;exit' }, { files: [] }]) {
    write(f.plan, { ...f.request, ...change });
    assert.throws(() => recover('preview', f));
  }
});

test('reject traversal, links, oversized files and unbounded metadata', t => {
  const f = fixture(t);
  fs.symlinkSync(f.state, path.join(f.workspace, 'out'), 'dir');

  const big = path.join(f.workspace, 'big');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 8 * 1024 * 1024 + 1);
  for (const name of ['../plan.json', 'out/secret', 'big', '.git/HEAD', '/tmp/anything', 'a\\..\\b']) {
    write(f.plan, { ...f.request, files: [name] });
    assert.throws(() => recover('preview', f));
  }
  fs.linkSync(f.file, path.join(f.workspace, 'link'));
  write(f.plan, f.request);
  assert.throws(() => recover('preview', f), /single-link/);
  fs.truncateSync(f.plan, 200000);
  assert.throws(() => recover('preview', f), /bounded/);
});

test('two handoffs maximum, each after a distinct matching failure and new approval', t => {
  const f = fixture(t);
  const first = approve(f);
  const secondInput = retry(f, first);
  assert.throws(() => recover('verify', { ...f, approval: first.fingerprint }), /used/);
  assert.throws(() => recover('preview', { ...f, failed: f.run }), /slot/);
  for (const change of [{ remaining: ['extra'] }, { sandbox: 'workspace-write' }, { files: ['extra'] }]) {
    write(f.plan, { ...f.request, ...change });
    assert.throws(() => recover('preview', secondInput), /expand/);
  }
  write(f.plan, { ...f.request, remaining: ['test'] });
  assert.throws(() => recover('approve', { ...secondInput, approval: first.fingerprint }), /Stale/);
  const second = approve(secondInput);
  assert.equal(second.handoff.attempt, 2);
  assert.equal(second.handoff.reason, 'timed_out');
  assert.equal(recover('verify', { ...secondInput, approval: second.fingerprint }).status, 'verified');
  assert.throws(() => recover('preview', secondInput), /limit/);
  const ledger = path.join(f.run, 'recovery-1.json');
  write(ledger, { handoff: { attempt: 1 }, approval: first.fingerprint });
  assert.throws(() => recover('preview', f), /ledger/);
});

test('concurrent approvals across processes consume one slot', async t => {
  const f = fixture(t);
  const { fingerprint } = recover('preview', f);
  const codes = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'approve', '--run', f.run, '--plan', f.plan, '--approval', fingerprint], { stdio: 'ignore' });
    child.on('error', reject).on('close', resolve);
  })));
  assert.equal(codes.filter(code => code === 0).length, 1);
  assert.equal(codes.filter(code => code === 2).length, 7);
  assert.equal(recover('verify', { ...f, approval: fingerprint }).status, 'verified');
});

function hook(f) {
  return { cwd: f.workspace, session_id: 'private-session', agent_id: 'private-agent',
    model: 'private-model', turn_id: 'private-turn', hook_event_name: 'PostModelRequest',
    token_usage: { input_tokens: 100, output_tokens: -1, cached_input_tokens: 'secret' }, status: 'failed',
    error: 'secret', last_assistant_message: 'secret', prompt: 'secret', transcript_path: 'secret' };
}
test('lifecycle logs preserve correlatable IDs, record safe counters, and exclude payloads', t => {
  const f = fixture(t);
  const event = hook(f);
  recordHook({ ...event, cwd: f.root }, f);
  assert.deepEqual(fs.readdirSync(f.state), []);
  for (const hook_event_name of ['SubagentStart', 'PreModelRequest', 'PostModelRequest', 'SubagentStop']) {
    recordHook({ ...event, hook_event_name }, f);
  }
  const raw = fs.readFileSync(path.join(f.state, fs.readdirSync(f.state)[0]), 'utf8');
  assert.doesNotMatch(raw, /private|secret|output_tokens|cached_input_tokens|transcript|prompt/);
  const rows = raw.trim().split('\n').map(s => JSON.parse(s));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].agent, rows[3].agent);
  assert.equal(rows[2].input_tokens, 100);
  assert.equal(rows[2].status, 'failed');
  assert.equal(rows[3].status, undefined);
  assert.throws(() => recordHook({ ...event, hook_event_name: 'PostToolUse' }, f), /Unsupported/);
  assert.throws(() => recordHook(event, { ...f, state: f.workspace }), /outside/);
});

test('hook refuses unsafe state and fails open without echoing malformed or oversized payloads', t => {
  const f = fixture(t);
  recordHook(hook(f), f);
  const file = path.join(f.state, fs.readdirSync(f.state)[0]);
  fs.unlinkSync(file);
  fs.symlinkSync(f.file, file);
  assert.throws(() => recordHook(hook(f), f));
  assert.equal(fs.readFileSync(f.file, 'utf8'), 'private contents');
  for (const input of ['secret{', 'secret'.repeat(180000), JSON.stringify(hook(f))]) {
    const r = spawnSync(process.execPath, [cli, 'hook', '--state', f.state, '--workspace', f.workspace], { input, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), '{}');
    assert.doesNotMatch(r.stderr, /secret|private/);
  }
});

test('stress: 100 isolated checkpoints reject every changed source before approval', t => {
  for (let i = 0; i < 100; i++) {
    const f = fixture(t);
    const input = Buffer.alloc(1 + i * 103, i);
    fs.writeFileSync(f.file, input);
    const before = recover('preview', f);
    input[i] ^= 1;
    fs.writeFileSync(f.file, input);
    assert.throws(() => recover('approve', { ...f, approval: before.fingerprint }), /Stale/);
    assert.deepEqual(fs.readdirSync(f.run), ['status.json']);
    const after = approve(f);
    assert.equal(recover('verify', { ...f, approval: after.fingerprint }).status, 'verified');
  }
});

test('stress: 1000 diagnostic request events remain separable and no errors leak', t => {
  const f = fixture(t);
  for (let i = 0; i < 1000; i++) {
    recordHook({ ...hook(f), turn_id: 'turn-' + i, error: 'secret-' + i, status: i % 4 === 0 ? 'failed' : 'completed' }, f);
  }
  const raw = fs.readFileSync(path.join(f.state, fs.readdirSync(f.state)[0]), 'utf8');
  assert.doesNotMatch(raw, /secret|turn-/);
  const rows = raw.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 1000);
  assert.equal(new Set(rows.map(row => row.turn)).size, 1000);
  assert.equal(rows.filter(row => row.status === 'failed').length, 250);
});
