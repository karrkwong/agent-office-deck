import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createLoungeEngine,
  LOUNGE_SPOTS,
  DOOR_X,
  DEFAULT_WALK_DURATION_MS,
  DEFAULT_DESK_TRANSITION_MS,
} from '../core/lounge-engine.mjs';
import { SeatManager } from '../core/seat-manager.mjs';

function makeDesks(occupiedMap = {}) {
  return Array.from({ length: 10 }, (_, idx) => {
    const info = occupiedMap[idx];
    if (!info) {
      return {
        slotIndex: idx,
        occupied: false,
        pinned: false,
        status: 'idle',
        avatarId: idx % 8,
        displayName: '',
        source: null,
      };
    }
    return {
      slotIndex: idx,
      occupied: true,
      pinned: false,
      status: info.status || 'working',
      avatarId: info.avatarId ?? (idx % 8),
      displayName: info.displayName || `Bot-${idx}`,
      source: info.source || 'antigravity',
    };
  });
}

test('full bidirectional commute lifecycle: in_lounge -> walking_out -> entering_desk -> at_desk -> leaving_desk -> walking_in -> in_lounge', () => {
  const engine = createLoungeEngine({
    slotCount: 10,
    walkDurationMs: 600,
    deskTransitionMs: 300,
  });

  // t=1000: all idle -> all 10 chilling in lounge
  let res = engine.sync(makeDesks(), 1000);
  assert.equal(res.loungeState.loungeCount, 10);
  assert.equal(res.loungeState.deskCount, 0);
  assert.equal(res.loungeState.doorOpen, false);
  assert.equal(res.loungeState.employees[0].phase, 'in_lounge');
  assert.equal(res.loungeState.employees[0].x, LOUNGE_SPOTS[0].x);
  assert.equal(res.deskTransitions[0].phase, 'empty');

  // t=1100: slot 0 gets a working task -> starts walking_out, desk shows incoming
  const workingDesks = makeDesks({ 0: { status: 'working', displayName: 'Nova' } });
  res = engine.sync(workingDesks, 1100);
  assert.equal(res.loungeState.employees[0].phase, 'walking_out');
  assert.equal(res.loungeState.employees[0].presentInLounge, true);
  assert.equal(res.loungeState.employees[0].workingIntent, true);
  assert.equal(res.deskTransitions[0].phase, 'incoming');

  // t=1550: 450ms/600ms = 75% walked -> near door, door open in 'out' mode
  res = engine.sync(workingDesks, 1550);
  assert.equal(res.loungeState.employees[0].phase, 'walking_out');
  assert.ok(res.loungeState.employees[0].x > LOUNGE_SPOTS[0].x);
  assert.ok(res.loungeState.employees[0].x <= DOOR_X);
  assert.equal(res.loungeState.doorOpen, true);
  assert.equal(res.loungeState.doorMode, 'out');

  // t=1720: walk finishes (>600ms) -> entering_desk (absent from lounge, sliding onto desk)
  res = engine.sync(workingDesks, 1720);
  assert.equal(res.loungeState.employees[0].phase, 'entering_desk');
  assert.equal(res.loungeState.employees[0].presentInLounge, false);
  assert.equal(res.deskTransitions[0].phase, 'entering');

  // t=2050: deskTransitionMs (300ms) elapsed -> at_desk / seated
  res = engine.sync(workingDesks, 2050);
  assert.equal(res.loungeState.employees[0].phase, 'at_desk');
  assert.equal(res.loungeState.deskCount, 1);
  assert.equal(res.loungeState.loungeCount, 9);
  assert.equal(res.deskTransitions[0].phase, 'seated');

  // t=2500: task finished/dismissed -> leaving_desk retains prevSlot for smooth exit fade
  const emptyDesks = makeDesks();
  res = engine.sync(emptyDesks, 2500);
  assert.equal(res.loungeState.employees[0].phase, 'leaving_desk');
  assert.equal(res.deskTransitions[0].phase, 'leaving');
  assert.equal(res.deskTransitions[0].prevSlot?.displayName, 'Nova');

  // t=2820: leaving_desk finishes -> walking_in back from door into lounge
  res = engine.sync(emptyDesks, 2820);
  assert.equal(res.loungeState.employees[0].phase, 'walking_in');
  assert.equal(res.loungeState.employees[0].presentInLounge, true);
  assert.equal(res.loungeState.doorMode, 'in');
  assert.equal(res.deskTransitions[0].phase, 'empty');

  // t=3450: walking_in finishes -> back in_lounge at home spot
  res = engine.sync(emptyDesks, 3450);
  assert.equal(res.loungeState.employees[0].phase, 'in_lounge');
  assert.equal(res.loungeState.employees[0].x, LOUNGE_SPOTS[0].x);
  assert.equal(res.loungeState.employees[0].y, LOUNGE_SPOTS[0].y);
  assert.equal(res.loungeState.loungeCount, 10);
  assert.equal(res.loungeState.doorOpen, false);
});

test('default commute timings are 1.5s walk and 1.2s desk transition', () => {
  assert.equal(DEFAULT_WALK_DURATION_MS, 1500);
  assert.equal(DEFAULT_DESK_TRANSITION_MS, 1200);
});

test('approval fast-tracks directly to desk entry and 10/10 busy empties lounge', () => {
  const engine = createLoungeEngine({
    slotCount: 10,
    walkDurationMs: 800,
    deskTransitionMs: 200,
  });

  engine.sync(makeDesks(), 1000);

  // Urgent approval skips walking_out delay
  let res = engine.sync(makeDesks({ 3: { status: 'approval', displayName: 'Urgent' } }), 1100);
  assert.equal(res.loungeState.employees[3].phase, 'entering_desk');
  assert.equal(res.deskTransitions[3].phase, 'entering');

  // All 10 slots active -> lounge eventually empties completely (0 employees present)
  const allBusy = {};
  for (let i = 0; i < 10; i += 1) {
    allBusy[i] = { status: 'working' };
  }
  engine.sync(makeDesks(allBusy), 2000);
  res = engine.sync(makeDesks(allBusy), 3500);
  assert.equal(res.loungeState.loungeCount, 0);
  assert.equal(res.loungeState.deskCount, 10);
  assert.equal(res.loungeState.employees.every((e) => !e.presentInLounge), true);
});

test('SeatManager and LoungeEngine preserve consistent i % 4 persona identity across idle and working slots', () => {
  const seatManager = new SeatManager({ config: { pinnedDesks: [] } });
  const engine = createLoungeEngine();

  // Idle seats + idle break room
  const idleSnap = seatManager.buildSnapshot([]);
  const idleLounge = engine.sync(idleSnap.desks, 1000);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(idleSnap.desks[i].avatarId, i % 4);
    assert.equal(idleLounge.loungeState.employees[i].avatarId, i % 4);
  }

  // Occupied seats even with arbitrary hashed agent.avatarId values stay locked to slot % 4
  const agents = Array.from({ length: 10 }, (_, i) => ({
    agentId: `agy-${i}`,
    source: 'antigravity',
    kind: 'main',
    role: `Worker-${i}`,
    displayName: `Bot-${i}`,
    status: 'working',
    avatarId: (i + 3) % 8,
    updatedAt: 2000,
  }));
  const busySnap = seatManager.buildSnapshot(agents);
  const busyLounge = engine.sync(busySnap.desks, 2000);
  for (let i = 0; i < 10; i += 1) {
    assert.equal(busySnap.desks[i].avatarId, i % 4);
    assert.equal(busyLounge.loungeState.employees[i].avatarId, i % 4);
  }
});

test('camera controller patrols across zones, cycles manually, and auto-tracks commuters', () => {
  const engine = createLoungeEngine({
    slotCount: 10,
    walkDurationMs: 1200,
    deskTransitionMs: 400,
  });

  // Initial idle tick starts in CAFE zone at camX = 0
  const idleDesks = makeDesks();
  let res = engine.sync(idleDesks, 1000);
  assert.equal(res.loungeState.camera.mode, 'patrol');
  assert.equal(res.loungeState.camera.x, 0);
  assert.equal(res.loungeState.camera.zoneLabel, 'CAFE');

  // Step smoothly through idle patrol to SOFA (~13s elapsed -> t = 12000 inside 9.5..16.5s hold)
  for (let t = 1200; t <= 13000; t += 200) {
    res = engine.sync(idleDesks, t);
  }
  assert.equal(res.loungeState.camera.mode, 'patrol');
  assert.equal(res.loungeState.camera.zoneLabel, 'SOFA');
  assert.ok(res.loungeState.camera.x >= 170 && res.loungeState.camera.x <= 190);

  // Manual cycle advances SOFA (1) -> PLAY (2) -> CAFE (0) -> SOFA (1)
  // Note: first cycleCamera() moves manualZoneIdx from 0 -> 1 (SOFA), second -> 2 (PLAY), third -> 0 (CAFE)
  const c1 = engine.cycleCamera(13100);
  assert.equal(c1.zoneLabel, 'SOFA');
  res = engine.sync(idleDesks, 13200);
  assert.equal(res.loungeState.camera.mode, 'manual');

  const c2 = engine.cycleCamera(13300);
  assert.equal(c2.zoneLabel, 'PLAY');
  for (let t = 13500; t <= 15500; t += 200) {
    res = engine.sync(idleDesks, t);
  }
  assert.equal(res.loungeState.camera.mode, 'manual');
  assert.equal(res.loungeState.camera.zoneLabel, 'PLAY');
  assert.ok(res.loungeState.camera.x > 300);

  const c3 = engine.cycleCamera(15600);
  assert.equal(c3.zoneLabel, 'CAFE');

  // Working task overrides manual/patrol -> auto-tracks walking_out employee toward door
  const workDesks = makeDesks({ 8: { status: 'working', displayName: 'ArcadeBot' } });
  res = engine.sync(workDesks, 15700);
  assert.equal(res.loungeState.camera.mode, 'tracking');
  assert.equal(res.loungeState.camera.focusSlot, 8);
  res = engine.sync(workDesks, 16300);
  assert.equal(res.loungeState.camera.mode, 'tracking');
  assert.ok(res.loungeState.camera.targetX > 300);
});
