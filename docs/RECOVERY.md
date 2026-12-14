# Recover a failed worker

The lead can prepare a narrower follow-up while preserving the failed worker’s changes. No command here starts a model, changes configuration, restores files or approves a provider switch by itself.

Run from `plugins/codex-on-crack/skills/crack`. Use a trusted, private run directory created by `scripts/worker.mjs`. The original `status.json` must record a finished failure or timeout. A cancellation is a stop.

## Review a checkpoint

First inspect the diff, rerun the relevant checks and reconcile any external side effects. Save a local plan outside the checkout. Include every file that must remain unchanged until dispatch. List unfinished task IDs from the lead’s assignment.

```json
{
  "version": 1,
  "workspace": "/absolute/project",
  "provider": "router",
  "model": "example/specific-model",
  "sandbox": "read-only",
  "remaining": ["verify-parser", "review-results"],
  "files": ["src/parser.js", "test/parser.test.js"]
}
```

```sh
RUN=/absolute/private/original-worker
PLAN=/absolute/private/retry-plan.json
node scripts/recover.mjs preview --run "$RUN" --plan "$PLAN"
```

The preview shows file hashes, missing files, destination, route, sandbox, remaining tasks and a fingerprint. Review the actual changes and obtain explicit approval for this exact handoff and any billing change. A fingerprint alone cannot establish consent.

```sh
APPROVAL=reviewed_fingerprint
node scripts/recover.mjs approve --run "$RUN" --plan "$PLAN" --approval "$APPROVAL"
node scripts/recover.mjs verify --run "$RUN" --plan "$PLAN" --approval "$APPROVAL"
```

Only proceed after verification succeeds. The lead must check route readiness and original scope, then supply the remaining assignment to the worker in a fresh request with the reviewed model, provider, workspace and sandbox. Use the exact `handoff.nextRun` as its new `--run` directory. Recheck the resulting diff and tests before accepting it.

If that worker also fails, add `--failed "$RUN/retry-1"` to all three recovery commands. The second handoff can narrow the scope. After two approved handoffs, the budget is exhausted. Always keep the same original `--run`. A changed checkpoint, stale or damaged receipt, or used retry slot stops the handoff. Return to the lead for a fresh assessment.

The checkpoint verifies the listed files’ current bytes, mode and absence. It cannot establish test success or detect unrelated files. It covers up to 64 files, 8 MiB each, 32 MiB total, using simple slash-separated names. Keep the workspace idle during review and dispatch. Receipts are local records, subject to the same trust as the run directory. Do not use a shared writable directory. Sensitive source text and error details stay out of receipts, which do include paths and task IDs.

## Optional lifecycle logging

Supported hosts can invoke the logger via [Codex command hooks](https://learn.chatgpt.com/docs/hooks). No hook is installed automatically. Use one trusted project hook file and replace the sample paths with absolute paths. Create a private directory outside the workspace first (mode 0700 on Unix). On Windows restrict access with an owner-only ACL.

Example entry for `.codex/hooks.json` in the trusted project:

```json
{
  "hooks": {
    "SubagentStop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/absolute/node /absolute/crack/scripts/recover.mjs hook --workspace /absolute/project --state /absolute/private/telemetry"
          }
        ]
      }
    ]
  }
}
```

Repeat the same event array for `SubagentStart`, `PreModelRequest` and `PostModelRequest` where supported. Review the definitions with `/hooks` before trusting them. Avoid duplicate registration.

The logger accepts only the exact workspace. It writes timestamps, event names, hashed identifiers and, when present, request outcomes and selected token counters to a workspace-specific JSONL file. Hashes support correlation and can be guessed for common model names. Prompt text, transcripts, paths and error bodies are excluded. A request failure may precede a successful retry, and a stop event alone says nothing about work quality. Hooks cannot initiate recovery.

The hook responds with an empty JSON object even on invalid input. It skips payloads above 1 MiB and stops appending once the file reaches 8 MiB. Rotate the local log manually if needed.
