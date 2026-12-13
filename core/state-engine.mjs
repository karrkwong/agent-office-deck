import fs from 'node:fs';
import path from 'node:path';
import {
  STATE_FILE_PATH,
  STATES,
  hashAvatarId,
  normalizeAgentEvent,
  toolBadgeFor,
} from './protocol.mjs';
import { BUILTIN_DEFAULT_CONFIG, normalizeConfig } from './config-store.mjs';

const VALID_STATE_SET = new Set(STATES);
const PENDING_SUBAGENT_TTL_MS = 30000;

function cloneAgent(agent) {
  return {
    ...agent,
    pendingTool: agent.pendingTool ? { ...agent.pendingTool } : null,
  };
}

function isGenericDisplayName(name, agentId) {
  if (!name) return true;
  if (name === agentId) return true;
  return /^(AGY|CC|AGT)-[0-9a-f]{4}$/i.test(name);
}

export class StateEngine {
  /**
   * @param {object} [options]
   * @param {object} [options.config]
   * @param {string|null} [options.stateFilePath]
   * @param {boolean} [options.persist]
   */
  constructor(options = {}) {
    this.config = normalizeConfig(options.config || BUILTIN_DEFAULT_CONFIG);
    this.stateFilePath = options.stateFilePath === undefined ? STATE_FILE_PATH : options.stateFilePath;
    this.persist = options.persist !== false && Boolean(this.stateFilePath);
    this.agents = new Map();
    this.pendingSubagents = [];
    this.lastKnownMtimeMs = 0;
    this.lastKnownSize = 0;

    if (this.stateFilePath) {
      this.ingestFromStateFile({ initial: true });
    }
  }

  updateConfig(nextConfig) {
    this.config = normalizeConfig(nextConfig);
    for (const agent of this.agents.values()) {
      this._applyPersona(agent);
    }
  }

  getConfig() {
    return this.config;
  }

  getAgent(agentId) {
    const a = this.agents.get(agentId);
    return a ? cloneAgent(a) : null;
  }

  getAgents() {
    return Array.from(this.agents.values()).map(cloneAgent);
  }

  getPendingSubagents() {
    return this.pendingSubagents.map((p) => ({ ...p }));
  }

  _applyPersona(agent) {
    const personas = this.config.personas || {};
    const compositeKey = agent.role ? `${agent.source}:${agent.role}` : '';
    const persona =
      personas[agent.agentId] ||
      (compositeKey ? personas[compositeKey] : null) ||
      (agent.role ? personas[agent.role] : null);

    if (persona) {
      if (persona.displayName) agent.displayName = persona.displayName;
      if (Number.isInteger(persona.avatarId)) agent.avatarId = persona.avatarId;
      if (persona.appName) agent.appName = persona.appName;
      if (persona.role) agent.role = persona.role;
    } else if (!Number.isInteger(agent.avatarId)) {
      agent.avatarId = hashAvatarId(agent.role || agent.agentId);
    }
  }

  _prunePendingSubagents(now) {
    this.pendingSubagents = this.pendingSubagents.filter(
      (p) => now - p.timestamp <= PENDING_SUBAGENT_TTL_MS
    );
  }

  _consumeMatchingPendingSubagent(ev) {
    this._prunePendingSubagents(ev.timestamp);
    for (let i = 0; i < this.pendingSubagents.length; i += 1) {
      const p = this.pendingSubagents[i];
      if (p.source !== ev.source) continue;
      if (p.parentId === ev.agentId) continue;
      const dt = ev.timestamp - p.timestamp;
      if (dt < -2000 || dt > PENDING_SUBAGENT_TTL_MS) continue;

      if (ev.kind === 'subagent' && ev.role) {
        if (p.role && p.role.toLowerCase() === ev.role.toLowerCase()) {
          this.pendingSubagents.splice(i, 1);
          return p;
        }
        if (ev.parentId && p.parentId === ev.parentId) {
          this.pendingSubagents.splice(i, 1);
          return p;
        }
        continue;
      }

      if (!ev.role) {
        this.pendingSubagents.splice(i, 1);
        return p;
      }
    }
    return null;
  }

  /**
   * Ingest a single raw or normalized AgentEvent.
   * @param {object} rawEvent
   * @param {object} [opts]
   * @param {boolean} [opts.skipPersist]
   * @returns {object|null}
   */
  ingestEvent(rawEvent, opts = {}) {
    const ev = normalizeAgentEvent(rawEvent);

    if (ev.event === 'subagent_pending') {
      this._prunePendingSubagents(ev.timestamp);
      this.pendingSubagents.push({
        parentId: ev.parentId || ev.agentId,
        source: ev.source,
        role: ev.role || ev.displayName || 'Subagent',
        displayName: ev.displayName || ev.role || 'Subagent',
        appName: ev.appName,
        swarmRole: ev.swarmRole || null,
        timestamp: ev.timestamp,
      });
      if (!opts.skipPersist) this.persistState();
      return null;
    }

    if (
      ev.event === 'visit_start'
      || ev.event === 'visit_end'
      || ev.event === 'board_post'
      || ev.event === 'board_read'
    ) {
      return null;
    }

    if (ev.event === 'swarm_kill') {
      let killed = false;
      if (ev.targetAgentId) {
        killed = this.agents.delete(ev.targetAgentId);
      } else if (ev.targetRole) {
        const needle = ev.targetRole.toLowerCase();
        for (const [id, candidate] of this.agents.entries()) {
          const roleMatch = candidate.role && candidate.role.toLowerCase() === needle;
          const nameMatch = candidate.displayName && candidate.displayName.toLowerCase() === needle;
          const parentOk = !ev.agentId || !candidate.parentId || candidate.parentId === ev.agentId;
          if ((roleMatch || nameMatch) && parentOk) {
            this.agents.delete(id);
            killed = true;
          }
        }
      }
      if (killed && !opts.skipPersist) this.persistState();
      return null;
    }

    if (ev.event === 'session_end') {
      const existed = this.agents.delete(ev.agentId);
      if (existed && !opts.skipPersist) this.persistState();
      return null;
    }

    let agent = this.agents.get(ev.agentId);
    if (!agent) {
      const matchedPending = this._consumeMatchingPendingSubagent(ev);
      const kind = ev.kind === 'subagent' || matchedPending ? 'subagent' : 'main';
      const parentId = ev.parentId || matchedPending?.parentId || null;
      const role = ev.role || matchedPending?.role || '';
      const displayName =
        !isGenericDisplayName(ev.displayName, ev.agentId)
          ? ev.displayName
          : matchedPending?.displayName || role || ev.displayName;
      const appName = ev.appName || matchedPending?.appName || '';
      const swarmRole = ev.swarmRole || matchedPending?.swarmRole || null;

      agent = {
        agentId: ev.agentId,
        source: ev.source,
        kind,
        parentId,
        role,
        displayName,
        status: 'idle',
        toolName: '',
        toolBadge: '',
        avatarId: hashAvatarId(role || ev.agentId),
        appName,
        swarmRole,
        swarmWaiting: false,
        startedAt: ev.timestamp,
        updatedAt: ev.timestamp,
        doneAt: null,
        reason: '',
        pendingTool: null,
      };
      this.agents.set(ev.agentId, agent);
    } else {
      if (ev.kind === 'subagent') agent.kind = 'subagent';
      if (ev.parentId && !agent.parentId) agent.parentId = ev.parentId;
      if (ev.swarmRole) {
        if (ev.swarmRole === 'coordinator' || !agent.swarmRole) {
          agent.swarmRole = ev.swarmRole;
        }
      }
      if (ev.role && !agent.role) {
        agent.role = ev.role;
        agent.avatarId = hashAvatarId(ev.role || agent.agentId);
      }
      if (ev.displayName && !isGenericDisplayName(ev.displayName, ev.agentId)) {
        if (isGenericDisplayName(agent.displayName, agent.agentId) || ev.role) {
          agent.displayName = ev.displayName;
        }
      }
      if (ev.appName && !agent.appName) agent.appName = ev.appName;
      if (ev.source && agent.source === 'custom' && ev.source !== 'custom') {
        agent.source = ev.source;
      }
    }

    this._applyPersona(agent);
    agent.updatedAt = Math.max(agent.updatedAt || 0, ev.timestamp);

    switch (ev.event) {
      case 'session_start':
        if (agent.status === 'done' || agent.status === 'error' || !agent.status) {
          agent.status = 'idle';
        }
        agent.swarmWaiting = false;
        agent.doneAt = null;
        agent.reason = '';
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        break;

      case 'turn_start':
        agent.status = 'working';
        agent.swarmWaiting = false;
        agent.doneAt = null;
        agent.reason = '';
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        break;

      case 'tool_start':
        agent.toolName = ev.toolName;
        agent.toolBadge = toolBadgeFor(ev.toolName);
        agent.swarmWaiting = false;
        agent.doneAt = null;
        if (ev.approvalHint === 'immediate') {
          agent.status = 'approval';
          agent.reason = ev.reason || ev.toolName || 'approval';
          agent.pendingTool = { name: ev.toolName, since: ev.timestamp, escalated: true };
        } else if (ev.approvalHint === 'maybe_approval') {
          agent.status = 'working';
          agent.reason = ev.reason || '';
          agent.pendingTool = { name: ev.toolName, since: ev.timestamp, escalated: false };
        } else {
          agent.status = 'working';
          agent.reason = ev.reason || '';
          agent.pendingTool = null;
        }
        break;

      case 'tool_end':
        agent.status = 'working';
        agent.swarmWaiting = false;
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        agent.reason = '';
        agent.doneAt = null;
        break;

      case 'approval_required':
        agent.status = 'approval';
        agent.swarmWaiting = false;
        if (ev.toolName) {
          agent.toolName = ev.toolName;
          agent.toolBadge = toolBadgeFor(ev.toolName);
        }
        agent.reason = ev.reason || agent.toolName || 'approval';
        agent.doneAt = null;
        agent.pendingTool = {
          name: agent.toolName || ev.toolName || '',
          since: ev.timestamp,
          escalated: true,
        };
        break;

      case 'swarm_wait':
        agent.status = 'done';
        agent.swarmWaiting = true;
        if (!agent.swarmRole) agent.swarmRole = 'worker';
        agent.doneAt = ev.timestamp;
        agent.reason = ev.reason || 'swarm_wait';
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        break;

      case 'turn_done':
        agent.status = 'done';
        agent.swarmWaiting = false;
        agent.doneAt = ev.timestamp;
        agent.reason = ev.reason || '';
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        break;

      case 'turn_error':
        agent.status = 'error';
        agent.swarmWaiting = false;
        agent.doneAt = null;
        agent.reason = ev.reason || 'error';
        agent.pendingTool = null;
        agent.toolName = '';
        agent.toolBadge = '';
        break;

      default:
        break;
    }

    if (!opts.skipPersist) this.persistState();
    return cloneAgent(agent);
  }

  dismissAgent(agentId) {
    const existed = this.agents.delete(agentId);
    if (existed) this.persistState();
    return existed;
  }

  clearAllDone() {
    let cleared = 0;
    for (const [id, agent] of this.agents.entries()) {
      if (agent.status === 'done') {
        this.agents.delete(id);
        cleared += 1;
      }
    }
    if (cleared > 0) this.persistState();
    return cleared;
  }

  clearAll() {
    const hadAny = this.agents.size > 0 || this.pendingSubagents.length > 0;
    this.agents.clear();
    this.pendingSubagents = [];
    if (hadAny) this.persistState();
  }

  /**
   * Advance timers: escalate maybe_approval pending tools, auto-clear done, prune stale zombies,
   * and ingest any out-of-band events written to the fallback state file.
   * @param {number} [now=Date.now()]
   * @returns {boolean} true if state changed
   */
  tick(now = Date.now()) {
    let changed = false;

    if (this.stateFilePath) {
      if (this.ingestFromStateFile({ initial: false })) {
        changed = true;
      }
    }

    const beforePending = this.pendingSubagents.length;
    this._prunePendingSubagents(now);
    if (this.pendingSubagents.length !== beforePending) {
      changed = true;
    }

    const { approvalEscalateMs, doneAutoClearMs, staleTimeoutMs } = this.config;

    for (const [id, agent] of this.agents.entries()) {
      if (
        agent.status === 'working' &&
        agent.pendingTool &&
        !agent.pendingTool.escalated &&
        now - agent.pendingTool.since >= approvalEscalateMs
      ) {
        agent.status = 'approval';
        agent.pendingTool.escalated = true;
        agent.reason = agent.reason || agent.toolName || 'approval';
        agent.updatedAt = now;
        changed = true;
      }

      if (agent.status === 'done' && !agent.swarmWaiting) {
        const doneAt = agent.doneAt || agent.updatedAt;
        if (now - doneAt >= doneAutoClearMs) {
          this.agents.delete(id);
          changed = true;
          continue;
        }
      }

      if (now - agent.updatedAt >= staleTimeoutMs) {
        this.agents.delete(id);
        changed = true;
      }
    }

    if (changed) {
      this.persistState({ skipIngest: true });
    }
    return changed;
  }

  /**
   * Read stateFilePath if modified externally, absorbing pendingEvents and newer conversations.
   * @param {object} [opts]
   * @param {boolean} [opts.initial]
   * @returns {boolean} true if any new state/events were ingested
   */
  ingestFromStateFile(opts = {}) {
    if (!this.stateFilePath) return false;
    let stat;
    try {
      stat = fs.statSync(this.stateFilePath);
    } catch {
      return false;
    }

    if (!opts.initial && stat.mtimeMs === this.lastKnownMtimeMs && stat.size === this.lastKnownSize) {
      return false;
    }

    let parsed;
    try {
      const raw = fs.readFileSync(this.stateFilePath, 'utf8');
      parsed = JSON.parse(raw);
    } catch {
      return false;
    }

    this.lastKnownMtimeMs = stat.mtimeMs;
    this.lastKnownSize = stat.size;

    if (!parsed || typeof parsed !== 'object') return false;

    let changed = false;
    let hadPendingEvents = false;

    if (Array.isArray(parsed.pendingEvents) && parsed.pendingEvents.length > 0) {
      hadPendingEvents = true;
      for (const ev of parsed.pendingEvents) {
        if (ev && typeof ev === 'object') {
          this.ingestEvent(ev, { skipPersist: true });
          changed = true;
        }
      }
    }

    if (parsed.conversations && typeof parsed.conversations === 'object') {
      for (const [id, conv] of Object.entries(parsed.conversations)) {
        if (!conv || typeof conv !== 'object') continue;
        const convUpdated = Number(conv.updatedAt || 0);
        if (!convUpdated) continue;

        const existing = this.agents.get(id);
        if (existing && existing.updatedAt >= convUpdated) continue;

        const status = VALID_STATE_SET.has(conv.status) ? conv.status : 'working';
        const role = String(conv.role || '').trim();
        const source = String(conv.source || 'custom').trim().toLowerCase();
        const displayName = String(conv.displayName || role || id).trim();
        const agent = {
          agentId: id,
          source,
          kind: conv.kind === 'subagent' || conv.parentId ? 'subagent' : 'main',
          parentId: conv.parentId || null,
          role,
          displayName,
          status,
          toolName: String(conv.toolName || ''),
          toolBadge: conv.toolBadge || toolBadgeFor(conv.toolName || ''),
          avatarId: Number.isInteger(conv.avatarId) ? conv.avatarId : hashAvatarId(role || id),
          appName: String(conv.appName || ''),
          swarmRole: conv.swarmRole === 'coordinator' ? 'coordinator' : (conv.swarmRole === 'worker' ? 'worker' : null),
          swarmWaiting: Boolean(conv.swarmWaiting),
          startedAt: Number(conv.startedAt || convUpdated),
          updatedAt: convUpdated,
          doneAt: status === 'done' ? Number(conv.doneAt || convUpdated) : null,
          reason: String(conv.reason || ''),
          pendingTool: conv.pendingTool && typeof conv.pendingTool === 'object' ? { ...conv.pendingTool } : null,
        };
        this._applyPersona(agent);
        this.agents.set(id, agent);
        changed = true;
      }
    }

    if (hadPendingEvents && this.persist) {
      this.persistState({ skipIngest: true });
    }
    return changed;
  }

  /**
   * Atomically persist current conversations to stateFilePath.
   */
  persistState(opts = {}) {
    if (!this.persist || !this.stateFilePath) return;

    if (!opts.skipIngest) {
      this.ingestFromStateFile({ initial: false });
    }

    const conversations = {};
    for (const [id, agent] of this.agents.entries()) {
      conversations[id] = cloneAgent(agent);
    }

    const payload = {
      version: 1,
      updatedAt: Date.now(),
      conversations,
      pendingEvents: [],
    };

    try {
      const dir = path.dirname(this.stateFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${this.stateFilePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, this.stateFilePath);
      const stat = fs.statSync(this.stateFilePath);
      this.lastKnownMtimeMs = stat.mtimeMs;
      this.lastKnownSize = stat.size;
    } catch {
      // Ignore write failures in read-only or ephemeral environments
    }
  }
}

export function createStateEngine(options = {}) {
  return new StateEngine(options);
}
