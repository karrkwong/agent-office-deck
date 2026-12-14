#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverAgentEvents } from '../antigravity/hook.mjs';

const MAYBE_APPROVAL_TOOLS = new Set([
  // Gemini CLI v0.70.0 built-in shell / write / edit tools
  'run_shell_command',
  'ShellTool',
  'write_file',
  'replace',
  // Common / cross-agent aliases
  'run_command',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'delete_file',
  'Bash',
  'Write',
  'Edit',
  'MultiEdit',
]);

const IMMEDIATE_APPROVAL_TOOLS = new Set([
  'ask_user',
  'ask_question',
  'AskUserQuestion',
  'request_user_input',
]);

const FATAL_TOOL_ERROR_TYPES = new Set([
  'stop_execution',
  'no_space_left',
]);

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

function resolveTimestamp(rawTimestamp, overrideNow) {
  if (overrideNow !== undefined) return overrideNow;
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp) && rawTimestamp > 0) {
    return rawTimestamp;
  }
  if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return Date.now();
}

function formatGeminiDisplayName(sessionId, explicitName = '') {
  if (explicitName) return explicitName;
  if (!sessionId || sessionId === 'gemini-default' || sessionId === 'default') {
    return 'Gemini';
  }
  const clean = sessionId.replace(/[^a-zA-Z0-9_-]/g, '');
  const shortId = (clean || sessionId).slice(0, 4);
  return `GEM-${shortId}`;
}

function extractNotificationToolName(input, details) {
  const explicit = String(input.tool_name || input.toolName || details.toolName || '').trim();
  if (explicit) return explicit;
  if (details.type === 'exec') return 'run_shell_command';
  if (details.type === 'edit') return 'replace';
  if (details.type === 'info') return 'web_fetch';
  return '';
}

function extractToolErrorInfo(input) {
  const rawErr = input.tool_response?.error ?? input.error;
  if (!rawErr) return { message: '', fatal: Boolean(input.is_interrupt) };
  if (typeof rawErr === 'string') {
    return { message: rawErr, fatal: Boolean(input.is_interrupt) };
  }
  if (typeof rawErr === 'object') {
    const errType = String(rawErr.type || '').trim();
    const message = String(rawErr.message || errType || 'tool_error').trim();
    const fatal = Boolean(input.is_interrupt || FATAL_TOOL_ERROR_TYPES.has(errType));
    return { message, fatal };
  }
  return { message: String(rawErr), fatal: Boolean(input.is_interrupt) };
}

/**
 * Map a Gemini CLI v0.70.0 hook stdin payload to canonical AgentEvents.
 * @param {object} payload
 * @param {object} [options]
 * @returns {Array<object>}
 */
export function buildGeminiCliEvents(payload, options = {}) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const hookEventName = String(input.hook_event_name || input.hookEventName || '').trim();
  if (!hookEventName) return [];

  const sessionId = String(input.session_id || input.sessionId || 'gemini-default').trim() || 'gemini-default';
  const role = String(input.role || '').trim();
  const explicitDisplay = String(input.displayName || '').trim();
  const displayName = formatGeminiDisplayName(sessionId, explicitDisplay || role);
  const timestamp = resolveTimestamp(input.timestamp, options.now);

  const base = {
    agentId: sessionId,
    source: 'gemini',
    kind: 'main',
    parentId: null,
    role,
    displayName,
    appName: 'Terminal',
    timestamp,
  };

  switch (hookEventName) {
    case 'SessionStart':
      return [{
        ...base,
        event: 'session_start',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.source || '').trim(),
      }];

    case 'SessionEnd':
      return [{
        ...base,
        event: 'session_end',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.reason || 'session_end').trim(),
      }];

    case 'BeforeAgent':
      return [{
        ...base,
        event: 'turn_start',
        toolName: '',
        approvalHint: 'none',
        reason: '',
      }];

    case 'AfterAgent': {
      if (input.error) {
        return [{
          ...base,
          event: 'turn_error',
          toolName: '',
          approvalHint: 'none',
          reason: String(input.error),
        }];
      }
      return [{
        ...base,
        event: 'turn_done',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.reason || 'after_agent').trim(),
      }];
    }

    case 'BeforeTool': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      if (IMMEDIATE_APPROVAL_TOOLS.has(toolName)) {
        return [{
          ...base,
          event: 'approval_required',
          toolName,
          approvalHint: 'immediate',
          reason: toolName,
        }];
      }
      return [{
        ...base,
        event: 'tool_start',
        toolName,
        approvalHint: MAYBE_APPROVAL_TOOLS.has(toolName) ? 'maybe_approval' : 'none',
        reason: '',
      }];
    }

    case 'AfterTool': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      const errInfo = extractToolErrorInfo(input);
      return [{
        ...base,
        event: errInfo.fatal ? 'turn_error' : 'tool_end',
        toolName,
        approvalHint: 'none',
        reason: errInfo.message,
      }];
    }

    case 'Notification': {
      const nType = String(input.notification_type || input.type || '').trim();
      const details = input.details && typeof input.details === 'object' ? input.details : {};
      if (
        nType === 'ToolPermission'
        || nType === 'permission_prompt'
        || nType === 'elicitation_dialog'
      ) {
        return [{
          ...base,
          event: 'approval_required',
          toolName: extractNotificationToolName(input, details),
          approvalHint: 'immediate',
          reason: String(input.message || details.title || nType).trim(),
        }];
      }
      if (nType === 'idle_prompt') {
        return [{
          ...base,
          event: 'turn_done',
          toolName: '',
          approvalHint: 'none',
          reason: String(input.message || 'idle_prompt').trim(),
        }];
      }
      if (nType === 'error' || details.type === 'error') {
        return [{
          ...base,
          event: 'turn_error',
          toolName: '',
          approvalHint: 'none',
          reason: String(input.message || details.title || 'notification_error').trim(),
        }];
      }
      return [{
        ...base,
        event: 'turn_start',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.message || nType || 'notification').trim(),
      }];
    }

    case 'PreCompress':
      return [{
        ...base,
        event: 'turn_start',
        toolName: '',
        approvalHint: 'none',
        reason: input.trigger ? `pre_compress:${input.trigger}` : 'pre_compress',
      }];

    case 'BeforeModel':
    case 'BeforeToolSelection':
      return [{
        ...base,
        event: 'turn_start',
        toolName: '',
        approvalHint: 'none',
        reason: hookEventName,
      }];

    case 'StopFailure':
    case 'Error':
      return [{
        ...base,
        event: 'turn_error',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.error || input.reason || 'error').trim(),
      }];

    default:
      return [];
  }
}

export async function processGeminiHookPayload(payload, options = {}) {
  const events = buildGeminiCliEvents(payload, options);
  const delivery = await deliverAgentEvents(events, options);
  return {
    stdout: '{}\n',
    events,
    delivery,
  };
}

async function main() {
  let rawInput = '';
  try {
    rawInput = fs.readFileSync(0, 'utf8');
  } catch {
    rawInput = '';
  }

  let payload = {};
  try {
    payload = rawInput ? JSON.parse(rawInput) : {};
  } catch {
    payload = {};
  }

  try {
    await processGeminiHookPayload(payload);
  } catch {
    // fail-open: never block Gemini CLI on hook errors
  }

  process.stdout.write('{}\n');
  process.exit(0);
}

if (isMainModule(import.meta.url)) {
  main();
}
