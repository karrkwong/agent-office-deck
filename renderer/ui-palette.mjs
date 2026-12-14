/**
 * Shared color palettes, avatar skins, source badges, and SVG/XML helpers
 * for the Agent Office Deck pixel-art renderer.
 * Zero external dependencies (pure Node.js ESM).
 */

export const DESK_WIDTH = 200;
export const DESK_HEIGHT = 200;
export const BANNER_WIDTH = 458;
export const BANNER_HEIGHT = 196;
export const PIXEL_GRID_SIZE = 32;
export const PIXEL_SCALE = DESK_WIDTH / PIXEL_GRID_SIZE; // 6.25
export const ANIMATION_FRAME_COUNT = 8;

export const WORKING_LED_RAMP = [
  '#0284c7',
  '#0ea5e9',
  '#22d3ee',
  '#67e8f9',
  '#a5f3fc',
  '#67e8f9',
  '#22d3ee',
  '#0ea5e9'
];

export const WORKING_LAMP_RAMP = [
  '#16a34a',
  '#22c55e',
  '#4ade80',
  '#86efac',
  '#bbf7d0',
  '#86efac',
  '#4ade80',
  '#22c55e'
];

export const APPROVAL_BORDER_RAMP = [
  '#f59e0b',
  '#f97316',
  '#ef4444',
  '#dc2626',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#fbbf24'
];

export const APPROVAL_ACCENT_RAMP = [
  '#fde047',
  '#fed7aa',
  '#ffffff',
  '#fecaca',
  '#fde047',
  '#fef08a',
  '#ffffff',
  '#fed7aa'
];

export const APPROVAL_BG_RAMP = [
  '#78350f',
  '#7c2d12',
  '#7f1d1d',
  '#991b1b',
  '#7f1d1d',
  '#7c2d12',
  '#78350f',
  '#92400e'
];

export const ERROR_BORDER_RAMP = [
  '#7f1d1d',
  '#991b1b',
  '#b91c1c',
  '#dc2626',
  '#ef4444',
  '#dc2626',
  '#b91c1c',
  '#991b1b'
];

export const OFFICE_COLORS = {
  bgDeep: '#0d1117',
  floorA: '#131922',
  floorB: '#171f2b',
  floorWoodA: '#1c1816',
  floorWoodB: '#221c18',
  cubicleWall: '#253042',
  cubicleWallTop: '#334155',
  cubicleWallShade: '#1a2230',
  cubicleDivider: '#2c384b',
  deskTopLight: '#8a5a36',
  deskTop: '#704729',
  deskEdge: '#4d2f1a',
  deskShadow: '#2a180d',
  chairBack: '#334155',
  chairRim: '#475569',
  chairDark: '#1e293b',
  monitorBezel: '#1e293b',
  monitorRim: '#475569',
  monitorStand: '#334155',
  keyboardDark: '#334155',
  keyboardKeys: '#cbd5e1',
  mugWhite: '#e2e8f0',
  mugCoffee: '#78350f',
  mugSteam: '#cbd5e1',
  nameplateBg: '#0b1017',
  nameplateBorder: '#273244',
  textPrimary: '#f8fafc',
  textMuted: '#94a3b8',
  textDim: '#64748b'
};

export const STATE_THEMES = {
  idle: {
    border: '#253042',
    accent: '#475569',
    glow: 'none',
    lamp: '#475569',
    screenBg: '#0b111c',
    pillBg: '#1e293b',
    pillText: '#94a3b8'
  },
  working: {
    border: '#0284c7',
    accent: '#22d3ee',
    glow: '#0ea5e9',
    lamp: '#22c55e',
    screenBg: '#082f49',
    pillBg: '#0c4a6e',
    pillText: '#e0f2fe'
  },
  approval: {
    borderFrame0: '#f59e0b',
    borderFrame1: '#ef4444',
    accentFrame0: '#fde047',
    accentFrame1: '#fb7185',
    border: '#f59e0b',
    accent: '#fbbf24',
    glow: '#ef4444',
    lamp: '#fbbf24',
    screenBg: '#451a03',
    pillBg: '#991b1b',
    pillText: '#fef08a'
  },
  done: {
    border: '#10b981',
    accent: '#34d399',
    glow: '#059669',
    lamp: '#34d399',
    screenBg: '#064e3b',
    pillBg: '#065f46',
    pillText: '#d1fae5'
  },
  error: {
    border: '#991b1b',
    borderFrame0: '#991b1b',
    borderFrame1: '#dc2626',
    accent: '#ef4444',
    glow: '#7f1d1d',
    lamp: '#ef4444',
    screenBg: '#1e3a8a',
    pillBg: '#7f1d1d',
    pillText: '#fecaca'
  }
};

export const SOURCE_BADGES = {
  antigravity: {
    label: 'AGY',
    bg: '#1d4ed8',
    fg: '#eff6ff',
    border: '#60a5fa'
  },
  'claude-code': {
    label: 'CC',
    bg: '#c2410c',
    fg: '#fff7ed',
    border: '#fb923c'
  },
  gemini: {
    label: 'GEM',
    bg: '#4338ca',
    fg: '#eef2ff',
    border: '#818cf8'
  },
  codex: {
    label: 'CDX',
    bg: '#0f766e',
    fg: '#f0fdfa',
    border: '#2dd4bf'
  },
  openclaw: {
    label: 'OCW',
    bg: '#7e22ce',
    fg: '#faf5ff',
    border: '#c084fc'
  },
  custom: {
    label: 'API',
    bg: '#374151',
    fg: '#f9fafb',
    border: '#9ca3af'
  }
};

export const FILTER_LABELS = {
  all: { short: 'ALL', full: 'ALL AGENTS', bg: '#1e293b', border: '#38bdf8', fg: '#e0f2fe' },
  active: { short: 'ACT', full: 'ACTIVE ONLY', bg: '#064e3b', border: '#34d399', fg: '#d1fae5' },
  antigravity: { short: 'AGY', full: 'ANTIGRAVITY', bg: '#1e3a8a', border: '#60a5fa', fg: '#dbeafe' },
  'claude-code': { short: 'CC', full: 'CLAUDE CODE', bg: '#7c2d12', border: '#fb923c', fg: '#ffedd5' },
  gemini: { short: 'GEM', full: 'GEMINI', bg: '#312e81', border: '#818cf8', fg: '#e0e7ff' }
};

export const AVATAR_PALETTES = [
  {
    id: 0,
    name: 'Nova',
    skin: '#f6c8a8',
    skinShadow: '#d9a17e',
    hair: '#4a2c1d',
    hairHighlight: '#724630',
    hairStyle: 'spiky',
    shirt: '#0284c7',
    shirtShadow: '#0369a1',
    accessory: 'headphones',
    accessoryColor: '#cbd5e1',
    accessoryAccent: '#38bdf8'
  },
  {
    id: 1,
    name: 'Ada',
    skin: '#f3cfb6',
    skinShadow: '#d4a383',
    hair: '#9a3412',
    hairHighlight: '#c2410c',
    hairStyle: 'bob',
    shirt: '#7c3aed',
    shirtShadow: '#5b21b6',
    accessory: 'glasses',
    accessoryColor: '#e2e8f0',
    accessoryAccent: '#38bdf8'
  },
  {
    id: 2,
    name: 'Byte',
    skin: '#e0ac84',
    skinShadow: '#be845b',
    hair: '#eab308',
    hairHighlight: '#fde047',
    hairStyle: 'short',
    shirt: '#1e3a8a',
    shirtShadow: '#172554',
    accessory: 'cap',
    accessoryColor: '#dc2626',
    accessoryAccent: '#f8fafc'
  },
  {
    id: 3,
    name: 'Kuro',
    skin: '#f1c29b',
    skinShadow: '#ce956d',
    hair: '#0f172a',
    hairHighlight: '#334155',
    hairStyle: 'swept',
    shirt: '#d97706',
    shirtShadow: '#b45309',
    accessory: 'visor',
    accessoryColor: '#22d3ee',
    accessoryAccent: '#0891b2'
  },
  {
    id: 4,
    name: 'Mochi',
    skin: '#fde0cc',
    skinShadow: '#e2b599',
    hair: '#ec4899',
    hairHighlight: '#f9a8d4',
    hairStyle: 'long',
    shirt: '#0d9488',
    shirtShadow: '#0f766e',
    accessory: 'headset',
    accessoryColor: '#f8fafc',
    accessoryAccent: '#f472b6'
  },
  {
    id: 5,
    name: 'Sage',
    skin: '#9c6644',
    skinShadow: '#7f4f32',
    hair: '#292524',
    hairHighlight: '#44403c',
    hairStyle: 'curly',
    shirt: '#15803d',
    shirtShadow: '#166534',
    accessory: 'glasses',
    accessoryColor: '#fbbf24',
    accessoryAccent: '#fef08a'
  },
  {
    id: 6,
    name: 'Pixel',
    skin: '#f4c7a1',
    skinShadow: '#d39f77',
    hair: '#2563eb',
    hairHighlight: '#60a5fa',
    hairStyle: 'short',
    shirt: '#ea580c',
    shirtShadow: '#c2410c',
    accessory: 'beanie',
    accessoryColor: '#4f46e5',
    accessoryAccent: '#a5b4fc'
  },
  {
    id: 7,
    name: 'Alex',
    skin: '#c68b59',
    skinShadow: '#9e693d',
    hair: '#cbd5e1',
    hairHighlight: '#f1f5f9',
    hairStyle: 'parted',
    shirt: '#be123c',
    shirtShadow: '#9f1239',
    accessory: 'bowtie',
    accessoryColor: '#fbbf24',
    accessoryAccent: '#fef3c7'
  }
];

export function getAvatarPalette(avatarId) {
  const num = Number.isFinite(Number(avatarId)) ? Math.abs(Math.trunc(Number(avatarId))) : 0;
  return AVATAR_PALETTES[num % AVATAR_PALETTES.length];
}

export function getSourceBadge(source) {
  if (!source) return null;
  return SOURCE_BADGES[source] || SOURCE_BADGES.custom;
}

export function getFilterMeta(filter) {
  return FILTER_LABELS[filter] || FILTER_LABELS.all;
}

export function sanitizeXmlText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

export function escapeXml(value) {
  return sanitizeXmlText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function truncateLabel(text, maxLen = 12) {
  const clean = sanitizeXmlText(text).trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  if (maxLen <= 1) return clean.slice(0, maxLen);
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function svgToDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export class LruCache {
  constructor(maxSize = 256) {
    this.maxSize = maxSize;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;
    const val = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    this.map.set(key, value);
  }

  clear() {
    this.map.clear();
  }

  get size() {
    return this.map.size;
  }
}
