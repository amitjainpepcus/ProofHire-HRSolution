export const FINAL_REVIEW_STATUS_OPTIONS = [
  'Ready for Final Review',
  'Under Final Review',
  'Decision Pending',
  'Selected',
  'Rejected',
  'On Hold',
  'Talent Pool'
];

export const FINAL_DECISION_OPTIONS = [
  'Select / Hire',
  'Reject',
  'Keep in Talent Pool',
  'On Hold',
  'Request Additional Interview',
  'Request Management Review'
];

export const FINAL_REJECTION_CATEGORIES = [
  'Skills / Technical Gap',
  'Experience Mismatch',
  'Communication / Collaboration',
  'Interview Performance',
  'Role Requirements Not Met',
  'Candidate Withdrew',
  'Position Filled',
  'Other'
];

export const SUITABILITY_LEVELS = [
  'Strong Fit',
  'Good Fit',
  'Moderate Fit',
  'Low Fit',
  'Not Suitable'
];

export const FINAL_REVIEW_STATUS_STYLES = {
  'Ready for Final Review': 'bg-blue-50 text-blue-700 border-blue-200',
  'Under Final Review': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  'Decision Pending': 'bg-amber-50 text-amber-800 border-amber-200',
  Selected: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  'On Hold': 'bg-slate-100 text-slate-700 border-slate-300',
  'Talent Pool': 'bg-teal-50 text-teal-700 border-teal-200',
  'In Progress': 'bg-slate-50 text-slate-600 border-slate-200'
};

export function getFinalReviewStatusBadge(status) {
  return (
    FINAL_REVIEW_STATUS_STYLES[status] ||
    'bg-slate-100 text-slate-700 border-slate-200'
  );
}

export function formatFinalHistoryAction(action) {
  const map = {
    final_review_created: 'Final Review Created',
    reviewer_assigned: 'Reviewer Assigned',
    review_started: 'Review Started',
    draft_saved: 'Draft Saved',
    recommendation_submitted: 'Recommendation Submitted',
    management_review_requested: 'Management Review Requested',
    approval_recorded: 'Approval Step Recorded',
    approval_completed: 'Final Approval Completed',
    final_approval_rejected: 'Final Approval Rejected',
    additional_review_requested: 'Additional Review Requested',
    final_decision_recorded: 'Final Decision Recorded',
    decision_updated: 'Decision Updated',
    review_resumed: 'Final Review Resumed',
    additional_interview_requested: 'Additional Interview Requested',
    additional_interview_completed: 'Additional Interview Completed'
  };
  return map[action] || String(action || 'Updated').replace(/_/g, ' ');
}
