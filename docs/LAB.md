# Arena | local preview 3.0.0-local.1

## What to use

| Goal | Tool | Boundary |
| --- | --- | --- |
| Pick an eligible worker using quality, latency and remaining quota | [Optimize](OPTIMIZE.md) | Local history and supplied quota snapshots. No account polling. |
| Review with a named Claude model, Copilot or Cloud | [Adapters](ADAPTERS.md) | Explicit approval. Cloud needs separate permission. |
| Resume failed work with a smaller assignment | [Recovery](RECOVERY.md) | Two approved handoffs at most. No unattended retry. |
| Compare competing changes | [Arena](../plugins/codex-on-crack/skills/crack/references/lab.md) | Trusted patches and checks only. Lead retains acceptance. |
| Find runs needing attention | Panel overview | Inspect before retrying. No automatic dispatch. |

The local preview includes the earlier isolated worker branch. The host model, installed plugins, account settings and global routing remain unchanged. Use Node 24.15+ and the pinned panel dependencies. External adapters require their respective clients. This preview was tested on macOS with local fixtures for provider behavior. Native Windows, live cloud execution, live subscription accounting and host event delivery remain separate acceptance gates.

## Operating plan

1. Start from a clean baseline. Bind a single checkout, agreed tests, exact model and allowed spend. Prefer deterministic checks over another inference when alternatives are few.
2. Use the optimizer only after confirming the worker can do the job. With thin history, present ties. Record outcomes with the existing trial command.
3. For an explicit Arena request, blind the author names, use fresh contexts, hold the checks fixed and reserve a final test suite. Stop proposing candidates at the first perfect visible result or the authorized cap. A passing score still needs lead review.
4. On a failure, inspect pending edits and verify the checkpoint. Retry only remaining work after specific authorization. Reconcile unknown remote results before any subsequent request.
5. Before broad rollout, validate each supported host and provider on disposable workspaces, test native Windows paths, and repeat the study on multi-file issues with matched budgets, blind maintainability review and time-to-accepted-change. Keep these outcomes separate from small-task findings.

## Reproduce locally

Run from the repository root. Python 3 and Node 24 are required. Use local Ollama with qwen3:8b already installed. The harness never pulls models. The observed model manifest SHA-256 was 500a1f067a9f782620b40bee6f7b0c89e17ae61f686b92c24933e4ca4b2b8b41.

```sh
D=$(mktemp -d)
node scripts/lab/fixtures.mjs > "$D/tasks.json"
node scripts/lab/run.mjs "$D/tasks.json" "$D/trials.jsonl"
node scripts/lab/generate.mjs "$D/generation.jsonl"
node scripts/lab/audit.mjs "$D/tasks.json" "$D/trials.jsonl" "$D/generation.jsonl" "$D/data.json"
node scripts/lab/render.mjs "$D/data.json" "$D/Arena.html"
```

For replay without inference, copy the original two JSONL files into D and skip run and generate. A fresh model run can differ across backends. The local evidence archive includes the task IDs, per-candidate choices, request fingerprints, scores, request timing and token counters. The audit compares repairs with the regenerated behavior tables and reevaluates all Python solutions. After recording the initial runs we removed duplicate input values without changing the original partition boundaries. All 163 sites, candidate selections and all-or-nothing outcomes were unchanged. Original request keys are preserved in the raw archive.

## Scope of evidence

The JavaScript corpus mutates one operator at a time in trusted, pinned CommonJS sources, using a fresh child per package. Inputs come from a deterministic local fixture set. A task must distinguish at least one mutation in the reserved checks, so this is a diagnostic sample. Cookie and punycode exceeded preflight resource limits. Four packages had no eligible site. The remaining 23 supplied 163 sites. Visible scores alone decide the winner. Equivalent behavior on these inputs does not prove semantic equivalence on all inputs.

The Python corpus was authored independently of model outputs. There are 40 tasks in eight domains. The evaluator accepts only a narrow expression grammar with no imports, file access or general code execution. Unsupported expressions score zero. It is intended for the supplied local corpus only. The raw and backtick-normalized numbers are two analyses of the same 120 responses. Timing includes queueing on shared hardware. The early-stop estimate replays recorded decisions and does not measure wall-clock speedup. The tests exercise selection, not the entire multi-provider system.
