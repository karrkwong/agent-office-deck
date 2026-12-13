# Agent Office Deck (`agent-office-deck`)

Turn your **Ulanzi D200X** stream controller into a live pixel-art virtual office for your AI coding agents (Antigravity main conversations + subagents, Claude Code, Codex, OpenClaw, or any custom tool via HTTP).

## Architecture

```
  AI Agent Hooks / Tools
    ├── adapters/antigravity/hook.mjs        ──┐
    ├── adapters/claude-code/hook.mjs        ──┼──▶ POST http://127.0.0.1:3916/api/event
    └── Custom CLI / CI / Script             ──┘     (fallback: /tmp/agent-office-state.json)
                                                          │
                                                          ▼
  core/hub-server.mjs (Node.js ESM, zero external deps in core/)
    ├── core/protocol.mjs       Shared event, desk slot, snapshot, and badge contracts
    ├── core/config-store.mjs   ~/.agent-office-deck/office.config.json persistence
    ├── core/state-engine.mjs   5-state machine, escalation, auto-clear, subagent queue
    ├── core/seat-manager.mjs   Pinned desks, stable dynamic seating, 10-desk pagination
    ├── core/lounge-engine.mjs  820×196 break room commute & smart camera controller (patrol/manual/tracking)
    ├── core/visit-engine.mjs   Cross-desk visits (fetch/chat/deliver), occupied pass-by, Swarm FIFO queue
    └── web/index.html          1:1 dark-mode D200X 5×4 web simulator (`HW SYNC` cadence) & config console
                                                          │
                                                          ▼
  renderer/ (pure Node.js PNG pixel-art engine)            ▼
    ├── png-compositor.mjs      200×200 RGB PNG desks  ──▶ ulanzi-plugin/ (D200X WebSocket + USB token-bucket pacer)
    ├── lounge-renderer.mjs     458×196 2× viewport    ──▶ D200X LCD keys, wide break room & knobs
    └── banner-renderer.mjs     Action, page & knob keys
```

### D200X 5×4 Physical Layout

| Col 0 | Col 1 | Col 2 | Col 3 | Col 4 |
| :--- | :--- | :--- | :--- | :--- |
| `0_0` Desk 1 | `1_0` Desk 2 | `2_0` Desk 3 | `3_0` Desk 4 | `4_0` Desk 5 |
| `0_1` Desk 6 | `1_1` Desk 7 | `2_1` Desk 8 | `3_1` Desk 9 | `4_1` Desk 10 |
| `0_2` 5h Usage *(optional)* | `1_2` Weekly Usage *(optional)* | `2_2` Action (`WAIT` / `CLEAR` / `OFFICE`) | `3_2` 2× Break Room Banner (458×196) | *(merged)* |
| `0_3` Prev Page | `1_3` Next Page | `2_3` Page Knob | `3_3` Profile Switcher | `4_3` Filter Knob |

## Setup

1. **Install dependencies** (only `ws` for the Ulanzi plugin bridge):
   ```bash
   cd agent-office-deck
   npm install
   ```
2. **Run unit tests**:
   ```bash
   npm test
   ```
3. **Run standalone web simulator & Hub** (`http://127.0.0.1:3916`):
   ```bash
   npm run dev
   ```
4. **Install into Ulanzi Studio & apply the `Agent_Office` D200X profile**:
   ```bash
   npm run install:plugin
   npm run install:agy-hook
   npm run install:profile
   ```
   Optional Claude Code hook installer:
   ```bash
   node scripts/install-claude-hook.mjs --dry-run
   node scripts/install-claude-hook.mjs
   ```

## Configuration

User configuration lives at `~/.agent-office-deck/office.config.json` (editable via the web console at `http://127.0.0.1:3916` or `PUT /api/config`), with defaults in `config/office.config.default.json`:

- `approvalEscalateMs` (default `1500`): Escalates `maybe_approval` tools (like `run_command`, `write_file`, `edit_file`) to `approval` if they stay pending past this threshold.
- `doneAutoClearMs` (default `60000`): Clears completed (`done`) dynamic desks automatically.
- `staleTimeoutMs` (default `600000`): Removes inactive zombie sessions.
- `pinnedDesks`: Array of `{ slot, label, source, role, avatarId, appName }` to reserve specific desks (`0..9`).
- `personas`: Map of `agentId`, `role`, or `source:role` to `{ displayName, avatarId, appName }`.

## Cross-Desk Collaboration & Antigravity Swarm

- **Cross-desk visits (`fetch` / `chat`)**: Reading files from another Antigravity conversation brain directory or messaging a sibling conversation sends the worker walking across intermediate keys (`passByOverlay` over occupied non-urgent desks, `relay_walk` over empty desks) to interact inside the target desk (or an empty archive desk fallback for offline conversations).
- **Antigravity Swarm mode (`deliver` / `LEAD` / FIFO queue)**: Spawning Swarm workers highlights the coordinator with a gold `LEAD` crown, supports `@coordinator` / `@peer` deliveries carrying golden folders, keeps workers seated in persistent `swarm_wait` idle animations, rate-limits `read_board` visits (15s cooldown), and queues concurrent reporters with `SEND` badges.
- **Hardware pacing**: `ulanzi-plugin/.../plugin/app.js` separates discrete state changes from continuous animation frames using a global USB token bucket (`8.0 units/s`, max 2 pushes/pass) and matches the web console via `HW SYNC` mode (`4.2–7.1 FPS`).

## Adding New AI Agent Adapters

Any tool or script can appear as an employee in the office by sending JSON events to `POST http://127.0.0.1:3916/api/event` (or appending to `pendingEvents` in `/tmp/agent-office-state.json` when the Hub is offline):

```json
{
  "agentId": "codex-task-42",
  "source": "codex",
  "kind": "main",
  "role": "Builder",
  "displayName": "Codex",
  "event": "tool_start",
  "toolName": "run_command",
  "approvalHint": "maybe_approval",
  "appName": "Terminal"
}
```

Supported `event` values:
- `session_start` (`idle`)
- `turn_start` (`working`)
- `tool_start` (`working`, or `approval` if `approvalHint` is `immediate`, or escalated after `approvalEscalateMs` if `maybe_approval`)
- `tool_end` (`working`)
- `approval_required` (`approval`)
- `turn_done` (`done`)
- `turn_error` (`error`)
- `session_end` (removes agent from desk)
- `subagent_pending` (queues role/parent metadata to match the next spawned subagent)
