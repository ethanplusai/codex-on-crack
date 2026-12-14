import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendPrivateLine, canonicalPathSync, isInsideRoot, normalizePanelPath, readVerifiedSync } from '../src/paths.mjs';
import { connectSession } from '../src/connect.mjs';
import { loadPanelConfig } from '../src/config.mjs';
import { PanelController } from '../src/controller.mjs';

function project(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'panel-roots-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'root');
  fs.mkdirSync(root);
  return { dir, root };
}

test('Windows path rules accept drive and UNC roots, retaining exact component casing', () => {
  const win = path.win32;
  assert.equal(normalizePanelPath('C:/Dev/./src/../a.js', win), 'C:\\Dev\\a.js');
  assert.equal(isInsideRoot('D:\\Repo', 'D:\\Repo\\work\\state.json', win), true);
  assert.equal(isInsideRoot('D:\\', 'D:\\Repo\\state', win), true);
  assert.equal(isInsideRoot('\\\\host\\share', '\\\\host\\share\\project', win), true);
  for (const name of ['D:\\Repo2\\state', 'D:\\repo\\state', 'E:\\Repo\\state', 'D:\\Repo\\..\\outside']) {
    assert.equal(isInsideRoot('D:\\Repo', name, win), false, name);
  }
  for (const name of ['\\Repo', 'D:Repo', '\\\\?\\D:\\Repo', '\\\\.\\pipe\\x', 'D:\\..\\Repo',
    'D:\\Repo\\state:stream', 'D:/Repo/con.txt', 'D:/Repo/folder. /file', 'D:/Repo/f\0ile']) {
    assert.equal(normalizePanelPath(name, win), null, name);
  }
  assert.equal(normalizePanelPath('/../Repo', path.posix), null);
});

test('missing descendants retain containment and escaping junctions are rejected', t => {
  const { dir, root } = project(t);
  const other = root + '-elsewhere';
  fs.mkdirSync(other);
  const state = path.join(root, 'state.jsonl');
  appendPrivateLine(state, 'inside\n');
  assert.equal(readVerifiedSync([root], state, { exact: state }).data.toString(), 'inside\n');
  const missing = path.join(root, 'foo', 'bar');
  assert.equal(canonicalPathSync(missing), missing);
  assert.throws(() => readVerifiedSync([root], missing), { code: 'artifact_missing' });
  const link = path.join(root, 'jump');
  fs.symlinkSync(other, link, process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(path.join(other, 'state.jsonl'), 'external');
  for (const file of [path.join(other, 'state.jsonl'), path.join(link, 'state.jsonl'), path.join(link, 'absent'), path.join(dir, 'file')]) {
    assert.throws(() => readVerifiedSync([root], file), { code: 'outside_roots' });
  }
  fs.rmSync(other, { recursive: true });
  assert.equal(canonicalPathSync(path.join(link, 'missing')), null);
});

test('state append rejects hard links without changing their targets', t => {
  const { dir, root } = project(t);
  const file = path.join(dir, 'personal');
  const alias = path.join(root, 'state.jsonl');
  fs.writeFileSync(file, 'unchanged');
  fs.linkSync(file, alias);
  assert.throws(() => appendPrivateLine(alias, 'bad'), { code: 'state_invalid' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'unchanged');
});

test('panel reports the registered worker after its inherited lead metadata', async t => {
  const { dir, root } = project(t);
  const file = path.join(dir, 'worker.jsonl');
  const configPath = path.join(dir, 'panel.json');
  const rows = [
    ['session_meta', { id: 'worker', cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: 'lead' } } } }],
    ['session_meta', { id: 'lead', cwd: root }],
    ['turn_context', { model: 'test-worker' }],
    ['event_msg', { type: 'task_started' }],
    ['event_msg', { type: 'task_complete' }],
  ];
  fs.writeFileSync(file, rows.map(([type, payload], i) =>
    JSON.stringify({ type, payload, timestamp: new Date(1700000000000 + i).toISOString() })).join('\n') + '\n');
  connectSession({ workspace: root, file, configPath, label: 'Parser worker' });
  const controller = new PanelController({ config: loadPanelConfig(configPath), doctor: () => ({}) });
  try {
    const { runs: [worker] } = await controller.snapshot();
    assert.equal(worker.label, 'Parser worker');
    assert.equal(worker.model, 'test-worker');
    assert.equal(worker.agents.length, 1);
    assert.ok(worker.agents[0].parent);
    assert.match(worker.agents[0].status, /Returned/);
  } finally { controller.close(); }
});
