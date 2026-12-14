import { ANTIGRAVITY_META, createAntigravityUsageProvider } from './antigravity.mjs';
import { CLAUDE_CODE_META, createClaudeCodeUsageProvider } from './claude-code.mjs';
import { CODEX_META, createCodexUsageProvider } from './codex.mjs';
import { TRAE_META, createTraeUsageProvider } from './trae.mjs';
import { WORKBUDDY_META, createWorkBuddyUsageProvider } from './workbuddy.mjs';

export const BUILTIN_PROVIDER_ORDER = Object.freeze([
  'antigravity',
  'codex',
  'claude-code',
  'trae',
  'workbuddy',
]);

export const PROVIDER_META = Object.freeze({
  antigravity: ANTIGRAVITY_META,
  codex: CODEX_META,
  'claude-code': CLAUDE_CODE_META,
  trae: TRAE_META,
  workbuddy: WORKBUDDY_META,
});

export function createBuiltinUsageProviders(options = {}) {
  return [
    createAntigravityUsageProvider(options.antigravity),
    createCodexUsageProvider(options.codex),
    createClaudeCodeUsageProvider(options.claudeCode),
    createTraeUsageProvider(options.trae),
    createWorkBuddyUsageProvider(options.workbuddy),
  ];
}
