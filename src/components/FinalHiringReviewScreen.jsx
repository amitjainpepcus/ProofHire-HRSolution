import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Award,
  Search,
  RefreshCw,
  Loader2,
  Eye,
  FileText,
  CheckCircle2,
  XCircle,
  PauseCircle,
  PlayCircle,
  Users,
  Scale,
  History,
  Settings,
  AlertTriangle,
  CalendarPlus,
  UserCheck,
  ShieldCheck,
  ArrowLeft,
  Save,
  Bookmark,
  Briefcase,
  Mail,
  X
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getFinalReviewList,
  getFinalReviewDetail,
  getFinalReviewers,
  updateFinalHiringConfig,
  assignFinalReviewer,
  saveFinalReviewDraft,
  submitFinalRecommendation,
  approveFinalRecommendation,
  rejectFinalRecommendation,
  requestAdditionalFinalReview,
  recordFinalDecision,
  resumeFinalReview,
  requestAdditionalInterviewFromFinalReview,
  compareFinalReviewCandidates,
  getFeedbackReviewList
} from '../services/api';
import {
  FINAL_REVIEW_STATUS_OPTIONS,
  FINAL_REJECTION_CATEGORIES,
  SUITABILITY_LEVELS,
  getFinalReviewStatusBadge,
  formatFinalHistoryAction
} from '../utils/finalReview';
import { getApprovalStatusBadge } from '../utils/approvals';
import { RATING_LABEL_MAP, getDecisionBadge } from '../utils/feedback';
import { hasPermission } from '../utils/permissions';
import { ResumePreviewModal } from './ShortlistModals';
import PrepareEmailModal from './PrepareEmailModal';
import CandidateTimelinePanel from './CandidateTimelinePanel';
import DraftStatusBanner from './DraftStatusBanner';
import ConsolidatedCandidateFeedbackPanel from './ConsolidatedCandidateFeedbackPanel';

function formatTs(ts) {
  if (!ts) return '—';
  const norm = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

const EMPTY_FORM = {
  final_review_comments: '',
  management_comments: '',
  additional_notes: '',
  overall_suitability: '',
  role_specific_suitability: '',
  experience_suitability: '',
  skill_suitability: '',
  communication_suitability: '',
  collaboration_observations: '',
  compensation_expectations: '',
  availability_notice_period: '',
  additional_considerations: ''
};

function FinalConfigModal({ open, config, approvers, onSave, onClose }) {
  const [form, setForm] = useState({
    approval_required: false,
    approval_mode: 'parallel',
    approval_requirement: 'all',
    quorum_count: 1,
    approver_roles: ['super_admin'],
    approver_user_ids: [],
    require_decision_comment: true
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && config) {
      setForm({
        approval_required: Boolean(config.approval_required),
        approval_mode: config.approval_mode || 'parallel',
        approval_requirement: config.approval_requirement || 'all',
        quorum_count: Number(config.quorum_count || 1),
        approver_roles: Array.isArray(config.approver_roles) ? config.approver_roles : ['super_admin'],
        approver_user_ids: Array.isArray(config.approver_user_ids) ? config.approver_user_ids : [],
        require_decision_comment: Boolean(config.require_decision_comment ?? true)
      });
    }
  }, [open, config]);

  if (!open) return null;

  const toggleRole = (role) => {
    setForm((prev) => {
      const exists = prev.approver_roles.includes(role);
      const next = exists ? prev.approver_roles.filter((r) => r !== role) : [...prev.approver_roles, role];
      return { ...prev, approver_roles: next };
    });
  };

  const toggleUser = (uid) => {
    setForm((prev) => {
      const exists = prev.approver_user_ids.includes(uid);
      const next = exists ? prev.approver_user_ids.filter((u) => u !== uid) : [...prev.approver_user_ids, uid];
      return { ...prev, approver_user_ids: next };
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave(form);
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Failed to update configuration.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50" role="dialog" aria-modal="true" aria-label="Final Hiring Approval Configuration">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900">Final Hiring Approval Configuration</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100" aria-label="Close config">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.approval_required}
              onChange={(e) => setForm((p) => ({ ...p, approval_required: e.target.checked }))}
              className="rounded border-slate-300 text-blue-600"
            />
            <div>
              <p className="font-semibold text-slate-800">Require Mandatory Final Hiring Approval</p>
              <p className="text-[11px] text-slate-500">When enabled, candidates cannot be marked Selected or Rejected until final approval is completed.</p>
            </div>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Approval Mode</label>
              <select
                value={form.approval_mode}
                onChange={(e) => setForm((p) => ({ ...p, approval_mode: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="parallel">Parallel</option>
                <option value="sequential">Sequential (Ordered)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Completion Requirement</label>
              <select
                value={form.approval_requirement}
                onChange={(e) => setForm((p) => ({ ...p, approval_requirement: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="all">All Approvers</option>
                <option value="quorum">Quorum Count</option>
              </select>
            </div>
          </div>

          {form.approval_requirement === 'quorum' && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Minimum Quorum Approvals</label>
              <input
                type="number"
                min={1}
                max={20}
                value={form.quorum_count}
                onChange={(e) => setForm((p) => ({ ...p, quorum_count: Number(e.target.value || 1) }))}
                className="w-32 px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          )}

          <div>
            <p className="font-semibold text-slate-700 mb-1.5">Authorized Approver Roles</p>
            <div className="flex flex-wrap gap-2">
              {['super_admin', 'admin', 'approver'].map((r) => (
                <label key={r} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.approver_roles.includes(r)}
                    onChange={() => toggleRole(r)}
                  />
                  <span>{r === 'super_admin' ? 'Super Admin' : r === 'admin' ? 'Admin / HR' : 'Approver'}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="font-semibold text-slate-700 mb-1.5">Specific Approver Users (ordered for sequential)</p>
            <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
              {approvers.map((ap) => (
                <label key={ap.user_id} className="flex items-center justify-between px-3 py-2 hover:bg-slate-50 cursor-pointer">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={form.approver_user_ids.includes(ap.user_id)}
                      onChange={() => toggleUser(ap.user_id)}
                    />
                    <span className="font-medium text-slate-800">{ap.full_name}</span>
                  </div>
                  <span className="text-[11px] text-slate-500">{ap.role}</span>
                </label>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={form.require_decision_comment}
              onChange={(e) => setForm((p) => ({ ...p, require_decision_comment: e.target.checked }))}
            />
            <span className="font-semibold text-slate-700">Require mandatory comment on final hiring decisions</span>
          </label>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-60">
              {busy ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function FinalDecisionModal({
  open,
  mode, // 'Select / Hire' | 'Reject' | 'Keep in Talent Pool' | 'On Hold' | 'Resume' | 'Request Additional Interview' | 'Request Management Review' | 'Approve' | 'Reject Approval' | 'Request Additional Review'
  candidateName,
  approvers,
  initialComment = '',
  initialManagementComments = '',
  initialAdditionalNotes = '',
  onConfirm,
  onClose
}) {
  const [comment, setComment] = useState(initialComment);
  const [reason, setReason] = useState('');
  const [managementComments, setManagementComments] = useState(initialManagementComments);
  const [additionalNotes, setAdditionalNotes] = useState(initialAdditionalNotes);
  const [rejectionCategory, setRejectionCategory] = useState(FINAL_REJECTION_CATEGORIES[0]);
  const [talentNotes, setTalentNotes] = useState('');
  const [mgmtUserId, setMgmtUserId] = useState('');
  const [roundName, setRoundName] = useState('Additional Evaluation Round');
  const [interviewType, setInterviewType] = useState('Final Management Round');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [objective, setObjective] = useState('');
  const [approvalRequired, setApprovalRequired] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setComment(initialComment || '');
      setReason('');
      setManagementComments(initialManagementComments || '');
      setAdditionalNotes(initialAdditionalNotes || '');
      setRejectionCategory(FINAL_REJECTION_CATEGORIES[0]);
      setTalentNotes('');
      setMgmtUserId(approvers?.[0]?.user_id || '');
      setRoundName('Additional Evaluation Round');
      setInterviewType('Final Management Round');
      setDurationMinutes(45);
      setObjective('');
      setApprovalRequired(true);
      setErr('');
    }
  }, [open, mode, initialComment, initialManagementComments, initialAdditionalNotes, approvers]);

  if (!open) return null;

  const isSelect = mode === 'Select / Hire';
  const isReject = mode === 'Reject';
  const isPool = mode === 'Keep in Talent Pool';
  const isHold = mode === 'On Hold';
  const isResume = mode === 'Resume';
  const isAddInterview = mode === 'Request Additional Interview';
  const isMgmtReview = mode === 'Request Management Review';
  const isMgmtAction = mode === 'Approve' || mode === 'Reject Approval' || mode === 'Request Additional Review';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErr('');
    if (isSelect && !comment.trim()) {
      setErr('A final decision comment is required to mark a candidate Selected.');
      return;
    }
    if ((isReject || isPool || isHold || isResume) && !reason.trim()) {
      setErr('A mandatory reason is required.');
      return;
    }
    if (isAddInterview && (!reason.trim() || !objective.trim() || !roundName.trim())) {
      setErr('Round name, reason, and interview objective are required.');
      return;
    }
    if (isMgmtReview && (!reason.trim() || !mgmtUserId)) {
      setErr('Please select a management reviewer and provide a reason.');
      return;
    }
    if ((mode === 'Reject Approval' || mode === 'Request Additional Review') && !comment.trim()) {
      setErr('Comments are required for this approval decision.');
      return;
    }

    setBusy(true);
    try {
      await onConfirm({
        mode,
        comment: comment.trim(),
        reason: reason.trim(),
        managementComments: managementComments.trim(),
        additionalNotes: additionalNotes.trim(),
        rejectionCategory,
        talentNotes: talentNotes.trim(),
        mgmtUserId,
        roundName: roundName.trim(),
        interviewType,
        durationMinutes: Number(durationMinutes || 45),
        objective: objective.trim(),
        approvalRequired
      });
      onClose();
    } catch (error) {
      setErr(error?.message || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50" role="dialog" aria-modal="true" aria-label={mode}>
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">{mode}</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">Candidate: {candidateName}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-5 space-y-3.5 text-xs">
          {err && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-medium">
              {err}
            </div>
          )}

          {isReject && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Standardized Rejection Category</label>
              <select
                value={rejectionCategory}
                onChange={(e) => setRejectionCategory(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                {FINAL_REJECTION_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">All interview & approval history is preserved. No external rejection email is sent.</p>
            </div>
          )}

          {isMgmtReview && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Assign Management Reviewer</label>
              <select
                value={mgmtUserId}
                onChange={(e) => setMgmtUserId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select authorized reviewer...</option>
                {approvers.map((ap) => (
                  <option key={ap.user_id} value={ap.user_id}>
                    {ap.full_name} ({ap.role})
                  </option>
                ))}
              </select>
            </div>
          )}

          {isAddInterview && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Confirmed Round Name *</label>
                  <input
                    type="text"
                    value={roundName}
                    onChange={(e) => setRoundName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Interview Type</label>
                  <select
                    value={interviewType}
                    onChange={(e) => setInterviewType(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="Technical Interview">Technical Interview</option>
                    <option value="Coding / Practical Assessment">Coding / Practical Assessment</option>
                    <option value="Technical Manager Round">Technical Manager Round</option>
                    <option value="Project / Domain Discussion">Project / Domain Discussion</option>
                    <option value="Final Management Round">Final Management Round</option>
                    <option value="HR Screening">HR Screening</option>
                    <option value="Custom Round">Custom Round</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Duration (mins)</label>
                  <input
                    type="number"
                    min={15}
                    max={240}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200"
                  />
                </div>
                <label className="flex items-center gap-2 pt-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={approvalRequired}
                    onChange={(e) => setApprovalRequired(e.target.checked)}
                  />
                  <span className="font-semibold text-slate-700">Require Part 7 approval</span>
                </label>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Proposed Interview Objective *</label>
                <textarea
                  rows={2}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="Describe specific competencies or validation goals for this additional round..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
              <p className="text-[11px] text-slate-500">
                Creates an Unassigned round in the candidate&apos;s workflow without auto-scheduling. Assign & schedule via Interview Assignments.
              </p>
            </div>
          )}

          {(isReject || isPool || isHold || isResume || isAddInterview || isMgmtReview) && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Mandatory Reason *</label>
              <textarea
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Enter clear, job-related reason..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          )}

          {isPool && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Future Role / Talent Pool Notes</label>
              <textarea
                rows={2}
                value={talentNotes}
                onChange={(e) => setTalentNotes(e.target.value)}
                placeholder="Roles or teams where this candidate may fit in the future..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          )}

          {(isSelect || isReject || isMgmtAction) && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                {isSelect ? 'Final Decision Comment *' : isMgmtAction ? 'Approval Comment' : 'Additional Comments'}
              </label>
              <textarea
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Enter decision rationale..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          )}

          {(isSelect || isReject || isPool || isHold) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Management Comments</label>
                <textarea
                  rows={2}
                  value={managementComments}
                  onChange={(e) => setManagementComments(e.target.value)}
                  placeholder="Optional management sign-off note..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Additional Notes</label>
                <textarea
                  rows={2}
                  value={additionalNotes}
                  onChange={(e) => setAdditionalNotes(e.target.value)}
                  placeholder="Optional onboarding / follow-up notes..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
            </div>
          )}

          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
            <strong>Manual Confirmation Required:</strong> Recording <strong>{mode}</strong> updates the official Final Hiring Review record and audit timeline.
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`px-4 py-2 rounded-xl text-white font-semibold disabled:opacity-60 ${isReject || mode === 'Reject Approval'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : isSelect || mode === 'Approve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
            >
              {busy ? 'Processing...' : `Confirm ${mode}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function FinalHiringReviewScreen({
  currentUser,
  onOpenAssignments,
  onActivityChanged,
  onSelectedCandidateChange = null,
  assistantDraft = null,
  onAssistantDraftChange = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null
}) {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState({
    ready_for_final_review: 0,
    under_review: 0,
    pending_final_approval: 0,
    selected: 0,
    rejected: 0,
    talent_pool: 0,
    on_hold: 0
  });
  const [filterMeta, setFilterMeta] = useState({
    job_titles: [],
    departments: [],
    candidates: []
  });
  const [approvalConfig, setApprovalConfig] = useState(null);
  const [reviewers, setReviewers] = useState([]);
  const [approvers, setApprovers] = useState([]);

  // Filters
  const [q, setQ] = useState('');
  const [jobTitleFilter, setJobTitleFilter] = useState('all');
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [candidateFilter, setCandidateFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [completionFilter, setCompletionFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [quickFilter, setQuickFilter] = useState('all');

  // Detail & Compare views
  const [awaitingApprovalCandidates, setAwaitingApprovalCandidates] = useState([]);
  const [previewCandId, setPreviewCandId] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'screening' | 'interview-history' | 'final-review' | 'decision-history'
  const [evalForm, setEvalForm] = useState(EMPTY_FORM);
  const [assigneeId, setAssigneeId] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);

  // Comparison
  const [selectedCompareIds, setSelectedCompareIds] = useState([]);
  const [comparisonData, setComparisonData] = useState(null);
  const [comparing, setComparing] = useState(false);

  // Modals
  const [configOpen, setConfigOpen] = useState(false);
  const [modalMode, setModalMode] = useState(null);
  const [resumePreviewCandidate, setResumePreviewCandidate] = useState(null);
  const [emailModalOpen, setEmailModalOpen] = useState(false);

  const canConfigure =
    currentUser?.role === 'super_admin' ||
    hasPermission(currentUser, 'manage_permissions') ||
    hasPermission(currentUser, 'manage_settings');
  const canFinalize = hasPermission(currentUser, 'finalize_hiring');
  const canApprove = hasPermission(currentUser, 'approve_final_hiring') || canFinalize;

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getFinalReviewList({
        q,
        job_title: jobTitleFilter,
        department: departmentFilter,
        candidate_id: candidateFilter,
        final_review_status: statusFilter,
        interview_completion_status: completionFilter,
        start_date: startDate,
        end_date: endDate,
        quick_filter: quickFilter
      });
      if (!isMountedRef.current) return;
      const eligibleRows = data.reviews || [];
      setRows(eligibleRows);
      if (data.summary) setSummary(data.summary);
      setFilterMeta({
        job_titles: data.job_titles || [],
        departments: data.departments || [],
        candidates: data.candidates || []
      });
      if (data.approval_config) setApprovalConfig(data.approval_config);

      if (eligibleRows.length === 0) {
        try {
          const rev = await getFeedbackReviewList({});
          const byCand = new Map();
          (rev?.rounds || []).forEach((rd) => {
            if (!rd.candidate_id || Number(rd.submitted_count || 0) <= 0) return;
            const prev = byCand.get(rd.candidate_id) || {
              candidateId: rd.candidate_id,
              candidateName: rd.candidate_name || `Candidate #${rd.candidate_id}`,
              jobTitle: rd.job_title || '',
              submittedCount: 0
            };
            prev.submittedCount += Number(rd.submitted_count || 0);
            byCand.set(rd.candidate_id, prev);
          });
          const pendingList = Array.from(byCand.values());
          if (isMountedRef.current) {
            setAwaitingApprovalCandidates(pendingList);
            if (pendingList.length > 0) {
              setPreviewCandId((prev) => prev || String(pendingList[0].candidateId));
              setPreviewOpen((prev) => prev || true);
            }
          }
        } catch (e) {
          // ignore if caller lacks feedback review scope
        }
      } else {
        setAwaitingApprovalCandidates([]);
      }
    } catch (err) {
      if (isMountedRef.current) toast.error(err?.message || 'Failed to load Final Hiring Review.');
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [q, jobTitleFilter, departmentFilter, candidateFilter, statusFilter, completionFilter, startDate, endDate, quickFilter]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    (async () => {
      try {
        const res = await getFinalReviewers();
        if (!isMountedRef.current) return;
        setReviewers(res.reviewers || []);
        setApprovers(res.approvers || []);
      } catch (e) {
        // ignore
      }
    })();
  }, []);

  const hydrateDetail = useCallback((d) => {
    setDetail(d);
    const fr = d?.final_review || {};
    setEvalForm({
      final_review_comments: fr.final_review_comments || '',
      management_comments: fr.management_review_comments || '',
      additional_notes: fr.additional_considerations || '',
      overall_suitability: fr.overall_suitability || '',
      role_specific_suitability: fr.role_specific_suitability || '',
      experience_suitability: fr.experience_suitability || '',
      skill_suitability: fr.skill_suitability || '',
      communication_suitability: fr.communication_suitability || '',
      collaboration_observations: fr.collaboration_observations || '',
      compensation_expectations: fr.compensation_expectations || '',
      availability_notice_period: fr.availability_notice_period || '',
      additional_considerations: fr.additional_considerations || ''
    });
    setAssigneeId(fr.assigned_reviewer_id || '');
    if (d?.candidate && onSelectedCandidateChange) {
      onSelectedCandidateChange({ id: d.candidate.id, name: d.candidate.name });
    }
  }, [onSelectedCandidateChange]);

  const lastFinalDraftRevRef = useRef('');

  const openCandidateDetail = async (candidateId, tab = 'overview', draftOverride = null) => {
    setSelectedCandidateId(candidateId);
    setComparisonData(null);
    setActiveTab(tab);
    setLoadingDetail(true);
    try {
      const d = await getFinalReviewDetail(candidateId);
      if (isMountedRef.current) {
        hydrateDetail(d);
        if (draftOverride) {
          setEvalForm((prev) => ({
            ...prev,
            final_review_comments: draftOverride.final_review_comments || prev.final_review_comments,
            additional_considerations: draftOverride.additional_considerations || prev.additional_considerations,
            compensation_expectations: draftOverride.compensation_expectations || prev.compensation_expectations,
            availability_notice_period: draftOverride.availability_notice_period || prev.availability_notice_period
          }));
        }
      }
    } catch (err) {
      if (isMountedRef.current) toast.error(err?.message || 'Failed to load candidate final profile.');
    } finally {
      if (isMountedRef.current) setLoadingDetail(false);
    }
  };

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) lastFinalDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastFinalDraftRevRef.current !== revKey) {
      lastFinalDraftRevRef.current = revKey;
      const cid = assistantDraft.data.candidate_id ? Number(assistantDraft.data.candidate_id) : null;
      if (cid) {
        openCandidateDetail(cid, 'final-review', assistantDraft.data);
      }
    }
  }, [assistantDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleCompareCandidate = (cid) => {
    setSelectedCompareIds((prev) =>
      prev.includes(cid) ? prev.filter((id) => id !== cid) : [...prev, cid]
    );
  };

  const handleRunComparison = async (idsToCompare = selectedCompareIds) => {
    if (idsToCompare.length < 2) {
      toast.error('Select at least 2 candidates applying for the same job to compare.');
      return;
    }
    setComparing(true);
    try {
      const comp = await compareFinalReviewCandidates(idsToCompare);
      setComparisonData(comp);
      setSelectedCandidateId(null);
    } catch (err) {
      toast.error(err?.message || 'Unable to compare candidates.');
    } finally {
      setComparing(false);
    }
  };

  const handleSaveConfig = async (payload) => {
    const updated = await updateFinalHiringConfig(payload);
    setApprovalConfig(updated);
    toast.success('Final hiring approval configuration saved.');
    await loadList();
  };

  const handleAssignReviewer = async () => {
    if (!selectedCandidateId || !assigneeId) return;
    try {
      const d = await assignFinalReviewer(selectedCandidateId, assigneeId);
      hydrateDetail(d);
      toast.success('Final reviewer assigned.');
      await loadList();
      if (onActivityChanged) onActivityChanged();
    } catch (err) {
      toast.error(err?.message || 'Failed to assign reviewer.');
    }
  };

  const handleSaveDraft = async () => {
    if (!selectedCandidateId) return;
    setSavingDraft(true);
    try {
      const d = await saveFinalReviewDraft(selectedCandidateId, evalForm);
      hydrateDetail(d);
      toast.success('Final review draft saved.');
      if (assistantDraft && onAssistantDraftSaved) onAssistantDraftSaved();
      await loadList();
      if (onActivityChanged) onActivityChanged();
    } catch (err) {
      toast.error(err?.message || 'Failed to save draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleModalConfirm = async (payload) => {
    if (!selectedCandidateId) return;
    const {
      mode,
      comment,
      reason,
      managementComments,
      additionalNotes,
      rejectionCategory,
      talentNotes,
      mgmtUserId,
      roundName,
      interviewType,
      durationMinutes,
      objective,
      approvalRequired
    } = payload;

    let updatedDetail = null;
    if (mode === 'Select / Hire' || mode === 'Reject' || mode === 'Keep in Talent Pool' || mode === 'On Hold') {
      updatedDetail = await recordFinalDecision(selectedCandidateId, {
        ...evalForm,
        decision_type: mode,
        comment: comment || evalForm.final_review_comments,
        reason,
        management_comments: managementComments || evalForm.management_comments,
        additional_notes: additionalNotes || evalForm.additional_notes,
        rejection_category: rejectionCategory,
        talent_pool_notes: talentNotes
      });
      toast.success(`Final decision recorded: ${mode}`);
    } else if (mode === 'Resume') {
      updatedDetail = await resumeFinalReview(selectedCandidateId, reason);
      toast.success('Final review resumed.');
    } else if (mode === 'Request Additional Interview') {
      updatedDetail = await requestAdditionalInterviewFromFinalReview(selectedCandidateId, {
        reason,
        objective,
        round_name: roundName,
        interview_type: interviewType,
        duration_minutes: durationMinutes,
        approval_required: approvalRequired
      });
      toast.success('Additional interview round added. Assign & schedule via Interview Assignments.');
    } else if (mode === 'Request Management Review') {
      updatedDetail = await submitFinalRecommendation(selectedCandidateId, {
        ...evalForm,
        recommendation: 'Request Management Review',
        reason,
        management_reviewer_id: mgmtUserId
      });
      toast.success('Management review requested.');
    } else if (mode === 'Approve') {
      updatedDetail = await approveFinalRecommendation(selectedCandidateId, comment);
      toast.success('Final hiring approval recorded.');
    } else if (mode === 'Reject Approval') {
      updatedDetail = await rejectFinalRecommendation(selectedCandidateId, comment);
      toast.success('Final recommendation rejected and returned to HR.');
    } else if (mode === 'Request Additional Review') {
      updatedDetail = await requestAdditionalFinalReview(selectedCandidateId, comment);
      toast.success('Additional review requested.');
    }

    if (updatedDetail) hydrateDetail(updatedDetail);
    await loadList();
    if (onActivityChanged) onActivityChanged();
  };

  const handleSubmitRecommendation = async (recType) => {
    if (!selectedCandidateId) return;
    try {
      const d = await submitFinalRecommendation(selectedCandidateId, {
        ...evalForm,
        recommendation: recType
      });
      hydrateDetail(d);
      toast.success(`Recommendation '${recType}' submitted.`);
      await loadList();
      if (onActivityChanged) onActivityChanged();
    } catch (err) {
      toast.error(err?.message || 'Failed to submit recommendation.');
    }
  };

  const summaryCards = [
    { key: 'Ready for Final Review', label: 'Ready for Final Review', value: summary.ready_for_final_review, tone: 'border-blue-200 bg-blue-50/70 text-blue-900' },
    { key: 'Under Final Review', label: 'Under Review', value: summary.under_review, tone: 'border-indigo-200 bg-indigo-50/70 text-indigo-900' },
    { key: 'pending_final_approval', label: 'Pending Final Approval', value: summary.pending_final_approval, tone: 'border-amber-200 bg-amber-50/70 text-amber-900' },
    { key: 'Selected', label: 'Selected', value: summary.selected, tone: 'border-emerald-200 bg-emerald-50/70 text-emerald-900' },
    { key: 'Rejected', label: 'Rejected', value: summary.rejected, tone: 'border-rose-200 bg-rose-50/70 text-rose-900' },
    { key: 'Talent Pool', label: 'Talent Pool', value: summary.talent_pool, tone: 'border-teal-200 bg-teal-50/70 text-teal-900' },
    { key: 'On Hold', label: 'On Hold', value: summary.on_hold, tone: 'border-slate-300 bg-slate-100 text-slate-900' }
  ];

  // ---------------------------------------------------------------------------
  // Comparison View (Section 6)
  // ---------------------------------------------------------------------------
  if (comparisonData) {
    const cands = comparisonData.candidates || [];
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setComparisonData(null)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Final Hiring Review
          </button>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200">
              <Briefcase className="w-3.5 h-3.5" />
              {comparisonData.job_title || 'Same-Job Comparison'}
              {comparisonData.department ? ` · ${comparisonData.department}` : ''}
            </span>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center gap-2">
          <Scale className="w-4 h-4 text-blue-600 flex-shrink-0" />
          <span>{comparisonData.advisory_note}</span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="p-4 font-bold text-slate-600 w-52">Evaluation Dimension</th>
                {cands.map((c) => (
                  <th key={c.candidate_id} className="p-4 font-bold text-slate-900 min-w-[240px]">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900">{c.candidate_name}</p>
                        <p className="text-[11px] font-normal text-slate-500">{c.email}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openCandidateDetail(c.candidate_id, 'final-review')}
                        className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100"
                      >
                        Open
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="p-4 font-semibold text-slate-600">Final Review Status</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4">
                    <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getFinalReviewStatusBadge(c.final_review_status)}`}>
                      {c.final_review_status}
                    </span>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Experience &amp; Education</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1 text-slate-700">
                    <p><span className="font-semibold">Exp:</span> {c.experience_years ?? 'Not specified'} yrs</p>
                    <p><span className="font-semibold">Edu:</span> {c.education?.degree || c.education?.institution || 'Not evaluated / Missing'}</p>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Resume Screening (Separate)</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1">
                    <p className="font-bold text-slate-900">Fit Score: {c.resume_screening?.fitScore ?? 'N/A'}%</p>
                    <p className="text-[11px] text-slate-600">{c.resume_screening?.fitBand || 'N/A'} · Confidence: {c.resume_screening?.matchConfidence || 'N/A'}</p>
                    <p className="text-[11px] text-emerald-700">+ {c.resume_screening?.topStrength}</p>
                    <p className="text-[11px] text-amber-700">Gap: {c.resume_screening?.mainGap}</p>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Average Interview Ratings</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1">
                    <p>Overall: <strong>{c.averages?.overall_rating ?? 'Missing'}</strong> / 5</p>
                    <p>Technical / Role: <strong>{c.averages?.technical_rating ?? 'Missing'}</strong> / 5</p>
                    <p>Communication: <strong>{c.averages?.communication_rating ?? 'Missing'}</strong> / 5</p>
                    <p>Problem-Solving: <strong>{c.averages?.problem_solving_rating ?? 'Missing'}</strong> / 5</p>
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Interview Rounds</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1.5">
                    {c.round_performance.map((rp) => (
                      <div key={rp.round_name} className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                        <p className="font-semibold text-slate-800">{rp.round_name}</p>
                        <p className="text-[11px] text-slate-600">
                          Rating: {rp.avg_rating ?? 'Missing'} · Decisions: {rp.decisions?.join(', ') || 'Missing'} · {rp.approval_status}
                        </p>
                      </div>
                    ))}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Skill Evaluation Breakdown</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1">
                    {comparisonData.skills_criteria?.length ? (
                      comparisonData.skills_criteria.map((sk) => (
                        <p key={sk} className="text-[11px]">
                          <span className="font-semibold">{sk}:</span>{' '}
                          {c.skill_breakdown?.[sk] != null ? `${c.skill_breakdown[sk]} / 5` : <span className="text-amber-600 italic">Missing</span>}
                        </p>
                      ))
                    ) : (
                      <span className="text-slate-400 italic">No job-specific skills rated yet.</span>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Strengths / Improvements / Concerns</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1.5 text-[11px]">
                    <p><strong className="text-emerald-700">Strengths:</strong> {c.strengths?.join('; ') || 'None recorded'}</p>
                    <p><strong className="text-amber-700">Improvements:</strong> {c.improvement_areas?.join('; ') || 'None recorded'}</p>
                    <p><strong className="text-rose-700">Concerns:</strong> {c.concerns?.join('; ') || 'None recorded'}</p>
                    {c.has_missing_feedback && (
                      <p className="text-amber-700 font-semibold">Missing Feedback: {c.missing_feedback_rounds.join(', ')}</p>
                    )}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="p-4 font-semibold text-slate-600">Approvals &amp; Reviewer Comments</td>
                {cands.map((c) => (
                  <td key={c.candidate_id} className="p-4 space-y-1 text-[11px]">
                    <p>Round Approvals: <strong>{c.round_approval_status}</strong></p>
                    <p>Final Approval: <strong>{c.final_approval_status}</strong></p>
                    <p>Suitability: <strong>{c.overall_suitability || 'Not assessed'}</strong></p>
                    <p className="text-slate-600 italic">{c.final_review_comments || 'No final comments yet.'}</p>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Consolidated Candidate Final Profile (Section 2, 3, 4, 5, 7)
  // ---------------------------------------------------------------------------
  if (selectedCandidateId) {
    const cand = detail?.candidate || {};
    const rs = detail?.resume_screening || {};
    const ivs = detail?.interview_summary || {};
    const fr = detail?.final_review || {};
    const elig = detail?.eligibility || {};
    const finalApprovals = detail?.final_approvals || [];
    const cfg = detail?.approval_config || approvalConfig || {};
    const myPendingApproval = finalApprovals.find(
      (a) => a.approver_user_id === currentUser?.id && a.status === 'Pending'
    );
    const requiresFinalApprovalGate = Boolean(cfg.approval_required || fr.management_review_required);
    const finalGateSatisfied = !requiresFinalApprovalGate || fr.approval_status === 'Approved';
    const isTerminal = fr.status === 'Selected' || fr.status === 'Rejected';

    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              setSelectedCandidateId(null);
              setDetail(null);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Final Hiring Review
          </button>

          {cand.filename && (
            <button
              type="button"
              onClick={() =>
                setResumePreviewCandidate({
                  candidate_id: cand.id,
                  candidate_name: cand.name,
                  candidate_filename: cand.filename
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <FileText className="w-4 h-4 text-blue-600" />
              View Resume ({cand.filename})
            </button>
          )}
        </div>

        {loadingDetail || !detail ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
            <p className="text-xs text-slate-500 mt-2">Loading consolidated Final Candidate Profile...</p>
          </div>
        ) : (
          <>
            {assistantDraft && assistantDraft.appliedToForm && (
              <DraftStatusBanner
                draft={assistantDraft}
                actionHint="Final Hiring Report draft populated in Final Review & Decision tab. Edit fields and click Save Review Draft or record your manual decision."
                onDiscard={() => {
                  lastFinalDraftRevRef.current = '';
                  if (onDiscardAssistantDraft) onDiscardAssistantDraft();
                }}
              />
            )}

            {/* Profile Header */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-lg font-bold text-slate-900">{cand.name}</h2>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${getFinalReviewStatusBadge(fr.status)}`}>
                    {fr.status}
                  </span>
                  {fr.approval_status && fr.approval_status !== 'Not Required' && (
                    <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${getApprovalStatusBadge(fr.approval_status).className}`}>
                      Final Approval: {fr.approval_status}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  {cand.job_title} {cand.department ? `· ${cand.department}` : ''} · {cand.email} {cand.phone ? `· ${cand.phone}` : ''}
                </p>
              </div>

              <div className="text-xs text-right space-y-0.5 text-slate-500">
                <p>Eligibility: <strong className={elig.eligible ? 'text-emerald-700' : 'text-amber-700'}>{elig.overall_round_approval_status}</strong></p>
                <p>Rounds Completed: <strong>{elig.completed_rounds}/{elig.total_rounds}</strong></p>
              </div>
            </div>

            {!elig.eligible && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Interview / Approval Prerequisite Pending</p>
                  <p className="mt-0.5">{(elig.reasons || []).join(' ')}</p>
                </div>
              </div>
            )}

            {/* Tabs (Section 12) */}
            <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
              {[
                { id: 'overview', label: 'Candidate Overview & Summary' },
                { id: 'screening', label: 'Resume Screening' },
                { id: 'interview-history', label: `Interview History (${(detail.interview_history || []).length})` },
                { id: 'final-review', label: 'Final Review & Decision' },
                { id: 'decision-history', label: `Decision History (${(detail.final_history || []).length})` },
                { id: 'candidate-timeline', label: 'Candidate Timeline' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${activeTab === tab.id
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
                    }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Tab 1: Overview & Consolidated Summary */}
            {activeTab === 'overview' && (
              <div className="space-y-5">
                <ConsolidatedCandidateFeedbackPanel
                  candidateId={cand.id}
                  consolidatedFeedback={detail.consolidated_feedback}
                  currentUser={currentUser}
                  surface="final-review"
                />

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
                    <h3 className="text-sm font-bold text-slate-900">Candidate Information</h3>
                    <div className="space-y-1.5 text-slate-700">
                      <p><span className="font-semibold">Applied Job:</span> {cand.job_title}</p>
                      <p><span className="font-semibold">Department:</span> {cand.department || 'Not specified'}</p>
                      <p><span className="font-semibold">Application Date:</span> {formatTs(cand.application_date)}</p>
                      <p><span className="font-semibold">Experience:</span> {cand.experience_years ?? 'Not specified'} years</p>
                      <p><span className="font-semibold">Education:</span> {cand.education?.degree || cand.education?.institution || 'Not specified'}</p>
                      <p><span className="font-semibold">Shortlist Status:</span> {cand.shortlist_status}</p>
                    </div>
                    <div>
                      <p className="font-semibold text-slate-700 mb-1.5">Extracted Skills</p>
                      <div className="flex flex-wrap gap-1.5">
                        {(cand.skills || []).length ? (
                          cand.skills.map((s) => (
                            <span key={s} className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px]">{s}</span>
                          ))
                        ) : (
                          <span className="text-slate-400 italic">No skills listed</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900">Overall Interview Summary</h3>
                      <span className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 font-medium">
                        Analytical summary only — human decision required
                      </span>
                    </div>

                    {ivs.has_missing_feedback && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                        <strong>Missing Feedback:</strong> {(ivs.missing_feedback_rounds || []).join(', ')}
                      </div>
                    )}
                    {ivs.has_conflicting_assessments && (
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 space-y-1">
                        <strong>Conflicting Interviewer Assessments Detected:</strong>
                        {(ivs.conflicting_assessments || []).map((ca, i) => (
                          <p key={i}>{ca.round_name}: {ca.details}</p>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {[
                        ['Overall Rating', ivs.averages?.overall_rating],
                        ['Technical / Role', ivs.averages?.technical_rating],
                        ['Communication', ivs.averages?.communication_rating],
                        ['Problem-Solving', ivs.averages?.problem_solving_rating],
                        ['Experience', ivs.averages?.experience_rating],
                        ['Professionalism', ivs.averages?.professionalism_rating]
                      ].map(([lbl, val]) => (
                        <div key={lbl} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                          <p className="text-[11px] text-slate-500">{lbl}</p>
                          <p className="text-base font-bold text-slate-900 mt-0.5">{val != null ? `${val} / 5` : '—'}</p>
                        </div>
                      ))}
                    </div>

                    {ivs.skill_performance?.length > 0 && (
                      <div>
                        <p className="font-bold text-slate-800 mb-1.5">Skill-wise Interview Performance</p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {ivs.skill_performance.map((sp) => (
                            <div key={sp.skill} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                              <span className="font-semibold text-slate-700">{sp.skill}</span>
                              <span className="font-bold text-slate-900">{sp.avg_rating != null ? `${sp.avg_rating}/5` : 'Rated'}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1">
                        <p className="font-bold text-emerald-900">Strengths Across Rounds</p>
                        {(ivs.strengths_across_rounds || []).length ? (
                          ivs.strengths_across_rounds.map((s, idx) => (
                            <p key={idx} className="text-emerald-900">• <strong>{s.round_name}:</strong> {s.text}</p>
                          ))
                        ) : <p className="text-slate-500 italic">No strengths noted.</p>}
                      </div>
                      <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 space-y-1">
                        <p className="font-bold text-amber-900">Repeated Improvement Areas &amp; Concerns</p>
                        {(ivs.repeated_improvement_areas || []).map((ia, idx) => (
                          <p key={idx} className="text-amber-900">• {ia.text} ({ia.count}x)</p>
                        ))}
                        {(ivs.concerns || []).map((cn, idx) => (
                          <p key={`cn-${idx}`} className="text-rose-800">! {cn.round_name}: {cn.text}</p>
                        ))}
                        {!ivs.repeated_improvement_areas?.length && !ivs.concerns?.length && (
                          <p className="text-slate-500 italic">No major concerns recorded.</p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 2: Resume Screening Summary (Strictly separate) */}
            {activeTab === 'screening' && (
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Original Resume Screening Summary</h3>
                    <p className="text-[11px] text-slate-500">{rs.note}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="px-3 py-1 rounded-full bg-blue-50 text-blue-700 font-bold border border-blue-200">
                      Job Fit Score: {rs.fitScore ?? 'N/A'}%
                    </span>
                    <span className="px-3 py-1 rounded-full bg-slate-100 text-slate-700 font-semibold border border-slate-200">
                      {rs.fitBand || 'N/A'} · Confidence: {rs.matchConfidence || 'N/A'}
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                    <p className="font-bold text-slate-800">Screening Strengths</p>
                    <p className="text-slate-700">{rs.topStrength || 'Not specified'}</p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                    <p className="font-bold text-slate-800">Screening Gaps</p>
                    <p className="text-slate-700">{rs.mainGap || 'Not specified'}</p>
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="font-bold text-slate-800 mb-1">Screening Notes &amp; Summary</p>
                  <p className="text-slate-700">{rs.summary || 'No screening summary recorded.'}</p>
                </div>
                {rs.requirementMatches?.length > 0 && (
                  <div>
                    <p className="font-bold text-slate-800 mb-2">Requirement Match Breakdown</p>
                    <div className="space-y-2">
                      {rs.requirementMatches.map((rm, idx) => (
                        <div key={idx} className="p-3 rounded-xl border border-slate-200 flex items-start justify-between gap-3">
                          <div>
                            <p className="font-semibold text-slate-800">{rm.requirement}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">{rm.evidence || 'No direct evidence quoted'}</p>
                          </div>
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-semibold uppercase text-[10px]">
                            {rm.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Tab 6: Complete Candidate Timeline */}
            {activeTab === 'candidate-timeline' && (
              <CandidateTimelinePanel candidateId={cand.id} />
            )}
            )}

            {/* Tab 3: Complete Interview History */}
            {activeTab === 'interview-history' && (
              <div className="space-y-4">
                {(detail.interview_history || []).map((rd) => (
                  <div key={rd.id} className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">
                          Round {rd.sequence_order}: {rd.round_name} ({rd.interview_type})
                        </h4>
                        <p className="text-[11px] text-slate-500">
                          Date: {rd.interview_date || 'Unscheduled'} {rd.start_time ? `· ${rd.start_time}-${rd.end_time}` : ''} · Interviewers: {(rd.interviewers || []).map((i) => i.interviewer_name).join(', ') || 'Unassigned'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-semibold">{rd.status}</span>
                        <span className={`px-2.5 py-1 rounded-full font-semibold border ${getApprovalStatusBadge(rd.approval_status).className}`}>
                          Approval: {rd.approval_status}
                        </span>
                      </div>
                    </div>

                    {(rd.feedbacks || []).length === 0 ? (
                      <p className="text-slate-400 italic">No feedback submitted for this round.</p>
                    ) : (
                      <div className="space-y-3">
                        {rd.feedbacks.map((fb) => (
                          <div key={fb.id} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-slate-800">{fb.interviewer_name}</span>
                              <div className="flex items-center gap-2">
                                <span className={`px-2 py-0.5 rounded-full font-semibold border ${getDecisionBadge(fb.decision).className}`}>
                                  {fb.decision || 'Pending'}
                                </span>
                                <span className="font-semibold text-slate-700">
                                  Overall: {fb.overall_rating || '—'}/5 ({RATING_LABEL_MAP[fb.overall_rating] || 'N/A'})
                                </span>
                              </div>
                            </div>
                            <p className="text-slate-700"><strong>Strengths:</strong> {fb.key_strengths || '—'}</p>
                            <p className="text-slate-700"><strong>Improvements:</strong> {fb.areas_of_improvement || '—'}</p>
                            {fb.additional_comments && <p className="text-slate-700"><strong>Comments:</strong> {fb.additional_comments}</p>}
                          </div>
                        ))}
                      </div>
                    )}

                    {(rd.approval_history || []).length > 0 && (
                      <div className="pt-2 border-t border-slate-100">
                        <p className="font-bold text-slate-700 mb-1">Round Approval Audit History</p>
                        <div className="space-y-1">
                          {rd.approval_history.map((ah) => (
                            <p key={ah.id} className="text-[11px] text-slate-600">
                              • {formatTs(ah.created_at)} — <strong>{ah.approver_name}</strong>: {ah.action} ({ah.previous_status} → {ah.new_status}) {ah.comment || ah.reason ? `— "${ah.comment || ah.reason}"` : ''}
                            </p>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Tab 4: Final Review Evaluation & Decision (Sections 3, 4, 5) */}
            {activeTab === 'final-review' && (
              <div className="space-y-5">
                {/* Consolidated Short / Long Feedback Reference directly prior to decision */}
                <ConsolidatedCandidateFeedbackPanel
                  candidateId={cand.id}
                  consolidatedFeedback={detail.consolidated_feedback}
                  currentUser={currentUser}
                  surface="final-review"
                  compactHeader
                />
                {/* Reviewer Assignment & Final Approval Status */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs">
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <UserCheck className="w-4 h-4 text-blue-600" />
                      Assigned Final Reviewer
                    </h4>
                    <div className="flex gap-2">
                      <select
                        value={assigneeId}
                        onChange={(e) => setAssigneeId(e.target.value)}
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white"
                      >
                        <option value="">Select reviewer...</option>
                        {reviewers.map((r) => (
                          <option key={r.user_id} value={r.user_id}>{r.full_name} ({r.role})</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleAssignReviewer}
                        disabled={!assigneeId || !elig.eligible}
                        className="px-4 py-2 rounded-xl bg-slate-800 text-white font-semibold hover:bg-slate-900 disabled:opacity-50"
                      >
                        Assign
                      </button>
                    </div>
                  </div>

                  <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2.5 text-xs">
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-indigo-600" />
                      Final Hiring Approval Gate
                    </h4>
                    <p className="text-slate-600">
                      Policy: <strong>{requiresFinalApprovalGate ? `Mandatory (${cfg.approval_mode}, ${cfg.approval_requirement})` : 'Optional / Direct Finalization Allowed'}</strong>
                    </p>
                    {finalApprovals.length > 0 && (
                      <div className="space-y-1">
                        {finalApprovals.map((fa) => (
                          <div key={fa.id} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200">
                            <span className="font-medium text-slate-800">#{fa.sequence_order} {fa.approver_name}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${getApprovalStatusBadge(fa.status === 'Pending' ? 'Pending Approval' : fa.status).className}`}>
                              {fa.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {myPendingApproval && canApprove && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setModalMode('Approve')}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700"
                        >
                          Approve Final Recommendation
                        </button>
                        <button
                          type="button"
                          onClick={() => setModalMode('Reject Approval')}
                          className="px-3 py-1.5 rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700"
                        >
                          Reject Recommendation
                        </button>
                        <button
                          type="button"
                          onClick={() => setModalMode('Request Additional Review')}
                          className="px-3 py-1.5 rounded-xl bg-amber-600 text-white font-semibold hover:bg-amber-700"
                        >
                          Request Additional Review
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Professional Evaluation Form */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Final Review Evaluation</h3>
                      <p className="text-[11px] text-slate-500">Use professional, job-related criteria only. Save a draft before recording final decisions.</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleSaveDraft}
                      disabled={savingDraft || !elig.eligible || isTerminal}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingDraft ? 'Saving...' : 'Save Draft'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {[
                      ['overall_suitability', 'Overall Candidate Suitability'],
                      ['role_specific_suitability', 'Role-Specific Suitability'],
                      ['experience_suitability', 'Experience Suitability'],
                      ['skill_suitability', 'Skill Suitability'],
                      ['communication_suitability', 'Communication Suitability']
                    ].map(([key, label]) => (
                      <div key={key}>
                        <label className="block font-semibold text-slate-700 mb-1">{label}</label>
                        <select
                          value={evalForm[key]}
                          disabled={isTerminal}
                          onChange={(e) => setEvalForm((p) => ({ ...p, [key]: e.target.value }))}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white disabled:bg-slate-50"
                        >
                          <option value="">Select assessment...</option>
                          {SUITABILITY_LEVELS.map((lvl) => (
                            <option key={lvl} value={lvl}>{lvl}</option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Compensation Expectations (if collected)</label>
                      <input
                        type="text"
                        value={evalForm.compensation_expectations}
                        disabled={isTerminal}
                        onChange={(e) => setEvalForm((p) => ({ ...p, compensation_expectations: e.target.value }))}
                        placeholder="e.g., Aligned with band"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Availability / Notice Period (if collected)</label>
                      <input
                        type="text"
                        value={evalForm.availability_notice_period}
                        disabled={isTerminal}
                        onChange={(e) => setEvalForm((p) => ({ ...p, availability_notice_period: e.target.value }))}
                        placeholder="e.g., 30 days notice"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Team Collaboration Observations (job-related)</label>
                    <textarea
                      rows={2}
                      value={evalForm.collaboration_observations}
                      disabled={isTerminal}
                      onChange={(e) => setEvalForm((p) => ({ ...p, collaboration_observations: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Final Review Comments</label>
                      <textarea
                        rows={3}
                        value={evalForm.final_review_comments}
                        disabled={isTerminal}
                        onChange={(e) => setEvalForm((p) => ({ ...p, final_review_comments: e.target.value }))}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Management Comments</label>
                      <textarea
                        rows={3}
                        value={evalForm.management_comments}
                        disabled={isTerminal}
                        onChange={(e) => setEvalForm((p) => ({ ...p, management_comments: e.target.value }))}
                        placeholder="Management summary or leadership comments..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Additional Notes &amp; Considerations</label>
                      <textarea
                        rows={3}
                        value={evalForm.additional_considerations}
                        disabled={isTerminal}
                        onChange={(e) => setEvalForm((p) => ({ ...p, additional_considerations: e.target.value, additional_notes: e.target.value }))}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200"
                      />
                    </div>
                  </div>

                  {/* Recommendations & Final Decision Actions (Section 4 & 5) */}
                  <div className="pt-3 border-t border-slate-200 space-y-3">
                    {requiresFinalApprovalGate && !finalGateSatisfied && (
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                        Final approval is required before marking this candidate <strong>Selected</strong> or <strong>Rejected</strong>. Submit a recommendation below so authorized management can approve it.
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {!isTerminal && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSubmitRecommendation('Select / Hire')}
                            disabled={!elig.eligible}
                            className="px-3.5 py-2 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 font-semibold hover:bg-blue-100 disabled:opacity-50"
                          >
                            Submit Select Recommendation
                          </button>
                          <button
                            type="button"
                            onClick={() => setModalMode('Request Management Review')}
                            disabled={!elig.eligible}
                            className="px-3.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold hover:bg-indigo-100 disabled:opacity-50"
                          >
                            Request Management Review
                          </button>
                          <button
                            type="button"
                            onClick={() => setModalMode('Request Additional Interview')}
                            disabled={!elig.eligible}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white text-slate-700 border border-slate-300 font-semibold hover:bg-slate-50 disabled:opacity-50"
                          >
                            <CalendarPlus className="w-3.5 h-3.5" />
                            Request Additional Interview
                          </button>
                          {onOpenAssignments && fr.recommendation === 'Request Additional Interview' && (
                            <button
                              type="button"
                              onClick={onOpenAssignments}
                              className="px-3.5 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"
                            >
                              Schedule in Interview Assignments
                            </button>
                          )}
                        </>
                      )}

                      {canFinalize && !isTerminal && (
                        <>
                          <button
                            type="button"
                            onClick={() => setModalMode('Select / Hire')}
                            disabled={!elig.eligible || !finalGateSatisfied}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Select / Hire
                          </button>
                          <button
                            type="button"
                            onClick={() => setModalMode('Reject')}
                            disabled={!elig.eligible || !finalGateSatisfied}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white font-semibold hover:bg-rose-700 disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                          <button
                            type="button"
                            onClick={() => setModalMode('Keep in Talent Pool')}
                            disabled={!elig.eligible}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-teal-600 text-white font-semibold hover:bg-teal-700 disabled:opacity-50"
                          >
                            <Bookmark className="w-3.5 h-3.5" />
                            Keep in Talent Pool
                          </button>
                          <button
                            type="button"
                            onClick={() => setModalMode('On Hold')}
                            disabled={!elig.eligible}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-700 text-white font-semibold hover:bg-slate-800 disabled:opacity-50"
                          >
                            <PauseCircle className="w-3.5 h-3.5" />
                            On Hold
                          </button>
                        </>
                      )}

                      {(fr.status === 'On Hold' || fr.status === 'Talent Pool' || (fr.status === 'Rejected' && canFinalize)) && (
                        <button
                          type="button"
                          onClick={() => setModalMode('Resume')}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"
                        >
                          <PlayCircle className="w-3.5 h-3.5" />
                          Resume Review
                        </button>
                      )}
                      {hasPermission(currentUser, 'manage_email_templates') && (
                        <button
                          type="button"
                          onClick={() => setEmailModalOpen(true)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-slate-700 border border-slate-300 font-semibold hover:bg-slate-50"
                        >
                          <Mail className="w-3.5 h-3.5 text-blue-600" />
                          Prepare Email
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 5: Immutable Decision History (Section 7) */}
            {activeTab === 'decision-history' && (
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <History className="w-4 h-4 text-blue-600" />
                    Final Hiring Decision Audit Timeline (Immutable)
                  </h3>
                  <span className="text-[11px] text-slate-500">Version {fr.version_number || 1}</span>
                </div>

                {(detail.final_history || []).length === 0 ? (
                  <p className="text-slate-400 italic py-4">No final review events recorded yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {detail.final_history.map((h) => (
                      <div key={h.id} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <p className="font-bold text-slate-900">
                            {formatFinalHistoryAction(h.action)}
                            {h.previous_status ? ` (${h.previous_status} → ${h.new_status})` : ` (${h.new_status})`}
                          </p>
                          <p className="text-slate-600">{h.details}</p>
                          {h.comments && <p className="text-slate-700 italic">&quot;{h.comments}&quot;</p>}
                        </div>
                        <div className="text-[11px] text-slate-500 sm:text-right flex-shrink-0">
                          <p className="font-semibold text-slate-700">{h.actor_name}</p>
                          <p>{formatTs(h.created_at)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Tab 6: Complete Candidate Timeline */}
            {activeTab === 'candidate-timeline' && (
              <CandidateTimelinePanel candidateId={cand.id} />
            )}
            )}
          </>
        )}

        <FinalDecisionModal
          open={Boolean(modalMode)}
          mode={modalMode}
          candidateName={cand.name || ''}
          approvers={approvers}
          initialComment={evalForm.final_review_comments}
          initialManagementComments={evalForm.management_comments}
          initialAdditionalNotes={evalForm.additional_considerations || evalForm.additional_notes}
          onConfirm={handleModalConfirm}
          onClose={() => setModalMode(null)}
        />
        <ResumePreviewModal
          isOpen={Boolean(resumePreviewCandidate)}
          candidate={resumePreviewCandidate}
          onClose={() => setResumePreviewCandidate(null)}
        />
        <PrepareEmailModal
          open={emailModalOpen}
          candidate={cand}
          defaultTemplateKey={
            fr.status === 'Selected'
              ? 'candidate_selected'
              : fr.status === 'Rejected'
                ? 'candidate_rejected'
                : fr.status === 'Talent Pool'
                  ? 'talent_pool'
                  : 'internal_hr_notification'
          }
          onClose={() => setEmailModalOpen(false)}
        />
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Main Final Hiring Review Dashboard & Table (Sections 1 & 8)
  // ---------------------------------------------------------------------------
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
            <Award className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Final Hiring Review &amp; Selection</h2>
            <p className="text-xs text-slate-500">
              Review candidates who completed all required rounds and approvals, compare same-job performance, and record final decisions.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedCompareIds.length > 0 && (
            <button
              type="button"
              onClick={() => handleRunComparison(selectedCompareIds)}
              disabled={comparing || selectedCompareIds.length < 2}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              <Scale className="w-3.5 h-3.5" />
              Compare Selected ({selectedCompareIds.length})
            </button>
          )}
          {canConfigure && (
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <Settings className="w-3.5 h-3.5" />
              Approval Config
            </button>
          )}
          <button
            type="button"
            onClick={loadList}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Dashboard Summary Cards (Section 8) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {summaryCards.map((card) => {
          const active = quickFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setQuickFilter((prev) => (prev === card.key ? 'all' : card.key))}
              className={`p-3.5 rounded-2xl border text-left transition-all ${card.tone} ${active ? 'ring-2 ring-blue-600 shadow-sm' : 'hover:shadow-xs'
                }`}
            >
              <p className="text-[11px] font-semibold opacity-80">{card.label}</p>
              <p className="text-xl font-bold mt-1">{card.value}</p>
            </button>
          );
        })}
      </div>

      {/* Filters & Search (Section 1) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search candidate, email, job title..."
              className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200"
            />
          </div>
          <select
            value={jobTitleFilter}
            onChange={(e) => setJobTitleFilter(e.target.value)}
            aria-label="Filter by Job Title"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
          >
            <option value="all">All Job Titles</option>
            {filterMeta.job_titles.map((jt) => (
              <option key={jt} value={jt}>{jt}</option>
            ))}
          </select>
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            aria-label="Filter by Department"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
          >
            <option value="all">All Departments</option>
            {filterMeta.departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by Final Review Status"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
          >
            <option value="all">All Final Review Statuses</option>
            {FINAL_REVIEW_STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs items-center">
          <select
            value={candidateFilter}
            onChange={(e) => setCandidateFilter(e.target.value)}
            aria-label="Filter by Candidate"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
          >
            <option value="all">All Candidates</option>
            {filterMeta.candidates.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <select
            value={completionFilter}
            onChange={(e) => setCompletionFilter(e.target.value)}
            aria-label="Filter by Interview Completion Status"
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
          >
            <option value="all">All Interview Completion</option>
            <option value="All Rounds Completed">All Rounds Completed</option>
            <option value="Awaiting Additional Round">Awaiting Additional Round</option>
          </select>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            aria-label="Start Date"
            className="px-3 py-2 rounded-xl border border-slate-200"
          />
          <div className="flex gap-2">
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              aria-label="End Date"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200"
            />
            {(q || jobTitleFilter !== 'all' || departmentFilter !== 'all' || candidateFilter !== 'all' || statusFilter !== 'all' || completionFilter !== 'all' || startDate || endDate || quickFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setQ('');
                  setJobTitleFilter('all');
                  setDepartmentFilter('all');
                  setCandidateFilter('all');
                  setStatusFilter('all');
                  setCompletionFilter('all');
                  setStartDate('');
                  setEndDate('');
                  setQuickFilter('all');
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 font-semibold hover:bg-slate-50"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
        {loading ? (
          <div className="p-12 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
            <p className="text-xs text-slate-500 mt-2">Loading eligible candidates...</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 space-y-6">
            <div className="text-center space-y-2">
              <Users className="w-8 h-8 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">No candidates ready for Final Hiring Review</p>
              <p className="text-xs text-slate-500">
                Candidates appear in the decision table once all configured interview rounds are completed and required approvals are Approved.
              </p>
            </div>

            {awaitingApprovalCandidates.length > 0 && (
              <div className="p-4 rounded-2xl border border-indigo-200 bg-indigo-50/40 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs sm:text-sm font-bold text-slate-900">
                      Preview Consolidated Feedback (Awaiting Round Approval)
                    </h3>
                    <p className="text-[11px] text-slate-600">
                      Read-only preview of candidates with submitted interview feedback. Final hiring decision controls unlock once round approvals finish in Approval Center.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Preview candidate consolidated feedback"
                      value={previewCandId}
                      onChange={(e) => setPreviewCandId(e.target.value)}
                      className="px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-semibold text-slate-800"
                    >
                      {awaitingApprovalCandidates.map((c) => (
                        <option key={c.candidateId} value={c.candidateId}>
                          {c.candidateName} ({c.jobTitle} · {c.submittedCount} feedback)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewMode('short');
                        setPreviewOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                    >
                      Short View
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewMode('long');
                        setPreviewOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
                    >
                      Long View
                    </button>
                    {previewOpen && (
                      <button
                        type="button"
                        onClick={() => setPreviewOpen(false)}
                        className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-100"
                      >
                        Hide
                      </button>
                    )}
                  </div>
                </div>

                {previewOpen && previewCandId && (
                  <ConsolidatedCandidateFeedbackPanel
                    candidateId={Number(previewCandId)}
                    currentUser={currentUser}
                    surface="final-review"
                    defaultViewMode={previewMode}
                  />
                )}
              </div>
            )}
          </div>
        ) : (
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="p-3.5 w-10">Cmp</th>
                <th className="p-3.5 font-bold">Candidate Name</th>
                <th className="p-3.5 font-bold">Job Title</th>
                <th className="p-3.5 font-bold">Total Rounds</th>
                <th className="p-3.5 font-bold">Completed</th>
                <th className="p-3.5 font-bold">Interview Performance</th>
                <th className="p-3.5 font-bold">Approval Status</th>
                <th className="p-3.5 font-bold">Last Interview Date</th>
                <th className="p-3.5 font-bold">Final Review Status</th>
                <th className="p-3.5 font-bold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => (
                <tr key={`${r.candidate_id}-${r.job_id}`} className="hover:bg-slate-50/70">
                  <td className="p-3.5">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.candidate_name} for comparison`}
                      checked={selectedCompareIds.includes(r.candidate_id)}
                      onChange={() => toggleCompareCandidate(r.candidate_id)}
                    />
                  </td>
                  <td className="p-3.5">
                    <p className="font-bold text-slate-900">{r.candidate_name}</p>
                    <p className="text-[11px] text-slate-500">{r.candidate_email}</p>
                  </td>
                  <td className="p-3.5">
                    <p className="font-semibold text-slate-800">{r.job_title}</p>
                    {r.department && <p className="text-[11px] text-slate-500">{r.department}</p>}
                  </td>
                  <td className="p-3.5 font-semibold text-slate-700">{r.total_interview_rounds}</td>
                  <td className="p-3.5 font-semibold text-slate-700">{r.completed_rounds}</td>
                  <td className="p-3.5">
                    <p className="font-semibold text-slate-800">
                      {r.overall_interview_rating != null ? `${r.overall_interview_rating} / 5` : '—'}
                      {r.overall_interview_score != null ? ` (${r.overall_interview_score}%)` : ''}
                    </p>
                    {r.interview_decisions?.length > 0 && (
                      <p className="text-[11px] text-slate-500">{r.interview_decisions.join(', ')}</p>
                    )}
                  </td>
                  <td className="p-3.5 space-y-1">
                    <p className="font-semibold text-slate-700">{r.round_approval_status}</p>
                    {r.final_approval_status !== 'Not Required' && (
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getApprovalStatusBadge(r.final_approval_status).className}`}>
                        Final: {r.final_approval_status}
                      </span>
                    )}
                  </td>
                  <td className="p-3.5 text-slate-600">{r.last_interview_date || '—'}</td>
                  <td className="p-3.5">
                    <span className={`inline-flex px-2.5 py-1 rounded-full text-[11px] font-semibold border ${getFinalReviewStatusBadge(r.final_review_status)}`}>
                      {r.final_review_status}
                    </span>
                  </td>
                  <td className="p-3.5 text-right">
                    <button
                      type="button"
                      onClick={() => openCandidateDetail(r.candidate_id, 'overview')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Open Review
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <FinalConfigModal
        open={configOpen}
        config={approvalConfig}
        approvers={approvers}
        onSave={handleSaveConfig}
        onClose={() => setConfigOpen(false)}
      />
    </div>
  );
}
