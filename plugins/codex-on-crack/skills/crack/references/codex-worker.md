# Isolated Codex workers

Use this route for an explicitly requested external worker, such as DeepSeek,
while Astra or Sol keeps its direct OpenAI connection. Current native custom
agents inherit the parent's provider; a model_provider field in a custom agent
file does not isolate routing. The worker here is a separate Codex CLI process.

## Prerequisites and boundaries

The official Codex CLI must be installed. The user's CODEX_HOME/config.toml
must already declare the selected Router provider with wire_api="responses"
and a loopback base_url. Provider authentication stays in that existing
configuration. Never copy tokens into prompts, request files, or command lines.
Do not set a root model_provider, openai_base_url, or global model catalog to
make the worker work. Missing provider setup is a blocker, not permission to
rewrite the lead's connection. Existing implicit profiles must be resolved by
the user before using this adapter.

The adapter does not rewrite routing settings. The CLI itself may add a workspace
trust entry to its configuration, as it does for ordinary CLI sessions.

The worker inherits the local CLI's configuration and repository instructions,
not the desktop chat's history, UI tools, permission grants, or live MCP sessions.
Choose read-only or workspace-write explicitly within the user's approved scope.
The adapter denies interactive approval escalation and disables nested native
agents. Never ask it to work around a sandbox denial. Host-only browser/image
checks stay with the lead. Runtime logs describe requested model identity until
provider/session evidence establishes the serving model.

## One bounded run

Prepare a JSON request in a private local temporary folder:

```json
{
  "version": 1,
  "model": "deepseek/deepseek-v4.1-flash",
  "provider": "codex-router",
  "workspace": "/absolute/project/path",
  "sandbox": "workspace-write",
  "toolProfile": "workspace",
  "timeoutSeconds": 1800,
  "effort": "high",
  "prompt": "Implement the approved feature in the assigned files. Acceptance: ... Required checks: ... Existing changes to preserve: ... Stop conditions: ..."
}
```

`toolProfile: "workspace"` disables apps, plugins and MCP servers declared in the
user config for this child process only. Use it for file/shell implementation
bundles; the lead handles external integrations and visual validation. Omit it
or use `"inherit"` when the worker needs the configured integrations. This reduces
context overhead, not a security boundary: project/admin configuration and shell
permissions still apply. Project-only MCP entries are not enumerated by this mode.

An optional absolute `catalog` path selects an existing Router catalog only for
this process. It must contain the requested model. The caller must verify model
availability and effort against that catalog; listing is not account access.
Use one new run directory with an existing parent, outside the repository.

```sh
node scripts/worker.mjs run --request /private/task/request.json --run /private/task/run-001
```

Run through the host's managed execution tool and retain its process handle.
The adapter stays in the foreground; do not detach it into an unowned shell.
Wait on that execution handle for completion. To observe an existing run with
one bounded wait rather than repeated model-driven status checks:

```sh
node scripts/worker.mjs wait --run /private/task/run-001 --timeout 60
```

`status.json` is atomic and contains requested route, thread ID, elapsed time,
exit code and reported token usage. Missing usage stays null. `report.txt` holds
the final worker message; `events.jsonl` holds private raw CLI events. These may
contain source code or secrets returned by tools: do not publish them. The run
directory is private. Never equate token counts with weekly allowance savings.
A recorded running status is not a liveness guarantee after abrupt host failure.

Completion requires exit zero, a completed turn, and a nonempty report. Failures,
timeouts and cancellation never trigger automatic retries, fallback, or lead
implementation. SIGINT/SIGTERM and deadlines terminate only this invocation's
owned process group on POSIX. Windows stops the immediate child only; descendant
cleanup is not yet guaranteed there. Output is bounded to 16 MiB. This is not an
account spending cap. A deadline can still incur usage before cancellation.

## Quality without duplicate work

Give one complete implementation/testing bundle. Prefer a fresh worker context
and relevant paths over copying the entire lead conversation. Do not pre-read
all implementation files the worker will discover. Keep one writer per scope.
At completion inspect the actual diff, test evidence, acceptance criteria and
security-sensitive paths. Re-run checks when evidence is missing, state changed,
or risk requires independent verification. Do not weaken acceptance, skip required
checks, or trust a worker's self-reported success alone to reduce usage.

No percentage saving or unchanged-quality claim is established by this adapter.
Compare accepted outputs, defects, rework, lead/worker usage and time on matched
real builds before making those claims.
