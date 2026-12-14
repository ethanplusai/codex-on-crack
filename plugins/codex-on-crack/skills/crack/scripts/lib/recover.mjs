// Recovery is a local, human-reviewed handoff. It never launches a worker.
import fs from 'node:fs';
import path from 'node:path';
import { CrackError, refuseSymlinks, sha256 } from './io.mjs';

const MAX_HANDOFFS = 2;
const MAX_JSON = 128 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const MODEL = /^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,159}$/;
const digest = value => sha256(JSON.stringify(value));
function check(condition, message) {
  if (!condition) throw new CrackError('recovery_refused', message);
}
function directory(input) {
  check(typeof input === 'string' && path.isAbsolute(input), 'Use an absolute directory.');
  check(fs.lstatSync(input).isDirectory(), 'Expected a real directory.');
  return fs.realpathSync(input);
}
function read(file, limit = MAX_JSON) {
  refuseSymlinks(file);
  const before = fs.lstatSync(file);
  check(before.isFile() && before.nlink === 1 && before.size <= limit, 'Expected a bounded, single-link file.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    check(stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size && stat.isFile(), 'File changed during review.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      check(count > 0, 'Short file read.');
      offset += count;
    }
    const after = fs.fstatSync(fd);
    check(after.ctimeMs === before.ctimeMs && after.size === before.size, 'File changed during review.');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function json(file) { return JSON.parse(read(file).toString('utf8')); }

function failedRun(dir) {
  const status = json(path.join(dir, 'status.json'));
  check(status?.version === 1 && ['failed', 'timed_out'].includes(status.status)
    && typeof status.id === 'string' && ID.test(status.id)
    && typeof status.provider === 'string' && ID.test(status.provider)
    && typeof status.model === 'string' && MODEL.test(status.model)
    && typeof status.finishedAt === 'string' && Number.isFinite(Date.parse(status.finishedAt)),
    'Only a finished, failed or timed-out worker is eligible.');
  return status;
}
function normalizedPlan(file) {
  const plan = json(path.resolve(file));
  check(plan?.version === 1 && Object.keys(plan).every(k =>
    ['version', 'workspace', 'provider', 'model', 'sandbox', 'remaining', 'files'].includes(k)),
    'Invalid plan or unsupported option.');
  check(typeof plan.provider === 'string' && ID.test(plan.provider)
    && typeof plan.model === 'string' && MODEL.test(plan.model)
    && !/^(auto|default)$/i.test(plan.model)
    && ['read-only', 'workspace-write'].includes(plan.sandbox), 'Specify a provider, model and sandbox.');
  check(Array.isArray(plan.remaining) && plan.remaining.length > 0 && plan.remaining.length <= 64
    && plan.remaining.every(id => typeof id === 'string' && ID.test(id))
    && new Set(plan.remaining).size === plan.remaining.length, 'List unique remaining task IDs.');
  check(Array.isArray(plan.files) && plan.files.length > 0 && plan.files.length <= 64
    && new Set(plan.files).size === plan.files.length, 'Review 1–64 unique files.');
  return plan;
}
function snapshot(workspace, files) {
  let budget = MAX_FILE * 4;
  return files.map(name => {
    check(typeof name === 'string' && name.length <= 512 && name.split('/').every(
      part => /^[a-zA-Z0-9_@.+-]+$/.test(part) && !['.', '..', '.git'].includes(part.toLowerCase())),
    'Use safe workspace-relative file names.');
    const file = path.join(workspace, name);
    refuseSymlinks(file);
    // A missing file is a checkpoint too; its later appearance invalidates approval.
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return { name, sha256: null };
    const bytes = read(file, Math.min(budget, MAX_FILE));
    budget -= bytes.length;
    return { name, sha256: sha256(bytes), mode: fs.statSync(file).mode & 0o777 };
  });
}
function receiptFile(root, attempt) {
  return path.join(root, 'recovery-' + attempt + '.json');
}
function ledger(root) {
  const receipts = [];
  for (let attempt = 1; attempt <= MAX_HANDOFFS; attempt++) {
    const file = receiptFile(root, attempt);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) continue;
    const item = json(file);
    check(receipts.length + 1 === attempt && item?.handoff?.attempt === attempt
      && HASH.test(item.approval) && digest(item.handoff) === item.approval
      && item.handoff.previous === (receipts.at(-1)?.approval ?? null), 'Invalid recovery ledger.');
    receipts.push(item);
  }
  return receipts;
}
export function recover(command, { run, failed, plan, approval }) {
  check(['preview', 'approve', 'verify'].includes(command), 'Choose preview, approve or verify.');
  const root = directory(run);
  const original = failedRun(root);
  const request = normalizedPlan(plan);
  const workspace = directory(request.workspace);
  check(workspace === original.workspace, 'Plan and worker workspace differ.');
  const records = ledger(root);
  const current = command === 'verify' ? records.pop() : null;
  if (command === 'verify') check(current && current.approval === approval, 'Only the latest approved handoff can be verified.');
  check(records.length < MAX_HANDOFFS, 'Recovery limit reached. Return to the lead.');
  const previous = records.at(-1);
  let source = original;
  if (previous) {
    check(previous.handoff.root === digest([root, original]), 'The original run has changed.');
    check(failed, 'Supply a distinct failed retry run before another handoff.');
    check(directory(failed) === previous.handoff.nextRun, 'The failed worker is outside the assigned retry slot.');
    source = failedRun(previous.handoff.nextRun);
    check(source.workspace === workspace && source.id !== original.id
      && source.provider === previous.handoff.provider && source.model === previous.handoff.model
      && Date.parse(source.startedAt) >= Date.parse(previous.approvedAt)
      && Date.parse(source.finishedAt) >= Date.parse(source.startedAt),
      'The retry does not match the approved worker, workspace or time window.');
    check(request.remaining.every(id => previous.handoff.remaining.includes(id))
      && request.files.every(file => previous.handoff.files.some(f => f.name === file))
      && (previous.handoff.sandbox === 'workspace-write' || request.sandbox === 'read-only'),
      'Retry would expand the approved scope.');
  } else check(failed === undefined, 'Use the original failed run for the first handoff.');
  const nextRun = path.join(root, 'retry-' + (records.length + 1));
  check(!fs.lstatSync(nextRun, { throwIfNoEntry: false }), 'The assigned retry directory has already been used.');
  const handoff = {
    version: 1, attempt: records.length + 1, maxAttempts: MAX_HANDOFFS,
    root: digest([root, original]), previous: previous?.approval ?? null,
    source: digest(source), reason: source.status, workspace, nextRun,
    provider: request.provider, model: request.model, sandbox: request.sandbox,
    remaining: request.remaining, files: snapshot(workspace, request.files),
  };
  const fingerprint = digest(handoff);
  if (command === 'preview') return { status: 'needs_approval', fingerprint, handoff };
  check(typeof approval === 'string' && approval === fingerprint, 'Stale checkpoint or missing approval. Review a new preview.');
  if (command === 'approve') {
    const receipt = { handoff, approval, approvedAt: new Date().toISOString() };
    // An exclusive slot prevents concurrent approvals spending the same attempt.
    fs.writeFileSync(receiptFile(root, handoff.attempt), JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return { status: command === 'approve' ? 'recorded' : 'verified', fingerprint, handoff, launched: false };
}

const EVENTS = ['SubagentStart', 'SubagentStop', 'PreModelRequest', 'PostModelRequest'];
function pseudonym(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 ? sha256(value) : null;
}
export function recordHook(event, { workspace, state }) {
  const root = directory(workspace);
  check(EVENTS.includes(event?.hook_event_name), 'Unsupported event.');
  if (typeof event.cwd !== 'string' || !path.isAbsolute(event.cwd) || fs.realpathSync(event.cwd) !== root) return;
  const dir = directory(state);
  const rel = path.relative(root, dir);
  check(path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep), 'Hook state must be outside the workspace.');
  const stat = fs.statSync(dir);
  check(process.platform === 'win32' || (stat.uid === process.getuid() && !(stat.mode & 0o077)), 'Use private hook storage.');
  const row = { event: event.hook_event_name, at: new Date().toISOString(), session: pseudonym(event.session_id),
    agent: pseudonym(event.agent_id), turn: pseudonym(event.turn_id), model: pseudonym(event.model) };
  check(row.session && (!row.event.startsWith('Subagent') || row.agent), 'Missing lifecycle identity.');
  if (row.event === 'PostModelRequest') {
    check(['completed', 'cancelled', 'failed'].includes(event.status), 'Invalid model status.');
    row.status = event.status;
    for (const key of ['input_tokens', 'output_tokens', 'cached_input_tokens']) {
      const count = event.token_usage?.[key];
      if (Number.isSafeInteger(count) && count >= 0) row[key] = count;
    }
  }
  const target = path.join(dir, 'events-' + sha256(root) + '.jsonl');
  refuseSymlinks(target);
  const before = fs.lstatSync(target, { throwIfNoEntry: false });
  check(!before || before.isFile(), 'Unsafe lifecycle log.');
  const fd = fs.openSync(target, fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY
    | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0), 0o600);
  try {
    const info = fs.fstatSync(fd);
    check(info.isFile() && info.nlink === 1 && info.size < MAX_FILE
      && (process.platform === 'win32' || (info.uid === process.getuid() && !(info.mode & 0o077))),
      'Lifecycle log full or unsafe.');
    fs.writeSync(fd, JSON.stringify(row) + '\n');
  } finally { fs.closeSync(fd); }
}
