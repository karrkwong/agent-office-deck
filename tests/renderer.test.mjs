import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';

import {
  renderDeskSvg,
  clearDeskRenderCache,
  getDeskRenderCacheSize
} from '../renderer/desk-renderer.mjs';
import {
  renderBannerSvg,
  renderActionKeySvg,
  renderPageKeySvg,
  renderPageKnobSvg,
  renderFilterKnobSvg,
  clearBannerRenderCache
} from '../renderer/banner-renderer.mjs';
import { LruCache } from '../renderer/ui-palette.mjs';

/**
 * Strict pure-JS XML well-formedness validator for generated SVGs.
 */
function assertValidSvgXml(svg, expectedWidth, expectedHeight) {
  assert.equal(typeof svg, 'string');
  assert.ok(svg.startsWith('<svg '), 'SVG must start with <svg ');
  assert.ok(svg.endsWith('</svg>'), 'SVG must end with </svg>');
  assert.ok(svg.includes(`width="${expectedWidth}"`), `Expected width="${expectedWidth}"`);
  assert.ok(svg.includes(`height="${expectedHeight}"`), `Expected height="${expectedHeight}"`);
  assert.ok(
    svg.includes(`viewBox="0 0 ${expectedWidth} ${expectedHeight}"`),
    `Expected viewBox="0 0 ${expectedWidth} ${expectedHeight}"`
  );

  // Disallow illegal XML 1.0 control characters
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(svg), false, 'Illegal XML control char');

  const stack = [];
  let i = 0;
  const len = svg.length;

  while (i < len) {
    const lt = svg.indexOf('<', i);
    if (lt === -1) {
      const text = svg.slice(i);
      assertValidTextSegment(text);
      break;
    }
    if (lt > i) {
      assertValidTextSegment(svg.slice(i, lt));
    }
    const gt = svg.indexOf('>', lt + 1);
    assert.notEqual(gt, -1, 'Unclosed < tag');

    const rawTag = svg.slice(lt + 1, gt);
    assert.equal(rawTag.includes('<'), false, 'Nested < inside tag');

    if (rawTag.startsWith('/')) {
      const closeName = rawTag.slice(1).trim();
      assert.ok(stack.length > 0, `Unexpected closing tag </${closeName}>`);
      const openName = stack.pop();
      assert.equal(closeName, openName, `Mismatched closing tag </${closeName}> for <${openName}>`);
    } else {
      const selfClosing = rawTag.endsWith('/');
      const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag.trim();
      const spaceIdx = body.search(/\s/);
      const tagName = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
      assert.match(tagName, /^[a-zA-Z_:][\w:.-]*$/, `Invalid tag name: ${tagName}`);

      const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
      assertValidAttributes(attrStr);

      if (!selfClosing) {
        stack.push(tagName);
      }
    }

    i = gt + 1;
  }

  assert.equal(stack.length, 0, `Unclosed XML tags remaining: ${stack.join(', ')}`);
}

function assertValidTextSegment(text) {
  assert.equal(text.includes('>'), false, `Unescaped > in text: ${text}`);
  assertValidEntities(text);
}

function assertValidEntities(str) {
  let idx = 0;
  while (true) {
    const amp = str.indexOf('&', idx);
    if (amp === -1) break;
    const semi = str.indexOf(';', amp + 1);
    assert.notEqual(semi, -1, `Unescaped & in: ${str}`);
    const entity = str.slice(amp, semi + 1);
    assert.match(
      entity,
      /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);$/,
      `Invalid XML entity: ${entity}`
    );
    idx = semi + 1;
  }
}

function assertValidAttributes(attrStr) {
  let rest = attrStr.trim();
  const seen = new Set();
  while (rest.length > 0) {
    const match = rest.match(/^([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"(?:\s+(.*))?$/s);
    assert.ok(match, `Malformed attribute near: ${rest}`);
    const [, name, value, tail] = match;
    assert.equal(seen.has(name), false, `Duplicate attribute: ${name}`);
    seen.add(name);
    assert.equal(value.includes('<'), false, `Unescaped < in attribute ${name}`);
    assertValidEntities(value);
    rest = (tail || '').trim();
  }
}

function assertValidDataUrl(res, expectedWidth = 200, expectedHeight = 200) {
  if (res.dataUrl.startsWith('data:image/png;base64,')) {
    const b64 = res.dataUrl.slice('data:image/png;base64,'.length);
    const buf = Buffer.from(b64, 'base64');
    assert.ok(buf.length > 33, 'PNG buffer too short');
    assert.equal(buf[0], 137);
    assert.equal(buf[1], 80);
    assert.equal(buf[2], 78);
    assert.equal(buf[3], 71);
    assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
    assert.equal(buf.readUInt32BE(16), expectedWidth);
    assert.equal(buf.readUInt32BE(20), expectedHeight);
    return;
  }
  const expected = `data:image/svg+xml;base64,${Buffer.from(res.svg, 'utf8').toString('base64')}`;
  assert.equal(res.dataUrl, expected);
}

test('renderDeskSvg supports smooth entering and leaving commute transitions', () => {
  clearDeskRenderCache();

  const entering = renderDeskSvg(
    makeDeskSlot({
      status: 'working',
      displayName: 'Walker',
      transition: { phase: 'entering', progress: 0.5 },
    }),
    0
  );
  assert.equal(entering.animated, true);
  assertValidDataUrl(entering, 200, 200);

  const leaving = renderDeskSvg(
    makeDeskSlot({
      occupied: false,
      status: 'idle',
      displayName: '',
      transition: {
        phase: 'leaving',
        progress: 0.4,
        prevSlot: { avatarId: 2, status: 'done', displayName: 'Walker' },
      },
    }),
    0
  );
  assert.equal(leaving.animated, true);
  assertValidDataUrl(leaving, 200, 200);
  assert.notEqual(entering.dataUrl, leaving.dataUrl);
});

function makeDeskSlot(overrides = {}) {
  return {
    slotIndex: 0,
    globalIndex: 0,
    pinned: false,
    pinConfig: null,
    occupied: true,
    agentId: 'agent-1',
    source: 'antigravity',
    kind: 'main',
    role: 'Builder',
    displayName: 'Nova',
    status: 'working',
    toolName: 'edit_file',
    toolBadge: 'EDIT',
    avatarId: 0,
    appName: 'Antigravity',
    startedAt: 1000,
    updatedAt: 2000,
    doneAt: null,
    reason: '',
    ...overrides
  };
}

function makeSnapshot(overrides = {}) {
  return {
    version: 1,
    updatedAt: 1000,
    page: 0,
    totalPages: 2,
    filter: 'all',
    counts: {
      total: 4,
      working: 2,
      approval: 0,
      done: 1,
      error: 0,
      idle: 1
    },
    hasApprovalOffPage: { prev: false, next: false },
    urgentApproval: null,
    desks: [],
    allAgents: [],
    config: {},
    ...overrides
  };
}

test('renderDeskSvg renders all 5 states with exact dimensions, crispEdges, dataUrl, and animation flags', () => {
  clearDeskRenderCache();

  // 1. idle (unoccupied)
  const unoccupied = makeDeskSlot({
    occupied: false,
    pinned: false,
    status: 'idle',
    source: null,
    displayName: '',
    toolBadge: ''
  });
  const idle0 = renderDeskSvg(unoccupied, 0);
  const idle1 = renderDeskSvg(unoccupied, 1);
  assert.equal(idle0.animated, false);
  assert.equal(idle0.svg, idle1.svg);
  assert.ok(idle0.svg.includes('shape-rendering="crispEdges"'));
  assertValidSvgXml(idle0.svg, 200, 200);
  assertValidDataUrl(idle0);

  // 2. idle (pinned)
  const pinnedIdle = makeDeskSlot({
    occupied: false,
    pinned: true,
    status: 'idle',
    displayName: 'PinnedBot',
    toolBadge: ''
  });
  const pIdle0 = renderDeskSvg(pinnedIdle, 0);
  const pIdle1 = renderDeskSvg(pinnedIdle, 1);
  assert.equal(pIdle0.animated, false);
  assert.equal(pIdle0.svg, pIdle1.svg);
  assert.notEqual(pIdle0.svg, idle0.svg);
  assert.ok(pIdle0.svg.includes('PinnedBot'));
  assert.ok(pIdle0.svg.includes('PIN'));
  assertValidSvgXml(pIdle0.svg, 200, 200);
  assertValidDataUrl(pIdle0);

  // 3. working (animated 8-frame cycle)
  const working = makeDeskSlot({ status: 'working', toolBadge: 'EDIT' });
  const workFrames = new Set();
  for (let f = 0; f < 8; f++) {
    const res = renderDeskSvg(working, f);
    assert.equal(res.animated, true);
    assert.ok(res.svg.includes('shape-rendering="crispEdges"'));
    assert.ok(res.svg.includes('EDIT'));
    assertValidSvgXml(res.svg, 200, 200);
    assertValidDataUrl(res, 200, 200);
    workFrames.add(res.dataUrl);
  }
  assert.ok(workFrames.size >= 6, `Expected smooth multi-frame cycle for working, got ${workFrames.size} distinct frames`);
  assert.equal(renderDeskSvg(working, 8).dataUrl, renderDeskSvg(working, 0).dataUrl, 'Frame 8 should wrap to frame 0');

  // 4. approval (animated 8-frame cycle, flashing border + toolBadge)
  const approval = makeDeskSlot({ status: 'approval', toolBadge: 'CMD', displayName: 'DeployBot' });
  const appFrames = new Set();
  for (let f = 0; f < 8; f++) {
    const res = renderDeskSvg(approval, f);
    assert.equal(res.animated, true);
    assert.ok(res.svg.includes('CMD'));
    assert.ok(res.svg.includes('DeployBot'));
    assertValidSvgXml(res.svg, 200, 200);
    assertValidDataUrl(res, 200, 200);
    appFrames.add(res.dataUrl);
  }
  assert.ok(appFrames.size >= 4, `Expected multi-frame approval cycle, got ${appFrames.size}`);
  assert.equal(renderDeskSvg(approval, 8).dataUrl, renderDeskSvg(approval, 0).dataUrl);

  // 5. done (animated emerald waiting interval with 5 distinct waiting activities)
  const done = makeDeskSlot({ status: 'done', toolBadge: '', displayName: 'DoneBot' });
  const doneFrames = new Set();
  for (let f = 0; f < 8; f++) {
    const res = renderDeskSvg(done, f);
    assert.equal(res.animated, true);
    assert.ok(res.svg.includes('#10b981'));
    assertValidSvgXml(res.svg, 200, 200);
    assertValidDataUrl(res, 200, 200);
    doneFrames.add(res.dataUrl);
  }
  assert.ok(doneFrames.size >= 4, `Expected multi-frame done waiting animation, got ${doneFrames.size}`);
  assert.equal(renderDeskSvg(done, 8).dataUrl, renderDeskSvg(done, 0).dataUrl);

  const doneModeOutputs = new Set();
  for (let mode = 0; mode < 5; mode++) {
    const mRes = renderDeskSvg(makeDeskSlot({ status: 'done', displayName: 'WaitBot', doneMode: mode }), 3);
    assertValidDataUrl(mRes, 200, 200);
    doneModeOutputs.add(mRes.dataUrl);
  }
  assert.equal(doneModeOutputs.size, 5, 'All 5 doneMode waiting activities should render distinct visuals');

  // 6. error (animated 8-frame rising smoke)
  const err = makeDeskSlot({ status: 'error', toolBadge: '', displayName: 'CrashBot' });
  const errFrames = new Set();
  for (let f = 0; f < 8; f++) {
    const res = renderDeskSvg(err, f);
    assert.equal(res.animated, true);
    assertValidSvgXml(res.svg, 200, 200);
    assertValidDataUrl(res, 200, 200);
    errFrames.add(res.dataUrl);
  }
  assert.ok(errFrames.size >= 6, `Expected smooth 8-frame smoke cycle for error, got ${errFrames.size}`);
  assert.equal(renderDeskSvg(err, 8).dataUrl, renderDeskSvg(err, 0).dataUrl);
});

test('renderDeskSvg renders 8 distinct employee avatars and all 5 source badges', () => {
  clearDeskRenderCache();

  const avatarDataUrls = new Set();
  for (let avatarId = 0; avatarId < 8; avatarId++) {
    const res = renderDeskSvg(makeDeskSlot({ avatarId, displayName: `Emp${avatarId}` }), 0);
    assertValidSvgXml(res.svg, 200, 200);
    assertValidDataUrl(res, 200, 200);
    avatarDataUrls.add(res.dataUrl);
  }
  assert.equal(avatarDataUrls.size, 8, 'All 8 avatarId skins should produce distinct output');

  const expectedBadges = [
    ['antigravity', 'AGY'],
    ['claude-code', 'CC'],
    ['codex', 'CDX'],
    ['openclaw', 'OCW'],
    ['custom', 'API']
  ];
  for (const [source, badge] of expectedBadges) {
    const res = renderDeskSvg(makeDeskSlot({ source }), 0);
    assert.ok(res.svg.includes(`>${badge}<`), `Expected source badge ${badge} for ${source}`);
    assertValidSvgXml(res.svg, 200, 200);
  }
});

test('renderDeskSvg escapes special XML characters safely and uses frame-level LRU cache', () => {
  clearDeskRenderCache();

  const tricky = makeDeskSlot({
    displayName: 'A&B <1> "2"',
    status: 'approval',
    toolBadge: 'A&C'
  });
  const first = renderDeskSvg(tricky, 0);
  const second = renderDeskSvg(tricky, 0);
  assert.strictEqual(first, second, 'LRU cache should return exact cached object on repeat hit');
  assert.ok(getDeskRenderCacheSize() >= 1);
  assertValidSvgXml(first.svg, 200, 200);
  assertValidDataUrl(first);

  // Verify LRU eviction semantics directly
  const lru = new LruCache(2);
  lru.set('a', 1);
  lru.set('b', 2);
  assert.equal(lru.get('a'), 1); // promotes 'a'
  lru.set('c', 3); // evicts 'b'
  assert.equal(lru.get('b'), undefined);
  assert.equal(lru.get('a'), 1);
  assert.equal(lru.get('c'), 3);
});

test('renderBannerSvg renders 458x196 wide banner with reception stats and urgent approval callout', () => {
  clearBannerRenderCache();

  const calmSnap = makeSnapshot({
    page: 1,
    totalPages: 3,
    filter: 'antigravity',
    counts: { total: 5, working: 3, approval: 0, done: 2, error: 0, idle: 0 }
  });
  const calm0 = renderBannerSvg(calmSnap, 0);
  const calm1 = renderBannerSvg(calmSnap, 1);
  assert.equal(calm0.animated, true);
  assert.notEqual(calm0.dataUrl, calm1.dataUrl, 'Living Break Room animates even when calm');
  assertValidSvgXml(calm0.svg, 458, 196);
  assertValidDataUrl(calm0, 458, 196);

  const urgentSnap = makeSnapshot({
    counts: { total: 4, working: 2, approval: 1, done: 0, error: 1, idle: 0 },
    urgentApproval: makeDeskSlot({
      slotIndex: 3,
      displayName: 'Urgent <Bot> & Co',
      toolBadge: 'ASK',
      source: 'claude-code',
      status: 'approval'
    })
  });
  const urg0 = renderBannerSvg(urgentSnap, 0);
  const urg1 = renderBannerSvg(urgentSnap, 1);
  assert.equal(urg0.animated, true);
  assert.notEqual(urg0.dataUrl, urg1.dataUrl);
  assert.ok(urg0.svg.includes('DESK 4'));
  assert.ok(urg0.svg.includes('[ASK]'));
  assert.ok(urg0.svg.includes('CC'));
  assertValidSvgXml(urg0.svg, 458, 196);
  assertValidSvgXml(urg1.svg, 458, 196);
  assertValidDataUrl(urg0, 458, 196);
});

test('renderActionKeySvg handles WAIT N (animated), CLEAR (green static), and OFFICE (static)', () => {
  clearBannerRenderCache();

  const waitSnap = makeSnapshot({ counts: { total: 3, working: 1, approval: 2, done: 1, error: 0, idle: 0 } });
  const wait0 = renderActionKeySvg(waitSnap, 0);
  const wait1 = renderActionKeySvg(waitSnap, 1);
  assert.equal(wait0.animated, true);
  assert.notEqual(wait0.svg, wait1.svg);
  assert.ok(wait0.svg.includes('WAIT 2'));
  assertValidSvgXml(wait0.svg, 200, 200);
  assertValidDataUrl(wait0);

  const clearSnap = makeSnapshot({ counts: { total: 2, working: 0, approval: 0, done: 2, error: 0, idle: 0 } });
  const clr0 = renderActionKeySvg(clearSnap, 0);
  const clr1 = renderActionKeySvg(clearSnap, 1);
  assert.equal(clr0.animated, false);
  assert.equal(clr0.svg, clr1.svg);
  assert.ok(clr0.svg.includes('CLEAR'));
  assert.ok(clr0.svg.includes('#10b981'));
  assertValidSvgXml(clr0.svg, 200, 200);
  assertValidDataUrl(clr0);

  const officeSnap = makeSnapshot({ counts: { total: 1, working: 1, approval: 0, done: 0, error: 0, idle: 0 } });
  const off0 = renderActionKeySvg(officeSnap, 0);
  assert.equal(off0.animated, false);
  assert.ok(off0.svg.includes('OFFICE'));
  assertValidSvgXml(off0.svg, 200, 200);
  assertValidDataUrl(off0);
});

test('renderPageKeySvg handles prev/next and off-page approval alert dot', () => {
  clearBannerRenderCache();

  const noAlertSnap = makeSnapshot({ page: 1, totalPages: 3, hasApprovalOffPage: { prev: false, next: false } });
  const prevQuiet = renderPageKeySvg('prev', noAlertSnap, 0);
  const prevQuiet1 = renderPageKeySvg('prev', noAlertSnap, 1);
  assert.equal(prevQuiet.animated, false);
  assert.equal(prevQuiet.svg, prevQuiet1.svg);
  assert.ok(prevQuiet.svg.includes('PREV'));
  assertValidSvgXml(prevQuiet.svg, 200, 200);
  assertValidDataUrl(prevQuiet);

  const alertSnap = makeSnapshot({ page: 0, totalPages: 2, hasApprovalOffPage: { prev: false, next: true } });
  const nextAlert0 = renderPageKeySvg('next', alertSnap, 0);
  const nextAlert1 = renderPageKeySvg('next', alertSnap, 1);
  assert.equal(nextAlert0.animated, true);
  assert.notEqual(nextAlert0.svg, nextAlert1.svg);
  assert.ok(nextAlert0.svg.includes('NEXT'));
  assert.ok(nextAlert0.svg.includes('#dc2626'), 'Red alert dot should be rendered');
  assertValidSvgXml(nextAlert0.svg, 200, 200);
  assertValidDataUrl(nextAlert0);
});

test('renderPageKnobSvg and renderFilterKnobSvg return valid 200x200 SVG, dataUrl, and short text', () => {
  clearBannerRenderCache();

  const pageKnob = renderPageKnobSvg(makeSnapshot({ page: 0, totalPages: 2 }));
  assert.equal(pageKnob.text, 'P1/2');
  assertValidSvgXml(pageKnob.svg, 200, 200);
  assertValidDataUrl(pageKnob);

  const filterCases = [
    ['all', 'ALL'],
    ['active', 'ACT'],
    ['antigravity', 'AGY'],
    ['claude-code', 'CC']
  ];
  for (const [filter, expectedText] of filterCases) {
    const knob = renderFilterKnobSvg(makeSnapshot({ filter }));
    assert.equal(knob.text, expectedText);
    assertValidSvgXml(knob.svg, 200, 200);
    assertValidDataUrl(knob);
  }
});

test('renderBannerSvg slices 458x196 lounge viewport distinctly across camera.x = 0 and 362', () => {
  clearBannerRenderCache();

  const snapCafe = makeSnapshot({
    lounge: {
      doorOpen: false,
      doorOpenAmount: 0,
      doorMode: 'idle',
      loungeCount: 10,
      deskCount: 0,
      hasTransitioning: false,
      camera: { x: 0, targetX: 0, worldWidth: 820, viewportWidth: 458, mode: 'patrol', zoneLabel: 'CAFE', isMoving: false },
    },
  });
  const snapDoor = makeSnapshot({
    lounge: {
      doorOpen: false,
      doorOpenAmount: 0,
      doorMode: 'idle',
      loungeCount: 10,
      deskCount: 0,
      hasTransitioning: false,
      camera: { x: 362, targetX: 362, worldWidth: 820, viewportWidth: 458, mode: 'patrol', zoneLabel: 'PLAY', isMoving: false },
    },
  });

  const viewCafe = renderBannerSvg(snapCafe, 0);
  const viewDoor = renderBannerSvg(snapDoor, 0);
  assertValidDataUrl(viewCafe, 458, 196);
  assertValidDataUrl(viewDoor, 458, 196);
  assert.notEqual(viewCafe.dataUrl, viewDoor.dataUrl);
});

test('renderDeskSvg renders all cross-desk visit overlays as valid 200x200 PNGs', () => {
  clearDeskRenderCache();

  const overlayCases = [
    { role: 'source_leave', progress: 0.5, facingRight: true, visitorAvatarId: 0, targetSlot: 3, visitType: 'fetch' },
    { role: 'source_away', progress: 0, facingRight: true, visitorAvatarId: 0, targetSlot: 3, visitType: 'fetch' },
    { role: 'relay_walk', progress: 0.5, facingRight: false, visitorAvatarId: 0, targetSlot: 0, visitType: 'fetch', carryingDoc: true },
    { role: 'target_visit', progress: 0.8, facingRight: false, visitorAvatarId: 0, targetSlot: 3, visitType: 'fetch', isArchive: true, targetLabel: 'AGY-3F9A' },
    { role: 'target_visit', progress: 0.4, facingRight: false, visitorAvatarId: 0, targetSlot: 1, visitType: 'chat', isArchive: false },
    { role: 'source_return', progress: 0.5, facingRight: false, visitorAvatarId: 0, targetSlot: 3, visitType: 'fetch', carryingDoc: true },
  ];

  const seenUrls = new Set();
  for (const visitOverlay of overlayCases) {
    const isEmptySlot = visitOverlay.role === 'relay_walk' || visitOverlay.isArchive;
    const res = renderDeskSvg(
      makeDeskSlot({
        occupied: !isEmptySlot,
        status: isEmptySlot ? 'idle' : 'working',
        displayName: isEmptySlot ? '' : 'Main',
        visitOverlay,
      }),
      2
    );
    assert.equal(res.animated, true);
    assertValidDataUrl(res, 200, 200);
    seenUrls.add(res.dataUrl);
  }
  assert.equal(seenUrls.size, overlayCases.length);
});

test('renderDeskSvg animates target_visit across walk-in, interact, and walk-out phases', () => {
  clearDeskRenderCache();
  const walkPhases = [0.10, 0.50, 0.90].map((progress) =>
    renderDeskSvg(
      makeDeskSlot({
        occupied: true,
        status: 'working',
        displayName: 'Host',
        visitOverlay: {
          role: 'target_visit',
          progress,
          enterFromLeft: true,
          visitorAvatarId: 0,
          targetSlot: 1,
          visitType: 'chat',
          isArchive: false,
        },
      }),
      1
    )
  );
  for (const res of walkPhases) {
    assertValidDataUrl(res, 200, 200);
  }
  assert.equal(new Set(walkPhases.map((r) => r.dataUrl)).size, 3);
});

test('renderDeskSvg renders Swarm deliver handoff phases, source_queued badge, and coordinator LEAD crown', () => {
  clearDeskRenderCache();

  const leadDesk = renderDeskSvg(
    makeDeskSlot({
      occupied: true,
      status: 'working',
      displayName: 'Lead',
      swarmRole: 'coordinator',
      visitOverlay: {
        role: 'target_visit',
        progress: 0.55,
        enterFromLeft: false,
        visitorAvatarId: 1,
        targetSlot: 0,
        visitType: 'deliver',
        isArchive: false,
      },
    }),
    2
  );
  const queuedWorker = renderDeskSvg(
    makeDeskSlot({
      occupied: true,
      status: 'done',
      displayName: 'worker-2',
      swarmRole: 'worker',
      swarmWaiting: true,
      visitOverlay: {
        role: 'source_queued',
        progress: 0,
        targetSlot: 0,
        visitType: 'deliver',
        targetLabel: 'Lead',
      },
    }),
    1
  );
  const normalWorker = renderDeskSvg(
    makeDeskSlot({
      occupied: true,
      status: 'done',
      displayName: 'worker-2',
      swarmRole: 'worker',
      swarmWaiting: true,
    }),
    1
  );

  assertValidDataUrl(leadDesk, 200, 200);
  assertValidDataUrl(queuedWorker, 200, 200);
  assertValidDataUrl(normalWorker, 200, 200);
  assert.notEqual(queuedWorker.dataUrl, normalWorker.dataUrl);
  assert.notEqual(leadDesk.dataUrl, normalWorker.dataUrl);
});

test('renderDeskSvg renders non-destructive passByOverlay across working and source_queued occupied desks', () => {
  clearDeskRenderCache();

  const baseWorkingSlot = makeDeskSlot({
    slotIndex: 1,
    occupied: true,
    status: 'working',
    displayName: 'worker-1',
    swarmRole: 'worker',
    avatarId: 1,
  });
  const baseWorking = renderDeskSvg(baseWorkingSlot, 2);
  assertValidDataUrl(baseWorking, 200, 200);

  const workingPassBy = [0.2, 0.5, 0.8].map((progress) =>
    renderDeskSvg(
      {
        ...baseWorkingSlot,
        passByOverlay: {
          role: 'pass_by',
          progress,
          facingRight: true,
          visitorAvatarId: 4,
          targetSlot: 0,
          visitType: 'deliver',
          carryingDoc: true,
        },
      },
      2
    )
  );
  for (const res of workingPassBy) {
    assert.equal(res.animated, true);
    assertValidDataUrl(res, 200, 200);
    assert.notEqual(res.dataUrl, baseWorking.dataUrl);
  }
  assert.equal(new Set(workingPassBy.map((r) => r.dataUrl)).size, 3);

  const baseQueuedSlot = makeDeskSlot({
    slotIndex: 2,
    occupied: true,
    status: 'done',
    displayName: 'worker-2',
    swarmRole: 'worker',
    swarmWaiting: true,
    avatarId: 2,
    visitOverlay: {
      role: 'source_queued',
      progress: 0,
      targetSlot: 0,
      visitType: 'deliver',
      targetLabel: 'Lead',
    },
  });
  const baseQueued = renderDeskSvg(baseQueuedSlot, 1);
  assertValidDataUrl(baseQueued, 200, 200);

  const queuedPassBy = [0.2, 0.5, 0.8].map((progress) =>
    renderDeskSvg(
      {
        ...baseQueuedSlot,
        passByOverlay: {
          role: 'pass_by',
          progress,
          facingRight: false,
          visitorAvatarId: 3,
          targetSlot: 0,
          visitType: 'deliver',
          carryingDoc: true,
        },
      },
      1
    )
  );
  for (const res of queuedPassBy) {
    assert.equal(res.animated, true);
    assertValidDataUrl(res, 200, 200);
    assert.notEqual(res.dataUrl, baseQueued.dataUrl);
  }
  assert.equal(new Set(queuedPassBy.map((r) => r.dataUrl)).size, 3);
});

/**
 * Decode a 24-bit RGB PNG dataUrl into raw RGB pixel bytes.
 * @param {string} dataUrl
 * @returns {{ width: number, height: number, rgb: Uint8Array }}
 */
function decodeRgbPngDataUrl(dataUrl) {
  assert.ok(dataUrl.startsWith('data:image/png;base64,'), 'Expected PNG dataUrl');
  const buf = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  assert.equal(buf[0], 137);
  assert.equal(buf[1], 80);
  assert.equal(buf[2], 78);
  assert.equal(buf[3], 71);

  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  const idatParts = [];

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const payload = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      assert.equal(payload[8], 8, 'Expected 8-bit PNG');
      colorType = payload[9];
      assert.equal(colorType, 2, 'Expected 3-byte RGB PNG');
    } else if (type === 'IDAT') {
      idatParts.push(payload);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const bpp = 3;
  const rowBytes = width * bpp;
  const rgb = new Uint8Array(width * height * bpp);

  for (let y = 0; y < height; y += 1) {
    const srcOff = y * (rowBytes + 1);
    const filter = raw[srcOff];
    const dstOff = y * rowBytes;
    for (let i = 0; i < rowBytes; i += 1) {
      const x = raw[srcOff + 1 + i];
      const a = i >= bpp ? rgb[dstOff + i - bpp] : 0;
      const b = y > 0 ? rgb[dstOff - rowBytes + i] : 0;
      const c = (i >= bpp && y > 0) ? rgb[dstOff - rowBytes + i - bpp] : 0;
      let val = x;
      if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
        val = (x + pr) & 0xff;
      }
      rgb[dstOff + i] = val;
    }
  }

  return { width, height, rgb };
}

function measureRegionLight(decoded, x0, y0, x1, y1) {
  let lumaSum = 0;
  let greenCyanSum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * decoded.width + x) * 3;
      const r = decoded.rgb[idx];
      const g = decoded.rgb[idx + 1];
      const b = decoded.rgb[idx + 2];
      lumaSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      greenCyanSum += (g + b) * 0.5;
      count += 1;
    }
  }
  return {
    meanLuma: lumaSum / count,
    meanGreenCyan: greenCyanSum / count,
  };
}

test('renderDeskSvg keeps monitor screen dark/OFF in done state across all personas and waiting modes', () => {
  clearDeskRenderCache();

  for (let avatarId = 0; avatarId <= 3; avatarId += 1) {
    const workingRes = renderDeskSvg(
      makeDeskSlot({
        slotIndex: avatarId,
        avatarId,
        status: 'working',
        displayName: `Bot${avatarId}`,
      }),
      2
    );
    const workingRegion = measureRegionLight(decodeRgbPngDataUrl(workingRes.dataUrl), 78, 60, 98, 108);

    for (let doneMode = 0; doneMode <= 4; doneMode += 1) {
      for (const frame of [0, 2, 5]) {
        const doneRes = renderDeskSvg(
          makeDeskSlot({
            slotIndex: avatarId,
            avatarId,
            status: 'done',
            doneMode,
            displayName: `Bot${avatarId}`,
          }),
          frame
        );
        const doneRegion = measureRegionLight(decodeRgbPngDataUrl(doneRes.dataUrl), 78, 60, 98, 108);

        assert.ok(
          doneRegion.meanLuma < workingRegion.meanLuma - 15,
          `Expected done monitor region to be noticeably darker than working (avatarId=${avatarId}, doneMode=${doneMode}, frame=${frame}: done=${doneRegion.meanLuma.toFixed(2)}, working=${workingRegion.meanLuma.toFixed(2)})`
        );
        assert.ok(
          doneRegion.meanGreenCyan < workingRegion.meanGreenCyan - 15,
          `Expected done monitor region to have lower green-cyan emission than working (avatarId=${avatarId}, doneMode=${doneMode}, frame=${frame}: done=${doneRegion.meanGreenCyan.toFixed(2)}, working=${workingRegion.meanGreenCyan.toFixed(2)})`
        );
      }
    }
  }
});
