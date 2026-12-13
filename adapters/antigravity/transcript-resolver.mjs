import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
export const DEFAULT_CACHE_PATH = '/tmp/agent-office-transcript-cache.json';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// In-memory cache keyed by cachePath so repeated calls in the same process avoid disk reads.
const memoryFileCache = new Map();

/**
 * Unwrap Antigravity transcript argument values which are sometimes double-JSON-encoded strings.
 * Example: "\"Lenovo Form Inspector\"" -> "Lenovo Form Inspector"
 */
export function cleanArgValue(val) {
  if (val == null) return '';
  if (typeof val !== 'string') return String(val);
  let trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim();
    } catch {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/**
 * Extract subagent { role, typeName } specs from invoke_subagent toolCall.args.
 * Supports both single-subagent args ({ Role, TypeName, Prompt }) and array args ({ Subagents: [...] }).
 */
export function extractSubagentSpecsFromArgs(args) {
  if (!args) return [];
  let obj = args;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return [];
    }
  }
  if (!obj || typeof obj !== 'object') return [];

  let list = obj.Subagents ?? obj.subagents;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = null;
    }
  }

  if (Array.isArray(list) && list.length > 0) {
    return list.map((item) => ({
      role: cleanArgValue(item?.Role ?? item?.role ?? ''),
      typeName: cleanArgValue(item?.TypeName ?? item?.typeName ?? ''),
    }));
  }

  const role = cleanArgValue(obj.Role ?? obj.role ?? '');
  const typeName = cleanArgValue(obj.TypeName ?? obj.typeName ?? '');
  if (role || typeName || obj.Prompt || obj.prompt) {
    return [{ role, typeName }];
  }
  return [];
}

function parseJsonArg(args) {
  if (!args) return null;
  let obj = args;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  return obj && typeof obj === 'object' ? obj : null;
}

/**
 * Extract Swarm worker specs from a `swarm` tool invocation args object (only for action === 'add').
 * Returns Array<{ role, typeName, swarmRole }>
 */
export function extractSwarmAddSpecsFromArgs(args) {
  const obj = parseJsonArg(args);
  if (!obj) return [];
  const action = cleanArgValue(obj.action ?? obj.Action ?? '').toLowerCase();
  if (action !== 'add') return [];

  const baseName = cleanArgValue(obj.name ?? obj.Name ?? '') || 'worker';
  let tasks = obj.tasks ?? obj.Tasks;
  if (typeof tasks === 'string') {
    try {
      tasks = JSON.parse(tasks);
    } catch {
      tasks = null;
    }
  }

  if (Array.isArray(tasks) && tasks.length > 0) {
    return tasks.map((_, i) => ({
      role: `${baseName}-${i + 1}`,
      typeName: 'swarm_worker',
      swarmRole: 'worker',
    }));
  }

  const n = Number(obj.n ?? obj.N ?? 0);
  if (Number.isFinite(n) && n > 1) {
    const count = Math.min(Math.floor(n), 20);
    return Array.from({ length: count }, (_, i) => ({
      role: `${baseName}-${i + 1}`,
      typeName: 'swarm_worker',
      swarmRole: 'worker',
    }));
  }

  return [{ role: baseName, typeName: 'swarm_worker', swarmRole: 'worker' }];
}

/**
 * Extract created child conversationIds from a tool-response GENERIC entry content string.
 */
function extractCreatedConversationIds(content) {
  if (typeof content !== 'string' || !content) return [];
  if (!content.includes('conversationId') && !content.includes('Created the following subagent')) {
    return [];
  }
  const ids = [];
  const seen = new Set();
  const re = /"conversationId"\s*:\s*"([0-9a-f-]{8,64})"/gi;
  let match;
  while ((match = re.exec(content)) !== null) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Parse a transcript.jsonl string and return extracted subagent mappings:
 * Array<{ conversationId, role, typeName, parentConversationId }>
 */
export function parseTranscriptLines(rawText, parentConversationId = '') {
  if (!rawText) return [];
  const results = [];
  const pendingSpecs = [];
  const lines = rawText.split('\n');

  for (const line of lines) {
    if (!line) continue;
    // Fast pre-filter to skip irrelevant lines without full JSON.parse
    const hasInvoke = line.includes('invoke_subagent');
    const hasSwarm = line.includes('swarm');
    const hasCreated = line.includes('conversationId') && (
      line.includes('Created the following subagent')
      || line.includes('logAbsoluteUri')
      || hasSwarm
      || pendingSpecs.length > 0
    );
    if (!hasInvoke && !hasSwarm && !hasCreated) continue;

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (Array.isArray(entry.tool_calls)) {
      for (const tc of entry.tool_calls) {
        if (tc?.name === 'invoke_subagent') {
          const specs = extractSubagentSpecsFromArgs(tc.args);
          if (specs.length > 0) {
            pendingSpecs.push(...specs);
          } else {
            pendingSpecs.push({ role: '', typeName: '' });
          }
        } else if (tc?.name === 'swarm') {
          const specs = extractSwarmAddSpecsFromArgs(tc.args);
          if (specs.length > 0) {
            pendingSpecs.push(...specs);
          }
        }
      }
    }

    if (hasCreated && typeof entry.content === 'string') {
      const childIds = extractCreatedConversationIds(entry.content);
      for (const childId of childIds) {
        const spec = pendingSpecs.shift() || { role: '', typeName: '' };
        results.push({
          conversationId: childId,
          role: spec.role,
          typeName: spec.typeName,
          parentConversationId,
          ...(spec.swarmRole ? { swarmRole: spec.swarmRole } : {}),
        });
      }
    }
  }

  return results;
}

function loadDiskCache(cachePath) {
  if (!cachePath) return { version: 1, files: {} };
  if (memoryFileCache.has(cachePath)) {
    return memoryFileCache.get(cachePath);
  }
  try {
    const raw = fs.readFileSync(cachePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.files && typeof parsed.files === 'object') {
      memoryFileCache.set(cachePath, parsed);
      return parsed;
    }
  } catch {
    // ignore missing or corrupt cache
  }
  const fresh = { version: 1, files: {} };
  memoryFileCache.set(cachePath, fresh);
  return fresh;
}

function saveDiskCache(cachePath, cacheObj) {
  if (!cachePath) return;
  memoryFileCache.set(cachePath, cacheObj);
  try {
    const tmp = `${cachePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(cacheObj), 'utf8');
    fs.renameSync(tmp, cachePath);
  } catch {
    // non-fatal cache write error
  }
}

/**
 * Scan recent transcript.jsonl files under brainRoot with mtime/size caching.
 */
export function scanTranscripts(options = {}) {
  const brainRoot = options.brainRoot ?? DEFAULT_BRAIN_ROOT;
  const cachePath = options.cachePath === undefined ? DEFAULT_CACHE_PATH : options.cachePath;
  const maxFiles = options.maxFiles ?? 25;
  const maxAgeMs = options.maxAgeMs ?? 24 * 60 * 60 * 1000;
  const now = options.now ?? Date.now();
  const extraTranscriptPaths = Array.isArray(options.extraTranscriptPaths) ? options.extraTranscriptPaths : [];

  const cache = loadDiskCache(cachePath);
  const candidates = [];

  try {
    const dirEntries = fs.readdirSync(brainRoot, { withFileTypes: true });
    for (const dirent of dirEntries) {
      if (!dirent.isDirectory()) continue;
      const convId = dirent.name;
      const transcriptPath = path.join(brainRoot, convId, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(transcriptPath);
        if (!st.isFile() || st.size === 0) continue;
        if (maxAgeMs > 0 && now - st.mtimeMs > maxAgeMs) continue;
        candidates.push({
          transcriptPath,
          parentConversationId: convId,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      } catch {
        // no transcript.jsonl in this brain dir
      }
    }
  } catch {
    // brainRoot missing or unreadable
  }

  for (const extraPath of extraTranscriptPaths) {
    if (!extraPath) continue;
    try {
      const st = fs.statSync(extraPath);
      if (!st.isFile() || st.size === 0) continue;
      const parts = extraPath.split(path.sep);
      const logsIdx = parts.lastIndexOf('.system_generated');
      const inferredParent = logsIdx > 0 && UUID_RE.test(parts[logsIdx - 1]) ? parts[logsIdx - 1] : '';
      if (!candidates.some((c) => c.transcriptPath === extraPath)) {
        candidates.push({
          transcriptPath: extraPath,
          parentConversationId: inferredParent,
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      }
    } catch {
      // ignore missing extra path
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = maxFiles > 0 ? candidates.slice(0, maxFiles) : candidates;

  const byConversationId = Object.create(null);
  let cacheHits = 0;
  let cacheDirty = false;

  for (const item of selected) {
    const cached = cache.files[item.transcriptPath];
    let entries;
    if (cached && cached.mtimeMs === item.mtimeMs && cached.size === item.size && Array.isArray(cached.entries)) {
      entries = cached.entries;
      cacheHits += 1;
    } else {
      try {
        const raw = fs.readFileSync(item.transcriptPath, 'utf8');
        entries = parseTranscriptLines(raw, item.parentConversationId);
        cache.files[item.transcriptPath] = {
          mtimeMs: item.mtimeMs,
          size: item.size,
          entries,
        };
        cacheDirty = true;
      } catch {
        entries = [];
      }
    }

    for (const entry of entries) {
      if (entry && entry.conversationId) {
        byConversationId[entry.conversationId] = entry;
      }
    }
  }

  // Prune stale cache entries if cache grew large
  const cacheKeys = Object.keys(cache.files);
  if (cacheKeys.length > 200) {
    const activeSet = new Set(candidates.map((c) => c.transcriptPath));
    for (const key of cacheKeys) {
      if (!activeSet.has(key)) {
        delete cache.files[key];
        cacheDirty = true;
      }
    }
  }

  if (cacheDirty) {
    saveDiskCache(cachePath, cache);
  }

  return {
    byConversationId,
    filesScanned: selected.length,
    cacheHits,
  };
}

/**
 * Resolve a single conversationId to { conversationId, role, typeName, parentConversationId } or null.
 */
export function resolveSubagentByConversationId(conversationId, options = {}) {
  if (!conversationId) return null;
  const { byConversationId } = scanTranscripts(options);
  return byConversationId[String(conversationId)] || null;
}

export function clearMemoryCache() {
  memoryFileCache.clear();
}
