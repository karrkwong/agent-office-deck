#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDefaultNodeBin, computeLineDiff } from './install-antigravity-hook.mjs';

export const DEFAULT_CLAUDE_SETTINGS_PATH = path.join(os.homedir(), '.claude', 'settings.json');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CLAUDE_HOOK_SCRIPT_PATH = path.resolve(__dirname, '..', 'adapters', 'claude-code', 'hook.mjs');

const CLAUDE_EVENTS_WITH_MATCHER = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
]);

export const CLAUDE_HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'PermissionRequest',
  'Notification',
  'Stop',
  'StopFailure',
];

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(process.argv[1]);
  }
}

function isAgentOfficeHookEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const list = Array.isArray(entry.hooks) ? entry.hooks : [entry];
  return list.some((h) => typeof h?.command === 'string' && h.command.includes('adapters/claude-code/hook.mjs'));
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

export function installClaudeHook(options = {}) {
  const configPath = options.configPath || process.env.AGENT_OFFICE_CLAUDE_SETTINGS_PATH || DEFAULT_CLAUDE_SETTINGS_PATH;
  const dryRun = Boolean(options.dryRun);
  const uninstall = Boolean(options.uninstall);
  const nodeBin = options.nodeBin || resolveDefaultNodeBin();
  const hookScriptPath = options.hookScriptPath || DEFAULT_CLAUDE_HOOK_SCRIPT_PATH;
  const command = `"${nodeBin}" "${hookScriptPath}"`;
  const handler = { type: 'command', command, timeout: 5 };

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
  const existingHooks = current.hooks && typeof current.hooks === 'object' ? { ...current.hooks } : {};

  for (const evt of CLAUDE_HOOK_EVENTS) {
    const prevList = Array.isArray(existingHooks[evt]) ? existingHooks[evt] : [];
    const filtered = prevList.filter((entry) => !isAgentOfficeHookEntry(entry));
    if (uninstall) {
      if (filtered.length > 0) {
        existingHooks[evt] = filtered;
      } else {
        delete existingHooks[evt];
      }
    } else {
      const entry = CLAUDE_EVENTS_WITH_MATCHER.has(evt)
        ? { matcher: '*', hooks: [handler] }
        : { hooks: [handler] };
      existingHooks[evt] = [...filtered, entry];
    }
  }

  if (Object.keys(existingHooks).length > 0) {
    next.hooks = existingHooks;
  } else {
    delete next.hooks;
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
    const result = installClaudeHook(opts);
    const modeLabel = result.uninstall ? 'uninstall' : 'install';
    console.log(`[install-claude-hook] mode=${modeLabel} dryRun=${result.dryRun} target=${result.configPath}`);
    if (result.backupPath) {
      console.log(`[install-claude-hook] backup created: ${result.backupPath}`);
    }
    console.log(result.diff);
    if (!result.dryRun && result.changed) {
      console.log('[install-claude-hook] updated successfully.');
    } else if (result.dryRun) {
      console.log('[install-claude-hook] dry-run complete; no files written.');
    } else {
      console.log('[install-claude-hook] already up to date.');
    }
  } catch (err) {
    console.error(`[install-claude-hook] ERROR: ${err.message}`);
    process.exit(1);
  }
}
