import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  buildGeminiCliEvents,
  processGeminiHookPayload,
} from '../adapters/gemini-cli/hook.mjs';
import {
  ULANZI_NODE_BIN,
} from '../scripts/install-antigravity-hook.mjs';
import {
  GEMINI_HOOK_EVENTS,
  installGeminiHook,
} from '../scripts/install-gemini-hook.mjs';
import { StateEngine } from '../core/state-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const GEMINI_HOOK_PATH = path.join(REPO_ROOT, 'adapters', 'gemini-cli', 'hook.mjs');
const INSTALL_GEMINI_PATH = path.join(REPO_ROOT, 'scripts', 'install-gemini-hook.mjs');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('gemini-cli hook maps lifecycle events, tools, notifications, and errors accurately', () => {
  const sessionId = 'a1b2c3d4-e5f6-4789-abcd-1234567890ef';

  const mapCases = [
    [
      { hook_event_name: 'SessionStart', session_id: sessionId, source: 'startup', cwd: '/repo/app' },
      'session_start',
      'none',
      '',
    ],
    [
      { hook_event_name: 'BeforeAgent', session_id: sessionId, prompt: 'fix tests' },
      'turn_start',
      'none',
      '',
    ],
    [
      { hook_event_name: 'BeforeTool', session_id: sessionId, tool_name: 'run_shell_command', tool_input: { command: 'npm test' } },
      'tool_start',
      'maybe_approval',
      'run_shell_command',
    ],
    [
      { hook_event_name: 'BeforeTool', session_id: sessionId, tool_name: 'write_file' },
      'tool_start',
      'maybe_approval',
      'write_file',
    ],
    [
      { hook_event_name: 'BeforeTool', session_id: sessionId, tool_name: 'replace' },
      'tool_start',
      'maybe_approval',
      'replace',
    ],
    [
      { hook_event_name: 'BeforeTool', session_id: sessionId, tool_name: 'read_file' },
      'tool_start',
      'none',
      'read_file',
    ],
    [
      { hook_event_name: 'BeforeTool', session_id: sessionId, tool_name: 'ask_user' },
      'approval_required',
      'immediate',
      'ask_user',
    ],
    [
      { hook_event_name: 'AfterTool', session_id: sessionId, tool_name: 'run_shell_command', tool_response: { llmContent: 'ok' } },
      'tool_end',
      'none',
      'run_shell_command',
    ],
    [
      {
        hook_event_name: 'AfterTool',
        session_id: sessionId,
        tool_name: 'run_shell_command',
        tool_response: { error: { type: 'shell_execute_error', message: 'exit 1' } },
      },
      'tool_end',
      'none',
      'run_shell_command',
    ],
    [
      {
        hook_event_name: 'AfterTool',
        session_id: sessionId,
        tool_name: 'run_shell_command',
        tool_response: { error: { type: 'stop_execution', message: 'aborted by hook' } },
      },
      'turn_error',
      'none',
      'run_shell_command',
    ],
    [
      {
        hook_event_name: 'Notification',
        session_id: sessionId,
        notification_type: 'ToolPermission',
        message: 'Tool Shell requires execution',
        details: { type: 'exec', title: 'npm test', command: 'npm test' },
      },
      'approval_required',
      'immediate',
      'run_shell_command',
    ],
    [
      {
        hook_event_name: 'Notification',
        session_id: sessionId,
        notification_type: 'ToolPermission',
        message: 'Tool Edit requires editing',
        details: { type: 'edit', title: 'app.js' },
      },
      'approval_required',
      'immediate',
      'replace',
    ],
    [
      {
        hook_event_name: 'Notification',
        session_id: sessionId,
        notification_type: 'ToolPermission',
        message: 'Tool MCP requires MCP',
        details: { type: 'mcp', title: 'query', toolName: 'mcp_query' },
      },
      'approval_required',
      'immediate',
      'mcp_query',
    ],
    [
      { hook_event_name: 'AfterAgent', session_id: sessionId, prompt: 'hi', prompt_response: 'done', stop_hook_active: false },
      'turn_done',
      'none',
      '',
    ],
    [
      { hook_event_name: 'AfterAgent', session_id: sessionId, error: 'rate_limit_exceeded' },
      'turn_error',
      'none',
      '',
    ],
    [
      { hook_event_name: 'SessionEnd', session_id: sessionId, reason: 'exit' },
      'session_end',
      'none',
      '',
    ],
  ];

  for (const [payload, expectedEvent, expectedHint, expectedTool] of mapCases) {
    const events = buildGeminiCliEvents(payload, { now: 6000 });
    assert.equal(events.length, 1);
    assert.equal(events[0].source, 'gemini');
    assert.equal(events[0].appName, 'Terminal');
    assert.equal(events[0].agentId, sessionId);
    assert.equal(events[0].displayName, 'GEM-a1b2');
    assert.equal(events[0].event, expectedEvent);
    assert.equal(events[0].approvalHint, expectedHint);
    assert.equal(events[0].toolName, expectedTool);
    assert.equal(events[0].timestamp, 6000);
  }

  // ISO timestamp parsing when options.now is omitted
  const isoEvents = buildGeminiCliEvents({
    hook_event_name: 'BeforeAgent',
    session_id: sessionId,
    timestamp: '2026-12-14T06:50:00.000Z',
  });
  assert.equal(isoEvents[0].timestamp, Date.parse('2026-12-14T06:50:00.000Z'));

  // Missing hook_event_name returns empty array
  assert.deepEqual(buildGeminiCliEvents({ session_id: sessionId }), []);
});

test('gemini-cli hook delivers over HTTP and falls back atomically to state file when Hub is down', async () => {
  const tmp = makeTempDir('gemini-cli-delivery-');
  const stateFilePath = path.join(tmp, 'state.json');

  // 1. Live Hub HTTP delivery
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
    const okRes = await processGeminiHookPayload(
      {
        hook_event_name: 'BeforeTool',
        session_id: 'f0e1d2c3-0000-4000-8000-000000000001',
        tool_name: 'run_shell_command',
      },
      { hubUrl, stateFilePath, now: 7000 }
    );
    assert.equal(okRes.stdout, '{}\n');
    assert.equal(okRes.delivery.deliveredToHub, true);
    assert.equal(okRes.delivery.fellBackToFile, false);
    assert.equal(received.length, 1);
    assert.equal(received[0].source, 'gemini');
    assert.equal(received[0].appName, 'Terminal');
    assert.equal(received[0].displayName, 'GEM-f0e1');
    assert.equal(received[0].event, 'tool_start');
    assert.equal(received[0].approvalHint, 'maybe_approval');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 2. Offline fallback write + StateEngine ingestion
  try {
    const offlineRes = await processGeminiHookPayload(
      {
        hook_event_name: 'Notification',
        session_id: 'deadbeef-1111-2222-3333-444444444444',
        notification_type: 'ToolPermission',
        message: 'Tool Shell requires execution',
        details: { type: 'exec', title: 'rm -rf dist' },
      },
      { hubUrl: 'http://127.0.0.1:1/api/event', stateFilePath, timeoutMs: 80, now: 7100 }
    );
    assert.equal(offlineRes.stdout, '{}\n');
    assert.equal(offlineRes.delivery.deliveredToHub, false);
    assert.equal(offlineRes.delivery.fellBackToFile, true);
    assert.ok(fs.existsSync(stateFilePath));

    const engine = new StateEngine({ stateFilePath });
    const agent = engine.getAgent('deadbeef-1111-2222-3333-444444444444');
    assert.ok(agent);
    assert.equal(agent.source, 'gemini');
    assert.equal(agent.appName, 'Terminal');
    assert.equal(agent.displayName, 'GEM-dead');
    assert.equal(agent.status, 'approval');
    assert.equal(agent.toolBadge, 'CMD');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('gemini-cli hook CLI always emits valid {} JSON and exits 0 even on malformed stdin', () => {
  const tmp = makeTempDir('gemini-cli-exec-');
  const stateFilePath = path.join(tmp, 'state.json');
  const env = {
    ...process.env,
    AGENT_OFFICE_HUB_URL: 'http://127.0.0.1:1/api/event',
    AGENT_OFFICE_STATE_FILE: stateFilePath,
  };

  try {
    const inputs = [
      JSON.stringify({ hook_event_name: 'SessionStart', session_id: '12345678-aaaa-bbbb-cccc-000000000000' }),
      JSON.stringify({ hook_event_name: 'BeforeTool', session_id: '12345678-aaaa-bbbb-cccc-000000000000', tool_name: 'replace' }),
      JSON.stringify({ hook_event_name: 'AfterAgent', session_id: '12345678-aaaa-bbbb-cccc-000000000000' }),
      '{not-valid-json',
      '',
    ];

    for (const input of inputs) {
      const res = spawnSync(process.execPath, [GEMINI_HOOK_PATH], { input, encoding: 'utf8', env });
      assert.equal(res.status, 0, `stderr=${res.stderr}`);
      assert.equal(res.stdout, '{}\n');
      assert.deepEqual(JSON.parse(res.stdout), {});
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('install-gemini-hook supports dry-run, install preserving mcpServers/security/user hooks, backup, and uninstall', () => {
  const tmp = makeTempDir('gemini-install-');
  try {
    const configPath = path.join(tmp, 'settings.json');
    const originalSettings = {
      mcpServers: {
        ms365: {
          command: 'npx',
          args: ['-y', '@softeria/ms-365-mcp-server@latest'],
        },
      },
      security: {
        auth: {
          selectedType: 'gemini-api-key',
        },
      },
      hooksConfig: {
        enabled: true,
      },
      hooks: {
        BeforeTool: [
          {
            matcher: 'run_shell_command',
            hooks: [{ name: 'user-audit', type: 'command', command: 'echo audit', timeout: 2000 }],
          },
        ],
      },
    };
    const originalText = `${JSON.stringify(originalSettings, null, 2)}\n`;
    fs.writeFileSync(configPath, originalText, 'utf8');

    // 1. Dry-run via CLI
    const dryCli = spawnSync(process.execPath, [INSTALL_GEMINI_PATH, '--dry-run', '--config', configPath], {
      encoding: 'utf8',
    });
    assert.equal(dryCli.status, 0, dryCli.stderr);
    assert.match(dryCli.stdout, /adapters\/gemini-cli\/hook\.mjs/);
    assert.match(dryCli.stdout, /\+/);
    assert.equal(fs.readFileSync(configPath, 'utf8'), originalText);

    // 2. Install via API
    const installed = installGeminiHook({ configPath });
    assert.equal(installed.changed, true);
    assert.ok(installed.backupPath && fs.existsSync(installed.backupPath));
    assert.equal(fs.readFileSync(installed.backupPath, 'utf8'), originalText);

    const afterInstall = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(afterInstall.mcpServers, originalSettings.mcpServers);
    assert.deepEqual(afterInstall.security, originalSettings.security);
    assert.deepEqual(afterInstall.hooksConfig, originalSettings.hooksConfig);
    assert.equal(afterInstall.hooks.BeforeTool.length, 2);
    assert.deepEqual(afterInstall.hooks.BeforeTool[0], originalSettings.hooks.BeforeTool[0]);
    assert.equal(afterInstall.hooks.BeforeTool[1].matcher, '*');
    assert.equal(afterInstall.hooks.BeforeTool[1].hooks[0].timeout, 5000);
    assert.ok(afterInstall.hooks.BeforeTool[1].hooks[0].command.includes(ULANZI_NODE_BIN));

    for (const evt of GEMINI_HOOK_EVENTS) {
      assert.ok(Array.isArray(afterInstall.hooks[evt]) && afterInstall.hooks[evt].length >= 1, `missing ${evt}`);
    }

    // Idempotent re-install
    const secondInstall = installGeminiHook({ configPath });
    assert.equal(secondInstall.changed, false);

    // 3. Uninstall via CLI using AGENT_OFFICE_SETTINGS_PATH env var
    const uninstallCli = spawnSync(process.execPath, [INSTALL_GEMINI_PATH, '--uninstall'], {
      encoding: 'utf8',
      env: { ...process.env, AGENT_OFFICE_SETTINGS_PATH: configPath },
    });
    assert.equal(uninstallCli.status, 0, uninstallCli.stderr);
    const afterUninstall = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(afterUninstall, originalSettings);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
