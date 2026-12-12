/**
 * 32x32 pixel-art office sprites, 8 employee avatars, and UI pixel icons.
 * Zero external dependencies (pure Node.js ESM).
 */

import {
  OFFICE_COLORS,
  STATE_THEMES,
  PIXEL_GRID_SIZE,
  ANIMATION_FRAME_COUNT,
  WORKING_LED_RAMP,
  WORKING_LAMP_RAMP,
  APPROVAL_BORDER_RAMP,
  APPROVAL_ACCENT_RAMP,
  ERROR_BORDER_RAMP,
  getAvatarPalette
} from './ui-palette.mjs';

function normalizeFrame(frame) {
  const n = Math.trunc(Number(frame) || 0);
  return ((n % ANIMATION_FRAME_COUNT) + ANIMATION_FRAME_COUNT) % ANIMATION_FRAME_COUNT;
}

export class PixelCanvas {
  constructor(width = PIXEL_GRID_SIZE, height = PIXEL_GRID_SIZE) {
    this.width = width;
    this.height = height;
    this.grid = new Array(width * height).fill(null);
  }

  set(x, y, color) {
    if (!color) return;
    const xi = Math.trunc(x);
    const yi = Math.trunc(y);
    if (xi < 0 || xi >= this.width || yi < 0 || yi >= this.height) return;
    this.grid[yi * this.width + xi] = color;
  }

  rect(x, y, w, h, color) {
    if (!color) return;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        this.set(x + dx, y + dy, color);
      }
    }
  }

  /**
   * Emits run-length-merged horizontal <rect> elements for crisp, gap-free pixel art.
   */
  toSvgRects() {
    const out = [];
    for (let y = 0; y < this.height; y++) {
      let x = 0;
      const rowOffset = y * this.width;
      while (x < this.width) {
        const color = this.grid[rowOffset + x];
        if (!color) {
          x++;
          continue;
        }
        let run = 1;
        while (x + run < this.width && this.grid[rowOffset + x + run] === color) {
          run++;
        }
        out.push(`<rect x="${x}" y="${y}" width="${run}" height="1" fill="${color}"/>`);
        x += run;
      }
    }
    return out.join('');
  }
}

/**
 * Draws the seamless dark-slate/wood checkered floor and cubicle walls
 * so adjacent D200X keys visually connect into one shared office.
 */
function drawOfficeEnvironment(canvas, { slotIndex = 0, status = 'idle', frame = 0, dim = false }) {
  const { width, height } = canvas;
  const phase = (Number(slotIndex) || 0) % 2;

  // Checkered office floor (2x2 pixel tiles across entire 32x32 tile)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tileX = Math.floor(x / 2);
      const tileY = Math.floor(y / 2);
      const isAlt = (tileX + tileY + phase) % 2 === 0;
      let col;
      if (y >= 24) {
        col = isAlt ? OFFICE_COLORS.floorWoodA : OFFICE_COLORS.floorWoodB;
      } else {
        col = isAlt ? OFFICE_COLORS.floorA : OFFICE_COLORS.floorB;
      }
      canvas.set(x, y, col);
    }
  }

  // Cubicle back partition wall (runs horizontally so keys link up)
  const wallTop = dim ? '#242e3d' : OFFICE_COLORS.cubicleWallTop;
  const wallMain = dim ? '#1a222e' : OFFICE_COLORS.cubicleWall;
  const wallShade = dim ? '#121821' : OFFICE_COLORS.cubicleWallShade;
  canvas.rect(0, 3, width, 1, wallTop);
  canvas.rect(0, 4, width, 2, wallMain);
  canvas.rect(0, 6, width, 1, wallShade);

  // Side cubicle divider pillars (left & right edge connectors)
  const dividerCol = dim ? '#1f2836' : OFFICE_COLORS.cubicleDivider;
  canvas.rect(0, 3, 1, 21, dividerCol);
  canvas.rect(width - 1, 3, 1, 21, dividerCol);
  canvas.set(0, 3, wallTop);
  canvas.set(width - 1, 3, wallTop);

  // Subtle wall status LED strip along cubicle rail
  let stripCol = '#334155';
  if (status === 'working') stripCol = WORKING_LED_RAMP[frame];
  else if (status === 'approval') stripCol = APPROVAL_BORDER_RAMP[frame];
  else if (status === 'done') stripCol = '#10b981';
  else if (status === 'error') stripCol = ERROR_BORDER_RAMP[frame];
  canvas.rect(4, 4, 24, 1, stripCol);
  if (status === 'working') {
    const pulseX = 4 + ((frame * 3) % 22);
    canvas.rect(pulseX, 4, 3, 1, '#e0f2fe');
  } else if (status === 'approval') {
    const pulseX = 4 + ((frame * 3) % 22);
    canvas.rect(pulseX, 4, 3, 1, APPROVAL_ACCENT_RAMP[frame]);
  }
}

/**
 * Draws the office chair behind the employee (or empty chair when unoccupied).
 */
function drawChair(canvas, dim = false) {
  const rim = dim ? '#334155' : OFFICE_COLORS.chairRim;
  const back = dim ? '#1e293b' : OFFICE_COLORS.chairBack;
  const dark = dim ? '#0f172a' : OFFICE_COLORS.chairDark;

  canvas.rect(16, 8, 6, 1, rim);
  canvas.rect(15, 9, 8, 6, back);
  canvas.rect(15, 9, 1, 6, rim);
  canvas.rect(22, 9, 1, 6, rim);
  canvas.rect(16, 15, 6, 2, dark);
}

/**
 * Draws the desk, keyboard, mouse, lamp, and monitor.
 */
function drawDeskAndMonitor(canvas, { status = 'idle', frame = 0, occupied = false, dim = false }) {
  // Desk lamp (left edge of desk, x: 2..3, y: 12..17)
  const theme = STATE_THEMES[status] || STATE_THEMES.idle;
  let lampBulb = dim ? '#334155' : theme.lamp;
  if (status === 'working') lampBulb = WORKING_LAMP_RAMP[frame];
  else if (status === 'approval') lampBulb = APPROVAL_ACCENT_RAMP[frame];
  else if (status === 'error') lampBulb = ERROR_BORDER_RAMP[frame];

  canvas.set(3, 12, '#64748b');
  canvas.rect(2, 13, 2, 1, lampBulb);
  canvas.set(2, 14, '#475569');
  canvas.set(2, 15, '#475569');
  canvas.set(2, 16, '#475569');
  canvas.rect(2, 17, 2, 1, '#334155');

  // Monitor bezel (x: 4..12, y: 10..16) & stand
  const bezel = dim ? '#161f2c' : OFFICE_COLORS.monitorBezel;
  const rim = dim ? '#263345' : OFFICE_COLORS.monitorRim;
  canvas.rect(4, 10, 9, 7, bezel);
  canvas.rect(4, 10, 9, 1, rim);
  canvas.rect(4, 10, 1, 7, rim);
  canvas.rect(7, 17, 3, 1, OFFICE_COLORS.monitorStand);

  // Monitor screen interior (x: 5..11, y: 11..15 -> 7x5 pixels)
  const screenBg = dim ? '#090e17' : theme.screenBg;
  canvas.rect(5, 11, 7, 5, screenBg);

  if (status === 'idle') {
    if (occupied) {
      // Subtle screensaver dot
      canvas.set(6, 12, '#1e3a5f');
      canvas.set(9, 14, '#1e3a5f');
    } else {
      // Standby LED on bezel
      canvas.set(11, 16, '#475569');
    }
  } else if (status === 'working') {
    // Smooth 8-frame scrolling code lines + blinking terminal cursor
    const lineDefs = [
      { len: 4, col: '#22d3ee' },
      { len: 5, col: '#4ade80' },
      { len: 3, col: '#38bdf8' },
      { len: 5, col: '#a5f3fc' },
      { len: 2, col: '#22d3ee' },
      { len: 4, col: '#34d399' },
      { len: 5, col: '#38bdf8' },
      { len: 3, col: '#7dd3fc' }
    ];
    for (let row = 0; row < 5; row++) {
      const def = lineDefs[(row + frame) % lineDefs.length];
      const len = row === 4 ? Math.max(1, (def.len + frame) % 5 + 1) : def.len;
      canvas.rect(6, 11 + row, len, 1, def.col);
    }
    if (frame % 4 < 2) {
      canvas.set(11, 15, '#ffffff');
    }
  } else if (status === 'approval') {
    const bar = APPROVAL_ACCENT_RAMP[frame];
    const bar2 = APPROVAL_BORDER_RAMP[frame];
    const barLen = [4, 5, 5, 4, 3, 4, 5, 4][frame];
    canvas.rect(6, 12, barLen, 1, bar);
    canvas.rect(6, 14, 3, 1, bar2);
  } else if (status === 'done') {
    canvas.rect(6, 12, 5, 1, '#34d399');
    canvas.rect(6, 14, 4, 1, '#6ee7b7');
  } else if (status === 'error') {
    // BSOD + pulsing red X crash icon + scrolling scanline
    const xCol = frame % 2 === 0 ? '#ef4444' : '#fca5a5';
    const scanY = 11 + (frame % 5);
    canvas.rect(5, scanY, 7, 1, '#1d4ed8');
    canvas.set(6, 11, xCol);
    canvas.set(10, 11, xCol);
    canvas.set(7, 12, xCol);
    canvas.set(9, 12, xCol);
    canvas.set(8, 13, xCol);
    canvas.set(7, 14, xCol);
    canvas.set(9, 14, xCol);
    canvas.set(6, 15, xCol);
    canvas.set(10, 15, xCol);
  }

  // Wood desk surface (x: 2..29, y: 18..23)
  const topLight = dim ? '#523622' : OFFICE_COLORS.deskTopLight;
  const topMid = dim ? '#3f2818' : OFFICE_COLORS.deskTop;
  const apron = dim ? '#2a1a10' : OFFICE_COLORS.deskEdge;
  const shadow = dim ? '#170e08' : OFFICE_COLORS.deskShadow;

  canvas.rect(2, 18, 28, 1, topLight);
  canvas.rect(2, 19, 28, 2, topMid);
  canvas.rect(2, 21, 28, 2, apron);
  canvas.rect(2, 23, 28, 1, shadow);

  // Desk legs peeking at bottom corners
  canvas.rect(3, 23, 2, 2, shadow);
  canvas.rect(27, 23, 2, 2, shadow);

  // Keyboard (x: 15..22, y: 18..19)
  const kbDark = dim ? '#1e293b' : OFFICE_COLORS.keyboardDark;
  const kbKeys = dim ? '#475569' : OFFICE_COLORS.keyboardKeys;
  canvas.rect(15, 18, 8, 2, kbDark);
  canvas.rect(16, 18, 1, 1, kbKeys);
  canvas.rect(18, 18, 1, 1, kbKeys);
  canvas.rect(20, 18, 2, 1, kbKeys);
  canvas.rect(16, 19, 5, 1, kbKeys);

  // Mouse (x: 24, y: 19)
  canvas.set(24, 19, dim ? '#475569' : '#cbd5e1');

  // Desk coffee mug (when desk is idle/unoccupied, leave a dim empty coaster; when active/working show mug on right)
  if (occupied && status !== 'idle') {
    canvas.rect(26, 17, 2, 2, OFFICE_COLORS.mugWhite);
    canvas.set(28, 17, OFFICE_COLORS.mugWhite);
    canvas.set(26, 17, OFFICE_COLORS.mugCoffee);
    if (status === 'working') {
      const steamY = 15 - (frame % 3);
      const steamX = frame % 2 === 0 ? 26 : 27;
      canvas.set(steamX, steamY, OFFICE_COLORS.mugSteam);
    }
  }
}

/**
 * Draws one of 8 distinct cute pixel-art employee avatars behind the desk.
 */
function drawEmployee(canvas, { avatarId = 0, status = 'idle', frame = 0 }) {
  const pal = getAvatarPalette(avatarId);
  const bob = status === 'working' && (frame === 2 || frame === 6) ? 1 : 0;

  // Torso / shirt (x: 15..22, y: 14..17)
  canvas.rect(15, 14 + bob, 8, 4, pal.shirt);
  canvas.rect(15, 14 + bob, 1, 4, pal.shirtShadow);
  canvas.rect(22, 14 + bob, 1, 4, pal.shirtShadow);
  // Collar / neck
  canvas.rect(18, 14 + bob, 2, 1, pal.skinShadow);

  // Bowtie accessory (avatar 7)
  if (pal.accessory === 'bowtie') {
    canvas.set(17, 15 + bob, pal.accessoryColor);
    canvas.set(18, 15 + bob, pal.accessoryAccent);
    canvas.set(19, 15 + bob, pal.accessoryAccent);
    canvas.set(20, 15 + bob, pal.accessoryColor);
  }

  // Face (x: 16..21, y: 9..13 -> 6x5)
  canvas.rect(16, 9 + bob, 6, 5, pal.skin);
  canvas.rect(16, 13 + bob, 6, 1, pal.skinShadow);

  // Hair styles (around head x: 15..22, y: 6..12)
  canvas.rect(16, 7 + bob, 6, 2, pal.hair);
  canvas.rect(17, 7 + bob, 4, 1, pal.hairHighlight);
  canvas.rect(15, 8 + bob, 1, 3, pal.hair);
  canvas.rect(22, 8 + bob, 1, 3, pal.hair);

  if (pal.hairStyle === 'spiky') {
    canvas.set(16, 6 + bob, pal.hairHighlight);
    canvas.set(18, 6 + bob, pal.hair);
    canvas.set(20, 6 + bob, pal.hairHighlight);
  } else if (pal.hairStyle === 'bob') {
    canvas.rect(15, 8 + bob, 1, 5, pal.hair);
    canvas.rect(22, 8 + bob, 1, 5, pal.hair);
  } else if (pal.hairStyle === 'long') {
    canvas.rect(15, 8 + bob, 1, 6, pal.hair);
    canvas.rect(22, 8 + bob, 1, 6, pal.hair);
    canvas.set(16, 6 + bob, pal.hair);
    canvas.set(21, 6 + bob, pal.hair);
  } else if (pal.hairStyle === 'curly') {
    canvas.rect(15, 6 + bob, 8, 2, pal.hair);
    canvas.set(15, 7 + bob, pal.hairHighlight);
    canvas.set(18, 6 + bob, pal.hairHighlight);
    canvas.set(22, 7 + bob, pal.hairHighlight);
    canvas.rect(15, 9 + bob, 1, 3, pal.hair);
    canvas.rect(22, 9 + bob, 1, 3, pal.hair);
  } else if (pal.hairStyle === 'swept') {
    canvas.rect(16, 6 + bob, 5, 1, pal.hair);
    canvas.rect(16, 9 + bob, 2, 1, pal.hair);
  } else if (pal.hairStyle === 'parted') {
    canvas.rect(16, 7 + bob, 3, 1, pal.hairHighlight);
    canvas.set(19, 8 + bob, pal.hairHighlight);
  }

  // Eyes (at x=17 and x=20, y=11)
  const eyeCol = '#0f172a';
  if (status === 'done') {
    // Happy cheering ^ ^ eyes
    canvas.set(17, 10, eyeCol);
    canvas.set(20, 10, eyeCol);
    canvas.set(18, 12, '#be123c');
    canvas.set(19, 12, '#be123c');
  } else if (status === 'error') {
    // Dizzy / shocked eyes + sliding sweat drop
    canvas.set(17, 11, '#dc2626');
    canvas.set(20, 11, '#dc2626');
    canvas.rect(18, 12, 2, 1, '#475569');
    canvas.set(22, 10 + Math.floor((frame % 6) / 2), '#38bdf8');
  } else if (status === 'approval') {
    // Wide alert eyes + open mouth
    canvas.set(17, 10, '#ffffff');
    canvas.set(17, 11, eyeCol);
    canvas.set(20, 10, '#ffffff');
    canvas.set(20, 11, eyeCol);
    canvas.rect(18, 12, 2, 1, '#991b1b');
  } else if (status === 'idle') {
    // Relaxed blinking/calm eyes
    canvas.set(17, 11, eyeCol);
    canvas.set(20, 11, eyeCol);
  } else if (frame === 7) {
    // Natural quick eye blink on frame 7
    canvas.set(17, 11 + bob, pal.skinShadow);
    canvas.set(20, 11 + bob, pal.skinShadow);
  } else {
    // Focused working eyes
    canvas.set(17, 11 + bob, eyeCol);
    canvas.set(20, 11 + bob, eyeCol);
  }

  // Head/Face accessories
  if (pal.accessory === 'headphones') {
    canvas.rect(16, 6 + bob, 6, 1, pal.accessoryColor);
    canvas.rect(14, 9 + bob, 2, 3, pal.accessoryColor);
    canvas.rect(22, 9 + bob, 2, 3, pal.accessoryColor);
    canvas.set(14, 10 + bob, pal.accessoryAccent);
    canvas.set(23, 10 + bob, pal.accessoryAccent);
  } else if (pal.accessory === 'headset') {
    canvas.rect(15, 6 + bob, 2, 2, pal.accessoryAccent);
    canvas.rect(21, 6 + bob, 2, 2, pal.accessoryAccent);
    canvas.rect(16, 7 + bob, 6, 1, pal.accessoryColor);
    canvas.rect(14, 9 + bob, 2, 3, pal.accessoryColor);
    canvas.set(15, 12 + bob, pal.accessoryAccent);
  } else if (pal.accessory === 'glasses') {
    canvas.set(16, 11 + bob, pal.accessoryColor);
    canvas.set(18, 11 + bob, pal.accessoryColor);
    canvas.set(19, 11 + bob, pal.accessoryColor);
    canvas.set(21, 11 + bob, pal.accessoryColor);
  } else if (pal.accessory === 'cap') {
    canvas.rect(15, 6 + bob, 7, 2, pal.accessoryColor);
    canvas.rect(13, 8 + bob, 5, 1, pal.accessoryColor);
    canvas.rect(17, 7 + bob, 2, 1, pal.accessoryAccent);
  } else if (pal.accessory === 'beanie') {
    canvas.rect(15, 5 + bob, 8, 3, pal.accessoryColor);
    canvas.rect(15, 8 + bob, 8, 1, pal.accessoryAccent);
    canvas.rect(18, 4 + bob, 2, 1, pal.accessoryAccent);
  } else if (pal.accessory === 'visor') {
    canvas.rect(16, 10 + bob, 6, 2, pal.accessoryAccent);
    canvas.rect(17, 10 + bob, 4, 1, pal.accessoryColor);
  }

  // Arms & hands based on state
  if (status === 'working') {
    // 4-step fluid typing hands across keyboard (repeated over 8 frames)
    const step = frame % 4;
    canvas.rect(14, 15 + bob, 1, 2, pal.shirtShadow);
    canvas.rect(23, 15 + bob, 1, 2, pal.shirtShadow);
    if (step === 0) {
      canvas.set(15, 16, pal.skin);
      canvas.set(21, 17, pal.skin);
    } else if (step === 1) {
      canvas.set(16, 17, pal.skin);
      canvas.set(22, 16, pal.skin);
    } else if (step === 2) {
      canvas.set(17, 16, pal.skin);
      canvas.set(20, 17, pal.skin);
    } else {
      canvas.set(15, 17, pal.skin);
      canvas.set(21, 16, pal.skin);
    }
  } else if (status === 'approval') {
    // Smooth waving arms in alarm across 8 frames
    const leftWave = [0, -1, -1, 0, 0, -1, -1, 0][frame];
    const rightWave = [-1, 0, 0, -1, -1, 0, 0, -1][frame];
    canvas.rect(13, 12 + leftWave, 2, 3, pal.shirt);
    canvas.set(13, 11 + leftWave, pal.skin);
    canvas.rect(23, 12 + rightWave, 2, 3, pal.shirt);
    canvas.set(24, 11 + rightWave, pal.skin);
  } else if (status === 'done') {
    // Cheering V arms!
    canvas.rect(13, 11, 2, 3, pal.shirt);
    canvas.rect(12, 10, 2, 1, pal.skin);
    canvas.rect(23, 11, 2, 3, pal.shirt);
    canvas.rect(24, 10, 2, 1, pal.skin);
  } else if (status === 'error') {
    // Trembling hands near head in distress
    const jitter = frame % 2;
    canvas.rect(14, 13 + jitter, 1, 3, pal.shirtShadow);
    canvas.set(15, 12 + jitter, pal.skin);
    canvas.rect(23, 13 + (1 - jitter), 1, 3, pal.shirtShadow);
    canvas.set(22, 12 + (1 - jitter), pal.skin);
  } else {
    // Idle (pinned/resting): holding warm coffee mug!
    canvas.rect(14, 15, 1, 2, pal.shirtShadow);
    canvas.set(15, 17, pal.skin);
    canvas.rect(23, 15, 1, 2, pal.shirtShadow);
    canvas.set(22, 16, pal.skin);
    // Steaming coffee mug held in right hand
    canvas.rect(23, 14, 3, 3, OFFICE_COLORS.mugWhite);
    canvas.set(26, 15, OFFICE_COLORS.mugWhite);
    canvas.rect(24, 14, 2, 1, OFFICE_COLORS.mugCoffee);
    canvas.set(24, 12, OFFICE_COLORS.mugSteam);
    canvas.set(25, 11, OFFICE_COLORS.mugSteam);
  }
}

/**
 * Draws state-specific pixel overlays (! alert, ✓ checkmark, rising smoke, sparkles).
 */
function drawStateOverlay(canvas, { status = 'idle', frame = 0 }) {
  if (status === 'approval') {
    // Smooth bouncing & pulsing pixel '!' alert icon at x: 25..29, y: 4..16
    const dy = [0, -1, -2, -1, 0, 0, -1, 0][frame];
    const outline = APPROVAL_BORDER_RAMP[frame];
    const core = APPROVAL_ACCENT_RAMP[frame];
    // Outer glow box
    canvas.rect(25, 5 + dy, 5, 8, outline);
    canvas.rect(26, 6 + dy, 3, 5, core);
    // Dot of '!'
    canvas.rect(25, 14 + dy, 5, 3, outline);
    canvas.rect(26, 15 + dy, 3, 1, core);
  } else if (status === 'done') {
    // Crisp green pixel checkmark at x: 24..29, y: 6..13
    const dark = '#065f46';
    const bright = '#34d399';
    const hi = '#bbf7d0';
    // Subtle dark backing for legibility
    canvas.rect(24, 6, 6, 7, dark);
    canvas.set(29, 7, bright);
    canvas.set(28, 8, bright);
    canvas.set(27, 9, hi);
    canvas.set(25, 10, bright);
    canvas.set(26, 10, bright);
    canvas.set(26, 11, hi);
    // Celebratory pixel sparkles
    canvas.set(10, 7, '#fde047');
    canvas.set(29, 4, '#34d399');
  } else if (status === 'error') {
    // Continuous 8-step rising & fading pixel smoke puffs above monitor (x: 5..11, y: 2..9)
    const smokeCol = (age) => (age < 3 ? '#d1d5db' : age < 6 ? '#9ca3af' : '#6b7280');
    const driftX = [0, 1, 1, 0, -1, -1, 0, 1];
    const puff1Age = frame;
    const puff2Age = (frame + 4) % 8;
    canvas.rect(7 + driftX[puff1Age], 9 - puff1Age, 2, 1, smokeCol(puff1Age));
    canvas.rect(7 + driftX[puff2Age], 9 - puff2Age, 2, 1, smokeCol(puff2Age));
    if (puff1Age < 7) {
      canvas.set(8 + driftX[puff1Age], 8 - puff1Age, '#e5e7eb');
    }
  }
}

/**
 * Renders the 32x32 pixel-art office cubicle tile as SVG <rect> strings.
 */
export function buildDeskPixelGridSvg(deskSlot, frame = 0) {
  const f = normalizeFrame(frame);
  const canvas = new PixelCanvas(PIXEL_GRID_SIZE, PIXEL_GRID_SIZE);
  const status = deskSlot?.status || 'idle';
  const occupied = Boolean(deskSlot?.occupied);
  const pinned = Boolean(deskSlot?.pinned);
  const isUnoccupiedIdle = status === 'idle' && !occupied && !pinned;

  drawOfficeEnvironment(canvas, {
    slotIndex: deskSlot?.slotIndex || 0,
    status,
    frame: f,
    dim: isUnoccupiedIdle
  });

  drawChair(canvas, isUnoccupiedIdle);

  if (!isUnoccupiedIdle) {
    drawEmployee(canvas, {
      avatarId: deskSlot?.avatarId ?? 0,
      status,
      frame: f
    });
  }

  drawDeskAndMonitor(canvas, {
    status,
    frame: f,
    occupied: !isUnoccupiedIdle,
    dim: isUnoccupiedIdle
  });

  drawStateOverlay(canvas, { status, frame: f });

  return canvas.toSvgRects();
}

/**
 * Builds small 16x16 pixel-art icons for Banner, Action Key, Page Keys, and Knobs.
 */
export function buildPixelIconGroup(kind, { frame = 0, scale = 4, offsetX = 0, offsetY = 0, accent = '#38bdf8' } = {}) {
  const f = normalizeFrame(frame);
  const c = new PixelCanvas(16, 16);
  let dy = 0;

  if (kind === 'alert') {
    const outer = APPROVAL_BORDER_RAMP[f];
    const inner = APPROVAL_ACCENT_RAMP[f];
    dy = [0, -1, -1, 0, 0, -1, -1, 0][f];
    // Triangle warning shape
    c.rect(7, 2, 2, 2, outer);
    c.rect(6, 4, 4, 2, outer);
    c.rect(5, 6, 6, 2, outer);
    c.rect(4, 8, 8, 2, outer);
    c.rect(3, 10, 10, 2, outer);
    c.rect(2, 12, 12, 2, outer);
    // Exclamation mark inside
    c.rect(7, 5, 2, 4, inner);
    c.rect(7, 11, 2, 2, inner);
  } else if (kind === 'clear') {
    // Emerald checkmark badge
    c.rect(3, 3, 10, 10, '#065f46');
    c.rect(4, 4, 8, 8, '#10b981');
    c.set(10, 6, '#ecfdf5');
    c.set(9, 7, '#ecfdf5');
    c.set(8, 8, '#ecfdf5');
    c.set(7, 9, '#ecfdf5');
    c.set(6, 8, '#ecfdf5');
    c.set(5, 7, '#ecfdf5');
  } else if (kind === 'office') {
    // Mini pixel office building
    c.rect(4, 2, 8, 12, '#1e293b');
    c.rect(4, 2, 8, 1, '#38bdf8');
    c.rect(5, 4, 2, 2, '#38bdf8');
    c.rect(9, 4, 2, 2, '#38bdf8');
    c.rect(5, 7, 2, 2, '#22d3ee');
    c.rect(9, 7, 2, 2, '#fbbf24');
    c.rect(5, 10, 2, 2, '#38bdf8');
    c.rect(9, 10, 2, 2, '#38bdf8');
    c.rect(7, 12, 2, 2, '#94a3b8');
    // Potted plant beside building
    c.rect(1, 11, 2, 3, '#78350f');
    c.rect(1, 9, 2, 2, '#22c55e');
  } else if (kind === 'prev') {
    c.rect(9, 3, 2, 10, accent);
    c.rect(7, 4, 2, 8, accent);
    c.rect(5, 5, 2, 6, accent);
    c.rect(3, 6, 2, 4, accent);
    c.rect(2, 7, 1, 2, '#ffffff');
  } else if (kind === 'next') {
    c.rect(5, 3, 2, 10, accent);
    c.rect(7, 4, 2, 8, accent);
    c.rect(9, 5, 2, 6, accent);
    c.rect(11, 6, 2, 4, accent);
    c.rect(13, 7, 1, 2, '#ffffff');
  } else if (kind === 'reception') {
    // Cute pixel office reception monitor + potted plant
    c.rect(1, 9, 3, 5, '#78350f');
    c.rect(1, 6, 3, 3, '#22c55e');
    c.set(2, 5, '#4ade80');
    c.rect(6, 4, 8, 6, '#334155');
    c.rect(7, 5, 6, 4, '#0ea5e9');
    c.rect(8, 6, 4, 1, '#e0f2fe');
    c.rect(8, 8, 3, 1, '#34d399');
    c.rect(9, 10, 2, 1, '#475569');
    c.rect(5, 11, 10, 3, '#704729');
    c.rect(5, 11, 10, 1, '#8a5a36');
  }

  return `<g transform="translate(${offsetX},${offsetY + dy * scale}) scale(${scale})" shape-rendering="crispEdges">${c.toSvgRects()}</g>`;
}
