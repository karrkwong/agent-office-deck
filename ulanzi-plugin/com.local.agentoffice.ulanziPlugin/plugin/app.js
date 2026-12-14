import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import UlanziApi from './plugin-common-node/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveSharedModule(relPath) {
  const bundled = path.resolve(__dirname, '..', 'bundle', relPath);
  if (fs.existsSync(bundled)) {
    return bundled;
  }
  return path.resolve(__dirname, '..', '..', '..', relPath);
}

const [
  { createOfficeHub },
  protocolMod,
  { renderDeskSvg },
  {
    renderBannerSvg,
    renderActionKeySvg,
    renderPageKeySvg,
    renderPageKnobSvg,
    renderFilterKnobSvg,
  },
  { renderUsageTileSvg },
] = await Promise.all([
  import(pathToFileURL(resolveSharedModule('core/hub-server.mjs')).href),
  import(pathToFileURL(resolveSharedModule('core/protocol.mjs')).href),
  import(pathToFileURL(resolveSharedModule('renderer/desk-renderer.mjs')).href),
  import(pathToFileURL(resolveSharedModule('renderer/banner-renderer.mjs')).href),
  import(pathToFileURL(resolveSharedModule('renderer/usage-renderer.mjs')).href),
]);

const HUB_BASE_URL = protocolMod.HUB_BASE_URL || 'http://127.0.0.1:3916';
const DESKS_PER_PAGE = protocolMod.DESKS_PER_PAGE || 10;

const PLUGIN_UUID = 'com.local.agentoffice.plugin';
const ACTION_DESK = 'com.local.agentoffice.plugin.desk';
const ACTION_ACTION = 'com.local.agentoffice.plugin.action';
const ACTION_BANNER = 'com.local.agentoffice.plugin.banner';
const ACTION_PAGE = 'com.local.agentoffice.plugin.page';
const ACTION_USAGE = 'com.local.agentoffice.plugin.usage';
const ACTION_PAGE_KNOB = 'com.local.agentoffice.plugin.pageknob';
const ACTION_FILTER_KNOB = 'com.local.agentoffice.plugin.filterknob';

const KEY_TO_SLOT = Object.freeze({
  '0_0': 0,
  '1_0': 1,
  '2_0': 2,
  '3_0': 3,
  '4_0': 4,
  '0_1': 5,
  '1_1': 6,
  '2_1': 7,
  '3_1': 8,
  '4_1': 9,
});

const ENCODER_KEYS = new Set(['2_3', '3_3', '4_3']);
const STATE_TICK_MS = 500;
const DEFAULT_ANIM_FPS = 10;
const USB_UNITS_PER_SEC = 8.0;
const MAX_USB_BURST_UNITS = 4.0;
const MAX_PUSHES_PER_PASS = 2;
const DISCRETE_COALESCE_MS = 80;
const RENDER_COALESCE_MS = 45;

const $UD = new UlanziApi();
const INSTANCES = new Map();

let isConnected = false;
let frameIndex = 0;
let anyVisibleAnimated = false;
let renderCoalesceTimer = null;
let animTimer = null;
let currentAnimFps = 0;
let usbBudgetTokens = MAX_USB_BURST_UNITS;
let lastBudgetRefillAt = Date.now();

function log(...args) {
  console.log('[agent-office]', ...args);
}

function decodeContextSafe(context) {
  try {
    return $UD.decodeContext(context) || {};
  } catch {
    return {};
  }
}

function focusMacApp(appName) {
  if (process.platform !== 'darwin') return;
  const target = String(appName || '').trim();
  if (!target) return;
  execFile('open', ['-a', target], (err) => {
    if (err) {
      log('focusMacApp failed:', target, err.message);
    }
  });
}

function openWebConsole() {
  if (process.platform !== 'darwin') return;
  execFile('open', [HUB_BASE_URL], (err) => {
    if (err) {
      log('openWebConsole failed:', err.message);
    }
  });
}

function resolveDeskSlot(settings, key) {
  const rawSlot = settings?.slot;
  if (rawSlot !== undefined && rawSlot !== null && rawSlot !== '') {
    const parsed = Number(rawSlot);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed < DESKS_PER_PAGE) {
      return parsed;
    }
  }
  return KEY_TO_SLOT[key] ?? 0;
}

function resolvePageDirection(settings, key) {
  if (settings?.direction === 'prev' || settings?.direction === 'next') {
    return settings.direction;
  }
  if (key === '1_3') return 'next';
  if (key === '0_3') return 'prev';
  return 'prev';
}

function resolveUsageSlot(settings, key) {
  if (settings?.slot === 'secondary' || settings?.slot === 'primary') {
    return settings.slot;
  }
  if (key === '1_2') return 'secondary';
  return 'primary';
}

function isEncoderInstance(actionUuid, key) {
  return (
    actionUuid === ACTION_PAGE_KNOB ||
    actionUuid === ACTION_FILTER_KNOB ||
    ENCODER_KEYS.has(key)
  );
}

const hub = createOfficeHub({
  renderers: {
    renderDeskSvg,
    renderBannerSvg,
    renderActionKeySvg,
    renderPageKeySvg,
    renderPageKnobSvg,
    renderFilterKnobSvg,
    renderUsageTileSvg,
  },
  focusApp: focusMacApp,
  openConsole: openWebConsole,
  autoTickMs: 0,
  onUpdate: () => {
    scheduleRender(false);
  },
});

function renderPayloadForInstance(inst, snapshot, frame) {
  switch (inst.actionUuid) {
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const deskSlot = snapshot?.desks?.[slotIdx] || {
        slotIndex: slotIdx,
        occupied: false,
        status: 'idle',
      };
      const res = renderDeskSvg(deskSlot, frame);
      return { dataUrl: res.dataUrl, text: '', animated: Boolean(res.animated) };
    }
    case ACTION_BANNER: {
      const res = renderBannerSvg(snapshot, frame);
      return { dataUrl: res.dataUrl, text: '', animated: Boolean(res.animated) };
    }
    case ACTION_ACTION: {
      const res = renderActionKeySvg(snapshot, frame);
      return { dataUrl: res.dataUrl, text: '', animated: Boolean(res.animated) };
    }
    case ACTION_PAGE: {
      const dir = resolvePageDirection(inst.settings, inst.key);
      const res = renderPageKeySvg(dir, snapshot, frame);
      return { dataUrl: res.dataUrl, text: '', animated: Boolean(res.animated) };
    }
    case ACTION_USAGE: {
      const slot = resolveUsageSlot(inst.settings, inst.key);
      const res = renderUsageTileSvg(snapshot?.usage, slot);
      return { dataUrl: res.dataUrl, text: '', animated: false };
    }
    case ACTION_PAGE_KNOB: {
      const res = renderPageKnobSvg(snapshot);
      return { dataUrl: res.dataUrl, text: res.text || '', animated: false };
    }
    case ACTION_FILTER_KNOB: {
      const res = renderFilterKnobSvg(snapshot);
      return { dataUrl: res.dataUrl, text: res.text || '', animated: false };
    }
    default:
      return null;
  }
}

function computeDiscreteStateKey(inst, snapshot) {
  switch (inst.actionUuid) {
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const d = snapshot?.desks?.[slotIdx] || {};
      const vo = d.visitOverlay;
      const pb = d.passByOverlay;
      return [
        slotIdx,
        d.occupied ? 1 : 0,
        d.status || 'idle',
        d.displayName || '',
        d.swarmRole || '',
        d.avatarId ?? 0,
        d.transition?.phase || '',
        vo?.role || '',
        vo?.targetSlot ?? '',
        pb ? 1 : 0,
      ].join('|');
    }
    case ACTION_BANNER: {
      const c = snapshot?.counts || {};
      const l = snapshot?.lounge || null;
      const u = snapshot?.urgentApproval || null;
      const uKey = u ? `${u.slotIndex}:${u.toolBadge || ''}:${u.displayName || ''}` : '';
      return `${c.working || 0},${c.approval || 0},${c.done || 0},${c.error || 0}|${snapshot?.page ?? 0}/${snapshot?.totalPages ?? 1}|${snapshot?.filter || 'all'}|${l?.loungeCount ?? ''}|${l?.camera?.mode || ''}|${uKey}`;
    }
    case ACTION_ACTION: {
      const c = snapshot?.counts || {};
      return `${c.approval || 0},${c.done || 0}`;
    }
    case ACTION_PAGE: {
      const dir = resolvePageDirection(inst.settings, inst.key);
      const hasOff = Boolean(snapshot?.hasApprovalOffPage?.[dir]);
      return `${dir}|${hasOff ? 1 : 0}|${snapshot?.page ?? 0}/${snapshot?.totalPages ?? 1}`;
    }
    case ACTION_USAGE: {
      const slot = resolveUsageSlot(inst.settings, inst.key);
      const u = snapshot?.usage || {};
      const active = u.active || {};
      const m = (slot === 'secondary' ? active.secondary : active.primary) || {};
      return `${slot}|${u.selectionMode || 'auto'}|${u.activeProvider || ''}|${m.title || ''}|${m.valueText || ''}|${m.pct ?? ''}|${m.subLeft || ''}|${m.subRight || ''}|${active.stale ? 1 : 0}`;
    }
    case ACTION_PAGE_KNOB:
      return `${snapshot?.page ?? 0}/${snapshot?.totalPages ?? 1}`;
    case ACTION_FILTER_KNOB:
      return `${snapshot?.filter || 'all'}`;
    default:
      return '';
  }
}

function resolveMinPushIntervalMs(inst, snapshot) {
  const userMinMs = Math.round(1000 / resolveAnimationFps());
  switch (inst.actionUuid) {
    case ACTION_BANNER: {
      const base = (snapshot?.lounge?.hasTransitioning || snapshot?.lounge?.camera?.isMoving) ? 300 : 480;
      return Math.max(base, userMinMs);
    }
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const d = snapshot?.desks?.[slotIdx];
      const tPhase = d?.transition?.phase || '';
      if (d?.visitOverlay || d?.passByOverlay || tPhase === 'entering' || tPhase === 'leaving') {
        return Math.max(180, userMinMs);
      }
      if (d && (d.status === 'working' || d.status === 'approval' || d.status === 'error' || tPhase === 'incoming')) {
        return Math.max(250, userMinMs);
      }
      if (d && d.status === 'done') {
        return Math.max(360, userMinMs);
      }
      return 0;
    }
    case ACTION_ACTION:
      return (snapshot?.counts?.approval || 0) > 0 ? Math.max(280, userMinMs) : 0;
    case ACTION_PAGE: {
      const dir = resolvePageDirection(inst.settings, inst.key);
      return snapshot?.hasApprovalOffPage?.[dir] ? Math.max(280, userMinMs) : 0;
    }
    default:
      return 0;
  }
}

function resolveUsbUnitCost(inst) {
  return inst.actionUuid === ACTION_BANNER ? 2.5 : 1.0;
}

function isInstanceAnimatedExpected(inst, snapshot) {
  if (!inst || !inst.active) return false;
  switch (inst.actionUuid) {
    case ACTION_BANNER:
      return true;
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const d = snapshot?.desks?.[slotIdx];
      if (!d) return Boolean(inst.lastAnimated);
      const tPhase = d.transition?.phase || '';
      if (d.visitOverlay || d.passByOverlay) return true;
      if (tPhase === 'incoming' || tPhase === 'entering' || tPhase === 'leaving') return true;
      return Boolean(d.occupied && d.status && d.status !== 'idle');
    }
    case ACTION_ACTION:
      return (snapshot?.counts?.approval || 0) > 0;
    case ACTION_PAGE: {
      const dir = resolvePageDirection(inst.settings, inst.key);
      return Boolean(snapshot?.hasApprovalOffPage?.[dir]);
    }
    default:
      return false;
  }
}

function resolveInstancePriority(inst, snapshot, discreteChanged) {
  const c = snapshot?.counts || {};
  if (inst.actionUuid === ACTION_DESK) {
    const slotIdx = resolveDeskSlot(inst.settings, inst.key);
    const d = snapshot?.desks?.[slotIdx];
    const tPhase = d?.transition?.phase || '';
    if (discreteChanged) {
      return (d?.status === 'approval' || d?.status === 'error') ? 0 : 1;
    }
    if (d?.visitOverlay || d?.passByOverlay || tPhase === 'entering' || tPhase === 'leaving') {
      return 2;
    }
    if (d && (d.status === 'working' || d.status === 'approval' || d.status === 'error' || tPhase === 'incoming')) {
      return 3;
    }
    return 4;
  }
  if (discreteChanged) {
    if ((c.approval || 0) > 0 || (c.error || 0) > 0) return 0;
    return 1;
  }
  if (inst.actionUuid === ACTION_BANNER) return 5;
  return 3;
}

function refillUsbBudget(now) {
  const dtMs = Math.max(0, Math.min(2000, now - lastBudgetRefillAt));
  lastBudgetRefillAt = now;
  usbBudgetTokens = Math.min(MAX_USB_BURST_UNITS, usbBudgetTokens + (dtMs / 1000) * USB_UNITS_PER_SEC);
}

function renderAndPushInstance(inst, snapshot, discreteKey, now, cost = 0) {
  const rendered = renderPayloadForInstance(inst, snapshot, inst.animFrame);
  if (!rendered || !rendered.dataUrl) {
    return { animated: false, sent: false };
  }

  const text = inst.isEncoder ? rendered.text || '' : '';
  const cacheKey = `${rendered.dataUrl}|${text}`;
  const animated = Boolean(rendered.animated);

  if (isConnected) {
    const needsWire = inst.lastRenderKey !== cacheKey;
    inst.lastSentAt = now;
    inst.lastStateKey = discreteKey;
    inst.lastAnimated = animated;
    if (needsWire) {
      inst.lastRenderKey = cacheKey;
      usbBudgetTokens = Math.max(-1.0, usbBudgetTokens - cost);
      $UD.setBaseDataIcon(inst.context, rendered.dataUrl, text);
      return { animated, sent: true };
    }
  }
  return { animated, sent: false };
}

function renderInstance(inst, snapshot, force = false) {
  if (!inst || !inst.active) return false;
  const now = Date.now();
  refillUsbBudget(now);

  const discreteKey = computeDiscreteStateKey(inst, snapshot);
  const minIntervalMs = resolveMinPushIntervalMs(inst, snapshot);
  const discreteChanged = discreteKey !== inst.lastStateKey;

  if (!force) {
    const sinceSent = now - inst.lastSentAt;
    const isDueDiscrete = discreteChanged && sinceSent >= DISCRETE_COALESCE_MS;
    const isDueAnim = inst.lastAnimated && sinceSent >= minIntervalMs;
    if (!isDueDiscrete && !isDueAnim) {
      return isInstanceAnimatedExpected(inst, snapshot);
    }
    if (isDueAnim && !discreteChanged) {
      inst.animFrame = (inst.animFrame + 1) & 0x7fffffff;
    } else if (discreteChanged && !inst.lastAnimated) {
      inst.animFrame = 0;
    }
  } else if (discreteChanged && !inst.lastAnimated) {
    inst.animFrame = 0;
  }

  const buffered = $UD?.websocket?.bufferedAmount || 0;
  if (!force && buffered > 128 * 1024) {
    return isInstanceAnimatedExpected(inst, snapshot);
  }

  const res = renderAndPushInstance(inst, snapshot, discreteKey, now, force ? 0 : resolveUsbUnitCost(inst));
  return res.animated;
}

function renderAllInstances(force = false) {
  const snapshot = hub.getSnapshot();
  const now = Date.now();
  refillUsbBudget(now);

  if (force) {
    let animated = false;
    for (const inst of INSTANCES.values()) {
      if (!inst || !inst.active) continue;
      const discreteKey = computeDiscreteStateKey(inst, snapshot);
      if (discreteKey !== inst.lastStateKey && !inst.lastAnimated) {
        inst.animFrame = 0;
      }
      const res = renderAndPushInstance(inst, snapshot, discreteKey, now, 0);
      if (res.animated || isInstanceAnimatedExpected(inst, snapshot)) {
        animated = true;
      }
    }
    anyVisibleAnimated = animated;
    return;
  }

  const buffered = $UD?.websocket?.bufferedAmount || 0;
  const socketBacklogged = buffered > 128 * 1024;

  let animated = false;
  let deferredDiscreteMs = null;
  const candidates = [];

  for (const inst of INSTANCES.values()) {
    if (!inst || !inst.active) continue;
    const expectedAnim = isInstanceAnimatedExpected(inst, snapshot);
    if (expectedAnim) animated = true;

    const discreteKey = computeDiscreteStateKey(inst, snapshot);
    const discreteChanged = discreteKey !== inst.lastStateKey;
    const minIntervalMs = resolveMinPushIntervalMs(inst, snapshot);
    const sinceSent = now - inst.lastSentAt;

    const isDueDiscrete = discreteChanged && sinceSent >= DISCRETE_COALESCE_MS;
    const isDueAnim = inst.lastAnimated && sinceSent >= minIntervalMs;

    if (discreteChanged && !isDueDiscrete) {
      const wait = Math.max(15, DISCRETE_COALESCE_MS - sinceSent);
      deferredDiscreteMs = deferredDiscreteMs === null ? wait : Math.min(deferredDiscreteMs, wait);
      continue;
    }

    if (!isDueDiscrete && !isDueAnim) continue;

    const tier = resolveInstancePriority(inst, snapshot, discreteChanged);
    candidates.push({
      inst,
      discreteKey,
      discreteChanged,
      isDueAnim,
      tier,
      lastSentAt: inst.lastSentAt || 0,
      cost: resolveUsbUnitCost(inst),
    });
  }

  if (!socketBacklogged && candidates.length > 0) {
    candidates.sort((a, b) => (a.tier - b.tier) || (a.lastSentAt - b.lastSentAt));

    let pushedCount = 0;
    let hasDeferredReady = false;
    for (const c of candidates) {
      if (pushedCount >= MAX_PUSHES_PER_PASS) {
        hasDeferredReady = true;
        break;
      }
      const allowUrgentBorrow = c.tier === 0 && usbBudgetTokens > -1.0;
      if (!allowUrgentBorrow && usbBudgetTokens < c.cost) {
        hasDeferredReady = true;
        continue;
      }

      if (c.discreteChanged && !c.inst.lastAnimated) {
        c.inst.animFrame = 0;
      } else if (c.isDueAnim) {
        c.inst.animFrame = (c.inst.animFrame + 1) & 0x7fffffff;
      }

      const res = renderAndPushInstance(c.inst, snapshot, c.discreteKey, now, c.cost);
      if (res.animated) animated = true;
      if (res.sent) {
        pushedCount += 1;
      }
    }

    if (hasDeferredReady && !animated) {
      const waitMs = Math.max(40, Math.round(1000 / USB_UNITS_PER_SEC));
      deferredDiscreteMs = deferredDiscreteMs === null ? waitMs : Math.min(deferredDiscreteMs, waitMs);
    }
  }

  anyVisibleAnimated = animated;
  if (deferredDiscreteMs !== null) {
    scheduleRender(false, deferredDiscreteMs);
  }
}

function resolveAnimationFps() {
  const raw = Number(hub.getConfig()?.animationFps);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_ANIM_FPS;
  return Math.max(1, Math.min(15, Math.floor(raw)));
}

function syncAnimationTimer() {
  const targetFps = resolveAnimationFps();
  if (animTimer && targetFps === currentAnimFps) return;
  if (animTimer) {
    clearInterval(animTimer);
    animTimer = null;
  }
  currentAnimFps = targetFps;
  const intervalMs = Math.max(100, Math.round(1000 / Math.min(targetFps, 10)));
  animTimer = setInterval(() => {
    try {
      const loungeStep = typeof hub.stepLounge === 'function' ? hub.stepLounge(Date.now()) : null;
      if (anyVisibleAnimated || loungeStep?.changed || loungeStep?.hasTransitioning) {
        frameIndex = (frameIndex + 1) & 0x7fffffff;
        renderAllInstances(false);
      }
    } catch (err) {
      log('anim tick error:', err?.message || err);
    }
  }, intervalMs);
  log(`animation loop set to ${targetFps} fps (${intervalMs}ms)`);
}

function scheduleRender(force = false, delayMs = RENDER_COALESCE_MS) {
  syncAnimationTimer();
  if (force) {
    if (renderCoalesceTimer) {
      clearTimeout(renderCoalesceTimer);
      renderCoalesceTimer = null;
    }
    renderAllInstances(true);
    return;
  }
  if (renderCoalesceTimer) return;
  const wait = Math.max(10, Math.trunc(Number(delayMs) || RENDER_COALESCE_MS));
  renderCoalesceTimer = setTimeout(() => {
    renderCoalesceTimer = null;
    try {
      renderAllInstances(false);
    } catch (err) {
      log('render error:', err?.message || err);
    }
  }, wait);
}

function ensureInstance(context, settings = {}) {
  const decoded = decodeContextSafe(context);
  const actionUuid = decoded.uuid || ACTION_DESK;
  const key = decoded.key || '';
  const encoder = isEncoderInstance(actionUuid, key);

  let inst = INSTANCES.get(context);
  if (!inst) {
    inst = {
      context,
      actionUuid,
      key,
      isEncoder: encoder,
      settings: { ...(settings || {}) },
      active: true,
      lastRenderKey: null,
      lastSentAt: 0,
      lastStateKey: null,
      lastAnimated: false,
      animFrame: 0,
    };
    INSTANCES.set(context, inst);
  } else {
    inst.actionUuid = actionUuid;
    inst.key = key;
    inst.isEncoder = encoder;
    inst.settings = { ...inst.settings, ...(settings || {}) };
  }

  const animated = renderInstance(inst, hub.getSnapshot(), true);
  if (animated) {
    anyVisibleAnimated = true;
  }
  return inst;
}

async function handleRun(msg) {
  const inst = INSTANCES.get(msg.context) || ensureInstance(msg.context, msg.param || {});
  switch (inst.actionUuid) {
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      await Promise.resolve(hub.pressDesk(slotIdx));
      break;
    }
    case ACTION_ACTION: {
      await Promise.resolve(hub.pressAction());
      break;
    }
    case ACTION_BANNER: {
      await Promise.resolve(hub.cycleLoungeCamera());
      break;
    }
    case ACTION_PAGE: {
      const dir = resolvePageDirection(inst.settings, inst.key);
      await Promise.resolve(hub.stepPage(dir === 'next' ? 1 : -1));
      break;
    }
    case ACTION_USAGE: {
      await Promise.resolve(hub.cycleUsageProvider(1));
      break;
    }
    case ACTION_PAGE_KNOB: {
      openWebConsole();
      break;
    }
    case ACTION_FILTER_KNOB: {
      await Promise.resolve(hub.cycleFilter(1));
      break;
    }
    default:
      break;
  }
  renderAllInstances(false);
}

async function handleDialDown(msg) {
  const inst = INSTANCES.get(msg.context) || ensureInstance(msg.context, msg.param || {});
  if (inst.actionUuid === ACTION_PAGE_KNOB) {
    openWebConsole();
  } else if (inst.actionUuid === ACTION_FILTER_KNOB) {
    await Promise.resolve(hub.cycleFilter(1));
    renderAllInstances(false);
  }
}

async function handleDialRotate(msg, delta) {
  const inst = INSTANCES.get(msg.context) || ensureInstance(msg.context, msg.param || {});
  if (inst.actionUuid === ACTION_PAGE_KNOB) {
    await Promise.resolve(hub.stepPage(delta));
    renderAllInstances(false);
  } else if (inst.actionUuid === ACTION_FILTER_KNOB) {
    await Promise.resolve(hub.cycleFilter(delta));
    renderAllInstances(false);
  }
}

try {
  await hub.start();
  log(`hub listening on ${HUB_BASE_URL}`);
} catch (err) {
  log('hub.start failed (continuing in bridge mode):', err?.message || err);
}

$UD.connect(PLUGIN_UUID);

let disconnectExitTimer = null;

$UD.onConnected(() => {
  isConnected = true;
  if (disconnectExitTimer) {
    clearTimeout(disconnectExitTimer);
    disconnectExitTimer = null;
  }
  log('connected v1.1.0');
  syncAnimationTimer();
  renderAllInstances(true);
});

syncAnimationTimer();

setInterval(() => {
  try {
    const changed = hub.tick();
    if (!changed) {
      // Refresh if animationFps changed via external config update
      syncAnimationTimer();
    }
  } catch (err) {
    log('state tick error:', err?.message || err);
  }
}, STATE_TICK_MS);

$UD.onAdd((msg) => {
  log('add', msg.context);
  ensureInstance(msg.context, msg.param || {});
});

$UD.onParamFromApp((msg) => {
  log('paramFromApp', msg.context);
  ensureInstance(msg.context, msg.param || {});
});

$UD.onParamFromPlugin((msg) => {
  log('paramFromPlugin', msg.context);
  ensureInstance(msg.context, msg.param || {});
});

$UD.onDidReceiveSettings((msg) => {
  const settings = msg.settings || msg.param || {};
  log('didReceiveSettings', msg.context);
  ensureInstance(msg.context, settings);
});

$UD.onRun((msg) => {
  handleRun(msg).catch((err) => log('onRun error:', err?.message || err));
});

$UD.onDialDown((msg) => {
  handleDialDown(msg).catch((err) => log('onDialDown error:', err?.message || err));
});

$UD.onDialRotateRight((msg) => {
  handleDialRotate(msg, 1).catch((err) => log('onDialRotateRight error:', err?.message || err));
});

$UD.onDialRotateLeft((msg) => {
  handleDialRotate(msg, -1).catch((err) => log('onDialRotateLeft error:', err?.message || err));
});

$UD.onSetActive((msg) => {
  const inst = INSTANCES.get(msg.context);
  if (!inst) return;
  inst.active = Boolean(msg.active);
  if (inst.active) {
    const animated = renderInstance(inst, hub.getSnapshot(), true);
    if (animated) {
      anyVisibleAnimated = true;
    }
  }
});

$UD.onClear((msg) => {
  if (!Array.isArray(msg.param)) return;
  for (const item of msg.param) {
    const ctx = item.context;
    if (INSTANCES.delete(ctx)) {
      log('clear', ctx);
    }
  }
});

$UD.onError((err) => log('socket error', err));
$UD.onClose(() => {
  isConnected = false;
  log('socket closed');
  if (disconnectExitTimer) {
    clearTimeout(disconnectExitTimer);
  }
  disconnectExitTimer = setTimeout(() => {
    if (!isConnected) {
      log('host disconnected; exiting cleanly');
      Promise.resolve(hub.stop()).finally(() => process.exit(0));
    }
  }, 3000);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    Promise.resolve(hub.stop()).finally(() => process.exit(0));
  });
}
