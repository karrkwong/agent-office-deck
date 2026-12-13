# Agent Office Deck

[![Version](https://img.shields.io/badge/version-1.0.0-0ea5e9)](./package.json)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-10b981)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa)](./LICENSE)

Turn your **Ulanzi D200X** stream controller—or any web browser—into a live pixel-art office for your AI coding agents. See at a glance who is working, who is waiting for your approval, and who is taking a break in the lounge.

---

## Features

- **Live Pixel Desks (10 at a time + paging)**: Active agents sit at bright, glowing monitors. Finished agents turn off their screens and relax with playful idle animations. Blocked tasks flash so you can tap a key to jump straight to the right app window.
- **Interactive Break Room**: Idle agents hang out in the wide lounge strip and walk out to their desks whenever a task starts—tap the lounge screen anytime to look around different areas.
- **Cross-Desk Teamwork & Swarms**: When agents read each other's work, message a teammate, or collaborate in **Antigravity Swarm** mode, they walk across keys to hand off files and line up cleanly at the lead's desk.
- **No Hardware Required to Try**: Includes a built-in 1:1 browser simulator so you can test every state and customize your office before setting up hardware.

---

## What's Supported (v1.0)

| Area | Support | Notes |
| :--- | :--- | :--- |
| **Hardware** | **Ulanzi D200X** & Browser Simulator | Built for the D200X 5×4 layout; D200 / D200H are not supported yet. |
| **OS** | **macOS** *(full)* · Windows / Linux *(browser only)* | Physical Ulanzi Studio setup requires macOS; the browser simulator runs anywhere Node.js works. |
| **AI Agents** | **Antigravity**, **Claude Code**, & **Custom** | Native Antigravity & Swarm support (verified), Claude Code hook installer included, plus a simple HTTP endpoint for any tool or script. |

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
npm run install:profile
```

Then restart **Ulanzi Studio** to start streaming live desks to your D200X. *(Tip: pass `--set-default` to `npm run install:profile` if you want `Agent_Office` as your global default profile.)*

### 3. Connect Claude Code or Any Custom Tool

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

---

## Customization

You can rename agents, pick avatars, pin favorite desks, and adjust timing directly in the web console at `http://127.0.0.1:3916` or in `~/.agent-office-deck/office.config.json`.

---

## License

[MIT](./LICENSE) © karrkwong
