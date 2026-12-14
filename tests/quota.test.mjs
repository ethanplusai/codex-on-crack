import test from 'node:test';
import assert from 'node:assert/strict';
import { claude, codex, delta } from '../plugins/codex-on-crack/skills/crack/scripts/quota.mjs';

const window = { windowDurationMins: 10080, usedPercent: 15, resetsAt: 500000 };
const rateLimits = { limitId: 'codex', planType: 'pro', primary: window };
const event = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed', isUsingOverage: false,
    unifiedWindows: {
      seven_day: { utilization: 0.11, resetsAt: 500000 },
      five_hour: { utilization: 0, resetsAt: 15000 },
    },
  },
};
test('quota keeps plan windows separate and preserves measured zero', () => {
  const a = claude(event, 100);
  assert.deepEqual(a.map(x => [x.minutes, x.used]), [[10080, 11], [300, 0]]);
  const b = codex({ rateLimits, privateField: 'never echo' }, 100);
  assert.deepEqual(b, [{ provider: 'codex', observedAt: 100, minutes: 10080,
    used: 15, resetsAt: 500000 }]);
  assert.equal(delta(b[0], { ...b[0], observedAt: 120 }).signal, 'low-resolution');
  assert.equal(delta(b[0], { ...b[0], observedAt: 120, used: 16 }).signal, 'low-resolution');
  assert.deepEqual(delta(b[0], { ...b[0], observedAt: 120, used: 18 }),
    { provider: 'codex', minutes: 10080, points: 3, signal: 'account-change',
      taskAttribution: 'unverified' });
});
test('refuse missing measurements, overage, expired signals and invalid ranges', () => {
  for (const usedPercent of [null, -1, 101, '3', NaN]) {
    assert.throws(() => codex({ rateLimits: { ...rateLimits,
      primary: { ...window, usedPercent } } }, 120));
  }
  for (const change of [{ isUsingOverage: true }, { isUsingOverage: undefined },
    { unifiedWindows: {} }, { unifiedWindows: { seven_day: { utilization: 2, resetsAt: 500000 } } }]) {
    assert.throws(() => claude({ ...event, rate_limit_info: { ...event.rate_limit_info, ...change } }, 100));
  }
  assert.throws(() => codex({ rateLimits }, 500001));
  assert.throws(() => codex({ rateLimits: { ...rateLimits, limitId: 'other' } }, 100));
});
test('never subtract across a reset, providers, window lengths or reversed times', () => {
  const [a] = codex({ rateLimits }, 100);
  for (const change of [{ resetsAt: 500001 }, { provider: 'claude' }, { minutes: 11000 },
    { observedAt: 100 }, { observedAt: 90 }, { used: 14 }]) {
    assert.throws(() => delta(a, { ...a, observedAt: 150, ...change }));
  }
});

import { accumulate, windowsFor, sessionWindows } from '../plugins/codex-on-crack/skills/crack/scripts/lib/windows.mjs';
import { LeadStreamSummarizer } from '../plugins/codex-on-crack/skills/crack/scripts/lib/external-lead.mjs';

test('stream summary keeps only confirmed Claude observations and numeric baselines', () => {
  let seconds = 100;
  const stream = new LeadStreamSummarizer({workspace:process.cwd(), requestedModel:'claude-opus-5-5', clock:()=>new Date(seconds*1000)});
  stream.pushLine(JSON.stringify({...event,secret:'sensitive'}));
  seconds++;
  stream.pushLine(JSON.stringify(event));
  const summary = stream.finish();
  assert.equal(summary.allowance.length,2);
  assert.equal(summary.allowance[0].baseline.observedAt,100);
  assert.equal(summary.allowance[1].used,0);
  assert.ok(!JSON.stringify(summary.allowance).includes('sensitive'));
});

test('per-source readings restart after resets and regressions, invalid samples never project', () => {
  const r = {limit_id:'codex',plan_type:'pro',primary:{window_minutes:300,used_percent:10,resets_at:15000}};
  const first = sessionWindows(r,new Date(100000).toISOString());
  assert.equal(first[0].used,10);
  const second = {...first[0],used:15,observedAt:110};
  const history = accumulate(first,[second]);
  assert.equal(history[0].baseline.used,10);
  assert.equal(accumulate(history,[{...second,observedAt:120,used:14}])[0].baseline,undefined);
  assert.equal(accumulate(history,[{...second,observedAt:120,resetsAt:15100}])[0].baseline,undefined);
  assert.deepEqual(windowsFor(history,'claude',120),[]);
  assert.deepEqual(windowsFor(history,'codex',109),[]);
  assert.deepEqual(windowsFor([...history,...history],'codex',120),[]);
  assert.deepEqual(windowsFor([{...history[0],private:'hidden'}],'codex',120),history);
  assert.deepEqual(sessionWindows({...r,limit_id:'other'},new Date(100000).toISOString()),[]);
});
