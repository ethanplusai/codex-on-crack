export function requireValid(value, message) {
  if (!value) throw Error(message);
}
export function validate(row) {
  requireValid(row && ['codex', 'claude'].includes(row.provider) &&
    Number.isSafeInteger(row.observedAt) && row.observedAt > 0 &&
    Number.isSafeInteger(row.resetsAt) && row.resetsAt > row.observedAt &&
    Number.isSafeInteger(row.minutes) && row.minutes > 0 &&
    row.resetsAt - row.observedAt <= row.minutes * 60 &&
    Number.isFinite(row.used) && row.used >= 0 && row.used <= 100,
    'Missing, expired or invalid subscription window');
  return row;
}
export function delta(start, end) {
  validate(start);
  validate(end);
  requireValid(start.provider === end.provider && start.minutes === end.minutes &&
    start.resetsAt === end.resetsAt && end.observedAt > start.observedAt &&
    end.used >= start.used, 'Incomparable observations or quota reset');
  const points = Math.round((end.used - start.used) * 1e6) / 1e6;
  return { provider: start.provider, minutes: start.minutes, points,
    signal: points <= 1 ? 'low-resolution' : 'account-change',
    taskAttribution: 'unverified' };
}
export function claude(event, observedAt) {
  const info = event?.rate_limit_info;
  requireValid(event?.type === 'rate_limit_event' && info?.isUsingOverage === false &&
    info.status === 'allowed', 'No confirmed included Claude usage');
  const rows = [];
  for (const [name, minutes] of [['seven_day', 10080], ['five_hour', 300]]) {
    const w = info.unifiedWindows?.[name];
    if (!w) continue;
    requireValid(Number.isFinite(w.utilization) && w.utilization >= 0 &&
      w.utilization <= 1, 'Invalid utilization');
    rows.push(validate({ provider: 'claude', observedAt, minutes,
      resetsAt: w.resetsAt, used: Math.round(w.utilization * 1e8) / 1e6 }));
  }
  requireValid(rows.length, 'No Claude usage windows');
  return rows;
}
export function codex(result, observedAt) {
  const r = result?.rateLimits;
  requireValid(r?.limitId === 'codex' && r.planType && r.planType !== 'unknown',
    'No Codex plan window');
  const rows = [r.primary, r.secondary].filter(Boolean).map(w => validate({
    provider: 'codex', observedAt, minutes: w.windowDurationMins,
    used: w.usedPercent, resetsAt: w.resetsAt,
  }));
  requireValid(rows.length, 'No Codex usage windows');
  return rows;
}

// Keep only allowlisted numeric fields, even for user-supplied run summaries.
export function windowsFor(rows, provider, now) {
  if (!Array.isArray(rows) || rows.length > 2) return [];
  const minutesSeen = new Set();
  try {
    return rows.map(row => {
      const { minutes, observedAt, resetsAt, used } = validate(row);
      requireValid(row.provider === provider && observedAt <= now &&
        [300, 10080].includes(minutes) && !minutesSeen.has(minutes), 'Unexpected window');
      minutesSeen.add(minutes);
      const base = row.baseline;
      const baseline = base && Number.isSafeInteger(base.observedAt) &&
        base.observedAt > 0 && base.observedAt < observedAt && base.resetsAt === resetsAt &&
        resetsAt - base.observedAt <= minutes * 60 && Number.isFinite(base.used) &&
        base.used >= 0 && base.used <= used
          ? { observedAt: base.observedAt, resetsAt, used: base.used } : null;
      return { provider, minutes, observedAt, resetsAt, used, ...(baseline ? { baseline } : {}) };
    });
  } catch { return []; }
}

export function sessionWindows(raw, at) {
  if (!raw || raw.limit_id !== 'codex' || !['pro','plus','team','business','enterprise','edu'].includes(raw.plan_type)) return [];
  const read = w => w && ({ windowDurationMins: w.window_minutes, usedPercent: w.used_percent, resetsAt: w.resets_at });
  try {
    return codex({ rateLimits: { limitId: raw.limit_id, planType: raw.plan_type,
      primary: read(raw.primary), secondary: read(raw.secondary) } }, Math.floor(Date.parse(at) / 1000));
  } catch { return []; }
}

 // Compare observations from a single source within one uninterrupted window.
export function accumulate(previous, next) {
  return next.map(row => {
    const last = previous?.find(w => w.provider === row.provider && w.minutes === row.minutes);
    if (!last || last.resetsAt !== row.resetsAt || last.used > row.used ||
        last.observedAt > row.observedAt) return row;
    const { observedAt, resetsAt, used } = last.baseline ?? last;
    return observedAt < row.observedAt ? { ...row, baseline: { observedAt, resetsAt, used } } : row;
  });
}
