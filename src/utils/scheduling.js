export const INTERVIEW_ROUND_STATUSES = [
  'Not Assigned',
  'Assigned',
  'Scheduled',
  'Rescheduled',
  'Cancelled',
  'In Progress',
  'Completed'
];

export const INTERVIEW_MODES = ['Online', 'In-person', 'Telephone'];

export const TIMEZONE_OPTIONS = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney'
];

export const ROUND_STATUS_STYLES = {
  'Not Assigned': 'bg-slate-100 text-slate-700 border-slate-200',
  Assigned: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  Scheduled: 'bg-blue-50 text-blue-700 border-blue-200',
  Rescheduled: 'bg-amber-50 text-amber-800 border-amber-200',
  Cancelled: 'bg-rose-50 text-rose-700 border-rose-200',
  'In Progress': 'bg-purple-50 text-purple-700 border-purple-200',
  Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200'
};

export function getRoundStatusBadge(status) {
  return {
    label: status || 'Not Assigned',
    className: ROUND_STATUS_STYLES[status] || ROUND_STATUS_STYLES['Not Assigned']
  };
}

export function getModeLocationMeta(mode) {
  if (mode === 'In-person') {
    return {
      label: 'Office Location & Room Instructions',
      placeholder: 'e.g., Tower B, 4th Floor, Meeting Room 3 (bring photo ID)'
    };
  }
  if (mode === 'Telephone') {
    return {
      label: 'Telephone Contact Instructions',
      placeholder: 'e.g., Interviewer calls candidate primary number or dial bridge +91-...'
    };
  }
  return {
    label: 'Meeting URL (Manual Entry)',
    placeholder: 'https://meet.google.com/... or https://zoom.us/j/...'
  };
}

export function computeEndTimeFromStart(startTime, durationMinutes) {
  if (!startTime || !/^\d{2}:\d{2}$/.test(startTime)) return '';
  const [hh, mm] = startTime.split(':').map(Number);
  const dur = Math.max(5, Math.min(480, Number(durationMinutes) || 45));
  const totalMins = hh * 60 + mm + dur;
  const endH = Math.floor(totalMins / 60) % 24;
  const endM = totalMins % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

export function formatScheduleSummary(round) {
  if (!round || !round.interview_date || !round.start_time) return 'Not scheduled';
  const timePart = round.end_time ? `${round.start_time} – ${round.end_time}` : round.start_time;
  return `${round.interview_date} • ${timePart} (${round.timezone || 'UTC'})`;
}

export function formatHistoryActionLabel(action) {
  const labels = {
    assigned: 'Interviewer Assigned',
    reassigned: 'Interviewer Reassigned',
    interviewer_changed: 'Interviewer Changed',
    scheduled: 'Interview Scheduled',
    rescheduled: 'Interview Rescheduled',
    cancelled: 'Interview Cancelled',
    started: 'Interview Started',
    completed: 'Interview Completed',
    interview_started: 'Interview Started',
    interview_completed: 'Interview Completed',
    status_updated: 'Status Updated'
  };
  return labels[action] || action;
}

export function getViewerTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (e) {
    return 'UTC';
  }
}

export function canStartInterviewRound(round) {
  if (!round) return false;
  if (!round.interview_date || !round.start_time) return false;
  return round.status === 'Scheduled' || round.status === 'Rescheduled';
}

export function canCompleteInterviewRound(round) {
  if (!round) return false;
  if (!round.interview_date || !round.start_time) return false;
  return (
    round.status === 'In Progress' ||
    round.status === 'Scheduled' ||
    round.status === 'Rescheduled'
  );
}

export function isHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  return /^https?:\/\/\S+$/i.test(value.trim());
}
