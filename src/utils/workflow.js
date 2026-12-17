export const INTERVIEW_TYPE_OPTIONS = [
  'HR Screening',
  'Technical Interview',
  'Coding / Practical Assessment',
  'Technical Manager Round',
  'Project / Domain Discussion',
  'Final Management Round',
  'Custom Round'
];

export const DECISION_OPTIONS = [
  'Pass',
  'Fail',
  'Hold',
  'Needs Further Review'
];

export function createEmptyRound(sequenceOrder = 1, overrides = {}) {
  return {
    localKey: `round-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sequence_order: sequenceOrder,
    round_name: overrides.round_name || '',
    interview_type: overrides.interview_type || 'HR Screening',
    description: overrides.description || '',
    duration_minutes: overrides.duration_minutes ?? 45,
    is_mandatory: overrides.is_mandatory ?? true,
    approval_required: overrides.approval_required ?? true,
    allow_multiple_interviewers: overrides.allow_multiple_interviewers ?? false,
    scoring_enabled: overrides.scoring_enabled ?? false,
    min_passing_score: overrides.min_passing_score ?? '',
    min_passing_criteria: overrides.min_passing_criteria || '',
    written_feedback_mandatory: overrides.written_feedback_mandatory ?? true,
    decision_mandatory: overrides.decision_mandatory ?? true,
    decision_options: Array.isArray(overrides.decision_options) && overrides.decision_options.length
      ? [...overrides.decision_options]
      : [...DECISION_OPTIONS],
    interviewer_instructions: overrides.interviewer_instructions || '',
    approval_rule: {
      approval_required: overrides.approval_rule?.approval_required ?? overrides.approval_required ?? true,
      approval_mode: overrides.approval_rule?.approval_mode || 'parallel',
      approval_requirement: overrides.approval_rule?.approval_requirement || 'all',
      quorum_count: overrides.approval_rule?.quorum_count ?? 1,
      approver_roles: Array.isArray(overrides.approval_rule?.approver_roles)
        ? [...overrides.approval_rule.approver_roles]
        : ['admin', 'super_admin'],
      approver_user_ids: Array.isArray(overrides.approval_rule?.approver_user_ids)
        ? [...overrides.approval_rule.approver_user_ids]
        : [],
      require_approval_comment: Boolean(overrides.approval_rule?.require_approval_comment),
      require_rejection_reason: overrides.approval_rule?.require_rejection_reason ?? true,
      allow_interviewer_self_approval: Boolean(overrides.approval_rule?.allow_interviewer_self_approval)
    }
  };
}

export function workflowToForm(workflow) {
  if (!workflow) {
    return {
      name: '',
      description: '',
      job_master_id: '',
      status: 'inactive',
      change_note: '',
      rounds: [createEmptyRound(1, { round_name: 'Round 1', interview_type: 'HR Screening' })]
    };
  }
  const rounds = Array.isArray(workflow.rounds) && workflow.rounds.length
    ? workflow.rounds.map((r, idx) =>
        createEmptyRound(idx + 1, {
          round_name: r.round_name || '',
          interview_type: r.interview_type || 'HR Screening',
          description: r.description || '',
          duration_minutes: r.duration_minutes ?? 45,
          is_mandatory: r.is_mandatory ?? true,
          approval_required: r.approval_required ?? true,
          allow_multiple_interviewers: r.allow_multiple_interviewers ?? false,
          scoring_enabled: r.scoring_enabled ?? false,
          min_passing_score:
            r.min_passing_score !== null && r.min_passing_score !== undefined
              ? String(r.min_passing_score)
              : '',
          min_passing_criteria: r.min_passing_criteria || '',
          written_feedback_mandatory: r.written_feedback_mandatory ?? true,
          decision_mandatory: r.decision_mandatory ?? true,
          decision_options: r.decision_options || [...DECISION_OPTIONS],
          interviewer_instructions: r.interviewer_instructions || '',
          approval_rule: r.approval_rule || null
        })
      )
    : [createEmptyRound(1, { round_name: 'Round 1', interview_type: 'HR Screening' })];

  return {
    name: workflow.name || '',
    description: workflow.description || '',
    job_master_id: workflow.job_master_id ? String(workflow.job_master_id) : '',
    status: workflow.status === 'active' ? 'active' : 'inactive',
    change_note: '',
    rounds
  };
}

export function serializeWorkflowPayload(form) {
  return {
    name: (form.name || '').trim(),
    description: (form.description || '').trim(),
    job_master_id: form.job_master_id ? Number(form.job_master_id) : null,
    status: form.status === 'active' ? 'active' : 'inactive',
    change_note: (form.change_note || '').trim(),
    rounds: (form.rounds || []).map((r) => ({
      round_name: (r.round_name || '').trim(),
      interview_type: r.interview_type || 'Custom Round',
      description: (r.description || '').trim(),
      duration_minutes: Number(r.duration_minutes) || 45,
      is_mandatory: Boolean(r.is_mandatory),
      approval_required: Boolean(r.approval_required),
      allow_multiple_interviewers: Boolean(r.allow_multiple_interviewers),
      scoring_enabled: Boolean(r.scoring_enabled),
      min_passing_score:
        r.scoring_enabled && r.min_passing_score !== '' && r.min_passing_score !== null
          ? Number(r.min_passing_score)
          : null,
      min_passing_criteria: (r.min_passing_criteria || '').trim(),
      written_feedback_mandatory: Boolean(r.written_feedback_mandatory),
      decision_mandatory: Boolean(r.decision_mandatory),
      decision_options:
        Array.isArray(r.decision_options) && r.decision_options.length
          ? r.decision_options
          : [...DECISION_OPTIONS],
      interviewer_instructions: (r.interviewer_instructions || '').trim(),
      approval_rule: {
        approval_required: Boolean(r.approval_required),
        approval_mode: r.approval_rule?.approval_mode || 'parallel',
        approval_requirement: r.approval_rule?.approval_requirement || 'all',
        quorum_count: Math.max(1, Number(r.approval_rule?.quorum_count || 1)),
        approver_roles: Array.isArray(r.approval_rule?.approver_roles)
          ? r.approval_rule.approver_roles
          : ['admin', 'super_admin'],
        approver_user_ids: Array.isArray(r.approval_rule?.approver_user_ids)
          ? r.approval_rule.approver_user_ids
          : [],
        require_approval_comment: Boolean(r.approval_rule?.require_approval_comment),
        require_rejection_reason: r.approval_rule?.require_rejection_reason ?? true,
        allow_interviewer_self_approval: Boolean(r.approval_rule?.allow_interviewer_self_approval)
      }
    }))
  };
}

export function getWorkflowStatusBadge(status) {
  if (status === 'active') {
    return {
      label: 'Active',
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200'
    };
  }
  return {
    label: 'Inactive',
    className: 'bg-slate-100 text-slate-600 border-slate-200'
  };
}
