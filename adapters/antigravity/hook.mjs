#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractSubagentSpecsFromArgs,
  extractSwarmAddSpecsFromArgs,
  resolveSubagentByConversationId,
} from './transcript-resolver.mjs';

export const DEFAULT_HUB_URL = 'http://127.0.0.1:3916/api/event';
export const DEFAULT_STATE_FILE = '/tmp/agent-office-state.json';
export const HUB_TIMEOUT_MS = 220;

const MAYBE_APPROVAL_TOOLS = new Set(['run_command', 'write_file', 'edit_file']);

export function extractOtherBrainConvId(args, selfConvId) {
  if (!args) return null;
  let text = '';
  if (typeof args === 'string') {
    text = args;
  } else {
    try {
      text = JSON.stringify(args);
    } catch {
      return null;
    }
  }
  const selfLower = String(selfConvId || '').trim().toLowerCase();
  const patterns = [
    /brain\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
    /conversation:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const candidate = m[1];
      if (candidate && candidate.toLowerCase() !== selfLower) {
        return candidate;
      }
    }
  }
  return null;
}

export function extractMentions(text) {
  if (typeof text !== 'string' || !text) return [];
  const matches = [];
  const seen = new Set();
  const re = /(?:^|[\s([{"'])@([a-z0-9][a-z0-9_-]{0,23})/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1];
    const lower = raw.toLowerCase();
    if (lower === 'all' || seen.has(lower)) continue;
    seen.add(lower);
    matches.push(lower);
  }
  return matches;
}

function parseToolArgs(args) {
  if (!args) return null;
  let obj = args;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  return obj && typeof obj === 'object' ? obj : null;
}

export function extractSendMessageRecipient(args, selfConvId) {
  if (!args) return null;
  let obj = args;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const recipient = String(obj.Recipient ?? obj.recipient ?? '').trim();
  if (!recipient) return null;
  if (recipient.toLowerCase() === String(selfConvId || '').trim().toLowerCase()) return null;
  return recipient;
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

export function formatAntigravityStdout(hookEventName) {
  if (hookEventName === 'PreToolUse' || hookEventName === 'Stop') {
    return '{"decision":"allow"}\n';
  }
  return '{}\n';
}

function deriveFallbackStatus(evt) {
  switch (evt.event) {
    case 'approval_required':
      return 'approval';
    case 'turn_done':
      return 'done';
    case 'turn_error':
      return 'error';
    case 'session_end':
      return 'idle';
    default:
      return 'working';
  }
}

export function writeFallbackState(events, stateFilePath = DEFAULT_STATE_FILE) {
  if (!Array.isArray(events) || events.length === 0) return;
  const now = Date.now();
  let state = { version: 1, updatedAt: now, conversations: {}, pendingEvents: [] };
  try {
    const raw = fs.readFileSync(stateFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      state = {
        ...parsed,
        version: parsed.version || 1,
        conversations: parsed.conversations && typeof parsed.conversations === 'object' ? parsed.conversations : {},
        pendingEvents: Array.isArray(parsed.pendingEvents) ? parsed.pendingEvents : [],
      };
    }
  } catch {
    // missing or malformed state file; start fresh
  }

  for (const evt of events) {
    state.pendingEvents.push(evt);
    if (evt.event === 'swarm_kill' && evt.targetAgentId) {
      delete state.conversations[evt.targetAgentId];
      continue;
    }
    if (
      evt.event !== 'subagent_pending'
      && evt.event !== 'visit_start'
      && evt.event !== 'visit_end'
      && evt.event !== 'board_post'
      && evt.event !== 'board_read'
      && evt.event !== 'swarm_kill'
      && evt.agentId
    ) {
      const nextStatus = evt.event === 'swarm_wait' ? 'done' : deriveFallbackStatus(evt);
      if (nextStatus === 'idle') {
        delete state.conversations[evt.agentId];
      } else {
        const prev = state.conversations[evt.agentId] || {};
        state.conversations[evt.agentId] = {
          ...prev,
          agentId: evt.agentId,
          source: evt.source,
          kind: evt.kind,
          parentId: evt.parentId,
          role: evt.role || prev.role || '',
          displayName: evt.displayName || prev.displayName || '',
          status: nextStatus,
          swarmRole: evt.swarmRole || prev.swarmRole || null,
          swarmWaiting: evt.event === 'swarm_wait',
          toolName: (evt.event === 'tool_end' || evt.event === 'swarm_wait')
            ? ''
            : (evt.toolName || prev.toolName || ''),
          appName: evt.appName || prev.appName || '',
          reason: evt.reason || '',
          updatedAt: evt.timestamp || now,
        };
      }
    }
  }

  if (state.pendingEvents.length > 200) {
    state.pendingEvents = state.pendingEvents.slice(-200);
  }
  state.updatedAt = now;

  const dir = path.dirname(stateFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${stateFilePath}.tmp.${process.pid}.${now}`;
  fs.writeFileSync(tmpPath, JSON.stringify(state), 'utf8');
  fs.renameSync(tmpPath, stateFilePath);
}

/**
 * Deliver AgentEvents to the Hub via HTTP POST (<= 250ms fail-open).
 * Falls back to atomic write in /tmp/agent-office-state.json when Hub is unreachable.
 */
export async function deliverAgentEvents(events, options = {}) {
  if (!Array.isArray(events) || events.length === 0) {
    return { deliveredToHub: true, fellBackToFile: false };
  }
  const hubUrl = options.hubUrl || process.env.AGENT_OFFICE_HUB_URL || DEFAULT_HUB_URL;
  const stateFilePath = options.stateFilePath || process.env.AGENT_OFFICE_STATE_FILE || DEFAULT_STATE_FILE;
  const timeoutMs = Math.min(Number(options.timeoutMs || HUB_TIMEOUT_MS), 250);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const failedEvents = [];
  if (typeof fetchImpl === 'function') {
    const results = await Promise.all(
      events.map(async (evt) => {
        try {
          const res = await fetchImpl(hubUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(evt),
            signal: AbortSignal.timeout(timeoutMs),
          });
          return res && res.ok ? null : evt;
        } catch {
          return evt;
        }
      })
    );
    for (const item of results) {
      if (item) failedEvents.push(item);
    }
  } else {
    failedEvents.push(...events);
  }

  if (failedEvents.length > 0) {
    try {
      writeFallbackState(failedEvents, stateFilePath);
      return { deliveredToHub: false, fellBackToFile: true };
    } catch {
      return { deliveredToHub: false, fellBackToFile: false };
    }
  }

  return { deliveredToHub: true, fellBackToFile: false };
}

/**
 * Map an Antigravity hook stdin payload to one or more canonical AgentEvents.
 */
export function buildAntigravityEvents(payload, options = {}) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const hookEventName = String(input.hookEventName || '');
  if (!hookEventName) return [];

  const convId = String(input.conversationId || 'default').trim() || 'default';
  const now = options.now ?? Date.now();
  const resolverOptions = {
    ...(options.resolverOptions || {}),
    extraTranscriptPaths: input.transcriptPath ? [String(input.transcriptPath)] : [],
  };

  let subagentMeta = null;
  if (options.resolveSubagent !== false) {
    try {
      subagentMeta = resolveSubagentByConversationId(convId, resolverOptions);
    } catch {
      subagentMeta = null;
    }
  }

  const kind = subagentMeta ? 'subagent' : 'main';
  const parentId = subagentMeta?.parentConversationId || null;
  const role = subagentMeta?.role || subagentMeta?.typeName || '';
  const displayName = role || '';
  const swarmRole = subagentMeta?.swarmRole
    || (subagentMeta?.typeName === 'swarm_worker' ? 'worker' : null);

  const base = {
    agentId: convId,
    source: 'antigravity',
    kind,
    parentId,
    role,
    displayName,
    appName: 'Antigravity',
    ...(swarmRole ? { swarmRole } : {}),
    timestamp: now,
  };

  if (hookEventName === 'SessionStart') {
    return [{ ...base, event: 'session_start', toolName: '', approvalHint: 'none', reason: '' }];
  }

  if (hookEventName === 'PreInvocation') {
    return [{ ...base, event: 'turn_start', toolName: '', approvalHint: 'none', reason: '' }];
  }

  if (hookEventName === 'PostInvocation') {
    return [{ ...base, event: 'turn_start', toolName: '', approvalHint: 'none', reason: 'post_invocation' }];
  }

  if (hookEventName === 'PreToolUse') {
    const toolName = String(input.toolCall?.name || '');
    if (toolName === 'invoke_subagent') {
      const specs = extractSubagentSpecsFromArgs(input.toolCall?.args);
      const pendingSpecs = specs.length > 0 ? specs : [{ role: 'subagent', typeName: '' }];
      const events = pendingSpecs.map((spec) => ({
        agentId: convId,
        source: 'antigravity',
        kind: 'subagent',
        parentId: convId,
        role: spec.role || spec.typeName || 'subagent',
        displayName: spec.role || spec.typeName || 'Subagent',
        event: 'subagent_pending',
        toolName: 'invoke_subagent',
        approvalHint: 'none',
        appName: 'Antigravity',
        reason: spec.typeName || '',
        timestamp: now,
      }));
      const firstSpec = pendingSpecs[0];
      events.push({
        ...base,
        event: 'visit_start',
        toolName: 'invoke_subagent',
        approvalHint: 'none',
        reason: 'invoke_subagent',
        targetAgentId: '__next_subagent__',
        visitType: 'chat',
        targetLabel: firstSpec.role || firstSpec.typeName || 'Subagent',
      });
      events.push({
        ...base,
        event: 'tool_start',
        toolName: 'invoke_subagent',
        approvalHint: 'none',
        reason: '',
      });
      return events;
    }

    if (toolName === 'send_message') {
      const recipient = extractSendMessageRecipient(input.toolCall?.args, convId);
      const events = [];
      if (recipient) {
        events.push({
          ...base,
          event: 'visit_start',
          toolName: 'send_message',
          approvalHint: 'none',
          reason: 'send_message',
          targetAgentId: recipient,
          visitType: 'chat',
          targetLabel: `AGY-${recipient.slice(0, 4)}`,
        });
      }
      events.push({
        ...base,
        event: 'tool_start',
        toolName: 'send_message',
        approvalHint: 'none',
        reason: '',
      });
      return events;
    }

    if (toolName === 'swarm') {
      const args = parseToolArgs(input.toolCall?.args);
      const action = String(args?.action ?? args?.Action ?? '').trim().toLowerCase();
      const baseWithSwarm = {
        ...base,
        ...(kind === 'main' ? { swarmRole: 'coordinator' } : {}),
      };

      if (action === 'add') {
        const specs = extractSwarmAddSpecsFromArgs(args);
        const events = specs.map((spec) => ({
          agentId: convId,
          source: 'antigravity',
          kind: 'subagent',
          parentId: convId,
          role: spec.role,
          displayName: spec.role,
          event: 'subagent_pending',
          toolName: 'swarm',
          approvalHint: 'none',
          appName: 'Antigravity',
          swarmRole: 'worker',
          reason: 'swarm_add',
          timestamp: now,
        }));
        if (specs.length > 0) {
          events.push({
            ...baseWithSwarm,
            event: 'visit_start',
            toolName: 'swarm',
            approvalHint: 'none',
            reason: 'swarm_add',
            targetAgentId: '__next_subagent__',
            visitType: 'chat',
            targetLabel: specs[0].role,
          });
        }
        events.push({
          ...baseWithSwarm,
          event: 'tool_start',
          toolName: 'swarm',
          approvalHint: 'none',
          reason: 'swarm_add',
        });
        return events;
      }

      if (action === 'kill') {
        const targetName = String(args?.name ?? args?.Name ?? '').trim();
        const events = [];
        if (targetName) {
          events.push({
            ...baseWithSwarm,
            event: 'swarm_kill',
            toolName: 'swarm',
            approvalHint: 'none',
            targetRole: targetName,
            reason: 'swarm_kill',
          });
        }
        events.push({
          ...baseWithSwarm,
          event: 'tool_start',
          toolName: 'swarm',
          approvalHint: 'none',
          reason: 'swarm_kill',
        });
        return events;
      }

      return [{
        ...baseWithSwarm,
        event: 'tool_start',
        toolName: 'swarm',
        approvalHint: 'none',
        reason: action ? `swarm_${action}` : '',
      }];
    }

    if (toolName === 'post_message') {
      const args = parseToolArgs(input.toolCall?.args);
      const text = String(args?.text ?? args?.Text ?? '');
      const mentions = extractMentions(text);
      const primaryMention = mentions[0] || '';
      const events = [{
        ...base,
        event: 'board_post',
        toolName: 'post_message',
        approvalHint: 'none',
        reason: 'board_post',
      }];

      if (primaryMention === 'coordinator') {
        events.push({
          ...base,
          event: 'visit_start',
          toolName: 'post_message',
          approvalHint: 'none',
          reason: 'swarm_report',
          targetAgentId: parentId || null,
          targetRole: 'coordinator',
          visitType: 'deliver',
          targetLabel: 'LEAD',
        });
      } else if (primaryMention) {
        events.push({
          ...base,
          event: 'visit_start',
          toolName: 'post_message',
          approvalHint: 'none',
          reason: 'swarm_message',
          targetAgentId: null,
          targetRole: primaryMention,
          visitType: 'deliver',
          targetLabel: primaryMention.slice(0, 8),
        });
      } else if (kind === 'subagent' && parentId) {
        events.push({
          ...base,
          event: 'visit_start',
          toolName: 'post_message',
          approvalHint: 'none',
          reason: 'swarm_post',
          targetAgentId: parentId,
          targetRole: 'coordinator',
          visitType: 'deliver',
          targetLabel: 'LEAD',
        });
      }

      events.push({
        ...base,
        event: 'tool_start',
        toolName: 'post_message',
        approvalHint: 'none',
        reason: '',
      });
      return events;
    }

    if (toolName === 'read_board') {
      return [
        {
          ...base,
          event: 'board_read',
          toolName: 'read_board',
          approvalHint: 'none',
          reason: 'board_read',
        },
        {
          ...base,
          event: 'tool_start',
          toolName: 'read_board',
          approvalHint: 'none',
          reason: '',
        },
      ];
    }

    if (toolName === 'swarm_wait') {
      return [{
        ...base,
        swarmRole: base.swarmRole || 'worker',
        event: 'swarm_wait',
        toolName: 'swarm_wait',
        approvalHint: 'none',
        reason: 'swarm_wait',
      }];
    }

    if (toolName === 'ask_question') {
      return [{
        ...base,
        event: 'approval_required',
        toolName: 'ask_question',
        approvalHint: 'immediate',
        reason: 'ask_question',
      }];
    }

    const otherConvId = extractOtherBrainConvId(input.toolCall?.args, convId);
    const events = [];
    if (otherConvId) {
      events.push({
        ...base,
        event: 'visit_start',
        toolName,
        approvalHint: 'none',
        reason: 'cross_conv_read',
        targetAgentId: otherConvId,
        visitType: 'fetch',
        targetLabel: `AGY-${otherConvId.slice(0, 4)}`,
      });
    }

    if (MAYBE_APPROVAL_TOOLS.has(toolName)) {
      events.push({
        ...base,
        event: 'tool_start',
        toolName,
        approvalHint: 'maybe_approval',
        reason: '',
      });
      return events;
    }

    events.push({
      ...base,
      event: 'tool_start',
      toolName,
      approvalHint: 'none',
      reason: '',
    });
    return events;
  }

  if (hookEventName === 'PostToolUse') {
    const toolName = String(input.toolCall?.name || '');
    return [{
      ...base,
      event: 'tool_end',
      toolName,
      approvalHint: 'none',
      reason: '',
    }];
  }

  if (hookEventName === 'Stop') {
    const term = String(input.terminationReason || '');
    if (term === 'ERROR') {
      return [{
        ...base,
        event: 'turn_error',
        toolName: '',
        approvalHint: 'none',
        reason: String(input.error || 'error'),
      }];
    }
    if (term === 'USER_CANCELED') {
      return [{
        ...base,
        event: 'session_end',
        toolName: '',
        approvalHint: 'none',
        reason: 'canceled',
      }];
    }
    if (input.fullyIdle !== false) {
      const events = [];
      if (kind === 'subagent' && parentId) {
        events.push({
          ...base,
          event: 'visit_start',
          toolName: '',
          approvalHint: 'none',
          reason: 'subagent_deliver',
          targetAgentId: parentId,
          visitType: 'deliver',
          targetLabel: 'DONE',
        });
      }
      events.push({
        ...base,
        event: 'turn_done',
        toolName: '',
        approvalHint: 'none',
        reason: term || 'NO_TOOL_CALL',
      });
      return events;
    }
    return [{
      ...base,
      event: 'turn_start',
      toolName: '',
      approvalHint: 'none',
      reason: 'background_tasks',
    }];
  }

  return [];
}

export async function processHookPayload(payload, options = {}) {
  const hookEventName = String(payload?.hookEventName || '');
  const events = buildAntigravityEvents(payload, options);
  const delivery = await deliverAgentEvents(events, options);
  return {
    stdout: formatAntigravityStdout(hookEventName),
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

  const hookEventName = String(payload?.hookEventName || '');
  try {
    await processHookPayload(payload);
  } catch {
    // fail-open: never block Antigravity on hook errors
  }

  process.stdout.write(formatAntigravityStdout(hookEventName));
  process.exit(0);
}

if (isMainModule(import.meta.url)) {
  main();
}
