/**
 * Banner (458x196), Action Key (200x200), Page Key (200x200),
 * and Encoder Knob (200x200) renderers for the D200X Agent Office Deck.
 * Zero external dependencies (pure Node.js ESM).
 */

import {
  DESK_WIDTH,
  DESK_HEIGHT,
  BANNER_WIDTH,
  BANNER_HEIGHT,
  ANIMATION_FRAME_COUNT,
  OFFICE_COLORS,
  APPROVAL_BORDER_RAMP,
  APPROVAL_ACCENT_RAMP,
  APPROVAL_BG_RAMP,
  LruCache,
  escapeXml,
  truncateLabel,
  getFilterMeta,
  getSourceBadge,
  svgToDataUrl
} from './ui-palette.mjs';
import { buildPixelIconGroup } from './sprites.mjs';
import { renderLoungePng } from './lounge-renderer.mjs';

const bannerCache = new LruCache(512);

export function clearBannerRenderCache() {
  bannerCache.clear();
}

function normalizeSnapshot(raw) {
  const snap = raw && typeof raw === 'object' ? raw : {};
  const page = Number.isFinite(Number(snap.page)) ? Math.max(0, Math.trunc(Number(snap.page))) : 0;
  const totalPages = Number.isFinite(Number(snap.totalPages))
    ? Math.max(1, Math.trunc(Number(snap.totalPages)))
    : 1;
  const filter = typeof snap.filter === 'string' ? snap.filter : 'all';
  const rawCounts = snap.counts && typeof snap.counts === 'object' ? snap.counts : {};
  const counts = {
    total: Math.max(0, Math.trunc(Number(rawCounts.total) || 0)),
    working: Math.max(0, Math.trunc(Number(rawCounts.working) || 0)),
    approval: Math.max(0, Math.trunc(Number(rawCounts.approval) || 0)),
    done: Math.max(0, Math.trunc(Number(rawCounts.done) || 0)),
    error: Math.max(0, Math.trunc(Number(rawCounts.error) || 0)),
    idle: Math.max(0, Math.trunc(Number(rawCounts.idle) || 0))
  };
  const offPage = snap.hasApprovalOffPage && typeof snap.hasApprovalOffPage === 'object'
    ? snap.hasApprovalOffPage
    : {};
  const hasApprovalOffPage = {
    prev: Boolean(offPage.prev),
    next: Boolean(offPage.next)
  };
  const urgent = snap.urgentApproval && typeof snap.urgentApproval === 'object'
    ? {
        displayName: String(snap.urgentApproval.displayName || snap.urgentApproval.role || 'AGENT'),
        toolBadge: String(snap.urgentApproval.toolBadge || ''),
        source: snap.urgentApproval.source || null,
        slotIndex: Number.isFinite(Number(snap.urgentApproval.slotIndex))
          ? Math.trunc(Number(snap.urgentApproval.slotIndex))
          : 0
      }
    : null;

  return { page, totalPages, filter, counts, hasApprovalOffPage, urgentApproval: urgent };
}

function normFrame(frameIndex, animated) {
  if (!animated) return 0;
  const n = Math.trunc(Number(frameIndex) || 0);
  return ((n % ANIMATION_FRAME_COUNT) + ANIMATION_FRAME_COUNT) % ANIMATION_FRAME_COUNT;
}

/**
 * Renders the D200X 3_2 wide banner (458x196).
 * @param {object} snapshot
 * @param {number} [frameIndex=0]
 * @returns {{ svg: string, dataUrl: string, animated: boolean }}
 */
export function renderBannerSvg(snapshot, frameIndex = 0) {
  const snap = normalizeSnapshot(snapshot);
  const animated = Boolean(snap.urgentApproval || snap.counts.approval > 0);
  const frame = normFrame(frameIndex, animated);

  const urgentKey = snap.urgentApproval
    ? `${snap.urgentApproval.displayName}:${snap.urgentApproval.toolBadge}:${snap.urgentApproval.source || ''}:${snap.urgentApproval.slotIndex}`
    : '';
  const cacheKey = `banner|${snap.page}/${snap.totalPages}|${snap.filter}|${snap.counts.total},${snap.counts.working},${snap.counts.approval},${snap.counts.done},${snap.counts.error}|${urgentKey}|${frame}`;
  const cached = bannerCache.get(cacheKey);
  if (cached) return cached;

  const filterMeta = getFilterMeta(snap.filter);
  const pageLabel = `P${snap.page + 1}/${snap.totalPages}`;

  const borderColor = animated
    ? APPROVAL_BORDER_RAMP[frame]
    : (snap.counts.error > 0 ? '#dc2626' : '#334155');
  const borderWidth = animated ? 4 : 2.5;
  const inset = borderWidth / 2;

  const receptionIcon = buildPixelIconGroup('reception', {
    scale: 3,
    offsetX: 14,
    offsetY: 12
  });

  // Count pills (WORK / WAIT / DONE / optional ERR)
  const pillY = 74;
  const pillH = 44;
  const hasErr = snap.counts.error > 0;
  const pillW = hasErr ? 98 : 134;
  const gap = 12;

  const workX = 16;
  const waitX = workX + pillW + gap;
  const doneX = waitX + pillW + gap;
  const errX = doneX + pillW + gap;

  const waitBg = snap.counts.approval > 0
    ? APPROVAL_BG_RAMP[frame]
    : '#1e293b';
  const waitBorder = snap.counts.approval > 0
    ? APPROVAL_BORDER_RAMP[frame]
    : '#334155';
  const waitText = snap.counts.approval > 0 ? '#fef08a' : '#94a3b8';

  const countPills =
    `<g>` +
    // WORK pill
    `<rect x="${workX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="8" fill="#082f49" stroke="#0284c7" stroke-width="1.5"/>` +
    `<text x="${workX + 12}" y="${pillY + 18}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#7dd3fc">WORK</text>` +
    `<text x="${workX + pillW - 14}" y="${pillY + 34}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="800" fill="#e0f2fe">${snap.counts.working}</text>` +
    // WAIT pill
    `<rect x="${waitX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="8" fill="${waitBg}" stroke="${waitBorder}" stroke-width="1.5"/>` +
    `<text x="${waitX + 12}" y="${pillY + 18}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="${waitText}">WAIT</text>` +
    `<text x="${waitX + pillW - 14}" y="${pillY + 34}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="800" fill="${waitText}">${snap.counts.approval}</text>` +
    // DONE pill
    `<rect x="${doneX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="8" fill="#064e3b" stroke="#10b981" stroke-width="1.5"/>` +
    `<text x="${doneX + 12}" y="${pillY + 18}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#6ee7b7">DONE</text>` +
    `<text x="${doneX + pillW - 14}" y="${pillY + 34}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="800" fill="#d1fae5">${snap.counts.done}</text>` +
    (hasErr
      ? `<rect x="${errX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="8" fill="#450a0a" stroke="#ef4444" stroke-width="1.5"/>` +
        `<text x="${errX + 12}" y="${pillY + 18}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="700" fill="#fca5a5">ERR</text>` +
        `<text x="${errX + pillW - 14}" y="${pillY + 34}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="800" fill="#fecaca">${snap.counts.error}</text>`
      : '') +
    `</g>`;

  // Bottom callout strip (y: 130..180)
  let footerBar;
  if (snap.urgentApproval) {
    const calloutBg = APPROVAL_BG_RAMP[frame];
    const calloutStroke = APPROVAL_ACCENT_RAMP[frame];
    const agentName = truncateLabel(snap.urgentApproval.displayName, 16);
    const toolTag = snap.urgentApproval.toolBadge
      ? `[${truncateLabel(snap.urgentApproval.toolBadge, 5).toUpperCase()}] `
      : '';
    const srcBadge = getSourceBadge(snap.urgentApproval.source);
    const srcTag = srcBadge ? `${srcBadge.label} · ` : '';
    const alertIcon = buildPixelIconGroup('alert', {
      frame,
      scale: 2,
      offsetX: 24,
      offsetY: 139
    });

    footerBar =
      `<g>` +
      `<rect x="16" y="130" width="426" height="50" rx="8" fill="${calloutBg}" stroke="${calloutStroke}" stroke-width="2"/>` +
      alertIcon +
      `<text x="64" y="151" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="800" fill="#fde047">URGENT APPROVAL · DESK ${snap.urgentApproval.slotIndex + 1}</text>` +
      `<text x="64" y="170" font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="15" font-weight="800" fill="#ffffff">${escapeXml(srcTag + toolTag + agentName)}</text>` +
      `</g>`;
  } else {
    const summaryText = snap.counts.total > 0
      ? `${snap.counts.total} AGENTS ACTIVE · FILTER: ${filterMeta.full}`
      : `OFFICE STANDBY · READY FOR AI AGENTS`;
    footerBar =
      `<g>` +
      `<rect x="16" y="130" width="426" height="50" rx="8" fill="#111827" stroke="#273244" stroke-width="1.5"/>` +
      `<circle cx="34" cy="155" r="5" fill="${snap.counts.working > 0 ? '#22c55e' : '#64748b'}"/>` +
      `<text x="48" y="160" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="#cbd5e1">${escapeXml(summaryText)}</text>` +
      `</g>`;
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BANNER_WIDTH}" height="${BANNER_HEIGHT}" viewBox="0 0 ${BANNER_WIDTH} ${BANNER_HEIGHT}">` +
    `<rect x="0" y="0" width="${BANNER_WIDTH}" height="${BANNER_HEIGHT}" rx="12" fill="${OFFICE_COLORS.bgDeep}"/>` +
    `<rect x="12" y="10" width="${BANNER_WIDTH - 24}" height="52" rx="8" fill="#151d29" stroke="#263144" stroke-width="1.2"/>` +
    receptionIcon +
    `<text x="72" y="33" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18" font-weight="800" letter-spacing="1" fill="#f8fafc">AGENT OFFICE</text>` +
    `<text x="72" y="50" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="11" font-weight="600" fill="#94a3b8">D200X RECEPTION · ${snap.counts.total} SEATS</text>` +
    // Filter badge
    `<rect x="292" y="21" width="66" height="28" rx="6" fill="${filterMeta.bg}" stroke="${filterMeta.border}" stroke-width="1.5"/>` +
    `<text x="325" y="39.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" font-weight="800" fill="${filterMeta.fg}">${escapeXml(filterMeta.short)}</text>` +
    // Page badge
    `<rect x="368" y="21" width="74" height="28" rx="6" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>` +
    `<text x="405" y="39.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="800" fill="#f8fafc">${escapeXml(pageLabel)}</text>` +
    countPills +
    footerBar +
    `<rect x="${inset}" y="${inset}" width="${BANNER_WIDTH - borderWidth}" height="${BANNER_HEIGHT - borderWidth}" rx="12" fill="none" stroke="${borderColor}" stroke-width="${borderWidth}"/>` +
    `</svg>`;

  const lounge = renderLoungePng(snapshot, frameIndex);
  if (lounge) {
    return {
      svg,
      dataUrl: lounge.dataUrl,
      animated: true
    };
  }

  const result = {
    svg,
    dataUrl: svgToDataUrl(svg),
    animated
  };

  bannerCache.set(cacheKey, result);
  return result;
}

/**
 * Renders the 200x200 Action Key (slot 2_2):
 * - flashing WAIT N if approval > 0
 * - green CLEAR if done > 0
 * - OFFICE otherwise
 * @param {object} snapshot
 * @param {number} [frameIndex=0]
 * @returns {{ svg: string, dataUrl: string, animated: boolean }}
 */
export function renderActionKeySvg(snapshot, frameIndex = 0) {
  const snap = normalizeSnapshot(snapshot);
  const hasApproval = snap.counts.approval > 0;
  const hasDone = !hasApproval && snap.counts.done > 0;
  const animated = hasApproval;
  const frame = normFrame(frameIndex, animated);

  const mode = hasApproval ? `wait:${snap.counts.approval}` : (hasDone ? `clear:${snap.counts.done}` : `office:${snap.counts.total}`);
  const cacheKey = `action|${mode}|${frame}`;
  const cached = bannerCache.get(cacheKey);
  if (cached) return cached;

  let bg = '#111827';
  let border = '#334155';
  let title = 'OFFICE';
  let sub = `${snap.counts.total} AGENTS`;
  let titleColor = '#e2e8f0';
  let subColor = '#94a3b8';
  let iconSvg;

  if (hasApproval) {
    bg = APPROVAL_BG_RAMP[frame];
    border = APPROVAL_BORDER_RAMP[frame];
    title = `WAIT ${snap.counts.approval}`;
    sub = 'TAP TO FOCUS';
    titleColor = '#fef08a';
    subColor = '#fed7aa';
    iconSvg = buildPixelIconGroup('alert', { frame, scale: 5, offsetX: 60, offsetY: 22 });
  } else if (hasDone) {
    bg = '#064e3b';
    border = '#10b981';
    title = 'CLEAR';
    sub = `${snap.counts.done} DONE`;
    titleColor = '#ecfdf5';
    subColor = '#6ee7b7';
    iconSvg = buildPixelIconGroup('clear', { scale: 5, offsetX: 60, offsetY: 22 });
  } else {
    bg = '#111827';
    border = '#0284c7';
    title = 'OFFICE';
    sub = snap.counts.working > 0 ? `${snap.counts.working} WORKING` : 'OPEN HUB';
    titleColor = '#f8fafc';
    subColor = '#7dd3fc';
    iconSvg = buildPixelIconGroup('office', { scale: 5, offsetX: 60, offsetY: 22 });
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" viewBox="0 0 ${DESK_WIDTH} ${DESK_HEIGHT}">` +
    `<rect x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" rx="12" fill="${bg}"/>` +
    iconSvg +
    `<text x="100" y="138" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="28" font-weight="800" fill="${titleColor}">${escapeXml(title)}</text>` +
    `<rect x="26" y="152" width="148" height="28" rx="6" fill="#090d14" fill-opacity="0.7" stroke="${border}" stroke-width="1.2"/>` +
    `<text x="100" y="170.5" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="${subColor}">${escapeXml(sub)}</text>` +
    `<rect x="2" y="2" width="196" height="196" rx="10" fill="none" stroke="${border}" stroke-width="4"/>` +
    `</svg>`;

  const result = {
    svg,
    dataUrl: svgToDataUrl(svg),
    animated
  };

  bannerCache.set(cacheKey, result);
  return result;
}

/**
 * Renders a 200x200 Page Key ('prev' or 'next', slots 0_3 / 1_3).
 * Shows a red alert dot when snapshot.hasApprovalOffPage[direction] is true.
 * @param {'prev'|'next'} direction
 * @param {object} snapshot
 * @param {number} [frameIndex=0]
 * @returns {{ svg: string, dataUrl: string, animated: boolean }}
 */
export function renderPageKeySvg(direction, snapshot, frameIndex = 0) {
  const dir = direction === 'prev' ? 'prev' : 'next';
  const snap = normalizeSnapshot(snapshot);
  const hasOffPageAlert = Boolean(snap.hasApprovalOffPage[dir]);
  const animated = hasOffPageAlert;
  const frame = normFrame(frameIndex, animated);

  const canStep = dir === 'prev' ? snap.page > 0 : snap.page + 1 < snap.totalPages;
  const pageLabel = `P${snap.page + 1}/${snap.totalPages}`;
  const cacheKey = `page|${dir}|${pageLabel}|${canStep ? 1 : 0}|${hasOffPageAlert ? 1 : 0}|${frame}`;
  const cached = bannerCache.get(cacheKey);
  if (cached) return cached;

  const border = hasOffPageAlert
    ? APPROVAL_BORDER_RAMP[frame]
    : (canStep ? '#38bdf8' : '#334155');
  const arrowAccent = canStep ? '#38bdf8' : '#475569';
  const textColor = canStep ? '#f8fafc' : '#64748b';
  const arrowIcon = buildPixelIconGroup(dir, {
    scale: 5.5,
    offsetX: 56,
    offsetY: 26,
    accent: arrowAccent
  });

  const alertRadius = [12, 13, 14, 15, 16, 15, 14, 13][frame];
  const alertDot = hasOffPageAlert
    ? `<g>` +
      `<circle cx="168" cy="32" r="${alertRadius}" fill="#dc2626" stroke="${APPROVAL_ACCENT_RAMP[frame]}" stroke-width="2.5"/>` +
      `<text x="168" y="37" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="16" font-weight="900" fill="#ffffff">!</text>` +
      `</g>`
    : '';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" viewBox="0 0 ${DESK_WIDTH} ${DESK_HEIGHT}">` +
    `<rect x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" rx="12" fill="#111827"/>` +
    arrowIcon +
    alertDot +
    `<text x="100" y="144" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="24" font-weight="800" fill="${textColor}">${dir === 'prev' ? 'PREV' : 'NEXT'}</text>` +
    `<text x="100" y="172" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="15" font-weight="700" fill="#94a3b8">${escapeXml(pageLabel)}</text>` +
    `<rect x="2" y="2" width="196" height="196" rx="10" fill="none" stroke="${border}" stroke-width="${hasOffPageAlert ? 4 : 2.5}"/>` +
    `</svg>`;

  const result = {
    svg,
    dataUrl: svgToDataUrl(svg),
    animated
  };

  bannerCache.set(cacheKey, result);
  return result;
}

/**
 * Renders the 200x200 Page Knob (slot 2_3) + short text e.g. 'P1/2'.
 * @param {object} snapshot
 * @returns {{ svg: string, dataUrl: string, text: string }}
 */
export function renderPageKnobSvg(snapshot) {
  const snap = normalizeSnapshot(snapshot);
  const text = `P${snap.page + 1}/${snap.totalPages}`;
  const hasOffPageAlert = snap.hasApprovalOffPage.prev || snap.hasApprovalOffPage.next;

  const cacheKey = `pageknob|${text}|${hasOffPageAlert ? 1 : 0}`;
  const cached = bannerCache.get(cacheKey);
  if (cached) return cached;

  const ringColor = hasOffPageAlert ? '#ef4444' : '#38bdf8';
  const ratio = snap.totalPages > 1 ? (snap.page + 1) / snap.totalPages : 1;
  const angleDeg = Math.round(ratio * 270);
  const endRad = ((angleDeg - 225) * Math.PI) / 180;
  const cx = 100;
  const cy = 92;
  const r = 56;
  const startRad = (-225 * Math.PI) / 180;
  const x1 = (cx + r * Math.cos(startRad)).toFixed(1);
  const y1 = (cy + r * Math.sin(startRad)).toFixed(1);
  const x2 = (cx + r * Math.cos(endRad)).toFixed(1);
  const y2 = (cy + r * Math.sin(endRad)).toFixed(1);
  const largeArc = angleDeg > 180 ? 1 : 0;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" viewBox="0 0 ${DESK_WIDTH} ${DESK_HEIGHT}">` +
    `<rect x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" rx="12" fill="#0f172a"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#1e293b" stroke="#334155" stroke-width="8"/>` +
    `<path d="M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}" fill="none" stroke="${ringColor}" stroke-width="8" stroke-linecap="round"/>` +
    `<text x="${cx}" y="${cy + 8}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="26" font-weight="800" fill="#f8fafc">${escapeXml(text)}</text>` +
    `<text x="100" y="178" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700" fill="#94a3b8">PAGE</text>` +
    `<rect x="1.5" y="1.5" width="197" height="197" rx="10" fill="none" stroke="#334155" stroke-width="3"/>` +
    `</svg>`;

  const result = {
    svg,
    dataUrl: svgToDataUrl(svg),
    text
  };

  bannerCache.set(cacheKey, result);
  return result;
}

/**
 * Renders the 200x200 Filter Knob (slot 4_3) + short text e.g. 'ALL'.
 * @param {object} snapshot
 * @returns {{ svg: string, dataUrl: string, text: string }}
 */
export function renderFilterKnobSvg(snapshot) {
  const snap = normalizeSnapshot(snapshot);
  const meta = getFilterMeta(snap.filter);
  const text = meta.short;

  const cacheKey = `filterknob|${snap.filter}`;
  const cached = bannerCache.get(cacheKey);
  if (cached) return cached;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" viewBox="0 0 ${DESK_WIDTH} ${DESK_HEIGHT}">` +
    `<rect x="0" y="0" width="${DESK_WIDTH}" height="${DESK_HEIGHT}" rx="12" fill="#0f172a"/>` +
    `<circle cx="100" cy="90" r="56" fill="${meta.bg}" stroke="${meta.border}" stroke-width="6"/>` +
    `<text x="100" y="99" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="30" font-weight="900" fill="${meta.fg}">${escapeXml(text)}</text>` +
    `<text x="100" y="178" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="13" font-weight="700" fill="#94a3b8">${escapeXml(meta.full)}</text>` +
    `<rect x="1.5" y="1.5" width="197" height="197" rx="10" fill="none" stroke="${meta.border}" stroke-width="3"/>` +
    `</svg>`;

  const result = {
    svg,
    dataUrl: svgToDataUrl(svg),
    text
  };

  bannerCache.set(cacheKey, result);
  return result;
}
