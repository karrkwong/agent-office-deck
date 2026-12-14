import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { formatAge } from './helpers.mjs';

export const TRAE_META = Object.freeze({
  provider: 'trae',
  label: 'Trae',
  badge: 'TRAE',
  accent: ['#06B6D4', '#22D3EE', '#38BDF8'],
});

export function createTraeUsageProvider(options = {}) {
  const getNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const home = homedir();
  const dirs = Array.isArray(options.dirs)
    ? options.dirs
    : [
        join(home, 'Library', 'Application Support', 'TRAE SOLO CN'),
        join(home, 'Library', 'Application Support', 'Trae'),
        join(home, '.trae-cn'),
        join(home, '.trae'),
      ];
  const appPaths = Array.isArray(options.appPaths)
    ? options.appPaths
    : ['/Applications/TRAE SOLO CN.app', '/Applications/Trae.app'];

  return {
    ...TRAE_META,
    async poll(nowMs = getNow()) {
      const detected = dirs.some((d) => existsSync(d)) || appPaths.some((p) => existsSync(p));
      let workCount = 0;
      let latestMtimeMs = 0;

      for (const d of dirs) {
        if (!existsSync(d)) continue;
        try {
          const st = statSync(d);
          if (Number(st.mtimeMs || 0) > latestMtimeMs) latestMtimeMs = Number(st.mtimeMs);
        } catch {
          // ignore
        }
        const workDir = join(d, 'work');
        if (existsSync(workDir)) {
          try {
            workCount += readdirSync(workDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length;
          } catch {
            // ignore
          }
        }
        const vscdb = join(d, 'User', 'globalStorage', 'state.vscdb');
        if (existsSync(vscdb)) {
          try {
            const st = statSync(vscdb);
            if (Number(st.mtimeMs || 0) > latestMtimeMs) latestMtimeMs = Number(st.mtimeMs);
          } catch {
            // ignore
          }
        }
      }

      const ageStr = latestMtimeMs > 0 ? formatAge(latestMtimeMs, nowMs) : '';

      return {
        ...TRAE_META,
        mode: detected ? 'cloud' : 'unavailable',
        detected,
        hasData: false,
        primary: {
          title: 'QUOTA',
          valueText: detected ? 'CLOUD' : '--',
          pct: null,
          tone: 'muted',
          subLeft: detected ? 'Local app' : 'Not found',
          subRight: 'API push',
        },
        secondary: {
          title: workCount > 0 ? 'WORKSPACES' : 'STATUS',
          valueText: !detected ? '--' : workCount > 0 ? String(workCount) : 'READY',
          pct: null,
          tone: detected ? 'accent' : 'muted',
          subLeft: ageStr || 'Trae SOLO',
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
