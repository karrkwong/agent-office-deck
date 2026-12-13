import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  cleanArgValue,
  clearMemoryCache,
  extractSubagentSpecsFromArgs,
  extractSwarmAddSpecsFromArgs,
  resolveSubagentByConversationId,
  scanTranscripts,
} from '../adapters/antigravity/transcript-resolver.mjs';
import {
  buildAntigravityEvents,
  deliverAgentEvents,
  extractMentions,
  formatAntigravityStdout,
  processHookPayload,
} from '../adapters/antigravity/hook.mjs';
import {
  buildClaudeCodeEvents,
  processClaudeHookPayload,
} from '../adapters/claude-code/hook.mjs';
import {
  ULANZI_NODE_BIN,
  installAntigravityHook,
} from '../scripts/install-antigravity-hook.mjs';
import {
  CLAUDE_HOOK_EVENTS,
  installClaudeHook,
} from '../scripts/install-claude-hook.mjs';
import { StateEngine } from '../core/state-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const AGY_HOOK_PATH = path.join(REPO_ROOT, 'adapters', 'antigravity', 'hook.mjs');
const CLAUDE_HOOK_PATH = path.join(REPO_ROOT, 'adapters', 'claude-code', 'hook.mjs');
const INSTALL_AGY_PATH = path.join(REPO_ROOT, 'scripts', 'install-antigravity-hook.mjs');
const INSTALL_CLAUDE_PATH = path.join(REPO_ROOT, 'scripts', 'install-claude-hook.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('transcript-resolver extracts double-encoded and batch invoke_subagent specs and caches by mtime/size', () => {
  clearMemoryCache();
  const tmp = makeTempDir('agy-transcript-');
  try {
    const parentId = '7372e7a8-42ff-4e48-97a2-24b903ba13e5';
    const childId1 = 'b64b194b-657f-4542-b3d8-44626ed02de2';
    const childId2 = '5e39e204-a6bc-4c7b-a2e0-3fdf685e87d1';
    const childId3 = '99999999-1111-2222-3333-444444444444';

    const logsDir = path.join(tmp, parentId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const transcriptFile = path.join(logsDir, 'transcript.jsonl');
    const cachePath = path.join(tmp, 'cache.json');

    const lines = [
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'invoke_subagent',
            args: {
              Role: '"Lenovo Form Inspector"',
              TypeName: '"browser"',
              Prompt: '"Inspect form"',
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        content: `Created the following subagent:\n{\n  "conversationId": "${childId1}",\n  "logAbsoluteUri": "file:///tmp/${childId1}"\n}`,
      }),
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          {
            name: 'invoke_subagent',
            args: {
              Subagents: [
                { Role: 'Pixel Artist', TypeName: 'coder', Prompt: 'Draw SVGs' },
                { Role: 'Verifier', TypeName: 'reviewer', Prompt: 'Test all' },
              ],
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 4,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${childId2}"}\nCreated the following subagent:\n{"conversationId": "${childId3}"}`,
      }),
    ].join('\n');

    fs.writeFileSync(transcriptFile, lines, 'utf8');

    assert.equal(cleanArgValue('"Lenovo Form Inspector"'), 'Lenovo Form Inspector');
    assert.deepEqual(extractSubagentSpecsFromArgs({ Role: '"QA"', TypeName: 'tester' }), [
      { role: 'QA', typeName: 'tester' },
    ]);

    const first = scanTranscripts({ brainRoot: tmp, cachePath });
    assert.equal(first.filesScanned, 1);
    assert.equal(first.cacheHits, 0);
    assert.deepEqual(first.byConversationId[childId1], {
      conversationId: childId1,
      role: 'Lenovo Form Inspector',
      typeName: 'browser',
      parentConversationId: parentId,
    });
    assert.deepEqual(first.byConversationId[childId2], {
      conversationId: childId2,
      role: 'Pixel Artist',
      typeName: 'coder',
      parentConversationId: parentId,
    });
    assert.deepEqual(first.byConversationId[childId3], {
      conversationId: childId3,
      role: 'Verifier',
      typeName: 'reviewer',
      parentConversationId: parentId,
    });

    // Clear in-memory cache to verify persistent disk mtime/size cache hit
    clearMemoryCache();
    const t0 = performance.now();
    const resolved = resolveSubagentByConversationId(childId2, { brainRoot: tmp, cachePath });
    const elapsedMs = performance.now() - t0;
    assert.equal(resolved?.role, 'Pixel Artist');
    assert.ok(elapsedMs < 30, `expected <30ms cached lookup, got ${elapsedMs.toFixed(2)}ms`);

    const second = scanTranscripts({ brainRoot: tmp, cachePath });
    assert.equal(second.cacheHits, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('antigravity hook maps all lifecycle events, subagent hints, approvals, and Stop reasons', () => {
  const tmp = makeTempDir('agy-hook-map-');
  try {
    const parentId = '11111111-1111-1111-1111-111111111111';
    const childId = '22222222-2222-2222-2222-222222222222';
    const logsDir = path.join(tmp, parentId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      path.join(logsDir, 'transcript.jsonl'),
      [
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'invoke_subagent', args: { Role: 'Code Auditor', TypeName: 'reviewer' } }],
        }),
        JSON.stringify({
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${childId}"}`,
        }),
      ].join('\n'),
      'utf8'
    );

    const resolverOptions = { brainRoot: tmp, cachePath: path.join(tmp, 'cache.json') };

    const sStart = buildAntigravityEvents(
      { hookEventName: 'SessionStart', conversationId: parentId },
      { resolveSubagent: false, now: 1000 }
    );
    assert.equal(sStart[0].event, 'session_start');
    assert.equal(sStart[0].kind, 'main');
    assert.equal(sStart[0].appName, 'Antigravity');

    const preInv = buildAntigravityEvents(
      { hookEventName: 'PreInvocation', conversationId: parentId },
      { resolveSubagent: false, now: 1001 }
    );
    assert.equal(preInv[0].event, 'turn_start');

    const postInv = buildAntigravityEvents(
      { hookEventName: 'PostInvocation', conversationId: parentId },
      { resolveSubagent: false, now: 1002 }
    );
    assert.equal(postInv[0].event, 'turn_start');

    const preSub = buildAntigravityEvents(
      {
        hookEventName: 'PreToolUse',
        conversationId: parentId,
        toolCall: { name: 'invoke_subagent', args: { Role: '"Code Auditor"', TypeName: '"reviewer"' } },
      },
      { resolveSubagent: false, now: 1003 }
    );
    assert.equal(preSub.length, 3);
    assert.equal(preSub[0].event, 'subagent_pending');
    assert.equal(preSub[0].role, 'Code Auditor');
    assert.equal(preSub[0].parentId, parentId);
    assert.equal(preSub[1].event, 'visit_start');
    assert.equal(preSub[1].visitType, 'chat');
    assert.equal(preSub[1].targetAgentId, '__next_subagent__');
    assert.equal(preSub[2].event, 'tool_start');
    assert.equal(preSub[2].toolName, 'invoke_subagent');

    // Child subagent resolved from transcript
    const childEvent = buildAntigravityEvents(
      { hookEventName: 'PreToolUse', conversationId: childId, toolCall: { name: 'run_command' } },
      { resolverOptions, now: 1004 }
    );
    assert.equal(childEvent[0].kind, 'subagent');
    assert.equal(childEvent[0].parentId, parentId);
    assert.equal(childEvent[0].role, 'Code Auditor');
    assert.equal(childEvent[0].displayName, 'Code Auditor');
    assert.equal(childEvent[0].event, 'tool_start');
    assert.equal(childEvent[0].approvalHint, 'maybe_approval');

    const askEv = buildAntigravityEvents(
      { hookEventName: 'PreToolUse', conversationId: parentId, toolCall: { name: 'ask_question' } },
      { resolveSubagent: false, now: 1005 }
    );
    assert.equal(askEv[0].event, 'approval_required');
    assert.equal(askEv[0].approvalHint, 'immediate');

    for (const tool of ['run_command', 'write_file', 'edit_file']) {
      const ev = buildAntigravityEvents(
        { hookEventName: 'PreToolUse', conversationId: parentId, toolCall: { name: tool } },
        { resolveSubagent: false, now: 1006 }
      );
      assert.equal(ev[0].event, 'tool_start');
      assert.equal(ev[0].approvalHint, 'maybe_approval');
    }

    const readEv = buildAntigravityEvents(
      { hookEventName: 'PreToolUse', conversationId: parentId, toolCall: { name: 'read_file' } },
      { resolveSubagent: false, now: 1007 }
    );
    assert.equal(readEv[0].event, 'tool_start');
    assert.equal(readEv[0].approvalHint, 'none');

    const postTool = buildAntigravityEvents(
      { hookEventName: 'PostToolUse', conversationId: parentId, toolCall: { name: 'run_command' } },
      { resolveSubagent: false, now: 1008 }
    );
    assert.equal(postTool[0].event, 'tool_end');

    assert.equal(
      buildAntigravityEvents({ hookEventName: 'Stop', conversationId: parentId, terminationReason: 'ERROR', error: 'boom' }, { resolveSubagent: false })[0].event,
      'turn_error'
    );
    assert.equal(
      buildAntigravityEvents({ hookEventName: 'Stop', conversationId: parentId, terminationReason: 'USER_CANCELED' }, { resolveSubagent: false })[0].event,
      'session_end'
    );
    assert.equal(
      buildAntigravityEvents({ hookEventName: 'Stop', conversationId: parentId, fullyIdle: true }, { resolveSubagent: false })[0].event,
      'turn_done'
    );
    assert.equal(
      buildAntigravityEvents({ hookEventName: 'Stop', conversationId: parentId, fullyIdle: false }, { resolveSubagent: false })[0].event,
      'turn_start'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('antigravity hook delivers to Hub over HTTP and falls back atomically to state file when Hub is down', async () => {
  const tmp = makeTempDir('agy-delivery-');
  const stateFilePath = path.join(tmp, 'state.json');

  // 1. Live Hub HTTP test
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      received.push(JSON.parse(body));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const hubUrl = `http://127.0.0.1:${addr.port}/api/event`;

  try {
    const okRes = await processHookPayload(
      { hookEventName: 'PreToolUse', conversationId: 'conv-live', toolCall: { name: 'ask_question' } },
      { hubUrl, stateFilePath, resolveSubagent: false, now: 2000 }
    );
    assert.equal(okRes.stdout, '{"decision":"allow"}\n');
    assert.equal(okRes.delivery.deliveredToHub, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].event, 'approval_required');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 2. Offline fallback test + StateEngine ingestion verification
  try {
    const offlineRes = await deliverAgentEvents(
      [
        {
          agentId: 'parent-1',
          source: 'antigravity',
          kind: 'subagent',
          parentId: 'parent-1',
          role: 'QA Bot',
          displayName: 'QA Bot',
          event: 'subagent_pending',
          toolName: 'invoke_subagent',
          approvalHint: 'none',
          appName: 'Antigravity',
          reason: '',
          timestamp: 3000,
        },
        {
          agentId: 'child-1',
          source: 'antigravity',
          kind: 'main',
          parentId: null,
          role: '',
          displayName: '',
          event: 'turn_start',
          toolName: '',
          approvalHint: 'none',
          appName: 'Antigravity',
          reason: '',
          timestamp: 3001,
        },
      ],
      { hubUrl: 'http://127.0.0.1:1/api/event', stateFilePath, timeoutMs: 100 }
    );
    assert.equal(offlineRes.deliveredToHub, false);
    assert.equal(offlineRes.fellBackToFile, true);
    assert.ok(fs.existsSync(stateFilePath));

    const engine = new StateEngine({ stateFilePath });
    const child = engine.getAgent('child-1');
    assert.ok(child);
    assert.equal(child.kind, 'subagent');
    assert.equal(child.parentId, 'parent-1');
    assert.equal(child.role, 'QA Bot');
    assert.equal(child.status, 'working');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('antigravity hook CLI emits strict protojson stdout and exits 0 even on malformed stdin', () => {
  const tmp = makeTempDir('agy-cli-');
  const stateFilePath = path.join(tmp, 'state.json');
  const env = {
    ...process.env,
    AGENT_OFFICE_HUB_URL: 'http://127.0.0.1:1/api/event',
    AGENT_OFFICE_STATE_FILE: stateFilePath,
  };

  try {
    const cases = [
      { input: JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'c1', toolCall: { name: 'read_file' } }), expected: '{"decision":"allow"}\n' },
      { input: JSON.stringify({ hookEventName: 'Stop', conversationId: 'c1' }), expected: '{"decision":"allow"}\n' },
      { input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'c1' }), expected: '{}\n' },
      { input: JSON.stringify({ hookEventName: 'PreInvocation', conversationId: 'c1' }), expected: '{}\n' },
      { input: JSON.stringify({ hookEventName: 'PostInvocation', conversationId: 'c1' }), expected: '{}\n' },
      { input: JSON.stringify({ hookEventName: 'PostToolUse', conversationId: 'c1', toolCall: { name: 'read_file' } }), expected: '{}\n' },
      { input: '{not valid json', expected: '{}\n' },
    ];

    assert.equal(formatAntigravityStdout('PreToolUse'), '{"decision":"allow"}\n');
    assert.equal(formatAntigravityStdout('Stop'), '{"decision":"allow"}\n');
    assert.equal(formatAntigravityStdout('SessionStart'), '{}\n');

    for (const c of cases) {
      const res = spawnSync(process.execPath, [AGY_HOOK_PATH], { input: c.input, encoding: 'utf8', env });
      assert.equal(res.status, 0, `stderr=${res.stderr}`);
      assert.equal(res.stdout, c.expected);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('claude-code hook maps all 11 events and emits {} with exit 0', async () => {
  const tmp = makeTempDir('cc-hook-');
  const stateFilePath = path.join(tmp, 'state.json');
  try {
    const mapCases = [
      [{ hook_event_name: 'SessionStart', session_id: 's1', cwd: '/repo/app' }, 'session_start', 'none'],
      [{ hook_event_name: 'UserPromptSubmit', session_id: 's1' }, 'turn_start', 'none'],
      [{ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash' }, 'tool_start', 'maybe_approval'],
      [{ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'AskUserQuestion' }, 'approval_required', 'immediate'],
      [{ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Bash' }, 'tool_end', 'none'],
      [{ hook_event_name: 'PostToolUseFailure', session_id: 's1', tool_name: 'Bash', error: 'exit 1' }, 'tool_end', 'none'],
      [{ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'sub1', agent_type: 'Explore' }, 'session_start', 'none'],
      [{ hook_event_name: 'SubagentStop', session_id: 's1', agent_id: 'sub1' }, 'session_end', 'none'],
      [{ hook_event_name: 'PermissionRequest', session_id: 's1', tool_name: 'Write' }, 'approval_required', 'immediate'],
      [{ hook_event_name: 'Notification', session_id: 's1', notification_type: 'permission_prompt' }, 'approval_required', 'immediate'],
      [{ hook_event_name: 'Notification', session_id: 's1', notification_type: 'idle_prompt' }, 'turn_done', 'none'],
      [{ hook_event_name: 'Stop', session_id: 's1' }, 'turn_done', 'none'],
      [{ hook_event_name: 'StopFailure', session_id: 's1', error: 'api_error' }, 'turn_error', 'none'],
    ];

    for (const [payload, expectedEvent, expectedHint] of mapCases) {
      const events = buildClaudeCodeEvents(payload, { now: 5000 });
      assert.equal(events.length, 1);
      assert.equal(events[0].source, 'claude-code');
      assert.equal(events[0].appName, 'Terminal');
      assert.equal(events[0].event, expectedEvent);
      assert.equal(events[0].approvalHint, expectedHint);
    }

    const subTaskEvents = buildClaudeCodeEvents({
      hook_event_name: 'PreToolUse',
      session_id: 's1',
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Researcher' },
    });
    assert.equal(subTaskEvents.length, 2);
    assert.equal(subTaskEvents[0].event, 'subagent_pending');
    assert.equal(subTaskEvents[0].role, 'Researcher');

    const procRes = await processClaudeHookPayload(
      { hook_event_name: 'Stop', session_id: 's1' },
      { hubUrl: 'http://127.0.0.1:1/api/event', stateFilePath, timeoutMs: 50 }
    );
    assert.equal(procRes.stdout, '{}\n');

    const cliRes = spawnSync(process.execPath, [CLAUDE_HOOK_PATH], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's1' }),
      encoding: 'utf8',
      env: { ...process.env, AGENT_OFFICE_HUB_URL: 'http://127.0.0.1:1/api/event', AGENT_OFFICE_STATE_FILE: stateFilePath },
    });
    assert.equal(cliRes.status, 0);
    assert.equal(cliRes.stdout, '{}\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('install-antigravity-hook and install-claude-hook support dry-run, backup, preservation, and uninstall', () => {
  const tmp = makeTempDir('agy-install-');
  try {
    const agyConfig = path.join(tmp, 'hooks.json');
    const originalAgy = {
      'd200x-status-lights': {
        enabled: true,
        PreToolUse: [{ matcher: 'ask_question', hooks: [{ type: 'command', command: 'd200x', timeout: 5 }] }],
      },
    };
    const originalAgyText = `${JSON.stringify(originalAgy, null, 2)}\n`;
    fs.writeFileSync(agyConfig, originalAgyText, 'utf8');

    // Dry run via CLI
    const dryCli = spawnSync(process.execPath, [INSTALL_AGY_PATH, '--dry-run', '--config', agyConfig], {
      encoding: 'utf8',
    });
    assert.equal(dryCli.status, 0, dryCli.stderr);
    assert.match(dryCli.stdout, /"agent-office"/);
    assert.match(dryCli.stdout, /\+.*"matcher": "\*"/);
    assert.equal(fs.readFileSync(agyConfig, 'utf8'), originalAgyText);

    // Install
    const installed = installAntigravityHook({ configPath: agyConfig });
    assert.equal(installed.changed, true);
    assert.ok(installed.backupPath && fs.existsSync(installed.backupPath));
    const parsedAgy = JSON.parse(fs.readFileSync(agyConfig, 'utf8'));
    assert.deepEqual(parsedAgy['d200x-status-lights'], originalAgy['d200x-status-lights']);
    assert.equal(parsedAgy['agent-office'].enabled, true);
    assert.equal(parsedAgy['agent-office'].PreToolUse[0].matcher, '*');
    assert.equal(parsedAgy['agent-office'].PostToolUse[0].matcher, '*');
    assert.ok(parsedAgy['agent-office'].PreToolUse[0].hooks[0].command.includes(ULANZI_NODE_BIN));

    // Uninstall
    const uninstalled = installAntigravityHook({ configPath: agyConfig, uninstall: true });
    assert.equal(uninstalled.changed, true);
    assert.ok(uninstalled.backupPath && fs.existsSync(uninstalled.backupPath));
    const afterUninstall = JSON.parse(fs.readFileSync(agyConfig, 'utf8'));
    assert.equal(afterUninstall['agent-office'], undefined);
    assert.deepEqual(afterUninstall['d200x-status-lights'], originalAgy['d200x-status-lights']);

    // Claude settings.json dry-run, install, uninstall
    const claudeConfig = path.join(tmp, 'settings.json');
    const originalClaude = {
      model: 'claude-sonnet',
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }],
      },
    };
    const originalClaudeText = `${JSON.stringify(originalClaude, null, 2)}\n`;
    fs.writeFileSync(claudeConfig, originalClaudeText, 'utf8');

    const claudeDry = spawnSync(process.execPath, [INSTALL_CLAUDE_PATH, '--dry-run', '--config', claudeConfig], {
      encoding: 'utf8',
    });
    assert.equal(claudeDry.status, 0, claudeDry.stderr);
    assert.match(claudeDry.stdout, /adapters\/claude-code\/hook\.mjs/);
    assert.equal(fs.readFileSync(claudeConfig, 'utf8'), originalClaudeText);

    const claudeInstalled = installClaudeHook({ configPath: claudeConfig });
    assert.equal(claudeInstalled.changed, true);
    assert.ok(claudeInstalled.backupPath && fs.existsSync(claudeInstalled.backupPath));
    const parsedClaude = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
    assert.equal(parsedClaude.model, 'claude-sonnet');
    assert.equal(parsedClaude.hooks.PreToolUse.length, 2);
    for (const evt of CLAUDE_HOOK_EVENTS) {
      assert.ok(Array.isArray(parsedClaude.hooks[evt]) && parsedClaude.hooks[evt].length >= 1);
    }

    const claudeUninstalled = installClaudeHook({ configPath: claudeConfig, uninstall: true });
    assert.equal(claudeUninstalled.changed, true);
    const parsedClaudeAfter = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
    assert.deepEqual(parsedClaudeAfter, originalClaude);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('antigravity hook detects cross-conversation reads and send_message while ignoring self UUID', () => {
  const selfId = '11111111-1111-1111-1111-111111111111';
  const otherId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  // Reading file from another conversation brain dir -> visit_start (fetch) + tool_start
  const crossRead = buildAntigravityEvents(
    {
      hookEventName: 'PreToolUse',
      conversationId: selfId,
      toolCall: {
        name: 'read_file',
        args: { Path: `/Users/demo/.gemini/antigravity/brain/${otherId}/scratch/notes.md` },
      },
    },
    { resolveSubagent: false, now: 2000 }
  );
  assert.equal(crossRead.length, 2);
  assert.equal(crossRead[0].event, 'visit_start');
  assert.equal(crossRead[0].visitType, 'fetch');
  assert.equal(crossRead[0].targetAgentId, otherId);
  assert.equal(crossRead[1].event, 'tool_start');

  // Reading file inside own brain dir -> no visit_start
  const selfRead = buildAntigravityEvents(
    {
      hookEventName: 'PreToolUse',
      conversationId: selfId,
      toolCall: {
        name: 'read_file',
        args: { Path: `/Users/demo/.gemini/antigravity/brain/${selfId}/scratch/self.md` },
      },
    },
    { resolveSubagent: false, now: 2001 }
  );
  assert.equal(selfRead.length, 1);
  assert.equal(selfRead[0].event, 'tool_start');

  // send_message to peer conversation -> visit_start (chat) + tool_start
  const msgEv = buildAntigravityEvents(
    {
      hookEventName: 'PreToolUse',
      conversationId: selfId,
      toolCall: {
        name: 'send_message',
        args: { Recipient: otherId, Message: 'Please review patch' },
      },
    },
    { resolveSubagent: false, now: 2002 }
  );
  assert.equal(msgEv.length, 2);
  assert.equal(msgEv[0].event, 'visit_start');
  assert.equal(msgEv[0].visitType, 'chat');
  assert.equal(msgEv[0].targetAgentId, otherId);
  assert.equal(msgEv[1].toolName, 'send_message');
});

test('antigravity Swarm adapter maps swarm(add/kill), post_message, read_board, swarm_wait, and subagent Stop deliver', () => {
  const leadId = '11111111-1111-1111-1111-111111111111';
  const workerId = '22222222-2222-2222-2222-222222222222';
  const tmp = makeTempDir('agy-swarm-');

  try {
    // 1. Sharded swarm add args + transcript resolution
    const specs = extractSwarmAddSpecsFromArgs({
      action: 'add',
      name: 'research',
      tasks: ['core', 'tests'],
    });
    assert.deepEqual(
      specs.map((s) => s.role),
      ['research-1', 'research-2']
    );
    assert.equal(specs[0].swarmRole, 'worker');

    const logsDir = path.join(tmp, leadId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    const cachePath = path.join(tmp, 'cache.json');
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({
          tool_calls: [{ name: 'swarm', args: { action: 'add', name: 'research', tasks: ['core', 'tests'] } }],
        }),
        JSON.stringify({
          content: JSON.stringify({ conversationId: workerId }),
        }),
      ].join('\n'),
      'utf8'
    );

    const resolved = resolveSubagentByConversationId(workerId, {
      brainRoot: tmp,
      cachePath,
    });
    assert.equal(resolved?.role, 'research-1');
    assert.equal(resolved?.swarmRole, 'worker');
    assert.equal(resolved?.parentConversationId, leadId);

    // 2. swarm(add) from coordinator emits pending workers + chat visit + coordinator tool_start
    const swarmAddEvs = buildAntigravityEvents(
      {
        hookEventName: 'PreToolUse',
        conversationId: leadId,
        toolCall: { name: 'swarm', args: { action: 'add', name: 'scout', n: 2 } },
      },
      { resolveSubagent: false, now: 5000 }
    );
    assert.equal(swarmAddEvs.filter((e) => e.event === 'subagent_pending').length, 2);
    assert.equal(swarmAddEvs.find((e) => e.event === 'visit_start')?.visitType, 'chat');
    assert.equal(swarmAddEvs.find((e) => e.event === 'tool_start')?.swarmRole, 'coordinator');

    // 3. swarm(kill) emits swarm_kill
    const swarmKillEvs = buildAntigravityEvents(
      {
        hookEventName: 'PreToolUse',
        conversationId: leadId,
        toolCall: { name: 'swarm', args: { action: 'kill', name: 'scout-1' } },
      },
      { resolveSubagent: false, now: 5100 }
    );
    assert.equal(swarmKillEvs[0].event, 'swarm_kill');
    assert.equal(swarmKillEvs[0].targetRole, 'scout-1');

    // 4. post_message mentions @coordinator and @peer
    assert.deepEqual(extractMentions('Done @coordinator and @worker-2 (not @all)'), ['coordinator', 'worker-2']);

    const postToLead = buildAntigravityEvents(
      {
        hookEventName: 'PreToolUse',
        conversationId: workerId,
        toolCall: { name: 'post_message', args: { text: '@coordinator report ready' } },
      },
      { resolverOptions: { brainRoot: tmp, cachePath }, now: 5200 }
    );
    assert.equal(postToLead[0].event, 'board_post');
    assert.equal(postToLead[1].event, 'visit_start');
    assert.equal(postToLead[1].visitType, 'deliver');
    assert.equal(postToLead[1].targetRole, 'coordinator');

    // 5. read_board emits board_read + tool_start
    const readEvs = buildAntigravityEvents(
      { hookEventName: 'PreToolUse', conversationId: workerId, toolCall: { name: 'read_board', args: {} } },
      { resolveSubagent: false, now: 5300 }
    );
    assert.equal(readEvs[0].event, 'board_read');
    assert.equal(readEvs[1].event, 'tool_start');

    // 6. swarm_wait emits persistent swarm_wait event; Stop for subagent emits deliver + turn_done
    const waitEvs = buildAntigravityEvents(
      { hookEventName: 'PreToolUse', conversationId: workerId, toolCall: { name: 'swarm_wait', args: { since: 10 } } },
      { resolveSubagent: false, now: 5400 }
    );
    assert.equal(waitEvs.length, 1);
    assert.equal(waitEvs[0].event, 'swarm_wait');

    const subStopEvs = buildAntigravityEvents(
      { hookEventName: 'Stop', conversationId: workerId, fullyIdle: true },
      { resolverOptions: { brainRoot: tmp, cachePath }, now: 5500 }
    );
    assert.equal(subStopEvs.length, 2);
    assert.equal(subStopEvs[0].event, 'visit_start');
    assert.equal(subStopEvs[0].visitType, 'deliver');
    assert.equal(subStopEvs[1].event, 'turn_done');
  } finally {
    clearMemoryCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
