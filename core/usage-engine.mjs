import { execFile } from 'node:child_process';
import {
  BUILTIN_PROVIDER_ORDER,
  PROVIDER_META,
  createBuiltinUsageProviders,
} from '../adapters/usage/index.mjs';
import { clampPct, formatCountdown, isFiniteNumeric } from '../adapters/usage/helpers.mjs';

const SWITCH_HYSTERESIS_MS = 8000;
const ACTIVE_AGENT_WINDOW_MS = 30_000;
const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DEFAULT_FRONTMOST_INTERVAL_MS = 2500;
const DEFAULT_PUSH_TTL_MS = 10 * 60_000;
const TERMINAL_CLI_MAX_AGE_MS = 24 * 3600_000;

const AGENT_STATUS_ACTIVE = new Set(['working', 'approval', 'error']);
const TERMINAL_APPS = new Set([
  'terminal',
  'iterm2',
  'iterm',
  'warp',
  'ghostty',
  'alacritty',
  'kitty',
  'wezterm',
]);

const DEFAULT_CUSTOM_ACCENT = ['#38BDF8', '#6366F1', '#A78BFA'];

function defaultDetectFrontmostApp() {
  if (process.platform !== 'darwin') return Promise.resolve('');
  return new Promise((resolve) => {
    execFile(
      'osascript',
      [
        '-e',
        'tell application "System Events" to get name of first application process whose frontmost is true',
      ],
      { timeout: 1500 },
      (err, stdout) => {
        if (err) {
          resolve('');
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

function normalizeAccent(rawAccent, fallback = DEFAULT_CUSTOM_ACCENT) {
  if (!Array.isArray(rawAccent) || rawAccent.length === 0) return [...fallback];
  const valid = rawAccent
    .map((c) => String(c || '').trim())
    .filter((c) => /^#[0-9a-fA-F]{3,8}$/.test(c))
    .slice(0, 3);
  if (valid.length === 0) return [...fallback];
  if (valid.length === 1) return [valid[0], valid[0], valid[0]];
  if (valid.length === 2) return [valid[0], valid[1], valid[1]];
  return valid;
}

function normalizeSlotMetric(rawSlot, defaults = {}) {
  const src = rawSlot && typeof rawSlot === 'object' ? rawSlot : {};
  const pct = isFiniteNumeric(src.pct) ? clampPct(src.pct) : defaults.pct ?? null;
  const title = String(src.title ?? defaults.title ?? 'METRIC').trim().toUpperCase().slice(0, 12);
  let valueText = src.valueText !== undefined ? String(src.valueText) : '';
  if (!valueText && pct !== null) {
    valueText = `${pct}%`;
  }
  if (!valueText) {
    valueText = String(defaults.valueText ?? '--');
  }
  const tone = ['quota', 'accent', 'muted'].includes(src.tone)
    ? src.tone
    : pct !== null
    ? defaults.tone || 'quota'
    : defaults.tone || 'accent';
  return {
    title,
    valueText,
    pct,
    tone,
    subLeft: String(src.subLeft ?? defaults.subLeft ?? '').trim(),
    subRight: String(src.subRight ?? defaults.subRight ?? '').trim(),
  };
}

function emptyFallbackSnapshot(providerId = 'antigravity') {
  const meta = PROVIDER_META[providerId] || {
    provider: providerId,
    label: providerId,
    badge: String(providerId).toUpperCase().slice(0, 6),
    accent: DEFAULT_CUSTOM_ACCENT,
  };
  return {
    provider: meta.provider,
    label: meta.label,
    badge: meta.badge,
    accent: [...meta.accent],
    mode: 'unavailable',
    detected: false,
    hasData: false,
    primary: {
      title: 'QUOTA',
      valueText: '--',
      pct: null,
      tone: 'muted',
      subLeft: 'Waiting',
      subRight: meta.badge,
    },
    secondary: {
      title: 'DETAILS',
      valueText: '--',
      pct: null,
      tone: 'muted',
      subLeft: 'No data',
      subRight: meta.badge,
    },
    updatedAt: 0,
    lastActivityAt: 0,
    stale: false,
    source: 'unavailable',
  };
}

export function normalizePushedUsagePayload(payload, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Usage payload must be a JSON object');
  }
  const rawProvider = String(payload.provider || payload.id || '')
    .trim()
    .toLowerCase();
  if (!rawProvider) {
    throw new Error('Missing required "provider" field');
  }

  const builtin = PROVIDER_META[rawProvider];
  const label = String(payload.label || builtin?.label || rawProvider).trim();
  const badge = String(
    payload.badge || builtin?.badge || rawProvider.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6) || 'CUSTOM'
  )
    .trim()
    .toUpperCase()
    .slice(0, 6);
  const accent = normalizeAccent(payload.accent, builtin?.accent || DEFAULT_CUSTOM_ACCENT);

  let primary;
  if (payload.primary && typeof payload.primary === 'object') {
    primary = normalizeSlotMetric(payload.primary, { title: 'QUOTA', subRight: badge });
  } else if (isFiniteNumeric(payload.remainingPct)) {
    const pct = clampPct(payload.remainingPct);
    const resetStr = payload.resetTime ? formatCountdown(payload.resetTime, nowMs) : '';
    primary = normalizeSlotMetric(
      {
        title: payload.primaryTitle || 'REMAIN',
        pct,
        valueText: `${pct}%`,
        tone: 'quota',
        subLeft: resetStr ? `↻ ${resetStr}` : payload.subLeft || 'live',
        subRight: isFiniteNumeric(payload.weeklyRemainingPct)
          ? `W ${clampPct(payload.weeklyRemainingPct)}%`
          : payload.subRight || badge,
      },
      {}
    );
  } else if (isFiniteNumeric(payload.costUsd)) {
    const c = Number(payload.costUsd);
    primary = normalizeSlotMetric({
      title: payload.primaryTitle || 'COST',
      valueText: c >= 10 ? `$${c.toFixed(1)}` : `$${c.toFixed(2)}`,
      pct: null,
      tone: 'accent',
      subLeft: payload.subLeft || 'API push',
      subRight: payload.subRight || badge,
    });
  } else if (payload.valueText !== undefined) {
    primary = normalizeSlotMetric({
      title: payload.primaryTitle || payload.title || 'USAGE',
      valueText: String(payload.valueText),
      pct: isFiniteNumeric(payload.pct) ? clampPct(payload.pct) : null,
      tone: isFiniteNumeric(payload.pct) ? 'quota' : 'accent',
      subLeft: payload.subLeft || 'live',
      subRight: payload.subRight || badge,
    });
  } else {
    throw new Error('Usage payload needs "primary", "remainingPct", "costUsd", or "valueText"');
  }

  let secondary;
  if (payload.secondary && typeof payload.secondary === 'object') {
    secondary = normalizeSlotMetric(payload.secondary, { title: 'STATUS', subRight: badge });
  } else if (isFiniteNumeric(payload.weeklyRemainingPct)) {
    const wpct = clampPct(payload.weeklyRemainingPct);
    const wreset = payload.weeklyResetTime ? formatCountdown(payload.weeklyResetTime, nowMs) : '';
    secondary = normalizeSlotMetric({
      title: 'WEEKLY',
      pct: wpct,
      valueText: `${wpct}%`,
      tone: 'quota',
      subLeft: wreset ? `↻ ${wreset}` : 'Weekly',
      subRight: primary.pct !== null ? `P ${primary.pct}%` : badge,
    });
  } else {
    secondary = normalizeSlotMetric({
      title: payload.secondaryTitle || 'SOURCE',
      valueText: payload.secondaryValueText || badge,
      pct: isFiniteNumeric(payload.secondaryPct) ? clampPct(payload.secondaryPct) : null,
      tone: 'accent',
      subLeft: payload.secondarySubLeft || 'API push',
      subRight: payload.secondarySubRight || 'live',
    });
  }

  const mode = ['quota', 'tokens', 'cost', 'cloud', 'unavailable'].includes(payload.mode)
    ? payload.mode
    : primary.pct !== null
    ? 'quota'
    : 'tokens';

  return {
    provider: rawProvider,
    label,
    badge,
    accent,
    mode,
    detected: true,
    hasData: payload.hasData !== false,
    primary,
    secondary,
    updatedAt: Number(payload.updatedAt) || nowMs,
    lastActivityAt: Number(payload.lastActivityAt) || Number(payload.updatedAt) || nowMs,
    stale: false,
    source: 'api_push',
  };
}

/**
 * Unified, auto-switching multi-platform Usage Monitor engine.
 * @param {object} [options]
 */
export function createUsageEngine(options = {}) {
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const frontmostIntervalMs = options.frontmostIntervalMs ?? DEFAULT_FRONTMOST_INTERVAL_MS;
  const pushTtlMs = options.pushTtlMs ?? DEFAULT_PUSH_TTL_MS;
  const detectFrontmostApp =
    typeof options.detectFrontmostApp === 'function'
      ? options.detectFrontmostApp
      : defaultDetectFrontmostApp;
  const enablePolling = options.enablePolling !== false;
  const enableFrontmostWatch = options.enableFrontmostWatch !== false;

  const providers = Array.isArray(options.providers)
    ? options.providers
    : createBuiltinUsageProviders(options.providerOptions);

  const polledSnapshots = new Map();
  const pushedSnapshots = new Map();
  let latestAgents = [];
  let selectionMode = 'auto';
  let pinnedProvider = null;
  let lastAutoProvider = 'antigravity';
  let frontmostApp = '';
  let frontmostProvider = null;
  let pendingHysteresis = null; // { provider, sinceMs }
  let lastResolvedSignature = '';

  let pollTimer = null;
  let frontmostTimer = null;
  let pollInFlight = null;
  let frontmostInFlight = null;

  for (const p of providers) {
    polledSnapshots.set(p.provider, emptyFallbackSnapshot(p.provider));
  }

  function pruneExpiredPushes(nowMs) {
    let removed = false;
    for (const [key, entry] of pushedSnapshots.entries()) {
      if (nowMs - entry.receivedAt > pushTtlMs) {
        pushedSnapshots.delete(key);
        removed = true;
      }
    }
    return removed;
  }

  function getMergedSnapshots(nowMs = getNow()) {
    pruneExpiredPushes(nowMs);
    const merged = new Map();
    const order = [];

    for (const id of BUILTIN_PROVIDER_ORDER) {
      if (polledSnapshots.has(id) || pushedSnapshots.has(id)) {
        order.push(id);
      }
    }
    for (const id of polledSnapshots.keys()) {
      if (!order.includes(id)) order.push(id);
    }
    for (const id of pushedSnapshots.keys()) {
      if (!order.includes(id)) order.push(id);
    }

    for (const id of order) {
      const polled = polledSnapshots.get(id);
      const pushed = pushedSnapshots.get(id)?.snapshot;
      if (pushed) {
        merged.set(id, {
          ...pushed,
          detected: true,
          stale: nowMs - pushed.updatedAt > Math.max(60_000, pushTtlMs / 2),
        });
      } else if (polled) {
        merged.set(id, polled);
      }
    }
    return { order, merged };
  }

  function mapFrontmostAppToProvider(appName, merged, nowMs) {
    const raw = String(appName || '').trim();
    if (!raw) return null;
    const low = raw.toLowerCase();

    if (low.includes('antigravity')) return 'antigravity';
    if (low === 'codex' || low.includes('codex')) return 'codex';
    if (low === 'claude' || low.includes('claude')) return 'claude-code';
    if (low.includes('trae')) return 'trae';
    if (low.includes('workbuddy') || low.includes('codebuddy')) return 'workbuddy';

    if (TERMINAL_APPS.has(low)) {
      const cliIds = ['codex', 'claude-code'];
      let bestId = null;
      let bestTs = -1;
      for (const id of cliIds) {
        const snap = merged.get(id);
        if (!snap) continue;
        const ts = Number(snap.lastActivityAt || snap.updatedAt || 0);
        if (snap.hasData && ts > 0 && nowMs - ts <= TERMINAL_CLI_MAX_AGE_MS && ts > bestTs) {
          bestTs = ts;
          bestId = id;
        }
      }
      if (bestId) return bestId;
      for (const id of cliIds) {
        const snap = merged.get(id);
        if (snap?.hasData || snap?.detected) return id;
      }
      return null;
    }

    return null;
  }

  function buildCycleList(nowMs = getNow()) {
    const { order, merged } = getMergedSnapshots(nowMs);
    const list = order.filter((id) => {
      const snap = merged.get(id);
      return snap && (snap.detected || snap.hasData);
    });
    if (list.length === 0) {
      return order.length > 0 ? [order[0]] : ['antigravity'];
    }
    return list;
  }

  function resolveAutoProvider(merged, order, nowMs) {
    const hasProvider = (id) => {
      const s = merged.get(id);
      return Boolean(s && (s.detected || s.hasData));
    };

    // 1. Check active / recently updated agents in StateEngine
    const activeByProvider = new Map();
    const recentByProvider = new Map();

    for (const agent of latestAgents) {
      const src = String(agent?.source || '').toLowerCase();
      if (!merged.has(src)) continue;
      if (!hasProvider(src) && !AGENT_STATUS_ACTIVE.has(agent?.status)) continue;

      const updatedAt = Number(agent?.updatedAt || agent?.lastEventAt || 0);
      if (AGENT_STATUS_ACTIVE.has(agent?.status)) {
        const prev = activeByProvider.get(src) ?? -1;
        if (updatedAt > prev) activeByProvider.set(src, updatedAt);
      } else if (updatedAt > 0 && nowMs - updatedAt <= ACTIVE_AGENT_WINDOW_MS) {
        const prev = recentByProvider.get(src) ?? -1;
        if (updatedAt > prev) recentByProvider.set(src, updatedAt);
      }
    }

    let preferredAgentProvider = null;
    let bestTs = -1;
    for (const [id, ts] of activeByProvider.entries()) {
      if (ts >= bestTs) {
        bestTs = ts;
        preferredAgentProvider = id;
      }
    }
    if (!preferredAgentProvider) {
      for (const [id, ts] of recentByProvider.entries()) {
        if (ts >= bestTs) {
          bestTs = ts;
          preferredAgentProvider = id;
        }
      }
    }

    if (preferredAgentProvider) {
      const currentStillActive =
        lastAutoProvider &&
        (activeByProvider.has(lastAutoProvider) || recentByProvider.has(lastAutoProvider));
      if (preferredAgentProvider === lastAutoProvider || !currentStillActive) {
        pendingHysteresis = null;
        lastAutoProvider = preferredAgentProvider;
        return preferredAgentProvider;
      }
      if (!pendingHysteresis || pendingHysteresis.provider !== preferredAgentProvider) {
        pendingHysteresis = { provider: preferredAgentProvider, sinceMs: nowMs };
        return lastAutoProvider;
      }
      if (nowMs - pendingHysteresis.sinceMs >= SWITCH_HYSTERESIS_MS) {
        pendingHysteresis = null;
        lastAutoProvider = preferredAgentProvider;
        return preferredAgentProvider;
      }
      return lastAutoProvider;
    }

    pendingHysteresis = null;

    // 2. macOS frontmost AI app detection (sticky when focused on non-AI apps)
    const mappedFrontmost = frontmostProvider || mapFrontmostAppToProvider(frontmostApp, merged, nowMs);
    if (mappedFrontmost && merged.has(mappedFrontmost)) {
      lastAutoProvider = mappedFrontmost;
      return mappedFrontmost;
    }

    // 3. Fallback: keep lastAutoProvider if it has data, else first with real data, else first detected
    if (lastAutoProvider && merged.get(lastAutoProvider)?.hasData) {
      return lastAutoProvider;
    }
    for (const id of order) {
      if (merged.get(id)?.hasData) {
        lastAutoProvider = id;
        return id;
      }
    }
    if (lastAutoProvider && hasProvider(lastAutoProvider)) {
      return lastAutoProvider;
    }
    for (const id of order) {
      if (hasProvider(id)) {
        lastAutoProvider = id;
        return id;
      }
    }
    return order[0] || 'antigravity';
  }

  function snapshotSignature(state) {
    const a = state.active || {};
    return [
      state.selectionMode,
      state.activeProvider,
      a.badge,
      a.mode,
      a.primary?.title,
      a.primary?.valueText,
      a.primary?.subLeft,
      a.primary?.subRight,
      a.secondary?.title,
      a.secondary?.valueText,
      a.secondary?.subLeft,
      a.secondary?.subRight,
    ].join('|');
  }

  function emitIfChanged(nowMs = getNow()) {
    if (!onUpdate) return;
    const snap = getSnapshot(nowMs);
    const sig = snapshotSignature(snap);
    if (sig !== lastResolvedSignature) {
      lastResolvedSignature = sig;
      try {
        onUpdate(snap);
      } catch {
        // Ignore callback errors
      }
    }
  }

  function getSnapshot(nowMs = getNow()) {
    const { order, merged } = getMergedSnapshots(nowMs);

    let activeProvider;
    if (selectionMode === 'pinned' && pinnedProvider && merged.has(pinnedProvider)) {
      activeProvider = pinnedProvider;
    } else {
      if (selectionMode === 'pinned' && pinnedProvider && !merged.has(pinnedProvider)) {
        selectionMode = 'auto';
        pinnedProvider = null;
      }
      activeProvider = resolveAutoProvider(merged, order, nowMs);
    }

    const active = merged.get(activeProvider) || emptyFallbackSnapshot(activeProvider);
    const availableProviders = [];
    const providersObj = {};

    for (const id of order) {
      const item = merged.get(id);
      if (!item) continue;
      providersObj[id] = item;
      availableProviders.push({
        provider: item.provider,
        label: item.label,
        badge: item.badge,
        detected: Boolean(item.detected),
        hasData: Boolean(item.hasData),
        mode: item.mode,
        updatedAt: item.updatedAt,
      });
    }

    return {
      selectionMode,
      pinnedProvider,
      activeProvider,
      frontmostApp,
      availableProviders,
      active,
      providers: providersObj,
    };
  }

  function syncAgents(agents = [], nowMs = getNow()) {
    latestAgents = Array.isArray(agents) ? agents : [];
    const snap = getSnapshot(nowMs);
    lastResolvedSignature = snapshotSignature(snap);
    return snap;
  }

  function cycleProvider(delta = 1, nowMs = getNow()) {
    const list = buildCycleList(nowMs);
    const ring = ['auto', ...list];
    const currentToken = selectionMode === 'auto' ? 'auto' : pinnedProvider;
    let idx = ring.indexOf(currentToken);
    if (idx === -1) idx = 0;
    const step = Number(delta) < 0 ? -1 : 1;
    const nextToken = ring[(idx + step + ring.length) % ring.length];

    if (nextToken === 'auto') {
      selectionMode = 'auto';
      pinnedProvider = null;
    } else {
      selectionMode = 'pinned';
      pinnedProvider = nextToken;
    }

    const snap = getSnapshot(nowMs);
    lastResolvedSignature = snapshotSignature(snap);
    if (onUpdate) {
      try {
        onUpdate(snap);
      } catch {
        // ignore
      }
    }
    return snap;
  }

  function setProvider(modeOrProvider, nowMs = getNow()) {
    const val = String(modeOrProvider || '').trim().toLowerCase();
    const { merged } = getMergedSnapshots(nowMs);
    if (!val || val === 'auto') {
      selectionMode = 'auto';
      pinnedProvider = null;
    } else if (merged.has(val)) {
      selectionMode = 'pinned';
      pinnedProvider = val;
    } else {
      throw new Error(`Unknown usage provider: ${val}`);
    }
    const snap = getSnapshot(nowMs);
    lastResolvedSignature = snapshotSignature(snap);
    if (onUpdate) {
      try {
        onUpdate(snap);
      } catch {
        // ignore
      }
    }
    return snap;
  }

  function ingestUsagePush(payload, nowMs = getNow()) {
    const normalized = normalizePushedUsagePayload(payload, nowMs);
    pushedSnapshots.set(normalized.provider, {
      snapshot: normalized,
      receivedAt: nowMs,
    });
    const snap = getSnapshot(nowMs);
    lastResolvedSignature = snapshotSignature(snap);
    if (onUpdate) {
      try {
        onUpdate(snap);
      } catch {
        // ignore
      }
    }
    return snap;
  }

  function setFrontmostAppForTest(appName, nowMs = getNow()) {
    const { merged } = getMergedSnapshots(nowMs);
    frontmostApp = String(appName || '').trim();
    frontmostProvider = mapFrontmostAppToProvider(frontmostApp, merged, nowMs);
    return getSnapshot(nowMs);
  }

  async function refreshNow(nowMs = getNow()) {
    if (pollInFlight) return pollInFlight;
    pollInFlight = (async () => {
      await Promise.all(
        providers.map(async (p) => {
          try {
            const res = await p.poll(nowMs);
            if (res && typeof res === 'object') {
              polledSnapshots.set(p.provider, res);
            }
          } catch {
            // Keep prior snapshot on transient provider read error
          }
        })
      );
      emitIfChanged(getNow());
      return getSnapshot(getNow());
    })().finally(() => {
      pollInFlight = null;
    });
    return pollInFlight;
  }

  async function refreshFrontmost() {
    if (frontmostInFlight) return frontmostInFlight;
    frontmostInFlight = (async () => {
      try {
        const appName = await detectFrontmostApp();
        const nowMs = getNow();
        const { merged } = getMergedSnapshots(nowMs);
        frontmostApp = String(appName || '').trim();
        frontmostProvider = mapFrontmostAppToProvider(frontmostApp, merged, nowMs);
        emitIfChanged(nowMs);
      } catch {
        // Ignore frontmost app inspection errors
      }
    })().finally(() => {
      frontmostInFlight = null;
    });
    return frontmostInFlight;
  }

  function start() {
    refreshNow().catch(() => {});
    if (enablePolling && pollIntervalMs > 0 && !pollTimer) {
      pollTimer = setInterval(() => {
        refreshNow().catch(() => {});
      }, pollIntervalMs);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    }
    if (enableFrontmostWatch && frontmostIntervalMs > 0 && !frontmostTimer) {
      refreshFrontmost().catch(() => {});
      frontmostTimer = setInterval(() => {
        refreshFrontmost().catch(() => {});
      }, frontmostIntervalMs);
      if (typeof frontmostTimer.unref === 'function') frontmostTimer.unref();
    }
  }

  function stop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (frontmostTimer) {
      clearInterval(frontmostTimer);
      frontmostTimer = null;
    }
  }

  return {
    start,
    stop,
    refreshNow,
    refreshFrontmost,
    syncAgents,
    cycleProvider,
    setProvider,
    ingestUsagePush,
    getSnapshot,
    setFrontmostAppForTest,
  };
}
