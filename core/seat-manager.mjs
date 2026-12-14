import {
  DESKS_PER_PAGE,
  FILTERS,
  hashAvatarId,
  shortDisplayName,
} from './protocol.mjs';
import { BUILTIN_DEFAULT_CONFIG, normalizeConfig } from './config-store.mjs';

export const FILTER_ORDER = FILTERS;

function matchesPin(agent, pin) {
  if (!pin) return false;
  if (pin.source && agent.source !== pin.source) return false;
  if (pin.role) {
    const target = pin.role.toLowerCase();
    const agentRole = String(agent.role || '').toLowerCase();
    const agentName = String(agent.displayName || '').toLowerCase();
    const agentId = String(agent.agentId || '').toLowerCase();
    if (agentRole !== target && agentName !== target && agentId !== target) {
      return false;
    }
  }
  return Boolean(pin.source || pin.role);
}

function matchesFilter(agent, filter) {
  switch (filter) {
    case 'active':
      return agent.status !== 'idle';
    case 'antigravity':
      return agent.source === 'antigravity';
    case 'claude-code':
      return agent.source === 'claude-code';
    case 'gemini':
      return agent.source === 'gemini';
    case 'all':
    default:
      return true;
  }
}

function buildEmptySlot(slotIndex, globalIndex, pinConfig = null) {
  const pinned = Boolean(pinConfig);
  const avatarId =
    pinConfig && Number.isInteger(pinConfig.avatarId)
      ? pinConfig.avatarId
      : globalIndex % 4;
  return {
    slotIndex,
    globalIndex,
    pinned,
    pinConfig: pinConfig ? { ...pinConfig } : null,
    occupied: false,
    agentId: null,
    source: pinConfig?.source || null,
    kind: null,
    role: pinConfig?.role || null,
    displayName: pinConfig?.label ? shortDisplayName(pinConfig.label, 10) : '',
    status: 'idle',
    toolName: '',
    toolBadge: '',
    avatarId,
    appName: pinConfig?.appName || null,
    swarmRole: null,
    swarmWaiting: false,
    startedAt: null,
    updatedAt: null,
    doneAt: null,
    reason: '',
  };
}

function buildOccupiedSlot(slotIndex, globalIndex, agent, pinConfig = null) {
  const avatarId =
    pinConfig && Number.isInteger(pinConfig.avatarId)
      ? pinConfig.avatarId
      : globalIndex % 4;

  const rawName = agent.displayName || agent.role || pinConfig?.label || agent.agentId;
  return {
    slotIndex,
    globalIndex,
    pinned: Boolean(pinConfig),
    pinConfig: pinConfig ? { ...pinConfig } : null,
    occupied: true,
    agentId: agent.agentId,
    source: agent.source || null,
    kind: agent.kind || 'main',
    role: agent.role || null,
    displayName: shortDisplayName(rawName, 10),
    status: agent.status || 'idle',
    toolName: agent.toolName || '',
    toolBadge: agent.toolBadge || '',
    avatarId,
    appName: agent.appName || pinConfig?.appName || null,
    startedAt: agent.startedAt ?? null,
    updatedAt: agent.updatedAt ?? null,
    doneAt: agent.doneAt ?? null,
    reason: agent.reason || '',
    swarmRole: agent.swarmRole || null,
    swarmWaiting: Boolean(agent.swarmWaiting),
  };
}

export class SeatManager {
  constructor(options = {}) {
    this.config = normalizeConfig(options.config || BUILTIN_DEFAULT_CONFIG);
    this.page = 0;
    this.filter = 'all';
    this.seatByAgentId = new Map();
  }

  updateConfig(nextConfig) {
    this.config = normalizeConfig(nextConfig);
  }

  setPage(nextPage) {
    const n = Number(nextPage);
    this.page = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    return this.page;
  }

  stepPage(delta, totalPages = null) {
    const step = Number(delta) || 0;
    const next = this.page + step;
    if (totalPages && totalPages > 0) {
      this.page = ((next % totalPages) + totalPages) % totalPages;
    } else {
      this.page = Math.max(0, next);
    }
    return this.page;
  }

  setFilter(nextFilter) {
    if (FILTERS.includes(nextFilter)) {
      this.filter = nextFilter;
      this.page = 0;
    }
    return this.filter;
  }

  cycleFilter(delta = 1) {
    const idx = FILTERS.indexOf(this.filter);
    const base = idx >= 0 ? idx : 0;
    const step = Number(delta) >= 0 ? 1 : -1;
    const nextIdx = (base + step + FILTERS.length) % FILTERS.length;
    this.filter = FILTERS[nextIdx];
    this.page = 0;
    return this.filter;
  }

  /**
   * Compute full OfficeSnapshot from current agents list.
   * @param {Array<object>} agents
   * @param {number} [now=Date.now()]
   * @returns {object}
   */
  buildSnapshot(agents = [], now = Date.now()) {
    const list = Array.isArray(agents) ? [...agents] : [];
    list.sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0) || a.agentId.localeCompare(b.agentId));

    const pinnedBySlot = new Map();
    for (const pin of this.config.pinnedDesks || []) {
      pinnedBySlot.set(pin.slot, pin);
    }

    // 1. Prune departed agents from stable seat map
    const activeIds = new Set(list.map((a) => a.agentId));
    for (const agentId of this.seatByAgentId.keys()) {
      if (!activeIds.has(agentId)) {
        this.seatByAgentId.delete(agentId);
      }
    }

    // 2. Match pinned seats first (keep existing pinned owner if still matching)
    const assignedPinnedAgents = new Set();
    const pinnedAgentBySlot = new Map();

    for (const pin of pinnedBySlot.values()) {
      const currentOccupant = list.find(
        (a) =>
          !assignedPinnedAgents.has(a.agentId) &&
          this.seatByAgentId.get(a.agentId) === pin.slot &&
          matchesPin(a, pin)
      );
      if (currentOccupant) {
        pinnedAgentBySlot.set(pin.slot, currentOccupant);
        assignedPinnedAgents.add(currentOccupant.agentId);
      }
    }

    for (const pin of pinnedBySlot.values()) {
      if (pinnedAgentBySlot.has(pin.slot)) continue;
      const candidate = list.find(
        (a) => !assignedPinnedAgents.has(a.agentId) && matchesPin(a, pin)
      );
      if (candidate) {
        pinnedAgentBySlot.set(pin.slot, candidate);
        assignedPinnedAgents.add(candidate.agentId);
        this.seatByAgentId.set(candidate.agentId, pin.slot);
      }
    }

    // 3. Retain stable dynamic seats for non-pinned agents (avoid jumping seats)
    const reservedSeats = new Set(pinnedBySlot.keys());
    for (const agent of list) {
      if (assignedPinnedAgents.has(agent.agentId)) continue;
      const prevSeat = this.seatByAgentId.get(agent.agentId);
      if (prevSeat !== undefined && !reservedSeats.has(prevSeat)) {
        reservedSeats.add(prevSeat);
      } else if (prevSeat !== undefined && reservedSeats.has(prevSeat)) {
        this.seatByAgentId.delete(agent.agentId);
      }
    }

    // 4. Assign lowest free seat to newly arrived dynamic agents
    for (const agent of list) {
      if (assignedPinnedAgents.has(agent.agentId)) continue;
      if (this.seatByAgentId.has(agent.agentId)) continue;
      let candidateSeat = 0;
      while (reservedSeats.has(candidateSeat)) {
        candidateSeat += 1;
      }
      reservedSeats.add(candidateSeat);
      this.seatByAgentId.set(agent.agentId, candidateSeat);
    }

    // 5. Build seat map for the active view (all vs filtered)
    const viewSlotsByGlobal = new Map();
    if (this.filter === 'all') {
      for (const [slot, pin] of pinnedBySlot.entries()) {
        const occ = pinnedAgentBySlot.get(slot);
        viewSlotsByGlobal.set(
          slot,
          occ
            ? buildOccupiedSlot(slot % DESKS_PER_PAGE, slot, occ, pin)
            : buildEmptySlot(slot % DESKS_PER_PAGE, slot, pin)
        );
      }
      for (const agent of list) {
        const globalIndex = this.seatByAgentId.get(agent.agentId);
        const pin = pinnedBySlot.get(globalIndex) || null;
        viewSlotsByGlobal.set(
          globalIndex,
          buildOccupiedSlot(globalIndex % DESKS_PER_PAGE, globalIndex, agent, pin)
        );
      }
    } else {
      const filtered = list
        .filter((a) => matchesFilter(a, this.filter))
        .sort(
          (a, b) =>
            (this.seatByAgentId.get(a.agentId) ?? 0) - (this.seatByAgentId.get(b.agentId) ?? 0)
        );

      filtered.forEach((agent, idx) => {
        const stableSeat = this.seatByAgentId.get(agent.agentId);
        const pin = pinnedBySlot.get(stableSeat) || null;
        viewSlotsByGlobal.set(
          idx,
          buildOccupiedSlot(idx % DESKS_PER_PAGE, idx, agent, pin)
        );
      });
    }

    // 6. Pagination
    let maxGlobalIndex = -1;
    for (const g of viewSlotsByGlobal.keys()) {
      if (g > maxGlobalIndex) maxGlobalIndex = g;
    }
    const totalPages = Math.max(1, Math.ceil((maxGlobalIndex + 1) / DESKS_PER_PAGE));
    if (this.page >= totalPages) this.page = totalPages - 1;
    if (this.page < 0) this.page = 0;

    // 7. Current page 12 DeskSlots
    const desks = [];
    const pageStart = this.page * DESKS_PER_PAGE;
    for (let slotIndex = 0; slotIndex < DESKS_PER_PAGE; slotIndex += 1) {
      const globalIndex = pageStart + slotIndex;
      const existing = viewSlotsByGlobal.get(globalIndex);
      if (existing) {
        desks.push({ ...existing, slotIndex, globalIndex });
      } else {
        const pin = this.filter === 'all' ? pinnedBySlot.get(globalIndex) || null : null;
        desks.push(buildEmptySlot(slotIndex, globalIndex, pin));
      }
    }

    // 8. Global counts across allAgents
    const counts = {
      total: list.length,
      working: 0,
      approval: 0,
      done: 0,
      error: 0,
      idle: 0,
    };
    for (const agent of list) {
      if (agent.status === 'working') counts.working += 1;
      else if (agent.status === 'approval') counts.approval += 1;
      else if (agent.status === 'done') counts.done += 1;
      else if (agent.status === 'error') counts.error += 1;
      else counts.idle += 1;
    }

    // 9. Off-page approval indicators & oldest urgentApproval
    let prevApproval = false;
    let nextApproval = false;
    let urgentApproval = null;

    for (const slot of viewSlotsByGlobal.values()) {
      if (slot.occupied && slot.status === 'approval') {
        const slotPage = Math.floor(slot.globalIndex / DESKS_PER_PAGE);
        if (slotPage < this.page) prevApproval = true;
        if (slotPage > this.page) nextApproval = true;
      }
    }

    // Find oldest approval across ALL agents (preferring its seat in current view if present)
    const approvalSlotsAll = [];
    for (const agent of list) {
      if (agent.status !== 'approval') continue;
      const globalIndex = this.seatByAgentId.get(agent.agentId) ?? 0;
      const pin = pinnedBySlot.get(globalIndex) || null;
      approvalSlotsAll.push(
        buildOccupiedSlot(globalIndex % DESKS_PER_PAGE, globalIndex, agent, pin)
      );
    }
    if (approvalSlotsAll.length > 0) {
      approvalSlotsAll.sort(
        (a, b) =>
          (a.updatedAt || 0) - (b.updatedAt || 0) ||
          a.globalIndex - b.globalIndex
      );
      urgentApproval = approvalSlotsAll[0];
    }

    return {
      version: 1,
      updatedAt: now,
      page: this.page,
      totalPages,
      filter: this.filter,
      counts,
      hasApprovalOffPage: {
        prev: prevApproval,
        next: nextApproval,
      },
      urgentApproval,
      desks,
      allAgents: list,
      config: this.config,
    };
  }
}

export function createSeatManager(options = {}) {
  return new SeatManager(options);
}
