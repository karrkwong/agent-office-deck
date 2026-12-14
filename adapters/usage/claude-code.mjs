import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  formatAge,
  formatCompactNumber,
  formatCountdown,
  formatUsd,
} from './helpers.mjs';

export const CLAUDE_CODE_META = Object.freeze({
  provider: 'claude-code',
  label: 'Claude Code',
  badge: 'CLAUDE',
  accent: ['#F59E0B', '#FB923C', '#FBBF24'],
});

// USD per 1M tokens (approximate public Anthropic list rates)
function resolveModelRates(model = '') {
  const m = String(model || '').toLowerCase();
  if (m.includes('opus')) {
    return { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 };
  }
  if (m.includes('haiku')) {
    return { input: 0.8, output: 4, cacheWrite: 1.0, cacheRead: 0.08 };
  }
  return { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 };
}

function calculateEntryCost(usage, model) {
  const rates = resolveModelRates(model);
  const input = Number(usage.input_tokens || 0);
  const output = Number(usage.output_tokens || 0);
  const cacheWrite = Number(usage.cache_creation_input_tokens || 0);
  const cacheRead = Number(usage.cache_read_input_tokens || 0);
  return (
    (input * rates.input +
      output * rates.output +
      cacheWrite * rates.cacheWrite +
      cacheRead * rates.cacheRead) /
    1_000_000
  );
}

function collectRecentJsonl(dir, minMtimeMs, out = [], depth = 0) {
  if (!existsSync(dir) || depth > 5) return out;
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      collectRecentJsonl(full, minMtimeMs, out, depth + 1);
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        const mtimeMs = Number(st.mtimeMs || 0);
        if (mtimeMs >= minMtimeMs) {
          out.push({ path: full, mtimeMs });
        }
      } catch {
        // Ignore transient file errors
      }
    }
  }
  return out;
}

export function aggregateClaudeUsageFromDirs(claudeDirs, nowMs = Date.now()) {
  const sevenDaysMs = 7 * 24 * 3600_000;
  const fiveHoursMs = 5 * 3600_000;
  const minTs = nowMs - sevenDaysMs;
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const todayStartMs = startOfToday.getTime();

  let dirDetected = false;
  const files = [];
  for (const rootDir of claudeDirs) {
    if (existsSync(rootDir)) {
      dirDetected = true;
      collectRecentJsonl(join(rootDir, 'projects'), minTs, files);
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const deduped = new Map();
  let syntheticIdx = 0;

  for (const f of files.slice(0, 80)) {
    let raw = '';
    try {
      raw = readFileSync(f.path, 'utf8');
    } catch {
      continue;
    }
    const lines = raw.split('\n');
    for (const line of lines) {
      if (!line || !line.includes('"usage"')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const usage = obj?.message?.usage || obj?.usage;
      if (!usage || typeof usage !== 'object') continue;
      const totalEntryTokens =
        Number(usage.input_tokens || 0) +
        Number(usage.output_tokens || 0) +
        Number(usage.cache_creation_input_tokens || 0) +
        Number(usage.cache_read_input_tokens || 0);
      if (totalEntryTokens <= 0) continue;

      const ts = Date.parse(obj.timestamp || '') || f.mtimeMs;
      if (!Number.isFinite(ts) || ts < minTs || ts > nowMs + 60_000) continue;

      const msgId = obj?.message?.id || obj?.uuid;
      const reqId = obj?.requestId;
      const key = msgId || reqId ? `${msgId || ''}:${reqId || ''}` : `anon:${f.path}:${syntheticIdx += 1}`;
      const model = obj?.message?.model || obj?.model || '';
      const cost = calculateEntryCost(usage, model);

      // Streamed duplicates share the same message/request ID; keep the latest/highest token entry
      const prev = deduped.get(key);
      if (!prev || totalEntryTokens >= prev.tokens) {
        deduped.set(key, { ts, tokens: totalEntryTokens, cost });
      }
    }
  }

  let tokens5h = 0;
  let cost5h = 0;
  let tokens7d = 0;
  let cost7d = 0;
  let costToday = 0;
  let earliest5hTs = Infinity;
  let latestTs = 0;

  const blockStartMs = nowMs - fiveHoursMs;
  for (const rec of deduped.values()) {
    tokens7d += rec.tokens;
    cost7d += rec.cost;
    if (rec.ts > latestTs) latestTs = rec.ts;
    if (rec.ts >= todayStartMs) {
      costToday += rec.cost;
    }
    if (rec.ts >= blockStartMs) {
      tokens5h += rec.tokens;
      cost5h += rec.cost;
      if (rec.ts < earliest5hTs) earliest5hTs = rec.ts;
    }
  }

  return {
    dirDetected,
    recordCount: deduped.size,
    tokens5h,
    cost5h,
    tokens7d,
    cost7d,
    costToday,
    blockResetMs: Number.isFinite(earliest5hTs) ? earliest5hTs + fiveHoursMs : null,
    latestTs,
  };
}

export function createClaudeCodeUsageProvider(options = {}) {
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const home = homedir();
  const claudeDirs = Array.isArray(options.claudeDirs)
    ? options.claudeDirs
    : [join(home, '.claude'), join(home, '.config', 'claude')];

  return {
    ...CLAUDE_CODE_META,
    async poll(nowMs = getNow()) {
      const agg = aggregateClaudeUsageFromDirs(claudeDirs, nowMs);
      const detected = agg.dirDetected;
      const hasData = agg.recordCount > 0;

      if (!hasData) {
        return {
          ...CLAUDE_CODE_META,
          mode: detected ? 'cost' : 'unavailable',
          detected,
          hasData: false,
          primary: {
            title: '5H COST',
            valueText: detected ? '$0.00' : '--',
            pct: null,
            tone: 'muted',
            subLeft: detected ? 'No sessions' : 'Not found',
            subRight: 'CLAUDE',
          },
          secondary: {
            title: '7D COST',
            valueText: detected ? '$0.00' : '--',
            pct: null,
            tone: 'muted',
            subLeft: 'Idle',
            subRight: 'CLAUDE',
          },
          updatedAt: 0,
          lastActivityAt: 0,
          stale: false,
          source: detected ? 'session_jsonl' : 'unavailable',
        };
      }

      const reset5h = agg.blockResetMs ? formatCountdown(agg.blockResetMs, nowMs) : '';
      const subLeft5h = reset5h ? `↻ ${reset5h}` : formatAge(agg.latestTs, nowMs) || '5h window';

      return {
        ...CLAUDE_CODE_META,
        mode: 'cost',
        detected: true,
        hasData: true,
        primary: {
          title: '5H COST',
          valueText: formatUsd(agg.cost5h),
          pct: null,
          tone: 'accent',
          subLeft: subLeft5h,
          subRight: formatCompactNumber(agg.tokens5h),
        },
        secondary: {
          title: '7D COST',
          valueText: formatUsd(agg.cost7d),
          pct: null,
          tone: 'accent',
          subLeft: `Day ${formatUsd(agg.costToday)}`,
          subRight: formatCompactNumber(agg.tokens7d),
        },
        updatedAt: agg.latestTs || nowMs,
        lastActivityAt: agg.latestTs || nowMs,
        stale: nowMs - (agg.latestTs || nowMs) > 24 * 3600_000,
        source: 'session_jsonl',
      };
    },
  };
}
