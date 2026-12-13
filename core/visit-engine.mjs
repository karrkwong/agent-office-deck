/**
 * Cross-Desk Visit & 5x2 Corridor Relay Engine.
 *
 * Lifecycle:
 *   leaving_home -> (relay_out over empty keys) -> visiting (fetch/chat/deliver) -> (relay_back) -> returning_home
 */
import { DESKS_PER_PAGE } from './protocol.mjs';

export const DEFAULT_VISIT_LEAVE_MS = 750;
export const DEFAULT_VISIT_RELAY_MS = 450;
export const DEFAULT_VISIT_HOLD_MS = 2800;
export const DEFAULT_VISIT_RETURN_MS = 750;
export const DEFAULT_BOARD_READ_COOLDOWN_MS = 15000;

const COLS = 5;

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function isRightwardStep(fromSlot, toSlot, fallback = true) {
  const dc = (toSlot % COLS) - (fromSlot % COLS);
  if (dc !== 0) return dc > 0;
  return fallback;
}

function resolveHopFacingRight(prevSlot, hopSlot, nextSlot, fallback = true) {
  const dcIn = (hopSlot % COLS) - (prevSlot % COLS);
  if (dcIn !== 0) return dcIn > 0;
  const dcOut = (nextSlot % COLS) - (hopSlot % COLS);
  if (dcOut !== 0) return dcOut > 0;
  return fallback;
}

/**
 * Compute Manhattan intermediate desk slots between fromSlot and toSlot (0..9).
 * Skips any slot present in blockedSet.
 * @param {number} fromSlot
 * @param {number} toSlot
 * @param {Set<number>} [blockedSet]
 * @returns {number[]}
 */
export function computeRelayPath(fromSlot, toSlot, blockedSet = new Set()) {
  if (
    !Number.isInteger(fromSlot) ||
    !Number.isInteger(toSlot) ||
    fromSlot === toSlot ||
    fromSlot < 0 ||
    toSlot < 0 ||
    fromSlot >= DESKS_PER_PAGE ||
    toSlot >= DESKS_PER_PAGE
  ) {
    return [];
  }

  const c0 = fromSlot % COLS;
  const r0 = Math.floor(fromSlot / COLS);
  const c1 = toSlot % COLS;
  const r1 = Math.floor(toSlot / COLS);

  const candidates = [];
  if (c0 !== c1) {
    const stepC = c1 > c0 ? 1 : -1;
    for (let c = c0 + stepC; c !== c1 + stepC; c += stepC) {
      const slot = r0 * COLS + c;
      if (slot !== fromSlot && slot !== toSlot) candidates.push(slot);
    }
  }
  if (r0 !== r1) {
    const stepR = r1 > r0 ? 1 : -1;
    for (let r = r0 + stepR; r !== r1 + stepR; r += stepR) {
      const slot = r * COLS + c1;
      if (slot !== fromSlot && slot !== toSlot && !candidates.includes(slot)) {
        candidates.push(slot);
      }
    }
  }

  return candidates.filter((slot) => !(blockedSet && blockedSet.has(slot)));
}

/**
 * Compute Manhattan intermediate empty desk slots between fromSlot and toSlot (0..9).
 * Skips any slot present in occupiedSet so the walker never steps through an occupied key.
 * @param {number} fromSlot
 * @param {number} toSlot
 * @param {Set<number>} [occupiedSet]
 * @returns {number[]}
 */
export function computeEmptyRelayPath(fromSlot, toSlot, occupiedSet = new Set()) {
  return computeRelayPath(fromSlot, toSlot, occupiedSet);
}

function pickArchiveSlot(desks, sourceSlot, reservedTargets) {
  const srcRow = Math.floor(sourceSlot / COLS);
  const srcCol = sourceSlot % COLS;
  const free = [];

  for (const d of desks) {
    if (!d) continue;
    const s = d.slotIndex;
    if (s === sourceSlot) continue;
    if (d.occupied || d.pinned) continue;
    if (reservedTargets.has(s)) continue;
    const row = Math.floor(s / COLS);
    const col = s % COLS;
    const sameRow = row === srcRow ? 1 : 0;
    const colDist = Math.abs(col - srcCol);
    const dist = colDist + Math.abs(row - srcRow);
    // Prefer same-row desk 2..3 keys away so corridor relay walking reads clearly on D200X
    let score = 0;
    if (sameRow && (colDist === 2 || colDist === 3)) score = 100 - colDist;
    else if (sameRow && colDist >= 1) score = 60 + colDist;
    else score = 20 + dist;
    free.push({ slot: s, score });
  }

  if (free.length === 0) return null;
  free.sort((a, b) => b.score - a.score || a.slot - b.slot);
  return free[0].slot;
}

export function createVisitEngine(options = {}) {
  const leaveMs = Number.isFinite(Number(options.leaveMs)) ? Math.max(0, Number(options.leaveMs)) : DEFAULT_VISIT_LEAVE_MS;
  const relayMs = Number.isFinite(Number(options.relayMs)) ? Math.max(0, Number(options.relayMs)) : DEFAULT_VISIT_RELAY_MS;
  const holdMs = Number.isFinite(Number(options.holdMs)) ? Math.max(200, Number(options.holdMs)) : DEFAULT_VISIT_HOLD_MS;
  const returnMs = Number.isFinite(Number(options.returnMs)) ? Math.max(0, Number(options.returnMs)) : DEFAULT_VISIT_RETURN_MS;

  const activeBySource = new Map();
  const pendingBySource = new Map();
  const lastBoardReadVisitByAgent = new Map();
  let lastBoardPoster = null;
  let visitSeq = 0;
  let lastOverlaySig = '';

  function normalizeVisitType(raw) {
    if (raw === 'deliver') return 'deliver';
    if (raw === 'chat') return 'chat';
    return 'fetch';
  }

  function buildUrgentBlockedSet(desks) {
    const set = new Set();
    for (const d of desks) {
      if (d && d.occupied && (d.status === 'approval' || d.status === 'error')) {
        set.add(d.slotIndex);
      }
    }
    return set;
  }

  function applyRelayHopOverlay({
    desks,
    urgentBlockedSet,
    deskOverlays,
    passByOverlays,
    visit,
    hopSlot,
    hopProg,
    hopFacingRight,
    carryingDoc,
  }) {
    const hopDesk = desks[hopSlot];
    if (
      urgentBlockedSet.has(hopSlot)
      || (hopDesk?.occupied && (hopDesk.status === 'approval' || hopDesk.status === 'error'))
    ) {
      return;
    }

    const payload = {
      progress: hopProg,
      facingRight: hopFacingRight,
      visitorAvatarId: visit.sourceAvatarId,
      targetSlot: visit.targetSlot,
      visitType: visit.visitType,
      carryingDoc,
    };

    if (hopDesk?.occupied) {
      passByOverlays[hopSlot] = {
        role: 'pass_by',
        ...payload,
      };
    } else {
      deskOverlays[hopSlot] = {
        role: 'relay_walk',
        ...payload,
      };
    }
  }

  function buildReservedArchiveSet() {
    const set = new Set();
    for (const v of activeBySource.values()) {
      set.add(v.targetSlot);
    }
    return set;
  }

  function isTargetDeskBusy(targetSlot) {
    for (const v of activeBySource.values()) {
      if (v.isArchive || v.targetSlot !== targetSlot) continue;
      if (v.phase === 'leaving_home' || v.phase === 'relay_out' || v.phase === 'visiting') {
        return true;
      }
    }
    return false;
  }

  function resolveTargetDesk(desks, sourceDesk, ev, agents = []) {
    const sourceSlot = sourceDesk.slotIndex;
    const desiredTargetId = ev.targetAgentId || null;
    const targetRole = String(ev.targetRole || '').trim().toLowerCase();

    if (desiredTargetId === '__next_subagent__') {
      const childIds = new Set(
        (Array.isArray(agents) ? agents : [])
          .filter((a) => a && a.parentId === ev.agentId)
          .map((a) => a.agentId)
      );
      return desks.find(
        (d) =>
          d &&
          d.occupied &&
          d.slotIndex !== sourceSlot &&
          (childIds.has(d.agentId) || (d.kind === 'subagent' && d.agentId !== ev.agentId))
      ) || null;
    }

    if (desiredTargetId) {
      const byId = desks.find(
        (d) => d && d.occupied && d.agentId === desiredTargetId && d.slotIndex !== sourceSlot
      );
      if (byId) return byId;
    }

    if (targetRole === 'coordinator') {
      const bySwarmLead = desks.find(
        (d) => d && d.occupied && d.slotIndex !== sourceSlot && d.swarmRole === 'coordinator'
      );
      if (bySwarmLead) return bySwarmLead;

      const srcAgent = (Array.isArray(agents) ? agents : []).find((a) => a && a.agentId === ev.agentId);
      const parentId = srcAgent?.parentId || sourceDesk.parentId || null;
      if (parentId) {
        const byParent = desks.find(
          (d) => d && d.occupied && d.agentId === parentId && d.slotIndex !== sourceSlot
        );
        if (byParent) return byParent;
      }
    } else if (targetRole) {
      const byRole = desks.find(
        (d) =>
          d &&
          d.occupied &&
          d.slotIndex !== sourceSlot &&
          (
            (d.role && String(d.role).trim().toLowerCase() === targetRole)
            || (d.displayName && String(d.displayName).trim().toLowerCase() === targetRole)
          )
      );
      if (byRole) return byRole;
    }

    return null;
  }

  function launchResolvedVisit(ev, sourceDesk, targetDesk, desks, now) {
    const sourceSlot = sourceDesk.slotIndex;
    const desiredTargetId = ev.targetAgentId || null;
    const visitType = normalizeVisitType(ev.visitType);

    let targetSlot = null;
    let isArchive = false;
    let targetLabel = '';

    if (targetDesk) {
      targetSlot = targetDesk.slotIndex;
      targetLabel = targetDesk.displayName || `DESK ${targetSlot + 1}`;
    } else {
      const reserved = buildReservedArchiveSet();
      targetSlot = pickArchiveSlot(desks, sourceSlot, reserved);
      if (targetSlot === null) return null;
      isArchive = true;
      const fallbackTag = desiredTargetId && desiredTargetId !== '__next_subagent__'
        ? `DOC-${String(desiredTargetId).slice(0, 4).toUpperCase()}`
        : (ev.targetRole ? String(ev.targetRole).slice(0, 8).toUpperCase() : 'ARCHIVE');
      targetLabel = ev.targetLabel || fallbackTag;
    }

    const blockedSet = buildUrgentBlockedSet(desks);
    const relaySlots = computeRelayPath(sourceSlot, targetSlot, blockedSet);
    const firstStepSlot = relaySlots.length > 0 ? relaySlots[0] : targetSlot;
    const exitFacingRight = isRightwardStep(
      sourceSlot,
      firstStepSlot,
      isRightwardStep(sourceSlot, targetSlot)
    );

    visitSeq += 1;
    const visit = {
      id: `visit-${visitSeq}`,
      sourceAgentId: ev.agentId,
      sourceSlot,
      sourceAvatarId: sourceDesk.avatarId ?? (sourceSlot % 4),
      sourceName: sourceDesk.displayName || sourceDesk.role || 'AGENT',
      targetAgentId: targetDesk?.agentId || desiredTargetId,
      targetRole: ev.targetRole || null,
      targetSlot,
      isArchive,
      targetLabel,
      visitType,
      relaySlots,
      exitFacingRight,
      phase: leaveMs > 0 ? 'leaving_home' : (relaySlots.length > 0 ? 'relay_out' : 'visiting'),
      phaseStartAt: now,
      lastTickAt: now,
      progress: 0,
      holdMs,
    };

    activeBySource.set(ev.agentId, visit);
    return { ...visit };
  }

  function startVisit(ev, desks = [], now = Date.now(), agents = []) {
    if (!ev || !ev.agentId) return null;
    const sourceDesk = desks.find((d) => d && d.occupied && d.agentId === ev.agentId);
    if (!sourceDesk) return null;
    if (sourceDesk.status === 'approval' || sourceDesk.status === 'error') return null;
    const tPhase = sourceDesk.transition?.phase;
    if (tPhase === 'incoming' || tPhase === 'entering' || tPhase === 'leaving') return null;

    const targetDesk = resolveTargetDesk(desks, sourceDesk, ev, agents);
    const desiredTargetId = targetDesk?.agentId || ev.targetAgentId || null;
    const visitType = normalizeVisitType(ev.visitType);

    const existing = activeBySource.get(ev.agentId);
    if (existing) {
      const sameTarget = (targetDesk && existing.targetSlot === targetDesk.slotIndex)
        || (!targetDesk && existing.targetAgentId === desiredTargetId);
      if (
        sameTarget &&
        (existing.phase === 'visiting' || existing.phase === 'relay_out' || existing.phase === 'leaving_home')
      ) {
        if (existing.phase === 'visiting') {
          existing.phaseStartAt = now;
          existing.progress = 0;
        }
        existing.holdMs = Math.max(existing.holdMs, holdMs);
        return { ...existing };
      }
      // Different visit requested while returning or mid-visit -> replace cleanly
      activeBySource.delete(ev.agentId);
    }

    if (targetDesk && isTargetDeskBusy(targetDesk.slotIndex)) {
      const existingQueued = pendingBySource.get(ev.agentId);
      if (existingQueued && existingQueued.targetSlot === targetDesk.slotIndex) {
        return { ...existingQueued, queued: true };
      }
      const queued = {
        ev: { ...ev, targetAgentId: targetDesk.agentId, visitType },
        sourceAgentId: ev.agentId,
        targetSlot: targetDesk.slotIndex,
        targetLabel: targetDesk.displayName || ev.targetLabel || `DESK ${targetDesk.slotIndex + 1}`,
        visitType,
        queuedAt: now,
      };
      pendingBySource.set(ev.agentId, queued);
      return { ...queued, queued: true };
    }

    pendingBySource.delete(ev.agentId);
    return launchResolvedVisit(ev, sourceDesk, targetDesk, desks, now);
  }

  function recordBoardPost(ev, agents = []) {
    if (!ev || !ev.agentId) return null;
    const matched = (Array.isArray(agents) ? agents : []).find((a) => a && a.agentId === ev.agentId);
    lastBoardPoster = {
      agentId: ev.agentId,
      role: ev.role || matched?.role || '',
      displayName: ev.displayName || matched?.displayName || ev.role || '',
      timestamp: ev.timestamp || Date.now(),
    };
    return { ...lastBoardPoster };
  }

  function tryBoardReadVisit(ev, desks = [], now = Date.now(), agents = [], cooldownMs = DEFAULT_BOARD_READ_COOLDOWN_MS) {
    if (!ev || !ev.agentId) return { triggered: false, reason: 'missing_agent' };
    const lastAt = lastBoardReadVisitByAgent.get(ev.agentId) || 0;
    if (lastAt > 0 && now - lastAt < cooldownMs) {
      return { triggered: false, reason: 'cooldown' };
    }
    if (!lastBoardPoster || !lastBoardPoster.agentId || lastBoardPoster.agentId === ev.agentId) {
      return { triggered: false, reason: 'no_poster' };
    }
    const posterDesk = desks.find((d) => d && d.occupied && d.agentId === lastBoardPoster.agentId);
    if (!posterDesk) {
      return { triggered: false, reason: 'poster_absent' };
    }
    const visit = startVisit({
      ...ev,
      visitType: 'fetch',
      targetAgentId: posterDesk.agentId,
      targetLabel: posterDesk.displayName || lastBoardPoster.displayName || 'BOARD',
      reason: 'board_read',
    }, desks, now, agents);
    if (!visit) {
      return { triggered: false, reason: 'visit_skipped' };
    }
    lastBoardReadVisitByAgent.set(ev.agentId, now);
    return { triggered: true, visit };
  }

  function endVisit(sourceAgentId) {
    if (!sourceAgentId) return false;
    pendingBySource.delete(sourceAgentId);
    const v = activeBySource.get(sourceAgentId);
    if (!v) return false;
    if (v.phase === 'visiting' || v.phase === 'relay_out' || v.phase === 'leaving_home') {
      v.phase = v.relaySlots.length > 0 ? 'relay_back' : 'returning_home';
      v.progress = 0;
      return true;
    }
    return false;
  }

  function clear() {
    activeBySource.clear();
    pendingBySource.clear();
    lastBoardReadVisitByAgent.clear();
    lastBoardPoster = null;
    lastOverlaySig = '';
  }

  function sync(desks = [], now = Date.now(), agents = []) {
    const deskOverlays = Array.from({ length: desks.length }, () => null);
    const passByOverlays = Array.from({ length: desks.length }, () => null);
    const urgentBlockedSet = buildUrgentBlockedSet(desks);
    const activeVisits = [];

    for (const [sourceId, v] of activeBySource.entries()) {
      const srcDesk = desks[v.sourceSlot];
      const tgtDesk = desks[v.targetSlot];

      if (
        !srcDesk ||
        !srcDesk.occupied ||
        srcDesk.agentId !== sourceId ||
        srcDesk.status === 'approval' ||
        srcDesk.status === 'error' ||
        srcDesk.transition?.phase === 'leaving'
      ) {
        activeBySource.delete(sourceId);
        continue;
      }

      if (v.isArchive && tgtDesk && tgtDesk.occupied) {
        activeBySource.delete(sourceId);
        continue;
      }

      v.sourceAvatarId = srcDesk.avatarId ?? (v.sourceSlot % 4);
      v.sourceName = srcDesk.displayName || srcDesk.role || v.sourceName;

      const elapsed = v.lastTickAt > 0 ? Math.max(0, now - v.lastTickAt) : 0;
      v.lastTickAt = now;

      let rem = elapsed;
      while (rem > 0 && activeBySource.has(sourceId)) {
        let phaseDur = 0;
        if (v.phase === 'leaving_home') phaseDur = leaveMs;
        else if (v.phase === 'relay_out') phaseDur = v.relaySlots.length * relayMs;
        else if (v.phase === 'visiting') phaseDur = v.holdMs;
        else if (v.phase === 'relay_back') phaseDur = v.relaySlots.length * relayMs;
        else if (v.phase === 'returning_home') phaseDur = returnMs;

        if (phaseDur <= 0) {
          v.progress = 1;
        } else {
          const needed = (1 - v.progress) * phaseDur;
          if (rem < needed) {
            v.progress = clamp01(v.progress + rem / phaseDur);
            rem = 0;
            break;
          }
          rem -= needed;
          v.progress = 1;
        }

        if (v.progress >= 1) {
          if (v.phase === 'leaving_home') {
            v.phase = v.relaySlots.length > 0 ? 'relay_out' : 'visiting';
            v.progress = 0;
          } else if (v.phase === 'relay_out') {
            v.phase = 'visiting';
            v.progress = 0;
          } else if (v.phase === 'visiting') {
            v.phase = v.relaySlots.length > 0 ? 'relay_back' : 'returning_home';
            v.progress = 0;
          } else if (v.phase === 'relay_back') {
            v.phase = 'returning_home';
            v.progress = 0;
          } else if (v.phase === 'returning_home') {
            activeBySource.delete(sourceId);
            break;
          }
        }
      }

      if (!activeBySource.has(sourceId)) continue;

      if (v.phase === 'leaving_home') {
        deskOverlays[v.sourceSlot] = {
          role: 'source_leave',
          progress: v.progress,
          facingRight: v.exitFacingRight,
          visitorAvatarId: v.sourceAvatarId,
          targetSlot: v.targetSlot,
          targetLabel: v.targetLabel,
          visitType: v.visitType,
          isArchive: v.isArchive,
          carryingDoc: v.visitType === 'deliver',
        };
        if (v.isArchive && !deskOverlays[v.targetSlot]) {
          deskOverlays[v.targetSlot] = {
            role: 'archive_standby',
            targetLabel: v.targetLabel,
            visitType: v.visitType,
          };
        }
      } else if (v.phase === 'relay_out') {
        deskOverlays[v.sourceSlot] = {
          role: 'source_away',
          targetSlot: v.targetSlot,
          targetLabel: v.targetLabel,
          visitType: v.visitType,
          isArchive: v.isArchive,
        };
        const seq = [v.sourceSlot, ...v.relaySlots, v.targetSlot];
        const hopCount = v.relaySlots.length;
        const scaled = clamp01(v.progress) * hopCount;
        const hopIdx = Math.min(hopCount - 1, Math.floor(scaled));
        const hopProg = scaled - hopIdx;
        const hopSlot = v.relaySlots[hopIdx];
        const nextSlot = seq[hopIdx + 2] ?? v.targetSlot;
        const hopFacingRight = resolveHopFacingRight(seq[hopIdx], hopSlot, nextSlot, v.exitFacingRight);
        applyRelayHopOverlay({
          desks,
          urgentBlockedSet,
          deskOverlays,
          passByOverlays,
          visit: v,
          hopSlot,
          hopProg,
          hopFacingRight,
          carryingDoc: v.visitType === 'deliver',
        });
        if (v.isArchive && !deskOverlays[v.targetSlot]) {
          deskOverlays[v.targetSlot] = {
            role: 'archive_standby',
            targetLabel: v.targetLabel,
            visitType: v.visitType,
          };
        }
      } else if (v.phase === 'visiting') {
        const prevSlot = v.relaySlots.length > 0 ? v.relaySlots[v.relaySlots.length - 1] : v.sourceSlot;
        const enterFromLeft = (prevSlot % COLS) !== (v.targetSlot % COLS)
          ? (prevSlot % COLS) < (v.targetSlot % COLS)
          : (v.sourceSlot % COLS) < (v.targetSlot % COLS);
        deskOverlays[v.sourceSlot] = {
          role: 'source_away',
          targetSlot: v.targetSlot,
          targetLabel: v.targetLabel,
          visitType: v.visitType,
          isArchive: v.isArchive,
        };
        deskOverlays[v.targetSlot] = {
          role: 'target_visit',
          progress: v.progress,
          enterFromLeft,
          visitorAvatarId: v.sourceAvatarId,
          visitorName: v.sourceName,
          visitType: v.visitType,
          isArchive: v.isArchive,
          targetLabel: v.targetLabel,
          sourceSlot: v.sourceSlot,
        };
      } else if (v.phase === 'relay_back') {
        deskOverlays[v.sourceSlot] = {
          role: 'source_away',
          targetSlot: v.targetSlot,
          targetLabel: v.targetLabel,
          visitType: v.visitType,
          isArchive: v.isArchive,
        };
        const rev = [...v.relaySlots].reverse();
        const seq = [v.targetSlot, ...rev, v.sourceSlot];
        const hopCount = rev.length;
        const scaled = clamp01(v.progress) * hopCount;
        const hopIdx = Math.min(hopCount - 1, Math.floor(scaled));
        const hopProg = scaled - hopIdx;
        const hopSlot = rev[hopIdx];
        const nextSlot = seq[hopIdx + 2] ?? v.sourceSlot;
        const hopFacingRight = resolveHopFacingRight(seq[hopIdx], hopSlot, nextSlot, !v.exitFacingRight);
        applyRelayHopOverlay({
          desks,
          urgentBlockedSet,
          deskOverlays,
          passByOverlays,
          visit: v,
          hopSlot,
          hopProg,
          hopFacingRight,
          carryingDoc: v.visitType === 'fetch',
        });
      } else if (v.phase === 'returning_home') {
        deskOverlays[v.sourceSlot] = {
          role: 'source_return',
          progress: v.progress,
          facingRight: !v.exitFacingRight,
          visitorAvatarId: v.sourceAvatarId,
          targetSlot: v.targetSlot,
          targetLabel: v.targetLabel,
          visitType: v.visitType,
          isArchive: v.isArchive,
          carryingDoc: v.visitType === 'fetch',
        };
      }

      activeVisits.push({
        id: v.id,
        sourceSlot: v.sourceSlot,
        sourceName: v.sourceName,
        targetSlot: v.targetSlot,
        targetLabel: v.targetLabel,
        isArchive: v.isArchive,
        visitType: v.visitType,
        phase: v.phase,
        progress: Number(v.progress.toFixed(3)),
        relaySlots: [...v.relaySlots],
      });
    }

    // Drain FIFO queue for visits whose target desk just freed up
    const queuedList = [];
    for (const [sourceId, q] of pendingBySource.entries()) {
      const srcDesk = desks.find((d) => d && d.occupied && d.agentId === sourceId);
      if (
        !srcDesk ||
        srcDesk.status === 'approval' ||
        srcDesk.status === 'error' ||
        srcDesk.transition?.phase === 'leaving'
      ) {
        pendingBySource.delete(sourceId);
        continue;
      }
      if (activeBySource.has(sourceId)) continue;

      const targetDesk = resolveTargetDesk(desks, srcDesk, q.ev, agents);
      const occupiedSlot = targetDesk ? targetDesk.slotIndex : null;
      if (targetDesk && !isTargetDeskBusy(occupiedSlot)) {
        pendingBySource.delete(sourceId);
        const started = launchResolvedVisit(q.ev, srcDesk, targetDesk, desks, now);
        if (started) {
          deskOverlays[started.sourceSlot] = {
            role: 'source_leave',
            progress: started.progress,
            facingRight: started.exitFacingRight,
            visitorAvatarId: started.sourceAvatarId,
            targetSlot: started.targetSlot,
            targetLabel: started.targetLabel,
            visitType: started.visitType,
            isArchive: started.isArchive,
            carryingDoc: started.visitType === 'deliver',
          };
          activeVisits.push({
            id: started.id,
            sourceSlot: started.sourceSlot,
            sourceName: started.sourceName,
            targetSlot: started.targetSlot,
            targetLabel: started.targetLabel,
            isArchive: started.isArchive,
            visitType: started.visitType,
            phase: started.phase,
            progress: 0,
            relaySlots: [...started.relaySlots],
          });
          continue;
        }
      } else if (!targetDesk && q.ev.targetAgentId) {
        // Target left before handoff -> drop queue cleanly
        pendingBySource.delete(sourceId);
        continue;
      }

      if (!deskOverlays[srcDesk.slotIndex]) {
        deskOverlays[srcDesk.slotIndex] = {
          role: 'source_queued',
          targetSlot: occupiedSlot ?? q.targetSlot,
          targetLabel: targetDesk?.displayName || q.targetLabel,
          visitType: q.visitType,
        };
      }
      queuedList.push({
        sourceAgentId: sourceId,
        sourceSlot: srcDesk.slotIndex,
        targetSlot: occupiedSlot ?? q.targetSlot,
        targetLabel: targetDesk?.displayName || q.targetLabel,
        visitType: q.visitType,
      });
    }

    const passBySigs = [];
    let hasPassBy = false;
    for (let slot = 0; slot < passByOverlays.length; slot += 1) {
      const pb = passByOverlays[slot];
      if (!pb) continue;
      hasPassBy = true;
      passBySigs.push(`pb:${slot}:${Math.floor(pb.progress * 8)}:${pb.facingRight ? 1 : 0}:${pb.carryingDoc ? 1 : 0}`);
    }

    const sig = [
      ...activeVisits.map((a) => `${a.id}:${a.phase}:${Math.floor(a.progress * 16)}:${a.targetSlot}`),
      ...queuedList.map((q) => `q:${q.sourceSlot}:${q.targetSlot}:${q.visitType}`),
      ...passBySigs,
    ].join('|');
    const changed = sig !== lastOverlaySig;
    lastOverlaySig = sig;

    return {
      changed,
      hasActiveVisits: activeVisits.length > 0 || queuedList.length > 0 || hasPassBy,
      deskOverlays,
      passByOverlays,
      activeVisits,
      queuedVisits: queuedList,
    };
  }

  return {
    startVisit,
    endVisit,
    recordBoardPost,
    tryBoardReadVisit,
    clear,
    sync,
    getActiveCount: () => activeBySource.size,
    getQueuedCount: () => pendingBySource.size,
  };
}
