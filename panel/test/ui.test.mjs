// Renderer checks in jsdom with an in-process demo controller behind a fake
// transport. These catch runtime errors and contract slips (text-only
// rendering, decision binding, empty/disconnected states); visual quality and
// real-browser behaviour are checked separately in the browser checklist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelController } from '../src/controller.mjs';
import { createDemo } from '../src/demo.mjs';
import { hasModule, waitFor } from './fixtures.mjs';

const ready = hasModule('jsdom');
const skip = !ready && 'jsdom is not installed (npm ci)';

async function dom(t) {
  const { JSDOM } = await import('jsdom');
  const window = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { pretendToBeVisual: true }).window;
  window.scrollTo = () => {};
  if (!window.HTMLDialogElement.prototype.showModal) {
    window.HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    window.HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); this.dispatchEvent(new window.Event('close')); };
  }
  const saved = {};
  for (const key of ['window', 'document', 'Node', 'CSS', 'HTMLElement']) saved[key] = globalThis[key];
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.Node = window.Node;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.CSS = window.CSS ?? { escape: (value) => String(value).replace(/["\\\]\[]/g, '\\$&') };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
    window.close();
  });
  return window;
}

function fakeTransport(controller, calls) {
  return {
    kind: 'http',
    pollMs: 60_000,
    state: () => controller.snapshot(),
    async artifact(reviewId, side, hash) {
      // The view always pins the fetch to the image hash its snapshot showed.
      assert.match(hash, /^[0-9a-f]{64}$/);
      const image = await controller.artifact(reviewId, side, hash);
      return `data:${image.type};base64,${image.data.toString('base64')}`;
    },
    async decide(body) {
      calls.push(['decide', body]);
      return controller.decide({ ...body, channel: 'demo-ui' });
    },
    launchPreview: (id) => controller.launchPreview(id),
    launch: async (body) => { calls.push(['launch', body]); return controller.launch(body); },
    cancel: async (body) => { calls.push(['cancel', body]); return controller.cancel(body); },
    resumePreview: (id) => controller.resumePreview(id),
    resume: async (body) => controller.resume(body),
    demoRevise: async (body) => { calls.push(['revise', body]); return controller.demoRevise(body.reviewId); },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
// Wait for a rendered condition rather than a fixed delay; the suite runs in parallel.
async function until(predicate, message) {
  assert.ok(await waitFor(predicate, 10_000, 20), message);
}
const textOf = (window) => window.document.body.textContent;
const button = (window, text) => [...window.document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(text));

async function mounted(t) {
  const window = await dom(t);
  const demo = createDemo();
  t.after(() => demo.cleanup());
  const controller = new PanelController({ config: demo.config, provenance: 'demo', demo });
  const calls = [];
  const { mountPanel } = await import('../src/ui/panel.mjs');
  const panel = mountPanel(window.document.getElementById('app'), fakeTransport(controller, calls));
  t.after(() => panel.stop());
  panel.start();
  await until(() => button(window, 'Details'), 'activity view renders');
  button(window, 'Details').click();
  await until(() => window.document.querySelector('.row'), 'the overview renders');
  return { window, controller, calls, panel };
}

test('overview renders the phase and agent hierarchy with the demo label', { skip }, async (t) => {
  const { window } = await mounted(t);
  const text = window.document.body.textContent;
  assert.match(text, /Codex on Crack/);
  assert.match(text, /Demo data\./);
  assert.match(text, /Design/);
  assert.match(text, /Implementation lead/);
  assert.match(text, /Worker · builder/);
  assert.match(text, /Native worker dispatch/);
  assert.match(text, /not executed by the panel/);
  assert.match(text, /Observed only/);
  assert.ok(button(window, 'Launch…').disabled, 'demo launch is disabled');
  assert.ok(button(window, 'Cancel').disabled);
});

test('review: changes need feedback, decisions carry the evidence hash, revisions invalidate', { skip }, async (t) => {
  const { window, controller, calls } = await mounted(t);
  button(window, 'Review').click();
  await until(() => [...window.document.querySelectorAll('img[data-image]')].length === 2
    && [...window.document.querySelectorAll('img[data-image]')].every((img) => img.getAttribute('src')?.startsWith('data:image/png;base64,')), 'both images load');

  button(window, 'Request changes').click();
  await until(() => window.document.querySelector('.toast'), 'a toast explains the missing feedback');
  assert.equal(calls.length, 0, 'no request without feedback');
  assert.match(window.document.querySelector('.toast').textContent, /Describe the change/);

  const textarea = window.document.querySelector('textarea');
  textarea.value = 'Even card spacing, please.';
  textarea.dispatchEvent(new window.Event('input'));
  button(window, 'Request changes').click();
  await until(() => /Even card spacing, please\./.test(textOf(window)) && !button(window, 'Request changes').disabled, 'the change request is shown');
  const before = (await controller.snapshot()).reviews[0];
  assert.equal(calls[0][0], 'decide');
  assert.equal(calls[0][1].decision, 'request_changes');
  assert.equal(calls[0][1].expectedHash, before.evidenceHash);
  assert.match(textOf(window), /Changes requested/);

  button(window, 'Simulate revised evidence').click();
  await until(() => button(window, 'Approve revision 2') && !button(window, 'Approve revision 2').disabled, 'revision 2 is shown');
  button(window, 'Approve revision 2').click();
  await until(async () => (await controller.snapshot()).reviews[0].state === 'approved' && /Demo decision/.test(textOf(window)), 'the approval is recorded');
  const approved = (await controller.snapshot()).reviews[0];
  assert.equal(calls.at(-1)[1].expectedHash, approved.evidenceHash);
  assert.notEqual(approved.evidenceHash, before.evidenceHash);
  assert.match(window.document.body.textContent, /Demo decision/);
});

test('usage view shows recorded counters and labels the unknowns', { skip }, async (t) => {
  const { window } = await mounted(t);
  button(window, 'Usage & routes').click();
  await until(() => /Recorded usage/.test(textOf(window)), 'the usage view renders');
  const text = window.document.body.textContent;
  assert.match(text, /Recorded usage/);
  assert.match(text, /\$1\.84/);
  assert.match(text, /not bills/);
  assert.match(text, /Configured versus verified/);
  assert.match(text, /Host action only/);
  assert.ok(window.document.querySelectorAll('.unknown').length > 0, 'missing counters render as unknown, not zero');
});

test('native styling: neutral stylesheet, quiet demo note, details survive polls', { skip }, async (t) => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../src/ui/panel.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /text-transform:\s*uppercase|dashed|#6a4fd0|#a996ff|violet/i, 'no eyebrows, dashed boxes, or violet accent');
  assert.match(css, /--color-ring-primary/, 'focus uses the host ring token');

  const { window, panel } = await mounted(t);
  assert.equal(window.document.querySelectorAll('.strip.demo').length, 1, 'one demo note');
  const details = window.document.querySelector('details.disclosure');
  assert.ok(details && !details.open, 'technical details start collapsed');
  const toggled = new Promise((resolve) => details.addEventListener('toggle', resolve, { once: true }));
  details.open = true;
  await toggled;
  await panel.refresh();
  assert.ok(window.document.querySelector('details.disclosure').open, 'an open disclosure stays open after a refresh');

  button(window, 'Review').click();
  await until(() => window.document.querySelector('.bullets li'), 'checks render as plain bullets');
  assert.equal(window.document.querySelectorAll('input[type="checkbox"]').length, 0);
});

test('controller text is rendered as text, never as HTML', { skip }, async (t) => {
  const window = await dom(t);
  const { mountPanel } = await import('../src/ui/panel.mjs');
  const hostile = '<img src=x onerror="globalThis.pwned=1">';
  const snapshot = {
    schemaVersion: 1, provenance: 'real', generatedAt: new Date().toISOString(), launchEnabled: false,
    workspaces: [{ id: 'w', label: hostile }], routes: [], phases: [{ name: 'build', runs: ['r'] }],
    runs: [{
      id: 'r', workspaceId: 'w', label: hostile, origin: 'observed', owned: false, state: 'completed', phase: 'build', mode: 'solo', toolProfile: 'files',
      failureKind: null, errors: [hostile], model: 'claude-opus-5-5', startedAt: null, endedAt: null,
      timing: { elapsedMs: null, elapsedBasis: 'unknown', activeMs: null, activeBasis: 'not reported' },
      usage: { models: [], note: '' }, agents: [], workers: [], hostRequests: [],
      activity: [{ at: new Date().toISOString(), type: 'activity.reported', text: hostile }],
      actions: { cancel: { allowed: false, reason: hostile }, resume: { allowed: false, reason: hostile } },
    }],
    profiles: [], reviews: [], coverage: hostile,
  };
  const transport = { kind: 'http', pollMs: 60_000, state: async () => snapshot };
  const panel = mountPanel(window.document.getElementById('app'), transport);
  t.after(() => panel.stop());
  panel.start();
  await until(() => button(window, 'Details'), 'activity view renders');
  button(window, 'Details').click();
  await until(() => window.document.querySelector('.row'), 'the hostile snapshot renders');
  assert.equal(window.document.querySelectorAll('img').length, 0);
  assert.ok(window.document.body.textContent.includes(hostile));
  assert.equal(globalThis.pwned, undefined);
});

test('unconfigured and disconnected states are explicit', { skip }, async (t) => {
  const window = await dom(t);
  const { mountPanel } = await import('../src/ui/panel.mjs');
  let fail = false;
  const transport = {
    kind: 'mcp', pollMs: 60_000,
    state: async () => {
      if (fail) throw new Error('host closed the channel');
      return { schemaVersion: 1, provenance: 'unconfigured', configPath: '~/.codex/crack/panel.json', problems: ['No readable panel configuration.'] };
    },
    useDemo: async () => {},
  };
  const panel = mountPanel(window.document.getElementById('app'), transport);
  t.after(() => panel.stop());
  panel.start();
  await until(() => /Keep Codex in charge/.test(textOf(window)), 'the unconfigured state renders');
  assert.ok(button(window, 'Explore an example'));
  fail = true;
  await panel.refresh();
  assert.match(window.document.body.textContent, /Disconnected/);
  assert.match(window.document.body.textContent, /host closed the channel/);
  assert.ok(button(window, 'Retry'));
});

test('the bundled MCP App document executes and renders before the host connects', { skip }, async (t) => {
  const { JSDOM, VirtualConsole } = await import('jsdom');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { PLUGIN_ROOT } = await import('./fixtures.mjs');
  const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'server', 'app.html'), 'utf8');
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', (error) => { if (!/Not implemented: Window's scrollTo/.test(error.message)) errors.push(error.message); });
  const window = new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: console }).window;
  t.after(() => window.close());
  await until(() => /Connecting/.test(window.document.getElementById('app').textContent), 'the bundled app renders');
  assert.deepEqual(errors, []);
  assert.match(window.document.getElementById('app').textContent, /Codex on Crack[\s\S]*Connecting/);
});


test('phase selection, review shortcut and activity filters follow recorded data', { skip }, async (t) => {
  const { window } = await mounted(t);
  const phase = window.document.querySelector('.phase-step.completed');
  phase.click();
  assert.match(window.document.querySelector('[aria-label="Selected run"]').textContent, /Design lead/);
  button(window, 'Tools').click();
  const tools = [...window.document.querySelectorAll('.event-text')].map(n=>n.textContent);
  assert.ok(tools.length > 0);
  assert.ok(tools.every(text=>/started|finished/.test(text)));
  button(window, 'Lifecycle').click();
  assert.ok([...window.document.querySelectorAll('.event-text')].every(n=>!tools.includes(n.textContent)));
  window.document.querySelector('.attention-link').click();
  assert.ok(window.document.querySelector('.review'));
  await until(()=>[...window.document.querySelectorAll('img[data-image]')].every(img=>img.getAttribute('src')?.startsWith('data:')), 'review evidence finishes loading');
  assert.match(window.document.querySelector('.question-item[aria-pressed="true"]').textContent, /Dashboard layout/);
});

test('missing output counters stay unknown in the run summary', { skip }, async (t) => {
  const { window, controller, panel } = await mounted(t);
  const snapshot = await controller.snapshot();
  snapshot.runs.forEach(r=>r.usage.models.forEach(m=>{m.outputTokens=null;}));
  panel.show(snapshot);
  assert.match(window.document.querySelectorAll('.metric-value')[1].textContent, /Not reported/);
  assert.ok(window.document.querySelector('.strip.demo'));
});


test('first-run connection request previews the message and sends only on confirmation', { skip }, async (t) => {
  const window = await dom(t);
  const { mountPanel } = await import('../src/ui/panel.mjs');
  const messages = [];
  const panel = mountPanel(window.document.getElementById('app'), {
    kind:'mcp', pollMs:60_000,
    state:async()=>({provenance:'unconfigured',problems:[]}),
    host:{canDiscuss:()=>true,canShareContext:()=>false,displayToggle:()=>null,discuss:async text=>messages.push(text)},
    useDemo:async()=>{},
  });
  t.after(()=>panel.stop());panel.start();
  await until(()=>button(window,'Connect this project'),'connection action appears');
  button(window,'Connect this project').click();
  const preview = window.document.querySelector('dialog .message').textContent;
  assert.match(preview,/Preserve existing registrations/);
  assert.equal(messages.length,0);
  button(window,'Send message').click();
  await until(()=>messages.length===1,'confirmed connection request is sent');
  assert.equal(messages[0],preview);
  await until(()=>!window.document.querySelector('dialog'),'dialog closes');
  await new Promise(resolve=>setTimeout(resolve,10));
});

test('demo entrypoint sets the transport mode before the next refresh', { skip }, async (t) => {
  const window=await dom(t);
  const {mountPanel}=await import('../src/ui/panel.mjs');
  const demo=createDemo();t.after(()=>demo.cleanup());
  const controller=new PanelController({config:demo.config,provenance:'demo',demo});
  let demoMode=false;
  const panel=mountPanel(window.document.getElementById('app'),{
    kind:'mcp',pollMs:60_000,
    useDemo:async on=>{demoMode=on;},
    state:async()=>demoMode?controller.snapshot():{provenance:'unconfigured',problems:[]},
  });
  t.after(()=>panel.stop());
  panel.show(await controller.snapshot());
  assert.equal(demoMode,true);
  await panel.refresh();
  assert.ok(window.document.querySelector('.example-tag'));
});

test('visual inbox sends asynchronous feedback with no comparison slider', {skip},async t=>{
 const {window,calls,controller}=await mounted(t);button(window,'Review').click();
 assert.equal(window.document.querySelector('[aria-label="Actual image opacity"]'),null);
 assert.equal(window.document.querySelector('[aria-label="Comparison mode"]'),null);
 const input=window.document.querySelector('textarea');input.value='Keep the typography; soften the color.';input.dispatchEvent(new window.Event('input',{bubbles:true}));
 button(window,'Send feedback').click();await until(()=>calls.length===1&&!button(window,'Send feedback').disabled,'feedback saved');
 assert.equal(calls[0][1].decision,'feedback');assert.equal((await controller.snapshot()).reviews[0].approvedBy,null);assert.match(textOf(window),/without interrupting/);
});

test('one project destination contains its runs and review queue', {skip},async t=>{
 const {window,panel,controller}=await mounted(t);const s=await controller.snapshot();
 s.workspaces=[{id:'sample-project',label:'Sample project'},{id:'other',label:'Other project'}];
 s.runs.forEach(r=>r.workspaceId='sample-project');s.reviews.forEach(r=>r.workspaceId='sample-project');
 panel.show(s);
 const tab=window.document.querySelector('[data-key="project-sample-project"]');assert.ok(tab);tab.click();
 assert.equal(window.document.querySelectorAll('[data-key="project-sample-project"]').length,1);
 assert.match(window.document.querySelector('.sidebar').textContent,/Design lead/);assert.match(window.document.querySelector('.sidebar').textContent,/Implementation lead/);
 window.document.querySelector('[data-key="project-other"]').click();assert.match(window.document.querySelector('.detail').textContent,/No runs yet/);
});


test('workspace navigation scopes review badges, usage, routes and survives refresh', { skip }, async (t) => {
  const {window,controller,panel}=await mounted(t);
  const s=await controller.snapshot();
  s.workspaces=[{id:'sample-project',label:'Sample project'},{id:'other',label:'Other'}];
  s.runs.forEach(r=>r.workspaceId='sample-project');
  s.reviews.forEach(r=>r.workspaceId='sample-project');
  s.workspaceRoutes={'sample-project':s.routes,other:[]};
  panel.show(s);
  const doc=window.document;
  const workspaceNav=doc.querySelector('.project-tabs');
  assert.ok(workspaceNav.compareDocumentPosition(doc.querySelector('.tabs')) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(doc.querySelector('[data-key="project-all"]'),null);
  assert.equal(doc.querySelector('[data-key="project-sample-project"]').getAttribute('aria-pressed'),'true');
  const count=s.reviews.filter(r=>r.state==='ready_for_review').length;
  assert.equal(doc.querySelector('[data-key="tab-review"] .count')?.textContent,String(count));
  doc.querySelector('[data-key="project-other"]').click();
  assert.equal(doc.querySelector('[data-key="tab-review"] .count'),null);
  doc.querySelector('[data-key="tab-review"]').click();
  assert.equal(doc.querySelectorAll('.question-item').length,0);
  doc.querySelector('[data-key="tab-usage"]').click();
  assert.equal(doc.querySelectorAll('.routes tbody tr').length,0);
  for(const r of s.runs)assert.ok(!doc.querySelector('.usage').textContent.includes(r.label));
  panel.show(s);
  assert.equal(doc.querySelector('[data-key="project-other"]').getAttribute('aria-pressed'),'true');
  doc.querySelector('[data-key="project-sample-project"]').click();
  assert.equal(doc.querySelectorAll('.routes tbody tr').length,s.routes.length);
});

test('a worker result needs lead review and metrics are optional', { skip }, async t => {
  const { window, panel } = await mounted(t);
  panel.navigate({view:'overview',runId:'implementation-lead'});
  const focus = window.document.querySelector('.handoff-focus');
  assert.match(focus.textContent, /Worker result received/);
  assert.match(focus.textContent, /diff, file scope and test results/);
  const details = window.document.querySelector('.run-numbers');
  assert.equal(details.open, false);
  details.querySelector('summary').click();
  assert.equal(details.open, true);
  assert.match(details.textContent, /tokens/i);
  assert.equal(button(window, 'Ask Codex to review'), undefined);
});

test('visual review opens the matching question without deciding it', { skip }, async t => {
  const { window, controller, panel, calls } = await mounted(t);
  const s = await controller.snapshot();
  const ready = s.reviews.find(r => r.state === 'ready_for_review');
  panel.show(s, { selection: { kind: 'run', id: ready.run } });
  assert.ok(window.document.querySelector('.handoff-focus').textContent.includes(ready.title));
  panel.fail('Offline');
  assert.equal(button(window, 'Review design'), undefined);
  await panel.refresh();
  button(window, 'Review design').click();
  await until(() => window.document.querySelectorAll('img[data-image][src^="data:"]').length === 2, 'both review images load');
  assert.ok(window.document.querySelector('.review').textContent.includes(ready.title));
  assert.deepEqual(calls, []);
});

test('a rejected worker takes priority and chat requires a confirmed, scoped message', { skip }, async t => {
  const window = await dom(t);
  const demo = createDemo();
  t.after(() => demo.cleanup());
  const controller = new PanelController({ config: demo.config, provenance: 'demo', demo });
  const s = await controller.snapshot();
  s.provenance = 'local';
  s.readOnly = false;
  const run = s.runs.find(r => r.workers.length);
  run.workers[0].status = 'rejected';
  run.label = 'UNTRUSTED_LABEL';
  s.reviews.find(r => r.state === 'ready_for_review').run = run.id;
  const sent = [];
  const { mountPanel } = await import('../src/ui/panel.mjs');
  const panel = mountPanel(window.document.getElementById('app'), {
    ...fakeTransport(controller, []), state: async () => s,
    host: { canDiscuss: () => true, canShareContext: () => false,
      displayToggle: () => null, discuss: async msg => sent.push(msg) },
  });
  t.after(() => panel.stop());
  panel.show(s, { selection: { kind: 'run', id: run.id } });
  assert.match(window.document.querySelector('.handoff-focus').textContent, /Inspect before retrying/);
  assert.equal(button(window, 'Review design'), undefined);
  button(window, 'Ask Codex to review').click();
  window.document.querySelector('dialog button').click();
  assert.deepEqual(sent, []);
  button(window, 'Ask Codex to review').click();
  const preview = window.document.querySelector('dialog .message').textContent;
  assert.ok(preview.includes(JSON.stringify(run.id)));
  assert.doesNotMatch(preview, /UNTRUSTED_LABEL/);
  assert.match(preview, /Do not edit/);
  button(window, 'Send message').click();
  await until(() => sent.length === 1, 'message sent after confirmation');
  assert.deepEqual(sent, [preview]);
  await settle();
  panel.show({ ...s, readOnly: true });
  assert.equal(button(window, 'Ask Codex to review'), undefined);
});

test('overview shows assignments, account windows and a scoped results drilldown', {skip}, async t => {
  const {window, controller, panel} = await mounted(t);
  const doc = window.document;
  assert.match(doc.querySelector('.dispatch').textContent,/Astra 6.3.*stack on mobile/);
  assert.deepEqual([...doc.querySelectorAll('[role=meter]')].map(m=>m.getAttribute('aria-valuenow')),['16','38']);
  button(window,'Week').click();
  button(window,'Usage & routes').click();
  assert.match(doc.querySelector('.limits').textContent,/46% → 47%/);
  assert.match(doc.querySelector('.limits').textContent,/20% → 21%/);
  const s = await controller.snapshot();
  s.generatedAt = new Date(Date.parse(s.generatedAt)+8*86400000).toISOString();
  panel.show(s);
  assert.equal(doc.querySelectorAll('[role=meter]').length,0);
  assert.match(doc.querySelector('.limits').textContent,/Window ended/);
  button(window,'Results').click();
  assert.match(doc.querySelector('.results').textContent,/Flash 4.1.*1 of 3/);
  doc.querySelector('[data-key="result-implementation-lead"]').click();
  assert.match(doc.querySelector('.handoff-focus').textContent,/Worker result received/);
});

test('setup draft is inert in demo and changes only the copyable request', {skip}, async t => {
  const {window,calls} = await mounted(t);
  button(window,'Setup').click();
  for (const mode of ['Auto','Off','Ask']) {
    button(window,mode).click();
    assert.ok(window.document.querySelector('.review-prompt').textContent.includes(mode+' mode'));
  }
  assert.equal(button(window,'Preview setup in Codex'), undefined);
  assert.deepEqual(calls,[]);
});

test('activity opens quietly, pauses motion and exposes assignment details on demand', {skip}, async t => {
  const {window, panel, controller, calls} = await mounted(t);
  const doc = window.document;
  doc.querySelector('[data-key="focus"]').click();
  assert.equal(doc.querySelector('.tabs'), null);
  assert.equal(doc.querySelectorAll('.signal').length, 1);
  assert.equal(doc.querySelector('.job-caption'), null);
  doc.querySelector('.orb-job').click();
  assert.match(doc.querySelector('.job-caption').textContent, /stack on mobile/);
  doc.querySelector('.motion-toggle').click();
  assert.equal(doc.querySelectorAll('.flowing').length, 0);
  doc.querySelector('.motion-toggle').click();
  const snapshot = await controller.snapshot();
  snapshot.runs[0].errors = ['Interrupted'];
  panel.show(snapshot);
  assert.equal(doc.querySelector('.signal'), null);
  assert.match(doc.querySelector('.lane-status').textContent, /Check this run/);
  panel.fail('Connection lost');
  assert.equal(doc.querySelector('.focus-review'), null);
  assert.doesNotMatch(doc.querySelector('.focus-usage').textContent, /%/);
  assert.deepEqual(calls, []);
});

test('all builds expose each assignment without pagination', {skip}, async t => {
  const {window, controller, panel} = await mounted(t);
  const doc = window.document;
  const s = await controller.snapshot();
  const run = s.runs[0];
  const child = run.agents.find(a=>!a.isSource);
  run.agents = [run.agents.find(a=>a.isSource), ...Array.from({length:65}, (_,i)=>({
    ...child, id:'child-'+i, title:'Worker '+i, assignment:'Task '+i,
  }))];
  panel.show(s);
  doc.querySelector('[data-key="focus"]').click();
  const lanes = doc.querySelectorAll('.build-lane');
  assert.equal(lanes.length,s.runs.length);
  assert.equal(lanes[0].querySelectorAll('.orb-job').length,65);
  lanes[0].querySelectorAll('.orb-job')[64].click();
  assert.ok(doc.querySelector('.build-lane .job-caption').textContent.includes('Task 64'));
  assert.equal(button(window,'More workers'),undefined);
});

test('handoffs preview the selected workspace and refuse changed routes or a lost connection', {skip}, async t => {
  const window = await dom(t);
  const demo = createDemo();
  t.after(()=>demo.cleanup());
  const controller = new PanelController({config:demo.config,provenance:'demo',demo});
  const s = await controller.snapshot();
  s.provenance = 'real';
  const sent = [];
  const {mountPanel} = await import('../src/ui/panel.mjs');
  const panel = mountPanel(window.document.getElementById('app'), {
    ...fakeTransport(controller,[]),state:async()=>s,
    host:{canDiscuss:()=>true,canShareContext:()=>false,displayToggle:()=>null,discuss:async message=>sent.push(message)},
  });
  t.after(()=>panel.stop());
  const doc = window.document;
  const run = s.runs[0];
  run.label = 'PRIVATE_BUILD_LABEL';
  const other = structuredClone(run);
  other.id='second';
  other.workspaceId='extra';
  other.label='Other';
  s.runs.push(other);
  s.workspaces.push({id:'extra',label:'Extra'});
  s.workspaceRoutes.extra = structuredClone(s.workspaceRoutes.demo);
  panel.show(s);
  const start = () => doc.querySelector('[data-build="second"] .assign').click();
  start();
  const preview = doc.querySelector('dialog .message').textContent;
  assert.match(preview,/"extra".*"second"/);
  assert.doesNotMatch(preview,/PRIVATE_BUILD_LABEL/);
  s.workspaceRoutes.extra[0].model = 'changed';
  button(window,'Send to Codex').click();
  start();
  panel.fail('Unavailable');
  button(window,'Send to Codex').click();
  assert.deepEqual(sent,[]);
  panel.show(s);
  start();
  const expected = doc.querySelector('dialog .message').textContent;
  button(window,'Send to Codex').click();
  await until(()=>sent.length===1,'confirmed preview sent');
  assert.deepEqual(sent,[expected]);
  await settle();
});

test('registered child sessions stay in their build and nested workers remain visible', {skip}, async t=>{
  const {window,controller,panel}=await mounted(t);
  const s=await controller.snapshot();
  const root=s.runs[0], first=root.agents.find(a=>!a.isSource);
  const child={...root,id:'nested',agents:[{...first,isSource:true},{...first,id:'grandchild',parent:first.id,title:'Nested task'}]};
  s.runs=[child,root];
  panel.show(s);
  window.document.querySelector('[data-key="focus"]').click();
  assert.equal(window.document.querySelectorAll('.build-lane').length,1);
  assert.equal(window.document.querySelectorAll('.orb-job').length,3);
  assert.match(window.document.querySelector('.workers').textContent,/Nested task/);
});

test('activity distinguishes pending decisions, idle, stale, failures and disconnection', {skip}, async t=>{
  const {window,controller,panel}=await mounted(t);
  const s=await controller.snapshot();
  const run=s.runs[0], root=run.agents.find(a=>a.isSource);
  const doc=window.document;
  doc.querySelector('[data-key="focus"]').click();
  const tone=()=>doc.querySelector('.build-lane').dataset.tone;
  root.last=s.generatedAt;
  panel.show(s);
  assert.equal(tone(),'active');
  run.state='idle';panel.show(s);
  assert.equal(tone(),'idle');
  root.last=new Date(Date.parse(s.generatedAt)-601000).toISOString();panel.show(s);
  assert.equal(tone(),'unknown');
  const review=s.reviews.find(r=>r.state==='ready_for_review');
  review.run=run.id;panel.show(s);
  assert.equal(tone(),'waiting');
  run.errors=['error'];panel.show(s);
  assert.equal(tone(),'blocked');
  panel.fail('lost');
  assert.equal(tone(),'unknown');
});

test('coordinator requests bind to one idle source, require confirmation and reject stale targets', {skip}, async t=>{
  const window=await dom(t),doc=window.document;
  const demo=createDemo();t.after(()=>demo.cleanup());
  const controller=new PanelController({config:demo.config,provenance:'demo',demo});
  const s=await controller.snapshot(), run=s.runs[0], sent=[];
  run.state='idle';s.provenance='real';
  const root=run.agents.find(a=>a.isSource);
  root.last=s.generatedAt;
  let fresh=s,hostFailure=false;
  const {mountPanel}=await import('../src/ui/panel.mjs');
  const panel=mountPanel(doc.getElementById('app'),{
    ...fakeTransport(controller,[]),kind:'mcp',state:async()=>fresh,
    relay:async({action,digest})=>{run.relay=action==='dismiss'?null:{digest,state:action==='reserve'?'unknown':'requested'};},
    host:{canDiscuss:()=>true,canShareContext:()=>false,displayToggle:()=>null,discuss:async message=>{sent.push(message);if(hostFailure)throw Error("Connection lost");}},
  });
  t.after(()=>panel.stop());
  panel.show(s);
  function compose(){
    doc.querySelector('.direct').click();
    const input=doc.querySelector('dialog textarea');
    assert.ok(doc.querySelector('dialog .primary').disabled);
    input.value='Report test results';
    input.dispatchEvent(new window.Event('input'));
    return doc.querySelector('dialog .message').textContent;
  }
  compose();
  doc.querySelector('dialog button').click();
  compose();
  panel.show({...s,runs:[]});
  doc.querySelector('dialog .primary').click();
  assert.deepEqual(sent,[]);
  panel.show(s);
  compose();
  const input=doc.querySelector('dialog textarea');
  input.value='"'.repeat(500);input.dispatchEvent(new window.Event('input'));
  assert.ok(doc.querySelector('dialog .primary').disabled);
  doc.querySelector('dialog button').click();
  compose();
  panel.show({...s,runs:[...s.runs,{...run,id:'other-registration'}]});
  doc.querySelector('dialog .primary').click();
  assert.deepEqual(sent,[]);
  panel.show(s);
  compose();
  fresh={...s,runs:[{...run,state:'running-observed'}]};
  doc.querySelector('dialog .primary').click();
  await until(()=>doc.querySelector('.toast')?.textContent.includes('Target changed') && !doc.querySelector('.direct')?.disabled,'fresh snapshot blocked dispatch');
  await settle();
  assert.deepEqual(sent,[]);
  fresh=s;
  panel.show(s);
  const preview=compose();
  assert.ok(preview.includes(root.id.slice(8)));
  assert.ok(!preview.includes(run.label));
  doc.querySelector('dialog .primary').click();
  await until(()=>sent.length===1,'request reached host');
  assert.deepEqual(sent,[preview]);
  await settle();
  const message=JSON.parse(preview.split('including the tag: ')[1]);
  assert.match(message,/^\[relay:[0-9a-f]{32}\] Report test results$/);
  const {createHash}=await import('node:crypto');
  const digest=createHash('sha256').update(message).digest('hex');
  const receipt=()=>doc.querySelector('.relay')?.textContent;
  assert.equal(receipt(),'Awaiting delivery');
  assert.equal(doc.querySelector('.direct').textContent,'Review…');
  run.relayReceipts=[{digest:'other',state:'replied'}];panel.show(s);
  assert.equal(receipt(),'Awaiting delivery');
  run.relayReceipts=[{digest,state:'received'}];panel.show(s);
  assert.equal(receipt(),'Received by thread');
  doc.querySelector('.tracked-filter').click();
  assert.equal(doc.querySelectorAll('.build-lane').length,1);
  assert.equal(doc.querySelector('.board-title h2').textContent,'Tracked requests');
  doc.querySelector('.tracked-filter').click();
  run.relayReceipts=[{digest,state:'replied'}];panel.show(s);
  assert.equal(receipt(),'Reply recorded');
  assert.equal(doc.querySelector('.direct').textContent,'Direct…');
  assert.equal(sent.length,1);
  hostFailure=true;
  compose();
  doc.querySelector('dialog .primary').click();
  await until(()=>sent.length===2 && receipt()==='Delivery unknown','uncertain sends stay locked');
  assert.equal(doc.querySelector('.direct').textContent,'Review…');
  assert.notEqual(sent[0],sent[1]);
  panel.show(s);
  assert.equal(sent.length,2);
  const another=doc.createElement('div');
  doc.body.append(another);
  const restored=mountPanel(another,{kind:'mcp',relay:async()=>assert.fail('must not send on reopen'),
    host:{canDiscuss:()=>true,canShareContext:()=>false,displayToggle:()=>null,discuss:async()=>assert.fail('unexpected send')}});
  t.after(()=>restored.stop());
  restored.show(structuredClone(s));
  assert.equal(another.querySelector('.relay').textContent,'Delivery unknown');
  assert.equal(another.querySelector('.direct').textContent,'Review…');
  another.remove();
  panel.show({...s,readOnly:true});
  assert.equal(doc.querySelector('.direct'),null);
});
