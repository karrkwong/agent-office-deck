/**
 * 200x200 pixel-art desk tile renderer for D200X keypad keys.
 * Zero external dependencies (pure Node.js ESM).
 */

import {
  DESK_WIDTH,
  DESK_HEIGHT,
  PIXEL_SCALE,
  ANIMATION_FRAME_COUNT,
  OFFICE_COLORS,
  STATE_THEMES,
  WORKING_LED_RAMP,
  WORKING_LAMP_RAMP,
  APPROVAL_BORDER_RAMP,
  APPROVAL_ACCENT_RAMP,
  APPROVAL_BG_RAMP,
  ERROR_BORDER_RAMP,
  LruCache,
  escapeXml,
  truncateLabel,
  getAvatarPalette,
  getSourceBadge,
  svgToDataUrl
} from './ui-palette.mjs';
import { buildDeskPixelGridSvg, buildPixelIconGroup } from './sprites.mjs';
import { getDeskArtDataUrl, getDeskArtRgba } from './art-loader.mjs';
import { composeDeskPng } from './png-compositor.mjs';

export { ANIMATION_FRAME_COUNT };

const ANIMATED_STATES = new Set(['working', 'approval', 'done', 'error']);
const deskCache = new LruCache(1024);

export function clearDeskRenderCache() {
  deskCache.clear();
}

export function getDeskRenderCacheSize() {
  return deskCache.size;
}

function normalizeSlot(raw, frameIndex = 0) {
  const slot = raw && typeof raw === 'object' ? raw : {};
  const validStatuses = new Set(['idle', 'working', 'approval', 'done', 'error']);
  const status = validStatuses.has(slot.status) ? slot.status : 'idle';
  const slotIndex = Number.isFinite(Number(slot.slotIndex)) ? Math.trunc(Number(slot.slotIndex)) : 0;
  const avatarId = Number.isFinite(Number(slot.avatarId)) ? Math.abs(Math.trunc(Number(slot.avatarId))) % 8 : 0;
  const occupied = Boolean(slot.occupied);
  const pinned = Boolean(slot.pinned);
  const rawTr = slot.transition && typeof slot.transition === 'object' ? slot.transition : null;
  const tPhase = rawTr?.phase || (occupied && status !== 'idle' ? 'seated' : 'empty');
  const tProg = Math.max(0, Math.min(1, Number(rawTr?.progress) || 0));
  const tBucket = (tPhase === 'entering' || tPhase === 'leaving') ? Math.min(11, Math.floor(tProg * 12)) : 0;
  const prev = rawTr?.prevSlot && typeof rawTr.prevSlot === 'object' ? rawTr.prevSlot : null;
  const rawVo = slot.visitOverlay && typeof slot.visitOverlay === 'object' ? slot.visitOverlay : null;
  let visitOverlay = null;
  if (rawVo && rawVo.role) {
    const vProg = Math.max(0, Math.min(1, Number(rawVo.progress) || 0));
    const vBuckets = rawVo.role === 'target_visit' ? 16 : 12;
    const vBucket = Math.min(vBuckets - 1, Math.floor(vProg * vBuckets));
    visitOverlay = {
      role: String(rawVo.role),
      bucket: vBucket,
      progress: (vBucket + 0.5) / vBuckets,
      facingRight: Boolean(rawVo.facingRight),
      enterFromLeft: Boolean(rawVo.enterFromLeft),
      visitorAvatarId: Number.isFinite(Number(rawVo.visitorAvatarId))
        ? Math.abs(Math.trunc(Number(rawVo.visitorAvatarId))) % 8
        : 0,
      visitorName: String(rawVo.visitorName || ''),
      targetSlot: Number.isInteger(rawVo.targetSlot) ? rawVo.targetSlot : 0,
      targetLabel: String(rawVo.targetLabel || ''),
      visitType: rawVo.visitType === 'deliver'
        ? 'deliver'
        : (rawVo.visitType === 'chat' ? 'chat' : 'fetch'),
      isArchive: Boolean(rawVo.isArchive),
      carryingDoc: Boolean(rawVo.carryingDoc),
    };
  }
  const rawPb = slot.passByOverlay && typeof slot.passByOverlay === 'object' ? slot.passByOverlay : null;
  let passByOverlay = null;
  if (rawPb && rawPb.role === 'pass_by') {
    const pProg = Math.max(0, Math.min(1, Number(rawPb.progress) || 0));
    const pBucket = Math.min(7, Math.floor(pProg * 8));
    passByOverlay = {
      role: 'pass_by',
      bucket: pBucket,
      progress: (pBucket + 0.5) / 8,
      facingRight: Boolean(rawPb.facingRight),
      visitorAvatarId: Number.isFinite(Number(rawPb.visitorAvatarId))
        ? Math.abs(Math.trunc(Number(rawPb.visitorAvatarId))) % 8
        : 0,
      targetSlot: Number.isInteger(rawPb.targetSlot) ? rawPb.targetSlot : 0,
      visitType: rawPb.visitType === 'deliver'
        ? 'deliver'
        : (rawPb.visitType === 'chat' ? 'chat' : 'fetch'),
      carryingDoc: Boolean(rawPb.carryingDoc),
    };
  }
  const rawFrame = Math.max(0, Math.trunc(Number(frameIndex) || 0));
  const doneCycle = Math.floor(rawFrame / 24);
  let doneMode = 0;
  if (slot.doneMode !== undefined && slot.doneMode !== null && Number.isInteger(Number(slot.doneMode))) {
    doneMode = ((Math.trunc(Number(slot.doneMode)) % 5) + 5) % 5;
  } else {
    const doneAtSec = Number.isFinite(Number(slot.doneAt)) && Number(slot.doneAt) > 0
      ? Math.abs(Math.trunc(Number(slot.doneAt) / 1000))
      : 0;
    const seed = doneAtSec + slotIndex + doneCycle;
    doneMode = ((seed % 5) + 5) % 5;
  }

  return {
    slotIndex,
    occupied,
    pinned,
    source: slot.source || null,
    displayName: slot.displayName || '',
    role: slot.role || '',
    status,
    toolBadge: slot.toolBadge || '',
    swarmRole: slot.swarmRole === 'coordinator' ? 'coordinator' : (slot.swarmRole === 'worker' ? 'worker' : null),
    swarmWaiting: Boolean(slot.swarmWaiting),
    avatarId,
    doneMode,
    transitionPhase: tPhase,
    transitionBucket: tBucket,
    transitionProgress: (tPhase === 'entering' || tPhase === 'leaving') ? (tBucket + 0.5) / 12 : tProg,
    prevAvatarId: prev && Number.isFinite(Number(prev.avatarId)) ? Math.abs(Math.trunc(Number(prev.avatarId))) % 8 : avatarId,
    prevStatus: prev?.status && validStatuses.has(prev.status) ? prev.status : 'done',
    visitOverlay,
    passByOverlay,
  };
}

function buildCacheKey(norm, frame) {
  const vo = norm.visitOverlay;
  const voKey = vo
    ? `${vo.role}:${vo.bucket}:${vo.facingRight ? 1 : 0}:${vo.enterFromLeft ? 1 : 0}:${vo.visitorAvatarId}:${vo.targetSlot}:${vo.visitType}:${vo.isArchive ? 1 : 0}:${vo.carryingDoc ? 1 : 0}:${vo.targetLabel}`
    : '';
  const pb = norm.passByOverlay;
  const pbKey = pb
    ? `${pb.role}:${pb.bucket}:${pb.facingRight ? 1 : 0}:${pb.visitorAvatarId}:${pb.targetSlot}:${pb.visitType}:${pb.carryingDoc ? 1 : 0}`
    : '';
  return [
    norm.slotIndex,
    norm.occupied ? 1 : 0,
    norm.pinned ? 1 : 0,
    norm.source || '',
    norm.displayName,
    norm.role,
    norm.status,
    norm.toolBadge,
    norm.swarmRole || '',
    norm.swarmWaiting ? 1 : 0,
    norm.avatarId,
    norm.status === 'done' ? norm.doneMode : 0,
    norm.transitionPhase,
    norm.transitionBucket,
    norm.prevAvatarId,
    norm.prevStatus,
    voKey,
    pbKey,
    frame
  ].join('|');
}

function renderSourceBadge(source) {
  const badge = getSourceBadge(source);
  if (!badge) return '';
  const width = badge.label.length <= 2 ? 32 : 40;
  const x = DESK_WIDTH - 8 - width;
  const textX = x + width / 2;
  return (
    `<g>` +
    `<rect x="${x}" y="8" width="${width}" height="18" rx="4" fill="${badge.bg}" stroke="${badge.border}" stroke-width="1.2"/>` +
    `<text x="${textX}" y="20.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="${badge.fg}">${escapeXml(badge.label)}</text>` +
    `</g>`
  );
}

function renderToolBadge(toolBadge, status, frame) {
  if (!toolBadge) return '';
  const label = truncateLabel(toolBadge, 5).toUpperCase();
  const isApproval = status === 'approval';
  const bg = isApproval ? APPROVAL_BG_RAMP[frame] : '#0c4a6e';
  const border = isApproval ? APPROVAL_ACCENT_RAMP[frame] : '#38bdf8';
  const fg = isApproval ? '#fef08a' : '#e0f2fe';
  const width = Math.max(36, label.length * 8 + 14);

  return (
    `<g>` +
    `<rect x="8" y="8" width="${width}" height="20" rx="5" fill="${bg}" stroke="${border}" stroke-width="1.5"/>` +
    `<text x="${8 + width / 2}" y="22" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="800" fill="${fg}">${escapeXml(label)}</text>` +
    `</g>`
  );
}

function renderPinBadge() {
  return (
    `<g>` +
    `<rect x="8" y="8" width="34" height="18" rx="4" fill="#1e293b" stroke="#475569" stroke-width="1"/>` +
    `<text x="25" y="20.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" font-weight="700" fill="#94a3b8">PIN</text>` +
    `</g>`
  );
}

function renderNameplate(norm, theme, frame) {
  const isEmpty = norm.status === 'idle' && !norm.occupied && !norm.pinned;
  const fallbackName = isEmpty
    ? `DESK ${norm.slotIndex + 1}`
    : (norm.role || `AGENT ${norm.slotIndex + 1}`);
  const label = truncateLabel(norm.displayName || fallbackName, 14);

  let dotColor = theme.lamp;
  if (norm.status === 'approval') {
    dotColor = APPROVAL_ACCENT_RAMP[frame];
  } else if (norm.status === 'working') {
    dotColor = WORKING_LAMP_RAMP[frame];
  } else if (norm.status === 'error') {
    dotColor = ERROR_BORDER_RAMP[frame];
  } else if (isEmpty) {
    dotColor = '#475569';
  }

  const pillBg = isEmpty ? '#0b1017' : OFFICE_COLORS.nameplateBg;
  const pillBorder = norm.status === 'approval'
    ? APPROVAL_BORDER_RAMP[frame]
    : (isEmpty ? '#1e293b' : theme.border);
  const textColor = isEmpty ? OFFICE_COLORS.textDim : OFFICE_COLORS.textPrimary;
  const pal = getAvatarPalette(norm.avatarId);
  const dotRing = (norm.occupied || norm.pinned)
    ? `<circle cx="23" cy="178" r="6" fill="none" stroke="${pal.shirt}" stroke-width="1.5" stroke-opacity="0.85"/>`
    : '';

  return (
    `<g>` +
    `<rect x="10" y="164" width="180" height="28" rx="7" fill="${pillBg}" fill-opacity="0.92" stroke="${pillBorder}" stroke-width="1.5"/>` +
    dotRing +
    `<circle cx="23" cy="178" r="4" fill="${dotColor}"/>` +
    `<text x="106" y="182.5" text-anchor="middle" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13.5" font-weight="700" fill="${textColor}">${escapeXml(label)}</text>` +
    `</g>`
  );
}

function renderArtOverlay(norm, frame) {
  const parts = [];
  if (norm.status === 'working') {
    const ledCol = WORKING_LED_RAMP[frame];
    const pulseX = 18 + ((frame * 22) % 140);
    parts.push(`<rect x="10" y="4" width="180" height="3" rx="1.5" fill="${ledCol}" fill-opacity="0.75"/>`);
    parts.push(`<rect x="${pulseX}" y="4" width="26" height="3" rx="1.5" fill="#e0f2fe" fill-opacity="0.95"/>`);
    // Subtle monitor code activity glint & floating coffee steam spark
    const steamY = 104 - (frame % 4) * 3;
    parts.push(`<rect x="115" y="${steamY}" width="3" height="3" fill="#e2e8f0" fill-opacity="0.65"/>`);
  } else if (norm.status === 'approval') {
    const alertGroup = buildPixelIconGroup('alert', {
      frame,
      scale: 2,
      offsetX: 160,
      offsetY: 34,
    });
    parts.push(alertGroup);
  } else if (norm.status === 'done') {
    const clearGroup = buildPixelIconGroup('clear', {
      scale: 2,
      offsetX: 160,
      offsetY: 34,
    });
    parts.push(clearGroup);
  } else if (norm.status === 'error') {
    // Rising translucent smoke wisps above monitor (x: 66..92, y: 20..52)
    const p1 = frame;
    const p2 = (frame + 4) % 8;
    const drift = [0, 3, 4, 1, -2, -3, 0, 2];
    parts.push(
      `<rect x="${74 + drift[p1]}" y="${52 - p1 * 4}" width="8" height="4" fill="#d1d5db" fill-opacity="${(0.75 - p1 * 0.08).toFixed(2)}"/>`
    );
    parts.push(
      `<rect x="${76 + drift[p2]}" y="${52 - p2 * 4}" width="6" height="4" fill="#9ca3af" fill-opacity="${(0.7 - p2 * 0.07).toFixed(2)}"/>`
    );
    const scanY = 58 + (frame % 5) * 6;
    parts.push(`<rect x="56" y="${scanY}" width="34" height="2" fill="#fca5a5" fill-opacity="0.32"/>`);
  }
  return parts.join('');
}

/**
 * Renders a 200x200 SVG desk key for the given DeskSlot and frameIndex.
 * @param {object} deskSlot
 * @param {number} [frameIndex=0]
 * @returns {{ svg: string, dataUrl: string, animated: boolean }}
 */
export function renderDeskSvg(deskSlot, frameIndex = 0) {
  const norm = normalizeSlot(deskSlot, frameIndex);
  const isTransitionAnimated =
    norm.transitionPhase === 'incoming' ||
    norm.transitionPhase === 'entering' ||
    norm.transitionPhase === 'leaving';
  const animated = ANIMATED_STATES.has(norm.status) || isTransitionAnimated || Boolean(norm.visitOverlay) || Boolean(norm.passByOverlay);
  const rawFrame = Math.trunc(Number(frameIndex) || 0);
  const frame = animated
    ? (((rawFrame % ANIMATION_FRAME_COUNT) + ANIMATION_FRAME_COUNT) % ANIMATION_FRAME_COUNT)
    : 0;

  const cacheKey = buildCacheKey(norm, frame);
  const cached = deskCache.get(cacheKey);
  if (cached) return cached;

  const theme = STATE_THEMES[norm.status] || STATE_THEMES.idle;
  const artLookupNorm = norm.transitionPhase === 'leaving'
    ? { ...norm, occupied: true, status: norm.prevStatus, avatarId: norm.prevAvatarId }
    : norm;
  const baseRgba = getDeskArtRgba(artLookupNorm);
  const emptyRgba = (isTransitionAnimated || norm.status === 'working' || norm.status === 'done' || Boolean(norm.visitOverlay))
    ? getDeskArtRgba({ status: 'idle', occupied: false, pinned: false })
    : null;
  const artDataUrl = baseRgba ? null : getDeskArtDataUrl(norm);
  let baseLayer;
  let pngDataUrl = null;
  if (baseRgba) {
    const composed = composeDeskPng(baseRgba, norm, theme, frame, {
      emptyRgba,
      transition: { phase: norm.transitionPhase, progress: norm.transitionProgress },
      visitOverlay: norm.visitOverlay,
      passByOverlay: norm.passByOverlay,
    });
    pngDataUrl = composed.dataUrl;
    const pixelRects = buildDeskPixelGridSvg(norm, frame);
    baseLayer = `<g id="pixel-grid" transform="scale(${PIXEL_SCALE})" shape-rendering="crispEdges">${pixelRects}</g>`;
  } else if (artDataUrl) {
    let artDy = 0;
    if (norm.status === 'approval') {
      artDy = [0, -2, -3, -2, 0, -1, -2, -1][frame];
    } else if (norm.status === 'error') {
      artDy = [0, 0, 1, 0, 0, -1, 0, 0][frame];
    }
    const overlay = renderArtOverlay(norm, frame);
    baseLayer =
      `<rect x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" fill="#0d1117"/>` +
      `<g id="art-layer" transform="translate(0,${artDy})"><image xlink:href="${artDataUrl}" href="${artDataUrl}" x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" preserveAspectRatio="xMidYMid slice"/></g>` +
      `<g id="pixel-overlay" shape-rendering="crispEdges">${overlay}</g>`;
  } else {
    const pixelRects = buildDeskPixelGridSvg(norm, frame);
    baseLayer = `<g id="pixel-grid" transform="scale(${PIXEL_SCALE})" shape-rendering="crispEdges">${pixelRects}</g>`;
  }

  let borderColor = theme.border;
  let borderWidth = 2.5;
  if (norm.status === 'approval') {
    borderColor = APPROVAL_BORDER_RAMP[frame];
    borderWidth = 5;
  } else if (norm.status === 'done') {
    borderColor = theme.border;
    borderWidth = 4;
  } else if (norm.status === 'error') {
    borderColor = ERROR_BORDER_RAMP[frame];
    borderWidth = 4;
  } else if (norm.status === 'working') {
    borderWidth = 3;
  }

  const inset = borderWidth / 2;
  const topLeftBadge = norm.toolBadge && (norm.status === 'approval' || norm.status === 'working')
    ? renderToolBadge(norm.toolBadge, norm.status, frame)
    : (norm.pinned && !norm.occupied ? renderPinBadge() : '');

  const sourceBadge = (norm.occupied || norm.pinned) ? renderSourceBadge(norm.source) : '';
  const nameplate = renderNameplate(norm, theme, frame);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" viewBox="0 0 ${DESK_WIDTH} ${DESK_HEIGHT}">` +
    baseLayer +
    `<rect x="${inset}" y="${inset}" width="${DESK_WIDTH - borderWidth}" height="${DESK_HEIGHT - borderWidth}" rx="8" fill="none" stroke="${borderColor}" stroke-width="${borderWidth}"/>` +
    topLeftBadge +
    sourceBadge +
    nameplate +
    `</svg>`;

  const result = {
    svg,
    dataUrl: pngDataUrl || svgToDataUrl(svg),
    animated
  };

  deskCache.set(cacheKey, result);
  return result;
}
