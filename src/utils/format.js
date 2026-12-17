export function parseSqliteTimestamp(isoOrSqliteTimestamp) {
  if (!isoOrSqliteTimestamp) return null;
  const raw = String(isoOrSqliteTimestamp).trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? raw.replace(' ', 'T') + 'Z'
    : raw;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatShortDate(isoOrSqliteTimestamp) {
  if (!isoOrSqliteTimestamp) return '—';
  const d = parseSqliteTimestamp(isoOrSqliteTimestamp);
  if (!d) return String(isoOrSqliteTimestamp);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  });
}

/**
 * Filters a candidate by its SQLite uploaded_at creation timestamp.
 * Never uses evaluation_at or updated_at.
 */
export function matchesUploadDateFilter(uploadedAt, preset, customStart = '', customEnd = '') {
  if (!preset || preset === 'all') return true;
  const d = parseSqliteTimestamp(uploadedAt);
  if (!d) return false;

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  if (preset === 'today') {
    return d >= startOfToday && d <= endOfToday;
  }
  if (preset === 'yesterday') {
    const startOfYesterday = new Date(startOfToday);
    startOfYesterday.setDate(startOfYesterday.getDate() - 1);
    const endOfYesterday = new Date(startOfToday.getTime() - 1);
    return d >= startOfYesterday && d <= endOfYesterday;
  }
  if (preset === 'last7') {
    const start7 = new Date(startOfToday);
    start7.setDate(start7.getDate() - 6);
    return d >= start7 && d <= endOfToday;
  }
  if (preset === 'last30') {
    const start30 = new Date(startOfToday);
    start30.setDate(start30.getDate() - 29);
    return d >= start30 && d <= endOfToday;
  }
  if (preset === 'custom') {
    if (customStart) {
      const [y, m, day] = customStart.split('-').map(Number);
      const start = new Date(y, m - 1, day, 0, 0, 0, 0);
      if (d < start) return false;
    }
    if (customEnd) {
      const [y, m, day] = customEnd.split('-').map(Number);
      const end = new Date(y, m - 1, day, 23, 59, 59, 999);
      if (d > end) return false;
    }
    return true;
  }
  return true;
}

export function getEvaluationStatusBadge(status) {
  switch (status) {
    case 'llm':
      return {
        label: 'Evaluated',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        dotClass: 'bg-emerald-500'
      };
    case 'heuristic':
      return {
        label: 'Keyword Match',
        className: 'bg-amber-50 text-amber-700 border-amber-200',
        dotClass: 'bg-amber-500'
      };
    case 'failed':
      return {
        label: 'Error',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
        dotClass: 'bg-rose-500'
      };
    case 'pending':
    default:
      return {
        label: 'Not Evaluated',
        className: 'bg-slate-100 text-slate-600 border-slate-200',
        dotClass: 'bg-slate-400'
      };
  }
}

export function getMatchStatusBadge(status, labelOverride) {
  switch (status) {
    case 'full':
      return {
        label: labelOverride || 'Verified Match',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200'
      };
    case 'partial':
      return {
        label: labelOverride || 'Partial Match',
        className: 'bg-amber-50 text-amber-700 border-amber-200'
      };
    case 'missing':
    default:
      return {
        label: labelOverride || 'Gap / Missing',
        className: 'bg-rose-50 text-rose-700 border-rose-200'
      };
  }
}

/**
 * Derives Match Confidence strictly from existing evidence verification fields
 * (evidenceVerified and evaluationStatus). Represents evidence support, not hiring probability.
 */
export function getMatchConfidence(candidate) {
  if (!candidate || candidate.evaluationStatus === 'pending') return null;
  const matches = Array.isArray(candidate.requirementMatches) ? candidate.requirementMatches : [];
  if (matches.length === 0) return null;

  const verifiedCount = matches.filter((m) => Boolean(m.evidenceVerified)).length;
  const supportedCount = matches.filter((m) => m.status && m.status !== 'missing').length;

  if (candidate.evaluationStatus === 'heuristic' || verifiedCount === 0) {
    return {
      label: 'Limited Evidence',
      detail:
        candidate.evaluationStatus === 'heuristic'
          ? 'Keyword-based assessment; limited quote verification'
          : 'No verbatim resume quotes verified against requirements',
      className: 'bg-slate-100 text-slate-700 border-slate-200'
    };
  }

  if (
    supportedCount > 0 &&
    verifiedCount === supportedCount &&
    verifiedCount >= Math.ceil(matches.length * 0.5)
  ) {
    return {
      label: 'High Confidence',
      detail: `${verifiedCount} of ${matches.length} requirements backed by verified resume quotes`,
      className: 'bg-blue-50 text-blue-700 border-blue-200'
    };
  }

  return {
    label: 'Moderate Confidence',
    detail: `${verifiedCount} verified resume quote${verifiedCount === 1 ? '' : 's'} supporting assessment`,
    className: 'bg-indigo-50 text-indigo-700 border-indigo-200'
  };
}
