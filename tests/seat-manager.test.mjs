import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createOfficeHub } from '../core/hub-server.mjs';
import { createSeatManager } from '../core/seat-manager.mjs';
import { createStateEngine } from '../core/state-engine.mjs';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-office-seat-test-'));
}

test('pinned desks first and stable dynamic seat assignment without seat jumping', () => {
  const manager = createSeatManager({
    config: {
      pinnedDesks: [
        { slot: 0, label: 'Lead AGY', source: 'antigravity', role: 'Coordinator', avatarId: 2, appName: 'Antigravity' },
        { slot: 5, label: 'Claude', source: 'claude-code', avatarId: 4, appName: 'Terminal' },
      ],
    },
  });

  // Unoccupied pinned desks show idle + pinConfig
  let snap = manager.buildSnapshot([], 1000);
  assert.equal(snap.totalPages, 1);
  assert.equal(snap.desks.length, 10);
  assert.equal(snap.desks[0].pinned, true);
  assert.equal(snap.desks[0].occupied, false);
  assert.equal(snap.desks[0].status, 'idle');
  assert.equal(snap.desks[0].displayName, 'Lead AGY');
  assert.equal(snap.desks[5].pinned, true);
  assert.equal(snap.desks[5].avatarId, 4);

  // Add 2 dynamic agents (skipping pinned slots 0 and 5) + 1 matching pinned agent
  const agents = [
    { agentId: 'dyn-1', source: 'antigravity', role: 'Worker1', displayName: 'Worker1', status: 'working', startedAt: 100, updatedAt: 200 },
    { agentId: 'dyn-2', source: 'antigravity', role: 'Worker2', displayName: 'Worker2', status: 'working', startedAt: 150, updatedAt: 250 },
    { agentId: 'lead-1', source: 'antigravity', role: 'Coordinator', displayName: 'Coordinator', status: 'working', startedAt: 180, updatedAt: 260 },
  ];

  snap = manager.buildSnapshot(agents, 2000);
  assert.equal(snap.desks[0].agentId, 'lead-1');
  assert.equal(snap.desks[0].occupied, true);
  assert.equal(snap.desks[1].agentId, 'dyn-1');
  assert.equal(snap.desks[2].agentId, 'dyn-2');

  // Remove dyn-1 -> dyn-2 MUST stay at slot 2 (not jump to slot 1)
  snap = manager.buildSnapshot([agents[1], agents[2]], 3000);
  assert.equal(snap.desks[1].occupied, false);
  assert.equal(snap.desks[2].agentId, 'dyn-2');

  // New agent dyn-3 fills freed slot 1 while dyn-2 stays at slot 2
  const dyn3 = { agentId: 'dyn-3', source: 'codex', role: 'Codex', displayName: 'Codex', status: 'working', startedAt: 300, updatedAt: 350 };
  snap = manager.buildSnapshot([agents[1], agents[2], dyn3], 4000);
  assert.equal(snap.desks[1].agentId, 'dyn-3');
  assert.equal(snap.desks[2].agentId, 'dyn-2');
});

test('virtual pagination across 15 agents, filters, off-page approvals, and urgentApproval', () => {
  const manager = createSeatManager();
  const agents = [];
  for (let i = 1; i <= 15; i += 1) {
    const isApproval = i === 2 || i === 14;
    agents.push({
      agentId: `ag-${String(i).padStart(2, '0')}`,
      source: i % 2 === 0 ? 'claude-code' : 'antigravity',
      role: `R${i}`,
      displayName: `Bot-${i}`,
      status: isApproval ? 'approval' : i === 3 ? 'done' : 'working',
      toolName: isApproval ? 'run_command' : 'edit_file',
      toolBadge: isApproval ? 'CMD' : 'EDIT',
      startedAt: 1000 + i * 10,
      updatedAt: i === 14 ? 5000 : i === 2 ? 9000 : 10000 + i,
    });
  }

  // Page 0: has approval on page 0 (slot 1) AND page 1 (slot 13 -> globalIndex 13)
  let snap = manager.buildSnapshot(agents, 20000);
  assert.equal(snap.page, 0);
  assert.equal(snap.totalPages, 2);
  assert.equal(snap.counts.total, 15);
  assert.equal(snap.counts.approval, 2);
  assert.equal(snap.counts.done, 1);
  assert.equal(snap.hasApprovalOffPage.prev, false);
  assert.equal(snap.hasApprovalOffPage.next, true);
  // Oldest approval is ag-14 (updatedAt 5000 < 9000)
  assert.equal(snap.urgentApproval?.agentId, 'ag-14');
  assert.equal(snap.urgentApproval?.globalIndex, 13);

  // Page 1: has approval off-page on prev (ag-02), none on next (15 agents -> 10 on p0, 5 on p1)
  manager.setPage(1);
  snap = manager.buildSnapshot(agents, 20000);
  assert.equal(snap.page, 1);
  assert.equal(snap.desks.filter((d) => d.occupied).length, 5);
  assert.equal(snap.hasApprovalOffPage.prev, true);
  assert.equal(snap.hasApprovalOffPage.next, false);

  // Filter: antigravity -> 8 agents (all odd indices 1..15)
  manager.setFilter('antigravity');
  snap = manager.buildSnapshot(agents, 20000);
  assert.equal(snap.filter, 'antigravity');
  assert.equal(snap.totalPages, 1);
  assert.equal(snap.desks.filter((d) => d.occupied).length, 8);
  assert.equal(snap.desks.filter((d) => d.occupied).every((d) => d.source === 'antigravity'), true);

  // Cycle filter: antigravity -> claude-code -> gemini -> all -> active
  assert.equal(manager.cycleFilter(1), 'claude-code');
  assert.equal(manager.cycleFilter(1), 'gemini');
  assert.equal(manager.cycleFilter(1), 'all');
  assert.equal(manager.cycleFilter(1), 'active');

  manager.setFilter('gemini');
  const gemSnap = manager.buildSnapshot(
    [
      ...agents,
      {
        agentId: 'gemini-desktop',
        source: 'gemini',
        role: 'Gemini',
        displayName: 'Gemini',
        status: 'working',
        startedAt: 2000,
        updatedAt: 2000,
      },
    ],
    20000
  );
  assert.equal(gemSnap.filter, 'gemini');
  assert.equal(gemSnap.desks.filter((d) => d.occupied).length, 1);
  assert.equal(gemSnap.desks[0].source, 'gemini');
});

test('hub-server HTTP endpoints, actions, simulation, and config updates work end-to-end', async () => {
  const dir = makeTempDir();
  const configPath = path.join(dir, 'office.config.json');
  const stateFilePath = path.join(dir, 'state.json');
  const focused = [];

  const hub = createOfficeHub({
    port: 0,
    configPath,
    stateFilePath,
    autoTickMs: 0,
    focusApp: (appName) => focused.push(appName),
  });

  try {
    const { port } = await hub.start();
    const base = `http://127.0.0.1:${port}`;

    // GET /
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.equal(html.includes('D200X'), true);

    // POST /api/simulate stress (15 agents -> 2 pages)
    const simRes = await fetch(`${base}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'stress' }),
    });
    assert.equal(simRes.status, 200);
    const simJson = await simRes.json();
    assert.equal(simJson.snapshot.counts.total, 15);
    assert.equal(simJson.snapshot.totalPages, 2);

    // Render endpoints
    const desk0 = await (await fetch(`${base}/api/render/desk/0`)).json();
    assert.equal(desk0.svg.includes('<svg'), true);
    assert.equal(
      desk0.dataUrl.startsWith('data:image/png;base64,') ||
        desk0.dataUrl.startsWith('data:image/svg+xml;base64,'),
      true
    );

    const banner = await (await fetch(`${base}/api/render/banner`)).json();
    assert.equal(banner.svg.includes('458'), true);

    const actionSvg = await (await fetch(`${base}/api/render/action`)).json();
    assert.equal(actionSvg.svg.includes('<svg'), true);

    const pageNext = await (await fetch(`${base}/api/render/page/next`)).json();
    assert.equal(pageNext.svg.includes('<svg'), true);

    const knobPage = await (await fetch(`${base}/api/render/knob/page`)).json();
    assert.equal(knobPage.text, 'P1/2');

    const knobFilter = await (await fetch(`${base}/api/render/knob/filter`)).json();
    assert.equal(knobFilter.text, 'ALL');

    const frame0 = await (await fetch(`${base}/api/render/frame?frame=0`)).json();
    const frame3 = await (await fetch(`${base}/api/render/frame?frame=3`)).json();
    assert.equal(frame0.animated, true);
    assert.equal(frame0.desks.length, 10);
    assert.notEqual(frame0.desks[0].dataUrl, frame3.desks[0].dataUrl);

    // Action press focuses urgent approval
    const actRes = await (await fetch(`${base}/api/action/press`, { method: 'POST', body: '{}' })).json();
    assert.equal(actRes.action, 'focus_approval');
    assert.equal(focused.length >= 1, true);

    // Page & filter endpoints
    const pgRes = await (
      await fetch(`${base}/api/page`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction: 'next' }),
      })
    ).json();
    assert.equal(pgRes.page, 1);

    const fltRes = await (
      await fetch(`${base}/api/filter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delta: 1 }),
      })
    ).json();
    assert.equal(fltRes.filter, 'active');

    // Clear done
    const clrRes = await (await fetch(`${base}/api/clear-done`, { method: 'POST', body: '{}' })).json();
    assert.equal(clrRes.cleared, 2);

    // PUT /api/config & GET /api/config (including animationFps clamping)
    const putRes = await (
      await fetch(`${base}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          animationFps: 99,
          approvalEscalateMs: 1800,
          pinnedDesks: [{ slot: 0, label: 'Boss', source: 'antigravity', avatarId: 6 }],
        }),
      })
    ).json();
    assert.equal(putRes.config.animationFps, 15);
    assert.equal(putRes.config.approvalEscalateMs, 1800);
    const getCfg = await (await fetch(`${base}/api/config`)).json();
    assert.equal(getCfg.pinnedDesks[0].label, 'Boss');
    assert.equal(getCfg.animationFps, 15);

    // Clear all
    const clearAll = await (
      await fetch(`${base}/api/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario: 'clear' }),
      })
    ).json();
    assert.equal(clearAll.snapshot.counts.total, 0);
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hub-server forwards geminiLogDir to Gemini desktop watcher and respects geminiDesktopWatch config', async () => {
  const dir = makeTempDir();
  const logDir = path.join(dir, 'gemini-logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, 'diagnostic20261214-120000-1.log');
  fs.writeFileSync(logFile, '', 'utf8');

  const configPath = path.join(dir, 'office.config.json');
  const stateFilePath = path.join(dir, 'state.json');

  const hub = createOfficeHub({
    port: 0,
    configPath,
    stateFilePath,
    autoTickMs: 0,
    geminiLogDir: logDir,
  });

  try {
    await hub.start();
    fs.appendFileSync(logFile, '[AppFlow] agentModeTask: started\n[ClientTools] Executing function call: write_to_file\n', 'utf8');
    await new Promise((r) => setTimeout(r, 650));
    const snap = hub.getSnapshot();
    const gem = snap.allAgents.find((a) => a.agentId === 'gemini-desktop');
    assert.equal(gem?.source, 'gemini');
    assert.equal(gem?.status, 'working');
    assert.equal(gem?.toolBadge, 'EDIT');
    assert.equal(gem?.appName, 'Gemini');
  } finally {
    await hub.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
