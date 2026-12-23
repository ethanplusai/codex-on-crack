# Codex on Crack

**Coordinate Codex and Claude Code sessions across projects from one Codex chat.**

See what each agent is working on, which builds need your input, and who replied. Send a follow-up to a specific session through your coordinating chat and pick up where you left off after a restart.

[Install](#install) · [Connect sessions](#connect-your-first-session) · [Upgrade](docs/UPGRADING.md) · [Documentation](docs/README.md)

![The activity panel shows four projects, seven workers, one review waiting, and separate ChatGPT and Claude usage meters.](docs/media/session-board.jpg)

*The actual panel with fictional projects and sample usage readings.*

## What needs your attention?

In the example above, **Checkout flow** has four workers and **Offline sync** has already received your follow-up. **Image export** is waiting for a decision. Open **Review** to inspect the image and leave feedback or approve that revision.

When **Docs search** is idle, choose **Direct** and try a request like this one.

> Rerun the search tests. Tell me which cases failed and wait before editing anything.

Check the destination and exact message before confirming. In supported hosts, Codex verifies the target and relays the request. The localhost view lets you copy the request into your coordinating chat and does not track it. For Claude Code, use a stopped session that can be resumed in its original workspace.

In the embedded panel, open **Tracked requests** to see whether the target received the message or recorded a reply. If delivery is uncertain, check the original session before sending again. Reopening the panel never resends work.

## Install

**3.0.0-rc.2** is a release candidate. You need Git, Node.js 24.15 or newer, and Codex with plugin support. For Claude work, sign in to the official Claude Code CLI with your own account.

Run these commands from a directory where you can keep the checkout.

```sh
git clone https://github.com/ethanplusai/codex-on-crack.git
cd codex-on-crack
node scripts/install.mjs --check
node scripts/install.mjs
```

The first Node command previews the changes. The second installs the orchestration skills and the panel. Add `--core-only` to install just the skills. Start a new Codex chat after installation.

Already installed? [Upgrade from 2.2.2](docs/UPGRADING.md#from-codex-on-crack-222) in the same checkout, or [move over from Astra Flash Orchestrator](docs/UPGRADING.md). The [changelog](CHANGELOG.md) lists what is new.

## Connect your first session

In a fresh Codex chat, ask for the workspace and session you want to follow.

> Connect this project and the current Codex session to the Codex on Crack panel. Open the panel and show me what’s running.

The panel reads only the sources you register. To add a Claude Code session or specify a log yourself, follow the [registration guide](plugins/codex-on-crack-panel/README.md#register-sessions). You can also [try the panel locally](plugins/codex-on-crack-panel/README.md) with synthetic data.

## Delegate a build

Your selected Codex model leads the work. It can use a configured native worker, hand an assignment to Opus 5.5 through Claude Code, or do the work itself. Codex keeps host tools such as the browser available for verification.

> Have Opus review the checkout plan. Give one worker the cart changes, then run the tests and show me the diff before we merge.

| Skill | What it does |
| --- | --- |
| `crack-setup` | Check available routes, preview configuration changes, and undo setup. |
| `crack-plan` | Choose workers, define file scope, and agree on checks. |
| `crack` | Delegate the work, collect evidence, and review the result. |

Panels sharing a state directory coordinate launches and pending handoffs at the same workspace root. While one session has a pending request or a running turn, the panel refuses to direct another one in the same folder. Use separate worktrees for parallel edits. External editors and independent processes can still change files.

## Read the usage meters

Switch between **5 hours** and **Week** to see the latest available ChatGPT and Claude account readings. These percentages include other activity on the account. A missing reading means the client did not supply a usable value for that window. The panel never estimates subscription usage from token counts.

[Record a build](docs/RECORDING.md) to compare results, checks and usage. Model calls use the access you authorize.

## Guides

- [Workflow](docs/WORKFLOW.md) · [Model selection](docs/MODEL-SELECTION.md) · [Isolated Router workers](plugins/codex-on-crack/skills/crack/references/codex-worker.md)
- [Panel and visual reviews](plugins/codex-on-crack-panel/README.md) · [Illustrated review walkthrough](docs/media/panel-demo.gif) · [Recovery](docs/RECOVERY.md)
- [Selective review](plugins/codex-on-crack/skills/crack/references/selective.md) · [Worker recommendations](docs/OPTIMIZE.md) · [Adapters](docs/ADAPTERS.md) · [Test protocol](docs/LAB.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md) · [OpenCode and the original installer](INSTALL-IN-OPENCODE.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Sources](SOURCES.md)

[MIT license](LICENSE). Independent project. No affiliation with OpenAI, Anthropic, or DeepSeek.
