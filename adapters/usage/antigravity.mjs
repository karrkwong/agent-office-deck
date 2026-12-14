import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  clampPct,
  formatAge,
  formatCountdown,
  isFiniteNumeric,
  isPidAlive,
  parseResetTimeMs,
} from './helpers.mjs';

const THIRD_PARTY_RE = /\b(claude|gpt|openai|anthropic|o1|o3|o4)\b/i;
const DISK_FRESH_MS = 25_000;
const DISK_FALLBACK_MAX_AGE_MS = 10 * 60_000;
const LIVE_RPC_TIMEOUT_MS = 4000;

export const ANTIGRAVITY_META = Object.freeze({
  provider: 'antigravity',
  label: 'Antigravity',
  badge: 'AGY',
  accent: ['#4285F4', '#7C3AED', '#A78BFA'],
});

export function getSnapshotCandidates(options = {}) {
  if (Array.isArray(options.snapshotPaths)) return options.snapshotPaths;
  const envPath = String(process.env.GEMINI_USAGE_SNAPSHOT || '').trim();
  if (envPath) return [envPath];
  const home = homedir();
  const base = options.geminiDir || String(process.env.ANTIGRAVITY_GEMINI_DIR || '').trim() || join(home, '.gemini');
  return [
    join(base, 'antigravity', 'sidecar_data', 'usage-monitor', 'panel', 'data', 'cli-status-snapshot.json'),
    join(base, 'antigravity-cli', 'sidecar_data', 'usage-monitor', 'panel', 'data', 'cli-status-snapshot.json'),
  ];
}

export function getDaemonDirCandidates(options = {}) {
  if (Array.isArray(options.daemonDirs)) return options.daemonDirs;
  const home = homedir();
  const base = options.geminiDir || String(process.env.ANTIGRAVITY_GEMINI_DIR || '').trim() || join(home, '.gemini');
  return [
    join(base, 'antigravity', 'daemon'),
    join(base, 'antigravity-ide', 'daemon'),
    join(base, 'antigravity-cli', 'daemon'),
  ];
}

export function readFreshestSnapshot(options = {}) {
  let best = null;
  let bestTs = -1;
  let bestPath = null;

  for (const filePath of getSnapshotCandidates(options)) {
    try {
      if (!existsSync(filePath)) continue;
      const raw = readFileSync(filePath, 'utf8');
      if (!raw.trim()) continue;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      const ts = Number.isFinite(Number(parsed.updatedAtMs)) ? Number(parsed.updatedAtMs) : 0;
      if (!best || ts > bestTs) {
        best = parsed;
        bestTs = ts;
        bestPath = filePath;
      }
    } catch {
      // Ignore partial writes during sidecar flush
    }
  }

  return best ? { snapshot: best, path: bestPath } : null;
}

export function discoverHubCandidates(options = {}) {
  const candidates = [];
  const seen = new Set();
  const checkPid = typeof options.isPidAlive === 'function' ? options.isPidAlive : isPidAlive;

  for (const dir of getDaemonDirCandidates(options)) {
    if (!existsSync(dir)) continue;
    let entries = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!/^hub_.*\.json$/i.test(name)) continue;
      const fullPath = join(dir, name);
      try {
        const st = statSync(fullPath);
        const parsed = JSON.parse(readFileSync(fullPath, 'utf8'));
        const csrfToken = String(parsed?.csrfToken || parsed?.csrf_token || '').trim();
        if (!csrfToken) continue;
        const pid = Number(parsed?.pid) || 0;
        if (pid > 0 && !checkPid(pid)) continue;
        const httpPort = Number(parsed?.httpPort || parsed?.port) || 0;
        const httpsPort = Number(parsed?.httpsPort) || 0;
        const targets = [];
        if (Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535) {
          targets.push({ proto: 'http', port: httpPort });
        }
        if (Number.isInteger(httpsPort) && httpsPort > 0 && httpsPort <= 65535) {
          targets.push({ proto: 'https', port: httpsPort });
        }
        if (targets.length === 0) continue;
        const key = `${pid}:${httpPort}:${httpsPort}:${csrfToken}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          pid,
          csrfToken,
          targets,
          mtimeMs: Number(st?.mtimeMs || 0),
          path: fullPath,
        });
      } catch {
        // Ignore unreadable or partially written hub files
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates;
}

function postJsonRpc({ proto, port, csrfToken, method, body = {}, timeoutMs = LIVE_RPC_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const mod = proto === 'https' ? https : http;
    const req = mod.request(
      {
        hostname: '127.0.0.1',
        port,
        path: `/exa.language_server_pb.LanguageServerService/${method}`,
        method: 'POST',
        timeout: timeoutMs,
        ...(proto === 'https' ? { rejectUnauthorized: false } : {}),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'Connect-Protocol-Version': '1',
          'X-Codeium-Csrf-Token': csrfToken,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`RPC ${method} HTTP ${res.statusCode}: ${text.slice(0, 160)}`));
            return;
          }
          try {
            resolve(text ? JSON.parse(text) : {});
          } catch (err) {
            reject(new Error(`RPC ${method} invalid JSON: ${err?.message || err}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`RPC ${method} timeout after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function extractFraction(rawObj, nowMs = Date.now()) {
  if (!rawObj || typeof rawObj !== 'object') return null;
  if (rawObj.disabled === true) return 0;
  if (isFiniteNumeric(rawObj.remainingFraction)) {
    return Math.max(0, Math.min(1, Number(rawObj.remainingFraction)));
  }
  // Proto3 omits 0.0 float fields; if resetTime is in the future, quota is exhausted (0%).
  const resetMs = parseResetTimeMs(rawObj.resetTime);
  if (Number.isFinite(resetMs) && resetMs > nowMs) {
    return 0;
  }
  return null;
}

function classifyBucketWindow(bucket, nowMs = Date.now()) {
  const w = String(bucket?.window || '').trim().toLowerCase();
  const idAndName = `${bucket?.bucketId || ''} ${bucket?.displayName || ''}`.toLowerCase();
  if (
    w === '5h' ||
    /(?:^|[-_\s])5h(?:$|[-_\s])|five[-_\s]?hour/.test(w) ||
    /(?:^|[-_\s])5h(?:$|[-_\s])|five[-_\s]?hour/.test(idAndName)
  ) {
    return '5h';
  }
  if (w === 'weekly' || w === '7d' || /week/.test(w) || /week/.test(idAndName)) {
    return 'weekly';
  }
  const resetMs = parseResetTimeMs(bucket?.resetTime);
  if (Number.isFinite(resetMs) && resetMs > 0 && resetMs <= nowMs + 6 * 3600 * 1000) {
    return '5h';
  }
  return 'weekly';
}

function classifyPoolIdentity({ groupName = '', groupDesc = '', bucketId = '', bucketName = '' }) {
  const bId = String(bucketId || '');
  const bName = String(bucketName || '');
  const gName = String(groupName || '');
  const gDesc = String(groupDesc || '');
  const primaryText = `${bId} ${bName} ${gName}`;

  if (
    /carbon/i.test(bId) ||
    /carbon/i.test(bName) ||
    /carbon/i.test(gName) ||
    (/\bcarbon\b/i.test(gDesc) && !/\bflash\b/i.test(gDesc) && !/^gemini models$/i.test(gName.trim()))
  ) {
    return { poolKey: 'Gemini 4 Carbon', poolLabel: 'Gemini 4 Carbon', family: 'Gemini' };
  }
  if (
    /argon/i.test(bId) ||
    /argon/i.test(bName) ||
    /argon/i.test(gName) ||
    (/\bargon\b/i.test(gDesc) && !/\bflash\b/i.test(gDesc) && !/^gemini models$/i.test(gName.trim()))
  ) {
    return { poolKey: 'Gemini 4 Argon', poolLabel: 'Gemini 4 Argon', family: 'Gemini' };
  }
  if (THIRD_PARTY_RE.test(primaryText) || (!/gemini/i.test(primaryText) && THIRD_PARTY_RE.test(gDesc))) {
    return { poolKey: 'Claude & GPT', poolLabel: 'Claude & GPT', family: 'Claude & GPT' };
  }
  if (/gemini/i.test(`${primaryText} ${gDesc}`)) {
    return { poolKey: 'Gemini', poolLabel: 'Gemini', family: 'Gemini' };
  }
  const clean = (gName || bId || 'Gemini').trim();
  return { poolKey: clean, poolLabel: clean, family: clean };
}

export function buildQuotasFromRpc(quotaSummaryRes, userStatusRes = null, nowMs = Date.now()) {
  const payload = quotaSummaryRes?.response !== undefined ? quotaSummaryRes.response : quotaSummaryRes;
  const rawGroups = Array.isArray(payload?.groups) ? [...payload.groups] : [];
  if (Array.isArray(payload?.buckets) && payload.buckets.length > 0 && rawGroups.length === 0) {
    rawGroups.push({ displayName: '', description: '', buckets: payload.buckets });
  }

  const builders = new Map();
  const ensureBuilder = (ident) => {
    if (!builders.has(ident.poolKey)) {
      builders.set(ident.poolKey, {
        poolKey: ident.poolKey,
        poolLabel: ident.poolLabel,
        family: ident.family,
        bucket5h: null,
        bucketWeekly: null,
      });
    }
    return builders.get(ident.poolKey);
  };

  for (const grp of rawGroups) {
    const grpBuckets = Array.isArray(grp?.buckets) ? grp.buckets : [];
    for (const b of grpBuckets) {
      const frac = extractFraction(b, nowMs);
      if (frac === null) continue;
      const ident = classifyPoolIdentity({
        groupName: grp?.displayName,
        groupDesc: grp?.description,
        bucketId: b?.bucketId,
        bucketName: b?.displayName,
      });
      const builder = ensureBuilder(ident);
      const win = classifyBucketWindow(b, nowMs);
      const entry = {
        remainingFraction: frac,
        remainingPct: +(frac * 100).toFixed(1),
        resetTime: b?.resetTime || null,
      };
      if (win === '5h') {
        if (!builder.bucket5h) {
          builder.bucket5h = entry;
        } else if (!builder.bucketWeekly) {
          const prevResetMs = parseResetTimeMs(builder.bucket5h.resetTime);
          const nextResetMs = parseResetTimeMs(entry.resetTime);
          if (Number.isFinite(prevResetMs) && Number.isFinite(nextResetMs) && nextResetMs < prevResetMs) {
            builder.bucketWeekly = builder.bucket5h;
            builder.bucket5h = entry;
          } else {
            builder.bucketWeekly = entry;
          }
        }
      } else if (!builder.bucketWeekly) {
        builder.bucketWeekly = entry;
      }
    }
  }

  if (builders.size === 0) {
    const cfgs = userStatusRes?.userStatus?.cascadeModelConfigData?.clientModelConfigs;
    if (Array.isArray(cfgs)) {
      for (const cfg of cfgs) {
        const frac = extractFraction(cfg?.quotaInfo, nowMs);
        if (frac === null) continue;
        const label = String(cfg?.label || cfg?.modelOrAlias?.model || '');
        const is3p = THIRD_PARTY_RE.test(label);
        const ident = is3p
          ? { poolKey: 'Claude & GPT', poolLabel: 'Claude & GPT', family: 'Claude & GPT' }
          : { poolKey: 'Gemini', poolLabel: 'Gemini', family: 'Gemini' };
        const builder = ensureBuilder(ident);
        const entry = {
          remainingFraction: frac,
          remainingPct: +(frac * 100).toFixed(1),
          resetTime: cfg?.quotaInfo?.resetTime || null,
        };
        if (!builder.bucket5h || entry.remainingFraction < builder.bucket5h.remainingFraction) {
          builder.bucket5h = entry;
        }
      }
    }
  }

  const pools = [];
  for (const b of builders.values()) {
    const primary = b.bucket5h || b.bucketWeekly;
    if (!primary) continue;
    pools.push({
      poolKey: b.poolKey,
      poolLabel: b.poolLabel,
      family: b.family,
      has5h: Boolean(b.bucket5h),
      hasWeekly: Boolean(b.bucketWeekly),
      remainingFraction: primary.remainingFraction,
      remainingPct: primary.remainingPct,
      resetTime: primary.resetTime,
      weeklyRemainingFraction: b.bucketWeekly ? b.bucketWeekly.remainingFraction : null,
      weeklyRemainingPct: b.bucketWeekly ? b.bucketWeekly.remainingPct : null,
      weeklyResetTime: b.bucketWeekly ? b.bucketWeekly.resetTime : null,
    });
  }

  if (pools.length === 0) return null;
  const geminiPool = pools.find((p) => !THIRD_PARTY_RE.test(p.poolKey)) || pools[0];
  return {
    meta: {
      fetchedAtMs: nowMs,
      hasOfficialData: true,
      isStale: false,
      refreshFailed: false,
      source: 'language_server_rpc',
    },
    activePool: geminiPool,
    pools,
  };
}

function normalizeRemainingPct(pool) {
  if (!pool || typeof pool !== 'object') return null;
  if (isFiniteNumeric(pool.remainingPct)) return clampPct(pool.remainingPct);
  if (isFiniteNumeric(pool.remainingFraction)) return clampPct(Number(pool.remainingFraction) * 100);
  return null;
}

function normalizeWeeklyPct(pool) {
  if (!pool || typeof pool !== 'object') return null;
  if (isFiniteNumeric(pool.weeklyRemainingPct)) return clampPct(pool.weeklyRemainingPct);
  if (isFiniteNumeric(pool.weeklyRemainingFraction)) return clampPct(Number(pool.weeklyRemainingFraction) * 100);
  return null;
}

function isThirdPartyPool(pool) {
  const text = `${pool?.poolKey || ''} ${pool?.poolLabel || ''} ${pool?.family || ''}`;
  return THIRD_PARTY_RE.test(text);
}

export function normalizePools(quotas) {
  if (!quotas || typeof quotas !== 'object') return [];
  const rawPools = Array.isArray(quotas.pools) ? quotas.pools : [];
  const list = rawPools
    .map((p) => {
      const pct = normalizeRemainingPct(p);
      if (pct === null) return null;
      return {
        raw: p,
        thirdParty: isThirdPartyPool(p),
        remainingPct: pct,
        weeklyRemainingPct: normalizeWeeklyPct(p),
        resetTime: p.resetTime || null,
        weeklyResetTime: p.weeklyResetTime || null,
      };
    })
    .filter(Boolean);

  if (list.length === 0 && quotas.activePool) {
    const pct = normalizeRemainingPct(quotas.activePool);
    if (pct !== null) {
      list.push({
        raw: quotas.activePool,
        thirdParty: isThirdPartyPool(quotas.activePool),
        remainingPct: pct,
        weeklyRemainingPct: normalizeWeeklyPct(quotas.activePool),
        resetTime: quotas.activePool.resetTime || null,
        weeklyResetTime: quotas.activePool.weeklyResetTime || null,
      });
    }
  }
  return list;
}

export function selectGeminiPool(quotas) {
  const pools = normalizePools(quotas);
  if (pools.length === 0) return null;
  const geminiPools = pools.filter((p) => !p.thirdParty);
  const candidates = geminiPools.length > 0 ? geminiPools : pools;
  return candidates.reduce((minP, cur) => (cur.remainingPct < minP.remainingPct ? cur : minP));
}

export function selectGeminiWeeklyPool(quotas) {
  const primary = selectGeminiPool(quotas);
  if (primary && primary.weeklyRemainingPct !== null) return primary;
  const pools = normalizePools(quotas);
  const geminiWithWeekly = pools.filter((p) => !p.thirdParty && p.weeklyRemainingPct !== null);
  if (geminiWithWeekly.length > 0) {
    return geminiWithWeekly.reduce((minP, cur) =>
      cur.weeklyRemainingPct < minP.weeklyRemainingPct ? cur : minP
    );
  }
  const anyWithWeekly = pools.filter((p) => p.weeklyRemainingPct !== null);
  if (anyWithWeekly.length > 0) {
    return anyWithWeekly.reduce((minP, cur) =>
      cur.weeklyRemainingPct < minP.weeklyRemainingPct ? cur : minP
    );
  }
  return null;
}

function isDiskSnapshotFresh(diskResult, nowMs = Date.now()) {
  const snap = diskResult?.snapshot;
  if (!snap || typeof snap !== 'object') return false;
  const meta = snap.quotas?.meta;
  if (meta?.isStale || meta?.refreshFailed) return false;
  const updatedAtMs = Number(snap.updatedAtMs || 0);
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return false;
  return nowMs - updatedAtMs >= 0 && nowMs - updatedAtMs < DISK_FRESH_MS;
}

function isDiskSnapshotUsableFallback(diskResult, nowMs = Date.now()) {
  const snap = diskResult?.snapshot;
  if (!snap || typeof snap !== 'object') return false;
  const updatedAtMs = Number(snap.updatedAtMs || 0);
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return false;
  if (nowMs - updatedAtMs > DISK_FALLBACK_MAX_AGE_MS) return false;
  return normalizePools(snap.quotas).length > 0;
}

function toUsageSnapshot({ quotas, updatedAt, detected, source, nowMs }) {
  const pool = selectGeminiPool(quotas);
  const weeklyPool = selectGeminiWeeklyPool(quotas);
  if (!pool) {
    return {
      ...ANTIGRAVITY_META,
      mode: 'unavailable',
      detected,
      hasData: false,
      primary: {
        title: '5H REMAIN',
        valueText: '--',
        pct: null,
        tone: 'muted',
        subLeft: detected ? 'Idle' : 'Open App',
        subRight: 'Quota',
      },
      secondary: {
        title: 'WEEKLY',
        valueText: '--',
        pct: null,
        tone: 'muted',
        subLeft: 'No quota',
        subRight: 'AGY',
      },
      updatedAt: updatedAt || 0,
      lastActivityAt: updatedAt || 0,
      stale: false,
      source: source || 'unavailable',
    };
  }

  const pct5h = pool.remainingPct;
  const reset5h = formatCountdown(pool.resetTime, nowMs);
  const pctWk = weeklyPool ? weeklyPool.weeklyRemainingPct : null;
  const resetWk = weeklyPool ? formatCountdown(weeklyPool.weeklyResetTime, nowMs) : '';

  const primarySubLeft = reset5h ? `↻ ${reset5h}` : formatAge(updatedAt, nowMs) || 'live';
  const primarySubRight = pctWk !== null ? `W ${pctWk}%` : 'AGY';

  const secondary =
    pctWk !== null
      ? {
          title: 'WEEKLY',
          valueText: `${pctWk}%`,
          pct: pctWk,
          tone: 'quota',
          subLeft: resetWk ? `↻ ${resetWk}` : 'Weekly',
          subRight: `5h ${pct5h}%`,
        }
      : {
          title: '5H RESET',
          valueText: reset5h === 'now' ? 'Now' : reset5h || '--',
          pct: pct5h,
          tone: 'accent',
          subLeft: 'Refresh',
          subRight: `5h ${pct5h}%`,
        };

  return {
    ...ANTIGRAVITY_META,
    mode: 'quota',
    detected: true,
    hasData: true,
    primary: {
      title: '5H REMAIN',
      valueText: `${pct5h}%`,
      pct: pct5h,
      tone: 'quota',
      subLeft: primarySubLeft,
      subRight: primarySubRight,
    },
    secondary,
    updatedAt: updatedAt || nowMs,
    lastActivityAt: updatedAt || nowMs,
    stale: nowMs - (updatedAt || nowMs) > 5 * 60_000,
    source: source || 'language_server_rpc',
  };
}

export function createAntigravityUsageProvider(options = {}) {
  const rpcFetcher = typeof options.rpcFetcher === 'function' ? options.rpcFetcher : postJsonRpc;
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const baseDir =
    options.geminiDir ||
    String(process.env.ANTIGRAVITY_GEMINI_DIR || '').trim() ||
    join(homedir(), '.gemini');

  return {
    ...ANTIGRAVITY_META,
    async poll(nowMs = getNow()) {
      const diskResult = readFreshestSnapshot(options);
      const envPath = String(process.env.GEMINI_USAGE_SNAPSHOT || '').trim();
      const detectedDir =
        existsSync(join(baseDir, 'antigravity')) ||
        existsSync(join(baseDir, 'antigravity-ide')) ||
        Boolean(diskResult);

      if ((envPath || options.snapshotPaths) && diskResult && normalizePools(diskResult.snapshot?.quotas).length > 0) {
        return toUsageSnapshot({
          quotas: diskResult.snapshot.quotas,
          updatedAt: Number(diskResult.snapshot.updatedAtMs || nowMs),
          detected: true,
          source: 'disk_snapshot',
          nowMs,
        });
      }

      if (isDiskSnapshotFresh(diskResult, nowMs) && normalizePools(diskResult.snapshot?.quotas).length > 0) {
        return toUsageSnapshot({
          quotas: diskResult.snapshot.quotas,
          updatedAt: Number(diskResult.snapshot.updatedAtMs || nowMs),
          detected: true,
          source: 'disk_snapshot',
          nowMs,
        });
      }

      const candidates = discoverHubCandidates(options);
      for (const cand of candidates) {
        for (const target of cand.targets) {
          try {
            const quotaSummaryRes = await rpcFetcher({
              proto: target.proto,
              port: target.port,
              csrfToken: cand.csrfToken,
              method: 'RetrieveUserQuotaSummary',
              body: { forceRefresh: true },
            });
            let quotas = buildQuotasFromRpc(quotaSummaryRes, null, nowMs);
            if (!quotas) {
              const userStatusRes = await rpcFetcher({
                proto: target.proto,
                port: target.port,
                csrfToken: cand.csrfToken,
                method: 'GetUserStatus',
                body: {},
                timeoutMs: 2500,
              }).catch(() => null);
              quotas = buildQuotasFromRpc(quotaSummaryRes, userStatusRes, nowMs);
            }
            if (quotas) {
              return toUsageSnapshot({
                quotas,
                updatedAt: nowMs,
                detected: true,
                source: 'language_server_rpc',
                nowMs,
              });
            }
          } catch {
            // Try next port/candidate
          }
        }
      }

      if (isDiskSnapshotUsableFallback(diskResult, nowMs)) {
        return toUsageSnapshot({
          quotas: diskResult.snapshot.quotas,
          updatedAt: Number(diskResult.snapshot.updatedAtMs || nowMs),
          detected: true,
          source: 'disk_snapshot',
          nowMs,
        });
      }

      return toUsageSnapshot({
        quotas: null,
        updatedAt: 0,
        detected: detectedDir || candidates.length > 0,
        source: 'unavailable',
        nowMs,
      });
    },
  };
}
