// Deterministic, blinded candidate selection. Only visible scores enter this function.
export function selectCandidate(candidates, total) {
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    !Number.isSafeInteger(total) ||
    total <= 0
  )
    throw Error('Invalid trial');
  return candidates.reduce((best, c, i) => {
    if (!Number.isSafeInteger(c.passed) || c.passed < 0 || c.passed > total)
      throw Error('Invalid score');
    return c.passed > candidates[best].passed ? i : best;
  }, 0);
}
export function rank(rows) {
  if (
    !rows.length ||
    new Set(rows.map((r) => r.id)).size !== rows.length ||
    rows.some((r) => typeof r.id !== 'string' || !/^[-.\w]{1,80}$/.test(r.id))
  )
    throw Error('Unique candidate IDs required');
  const total = rows[0].total;
  if (
    rows.some(
      (r) =>
        r.total !== total ||
        typeof r.suite !== 'string' ||
        !r.suite.trim() ||
        r.suite !== rows[0].suite,
    )
  )
    throw Error('Use identical checks');
  const i = selectCandidate(rows, total);
  return {
    selected: rows[i].id,
    passed: rows[i].passed,
    total,
    tied: rows.filter((r) => r.passed === rows[i].passed).map((r) => r.id),
    requiresReview: true,
  };
}

// With stable ties, a perfect visible score can never be displaced.
export function nextStep(rows, budget) {
  if (
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    budget > 32 ||
    !Array.isArray(rows) ||
    rows.length > budget
  )
    throw Error('Invalid candidate budget');
  if (!rows.length) return { action: 'request', remaining: budget };
  const top = rank(rows);
  const stop = top.passed === top.total || rows.length === budget;
  return {
    ...top,
    action: stop ? 'review' : 'request',
    remaining: budget - rows.length,
  };
}
