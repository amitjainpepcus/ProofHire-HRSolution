export const SHORTLIST_STATUSES = [
  'Pending Review',
  'Shortlisted',
  'On Hold',
  'Rejected',
  'Moved to Interview'
];

export const SHORTLIST_STATUS_STYLES = {
  'Pending Review': {
    badge: 'bg-amber-50 text-amber-800 border-amber-200',
    dot: 'bg-amber-500'
  },
  Shortlisted: {
    badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dot: 'bg-emerald-500'
  },
  'On Hold': {
    badge: 'bg-slate-100 text-slate-700 border-slate-300',
    dot: 'bg-slate-500'
  },
  Rejected: {
    badge: 'bg-rose-50 text-rose-700 border-rose-200',
    dot: 'bg-rose-500'
  },
  'Moved to Interview': {
    badge: 'bg-blue-50 text-blue-700 border-blue-200',
    dot: 'bg-blue-600'
  }
};

export function getShortlistStatusBadge(status) {
  return (
    SHORTLIST_STATUS_STYLES[status] || {
      badge: 'bg-slate-100 text-slate-700 border-slate-200',
      dot: 'bg-slate-400'
    }
  );
}

export function formatShortlistActionLabel(action) {
  switch (action) {
    case 'created':
      return 'Shortlisted';
    case 'status_changed':
      return 'Status Updated';
    case 'notes_updated':
      return 'Notes Updated';
    case 'removed':
      return 'Removed from Shortlist';
    case 'restored':
      return 'Re-shortlisted';
    default:
      return action || 'Updated';
  }
}
