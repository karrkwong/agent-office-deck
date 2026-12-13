# Agent Office Deck (`agent-office-deck`)

[![Version](https://img.shields.io/badge/version-1.0.0-0ea5e9)](./package.json)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20.0.0-10b981)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-a78bfa)](./LICENSE)

Turn your **Ulanzi D200X** stream controller—or any web browser—into a live pixel-art virtual office for your AI coding agents. Watch active conversations, subagents, and multi-agent swarms collaborate in real time, catch permission prompts the instant they stall, and tap any key to jump back to the right app.

---

## What It Is & Key Features

### Live 10-Desk Pixel Office (`0_0`–`4_1`)
- **5 Distinct Workstation States**: Every occupied key (`200×200` RGB PNG) renders `idle`, `working`, `approval`, `done`, or `error` with state-colored borders, tool badges (`ASK`, `CMD`, `EDIT`, `READ`, `WEB`, `SUB`, `MSG`, `SWARM`, `POST`, `BOARD`, `WAIT`), and source tags (`AGY`, `CC`, `CDX`, `OCW`, `API`).
- **Clear `working` vs. `done` Contrast**: Active `working` desks light up with an illuminated cyan monitor, keyboard strike sparks, and typing hands. When a task finishes (`done`), the monitor powers off to a dark matte screen while the employee cycles through **5 idle waiting animations**—humming with floating music notes, a 360° swivel chair spin, tossing a paper airplane, sipping steaming coffee, or a confetti stretch.
- **Urgent `approval` Alerts & One-Tap Focus**: Interactive prompts (`ask_question`, `AskUserQuestion`, `PermissionRequest`, or pending write/shell tools after `approvalEscalateMs`, default `1500 ms`) flash amber/red, light up off-page indicators on `Prev`/`Next` (`0_3`/`1_3`), and let the smart **Action** key (`2_2`) jump straight to the blocked page and focus the host app.

### 2× Close-Up Interactive Break Room (`3_2`)
- **Panoramic `820×196` Lounge**: Rendered through a `458×196` close-up viewport on the D200X wide screen (`3_2`), featuring 10 resting activities, an orange tabby cat wagging its tail, a retro arcade cabinet, a moving treadmill, steaming mugs, and a sliding glass door.
- **Bidirectional `1.5s` Commute**: Idle coworkers stay in the lounge; when an agent starts work, that employee walks through the sliding glass door (`1500 ms` corridor walk + `1200 ms` desk entry/exit) to sit down—and walks back when done. Urgent approvals fast-track directly to desk entry.
- **3-Mode Smart Camera**: Automatically tracks active commuters (`tracking`), holds manual zone switches for `15s` when you press the banner (`CAFE` / `SOFA` / `PLAY`), and otherwise glides on a smooth `28.5s` patrol.

### Cross-Desk Collaboration & Antigravity Swarm
- **Desk-to-Desk Visits (`fetch` / `chat` / `deliver`)**: Reading another Antigravity conversation's brain directory (`fetch`), messaging a peer (`chat`), or returning results (`deliver`) animates the employee walking across intermediate keys (`relay_walk` over empty slots and non-destructive `passByOverlay` over occupied non-urgent desks, skipping `approval`/`error` keys) before interacting inside the host desk.
- **Offline Archive Fallback**: When a `fetch` targets an offline conversation, `visit-engine` picks a nearby unpinned empty key as a temporary archive desk (`DOCS`).
- **Antigravity Swarm Orchestration**: Highlights the coordinator with a gold `LEAD` badge, queues concurrent reporters FIFO with amber `SEND` badges when the coordinator's desk is busy, keeps waiting workers seated with persistent `swarm_wait` animations (exempt from `doneAutoClearMs`), and rate-limits `read_board` lookups (`15s` per-agent cooldown).

### Hardware-Safe Pacing & 1:1 Web Simulator
- **USB Token-Bucket Pacer**: [plugin/app.js](./ulanzi-plugin/com.local.agentoffice.ulanziPlugin/plugin/app.js) separates discrete state transitions (`80 ms` coalesce) from continuous animation frames under a global USB rate budget (`8.0 units/s`, max `2` key pushes per pass, `45 ms` event coalescing) so heavy multi-agent bursts never saturate the D200X device queue.
- **Zero-Hardware Web Simulator**: `web/index.html` runs at `http://127.0.0.1:3916` with `HW SYNC` cadence, a 1:1 5×4 keypad/knob layout, built-in simulation scenarios (`Demo Team`, `Swarm Relay`, `Cross-Desk Visit`, `15-Agent Stress`, etc.), live agent roster, and config editor.

---

## v1.0 Support Matrix

| Category | Target | v1.0 Status | Notes |
| :--- | :--- | :--- | :--- |
| **Hardware** | Ulanzi D200X | Supported (Verified) | Full 5×4 layout: 10 desk keys (`0_0`–`4_1`), Action (`2_2`), 2× Break Room (`3_2`), Page keys (`0_3`, `1_3`), and 3 encoders (`2_3`–`4_3`). |
| **Simulator** | Browser Web Console | Supported (Verified) | Zero-hardware 1:1 D200X simulator & config UI at `http://127.0.0.1:3916`. |
| **Hardware** | Other Ulanzi Decks (D200 / D200H) | Not Supported Yet | Grid coordinates (`0_0`–`4_3`) and `458×196` wide banner assume D200X in v1.0. |
| **OS** | macOS (`>= 10.15`) | Primary (Verified) | Verified with Ulanzi Studio (`>= 3.0.11`), macOS app focusing (`open -a`), plugin installer, and D200X profile setup. |
| **OS** | Linux / Windows | Standalone Web Only | Hub server, pixel renderer, and Web Simulator run on Node `>= 20`; Ulanzi plugin installers target macOS paths in v1.0. |
| **AI Agents** | Antigravity | Full (Verified) | Native hook + transcript resolver for main sessions, subagents, cross-desk visits, and Swarm mode. |
| **AI Agents** | Claude Code | Native Adapter Ready | Hook adapter (`11` lifecycle events) + `settings.json` installer covered by unit tests (not live-verified on physical hardware yet). |
| **AI Agents** | Codex / OpenClaw / Custom | HTTP & File API | Supported via `POST http://127.0.0.1:3916/api/event` or `/tmp/agent-office-state.json` (`pendingEvents`). |

---

## Quick Start & Installation

### Prerequisites
- **Node.js `>= 20.0.0`**
- **For D200X hardware (macOS):** [Ulanzi Studio](https://www.ulanzi.com/) (`>= 3.0.11`) and Python 3 with Pillow (`pip3 install pillow`) for `scripts/apply-d200x-profile.py`

### Option A: Try in Browser (No Hardware Required)

```bash
git clone https://github.com/karrkwong/agent-office-deck.git
cd agent-office-deck
npm install
npm test
npm run dev
```

Open **`http://127.0.0.1:3916`** in your browser and click buttons in the **Simulate** toolbar (`Demo Team`, `Trigger Approval`, `Cross-Desk Visit`, `Swarm Relay`, `15-Agent Stress`, etc.) to preview every animation live.

### Option B: Full Ulanzi D200X Setup (macOS)

```bash
cd agent-office-deck
npm install
npm test
npm run install:plugin
npm run install:agy-hook
npm run install:profile
```

What each step does:
1. `npm run install:plugin` (`node scripts/install-plugin.mjs`): Bundles `core/`, `renderer/`, `web/`, `config/`, `assets/art/tiles/`, and `ws` into `~/Library/Application Support/Ulanzi/UlanziDeck/Plugins/com.local.agentoffice.ulanziPlugin`.
2. `npm run install:agy-hook` (`node scripts/install-antigravity-hook.mjs`): Registers the `agent-office` hook in `~/.gemini/config/hooks.json` with an automatic timestamped backup (supports `--dry-run`, `--uninstall`, `--config <path>`).
3. `npm run install:profile` (`python3 scripts/apply-d200x-profile.py`): Backs up `~/Library/Application Support/Ulanzi/UlanziDeck`, creates the standalone `Agent_Office` D200X profile, and wires the `3_3` Profile Switcher knob.
   - Optional flags: `--set-default` (make `Agent_Office` the default global profile), `--no-activate`, `--device-uuid <uuid>`, `--with-gemini-usage` (bind `0_2`/`1_2` if you have a local usage plugin).

Restart **Ulanzi Studio** after installing the plugin so the hardware starts streaming live frames.

### Option C: Connect Claude Code or Any Custom HTTP Agent

**Claude Code** (safely merges into `~/.claude/settings.json` with a timestamped backup):
```bash
node scripts/install-claude-hook.mjs --dry-run
node scripts/install-claude-hook.mjs
```

**Codex, OpenClaw, or any Custom Script / CLI** (`POST http://127.0.0.1:3916/api/event`, or append to `pendingEvents` in `/tmp/agent-office-state.json` when the Hub is offline):
```bash
curl -sS -X POST http://127.0.0.1:3916/api/event \
  -H 'Content-Type: application/json' \
  -d '{
    "agentId": "codex-task-42",
    "source": "codex",
    "kind": "main",
    "role": "Builder",
    "displayName": "Codex",
    "event": "tool_start",
    "toolName": "run_command",
    "approvalHint": "maybe_approval",
    "appName": "Terminal"
  }'
```

Supported `event` values (`core/protocol.mjs`):
`session_start`, `turn_start`, `tool_start`, `tool_end`, `approval_required`, `turn_done`, `turn_error`, `session_end`, `subagent_pending`, `visit_start`, `visit_end`, `swarm_wait`, `swarm_kill`, `board_post`, `board_read`.

---

## D200X 5×4 Physical Layout

| Col 0 | Col 1 | Col 2 | Col 3 | Col 4 |
| :--- | :--- | :--- | :--- | :--- |
| `0_0` Desk 1 | `1_0` Desk 2 | `2_0` Desk 3 | `3_0` Desk 4 | `4_0` Desk 5 |
| `0_1` Desk 6 | `1_1` Desk 7 | `2_1` Desk 8 | `3_1` Desk 9 | `4_1` Desk 10 |
| `0_2` *(Optional slot)* | `1_2` *(Optional slot)* | `2_2` Action (`WAIT` / `CLEAR` / `OFFICE`) | `3_2` 2× Break Room (`458×196`) | *(merged)* |
| `0_3` Prev Page | `1_3` Next Page | `2_3` Page Knob | `3_3` Profile Switcher | `4_3` Filter Knob |

---

## Architecture

```
  AI Agent Hooks / HTTP Clients
    ├── adapters/antigravity/hook.mjs        ──┐
    ├── adapters/claude-code/hook.mjs        ──┼──▶ POST http://127.0.0.1:3916/api/event
    └── Custom CLI / Script                  ──┘     (fallback: /tmp/agent-office-state.json)
                                                           │
                                                           ▼
  core/hub-server.mjs (Node.js ESM, zero external deps in core/)
    ├── core/protocol.mjs       Shared event, desk slot, and badge contracts
    ├── core/config-store.mjs   ~/.agent-office-deck/office.config.json persistence
    ├── core/state-engine.mjs   5-state machine, escalation, auto-clear, subagent/swarm tracking
    ├── core/seat-manager.mjs   Pinned desks, stable dynamic seating, 10-desk pagination
    ├── core/lounge-engine.mjs  820×196 break room commute & 3-mode camera controller
    ├── core/visit-engine.mjs   Cross-desk visits (fetch/chat/deliver), passByOverlay, FIFO queue
    └── web/index.html          1:1 dark-mode D200X 5×4 web simulator & config console
                                                           │
                                                           ▼
  renderer/ (pure Node.js PNG pixel-art engine)            │
    ├── png-compositor.mjs      200×200 RGB PNG desks  ──▶ ulanzi-plugin/ (D200X WebSocket + USB pacer)
    ├── lounge-renderer.mjs     458×196 2× viewport    ──▶ Physical D200X keys, wide LCD & knobs
    └── banner-renderer.mjs     Action, page & knob keys
```

---

## Configuration & HTTP API

Settings live in `~/.agent-office-deck/office.config.json` (defaults in [`config/office.config.default.json`](./config/office.config.default.json)) and can be edited in the Web Console or via `GET` / `PUT /api/config`:

- `animationFps` (`1..15`, default `10`): Target animation cadence ceiling (paced safely by the USB token bucket).
- `approvalEscalateMs` (default `1500`): Escalates `maybe_approval` tools (`run_command`, `write_file`, `edit_file`, `Bash`, etc.) to `approval` if still pending after this threshold.
- `doneAutoClearMs` (default `60000`): Clears finished (`done`) dynamic desks automatically (skipped for parked `swarm_wait` workers).
- `staleTimeoutMs` (default `600000`): Cleans up inactive stale sessions.
- `pinnedDesks`: Array of `{ slot, label, source, role, avatarId, appName }` to reserve specific desks (`0..9`).
- `personas`: Map keyed by `agentId`, `source:role`, or `role` -> `{ displayName, avatarId, appName }`.

Environment overrides for hooks and storage: `AGENT_OFFICE_HUB_URL`, `AGENT_OFFICE_STATE_FILE`, `AGENT_OFFICE_HOOKS_PATH`, `AGENT_OFFICE_CLAUDE_SETTINGS_PATH`, `ULANZI_DEVICE_UUID`.

Key Hub endpoints (`http://127.0.0.1:3916`):
- `GET /api/state`, `GET /api/render/frame` — Current snapshot and rendered PNG data URLs
- `POST /api/event`, `POST /api/simulate` — Ingest agent lifecycle events or trigger demo scenarios
- `POST /api/desk/:slot/press`, `POST /api/action/press`, `POST /api/page`, `POST /api/filter`, `POST /api/clear-done`

---

## License

Released under the [MIT License](./LICENSE). Pixel cubicle tiles and sprites in `assets/art/` are original assets generated and processed for open-source distribution.
