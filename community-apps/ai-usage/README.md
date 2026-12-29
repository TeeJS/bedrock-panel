# AI Usage

A single-glance usage monitor for the panel, covering four AI tools side by side:

| Panel | Source | What it shows | Setup |
| --- | --- | --- | --- |
| **Claude** (Code / Cowork) | Local Claude Code logs at `~/.claude/projects` | Estimated API-rate value, messages, sessions, tokens (in/out/cache), per-model split, 14-day spend | none |
| **ChatGPT** (Codex CLI) | Local Codex CLI logs at `~/.codex` | Weekly + 5-hour rate-limit gauges (read straight from the logs), messages, tokens, 14-day activity | none |
| **Copilot** | GitHub billing API | GitHub AI Credits consumed this month, remaining personal-plan allowance, and billed overage | GitHub username + token |
| **Antigravity** (Google) | Google's `agy` command-line tool | 5-hour + weekly limit gauges for Gemini models, and for Claude and GPT models | `agy` installed and signed in |

The period control (Today / 7 days / 30 days / All) rescopes the Claude and ChatGPT numbers.
The Codex, Copilot and Antigravity gauges use their own fixed windows.

## How it works

This is a **served drop-in with a host-side `server.js`**, so installing it shows the standard
"contains executable code" prompt. That code reads local session logs, calls GitHub's billing
API and runs `agy`. It returns only aggregated numbers to the page; **raw log contents and your GitHub token never
leave the host**. Logs are read in the background, one at a time, so a large history never holds up the
panel. Each card appears as soon as it is ready, and shows how many logs are left to read the first
time. After that only new and changed logs are read. Codex's compressed logs (`.jsonl.zst`) are included.

A session is a conversation you opened that was active in the chosen period. Helper agents that Claude or
Codex started aren't counted as sessions, but their messages and tokens are included.

The Copilot panel uses GitHub's current personal AI-credit billing endpoint. It falls back to the
legacy premium-request and general usage endpoints for accounts that have not moved to AI credits.
GitHub can report usage after a delay, so a new Copilot interaction may not appear immediately.

The Antigravity panel runs `agy login --status` and `agy usage --json` at most every 5 minutes. If a
check fails, it keeps the last reading and shows its age. The Gemini app's own limits are separate and
aren't shown: Google offers no official way to read them.

> The Claude and ChatGPT figures reflect **CLI usage on this machine** (Claude Code / Cowork and
> the Codex CLI). They cannot see usage from web apps because those do not write local logs. The ChatGPT
> limit gauges are account-wide and cover both ChatGPT and Codex. The
> Claude "spend" is an **estimate** at first-party API rates; it is not a bill.

## Options

| Option | Purpose |
| --- | --- |
| **GitHub username** | Your login. Both username and token are required to show the Copilot panel. |
| **GitHub token** | Fine-grained PAT with **Plan** (read-only) user permission. Server-side only; never sent to the page. Create one at github.com/settings/personal-access-tokens. |
| **Copilot monthly AI credits** | Optional gauge denominator for personally billed Pro (1,500), Pro+ (7,000), or Max (20,000). The safe default is unknown, which hides the gauge. |
| **Claude / Codex data folder** | Advanced: override the default `~/.claude` / `~/.codex` locations. |
| **Show Antigravity: Gemini models** | On by default. Shows the Gemini limits. |
| **Show Antigravity: Claude and GPT models** | On by default. Shows Antigravity's separate limits for Claude and GPT models. With both switches off, the panel is hidden and `agy` is never run. |
| **Antigravity tool (agy)** | Advanced: location of `agy`, if it isn't found automatically. |
| **Refresh interval** | How often the panels re-scan and re-poll (15 seconds to 2 minutes). |

User-level GitHub billing only contains Copilot usage billed directly to a personal account. If an
organization or enterprise manages the Copilot license, view the organization's billing usage
instead; this app deliberately shows guidance rather than a misleading zero.

## Knob

Rotate to cycle the time period; single-press to refresh now.

## Requirements

- Claude panel: [Claude Code](https://claude.com/claude-code) session logs on this machine.
- ChatGPT panel: the [Codex CLI](https://github.com/openai/codex) used on this machine.
- Copilot panel: a directly billed personal Copilot plan and a GitHub token with Plan read access.
- Antigravity panel: the [Antigravity CLI](https://antigravity.google/docs/cli/install), signed in with a Google account. It is hidden if the tool isn't installed.

## Multiple Claude accounts via Home Assistant

When **Settings → Auth → Use Home Assistant** is on and Home Assistant has the helpers below, the Claude
card shows Personal and Work 5-hour/weekly limits side by side. There is nothing to fill in here. The helpers are
`input_number.claude_<account>_5h_usage` and `_weekly_usage`, and `input_datetime.claude_<account>_5h_reset`,
`_weekly_reset` and `_updated`, for `personal` and `work`. Each PC publishes its own account to Home Assistant.
An account not updated for 15 minutes shows its last update time. Without the helpers, or if Home Assistant
can't be reached when the panel starts, the card uses this PC's own Claude sign-in.
