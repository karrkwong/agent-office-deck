const SIZE = 200;
const BG = '#14161B';
const CARD_BORDER = '#272C38';
const TRACK = '#262A35';
const TEXT = '#F3F4F6';
const MUTED = '#8E96A8';
const FONT = '-apple-system, BlinkMacSystemFont, Helvetica, Arial, sans-serif';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export function quotaColor(pct) {
  if (pct >= 50) return '#3ECF6B';
  if (pct >= 25) return '#E3B341';
  if (pct >= 10) return '#E8893C';
  return '#E3434C';
}

function resolveHeroColor(metric, accentMid) {
  if (metric?.pct !== null && metric?.pct !== undefined && metric?.tone === 'quota') {
    return quotaColor(metric.pct);
  }
  if (metric?.tone === 'muted') return MUTED;
  if (metric?.tone === 'accent') return '#F8FAFC';
  return accentMid || TEXT;
}

function resolveBarColor(metric, accentMid) {
  if (metric?.pct !== null && metric?.pct !== undefined && metric?.tone === 'quota') {
    return quotaColor(metric.pct);
  }
  if (metric?.tone === 'muted') return '#334155';
  return accentMid || '#38BDF8';
}

function resolveHeroFontSize(valueText) {
  const len = String(valueText || '').length;
  if (len <= 3) return 54;
  if (len <= 4) return 48;
  if (len <= 5) return 42;
  if (len <= 6) return 36;
  return 30;
}

function buildCompactTitle(title, badge) {
  const raw = String(title || 'QUOTA').trim().toUpperCase();
  if (badge.length >= 5) {
    return raw.replace(/\s+REMAIN$/, '').slice(0, 7);
  }
  return raw.slice(0, 10);
}

/**
 * Render a 200x200 usage monitor key tile (0_2 primary or 1_2 secondary).
 * @param {object|null} usageState
 * @param {'primary'|'secondary'} [slot='primary']
 * @returns {{ svg: string, dataUrl: string, animated: boolean, discreteKey: string }}
 */
export function renderUsageTileSvg(usageState, slot = 'primary') {
  const s = slot === 'secondary' ? 'secondary' : 'primary';
  const active = usageState?.active || null;
  const selectionMode = usageState?.selectionMode === 'pinned' ? 'pinned' : 'auto';
  const badge = String(active?.badge || 'AGY').toUpperCase().slice(0, 6);
  const accent = Array.isArray(active?.accent) && active.accent.length >= 2
    ? active.accent
    : ['#4285F4', '#7C3AED', '#A78BFA'];
  const c0 = accent[0] || '#4285F4';
  const c1 = accent[1] || c0;
  const c2 = accent[2] || c1;

  const defaultMetric = {
    title: s === 'secondary' ? 'WEEKLY' : '5H REMAIN',
    valueText: '--',
    pct: null,
    tone: 'muted',
    subLeft: 'Waiting',
    subRight: badge,
  };
  const metric = (s === 'secondary' ? active?.secondary : active?.primary) || defaultMetric;

  const valueText = String(metric.valueText ?? '--');
  const titleText = buildCompactTitle(metric.title, badge);
  const subLeft = String(metric.subLeft ?? '').slice(0, 11);
  const subRight = String(metric.subRight ?? '').slice(0, 11);
  const pct = Number.isFinite(Number(metric.pct)) && metric.pct !== null
    ? Math.max(0, Math.min(100, Math.round(Number(metric.pct))))
    : null;

  const heroColor = resolveHeroColor(metric, c1);
  const barColor = resolveBarColor(metric, c1);
  const heroFontSize = resolveHeroFontSize(valueText);

  // Pill sizing for platform badge (top-left)
  const pillW = Math.max(32, Math.min(58, 12 + badge.length * 7));
  const titleX = 16 + pillW + 7;

  // Mode indicator (top-right): 'A' for AUTO, 'L' for PINNED LOCK
  const isLocked = selectionMode === 'pinned';
  const modeLabel = isLocked ? 'LOCK' : 'AUTO';
  const modeBg = isLocked ? 'rgba(245, 158, 11, 0.18)' : 'rgba(56, 189, 248, 0.16)';
  const modeStroke = isLocked ? '#F59E0B' : '#38BDF8';
  const modeText = isLocked ? '#FBBF24' : '#7DD3FC';

  let fillW = 0;
  if (pct !== null) {
    fillW = pct === 0 ? 0 : Math.max(8, Math.round((156 * pct) / 100));
  } else if (active?.hasData) {
    fillW = 156;
  }

  const gradId = `ug_${s}_${badge.replace(/[^A-Z0-9]/g, '')}`;
  const clipId = `uc_${s}`;

  const body = [
    `<defs>`,
    `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="0%">`,
    `<stop offset="0%" stop-color="${escapeXml(c0)}"/>`,
    `<stop offset="55%" stop-color="${escapeXml(c1)}"/>`,
    `<stop offset="100%" stop-color="${escapeXml(c2)}"/>`,
    `</linearGradient>`,
    `<clipPath id="${clipId}"><rect x="6" y="6" width="188" height="188" rx="22"/></clipPath>`,
    `</defs>`,
    `<rect x="0" y="0" width="${SIZE}" height="${SIZE}" fill="#000000"/>`,
    `<g clip-path="url(#${clipId})">`,
    `<rect x="6" y="6" width="188" height="188" rx="22" fill="${BG}"/>`,
    `<rect x="6" y="6" width="188" height="6" fill="url(#${gradId})"/>`,
    `</g>`,
    `<rect x="6" y="6" width="188" height="188" rx="22" fill="none" stroke="${CARD_BORDER}" stroke-width="2"/>`,

    // Platform badge pill
    `<rect x="16" y="21" width="${pillW}" height="18" rx="5" fill="#1E2433" stroke="${escapeXml(c0)}" stroke-width="1.2"/>`,
    `<text x="${16 + pillW / 2}" y="33.5" font-family="${FONT}" font-size="10.5" font-weight="800" text-anchor="middle" fill="${TEXT}">${escapeXml(badge)}</text>`,

    // Metric title
    `<text x="${titleX}" y="34" font-family="${FONT}" font-size="12" font-weight="700" letter-spacing="0.3" fill="#CBD5E1">${escapeXml(titleText)}</text>`,

    // AUTO / LOCK pill
    `<rect x="148" y="21" width="36" height="18" rx="5" fill="${modeBg}" stroke="${modeStroke}" stroke-width="1"/>`,
    `<text x="166" y="33" font-family="${FONT}" font-size="9.5" font-weight="800" text-anchor="middle" fill="${modeText}">${modeLabel}</text>`,

    // Center hero metric
    `<text x="100" y="108" font-family="${FONT}" font-size="${heroFontSize}" font-weight="800" text-anchor="middle" fill="${escapeXml(heroColor)}">${escapeXml(valueText)}</text>`,

    // Progress bar
    `<rect x="22" y="128" width="156" height="12" rx="6" fill="${TRACK}"/>`,
    fillW > 0
      ? `<rect x="22" y="${pct === null ? 131 : 128}" width="${fillW}" height="${pct === null ? 6 : 12}" rx="${pct === null ? 3 : 6}" fill="${escapeXml(barColor)}" opacity="${pct === null ? '0.85' : '1'}"/>`
      : '',

    // Footer left / right
    `<text x="22" y="169" font-family="${FONT}" font-size="15" font-weight="600" fill="${MUTED}">${escapeXml(subLeft)}</text>`,
    `<text x="178" y="169" font-family="${FONT}" font-size="15" font-weight="600" text-anchor="end" fill="${MUTED}">${escapeXml(subRight)}</text>`,
  ].join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">${body}</svg>`;
  return {
    svg,
    dataUrl: toDataUrl(svg),
    animated: false,
    discreteKey: `${s}|${selectionMode}|${usageState?.activeProvider || 'antigravity'}|${metric.title}|${valueText}|${pct ?? ''}|${subLeft}|${subRight}`,
  };
}
