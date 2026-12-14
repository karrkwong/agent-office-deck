import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_GEMINI_LOG_DIR = path.join(
  os.homedir(),
  'Library',
  'Caches',
  'com.google.GeminiMacOS',
  'Logs'
);

export const MAYBE_APPROVAL_TOOLS = new Set([
  'run_command',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'delete_file',
]);

const GEMINI_AGENT_META = Object.freeze({
  agentId: 'gemini-desktop',
  source: 'gemini',
  kind: 'main',
  role: 'Gemini',
  displayName: 'Gemini',
  appName: 'Gemini',
});

const TURN_START_DEDUP_MS = 1000;
const TURN_END_DEDUP_MS = 1500;
const STREAM_HEARTBEAT_MS = 5000;
const PROCESS_CHECK_INTERVAL_MS = 5000;
const DIAGNOSTIC_FILE_RE = /^diagnostic.*\.log$/;
const TOOL_CALL_RE = /\[ClientTools\]\s+Executing function call[^:]*:\s*([A-Za-z0-9_.-]+)/;
const STREAM_RECV_DATA_RE = /\[Stream\].*RECV#\d+.*ClientGenerateResponseStream\.data/;

/**
 * Parse a single macOS Gemini.app diagnostic log line into a raw watcher action.
 * Returns null for unrecognized or noisy lines such as [KeystrokePrewarm].
 * @param {string} line
 * @returns {object|null}
 */
export function parseGeminiLogLine(line) {
  if (typeof line !== 'string' || !line) return null;
  if (line.includes('[KeystrokePrewarm]')) return null;

  if (
    line.includes('[AppFlow] agentModeTask: started')
    || line.includes('[Stream] SEND#1: initialRequest')
  ) {
    return { event: 'turn_start', heartbeat: false };
  }

  if (STREAM_RECV_DATA_RE.test(line)) {
    return { event: 'turn_start', heartbeat: true };
  }

  const toolMatch = TOOL_CALL_RE.exec(line);
  if (toolMatch) {
    const toolName = toolMatch[1].trim();
    return {
      event: 'tool_start',
      toolName,
      approvalHint: MAYBE_APPROVAL_TOOLS.has(toolName) ? 'maybe_approval' : 'none',
    };
  }

  if (line.includes('[ClientTools] Sending RobinOpResult')) {
    return { event: 'tool_end' };
  }

  if (line.includes('[AppFlow] agentModeTask: ended (success=false)')) {
    return { event: 'turn_error', reason: 'agentModeTask failed' };
  }

  if (
    line.includes('[AppFlow] agentModeTask: ended (success=true)')
    || line.includes('[AppFlow] agentModeTask: succeeded')
    || line.includes('[Stream] ProcessQuery complete')
  ) {
    return { event: 'turn_done' };
  }

  return null;
}

function defaultCheckProcessAlive() {
  if (process.platform !== 'darwin') return true;
  try {
    execFileSync('pgrep', ['-x', 'Gemini'], { stdio: 'ignore', timeout: 1000 });
    return true;
  } catch (err) {
    if (err && typeof err.status === 'number' && err.status !== 0) {
      return false;
    }
    return true;
  }
}

function findNewestDiagnosticLog(logDir) {
  let entries;
  try {
    entries = fs.readdirSync(logDir, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (!DIAGNOSTIC_FILE_RE.test(entry.name)) continue;
    const fullPath = path.join(logDir, entry.name);
    try {
      const stat = fs.statSync(fullPath, { bigint: true });
      if (!stat.isFile()) continue;
      candidates.push({
        name: entry.name,
        path: fullPath,
        size: Number(stat.size),
        mtimeNs: stat.mtimeNs,
      });
    } catch {
      // ignore files that vanish during scan
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (b.mtimeNs !== a.mtimeNs) return b.mtimeNs > a.mtimeNs ? 1 : -1;
    return b.name.localeCompare(a.name);
  });
  return candidates[0];
}

function readRangeSync(filePath, startOffset, endOffset) {
  const length = endOffset - startOffset;
  if (length <= 0) return Buffer.alloc(0);

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const n = fs.readSync(fd, buf, totalRead, length - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return totalRead === length ? buf : buf.subarray(0, totalRead);
  } catch {
    return Buffer.alloc(0);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Create an incremental log watcher for macOS Gemini.app diagnostic logs.
 * @param {object} [options]
 * @returns {{ start: () => void, stop: () => void, pollOnce: () => (Promise<void>|void), getState: () => object }}
 */
export function createGeminiDesktopWatcher(options = {}) {
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
  const hasExplicitLogDir = typeof options.logDir === 'string' && options.logDir.trim().length > 0;
  const logDir = hasExplicitLogDir ? options.logDir : DEFAULT_GEMINI_LOG_DIR;
  const pollIntervalMs = Number.isFinite(Number(options.pollIntervalMs)) && Number(options.pollIntervalMs) > 0
    ? Math.floor(Number(options.pollIntervalMs))
    : 500;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const checkProcessAlive = typeof options.checkProcessAlive === 'function'
    ? options.checkProcessAlive
    : defaultCheckProcessAlive;
  const platformSupported = process.platform === 'darwin' || hasExplicitLogDir;

  let timer = null;
  let initialScanDone = false;
  let currentFile = null;
  let offset = 0;
  let partialBuffer = Buffer.alloc(0);

  let active = false;
  let seated = false;
  let inTool = false;
  let currentToolName = '';
  let lastTurnStartAt = -Infinity;
  let lastTurnEndAt = -Infinity;
  let lastHeartbeatAt = -Infinity;
  let lastProcessCheckAt = -Infinity;
  let checkingProcess = false;

  function isEnabled() {
    if (!platformSupported) return false;
    if (typeof options.enabled === 'function') return Boolean(options.enabled());
    if (options.enabled === undefined) return true;
    return Boolean(options.enabled);
  }

  function emit(eventName, extras = {}) {
    if (!onEvent) return;
    onEvent({
      ...GEMINI_AGENT_META,
      event: eventName,
      toolName: extras.toolName ?? '',
      approvalHint: extras.approvalHint ?? 'none',
      reason: extras.reason ?? '',
      timestamp: extras.timestamp ?? now(),
    });
  }

  function markSeated(ts) {
    if (!seated) {
      seated = true;
      lastProcessCheckAt = ts;
    }
  }

  function handleParsedLine(parsed, ts) {
    if (!parsed) return;

    switch (parsed.event) {
      case 'turn_start': {
        if (parsed.heartbeat) {
          if (inTool) return;
          if (ts - lastHeartbeatAt < STREAM_HEARTBEAT_MS) return;
          active = true;
          markSeated(ts);
          lastHeartbeatAt = ts;
          emit('turn_start', { timestamp: ts });
          return;
        }

        if (active && ts - lastTurnStartAt <= TURN_START_DEDUP_MS) {
          return;
        }

        active = true;
        inTool = false;
        currentToolName = '';
        markSeated(ts);
        lastTurnStartAt = ts;
        lastHeartbeatAt = ts;
        emit('turn_start', { timestamp: ts });
        return;
      }

      case 'tool_start': {
        active = true;
        inTool = true;
        currentToolName = parsed.toolName;
        markSeated(ts);
        emit('tool_start', {
          toolName: parsed.toolName,
          approvalHint: parsed.approvalHint,
          timestamp: ts,
        });
        return;
      }

      case 'tool_end': {
        inTool = false;
        currentToolName = '';
        markSeated(ts);
        emit('tool_end', { timestamp: ts });
        return;
      }

      case 'turn_error': {
        active = false;
        inTool = false;
        currentToolName = '';
        markSeated(ts);
        lastTurnEndAt = ts;
        emit('turn_error', { reason: parsed.reason || 'error', timestamp: ts });
        return;
      }

      case 'turn_done': {
        if (!active && ts - lastTurnEndAt <= TURN_END_DEDUP_MS) {
          return;
        }
        active = false;
        inTool = false;
        currentToolName = '';
        markSeated(ts);
        lastTurnEndAt = ts;
        emit('turn_done', { timestamp: ts });
        return;
      }

      default:
        break;
    }
  }

  function processChunk(chunk, ts) {
    if (!chunk || chunk.length === 0) return;
    const combined = partialBuffer.length > 0 ? Buffer.concat([partialBuffer, chunk]) : chunk;
    let start = 0;
    while (start < combined.length) {
      const nlIndex = combined.indexOf(0x0a, start);
      if (nlIndex === -1) break;
      let lineBuf = combined.subarray(start, nlIndex);
      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      if (lineBuf.length > 0) {
        const line = lineBuf.toString('utf8');
        handleParsedLine(parseGeminiLogLine(line), ts);
      }
      start = nlIndex + 1;
    }
    partialBuffer = start < combined.length ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
  }

  function performInitialSeek() {
    initialScanDone = true;
    const newest = findNewestDiagnosticLog(logDir);
    if (newest) {
      currentFile = newest.path;
      offset = newest.size;
      partialBuffer = Buffer.alloc(0);
    } else {
      currentFile = null;
      offset = 0;
      partialBuffer = Buffer.alloc(0);
    }
  }

  function applyProcessAliveResult(alive, ts) {
    if (alive) return;
    if (!seated && !active) return;
    active = false;
    seated = false;
    inTool = false;
    currentToolName = '';
    emit('session_end', { reason: 'app_exit', timestamp: ts });
  }

  function pollOnce() {
    if (!isEnabled()) return undefined;

    if (!initialScanDone) {
      performInitialSeek();
      return undefined;
    }

    const ts = now();
    const newest = findNewestDiagnosticLog(logDir);

    if (newest) {
      if (currentFile !== newest.path) {
        currentFile = newest.path;
        offset = 0;
        partialBuffer = Buffer.alloc(0);
      }

      let size = newest.size;
      try {
        size = fs.statSync(currentFile).size;
      } catch {
        size = newest.size;
      }

      if (size < offset) {
        offset = 0;
        partialBuffer = Buffer.alloc(0);
      }

      if (size > offset) {
        const chunk = readRangeSync(currentFile, offset, size);
        offset += chunk.length;
        processChunk(chunk, ts);
      }
    }

    if ((seated || active) && !checkingProcess && ts - lastProcessCheckAt >= PROCESS_CHECK_INTERVAL_MS) {
      lastProcessCheckAt = ts;
      try {
        const aliveOrPromise = checkProcessAlive();
        if (aliveOrPromise && typeof aliveOrPromise.then === 'function') {
          checkingProcess = true;
          return aliveOrPromise
            .then((alive) => {
              applyProcessAliveResult(Boolean(alive), now());
            })
            .catch(() => {
              // fail open on check errors
            })
            .finally(() => {
              checkingProcess = false;
            });
        }
        applyProcessAliveResult(Boolean(aliveOrPromise), ts);
      } catch {
        // fail open on check errors
      }
    }

    return undefined;
  }

  function start() {
    if (!platformSupported) return;
    if (typeof options.enabled !== 'function' && options.enabled === false) return;

    if (!initialScanDone && isEnabled()) {
      performInitialSeek();
    }

    if (timer) return;
    timer = setInterval(() => {
      try {
        pollOnce();
      } catch {
        // keep background watcher alive on transient errors
      }
    }, pollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getState() {
    return {
      enabled: isEnabled(),
      running: timer !== null,
      logDir,
      currentFile,
      offset,
      active,
      seated,
      inTool,
      currentToolName,
      lastTurnStartAt,
      lastTurnEndAt,
      lastHeartbeatAt,
      lastProcessCheckAt,
    };
  }

  return {
    start,
    stop,
    pollOnce,
    getState,
  };
}
