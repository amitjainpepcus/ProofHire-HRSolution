export const RATING_SCALE = [
  { value: 1, label: 'Poor', shortLabel: '1 · Poor', color: 'bg-rose-50 text-rose-700 border-rose-200' },
  {
    value: 2,
    label: 'Below Expectations',
    shortLabel: '2 · Below',
    color: 'bg-amber-50 text-amber-800 border-amber-200'
  },
  {
    value: 3,
    label: 'Meets Expectations',
    shortLabel: '3 · Meets',
    color: 'bg-blue-50 text-blue-700 border-blue-200'
  },
  { value: 4, label: 'Good', shortLabel: '4 · Good', color: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  {
    value: 5,
    label: 'Excellent',
    shortLabel: '5 · Excellent',
    color: 'bg-emerald-50 text-emerald-700 border-emerald-200'
  }
];

export const RATING_LABEL_MAP = {
  1: 'Poor',
  2: 'Below Expectations',
  3: 'Meets Expectations',
  4: 'Good',
  5: 'Excellent'
};

export const RECOMMENDED_NEXT_STEPS_OPTIONS = [
  'Proceed to Next Round',
  'Do Not Proceed',
  'Keep on Hold',
  'Additional Evaluation Required'
];

export const INTERVIEW_DECISION_META = {
  Pass: {
    label: 'Pass',
    description: 'Candidate meets the requirements of this interview round and can proceed.',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200'
  },
  Fail: {
    label: 'Fail',
    description: 'Candidate does not meet the required criteria for this round.',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200'
  },
  Hold: {
    label: 'Hold',
    description: 'Decision is temporarily pending additional information or internal discussion.',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200'
  },
  'Needs Further Review': {
    label: 'Needs Further Review',
    description: 'Additional evaluation or clarification is required before making a decision.',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200'
  }
};

export const FEEDBACK_STATUS_STYLES = {
  Pending: 'bg-slate-100 text-slate-700 border-slate-200',
  Draft: 'bg-amber-50 text-amber-800 border-amber-200',
  Submitted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  'Revision Requested': 'bg-rose-50 text-rose-700 border-rose-200',
  Resubmitted: 'bg-blue-50 text-blue-700 border-blue-200',
  'Conflict Flagged': 'bg-rose-100 text-rose-800 border-rose-300',
  Incomplete: 'bg-amber-50 text-amber-800 border-amber-200',
  'In Review': 'bg-indigo-50 text-indigo-700 border-indigo-200',
  'Pending Review': 'bg-slate-100 text-slate-700 border-slate-200'
};

export function getFeedbackStatusBadge(status) {
  const key = status || 'Pending';
  return {
    label: key,
    className: FEEDBACK_STATUS_STYLES[key] || FEEDBACK_STATUS_STYLES.Pending
  };
}

export function getDecisionBadge(decision) {
  const meta = INTERVIEW_DECISION_META[decision];
  if (!meta) {
    return {
      label: decision || 'Pending',
      className: 'bg-slate-100 text-slate-600 border-slate-200'
    };
  }
  return { label: meta.label, className: meta.badgeClass };
}

export function formatFeedbackRevisionAction(action) {
  const map = {
    draft_saved: 'Draft Saved',
    submitted: 'Feedback Submitted',
    revision_requested: 'Revision Requested by HR',
    resubmitted: 'Revised Feedback Resubmitted',
    reopened: 'Reopened for Revision'
  };
  return map[action] || action;
}

export function computeWeightedFeedbackScore(form, categories = []) {
  const coreKeys = new Set([
    'technical_rating',
    'problem_solving_rating',
    'experience_rating',
    'communication_rating',
    'professionalism_rating'
  ]);
  const customMap = {};
  (form?.custom_category_ratings || []).forEach((item) => {
    if (item?.category_key) customMap[item.category_key] = item.rating;
  });

  let num = 0;
  let den = 0;
  (categories || []).forEach((cat) => {
    if (cat.evaluation_mode !== 'numeric_rating') return;
    const w = Number(cat.weight || 0);
    if (w <= 0) return;
    const val = coreKeys.has(cat.category_key)
      ? form?.[cat.category_key]
      : customMap[cat.category_key];
    if (val != null && val !== '') {
      num += Number(val) * w;
      den += 5 * w;
    }
  });

  if (den > 0) {
    return Math.round((num / den) * 1000) / 10;
  }
  if (form?.overall_rating != null && form.overall_rating !== '') {
    return Math.round(((Number(form.overall_rating) / 5) * 100) * 10) / 10;
  }
  return null;
}
