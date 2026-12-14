import os from 'node:os';
import path from 'node:path';

export const HUB_HOST = '127.0.0.1';
export const HUB_PORT = 3916;
export const HUB_BASE_URL = `http://${HUB_HOST}:${HUB_PORT}`;

export const STATE_FILE_PATH = '/tmp/agent-office-state.json';
export const CONFIG_PATH = path.join(os.homedir(), '.agent-office-deck', 'office.config.json');

export const STATES = Object.freeze(['idle', 'working', 'approval', 'done', 'error']);
export const DESKS_PER_PAGE = 10;
export const FILTERS = Object.freeze(['all', 'active', 'antigravity', 'claude-code', 'gemini']);

export const VALID_SOURCES = Object.freeze([
  'antigravity',
  'claude-code',
  'gemini',
  'codex',
  'trae',
  'workbuddy',
  'openclaw',
  'custom',
]);

export const VALID_EVENTS = new Set([
  'session_start',
  'turn_start',
  'tool_start',
  'tool_end',
  'approval_required',
  'turn_done',
  'turn_error',
  'session_end',
  'subagent_pending',
  'visit_start',
  'visit_end',
  'swarm_wait',
  'swarm_kill',
  'board_post',
  'board_read',
]);

export const VALID_APPROVAL_HINTS = new Set(['none', 'maybe_approval', 'immediate']);

export const DEFAULT_APP_BY_SOURCE = Object.freeze({
  antigravity: 'Antigravity',
  'claude-code': 'Terminal',
  gemini: 'Gemini',
  codex: 'Terminal',
  trae: 'TRAE SOLO CN',
  workbuddy: 'WorkBuddy',
  openclaw: 'Terminal',
  custom: '',
});

const TOOL_BADGE_EXACT = Object.freeze({
  ask_question: 'ASK',
  askuserquestion: 'ASK',
  request_user_input: 'ASK',
  ask: 'ASK',
  run_command: 'CMD',
  run_shell_command: 'CMD',
  command_status: 'CMD',
  send_command_input: 'CMD',
  bash: 'CMD',
  shell: 'CMD',
  exec: 'CMD',
  terminal: 'CMD',
  write_file: 'EDIT',
  write_to_file: 'EDIT',
  edit_file: 'EDIT',
  replace_file_content: 'EDIT',
  multi_replace_file_content: 'EDIT',
  edit: 'EDIT',
  write: 'EDIT',
  notebookedit: 'EDIT',
  read_file: 'READ',
  read_many_files: 'READ',
  view_file: 'READ',
  view_file_outline: 'READ',
  view_code_item: 'READ',
  grep_search: 'READ',
  find_by_name: 'READ',
  list_dir: 'READ',
  list_directory: 'READ',
  read: 'READ',
  grep: 'READ',
  glob: 'READ',
  ls: 'READ',
  search_web: 'WEB',
  google_web_search: 'WEB',
  read_url_content: 'WEB',
  webfetch: 'WEB',
  web_fetch: 'WEB',
  websearch: 'WEB',
  browser: 'WEB',
  invoke_subagent: 'SUB',
  subagent: 'SUB',
  agent: 'SUB',
  task: 'SUB',
  dispatch_agent: 'SUB',
  send_message: 'MSG',
  swarm: 'SWARM',
  post_message: 'POST',
  read_board: 'BOARD',
  swarm_wait: 'WAIT',
});

/**
 * Map an AI tool name to a compact 3-4 char badge for desk rendering.
 * @param {string} toolName
 * @returns {'ASK'|'CMD'|'EDIT'|'READ'|'WEB'|'SUB'|''}
 */
export function toolBadgeFor(toolName) {
  const raw = String(toolName || '').trim().toLowerCase();
  if (!raw) return '';
  if (TOOL_BADGE_EXACT[raw]) return TOOL_BADGE_EXACT[raw];
  if (raw.includes('ask') || raw.includes('question') || raw.includes('user_input')) return 'ASK';
  if (raw.includes('subagent') || raw === 'agent' || raw.includes('dispatch_agent')) return 'SUB';
  if (raw.includes('command') || raw.includes('bash') || raw.includes('shell') || raw.includes('exec')) return 'CMD';
  if (raw.includes('edit') || raw.includes('write') || raw.includes('replace') || raw.includes('patch')) return 'EDIT';
  if (raw.includes('web') || raw.includes('url') || raw.includes('fetch') || raw.includes('browser')) return 'WEB';
  if (raw.includes('read') || raw.includes('view') || raw.includes('grep') || raw.includes('glob') || raw.includes('find') || raw.includes('list')) return 'READ';
  return '';
}

/**
 * Truncate and clean a display name to fit a pixel nameplate.
 * @param {string} str
 * @param {number} [max=10]
 * @returns {string}
 */
export function shortDisplayName(str, max = 10) {
  const clean = String(str ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 10;
  if (clean.length <= limit) return clean;
  if (limit === 1) return clean.slice(0, 1);
  return `${clean.slice(0, limit - 1)}…`;
}

/**
 * Deterministically hash a seed string to an avatar skin index 0..7.
 * @param {string} seed
 * @returns {number}
 */
export function hashAvatarId(seed) {
  const str = String(seed ?? '');
  if (!str) return 0;
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 8;
}

export function normalizeSource(rawSource) {
  const s = String(rawSource || '').trim().toLowerCase();
  if (!s) return 'custom';
  if (s === 'agy' || s === 'antigravity') return 'antigravity';
  if (s === 'claude' || s === 'claude_code' || s === 'claude-code') return 'claude-code';
  if (
    s === 'gem' ||
    s === 'gemini' ||
    s === 'gemini-cli' ||
    s === 'gemini_cli' ||
    s === 'gemini-desktop' ||
    s === 'gemini_desktop'
  ) {
    return 'gemini';
  }
  if (s === 'codex') return 'codex';
  if (s === 'openclaw') return 'openclaw';
  return s;
}

function normalizeEventName(rawEvent) {
  const e = String(rawEvent || '').trim();
  if (VALID_EVENTS.has(e)) return e;
  const lower = e.toLowerCase();
  if (VALID_EVENTS.has(lower)) return lower;
  switch (lower) {
    case 'sessionstart':
      return 'session_start';
    case 'preinvocation':
    case 'userpromptsubmit':
    case 'running':
      return 'turn_start';
    case 'pretooluse':
      return 'tool_start';
    case 'posttooluse':
      return 'tool_end';
    case 'permissionrequest':
    case 'decision':
    case 'approval':
      return 'approval_required';
    case 'done':
    case 'stop':
      return 'turn_done';
    case 'error':
    case 'stopfailure':
    case 'posttoolusefailure':
      return 'turn_error';
    case 'sessionend':
    case 'idle':
    case 'canceled':
      return 'session_end';
    case 'visitstart':
      return 'visit_start';
    case 'visitend':
      return 'visit_end';
    default:
      return 'turn_start';
  }
}

function defaultNameFromAgentId(agentId, source) {
  const id = String(agentId || 'default').trim();
  if (!id || id === 'default') {
    if (source === 'antigravity') return 'AGY Main';
    if (source === 'claude-code') return 'Claude';
    if (source === 'gemini') return 'Gemini';
    return 'Agent';
  }
  // UUID -> compact readable badge
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) {
    const prefix =
      source === 'antigravity'
        ? 'AGY'
        : source === 'claude-code'
        ? 'CC'
        : source === 'gemini'
        ? 'GEM'
        : 'AGT';
    return `${prefix}-${id.slice(0, 4)}`;
  }
  return id;
}

/**
 * Normalize an incoming raw agent event into the canonical AgentEvent contract.
 * @param {object} raw
 * @returns {object}
 */
export function normalizeAgentEvent(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const source = normalizeSource(input.source);
  const agentId = String(
    input.agentId ?? input.conversationId ?? input.sessionId ?? input.session_id ?? 'default'
  ).trim() || 'default';
  const parentIdRaw = input.parentId ?? input.parentConversationId ?? null;
  const parentId = parentIdRaw ? String(parentIdRaw).trim() : null;
  const kind = input.kind === 'subagent' || Boolean(parentId) ? 'subagent' : 'main';
  const role = String(input.role ?? input.typeName ?? input.Role ?? input.TypeName ?? '').trim();
  const explicitDisplay = String(input.displayName ?? input.label ?? input.title ?? '').trim();
  const displayName = explicitDisplay || role || defaultNameFromAgentId(agentId, source);
  const event = normalizeEventName(input.event ?? input.hookEventName);
  const toolName = String(input.toolName ?? input.tool_name ?? input.toolCall?.name ?? '').trim();
  const rawHint = String(input.approvalHint || 'none').trim();
  const approvalHint = VALID_APPROVAL_HINTS.has(rawHint) ? rawHint : 'none';
  const appName = String(input.appName || '').trim() || DEFAULT_APP_BY_SOURCE[source] || '';
  const reason = String(input.reason ?? input.error ?? '').trim();
  const ts = Number(input.timestamp);
  const timestamp = Number.isFinite(ts) && ts > 0 ? ts : Date.now();
  const targetAgentIdRaw = input.targetAgentId ?? input.targetConversationId ?? '';
  const targetAgentId = String(targetAgentIdRaw).trim() || null;
  const visitType = (
    input.visitType === 'chat'
    || input.visitType === 'fetch'
    || input.visitType === 'deliver'
  ) ? input.visitType : '';
  const targetLabel = String(input.targetLabel || '').trim();
  const swarmRole = input.swarmRole === 'coordinator'
    ? 'coordinator'
    : (input.swarmRole === 'worker' ? 'worker' : null);
  const targetRole = String(input.targetRole || '').trim() || null;

  return {
    agentId,
    source,
    kind,
    parentId,
    role,
    displayName,
    event,
    toolName,
    approvalHint,
    appName,
    reason,
    timestamp,
    targetAgentId,
    visitType,
    targetLabel,
    swarmRole,
    targetRole,
  };
}
