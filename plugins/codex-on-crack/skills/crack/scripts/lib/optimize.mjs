// Local decision support only. Never run a provider binary, infer a billing
// contract from a model ID, or promote an escalation rung to a primary role.
import fs from 'node:fs';
import path from 'node:path';
import { CrackError } from './io.mjs';
import { ROLE_NAME, TASK_CATEGORIES } from './roles.mjs';
import { EXTERNAL_LEAD_MODEL } from './lead-protocol.mjs';

const strategies = ['balanced', 'quality', 'speed', 'conserve', 'subscription-only'];
const MIN_TRIALS = 5;
const MAX_AGE = 15 * 60 * 1000;

function executable(name, searchPath) {
  const suffixes = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  return searchPath.split(path.delimiter).some(dir => path.isAbsolute(dir) && suffixes.some(suffix => {
    const file = path.join(dir, name + suffix);
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); }
    catch { return false; }
  }));
}

export function discover({ config, readiness, help = null, searchPath = process.env.PATH ?? '' }) {
  const codex = executable('codex', searchPath);
  const providers = Object.entries(config.model_providers ?? {}).filter(([id, spec]) => {
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ['openai', 'oss'].includes(id) || spec?.wire_api !== 'responses') return false;
    try {
      const u = new URL(spec.base_url);
      return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) && ['http:', 'https:'].includes(u.protocol)
        && !u.username && !u.password && !u.search && !u.hash;
    } catch { return false; }
  }).map(([id]) => id).sort();
  const primary = readiness.rungs.filter(r => r.kind === 'primary');
  return {
    codex_cli: codex, native_roles: primary.filter(r => !r.model.includes('/')).map(r => r.role),
    router_roles: primary.filter(r => r.model.includes('/')).map(r => r.role),
    loopback_providers: providers,
    claude: { cli_found: executable('claude', searchPath), adapter_model: EXTERNAL_LEAD_MODEL },
    copilot: { cli_found: executable('copilot', searchPath) },
    cloud: { advertised_by_supplied_exec_help: help === null ? null : /^\s*--cloud(?:[\s=]|$)/m.test(help) },
    note: 'Inventory only. External clients, accounts, limits, effective permissions and runtime support require separate verification.',
  };
}

function snapshots(limits, now) {
  const invalid = () => { throw new CrackError('invalid_limits', 'Expected version 1 route snapshots with unique agent names, exact models, billing and timestamped remaining percentages.'); };
  if (limits?.version !== 1 || !Array.isArray(limits.routes)) invalid();
  const map = new Map();
  for (const item of limits.routes) {
    if (typeof item?.agent !== 'string' || !/^crack_[a-z][a-z0-9_]{0,31}$/.test(item.agent)
        || map.has(item.agent) || typeof item.model !== 'string' || !item.model
        || !['subscription', 'metered', 'unknown'].includes(item.billing)
        || (item.remaining_pct !== null && !(Number.isFinite(item.remaining_pct) && item.remaining_pct >= 0 && item.remaining_pct <= 100))
        || typeof item.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(item.as_of)) invalid();
    const time = Date.parse(item.as_of);
    if (!Number.isFinite(time) || new Date(time).toISOString() !== item.as_of.replace(/(?<!\.\d{3})Z$/, '.000Z') || time > now) invalid();
    map.set(item.agent, { ...item, stale: now - time > MAX_AGE });
  }
  return map;
}

function history(rows, task, lead, rung) {
  const usable = rows.filter(r => r.category === task && r.mode === 'orchestrated' && r.status === 'finished'
    && r.declared_models.lead === lead && r.declared_models.workers.length === 1
    && r.declared_models.workers[0] === rung.model && r.declared_efforts.workers[0] === rung.effort
    && ['passed', 'failed'].includes(r.checks));
  const passed = usable.filter(r => r.checks === 'passed' && r.human_quality === 'usable');
  const minutes = passed.map(r => r.elapsed_wall_minutes).filter(x => Number.isFinite(x) && x > 0).sort((a,b) => a - b);
  const n = minutes.length;
  return { trials: usable.length, accepted: passed.length,
    median_accepted_minutes: n >= MIN_TRIALS ? (minutes[(n - 1) >> 1] + minutes[n >> 1]) / 2 : null };
}

// Ranking only applies a factor when every remaining candidate has comparable
// evidence. Tie groups remain explicit; input order never breaks a tie.
export function optimize({ readiness, task, role, strategy = 'balanced', vision = false, minContext,
  limits = { version: 1, routes: [] }, rows = [], now = Date.now() }) {
  if (!TASK_CATEGORIES.includes(task) || !strategies.includes(strategy)
      || (role !== undefined && (typeof role !== 'string' || !ROLE_NAME.test(role)))
      || (minContext !== undefined && (!Number.isSafeInteger(minContext) || minContext <= 0))) {
    throw new CrackError('usage', 'Check the task, strategy, role and context requirements.');
  }
  const limitsByAgent = snapshots(limits, now);
  const candidates = [], excluded = [], reasons = [];
  for (const r of readiness.rungs) {
    if (r.kind !== 'primary' || (role && r.role !== role)) continue;
    const issues = [];
    const route = limitsByAgent.get(r.agent);
    const state = !route ? 'unknown' : route.model !== r.model ? 'model-mismatch' : route.stale ? 'stale' : 'current';
    const billing = state === 'current' ? route.billing : 'unknown';
    const remaining = state === 'current' ? route.remaining_pct : null;
    if (!readiness.delegation.ready || r.file !== 'in-sync') issues.push('not-ready');
    if (!role && !(r.tasks ?? (r.role === 'builder' ? ['implementation'] : [])).includes(task)) issues.push('task');
    if (r.writes !== ['implementation','tests','ui'].includes(task)) issues.push('permissions');
    if (vision && r.vision !== true) issues.push('vision');
    if (minContext && !(r.context_window >= minContext)) issues.push('context');
    if (remaining === 0) issues.push('exhausted');
    if (strategy === 'subscription-only' && billing !== 'subscription') issues.push('subscription-unverified');
    if (issues.length) { excluded.push({ agent: r.agent, reasons: issues, snapshot: state }); continue; }
    candidates.push({ agent: r.agent, role: r.role, model: r.model, effort: r.effort, snapshot: state,
      billing, remaining_pct: remaining, history: history(rows, task, readiness.root_model, r) });
  }
  let pool = [...candidates];
  const prefer = (label, score) => {
    if (pool.length < 2) return;
    const scores = pool.map(score);
    if (!scores.every(Number.isFinite)) { reasons.push('Skipped ' + label + ' due to incomplete evidence.'); return; }
    const best = Math.max(...scores);
    const finalists = pool.filter((_, i) => scores[i] === best);
    if (finalists.length < pool.length) reasons.push('Preferred ' + label + '.');
    pool = finalists;
  };
  const quality = () => prefer('higher smoothed acceptance', ({ history: h }) => h.trials >= MIN_TRIALS ? (h.accepted + 1) / (h.trials + 2) : null);
  const speed = () => prefer('shorter median accepted wall time', ({ history: h }) => h.median_accepted_minutes === null ? null : -h.median_accepted_minutes);
  const headroom = () => prefer('higher reported remaining percentage', c => c.remaining_pct);
  if (strategy === 'speed') { speed(); quality(); }
  else if (strategy === 'conserve') { headroom(); quality(); }
  else if (strategy === 'quality') quality();
  else { quality(); headroom(); speed(); }
  const recommended = pool.length === 1 ? pool[0] : null;
  return { ok: readiness.delegation.ready, status: !readiness.delegation.ready ? 'not-ready'
    : recommended ? 'recommended' : pool.length ? 'needs-choice' : 'no-match',
    task, strategy, recommended, candidates, excluded, finalists: pool.map(r => r.agent), reasons,
    problems: readiness.problems.map(p => p.code), dispatch_authorized: false,
    runtime_verified: false, inference_request_made: false,
    note: 'Advisory only. Verify the active lead, worker, permissions, account and billing before dispatch. Trial outcomes are human reports for the whole workflow.' };
}
