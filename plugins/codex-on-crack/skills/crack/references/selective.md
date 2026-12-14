# Selective review

Use this after a scoped worker patch to decide whether a second model should inspect it. Every result still needs lead acceptance. No model starts and no changes are applied.

## Quick start

Keep a pristine source snapshot and a separate worker copy. Put the review policy and trusted tests outside both. Choose the scope and required checks before delegating. For example, save this as policy.json.

```json
{"version":1,"scope":["src/parse.js","src/format.js"],"risk":"routine","acceptance":1,"regression":1}
```

From this skill directory, run two independent trusted test commands. Each runs in the candidate directory. Choose a sandbox appropriate to the patch. The tool runs commands directly on the host and provides no sandbox.

```sh
node scripts/review.mjs worker /tmp/original /tmp/candidate /tmp/policy.json -- \
  /absolute/path/to/node --test /tmp/checks/feature.test.mjs --regression \
  /absolute/path/to/node --test /tmp/checks/compatibility.test.mjs
```

Each command must actually exercise the candidate, fail on zero tests or skips, and exit 0 on success or 1 for a failed suite. Other exit codes block the decision. In this mode both counts must be 1. Each suite has a 60 second limit and 64 KiB per output stream. Wrap verbose runners with a trusted summary script. No shell expansion occurs. The environment contains PATH, LANG, CI and PYTHONDONTWRITEBYTECODE.

Alternatively omit the separator and second command. Supply a single trusted evaluator returning JSON with exact expected case counts, for example `{"acceptance":{"passed":2,"total":2},"regression":{"passed":37,"total":38}}`. Set the policy counts to 2 and 38 respectively. The evaluator must exit 0 if measurement succeeded even when a case failed. Never rely on worker-provided scores.

## What happens next

| Action | Next step |
| --- | --- |
| lead-check | Inspect the patch and run independent final checks. A separate reviewer can be skipped if the task and repository allow it. |
| request-review | Reproduce the failing checks. If authorized, ask one reviewer to correct them. Rerun with `reviewed` in place of `worker` against the original baseline. |
| resolve | The follow-up still fails. Stop retries and resolve the discrepancy with the lead or user. |
| manual-review | Follow the project's review requirements. |
| block | Fix the assignment, inputs or evidence before proceeding. |

Exit codes are 0 for lead-check or unchanged, 1 for attention, and 2 for blocked. Before relying on an earlier decision, run `node scripts/review.mjs verify /tmp/candidate SHA256` using the candidate digest returned by the checker. Any change requires a new decision. Verification only compares the source digest. Rerun if policy, tests or environment changed.

Use small, separate, trusted source snapshots without caches or dependencies. Only a root .git entry is omitted. The scanner includes untracked files and modes and rejects links, special files, more than 20,000 entries, files above 16 MiB or trees above 128 MiB. Tests must leave the sources unchanged. Hashes detect differences at scan boundaries and cannot prevent transient changes. Keep secrets outside snapshots. Mark sensitive work explicitly. The path heuristic is an extra reminder, not a complete classifier. Always honor mandatory reviews, including on otherwise passing work. The lead owns the stage and retry limit. The CLI has no persistent counter.

## Check whether your tests catch known defects

Before relying on selective review for repeated tasks, prepare a known-good solution and separate copies with one representative fault each. Keep these fixtures outside the assignment. Give each faulty folder a distinct name. Use the same policy and trusted evaluator as the worker screen.

```sh
node scripts/calibrate.mjs /tmp/base /tmp/good /tmp/policy.json \
  /tmp/stale-replay /tmp/empty-input -- /absolute/path/to/evaluator
```

The command runs the control first and then up to 100 faulty copies. Only use trusted fixtures and an appropriately isolated evaluator. A zero exit means the checks caught every supplied fault. Exit 1 lists missed faults. Strengthen the checks or retain review. Exit 2 means invalid evidence, such as a failing control, duplicate snapshots, a sensitive change or an evaluator error. The command never launches a model or approves a patch.

Choose faults independently of the test author where possible. Include edge cases such as empty input and shared state. Confirm each seeded defect separately. Recheck after changing the evaluator, policy or source. Keep a separate holdout for final verification. Passing this sample does not predict coverage of unseen defects.

For line-delimited JSON, include a request ID containing a literal Unicode line separator (U+2028). A parser that splits on every Unicode line boundary can corrupt valid JSON. Check empty text separately from whitespace-only input, and mutate one replayed reply to verify that other replies and inputs remain independent. These cases exposed gaps in the local synthetic feature study.
