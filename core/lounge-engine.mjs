/**
 * Bidirectional commute state machine for the D200X Break Room (3_2) and 10 Desks.
 *
 * Per-slot lifecycle (Option B - smooth exit & entry across rooms):
 *   in_lounge -> walking_out -> entering_desk -> at_desk -> leaving_desk -> walking_in -> in_lounge
 */
import { DESKS_PER_PAGE } from './protocol.mjs';

export const LOUNGE_WORLD_WIDTH = 820;
export const LOUNGE_VIEWPORT_WIDTH = 458;
export const MAX_CAM_X = LOUNGE_WORLD_WIDTH - LOUNGE_VIEWPORT_WIDTH;

export const CORRIDOR_Y = 186;
export const DOOR_X = 774;
export const DOOR_Y = 172;

export const DEFAULT_WALK_DURATION_MS = 1500;
export const DEFAULT_DESK_TRANSITION_MS = 1200;

export const CAMERA_ZONES = Object.freeze([
  Object.freeze({ id: 'cafe', label: 'CAFE', x: 0 }),
  Object.freeze({ id: 'sofa', label: 'SOFA', x: 180 }),
  Object.freeze({ id: 'door', label: 'PLAY', x: MAX_CAM_X }),
]);

export const LOUNGE_SPOTS = Object.freeze([
  Object.freeze({ slot: 0, activity: 'coffee_machine', x: 130, y: 176, defaultFacing: 'left' }),
  Object.freeze({ slot: 1, activity: 'bar_tea', x: 194, y: 162, defaultFacing: 'left' }),
  Object.freeze({ slot: 2, activity: 'water_cooler', x: 62, y: 184, defaultFacing: 'left' }),
  Object.freeze({ slot: 3, activity: 'chat_left', x: 264, y: 146, defaultFacing: 'right' }),
  Object.freeze({ slot: 4, activity: 'chat_right', x: 344, y: 146, defaultFacing: 'left' }),
  Object.freeze({ slot: 5, activity: 'donut_phone', x: 298, y: 180, defaultFacing: 'right' }),
  Object.freeze({ slot: 6, activity: 'sofa_nap', x: 428, y: 118, defaultFacing: 'right' }),
  Object.freeze({ slot: 7, activity: 'sofa_cat', x: 472, y: 112, defaultFacing: 'right' }),
  Object.freeze({ slot: 8, activity: 'arcade', x: 598, y: 162, defaultFacing: 'left' }),
  Object.freeze({ slot: 9, activity: 'treadmill', x: 660, y: 146, defaultFacing: 'left' }),
]);

function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Piecewise linear walk path between home spot and right-side exit door via corridor.
 */
function interpolateWalkPath(homeX, homeY, progress, direction) {
  const pts =
    direction === 'out'
      ? [
          { x: homeX, y: homeY },
          { x: homeX, y: CORRIDOR_Y },
          { x: DOOR_X, y: CORRIDOR_Y },
          { x: DOOR_X, y: DOOR_Y },
        ]
      : [
          { x: DOOR_X, y: DOOR_Y },
          { x: DOOR_X, y: CORRIDOR_Y },
          { x: homeX, y: CORRIDOR_Y },
          { x: homeX, y: homeY },
        ];

  const segLens = [];
  let totalLen = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const dx = pts[i + 1].x - pts[i].x;
    const dy = pts[i + 1].y - pts[i].y;
    const len = Math.hypot(dx, dy);
    segLens.push(len);
    totalLen += len;
  }

  if (totalLen <= 0) {
    return { x: homeX, y: homeY, facing: direction === 'out' ? 'right' : 'left' };
  }

  let targetDist = clamp01(progress) * totalLen;
  for (let i = 0; i < segLens.length; i += 1) {
    const seg = segLens[i];
    if (targetDist <= seg || i === segLens.length - 1) {
      const t = seg > 0 ? clamp01(targetDist / seg) : 1;
      const a = pts[i];
      const b = pts[i + 1];
      const x = Math.round(a.x + (b.x - a.x) * t);
      const y = Math.round(a.y + (b.y - a.y) * t);
      let facing = direction === 'out' ? 'right' : 'left';
      if (Math.abs(b.x - a.x) > 1) {
        facing = b.x > a.x ? 'right' : 'left';
      }
      return { x, y, facing };
    }
    targetDist -= seg;
  }

  return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, facing: direction === 'out' ? 'right' : 'left' };
}

function cloneSlotSummary(slot) {
  if (!slot || typeof slot !== 'object') return null;
  return {
    slotIndex: slot.slotIndex ?? 0,
    occupied: Boolean(slot.occupied),
    pinned: Boolean(slot.pinned),
    agentId: slot.agentId || null,
    source: slot.source || null,
    kind: slot.kind || null,
    role: slot.role || '',
    displayName: slot.displayName || '',
    status: slot.status || 'idle',
    toolName: slot.toolName || '',
    toolBadge: slot.toolBadge || '',
    avatarId: slot.avatarId ?? 0,
    appName: slot.appName || '',
  };
}

function isSlotActiveAtDesk(slot) {
  return Boolean(slot && slot.occupied && slot.status && slot.status !== 'idle');
}

export function createLoungeEngine(options = {}) {
  const slotCount = Number.isInteger(options.slotCount) && options.slotCount > 0 ? options.slotCount : DESKS_PER_PAGE;
  const walkDurationMs =
    Number.isFinite(Number(options.walkDurationMs)) && Number(options.walkDurationMs) >= 0
      ? Number(options.walkDurationMs)
      : DEFAULT_WALK_DURATION_MS;
  const deskTransitionMs =
    Number.isFinite(Number(options.deskTransitionMs)) && Number(options.deskTransitionMs) >= 0
      ? Number(options.deskTransitionMs)
      : DEFAULT_DESK_TRANSITION_MS;

  const states = Array.from({ length: slotCount }, (_, idx) => {
    const spot = LOUNGE_SPOTS[idx % LOUNGE_SPOTS.length];
    return {
      slotIndex: idx,
      phase: 'in_lounge',
      phaseStartAt: 0,
      lastTickAt: 0,
      progress: 0,
      avatarId: idx % 4,
      lastActiveSlot: null,
      spot,
    };
  });

  let camX = 0;
  let lastCamTickAt = 0;
  let patrolAnchorAt = 0;
  let manualZoneIdx = 0;
  let manualUntil = 0;

  function clampCamX(x) {
    return Math.max(0, Math.min(MAX_CAM_X, Math.round(x)));
  }

  function smoothstep01(t) {
    const c = clamp01(t);
    return c * c * (3 - 2 * c);
  }

  function computePatrolTarget(now) {
    if (patrolAnchorAt === 0) patrolAnchorAt = now;
    const elapsed = Math.max(0, now - patrolAnchorAt);
    const cycleMs = 28500;
    const t = elapsed % cycleMs;
    const x0 = CAMERA_ZONES[0].x;
    const x1 = CAMERA_ZONES[1].x;
    const x2 = CAMERA_ZONES[2].x;

    if (t < 7000) return { x: x0, label: CAMERA_ZONES[0].label, inGlide: false };
    if (t < 9500) {
      const f = smoothstep01((t - 7000) / 2500);
      return { x: x0 + (x1 - x0) * f, label: f < 0.5 ? CAMERA_ZONES[0].label : CAMERA_ZONES[1].label, inGlide: true };
    }
    if (t < 16500) return { x: x1, label: CAMERA_ZONES[1].label, inGlide: false };
    if (t < 19000) {
      const f = smoothstep01((t - 16500) / 2500);
      return { x: x1 + (x2 - x1) * f, label: f < 0.5 ? CAMERA_ZONES[1].label : CAMERA_ZONES[2].label, inGlide: true };
    }
    if (t < 26000) return { x: x2, label: CAMERA_ZONES[2].label, inGlide: false };
    const f = smoothstep01((t - 26000) / 2500);
    return { x: x2 + (x0 - x2) * f, label: f < 0.5 ? CAMERA_ZONES[2].label : CAMERA_ZONES[0].label, inGlide: true };
  }

  function cycleCamera(now = Date.now()) {
    manualZoneIdx = (manualZoneIdx + 1) % CAMERA_ZONES.length;
    manualUntil = now + 15000;
    const zone = CAMERA_ZONES[manualZoneIdx];
    return {
      zoneIndex: manualZoneIdx,
      zoneId: zone.id,
      zoneLabel: zone.label,
      targetX: zone.x,
      manualUntil,
    };
  }

  function snapshotSignature(st) {
    return `${st.phase}|${Math.floor(st.progress * 15)}|${st.avatarId}`;
  }

  /**
   * Synchronize all slots against current DeskSlot array and advance active commute phases.
   * @param {Array<object>} desks
   * @param {number} [now=Date.now()]
   */
  function sync(desks = [], now = Date.now()) {
    let changed = false;
    let doorOpenAmount = 0;
    let hasOutDoor = false;
    let hasInDoor = false;
    let loungeCount = 0;
    let deskCount = 0;
    let hasTransitioning = false;

    const employees = [];
    const deskTransitions = [];

    for (let i = 0; i < slotCount; i += 1) {
      const st = states[i];
      const desk = desks[i] || null;
      const shouldWork = isSlotActiveAtDesk(desk);
      const beforeSig = snapshotSignature(st);

      if (shouldWork) {
        st.avatarId = Number.isFinite(Number(desk.avatarId))
          ? Math.abs(Math.trunc(Number(desk.avatarId))) % 4
          : i % 4;
        st.lastActiveSlot = cloneSlotSummary(desk);
      } else if (st.phase === 'in_lounge') {
        st.avatarId = desk && Number.isFinite(Number(desk.avatarId))
          ? Math.abs(Math.trunc(Number(desk.avatarId))) % 4
          : i % 4;
      }

      const elapsed = st.lastTickAt > 0 ? Math.max(0, now - st.lastTickAt) : 0;
      st.lastTickAt = now;
      const prevPhase = st.phase;

      // Handle desired state transitions
      if (shouldWork) {
        if (st.phase === 'in_lounge') {
          if (desk.status === 'approval' || walkDurationMs === 0) {
            st.phase = deskTransitionMs === 0 ? 'at_desk' : 'entering_desk';
            st.phaseStartAt = now;
            st.progress = deskTransitionMs === 0 ? 1 : 0;
          } else {
            st.phase = 'walking_out';
            st.phaseStartAt = now;
            st.progress = 0;
          }
        } else if (st.phase === 'leaving_desk') {
          // Task resumed while leaving desk -> smoothly re-enter desk
          st.phase = deskTransitionMs === 0 ? 'at_desk' : 'entering_desk';
          st.phaseStartAt = now;
          st.progress = deskTransitionMs === 0 ? 1 : clamp01(1 - st.progress);
        } else if (st.phase === 'walking_in') {
          // Task arrived while walking back to lounge -> turn around toward door
          const reversed = clamp01(1 - st.progress);
          st.phase = 'walking_out';
          st.progress = reversed;
          st.phaseStartAt = now - reversed * walkDurationMs;
        }
      } else {
        if (st.phase === 'at_desk') {
          if (deskTransitionMs === 0) {
            if (walkDurationMs === 0) {
              st.phase = 'in_lounge';
              st.progress = 0;
              st.lastActiveSlot = null;
            } else {
              st.phase = 'walking_in';
              st.phaseStartAt = now;
              st.progress = 0;
            }
          } else {
            st.phase = 'leaving_desk';
            st.phaseStartAt = now;
            st.progress = 0;
          }
        } else if (st.phase === 'entering_desk') {
          st.phase = deskTransitionMs === 0 ? 'walking_in' : 'leaving_desk';
          st.progress = deskTransitionMs === 0 ? 0 : clamp01(1 - st.progress);
          st.phaseStartAt = now;
        } else if (st.phase === 'walking_out') {
          const reversed = clamp01(1 - st.progress);
          st.phase = 'walking_in';
          st.progress = reversed;
          st.phaseStartAt = now - reversed * walkDurationMs;
        }
      }

      const justEnteredPhase = st.phase !== prevPhase;

      // Advance time within active transition phases (only on ticks after entering the phase)
      if (!justEnteredPhase && st.phase === 'walking_out') {
        if (desk?.status === 'approval') {
          // Fast-track urgent approval directly to desk entry
          st.phase = deskTransitionMs === 0 ? 'at_desk' : 'entering_desk';
          st.phaseStartAt = now;
          st.progress = deskTransitionMs === 0 ? 1 : 0.35;
        } else if (walkDurationMs <= 0) {
          st.phase = deskTransitionMs === 0 ? 'at_desk' : 'entering_desk';
          st.phaseStartAt = now;
          st.progress = deskTransitionMs === 0 ? 1 : 0;
        } else {
          st.progress = clamp01(st.progress + elapsed / walkDurationMs);
          if (st.progress >= 1) {
            st.phase = deskTransitionMs === 0 ? 'at_desk' : 'entering_desk';
            st.phaseStartAt = now;
            st.progress = deskTransitionMs === 0 ? 1 : 0;
          }
        }
      } else if (!justEnteredPhase && st.phase === 'entering_desk') {
        if (deskTransitionMs <= 0) {
          st.phase = 'at_desk';
          st.progress = 1;
        } else {
          st.progress = clamp01(st.progress + elapsed / deskTransitionMs);
          if (st.progress >= 1) {
            st.phase = 'at_desk';
            st.progress = 1;
          }
        }
      } else if (!justEnteredPhase && st.phase === 'leaving_desk') {
        if (deskTransitionMs <= 0) {
          st.phase = walkDurationMs === 0 ? 'in_lounge' : 'walking_in';
          st.phaseStartAt = now;
          st.progress = 0;
        } else {
          st.progress = clamp01(st.progress + elapsed / deskTransitionMs);
          if (st.progress >= 1) {
            st.phase = walkDurationMs === 0 ? 'in_lounge' : 'walking_in';
            st.phaseStartAt = now;
            st.progress = 0;
          }
        }
      } else if (!justEnteredPhase && st.phase === 'walking_in') {
        if (walkDurationMs <= 0) {
          st.phase = 'in_lounge';
          st.progress = 0;
          st.lastActiveSlot = null;
        } else {
          st.progress = clamp01(st.progress + elapsed / walkDurationMs);
          if (st.progress >= 1) {
            st.phase = 'in_lounge';
            st.progress = 0;
            st.lastActiveSlot = null;
          }
        }
      }

      if (snapshotSignature(st) !== beforeSig) {
        changed = true;
      }

      // Build employee render view & door status
      const spot = st.spot;
      let presentInLounge = false;
      let x = spot.x;
      let y = spot.y;
      let facing = spot.defaultFacing;
      let walkStep = 0;
      let doorContrib = 0;

      if (st.phase === 'in_lounge') {
        presentInLounge = true;
        loungeCount += 1;
      } else if (st.phase === 'walking_out') {
        presentInLounge = true;
        hasTransitioning = true;
        const pos = interpolateWalkPath(spot.x, spot.y, st.progress, 'out');
        x = pos.x;
        y = pos.y;
        facing = pos.facing;
        walkStep = Math.floor(st.progress * 14) % 4;
        if (st.progress >= 0.45) {
          hasOutDoor = true;
          doorContrib = clamp01((st.progress - 0.45) / 0.35);
        }
      } else if (st.phase === 'entering_desk') {
        deskCount += 1;
        hasTransitioning = true;
        if (st.progress < 0.7) {
          hasOutDoor = true;
          doorContrib = clamp01(1 - st.progress / 0.7);
        }
      } else if (st.phase === 'at_desk') {
        deskCount += 1;
      } else if (st.phase === 'leaving_desk') {
        deskCount += 1;
        hasTransitioning = true;
        if (st.progress >= 0.3) {
          hasInDoor = true;
          doorContrib = clamp01((st.progress - 0.3) / 0.7);
        }
      } else if (st.phase === 'walking_in') {
        presentInLounge = true;
        hasTransitioning = true;
        const pos = interpolateWalkPath(spot.x, spot.y, st.progress, 'in');
        x = pos.x;
        y = pos.y;
        facing = pos.facing;
        walkStep = Math.floor(st.progress * 14) % 4;
        if (st.progress <= 0.55) {
          hasInDoor = true;
          doorContrib = clamp01(1 - Math.max(0, st.progress - 0.15) / 0.4);
        }
      }

      if (doorContrib > doorOpenAmount) {
        doorOpenAmount = doorContrib;
      }

      employees.push({
        slotIndex: i,
        personaId: i,
        avatarId: st.avatarId,
        phase: st.phase,
        progress: st.progress,
        presentInLounge,
        activity: spot.activity,
        x,
        y,
        facing,
        walkStep,
        workingIntent: st.phase === 'walking_out',
      });

      let deskPhase = 'empty';
      if (st.phase === 'walking_out') deskPhase = 'incoming';
      else if (st.phase === 'entering_desk') deskPhase = 'entering';
      else if (st.phase === 'at_desk') deskPhase = 'seated';
      else if (st.phase === 'leaving_desk') deskPhase = 'leaving';

      deskTransitions.push({
        phase: deskPhase,
        progress: st.progress,
        prevSlot: st.phase === 'leaving_desk' ? st.lastActiveSlot : null,
      });
    }

    const doorMode = hasOutDoor ? 'out' : hasInDoor ? 'in' : 'idle';

    // Smart camera controller: Priority 1 tracking -> Priority 2 manual -> Priority 3 patrol
    let mode = 'patrol';
    let targetX = 0;
    let zoneLabel = 'CAFE';
    let focusSlot = null;
    let patrolInGlide = false;

    let trackedWalker = null;
    let trackedWalkerStart = -1;
    let trackedLeaver = null;
    let trackedLeaverStart = -1;
    let trackedEnterer = null;
    let trackedEntererStart = -1;

    for (let i = 0; i < states.length; i += 1) {
      const st = states[i];
      const emp = employees[i];
      if (st.phase === 'walking_out' || st.phase === 'walking_in') {
        if (st.phaseStartAt >= trackedWalkerStart) {
          trackedWalkerStart = st.phaseStartAt;
          trackedWalker = emp;
        }
      } else if (st.phase === 'leaving_desk' && st.progress >= 0.4) {
        if (st.phaseStartAt >= trackedLeaverStart) {
          trackedLeaverStart = st.phaseStartAt;
          trackedLeaver = emp;
        }
      } else if (st.phase === 'entering_desk' && st.progress < 0.5) {
        if (st.phaseStartAt >= trackedEntererStart) {
          trackedEntererStart = st.phaseStartAt;
          trackedEnterer = emp;
        }
      }
    }

    if (trackedWalker) {
      mode = 'tracking';
      focusSlot = trackedWalker.slotIndex;
      targetX = clampCamX(trackedWalker.x - LOUNGE_VIEWPORT_WIDTH / 2);
      zoneLabel = 'TRACK';
    } else if (trackedLeaver || trackedEnterer) {
      mode = 'tracking';
      focusSlot = (trackedLeaver || trackedEnterer).slotIndex;
      targetX = MAX_CAM_X;
      zoneLabel = 'TRACK';
    } else if (now < manualUntil) {
      mode = 'manual';
      const zone = CAMERA_ZONES[manualZoneIdx];
      targetX = zone.x;
      zoneLabel = zone.label;
    } else {
      mode = 'patrol';
      const p = computePatrolTarget(now);
      targetX = p.x;
      zoneLabel = p.label;
      patrolInGlide = p.inGlide;
    }

    const prevBucket = Math.round(camX / 2);
    if (lastCamTickAt === 0) {
      camX = targetX;
      if (patrolAnchorAt === 0) patrolAnchorAt = now;
    } else {
      const dt = Math.max(0, Math.min(2000, now - lastCamTickAt));
      const tau = mode === 'patrol' ? 200 : 220;
      const alpha = dt > 0 ? 1 - Math.exp(-dt / tau) : 0;
      if (Math.abs(targetX - camX) < 1.5) {
        camX = targetX;
      } else {
        camX += (targetX - camX) * alpha;
        if (Math.abs(targetX - camX) < 1.5) camX = targetX;
      }
    }
    camX = Math.max(0, Math.min(MAX_CAM_X, camX));
    lastCamTickAt = now;

    if (Math.round(camX / 2) !== prevBucket) {
      changed = true;
    }

    const isMoving = Math.abs(targetX - camX) >= 1.5 || (mode === 'patrol' && patrolInGlide);

    return {
      changed,
      loungeState: {
        employees,
        doorOpen: doorOpenAmount > 0.05,
        doorOpenAmount,
        doorMode,
        loungeCount,
        deskCount,
        hasTransitioning,
        camera: {
          x: Math.round(camX),
          targetX: Math.round(targetX),
          worldWidth: LOUNGE_WORLD_WIDTH,
          viewportWidth: LOUNGE_VIEWPORT_WIDTH,
          mode,
          zoneLabel,
          isMoving,
          focusSlot,
        },
      },
      deskTransitions,
    };
  }

  return {
    sync,
    cycleCamera,
    getStates: () => states.map((s) => ({ ...s })),
  };
}
