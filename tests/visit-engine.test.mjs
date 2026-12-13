import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_BOARD_READ_COOLDOWN_MS,
  DEFAULT_VISIT_RELAY_MS,
  computeEmptyRelayPath,
  computeRelayPath,
  createVisitEngine,
} from '../core/visit-engine.mjs';

function makeDesks(occupiedMap = {}) {
  return Array.from({ length: 10 }, (_, idx) => {
    const info = occupiedMap[idx];
    if (!info) {
      return {
        slotIndex: idx,
        occupied: false,
        pinned: false,
        status: 'idle',
        avatarId: idx % 4,
        displayName: '',
        agentId: null,
        transition: { phase: 'empty', progress: 0 },
      };
    }
    return {
      slotIndex: idx,
      occupied: true,
      pinned: false,
      agentId: info.agentId || `agent-${idx}`,
      kind: info.kind || 'main',
      parentId: info.parentId || null,
      role: info.role || '',
      swarmRole: info.swarmRole || null,
      status: info.status || 'working',
      avatarId: info.avatarId ?? (idx % 4),
      displayName: info.displayName || `Bot-${idx}`,
      transition: info.transition || { phase: 'seated', progress: 1 },
    };
  });
}

test('computeEmptyRelayPath walks empty intermediate keys and skips occupied desks', () => {
  // 0 -> 3 with 1 and 2 empty
  assert.deepEqual(computeEmptyRelayPath(0, 3, new Set([0, 3])), [1, 2]);

  // 0 -> 3 with desk 1 occupied -> skips desk 1, walks desk 2 only
  assert.deepEqual(computeEmptyRelayPath(0, 3, new Set([0, 1, 3])), [2]);

  // Adjacent 0 -> 1 has no intermediate keys
  assert.deepEqual(computeEmptyRelayPath(0, 1, new Set([0, 1])), []);

  // Cross-row 0 -> 7 (col 0->2 along row 0, then row 0->1 at col 2) -> [1, 2]
  assert.deepEqual(computeEmptyRelayPath(0, 7, new Set([0, 7])), [1, 2]);
});

test('full 5-phase cross-desk visit lifecycle with empty corridor relay and return doc', () => {
  const engine = createVisitEngine({
    leaveMs: 400,
    relayMs: 300,
    holdMs: 800,
    returnMs: 400,
  });

  const desks = makeDesks({
    0: { agentId: 'a0', displayName: 'Main' },
    3: { agentId: 'a3', displayName: 'Helper' },
  });

  // t=1000: start fetch visit from desk 0 -> desk 3 (relays across empty desks 1, 2)
  const v = engine.startVisit({ agentId: 'a0', targetAgentId: 'a3', visitType: 'fetch' }, desks, 1000);
  assert.ok(v);
  assert.equal(v.sourceSlot, 0);
  assert.equal(v.targetSlot, 3);
  assert.equal(v.isArchive, false);
  assert.deepEqual(v.relaySlots, [1, 2]);

  // t=1200: halfway leaving desk 0
  let res = engine.sync(desks, 1200);
  assert.equal(res.hasActiveVisits, true);
  assert.equal(res.deskOverlays[0]?.role, 'source_leave');
  assert.equal(res.deskOverlays[0]?.facingRight, true);

  // t=1550: walking across first empty corridor key (desk 1)
  res = engine.sync(desks, 1550);
  assert.equal(res.deskOverlays[0]?.role, 'source_away');
  assert.equal(res.deskOverlays[1]?.role, 'relay_walk');
  assert.equal(res.deskOverlays[1]?.carryingDoc, false);

  // t=1850: walking across second empty corridor key (desk 2)
  res = engine.sync(desks, 1850);
  assert.equal(res.deskOverlays[2]?.role, 'relay_walk');

  // t=2200: visiting target desk 3 (fetching doc)
  res = engine.sync(desks, 2200);
  assert.equal(res.deskOverlays[3]?.role, 'target_visit');
  assert.equal(res.deskOverlays[3]?.visitType, 'fetch');

  // t=2950: walking back with document folder across desk 2
  res = engine.sync(desks, 2950);
  assert.equal(res.deskOverlays[2]?.role, 'relay_walk');
  assert.equal(res.deskOverlays[2]?.facingRight, false);
  assert.equal(res.deskOverlays[2]?.carryingDoc, true);

  // t=3600: returning home onto desk 0 carrying doc
  res = engine.sync(desks, 3600);
  assert.equal(res.deskOverlays[0]?.role, 'source_return');
  assert.equal(res.deskOverlays[0]?.carryingDoc, true);

  // t=4100: visit complete -> overlays cleared
  res = engine.sync(desks, 4100);
  assert.equal(res.hasActiveVisits, false);
  assert.equal(res.deskOverlays[0], null);
  assert.equal(res.deskOverlays[3], null);
});

test('unseated historical conversation uses empty archive desk fallback (Option 1A)', () => {
  const engine = createVisitEngine({ leaveMs: 200, relayMs: 200, holdMs: 400, returnMs: 200 });
  const desks = makeDesks({
    0: { agentId: 'a0', displayName: 'Main' },
  });

  const v = engine.startVisit(
    {
      agentId: 'a0',
      targetAgentId: 'deadbeef-1111-2222-3333-444444444444',
      visitType: 'fetch',
      targetLabel: 'AGY-DEAD',
    },
    desks,
    1000
  );
  assert.ok(v);
  assert.equal(v.isArchive, true);
  assert.equal(v.targetSlot, 2); // Prefers same row distance 2 empty slot with empty corridor relay
  assert.deepEqual(v.relaySlots, [1]);

  let res = engine.sync(desks, 1100);
  assert.equal(res.deskOverlays[2]?.role, 'archive_standby');

  res = engine.sync(desks, 1550);
  assert.equal(res.deskOverlays[2]?.role, 'target_visit');
  assert.equal(res.deskOverlays[2]?.isArchive, true);
  assert.equal(res.deskOverlays[2]?.targetLabel, 'AGY-DEAD');
});

test('urgent approval on source desk cancels active visit immediately', () => {
  const engine = createVisitEngine({ leaveMs: 200, relayMs: 200, holdMs: 1000, returnMs: 200 });
  const desks = makeDesks({
    0: { agentId: 'a0', status: 'working' },
    1: { agentId: 'a1', status: 'working' },
  });

  engine.startVisit({ agentId: 'a0', targetAgentId: 'a1', visitType: 'chat' }, desks, 1000);
  let res = engine.sync(desks, 1100);
  assert.equal(res.hasActiveVisits, true);

  desks[0].status = 'approval';
  res = engine.sync(desks, 1200);
  assert.equal(res.hasActiveVisits, false);
  assert.equal(res.deskOverlays[0], null);
  assert.equal(res.deskOverlays[1], null);
});

test('target_visit sets enterFromLeft based on arrival direction', () => {
  const engine = createVisitEngine({ leaveMs: 100, relayMs: 100, holdMs: 500, returnMs: 100 });
  const desks = makeDesks({
    0: { agentId: 'a0', displayName: 'LeftBot' },
    3: { agentId: 'a3', displayName: 'RightBot' },
  });

  // 0 -> 3 arrives from left edge -> enterFromLeft = true
  engine.startVisit({ agentId: 'a0', targetAgentId: 'a3', visitType: 'chat' }, desks, 1000);
  let res = engine.sync(desks, 1350);
  assert.equal(res.deskOverlays[3]?.role, 'target_visit');
  assert.equal(res.deskOverlays[3]?.enterFromLeft, true);

  engine.clear();

  // 3 -> 0 arrives from right edge -> enterFromLeft = false
  engine.startVisit({ agentId: 'a3', targetAgentId: 'a0', visitType: 'chat' }, desks, 2000);
  res = engine.sync(desks, 2350);
  assert.equal(res.deskOverlays[0]?.role, 'target_visit');
  assert.equal(res.deskOverlays[0]?.enterFromLeft, false);
});

test('deliver visit carries doc outbound, hands off on target desk, returns empty-handed', () => {
  const engine = createVisitEngine({ leaveMs: 400, relayMs: 400, holdMs: 800, returnMs: 400 });
  const desks = makeDesks({
    0: { agentId: 'lead', displayName: 'Lead', swarmRole: 'coordinator' },
    3: { agentId: 'w1', displayName: 'worker-1', role: 'worker-1', swarmRole: 'worker', status: 'done' },
  });

  const v = engine.startVisit(
    { agentId: 'w1', targetRole: 'coordinator', visitType: 'deliver', targetLabel: 'LEAD' },
    desks,
    1000
  );
  assert.ok(v);
  assert.equal(v.targetSlot, 0);
  assert.equal(v.visitType, 'deliver');
  assert.deepEqual(v.relaySlots, [2, 1]);

  // leaving_home -> carries doc outbound
  let res = engine.sync(desks, 1200);
  assert.equal(res.deskOverlays[3]?.role, 'source_leave');
  assert.equal(res.deskOverlays[3]?.carryingDoc, true);

  // relay_out -> carries doc outbound
  res = engine.sync(desks, 1600);
  assert.equal(res.deskOverlays[2]?.role, 'relay_walk');
  assert.equal(res.deskOverlays[2]?.carryingDoc, true);

  // visiting -> target_visit deliver at desk 0
  res = engine.sync(desks, 2300);
  assert.equal(res.deskOverlays[0]?.role, 'target_visit');
  assert.equal(res.deskOverlays[0]?.visitType, 'deliver');

  // relay_back -> empty-handed after handing off folder
  res = engine.sync(desks, 3100);
  assert.equal(res.deskOverlays[1]?.role, 'relay_walk');
  assert.equal(res.deskOverlays[1]?.carryingDoc, false);

  // returning_home -> empty-handed
  res = engine.sync(desks, 3900);
  assert.equal(res.deskOverlays[3]?.role, 'source_return');
  assert.equal(res.deskOverlays[3]?.carryingDoc, false);
});

test('busy target desk queues concurrent workers FIFO (source_queued) and drains when free', () => {
  const engine = createVisitEngine({ leaveMs: 200, relayMs: 0, holdMs: 600, returnMs: 200 });
  const desks = makeDesks({
    0: { agentId: 'lead', displayName: 'Lead', swarmRole: 'coordinator' },
    1: { agentId: 'w1', displayName: 'worker-1', role: 'worker-1', swarmRole: 'worker' },
    2: { agentId: 'w2', displayName: 'worker-2', role: 'worker-2', swarmRole: 'worker' },
    3: { agentId: 'w3', displayName: 'worker-3', role: 'worker-3', swarmRole: 'worker' },
  });

  const v1 = engine.startVisit({ agentId: 'w1', targetAgentId: 'lead', visitType: 'deliver' }, desks, 1000);
  const q2 = engine.startVisit({ agentId: 'w2', targetAgentId: 'lead', visitType: 'deliver' }, desks, 1010);
  const q3 = engine.startVisit({ agentId: 'w3', targetAgentId: 'lead', visitType: 'deliver' }, desks, 1020);
  assert.equal(v1.phase, 'leaving_home');
  assert.equal(q2.queued, true);
  assert.equal(q3.queued, true);

  // While w1 is visiting lead, w2 & w3 display source_queued on desks 2 & 3
  let res = engine.sync(desks, 1500);
  assert.equal(res.deskOverlays[0]?.role, 'target_visit');
  assert.equal(res.deskOverlays[2]?.role, 'source_queued');
  assert.equal(res.deskOverlays[3]?.role, 'source_queued');
  assert.equal(engine.getQueuedCount(), 2);

  // At t=1850, w1 finishes visiting (enters returning_home) -> w2 dequeues FIFO, w3 stays queued
  res = engine.sync(desks, 1850);
  assert.equal(res.deskOverlays[1]?.role, 'source_return');
  assert.equal(res.deskOverlays[2]?.role, 'source_leave');
  assert.equal(res.deskOverlays[3]?.role, 'source_queued');
  assert.equal(engine.getQueuedCount(), 1);
});

test('read_board visit fetches last poster with 15s per-agent cooldown', () => {
  const engine = createVisitEngine({ leaveMs: 100, relayMs: 0, holdMs: 400, returnMs: 100 });
  const desks = makeDesks({
    0: { agentId: 'w1', displayName: 'worker-1', role: 'worker-1' },
    2: { agentId: 'w2', displayName: 'worker-2', role: 'worker-2' },
  });

  engine.recordBoardPost({ agentId: 'w1', role: 'worker-1', displayName: 'worker-1', timestamp: 1000 });
  const first = engine.tryBoardReadVisit({ agentId: 'w2', timestamp: 1500 }, desks, 1500);
  assert.equal(first.triggered, true);
  assert.equal(first.visit?.targetSlot, 0);
  assert.equal(first.visit?.visitType, 'fetch');

  // Within 15s cooldown -> blocked
  const second = engine.tryBoardReadVisit(
    { agentId: 'w2', timestamp: 1500 + DEFAULT_BOARD_READ_COOLDOWN_MS - 100 },
    desks,
    1500 + DEFAULT_BOARD_READ_COOLDOWN_MS - 100
  );
  assert.equal(second.triggered, false);
  assert.equal(second.reason, 'cooldown');

  // After 15s cooldown -> allowed again
  const third = engine.tryBoardReadVisit(
    { agentId: 'w2', timestamp: 1500 + DEFAULT_BOARD_READ_COOLDOWN_MS },
    desks,
    1500 + DEFAULT_BOARD_READ_COOLDOWN_MS
  );
  assert.equal(third.triggered, true);
});

test('computeRelayPath walks across occupied normal intermediate slots while skipping approval/error slots', () => {
  assert.equal(DEFAULT_VISIT_RELAY_MS, 450);

  // Normal occupied desks are NOT in blockedSet, so 0 -> 3 walks [1, 2]
  assert.deepEqual(computeRelayPath(0, 3, new Set()), [1, 2]);

  // Only urgent approval/error slot 1 in blockedSet -> skips 1, keeps normal occupied slot 2
  assert.deepEqual(computeRelayPath(0, 3, new Set([1])), [2]);

  // Reverse direction 3 -> 0 with urgent slot 2 blocked -> skips 2, keeps slot 1
  assert.deepEqual(computeRelayPath(3, 0, new Set([2])), [1]);

  // Cross-row 0 -> 7 with slot 1 blocked -> skips 1, walks slot 2
  assert.deepEqual(computeRelayPath(0, 7, new Set([1])), [2]);
});

test('swarm deliver from worker-3 (desk 3) to Lead (desk 0) emits passByOverlays[2] without overwriting source_queued', () => {
  const engine = createVisitEngine({ leaveMs: 200, relayMs: 400, holdMs: 600, returnMs: 200 });
  const desks = makeDesks({
    0: { agentId: 'lead', displayName: 'Lead', swarmRole: 'coordinator', status: 'working' },
    1: { agentId: 'w1', displayName: 'worker-1', role: 'worker-1', swarmRole: 'worker', status: 'working' },
    2: { agentId: 'w2', displayName: 'worker-2', role: 'worker-2', swarmRole: 'worker', status: 'done' },
    3: { agentId: 'w3', displayName: 'worker-3', role: 'worker-3', swarmRole: 'worker', status: 'done' },
  });

  // w3 launches first to Lead (desk 0); w2 queues behind w3 on desk 2 (source_queued)
  const v3 = engine.startVisit({ agentId: 'w3', targetAgentId: 'lead', visitType: 'deliver', targetLabel: 'LEAD' }, desks, 1000);
  const q2 = engine.startVisit({ agentId: 'w2', targetAgentId: 'lead', visitType: 'deliver', targetLabel: 'LEAD' }, desks, 1010);
  assert.equal(v3.phase, 'leaving_home');
  assert.deepEqual(v3.relaySlots, [2, 1]);
  assert.equal(v3.exitFacingRight, false);
  assert.equal(q2.queued, true);

  // t=1300: w3 is in relay_out hop 0 across occupied queued desk 2 -> emits passByOverlays[2] without overwriting source_queued
  let res = engine.sync(desks, 1300);
  assert.equal(res.hasActiveVisits, true);
  assert.equal(res.deskOverlays[3]?.role, 'source_away');
  assert.equal(res.deskOverlays[2]?.role, 'source_queued');
  assert.equal(res.passByOverlays[2]?.role, 'pass_by');
  assert.equal(res.passByOverlays[2]?.facingRight, false);
  assert.equal(res.passByOverlays[2]?.carryingDoc, true);
  assert.equal(res.passByOverlays[2]?.visitType, 'deliver');
  assert.equal(res.passByOverlays[2]?.targetSlot, 0);
  assert.equal(res.passByOverlays[1], null);

  // t=1700: w3 is in relay_out hop 1 across occupied desk 1 -> emits passByOverlays[1], deskOverlays[2] still source_queued
  res = engine.sync(desks, 1700);
  assert.equal(res.deskOverlays[2]?.role, 'source_queued');
  assert.equal(res.passByOverlays[2], null);
  assert.equal(res.passByOverlays[1]?.role, 'pass_by');
  assert.equal(res.passByOverlays[1]?.facingRight, false);
  assert.equal(res.passByOverlays[1]?.carryingDoc, true);
  assert.equal(res.deskOverlays[1], null);

  // t=2800: w3 is in relay_back hop 0 across occupied desk 1 (empty-handed after deliver)
  res = engine.sync(desks, 2800);
  assert.equal(res.passByOverlays[1]?.role, 'pass_by');
  assert.equal(res.passByOverlays[1]?.facingRight, true);
  assert.equal(res.passByOverlays[1]?.carryingDoc, false);
});

test('urgent approval or error on intermediate occupied desk never gets passByOverlay painted on it', () => {
  const engine = createVisitEngine({ leaveMs: 200, relayMs: 400, holdMs: 600, returnMs: 200 });

  // Case 1: Desk 1 has approval and Desk 2 has error at visit start -> skipped from relaySlots entirely
  const desksAtStart = makeDesks({
    0: { agentId: 'lead', displayName: 'Lead', swarmRole: 'coordinator', status: 'working' },
    1: { agentId: 'w1', displayName: 'worker-1', status: 'approval' },
    2: { agentId: 'w2', displayName: 'worker-2', status: 'error' },
    3: { agentId: 'w3', displayName: 'worker-3', status: 'done' },
  });

  const vSkipped = engine.startVisit({ agentId: 'w3', targetAgentId: 'lead', visitType: 'deliver' }, desksAtStart, 1000);
  assert.deepEqual(vSkipped.relaySlots, []);

  // Case 2: Desk 2 is normal at start (included in relaySlots), then transitions to approval/error mid-walk
  engine.clear();
  const desksDynamic = makeDesks({
    0: { agentId: 'lead', displayName: 'Lead', swarmRole: 'coordinator', status: 'working' },
    1: { agentId: 'w1', displayName: 'worker-1', status: 'working' },
    2: { agentId: 'w2', displayName: 'worker-2', status: 'working' },
    3: { agentId: 'w3', displayName: 'worker-3', status: 'done' },
  });

  const vDyn = engine.startVisit({ agentId: 'w3', targetAgentId: 'lead', visitType: 'deliver' }, desksDynamic, 2000);
  assert.deepEqual(vDyn.relaySlots, [2, 1]);

  // Mid-walk: desk 2 hits approval -> no passByOverlays[2] or deskOverlays[2]
  desksDynamic[2].status = 'approval';
  let res = engine.sync(desksDynamic, 2300);
  assert.equal(res.passByOverlays[2], null);
  assert.equal(res.deskOverlays[2], null);

  // Mid-walk: desk 1 hits error -> no passByOverlays[1] or deskOverlays[1]
  desksDynamic[1].status = 'error';
  res = engine.sync(desksDynamic, 2700);
  assert.equal(res.passByOverlays[1], null);
  assert.equal(res.deskOverlays[1], null);

  // Return trip: desk 1 error and desk 2 approval still never receive passByOverlay
  res = engine.sync(desksDynamic, 3800);
  assert.equal(res.passByOverlays[1], null);
  assert.equal(res.deskOverlays[1], null);
  res = engine.sync(desksDynamic, 4200);
  assert.equal(res.passByOverlays[2], null);
  assert.equal(res.deskOverlays[2], null);
});
