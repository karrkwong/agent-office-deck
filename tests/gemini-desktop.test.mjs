import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_GEMINI_LOG_DIR,
  MAYBE_APPROVAL_TOOLS,
  createGeminiDesktopWatcher,
  parseGeminiLogLine,
} from '../adapters/gemini-desktop/watcher.mjs';
import { StateEngine } from '../core/state-engine.mjs';

function makeTempDir(prefix = 'gemini-desktop-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('DEFAULT_GEMINI_LOG_DIR points to GeminiMacOS Logs directory', () => {
  assert.ok(DEFAULT_GEMINI_LOG_DIR.endsWith(path.join('Library', 'Caches', 'com.google.GeminiMacOS', 'Logs')));
});

test('parseGeminiLogLine parses Gemini.app chat, Agent Mode, tools, errors, and ignores KeystrokePrewarm', () => {
  assert.equal(
    parseGeminiLogLine('20261214-125529.303 [com.apple.main-thread] [ProcessQueryPrewarmController.swift notifyDraftCleared(chatUUID:preserveSkipReason:):339] [KeystrokePrewarm] Compose draft cleared; cancelling warm stream'),
    null
  );
  assert.equal(
    parseGeminiLogLine('20261214-125852.664 [com.apple.main-thread] [ProcessQueryPrewarmController.swift claimWarmStream(chatUUID:for:submittedText:):442] [KeystrokePrewarm] Claim requested but no active warm stream found'),
    null
  );
  assert.equal(parseGeminiLogLine(''), null);
  assert.equal(parseGeminiLogLine('20261214-125853.854 [AppFlow] agentModeTask: planReceived'), null);

  assert.deepEqual(
    parseGeminiLogLine('20261214-125852.666 [com.google.janus.eventlogger] [EventLoggerImpl+AgentModeTask.swift log(with:eventLogger:):69] [AppFlow] agentModeTask: started'),
    { event: 'turn_start', heartbeat: false }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125852.668 [com.apple.root.user-initiated-qos.cooperative] [RobinProcessQueryStreamer.swift openTurn(_:warmStreamClaim:didSend:):711] [Stream] SEND#1: initialRequest'),
    { event: 'turn_start', heartbeat: false }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125854.978 [com.apple.root.user-initiated-qos.cooperative] [RobinProcessQueryStreamer.swift finishGenerateResponse(isMessageTreeCompleted:host:):1800] [Stream] [2.307s] RECV#7: ClientGenerateResponseStream.data (treeComplete=false) [raw=360B]'),
    { event: 'turn_start', heartbeat: true }
  );

  assert.deepEqual(
    parseGeminiLogLine('20261214-141028.594 [com.apple.root.user-initiated-qos.cooperative] [DesktopToolServiceImpl.swift handleSessionRequest(_:coworkContext:):1172] [ClientTools] Executing function call (1/1): view_file'),
    { event: 'tool_start', toolName: 'view_file', approvalHint: 'none' }
  );

  for (const toolName of [
    'run_command',
    'write_to_file',
    'edit_file',
    'replace_file_content',
    'multi_replace_file_content',
    'delete_file',
  ]) {
    assert.ok(MAYBE_APPROVAL_TOOLS.has(toolName));
    assert.deepEqual(
      parseGeminiLogLine(`20261214-140508.104 [ClientTools] Executing function call (1/1): ${toolName}`),
      { event: 'tool_start', toolName, approvalHint: 'maybe_approval' }
    );
  }

  assert.deepEqual(
    parseGeminiLogLine('20261214-125907.385 [ClientTools] Sending RobinOpResult with 1 response(s)'),
    { event: 'tool_end' }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125957.522 [Stream] ProcessQuery complete, keeping ExecuteRemoteTools session alive'),
    { event: 'turn_done' }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125957.522 [AppFlow] agentModeTask: succeeded'),
    { event: 'turn_done' }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125957.522 [AppFlow] agentModeTask: ended (success=true)'),
    { event: 'turn_done' }
  );
  assert.deepEqual(
    parseGeminiLogLine('20261214-125957.522 [AppFlow] agentModeTask: ended (success=false)'),
    { event: 'turn_error', reason: 'agentModeTask failed' }
  );
});

test('watcher safely no-ops when logDir is missing and seeks to EOF on existing logs', () => {
  const missingDir = path.join(os.tmpdir(), `missing-gemini-logs-${Date.now()}`);
  const events = [];
  const missingWatcher = createGeminiDesktopWatcher({
    logDir: missingDir,
    onEvent: (ev) => events.push(ev),
    checkProcessAlive: () => true,
  });
  missingWatcher.start();
  missingWatcher.pollOnce();
  missingWatcher.stop();
  assert.equal(events.length, 0);

  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-120000-AAAA.log');
    fs.writeFileSync(
      logPath,
      [
        '20261214-120001.000 [AppFlow] agentModeTask: started',
        '20261214-120001.001 [Stream] SEND#1: initialRequest',
        '20261214-120002.000 [ClientTools] Executing function call (1/1): run_command',
        '20261214-120002.500 [ClientTools] Sending RobinOpResult with 1 response(s)',
        '20261214-120003.000 [AppFlow] agentModeTask: ended (success=true)',
      ].join('\n') + '\n',
      'utf8'
    );

    let nowMs = 1000;
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => true,
      now: () => nowMs,
    });

    watcher.start();
    assert.equal(events.length, 0, 'start() should seek to EOF and ignore historical lines');
    assert.equal(watcher.getState().offset, fs.statSync(logPath).size);

    watcher.pollOnce();
    assert.equal(events.length, 0);

    nowMs = 2000;
    fs.appendFileSync(logPath, '20261214-120010.000 [Stream] SEND#1: initialRequest\n', 'utf8');
    watcher.pollOnce();
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'turn_start');
    assert.equal(events[0].timestamp, 2000);

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('normal chat lifecycle supports throttled streaming heartbeats and partial trailing lines', () => {
  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-125000-CHAT.log');
    fs.writeFileSync(logPath, '', 'utf8');

    let nowMs = 10_000;
    const events = [];
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => true,
      now: () => nowMs,
    });
    watcher.start();

    // KeystrokePrewarm noise + normal chat start
    fs.appendFileSync(
      logPath,
      [
        '20261214-125001.000 [KeystrokePrewarm] Compose draft cleared; cancelling warm stream',
        '20261214-125001.100 [Stream] SEND#1: initialRequest',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.deepEqual(events.map((e) => e.event), ['turn_start']);

    // Streaming chunks within 5000ms are throttled
    nowMs = 12_000;
    fs.appendFileSync(
      logPath,
      '20261214-125003.000 [Stream] [2.000s] RECV#7: ClientGenerateResponseStream.data (treeComplete=false) [raw=120B]\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.length, 1);

    // At +5000ms heartbeat emits turn_start
    nowMs = 15_000;
    fs.appendFileSync(
      logPath,
      '20261214-125006.000 [Stream] [5.000s] RECV#8: ClientGenerateResponseStream.data (treeComplete=false) [raw=240B]\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.length, 2);
    assert.equal(events[1].event, 'turn_start');
    assert.equal(events[1].timestamp, 15_000);

    // Next chunk 2000ms later is throttled again
    nowMs = 17_000;
    fs.appendFileSync(
      logPath,
      '20261214-125008.000 [Stream] [7.000s] RECV#9: ClientGenerateResponseStream.data (treeComplete=false) [raw=300B]\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.length, 2);

    // Partial trailing line should not emit until newline arrives
    nowMs = 18_000;
    fs.appendFileSync(logPath, '20261214-125009.000 [Stream] ProcessQuery ', 'utf8');
    watcher.pollOnce();
    assert.equal(events.length, 2);

    nowMs = 18_200;
    fs.appendFileSync(logPath, 'complete, keeping ExecuteRemoteTools session alive\n', 'utf8');
    watcher.pollOnce();
    assert.equal(events.length, 3);
    assert.equal(events[2].event, 'turn_done');
    assert.equal(events[2].timestamp, 18_200);

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Agent Mode multi-tool execution emits maybe_approval hints, tool_end, deduplicates start/done, and updates StateEngine', () => {
  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-130000-AGENT.log');
    fs.writeFileSync(logPath, '', 'utf8');

    let nowMs = 50_000;
    const events = [];
    const engine = new StateEngine({ persist: false });
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => {
        events.push(ev);
        engine.ingestEvent(ev, { skipPersist: true });
      },
      checkProcessAlive: () => true,
      now: () => nowMs,
    });
    watcher.start();

    // Both agentModeTask: started and SEND#1: initialRequest fire back-to-back -> deduplicated to 1 turn_start
    fs.appendFileSync(
      logPath,
      [
        '20261214-130001.000 [AppFlow] agentModeTask: started',
        '20261214-130001.002 [Stream] SEND#1: initialRequest',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      agentId: 'gemini-desktop',
      source: 'gemini',
      kind: 'main',
      role: 'Gemini',
      displayName: 'Gemini',
      appName: 'Gemini',
      event: 'turn_start',
      toolName: '',
      approvalHint: 'none',
      reason: '',
      timestamp: 50_000,
    });

    // Tool 1: view_file -> approvalHint: none
    nowMs = 51_000;
    fs.appendFileSync(
      logPath,
      '20261214-130002.000 [ClientTools] Executing function call (1/1): view_file\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'tool_start');
    assert.equal(events.at(-1).toolName, 'view_file');
    assert.equal(events.at(-1).approvalHint, 'none');
    assert.equal(engine.getAgent('gemini-desktop').toolBadge, 'READ');

    nowMs = 51_200;
    fs.appendFileSync(
      logPath,
      '20261214-130002.200 [ClientTools] Sending RobinOpResult with 1 response(s)\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'tool_end');
    assert.equal(engine.getAgent('gemini-desktop').status, 'working');
    assert.equal(engine.getAgent('gemini-desktop').toolName, '');

    // Tool 2: run_command -> maybe_approval; streaming heartbeat while tool is running must NOT clear tool
    nowMs = 52_000;
    fs.appendFileSync(
      logPath,
      '20261214-130003.000 [ClientTools] Executing function call (1/1): run_command\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'tool_start');
    assert.equal(events.at(-1).toolName, 'run_command');
    assert.equal(events.at(-1).approvalHint, 'maybe_approval');
    assert.equal(engine.getAgent('gemini-desktop').pendingTool?.name, 'run_command');

    nowMs = 58_000;
    fs.appendFileSync(
      logPath,
      '20261214-130009.000 [Stream] RECV#12: ClientGenerateResponseStream.data (treeComplete=false) [raw=200B]\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'tool_start', 'heartbeat should not clobber active tool_start');
    assert.equal(engine.getAgent('gemini-desktop').pendingTool?.name, 'run_command');

    nowMs = 58_500;
    fs.appendFileSync(
      logPath,
      '20261214-130009.500 [ClientTools] Sending RobinOpResult with 1 response(s)\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'tool_end');

    // Tool 3: write_to_file -> maybe_approval
    nowMs = 59_000;
    fs.appendFileSync(
      logPath,
      [
        '20261214-130010.000 [ClientTools] Executing function call (1/1): write_to_file',
        '20261214-130010.050 [ClientTools] Sending RobinOpResult with 1 response(s)',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-2).event, 'tool_start');
    assert.equal(events.at(-2).toolName, 'write_to_file');
    assert.equal(events.at(-2).approvalHint, 'maybe_approval');
    assert.equal(events.at(-1).event, 'tool_end');

    // Triple completion signature back-to-back -> deduplicated to 1 turn_done
    nowMs = 60_000;
    fs.appendFileSync(
      logPath,
      [
        '20261214-130011.000 [Stream] ProcessQuery complete, keeping ExecuteRemoteTools session alive',
        '20261214-130011.001 [AppFlow] agentModeTask: succeeded',
        '20261214-130011.001 [AppFlow] agentModeTask: ended (success=true)',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.equal(events.at(-1).event, 'turn_done');
    assert.equal(events.filter((e) => e.event === 'turn_done').length, 1);
    assert.equal(engine.getAgent('gemini-desktop').status, 'done');

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Agent Mode error (success=false) emits turn_error and deduplicates trailing ProcessQuery complete', () => {
  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-131000-ERR.log');
    fs.writeFileSync(logPath, '', 'utf8');

    let nowMs = 10_000;
    const events = [];
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => true,
      now: () => nowMs,
    });
    watcher.start();

    fs.appendFileSync(
      logPath,
      [
        '20261214-131001.000 [AppFlow] agentModeTask: started',
        '20261214-131005.000 [AppFlow] agentModeTask: ended (success=false)',
        '20261214-131005.001 [Stream] ProcessQuery complete',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.deepEqual(events.map((e) => e.event), ['turn_start', 'turn_error']);
    assert.equal(events[1].reason, 'agentModeTask failed');

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('watcher switches cleanly to rotated newer diagnostic log from byte 0 and handles truncation', () => {
  const dir = makeTempDir();
  try {
    const oldLog = path.join(dir, 'diagnostic20261214-120000-OLD1.log');
    fs.writeFileSync(oldLog, '20261214-120000.000 [Stream] SEND#1: initialRequest\n', 'utf8');

    let nowMs = 1000;
    const events = [];
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => true,
      now: () => nowMs,
    });
    watcher.start();
    assert.equal(events.length, 0);

    // Rotation: new diagnostic log created
    nowMs = 2000;
    const newLog = path.join(dir, 'diagnostic20261214-120500-NEW2.log');
    fs.writeFileSync(
      newLog,
      [
        '20261214-120501.000 [Stream] SEND#1: initialRequest',
        '20261214-120502.000 [Stream] ProcessQuery complete',
      ].join('\n') + '\n',
      'utf8'
    );
    // Ensure strictly newer mtime on filesystems with coarse timestamps
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(newLog, future, future);

    watcher.pollOnce();
    assert.equal(watcher.getState().currentFile, newLog);
    assert.deepEqual(events.map((e) => e.event), ['turn_start', 'turn_done']);

    // Truncation on current active log resets offset to 0 and reads new lines
    nowMs = 5000;
    fs.truncateSync(newLog, 0);
    fs.writeFileSync(newLog, '20261214-120600.000 [AppFlow] agentModeTask: started\n', 'utf8');
    fs.utimesSync(newLog, new Date(Date.now() + 4000), new Date(Date.now() + 4000));
    watcher.pollOnce();
    assert.deepEqual(events.map((e) => e.event), ['turn_start', 'turn_done', 'turn_start']);

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('watcher emits session_end when Gemini exits after previous activity and throttles process checks', async () => {
  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-140000-EXIT.log');
    fs.writeFileSync(logPath, '', 'utf8');

    let nowMs = 1000;
    let alive = false;
    let checkCalls = 0;
    const events = [];

    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => {
        checkCalls += 1;
        return alive;
      },
      now: () => nowMs,
    });
    watcher.start();

    // No prior activity -> should not emit session_end even if Gemini isn't running
    nowMs = 10_000;
    watcher.pollOnce();
    assert.equal(events.length, 0);
    assert.equal(checkCalls, 0);

    // Activity occurs while Gemini is alive
    alive = true;
    nowMs = 12_000;
    fs.appendFileSync(
      logPath,
      [
        '20261214-140001.000 [Stream] SEND#1: initialRequest',
        '20261214-140002.000 [Stream] ProcessQuery complete',
      ].join('\n') + '\n',
      'utf8'
    );
    watcher.pollOnce();
    assert.deepEqual(events.map((e) => e.event), ['turn_start', 'turn_done']);

    // Within 5000ms cooldown -> no process check yet
    alive = false;
    nowMs = 16_000;
    watcher.pollOnce();
    assert.equal(checkCalls, 0);
    assert.equal(events.length, 2);

    // At +5000ms -> process check detects exit and emits session_end once
    nowMs = 17_000;
    watcher.pollOnce();
    assert.equal(checkCalls, 1);
    assert.deepEqual(events.map((e) => e.event), ['turn_start', 'turn_done', 'session_end']);

    // Further polls do not emit duplicate session_end
    nowMs = 25_000;
    watcher.pollOnce();
    assert.equal(checkCalls, 1);
    assert.equal(events.length, 3);

    // Also verify async checkProcessAlive works cleanly
    alive = true;
    nowMs = 30_000;
    fs.appendFileSync(logPath, '20261214-140010.000 [Stream] SEND#1: initialRequest\n', 'utf8');
    watcher.pollOnce();

    let asyncAlive = false;
    const asyncWatcher = createGeminiDesktopWatcher({
      logDir: dir,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: async () => asyncAlive,
      now: () => nowMs,
    });
    asyncWatcher.start();
    asyncAlive = true;
    nowMs = 31_000;
    fs.appendFileSync(logPath, '20261214-140011.000 [Stream] SEND#1: initialRequest\n', 'utf8');
    await asyncWatcher.pollOnce();
    asyncAlive = false;
    nowMs = 36_500;
    await asyncWatcher.pollOnce();
    assert.equal(events.at(-1).event, 'session_end');

    watcher.stop();
    asyncWatcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dynamic enabled callback pauses polling and seeks to EOF upon re-enabling', () => {
  const dir = makeTempDir();
  try {
    const logPath = path.join(dir, 'diagnostic20261214-150000-TOGGLE.log');
    fs.writeFileSync(logPath, '20261214-150000.000 [Stream] SEND#1: initialRequest\n', 'utf8');

    let enabled = false;
    const events = [];
    const watcher = createGeminiDesktopWatcher({
      logDir: dir,
      enabled: () => enabled,
      onEvent: (ev) => events.push(ev),
      checkProcessAlive: () => true,
    });

    watcher.start();
    watcher.pollOnce();
    assert.equal(events.length, 0);

    // Re-enable -> first poll seeks to EOF without replaying stale lines
    enabled = true;
    watcher.pollOnce();
    assert.equal(events.length, 0);

    // New line after re-enabling is emitted
    fs.appendFileSync(logPath, '20261214-150005.000 [Stream] SEND#1: initialRequest\n', 'utf8');
    watcher.pollOnce();
    assert.equal(events.length, 1);
    assert.equal(events[0].event, 'turn_start');

    watcher.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
