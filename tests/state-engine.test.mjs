import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig, saveConfig } from '../core/config-store.mjs';
import {
  DESKS_PER_PAGE,
  FILTERS,
  HUB_BASE_URL,
  HUB_PORT,
  STATES,
  hashAvatarId,
  normalizeAgentEvent,
  shortDisplayName,
  toolBadgeFor,
} from '../core/protocol.mjs';
import { createStateEngine } from '../core/state-engine.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-state-test-'));
}

test('protocol contracts and helpers behave deterministically', () => {
  assert.equal(HUB_PORT, 3916);
  assert.equal(HUB_BASE_URL, 'http://127.0.0.1:3916');
  assert.equal(DESKS_PER_PAGE, 10);
  assert.deepEqual(STATES, ['idle', 'working', 'approval', 'done', 'error']);
  assert.deepEqual(FILTERS, ['all', 'active', 'antigravity', 'claude-code', 'gemini']);

  assert.equal(toolBadgeFor('ask_question'), 'ASK');
  assert.equal(toolBadgeFor('run_command'), 'CMD');
  assert.equal(toolBadgeFor('Bash'), 'CMD');
  assert.equal(toolBadgeFor('edit_file'), 'EDIT');
  assert.equal(toolBadgeFor('write_to_file'), 'EDIT');
  assert.equal(toolBadgeFor('replace_file_content'), 'EDIT');
  assert.equal(toolBadgeFor('multi_replace_file_content'), 'EDIT');
  assert.equal(toolBadgeFor('read_file'), 'READ');
  assert.equal(toolBadgeFor('view_file'), 'READ');
  assert.equal(toolBadgeFor('find_by_name'), 'READ');
  assert.equal(toolBadgeFor('grep_search'), 'READ');
  assert.equal(toolBadgeFor('search_web'), 'WEB');
  assert.equal(toolBadgeFor('invoke_subagent'), 'SUB');
  assert.equal(toolBadgeFor('unknown_xyz'), '');

  assert.equal(shortDisplayName('alpha', 10), 'alpha');
  assert.equal(shortDisplayName('  hello   world  ', 10).length <= 10, true);
  assert.equal(shortDisplayName('', 10), '');

  const av = hashAvatarId('core-hub');
  assert.equal(Number.isInteger(av) && av >= 0 && av <= 7, true);
  assert.equal(hashAvatarId('core-hub'), av);

  const norm = normalizeAgentEvent({
    conversationId: '12345678-1234-1234-1234-1234567890ab',
    source: 'antigravity',
    event: 'PreToolUse',
    toolCall: { name: 'run_command' },
    approvalHint: 'maybe_approval',
    timestamp: 1000,
  });
  assert.equal(norm.agentId, '12345678-1234-1234-1234-1234567890ab');
  assert.equal(norm.event, 'tool_start');
  assert.equal(norm.toolName, 'run_command');
  assert.equal(norm.approvalHint, 'maybe_approval');
  assert.equal(norm.appName, 'Antigravity');
  assert.equal(norm.displayName, 'AGY-1234');

  const gemNorm = normalizeAgentEvent({
    agentId: 'gemini-desktop',
    source: 'gemini',
    event: 'tool_start',
    toolName: 'write_to_file',
    timestamp: 2000,
  });
  assert.equal(gemNorm.source, 'gemini');
  assert.equal(gemNorm.appName, 'Gemini');
  assert.equal(gemNorm.displayName, 'gemini-desktop');
});

test('5-state transitions, immediate approval, dismissAgent, and clearAllDone', () => {
  const engine = createStateEngine({ stateFilePath: null, persist: false });
  const t0 = 10000;

  let a = engine.ingestEvent({
    agentId: 'agent-1',
    source: 'claude-code',
    displayName: 'Claude',
    event: 'session_start',
    timestamp: t0,
  });
  assert.equal(a.status, 'idle');

  a = engine.ingestEvent({ agentId: 'agent-1', event: 'turn_start', timestamp: t0 + 100 });
  assert.equal(a.status, 'working');

  a = engine.ingestEvent({
    agentId: 'agent-1',
    event: 'tool_start',
    toolName: 'read_file',
    approvalHint: 'none',
    timestamp: t0 + 200,
  });
  assert.equal(a.status, 'working');
  assert.equal(a.toolBadge, 'READ');

  a = engine.ingestEvent({
    agentId: 'agent-1',
    event: 'tool_start',
    toolName: 'ask_question',
    approvalHint: 'immediate',
    timestamp: t0 + 300,
  });
  assert.equal(a.status, 'approval');
  assert.equal(a.toolBadge, 'ASK');

  a = engine.ingestEvent({ agentId: 'agent-1', event: 'tool_end', timestamp: t0 + 400 });
  assert.equal(a.status, 'working');
  assert.equal(a.toolName, '');

  a = engine.ingestEvent({ agentId: 'agent-1', event: 'turn_done', timestamp: t0 + 500 });
  assert.equal(a.status, 'done');
  assert.equal(a.doneAt, t0 + 500);

  engine.ingestEvent({
    agentId: 'agent-2',
    source: 'antigravity',
    event: 'turn_error',
    reason: 'boom',
    timestamp: t0 + 600,
  });
  assert.equal(engine.getAgent('agent-2').status, 'error');

  assert.equal(engine.clearAllDone(), 1);
  assert.equal(engine.getAgent('agent-1'), null);
  assert.equal(engine.getAgent('agent-2')?.status, 'error');

  assert.equal(engine.dismissAgent('agent-2'), true);
  assert.equal(engine.dismissAgent('agent-2'), false);
  assert.equal(engine.getAgents().length, 0);
});

test('maybe_approval escalation, done auto-clear, and stale zombie cleanup', () => {
  const engine = createStateEngine({
    stateFilePath: null,
    persist: false,
    config: {
      approvalEscalateMs: 1500,
      doneAutoClearMs: 60000,
      staleTimeoutMs: 600000,
    },
  });

  const t0 = 50000;
  engine.ingestEvent({
    agentId: 'a-cmd',
    source: 'antigravity',
    event: 'tool_start',
    toolName: 'run_command',
    approvalHint: 'maybe_approval',
    timestamp: t0,
  });
  assert.equal(engine.getAgent('a-cmd').status, 'working');

  // Before 1500ms -> stays working
  assert.equal(engine.tick(t0 + 1400), false);
  assert.equal(engine.getAgent('a-cmd').status, 'working');

  // At 1500ms -> escalates to approval
  assert.equal(engine.tick(t0 + 1500), true);
  assert.equal(engine.getAgent('a-cmd').status, 'approval');

  // Fast tool_end cancels pending escalation on a second agent
  engine.ingestEvent({
    agentId: 'a-fast',
    source: 'antigravity',
    event: 'tool_start',
    toolName: 'edit_file',
    approvalHint: 'maybe_approval',
    timestamp: t0 + 2000,
  });
  engine.ingestEvent({
    agentId: 'a-fast',
    event: 'tool_end',
    timestamp: t0 + 2200,
  });
  engine.tick(t0 + 4000);
  assert.equal(engine.getAgent('a-fast').status, 'working');

  // Mark a-fast done -> auto-clears after 60000ms
  engine.ingestEvent({ agentId: 'a-fast', event: 'turn_done', timestamp: t0 + 5000 });
  assert.equal(engine.getAgent('a-fast').status, 'done');
  engine.tick(t0 + 64999);
  assert.equal(engine.getAgent('a-fast').status, 'done');
  engine.tick(t0 + 65000);
  assert.equal(engine.getAgent('a-fast'), null);

  // Zombie cleanup after staleTimeoutMs (600000ms)
  engine.tick(t0 + 1500 + 600000);
  assert.equal(engine.getAgent('a-cmd'), null);
});

test('pending subagent queue matches subagent_pending role to new child conversation', () => {
  const engine = createStateEngine({ stateFilePath: null, persist: false });
  const t0 = 100000;

  engine.ingestEvent({
    agentId: 'parent-conv',
    source: 'antigravity',
    event: 'turn_start',
    displayName: 'Coordinator',
    timestamp: t0,
  });

  engine.ingestEvent({
    agentId: 'parent-conv',
    parentId: 'parent-conv',
    source: 'antigravity',
    kind: 'subagent',
    role: 'pixel-art',
    displayName: 'pixel-art',
    event: 'subagent_pending',
    toolName: 'invoke_subagent',
    timestamp: t0 + 50,
  });

  // Child conversation fires SessionStart/PreInvocation before transcript resolver knows its role
  const child = engine.ingestEvent({
    agentId: 'child-uuid-9999',
    source: 'antigravity',
    event: 'turn_start',
    timestamp: t0 + 120,
  });

  assert.equal(child.kind, 'subagent');
  assert.equal(child.parentId, 'parent-conv');
  assert.equal(child.role, 'pixel-art');
  assert.equal(child.displayName, 'pixel-art');
  assert.equal(engine.getPendingSubagents().length, 0);
});

test('atomic state file persistence and offline pendingEvents ingestion + config store', () => {
  const dir = makeTempDir();
  const statePath = path.join(dir, 'agent-office-state.json');
  const configPath = path.join(dir, 'office.config.json');

  try {
    const saved = saveConfig(
      {
        approvalEscalateMs: 2200,
        geminiDesktopWatch: false,
        pinnedDesks: [{ slot: 0, label: 'Lead', source: 'antigravity', avatarId: 3 }],
        personas: { 'my-bot': { displayName: 'CustomBot', avatarId: 5 } },
      },
      configPath
    );
    const loaded = loadConfig(configPath);
    assert.equal(loaded.approvalEscalateMs, 2200);
    assert.equal(loaded.geminiDesktopWatch, false);
    assert.equal(loadConfig(path.join(dir, 'missing.json')).geminiDesktopWatch, true);
    assert.equal(saved.pinnedDesks.length, 1);
    assert.equal(loaded.personas['my-bot'].avatarId, 5);

    // Simulate offline adapter writing pendingEvents while hub was closed
    fs.writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        updatedAt: 200000,
        conversations: {
          'offline-conv': {
            agentId: 'offline-conv',
            source: 'claude-code',
            displayName: 'OfflineCC',
            status: 'working',
            toolName: 'Bash',
            updatedAt: 200000,
          },
        },
        pendingEvents: [
          {
            agentId: 'my-bot',
            source: 'antigravity',
            event: 'tool_start',
            toolName: 'edit_file',
            timestamp: 200100,
          },
        ],
      }),
      'utf8'
    );

    const engine = createStateEngine({ config: loaded, stateFilePath: statePath });
    assert.equal(engine.getAgent('offline-conv')?.status, 'working');
    assert.equal(engine.getAgent('my-bot')?.displayName, 'CustomBot');
    assert.equal(engine.getAgent('my-bot')?.avatarId, 5);

    const persisted = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.deepEqual(persisted.pendingEvents, []);
    assert.equal(persisted.conversations['my-bot'].status, 'working');

    // Simulate external hook appending a pendingEvent while engine is running
    const updatedDisk = {
      ...persisted,
      pendingEvents: [
        {
          agentId: 'my-bot',
          source: 'antigravity',
          event: 'turn_done',
          timestamp: 200500,
        },
      ],
    };
    const prevMtime = fs.statSync(statePath).mtimeMs;
    fs.writeFileSync(statePath, JSON.stringify(updatedDisk), 'utf8');
    // Ensure mtime differs on fast filesystems
    const nextSec = (prevMtime + 1000) / 1000;
    fs.utimesSync(statePath, nextSec, nextSec);

    assert.equal(engine.tick(200600), true);
    assert.equal(engine.getAgent('my-bot')?.status, 'done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('swarm_wait stays persistent until woken by tool_end/tool_start or removed by swarm_kill', () => {
  const engine = createStateEngine({
    config: { doneAutoClearMs: 5000, staleTimeoutMs: 600000 },
    stateFilePath: null,
    persist: false,
  });
  const t0 = 100000;

  engine.ingestEvent({
    agentId: 'lead-1',
    source: 'antigravity',
    kind: 'main',
    swarmRole: 'coordinator',
    displayName: 'Lead',
    event: 'tool_start',
    toolName: 'swarm',
    timestamp: t0,
  });

  engine.ingestEvent({
    agentId: 'worker-1',
    source: 'antigravity',
    kind: 'subagent',
    parentId: 'lead-1',
    role: 'scout-1',
    displayName: 'scout-1',
    swarmRole: 'worker',
    event: 'swarm_wait',
    timestamp: t0 + 100,
  });

  const waiting = engine.getAgent('worker-1');
  assert.equal(waiting.status, 'done');
  assert.equal(waiting.swarmWaiting, true);
  assert.equal(engine.getAgent('lead-1').swarmRole, 'coordinator');

  // Immune to doneAutoClearMs while waiting on board
  engine.tick(t0 + 20000);
  assert.equal(engine.getAgent('worker-1')?.status, 'done');
  assert.equal(engine.getAgent('worker-1')?.swarmWaiting, true);

  // Woken by tool_end when swarm_wait returns
  engine.ingestEvent({
    agentId: 'worker-1',
    event: 'tool_end',
    toolName: 'swarm_wait',
    timestamp: t0 + 21000,
  });
  assert.equal(engine.getAgent('worker-1')?.status, 'working');
  assert.equal(engine.getAgent('worker-1')?.swarmWaiting, false);

  // Removed cleanly by swarm_kill matching targetRole
  engine.ingestEvent({
    agentId: 'lead-1',
    event: 'swarm_kill',
    targetRole: 'scout-1',
    timestamp: t0 + 22000,
  });
  assert.equal(engine.getAgent('worker-1'), null);
  assert.equal(engine.getAgent('lead-1')?.status, 'working');
});
