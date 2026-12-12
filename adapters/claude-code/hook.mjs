#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverAgentEvents } from '../antigravity/hook.mjs';

const MAYBE_APPROVAL_TOOLS = new Set(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const IMMEDIATE_APPROVAL_TOOLS = new Set(['AskUserQuestion', 'ask_question']);
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

export function buildClaudeCodeEvents(payload, options = {}) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const hookEventName = String(input.hook_event_name || input.hookEventName || '');
  if (!hookEventName) return [];

  const sessionId = String(input.session_id || input.sessionId || 'claude-default').trim() || 'claude-default';
  const subagentId = String(input.agent_id || input.subagent_id || '').trim();
  const isSubagentEvent = Boolean(subagentId && subagentId !== sessionId)
    || hookEventName === 'SubagentStart'
    || hookEventName === 'SubagentStop';

  const agentId = isSubagentEvent && subagentId ? subagentId : sessionId;
  const parentId = isSubagentEvent ? sessionId : null;
  const kind = isSubagentEvent ? 'subagent' : 'main';
  const role = String(input.agent_type || input.subagent_type || input.role || '').trim();
  const cwdName = input.cwd ? path.basename(String(input.cwd)) : '';
  const displayName = role || (kind === 'main' && cwdName ? cwdName : '');
  const now = options.now ?? Date.now();

  const base = {
    agentId,
    source: 'claude-code',
    kind,
    parentId,
    role,
    displayName,
    appName: 'Terminal',
    timestamp: now,
  };

  switch (hookEventName) {
    case 'SessionStart':
      return [{ ...base, event: 'session_start', toolName: '', approvalHint: 'none', reason: '' }];

    case 'UserPromptSubmit':
      return [{ ...base, event: 'turn_start', toolName: '', approvalHint: 'none', reason: '' }];

    case 'PreToolUse': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      const toolInput = input.tool_input || input.toolInput || {};
      if (IMMEDIATE_APPROVAL_TOOLS.has(toolName)) {
        return [{
          ...base,
          event: 'approval_required',
          toolName,
          approvalHint: 'immediate',
          reason: toolName,
        }];
      }
      if (SUBAGENT_TOOLS.has(toolName)) {
        const subRole = String(toolInput.subagent_type || toolInput.name || toolInput.description || 'subagent').trim();
        return [
          {
            agentId,
            source: 'claude-code',
            kind: 'subagent',
            parentId: sessionId,
            role: subRole,
            displayName: subRole,
            event: 'subagent_pending',
            toolName,
            approvalHint: 'none',
            appName: 'Terminal',
            reason: '',
            timestamp: now,
          },
          {
            ...base,
            event: 'tool_start',
            toolName,
            approvalHint: 'none',
            reason: '',
          },
        ];
      }
      return [{
        ...base,
        event: 'tool_start',
        toolName,
        approvalHint: MAYBE_APPROVAL_TOOLS.has(toolName) ? 'maybe_approval' : 'none',
        reason: '',
      }];
    }

    case 'PostToolUse': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      return [{
        ...base,
        event: 'tool_end',
        toolName,
        approvalHint: 'none',
        reason: '',
      }];
    }

    case 'PostToolUseFailure': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      const isInterrupt = Boolean(input.is_interrupt);
      return [{
        ...base,
        event: isInterrupt ? 'turn_error' : 'tool_end',
        toolName,
        approvalHint: 'none',
        reason: String(input.error || 'tool_failure'),
      }];
    }

    case 'SubagentStart':
      return [{
        ...base,
        kind: 'subagent',
        parentId: sessionId,
        role: role || 'subagent',
        displayName: role || 'Subagent',
        event: 'session_start',
        toolName: '',
        approvalHint: 'none',
        reason: '',
      }];

    case 'SubagentStop':
      return [{
        ...base,
        kind: 'subagent',
        parentId: sessionId,
        role: role || 'subagent',
        displayName: role || 'Subagent',
        event: 'session_end',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.reason || 'subagent_stop'),
      }];

    case 'PermissionRequest': {
      const toolName = String(input.tool_name || input.toolName || '').trim();
      return [{
        ...base,
        event: 'approval_required',
        toolName,
        approvalHint: 'immediate',
        reason: String(input.message || 'permission_request'),
      }];
    }

    case 'Notification': {
      const nType = String(input.notification_type || input.type || '').trim();
      if (nType === 'permission_prompt' || nType === 'elicitation_dialog') {
        return [{
          ...base,
          event: 'approval_required',
          toolName: '',
          approvalHint: 'immediate',
          reason: String(input.message || nType),
        }];
      }
      if (nType === 'idle_prompt') {
        return [{
          ...base,
          event: 'turn_done',
          toolName: '',
          approvalHint: 'none',
          reason: String(input.message || 'idle_prompt'),
        }];
      }
      return [{
        ...base,
        event: 'turn_start',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.message || nType || 'notification'),
      }];
    }

    case 'Stop':
      return [{
        ...base,
        event: 'turn_done',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.reason || 'stop'),
      }];

    case 'StopFailure':
      return [{
        ...base,
        event: 'turn_error',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.error || input.reason || 'stop_failure'),
      }];

    default:
      return [];
  }
}

export async function processClaudeHookPayload(payload, options = {}) {
  const events = buildClaudeCodeEvents(payload, options);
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
    await processClaudeHookPayload(payload);
  } catch {
    // fail-open
  }

  process.stdout.write('{}\n');
  process.exit(0);
}

if (isMainModule(import.meta.url)) {
  main();
}
