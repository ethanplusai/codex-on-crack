import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectSession } from '../src/connect.mjs';
import { loadPanelConfig } from '../src/config.mjs';
import { PanelController } from '../src/controller.mjs';
import { readVerifiedSync } from '../src/paths.mjs';

const record = (type, payload) => JSON.stringify({ type, payload, timestamp: '2026-11-28T04:53:33.000Z' });

test('registered child keeps its identity when the rollout contains inherited parent metadata', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crack-child-')));
  const workspace = path.join(dir, 'repo');
  const file = path.join(dir, 'child.jsonl');
  const configPath = path.join(dir, 'panel.json');
  fs.mkdirSync(workspace);
  fs.writeFileSync(file, [
    record('session_meta', { id: 'child', cwd: workspace, source: { subagent: { thread_spawn: { parent_thread_id: 'host', agent_role: 'crack_builder' } } } }),
    record('session_meta', { id: 'host', cwd: workspace }),
    record('event_msg', { type: 'task_started' }),
    record('turn_context', { model: 'gpt-6.2-sol', effort: 'medium' }),
    record('event_msg', { type: 'task_complete' }),
    '',
  ].join('\n'));
  connectSession({ configPath, file, workspace, label: 'crack_builder' });
  const controller = new PanelController({ config: loadPanelConfig(configPath) });
  t.after(() => { controller.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const { runs: [run] } = await controller.snapshot();
  assert.equal(run.label, 'crack_builder');
  assert.equal(run.model, 'gpt-6.2-sol');
  assert.equal(run.agents.length, 1);
  assert.ok(run.agents[0].parent);
  assert.equal(run.agents[0].status, 'Returned · awaiting review');
});

test('verified paths distinguish missing files and reject workspace escapes', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crack-path-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  const sibling = path.join(dir, 'repo-other');
  fs.mkdirSync(root);
  fs.mkdirSync(sibling);
  const outside = path.join(sibling, 'state.jsonl');
  const inside = path.join(root, 'state.jsonl');
  fs.writeFileSync(inside, 'local');
  fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(sibling, path.join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(readVerifiedSync([root], inside, { exact: inside }).data.toString(), 'local');
  assert.throws(() => readVerifiedSync([root], path.join(root, 'missing.jsonl')), { code: 'artifact_missing' });
  assert.throws(() => readVerifiedSync([root], outside), { code: 'outside_roots' });
  assert.throws(() => readVerifiedSync([root], path.join(root, 'redirect', 'state.jsonl')), { code: 'outside_roots' });
});
