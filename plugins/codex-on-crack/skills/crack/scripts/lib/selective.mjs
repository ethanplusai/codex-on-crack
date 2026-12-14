import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const validPath = (value) =>
  typeof value === 'string' &&
  value.length <= 512 &&
  !/[\\:\x00-\x1f\x7f]/.test(value) &&
  value.split('/').every((part) => part && !['.', '..', '.git'].includes(part));
function requireOk(ok, reason) {
  if (!ok) throw Error(reason);
}
function exact(obj, keys) {
  requireOk(
    obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k)),
    'Unexpected or missing fields',
  );
}
const count = (n) => Number.isSafeInteger(n) && n > 0 && n <= 10000000;
export function policy(input) {
  exact(input, ['version', 'scope', 'risk', 'acceptance', 'regression']);
  requireOk(
    input.version === 1 && ['routine', 'sensitive'].includes(input.risk),
    'Unknown review policy',
  );
  requireOk(
    Array.isArray(input.scope) &&
      input.scope.length > 0 &&
      input.scope.length <= 512 &&
      input.scope.every(validPath) &&
      new Set(input.scope).size === input.scope.length,
    'Invalid assignment',
  );
  requireOk(
    count(input.acceptance) && count(input.regression),
    'Both suites require positive case counts',
  );
  return input;
}
export function decide(plan, changes, checks, stage = 'worker') {
  policy(plan);
  requireOk(['worker', 'reviewed'].includes(stage), 'Invalid stage');
  requireOk(
    Array.isArray(changes) && changes.every(validPath),
    'Invalid change list',
  );
  const result = {
    stage,
    requiresLeadAcceptance: true,
    dispatch: false,
    changes,
  };
  if (!changes.length)
    return { ...result, action: 'block', reason: 'empty-patch' };
  const outside = changes.filter((f) => !plan.scope.includes(f));
  if (outside.length)
    return { ...result, action: 'block', reason: 'outside-scope', outside };
  exact(checks, ['acceptance', 'regression']);
  const failures = [];
  for (const group of ['acceptance', 'regression']) {
    const r = checks[group];
    exact(r, ['passed', 'total']);
    requireOk(
      r.total === plan[group] &&
        Number.isSafeInteger(r.passed) &&
        r.passed >= 0 &&
        r.passed <= r.total,
      'Incomplete or malformed ' + group + ' evidence',
    );
    if (r.passed !== r.total) failures.push(group);
  }
  if (
    plan.risk === 'sensitive' ||
    changes.some((f) =>
      /(^|[/. _-])(auth|login|billing|payments?|permissions?|secrets?|migrations?|credentials?|deploy|workflows|security|authn|oauth|secrets|tokens?|roles?|access|passwords?|invoices?|iam|\.env)([/. _-]|$)/i.test(
        f,
      ),
    )
  ) {
    return {
      ...result,
      checks,
      failures,
      action: 'manual-review',
      reason: 'sensitive-change',
    };
  }
  if (failures.length)
    return {
      ...result,
      checks,
      failures,
      action: stage === 'worker' ? 'request-review' : 'resolve',
      reason: 'failed-checks',
    };
  return { ...result, checks, action: 'lead-check', reason: 'checks-passed' };
}
// For bounded source snapshots. Reject links and special files instead of following them.
export function snapshot(root) {
  const files = new Map();
  let bytes = 0,
    entries = 0;
  function walk(prefix) {
    for (const name of fs.readdirSync(path.join(root, prefix)).sort()) {
      if (!prefix && name === '.git') continue;
      const rel = prefix ? prefix + '/' + name : name,
        file = path.join(root, rel);
      requireOk(
        validPath(rel) && ++entries <= 20000,
        'Unsupported path or too many files',
      );
      const st = fs.lstatSync(file);
      if (st.isDirectory()) {
        walk(rel);
        continue;
      }
      requireOk(
        st.isFile() &&
          st.nlink === 1 &&
          st.size <= 16777216 &&
          (bytes += st.size) <= 134217728,
        'Use a small source snapshot without links or special files',
      );
      const fd = fs.openSync(
        file,
        fs.constants.O_RDONLY |
          (fs.constants.O_NOFOLLOW ?? 0) |
          (fs.constants.O_NONBLOCK ?? 0),
      );
      try {
        const info = fs.fstatSync(fd);
        requireOk(
          info.dev === st.dev &&
            info.ino === st.ino &&
            info.size === st.size &&
            info.isFile(),
          'Source changed during scan',
        );
        files.set(rel, [info.mode & 511, hash(fs.readFileSync(fd))]);
      } finally {
        fs.closeSync(fd);
      }
    }
  }
  walk('');
  return { files, digest: hash(JSON.stringify([...files])) };
}
export function screen(base, candidate, plan, command, stage = 'worker') {
  policy(plan);
  const a = fs.realpathSync(base),
    b = fs.realpathSync(candidate);
  const inside = (x, y) => {
    const r = path.relative(x, y);
    return !path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep);
  };
  requireOk(!inside(a, b) && !inside(b, a), 'Use separate source trees');
  const left = snapshot(a),
    right = snapshot(b);
  const changes = [...new Set([...left.files.keys(), ...right.files.keys()])]
    .filter(
      (f) =>
        JSON.stringify(left.files.get(f)) !==
        JSON.stringify(right.files.get(f)),
    )
    .sort();
  const info = {
    base: left.digest,
    candidate: right.digest,
    policy: hash(JSON.stringify(plan)),
  };
  if (!changes.length || changes.some((f) => !plan.scope.includes(f)))
    return { ...info, ...decide(plan, changes, null, stage) };
  requireOk(
    command.length &&
      path.isAbsolute(command[0]) &&
      !inside(b, fs.realpathSync(command[0])),
    'Supply an absolute trusted evaluator outside the candidate',
  );
  const invoke = (argv) => {
    requireOk(
      snapshot(b).digest === right.digest,
      'Candidate changed between checks',
    );
    const r = spawnSync(argv[0], argv.slice(1), {
      cwd: b,
      env: {
        PATH: process.env.PATH,
        LANG: 'C',
        CI: '1',
        PYTHONDONTWRITEBYTECODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 65536,
      killSignal: 'SIGKILL',
    });
    requireOk(
      !r.error && r.status !== null,
      'Evaluator failed or exceeded limits',
    );
    return r;
  };
  let checks, evidence;
  if (command.includes('--regression')) {
    const j = command.indexOf('--regression');
    const second = command.slice(j + 1);
    requireOk(
      plan.acceptance === 1 &&
        plan.regression === 1 &&
        second.length &&
        path.isAbsolute(second[0]) &&
        !inside(b, fs.realpathSync(second[0])) &&
        !second.includes('--regression'),
      'Use two absolute test commands and set both counts to 1',
    );
    const first = command.slice(0, j);
    requireOk(
      JSON.stringify(first) !== JSON.stringify(second),
      'Use independent test commands',
    );
    const suite = (argv) => {
      const r = invoke(argv);
      requireOk(
        r.status === 0 || r.status === 1,
        'Unexpected test runner exit',
      );
      return { passed: r.status === 0 ? 1 : 0, total: 1 };
    };
    checks = { acceptance: suite(first), regression: suite(second) };
    evidence = hash(JSON.stringify([command, checks]));
  } else {
    const r = invoke(command);
    requireOk(r.status === 0, 'Evaluator failed');
    try {
      checks = JSON.parse(r.stdout);
    } catch {
      throw Error('Evaluator must print a JSON object');
    }
    evidence = hash(r.stdout);
  }

  requireOk(
    snapshot(a).digest === left.digest && snapshot(b).digest === right.digest,
    'Source changed during evaluation',
  );
  const verdict = decide(plan, changes, checks, stage);
  if (
    verdict.action === 'lead-check' &&
    changes.some(
      (f) =>
        !right.files.has(f) ||
        (left.files.has(f) && left.files.get(f)[0] !== right.files.get(f)[0]),
    )
  ) {
    verdict.action = 'manual-review';
    verdict.reason = 'deletion-or-mode-change';
  }
  return { ...info, evidence, ...verdict };
}
