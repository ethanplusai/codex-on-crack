// Build panel renderer, shared by the localhost fallback and the MCP App.
//
// A transport supplies data and actions; this module only renders. Every
// string from the controller is inserted as text, never as HTML.
//
// transport = {
//   kind: 'http' | 'mcp', pollMs,
//   state(), artifact(reviewId, side, hash) -> url,
//   decide(body), launchPreview(profileId), launch(body), cancel(body),
//   resumePreview(runId), resume(body), demoRevise(body),
//   useDemo?(on)       // MCP only: switch to the separate demo controller
//   preferences?()     // MCP only: view preferences from the last state call
//   host?              // MCP only: capability-gated host features (host.mjs)
// }
//
// Without `host` (the localhost fallback, or a host that advertises nothing)
// the host-only controls are simply not rendered.

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    // CSSOM, not a style attribute: the localhost CSP blocks inline style attributes.
    else if (key === 'style') node.style.cssText = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// ---------------------------------------------------------------- formatting

const nf = new Intl.NumberFormat(undefined);
function tokens(n) {
  if (!Number.isSafeInteger(n)) return null;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return nf.format(n);
}
function duration(ms) {
  if (!Number.isFinite(ms)) return null;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
function clock(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
}
function ago(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}
const usd = (n) => (typeof n === 'number' && Number.isFinite(n) ? `$${n.toFixed(2)}` : null);
const title = (s) => String(s ?? '').replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const unknown = (text = 'unknown') => h('span', { class: 'unknown', text });

// Tones stay neutral except where the state itself is a warning or failure.
const RUN_STATE = {
  idle: ['Between turns', ''], observed: ['Observed', ''],
  completed: ['Completed', ''],
  timed_out: ['Timed out', 'bad'], cancelled: ['Cancelled', 'warn'],
  failed: ['Failed', 'bad'],
  running: ['Running', 'live'],
  'running-observed': ['Running · observed', 'live'],
  starting: ['Starting', 'live'],
  unavailable: ['Unavailable', 'warn'],
  unreadable: ['Unreadable · refused', 'bad'],
};
const REVIEW_STATE = {
  feedback_received: ['Feedback saved', 'ok'],
  awaiting_evidence: ['Awaiting evidence', ''],
  ready_for_review: ['Ready for your review', 'live'],
  changes_requested: ['Changes requested', 'warn'],
  approved: ['Approved', 'ok'],
};
const ROUTE_STATUS = {
  verified: ['Verified', 'ok'],
  unverified: ['Configured · unverified', ''],
  'available-unverified': ['Available · unverified', ''],
  unavailable: ['Unavailable', 'bad'],
  failed: ['Failed', 'bad'],
  'not-configured': ['Not configured', ''],
  'host-only': ['Host action only', ''],
  demo: ['Demo', ''],
};
const CHANNEL = {
  'local-ui': 'Local panel client (session token)',
  'mcp-app': 'Codex app view (host-recorded)',
  'demo-ui': 'Demo decision',
};
const GATE = { 'early-design': 'Early design gate', visual: 'Visual check', final: 'Final acceptance' };

const MODE = { solo: 'Solo lead', 'external-lead': 'Lead + native worker' };
const LIVE = new Set(['running', 'running-observed', 'starting']);

function dot(tone = '', pulse = false) {
  return h('span', { class: `dot ${tone} ${pulse ? 'pulse' : ''}`.trim(), 'aria-hidden': 'true' });
}
function dotFor(state) {
  return dot(RUN_STATE[state]?.[1] ?? '', LIVE.has(state));
}
// A state as a dot and plain text; colour only carries warning and failure.
function status(map, key) {
  const [label, tone] = map[key] ?? [title(key), ''];
  return h('span', { class: `status ${tone}`.trim() }, dot(tone, map === RUN_STATE && LIVE.has(key)), label);
}
// Inline items separated by a quiet middle dot.
function line(cls, ...items) {
  return h('div', { class: `line ${cls}`.trim() }, items.flat().filter((item) => item !== null && item !== undefined && item !== false && item !== '')
    .map((item) => (item instanceof Node ? item : h('span', { text: String(item) }))));
}
function section(label, aside, ...body) {
  return h('section', { class: 'section', 'aria-label': label },
    h('div', { class: 'section-head' }, h('h3', { text: label }), aside ? h('span', { class: 'aside', text: aside }) : null),
    ...body);
}

// Small local icons; no network fonts or image dependencies.
const ICONS = {
  layers: 'M3 7l9-4 9 4-9 4-9-4zm0 5l9 4 9-4M3 17l9 4 9-4',
  arrow: 'M5 12h14m-5-5l5 5-5 5',
  check: 'M5 12l4 4L19 6',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  code: 'M8 5l-6 7 6 7m8-14l6 7-6 7m-3-15l-2 16',
  activity: 'M2 12h4l3-8 6 16 3-8h4',
  review: 'M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9M8 12l3 3L21 3',
};
function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.5','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',class:`icon ${cls}`})) svg.setAttribute(key,value);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICONS[name] ?? ICONS.layers); svg.append(path); return svg;
}
function modelName(model) {
  return ({'gpt-6.3-astra':'Astra 6.3','gpt-6-astra':'Astra', 'gpt-6-sol':'Sol 6', 'claude-opus-5-5':'Opus 5.5', 'deepseek/deepseek-v4.1-flash':'Flash 4.1'})[model] ?? model ?? 'Not reported';
}

// ---------------------------------------------------------------- app

export function mountPanel(root, transport) {
  const ui = {
    snapshot: null,
    signature: '',
    view: 'overview',
    focus: true,
    runId: null,
    reviewId: null,
    projectId: null,
    reviewFilter: 'waiting',
    compare: 'side',
    overlay: 50,
    connection: 'connecting',
    lastOk: null,
    error: null,
    trackedOnly: false,
    drafts: new Map(),
    images: new Map(),
    imageNodes: new Map(),
    failedImages: new Set(),
    open: new Set(),
    toast: null,
    timer: null,
    busy: false,
    // View preferences (defaults until the host's settings arrive), and what
    // the user has chosen in this view, which preferences never override.
    prefs: { defaultView: 'overview', showCompletedRuns: true, compareMode: 'side-by-side' },
    prefsSeen: false,
    showCompleted: null,
    touched: { view: false, compare: false },
    pendingRoute: null,
    activityFilter: 'all',
    activityLimit: 12,
  };
  const host = transport.host ?? null;

  function applyPreferences(prefs) {
    if (!prefs || typeof prefs !== 'object') return false;
    const next = {
      defaultView: ['overview', 'review', 'usage'].includes(prefs.defaultView) ? prefs.defaultView : ui.prefs.defaultView,
      showCompletedRuns: typeof prefs.showCompletedRuns === 'boolean' ? prefs.showCompletedRuns : ui.prefs.showCompletedRuns,
      compareMode: ['side-by-side', 'overlay'].includes(prefs.compareMode) ? prefs.compareMode : ui.prefs.compareMode,
    };
    // The default view applies once, when the first preferences arrive; a
    // later settings change never moves an open view.
    const first = !ui.prefsSeen;
    ui.prefsSeen = true;
    if (first && !ui.touched.view) ui.view = next.defaultView;
    if (JSON.stringify(next) === JSON.stringify(ui.prefs)) return first;
    ui.prefs = next;
    if (!ui.touched.compare) ui.compare = next.compareMode === 'overlay' ? 'overlay' : 'side';
    return true;
  }

  // Select a registered run or review (from an entrypoint argument, a deep
  // link, or a click). Unregistered ids select nothing and say so; nothing
  // here starts an action.
  function navigate(route) {
    if (!route) return false;
    if (!ui.snapshot || ui.snapshot.provenance === 'unconfigured') {
      if (!ui.snapshot) ui.pendingRoute = route;
      return false;
    }
    const s = ui.snapshot;
    if (route.runId && !s.runs.some((r) => r.id === route.runId)) {
      toast('The linked run is not registered in this panel.');
      return false;
    }
    if (route.reviewId && !s.reviews.some((r) => r.id === route.reviewId)) {
      toast('The linked review is not registered in this panel.');
      return false;
    }
    if (['overview', 'review', 'usage'].includes(route.view)) ui.view = route.view;
    if (route.runId) {ui.runId = route.runId;ui.projectId=s.runs.find(r=>r.id===route.runId)?.workspaceId??null;}
    if (route.reviewId) {ui.reviewId = route.reviewId;ui.projectId=s.reviews.find(r=>r.id===route.reviewId)?.workspaceId??null;ui.reviewFilter='all';}
    ui.focus = false;
    ui.touched.view = true;
    render();
    return true;
  }
  function flushPendingRoute() {
    const pending = ui.pendingRoute;
    ui.pendingRoute = null;
    if (pending) navigate(pending);
  }

  // An explicit click on a run or review shares its bounded facts with the
  // host when the host accepts model context. Failures are not the user's
  // problem and change nothing in the view.
  function choose(kind, id) {
    if (kind === 'run') { ui.runId = id; ui.activityLimit = 12; }
    else ui.reviewId = id;
    render();
    if (host?.canShareContext()) Promise.resolve().then(() => host.shareSelection(ui.snapshot, { kind, id })).catch(() => {});
  }

  function toast(message, tone = '') {
    ui.toast = { message, tone };
    renderToast();
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { ui.toast = null; renderToast(); }, 5200);
  }
  function renderToast() {
    document.querySelector('.toast')?.remove();
    if (ui.toast) document.body.append(h('div', { class: `toast ${ui.toast.tone}`, role: 'status', text: ui.toast.message }));
  }

  async function refresh({ force = false } = {}) {
    try {
      const next = await transport.state();
      const reconnected = ui.connection === 'lost';
      ui.connection = 'live';
      ui.lastOk = new Date();
      ui.error = null;
      const prefsChanged = applyPreferences(transport.preferences?.());
      // Age out idle targets even when the source stops emitting events.
      const signature = JSON.stringify({ ...next, generatedAt: null, staleSources:next.runs?.map(r=>{
        const age=Date.parse(next.generatedAt)-Date.parse(r.agents.find(a=>a.isSource)?.last);
        return age>=0 && age<=600000;
      }) });
      if (force || reconnected || prefsChanged || Date.now() >= ui.nextReset || signature !== ui.signature) {
        ui.snapshot = next;
        ui.signature = signature;
        render();
        flushPendingRoute();
      } else {
        renderConnection();
      }
    } catch (error) {
      ui.connection = 'lost';
      ui.error = error?.message ?? 'Connection lost.';
      render();
    }
  }

  function schedule() {
    clearTimeout(ui.timer);
    if (ui.stopped) return;
    ui.timer = setTimeout(async () => {
      if (document.visibilityState !== 'hidden') await refresh();
      schedule();
    }, transport.pollMs ?? 2500);
  }

  async function act(fn, success) {
    if (ui.busy) return null;
    ui.busy = true;
    render();
    try {
      const result = await fn();
      if (success) toast(typeof success === 'function' ? success(result) : success);
      await refresh({ force: true });
      return result;
    } catch (error) {
      toast(error?.message ?? 'The action failed.', 'bad');
      if (['stale_evidence','relay_changed','relay_unsafe'].includes(error?.code)) await refresh({ force: true });
      return null;
    } finally {
      ui.busy = false;
      render();
    }
  }

  // Preserve focus and caret across re-renders so a poll never eats typing.
  function render() {
    const active = document.activeElement;
    const key = active?.dataset?.key ?? null;
    const selection = key && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = window.scrollY;
    const next = view();
    // Keep the scene running through polls that only update elapsed time.
    const previous = root.querySelector('.focus-view');
    if (previous && root.firstElementChild.isEqualNode(next)) return;
    root.replaceChildren(next);
    if (key) {
      const again = root.querySelector(`[data-key="${CSS.escape(key)}"]`);
      if (again) {
        again.focus({ preventScroll: true });
        if (selection && 'setSelectionRange' in again) again.setSelectionRange(...selection);
      }
    }
    window.scrollTo(0, scroll);
    loadImages();
  }
  function renderConnection() {
    const node = root.querySelector('.conn');
    if (node) {
      node.className = `conn ${ui.connection}`;
      node.textContent = connectionText();
    }
  }
  function connectionText() {
    if (transport.kind === 'replay') return 'Recorded · offline';
    if (ui.connection === 'live') {
      if (ui.snapshot?.provenance === 'demo') return transport.kind === 'mcp' ? 'Example · Codex' : 'Example · localhost';
      return transport.kind === 'mcp' ? 'Connected via Codex' : 'Connected · localhost';
    }
    if (ui.connection === 'lost') return 'Disconnected';
    return 'Connecting…';
  }

  // ---------------------------------------------------------------- views

  // A native <details>; its open state survives re-renders and polls.
  function disclosure(key, summary, ...body) {
    const node = h('details', { class: key.startsWith('metrics-') ? 'disclosure run-numbers' : 'disclosure', open: ui.open.has(key) },
      h('summary', { dataset: { key: `details-${key}` }, text: summary }),
      h('div', { class: 'disclosure-body' }, ...body));
    node.addEventListener('toggle', () => { if (node.open) ui.open.add(key); else ui.open.delete(key); });
    return node;
  }
  function notes(entries) {
    return h('dl', { class: 'notes' }, entries.filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', {}, value))));
  }

  function view() {
    let s = ui.snapshot;
    ui.nextReset = Infinity;
    const shell = h('div', { class: 'shell' });
    shell.append(topbar(s));
    if (ui.connection === 'lost') {
      shell.append(h('div', { class: 'strip lost', role: 'alert' },
        h('span', { class: 'grow' }, h('strong', { text: 'Disconnected. ' }),
          ui.lastOk ? `Showing the last state from ${clock(ui.lastOk.toISOString())}. ` : '',
          ui.error ?? ''),
        h('button', { class: 'button small', onclick: () => refresh({ force: true }) }, 'Retry')));
    }
    if (!s) {
      shell.append(h('div', { class: 'loading' }, h('p', { class: 'muted', text: 'Connecting to the panel controller…' }),
        h('div', { class: 'skeleton', style: 'width:62%' }), h('div', { class: 'skeleton', style: 'width:40%' }), h('div', { class: 'skeleton', style: 'width:54%' })));
      return shell;
    }
    if (s.provenance === 'unconfigured') {
      shell.append(unconfigured(s));
      return shell;
    }
    const projects = projectTabs(s);
    if (ui.focus && ui.view === 'overview') {
      shell.querySelector('.topbar')?.remove();
      shell.append(focusView(s));
      return shell;
    }
    if (s.provenance === 'demo') {
      shell.append(h('div', { class: 'strip demo' },
        h('span', { class: 'grow' }, h('strong', { text: 'Demo data. ' }),
          'Explore an example build. No models are running and no usage is charged.'),
        transport.useDemo ? h('button', { class: 'button ghost small', onclick: () => switchDemo(false) }, 'Leave demo') : null));
    }
    shell.append(projects);
    s=projectScope(s,ui.projectId);
    shell.append(viewTabs(s));
    if (ui.view === 'review') shell.append(reviewView(s));
    else if (ui.view === 'usage') shell.append(usageView(s));
    else if (ui.view === 'results') shell.append(resultsView(s));
    else if (ui.view === 'setup') shell.append(setupView(s));
    else shell.append(overview(s));
    return shell;
  }

  function projectScope(s,id) {
    if(!id)return {...s,runs:[],reviews:[],phases:[],profiles:[],routes:[]};
    const label=s.workspaces.find(w=>w.id===id)?.label;
    const runs=s.runs.filter(r=>r.workspaceId===id||(!r.workspaceId&&r.workspace===label));
    return {...s,runs,routes:s.workspaceRoutes?.[id]??[],reviews:s.reviews.filter(r=>r.workspaceId===id),phases:s.phases.map(p=>({...p,runs:p.runs.filter(id=>runs.some(r=>r.id===id))})).filter(p=>p.runs.length),profiles:s.profiles.filter(p=>p.workspaceId?p.workspaceId===id:p.workspace===id||p.workspace===label)};
  }
  function projectTabs(s) {
    if(!s.workspaces.some(w=>w.id===ui.projectId)) {
      ui.projectId=s.runs.find(r=>r.id===ui.runId)?.workspaceId??s.reviews.find(r=>r.id===ui.reviewId)?.workspaceId??s.workspaces.find(w=>s.runs.some(r=>r.workspaceId===w.id)||s.reviews.some(r=>r.workspaceId===w.id))?.id??s.workspaces[0]?.id??null;
    }
    return h('nav',{class:'project-tabs','aria-label':'Workspaces'},s.workspaces.map(w=>{
      const waiting=s.reviews.filter(r=>(!w.id||r.workspaceId===w.id)&&r.state==='ready_for_review').length;
      return h('button',{class:'project-tab','aria-pressed':String(ui.projectId===w.id),dataset:{key:`project-${w.id??'all'}`},onclick:()=>{ui.projectId=w.id;ui.runId=null;ui.reviewId=null;render();}},w.label,waiting?h('span',{class:'count',text:String(waiting)}):null);
    }));
  }

  function topbar(s) {
    // Offered only when the host reports the current mode and allows another.
    const display = host?.displayToggle() ?? null;
    return h('header', { class: 'topbar' },
      h('div', { class: 'titlebar' },
        h('span', { class: 'mark', 'aria-hidden': 'true' }), h('h1', { text: 'Codex on Crack' }),
        s && s.provenance !== 'unconfigured' ? h('span', { class: 'sub', text: `${s.workspaces?.length??0} ${s.workspaces?.length===1?'project':'projects'}` }) : null,
        h('span', { class: 'spacer' }),
        s && s.provenance !== 'unconfigured' ? h('button',{class:'button small',dataset:{key:'focus'},
          onclick:()=>{ui.focus=true;ui.view='overview';ui.touched.view=true;render();}},'Activity') : null,
        transport.useDemo && s?.provenance !== 'demo' && s?.provenance !== 'unconfigured' ? h('button', {class:'button ghost small', onclick:()=>switchDemo(true)}, 'Explore demo') : null,
        h('span', { class: `conn ${ui.connection}`, role: 'status', text: connectionText() }),
        display ? h('button', {
          class: 'button ghost small display-mode', dataset: { key: 'display-mode' },
          onclick: () => host.requestDisplayMode(display.target).then(() => render(), () => toast('The host kept the current display mode.')),
        }, display.label) : null),
      );
  }

  function viewTabs(s) {
    const waiting = s?.reviews?.filter((r) => r.state === 'ready_for_review').length ?? 0;
    const tab = (id, label, extra = null) => h('button', {
      class: 'tab', role: 'tab', 'aria-label':id==='usage' ? label : null, 'aria-selected': String(ui.view === id), 'aria-pressed': String(ui.view === id),
      dataset: { key: `tab-${id}` }, onclick: () => { ui.focus = false; ui.view = id; ui.touched.view = true; render(); },
    }, id === 'usage' ? ['Usage', h('span',{class:'route-suffix',text:' & routes'})] : label, extra);
    return h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Workspace views' },
      tab('overview', 'Overview'),
      tab('review', 'Review', waiting ? h('span', { class: 'count', 'aria-label': `${waiting} waiting`, text: String(waiting) }) : null),
      tab('usage', 'Usage & routes'), tab('results', 'Results'), tab('setup', 'Setup'));
  }

  function unconfigured(s) {
    return h('div', { class: 'welcome' },
      h('div', {class:'welcome-symbol'}, icon('layers')),
      h('p', {class:'welcome-label', text:'Codex on Crack'}),
      h('h2', {text:'Keep Codex in charge.'}),
      h('p', {class:'welcome-copy', text:'See who owns the work, what came back and which decisions need you. Your conversation stays in Codex.'}),
      h('div', {class:'welcome-actions'},
        host?.canDiscuss() ? h('button', {class:'button primary',onclick:openConnect}, 'Connect this project',icon('arrow')) : null,
        transport.useDemo ? h('button', {class:`button ${host?.canDiscuss() ? '' : 'primary'}`, onclick:()=>switchDemo(true)}, 'Explore an example', icon('arrow')) : null,
        h('button', {class:'button', onclick:()=>refresh({force:true})}, 'Check connection')),
      h('div', {class:'welcome-steps'},
        [['01','Set the scope','Your lead defines the task and what needs to pass.'],['02','Follow the work','See which model is building and what it returns.'],['03','Check the result','Inspect changes with the lead and review designs here.']].map(([n,t,d])=>h('div', {}, h('span',{class:'step-number',text:n}),h('h3',{text:t}),h('p',{text:d})))),
      h('div', {class:'setup-note'}, icon('code'),h('div',{},
        h('strong',{text:(s.problems?.length ?? 0)>1 ? 'Reconnect your workspace' : 'Connect your first project'}),
        h('p',{text:'Ask Codex to connect this project to the build panel. Example data stays separate.'}),
        disclosure('setup-details','Connection details',
          s.configPath ? h('p',{},'Configuration: ',h('code',{text:s.configPath})) : null,
          ...(s.problems??[]).map(p=>h('p',{class:'small muted',text:p}))))));
  }

  function openConnect() {
    const text = 'Connect the project in this conversation to the build panel. Preserve existing registrations and keep launching disabled.';
    dialog({heading:'Connect this project in chat?',confirm:'Send message',
      body:[h('p',{class:'muted small',text:'The assistant will check this project and the panel configuration. This sends the following request to your conversation.'}),h('div',{class:'callout message',text})],
      onConfirm:()=>act(()=>host.discuss(text),'Sent to the conversation. Refresh after the configuration is ready.'),
    });
  }

  async function switchDemo(on) {
    await transport.useDemo(on);
    ui.runId = null;
    ui.reviewId = null;
    ui.focus = true;
    ui.view = 'overview';
    await refresh({ force: true });
  }

  // ---------------------------------------------------------------- overview

  // Completed runs follow the preference unless the user toggled them here.
  const showingCompleted = () => ui.showCompleted ?? ui.prefs.showCompletedRuns;
  const listed = (s) => s.runs.filter((r) => showingCompleted() || r.state !== 'completed' || r.id === ui.runId);

  function planHandoff(s, run) {
    if (!run) return;
    const routes = state => (state.workspaceRoutes?.[run.workspaceId] ?? []).filter(r =>
      r.configured && r.model && ['worker','lead','host'].includes(r.role) &&
      !['failed','unavailable','not-configured'].includes(r.status));
    const options = structuredClone(routes(s));
    const picker = h('select',{'aria-label':'Route'},options.map((r,i) =>
      h('option',{value:i,text:[r.label,modelName(r.model),r.route,r.status].join(' · ')})));
    const task = h('textarea',{rows:3,maxlength:600,placeholder:'What should this team do?', 'aria-label':'Assignment'});
    const preview = h('p',{class:'callout message review-prompt'});
    const canSend = s.provenance === 'real' && !s.readOnly && transport.kind !== 'replay' && host?.canDiscuss();
    function update() {
      const route = options[picker.selectedIndex];
      preview.textContent = 'Prepare a plan for registered project ' + JSON.stringify(run.workspaceId) +
        ', run ' + JSON.stringify(run.id) + '. ' +
        (route ? 'Check the '+route.role+' route for '+JSON.stringify(route.model)+' ('+route.route+'). ' : 'Identify available routes. ') +
        'Assignment: '+JSON.stringify(task.value.trim() || 'Review the current build and suggest the next step.') +
        ' Verify the workspace, scope and available subscription first. Wait for approval. Do not dispatch, edit files, change settings or incur charges.';
    }
    picker.addEventListener('change',update);
    task.addEventListener('input',update);
    update();
    dialog({heading:'Plan a handoff',body:[
      h('strong',{text:[run.workspace,run.label].filter(Boolean).join(' · ')}),
      options.length ? picker : null,task,
      h('p',{class:'muted small',text:canSend?'Preview for the current Codex chat':'Copy this plan request into Codex.'}),preview],
      confirm:canSend?'Send to Codex':'Close',onConfirm:()=>{
        if (!canSend) return;
        const current = ui.snapshot;
        const valid = current.provenance === 'real' && !current.readOnly && ui.connection === 'live' && host.canDiscuss() &&
          current.runs.some(r=>r.id===run.id && r.workspaceId===run.workspaceId) &&
          JSON.stringify(routes(current))===JSON.stringify(options);
        if (!valid) return toast('Build or route changed. Reopen the handoff.','bad');
        return act(()=>host.discuss(preview.textContent),'Plan requested in Codex.');
      }});
  }

  // A source fingerprint selects the target without publishing its thread id.
  // Only the current host conversation can resolve and verify that target.
  function relayState(run) {
    const pending=run.relay;
    if (!pending) return null;
    if (!pending.digest || ui.connection!=='live' || run.errors.length) return 'unknown';
    return run.relayReceipts?.find(r=>r.digest===pending.digest)?.state ?? pending.state;
  }
  function threadRequest(run, target) {
    const claude=run.provider==='claude';
    const app=claude?'Claude Code':'Codex';
    const tag=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
    const message=()=> '[relay:'+tag+'] '+task.value.trim();
    const canRequest = () => ui.connection === 'live' && ui.snapshot.provenance === 'real' &&
      !ui.snapshot.readOnly && transport.kind === 'mcp' && transport.relay && typeof globalThis.crypto?.subtle?.digest==='function' && host?.canDiscuss();
    const send = Boolean(canRequest());
    const task = h('textarea',{'aria-label':'Instruction',rows:3,maxlength:500,
      placeholder:'What should this thread do?'});
    const preview = h('p',{class:'callout message review-prompt'});
    function update() {
      preview.textContent = task.value.trim() ? 'Send this instruction once to the '+app+' thread whose ID has SHA-256 prefix ' +
        target.slice(8) + (claude?
        '. Match one registered Claude session in its original workspace. Verify it is stopped via claude agents --json. Use only the signed-in Claude Code subscription, no API or overage. Resume the exact session ID once. If access, identity, workspace, permissions or usage is uncertain, stop. ':
        '. Match the exact ID using the local Codex thread list. Recheck its state and identity first. ') +
        'If ambiguous, busy, waiting for input, archived, unavailable or this same chat, stop and ask me. ' +
        'Keep its settings. Verify its new turn and report the reply. Never retry an uncertain send. Send this exact string including the tag: ' +
        JSON.stringify(message()) : '';
      const tooLong=preview.textContent.length>1000;
      if (tooLong && send) preview.textContent='Shorten the instruction to fit the chat limit.';
      const confirm=box.querySelector('.dialog-foot .primary');
      if (send) confirm.disabled=!task.value.trim() || tooLong;
    }
    task.addEventListener('input',update);
    const box = dialog({heading:'Direct a '+app+' thread',body:[
      h('strong',{text:[run.workspace,run.label].filter(Boolean).join(' · ')}),task,
      h('p',{class:'muted small',text:send ? 'Confirm to ask this chat to check the target and relay the instruction.' :
        'Copy the request below into your coordinating Codex chat. This view cannot send it.'}),preview],
      confirm:send?'Request in Codex':'Close',onConfirm:()=>{
        if (!send || !task.value.trim() || box.querySelector('.primary').disabled) return;
        function valid(current) {
          const matches=(current.runs??[]).filter(r=>r.kind==='session' && r.agents.some(a=>a.isSource && a.id===target));
          const latest=matches[0], source=latest?.agents.find(a=>a.isSource);
          const age=Date.parse(current.generatedAt)-Date.parse(source?.last);
          if (!canRequest() || current.readOnly || current.provenance!=='real' || matches.length!==1 ||
              latest.provider!==run.provider || latest.id!==run.id || latest.workspaceId!==run.workspaceId || latest.state!=='idle' ||
              latest.errors.length || latest.failureKind || source.parent || source.id!==target ||
              source.last!==run.agents.find(a=>a.isSource)?.last || !(age>=0 && age<=600000) ||
              latest.agents.some(a=>a.verification==='failed' || a.status==='Failed') ||
              current.reviews.some(r=>r.run===run.id && r.state==='ready_for_review') ||
              ![null,'replied','cancelled','ended','failed'].includes(relayState(latest))) {
            return false;
          }
          return true;
        }
        if (!valid(ui.snapshot)) return toast('Target changed. Check the thread before continuing.','bad');
        const text=preview.textContent;
        return act(async()=>{
          const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(message()));
          const digest=Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
          const current=await transport.state();
          if (!valid(current) || !valid(ui.snapshot)) throw new Error('Target changed. Check the thread before continuing.');
          const request={target,digest,runId:run.id,workspaceId:run.workspaceId,
            last:run.agents.find(a=>a.isSource).last,previous:run.relay?.digest??null};
          await transport.relay({...request,action:'reserve'});
          try {
            if (!canRequest()) throw new Error('Connection changed.');
            await host.discuss(text);
            await transport.relay({...request,action:'accept'});
          } catch {
            await refresh({force:true});
            throw new Error('Delivery uncertain. Check the target before sending again.');
          }
        },'Coordinator accepted the request. Checking the target.');
      }});
    if (send) box.querySelector('.dialog-foot .primary').disabled=true;
    task.focus();
  }


  function focusView(s) {
    const demo = s.provenance === 'demo';
    const lost = ui.connection === 'lost';
    const canMove = !lost && (demo || (!s.readOnly && transport.kind !== 'replay'));
    const ready = s.reviews.filter(r=>r.state==='ready_for_review');
    const workspace = new Map(s.workspaces.map(w=>[w.id,w.label]));
    const working = j => ['Working','Assigned','Running','In progress'].includes(j.status);
    const failed = j => ['Rejected','Failed','Error','Needs correction'].includes(j.status);
    const finished = j => ['Completed','Accepted','Returned · awaiting review','Turn complete'].includes(j.status);
    // Join child logs only on an explicit parent edge within one workspace.
    const sources = new Map();
    const ref = (run,parent,id) => JSON.stringify([run.workspaceId,parent,id]);
    const linked = new Set();
    for (const run of s.runs) {
      const root = run.kind==='session' && run.agents.find(a=>a.isSource);
      if (!root?.parent) continue;
      const key = ref(run,root.parent,root.id);
      sources.set(key,sources.has(key) ? null : run);
    }
    const children = new Map();
    for (const run of s.runs) {
      if (run.kind!=='session') continue;
      for (const a of run.agents.filter(a=>!a.isSource && a.parent)) {
        const child = sources.get(ref(run,a.parent,a.id));
        if (child && child!==run && !linked.has(child)) {
          linked.add(child);
          children.set(JSON.stringify([run.id,a.id]),child);
        }
      }
    }
    const builds = [], seen = new Set();
    function collect(run,jobs,parent) {
      if (seen.has(run)) return;
      seen.add(run);
      for (const job of assignments(run)) {
        const child = children.get(JSON.stringify([run.id,job.id]));
        jobs.push({...job,parent,source:child ?? run});
        if (child) collect(child,jobs,job.name);
      }
    }
    for (const run of [...s.runs.filter(r=>!linked.has(r)),...linked]) {
      if (seen.has(run)) continue;
      const jobs = [];
      collect(run,jobs,null);
      builds.push({run,jobs});
    }
    const tracked=builds.filter(b=>b.run.relay);
    if(!tracked.length) ui.trackedOnly=false;
    const visible=ui.trackedOnly?tracked:builds;
    const count = visible.reduce((n,b)=>n+b.jobs.length,0);
    const projectCount=ui.trackedOnly?new Set(visible.map(b=>b.run.workspaceId)).size:s.workspaces.length;
    const sphere = (variant,move) => h('span',{class:'orb '+variant+(move?' flowing':''),'aria-hidden':'true'},
      h('i',{class:'orb-light'}),h('i',{class:'orb-eyes'}));
    const open = run => navigate({view:'overview',runId:run?.id});
    function row({run,jobs},index) {
      const blocked = run.errors.length || run.failureKind ||
        ['failed','cancelled','timed_out','unavailable','unreadable'].includes(run.state) ||
        run.agents.some(a=>a.verification==='failed') || jobs.some(j=>failed(j) || j.source.errors.length);
      const source = run.kind==='session' && run.agents.find(a=>a.isSource);
      const target = source && !source.parent && /^session-[0-9a-f]{16}$/.test(source.id) ? source.id : null;
      const waiting = ready.some(r=>r.run===run.id && (!r.workspaceId || r.workspaceId===run.workspaceId));
      const observed = Date.parse(source?.last);
      const age = Date.parse(s.generatedAt)-observed;
      const stale = source && (!Number.isFinite(age) || age>600000 || age<0);
      const tone = lost || ['unavailable','unreadable'].includes(run.state) ? 'unknown'
        : blocked ? 'blocked' : waiting ? 'waiting'
        : run.state==='completed' ? 'done' : stale ? 'unknown'
        : LIVE.has(run.state) || jobs.some(j=>LIVE.has(j.source.state)) ? 'active'
        : run.state==='idle' ? 'idle' : 'unknown';
      const active = tone==='active';
      const motion = active && canMove && !ui.paused;
      const summary = {active:'Active',waiting:'Waiting on you',idle:'Idle',blocked:'Check this run',
        done:'Finished',unknown:lost?'Disconnected':'Unknown'}[tone];
      const inspect = () => open(run);
      const project = workspace.get(run.workspaceId) || run.workspace;
      const label = [project, run.label].filter(Boolean).join(' · ');
      const key = i => JSON.stringify([run.workspaceId,run.id,jobs[i].id ?? i,i]);
      const relay=target && relayState(run);
      const receipt={requested:'Awaiting delivery',received:'Received by thread',replied:'Reply recorded',
        ended:'Ended without reply',failed:'Turn failed',cancelled:'Cancelled',unknown:'Delivery unknown',duplicate:'Duplicate request'};
      const locked=relay && !['replied','cancelled','ended','failed'].includes(relay);
      const selected = jobs.findIndex((_,i)=>ui.job===key(i));
      const job = jobs[selected];
      const name = (j,i) => j.name && j.name!=='Worker' ? j.name : 'Worker '+(i+1);
      return h('section',{class:'build-lane','aria-label':label,dataset:{build:run.id,workspace:run.workspaceId,tone}},
        h('button',{class:'lead-orb',title:label,onclick:inspect,dataset:{key:'build-'+run.id}},
          source ? h('span',{class:'provider-tile '+(run.provider==='claude'?'claude':'codex'),
            'aria-label':run.provider==='claude'?'Claude Code':'Codex'},
            h('span',{class:'provider-mark','aria-hidden':'true',text:run.provider==='claude'?'✳':'›_'}),
            sphere('primary-orb',motion)) : sphere('primary-orb',motion),
          h('span',{class:'lane-title'},
            h('strong',{text:run.label}),
            h('span',{class:'lane-meta',text:[project,source?(run.provider==='claude'?'Claude Code':'Codex'):null,modelName(run.model)].filter(Boolean).join(' · ')}),
            relay ? h('span',{class:'lane-meta relay',role:'status',dataset:{state:relay},text:receipt[relay]}) : null)),
        ui.trackedOnly && !jobs.length ? null : h('div',{class:'team'},
          jobs.length ? h('span',{class:'connector','aria-hidden':'true'},
            motion && jobs.some(working) ? h('i',{class:'signal',style:'animation-delay:-'+index*.47+'s'}) : null) : null,
          h('div',{class:'workers'},jobs.length ? jobs.map((j,i)=>{
            const caption = [j.parent,name(j,i),j.worker!=='Unknown'?modelName(j.worker):null,j.status].filter(Boolean).join(' · ');
            const state = failed(j)?'issue':finished(j)?'returned':working(j)?'busy':'idle';
            return h('button',{class:'orb-job '+state,title:caption,'aria-label':caption,
              dataset:{key:'worker-'+key(i)},style:'--delay:-'+((i*.79+index*.63)%4)+'s',
              'aria-expanded':String(selected===i),onclick:()=>{ui.job=selected===i?null:key(i);render();}},
              sphere('satellite',motion && working(j)),
              h('span',{class:'worker-name',text:(j.parent?'↳ ':'')+name(j,i)}));
          }) : h('span',{class:'lane-meta',text:run.hostRequests.length?'Dispatch requested':'Lead only'}))),
        h('div',{class:'lane-actions'},
          h('button',{class:'lane-status'+(blocked?' problem':''),onclick:inspect,text:summary}),
          locked && transport.relay && run.relay?.digest && run.state==='idle' && !lost && !run.errors.length && !ui.busy && !s.readOnly && s.provenance==='real' ? h('button',{class:'direct',onclick:()=>dialog({
            heading:'Stop tracking this request?',body:'Check the target first. This does not cancel any work. Sending again could duplicate it.',
            confirm:'Stop tracking',onConfirm:()=>act(()=>transport.relay({action:'dismiss',target,
              digest:run.relay.digest,previous:null,runId:run.id,workspaceId:run.workspaceId,last:source.last}),'Tracking stopped.')
          })},'Review…') : null,
          target && !locked && tone==='idle' && !s.readOnly && s.provenance==='real' ?
            h('button',{class:'direct',disabled:ui.busy,dataset:{key:'direct-'+run.id},
              onclick:()=>threadRequest(run,target)},'Direct…') : null,
          h('button',{class:'assign',disabled:lost,title:'Plan a handoff','aria-label':'Plan a handoff for '+label,
            dataset:{key:'assign-'+run.id},onclick:()=>planHandoff(ui.snapshot,ui.snapshot.runs.find(r=>r.id===run.id))},'+')),
        job ? h('div',{class:'job-caption'},
          h('strong',{text:[job.parent,name(job,selected),job.worker!=='Unknown'?modelName(job.worker):null,job.status].filter(Boolean).join(' · ')}),
          h('p',{text:job.task || 'No assignment text recorded.'}),
          h('button',{class:'open-details',onclick:()=>open(job.source)},'Inspect run',icon('arrow'))) : null);
    }
    return h('main',{class:'focus-view'},
      h('header',{class:'focus-head'},h('span',{class:'mark','aria-hidden':'true'}),
        h('strong',{text:'Codex on Crack'}),
        demo ? h('span',{class:'example-tag',text:'Demo'}) : transport.kind==='replay' ? h('span',{text:'Replay'}) : null,
        h('span',{class:'spacer'}),
        canMove && s.runs.some(r=>LIVE.has(r.state)) ?
          h('button',{class:'motion-toggle',dataset:{key:'motion'},'aria-label':ui.paused?'Play motion':'Pause motion',
            onclick:()=>{ui.paused=!ui.paused;render();}},ui.paused?'▶':'Ⅱ') : null,
        h('button',{class:'open-details',dataset:{key:'open-details'},onclick:()=>open()},'Details',icon('arrow'))),
      h('div',{class:'build-board'},
        h('div',{class:'board-title'},h('h2',{text:ui.trackedOnly?'Tracked requests':'All builds'}),
          tracked.length ? h('button',{class:'tracked-filter',dataset:{key:'tracked-filter'},
            'aria-pressed':String(ui.trackedOnly),onclick:()=>{ui.trackedOnly=!ui.trackedOnly;render();}},
            ui.trackedOnly?'Show all builds':tracked.length+' tracked') : null,
          h('span',{class:'lane-meta',text:ui.trackedOnly?visible.length+' request'+(visible.length===1?'':'s'):projectCount+' project'+(projectCount===1?'':'s')+' · '+count+' worker'+(count===1?'':'s')}),
          !lost && ready.length ? h('button',{class:'focus-review',onclick:()=>navigate({view:'review',reviewId:ready[0].id})},
            icon('review'),ready.length+' to review') : null),
        visible.length ? visible.map(row) : h('p',{class:'muted',text:'No builds registered yet.'})),
      limits(s,false,true));
  }


  function limits(s, expanded = false, compact = false) {
    const snapshot = transport.kind === 'replay' || s.readOnly || s.provenance === 'demo';
    const now = Math.floor((snapshot ? Date.parse(s.generatedAt) : Date.now()) / 1000);
    const stamp = time => new Date(time * 1000).toLocaleString(undefined,
      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    ui.nextReset = Infinity;
    const liveWindows=s.runs.flatMap(run=>run.allowance??[]).filter(r=>r.observedAt<=now && r.resetsAt>now);
    const minutes = ui.windowMinutes ?? (liveWindows.some(r=>r.minutes===10080) &&
      !liveWindows.some(r=>r.minutes===300) ? 10080 : 300);
    function meter(provider, name, size) {
      const reading = s.runs.flatMap(run => (run.allowance ?? []).map(r=>({...r,source:run.label,runId:run.id})))
        .filter(r => r.provider === provider && r.minutes === size && r.observedAt <= now &&
          Number.isFinite(r.used) && r.used >= 0 && r.used <= 100)
        .sort((a,b) => b.observedAt - a.observedAt)[0];
      const current = reading && reading.resetsAt > now && ui.connection !== 'lost';
      if (current && !snapshot) ui.nextReset = Math.min(ui.nextReset, reading.resetsAt * 1000);
      const value = current ? nfPercent.format(reading.used) + '%' : null;
      const note = ui.connection === 'lost' ? 'Disconnected' : !reading ? 'No reading' : !current ? 'Window ended' :
        'As of ' + stamp(reading.observedAt);
      if (compact) return h('button',{class:'mini-usage',dataset:{key:'usage-'+provider},
        title:current ? note+' · '+reading.source : note,
        onclick:()=>navigate({view:'usage',runId:reading?.runId})},
        h('span',{text:name}),h('strong',{text:current ? value+' used' : note}),
        h('span',{class:'mini-track'},current?h('i',{style:'width:'+reading.used+'%'}):null));
      return h('div', {class:'limit-meter'},
        h('div', {class:'meter-label'}, h('strong', {text:name}),
          h('span', {class:'num', text:current ? value + ' used' : note})),
        current ? h('div', {class:'track', role:'meter', 'aria-label':name + ' usage', 'aria-valuemin':0,
          'aria-valuemax':100, 'aria-valuenow':reading.used},
          h('i',{class:reading.used >= 90 ? 'near' : '',style:'width:'+reading.used+'%'})) : null,
        current ? h('div',{class:'meter-time'},h('span',{text:note}),
          expanded ? h('span',{text:'Resets ' + stamp(reading.resetsAt)}) : null) : null,
        current ? h('button',{class:'account-change',dataset:{key:'source-'+provider},
          title:'Open source run', onclick:()=>{
            navigate({view:'overview',runId:reading.runId});
            root.querySelector('.detail-head')?.scrollIntoView?.({block:'nearest'});
          }}, reading.baseline ? nfPercent.format(reading.baseline.used)+'% → '+value+' · ' : '',
          h('span',{text:reading.source}),icon('arrow')) : null);
    }
    const nfPercent = new Intl.NumberFormat(undefined, {maximumFractionDigits:2});
    const choice = (size,label) => h('button', {dataset:{key:'limit-'+size},
      'aria-pressed':String(size === minutes),onclick:()=>{ui.windowMinutes=size;render();}},label);
    if (compact) return h('footer',{class:'focus-usage'},
      h('div',{class:'mini-head'},'Account usage',h('div',{class:'periods'},choice(300,'5 hours'),choice(10080,'Week'))),
      h('div',{class:'limit-pair'},meter('codex','ChatGPT',minutes),meter('claude','Claude',minutes)));
    return h('section',{class:'limits','aria-label':'Subscription usage'},
      h('div',{class:'limit-head'},h('h2',{text:s.provenance==='demo'?'Example account usage':'Account usage'}),
        h('div',{class:'periods'},choice(300,'5 hours'),choice(10080,'Week'))),
      h('div',{class:'limit-pair'},meter('codex','ChatGPT',minutes),meter('claude','Claude',minutes)),
      expanded ? h('p',{class:'small muted',text:'Account totals include other work. Only readings from this project’s registered sources appear here.'}) : null);
  }

  function assignments(run) {
    if (run.kind === 'session') return run.agents.filter(a => !a.isSource && a.parent).map(a => ({
      id: a.id, lead: a.delegatedBy, worker: a.model, name: a.title, task: a.assignment, status: a.status === 'Queued' ? 'Assigned' : a.status,
    }));
    return run.workers.map(w => ({id:w.id,lead:null,
      worker:w.model, name:w.id, task:null, status:title(w.status)}));
  }

  function dispatch(run) {
    const jobs = assignments(run);
    if (!jobs.length) return null;
    return h('section',{class:'dispatch','aria-label':'Delegated work'},
      jobs.map(job => h('div',{class:'job'},
        h('div',{class:'job-path'},
          h('strong',{text:job.lead && job.lead !== 'Unknown' ? modelName(job.lead) : 'Lead unreported'}),
          icon('arrow'),h('strong',{text:job.worker && job.worker !== 'Unknown' ? modelName(job.worker) : job.name}),
          h('span',{class:'job-status',text:job.status})),
        h('p',{text:job.task || (run.kind==='session' ? 'Assignment hidden or unavailable' : 'Worker result · ' + job.name)}))));
  }

  function resultsView(s) {
    const jobs = s.runs.flatMap(run => assignments(run).map(job => ({...job,run})));
    const counts = new Map();
    for (const {worker} of jobs) counts.set(worker,(counts.get(worker) ?? 0)+1);
    const agents = [...new Map(s.runs.flatMap(r=>r.agents.map(a=>[r.kind==='session' ? a.id : r.id+'/'+a.id,a]))).values()];
    const passed = agents.filter(a=>a.verification==='passed').length;
    const failed = agents.filter(a=>a.verification==='failed').length;
    const stat = (n,label) => h('div',{},h('strong',{text:String(n)}),h('span',{text:label}));
    return h('div',{class:'detail results'},
      h('div',{class:'outcomes'},
        stat(s.runs.filter(r=>r.state==='completed').length,'Finished runs'),
        stat(jobs.filter(j=>['Completed','Accepted','Returned · awaiting review'].includes(j.status)).length,'Returned'),
        stat(jobs.filter(j=>['Rejected','Needs correction'].includes(j.status)).length,'Rejected or sent back')),
      section('Work by model','Worker records',
        jobs.length ? [...counts].sort((a,b)=>b[1]-a[1]).map(([model,n]) =>
          h('div',{class:'distribution'},h('span',{text:modelName(model)}),
            h('div',{class:'track'},h('i',{style:'width:'+100*n/jobs.length+'%'})),
            h('strong',{text:n+' of '+jobs.length}))) : h('p',{class:'muted',text:'No worker records yet.'})),
      section('Verification','Latest report per agent',
        h('p',{text:passed+failed ? passed+' passed · '+failed+' failed · '+(agents.length-passed-failed)+' unreported' : 'No checks reported.'})),
      section('Project runs','Open to inspect',s.runs.map(run =>
        h('button',{class:'result-link',dataset:{key:'result-'+run.id},onclick:()=>navigate({view:'overview',runId:run.id})},
          h('strong',{text:run.label}),status(RUN_STATE,run.state),icon('arrow')))));
  }

  function setupView(s) {
    const mode = ui.delegation ?? 'Ask';
    const options = { Off:'Keep work with the lead.', Ask:'Confirm each handoff first.', Auto:'Delegate eligible work within approved limits.' };
    const message = 'Use crack-setup to check this project’s Codex and Claude subscription connections and available worker routes. Preview a plan for ' +
      mode + ' mode. ' + options[mode] + ' Preserve my selected lead. Do not change settings, read credentials, start sessions or use paid APIs. Wait for approval.';
    const ask = () => dialog({heading:'Preview setup in Codex?',confirm:'Send message',
      body:[h('p',{class:'callout message',text:message})],
      onConfirm:()=>act(()=>host.discuss(message),'Setup preview requested.')});
    return h('div',{class:'detail setup-view'},
      section('Connections','Registered sources',
        notes([['ChatGPT','Register your Codex session. Detailed sharing lets the panel show assignment text.'],
          ['Claude','Register a Claude run. Supported runs report included usage when the summary is written.']]),
        s.routes.map(r=>h('div',{class:'result-link'},h('span',{text:r.label}),h('strong',{text:modelName(r.model)}),status(ROUTE_STATUS,r.status)))),
      section('Delegation','Draft preference',
        h('div',{class:'mode-options'},Object.entries(options).map(([id,text]) =>
          h('button',{dataset:{key:'mode-'+id},'aria-pressed':String(mode===id),onclick:()=>{ui.delegation=id;render();}},
            h('strong',{text:id}),h('span',{text})))),
        h('p',{class:'muted small',text:'Preview only. Your saved settings stay unchanged.'}),
        !s.readOnly && s.provenance!=='demo' && host?.canDiscuss() && ui.connection==='live'
          ? h('button',{class:'button primary',onclick:ask},'Preview setup in Codex…')
          : disclosure('setup-message','Request to copy into Codex',h('p',{class:'review-prompt',text:message}))));
  }


  function overview(s) {
    if (!ui.runId || !s.runs.some((r) => r.id === ui.runId)) {
      const visible = showingCompleted() ? s.runs : s.runs.filter((r) => r.state !== 'completed');
      ui.runId = visible.find((r) => r.state.startsWith('running'))?.id ?? visible[0]?.id ?? s.runs[0]?.id ?? null;
    }
    const run = s.runs.find((r) => r.id === ui.runId) ?? null;
    const detail = h('div', { class: 'detail' });
    if (run) detail.append(...runDetail(s, run));
    else detail.append(h('div', { class: 'empty' }, h('h2', { text: 'No runs yet' }),
      h('p', { text: 'Register a run directory in the panel configuration, or launch a registered profile once its gate is approved.' })));
    return h('div', { class: 'build-workspace' }, limits(s), buildProgress(s), nextActions(s), h('div', { class: 'split' }, h('aside', { class: 'sidebar' }, h('div',{class:'sidebar-caption',text:'Project runs'}), hierarchy(s), s.profiles.length && !s.launchEnabled ? disclosure("launch-" + ui.projectId, "Launch profiles · Off", launch(s)) : launch(s)), detail));
  }

  function nextActions(s) {
    const blocked = s.runs.filter(r => ['failed','unreadable','timed_out','cancelled'].includes(r.state));
    if (!blocked.length) return null;
    return h('section', {class:'next-actions','aria-label':'Runs needing attention'},
      h('strong',{text:'Needs attention'}),
      blocked.map(run => h('button', {class:'action-row', dataset:{key:'blocked-'+run.id},
        onclick:()=>choose('run', run.id)}, h('span',{text:run.label}),
        h('span',{text: run.state === 'unreadable' ? 'Check access' : 'Inspect before retry'}), icon('arrow'))));
  }

  function buildProgress(s) {
    const phases = s.phases.map(phase=>{
      const runs = s.runs.filter(r=>phase.runs.includes(r.id));
      const state = runs.some(r=>['failed','unreadable','cancelled','timed_out'].includes(r.state)) ? 'failed' : runs.some(r=>LIVE.has(r.state)) ? 'running' : runs.length && runs.every(r=>r.state==='completed') ? 'completed' : runs.some(r=>r.state==='idle')?'idle':runs.some(r=>r.state==='observed')?'observed':'unavailable';
      return {phase,runs,state};
    });
    const waiting = s.reviews.filter(r=>r.state==='ready_for_review');
    return h('section',{class:'build-progress','aria-label':'Build progress'},
      h('div',{class:'phase-track'},phases.map(({phase,runs,state},index)=>h('button',{
        class:`phase-step ${state}`, 'aria-pressed':String(runs.some(r=>r.id===ui.runId)),
        dataset:{key:`phase-${index}`},onclick:()=>{if(runs[0]) choose('run',runs[0].id);},
      },h('span',{class:'phase-symbol'},state==='completed'?icon('check'):String(index+1).padStart(2,'0')),
        h('span',{class:'row-text'},h('span',{class:'title',text:title(phase.name)}),h('span',{class:'meta',text:RUN_STATE[state]?.[0]??title(state)}))))),
      waiting.length?h('button',{class:'attention-link',onclick:()=>{ui.view='review';ui.touched.view=true;choose('review',waiting[0].id);}},icon('review'),h('span',{},h('strong',{text:`${waiting.length} review${waiting.length===1?'':'s'} ready`}),h('span',{text:'Your feedback is next'})),icon('arrow')):null);
  }

  function hierarchy(s) {
    if(ui.projectId || s.workspaces.length<2)return runHierarchy(s);
    return h('div', {class:'project-tree'},s.workspaces.map(w=>{
      const scoped=projectScope(s,w.id);if(!scoped.runs.length)return null;
      return h('section',{},h('button',{class:'project-heading',onclick:()=>{ui.projectId=w.id;ui.runId=null;render();}},w.label),runHierarchy(scoped));
    }));
  }

  function runHierarchy(s) {
    const tree = h('nav', { class: 'tree', 'aria-label': 'Phases and agents' });
    if (!s.runs.length) {
      tree.append(h('div', { class: 'group', text: 'Runs' }), h('p', { class: 'muted small pad', text: 'Nothing registered.' }));
      return tree;
    }
    const shown = new Set(listed(s).map((r) => r.id));
    const hidden = s.runs.length - shown.size;
    for (const phase of s.phases) {
      if (!phase.runs.some((id) => shown.has(id))) continue;
      tree.append(h('div', { class: 'group', text: phase.name === 'unphased' ? 'Other runs' : title(phase.name) }));
      for (const runId of phase.runs) {
        const run = s.runs.find((r) => r.id === runId);
        if (!run || !shown.has(run.id)) continue;
        tree.append(h('button', {
          class: 'row', 'aria-pressed': String(ui.runId === run.id), dataset: { key: `run-${run.id}` },
          onclick: () => choose('run', run.id),
        },
        dotFor(run.state),
        h('span', { class: 'row-text' },
          h('span', { class: 'title', text: run.label }),
          h('span', { class: 'meta', text: [run.model ?? 'model unknown', RUN_STATE[run.state]?.[0] ?? title(run.state)].join(' · ') })),
        h('span', { class: 'aside num', text: duration(run.timing.elapsedMs) ?? '' })));
        const kids = [];
        if (run.kind === 'session') for (const job of assignments(run)) {
          kids.push(h('div', {class:'leaf'},dot(),h('span',{class:'row-text'},
            h('span',{class:'title',text:job.name}),h('span',{class:'meta',text:job.status}))));
        }
        for (const worker of run.workers) {
          kids.push(h('div', { class: 'leaf' }, dot(),
            h('span', { class: 'row-text' }, h('span', { class: 'title', text: `Worker · ${worker.id}` }), h('span', { class: 'meta', text: `${worker.model} · ${worker.status} · recorded result` }))));
        }
        for (const request of run.hostRequests) {
          kids.push(h('div', { class: 'leaf' }, dot('hollow'),
            h('span', { class: 'row-text' }, h('span', { class: 'title', text: title(request.action) }), h('span', { class: 'meta', text: 'Host request · not executed by the panel' }))));
        }
        if (kids.length) tree.append(h('div', { class: 'children' }, kids));
      }
    }
    const completed = s.runs.filter((r) => r.state === 'completed').length;
    if (hidden > 0 || (completed > 0 && ui.showCompleted === true && !ui.prefs.showCompletedRuns)) {
      tree.append(h('button', {
        class: 'button ghost small tree-toggle', dataset: { key: 'toggle-completed' },
        onclick: () => { ui.showCompleted = !showingCompleted(); render(); },
      }, hidden > 0 ? `Show ${hidden} completed` : 'Hide completed'));
    }
    return tree;
  }

  function launch(s) {
    if (!s.profiles.length) return null;
    const box = h('section', { class: 'launch', 'aria-label': 'Launch' },
      h('div', { class: 'group' }, 'Launch', h('span', { class: 'group-aside', text: s.launchEnabled ? 'Enabled' : 'Off' })));
    for (const profile of s.profiles) {
      const gate = profile.gate;
      box.append(h('div', { class: 'profile' },
        h('div', { class: 'profile-head' },
          h('span', { class: 'row-text' }, h('span', { class: 'title', text: profile.label }),
            h('span', { class: 'meta', text: `${profile.model} · ${profile.mode} · ${profile.toolProfile} tools` })),
          h('button', {
            class: 'button primary small', disabled: !profile.launch.allowed || ui.busy,
            onclick: () => openLaunch(profile.id),
          }, 'Launch…')),
        gate.reviewId ? h('p', { class: `gate ${gate.satisfied ? '' : 'warn'}`.trim() }, dot(gate.satisfied ? 'ok' : 'warn'),
          `${gate.satisfied ? 'Gate approved' : 'Waiting on gate'} · ${gate.title} · ${gate.enforcement === 'controller-enforced' ? 'controller-enforced' : gate.enforcement ?? 'gate'}`) : null,
        profile.launch.reasons.length ? h('ul', { class: 'reasons' }, profile.launch.reasons.map((reason) => h('li', { class: 'reason', text: reason }))) : null));
    }
    return box;
  }

  function runDetail(s, run) {
    const usage = run.usage.models;
    const origin = run.origin === 'controller' ? (run.owned ? 'Started by this panel' : 'Started by the panel earlier') : 'Observed only';
    const parts = [
      h('header', { class: 'detail-head', 'aria-label': 'Selected run' },
        h('div', { class: 'grow' },
          h('h2', { text: run.label }),
          line('subline', status(RUN_STATE, run.state), run.model ?? unknown('model unknown'),
            run.phase ? `${title(run.phase)} phase` : null,
            run.failureKind ? h('span', { class: 'status bad', text: run.failureKind.replaceAll('_', ' ') }) : null)),
        run.actions.cancel.allowed || run.actions.resume.allowed ? runActions(run) : discussButton("run", run.id)),
      dispatch(run),
      handoff(s, run),
      disclosure('metrics-' + run.id, 'Timing, tokens and run details', runMetrics(run),
        !run.actions.cancel.allowed && !run.actions.resume.allowed ? runActions(run, false) : null,
        h('dl', { class: 'facts-row' },
        fact('Origin', origin),
        run.mode ? fact('Mode', MODE[run.mode] ?? run.mode) : null,
        run.toolProfile ? fact('Tools', run.toolProfile) : null,
        fact('API-active time', duration(run.timing.activeMs) ?? unknown('not reported')),
        fact('Started', run.startedAt ? `${clock(run.startedAt)} · ${ago(run.startedAt)}` : unknown()))),
    ];
    if (run.errors.length) {
      parts.push(h('div', { class: 'notice bad', role: 'status' }, h('strong', { text: 'Run reported problems: ' }), run.errors.join(' · ')));
    }
    if(run.plan?.length)parts.push(section('Plan','Recorded steps',h('ul', {class:'list'},run.plan.map(step=>h('li',{},`${step.status}: ${step.step}`)))));
    parts.push(activity(run));
    const cancel = run.actions.cancel;
    const resume = run.actions.resume;
    parts.push(disclosure(`run-${run.id}`, 'Details', notes([
      ['Run', h('code', { text: run.id })],
      ['Workspace', run.workspace],
      ['Origin', run.origin === 'controller' ? 'Started through this panel’s controller.' : 'Observed from its registered run directory; the panel did not start it.'],
      ['Elapsed', run.timing.elapsedBasis],
      ['Active', run.timing.activeMs === null && run.timing.activeBasis === 'not reported' ? 'Not reported by the CLI.' : run.timing.activeBasis],
      ['Tokens', usage.length ? ['Input includes cache reads and writes.', run.usage.note].filter(Boolean).join(' ') : 'Not recorded. Nothing is estimated.'],
      ['Billing', run.usage.billing],
      ['Cancel', cancel.allowed ? 'Available' : cancel.reason],
      ['Resume', resume.allowed ? 'Available: resumes into a new run directory.' : resume.reason],
      sharingNote('run'),
    ].filter(Boolean))));
    return parts.filter(Boolean);
  }

  function runMetrics(run) {
    const models=run.usage.models;
    const output=models.length && models.every(m=>Number.isSafeInteger(m.outputTokens)) ? models.reduce((n,m)=>n+m.outputTokens,0) : null;
    const tools=run.activity.filter(e=>e.type==='tool.finished').length;
    const metric=(label,value,note,mark)=>h('div',{class:'metric'},h('div',{class:'metric-label'},icon(mark),label),h('div',{class:'metric-value num'},value??unknown('Not reported')),h('p',{class:'metric-note',text:note}));
    return h('div',{class:'metrics','aria-label':'Selected run metrics'},
      metric('Elapsed time',duration(run.timing.elapsedMs),run.kind==='session'?'Recorded span, including waits':'Wall clock for this run','clock'),
      metric('Output tokens',tokens(output),'Reported session counter','code'),
      metric('Tool completions',String(tools),'In the recorded activity','activity'));
  }

  // Results, requests and visual decisions are different kinds of evidence.
  // Never infer code acceptance from an exit status or a visual approval.
  function handoff(s, run) {
    const linked = s.reviews.filter(r => r.run === run.id);
    const ready = linked.find(r => r.state === 'ready_for_review');
    const blocked = ['failed', 'cancelled', 'timed_out', 'unreadable', 'unavailable'];
    const failed = run.agents.some(a => a.status === 'Failed' || a.verification === 'failed') || blocked.includes(run.state) || run.failureKind || run.errors.length ||
      run.workers.some(w => [...blocked, 'rejected', 'error'].includes(w.status));
    const returned = run.agents.filter(a => !a.isSource && a.parent && a.status === 'Returned · awaiting review').length + run.workers.filter(w => w.status === 'completed').length;
    const session = run.kind === 'session';
    const hostRoute = s.routes.find(r => r.role === 'host');
    const step = run.plan?.find(item => item.status === 'in_progress');
    const recent = run.activity.find(e => e.type.startsWith('tool.'));
    const running = LIVE.has(run.state);
    const disconnected = ui.connection === 'lost';
    let heading, body;
    if (disconnected) {
      heading = 'Status out of date';
      body = 'Reconnect to check the latest handoff before acting.';
    } else if (failed) {
      heading = 'Inspect before retrying';
      body = 'Check the reported problem and any partial edits. Confirm the worker stayed within scope before continuing.';
    } else if (ready) {
      heading = 'Your visual review is ready';
      body = ready.title;
    } else if (linked.some(r => r.state === 'changes_requested')) {
      heading = 'Changes requested';
      body = 'Check the revision and feedback in Review before continuing.';
    } else if (returned || run.state === 'completed') {
      heading = returned ? 'Worker result received' : 'Run finished';
      body = 'Check the diff, file scope and test results with the lead. Confirm the final decision in Codex.';
    } else if (step) {
      heading = 'Current step';
      body = step.step;
    } else if (running) {
      const delegated = session && run.agents.some(a => !a.isSource && a.parent);
      heading = delegated ? 'Delegation in progress' : 'Work in progress';
      body = delegated ? 'Follow worker updates in Codex. Review the changes when results arrive.' : recent?.text || 'Follow the recorded activity below. No decision is needed here yet.';
    } else {
      heading = 'Waiting for the next update';
      body = 'Only registered activity appears here. Check Codex for the latest decision.';
    }
    const openReview = () => {
      ui.view = 'review';
      ui.touched.view = true;
      choose('review', ready.id);
    };
    const canReview = ready && !failed && !disconnected;
    const needsCheck = !s.readOnly && !disconnected && !canReview && (failed || returned || run.state === 'completed');
    const prompt = 'Review the handoff for registered run ' + JSON.stringify(run.id) +
      '. Compare the actual changes with the assignment, flag out-of-scope work, and list passed, failed and missing checks. State whether you accept the changes and why. Do not edit, retry, publish or deploy.';
    const ask = () => dialog({
      heading: 'Ask Codex to inspect this handoff?',
      confirm: 'Send message',
      body: [h('p', { class: 'muted', text: 'Only this message goes to your conversation.' }),
        h('div', { class: 'callout message', text: prompt })],
      onConfirm: () => act(() => host.discuss(prompt), 'Review requested in Codex.'),
    });
    const action = canReview
      ? h('button', { class: 'button primary', onclick: openReview, dataset: { key: 'inspect-visual' } }, 'Review design', icon('arrow'))
      : needsCheck && s.provenance !== 'demo' && host?.canDiscuss()
        ? h('button', { class: 'button primary', onclick: ask, disabled: ui.busy, dataset: { key: 'inspect-run' } }, 'Ask Codex to review…')
        : null;
    const person = (role, name, source, mark) => h('li', {},
      h('span', { class: 'role-mark' }, icon(mark)),
      h('div', {}, h('span', { class: 'role-name', text: role }), h('strong', { text: name || 'Not reported' })),
      h('span', { class: 'role-status', text: source }));
    const roles = [];
    if (!session) roles.push(person('Codex host', modelName(hostRoute?.model),
      hostRoute?.configured ? 'Configured' : 'Unconfirmed', 'layers'));
    roles.push(person(session ? 'Recorded session' : run.mode === 'external-lead' ? 'Planning & review' :
      run.mode === 'solo' ? 'Implementation' : 'Registered run', modelName(run.model),
      RUN_STATE[run.state]?.[0] ?? title(run.state), session ? 'activity' : 'code'));
    for (const worker of run.workers) roles.push(person('Worker · ' + worker.id,
      modelName(worker.model), title(worker.status), 'code'));
    return h('section', { class: 'handoff', 'aria-label': 'Handoff summary' },
      h('div', { class: 'handoff-focus' + (failed || disconnected ? ' caution' : '') },
        h('div', { class: 'grow' }, h('h3', { text: heading }), h('p', { text: body })), action),
      h('ul', { class: 'role-list', 'aria-label': 'Model responsibilities' }, roles),
      run.hostRequests.length ? h('p', { class: 'request-note', text:
        run.hostRequests.length + (run.hostRequests.length === 1 ? ' host request recorded' : ' host requests recorded') +
        '. Check Codex for execution details.' }) : null,
      needsCheck && !action && s.provenance !== 'demo'
        ? disclosure('prompt-' + run.id, 'Review request for Codex', h('p', { class: 'review-prompt', text: prompt })) : null);
  }

  function fact(label, value) {
    return h('div', {}, h('dt', { text: label }), h('dd', {}, value));
  }

  function runActions(run, showDiscuss = true) {
    const box = h('div', { class: 'head-actions' });
    const cancel = run.actions.cancel;
    const resume = run.actions.resume;
    box.append(h('div', { class: 'actions' },
      showDiscuss ? discussButton('run', run.id) : null,
      h('button', { class: 'button small', disabled: !cancel.allowed || ui.busy, title: cancel.reason ?? 'Stop this run', onclick: () => openCancel(run) }, 'Cancel'),
      h('button', { class: 'button small', disabled: !resume.allowed || ui.busy, title: resume.reason ?? 'Resume into a new run directory', onclick: () => openResume(run) }, 'Resume…')));
    const reason = !cancel.allowed && !resume.allowed && cancel.reason === resume.reason ? cancel.reason
      : [!cancel.allowed ? cancel.reason : null, !resume.allowed ? resume.reason : null].filter(Boolean)[0];
    if (reason) box.append(h('p', { class: 'reason', text: reason }));
    return box;
  }

  // Shown only when the host accepts user messages from the view.
  function discussButton(kind, id) {
    if (!host?.canDiscuss()) return null;
    return h('button', {
      class: 'button ghost small', disabled: ui.busy, dataset: { key: `discuss-${kind}-${id}` },
      title: 'Preview a short factual message about this selection, then send it to the conversation',
      onclick: () => openDiscuss(kind, id),
    }, 'Discuss in chat…');
  }

  // A text-only note in Details when selection facts reach the conversation.
  function sharingNote(kind) {
    if (!host?.canShareContext()) return null;
    return ['Conversation', `Selecting this ${kind} shares its id, label, state, model or gate, timing, and counts with the conversation. Transcripts, activity, logs, evidence, and paths are not shared.`];
  }

  function activity(run) {
    const events=run.activity.filter(e=>ui.activityFilter==='all'||(ui.activityFilter==='tools'?e.type.startsWith('tool.'):!e.type.startsWith('tool.')));
    const filters=h('div',{class:'toggle activity-filters',role:'group','aria-label':'Filter activity'},
      [['all','All activity'],['tools','Tools'],['lifecycle','Lifecycle']].map(([id,label])=>h('button',{
        'aria-pressed':String(ui.activityFilter===id),dataset:{key:`activity-${id}`},onclick:()=>{ui.activityFilter=id;ui.activityLimit=12;render();},
      },label)));
    return section('Activity', 'Recorded events',filters,
      events.length?h('ul',{class:'list activity'},events.slice(0,ui.activityLimit).map(event=>h('li',{},
        h('time',{datetime:event.at,text:clock(event.at)}),
        h('span',{class:'event-mark'},icon(event.type.startsWith('tool.')?'code':'activity')),
        h('span',{class:'event-text',text:event.text})))):h('p',{class:'muted small',text:'No activity recorded for this filter.'}),
      events.length>ui.activityLimit?h('button',{class:'button ghost small load-events',onclick:()=>{ui.activityLimit+=30;render();}},`Show more · ${events.length-ui.activityLimit} remaining`):null);
  }

  // ---------------------------------------------------------------- review

  function reviewView(s) {
    if (!s.reviews.length) {
      return h('div', { class: 'empty' }, h('h2', { text: 'No reviews registered' }),
        h('p', { text: 'The agent can post visual questions here. Your replies are saved for its next checkpoint without interrupting the conversation.' }));
    }
    if (!ui.reviewId || !s.reviews.some((r) => r.id === ui.reviewId)) {
      ui.reviewId = (s.reviews.find((r) => r.state === 'ready_for_review') ?? s.reviews[0]).id;
    }
    const review = s.reviews.find((r) => r.id === ui.reviewId);
    const pending=r=>['ready_for_review','awaiting_evidence'].includes(r.state);
    const items=ui.reviewFilter==='waiting'?s.reviews.filter(pending):s.reviews;
    const selected=s.reviews.find(r=>r.id===ui.reviewId);
    const queue=items.some(r=>r.id===ui.reviewId)||!selected?items:[selected,...items];
    return h('div',{class:'review review-inbox'},
      h('aside',{class:'review-queue'},h('h2',{text:'Visual questions'}),
        h('div',{class:'toggle','aria-label':'Question filter'},['waiting','all'].map(filter=>h('button',{'aria-pressed':String(ui.reviewFilter===filter),onclick:()=>{ui.reviewFilter=filter;ui.reviewId=null;render();}},filter==='waiting'?'Needs you':'All'))),
        queue.map(item=>h('button',{class:'question-item','aria-pressed':String(item.id===ui.reviewId),dataset:{key:`review-${item.id}`},onclick:()=>choose('review',item.id)},
          h('span',{class:'small muted',text:s.workspaces.find(w=>w.id===item.workspaceId)?.label??'Project'}),
          h('strong',{text:item.title}),h('span',{class:'small',text:REVIEW_STATE[item.state]?.[0]??title(item.state)}))),
        !items.length?h('p',{class:'small muted',text:'No questions waiting for feedback.'}):null),
      h('div',{class:'detail review-content'},...reviewDetail(s,review)));
  }

  function reviewDetail(s, review) {
    const rev = review.revision;
    const parts = [
      h('header', { class: 'detail-head', 'aria-label': `Review ${review.title}` },
        h('div', { class: 'grow' },
          h('h2', { text: review.title }),
          line('subline', status(REVIEW_STATE, review.state),
            rev ? `Revision ${rev.number}${review.revisionCount > 1 ? ` of ${review.revisionCount}` : ''}` : null,
            GATE[review.gate] ?? 'Review',
            review.approvedBy ? `Approved via ${CHANNEL[review.approvedBy] ?? review.approvedBy}` : null)),
        host?.canDiscuss() ? h('div', { class: 'head-actions' }, h('div', { class: 'actions' }, discussButton('review', review.id))) : null),
    ];
    if (review.notice) parts.push(h('div', { class: 'notice warn', role: 'status', text: review.notice }));
    parts.push(h('p',{class:'review-question',text:review.question??'What would you like to keep or change?'}));
    parts.push(compare(review));
    if (rev?.note) parts.push(h('p', { class: 'small muted' }, h('strong', { text: 'Submission note: ' }), rev.note));
    if (review.checks.length) {
      parts.push(section('What to check', null, h('ul', { class: 'bullets' }, review.checks.map((check) => h('li', { text: check })))));
    }
    parts.push(decisionForm(s, review));
    if (review.decisions.length) {
      parts.push(disclosure(`history-${review.id}`, `History · ${review.decisions.length} ${review.decisions.length === 1 ? 'decision' : 'decisions'}`,
        h('ul', { class: 'list history' }, review.decisions.slice().reverse().map((d) => h('li', { class: d.current ? '' : 'stale' },
          dot(d.decision === 'approve' ? 'ok' : 'warn'),
          h('div', {},
            h('div', {}, h('strong', { text: d.decision === 'approve' ? 'Approved' : d.decision==='feedback'?'Feedback saved':'Changes requested' }), ` · revision ${d.revision ?? '?'}`, d.current ? '' : ' · earlier evidence'),
            h('div', { class: 'who', text: `${CHANNEL[d.channel] ?? d.channel} · ${clock(d.at)} · ${ago(d.at)}` }),
            d.feedback ? h('div', { class: 'text', text: d.feedback }) : null))))));
    }
    parts.push(disclosure(`review-${review.id}`, 'Details', notes([
      ['Gate', review.gateEnforcement],
      ['Decision', transport.kind === 'mcp'
        ? 'Recorded as a host-mediated decision from this app view, bound to this exact revision. The assistant cannot record it with its own tools.'
        : 'Recorded as a decision from the local panel client (session token), bound to this exact revision. The token identifies a local client, not a person. New evidence makes it stale.'],
      ['Reference', review.reference?.label ?? 'Not registered'],
      ['Evidence', review.actual?.label ?? 'Not submitted'],
      ['Evidence hash', review.evidenceHash ? h('code', { text: review.evidenceHash.slice(0, 12) }) : null],
      sharingNote('review'),
    ].filter(Boolean))));
    return parts;
  }

  // Image elements are kept across re-renders, so a poll never reloads or
  // flickers an image whose evidence did not change.
  function imageFailure() {
    return h('div', { class: 'placeholder', text: transport.kind === 'mcp'
      ? 'This view could not display the image. Open the localhost panel to review it.'
      : 'The image could not be displayed.' });
  }

  function image(key, alt, style = '') {
    if (ui.failedImages.has(key)) return imageFailure();
    let node = ui.imageNodes.get(key);
    if (!node) {
      node = h('img', { alt, dataset: { image: key } });
      node.addEventListener('error', () => {
        if (!node.getAttribute('src')) return;
        ui.failedImages.add(key);
        ui.imageNodes.delete(key);
        node.replaceWith(imageFailure());
      });
      ui.imageNodes.set(key, node);
    }
    node.alt = alt;
    node.style.cssText = style;
    return node;
  }

  function figure(label, review, side, facts) {
    const frame = h('div', { class: 'frame' });
    if (facts?.present) {
      // Keyed by this side's image hash from the snapshot; the fetch is pinned
      // to it, so the image shown is the one the evidence hash covers.
      frame.append(image(`${review.id}|${side}|${facts.sha256 ?? 'none'}`, `${label} for ${review.title}`));
    } else {
      let message;
      if (side === 'actual') {
        message = review.revision ? 'No evidence file yet, or it is not a supported image. It appears here once the screenshot exists.' : 'No evidence yet. The builder or host submits a screenshot when the work is ready.';
      } else {
        message = facts ? 'The registered reference image is missing or not a supported image.' : 'No reference image is registered.';
      }
      frame.append(h('div', { class: 'placeholder', text: message }));
    }
    return h('figure', {}, h('figcaption', {}, h('span', { class: 'label', text: label }), h('span', { class: 'file', text: facts?.label ?? '' })), frame);
  }

  function compare(review) {
    return h('div',{class:'evidence review-stage'},
      review.actual?.present ? figure('For your review',review,'actual',review.actual) : h('p',{class:'muted',text:review.question?'Answer below. Visual material can be added to this question.':'Waiting for visual material.'}),
      review.reference?.present && review.reference.sha256!==review.actual?.sha256 ? disclosure(`context-${review.id}`,'Supporting reference',figure('Context',review,'reference',review.reference)) : null);
  }

  function decisionForm(s, review) {
    const canRespond=!s.readOnly && Boolean(review.evidenceHash);
    const canDecide=canRespond && review.actual?.present===true;
    const draftKey = `${review.id}:${review.evidenceHash}`;
    const textarea = h('textarea', {
      'aria-label': 'Feedback for the builder', placeholder: canRespond ? 'Your answer, preference, or feedback…' : 'Waiting for a question or visual material.',
      disabled: !canRespond, maxlength: '4000', rows: '3', dataset: { key: `feedback-${review.id}` },
      oninput: (event) => ui.drafts.set(draftKey, event.target.value),
    });
    textarea.id = `feedback-${review.id}`;
    textarea.value = ui.drafts.get(draftKey) ?? '';
    const decide = (decision) => act(() => transport.decide({
      reviewId: review.id, decision, feedback: textarea.value, expectedHash: review.evidenceHash,
    }), () => {
      ui.drafts.delete(draftKey);
      return decision === 'approve' ? `Approved revision ${review.revision.number}.` : decision==='feedback'?'Feedback saved. The agent can read it at its next checkpoint.':'Changes requested.';
    });
    return h('div', { class: `composer ${canRespond ? '' : 'disabled'}`.trim(), role: 'group', 'aria-label': 'Your decision' },
      h('p',{class:'small muted',text:'Reply here without interrupting the session. The agent reads saved feedback at its next checkpoint.'}),
      textarea,
      h('button',{class:'button primary',disabled:!canRespond||ui.busy,onclick:()=>{if(!textarea.value.trim()){toast('Add your answer or feedback first.','bad');textarea.focus();return;}decide('feedback');}},'Send feedback'),
      disclosure(`approval-${review.id}`,'Approval actions',h('div', { class: 'composer-foot' },
        review.demoRevisionAvailable && s.provenance === 'demo' ? h('button', {
          class: 'button ghost small', disabled: ui.busy,
          onclick: () => act(() => transport.demoRevise({ reviewId: review.id }), 'Demo: a new revision was submitted. Earlier decisions no longer apply.'),
        }, 'Simulate revised evidence (demo)') : null,
        h('span', { class: 'composer-note', text: canDecide ? `Bound to revision ${review.revision?.number ?? '?'}` : 'Waiting for evidence' }),
        h('span', { class: 'spacer' }),
        h('button', { class: 'button small', disabled: !canDecide || ui.busy, onclick: () => {
          if (!textarea.value.trim()) { toast('Describe the change you want first.', 'bad'); textarea.focus(); return; }
          decide('request_changes');
        } }, 'Request changes'),
        h('button', { class: 'button primary small', disabled: !canDecide || ui.busy, onclick: () => decide('approve') },
          review.revision ? `Approve revision ${review.revision.number}` : 'Approve'))));
  }

  async function loadImages() {
    for (const img of root.querySelectorAll('img[data-image]')) {
      const key = img.dataset.image;
      const [reviewId, side, hash] = key.split('|');
      if (ui.images.has(key)) {
        const cached = ui.images.get(key);
        if (cached.url && img.getAttribute('src') !== cached.url) img.src = cached.url;
        continue;
      }
      ui.images.set(key, { url: null });
      try {
        const url = await transport.artifact(reviewId, side, hash);
        ui.images.set(key, { url });
        for (const node of root.querySelectorAll(`img[data-image="${CSS.escape(key)}"]`)) node.src = url;
      } catch (error) {
        ui.images.delete(key);
        ui.imageNodes.delete(key);
        ui.failedImages.add(key);
        img.replaceWith(h('div', { class: 'placeholder', text: error?.message ?? 'The image could not be loaded.' }));
      }
    }
  }

  // ---------------------------------------------------------------- usage

  function usageView(s) {
    const rows = s.runs.flatMap((run) => run.usage.models.map((m) => ({ run, m })));
    const usage = section('Recorded usage', 'Session counters per run');
    if (!rows.length) usage.append(h('p', { class: 'muted small', text: 'No usage has been recorded for the registered runs. Nothing is estimated.' }));
    else {
      const cell = (n) => (Number.isSafeInteger(n) ? h('td', { title: nf.format(n), text: tokens(n) }) : h('td', {}, unknown('—')));
      usage.append(h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Run · model', 'Input', 'Output', 'Cache read', 'Cache write', 'Elapsed', 'Active', 'List-price equiv.'].map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', {}, rows.map(({ run, m }) => h('tr', {},
          h('td', {}, h('div', { text: run.label }), h('div', { class: 'small muted', text: m.model })),
          cell(m.inputTokens), cell(m.outputTokens), cell(m.cacheReadInputTokens), cell(m.cacheCreationInputTokens),
          h('td', {}, duration(run.timing.elapsedMs) ?? unknown()),
          h('td', {}, duration(run.timing.activeMs) ?? unknown('n/a')),
          h('td', {}, usd(m.billedUsd) ? `${usd(m.billedUsd)} billed` : usd(m.equivalentUsd) ?? unknown('—'))))))));
    }
    usage.append(h('p', { class: 'foot', text: 'Resumed runs can include earlier usage: do not add overlapping rows together. List-price equivalents are not bills.' }),
      disclosure('usage-notes', 'How usage is counted', notes([
        ['Rows', 'Each row shows the session counters recorded by that run. Repeated samples within a run are deduplicated; rows from different runs are listed separately.'],
        ['Time', 'Elapsed is wall clock; active is API time when the CLI reports it.'],
        ['Cost', 'Subscription list-price equivalents are not bills, and account quota is not inferred from tokens.'],
        ['Coverage', s.coverage],
      ])));
    const routes = section('Routes', 'Configured versus verified',
      h('div', { class: 'table-wrap' }, h('table', { class: 'routes' },
        h('thead', {}, h('tr', {}, ['Role', 'Model · route', 'Status'].map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', {}, s.routes.map((route) => h('tr', {},
          h('td', { text: route.label }),
          h('td', { class: 'mono', text: [route.model, route.route].filter(Boolean).join(' · ') || 'not configured' }),
          h('td', {}, status(ROUTE_STATUS, route.status))))))),
      disclosure('route-notes', 'Route details', notes(s.routes.map((route) => [route.label, route.detail]))));
    return h('div', { class: 'detail usage' }, limits(s, true), usage, routes);
  }

  // ---------------------------------------------------------------- dialogs

  function dialog({ heading, body, confirm, danger = false, onConfirm }) {
    const node = h('dialog', { 'aria-label': heading },
      h('div', { class: 'dialog-body' }, h('h2', { text: heading }), body),
      h('div', { class: 'dialog-foot' },
        h('button', { class: 'button', onclick: () => node.close() }, 'Cancel'),
        h('button', { class: `button ${danger ? 'danger' : 'primary'}`, onclick: async () => { node.close(); await onConfirm(); } }, confirm)));
    node.addEventListener('close', () => node.remove());
    document.body.append(node);
    node.showModal();
    return node;
  }

  async function openLaunch(profileId) {
    let preview;
    try {
      preview = await transport.launchPreview(profileId);
    } catch (error) {
      toast(error?.message ?? 'Could not prepare the launch.', 'bad');
      return;
    }
    const p = preview.profile;
    if (!p.launch.allowed || !preview.request.sha256 || preview.request.problems) {
      toast(p.launch.reasons[0] ?? 'This profile cannot launch right now.', 'bad');
      return;
    }
    dialog({
      heading: `Start “${p.label}”?`,
      confirm: 'Start run',
      body: [
        h('div', { class: 'callout', text: preview.notice }),
        h('dl', { class: 'facts' },
          h('dt', { text: 'Model' }), h('dd', { text: `${p.model} · ${p.route}` }),
          h('dt', { text: 'Mode' }), h('dd', { text: `${p.mode} · ${p.toolProfile} tools` }),
          h('dt', { text: 'Workspace' }), h('dd', { text: p.workspace ?? '—' }),
          h('dt', { text: 'Objective' }), h('dd', { text: preview.request.objective }),
          h('dt', { text: 'Checks' }), h('dd', { text: String(preview.request.acceptanceChecks) }),
          h('dt', { text: 'Budget' }), h('dd', { text: `$${preview.request.budgetUsd} authorized in the request` }),
          h('dt', { text: 'Deadline' }), h('dd', { text: duration(preview.deadlineSeconds * 1000) }),
          h('dt', { text: 'Request' }), h('dd', {}, h('code', { text: preview.request.sha256.slice(0, 12) }), ` · prompt ${nf.format(preview.prompt.bytes)} bytes`)),
        p.gate.reviewId ? h('p', { class: 'small muted', text: `Gate “${p.gate.title}” is approved.` }) : null,
      ],
      onConfirm: () => act(() => transport.launch({
        profileId, confirm: true, requestSha256: preview.request.sha256, promptSha256: preview.prompt.sha256,
      }), (result) => { ui.runId = result?.runId ?? ui.runId; ui.view = 'overview'; return 'Run started.'; }),
    });
  }

  async function openResume(run) {
    let preview;
    try {
      preview = await transport.resumePreview(run.id);
    } catch (error) {
      toast(error?.message ?? 'Could not prepare the resume.', 'bad');
      return;
    }
    if (!preview.allowed) {
      toast(preview.reason, 'bad');
      return;
    }
    dialog({
      heading: `Resume “${run.label}”?`,
      confirm: 'Resume run',
      body: [
        h('div', { class: 'callout', text: preview.notice }),
        h('dl', { class: 'facts' },
          h('dt', { text: 'Profile' }), h('dd', { text: preview.profile }),
          h('dt', { text: 'Prompt' }), h('dd', {}, h('code', { text: preview.prompt.sha256.slice(0, 12) }), ` · ${nf.format(preview.prompt.bytes)} bytes`),
          h('dt', { text: 'Feedback' }), h('dd', { text: preview.feedback ? `Includes your revision ${preview.feedback.revision} feedback: “${preview.feedback.text.slice(0, 280)}”` : 'No recorded feedback is included.' })),
      ],
      onConfirm: () => act(() => transport.resume({ runId: run.id, confirm: true, promptSha256: preview.prompt.sha256 }),
        (result) => { ui.runId = result?.runId ?? ui.runId; return 'Resumed into a new run.'; }),
    });
  }

  // The user sees the exact message before anything is sent; it is sent only
  // when they confirm, and only as text.
  function openDiscuss(kind, id) {
    const text = host?.discussText(ui.snapshot, { kind, id }) ?? null;
    if (!text) {
      toast('This selection is no longer registered.', 'bad');
      return;
    }
    dialog({
      heading: kind === 'run' ? 'Discuss this run in chat?' : 'Discuss this review in chat?',
      confirm: 'Send message',
      body: [
        h('p', { class: 'muted small', text: 'This sends the message below to the conversation as you. It cannot approve, request changes, or launch anything.' }),
        h('div', { class: 'callout message', text }),
      ],
      onConfirm: () => act(() => host.discuss(text), 'Sent to the conversation.'),
    });
  }

  function openCancel(run) {
    dialog({
      heading: `Stop “${run.label}”?`,
      confirm: 'Stop run',
      danger: true,
      body: h('p', { class: 'muted', text: 'The panel asks the run’s own runner to stop over its authenticated control channel. Only this run’s process group is stopped. Partial output stays in the run directory.' }),
      onConfirm: () => act(() => transport.cancel({ runId: run.id }), (result) => (result?.cancelled ? 'Stop requested.' : `Not stopped: ${result?.status ?? 'unknown'}.`)),
    });
  }

  // ---------------------------------------------------------------- start

  render();
  return {
    start(initial = null) {
      if (initial) {
        ui.snapshot = initial;
        ui.signature = JSON.stringify({ ...initial, generatedAt: null });
        ui.connection = 'live';
        ui.lastOk = new Date();
      }
      render();
      refresh({ force: true });
      schedule();
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
    },
    // An entrypoint result: its view applies unless the user (or a link)
    // already navigated; its selection is a registered id resolved server-side.
    show(snapshot, { view = null, selection = null, preferences = null } = {}) {
      transport.useDemo?.(snapshot.provenance === 'demo');
      applyPreferences(preferences);
      if (['overview', 'review', 'usage'].includes(view) && !ui.touched.view) ui.view = view;
      ui.snapshot = snapshot;
      ui.signature = JSON.stringify({ ...snapshot, generatedAt: null });
      ui.connection = 'live';
      ui.lastOk = new Date();
      render();
      if (selection?.kind === 'run') navigate({ view: 'overview', runId: selection.id });
      else if (selection?.kind === 'review') navigate({ view: 'review', reviewId: selection.id });
      flushPendingRoute();
    },
    navigate,
    notify: (message) => toast(message),
    rerender: () => render(),
    refresh: () => refresh({ force: true }),
    stop() {
      clearTimeout(ui.timer);
      clearTimeout(toast.timer);
      ui.timer = null;
      ui.stopped = true;
    },
    fail(message) {
      ui.connection = 'lost';
      ui.error = message;
      render();
    },
  };
}
