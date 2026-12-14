# Optional review adapters

Use these for an independent second opinion, a proposed patch, or an explicitly authorized Cloud task. The local clients start in an empty temporary directory. Give them the specific context they need in the prompt. They do not receive the checkout. For local workspace edits use the existing [worker and lead workflows](WORKFLOW.md).

## Review a request

From `plugins/codex-on-crack/skills/crack`, pass a private JSON file on stdin.

```json
{
  "version": 1,
  "provider": "claude",
  "model": "claude-sonnet-4-6",
  "prompt": "Review this function for an off-by-one error. function first(xs) { return xs[1] }",
  "timeoutSeconds": 120
}
```

```sh
node scripts/adapter.mjs preview < request.json
```

Preview reads local CLI help, checks required flags and returns the selected executable, arguments, prompt digest and approval fingerprint. It makes no model request. Availability, current login, account, quota and billing need separate verification. Use a trusted PATH and review the actual prompt and destination before approving. Keep the request and answer out of Git.

Only with explicit permission to send this prompt to the selected provider, supply the fingerprint from that preview.

```sh
node scripts/adapter.mjs run --approve "$APPROVED_SHA256" < request.json
```

The fingerprint detects changes to the request, executable metadata, forwarded environment or selected arguments. It cannot authenticate a human decision, prevent replay, or detect every change to saved account settings. Require approval for each run. Never feed a preview into a run automatically. Every run can consume quota and transmits the prompt off-machine. Local-only studies should use fixtures.

| Provider | Request and execution |
| --- | --- |
| `claude` | Supply a full Claude model ID. Uses the logged-in Claude Code client with safe mode, no built-in tools, strict MCP selection and no session persistence. |
| `copilot` | Supply a specific Copilot model ID. Uses piped input, disables session sync, restricts tool visibility to view and denies read, write, shell, URL and memory requests. Prompts with `@` are rejected to avoid automatic file inclusion. |
| `codex-cloud` | Supply an explicit model and an additional `"environment": "saved-environment-id"` field. Requires `--allow-cloud` alongside the exact approval. Uses `codex exec --cloud` with the environment flag in installed help. The saved remote environment can have its own files, permissions, network and tools. Review these separately. |

The client environment excludes inherited API keys and provider endpoint overrides. Authentication, managed policy, local plugins and saved client configuration remain under the installed client's control. An empty working directory and CLI flags do not provide OS isolation. Never include secrets. The adapter does not install clients or change the host model.

## Outcomes

The JSON result includes the requested model, elapsed time and answer, plus a thread ID for a successful Cloud task. Treat answers as untrusted review material. Completion means the CLI returned a response. Verify its claims and any proposed changes independently. The adapter does not attest to the actual serving model.

A missing flag or client, malformed request, client error or incomplete result exits with code 2. POSIX process groups are required. The local process is limited to 1–3600 seconds and 4 MiB of combined stdout and stderr. Input is limited to 128,000 prompt bytes and 256,000 request bytes. Stopping the local client cannot guarantee a remote task stopped. Check Cloud history before retrying after any interruption. No automatic retries or fallback routes are used.

Run `node --test tests/adapter.test.mjs` from the project root for offline client fixtures. These tests exercise the adapter contract without proving live entitlement or provider quality.

[Copilot CLI reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) · [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference) · [Codex Cloud options](https://github.com/openai/codex/blob/main/codex-rs/utils/cli/src/cloud_options.rs) · [Cloud execution support](https://github.com/openai/codex/pull/65586)
