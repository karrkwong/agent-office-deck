export function isFiniteNumeric(val) {
  return val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** Parse epoch s/ms or ISO string into epoch milliseconds, or NaN if invalid. */
export function parseResetTimeMs(resetTime) {
  if (resetTime === null || resetTime === undefined || resetTime === '') return NaN;
  if (typeof resetTime === 'number') {
    return resetTime > 1e12 ? resetTime : resetTime * 1000;
  }
  if (typeof resetTime === 'string') {
    const trimmed = resetTime.trim();
    if (!trimmed) return NaN;
    const num = Number(trimmed);
    if (Number.isFinite(num) && /^\d+(\.\d+)?$/.test(trimmed)) {
      return num > 1e12 ? num : num * 1000;
    }
    return Date.parse(trimmed);
  }
  return NaN;
}

export function formatCountdown(resetTime, nowMs = Date.now(), { spaced = false } = {}) {
  const targetMs = parseResetTimeMs(resetTime);
  if (!Number.isFinite(targetMs)) return '';
  const diffMs = targetMs - nowMs;
  if (diffMs <= 30_000) return 'now';
  const totalMin = Math.ceil(diffMs / 60_000);
  if (totalMin < 60) return `${totalMin}m`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remH = hours % 24;
    if (spaced) return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
    return remH > 0 ? `${days}d${remH}h` : `${days}d`;
  }
  if (spaced) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return mins > 0 ? `${hours}h${String(mins).padStart(2, '0')}m` : `${hours}h`;
}

export function formatCompactNumber(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num >= 1_000_000_000) {
    return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  }
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (num >= 1_000) {
    return num >= 100_000 ? `${Math.round(num / 1000)}K` : `${(num / 1000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(Math.round(num));
}

export function formatUsd(cost) {
  const num = Number(cost);
  if (!Number.isFinite(num) || num <= 0) return '$0.00';
  if (num >= 100) return `$${Math.round(num)}`;
  if (num >= 10) return `$${num.toFixed(1)}`;
  return `$${num.toFixed(2)}`;
}

export function formatAge(updatedAtMs, nowMs = Date.now()) {
  const ts = Number(updatedAtMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffMin = Math.floor(Math.max(0, nowMs - ts) / 60_000);
  if (diffMin < 1) return 'live';
  if (diffMin < 60) return `${diffMin}m`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 48) return `${diffHours}h`;
  return `${Math.floor(diffHours / 24)}d`;
}

export function windowMinutesToTitle(mins, fallback = 'QUOTA') {
  const m = Number(mins);
  if (!Number.isFinite(m) || m <= 0) return fallback;
  if (m === 300) return '5H REMAIN';
  if (m === 10080) return 'WEEKLY';
  if (m === 43200 || m === 44640) return '30D REMAIN';
  if (m < 60) return `${Math.round(m)}M`;
  if (m < 1440) return `${Math.round(m / 60)}H REMAIN`;
  return `${Math.round(m / 1440)}D REMAIN`;
}

export function clampPct(val) {
  if (!isFiniteNumeric(val)) return null;
  return Math.max(0, Math.min(100, Math.round(Number(val))));
}
