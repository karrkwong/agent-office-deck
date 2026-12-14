import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadConfig, saveConfig } from './config-store.mjs';
import {
  CONFIG_PATH,
  DESKS_PER_PAGE,
  HUB_HOST,
  HUB_PORT,
  STATE_FILE_PATH,
  normalizeAgentEvent,
} from './protocol.mjs';
import { createSeatManager } from './seat-manager.mjs';
import { createStateEngine } from './state-engine.mjs';
import { createLoungeEngine } from './lounge-engine.mjs';
import { createVisitEngine } from './visit-engine.mjs';
import { createUsageEngine } from './usage-engine.mjs';
import { createGeminiDesktopWatcher } from '../adapters/gemini-desktop/watcher.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const WEB_INDEX_PATH = path.join(ROOT_DIR, 'web', 'index.html');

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

function createFallbackRenderers() {
  const statusColor = {
    idle: '#334155',
    working: '#0ea5e9',
    approval: '#f59e0b',
    done: '#10b981',
    error: '#ef4444',
  };

  return {
    renderDeskSvg(deskSlot, frameIndex = 0) {
      const status = deskSlot?.status || 'idle';
      const color = statusColor[status] || '#334155';
      const animated = status === 'working' || status === 'approval' || status === 'error';
      const pulse = animated && frameIndex % 2 === 1 ? '0.85' : '1';
      const label = escapeXml(deskSlot?.displayName || (deskSlot?.occupied ? deskSlot.agentId : 'EMPTY'));
      const badge = escapeXml(deskSlot?.toolBadge || status.toUpperCase());
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="14" fill="#0f172a" stroke="${color}" stroke-width="6" opacity="${pulse}"/>
  <text x="100" y="34" text-anchor="middle" fill="${color}" font-family="monospace" font-size="18" font-weight="bold">${badge}</text>
  <rect x="60" y="56" width="80" height="64" rx="10" fill="#1e293b" stroke="${color}" stroke-width="3"/>
  <text x="100" y="96" text-anchor="middle" fill="#e2e8f0" font-family="monospace" font-size="16">A${deskSlot?.avatarId ?? 0}</text>
  <text x="100" y="168" text-anchor="middle" fill="#f8fafc" font-family="monospace" font-size="18">${label}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), animated };
    },

    renderBannerSvg(snapshot, frameIndex = 0) {
      const c = snapshot?.counts || { working: 0, approval: 0, done: 0, total: 0 };
      const animated = c.approval > 0 || c.working > 0;
      const bg = c.approval > 0 && frameIndex % 2 === 1 ? '#2b1908' : '#0f172a';
      const urgent = snapshot?.urgentApproval
        ? `WAIT: ${escapeXml(snapshot.urgentApproval.displayName)}`
        : 'AGENT OFFICE';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="458" height="196" viewBox="0 0 458 196">
  <rect width="458" height="196" rx="14" fill="${bg}" stroke="#334155" stroke-width="4"/>
  <text x="24" y="48" fill="#f8fafc" font-family="monospace" font-size="24" font-weight="bold">${urgent}</text>
  <text x="24" y="96" fill="#38bdf8" font-family="monospace" font-size="20">WORK ${c.working}  WAIT ${c.approval}  DONE ${c.done}</text>
  <text x="24" y="150" fill="#94a3b8" font-family="monospace" font-size="18">P${(snapshot?.page ?? 0) + 1}/${snapshot?.totalPages ?? 1}  FILTER: ${escapeXml((snapshot?.filter || 'all').toUpperCase())}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), animated };
    },

    renderActionKeySvg(snapshot, frameIndex = 0) {
      const c = snapshot?.counts || { approval: 0, done: 0 };
      const animated = c.approval > 0;
      let label = 'OFFICE';
      let color = '#64748b';
      if (c.approval > 0) {
        label = `WAIT ${c.approval}`;
        color = frameIndex % 2 === 1 ? '#fbbf24' : '#ef4444';
      } else if (c.done > 0) {
        label = `CLEAR ${c.done}`;
        color = '#10b981';
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="14" fill="#0f172a" stroke="${color}" stroke-width="6"/>
  <text x="100" y="108" text-anchor="middle" fill="${color}" font-family="monospace" font-size="26" font-weight="bold">${escapeXml(label)}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), animated };
    },

    renderPageKeySvg(direction, snapshot, frameIndex = 0) {
      const hasAlert = Boolean(snapshot?.hasApprovalOffPage?.[direction]);
      const animated = hasAlert;
      const stroke = hasAlert && frameIndex % 2 === 1 ? '#f59e0b' : '#475569';
      const arrow = direction === 'prev' ? '< PREV' : 'NEXT >';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="14" fill="#0f172a" stroke="${stroke}" stroke-width="5"/>
  <text x="100" y="108" text-anchor="middle" fill="#e2e8f0" font-family="monospace" font-size="24" font-weight="bold">${escapeXml(arrow)}</text>
  ${hasAlert ? '<circle cx="166" cy="34" r="12" fill="#ef4444"/>' : ''}
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), animated };
    },

    renderPageKnobSvg(snapshot) {
      const text = `P${(snapshot?.page ?? 0) + 1}/${snapshot?.totalPages ?? 1}`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="100" fill="#0f172a" stroke="#38bdf8" stroke-width="6"/>
  <text x="100" y="108" text-anchor="middle" fill="#f8fafc" font-family="monospace" font-size="30" font-weight="bold">${escapeXml(text)}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), text };
    },

    renderFilterKnobSvg(snapshot) {
      const text = String(snapshot?.filter || 'all').toUpperCase();
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="100" fill="#0f172a" stroke="#a78bfa" stroke-width="6"/>
  <text x="100" y="108" text-anchor="middle" fill="#f8fafc" font-family="monospace" font-size="22" font-weight="bold">${escapeXml(text)}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), text };
    },

    renderUsageTileSvg(usageState, slot = 'primary') {
      const metric = slot === 'secondary' ? usageState?.active?.secondary : usageState?.active?.primary;
      const badge = escapeXml(usageState?.active?.badge || 'AGY');
      const val = escapeXml(metric?.valueText || '--');
      const title = escapeXml(metric?.title || (slot === 'secondary' ? 'WEEKLY' : '5H REMAIN'));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="14" fill="#14161b" stroke="#272c38" stroke-width="4"/>
  <text x="20" y="38" fill="#cbd5e1" font-family="monospace" font-size="16" font-weight="bold">${badge} ${title}</text>
  <text x="100" y="114" text-anchor="middle" fill="#3ecf6b" font-family="monospace" font-size="44" font-weight="bold">${val}</text>
</svg>`;
      return { svg, dataUrl: toDataUrl(svg), animated: false };
    },
  };
}

function defaultFocusApp(appName) {
  const target = String(appName || '').trim();
  if (!target || process.platform !== 'darwin') return;
  try {
    execFile('open', ['-a', target], () => {});
  } catch {
    // ignore focus errors
  }
}

function defaultOpenConsole(url) {
  if (process.platform !== 'darwin') return;
  try {
    execFile('open', [url], () => {});
  } catch {
    // ignore open errors
  }
}

function readRequestBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(body);
}

function sendSvg(res, svg) {
  res.writeHead(200, {
    'Content-Type': 'image/svg+xml; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(svg);
}

/**
 * Create the Agent Office Hub (state engine + seat manager + HTTP server + renderer bridge).
 * @param {object} [options]
 */
export function createOfficeHub(options = {}) {
  const configPath = options.configPath || CONFIG_PATH;
  const stateFilePath = options.stateFilePath === undefined ? STATE_FILE_PATH : options.stateFilePath;
  const host = options.host || HUB_HOST;
  const port = options.port ?? HUB_PORT;
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null;
  const focusApp = typeof options.focusApp === 'function' ? options.focusApp : defaultFocusApp;
  const openConsole = typeof options.openConsole === 'function' ? options.openConsole : defaultOpenConsole;
  const autoTickMs = options.autoTickMs === undefined ? 500 : options.autoTickMs;

  const initialConfig = loadConfig(configPath);
  const stateEngine = createStateEngine({
    config: initialConfig,
    stateFilePath,
    persist: options.persist !== false && Boolean(stateFilePath),
  });
  const seatManager = createSeatManager({ config: initialConfig });
  const loungeEngine = createLoungeEngine();
  const visitEngine = createVisitEngine();

  const fallbackRenderers = createFallbackRenderers();
  let activeRenderers = options.renderers ? { ...fallbackRenderers, ...options.renderers } : fallbackRenderers;
  let rendererLoadPromise = null;

  async function ensureRenderers() {
    if (options.renderers) {
      activeRenderers = { ...fallbackRenderers, ...options.renderers };
      return activeRenderers;
    }
    if (!rendererLoadPromise) {
      rendererLoadPromise = (async () => {
        try {
          const [deskMod, bannerMod, usageMod] = await Promise.all([
            import('../renderer/desk-renderer.mjs').catch(() => null),
            import('../renderer/banner-renderer.mjs').catch(() => null),
            import('../renderer/usage-renderer.mjs').catch(() => null),
          ]);
          activeRenderers = {
            ...fallbackRenderers,
            ...(deskMod || {}),
            ...(bannerMod || {}),
            ...(usageMod || {}),
          };
        } catch {
          activeRenderers = fallbackRenderers;
        }
        return activeRenderers;
      })();
    }
    return rendererLoadPromise;
  }

  let server = null;
  let tickTimer = null;
  let boundPort = port;
  let simulationCounter = 0;

  const geminiWatcher =
    options.enableGeminiDesktopWatcher === false
      ? null
      : createGeminiDesktopWatcher({
          onEvent: (ev) => ingestEvent(ev),
          enabled: () => Boolean(stateEngine.getConfig()?.geminiDesktopWatch !== false),
          ...(options.geminiLogDir !== undefined ? { logDir: options.geminiLogDir } : {}),
        });

  const usageEngine = createUsageEngine({
    onUpdate: () => emitUpdate(),
    enablePolling: options.enableUsageMonitor !== false,
    enableFrontmostWatch: options.enableFrontmostWatch !== false,
    ...(options.usageProviders ? { providers: options.usageProviders } : {}),
    ...(options.usageProviderOptions ? { providerOptions: options.usageProviderOptions } : {}),
    ...(options.detectFrontmostApp ? { detectFrontmostApp: options.detectFrontmostApp } : {}),
    ...(options.usagePollIntervalMs !== undefined ? { pollIntervalMs: options.usagePollIntervalMs } : {}),
    ...(options.usageFrontmostIntervalMs !== undefined ? { frontmostIntervalMs: options.usageFrontmostIntervalMs } : {}),
    ...(options.usagePushTtlMs !== undefined ? { pushTtlMs: options.usagePushTtlMs } : {}),
  });

  function getSnapshot(now = Date.now()) {
    const agents = stateEngine.getAgents();
    const baseSnap = seatManager.buildSnapshot(agents, now);
    const { loungeState, deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
    const desksWithTransition = baseSnap.desks.map((d, idx) => ({
      ...d,
      transition: deskTransitions[idx] || null,
    }));
    const visitRes = visitEngine.sync(desksWithTransition, now, agents);
    const desks = desksWithTransition.map((d, idx) => ({
      ...d,
      visitOverlay: visitRes.deskOverlays[idx] || null,
      passByOverlay: visitRes.passByOverlays?.[idx] || null,
    }));
    const usage = usageEngine.syncAgents(agents, now);
    return {
      ...baseSnap,
      desks,
      lounge: loungeState,
      visits: visitRes.activeVisits,
      queuedVisits: visitRes.queuedVisits || [],
      usage,
    };
  }

  function stepLounge(now = Date.now()) {
    const agents = stateEngine.getAgents();
    const baseSnap = seatManager.buildSnapshot(agents, now);
    const { changed, loungeState, deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
    const desksWithTransition = baseSnap.desks.map((d, idx) => ({
      ...d,
      transition: deskTransitions[idx] || null,
    }));
    const visitRes = visitEngine.sync(desksWithTransition, now, agents);
    return {
      changed: changed || visitRes.changed,
      hasTransitioning: Boolean(
        loungeState.hasTransitioning || loungeState.camera?.isMoving || visitRes.hasActiveVisits
      ),
    };
  }

  function cycleLoungeCamera(now = Date.now()) {
    const camera = loungeEngine.cycleCamera(now);
    emitUpdate();
    return {
      ok: true,
      action: 'cycle_lounge_camera',
      camera,
      snapshot: getSnapshot(now),
    };
  }

  function emitUpdate() {
    if (!onUpdate) return;
    try {
      onUpdate(getSnapshot());
    } catch {
      // Ignore callback errors
    }
  }

  function buildDesksWithTransition(now) {
    const agents = stateEngine.getAgents();
    const baseSnap = seatManager.buildSnapshot(agents, now);
    const { deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
    const desks = baseSnap.desks.map((d, idx) => ({
      ...d,
      transition: deskTransitions[idx] || null,
    }));
    return { agents, desks };
  }

  function ingestEvent(rawEvent) {
    const ev = normalizeAgentEvent(rawEvent);
    if (ev.event === 'visit_start') {
      const { agents, desks } = buildDesksWithTransition(ev.timestamp);
      const started = visitEngine.startVisit(ev, desks, ev.timestamp, agents);
      if (started) emitUpdate();
      return started;
    }
    if (ev.event === 'visit_end') {
      const ended = visitEngine.endVisit(ev.agentId);
      if (ended) emitUpdate();
      return ended;
    }
    if (ev.event === 'board_post') {
      return visitEngine.recordBoardPost(ev, stateEngine.getAgents());
    }
    if (ev.event === 'board_read') {
      const { agents, desks } = buildDesksWithTransition(ev.timestamp);
      const res = visitEngine.tryBoardReadVisit(ev, desks, ev.timestamp, agents);
      if (res.triggered) emitUpdate();
      return res;
    }
    const agent = stateEngine.ingestEvent(rawEvent);
    emitUpdate();
    return agent;
  }

  function pressDesk(slotIndex, opts = {}) {
    const idx = Number(slotIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= DESKS_PER_PAGE) {
      return { ok: false, action: 'invalid_slot', snapshot: getSnapshot() };
    }
    const snapshot = getSnapshot();
    const desk = snapshot.desks[idx];
    if (!desk) {
      return { ok: false, action: 'invalid_slot', snapshot };
    }

    if (opts.dismiss && desk.occupied && desk.agentId) {
      stateEngine.dismissAgent(desk.agentId);
      emitUpdate();
      return { ok: true, action: 'dismiss', agentId: desk.agentId, snapshot: getSnapshot() };
    }

    if (desk.occupied) {
      if (desk.appName) {
        focusApp(desk.appName, desk);
        return { ok: true, action: 'focus_app', appName: desk.appName, slot: desk, snapshot };
      }
      if (desk.status === 'done' && desk.agentId) {
        stateEngine.dismissAgent(desk.agentId);
        emitUpdate();
        return { ok: true, action: 'dismiss_done', agentId: desk.agentId, snapshot: getSnapshot() };
      }
      return { ok: true, action: 'noop', slot: desk, snapshot };
    }

    if (desk.pinned && desk.pinConfig?.appName) {
      focusApp(desk.pinConfig.appName, desk);
      return { ok: true, action: 'focus_pinned_app', appName: desk.pinConfig.appName, slot: desk, snapshot };
    }

    return { ok: true, action: 'noop', slot: desk, snapshot };
  }

  function pressAction() {
    const snapshot = getSnapshot();
    if (snapshot.urgentApproval) {
      const targetPage = Math.floor(snapshot.urgentApproval.globalIndex / DESKS_PER_PAGE);
      seatManager.setPage(targetPage);
      if (snapshot.urgentApproval.appName) {
        focusApp(snapshot.urgentApproval.appName, snapshot.urgentApproval);
      }
      emitUpdate();
      return {
        ok: true,
        action: 'focus_approval',
        target: snapshot.urgentApproval,
        snapshot: getSnapshot(),
      };
    }

    if (snapshot.counts.done > 0) {
      const cleared = stateEngine.clearAllDone();
      emitUpdate();
      return {
        ok: true,
        action: 'clear_done',
        cleared,
        snapshot: getSnapshot(),
      };
    }

    const url = `http://${host}:${boundPort}`;
    openConsole(url);
    return {
      ok: true,
      action: 'open_console',
      url,
      snapshot,
    };
  }

  function stepPage(delta = 1) {
    const before = getSnapshot();
    const page = seatManager.stepPage(delta, before.totalPages);
    const snapshot = getSnapshot();
    emitUpdate();
    return { ok: true, page, totalPages: snapshot.totalPages, snapshot };
  }

  function setPage(page) {
    const before = getSnapshot();
    const clamped = Math.max(0, Math.min(Number(page) || 0, before.totalPages - 1));
    seatManager.setPage(clamped);
    const snapshot = getSnapshot();
    emitUpdate();
    return { ok: true, page: snapshot.page, totalPages: snapshot.totalPages, snapshot };
  }

  function cycleFilter(delta = 1) {
    const filter = seatManager.cycleFilter(delta);
    const snapshot = getSnapshot();
    emitUpdate();
    return { ok: true, filter, snapshot };
  }

  function setFilter(filter) {
    const next = seatManager.setFilter(filter);
    const snapshot = getSnapshot();
    emitUpdate();
    return { ok: true, filter: next, snapshot };
  }

  function clearDone() {
    const cleared = stateEngine.clearAllDone();
    if (cleared > 0) emitUpdate();
    return { ok: true, cleared, snapshot: getSnapshot() };
  }

  function dismissAgent(agentId) {
    const removed = stateEngine.dismissAgent(agentId);
    if (removed) emitUpdate();
    return removed;
  }

  function getConfig() {
    return stateEngine.getConfig();
  }

  function updateConfig(nextConfig) {
    const saved = saveConfig(nextConfig, configPath);
    stateEngine.updateConfig(saved);
    seatManager.updateConfig(saved);
    emitUpdate();
    return saved;
  }

  function simulate(scenario = 'demo') {
    const now = Date.now();
    simulationCounter += 1;

    switch (scenario) {
      case 'demo': {
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        const demoEvents = [
          {
            agentId: 'sim-agy-main',
            source: 'antigravity',
            role: 'Coordinator',
            displayName: 'AGY Main',
            event: 'tool_start',
            toolName: 'edit_file',
            approvalHint: 'none',
            appName: 'Antigravity',
            timestamp: now - 4000,
          },
          {
            agentId: 'sim-core-hub',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-agy-main',
            role: 'core-hub',
            displayName: 'core-hub',
            event: 'approval_required',
            toolName: 'run_command',
            approvalHint: 'immediate',
            reason: 'node --test',
            appName: 'Antigravity',
            timestamp: now - 3000,
          },
          {
            agentId: 'sim-pixel-art',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-agy-main',
            role: 'pixel-art',
            displayName: 'pixel-art',
            event: 'turn_done',
            appName: 'Antigravity',
            timestamp: now - 2000,
          },
          {
            agentId: 'sim-claude-rev',
            source: 'claude-code',
            role: 'Reviewer',
            displayName: 'Claude Rev',
            event: 'tool_start',
            toolName: 'read_file',
            approvalHint: 'none',
            appName: 'Terminal',
            timestamp: now - 1500,
          },
          {
            agentId: 'sim-codex-1',
            source: 'codex',
            role: 'Codex',
            displayName: 'Codex CLI',
            event: 'session_start',
            appName: 'Terminal',
            timestamp: now - 1000,
          },
        ];
        for (const ev of demoEvents) stateEngine.ingestEvent(ev, { skipPersist: true });
        stateEngine.persistState({ skipIngest: true });
        break;
      }

      case 'approval': {
        const agents = stateEngine.getAgents();
        const target = agents.find((a) => a.status === 'working') || agents[0];
        const agentId = target ? target.agentId : `sim-appr-${simulationCounter}`;
        stateEngine.ingestEvent({
          agentId,
          source: target?.source || 'antigravity',
          displayName: target?.displayName || `Approve-${simulationCounter}`,
          event: 'approval_required',
          toolName: 'ask_question',
          approvalHint: 'immediate',
          reason: 'Confirm action',
          appName: target?.appName || 'Antigravity',
          timestamp: now,
        });
        break;
      }

      case 'done': {
        const agents = stateEngine.getAgents();
        const target =
          agents.find((a) => a.status === 'approval') ||
          agents.find((a) => a.status === 'working') ||
          agents[0];
        const agentId = target ? target.agentId : `sim-done-${simulationCounter}`;
        stateEngine.ingestEvent({
          agentId,
          source: target?.source || 'antigravity',
          displayName: target?.displayName || `Done-${simulationCounter}`,
          event: 'turn_done',
          appName: target?.appName || 'Antigravity',
          timestamp: now,
        });
        break;
      }

      case 'error': {
        const agents = stateEngine.getAgents();
        const target = agents.find((a) => a.status === 'working') || agents[0];
        const agentId = target ? target.agentId : `sim-err-${simulationCounter}`;
        stateEngine.ingestEvent({
          agentId,
          source: target?.source || 'claude-code',
          displayName: target?.displayName || `Error-${simulationCounter}`,
          event: 'turn_error',
          reason: 'Exit code 1',
          appName: target?.appName || 'Terminal',
          timestamp: now,
        });
        break;
      }

      case 'stress': {
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        const sources = ['antigravity', 'claude-code', 'codex', 'openclaw'];
        const tools = ['edit_file', 'read_file', 'run_command', 'search_web', 'invoke_subagent'];
        for (let i = 1; i <= 15; i += 1) {
          const source = sources[(i - 1) % sources.length];
          const toolName = tools[(i - 1) % tools.length];
          let event = 'tool_start';
          let approvalHint = 'none';
          if (i === 4 || i === 14) {
            event = 'approval_required';
            approvalHint = 'immediate';
          } else if (i === 6 || i === 11) {
            event = 'turn_done';
          } else if (i === 9) {
            event = 'turn_error';
          } else if (i === 15) {
            event = 'session_start';
          }
          stateEngine.ingestEvent(
            {
              agentId: `sim-stress-${String(i).padStart(2, '0')}`,
              source,
              kind: i % 3 === 0 ? 'subagent' : 'main',
              role: `Worker-${i}`,
              displayName: `Bot-${String(i).padStart(2, '0')}`,
              event,
              toolName: event === 'tool_start' || event === 'approval_required' ? toolName : '',
              approvalHint,
              reason: event === 'approval_required' ? 'Needs review' : event === 'turn_error' ? 'Timeout' : '',
              timestamp: now - (20 - i) * 500,
            },
            { skipPersist: true }
          );
        }
        stateEngine.persistState({ skipIngest: true });
        break;
      }

      case 'visit': {
        visitEngine.clear();
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        stateEngine.ingestEvent(
          {
            agentId: 'sim-agy-main',
            source: 'antigravity',
            kind: 'main',
            role: 'Coordinator',
            displayName: 'AGY Main',
            event: 'tool_start',
            toolName: 'read_file',
            approvalHint: 'none',
            appName: 'Antigravity',
            timestamp: now - 4000,
          },
          { skipPersist: true }
        );
        stateEngine.persistState({ skipIngest: true });
        const agents = stateEngine.getAgents();
        const baseSnap = seatManager.buildSnapshot(agents, now);
        loungeEngine.sync(baseSnap.desks, now - 3500);
        loungeEngine.sync(baseSnap.desks, now - 1600);
        const { deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
        const desks = baseSnap.desks.map((d, idx) => ({
          ...d,
          transition: deskTransitions[idx] || null,
        }));
        visitEngine.startVisit(
          {
            agentId: 'sim-agy-main',
            targetAgentId: '3f9a1b2c-0000-0000-0000-000000000000',
            visitType: 'fetch',
            targetLabel: 'AGY-3F9A',
          },
          desks,
          now,
          agents
        );
        break;
      }

      case 'visit_chat': {
        visitEngine.clear();
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        const chatAgents = [
          {
            agentId: 'sim-agy-main',
            source: 'antigravity',
            kind: 'main',
            role: 'Coordinator',
            displayName: 'AGY Main',
            event: 'tool_start',
            toolName: 'send_message',
            approvalHint: 'none',
            appName: 'Antigravity',
            timestamp: now - 4500,
          },
          {
            agentId: 'sim-agy-sub',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-agy-main',
            role: 'Reviewer',
            displayName: 'Reviewer',
            event: 'tool_start',
            toolName: 'read_file',
            approvalHint: 'none',
            appName: 'Antigravity',
            timestamp: now - 4000,
          },
        ];
        for (const ev of chatAgents) stateEngine.ingestEvent(ev, { skipPersist: true });
        stateEngine.persistState({ skipIngest: true });
        const agents = stateEngine.getAgents();
        const baseSnap = seatManager.buildSnapshot(agents, now);
        loungeEngine.sync(baseSnap.desks, now - 3500);
        loungeEngine.sync(baseSnap.desks, now - 1600);
        const { deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
        const desks = baseSnap.desks.map((d, idx) => ({
          ...d,
          transition: deskTransitions[idx] || null,
        }));
        visitEngine.startVisit(
          {
            agentId: 'sim-agy-main',
            targetAgentId: 'sim-agy-sub',
            visitType: 'chat',
            targetLabel: 'Reviewer',
          },
          desks,
          now,
          agents
        );
        break;
      }

      case 'swarm': {
        visitEngine.clear();
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        const swarmEvents = [
          {
            agentId: 'sim-swarm-lead',
            source: 'antigravity',
            kind: 'main',
            role: 'Coordinator',
            displayName: 'Lead',
            swarmRole: 'coordinator',
            event: 'tool_start',
            toolName: 'swarm',
            approvalHint: 'none',
            appName: 'Antigravity',
            timestamp: now - 5000,
          },
          {
            agentId: 'sim-swarm-w1',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-swarm-lead',
            role: 'worker-1',
            displayName: 'worker-1',
            swarmRole: 'worker',
            event: 'swarm_wait',
            appName: 'Antigravity',
            timestamp: now - 4600,
          },
          {
            agentId: 'sim-swarm-w2',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-swarm-lead',
            role: 'worker-2',
            displayName: 'worker-2',
            swarmRole: 'worker',
            event: 'swarm_wait',
            appName: 'Antigravity',
            timestamp: now - 4400,
          },
          {
            agentId: 'sim-swarm-w3',
            source: 'antigravity',
            kind: 'subagent',
            parentId: 'sim-swarm-lead',
            role: 'worker-3',
            displayName: 'worker-3',
            swarmRole: 'worker',
            event: 'swarm_wait',
            appName: 'Antigravity',
            timestamp: now - 4200,
          },
        ];
        for (const ev of swarmEvents) stateEngine.ingestEvent(ev, { skipPersist: true });
        stateEngine.persistState({ skipIngest: true });
        const agents = stateEngine.getAgents();
        const baseSnap = seatManager.buildSnapshot(agents, now);
        loungeEngine.sync(baseSnap.desks, now - 3500);
        loungeEngine.sync(baseSnap.desks, now - 1600);
        const { deskTransitions } = loungeEngine.sync(baseSnap.desks, now);
        const desks = baseSnap.desks.map((d, idx) => ({
          ...d,
          transition: deskTransitions[idx] || null,
        }));
        for (const workerId of ['sim-swarm-w1', 'sim-swarm-w2', 'sim-swarm-w3']) {
          visitEngine.startVisit(
            {
              agentId: workerId,
              targetAgentId: 'sim-swarm-lead',
              targetRole: 'coordinator',
              visitType: 'deliver',
              targetLabel: 'LEAD',
            },
            desks,
            now,
            agents
          );
        }
        break;
      }

      case 'clear':
      default: {
        visitEngine.clear();
        stateEngine.clearAll();
        seatManager.setPage(0);
        seatManager.setFilter('all');
        break;
      }
    }

    emitUpdate();
    return getSnapshot();
  }

  function tick(now = Date.now()) {
    const changed = stateEngine.tick(now);
    if (changed) emitUpdate();
    return changed;
  }

  function renderDesk(slotIndex, frameIndex = 0) {
    const snapshot = getSnapshot();
    const desk = snapshot.desks[slotIndex] || snapshot.desks[0];
    return activeRenderers.renderDeskSvg(desk, frameIndex);
  }

  function renderBanner(frameIndex = 0) {
    return activeRenderers.renderBannerSvg(getSnapshot(), frameIndex);
  }

  function renderAction(frameIndex = 0) {
    return activeRenderers.renderActionKeySvg(getSnapshot(), frameIndex);
  }

  function renderPageKey(direction, frameIndex = 0) {
    const dir = direction === 'prev' ? 'prev' : 'next';
    return activeRenderers.renderPageKeySvg(dir, getSnapshot(), frameIndex);
  }

  function renderKnob(kind) {
    const snapshot = getSnapshot();
    if (kind === 'filter') {
      return activeRenderers.renderFilterKnobSvg(snapshot);
    }
    return activeRenderers.renderPageKnobSvg(snapshot);
  }

  function renderUsageTile(slot = 'primary') {
    const snapshot = getSnapshot();
    return activeRenderers.renderUsageTileSvg(snapshot.usage, slot);
  }

  function cycleUsageProvider(delta = 1) {
    const usage = usageEngine.cycleProvider(delta);
    emitUpdate();
    return { ok: true, usage, snapshot: getSnapshot() };
  }

  function setUsageProvider(providerOrMode) {
    const usage = usageEngine.setProvider(providerOrMode);
    emitUpdate();
    return { ok: true, usage, snapshot: getSnapshot() };
  }

  function ingestUsage(payload) {
    const usage = usageEngine.ingestUsagePush(payload);
    emitUpdate();
    return { ok: true, usage, snapshot: getSnapshot() };
  }

  function renderFrame(frameIndex = 0) {
    const snapshot = getSnapshot();
    const desks = [];
    let animated = false;
    for (let i = 0; i < DESKS_PER_PAGE; i += 1) {
      const desk = snapshot.desks[i] || { slotIndex: i, occupied: false, status: 'idle' };
      const r = activeRenderers.renderDeskSvg(desk, frameIndex);
      if (r.animated) animated = true;
      desks.push({ slotIndex: i, dataUrl: r.dataUrl, animated: Boolean(r.animated) });
    }
    const banner = activeRenderers.renderBannerSvg(snapshot, frameIndex);
    const action = activeRenderers.renderActionKeySvg(snapshot, frameIndex);
    const pagePrev = activeRenderers.renderPageKeySvg('prev', snapshot, frameIndex);
    const pageNext = activeRenderers.renderPageKeySvg('next', snapshot, frameIndex);
    const knobPage = activeRenderers.renderPageKnobSvg(snapshot);
    const knobFilter = activeRenderers.renderFilterKnobSvg(snapshot);
    const usagePrimary = activeRenderers.renderUsageTileSvg(snapshot.usage, 'primary');
    const usageSecondary = activeRenderers.renderUsageTileSvg(snapshot.usage, 'secondary');
    if (banner.animated || action.animated || pagePrev.animated || pageNext.animated) {
      animated = true;
    }
    return {
      frame: frameIndex,
      animated,
      desks,
      banner: { dataUrl: banner.dataUrl, animated: Boolean(banner.animated) },
      action: { dataUrl: action.dataUrl, animated: Boolean(action.animated) },
      pagePrev: { dataUrl: pagePrev.dataUrl, animated: Boolean(pagePrev.animated) },
      pageNext: { dataUrl: pageNext.dataUrl, animated: Boolean(pageNext.animated) },
      knobPage: { dataUrl: knobPage.dataUrl, text: knobPage.text || '' },
      knobFilter: { dataUrl: knobFilter.dataUrl, text: knobFilter.text || '' },
      usagePrimary: { dataUrl: usagePrimary.dataUrl, animated: false },
      usageSecondary: { dataUrl: usageSecondary.dataUrl, animated: false },
    };
  }

  async function handleRequest(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${host}:${boundPort}`);
    const pathname = url.pathname;
    const frameIndex = Math.max(0, Number.parseInt(url.searchParams.get('frame') || '0', 10) || 0);
    const format = url.searchParams.get('format') || 'json';

    try {
      if (req.method === 'GET' && pathname === '/') {
        try {
          const html = fs.readFileSync(WEB_INDEX_PATH, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(html);
        } catch {
          sendJson(res, 404, { ok: false, error: 'web/index.html not found' });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, getSnapshot());
        return;
      }

      if (req.method === 'GET' && pathname === '/api/render/frame') {
        await ensureRenderers();
        sendJson(res, 200, renderFrame(frameIndex));
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/render/desk/')) {
        await ensureRenderers();
        const slotStr = pathname.slice('/api/render/desk/'.length);
        const slotIndex = Number.parseInt(slotStr, 10);
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= DESKS_PER_PAGE) {
          sendJson(res, 400, { ok: false, error: `Invalid desk slotIndex (expected 0..${DESKS_PER_PAGE - 1})` });
          return;
        }
        const rendered = renderDesk(slotIndex, frameIndex);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, { slotIndex, ...rendered });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/render/banner') {
        await ensureRenderers();
        const rendered = renderBanner(frameIndex);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, rendered);
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/render/action') {
        await ensureRenderers();
        const rendered = renderAction(frameIndex);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, rendered);
        }
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/render/page/')) {
        await ensureRenderers();
        const dir = pathname.slice('/api/render/page/'.length);
        if (dir !== 'prev' && dir !== 'next') {
          sendJson(res, 400, { ok: false, error: 'Invalid page direction (expected prev|next)' });
          return;
        }
        const rendered = renderPageKey(dir, frameIndex);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, { direction: dir, ...rendered });
        }
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/render/knob/')) {
        await ensureRenderers();
        const kind = pathname.slice('/api/render/knob/'.length);
        if (kind !== 'page' && kind !== 'filter') {
          sendJson(res, 400, { ok: false, error: 'Invalid knob kind (expected page|filter)' });
          return;
        }
        const rendered = renderKnob(kind);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, { kind, ...rendered });
        }
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/render/usage/')) {
        await ensureRenderers();
        const slot = pathname.slice('/api/render/usage/'.length);
        if (slot !== 'primary' && slot !== 'secondary') {
          sendJson(res, 400, { ok: false, error: 'Invalid usage slot (expected primary|secondary)' });
          return;
        }
        const rendered = renderUsageTile(slot);
        if (format === 'svg') {
          sendSvg(res, rendered.svg);
        } else {
          sendJson(res, 200, { slot, ...rendered });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/usage') {
        sendJson(res, 200, usageEngine.getSnapshot());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/usage') {
        const body = await readRequestBody(req);
        sendJson(res, 200, ingestUsage(body));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/usage/cycle') {
        const body = await readRequestBody(req);
        if (body.provider !== undefined || body.mode !== undefined) {
          sendJson(res, 200, setUsageProvider(body.mode === 'auto' ? 'auto' : body.provider || body.mode));
        } else {
          const delta = body.delta !== undefined ? Number(body.delta) : 1;
          sendJson(res, 200, cycleUsageProvider(delta));
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/event') {
        const body = await readRequestBody(req);
        const agent = ingestEvent(body);
        sendJson(res, 200, { ok: true, agent, snapshot: getSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname.startsWith('/api/desk/') && pathname.endsWith('/press')) {
        const inner = pathname.slice('/api/desk/'.length, -'/press'.length);
        const slotIndex = Number.parseInt(inner, 10);
        const body = await readRequestBody(req);
        const result = pressDesk(slotIndex, body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/action/press') {
        sendJson(res, 200, pressAction());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/action') {
        const body = await readRequestBody(req);
        if (body.action === 'cycle_lounge_camera') {
          sendJson(res, 200, cycleLoungeCamera());
        } else {
          sendJson(res, 200, pressAction());
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/page') {
        const body = await readRequestBody(req);
        if (body.page !== undefined) {
          sendJson(res, 200, setPage(body.page));
        } else {
          const delta =
            body.delta !== undefined
              ? Number(body.delta)
              : body.direction === 'prev'
              ? -1
              : 1;
          sendJson(res, 200, stepPage(delta));
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/filter') {
        const body = await readRequestBody(req);
        if (body.filter !== undefined) {
          sendJson(res, 200, setFilter(body.filter));
        } else {
          const delta = body.delta !== undefined ? Number(body.delta) : 1;
          sendJson(res, 200, cycleFilter(delta));
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/clear-done') {
        sendJson(res, 200, clearDone());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/simulate') {
        const body = await readRequestBody(req);
        const scenario = String(body.scenario || 'demo');
        const snapshot = simulate(scenario);
        sendJson(res, 200, { ok: true, scenario, snapshot });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, getConfig());
        return;
      }

      if (req.method === 'PUT' && pathname === '/api/config') {
        const body = await readRequestBody(req);
        const config = updateConfig(body);
        sendJson(res, 200, { ok: true, config, snapshot: getSnapshot() });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Request failed' });
    }
  }

  async function start() {
    await ensureRenderers();
    if (server) return { host, port: boundPort };

    server = http.createServer((req, res) => {
      handleRequest(req, res);
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server = null;
        reject(err);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.removeListener('error', onError);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      });
    });

    if (autoTickMs && autoTickMs > 0 && !tickTimer) {
      tickTimer = setInterval(() => {
        tick(Date.now());
      }, autoTickMs);
      if (typeof tickTimer.unref === 'function') tickTimer.unref();
    }

    geminiWatcher?.start?.();
    usageEngine.start();

    return { host, port: boundPort };
  }

  async function stop() {
    usageEngine.stop();
    geminiWatcher?.stop?.();
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (!server) return;
    const srv = server;
    server = null;
    await new Promise((resolve) => {
      srv.close(() => resolve());
    });
  }

  return {
    start,
    stop,
    getPort: () => boundPort,
    getSnapshot,
    ingestEvent,
    pressDesk,
    pressAction,
    stepPage,
    setPage,
    cycleFilter,
    setFilter,
    clearDone,
    dismissAgent,
    simulate,
    tick,
    stepLounge,
    cycleLoungeCamera,
    getConfig,
    updateConfig,
    renderDesk,
    renderBanner,
    renderAction,
    renderPageKey,
    renderKnob,
    renderUsageTile,
    cycleUsageProvider,
    setUsageProvider,
    ingestUsage,
    getUsageSnapshot: (now) => usageEngine.getSnapshot(now),
    refreshUsage: (now) => usageEngine.refreshNow(now),
    renderFrame,
    ensureRenderers,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const argvReal = fs.realpathSync(process.argv[1]);
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url));
    return argvReal === selfReal;
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}

if (isMainModule()) {
  const hub = createOfficeHub();
  hub
    .start()
    .then(({ host, port }) => {
      console.log(`Agent Office Hub listening at http://${host}:${port}`);
    })
    .catch((err) => {
      console.error(`Failed to start Agent Office Hub: ${err?.message || err}`);
      process.exit(1);
    });

  const shutdown = async () => {
    await hub.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
