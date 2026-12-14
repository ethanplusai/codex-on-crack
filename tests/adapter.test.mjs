import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { adapter } from '../plugins/codex-on-crack/skills/crack/scripts/lib/adapter.mjs';

const cli = fileURLToPath(new URL('../plugins/codex-on-crack/skills/crack/scripts/adapter.mjs', import.meta.url));
const flags = {
  claude: '--print --safe-mode --no-session-persistence --setting-sources --strict-mcp-config --disable-slash-commands --tools --permission-mode --model --output-format',
  copilot: '--model=MODEL --no-auto-update --no-custom-instructions --no-ask-user --disable-builtin-mcps --available-tools=TOOL --deny-tool=TOOL --sync-session[=on|off] --silent --stream=MODE',
  'codex-cloud': '--cloud --env --model --json',
};

function fixture(t, provider = 'claude', help = flags[provider]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { PATH: root, HOME: root, ANTHROPIC_API_KEY: 'nope', GITHUB_TOKEN: 'nope', OPENAI_API_KEY: 'nope' };
  const bin = path.join(root, provider === 'codex-cloud' ? 'codex' : provider);
  const log = path.join(root, 'runs.json');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }
const input = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ input, args, env:process.env, cwd:process.cwd() }), { flag:'wx' });
if (input === 'timeout') { setInterval(() => {}, 1000); }
else if (input === 'oversize') process.stdout.write('x'.repeat(5*1024*1024));
else if (input === 'broken') { console.error('SENSITIVE'); process.exit(1); }
else if (input === 'invalid') console.log('SENSITIVE');
else if (input === 'empty') console.log('');
else if (args.includes('--cloud')) {
  const send = obj => console.log(JSON.stringify(obj));
  send({type:'thread.started',thread_id:'thread-1'});
  send({type:'item.completed', item:{type:'agent_message',text:'ok'}});
  if (input === 'bad') send({type:'turn.failed'});
  if (input !== 'incomplete') send({type:'turn.completed'});
} else if (args.includes('--safe-mode')) {
  console.log(JSON.stringify({type:'result',subtype:'success',is_error:input==='bad',result:'ok'}));
} else console.log('ok');
`, { mode: 0o700 });
  const request = { version: 1, provider, model: provider === 'claude' ? 'claude-sonnet-4-6' : 'fixture',
    timeoutSeconds: 15, prompt: 'private input', ...(provider === 'codex-cloud' ? { environment: 'env1' } : {}) };
  const preview = () => adapter(request, { env });
  const run = async (opts = {}) => adapter(request, { env, mode: 'run', approve: (await preview()).approval,
    allowCloud: true, ...opts });
  return { env, bin, request, log, preview, run };
}

for (const provider of Object.keys(flags)) {
  test(provider + ' keeps prompt out of preview and args, scrubs environment and runs from an empty directory', async t => {
    const f = fixture(t, provider);
    const p = await f.preview();
    assert.equal(p.accessVerified, false);
    assert.equal(JSON.stringify(p).includes(f.request.prompt), false);
    assert.ok(!fs.existsSync(f.log));
    assert.ok(p.args.some(arg => arg.includes(f.request.model)));
    if (provider === 'copilot') {
      assert.ok(p.args.includes('--available-tools=view'));
      assert.ok(p.args.includes('--deny-tool=read,write,shell,url,memory'));
    }
    if (provider === 'claude') assert.equal(p.args[p.args.indexOf('--tools') + 1], '');
    const r = await f.run();
    assert.equal(r.answer, 'ok');
    assert.equal(r.runtimeModelVerified, false);
    if (provider === 'codex-cloud') assert.equal(r.threadId, 'thread-1');
    const run = JSON.parse(fs.readFileSync(f.log, 'utf8'));
    assert.equal(run.input, f.request.prompt);
    assert.deepEqual(run.args, p.args);
    assert.ok(!JSON.stringify(run.env).includes('nope'));
    assert.ok(!fs.existsSync(run.cwd));
  });

  test(provider + ' rejects stale authorization and missing required capabilities', async t => {
    const f = fixture(t, provider);
    const p = await f.preview();
    f.request.prompt += ' NEW';
    await assert.rejects(f.run({ approve: p.approval }), /Preview changed/);
    assert.ok(!fs.existsSync(f.log));
    const older = fixture(t, provider, flags[provider].replace('--model', '--model-alias'));
    await assert.rejects(older.preview(), /Missing --model/);
    assert.ok(!fs.existsSync(older.log));
  });
}

test('invalid shape, injected flags, oversized input and unsupported providers cannot reach a worker', async t => {
  const f = fixture(t);
  for (const input of [{ model: '-x' }, { model: 'auto' }, { model: 'opus' }, { prompt: 'x'.repeat(128001) },
    { prompt: '  ' }, { prompt: 'nul\0' }, { provider: '__proto__' }, { provider: 'copilot', prompt: '@file' },
    { provider: 'codex-cloud' }, { version: 2 }, { timeoutSeconds: 0 }, { timeoutSeconds: 3601 },
    { timeoutSeconds: 1.1 }, { workspace: '/tmp' }, { args: ['--unsafe'] }, { environment: 'env' }]) {
    await assert.rejects(adapter({ ...f.request, ...input }, { env: f.env }));
  }
  await assert.rejects(adapter(f.request, { mode: 'run', env: f.env }), /Approve/);
  await assert.rejects(adapter(f.request, { env: { PATH: '.' } }), /not installed/);
  assert.ok(!fs.existsSync(f.log));
});

test('Cloud needs explicit opt-in and a recognized environment flag, including pre-release spelling', async t => {
  const f = fixture(t, 'codex-cloud', '--cloud --cloud-env --model --json');
  await assert.rejects(f.run({ allowCloud: false }), /separate authorization/);
  assert.ok(!fs.existsSync(f.log));
  const p = await f.preview();
  assert.ok(p.args.includes('--cloud-env'));
  assert.ok(p.args.includes(f.request.environment));
  f.request.environment = 'env2';
  await assert.rejects(f.run({ approve: p.approval }), /Preview changed/);
  const noCloud = fixture(t, 'codex-cloud', '--cloud-env --model --json');
  await assert.rejects(noCloud.preview(), /Missing --cloud/);
});

test('Cloud rejects incomplete, failed, or malformed responses without implying cancellation', async t => {
  for (const prompt of ['bad', 'broken', 'incomplete', 'invalid']) {
    const f = fixture(t, 'codex-cloud');
    f.request.prompt = prompt;
    await assert.rejects(f.run(), /Cloud outcome unknown/);
  }
});

test('client errors, incomplete output and oversized logs never become review answers', async t => {
  for (const prompt of ['bad', 'broken', 'invalid', 'empty', 'oversize']) {
    const f = fixture(t);
    f.request.prompt = prompt;
    await assert.rejects(f.run(), e => !e.message.includes('SENSITIVE') && /failed|complete|exceeded/.test(e.message));
  }
  const f = fixture(t, 'copilot');
  f.request.prompt = 'empty';
  await assert.rejects(f.run(), /complete/);
});

test('hard deadline and abort stop owned local processes', async t => {
  const f = fixture(t);
  f.request.prompt = 'timeout';
  f.request.timeoutSeconds = 1;
  await assert.rejects(f.run(), /Deadline/);
  const cancelled = fixture(t);
  cancelled.request.prompt = 'timeout';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 250);
  try { await assert.rejects(cancelled.run({ signal: controller.signal }), /Cancelled/); }
  finally { clearTimeout(timer); }
});

test('CLI accepts JSON on stdin, rejects malformed requests and leaves user prompt out of errors', t => {
  const f = fixture(t);
  const invoke = (input, ...args) => spawnSync(process.execPath, [cli, ...args], { input, env: f.env, encoding: 'utf8' });
  const input = JSON.stringify(f.request);
  const p = invoke(input, 'preview');
  assert.equal(p.status, 0, p.stderr);
  const r = invoke(input, 'run', '--approve', JSON.parse(p.stdout).approval);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).answer, 'ok');
  for (const bad of ['secret', 'secret'.repeat(50000)]) {
    const result = invoke(bad, 'preview');
    assert.equal(result.status, 2);
    assert.ok(!result.stderr.includes('secret'));
  }
});
