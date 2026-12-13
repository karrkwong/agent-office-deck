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
] = await Promise.all([
  import(pathToFileURL(resolveSharedModule('core/hub-server.mjs')).href),
  import(pathToFileURL(resolveSharedModule('core/protocol.mjs')).href),
  import(pathToFileURL(resolveSharedModule('renderer/desk-renderer.mjs')).href),
  import(pathToFileURL(resolveSharedModule('renderer/banner-renderer.mjs')).href),
]);

const HUB_BASE_URL = protocolMod.HUB_BASE_URL || 'http://127.0.0.1:3916';
const DESKS_PER_PAGE = protocolMod.DESKS_PER_PAGE || 10;

const PLUGIN_UUID = 'com.local.agentoffice.plugin';
const ACTION_DESK = 'com.local.agentoffice.plugin.desk';
const ACTION_ACTION = 'com.local.agentoffice.plugin.action';
const ACTION_BANNER = 'com.local.agentoffice.plugin.banner';
const ACTION_PAGE = 'com.local.agentoffice.plugin.page';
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

const $UD = new UlanziApi();
const INSTANCES = new Map();

let isConnected = false;
let frameIndex = 0;
let anyVisibleAnimated = false;
let renderScheduled = false;
let animTimer = null;
let currentAnimFps = 0;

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
  const target = String(appName || '').trim();
  if (!target) return;
  execFile('open', ['-a', target], (err) => {
    if (err) {
      log('focusMacApp failed:', target, err.message);
    }
  });
}

function openWebConsole() {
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

function computeStructuralKey(inst, snapshot) {
  switch (inst.actionUuid) {
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const d = snapshot?.desks?.[slotIdx] || {};
      const vo = d.visitOverlay;
      const voKey = vo ? `${vo.role}|${Math.floor((vo.progress || 0) * 16)}|${vo.targetSlot ?? ''}` : '';
      return `${slotIdx}|${d.occupied ? 1 : 0}|${d.status || 'idle'}|${d.displayName || ''}|${d.toolBadge || ''}|${d.avatarId ?? 0}|${d.transition?.phase || ''}|${voKey}`;
    }
    case ACTION_BANNER: {
      const c = snapshot?.counts || {};
      const l = snapshot?.lounge || null;
      const u = snapshot?.urgentApproval || null;
      const uKey = u ? `${u.slotIndex}:${u.toolBadge || ''}:${u.displayName || ''}` : '';
      return `${c.working || 0},${c.approval || 0},${c.done || 0},${c.error || 0}|${snapshot?.page ?? 0}/${snapshot?.totalPages ?? 1}|${snapshot?.filter || 'all'}|${l?.hasTransitioning ? 1 : 0}|${l?.loungeCount ?? ''}|${Math.round((l?.camera?.x || 0) / 4)}|${l?.camera?.mode || ''}|${uKey}`;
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
      const base = (snapshot?.lounge?.hasTransitioning || snapshot?.lounge?.camera?.isMoving) ? 145 : 240;
      return Math.max(base, userMinMs);
    }
    case ACTION_DESK: {
      const slotIdx = resolveDeskSlot(inst.settings, inst.key);
      const d = snapshot?.desks?.[slotIdx];
      if (d?.visitOverlay) return Math.max(140, userMinMs);
      const tPhase = d?.transition?.phase || '';
      if (tPhase === 'entering' || tPhase === 'leaving') return Math.max(145, userMinMs);
      if (d && (d.status === 'working' || d.status === 'approval' || d.status === 'error' || tPhase === 'incoming')) {
        return Math.max(170, userMinMs);
      }
      if (d && d.status === 'done') {
        return Math.max(220, userMinMs);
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

function renderInstance(inst, snapshot, force = false) {
  if (!inst || !inst.active) return false;
  const now = Date.now();
  const structuralKey = computeStructuralKey(inst, snapshot);
  const minIntervalMs = resolveMinPushIntervalMs(inst, snapshot);
  const stateChanged = structuralKey !== inst.lastStateKey;

  if (!force && !stateChanged) {
    if (!inst.lastAnimated) return false;
    if (now - inst.lastSentAt < minIntervalMs) return true;
    inst.animFrame = (inst.animFrame + 1) & 0x7fffffff;
  } else if (stateChanged && !inst.lastAnimated) {
    inst.animFrame = 0;
  }

  const buffered = $UD?.websocket?.bufferedAmount || 0;
  if (!force && buffered > 128 * 1024) {
    return inst.lastAnimated;
  }

  const rendered = renderPayloadForInstance(inst, snapshot, inst.animFrame);
  if (!rendered || !rendered.dataUrl) return false;

  const text = inst.isEncoder ? rendered.text || '' : '';
  const cacheKey = `${rendered.dataUrl}|${text}`;
  if (isConnected) {
    if (force || stateChanged || inst.lastRenderKey !== cacheKey) {
      inst.lastRenderKey = cacheKey;
      inst.lastSentAt = now;
      inst.lastStateKey = structuralKey;
      inst.lastAnimated = Boolean(rendered.animated);
      $UD.setBaseDataIcon(inst.context, rendered.dataUrl, text);
    } else {
      inst.lastSentAt = now;
      inst.lastStateKey = structuralKey;
      inst.lastAnimated = Boolean(rendered.animated);
    }
  }
  return Boolean(rendered.animated);
}

function renderAllInstances(force = false) {
  const snapshot = hub.getSnapshot();
  let animated = false;
  for (const inst of INSTANCES.values()) {
    if (renderInstance(inst, snapshot, force)) {
      animated = true;
    }
  }
  anyVisibleAnimated = animated;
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

function scheduleRender(force = false) {
  syncAnimationTimer();
  if (force) {
    renderAllInstances(true);
    return;
  }
  if (renderScheduled) return;
  renderScheduled = true;
  queueMicrotask(() => {
    renderScheduled = false;
    try {
      renderAllInstances(false);
    } catch (err) {
      log('render error:', err?.message || err);
    }
  });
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
  log('connected v1.0.0');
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
