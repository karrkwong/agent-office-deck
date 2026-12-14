import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  clampPct,
  formatAge,
  formatCompactNumber,
  formatCountdown,
  isFiniteNumeric,
  parseResetTimeMs,
  windowMinutesToTitle,
} from './helpers.mjs';

export const CODEX_META = Object.freeze({
  provider: 'codex',
  label: 'Codex',
  badge: 'CDX',
  accent: ['#10B981', '#34D399', '#2DD4BF'],
});

function collectJsonlFiles(dir, out = [], depth = 0) {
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
      collectJsonlFiles(full, out, depth + 1);
    } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
      try {
        const st = statSync(full);
        out.push({ path: full, mtimeMs: Number(st.mtimeMs || 0), size: Number(st.size || 0) });
      } catch {
        // Ignore transient files
      }
    }
  }
  return out;
}

export function extractLatestCodexTokenCount(filePath) {
  let content = '';
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
  if (!content) return null;
  const lines = content.split('\n');
  let lastRecord = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line || !line.includes('token_count')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed?.type === 'event_msg' && parsed?.payload?.type === 'token_count') {
        lastRecord = parsed;
        break;
      }
    } catch {
      // Ignore malformed line
    }
  }
  return lastRecord;
}

function buildRateSlot(limitObj, defaultTitle, nowMs) {
  if (!limitObj || typeof limitObj !== 'object' || !isFiniteNumeric(limitObj.used_percent)) {
    return null;
  }
  const title = windowMinutesToTitle(limitObj.window_minutes, defaultTitle);
  const resetMs = parseResetTimeMs(limitObj.resets_at);
  const hasValidReset = Number.isFinite(resetMs);
  const expired = hasValidReset && resetMs <= nowMs;
  const remainingPct = expired
    ? 100
    : clampPct(100 - Number(limitObj.used_percent));
  const subLeft = expired
    ? 'Reset'
    : hasValidReset
    ? `↻ ${formatCountdown(resetMs, nowMs)}`
    : title;

  return {
    title,
    valueText: `${remainingPct}%`,
    pct: remainingPct,
    tone: 'quota',
    subLeft,
    subRight: 'CDX',
  };
}

export function createCodexUsageProvider(options = {}) {
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const codexDir = options.codexDir || join(homedir(), '.codex');
  const appPath = options.appSupportDir || join(homedir(), 'Library', 'Application Support', 'Codex');

  return {
    ...CODEX_META,
    async poll(nowMs = getNow()) {
      const sessionsDir = join(codexDir, 'sessions');
      const detected = existsSync(codexDir) || existsSync(appPath);
      const files = collectJsonlFiles(sessionsDir);
      files.sort((a, b) => b.mtimeMs - a.mtimeMs);

      let latestEvent = null;
      let latestMtimeMs = 0;

      for (const f of files.slice(0, 6)) {
        const rec = extractLatestCodexTokenCount(f.path);
        if (rec) {
          latestEvent = rec;
          latestMtimeMs = f.mtimeMs;
          break;
        }
      }

      if (!latestEvent) {
        return {
          ...CODEX_META,
          mode: detected ? 'tokens' : 'unavailable',
          detected,
          hasData: false,
          primary: {
            title: 'QUOTA',
            valueText: '--',
            pct: null,
            tone: 'muted',
            subLeft: detected ? 'No runs' : 'Not found',
            subRight: 'CDX',
          },
          secondary: {
            title: 'SESSION',
            valueText: '0',
            pct: null,
            tone: 'muted',
            subLeft: 'Idle',
            subRight: 'CDX',
          },
          updatedAt: files[0]?.mtimeMs || 0,
          lastActivityAt: files[0]?.mtimeMs || 0,
          stale: false,
          source: 'unavailable',
        };
      }

      const eventTs = Date.parse(latestEvent.timestamp || '') || latestMtimeMs || nowMs;
      const payload = latestEvent.payload || {};
      const rl = payload.rate_limits || {};
      const info = payload.info || {};

      const primarySlot = buildRateSlot(rl.primary, 'QUOTA', nowMs);
      const secondaryQuotaSlot = buildRateSlot(rl.secondary, 'WEEKLY', nowMs);

      const totalTokens = Number(info?.total_token_usage?.total_tokens || 0);
      const lastTokens = Number(info?.last_token_usage?.total_tokens || 0);
      const ctxWin = Number(info?.model_context_window || 0);
      const ctxPct = ctxWin > 0 && lastTokens > 0 ? clampPct((lastTokens / ctxWin) * 100) : null;
      const ageStr = formatAge(eventTs, nowMs);

      if (primarySlot) {
        let secondary;
        if (secondaryQuotaSlot) {
          primarySlot.subRight = `W ${secondaryQuotaSlot.valueText}`;
          secondaryQuotaSlot.subRight = `${primarySlot.title.split(' ')[0]} ${primarySlot.valueText}`;
          secondary = secondaryQuotaSlot;
        } else {
          if (totalTokens > 0) {
            primarySlot.subRight = formatCompactNumber(totalTokens);
          }
          secondary = {
            title: ctxPct !== null ? 'SESSION' : 'TOKENS',
            valueText: totalTokens > 0 ? formatCompactNumber(totalTokens) : '0',
            pct: ctxPct,
            tone: 'accent',
            subLeft: ctxPct !== null ? `CTX ${ctxPct}%` : 'Tokens',
            subRight: ageStr || 'live',
          };
        }

        return {
          ...CODEX_META,
          mode: 'quota',
          detected: true,
          hasData: true,
          primary: primarySlot,
          secondary,
          updatedAt: eventTs,
          lastActivityAt: eventTs,
          stale: nowMs - eventTs > 24 * 3600_000,
          source: 'session_jsonl',
        };
      }

      return {
        ...CODEX_META,
        mode: 'tokens',
        detected: true,
        hasData: totalTokens > 0,
        primary: {
          title: 'SESSION',
          valueText: formatCompactNumber(totalTokens),
          pct: ctxPct,
          tone: 'accent',
          subLeft: ageStr || 'live',
          subRight: 'Tokens',
        },
        secondary: {
          title: 'CONTEXT',
          valueText: ctxPct !== null ? `${ctxPct}%` : '--',
          pct: ctxPct,
          tone: 'accent',
          subLeft: lastTokens > 0 ? formatCompactNumber(lastTokens) : 'Idle',
          subRight: ctxWin > 0 ? formatCompactNumber(ctxWin) : 'CDX',
        },
        updatedAt: eventTs,
        lastActivityAt: eventTs,
        stale: nowMs - eventTs > 24 * 3600_000,
        source: 'session_jsonl',
      };
    },
  };
}
