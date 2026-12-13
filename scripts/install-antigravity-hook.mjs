#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ULANZI_NODE_BIN = '/Applications/Ulanzi Studio.app/Contents/MacOS/NodeJS/node';
export const DEFAULT_HOOKS_PATH = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');

export function resolveDefaultNodeBin() {
  if (fs.existsSync(ULANZI_NODE_BIN)) {
    return ULANZI_NODE_BIN;
  }
  return process.execPath;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_HOOK_SCRIPT_PATH = path.resolve(__dirname, '..', 'adapters', 'antigravity', 'hook.mjs');

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

export function buildAntigravityHookEntry(options = {}) {
  const nodeBin = options.nodeBin || resolveDefaultNodeBin();
  const hookScriptPath = options.hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;
  const command = `"${nodeBin}" "${hookScriptPath}"`;
  const handler = { type: 'command', command, timeout: 5 };

  return {
    enabled: true,
    SessionStart: [handler],
    PreInvocation: [handler],
    PostInvocation: [handler],
    PreToolUse: [
      {
        matcher: '*',
        hooks: [handler],
      },
    ],
    PostToolUse: [
      {
        matcher: '*',
        hooks: [handler],
      },
    ],
    Stop: [handler],
  };
}

export function computeLineDiff(beforeText, afterText, fileLabel = 'hooks.json') {
  if (beforeText === afterText) {
    return `--- ${fileLabel}\n+++ ${fileLabel}\n(no changes)`;
  }
  const a = beforeText ? beforeText.split('\n') : [];
  const b = afterText ? afterText.split('\n') : [];
  const m = a.length;
  const n = b.length;

  // Simple LCS DP for clean readable diff on config files
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines = [`--- ${fileLabel} (before)`, `+++ ${fileLabel} (after)`];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push(`- ${a[i]}`);
      i += 1;
    } else {
      lines.push(`+ ${b[j]}`);
      j += 1;
    }
  }
  while (i < m) {
    lines.push(`- ${a[i]}`);
    i += 1;
  }
  while (j < n) {
    lines.push(`+ ${b[j]}`);
    j += 1;
  }
  return lines.join('\n');
}

function formatTimestamp(now = new Date()) {
  const pad = (v) => String(v).padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
}

export function installAntigravityHook(options = {}) {
  const configPath = options.configPath || process.env.AGENT_OFFICE_HOOKS_PATH || DEFAULT_HOOKS_PATH;
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const nodeBin = options.nodeBin || resolveDefaultNodeBin();
  const hookScriptPath = options.hookScriptPath || DEFAULT_HOOK_SCRIPT_PATH;

  const existed = fs.existsSync(configPath);
  let beforeText = '';
  let current = {};

  if (existed) {
    beforeText = fs.readFileSync(configPath, 'utf8');
    if (beforeText.trim()) {
      const parsed = JSON.parse(beforeText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Expected JSON object in ${configPath}`);
      }
      current = parsed;
    }
  }

  const next = { ...current };
  if (uninstall) {
    delete next['agent-office'];
  } else {
    next['agent-office'] = buildAntigravityHookEntry({ nodeBin, hookScriptPath });
  }

  const afterText = `${JSON.stringify(next, null, 2)}\n`;
  const diff = computeLineDiff(beforeText, afterText, configPath);
  const changed = beforeText !== afterText;

  let backupPath = null;
  if (!dryRun && changed) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    if (existed) {
      backupPath = `${configPath}.bak.${formatTimestamp()}`;
      fs.copyFileSync(configPath, backupPath);
    }
    const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, afterText, 'utf8');
    fs.renameSync(tmpPath, configPath);
  }

  return {
    configPath,
    dryRun,
    uninstall,
    changed,
    backupPath,
    preservedKeys: Object.keys(next).filter((k) => k !== 'agent-office'),
    diff,
  };
}

function parseCliArgs(argv) {
  const opts = { dryRun: false, uninstall: false, configPath: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--config' && argv[i + 1]) {
      opts.configPath = argv[i + 1];
      i += 1;
    }
  }
  return opts;
}

if (isMainModule(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = installAntigravityHook(opts);
    const modeLabel = result.uninstall ? 'uninstall' : 'install';
    console.log(`[install-antigravity-hook] mode=${modeLabel} dryRun=${result.dryRun} target=${result.configPath}`);
    if (result.preservedKeys.length > 0) {
      console.log(`[install-antigravity-hook] preserved keys: ${result.preservedKeys.join(', ')}`);
    }
    if (result.backupPath) {
      console.log(`[install-antigravity-hook] backup created: ${result.backupPath}`);
    }
    console.log(result.diff);
    if (!result.dryRun && result.changed) {
      console.log('[install-antigravity-hook] updated successfully.');
    } else if (result.dryRun) {
      console.log('[install-antigravity-hook] dry-run complete; no files written.');
    } else {
      console.log('[install-antigravity-hook] already up to date.');
    }
  } catch (err) {
    console.error(`[install-antigravity-hook] ERROR: ${err.message}`);
    process.exit(1);
  }
}
