import { createEmptyRound, DECISION_OPTIONS, INTERVIEW_TYPE_OPTIONS, serializeWorkflowPayload } from './workflow';
import { emptyJobMasterForm, formToJobMasterPayload, jobMasterToForm } from './jobFormat';
import { ALL_PERMISSIONS } from './permissions';

/**
 * Reusable module keys for structured Assistant drafts across ALL ProofHire modules.
 */
export const DRAFT_MODULES = {
  JOB_MASTERS: 'job_masters',
  WORKFLOWS: 'workflows',
  ROLE_MASTER: 'role_master',
  USER_MANAGEMENT: 'user_management',
  RESUME_SCREENING: 'resume_screening',
  CANDIDATE_MANAGEMENT: 'candidate_management',
  SHORTLIST: 'shortlist',
  INTERVIEW_ASSIGNMENTS: 'interview_assignments',
  MY_INTERVIEWS: 'my_interviews',
  CONDUCT_INTERVIEW: 'conduct_interview',
  INTERVIEW_QUESTIONS: 'interview_questions',
  INTERVIEW_FEEDBACK: 'interview_feedback',
  APPROVAL_CENTER: 'approval_center',
  FINAL_HIRING_REVIEW: 'final_hiring_review',
  EMAIL_COMMUNICATION: 'email_communication',
  ANALYTICS_REPORTS: 'analytics_reports',
  FEEDBACK: 'interview_feedback',
  FINAL_REVIEW: 'final_hiring_review'
};

export const DRAFT_LIFECYCLE_STATUSES = {
  GENERATED: 'draft_generated',
  APPLIED: 'draft_applied',
  EDITED: 'draft_edited',
  READY_FOR_REVIEW: 'draft_ready_for_review',
  SAVED: 'draft_saved',
  SUBMITTED: 'draft_submitted',
  DISCARDED: 'draft_discarded'
};

export function getDraftStatusLabel(status, fallback = 'Draft – Not Saved') {
  const map = {
    draft_generated: 'Draft Generated – Not Saved',
    draft_applied: 'Draft Applied – Not Saved',
    draft_edited: 'Draft Edited – Not Saved',
    draft_ready_for_review: 'Draft Ready for Review',
    draft_saved: 'Draft Saved',
    draft_submitted: 'Draft Submitted',
    draft_discarded: 'Draft Discarded'
  };
  return map[status] || fallback;
}

const VALID_PERMISSIONS_SET = new Set(ALL_PERMISSIONS || []);

export function normalizeConductQuestionItem(q, idx = 0) {
  if (typeof q === 'string') {
    const t = q.trim();
    if (!t) return null;
    return {
      id: `q-${idx + 1}`,
      question: t,
      category: 'Role Competency',
      source: 'assistant',
      asked: false,
      note: '',
      candidate_answer: '',
      strong_answer_guide: ''
    };
  }
  if (q && typeof q === 'object') {
    const t = String(q.question || q.text || '').trim();
    if (!t) return null;
    return {
      id: String(q.id || `q-${idx + 1}`),
      question: t,
      category: String(q.category || 'Role Competency'),
      source: String(q.source || 'assistant'),
      asked: Boolean(q.asked),
      note: String(q.note || ''),
      candidate_answer: String(q.candidate_answer || ''),
      strong_answer_guide: String(q.strong_answer_guide || '')
    };
  }
  return null;
}

export function normalizeConductNotesObj(raw = {}) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    candidate_answers: String(obj.candidate_answers || ''),
    observations: String(obj.observations || ''),
    strengths: String(obj.strengths || ''),
    weaknesses: String(obj.weaknesses || ''),
    concerns: String(obj.concerns || ''),
    follow_up_notes: String(obj.follow_up_notes || '')
  };
}

function normalizeConductDraftData(raw = {}) {
  const rawItems =
    Array.isArray(raw.question_items) && raw.question_items.length > 0
      ? raw.question_items
      : Array.isArray(raw.questions)
        ? raw.questions
        : [];
  const questionItems = rawItems
    .map((q, idx) => normalizeConductQuestionItem(q, idx))
    .filter(Boolean);
  const questions =
    Array.isArray(raw.questions) && raw.questions.length > 0
      ? raw.questions
          .map((q) => (typeof q === 'string' ? q : String(q?.question || '')))
          .filter(Boolean)
      : questionItems.map((q) => q.question);
  return {
    round_id: raw.round_id || null,
    candidate_id: raw.candidate_id || null,
    candidate_name: String(raw.candidate_name || ''),
    round_name: String(raw.round_name || ''),
    job_title: String(raw.job_title || ''),
    questions,
    question_items: questionItems,
    conduct_notes: normalizeConductNotesObj(raw.conduct_notes),
    notes: String(raw.notes || '')
  };
}

export const MODULE_ADAPTERS = {
  [DRAFT_MODULES.ROLE_MASTER]: {
    module: DRAFT_MODULES.ROLE_MASTER,
    label: 'User Role Master',
    targetScreen: 'role-master',
    formComponent: 'RoleFormModal',
    actionLabel: 'Apply to User Role Master',
    requiresSuperAdmin: true,
    requiredPermissions: ['manage_permissions'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      role_name: String(raw.role_name || '').trim(),
      description: String(raw.description || '').trim(),
      is_active: raw.is_active !== false,
      permissions: Array.isArray(raw.permissions)
        ? raw.permissions.filter((p) => VALID_PERMISSIONS_SET.has(String(p)))
        : []
    })
  },
  [DRAFT_MODULES.USER_MANAGEMENT]: {
    module: DRAFT_MODULES.USER_MANAGEMENT,
    label: 'User Management',
    targetScreen: 'users',
    formComponent: 'UserFormModal',
    actionLabel: 'Apply to User Form',
    requiredPermissions: ['manage_users'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      full_name: String(raw.full_name || '').trim(),
      email: String(raw.email || '').trim().toLowerCase(),
      role: String(raw.role || 'interviewer').trim().toLowerCase(),
      role_id: raw.role_id || null,
      is_active: raw.is_active !== false
    })
  },
  [DRAFT_MODULES.JOB_MASTERS]: {
    module: DRAFT_MODULES.JOB_MASTERS,
    label: 'Job Master',
    targetScreen: 'jobs',
    formComponent: 'JobMasterForm',
    actionLabel: 'Apply to Job Master',
    requiredPermissions: ['manage_jobs'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => normalizeIncomingJobMasterFields(raw)
  },
  [DRAFT_MODULES.RESUME_SCREENING]: {
    module: DRAFT_MODULES.RESUME_SCREENING,
    label: 'Resume Screening',
    targetScreen: 'upload',
    formComponent: 'ResumeUploadScreen',
    actionLabel: 'Apply to Resume Screening',
    requiredPermissions: ['manage_candidates'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      jobMasterId: raw.jobMasterId || null,
      title: String(raw.title || ''),
      description: String(raw.description || '')
    })
  },
  [DRAFT_MODULES.CANDIDATE_MANAGEMENT]: {
    module: DRAFT_MODULES.CANDIDATE_MANAGEMENT,
    label: 'Candidate Management',
    targetScreen: 'candidates',
    formComponent: 'CandidateListScreen',
    actionLabel: 'Open Candidate Management',
    requiredPermissions: ['manage_candidates', 'view_assigned_interviews'],
    supportsEditableForm: false,
    normalizeData: (raw = {}) => ({ ...raw })
  },
  [DRAFT_MODULES.SHORTLIST]: {
    module: DRAFT_MODULES.SHORTLIST,
    label: 'Candidate Shortlisting',
    targetScreen: 'shortlist',
    formComponent: 'EditShortlistNotesModal',
    actionLabel: 'Apply to Candidate Shortlist',
    requiredPermissions: ['shortlist_candidates'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      shortlist_id: raw.shortlist_id || null,
      candidate_id: raw.candidate_id || null,
      candidate_name: String(raw.candidate_name || ''),
      job_id: raw.job_id || null,
      status: String(raw.status || 'Shortlisted'),
      notes: String(raw.notes || '')
    })
  },
  [DRAFT_MODULES.WORKFLOWS]: {
    module: DRAFT_MODULES.WORKFLOWS,
    label: 'Interview Workflow Builder',
    targetScreen: 'workflows',
    formComponent: 'InterviewWorkflowScreen',
    actionLabel: 'Open in Workflow Builder',
    requiredPermissions: ['manage_interviews'],
    supportsEditableForm: true
  },
  [DRAFT_MODULES.INTERVIEW_ASSIGNMENTS]: {
    module: DRAFT_MODULES.INTERVIEW_ASSIGNMENTS,
    label: 'Interview Assignment & Scheduling',
    targetScreen: 'assignments',
    formComponent: 'InterviewAssignmentsScreen',
    actionLabel: 'Apply to Interview Assignment',
    requiredPermissions: ['manage_interviews'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      job_master_id: raw.job_master_id ? String(raw.job_master_id) : '',
      job_title: String(raw.job_title || ''),
      candidate_id: raw.candidate_id ? String(raw.candidate_id) : '',
      candidate_name: String(raw.candidate_name || ''),
      workflow_id: raw.workflow_id ? String(raw.workflow_id) : '',
      sequence_order: raw.sequence_order ? String(raw.sequence_order) : '1',
      round_name: String(raw.round_name || ''),
      interviewer_user_ids: Array.isArray(raw.interviewer_user_ids) ? [...raw.interviewer_user_ids] : [],
      interviewer_names: Array.isArray(raw.interviewer_names) ? [...raw.interviewer_names] : [],
      interview_date: String(raw.interview_date || ''),
      start_time: String(raw.start_time || ''),
      duration_minutes: raw.duration_minutes ? String(raw.duration_minutes) : '45',
      timezone_name: String(raw.timezone_name || 'UTC'),
      interview_mode: String(raw.interview_mode || 'Online'),
      meeting_location: String(raw.meeting_location || ''),
      additional_instructions: String(raw.additional_instructions || ''),
      notes: String(raw.notes || '')
    })
  },
  [DRAFT_MODULES.MY_INTERVIEWS]: {
    module: DRAFT_MODULES.MY_INTERVIEWS,
    label: 'My Interviews',
    targetScreen: 'my-interviews',
    formComponent: 'MyInterviewsScreen',
    actionLabel: 'Open My Interviews',
    requiredPermissions: ['view_assigned_interviews'],
    supportsEditableForm: false,
    normalizeData: (raw = {}) => ({ ...raw })
  },
  [DRAFT_MODULES.CONDUCT_INTERVIEW]: {
    module: DRAFT_MODULES.CONDUCT_INTERVIEW,
    label: 'Conduct Interview',
    targetScreen: 'my-interviews',
    formComponent: 'InterviewDetailWorkspace',
    actionLabel: 'Open Conduct Interview Workspace',
    requiredPermissions: ['view_assigned_interviews'],
    supportsEditableForm: true,
    normalizeData: normalizeConductDraftData
  },
  [DRAFT_MODULES.INTERVIEW_QUESTIONS]: {
    module: DRAFT_MODULES.INTERVIEW_QUESTIONS,
    label: 'Interview Questions',
    targetScreen: 'my-interviews',
    formComponent: 'InterviewDetailWorkspace',
    actionLabel: 'Apply to Conduct Interview Questions',
    requiredPermissions: ['view_assigned_interviews'],
    supportsEditableForm: true,
    normalizeData: normalizeConductDraftData
  },
  [DRAFT_MODULES.INTERVIEW_FEEDBACK]: {
    module: DRAFT_MODULES.INTERVIEW_FEEDBACK,
    label: 'Interview Feedback',
    targetScreen: 'my-interviews',
    formComponent: 'InterviewFeedbackModal',
    actionLabel: 'Apply to Feedback Form',
    requiredPermissions: ['submit_feedback'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      round_id: raw.round_id || null,
      candidate_id: raw.candidate_id || null,
      candidate_name: String(raw.candidate_name || ''),
      overall_rating: raw.overall_rating ?? null,
      technical_rating: raw.technical_rating ?? null,
      communication_rating: raw.communication_rating ?? null,
      problem_solving_rating: raw.problem_solving_rating ?? null,
      experience_rating: raw.experience_rating ?? null,
      professionalism_rating: raw.professionalism_rating ?? null,
      custom_category_ratings: Array.isArray(raw.custom_category_ratings) ? [...raw.custom_category_ratings] : [],
      skill_evaluations: Array.isArray(raw.skill_evaluations) ? [...raw.skill_evaluations] : [],
      key_strengths: String(raw.key_strengths || ''),
      areas_of_improvement: String(raw.areas_of_improvement || ''),
      technical_observations: String(raw.technical_observations || ''),
      communication_observations: String(raw.communication_observations || ''),
      experience_observations: String(raw.experience_observations || ''),
      concerns_risks: String(raw.concerns_risks || ''),
      questions_asked: String(raw.questions_asked || ''),
      candidate_responses: String(raw.candidate_responses || ''),
      additional_comments: String(raw.additional_comments || ''),
      recommended_next_steps: String(raw.recommended_next_steps || ''),
      decision: String(raw.decision || ''),
      score_decision_disagreement_reason: String(raw.score_decision_disagreement_reason || ''),
      assistant_meta: raw.assistant_meta && typeof raw.assistant_meta === 'object' ? { ...raw.assistant_meta } : null
    })
  },
  [DRAFT_MODULES.APPROVAL_CENTER]: {
    module: DRAFT_MODULES.APPROVAL_CENTER,
    label: 'Feedback & Approval Center',
    targetScreen: 'approvals',
    formComponent: 'ApprovalCenterScreen',
    actionLabel: 'Open in Approval Center',
    requiredPermissions: ['approve_candidates', 'review_feedback', 'manage_interviews'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      feedback_id: raw.feedback_id || null,
      candidate_id: raw.candidate_id || null,
      candidate_name: String(raw.candidate_name || ''),
      round_id: raw.round_id || null,
      round_name: String(raw.round_name || ''),
      comment: String(raw.comment || '')
    })
  },
  [DRAFT_MODULES.FINAL_HIRING_REVIEW]: {
    module: DRAFT_MODULES.FINAL_HIRING_REVIEW,
    label: 'Final Hiring Review',
    targetScreen: 'final-review',
    formComponent: 'FinalHiringReviewScreen',
    actionLabel: 'Apply to Final Hiring Review',
    requiredPermissions: ['finalize_hiring', 'approve_final_hiring', 'review_feedback', 'manage_users'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      candidate_id: raw.candidate_id || null,
      candidate_name: String(raw.candidate_name || ''),
      job_title: String(raw.job_title || ''),
      final_review_comments: String(raw.final_review_comments || ''),
      overall_suitability: String(raw.overall_suitability || ''),
      role_specific_suitability: String(raw.role_specific_suitability || ''),
      experience_suitability: String(raw.experience_suitability || ''),
      skill_suitability: String(raw.skill_suitability || ''),
      communication_suitability: String(raw.communication_suitability || ''),
      collaboration_observations: String(raw.collaboration_observations || ''),
      compensation_expectations: String(raw.compensation_expectations || ''),
      availability_notice_period: String(raw.availability_notice_period || ''),
      additional_considerations: String(raw.additional_considerations || '')
    })
  },
  [DRAFT_MODULES.EMAIL_COMMUNICATION]: {
    module: DRAFT_MODULES.EMAIL_COMMUNICATION,
    label: 'Email Communication',
    targetScreen: 'email-outbox',
    formComponent: 'PrepareEmailModal',
    actionLabel: 'Apply to Email Composer',
    requiredPermissions: ['manage_email_templates'],
    supportsEditableForm: true,
    normalizeData: (raw = {}) => ({
      recipient_email: String(raw.recipient_email || ''),
      recipient_name: String(raw.recipient_name || ''),
      subject: String(raw.subject || ''),
      body_text: String(raw.body_text || ''),
      template_key: String(raw.template_key || 'internal_hr_notification'),
      candidate_id: raw.candidate_id || null,
      interview_round_id: raw.interview_round_id || null
    })
  },
  [DRAFT_MODULES.ANALYTICS_REPORTS]: {
    module: DRAFT_MODULES.ANALYTICS_REPORTS,
    label: 'Recruitment Analytics & Reports',
    targetScreen: 'reports',
    formComponent: 'ReportsScreen',
    actionLabel: 'Open Analytics & Reports',
    requiredPermissions: ['view_reports', 'manage_candidates', 'manage_jobs', 'manage_interviews'],
    supportsEditableForm: false,
    normalizeData: (raw = {}) => ({
      report_key: String(raw.report_key || 'recruitment_overview'),
      job_master_id: raw.job_master_id ? String(raw.job_master_id) : '',
      job_title: String(raw.job_title || ''),
      candidate_id: raw.candidate_id ? String(raw.candidate_id) : '',
      start_date: String(raw.start_date || ''),
      end_date: String(raw.end_date || ''),
      kpis: raw.kpis || {},
      funnel: Array.isArray(raw.funnel) ? raw.funnel : []
    })
  }
};

export const DRAFT_MUTATING_RESPONSE_TYPES = new Set(['structured_draft', 'draft_update']);
const DRAFT_STORAGE_PREFIX = 'proofhire_assistant_drafts_v1:';
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const ALLOWED_JOB_MASTER_FORM_KEYS = new Set(Object.keys(emptyJobMasterForm()));

/**
 * Safe development diagnostics for tracing draft transfer without exposing PII.
 */
export function logDraftDiagnostic(stage, detail = {}) {
  if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test') {
    return;
  }
  try {
    // eslint-disable-next-line no-console
    console.info(`[ProofHire DraftTrace] ${stage}`, {
      timestamp: new Date().toISOString(),
      ...detail
    });
  } catch (e) {
    // ignore
  }
}

const VALID_EMPLOYMENT_TYPES = ['Full-Time', 'Part-Time', 'Contract', 'Internship', 'Temporary'];

function normalizeEmploymentTypeValue(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return '';
  const match = VALID_EMPLOYMENT_TYPES.find((opt) => opt.toLowerCase() === s.toLowerCase());
  if (match) return match;
  if (s.toLowerCase().includes('full')) return 'Full-Time';
  if (s.toLowerCase().includes('part')) return 'Part-Time';
  if (s.toLowerCase().includes('contract')) return 'Contract';
  if (s.toLowerCase().includes('intern')) return 'Internship';
  if (s.toLowerCase().includes('temp')) return 'Temporary';
  return '';
}

export function normalizeIncomingJobMasterFields(rawData = {}) {
  if (!rawData || typeof rawData !== 'object') return emptyJobMasterForm();
  const base = jobMasterToForm(rawData);
  base.employment_type = normalizeEmploymentTypeValue(base.employment_type);

  // Map conceptual requirement keys into existing Job Master schema fields without inventing new columns
  if (
    rawData.education_requirements &&
    (!Array.isArray(base.required_qualifications) || base.required_qualifications.length === 0)
  ) {
    const eduList = Array.isArray(rawData.education_requirements)
      ? rawData.education_requirements
      : [String(rawData.education_requirements)];
    base.required_qualifications = eduList.map((s) => String(s || '').trim()).filter(Boolean);
  }
  if (rawData.experience_requirements && !base.additional_requirements) {
    base.additional_requirements = `Experience Requirements: ${String(rawData.experience_requirements).trim()}`;
  }

  const clean = emptyJobMasterForm();
  Object.keys(clean).forEach((k) => {
    if (ALLOWED_JOB_MASTER_FORM_KEYS.has(k) && base[k] !== undefined) {
      clean[k] = base[k];
    }
  });
  return clean;
}

export function validateIncomingJobMasterDraft(draftOrServerObj) {
  if (!draftOrServerObj || typeof draftOrServerObj !== 'object') {
    return { valid: false, reason: 'No Job Master draft data was found to apply.' };
  }
  const raw = draftOrServerObj.data && typeof draftOrServerObj.data === 'object' ? draftOrServerObj.data : draftOrServerObj;
  const hasAnyContent = Boolean(
    String(raw.job_title || '').trim() ||
      String(raw.department || '').trim() ||
      String(raw.job_overview || '').trim() ||
      String(raw.job_description || '').trim() ||
      (Array.isArray(raw.key_responsibilities) && raw.key_responsibilities.length > 0) ||
      (Array.isArray(raw.required_skills) && raw.required_skills.length > 0)
  );
  if (!hasAnyContent) {
    return {
      valid: false,
      reason: 'The incoming Job Master draft is empty or incomplete and cannot populate the form.'
    };
  }
  return { valid: true, reason: '' };
}

export function extractStructuredDraftsFromPayload(structuredObj) {
  if (!structuredObj || typeof structuredObj !== 'object') return [];
  if (Array.isArray(structuredObj.structured_drafts) && structuredObj.structured_drafts.length > 0) {
    return structuredObj.structured_drafts.filter((d) => d && typeof d === 'object' && d.module);
  }
  if (structuredObj.structured_draft && typeof structuredObj.structured_draft === 'object') {
    return [structuredObj.structured_draft];
  }
  return [];
}

function normalizeInterviewType(rawType) {
  if (!rawType) return 'HR Screening';
  const match = INTERVIEW_TYPE_OPTIONS.find((opt) => opt.toLowerCase() === String(rawType).trim().toLowerCase());
  return match || 'Custom Round';
}

export function normalizeWorkflowDraftData(rawData = {}, existingData = null, jobMasters = []) {
  const existingRounds = Array.isArray(existingData?.rounds) ? existingData.rounds : [];
  const rawRounds = Array.isArray(rawData.rounds) && rawData.rounds.length > 0 ? rawData.rounds : existingRounds;

  const normalizedRounds = (rawRounds.length > 0
    ? rawRounds
    : [createEmptyRound(1, { round_name: 'Round 1', interview_type: 'HR Screening' })]
  ).map((rd, idx) => {
    const prevSame =
      existingRounds.find((er) => er.localKey && rd.localKey && er.localKey === rd.localKey) ||
      existingRounds[idx] ||
      null;
    const base = createEmptyRound(idx + 1, {
      round_name: rd.round_name || `Round ${idx + 1}`,
      interview_type: normalizeInterviewType(rd.interview_type),
      description: rd.description || '',
      duration_minutes: rd.duration_minutes ?? 45,
      is_mandatory: rd.is_mandatory ?? true,
      approval_required: rd.approval_required ?? true,
      allow_multiple_interviewers: rd.allow_multiple_interviewers ?? false,
      scoring_enabled: rd.scoring_enabled ?? false,
      min_passing_score:
        rd.min_passing_score !== null && rd.min_passing_score !== undefined ? String(rd.min_passing_score) : '',
      min_passing_criteria: rd.min_passing_criteria || '',
      written_feedback_mandatory: rd.written_feedback_mandatory ?? true,
      decision_mandatory: rd.decision_mandatory ?? true,
      decision_options:
        Array.isArray(rd.decision_options) && rd.decision_options.length ? rd.decision_options : [...DECISION_OPTIONS],
      interviewer_instructions: rd.interviewer_instructions || '',
      approval_rule: rd.approval_rule || null
    });
    if (rd.localKey) {
      base.localKey = rd.localKey;
    } else if (prevSame?.localKey && existingRounds.length === rawRounds.length) {
      base.localKey = prevSame.localKey;
    }
    return base;
  });

  let resolvedJobId = rawData.job_master_id ?? existingData?.job_master_id ?? '';
  if (resolvedJobId && Array.isArray(jobMasters) && jobMasters.length > 0) {
    const exists = jobMasters.some((j) => Number(j.id) === Number(resolvedJobId));
    if (!exists && existingData?.job_master_id) {
      resolvedJobId = existingData.job_master_id;
    }
  }

  return {
    name: rawData.name ?? existingData?.name ?? '',
    description: rawData.description ?? existingData?.description ?? '',
    job_master_id: resolvedJobId ? String(resolvedJobId) : '',
    status: 'inactive',
    change_note: rawData.change_note ?? existingData?.change_note ?? '',
    rounds: normalizedRounds
  };
}

export function createWorkflowDraftRecord(serverDraft, existingDraft = null, jobMasters = []) {
  if (!serverDraft || typeof serverDraft !== 'object') return existingDraft;
  const normalizedData = normalizeWorkflowDraftData(
    serverDraft.data || {},
    existingDraft?.data || null,
    jobMasters
  );
  const jobIdNum = normalizedData.job_master_id ? Number(normalizedData.job_master_id) : null;
  const matchedJob = (jobMasters || []).find((j) => Number(j.id) === jobIdNum);

  return {
    draftId: serverDraft.draft_id || existingDraft?.draftId || `draft-wf-${Date.now().toString(36)}`,
    module: serverDraft.module || DRAFT_MODULES.WORKFLOWS,
    targetScreen: serverDraft.target_screen || 'workflows',
    mode: serverDraft.mode || 'create',
    jobMasterId: jobIdNum,
    jobTitle: serverDraft.job_title || matchedJob?.job_title || existingDraft?.jobTitle || '',
    saved: false,
    requiresHumanAction: true,
    hasManualEdits: Boolean(existingDraft?.hasManualEdits),
    lastModifiedBy: 'assistant',
    assistantRevision: (existingDraft?.assistantRevision || 0) + 1,
    updatedAt: new Date().toISOString(),
    validation: serverDraft.validation || { valid: true, errors: [], warnings: [] },
    data: normalizedData
  };
}

export function createJobMasterDraftRecord(serverDraft, existingDraft = null, applyImmediately = false) {
  if (!serverDraft || typeof serverDraft !== 'object') return existingDraft;
  const normalizedData = normalizeIncomingJobMasterFields(serverDraft.data || {});
  return {
    draftId: serverDraft.draft_id || existingDraft?.draftId || `draft-jm-${Date.now().toString(36)}`,
    module: DRAFT_MODULES.JOB_MASTERS,
    targetScreen: 'jobs',
    actionLabel: serverDraft.action_label || 'Apply to Job Master',
    mode: serverDraft.mode || 'create',
    existingJobId: serverDraft.existing_job_id || existingDraft?.existingJobId || null,
    appliedToForm: Boolean(applyImmediately || existingDraft?.appliedToForm),
    saved: false,
    requiresHumanAction: true,
    hasManualEdits: Boolean(existingDraft?.hasManualEdits),
    suggestedFields: Array.isArray(serverDraft.suggested_fields)
      ? [...serverDraft.suggested_fields]
      : existingDraft?.suggestedFields || [],
    lastModifiedBy: 'assistant',
    assistantRevision: (existingDraft?.assistantRevision || 0) + 1,
    updatedAt: new Date().toISOString(),
    validation: serverDraft.validation || { valid: true, errors: [], warnings: [] },
    data: normalizedData
  };
}

export function createUniversalDraftRecord(
  serverDraft,
  existingDraft = null,
  applyImmediately = false,
  jobMasters = []
) {
  if (!serverDraft || typeof serverDraft !== 'object' || !serverDraft.module) return existingDraft;
  const mod = serverDraft.module;
  if (mod === DRAFT_MODULES.JOB_MASTERS) {
    return createJobMasterDraftRecord(serverDraft, existingDraft, applyImmediately);
  }
  if (mod === DRAFT_MODULES.WORKFLOWS) {
    return createWorkflowDraftRecord(serverDraft, existingDraft, jobMasters);
  }
  const adapter = MODULE_ADAPTERS[mod];
  const rawData = serverDraft.data && typeof serverDraft.data === 'object' ? serverDraft.data : {};
  const normalizedData = adapter?.normalizeData ? adapter.normalizeData(rawData) : { ...rawData };
  const applied = Boolean(applyImmediately || existingDraft?.appliedToForm);
  const statusVal =
    serverDraft.status && serverDraft.status !== DRAFT_LIFECYCLE_STATUSES.GENERATED
      ? serverDraft.status
      : applied
        ? DRAFT_LIFECYCLE_STATUSES.APPLIED
        : DRAFT_LIFECYCLE_STATUSES.GENERATED;

  return {
    draftId: serverDraft.draft_id || existingDraft?.draftId || `draft-${mod}-${Date.now().toString(36)}`,
    draftType: serverDraft.draft_type || mod,
    module: mod,
    moduleLabel: serverDraft.module_label || adapter?.label || mod,
    targetScreen: serverDraft.target_screen || adapter?.targetScreen || 'assistant',
    targetForm: serverDraft.target_form || adapter?.formComponent || '',
    actionLabel: serverDraft.action_label || adapter?.actionLabel || 'Apply Draft',
    mode: serverDraft.mode || 'create',
    source:
      serverDraft.source ||
      (serverDraft.lastModifiedBy === 'user' ? existingDraft?.source || 'manual_seed' : 'assistant'),
    recordId: serverDraft.record_id ?? existingDraft?.recordId ?? null,
    userId: serverDraft.user_id || existingDraft?.userId || null,
    appliedToForm: applied,
    status: statusVal,
    saved: false,
    requiresHumanAction: true,
    hasManualEdits: Boolean(existingDraft?.hasManualEdits),
    missingRequired: Array.isArray(serverDraft.missing_required)
      ? [...serverDraft.missing_required]
      : existingDraft?.missingRequired || [],
    suggestedFields: Array.isArray(serverDraft.suggested_fields)
      ? [...serverDraft.suggested_fields]
      : existingDraft?.suggestedFields || [],
    summary: serverDraft.summary || existingDraft?.summary || '',
    lastModifiedBy: serverDraft.lastModifiedBy || 'assistant',
    assistantRevision: serverDraft.lastModifiedBy === 'user' ? (existingDraft?.assistantRevision || 0) : (existingDraft?.assistantRevision || 0) + 1,
    createdAt: serverDraft.created_at || existingDraft?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    validation: serverDraft.validation || { valid: true, errors: [], warnings: [] },
    data: normalizedData
  };
}

export function validateModuleDraft(module, draftOrServerObj) {
  if (module === DRAFT_MODULES.JOB_MASTERS) {
    return validateIncomingJobMasterDraft(draftOrServerObj);
  }
  if (!draftOrServerObj || typeof draftOrServerObj !== 'object') {
    return { valid: false, reason: 'No draft payload was found to apply.' };
  }
  const data = draftOrServerObj.data && typeof draftOrServerObj.data === 'object' ? draftOrServerObj.data : draftOrServerObj;
  if (!data || typeof data !== 'object' || Object.keys(data).length === 0) {
    return { valid: false, reason: 'The incoming draft is empty or incomplete and cannot populate the form.' };
  }
  if (module === DRAFT_MODULES.WORKFLOWS && (!Array.isArray(data.rounds) || data.rounds.length === 0)) {
    return { valid: false, reason: 'The incoming Workflow draft contains no interview rounds.' };
  }
  if (module === DRAFT_MODULES.ROLE_MASTER && !String(data.role_name || '').trim()) {
    return { valid: false, reason: 'The incoming User Role Master draft is missing a Role Name.' };
  }
  return { valid: true, reason: '' };
}

export function hydrateDraftsFromConversationMessages(messages = [], prevDrafts = {}, jobMasters = []) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const latestByModule = {};

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.sender !== 'assistant' || !msg.structured) continue;
    const rt = msg.structured.response_type;
    if (rt && !DRAFT_MUTATING_RESPONSE_TYPES.has(rt)) continue;
    const list = extractStructuredDraftsFromPayload(msg.structured);
    list.forEach((sd) => {
      if (sd.module && !latestByModule[sd.module]) {
        latestByModule[sd.module] = sd;
      }
    });
  }

  const next = { ...prevDrafts };
  let changed = false;

  Object.entries(latestByModule).forEach(([mod, sd]) => {
    if (!next[mod] && validateModuleDraft(mod, sd).valid) {
      next[mod] = createUniversalDraftRecord(sd, null, false, jobMasters);
      changed = true;
    }
  });

  if (changed) {
    logDraftDiagnostic('hydrated_from_history', {
      modules: Object.keys(latestByModule)
    });
  }
  return changed ? next : null;
}

export function loadPersistedAssistantDrafts(userId) {
  if (!userId || typeof window === 'undefined' || !window.localStorage) {
    return null;
  }
  const key = `${DRAFT_STORAGE_PREFIX}${userId}`;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || String(parsed.ownerUserId) !== String(userId)) {
      window.localStorage.removeItem(key);
      return null;
    }
    if (!parsed.expiresAt || Number(parsed.expiresAt) < Date.now()) {
      window.localStorage.removeItem(key);
      return null;
    }
    const drafts = parsed.drafts;
    if (!drafts || typeof drafts !== 'object') return null;
    const clean = {};
    Object.entries(drafts).forEach(([k, v]) => {
      if (v && typeof v === 'object' && v.data && typeof v.data === 'object') {
        clean[k] = v;
      }
    });
    return clean;
  } catch (e) {
    try {
      window.localStorage.removeItem(key);
    } catch (err) {
      // ignore
    }
    return null;
  }
}

export function savePersistedAssistantDrafts(userId, drafts) {
  if (!userId || typeof window === 'undefined' || !window.localStorage) return;
  const key = `${DRAFT_STORAGE_PREFIX}${userId}`;
  try {
    const sanitized = {};
    Object.entries(drafts || {}).forEach(([k, v]) => {
      if (v) sanitized[k] = v;
    });
    if (Object.keys(sanitized).length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    const payload = {
      ownerUserId: String(userId),
      expiresAt: Date.now() + DRAFT_TTL_MS,
      updatedAt: new Date().toISOString(),
      drafts: sanitized
    };
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch (e) {
    // ignore storage quota errors
  }
}

export function clearPersistedAssistantDrafts(userId) {
  if (!userId || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${userId}`);
  } catch (e) {
    // ignore
  }
}

export function serializeActiveDraftForAssistant(draftRecord) {
  if (!draftRecord || !draftRecord.data) return null;
  if (draftRecord.module === DRAFT_MODULES.WORKFLOWS) {
    const serialized = serializeWorkflowPayload(draftRecord.data);
    return {
      draft_id: draftRecord.draftId,
      module: DRAFT_MODULES.WORKFLOWS,
      has_manual_edits: Boolean(draftRecord.hasManualEdits),
      data: {
        ...serialized,
        rounds: serialized.rounds.map((r, idx) => ({
          ...r,
          sequence_order: idx + 1,
          localKey: draftRecord.data.rounds[idx]?.localKey || null
        }))
      }
    };
  }
  if (draftRecord.module === DRAFT_MODULES.JOB_MASTERS) {
    return {
      draft_id: draftRecord.draftId,
      module: DRAFT_MODULES.JOB_MASTERS,
      existing_job_id: draftRecord.existingJobId || null,
      has_manual_edits: Boolean(draftRecord.hasManualEdits),
      data: formToJobMasterPayload(draftRecord.data)
    };
  }
  return {
    draft_id: draftRecord.draftId,
    module: draftRecord.module,
    has_manual_edits: Boolean(draftRecord.hasManualEdits),
    data: draftRecord.data
  };
}

export function serializeAllActiveDrafts(draftsMap = {}) {
  const out = {};
  if (!draftsMap || typeof draftsMap !== 'object') return out;
  Object.entries(draftsMap).forEach(([key, rec]) => {
    const s = serializeActiveDraftForAssistant(rec);
    if (s) out[key] = s;
  });
  return out;
}
