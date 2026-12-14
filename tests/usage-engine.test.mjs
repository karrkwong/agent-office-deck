import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildQuotasFromRpc,
  createAntigravityUsageProvider,
} from '../adapters/usage/antigravity.mjs';
import { createCodexUsageProvider } from '../adapters/usage/codex.mjs';
import { createClaudeCodeUsageProvider } from '../adapters/usage/claude-code.mjs';
import { createTraeUsageProvider } from '../adapters/usage/trae.mjs';
import { createWorkBuddyUsageProvider } from '../adapters/usage/workbuddy.mjs';
import { createUsageEngine } from '../core/usage-engine.mjs';
import { quotaColor, renderUsageTileSvg } from '../renderer/usage-renderer.mjs';
import { createOfficeHub } from '../core/hub-server.mjs';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Antigravity usage provider parses RPC RetrieveUserQuotaSummary incl. Proto3 0% omission', async () => {
  const tmp = makeTmpDir('agy-usage-rpc-');
  try {
    const daemonDir = path.join(tmp, 'antigravity', 'daemon');
    fs.mkdirSync(daemonDir, { recursive: true });
    fs.writeFileSync(
      path.join(daemonDir, 'hub_1.json'),
      JSON.stringify({ pid: process.pid, httpPort: 55111, csrfToken: 'tok123' })
    );

    const nowMs = Date.UTC(2026, 11, 14, 10, 0, 0);
    const provider = createAntigravityUsageProvider({
      geminiDir: tmp,
      now: () => nowMs,
      rpcFetcher: async ({ method }) => {
        assert.equal(method, 'RetrieveUserQuotaSummary');
        return {
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [
                {
                  bucketId: 'gemini-5h',
                  window: '5h',
                  remainingFraction: 0.68,
                  resetTime: new Date(nowMs + 2 * 3600_000 + 15 * 60_000).toISOString(),
                },
                {
                  bucketId: 'gemini-weekly',
                  window: 'weekly',
                  remainingFraction: 0.91,
                  resetTime: new Date(nowMs + 4 * 86400_000).toISOString(),
                },
              ],
            },
            {
              displayName: 'Claude & GPT',
              buckets: [
                {
                  bucketId: 'claude-5h',
                  window: '5h',
                  // Proto3 omits 0.0 remainingFraction when exhausted
                  resetTime: new Date(nowMs + 3600_000).toISOString(),
                },
              ],
            },
          ],
        };
      },
    });

    const snap = await provider.poll(nowMs);
    assert.equal(snap.provider, 'antigravity');
    assert.equal(snap.badge, 'AGY');
    assert.equal(snap.hasData, true);
    assert.equal(snap.primary.title, '5H REMAIN');
    assert.equal(snap.primary.valueText, '68%');
    assert.equal(snap.primary.pct, 68);
    assert.equal(snap.primary.subLeft, '↻ 2h15m');
    assert.equal(snap.primary.subRight, 'W 91%');
    assert.equal(snap.secondary.title, 'WEEKLY');
    assert.equal(snap.secondary.valueText, '91%');
    assert.equal(snap.secondary.pct, 91);

    // Also verify buildQuotasFromRpc GetUserStatus fallback and 0% Proto3 omitted float
    const fallbackQuotas = buildQuotasFromRpc(
      { groups: [] },
      {
        userStatus: {
          cascadeModelConfigData: {
            clientModelConfigs: [
              {
                label: 'Gemini Pro',
                quotaInfo: { resetTime: new Date(nowMs + 1800_000).toISOString() },
              },
            ],
          },
        },
      },
      nowMs
    );
    assert.equal(fallbackQuotas.activePool.remainingPct, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Antigravity usage provider falls back cleanly to disk snapshot when no hub RPC is live', async () => {
  const tmp = makeTmpDir('agy-usage-disk-');
  try {
    const snapPath = path.join(tmp, 'cli-status-snapshot.json');
    const nowMs = Date.UTC(2026, 11, 14, 10, 0, 0);
    fs.writeFileSync(
      snapPath,
      JSON.stringify({
        updatedAtMs: nowMs - 5000,
        quotas: {
          pools: [
            {
              poolKey: 'Gemini',
              poolLabel: 'Gemini',
              remainingFraction: 0.42,
              resetTime: new Date(nowMs + 50 * 60_000).toISOString(),
              weeklyRemainingFraction: 0.8,
              weeklyResetTime: new Date(nowMs + 48 * 3600_000).toISOString(),
            },
          ],
        },
      })
    );
    const provider = createAntigravityUsageProvider({
      geminiDir: path.join(tmp, 'missing'),
      snapshotPaths: [snapPath],
      now: () => nowMs,
    });
    const snap = await provider.poll(nowMs);
    assert.equal(snap.source, 'disk_snapshot');
    assert.equal(snap.primary.valueText, '42%');
    assert.equal(snap.secondary.valueText, '80%');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Codex usage provider parses session jsonl rate_limits (both null secondary and dual quota)', async () => {
  const tmp = makeTmpDir('codex-usage-');
  try {
    const sessDir = path.join(tmp, 'sessions', '2026', '12', '14');
    fs.mkdirSync(sessDir, { recursive: true });
    const file1 = path.join(sessDir, 'rollout-1.jsonl');
    const nowMs = Date.UTC(2026, 11, 14, 10, 0, 0);
    const futureResetSec = Math.floor((nowMs + 3 * 3600_000) / 1000);

    fs.writeFileSync(
      file1,
      [
        JSON.stringify({ timestamp: new Date(nowMs - 60_000).toISOString(), type: 'session_meta', payload: {} }),
        JSON.stringify({
          timestamp: new Date(nowMs - 20_000).toISOString(),
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: { total_tokens: 143499 },
              last_token_usage: { total_tokens: 37481 },
              model_context_window: 258400,
            },
            rate_limits: {
              primary: { used_percent: 16.0, window_minutes: 43200, resets_at: futureResetSec },
              secondary: null,
            },
          },
        }),
      ].join('\n')
    );

    const provider = createCodexUsageProvider({ codexDir: tmp, now: () => nowMs });
    const snap = await provider.poll(nowMs);
    assert.equal(snap.provider, 'codex');
    assert.equal(snap.badge, 'CDX');
    assert.equal(snap.hasData, true);
    assert.equal(snap.primary.title, '30D REMAIN');
    assert.equal(snap.primary.valueText, '84%');
    assert.equal(snap.primary.pct, 84);
    assert.equal(snap.primary.subLeft, '↻ 3h');
    assert.equal(snap.primary.subRight, '143K');
    assert.equal(snap.secondary.title, 'SESSION');
    assert.equal(snap.secondary.valueText, '143K');
    assert.equal(snap.secondary.subLeft, 'CTX 15%');

    // Dual quota (5h + weekly)
    fs.writeFileSync(
      file1,
      JSON.stringify({
        timestamp: new Date(nowMs - 5000).toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { total_tokens: 5000 } },
          rate_limits: {
            primary: { used_percent: 25, window_minutes: 300, resets_at: Math.floor((nowMs + 7200_000) / 1000) },
            secondary: { used_percent: 10, window_minutes: 10080, resets_at: Math.floor((nowMs + 5 * 86400_000) / 1000) },
          },
        },
      }) + '\n'
    );

    const snap2 = await provider.poll(nowMs);
    assert.equal(snap2.primary.title, '5H REMAIN');
    assert.equal(snap2.primary.valueText, '75%');
    assert.equal(snap2.primary.subRight, 'W 90%');
    assert.equal(snap2.secondary.title, 'WEEKLY');
    assert.equal(snap2.secondary.valueText, '90%');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Claude Code usage provider deduplicates streamed messages and aggregates 5h vs 7d cost/tokens', async () => {
  const tmp = makeTmpDir('claude-usage-');
  try {
    const projDir = path.join(tmp, 'projects', 'demo');
    fs.mkdirSync(projDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 14, 15, 0, 0);

    const lines = [
      // Streamed duplicate 1a & 1b sharing msg_1:req_1 inside 5h block (1M output Sonnet = $15)
      JSON.stringify({
        timestamp: new Date(nowMs - 2 * 3600_000).toISOString(),
        requestId: 'req_1',
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4',
          usage: { input_tokens: 1000, output_tokens: 100 },
        },
      }),
      JSON.stringify({
        timestamp: new Date(nowMs - 2 * 3600_000).toISOString(),
        requestId: 'req_1',
        message: {
          id: 'msg_1',
          model: 'claude-sonnet-4',
          usage: { input_tokens: 500_000, output_tokens: 100_000 },
        },
      }),
      // Older entry (2 days ago, outside 5h, inside 7d)
      JSON.stringify({
        timestamp: new Date(nowMs - 2 * 86400_000).toISOString(),
        requestId: 'req_2',
        message: {
          id: 'msg_2',
          model: 'claude-sonnet-4',
          usage: { input_tokens: 1_000_000, output_tokens: 0 },
        },
      }),
    ];
    fs.writeFileSync(path.join(projDir, 'session.jsonl'), lines.join('\n'));

    const provider = createClaudeCodeUsageProvider({ claudeDirs: [tmp], now: () => nowMs });
    const snap = await provider.poll(nowMs);
    assert.equal(snap.provider, 'claude-code');
    assert.equal(snap.badge, 'CLAUDE');
    assert.equal(snap.hasData, true);
    assert.equal(snap.primary.title, '5H COST');
    // 0.5M * $3 + 0.1M * $15 = $1.5 + $1.5 = $3.00
    assert.equal(snap.primary.valueText, '$3.00');
    assert.equal(snap.primary.subRight, '600K');
    assert.equal(snap.primary.subLeft, '↻ 3h');
    // 7d adds 1M input * $3 = $6.00, 1.6M tokens
    assert.equal(snap.secondary.title, '7D COST');
    assert.equal(snap.secondary.valueText, '$6.00');
    assert.equal(snap.secondary.subRight, '1.6M');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Trae and WorkBuddy providers report detected cloud apps cleanly', async () => {
  const tmp = makeTmpDir('trae-wb-usage-');
  try {
    const traeDir = path.join(tmp, '.trae-cn');
    fs.mkdirSync(path.join(traeDir, 'work', 'proj-1'), { recursive: true });
    fs.mkdirSync(path.join(traeDir, 'work', 'proj-2'), { recursive: true });

    const trae = createTraeUsageProvider({ dirs: [traeDir], appPaths: [] });
    const traeSnap = await trae.poll(Date.now());
    assert.equal(traeSnap.detected, true);
    assert.equal(traeSnap.hasData, false);
    assert.equal(traeSnap.mode, 'cloud');
    assert.equal(traeSnap.primary.valueText, 'CLOUD');
    assert.equal(traeSnap.secondary.valueText, '2');

    const wbMissing = createWorkBuddyUsageProvider({
      dirs: [path.join(tmp, 'missing-wb')],
      appPaths: [],
    });
    const wbMissingSnap = await wbMissing.poll(Date.now());
    assert.equal(wbMissingSnap.detected, false);
    assert.equal(wbMissingSnap.mode, 'unavailable');

    const wbDir = path.join(tmp, '.workbuddy');
    fs.mkdirSync(wbDir, { recursive: true });
    fs.writeFileSync(path.join(wbDir, 'quota.json'), JSON.stringify({ remainingPct: 73 }));
    const wbLocal = createWorkBuddyUsageProvider({ dirs: [wbDir], appPaths: [] });
    const wbLocalSnap = await wbLocal.poll(Date.now());
    assert.equal(wbLocalSnap.detected, true);
    assert.equal(wbLocalSnap.hasData, true);
    assert.equal(wbLocalSnap.primary.valueText, '73%');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('UsageEngine AUTO switches with 8s hysteresis, frontmost app stickiness, manual lock cycle, and HTTP push override', async () => {
  let nowMs = Date.UTC(2026, 11, 14, 12, 0, 0);
  const makeMockProvider = (provider, badge, valueText, hasData = true, lastActivityAt = nowMs) => ({
    provider,
    label: provider,
    badge,
    async poll() {
      return {
        provider,
        label: provider,
        badge,
        accent: ['#38BDF8', '#6366F1', '#A78BFA'],
        mode: hasData ? 'quota' : 'cloud',
        detected: true,
        hasData,
        primary: { title: '5H', valueText, pct: hasData ? 80 : null, tone: hasData ? 'quota' : 'muted', subLeft: 'live', subRight: badge },
        secondary: { title: 'WK', valueText: '90%', pct: 90, tone: 'quota', subLeft: 'wk', subRight: badge },
        updatedAt: lastActivityAt,
        lastActivityAt,
        stale: false,
        source: 'mock',
      };
    },
  });

  const engine = createUsageEngine({
    now: () => nowMs,
    enablePolling: false,
    enableFrontmostWatch: false,
    providers: [
      makeMockProvider('antigravity', 'AGY', '68%', true, nowMs - 10_000),
      makeMockProvider('codex', 'CDX', '84%', true, nowMs - 5_000),
      makeMockProvider('claude-code', 'CLAUDE', '$3.00', true, nowMs - 60_000),
      makeMockProvider('trae', 'TRAE', 'CLOUD', false, 0),
    ],
  });

  await engine.refreshNow(nowMs);
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'antigravity');

  // Agent activity hysteresis: switch while Antigravity is still active takes >= 8s
  engine.syncAgents(
    [
      { agentId: 'a1', source: 'antigravity', status: 'working', updatedAt: nowMs - 1000 },
      { agentId: 'c1', source: 'codex', status: 'working', updatedAt: nowMs },
    ],
    nowMs
  );
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'antigravity');

  nowMs += 4000; // 4s < 8s -> still Antigravity
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'antigravity');

  nowMs += 4500; // >= 8s -> switches to Codex
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'codex');

  // Frontmost app when idle: Terminal picks most recent CLI ('codex'), Chrome keeps sticky, Trae switches to 'trae'
  engine.syncAgents([], nowMs);
  engine.setFrontmostAppForTest('Terminal', nowMs);
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'codex');

  engine.setFrontmostAppForTest('Google Chrome', nowMs);
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'codex'); // sticky on non-AI app

  engine.setFrontmostAppForTest('TRAE SOLO CN', nowMs);
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'trae');

  // Push live metrics for trae -> upgrades cloud to live quota immediately
  engine.ingestUsagePush({ provider: 'trae', remainingPct: 82, weeklyRemainingPct: 95 }, nowMs);
  const afterPush = engine.getSnapshot(nowMs);
  assert.equal(afterPush.activeProvider, 'trae');
  assert.equal(afterPush.active.hasData, true);
  assert.equal(afterPush.active.primary.valueText, '82%');
  assert.equal(afterPush.active.secondary.valueText, '95%');

  // Cycle providers: AUTO -> antigravity -> codex -> ... -> back to AUTO
  const c1 = engine.cycleProvider(1, nowMs);
  assert.equal(c1.selectionMode, 'pinned');
  assert.equal(c1.activeProvider, 'antigravity');

  // While pinned, active codex agent should NOT override lock
  engine.syncAgents([{ agentId: 'c2', source: 'codex', status: 'working', updatedAt: nowMs }], nowMs);
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'antigravity');

  // Reset to auto
  engine.setProvider('auto', nowMs);
  assert.equal(engine.getSnapshot(nowMs).selectionMode, 'auto');
  assert.equal(engine.getSnapshot(nowMs).activeProvider, 'codex');
});

test('renderUsageTileSvg renders crisp 200x200 SVG & quota colors for AUTO and LOCK modes', () => {
  assert.equal(quotaColor(75), '#3ECF6B');
  assert.equal(quotaColor(35), '#E3B341');
  assert.equal(quotaColor(15), '#E8893C');
  assert.equal(quotaColor(5), '#E3434C');

  const usageState = {
    selectionMode: 'pinned',
    activeProvider: 'codex',
    active: {
      provider: 'codex',
      badge: 'CDX',
      accent: ['#10B981', '#34D399', '#2DD4BF'],
      hasData: true,
      primary: { title: '5H REMAIN', valueText: '75%', pct: 75, tone: 'quota', subLeft: '↻ 2h', subRight: 'W 90%' },
      secondary: { title: 'WEEKLY', valueText: '90%', pct: 90, tone: 'quota', subLeft: '↻ 4d', subRight: '5h 75%' },
    },
  };

  const p = renderUsageTileSvg(usageState, 'primary');
  assert.equal(p.animated, false);
  assert.ok(p.svg.includes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"'));
  assert.ok(p.svg.includes('>CDX<'));
  assert.ok(p.svg.includes('>75%<'));
  assert.ok(p.svg.includes('>LOCK<'));
  assert.ok(p.dataUrl.startsWith('data:image/svg+xml;base64,'));

  const s = renderUsageTileSvg({ ...usageState, selectionMode: 'auto' }, 'secondary');
  assert.ok(s.svg.includes('>AUTO<'));
  assert.ok(s.svg.includes('>90%<'));
});

test('Hub HTTP API exposes /api/usage, /api/usage/cycle, and usage tiles in /api/render/frame', async () => {
  const hub = createOfficeHub({
    port: 0,
    persist: false,
    stateFilePath: null,
    autoTickMs: 0,
    enableGeminiDesktopWatcher: false,
    enableUsageMonitor: false,
    enableFrontmostWatch: false,
    usageProviders: [
      {
        provider: 'antigravity',
        label: 'Antigravity',
        badge: 'AGY',
        async poll() {
          return {
            provider: 'antigravity',
            label: 'Antigravity',
            badge: 'AGY',
            accent: ['#4285F4', '#7C3AED', '#A78BFA'],
            mode: 'quota',
            detected: true,
            hasData: true,
            primary: { title: '5H REMAIN', valueText: '65%', pct: 65, tone: 'quota', subLeft: '↻ 1h', subRight: 'W 80%' },
            secondary: { title: 'WEEKLY', valueText: '80%', pct: 80, tone: 'quota', subLeft: '↻ 3d', subRight: '5h 65%' },
            updatedAt: Date.now(),
            lastActivityAt: Date.now(),
            stale: false,
            source: 'mock',
          };
        },
      },
    ],
  });

  const { host, port } = await hub.start();
  try {
    await hub.refreshUsage();
    const base = `http://${host}:${port}`;

    const uRes = await fetch(`${base}/api/usage`);
    assert.equal(uRes.status, 200);
    const uJson = await uRes.json();
    assert.equal(uJson.activeProvider, 'antigravity');
    assert.equal(uJson.active.primary.valueText, '65%');

    const pushRes = await fetch(`${base}/api/usage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'custom-bot', badge: 'CBOT', remainingPct: 55 }),
    });
    assert.equal(pushRes.status, 200);
    const pushJson = await pushRes.json();
    assert.equal(pushJson.usage.providers['custom-bot'].primary.valueText, '55%');

    const cycleRes = await fetch(`${base}/api/usage/cycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'custom-bot' }),
    });
    const cycleJson = await cycleRes.json();
    assert.equal(cycleJson.usage.selectionMode, 'pinned');
    assert.equal(cycleJson.usage.activeProvider, 'custom-bot');

    const frameRes = await fetch(`${base}/api/render/frame?frame=0`);
    const frameJson = await frameRes.json();
    assert.ok(frameJson.usagePrimary.dataUrl.startsWith('data:image/svg+xml;base64,'));
    assert.ok(frameJson.usageSecondary.dataUrl.startsWith('data:image/svg+xml;base64,'));
    assert.equal(frameJson.usagePrimary.animated, false);
  } finally {
    await hub.stop();
  }
});
