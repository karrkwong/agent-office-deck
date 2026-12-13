import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeEmptyRelayPath,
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
