import test from 'node:test';
import assert from 'node:assert/strict';
import { Adapter, selectEvents } from '../src/adapter.mjs';

test('native child keeps its opening identity, ancestry, model and usage across inherited metadata', () => {
  for (const key of ['spawn', 'thread_spawn']) {
    const child = new Adapter({ source: 'worker-log' });
    let i = 0;
    const ingest = (type, payload) => child.ingest({ type, payload, timestamp: new Date(1700000000000 + i).toISOString() }, ++i);
    ingest('session_meta', { id: '  ' });
    ingest('session_meta', { session_id: 'child', source: { subagent: { [key]: { parent_thread_id: 'host', agent_path: '/parser' } } } });
    ingest('session_meta', { id: 'host', parent_session_id: 'grandparent' });
    ingest('session_meta', { id: 'grandparent' });
    ingest('turn_context', { model: 'test-model' });
    ingest('token_usage_record', { thread_token_usage: { input_tokens: 50, output_tokens: 5 } });
    ingest('event_msg', { type: 'task_complete' });
    assert.equal(child.errors, 1);
    assert.equal(child.id, 'child');
    assert.equal(child.parent, 'host');
    assert.equal(child.agentPath, '/parser');
    const events = selectEvents([child], 'host');
    assert.equal(events.filter(e => e.type === 'agent.created').length, 1);
    assert.equal(events.filter(e => e.type === 'usage.recorded').length, 2);
    assert.equal(events.at(-1).type, 'agent.returned');
    assert.ok(events.every(e => e.agentId === 'child' && e.parentAgentId === 'host'));
  }
});
