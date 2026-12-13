/**
 * Pure Node.js 200x200 RGBA PNG compositor for Ulanzi D200X desk keys.
 * Composites pre-decoded pixel-art scenes with 10 FPS animated overlays,
 * badges, rounded borders, and crisp bitmap-font nameplates.
 * Zero external dependencies.
 */
import zlib from 'node:zlib';
import {
  DESK_WIDTH,
  DESK_HEIGHT,
  OFFICE_COLORS,
  WORKING_LED_RAMP,
  WORKING_LAMP_RAMP,
  APPROVAL_BORDER_RAMP,
  APPROVAL_ACCENT_RAMP,
  APPROVAL_BG_RAMP,
  ERROR_BORDER_RAMP,
  getAvatarPalette,
  getSourceBadge,
  truncateLabel,
} from './ui-palette.mjs';
import { getPersonaHeadRgba } from './art-loader.mjs';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = data.length;
  const out = Buffer.allocUnsafe(12 + len);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, 'ascii');
  if (len > 0) data.copy(out, 8);
  const crcVal = crc32(out.subarray(4, 8 + len));
  out.writeUInt32BE(crcVal, 8 + len);
  return out;
}

/**
 * Encode a 200x200 RGBA Uint8Array into a valid PNG Buffer.
 * @param {Uint8Array} rgba
 * @param {number} [width=DESK_WIDTH]
 * @param {number} [height=DESK_HEIGHT]
 * @returns {Buffer}
 */
export function encodeRgbaToPng(rgba, width = DESK_WIDTH, height = DESK_HEIGHT) {
  const rowBytes = width * 3;
  const raw = Buffer.allocUnsafe((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dstOff = y * (rowBytes + 1);
    raw[dstOff] = 1; // filter type 1 (Sub)
    let pR = 0;
    let pG = 0;
    let pB = 0;
    const srcRow = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const s = srcRow + x * 4;
      const r = rgba[s] & 0xf8;
      const g = rgba[s + 1] & 0xfc;
      const b = rgba[s + 2] & 0xf8;
      const d = dstOff + 1 + x * 3;
      raw[d] = (r - pR) & 0xff;
      raw[d + 1] = (g - pG) & 0xff;
      raw[d + 2] = (b - pB) & 0xff;
      pR = r;
      pG = g;
      pB = b;
    }
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 4 });

  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function parseHex(hex) {
  const clean = String(hex || '#000000').replace('#', '');
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean.padEnd(6, '0');
  const num = Number.parseInt(full.slice(0, 6), 16) || 0;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function blendPixel(rgba, w, h, x, y, r, g, b, alpha = 255) {
  if (x < 0 || x >= w || y < 0 || y >= h || alpha <= 0) return;
  const idx = (y * w + x) * 4;
  if (alpha >= 255) {
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
    return;
  }
  const a = alpha / 255;
  const inv = 1 - a;
  rgba[idx] = Math.round(r * a + rgba[idx] * inv);
  rgba[idx + 1] = Math.round(g * a + rgba[idx + 1] * inv);
  rgba[idx + 2] = Math.round(b * a + rgba[idx + 2] * inv);
  rgba[idx + 3] = 255;
}

export function fillRect(rgba, w, h, x, y, rw, rh, hex, alpha = 255) {
  const [r, g, b] = parseHex(hex);
  const x0 = Math.max(0, Math.trunc(x));
  const y0 = Math.max(0, Math.trunc(y));
  const x1 = Math.min(w, Math.trunc(x + rw));
  const y1 = Math.min(h, Math.trunc(y + rh));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      blendPixel(rgba, w, h, px, py, r, g, b, alpha);
    }
  }
}

function insideRoundedRect(px, py, x, y, rw, rh, rad) {
  const r = Math.max(0, Math.min(rad, rw / 2, rh / 2));
  const cx = Math.max(x + r, Math.min(px, x + rw - 1 - r));
  const cy = Math.max(y + r, Math.min(py, y + rh - 1 - r));
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

export function drawRoundedRect(rgba, w, h, x, y, rw, rh, rad, fillHex, fillAlpha = 255, strokeHex = null, strokeWidth = 0) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(w, Math.ceil(x + rw));
  const y1 = Math.min(h, Math.ceil(y + rh));
  const [fr, fg, fb] = fillHex ? parseHex(fillHex) : [0, 0, 0];
  const [sr, sg, sb] = strokeHex ? parseHex(strokeHex) : [0, 0, 0];
  const sw = Math.max(0, strokeWidth);

  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      if (!insideRoundedRect(px + 0.5, py + 0.5, x, y, rw, rh, rad)) continue;
      let isBorder = false;
      if (sw > 0 && strokeHex) {
        if (
          px < x + sw ||
          px >= x + rw - sw ||
          py < y + sw ||
          py >= y + rh - sw ||
          !insideRoundedRect(px + 0.5, py + 0.5, x + sw, y + sw, rw - 2 * sw, rh - 2 * sw, Math.max(0, rad - sw))
        ) {
          isBorder = true;
        }
      }
      if (isBorder) {
        blendPixel(rgba, w, h, px, py, sr, sg, sb, 255);
      } else if (fillHex && fillAlpha > 0) {
        blendPixel(rgba, w, h, px, py, fr, fg, fb, fillAlpha);
      }
    }
  }
}

export function fillCircle(rgba, w, h, cx, cy, r, hex, alpha = 255) {
  const [cr, cg, cb] = parseHex(hex);
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(w, Math.ceil(cx + r));
  const y1 = Math.min(h, Math.ceil(cy + r));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) {
        blendPixel(rgba, w, h, px, py, cr, cg, cb, alpha);
      }
    }
  }
}

export function strokeCircle(rgba, w, h, cx, cy, r, thickness, hex, alpha = 255) {
  const [cr, cg, cb] = parseHex(hex);
  const outer2 = r * r;
  const inner = Math.max(0, r - thickness);
  const inner2 = inner * inner;
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(w, Math.ceil(cx + r));
  const y1 = Math.min(h, Math.ceil(cy + r));
  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= outer2 && d2 >= inner2) {
        blendPixel(rgba, w, h, px, py, cr, cg, cb, alpha);
      }
    }
  }
}

// Crisp 5x7 ASCII bitmap pixel font (each glyph is 7 strings of 5 bits '0'/'1')
const FONT_5X7 = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '<': ['00010', '00100', '01000', '10000', '01000', '00100', '00010'],
  '>': ['01000', '00100', '00010', '00001', '00010', '00100', '01000'],
  '[': ['01110', '01000', '01000', '01000', '01000', '01000', '01110'],
  ']': ['01110', '00010', '00010', '00010', '00010', '00010', '01110'],
  '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
  "'": ['00100', '00100', '00000', '00000', '00000', '00000', '00000'],
  '…': ['00000', '00000', '00000', '00000', '00000', '10101', '00000'],
};

export function drawBitmapText(rgba, w, h, rawText, cx, y, scale, hex, align = 'center') {
  const text = String(rawText || '').toUpperCase();
  if (!text) return;
  const [r, g, b] = parseHex(hex);
  const s = Math.max(1, Math.trunc(scale));
  const charW = 5 * s;
  const gap = s;
  const totalW = text.length * charW + Math.max(0, text.length - 1) * gap;
  let startX = align === 'center' ? Math.round(cx - totalW / 2) : Math.round(cx);

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    for (let gy = 0; gy < 7; gy += 1) {
      const row = glyph[gy];
      for (let gx = 0; gx < 5; gx += 1) {
        if (row[gx] === '1') {
          for (let sy = 0; sy < s; sy += 1) {
            for (let sx = 0; sx < s; sx += 1) {
              blendPixel(rgba, w, h, startX + gx * s + sx, Math.round(y) + gy * s + sy, r, g, b, 255);
            }
          }
        }
      }
    }
    startX += charW + gap;
  }
}

export function drawAlertTriangle(rgba, w, h, offsetX, offsetY, scale, frame) {
  const outer = APPROVAL_BORDER_RAMP[frame];
  const inner = APPROVAL_ACCENT_RAMP[frame];
  const dy = [0, -1, -1, 0, 0, -1, -1, 0][frame];
  const oy = offsetY + dy * scale;
  const rects = [
    [7, 2, 2, 2, outer],
    [6, 4, 4, 2, outer],
    [5, 6, 6, 2, outer],
    [4, 8, 8, 2, outer],
    [3, 10, 10, 2, outer],
    [2, 12, 12, 2, outer],
    [7, 5, 2, 4, inner],
    [7, 11, 2, 2, inner],
  ];
  for (const [rx, ry, rw, rh, col] of rects) {
    fillRect(rgba, w, h, offsetX + rx * scale, oy + ry * scale, rw * scale, rh * scale, col);
  }
}

function drawClearCheckmark(rgba, w, h, offsetX, offsetY, scale) {
  fillRect(rgba, w, h, offsetX + 3 * scale, offsetY + 3 * scale, 10 * scale, 10 * scale, '#065f46');
  fillRect(rgba, w, h, offsetX + 4 * scale, offsetY + 4 * scale, 8 * scale, 8 * scale, '#10b981');
  const checks = [
    [10, 6], [9, 7], [8, 8], [7, 9], [6, 8], [5, 7],
  ];
  for (const [cx, cy] of checks) {
    fillRect(rgba, w, h, offsetX + cx * scale, offsetY + cy * scale, scale, scale, '#ecfdf5');
  }
}

function copyShiftedRgba(dstRgba, srcRgba, w, h, dy = 0) {
  const [bgR, bgG, bgB] = parseHex(OFFICE_COLORS.bgDeep);
  for (let y = 0; y < h; y += 1) {
    const srcY = y - dy;
    const dstRow = y * w * 4;
    if (srcY < 0 || srcY >= h) {
      for (let x = 0; x < w; x += 1) {
        const idx = dstRow + x * 4;
        dstRgba[idx] = bgR;
        dstRgba[idx + 1] = bgG;
        dstRgba[idx + 2] = bgB;
        dstRgba[idx + 3] = 255;
      }
    } else {
      const srcRow = srcY * w * 4;
      dstRgba.set(srcRgba.subarray(srcRow, srcRow + w * 4), dstRow);
    }
  }
}

export const CANONICAL_DESK_PERSONAS = [
  {
    id: 0,
    name: 'Nova',
    hair: '#6b3e26',
    hairHi: '#925736',
    skin: '#f6c8a8',
    skinShadow: '#d9a17e',
    shirt: '#3b76b8',
    shirtDark: '#26538d',
    sleeve: '#3b76b8',
    trim: '#e2e8f0',
    pants: '#263244',
    shoes: '#e2e8f0',
    accessory: 'headphones',
    accMain: '#cbd5e1',
    accAlt: '#38bdf8',
  },
  {
    id: 1,
    name: 'Ada',
    hair: '#5c3317',
    hairHi: '#7c4a26',
    skin: '#f3cfb6',
    skinShadow: '#d4a383',
    shirt: '#9b6bb5',
    shirtDark: '#72498a',
    sleeve: '#9b6bb5',
    trim: '#e2e8f0',
    pants: '#263244',
    shoes: '#d4a373',
    accessory: 'glasses',
    accMain: '#e2e8f0',
    accAlt: '#94a3b8',
  },
  {
    id: 2,
    name: 'Byte',
    hair: '#eab308',
    hairHi: '#fde047',
    skin: '#e0ac84',
    skinShadow: '#be845b',
    shirt: '#2c7a72',
    shirtDark: '#1d5550',
    sleeve: '#e2e8f0',
    trim: '#f8fafc',
    pants: '#263244',
    shoes: '#e2e8f0',
    accessory: 'cap',
    accMain: '#b84a39',
    accAlt: '#fde68a',
  },
  {
    id: 3,
    name: 'Mochi',
    hair: '#ebb29e',
    hairHi: '#f6cfc0',
    skin: '#fde0cc',
    skinShadow: '#e2b599',
    shirt: '#5ec4be',
    shirtDark: '#3b9894',
    sleeve: '#5ec4be',
    trim: '#f8fafc',
    pants: '#263244',
    shoes: '#f8fafc',
    accessory: 'cat_headset',
    accMain: '#f8fafc',
    accAlt: '#f9a8d4',
  },
];

export function blitRgbaSprite(dstRgba, dstW, dstH, srcRgba, srcW, srcH, dstX, dstY, options = {}) {
  if (!srcRgba) return;
  const flipX = Boolean(options.flipX);
  const alphaFrac = options.alphaFrac === undefined ? 1 : Math.max(0, Math.min(1, Number(options.alphaFrac)));
  if (alphaFrac <= 0.01) return;
  const xStart = Math.round(dstX);
  const yStart = Math.round(dstY);

  for (let y = 0; y < srcH; y += 1) {
    const dy = yStart + y;
    if (dy < 0 || dy >= dstH) continue;
    for (let x = 0; x < srcW; x += 1) {
      const dx = xStart + x;
      if (dx < 0 || dx >= dstW) continue;
      const sx = flipX ? srcW - 1 - x : x;
      const sIdx = (y * srcW + sx) * 4;
      const sa = (srcRgba[sIdx + 3] * alphaFrac) / 255;
      if (sa <= 0.02) continue;
      const dIdx = (dy * dstW + dx) * 4;
      if (sa >= 0.99) {
        dstRgba[dIdx] = srcRgba[sIdx];
        dstRgba[dIdx + 1] = srcRgba[sIdx + 1];
        dstRgba[dIdx + 2] = srcRgba[sIdx + 2];
        dstRgba[dIdx + 3] = 255;
      } else {
        const inv = 1 - sa;
        dstRgba[dIdx] = Math.round(srcRgba[sIdx] * sa + dstRgba[dIdx] * inv);
        dstRgba[dIdx + 1] = Math.round(srcRgba[sIdx + 1] * sa + dstRgba[dIdx + 1] * inv);
        dstRgba[dIdx + 2] = Math.round(srcRgba[sIdx + 2] * sa + dstRgba[dIdx + 2] * inv);
        dstRgba[dIdx + 3] = 255;
      }
    }
  }
}

const LEFT_HAND_TYPING = [
  [0, -6], [-2, -3], [1, 1], [-1, -5],
  [0, -7], [2, -2], [-1, 1], [1, -4],
];

const RIGHT_HAND_TYPING = [
  [1, 1], [0, -6], [-2, -4], [1, 1],
  [-1, -3], [0, -7], [2, -2], [-1, 1],
];

const WORKING_LAMP_PULSE = [0.94, 0.98, 1.0, 0.99, 0.95, 0.99, 1.0, 0.97];

function applyColorGain(rgba, w, h, rGain, gGain, bGain) {
  const len = w * h * 4;
  for (let i = 0; i < len; i += 4) {
    rgba[i] = Math.max(0, Math.min(255, Math.round(rgba[i] * rGain)));
    rgba[i + 1] = Math.max(0, Math.min(255, Math.round(rgba[i + 1] * gGain)));
    rgba[i + 2] = Math.max(0, Math.min(255, Math.round(rgba[i + 2] * bGain)));
  }
}

function addRadialLight(rgba, w, h, cx, cy, rx, ry, hex, maxStrength) {
  if (maxStrength <= 0 || rx <= 0 || ry <= 0) return;
  const [cr, cg, cb] = parseHex(hex);
  const x0 = Math.max(0, Math.floor(cx - rx));
  const x1 = Math.min(w, Math.ceil(cx + rx));
  const y0 = Math.max(0, Math.floor(cy - ry));
  const y1 = Math.min(h, Math.ceil(cy + ry));
  const invRx = 1 / rx;
  const invRy = 1 / ry;

  for (let y = y0; y < y1; y += 1) {
    const dy = (y + 0.5 - cy) * invRy;
    const dy2 = dy * dy;
    if (dy2 >= 1) continue;
    for (let x = x0; x < x1; x += 1) {
      const dx = (x + 0.5 - cx) * invRx;
      const d2 = dx * dx + dy2;
      if (d2 >= 1) continue;
      const falloff = (1 - Math.sqrt(d2)) ** 1.6 * maxStrength;
      const idx = (y * w + x) * 4;
      rgba[idx] = Math.min(255, Math.round(rgba[idx] + cr * falloff));
      rgba[idx + 1] = Math.min(255, Math.round(rgba[idx + 1] + cg * falloff));
      rgba[idx + 2] = Math.min(255, Math.round(rgba[idx + 2] + cb * falloff));
    }
  }
}

function shiftAndBlitHandBox(rgba, baseRgba, emptyRgba, w, h, box, dx, dy) {
  const { x0, x1, y0, y1, restoreY } = box;
  const captured = [];

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * w + x) * 4;
      const diff =
        Math.abs(baseRgba[idx] - emptyRgba[idx]) +
        Math.abs(baseRgba[idx + 1] - emptyRgba[idx + 1]) +
        Math.abs(baseRgba[idx + 2] - emptyRgba[idx + 2]);
      if (diff > 44) {
        captured.push([x, y, baseRgba[idx], baseRgba[idx + 1], baseRgba[idx + 2]]);
        if (y >= restoreY) {
          rgba[idx] = emptyRgba[idx];
          rgba[idx + 1] = emptyRgba[idx + 1];
          rgba[idx + 2] = emptyRgba[idx + 2];
          rgba[idx + 3] = 255;
        }
      }
    }
  }

  for (const [x, y, r, g, b] of captured) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
    const nIdx = (ny * w + nx) * 4;
    rgba[nIdx] = r;
    rgba[nIdx + 1] = g;
    rgba[nIdx + 2] = b;
    rgba[nIdx + 3] = 255;
  }
}

function animateWorkingHandsAndScreen(rgba, baseRgba, emptyRgba, w, h, frame) {
  const [ldx, ldy] = LEFT_HAND_TYPING[frame];
  const [rdx, rdy] = RIGHT_HAND_TYPING[frame];

  if (emptyRgba) {
    shiftAndBlitHandBox(rgba, baseRgba, emptyRgba, w, h, {
      x0: 85,
      x1: 95,
      y0: 80,
      y1: 99,
      restoreY: 83,
    }, ldx, Math.max(-5, ldy));

    shiftAndBlitHandBox(rgba, baseRgba, emptyRgba, w, h, {
      x0: 96,
      x1: 108,
      y0: 86,
      y1: 105,
      restoreY: 90,
    }, rdx, Math.max(-5, rdy));
  }

  // Crisp keycap strike sparks when fingers hit the keyboard
  if (ldy >= 0) {
    fillRect(rgba, w, h, 85, 92, 4, 2, '#fef08a', 225);
    fillRect(rgba, w, h, 89, 94, 3, 2, '#7dd3fc', 210);
  }
  if (rdy >= 0) {
    fillRect(rgba, w, h, 98, 99, 4, 2, '#fef08a', 225);
    fillRect(rgba, w, h, 102, 101, 3, 2, '#7dd3fc', 210);
  }

  // Shimmering cyan glow spilling along front-right of monitor (keeping Joby back shell crisp)
  const rimPulse = [0.16, 0.24, 0.34, 0.28, 0.18, 0.28, 0.36, 0.22][frame];
  addRadialLight(rgba, w, h, 84, 74, 24, 22, '#38bdf8', rimPulse);
  addRadialLight(rgba, w, h, 84, 74, 14, 14, '#e0f2fe', rimPulse * 0.45);
}

function blitEmployeeCutout(dstRgba, empRgba, emptyRgba, w, h, dx, dy, alphaFrac) {
  const a = Math.max(0, Math.min(1, alphaFrac));
  if (a <= 0.01) return;
  const inv = 1 - a;

  for (let y = 30; y <= 126; y += 1) {
    const ny = y + dy;
    if (ny < 0 || ny >= h) continue;
    const xStart = y < 74 ? 85 : 82;
    for (let x = xStart; x <= 156; x += 1) {
      const nx = x + dx;
      if (nx < 0 || nx >= w) continue;
      const sIdx = (y * w + x) * 4;
      const diff =
        Math.abs(empRgba[sIdx] - emptyRgba[sIdx]) +
        Math.abs(empRgba[sIdx + 1] - emptyRgba[sIdx + 1]) +
        Math.abs(empRgba[sIdx + 2] - emptyRgba[sIdx + 2]);
      if (diff <= 45) continue;
      const dIdx = (ny * w + nx) * 4;
      dstRgba[dIdx] = Math.round(empRgba[sIdx] * a + dstRgba[dIdx] * inv);
      dstRgba[dIdx + 1] = Math.round(empRgba[sIdx + 1] * a + dstRgba[dIdx + 1] * inv);
      dstRgba[dIdx + 2] = Math.round(empRgba[sIdx + 2] * a + dstRgba[dIdx + 2] * inv);
      dstRgba[dIdx + 3] = 255;
    }
  }
}

function drawPixelDocumentFolder(rgba, w, h, x, y, frame = 0, alphaFrac = 1) {
  const a = Math.max(0, Math.min(255, Math.round(alphaFrac * 255)));
  if (a < 8) return;
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Subtle golden aura + crisp 16x13 pixel document folder
  fillRect(rgba, w, h, rx + 1, ry, 6, 3, '#d97706', a);
  fillRect(rgba, w, h, rx, ry + 2, 16, 11, '#78350f', a);
  fillRect(rgba, w, h, rx + 4, ry + 1, 10, 4, '#f8fafc', a);
  fillRect(rgba, w, h, rx + 1, ry + 4, 14, 8, frame % 2 === 0 ? '#fbbf24' : '#fde047', a);
  fillRect(rgba, w, h, rx + 2, ry + 7, 12, 1, '#f59e0b', a);
}

function drawDeskWalkingEmployee(rgba, w, h, cx, feetY, avatarId, facingRight, walkStep, alphaFrac, opts = {}) {
  const alpha = Math.max(0, Math.min(255, Math.round(alphaFrac * 255)));
  if (alpha < 6) return;
  const pal = CANONICAL_DESK_PERSONAS[Math.abs(Math.trunc(Number(avatarId) || 0)) % CANONICAL_DESK_PERSONAS.length];
  const standing = Boolean(opts.standing);
  const gestureFrame = Number(opts.gestureFrame) || 0;
  const bob = !standing && walkStep % 2 === 1 ? -2 : 0;
  const step = standing ? 1 : (((walkStep % 4) + 4) % 4);
  const fillA = (x, y, rw, rh, hex, mult = 1) =>
    fillRect(rgba, w, h, Math.round(x), Math.round(y), rw, rh, hex, Math.round(alpha * mult));

  // Floor shadow anchored at feetY
  fillA(cx - 14, feetY - 3, 28, 5, '#05080f', 0.45);

  const by = feetY + bob;
  const lStep = standing ? 0 : (step === 0 ? -2 : (step === 2 ? 1 : 0));
  const rStep = standing ? 0 : (step === 2 ? -2 : (step === 0 ? 1 : 0));

  // Dark 1px outlined legs & sneakers (by - 15 .. by)
  fillA(cx - 8, by - 15 + lStep, 6, 13, '#141c2b');
  fillA(cx + 2, by - 15 + rStep, 6, 13, '#141c2b');
  fillA(cx - 7, by - 14 + lStep, 4, 9, pal.pants);
  fillA(cx + 3, by - 14 + rStep, 4, 9, pal.pants);
  fillA(cx - 9, by - 4 + lStep, 7, 4, '#141c2b');
  fillA(cx - 8, by - 3 + lStep, 5, 2, pal.shoes);
  fillA(cx + 2, by - 4 + rStep, 7, 4, '#141c2b');
  fillA(cx + 3, by - 3 + rStep, 5, 2, pal.shoes);

  // Outlined shaded jacket/hoodie torso (by - 35 .. by - 14)
  fillA(cx - 10, by - 35, 20, 22, '#141c2b');
  fillA(cx - 9, by - 34, 18, 19, pal.shirt);
  fillA(cx - 9, by - 34, 4, 19, pal.shirtDark);
  fillA(cx + 5, by - 34, 4, 19, pal.shirtDark);
  // Signature collar / drawstrings / varsity trim
  fillA(cx - 4, by - 34, 8, 3, pal.skinShadow);
  if (pal.accessory === 'cap') {
    fillA(cx - 2, by - 31, 4, 14, pal.trim);
  } else if (pal.accessory === 'headphones' || pal.accessory === 'cat_headset') {
    fillA(cx - 3, by - 31, 2, 7, pal.trim);
    fillA(cx + 1, by - 31, 2, 7, pal.trim);
  } else {
    fillA(cx - 4, by - 32, 8, 2, pal.trim);
  }

  // Outlined swinging or gesturing sleeves & hands
  const lArmDy = standing ? (!opts.carryingDoc && !facingRight && gestureFrame % 4 < 2 ? -3 : 0) : (step === 0 ? 2 : (step === 2 ? -2 : 0));
  const rArmDy = standing ? (!opts.carryingDoc && facingRight && gestureFrame % 4 < 2 ? -3 : 0) : (step === 2 ? 2 : (step === 0 ? -2 : 0));
  fillA(cx - 14, by - 33 + lArmDy, 5, 14, '#141c2b');
  fillA(cx - 13, by - 32 + lArmDy, 3, 9, pal.sleeve);
  fillA(cx - 13, by - 23 + lArmDy, 3, 3, pal.skin);

  fillA(cx + 9, by - 33 + rArmDy, 5, 14, '#141c2b');
  fillA(cx + 10, by - 32 + rArmDy, 3, 9, pal.sleeve);
  fillA(cx + 10, by - 23 + rArmDy, 3, 3, pal.skin);

  if (opts.carryingDoc) {
    const docX = facingRight ? cx + 4 : cx - 20;
    drawPixelDocumentFolder(rgba, w, h, docX, by - 28, gestureFrame, alphaFrac);
  }

  // Real extracted transparent AI-art head (36x34) anchored cleanly onto shoulders
  const head = getPersonaHeadRgba(avatarId, 'lg');
  if (head) {
    blitRgbaSprite(
      rgba,
      w,
      h,
      head.rgba,
      head.width,
      head.height,
      Math.round(cx - head.width / 2),
      Math.round(by - 34 - head.height + 5),
      { flipX: facingRight, alphaFrac }
    );
    return;
  }

  // Fallback procedural head
  const ox = Math.round(cx - 22);
  const oy = Math.round(by - 66);
  fillA(ox + 12, oy + 8, 20, 20, pal.skin);
  fillA(ox + 12, oy + 4, 20, 8, pal.hair);
}

function clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h) {
  if (!emptyRgba) return;
  for (let y = 30; y <= 126; y += 1) {
    const xStart = y < 74 ? 85 : 82;
    for (let x = xStart; x <= 162; x += 1) {
      const idx = (y * w + x) * 4;
      const diff =
        Math.abs(rgba[idx] - emptyRgba[idx]) +
        Math.abs(rgba[idx + 1] - emptyRgba[idx + 1]) +
        Math.abs(rgba[idx + 2] - emptyRgba[idx + 2]);
      if (diff > 45) {
        rgba[idx] = emptyRgba[idx];
        rgba[idx + 1] = emptyRgba[idx + 1];
        rgba[idx + 2] = emptyRgba[idx + 2];
        rgba[idx + 3] = 255;
      }
    }
  }
}

function drawDeskSpinningEmployee(rgba, w, h, cx, seatY, avatarId, view, bounceDy = 0) {
  const pal = CANONICAL_DESK_PERSONAS[Math.abs(Math.trunc(Number(avatarId) || 0)) % CANONICAL_DESK_PERSONAS.length];
  const s = 4;
  const ox = Math.round(cx - 22);
  const oy = Math.round(seatY - 56 + bounceDy);
  const px4 = (gx, gy, hex) => fillRect(rgba, w, h, ox + gx * s, oy + gy * s, s, s, hex, 255);
  const rect4 = (gx, gy, gw, gh, hex) => fillRect(rgba, w, h, ox + gx * s, oy + gy * s, gw * s, gh * s, hex, 255);

  if (view === 'back') {
    // Back of tucked legs & shoes kicking out around swivel chair
    rect4(3, 12, 2, 2, pal.pants);
    rect4(6, 12, 2, 2, pal.pants);
    px4(2, 13, '#e2e8f0');
    px4(8, 13, '#e2e8f0');

    // Hoodie / sweater back + hood detail
    rect4(3, 7, 5, 5, pal.shirt);
    rect4(3, 7, 1, 5, pal.shirtDark);
    rect4(7, 7, 1, 5, pal.shirtDark);
    rect4(4, 7, 3, 2, pal.shirtDark);
    rect4(2, 8, 1, 3, pal.shirtDark);
    rect4(8, 8, 1, 3, pal.shirtDark);

    // Back of head covered with hair
    rect4(3, 1, 5, 6, pal.hair);
    rect4(4, 1, 3, 2, pal.hairHi);
    if (pal.accessory === 'glasses' || pal.accessory === 'cat_headset') {
      rect4(2, 2, 1, 5, pal.hair);
      rect4(8, 2, 1, 5, pal.hair);
    } else {
      rect4(2, 2, 1, 3, pal.hair);
      rect4(8, 2, 1, 3, pal.hair);
    }

    // Back-view accessories
    if (pal.accessory === 'headphones') {
      rect4(2, 2, 7, 1, pal.accMain);
      rect4(2, 3, 1, 2, pal.accAlt);
      rect4(8, 3, 1, 2, pal.accAlt);
    } else if (pal.accessory === 'cap') {
      rect4(3, 0, 5, 2, pal.accMain);
      px4(5, 2, '#f8fafc'); // cap strap clasp
    } else if (pal.accessory === 'cat_headset') {
      px4(3, 0, pal.accAlt);
      px4(7, 0, pal.accAlt);
      rect4(3, 1, 5, 1, pal.accMain);
    }
    return;
  }

  // Side profile ('right' or 'left') spinning in chair
  const facingRight = view === 'right';
  // Swinging knees & sneakers
  rect4(facingRight ? 5 : 3, 11, 3, 2, pal.pants);
  px4(facingRight ? 8 : 2, 12, '#e2e8f0');
  // Torso & outstretched arm catching air
  rect4(3, 7, 5, 5, pal.shirt);
  rect4(facingRight ? 3 : 7, 7, 1, 5, pal.shirtDark);
  rect4(facingRight ? 7 : 2, 8, 2, 2, pal.shirtDark);
  px4(facingRight ? 9 : 1, 9, pal.skin);

  // Side profile head
  rect4(3, 2, 5, 5, pal.skin);
  rect4(3, 1, 5, 2, pal.hair);
  rect4(4, 1, 3, 1, pal.hairHi);
  if (pal.accessory === 'glasses' || pal.accessory === 'cat_headset') {
    rect4(facingRight ? 2 : 7, 2, 2, 5, pal.hair);
  } else {
    rect4(facingRight ? 2 : 7, 2, 2, 3, pal.hair);
  }
  px4(facingRight ? 6 : 4, 4, '#0f172a');

  if (pal.accessory === 'headphones') {
    rect4(3, 1, 5, 1, pal.accMain);
    rect4(4, 3, 2, 2, pal.accAlt);
  } else if (pal.accessory === 'glasses') {
    px4(facingRight ? 7 : 3, 4, pal.accMain);
    px4(facingRight ? 5 : 5, 4, '#94a3b8');
  } else if (pal.accessory === 'cap') {
    rect4(3, 0, 5, 2, pal.accMain);
    rect4(facingRight ? 6 : 1, 2, 4, 1, pal.accMain);
  } else if (pal.accessory === 'cat_headset') {
    px4(3, 0, pal.accAlt);
    px4(7, 0, pal.accAlt);
    rect4(3, 1, 5, 1, pal.accMain);
  }
}

function drawMusicNote(rgba, w, h, x, y, beamed, hex) {
  if (beamed) {
    // Pixel double eighth note ♫
    fillRect(rgba, w, h, x + 2, y, 7, 2, hex);
    fillRect(rgba, w, h, x + 2, y + 2, 2, 6, hex);
    fillRect(rgba, w, h, x + 7, y + 2, 2, 5, hex);
    fillRect(rgba, w, h, x, y + 6, 4, 3, hex);
    fillRect(rgba, w, h, x + 5, y + 5, 4, 3, hex);
  } else {
    // Pixel single note ♪
    fillRect(rgba, w, h, x + 2, y, 2, 7, hex);
    fillRect(rgba, w, h, x + 4, y + 1, 3, 2, hex);
    fillRect(rgba, w, h, x, y + 5, 4, 3, hex);
  }
}

function drawPaperPlane(rgba, w, h, cx, cy, headingRight) {
  const dir = headingRight ? 1 : -1;
  // Crisp folded paper glider (~11x7 px)
  for (let i = 0; i < 6; i += 1) {
    const x = cx - dir * (5 - i);
    fillRect(rgba, w, h, x, cy - Math.floor(i / 2), 2, 2, '#f8fafc');
    fillRect(rgba, w, h, x, cy + 1, 2, 1 + Math.floor(i / 3), '#7dd3fc');
  }
  fillRect(rgba, w, h, cx + dir * 2, cy - 1, 2, 2, '#ffffff');
  fillRect(rgba, w, h, cx - dir * 3, cy + 2, 3, 1, '#38bdf8');
}

function animateDoneWaiting(rgba, baseRgba, emptyRgba, w, h, frame, norm) {
  if (!emptyRgba) return;
  const mode = Number.isInteger(norm.doneMode) ? norm.doneMode : (norm.slotIndex % 5);

  if (mode === 0) {
    // Mode 0: Humming & bobbing to music + floating notes
    const dx = [-1, 0, 1, 2, 1, 0, -1, -2][frame];
    const dy = [0, -2, -1, 0, -2, -1, 0, -1][frame];
    clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h);
    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, dx, dy, 1);

    const n1Y = 32 - ((frame % 4) * 4);
    const n2Y = 26 - (((frame + 2) % 4) * 4);
    drawMusicNote(rgba, w, h, 92 + (frame % 3) * 2, n1Y, false, frame % 2 === 0 ? '#34d399' : '#fde047');
    drawMusicNote(rgba, w, h, 142 - (frame % 2) * 2, n2Y, true, frame % 2 === 0 ? '#38bdf8' : '#f472b6');
  } else if (mode === 1) {
    // Mode 1: Full 360-degree swivel chair spin!
    if (frame >= 1 && frame <= 6) {
      clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h);
    }
    if (frame === 0) {
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, 0, 0, 1);
    } else if (frame === 1) {
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, 5, -2, 1);
      fillRect(rgba, w, h, 102, 122, 16, 2, '#e0f2fe', 200);
      fillRect(rgba, w, h, 134, 124, 14, 2, '#34d399', 180);
    } else if (frame === 2) {
      drawDeskSpinningEmployee(rgba, w, h, 124, 100, norm.avatarId, 'right', -1);
      fillRect(rgba, w, h, 96, 68, 10, 2, '#e0f2fe', 210);
      fillRect(rgba, w, h, 98, 120, 22, 2, '#34d399', 200);
    } else if (frame === 3 || frame === 4) {
      drawDeskSpinningEmployee(rgba, w, h, frame === 3 ? 123 : 125, 99, norm.avatarId, 'back', frame === 3 ? -2 : -1);
      fillRect(rgba, w, h, 100, 121, 18, 2, '#e0f2fe', 210);
      fillRect(rgba, w, h, 132, 118, 18, 2, '#34d399', 210);
      fillRect(rgba, w, h, frame === 3 ? 98 : 148, 34, 3, 3, '#fde047', 230);
    } else if (frame === 5) {
      drawDeskSpinningEmployee(rgba, w, h, 124, 100, norm.avatarId, 'left', -1);
      fillRect(rgba, w, h, 144, 68, 10, 2, '#e0f2fe', 210);
      fillRect(rgba, w, h, 128, 120, 22, 2, '#34d399', 200);
    } else if (frame === 6) {
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, -4, -2, 1);
      fillRect(rgba, w, h, 140, 122, 16, 2, '#34d399', 190);
      fillRect(rgba, w, h, 102, 34, 3, 3, '#fde047', 220);
    } else {
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, -1, -1, 1);
    }
  } else if (mode === 2) {
    // Mode 2: Paper airplane swooping across the cubicle with contrail
    const dx = [1, 2, 2, 1, 0, -1, 0, 1][frame];
    const dy = [-1, -2, -2, -1, 0, -1, -1, 0][frame];
    clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h);
    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, dx, dy, 1);

    const path = [
      [108, 56], [88, 42], [66, 30], [54, 22],
      [80, 16], [116, 16], [150, 26], [174, 42],
    ];
    for (let t = 1; t <= 3; t += 1) {
      const idx = (frame - t + 8) % 8;
      if (frame >= t) {
        fillRect(rgba, w, h, path[idx][0], path[idx][1], 3, 2, '#7dd3fc', 210 - t * 50);
      }
    }
    const [px, py] = path[frame];
    drawPaperPlane(rgba, w, h, px, py, frame >= 4);
  } else if (mode === 3) {
    // Mode 3: Cozy coffee break steam wisps
    const dx = [1, 2, 2, 2, 1, 1, 0, 0][frame];
    const dy = [0, 0, -1, -1, -1, 0, 0, 0][frame];
    clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h);
    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, dx, dy, 1);

    for (let wIdx = 0; wIdx < 3; wIdx += 1) {
      const step = (frame + wIdx * 3) % 8;
      const sx = 114 + [0, 2, 3, 1, -2, -3, -1, 1][step];
      const sy = 96 - step * 5;
      fillRect(rgba, w, h, sx, sy, 4, 3, wIdx === 1 ? '#fde68a' : '#f1f5f9', Math.max(70, 230 - step * 22));
    }
    if (frame % 2 === 0) {
      fillRect(rgba, w, h, 126, 68 - (frame % 4) * 2, 3, 3, '#fb7185', 220);
    }
  } else {
    // Mode 4: Celebration stretch + fluttering pixel confetti (clear of Joby shell)
    const dy = [0, -2, -4, -3, 0, -2, -3, -1][frame];
    clearEmployeeAreaToEmpty(rgba, emptyRgba, w, h);
    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, 0, dy, 1);

    const confetti = [
      [26, 30, '#34d399', 4, 3],
      [34, 18, '#fde047', 3, 3],
      [74, 16, '#38bdf8', 4, 2],
      [96, 22, '#f472b6', 3, 3],
      [138, 18, '#a78bfa', 4, 2],
      [158, 34, '#34d399', 3, 3],
      [176, 54, '#fde047', 3, 3],
      [24, 90, '#f472b6', 4, 2],
      [166, 90, '#38bdf8', 3, 3],
      [148, 120, '#34d399', 4, 2],
    ];
    for (let c = 0; c < confetti.length; c += 1) {
      const [bx, by, col, cw, ch] = confetti[c];
      const fall = (frame + c * 2) % 8;
      const sway = (fall % 2 === 0 ? 1 : -1) * (c % 3);
      fillRect(rgba, w, h, bx + sway, by + fall * 5, cw, ch, col, 230);
    }
  }
}

/**
 * Composite a 200x200 desk PNG buffer + dataUrl from a base RGBA scene buffer.
 * Handles dim idle lighting, bright lit working room with animated hands/screen (zero room bounce),
 * playful done waiting animations, and full stand-up / walk-away / walk-in / sit-down transitions.
 * @param {Uint8Array} baseRgba
 * @param {object} norm
 * @param {object} theme
 * @param {number} frame
 * @param {object} [options]
 * @returns {{ pngBuffer: Buffer, dataUrl: string }}
 */
export function composeDeskPng(baseRgba, norm, theme, frame, options = {}) {
  const w = DESK_WIDTH;
  const h = DESK_HEIGHT;
  const rgba = new Uint8Array(w * h * 4);
  const transition = options.transition || null;
  const tPhase = transition?.phase || 'seated';
  const tProg = Math.max(0, Math.min(1, Number(transition?.progress) || 0));
  const emptyRgba = options.emptyRgba || null;
  const vo = options.visitOverlay || null;
  const voRole = vo?.role || '';
  const voProg = Math.max(0, Math.min(1, Number(vo?.progress) || 0));

  let artDy = 0;
  if (tPhase === 'seated' && !voRole) {
    if (norm.status === 'approval') {
      artDy = [0, -2, -3, -2, 0, -1, -2, -1][frame];
    } else if (norm.status === 'error') {
      artDy = [0, 0, 1, 0, 0, -1, 0, 0][frame];
    }
  }

  let lightT = 1;
  if (voRole === 'source_leave' || voRole === 'source_away' || voRole === 'source_return') {
    lightT = 0.86;
  } else if (voRole === 'relay_walk') {
    lightT = 0.30;
  } else if (voRole === 'archive_standby') {
    lightT = 0.78;
  } else if (voRole === 'target_visit' && vo.isArchive) {
    lightT = 1.0;
  } else if (tPhase === 'empty' || (tPhase === 'seated' && norm.status === 'idle')) {
    lightT = 0;
  } else if (tPhase === 'incoming') {
    lightT = 0.25;
  } else if (tPhase === 'entering') {
    lightT = tProg;
  } else if (tPhase === 'leaving') {
    lightT = 1 - tProg;
  }

  if (voRole && voRole !== 'source_queued' && emptyRgba && (voRole !== 'target_visit' || vo.isArchive)) {
    copyShiftedRgba(rgba, emptyRgba, w, h, 0);
    if (voRole === 'source_leave') {
      const dir = vo.facingRight ? 1 : -1;
      const standT = Math.min(1, voProg / 0.34);
      const cutoutDx = Math.round(dir * standT * 12);
      const cutoutDy = Math.round(-standT * 14);
      const cutoutAlpha = voProg < 0.20 ? 1 : (voProg < 0.36 ? 1 - (voProg - 0.20) / 0.16 : 0);
      const walkAlpha = voProg < 0.18 ? 0 : (voProg < 0.34 ? (voProg - 0.18) / 0.16 : 1);
      const walkT = Math.max(0, (voProg - 0.30) / 0.70);
      const cx = vo.facingRight ? Math.round(132 + walkT * 84) : Math.round(132 - walkT * 148);
      const feetY = Math.round(140 + walkT * 12);
      const walkStep = Math.floor(walkT * 8);
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, cutoutDx, cutoutDy, cutoutAlpha);
      drawDeskWalkingEmployee(rgba, w, h, cx, feetY, vo.visitorAvatarId, vo.facingRight, walkStep, walkAlpha, {
        carryingDoc: vo.carryingDoc,
        gestureFrame: frame,
      });
    } else if (voRole === 'source_return') {
      const walkT = Math.min(1, voProg / 0.70);
      const startX = vo.facingRight ? -16 : 216;
      const cx = Math.round(startX + (132 - startX) * walkT);
      const feetY = Math.round(152 - walkT * 12);
      const walkStep = Math.floor(walkT * 8);
      const walkAlpha = voProg < 0.64 ? 1 : (voProg < 0.80 ? 1 - (voProg - 0.64) / 0.16 : 0);
      const sitAlpha = voProg < 0.64 ? 0 : (voProg < 0.80 ? (voProg - 0.64) / 0.16 : 1);
      const sitT = voProg <= 0.64 ? 0 : (voProg - 0.64) / 0.36;
      const dir = vo.facingRight ? -1 : 1;
      const cutoutDx = Math.round((1 - sitT) * dir * 12);
      const cutoutDy = Math.round(-(1 - sitT) * 14);
      drawDeskWalkingEmployee(rgba, w, h, cx, feetY, vo.visitorAvatarId, vo.facingRight, walkStep, walkAlpha, {
        carryingDoc: vo.carryingDoc,
        gestureFrame: frame,
      });
      blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, cutoutDx, cutoutDy, sitAlpha);
    }
  } else if (tPhase === 'incoming' && emptyRgba) {
    copyShiftedRgba(rgba, emptyRgba, w, h, 0);
  } else if (tPhase === 'leaving' && emptyRgba) {
    copyShiftedRgba(rgba, emptyRgba, w, h, 0);
    const standT = Math.min(1, tProg / 0.36);
    const cutoutDx = Math.round(standT * 14);
    const cutoutDy = Math.round(-standT * 14);
    const cutoutAlpha = tProg < 0.22 ? 1 : (tProg < 0.38 ? 1 - (tProg - 0.22) / 0.16 : 0);
    const walkAlpha = tProg < 0.20 ? 0 : (tProg < 0.36 ? (tProg - 0.20) / 0.16 : 1);
    const walkT = Math.max(0, (tProg - 0.32) / 0.68);
    const cx = Math.round(132 + walkT * 84);
    const feetY = Math.round(140 + walkT * 16);
    const walkStep = Math.floor(walkT * 10);
    const walkAvatar = Number.isFinite(Number(norm.prevAvatarId)) ? norm.prevAvatarId : norm.avatarId;

    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, cutoutDx, cutoutDy, cutoutAlpha);
    drawDeskWalkingEmployee(rgba, w, h, cx, feetY, walkAvatar, true, walkStep, walkAlpha);
  } else if (tPhase === 'entering' && emptyRgba) {
    copyShiftedRgba(rgba, emptyRgba, w, h, 0);
    const walkT = Math.min(1, tProg / 0.68);
    const cx = Math.round(216 - walkT * 84);
    const feetY = Math.round(156 - walkT * 16);
    const walkStep = Math.floor(walkT * 10);
    const walkAlpha = tProg < 0.62 ? 1 : (tProg < 0.78 ? 1 - (tProg - 0.62) / 0.16 : 0);
    const sitAlpha = tProg < 0.62 ? 0 : (tProg < 0.78 ? (tProg - 0.62) / 0.16 : 1);
    const sitT = tProg <= 0.62 ? 0 : (tProg - 0.62) / 0.38;
    const cutoutDx = Math.round((1 - sitT) * 14);
    const cutoutDy = Math.round(-(1 - sitT) * 14);

    drawDeskWalkingEmployee(rgba, w, h, cx, feetY, norm.avatarId, false, walkStep, walkAlpha);
    blitEmployeeCutout(rgba, baseRgba, emptyRgba, w, h, cutoutDx, cutoutDy, sitAlpha);
  } else {
    copyShiftedRgba(rgba, baseRgba, w, h, artDy);
  }

  // Animated typing hands & live monitor code during steady working state,
  // or playful waiting activities during done interval
  if (tPhase === 'seated' && (!voRole || voRole === 'source_queued' || (voRole === 'target_visit' && !vo.isArchive))) {
    if (norm.status === 'working') {
      animateWorkingHandsAndScreen(rgba, baseRgba, emptyRgba, w, h, frame, norm.avatarId);
    } else if (norm.status === 'done') {
      animateDoneWaiting(rgba, baseRgba, emptyRgba, w, h, frame, norm);
    }
  }

  // Room brightness & lamp contrast: dark restful idle vs illuminated active workspace
  if (lightT <= 0.01) {
    applyColorGain(rgba, w, h, 0.55, 0.58, 0.66);
  } else if (lightT >= 0.99 && (norm.status === 'working' || norm.status === 'approval')) {
    applyColorGain(rgba, w, h, 1.12, 1.12, 1.10);
    const lampPulse = norm.status === 'working' ? WORKING_LAMP_PULSE[frame] : 0.95;
    addRadialLight(rgba, w, h, 42, 72, 16, 16, '#fef08a', 0.42 * lampPulse);
    addRadialLight(rgba, w, h, 52, 88, 42, 28, '#fde047', 0.34 * lampPulse);
    addRadialLight(rgba, w, h, 104, 72, 92, 74, '#fffbeb', 0.14);
    const screenCol = norm.status === 'approval' ? '#fbbf24' : '#38bdf8';
    addRadialLight(rgba, w, h, 88, 72, 34, 30, screenCol, 0.22);
  } else if (lightT >= 0.99 && norm.status === 'done') {
    // Soft cozy desk lamp & room gain while keeping the monitor screen unmistakably OFF/dark
    applyColorGain(rgba, w, h, 0.95, 0.96, 0.98);
    addRadialLight(rgba, w, h, 42, 72, 16, 16, '#fef08a', 0.22);
    addRadialLight(rgba, w, h, 52, 88, 42, 28, '#fde047', 0.18);
    addRadialLight(rgba, w, h, 104, 72, 92, 74, '#fffbeb', 0.08);
  } else {
    const rG = 0.55 + (1.12 - 0.55) * lightT;
    const gG = 0.58 + (1.12 - 0.58) * lightT;
    const bG = 0.66 + (1.10 - 0.66) * lightT;
    applyColorGain(rgba, w, h, rG, gG, bG);
    if (lightT > 0.08) {
      addRadialLight(rgba, w, h, 42, 72, 16, 16, '#fef08a', 0.40 * lightT);
      addRadialLight(rgba, w, h, 52, 88, 42, 28, '#fde047', 0.32 * lightT);
      addRadialLight(rgba, w, h, 104, 72, 92, 74, '#fffbeb', 0.12 * lightT);
    }
  }

  if (voRole === 'source_away') {
    addRadialLight(rgba, w, h, 84, 74, 24, 22, '#38bdf8', frame % 2 === 0 ? 0.24 : 0.14);
  } else if (voRole === 'relay_walk') {
    const rx = vo.facingRight ? Math.round(-16 + voProg * 232) : Math.round(216 - voProg * 232);
    addRadialLight(rgba, w, h, rx, 148, 30, 14, vo.carryingDoc ? '#fbbf24' : '#38bdf8', 0.22);
    drawDeskWalkingEmployee(rgba, w, h, rx, 152, vo.visitorAvatarId, vo.facingRight, Math.floor(voProg * 10), 1, {
      carryingDoc: vo.carryingDoc,
      gestureFrame: frame,
    });
  } else if (voRole === 'source_queued') {
    // Worker finished report and holds folder on desk waiting for coordinator desk to clear
    drawPixelDocumentFolder(rgba, w, h, 108, 114, frame, frame % 2 === 0 ? 1.0 : 0.85);
  } else if (voRole === 'archive_standby') {
    addRadialLight(rgba, w, h, 84, 74, 26, 24, '#fbbf24', frame % 2 === 0 ? 0.32 : 0.18);
    drawPixelDocumentFolder(rgba, w, h, 90, 92, frame);
  } else if (voRole === 'target_visit') {
    if (vo.isArchive) {
      addRadialLight(rgba, w, h, 84, 74, 28, 26, '#fbbf24', frame % 2 === 0 ? 0.34 : 0.20);
    }
    const edgeX = vo.enterFromLeft ? -16 : 216;
    const isDeliver = vo.visitType === 'deliver';
    if (voProg < 0.24) {
      const walkInT = voProg / 0.24;
      const cx = Math.round(edgeX + (158 - edgeX) * walkInT);
      if (vo.isArchive && vo.visitType === 'fetch') {
        drawPixelDocumentFolder(rgba, w, h, 90, 92, frame);
      }
      drawDeskWalkingEmployee(rgba, w, h, cx, 152, vo.visitorAvatarId, vo.enterFromLeft, Math.floor(walkInT * 8), 1, {
        carryingDoc: isDeliver,
        gestureFrame: frame,
      });
    } else if (voProg <= 0.76) {
      const actT = (voProg - 0.24) / 0.52;
      if (isDeliver) {
        const visitorHolding = actT <= 0.35;
        if (!visitorHolding && actT <= 0.78) {
          const fT = Math.min(1, (actT - 0.35) / 0.43);
          const fx = Math.round(142 + (90 - 142) * fT);
          const fy = Math.round(116 + (92 - 116) * fT - Math.sin(fT * Math.PI) * 18);
          drawPixelDocumentFolder(rgba, w, h, fx, fy, frame);
        } else if (actT > 0.78) {
          drawPixelDocumentFolder(rgba, w, h, 90, 92, frame);
        }
        drawDeskWalkingEmployee(rgba, w, h, 158, 150, vo.visitorAvatarId, false, 0, 1, {
          standing: true,
          carryingDoc: visitorHolding,
          gestureFrame: frame,
        });
        if (actT > 0.35) {
          drawRoundedRect(rgba, w, h, 76, 32, 38, 18, 5, '#ecfdf5', 240, '#10b981', 2);
          drawBitmapText(rgba, w, h, frame % 4 < 2 ? 'THX' : 'OK', 95, 37, 1, '#047857', 'center');
        }
      } else {
        const handedOver = vo.visitType === 'fetch' && actT > 0.65;
        if (vo.visitType === 'fetch' && !handedOver) {
          const fT = Math.min(1, actT / 0.65);
          const fx = Math.round(90 + (142 - 90) * fT);
          const fy = Math.round(92 + (116 - 92) * fT - Math.sin(fT * Math.PI) * 18);
          drawPixelDocumentFolder(rgba, w, h, fx, fy, frame);
        }
        drawDeskWalkingEmployee(rgba, w, h, 158, 150, vo.visitorAvatarId, false, 0, 1, {
          standing: true,
          carryingDoc: handedOver,
          gestureFrame: frame,
        });
        if (vo.visitType === 'chat') {
          if (frame < 4) {
            drawRoundedRect(rgba, w, h, 76, 24, 38, 18, 5, '#f8fafc', 240, '#38bdf8', 2);
            drawBitmapText(rgba, w, h, frame % 2 === 0 ? '...' : 'OK', 95, 29, 1, '#0284c7', 'center');
          } else {
            drawRoundedRect(rgba, w, h, 134, 46, 38, 18, 5, '#f8fafc', 240, '#a855f7', 2);
            drawBitmapText(rgba, w, h, frame % 2 === 0 ? '!?' : 'HI', 153, 51, 1, '#9333ea', 'center');
          }
        }
      }
    } else {
      const walkOutT = (voProg - 0.76) / 0.24;
      const cx = Math.round(158 + (edgeX - 158) * walkOutT);
      if (isDeliver) {
        drawPixelDocumentFolder(rgba, w, h, 90, 92, frame);
      }
      drawDeskWalkingEmployee(rgba, w, h, cx, 152, vo.visitorAvatarId, !vo.enterFromLeft, Math.floor(walkOutT * 8), 1, {
        carryingDoc: vo.visitType === 'fetch',
        gestureFrame: frame,
      });
    }
  }

  // State-specific 10 FPS overlays
  if (tPhase === 'incoming') {
    const pulseCol = WORKING_LED_RAMP[frame];
    const pulseX = 24 + ((frame * 24) % 130);
    fillRect(rgba, w, h, 10, 4, 180, 3, pulseCol, 150);
    fillRect(rgba, w, h, pulseX, 4, 28, 3, '#e0f2fe', 220);
  } else if (tPhase === 'entering') {
    fillRect(rgba, w, h, 10, 4, 180, 3, '#38bdf8', Math.round((1 - tProg * 0.4) * 220));
  } else if (tPhase === 'leaving') {
    fillRect(rgba, w, h, 10, 4, 180, 3, '#34d399', Math.round((1 - tProg) * 180));
  }

  if (tPhase === 'seated' || tPhase === 'entering') {
    if (norm.status === 'working') {
      const ledCol = WORKING_LED_RAMP[frame];
      const pulseX = 18 + ((frame * 22) % 140);
      fillRect(rgba, w, h, 10, 4, 180, 3, ledCol, 190);
      fillRect(rgba, w, h, pulseX, 4, 26, 3, '#e0f2fe', 240);
      const steamY = 96 - (frame % 4) * 3;
      fillRect(rgba, w, h, 116, steamY, 3, 3, '#e2e8f0', 170);
    } else if (norm.status === 'approval') {
      drawAlertTriangle(rgba, w, h, 160, 34, 2, frame);
    } else if (norm.status === 'done') {
      drawClearCheckmark(rgba, w, h, 160, 34, 2);
      if (frame === 2 || frame === 6) {
        fillRect(rgba, w, h, 182, 34, 3, 3, '#a7f3d0', 235);
      }
    } else if (norm.status === 'error') {
      const p1 = frame;
      const p2 = (frame + 4) % 8;
      const drift = [0, 3, 4, 1, -2, -3, 0, 2];
      fillRect(rgba, w, h, 76 + drift[p1], 46 - p1 * 4, 8, 4, '#d1d5db', Math.round(255 * (0.75 - p1 * 0.08)));
      fillRect(rgba, w, h, 80 + drift[p2], 48 - p2 * 4, 6, 4, '#9ca3af', Math.round(255 * (0.7 - p2 * 0.07)));
      addRadialLight(rgba, w, h, 84, 72, 26, 24, '#ef4444', frame % 2 === 0 ? 0.34 : 0.16);
      addRadialLight(rgba, w, h, 84, 72, 14, 14, '#fca5a5', frame % 2 === 0 ? 0.22 : 0.08);
    }
  }

  // Non-destructive foreground pass-by corridor walker over occupied desks
  const pb = options.passByOverlay || norm.passByOverlay || null;
  if (pb && pb.role === 'pass_by') {
    const pbProg = Math.max(0, Math.min(1, Number(pb.progress) || 0));
    const rx = pb.facingRight ? Math.round(-16 + pbProg * 232) : Math.round(216 - pbProg * 232);
    addRadialLight(rgba, w, h, rx, 152, 22, 10, pb.carryingDoc ? '#fbbf24' : '#38bdf8', 0.16);
    drawDeskWalkingEmployee(rgba, w, h, rx, 156, pb.visitorAvatarId, pb.facingRight, Math.floor(pbProg * 10), 1, {
      carryingDoc: pb.carryingDoc,
      gestureFrame: frame,
    });
  }

  // Outer rounded state border
  let borderColor = theme.border;
  let borderWidth = 2.5;
  if (voRole === 'relay_walk') {
    borderColor = vo.carryingDoc ? '#fbbf24' : WORKING_LED_RAMP[frame];
    borderWidth = 3;
  } else if (voRole === 'source_queued') {
    borderColor = frame % 4 < 2 ? '#fbbf24' : '#f59e0b';
    borderWidth = 3.5;
  } else if (voRole === 'archive_standby' || (voRole === 'target_visit' && vo.isArchive)) {
    borderColor = frame % 4 < 2 ? '#f59e0b' : '#38bdf8';
    borderWidth = 3.5;
  } else if (voRole === 'target_visit' && !vo.isArchive) {
    borderColor = vo.visitType === 'chat'
      ? '#a855f7'
      : (vo.visitType === 'deliver' ? (frame % 4 < 2 ? '#10b981' : '#fbbf24') : '#fbbf24');
    borderWidth = 3.5;
  } else if (tPhase === 'incoming') {
    borderColor = WORKING_LED_RAMP[frame];
    borderWidth = 3;
  } else if (tPhase === 'leaving') {
    borderColor = '#334155';
    borderWidth = 2.5;
  } else if (norm.status === 'approval') {
    borderColor = APPROVAL_BORDER_RAMP[frame];
    borderWidth = 5;
  } else if (norm.status === 'done') {
    borderColor = frame % 4 < 2 ? theme.border : '#34d399';
    borderWidth = 4;
  } else if (norm.status === 'error') {
    borderColor = ERROR_BORDER_RAMP[frame];
    borderWidth = 4;
  } else if (norm.status === 'working') {
    borderWidth = 3;
  }
  drawRoundedRect(rgba, w, h, 0, 0, w, h, 10, null, 0, borderColor, Math.ceil(borderWidth));

  // Top-left badge (visit badge, toolBadge, or PIN)
  if (voRole) {
    let badgeText = '';
    let badgeBg = '#0c4a6e';
    let badgeBorder = '#38bdf8';
    let badgeFg = '#e0f2fe';
    if (voRole === 'source_leave') {
      badgeText = `>D${vo.targetSlot + 1}`;
      if (vo.visitType === 'deliver') {
        badgeBg = '#78350f';
        badgeBorder = '#fbbf24';
        badgeFg = '#fef08a';
      }
    } else if (voRole === 'source_queued') {
      badgeText = 'SEND';
      badgeBg = '#78350f';
      badgeBorder = '#fbbf24';
      badgeFg = '#fef08a';
    } else if (voRole === 'source_away') {
      badgeText = `AT D${vo.targetSlot + 1}`;
    } else if (voRole === 'source_return') {
      badgeText = 'BACK';
      badgeBg = '#065f46';
      badgeBorder = '#34d399';
      badgeFg = '#d1fae5';
    } else if (voRole === 'relay_walk') {
      badgeText = vo.carryingDoc ? 'DOCS' : 'WALK';
      if (vo.carryingDoc) {
        badgeBg = '#78350f';
        badgeBorder = '#fbbf24';
        badgeFg = '#fef08a';
      }
    } else if (voRole === 'archive_standby' || (voRole === 'target_visit' && vo.visitType === 'fetch')) {
      badgeText = 'DOCS';
      badgeBg = '#78350f';
      badgeBorder = '#fbbf24';
      badgeFg = '#fef08a';
    } else if (voRole === 'target_visit' && vo.visitType === 'deliver') {
      badgeText = 'SYNC';
      badgeBg = '#065f46';
      badgeBorder = '#34d399';
      badgeFg = '#d1fae5';
    } else if (voRole === 'target_visit' && vo.visitType === 'chat') {
      badgeText = 'CHAT';
      badgeBg = '#581c87';
      badgeBorder = '#c084fc';
      badgeFg = '#f3e8ff';
    }
    if (badgeText) {
      const bw = Math.max(44, badgeText.length * 12 + 12);
      drawRoundedRect(rgba, w, h, 8, 8, bw, 22, 5, badgeBg, 245, badgeBorder, 2);
      drawBitmapText(rgba, w, h, badgeText, 8 + bw / 2, 12, 2, badgeFg, 'center');
    }
  } else if (tPhase !== 'leaving' && norm.toolBadge && (norm.status === 'approval' || norm.status === 'working')) {
    const label = truncateLabel(norm.toolBadge, 5).toUpperCase();
    const isApproval = norm.status === 'approval';
    const bg = isApproval ? APPROVAL_BG_RAMP[frame] : '#0c4a6e';
    const border = isApproval ? APPROVAL_ACCENT_RAMP[frame] : '#38bdf8';
    const fg = isApproval ? '#fef08a' : '#e0f2fe';
    const bw = Math.max(40, label.length * 12 + 12);
    drawRoundedRect(rgba, w, h, 8, 8, bw, 22, 5, bg, 245, border, 2);
    drawBitmapText(rgba, w, h, label, 8 + bw / 2, 12, 2, fg, 'center');
  } else if (norm.pinned && !norm.occupied) {
    drawRoundedRect(rgba, w, h, 8, 8, 42, 20, 4, '#1e293b', 240, '#475569', 1.5);
    drawBitmapText(rgba, w, h, 'PIN', 29, 11, 2, '#94a3b8', 'center');
  }

  // Bottom nameplate pill
  const isArchiveView = voRole === 'archive_standby' || (voRole === 'target_visit' && vo.isArchive);

  // Top-right source badge (AGY / CC / CDX / OCW / API) + optional Swarm LEAD crown badge
  if (tPhase !== 'leaving' && (norm.occupied || norm.pinned)) {
    const badge = getSourceBadge(norm.source);
    let badgeRightEdge = w - 8;
    if (badge) {
      const bw = badge.label.length <= 2 ? 36 : 46;
      const bx = w - 8 - bw;
      drawRoundedRect(rgba, w, h, bx, 8, bw, 20, 4, badge.bg, 245, badge.border, 1.5);
      drawBitmapText(rgba, w, h, badge.label, bx + bw / 2, 11, 2, badge.fg, 'center');
      badgeRightEdge = bx - 4;
    }
    if (norm.occupied && norm.swarmRole === 'coordinator' && !isArchiveView) {
      const lw = 52;
      const lx = Math.max(8, badgeRightEdge - lw);
      drawRoundedRect(rgba, w, h, lx, 8, lw, 20, 4, '#78350f', 245, '#fbbf24', 1.5);
      drawBitmapText(rgba, w, h, 'LEAD', lx + lw / 2, 11, 2, '#fef08a', 'center');
    }
  }
  const showActiveInfo = isArchiveView || (tPhase !== 'leaving' && (norm.occupied || norm.pinned));
  const isEmpty = !showActiveInfo;
  const fallbackName = isEmpty ? `DESK ${norm.slotIndex + 1}` : (norm.role || `AGENT ${norm.slotIndex + 1}`);
  const rawLabel = isArchiveView ? (vo.targetLabel || 'ARCHIVE') : (showActiveInfo ? (norm.displayName || fallbackName) : fallbackName);
  const label = truncateLabel(rawLabel, 12);

  let dotColor = theme.lamp;
  if (isArchiveView) dotColor = '#fbbf24';
  else if (tPhase === 'incoming') dotColor = WORKING_LED_RAMP[frame];
  else if (tPhase === 'leaving') dotColor = '#475569';
  else if (norm.status === 'approval') dotColor = APPROVAL_ACCENT_RAMP[frame];
  else if (norm.status === 'working') dotColor = WORKING_LAMP_RAMP[frame];
  else if (norm.status === 'error') dotColor = ERROR_BORDER_RAMP[frame];
  else if (isEmpty) dotColor = '#475569';

  const pillBg = isEmpty ? '#0b1017' : OFFICE_COLORS.nameplateBg;
  const pillBorder = isArchiveView
    ? '#f59e0b'
    : (tPhase === 'incoming'
      ? WORKING_LED_RAMP[frame]
      : (norm.status === 'approval' && showActiveInfo
        ? APPROVAL_BORDER_RAMP[frame]
        : (isEmpty ? '#1e293b' : theme.border)));
  const textColor = isEmpty ? OFFICE_COLORS.textDim : OFFICE_COLORS.textPrimary;

  drawRoundedRect(rgba, w, h, 10, 164, 180, 28, 7, pillBg, 236, pillBorder, 2);
  if (showActiveInfo && !isArchiveView) {
    const pal = getAvatarPalette(norm.avatarId);
    strokeCircle(rgba, w, h, 23, 178, 6.5, 1.5, pal.shirt, 220);
  }
  fillCircle(rgba, w, h, 23, 178, 4, dotColor, 255);
  const textScale = label.length <= 11 ? 2 : 1;
  const textY = textScale === 2 ? 171 : 175;
  drawBitmapText(rgba, w, h, label, 109, textY, textScale, textColor, 'center');

  const pngBuffer = encodeRgbaToPng(rgba, w, h);
  return {
    pngBuffer,
    dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
  };
}
