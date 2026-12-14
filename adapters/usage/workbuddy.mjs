import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  clampPct,
  formatAge,
  formatCountdown,
  isFiniteNumeric,
} from './helpers.mjs';

export const WORKBUDDY_META = Object.freeze({
  provider: 'workbuddy',
  label: 'WorkBuddy',
  badge: 'WB',
  accent: ['#EC4899', '#FB7185', '#F472B6'],
});

function tryReadLocalUsageCache(dirs, nowMs) {
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of ['usage.json', 'quota.json', 'usage-snapshot.json']) {
      const candidate = join(dir, name);
      if (!existsSync(candidate)) continue;
      try {
        const parsed = JSON.parse(readFileSync(candidate, 'utf8'));
        const pct = isFiniteNumeric(parsed?.remainingPct)
          ? clampPct(parsed.remainingPct)
          : isFiniteNumeric(parsed?.usedPct)
          ? clampPct(100 - Number(parsed.usedPct))
          : null;
        if (pct !== null) {
          const st = statSync(candidate);
          const updatedAt = Number(parsed.updatedAtMs || st.mtimeMs || nowMs);
          const resetStr = parsed.resetTime ? formatCountdown(parsed.resetTime, nowMs) : '';
          return {
            updatedAt,
            pct,
            resetStr,
          };
        }
      } catch {
        // ignore invalid json
      }
    }
  }
  return null;
}

export function createWorkBuddyUsageProvider(options = {}) {
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const home = homedir();
  const dirs = Array.isArray(options.dirs)
    ? options.dirs
    : [
        join(home, 'Library', 'Application Support', 'WorkBuddy'),
        join(home, 'Library', 'Application Support', 'CodeBuddy'),
        join(home, '.workbuddy'),
        join(home, '.codebuddy'),
        join(home, 'Library', 'Logs', 'WorkBuddy'),
      ];
  const appPaths = Array.isArray(options.appPaths)
    ? options.appPaths
    : ['/Applications/WorkBuddy.app'];

  return {
    ...WORKBUDDY_META,
    async poll(nowMs = getNow()) {
      const detected = dirs.some((d) => existsSync(d)) || appPaths.some((p) => existsSync(p));
      const localCache = tryReadLocalUsageCache(dirs, nowMs);

      if (localCache) {
        return {
          ...WORKBUDDY_META,
          mode: 'quota',
          detected: true,
          hasData: true,
          primary: {
            title: 'QUOTA',
            valueText: `${localCache.pct}%`,
            pct: localCache.pct,
            tone: 'quota',
            subLeft: localCache.resetStr ? `↻ ${localCache.resetStr}` : formatAge(localCache.updatedAt, nowMs) || 'live',
            subRight: 'WB',
          },
          secondary: {
            title: 'STATUS',
            valueText: 'ACTIVE',
            pct: localCache.pct,
            tone: 'accent',
            subLeft: 'Local cache',
            subRight: formatAge(localCache.updatedAt, nowMs) || 'live',
          },
          updatedAt: localCache.updatedAt,
          lastActivityAt: localCache.updatedAt,
          stale: nowMs - localCache.updatedAt > 10 * 60_000,
          source: 'disk_snapshot',
        };
      }

      let latestMtimeMs = 0;
      for (const p of [...dirs, ...appPaths]) {
        if (!existsSync(p)) continue;
        try {
          const st = statSync(p);
          if (Number(st.mtimeMs || 0) > latestMtimeMs) latestMtimeMs = Number(st.mtimeMs);
          if (st.isDirectory()) {
            const sub = readdirSync(p).length;
            if (sub > 0 && Number(st.mtimeMs || 0) > latestMtimeMs) latestMtimeMs = Number(st.mtimeMs);
          }
        } catch {
          // ignore
        }
      }

      return {
        ...WORKBUDDY_META,
        mode: detected ? 'cloud' : 'unavailable',
        detected,
        hasData: false,
        primary: {
          title: 'QUOTA',
          valueText: detected ? 'CLOUD' : '--',
          pct: null,
          tone: 'muted',
          subLeft: detected ? 'WorkBuddy' : 'Not found',
          subRight: 'API push',
        },
        secondary: {
          title: 'STATUS',
          valueText: detected ? 'READY' : '--',
          pct: null,
          tone: detected ? 'accent' : 'muted',
          subLeft: 'Local app',
          subRight: 'POST /usage',
        },
        updatedAt: latestMtimeMs,
        lastActivityAt: latestMtimeMs,
        stale: false,
        source: detected ? 'local_app' : 'unavailable',
      };
    },
  };
}
