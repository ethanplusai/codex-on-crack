import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { optimize, discover } from '../plugins/codex-on-crack/skills/crack/scripts/lib/optimize.mjs';
import { cli, makeHome, FLASH, OPUS, ROLES_TOML, ROOT_MODEL } from './helpers.mjs';

const now = Date.UTC(2026, 11, 12);
const task = 'implementation';
function role(name, model) {
  return { agent: 'crack_' + name, role: name, model, effort: 'high', file: 'in-sync', kind: 'primary',
    writes: true, tasks: [task], vision: model === FLASH, context_window: model === OPUS ? null : 32000 };
}
function fixture() {
  return { now, task, readiness: { delegation: { ready: true }, problems: [], root_model: ROOT_MODEL,
    rungs: [role('builder', FLASH), role('other', OPUS), { ...role('fallback', 'f'), kind: 'fallback' }] } };
}
function snapshot(r, pct) {
  return { agent: r.agent, model: r.model, as_of: new Date(now).toISOString(), billing: 'subscription', remaining_pct: pct };
}
function quotas(first, second) {
  return { version: 1, routes: [snapshot(role('builder', FLASH), first), snapshot(role('other', OPUS), second)] };
}
function history(model, n, accepted, mins) {
  return Array.from({ length: n }, (_, i) => ({
    mode: 'orchestrated', category: task, status: 'finished', checks: i < accepted ? 'passed' : 'failed',
    human_quality: 'usable', elapsed_wall_minutes: mins, declared_models: { lead: ROOT_MODEL, workers: [model] },
    declared_efforts: { workers: ['high'] },
  }));
}

test('cold start stays ambiguous and cannot select a fallback or authorize execution', () => {
  const f = fixture();
  for (const strategy of ['balanced','quality','speed','conserve']) {
    const r = optimize({ ...f, strategy });
    assert.equal(r.status, 'needs-choice');
    assert.equal(r.recommended, null);
    assert.deepEqual(r.finalists.sort(), ['crack_builder','crack_other']);
    assert.equal(r.dispatch_authorized, false);
    assert.equal(r.inference_request_made, false);
    assert.ok(r.candidates.every(c => c.remaining_pct === null && c.billing === 'unknown'));
  }
  assert.equal(optimize({ ...f, strategy: 'subscription-only' }).status, 'no-match');
});

test('permissions, readiness and capabilities always take precedence over preferences', () => {
  const f = fixture();
  assert.equal(optimize({ ...f, minContext: 1 }).recommended.model, FLASH);
  assert.equal(optimize({ ...f, vision: true }).recommended.model, FLASH);
  assert.equal(optimize({ ...f, role: 'other', vision: true }).status, 'no-match');
  assert.equal(optimize({ ...f, role: 'other', task: 'review' }).status, 'no-match');
  assert.equal(optimize({ ...f, role: 'fallback' }).status, 'no-match');
  f.readiness.delegation.ready = false;
  const r = optimize({ ...f, limits: quotas(100,0) });
  assert.equal(r.status, 'not-ready');
  assert.equal(r.recommended, null);
  assert.equal(r.candidates.length, 0);
});

test('quality and speed compare matched workflows and keep tiny or mismatched samples out', () => {
  const f = fixture();
  const rows = [...history(FLASH,8,8,5), ...history(OPUS,8,5,1)];
  for (const [strategy, expected] of [['quality', FLASH], ['balanced', FLASH], ['speed',OPUS], ['conserve',OPUS]]) {
    const r = optimize({ ...f, strategy, rows, limits: quotas(10,90) });
    assert.equal(r.recommended.model, expected);
    assert.equal(r.recommended.history.trials, 8);
    assert.equal(r.reasons.length, 1);
  }
  const small = [...history(FLASH,5,5,1), ...history(OPUS,4,0,2)];
  for (const patch of [{ checks: 'not-run' }, { mode: 'plain' }, { category: 'review' },
    { declared_models: { workers: [OPUS,FLASH], lead: ROOT_MODEL } },
    { declared_models: { workers: [OPUS], lead: 'different' } }, { declared_efforts: { workers: ['low'] } }]) {
    small.push({ ...history(OPUS,1,0,2)[0], ...patch });
  }
  const r = optimize({ ...f, rows: small });
  assert.equal(r.status, 'needs-choice');
  assert.equal(r.candidates[1].history.trials, 4);
});

test('stale, mismatched and unknown quota snapshots never prove subscription status', () => {
  const f = fixture();
  const limits = quotas(75,0);
  assert.equal(optimize({ ...f, limits }).recommended.model, FLASH);
  limits.routes[0].as_of = new Date(now - 900001).toISOString();
  assert.equal(optimize({ ...f, limits, strategy: 'subscription-only' }).status, 'no-match');
  assert.equal(optimize({ ...f, limits }).recommended.remaining_pct, null);
  limits.routes[0] = { ...quotas(50,0).routes[0], model: 'wrong' };
  assert.equal(optimize({ ...f, limits }).recommended.snapshot, 'model-mismatch');
  limits.routes[0] = { ...quotas(50,0).routes[0], billing: 'metered' };
  assert.equal(optimize({ ...f, limits, strategy: 'subscription-only' }).status, 'no-match');
  assert.equal(optimize({ ...f, limits: quotas(10,null) }).status, 'needs-choice');
});

test('invalid policy and quota inputs fail closed', () => {
  const f = fixture();
  for (const patch of [{ role: 'UPPER' }, { strategy: 'fastest' }, { minContext: -1 }, { task: 'any' }]) {
    assert.throws(() => optimize({ ...f, ...patch }), { code: 'usage' });
  }
  for (const patch of [{ remaining_pct: -1 }, { remaining_pct: 101 }, { remaining_pct: '50' }, { as_of: '2026-02-31T00:00:00Z' },
    { as_of: new Date(now+1).toISOString() }, { billing: 'free' }, { agent: 'crack_other' }]) {
    const limits = quotas(50,50);
    Object.assign(limits.routes[0], patch);
    assert.throws(() => optimize({ ...f, limits }), { code: 'invalid_limits' });
  }
});

test('all quota pairs from 0 to 100 yield the expected conservation choice, independent of order', () => {
  const f = fixture();
  for (let a=0; a<=100; a++) for (let b=0; b<=100; b++) {
    const limits = quotas(a,b);
    const expected = a === b ? null : a > b ? FLASH : OPUS;
    for (let i=0; i<2; i++) {
      const r = optimize({ ...f, strategy: 'conserve', limits });
      assert.equal(r.recommended?.model ?? null, expected);
      assert.ok(r.candidates.every(c => c.remaining_pct > 0));
      f.readiness.rungs.reverse();
    }
  }
});

test('discovery never executes clients or echoes endpoints, even on hostile PATH', t => {
  const h = makeHome(t);
  const suffix = process.platform === 'win32' ? '.cmd' : '';
  const trap = path.join(h.home, 'ran');
  for (const name of ['codex','claude','copilot']) {
    fs.writeFileSync(path.join(h.home, name + suffix), '#!/bin/sh\ntouch "' + trap + '"\n', { mode: 0o700 });
  }
  const provider = base_url => ({ base_url, wire_api: 'responses' });
  const config = { model_providers: { router: provider('http://127.0.0.1:4202/v1'),
    private: provider('http://token@localhost:2000/'), remote: provider('https://example.com/v1') } };
  const options = { config, readiness: fixture().readiness, searchPath: h.home };
  const d = discover({ ...options, help: '    --cloud   Run remotely' });
  assert.equal(d.cloud.advertised_by_supplied_exec_help, true);
  assert.equal(discover(options).cloud.advertised_by_supplied_exec_help, null);
  assert.equal(discover({ ...options, help: '--cloudy' }).cloud.advertised_by_supplied_exec_help, false);
  assert.deepEqual(d.loopback_providers, ['router']);
  assert.ok(d.claude.cli_found && d.codex_cli && d.copilot.cli_found);
  assert.equal(fs.existsSync(trap), false);
  assert.doesNotMatch(JSON.stringify(d), /token|localhost|127\.0|example\.com/);
});

test('CLI reads real setup and trial records without disclosing prompts, changing config or bypassing edited agents', t => {
  const h = makeHome(t);
  const setup = cli('setup.mjs', ['apply', '--roles', h.write('draft.toml', ROLES_TOML), ...h.args]);
  assert.equal(setup.status, 0, setup.stdout);
  const dir = path.join(h.home, 'trials');
  const options = ['--dir',dir,'--id','pilot'];
  assert.equal(cli('trial.mjs', ['start', ...options, '--mode','orchestrated','--task','private-prompt','--category',task,
    '--lead-model',ROOT_MODEL,'--worker-model',FLASH,'--worker-effort','high','--acceptance','private-acceptance']).status, 0);
  assert.equal(cli('trial.mjs', ['finish', ...options, '--quality','usable','--checks','passed','--rework-minutes','0']).status, 0);
  const args = [...h.args, '--task',task, '--trials',dir];
  const before = h.snapshot();
  const result = cli('optimize.mjs', args);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.json.recommended.history.accepted, 1);
  assert.doesNotMatch(result.stdout, /private-prompt|private-acceptance|TEST_SECRET_KEY/);
  assert.deepEqual(h.snapshot(), before);
  assert.equal(cli('optimize.mjs', [...args, '--min-context','1.2']).status, 2);
  assert.equal(cli('optimize.mjs', [...args, '--limits',h.write('invalid.json','bad')]).status, 2);
  h.write('agents/crack_builder.toml', '# local edit');
  assert.equal(cli('optimize.mjs', args).json.status, 'not-ready');
});
