/**
 * Loads pre-built 200x200 commercial/open-source-safe pixel-art PNG tiles
 * and pre-decoded zlib RGBA buffers into memory for crisp PNG compositing.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TILES_DIR = path.resolve(__dirname, '..', 'assets', 'art', 'tiles');
const PERSONA_COUNT = 4;
const EXPECTED_RGBA_LEN = 200 * 200 * 4;
export const LOUNGE_BG_W = 820;
export const LOUNGE_BG_H = 196;
const EXPECTED_LOUNGE_RGBA_LEN = LOUNGE_BG_W * LOUNGE_BG_H * 4;
const LEGACY_LOUNGE_RGBA_LEN = 458 * 196 * 4;
export const HEAD_SM_W = 26;
export const HEAD_SM_H = 24;
export const HEAD_LG_W = 36;
export const HEAD_LG_H = 34;
export const HEAD_XL_W = 44;
export const HEAD_XL_H = 40;
const EXPECTED_HEAD_SM_LEN = HEAD_SM_W * HEAD_SM_H * 4;
const EXPECTED_HEAD_LG_LEN = HEAD_LG_W * HEAD_LG_H * 4;
const EXPECTED_HEAD_XL_LEN = HEAD_XL_W * HEAD_XL_H * 4;

const TILE_CACHE = new Map();
const RGBA_CACHE = new Map();
let loaded = false;

function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  if (!fs.existsSync(TILES_DIR)) return;
  let files;
  try {
    files = fs.readdirSync(TILES_DIR);
  } catch {
    return;
  }
  for (const fname of files) {
    if (fname.endsWith('.png')) {
      const key = fname.slice(0, -4);
      try {
        const buf = fs.readFileSync(path.join(TILES_DIR, fname));
        TILE_CACHE.set(key, `data:image/png;base64,${buf.toString('base64')}`);
      } catch {
        // ignore unreadable tile
      }
    } else if (fname.endsWith('.rgba.z')) {
      const key = fname.slice(0, -7);
      try {
        const compressed = fs.readFileSync(path.join(TILES_DIR, fname));
        const raw = zlib.inflateSync(compressed);
        let expected = EXPECTED_RGBA_LEN;
        if (key === 'lounge_bg') {
          if (raw.length === EXPECTED_LOUNGE_RGBA_LEN || raw.length === LEGACY_LOUNGE_RGBA_LEN) {
            expected = raw.length;
          } else {
            expected = EXPECTED_LOUNGE_RGBA_LEN;
          }
        } else if (key.startsWith('head_') && key.endsWith('_sm')) {
          expected = EXPECTED_HEAD_SM_LEN;
        } else if (key.startsWith('head_') && key.endsWith('_lg')) {
          expected = EXPECTED_HEAD_LG_LEN;
        } else if (key.startsWith('head_') && key.endsWith('_xl')) {
          expected = EXPECTED_HEAD_XL_LEN;
        }
        if (raw.length === expected) {
          RGBA_CACHE.set(key, new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
        }
      } catch {
        // ignore unreadable rgba buffer
      }
    }
  }
}

export function hasArtTiles() {
  ensureLoaded();
  return RGBA_CACHE.has('desk_empty') || TILE_CACHE.has('desk_empty');
}

export function hasLoungeBg() {
  ensureLoaded();
  return RGBA_CACHE.has('lounge_bg');
}

export function getLoungeBgRgba() {
  ensureLoaded();
  return RGBA_CACHE.get('lounge_bg') || null;
}

export function getLoungeBgInfo() {
  const rgba = getLoungeBgRgba();
  if (!rgba) return null;
  const width = Math.round(rgba.length / (LOUNGE_BG_H * 4));
  return {
    rgba,
    width,
    height: LOUNGE_BG_H,
  };
}

/**
 * Resolve pre-extracted transparent RGBA head cutout for a canonical persona (0..3).
 * @param {number} avatarId
 * @param {'sm'|'lg'|'xl'} [size='sm']
 * @returns {{ rgba: Uint8Array, width: number, height: number }|null}
 */
export function getPersonaHeadRgba(avatarId, size = 'sm') {
  ensureLoaded();
  const idx = Math.abs(Math.trunc(Number(avatarId) || 0)) % PERSONA_COUNT;
  const suffix = size === 'xl' ? 'xl' : (size === 'lg' ? 'lg' : 'sm');
  let rgba = RGBA_CACHE.get(`head_${idx}_${suffix}`);
  let outSuffix = suffix;
  if (!rgba && suffix === 'xl') {
    rgba = RGBA_CACHE.get(`head_${idx}_lg`);
    outSuffix = 'lg';
  }
  if (!rgba) return null;
  const dims =
    outSuffix === 'xl'
      ? { width: HEAD_XL_W, height: HEAD_XL_H }
      : (outSuffix === 'lg'
          ? { width: HEAD_LG_W, height: HEAD_LG_H }
          : { width: HEAD_SM_W, height: HEAD_SM_H });
  return {
    rgba,
    ...dims,
  };
}

function resolveTileKey(norm) {
  const status = norm?.status || 'idle';
  const occupied = Boolean(norm?.occupied);
  const pinned = Boolean(norm?.pinned);

  if (status === 'idle' && !occupied && !pinned) {
    return ['desk_empty'];
  }

  const personaIdx = Math.abs(Math.trunc(Number(norm?.avatarId) || 0)) % PERSONA_COUNT;
  if (status === 'idle') {
    return [`emp_${personaIdx}_idle`, `emp_${personaIdx}_working`, 'desk_empty'];
  }

  return [`emp_${personaIdx}_${status}`, `emp_${personaIdx}_working`];
}

/**
 * Resolve the base PNG data URL for a normalized DeskSlot.
 * @param {object} norm
 * @returns {string|null}
 */
export function getDeskArtDataUrl(norm) {
  ensureLoaded();
  if (!TILE_CACHE.size) return null;
  for (const key of resolveTileKey(norm)) {
    const hit = TILE_CACHE.get(key);
    if (hit) return hit;
  }
  return null;
}

/**
 * Resolve the pre-decoded 200x200 Uint8Array RGBA buffer for a normalized DeskSlot.
 * @param {object} norm
 * @returns {Uint8Array|null}
 */
export function getDeskArtRgba(norm) {
  ensureLoaded();
  if (!RGBA_CACHE.size) return null;
  for (const key of resolveTileKey(norm)) {
    const hit = RGBA_CACHE.get(key);
    if (hit) return hit;
  }
  return null;
}
