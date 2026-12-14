# Local tools

Use Node 24.15+ from the crack skill directory. All commands preserve the lead.

- `node scripts/optimize.mjs --task tests --strategy balanced` accepts optional `--trials DIR` and `--limits FILE`. Strategies include quality, speed, conserve and subscription-only.
- `node scripts/adapter.mjs preview < request.json` checks v1 provider, exact model, prompt and timeoutSeconds. Cloud additionally requires environment. Run with `run --approve HASH` only after explicit approval. Cloud additionally needs `--allow-cloud`. Supported provider IDs are claude, copilot and codex-cloud.
- `node scripts/recover.mjs preview --plan FILE --run DIR` inspects an isolated worker. Only approve the reviewed plan and verify before handoff. No launch is implied.
- `node scripts/arena.mjs rank scores.json` accepts an array such as `[{"id":"A","suite":"unit-v1","passed":8,"total":10},{"id":"B","suite":"unit-v1","passed":9,"total":10}]`. Keep IDs blind. Ties return the first top scorer and all tied IDs. With trusted inputs only, run `node scripts/arena.mjs compare-trusted a.patch b.patch -- /absolute/check` from the target checkout. Each patch is applied to a fresh archive of committed HEAD. The same trusted command must print one JSON object with integer passed and total and exit zero. No installation or merge occurs. Temporary directories isolate files, not permissions. Use a separate sandbox for untrusted code.


For a sequential contest, use `node scripts/arena.mjs next scores.json 3` after each checked response. Start with an empty array. A perfect score or the cap returns review. A request is advice only. For a small finite set, pass all 2–32 trusted patches to compare-trusted, or score every option directly and rank without model calls. Run the final held-out checks only after choosing.
