import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_PATH, DESKS_PER_PAGE } from './protocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_FILE = path.resolve(__dirname, '..', 'config', 'office.config.default.json');

export const BUILTIN_DEFAULT_CONFIG = Object.freeze({
  version: 1,
  animationFps: 10,
  approvalEscalateMs: 1500,
  doneAutoClearMs: 60000,
  staleTimeoutMs: 600000,
  geminiDesktopWatch: true,
  pinnedDesks: [],
  personas: {},
});

function readDefaultConfigFile() {
  try {
    const raw = fs.readFileSync(DEFAULT_CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...BUILTIN_DEFAULT_CONFIG, ...parsed };
    }
  } catch {
    // Fallback to built-in defaults
  }
  return { ...BUILTIN_DEFAULT_CONFIG };
}

function clampRangeInt(value, fallback, min = 1, max = 15) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function clampPositiveInt(value, fallback, min = 0) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.floor(n);
}

function normalizeBoolean(value, fallback = true) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  return Boolean(fallback);
}

function normalizePin(rawPin) {
  if (!rawPin || typeof rawPin !== 'object') return null;
  const slotNum = Number(rawPin.slot);
  if (!Number.isInteger(slotNum) || slotNum < 0 || slotNum >= DESKS_PER_PAGE) return null;

  const avatarNum = rawPin.avatarId === undefined || rawPin.avatarId === null || rawPin.avatarId === ''
    ? null
    : Number(rawPin.avatarId);
  const avatarId = Number.isInteger(avatarNum) && avatarNum >= 0 && avatarNum <= 7 ? avatarNum : null;

  return {
    slot: slotNum,
    label: String(rawPin.label || '').trim(),
    source: String(rawPin.source || '').trim().toLowerCase(),
    role: String(rawPin.role || '').trim(),
    avatarId,
    appName: String(rawPin.appName || '').trim(),
  };
}

function normalizePersonas(rawPersonas) {
  if (!rawPersonas || typeof rawPersonas !== 'object' || Array.isArray(rawPersonas)) return {};
  const result = {};
  for (const [key, val] of Object.entries(rawPersonas)) {
    const cleanKey = String(key || '').trim();
    if (!cleanKey || !val || typeof val !== 'object') continue;
    const entry = {};
    if (val.displayName !== undefined && String(val.displayName).trim()) {
      entry.displayName = String(val.displayName).trim();
    }
    if (val.avatarId !== undefined && val.avatarId !== null && val.avatarId !== '') {
      const av = Number(val.avatarId);
      if (Number.isInteger(av) && av >= 0 && av <= 7) {
        entry.avatarId = av;
      }
    }
    if (val.appName !== undefined && String(val.appName).trim()) {
      entry.appName = String(val.appName).trim();
    }
    if (val.role !== undefined && String(val.role).trim()) {
      entry.role = String(val.role).trim();
    }
    if (Object.keys(entry).length > 0) {
      result[cleanKey] = entry;
    }
  }
  return result;
}

/**
 * Normalize a partial or full office config object against defaults.
 * @param {object} rawConfig
 * @returns {object}
 */
export function normalizeConfig(rawConfig) {
  const defaults = readDefaultConfigFile();
  const input = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};

  const seenSlots = new Set();
  const pinnedDesks = [];
  if (Array.isArray(input.pinnedDesks)) {
    for (const item of input.pinnedDesks) {
      const pin = normalizePin(item);
      if (pin && !seenSlots.has(pin.slot)) {
        seenSlots.add(pin.slot);
        pinnedDesks.push(pin);
      }
    }
    pinnedDesks.sort((a, b) => a.slot - b.slot);
  }

  return {
    version: 1,
    animationFps: clampRangeInt(input.animationFps, defaults.animationFps ?? 10, 1, 15),
    approvalEscalateMs: clampPositiveInt(input.approvalEscalateMs, defaults.approvalEscalateMs, 0),
    doneAutoClearMs: clampPositiveInt(input.doneAutoClearMs, defaults.doneAutoClearMs, 100),
    staleTimeoutMs: clampPositiveInt(input.staleTimeoutMs, defaults.staleTimeoutMs, 1000),
    geminiDesktopWatch: normalizeBoolean(input.geminiDesktopWatch, defaults.geminiDesktopWatch ?? true),
    pinnedDesks,
    personas: normalizePersonas(input.personas),
  };
}

/**
 * Load config from disk, falling back cleanly to config/office.config.default.json.
 * @param {string} [configPath]
 * @returns {object}
 */
export function loadConfig(configPath = CONFIG_PATH) {
  const target = configPath || CONFIG_PATH;
  try {
    const raw = fs.readFileSync(target, 'utf8');
    const parsed = JSON.parse(raw);
    return normalizeConfig(parsed);
  } catch {
    return normalizeConfig(readDefaultConfigFile());
  }
}

/**
 * Atomically validate and save config to disk.
 * @param {object} nextConfig
 * @param {string} [configPath]
 * @returns {object}
 */
export function saveConfig(nextConfig, configPath = CONFIG_PATH) {
  const target = configPath || CONFIG_PATH;
  const normalized = normalizeConfig(nextConfig);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${target}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tmpPath, target);
  return normalized;
}
