# Choosing workers from local evidence

Run these commands from `plugins/codex-on-crack/skills/crack` with Node 24.15+.

```sh
node scripts/optimize.mjs --task implementation
node scripts/optimize.mjs --task ui --vision --min-context 32000 --trials /path/to/pilot
node scripts/optimize.mjs --task review --role reviewer --strategy subscription-only --limits /path/to/quota.json
```

Use a recommendation to propose a worker. Before delegating, confirm the active lead, effective provider, permissions, account, billing and user authorization. The command cannot authorize or start work. It never runs clients, reads login credentials, calls a provider, changes settings or dispatches a fallback.

## Reading a decision

- `recommended` means one configured primary worker passed the filters or won the comparison. An only candidate can qualify without history.
- `needs-choice` means multiple finalists remain. Review the evidence with the user.
- `no-match` means no primary worker meets the requirements. Check `excluded`.
- `not-ready` means the static configuration check failed or no managed roles exist. Check `doctor.mjs` before relying on a role. This status and invalid inputs return exit code 2.

As with `select.mjs`, tasks are `implementation`, `ui`, `tests`, `review` and `research`. Explicit `--role` overrides the task mapping only. Write permissions, image input and minimum context still apply. Pass `--profile`, `--home` or `--codex-home` to inspect a specific installation.

The `discovery` field reports configured native and routed primary roles, local loopback Responses provider names, and Codex, Claude and Copilot executable presence. To inspect Cloud flag support, pass `--exec-help FILE` with a previously saved copy of `codex exec --help`. Without that file the flag is unknown. Discovery alone cannot establish login, runtime compatibility, serving identity or availability. External clients and Cloud are inventory only.

## Strategies

Each factor compares only the remaining finalists. A missing value for any finalist skips the factor for everyone. Exact ties stay unresolved.

| Strategy | Comparison order |
| --- | --- |
| `balanced` (default) | Acceptance, remaining percentage, speed |
| `quality` | Acceptance |
| `speed` | Speed, acceptance |
| `conserve` | Remaining percentage, acceptance |
| `subscription-only` | Require current declared subscription billing, then use balanced order |

The optional `--trials` directory uses the same start and finish records as `trial.mjs list`. The comparison includes finished single-worker orchestrated trials with matching task category, configured lead model, worker model and worker effort. Trials without reported checks are omitted. Missing lead or worker effort prevents a match.

Acceptance requires usable human quality and reported passing checks. After five comparable trials the score is `(accepted + 1) / (trials + 2)`. Speed uses the median positive wall time of at least five accepted trials, including pauses. These are reports about complete workflows. Assignment difficulty, lead effort, project, routing and human judgment may vary. Use controlled comparisons for claims about model performance or savings.

## Optional local quota file

Supply a version 1 JSON file from your own trusted observations. Replace the illustrative timestamp with the actual UTC observation time. Use a single entry per agent.

```json
{
  "version": 1,
  "routes": [
    {
      "agent": "crack_builder",
      "model": "deepseek/deepseek-v4.1-flash",
      "billing": "subscription",
      "remaining_pct": 64,
      "as_of": "2026-12-12T12:00:00Z"
    }
  ]
}
```

Billing accepts `subscription`, `metered` or `unknown`. Use `null` for an unknown percentage. Current zero capacity excludes the route in every strategy. Missing, mismatched or older-than-15-minute observations leave billing and capacity unknown. Future timestamps and percentages outside 0–100 are rejected. Refresh after any account or provider change. A relative percentage does not tell you the absolute capacity, reset schedule or cost of a request.

## Measure a subscription window

Use the same signed-in account, device and source at both endpoints. Keep other work on the account paused, record a quiet interval first and allow for delayed updates after the last task. Run these commands from the skill directory. Keep the measurements outside project snapshots.

```sh
node scripts/quota.mjs codex /absolute/path/to/codex > /tmp/codex-before.json
# Run a batch, then take a second reading.
node scripts/quota.mjs codex /absolute/path/to/codex > /tmp/codex-after.json
node scripts/quota.mjs delta /tmp/codex-before.json /tmp/codex-after.json
```

The Codex command runs the installed CLI over stdio, checks for a ChatGPT account and requests account/rateLimits/read. It starts no model turn. Only point-in-time percentages, durations and timestamps are emitted. Use a trusted CLI. No account identifier is saved, so verify account continuity yourself.

For Claude, read an existing Claude Code subscription run locally. The stream may contain private material. Do not share the raw stream.

```sh
node scripts/quota.mjs claude /absolute/path/to/run/stdout.jsonl
```

The command extracts the last available rate limit event and uses the original stream file modification time as an approximate timestamp. Events may arrive before completion and have coarse precision. Do not use a copied file with a changed timestamp. Prefer refreshed /usage readings before and after a full batch. Keep stream and display observations separate. A missing event or window is unknown. Confirm that usage credits are off.

For manual observations, use one array of rows per endpoint. Each row has provider (codex or claude), minutes, observedAt and resetsAt in Unix seconds, and used in percentage points. Compare with delta. The command rejects mismatched windows, resets and backwards movement. A flat reading can hide consumption. Even a multi-point change covers all activity on that account.

Count a completed task only after independent checks. Include failed attempts and review usage in the batch. Report each provider separately. Percentages from different plans cannot be added. A projection needs repeatable movement above display precision on both accounts and a stable quality threshold. Keep mandatory lead review in the measured workflow when estimating end-to-end capacity.
