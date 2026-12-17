export const APPROVAL_STATUS_STYLES = {
  'Pending Approval': 'bg-amber-50 text-amber-800 border-amber-200',
  'In Review': 'bg-blue-50 text-blue-700 border-blue-200',
  Approved: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  'Changes Requested': 'bg-orange-50 text-orange-800 border-orange-200',
  'On Hold': 'bg-slate-100 text-slate-700 border-slate-300',
  'Not Required': 'bg-slate-50 text-slate-600 border-slate-200'
};

export const PROGRESSION_STATUS_STYLES = {
  Locked: 'bg-slate-100 text-slate-600 border-slate-200',
  'Ready for Next Round': 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'HR Review Required': 'bg-rose-50 text-rose-700 border-rose-200',
  Paused: 'bg-amber-50 text-amber-800 border-amber-200',
  'Process Complete': 'bg-indigo-50 text-indigo-700 border-indigo-200'
};

export function getApprovalStatusBadge(status) {
  const key = status || 'Pending Approval';
  return {
    label: key,
    className: APPROVAL_STATUS_STYLES[key] || APPROVAL_STATUS_STYLES['Pending Approval']
  };
}

export function getProgressionStatusBadge(status) {
  const key = status || 'Locked';
  return {
    label: key,
    className: PROGRESSION_STATUS_STYLES[key] || PROGRESSION_STATUS_STYLES.Locked
  };
}

export function formatApprovalHistoryAction(action) {
  const map = {
    approval_initiated: 'Approval Process Initiated',
    approval_not_required: 'Approval Not Required',
    approvers_assigned: 'Approvers Assigned',
    approved: 'Approved',
    rejected: 'Approval Rejected',
    changes_requested: 'Changes Requested',
    on_hold: 'Put On Hold',
    resumed: 'Approval Resumed by HR',
    progressed_to_next_round: 'Candidate Progressed to Next Round'
  };
  return map[action] || action;
}
