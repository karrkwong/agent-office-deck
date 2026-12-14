# Agent Office Deck

[![Version](https://img.shields.io/badge/version-1.1.0-0ea5e9)](./package.json)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-10b981)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa)](./LICENSE)

Turn your **Ulanzi D200X** stream controller—or any web browser—into a live pixel-art office for your AI coding agents. See at a glance who is working, who is waiting for your approval, and who is taking a break in the lounge.

![Agent Office Deck Live Demo](./docs/media/office-hero.gif)

---

## Features

- **Spot stalled agents in a blink** — Active desks glow while they work; blocked tasks flash so one tap jumps you straight to the right window.
- **Work vs. off-duty at a glance** — Finished agents power off their monitors and kick back (chair spins, coffee breaks, paper planes) before clocking out.
- **A live break room on the wide screen** — Idle agents hang out in the lounge and walk to their desks when work starts. Tap to pan around.
- **Teamwork across keys** — Agents walk from desk to desk to borrow files, chat, or line up at the lead's desk in Antigravity Swarm mode.
- **Built-in multi-platform usage monitor** — Two bottom keys (`0_2` / `1_2`) automatically follow whichever AI tool you are using (5-hour quota, weekly limit, or session cost). Tap to switch tools or lock one in place.
- **No hardware required to try** — Launch the built-in browser simulator to preview everything in seconds.

**Active vs. Off-Duty Desks**

![Working vs Off-Duty Desks](./docs/media/work-vs-break.gif)

**Cross-Desk Teamwork & Swarm Relay**

![Cross-Desk Swarm Relay](./docs/media/swarm-relay.gif)

---

## What's Supported (v1.1)

| Area | Support | Status |
| :--- | :--- | :--- |
| **Hardware** | **Ulanzi D200X** & Browser Simulator | Verified on D200X *(D200 / D200H not supported yet)* |
| **OS** | **macOS** *(full)* · Windows / Linux *(browser only)* | Physical hardware setup is macOS-only in v1.1 |
| **Antigravity** | **Antigravity** *(Agents, Subagents, Swarm & Live Quota)* | **Verified** |
| **Gemini** | **Gemini Desktop (macOS)** & **Gemini CLI** | **Added in v1.1** — verified via Hub smoke tests *(live app sessions still being tested)* |
| **Usage Monitor** | **Antigravity · Codex · Claude Code · Trae · WorkBuddy · Custom HTTP** | **Verified** for Antigravity & Codex local sessions; Claude Code unverified live; Trae & WorkBuddy detect local app & accept HTTP push *(cloud-only quotas)* |
| **Claude Code & Custom HTTP** | **Claude Code** & **Custom HTTP** | **Experimental / Unverified** — hook script and HTTP endpoint are included, not yet verified in real use |

> **Note:** **Antigravity** (desk tracking + live quota) and **Codex** (session quota reader) are verified against real local data. **Gemini Desktop / CLI**, **Claude Code**, **Trae**, and **WorkBuddy** support is newly added in v1.1 — Trae and WorkBuddy keep their quotas cloud-only, so they show local app status unless updated via `POST /api/usage`.

---

## Quick Start

### 1. Try in Your Browser (No Hardware Needed)

Requires **Node.js 20+**.

```bash
git clone https://github.com/karrkwong/agent-office-deck.git
cd agent-office-deck
npm install
npm run dev
```

Open **`http://127.0.0.1:3916`** and click the **Simulate** buttons (`Demo Team`, `Swarm Relay`, `Cross-Desk Visit`, etc.) to see everything in action.

### 2. Set Up on Ulanzi D200X (macOS)

Requires **Node.js 20+**, **Ulanzi Studio**, and **Python 3** with Pillow (`pip3 install pillow`).

```bash
npm run install:plugin
npm run install:agy-hook
npm run install:gemini-hook   # Optional: connect Gemini CLI
npm run install:profile
```

Then restart **Ulanzi Studio** to start streaming live desks and live AI usage to your D200X. *(Tip: pass `--set-default` to `npm run install:profile` if you want `Agent_Office` as your global default profile.)*

### 3. Connect Claude Code or Any Custom Tool *(Experimental / Unverified)*

**Claude Code:**
```bash
node scripts/install-claude-hook.mjs
```

**Any script, CLI, or other AI agent** (send a JSON event while the Hub is running):
```bash
curl -sS -X POST http://127.0.0.1:3916/api/event \
  -H 'Content-Type: application/json' \
  -d '{
    "agentId": "my-agent-1",
    "source": "codex",
    "displayName": "Builder",
    "event": "tool_start",
    "toolName": "run_command",
    "appName": "Terminal"
  }'
```

**Push custom usage metrics to the bottom usage keys** (`0_2` & `1_2`):
```bash
curl -sS -X POST http://127.0.0.1:3916/api/usage \
  -H 'Content-Type: application/json' \
  -d '{
    "provider": "trae",
    "remainingPct": 82,
    "weeklyRemainingPct": 90
  }'
```

---

## Customization

You can rename agents, pick avatars, pin favorite desks, and adjust timing directly in the web console at `http://127.0.0.1:3916` or in `~/.agent-office-deck/office.config.json`.

---

## License

[MIT](./LICENSE) © karrkwong
