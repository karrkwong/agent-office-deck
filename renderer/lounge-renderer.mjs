/**
 * Pure Node.js 458x196 Break Room (Lounge) PNG viewport compositor for D200X 3_2 wide LCD.
 * Slices a 458x196 close-up camera window across the 820x196 panoramic lounge background,
 * rendering ~78px 44x40-head employees, oversized animated Easter eggs, sliding glass door,
 * bottom camera scrollbar indicator, and Option A status/approval HUD.
 */
import {
  BANNER_WIDTH,
  BANNER_HEIGHT,
  APPROVAL_BORDER_RAMP,
  APPROVAL_ACCENT_RAMP,
  APPROVAL_BG_RAMP,
  LruCache,
  getSourceBadge,
  truncateLabel,
} from './ui-palette.mjs';
import { getLoungeBgInfo, getPersonaHeadRgba } from './art-loader.mjs';
import {
  LOUNGE_SPOTS,
  MAX_CAM_X,
} from '../core/lounge-engine.mjs';
import {
  CANONICAL_DESK_PERSONAS,
  blitRgbaSprite,
  encodeRgbaToPng,
  fillRect,
  drawRoundedRect,
  drawBitmapText,
  drawAlertTriangle,
  parseHex,
} from './png-compositor.mjs';

const loungeCache = new LruCache(128);

export function clearLoungeRenderCache() {
  loungeCache.clear();
}

function getPersonaPalette(personaId) {
  const idx = Math.abs(Math.trunc(Number(personaId) || 0)) % CANONICAL_DESK_PERSONAS.length;
  return CANONICAL_DESK_PERSONAS[idx];
}

function addRadialGlow(rgba, w, h, cx, cy, rx, ry, hex, maxStrength) {
  if (maxStrength <= 0.005 || rx <= 0 || ry <= 0) return;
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

function copyViewportSlice(dstRgba, srcRgba, srcW, srcH, camX, dstW, dstH) {
  const safeCamX = Math.max(0, Math.min(Math.max(0, srcW - dstW), Math.round(camX)));
  const rows = Math.min(srcH, dstH);
  const copyCols = Math.min(dstW, srcW - safeCamX);
  const rowBytes = copyCols * 4;
  const srcStride = srcW * 4;
  const dstStride = dstW * 4;

  for (let y = 0; y < rows; y += 1) {
    const srcOff = y * srcStride + safeCamX * 4;
    const dstOff = y * dstStride;
    dstRgba.set(srcRgba.subarray(srcOff, srcOff + rowBytes), dstOff);
  }
}

function drawShadow(rgba, w, h, sx, y) {
  fillRect(rgba, w, h, sx - 16, y - 3, 32, 6, '#05080f', 120);
}

function drawHeart(rgba, w, h, hx, hy, col = '#fb7185') {
  fillRect(rgba, w, h, hx + 2, hy, 4, 4, col);
  fillRect(rgba, w, h, hx + 8, hy, 4, 4, col);
  fillRect(rgba, w, h, hx, hy + 2, 14, 4, col);
  fillRect(rgba, w, h, hx + 2, hy + 6, 10, 3, col);
  fillRect(rgba, w, h, hx + 4, hy + 9, 6, 2, col);
  fillRect(rgba, w, h, hx + 6, hy + 11, 2, 2, col);
}

/**
 * Draw an enlarged (~78px) Break Room employee using the 44x40 AI-art head cutout
 * paired with a bold outlined body and far-view readable animations.
 */
function drawMiniEmployee(rgba, w, h, emp, frame, camX) {
  const sx = Math.round(emp.x - camX);
  if (sx < -72 || sx > w + 72) return;

  const personaIdx = Math.abs(Math.trunc(Number(emp.avatarId ?? emp.personaId) || 0)) % CANONICAL_DESK_PERSONAS.length;
  const pal = getPersonaPalette(personaIdx);
  const head = getPersonaHeadRgba(personaIdx, 'xl');
  const fy = Math.round(emp.y);
  const facingRight = emp.facing === 'right';
  const isWalking = emp.phase === 'walking_out' || emp.phase === 'walking_in';
  const activity = emp.activity || 'bar_tea';

  const idleBob = !isWalking && (frame % 4 === 2) ? 2 : 0;
  const walkBob = isWalking && (emp.walkStep % 2 === 1) ? -3 : 0;

  // Reclined napping pose on sofa (slot 6)
  if (!isWalking && activity === 'sofa_nap') {
    const ox = sx - 14;
    const oy = fy - 24;
    // Outlined horizontal torso & stretched legs
    fillRect(rgba, w, h, ox, oy, 38, 16, '#141c2b');
    fillRect(rgba, w, h, ox + 2, oy + 2, 24, 12, pal.shirt);
    fillRect(rgba, w, h, ox + 2, oy + 9, 24, 5, pal.shirtDark);
    fillRect(rgba, w, h, ox + 6, oy + 4, 14, 5, pal.sleeve);
    fillRect(rgba, w, h, ox + 26, oy + 3, 18, 10, '#141c2b');
    fillRect(rgba, w, h, ox + 26, oy + 4, 16, 7, pal.pants);
    fillRect(rgba, w, h, ox + 41, oy + 1, 5, 9, pal.shoes);

    if (head) {
      blitRgbaSprite(rgba, w, h, head.rgba, head.width, head.height, sx - 46, fy - 42, { flipX: true });
    } else {
      fillRect(rgba, w, h, sx - 36, fy - 34, 24, 24, pal.skin);
    }

    // Large animated Zzz floating upward
    const zLift = frame % 8;
    const zCol = frame % 2 === 0 ? '#93c5fd' : '#f0f9ff';
    if (zLift < 6) {
      drawBitmapText(rgba, w, h, 'Z', sx - 8, Math.max(4, fy - 44 - zLift * 3), 2, zCol, 'center');
    }
    if (zLift >= 2) {
      drawBitmapText(rgba, w, h, 'Z', sx + 12, Math.max(4, fy - 54 - ((zLift - 2) * 3)), 2, '#bfdbfe', 'center');
    }
    return;
  }

  const by = fy + idleBob + walkBob;
  drawShadow(rgba, w, h, sx, fy);

  // Legs & shoes (by - 17 .. by)
  const step = isWalking ? ((emp.walkStep % 4) + 4) % 4 : 0;
  let lStep = 0;
  let rStep = 0;
  let shoeCol = pal.shoes;
  if (isWalking) {
    lStep = step === 0 ? -4 : (step === 2 ? 2 : 0);
    rStep = step === 2 ? -4 : (step === 0 ? 2 : 0);
  } else if (activity === 'treadmill') {
    const jog = frame % 4;
    lStep = jog < 2 ? -5 : 1;
    rStep = jog >= 2 ? -5 : 1;
    shoeCol = '#38bdf8';
  }

  fillRect(rgba, w, h, sx - 10, by - 17 + lStep, 8, 14, '#141c2b');
  fillRect(rgba, w, h, sx - 9, by - 15 + lStep, 5, 11, pal.pants);
  fillRect(rgba, w, h, sx - 12, by - 5 + lStep, 9, 5, '#141c2b');
  fillRect(rgba, w, h, sx - 11, by - 4 + lStep, 7, 3, shoeCol);

  fillRect(rgba, w, h, sx + 2, by - 17 + rStep, 8, 14, '#141c2b');
  fillRect(rgba, w, h, sx + 3, by - 15 + rStep, 5, 11, pal.pants);
  fillRect(rgba, w, h, sx + 3, by - 5 + rStep, 9, 5, '#141c2b');
  fillRect(rgba, w, h, sx + 4, by - 4 + rStep, 7, 3, shoeCol);

  // Shaded outlined jacket/hoodie torso (by - 40 .. by - 16)
  fillRect(rgba, w, h, sx - 12, by - 40, 24, 24, '#141c2b');
  fillRect(rgba, w, h, sx - 10, by - 38, 20, 20, pal.shirt);
  fillRect(rgba, w, h, sx - 10, by - 38, 4, 20, pal.shirtDark);
  fillRect(rgba, w, h, sx + 6, by - 38, 4, 20, pal.shirtDark);
  fillRect(rgba, w, h, sx - 4, by - 38, 8, 4, pal.skinShadow);
  if (pal.accessory === 'cap') {
    fillRect(rgba, w, h, sx - 2, by - 34, 4, 15, pal.trim);
  } else if (pal.accessory === 'headphones' || pal.accessory === 'cat_headset') {
    fillRect(rgba, w, h, sx - 3, by - 34, 2, 10, pal.trim);
    fillRect(rgba, w, h, sx + 2, by - 34, 2, 10, pal.trim);
  } else {
    fillRect(rgba, w, h, sx - 5, by - 34, 10, 4, pal.trim);
  }

  // Arms & exaggerated hardware-readable props
  if (isWalking) {
    const lArmDy = step === 0 ? 4 : (step === 2 ? -4 : 0);
    const rArmDy = step === 2 ? 4 : (step === 0 ? -4 : 0);
    fillRect(rgba, w, h, sx - 17, by - 36 + lArmDy, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx - 16, by - 34 + lArmDy, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx - 16, by - 23 + lArmDy, 4, 4, pal.skin);

    fillRect(rgba, w, h, sx + 10, by - 36 + rArmDy, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 34 + rArmDy, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 11, by - 23 + rArmDy, 4, 4, pal.skin);

    if (emp.workingIntent) {
      const bagX = facingRight ? sx + 12 : sx - 21;
      fillRect(rgba, w, h, bagX, by - 23, 10, 9, '#451a03');
      fillRect(rgba, w, h, bagX + 1, by - 22, 8, 7, '#b45309');
      fillRect(rgba, w, h, bagX + 3, by - 25, 4, 2, '#78350f');
      if (frame % 2 === 0) {
        drawRoundedRect(rgba, w, h, sx - 7, Math.max(4, by - 88), 14, 14, 3, '#0284c7', 240, '#e0f2fe', 1.5);
        drawBitmapText(rgba, w, h, '!', sx, Math.max(6, by - 85), 1, '#ffffff', 'center');
      }
    }
  } else if (activity === 'coffee_machine' || activity === 'bar_tea' || activity === 'water_cooler') {
    const sip = frame % 8 >= 4 ? -8 : 0;
    const armX = facingRight ? sx + 10 : sx - 17;
    const otherArmX = facingRight ? sx - 17 : sx + 10;
    // Resting back arm
    fillRect(rgba, w, h, otherArmX, by - 36, 7, 16, '#141c2b');
    fillRect(rgba, w, h, otherArmX + 1, by - 34, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, otherArmX + 1, by - 23, 4, 4, pal.skin);
    // Lifting mug arm
    fillRect(rgba, w, h, armX, by - 36 + sip, 7, 16, '#141c2b');
    fillRect(rgba, w, h, armX + 1, by - 34 + sip, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, armX + 1, by - 23 + sip, 4, 4, pal.skin);

    const cupX = facingRight ? sx + 12 : sx - 21;
    fillRect(rgba, w, h, cupX, by - 32 + sip, 9, 9, '#f8fafc');
    fillRect(rgba, w, h, cupX + 2, by - 32 + sip, 5, 3, '#78350f');
    const steamOff = (frame % 4) * 4;
    fillRect(rgba, w, h, cupX + 2, Math.max(4, by - 38 + sip - steamOff), 4, 4, '#f1f5f9', 200);
    fillRect(rgba, w, h, cupX + 5, Math.max(4, by - 44 + sip - ((frame + 2) % 4) * 3), 3, 3, '#cbd5e1', 165);
  } else if (activity === 'chat_left' || activity === 'chat_right') {
    const wave = frame % 4 < 2 ? -6 : 0;
    fillRect(rgba, w, h, sx - 17, by - 36, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx - 16, by - 34, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 10, by - 36 + wave, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 34 + wave, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 11, by - 23 + wave, 4, 4, pal.skin);

    const showLeft = activity === 'chat_left' && frame < 4;
    const showRight = activity === 'chat_right' && frame >= 4;
    if (showLeft || showRight) {
      const bx = sx - 19;
      const byBub = Math.max(4, by - 94);
      const col = activity === 'chat_left' ? '#0284c7' : '#ec4899';
      drawRoundedRect(rgba, w, h, bx, byBub, 38, 20, 5, '#f8fafc', 245, col, 2);
      const sym = frame % 4 < 2 ? '...' : (activity === 'chat_left' ? '!?' : '<3');
      drawBitmapText(rgba, w, h, sym, bx + 19, byBub + 6, 1, col, 'center');
    }
  } else if (activity === 'donut_phone') {
    fillRect(rgba, w, h, sx - 17, by - 36, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx - 16, by - 34, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 10, by - 36, 7, 15, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 34, 4, 11, pal.sleeve);
    const phoneHex = frame % 2 === 0 ? '#38bdf8' : '#c084fc';
    fillRect(rgba, w, h, sx + 4, by - 33, 8, 12, '#0f172a');
    fillRect(rgba, w, h, sx + 5, by - 31, 6, 8, phoneHex);
    addRadialGlow(rgba, w, h, sx + 8, by - 30, 20, 18, phoneHex, 0.24);
  } else if (activity === 'sofa_cat') {
    const petBob = frame % 2 === 0 ? 0 : 2;
    fillRect(rgba, w, h, sx - 17, by - 36, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx - 16, by - 34, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 10, by - 34, 16, 8, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 33, 13, 6, pal.sleeve);
    fillRect(rgba, w, h, sx + 24, by - 33 + petBob, 5, 5, pal.skin);
  } else if (activity === 'arcade') {
    const tap = frame % 2 === 0 ? -4 : 0;
    const altTap = frame % 2 === 1 ? -4 : 0;
    fillRect(rgba, w, h, sx - 19, by - 36 + tap, 9, 8, '#141c2b');
    fillRect(rgba, w, h, sx - 18, by - 35 + tap, 7, 6, pal.sleeve);
    fillRect(rgba, w, h, sx + 10, by - 36 + altTap, 7, 15, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 34 + altTap, 4, 11, pal.sleeve);
  } else if (activity === 'treadmill') {
    const arm = frame % 2 === 0 ? -5 : 4;
    fillRect(rgba, w, h, sx - 17, by - 36 + arm, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx - 16, by - 34 + arm, 4, 11, pal.sleeve);
    fillRect(rgba, w, h, sx + 10, by - 36 - arm, 7, 16, '#141c2b');
    fillRect(rgba, w, h, sx + 11, by - 34 - arm, 4, 11, pal.sleeve);
    // Flying sweat drop
    const swIdx = frame % 4;
    fillRect(rgba, w, h, sx + 14 + swIdx * 3, Math.max(4, by - 64 + swIdx * 2), 3, 4, '#7dd3fc', 225);
  }

  // Real extracted 44x40 transparent AI-art head anchored cleanly onto shoulders
  if (head) {
    const headX = Math.round(sx - head.width / 2);
    const headY = Math.round(by - 38 - head.height + 6);
    blitRgbaSprite(rgba, w, h, head.rgba, head.width, head.height, headX, headY, { flipX: facingRight });
  } else {
    fillRect(rgba, w, h, sx - 14, by - 64, 28, 26, pal.skin);
    fillRect(rgba, w, h, sx - 14, by - 70, 28, 10, pal.hair);
  }
}

/**
 * Draw the enlarged company orange tabby cat on the sofa right armrest (world x: 492, y: 68),
 * always present in the Break Room with an animated wagging tail and large ♥ when petted.
 */
function drawOfficeCat(rgba, w, h, frame, beingPetted, camX) {
  const ox = Math.round(494 - camX);
  const oy = 64;
  if (ox < -50 || ox > w + 50) return;

  // Dark outline + curled tabby body
  fillRect(rgba, w, h, ox + 4, oy + 14, 28, 15, '#141c2b', 200);
  fillRect(rgba, w, h, ox + 5, oy + 15, 26, 13, '#f97316');
  fillRect(rgba, w, h, ox + 9, oy + 17, 18, 9, '#fb923c');
  fillRect(rgba, w, h, ox + 13, oy + 15, 4, 6, '#c2410c');
  fillRect(rgba, w, h, ox + 21, oy + 15, 4, 6, '#c2410c');

  // Cat head + ears
  fillRect(rgba, w, h, ox - 1, oy + 5, 16, 14, '#141c2b', 200);
  fillRect(rgba, w, h, ox, oy + 6, 14, 12, '#f97316');
  fillRect(rgba, w, h, ox, oy, 5, 6, '#ea580c');
  fillRect(rgba, w, h, ox + 9, oy, 5, 6, '#ea580c');
  fillRect(rgba, w, h, ox + 1, oy + 2, 2, 3, '#fda4af');
  fillRect(rgba, w, h, ox + 11, oy + 2, 2, 3, '#fda4af');
  if (frame % 6 === 5) {
    fillRect(rgba, w, h, ox + 3, oy + 11, 3, 1, '#0f172a');
    fillRect(rgba, w, h, ox + 9, oy + 11, 3, 1, '#0f172a');
  } else {
    fillRect(rgba, w, h, ox + 3, oy + 10, 3, 3, '#0f172a');
    fillRect(rgba, w, h, ox + 9, oy + 10, 3, 3, '#0f172a');
  }

  // Animated wagging tail across 8 frames
  const tailY = [0, -2, -5, -2, 0, 3, 0, -2][frame];
  fillRect(rgba, w, h, ox + 29, oy + 17 + tailY, 8, 5, '#ea580c');
  fillRect(rgba, w, h, ox + 33, oy + 12 + tailY, 5, 5, '#fdba74');

  if (beingPetted && frame % 4 < 3) {
    const hy = Math.max(4, oy - 16 - (frame % 4) * 3);
    drawHeart(rgba, w, h, ox + 4, hy);
  }
}

/**
 * Draw animated environmental Easter eggs calibrated cleanly to the 820x196 lounge panorama.
 */
function drawLoungeEnvironmentFx(rgba, w, h, frame, activeSet, camX) {
  const sx = (wx) => Math.round(wx - camX);

  // 1. Bar mug & kettle steam (wx: 158, y: 84 & wx: 186, y: 46)
  const mugX = sx(158);
  if (mugX >= -20 && mugX <= w + 20) {
    const s1 = frame % 4;
    fillRect(rgba, w, h, mugX + (s1 % 2) * 2, 82 - s1 * 4, 5, 4, '#f8fafc', 175);
    fillRect(rgba, w, h, mugX + 2, 76 - ((frame + 2) % 4) * 4, 4, 3, '#cbd5e1', 145);
  }
  const ketX = sx(186);
  if (ketX >= -20 && ketX <= w + 20) {
    const s2 = (frame + 1) % 4;
    fillRect(rgba, w, h, ketX + (s2 % 2) * 2, 46 - s2 * 4, 5, 4, '#f8fafc', 165);
    fillRect(rgba, w, h, ketX - 2, 40 - ((frame + 3) % 4) * 4, 4, 3, '#cbd5e1', 135);
  }

  // 2. Water cooler bubbles inside bottle (wx: 26..34, y: 88..116)
  const wcX = sx(28);
  if (wcX >= -20 && wcX <= w + 20) {
    const bubY = 114 - (frame % 4) * 6;
    fillRect(rgba, w, h, wcX, bubY, 4, 4, '#f0f9ff', 220);
    fillRect(rgba, w, h, wcX + 4, 110 - ((frame + 2) % 4) * 5, 3, 3, '#bae6fd', 195);
  }

  // 3. Retro Arcade Cabinet live mini-game + neon screen glow (wx: 574..602, y: 50..74)
  const arcX = sx(574);
  if (arcX >= -40 && arcX <= w + 40) {
    fillRect(rgba, w, h, arcX, 50, 28, 24, '#090d16', 240);
    const shipX = arcX + 2 + [1, 5, 11, 16, 18, 13, 7, 3][frame];
    fillRect(rgba, w, h, shipX, 68, 6, 4, '#22d3ee');
    const laserY = 63 - (frame % 4) * 3;
    fillRect(rgba, w, h, shipX + 2, laserY, 2, 4, '#fde047');
    const invX = arcX + 3 + (frame % 10);
    fillRect(rgba, w, h, invX, 53, 8, 4, '#ec4899');
    fillRect(rgba, w, h, invX + 6, 58, 6, 3, '#4ade80');
    addRadialGlow(rgba, w, h, arcX + 14, 62, 34, 28, frame % 2 === 0 ? '#38bdf8' : '#a855f7', 0.22);
  }

  // 4. Treadmill belt moving stripes & console readout when employee 9 is jogging
  const tmX = sx(632);
  if (activeSet.has(9) && tmX >= -60 && tmX <= w + 20) {
    fillRect(rgba, w, h, tmX + 12, 69, 9, 4, '#38bdf8', 220);
    const offset = frame % 4;
    for (let dx = offset * 4; dx < 46; dx += 12) {
      fillRect(rgba, w, h, tmX + 6 + dx, 134, 6, 3, '#38bdf8', 200);
    }
  }

  // 5. Starry night city window twinkle (wx: 630..678, y: 6..50)
  const winX = sx(634);
  if (winX >= -50 && winX <= w + 20) {
    if (frame % 4 === 0) {
      fillRect(rgba, w, h, winX + 6, 12, 3, 3, '#fef08a', 235);
    }
    if (frame % 4 === 2) {
      fillRect(rgba, w, h, winX + 34, 18, 3, 3, '#e0f2fe', 235);
    }
  }
}

/**
 * Draw the far-right sliding glass exit door opening/closing + boss-patrol overhead beacon.
 */
function drawSlidingGlassDoor(rgba, w, h, loungeState, counts, frame, camX) {
  const doorLeft = Math.round(746 - camX);
  const doorRight = Math.round(804 - camX);
  if (doorRight < 0 || doorLeft > w + 20) return;

  const doorOpenAmount = Math.max(0, Math.min(1, Number(loungeState?.doorOpenAmount) || 0));
  const doorMode = loungeState?.doorMode || 'idle';
  const hasApproval = (counts?.approval || 0) > 0;

  // Overhead door beacon light (wx: 760..792, y: 5..12)
  let beaconCol = '#334155';
  if (hasApproval) {
    beaconCol = frame % 2 === 0 ? '#ef4444' : '#fde047';
  } else if (doorMode === 'out') {
    beaconCol = '#38bdf8';
  } else if (doorMode === 'in') {
    beaconCol = '#34d399';
  }
  const bX = Math.round(760 - camX);
  fillRect(rgba, w, h, bX, 5, 32, 7, '#0f172a', 240);
  fillRect(rgba, w, h, bX + 3, 6, 26, 5, beaconCol, 255);

  if (doorOpenAmount > 0.04) {
    const maxW = 54;
    const openW = Math.max(6, Math.round(maxW * doorOpenAmount));
    const glowCol = doorMode === 'in' ? '#34d399' : '#38bdf8';
    const alpha = Math.round(135 + 95 * doorOpenAmount);
    fillRect(rgba, w, h, doorLeft, 18, openW, 158, '#e0f2fe', Math.round(alpha * 0.45));
    fillRect(rgba, w, h, doorLeft, 18, 4, 158, glowCol, 220);
    const panelX = doorLeft + openW;
    if (panelX < doorRight) {
      fillRect(rgba, w, h, panelX, 18, doorRight - panelX, 158, '#64748b', 165);
      fillRect(rgba, w, h, panelX, 18, 3, 158, '#94a3b8', 225);
    }
  }
}

function drawCameraScrollbar(rgba, w, h, camX, maxCamX, mode) {
  const trackW = 76;
  const trackX = Math.round((w - trackW) / 2);
  const trackY = h - 8;
  drawRoundedRect(rgba, w, h, trackX, trackY, trackW, 4, 2, '#0f172a', 195, '#334155', 1);

  const thumbW = 42;
  const span = trackW - thumbW;
  const ratio = maxCamX > 0 ? Math.max(0, Math.min(1, camX / maxCamX)) : 0;
  const thumbX = trackX + Math.round(ratio * span);
  let thumbCol = '#94a3b8';
  if (mode === 'tracking') thumbCol = '#38bdf8';
  else if (mode === 'manual') thumbCol = '#fbbf24';
  drawRoundedRect(rgba, w, h, thumbX, trackY + 1, thumbW, 2, 1, thumbCol, 235);
}

/**
 * Render the 458x196 Break Room (Lounge) viewport PNG + dataUrl.
 * @param {object} snapshot
 * @param {number} [frameIndex=0]
 * @returns {{ pngBuffer: Buffer, dataUrl: string, animated: boolean }|null}
 */
export function renderLoungePng(snapshot, frameIndex = 0) {
  const bgInfo = getLoungeBgInfo();
  if (!bgInfo) return null;

  const { rgba: bgRgba, width: bgW, height: bgH } = bgInfo;
  const w = BANNER_WIDTH;
  const h = BANNER_HEIGHT;
  const frame = ((Math.trunc(Number(frameIndex) || 0) % 8) + 8) % 8;

  const loungeState = snapshot?.lounge || null;
  const counts = snapshot?.counts || { total: 0, working: 0, approval: 0, done: 0, error: 0 };
  const urgent = snapshot?.urgentApproval || null;
  const page = Number.isFinite(Number(snapshot?.page)) ? Math.max(0, Math.trunc(Number(snapshot.page))) : 0;
  const totalPages = Number.isFinite(Number(snapshot?.totalPages))
    ? Math.max(1, Math.trunc(Number(snapshot.totalPages)))
    : 1;

  const maxCam = Math.max(0, bgW - w);
  const camX = Math.max(0, Math.min(maxCam, Math.round(loungeState?.camera?.x || 0)));
  const camMode = loungeState?.camera?.mode || 'patrol';
  const camMoving = Boolean(loungeState?.camera?.isMoving);

  const employees = Array.isArray(loungeState?.employees) && loungeState.employees.length > 0
    ? loungeState.employees
    : LOUNGE_SPOTS.map((spot) => ({
        slotIndex: spot.slot,
        personaId: spot.slot % CANONICAL_DESK_PERSONAS.length,
        avatarId: spot.slot % CANONICAL_DESK_PERSONAS.length,
        phase: 'in_lounge',
        presentInLounge: true,
        activity: spot.activity,
        x: spot.x,
        y: spot.y,
        facing: spot.defaultFacing,
        walkStep: 0,
      }));

  const isSteady = !loungeState?.hasTransitioning && !camMoving;
  const presentMask = employees.reduce((acc, e) => acc | (e.presentInLounge ? 1 << e.slotIndex : 0), 0);
  const urgentKey = urgent ? `${urgent.slotIndex}:${urgent.toolBadge || ''}:${urgent.displayName || ''}` : '';
  const cacheKey = isSteady
    ? `lounge|${camX}|${camMode}|${presentMask}|${page}/${totalPages}|${counts.working},${counts.approval},${counts.done},${counts.error}|${urgentKey}|${frame}`
    : null;

  if (cacheKey) {
    const cached = loungeCache.get(cacheKey);
    if (cached) return cached;
  }

  const rgba = new Uint8Array(w * h * 4);
  copyViewportSlice(rgba, bgRgba, bgW, bgH, camX, w, h);

  const activeSet = new Set(employees.filter((e) => e.presentInLounge).map((e) => e.slotIndex));

  drawLoungeEnvironmentFx(rgba, w, h, frame, activeSet, camX);
  drawSlidingGlassDoor(rgba, w, h, loungeState, counts, frame, camX);
  drawOfficeCat(rgba, w, h, frame, activeSet.has(7), camX);

  const visibleEmployees = employees
    .filter((e) => e.presentInLounge)
    .sort((a, b) => a.y - b.y || a.slotIndex - b.slotIndex);

  for (const emp of visibleEmployees) {
    drawMiniEmployee(rgba, w, h, emp, frame, camX);
  }

  // Top-right status counter pill
  const workCount = counts.working + counts.approval + counts.done + counts.error;
  const pillText = totalPages > 1
    ? `${workCount}/10 P${page + 1}`
    : (counts.approval > 0 ? `WAIT ${counts.approval}` : `${workCount}/10 WORK`);
  const pillBg = counts.approval > 0 ? APPROVAL_BG_RAMP[frame] : '#0b1017';
  const pillBorder = counts.approval > 0 ? APPROVAL_BORDER_RAMP[frame] : '#334155';
  const pillFg = counts.approval > 0 ? '#fef08a' : (workCount > 0 ? '#7dd3fc' : '#cbd5e1');
  const pillW = Math.max(84, pillText.length * 10 + 18);
  const pillX = w - 8 - pillW;
  drawRoundedRect(rgba, w, h, pillX, 6, pillW, 20, 6, pillBg, 215, pillBorder, 1.5);
  drawBitmapText(rgba, w, h, pillText, pillX + pillW / 2, 12, 1, pillFg, 'center');

  // Urgent Approval bottom alert banner OR subtle camera scrollbar pill
  if (urgent || counts.approval > 0) {
    const calloutBg = APPROVAL_BG_RAMP[frame];
    const calloutStroke = APPROVAL_ACCENT_RAMP[frame];
    drawRoundedRect(rgba, w, h, 8, 160, 442, 30, 7, calloutBg, 240, calloutStroke, 2);
    drawAlertTriangle(rgba, w, h, 14, 161, 2, frame);
    const deskNum = Number.isFinite(Number(urgent?.slotIndex)) ? Number(urgent.slotIndex) + 1 : 1;
    const toolTag = urgent?.toolBadge ? `[${truncateLabel(urgent.toolBadge, 5).toUpperCase()}] ` : '';
    const srcBadge = getSourceBadge(urgent?.source);
    const srcTag = srcBadge ? `${srcBadge.label} ` : '';
    const agentName = truncateLabel(urgent?.displayName || urgent?.role || 'AGENT', 12);
    const alertLine = `DESK ${deskNum}: ${srcTag}${toolTag}${agentName}`;
    drawBitmapText(rgba, w, h, alertLine, 54, 169, 2, '#ffffff', 'left');
    drawRoundedRect(rgba, w, h, 0, 0, w, h, 10, null, 0, APPROVAL_BORDER_RAMP[frame], 3);
  } else {
    if (bgW > w) {
      drawCameraScrollbar(rgba, w, h, camX, maxCam || MAX_CAM_X, camMode);
    }
    drawRoundedRect(rgba, w, h, 0, 0, w, h, 10, null, 0, '#273244', 2);
  }

  const pngBuffer = encodeRgbaToPng(rgba, w, h);
  const result = {
    pngBuffer,
    dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
    animated: true,
  };

  if (cacheKey) {
    loungeCache.set(cacheKey, result);
  }
  return result;
}
