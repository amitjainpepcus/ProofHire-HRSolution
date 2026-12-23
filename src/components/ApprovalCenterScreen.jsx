import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  ShieldCheck,
  Search,
  RefreshCw,
  Loader2,
  Eye,
  FileText,
  CheckCircle2,
  XCircle,
  RotateCcw,
  PauseCircle,
  PlayCircle,
  ArrowRightCircle,
  History,
  Users,
  X,
  AlertTriangle,
  Award,
  UserCheck,
  Layers,
  Sparkles
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getApprovalCenterList,
  getApprovalDetail,
  getAssignableApprovers,
  assignFeedbackApprovers,
  approveFeedbackEvaluation,
  rejectFeedbackApproval,
  requestFeedbackApprovalChanges,
  holdFeedbackApproval,
  resumeHeldFeedbackApproval,
  progressCandidateRound
} from '../services/api';
import {
  RATING_LABEL_MAP,
  getFeedbackStatusBadge,
  getDecisionBadge
} from '../utils/feedback';
import {
  getApprovalStatusBadge,
  getProgressionStatusBadge,
  formatApprovalHistoryAction
} from '../utils/approvals';
import { hasAnyPermission } from '../utils/permissions';
import { ResumePreviewModal } from './ShortlistModals';
import DraftStatusBanner from './DraftStatusBanner';
import ConsolidatedCandidateFeedbackPanel from './ConsolidatedCandidateFeedbackPanel';

function formatTs(ts) {
  if (!ts) return '—';
  const norm = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

function ApprovalActionModal({
  open,
  actionType, // 'approve' | 'reject' | 'request_changes' | 'hold' | 'resume'
  detail,
  requireCommentOnApprove = false,
  onConfirm,
  onClose
}) {
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (open) {
      setComment('');
      setReason('');
      setErr('');
    }
  }, [open, actionType, detail?.feedback_id]);

  if (!open || !detail) return null;

  const metaMap = {
    approve: {
      title: 'Confirm Evaluation Approval',
      subtitle: 'Approve this interviewer evaluation and update workflow approval progress.',
      confirmLabel: 'Confirm Approve',
      btnClass: 'bg-emerald-600 hover:bg-emerald-700',
      needsReason: false
    },
    reject: {
      title: 'Reject Evaluation Approval',
      subtitle: 'Reject this evaluation approval and route the case to HR for review (does not auto-reject candidate).',
      confirmLabel: 'Confirm Reject',
      btnClass: 'bg-rose-600 hover:bg-rose-700',
      needsReason: true
    },
    request_changes: {
      title: 'Request Feedback Changes',
      subtitle: 'Return feedback to the interviewer for revision while keeping the original submission preserved.',
      confirmLabel: 'Send Change Request',
      btnClass: 'bg-amber-600 hover:bg-amber-700',
      needsReason: true
    },
    hold: {
      title: 'Put Approval On Hold',
      subtitle: 'Pause approval progression until an authorized HR user resumes the process.',
      confirmLabel: 'Confirm Hold',
      btnClass: 'bg-slate-800 hover:bg-slate-900',
      needsReason: true
    },
    resume: {
      title: 'Resume Held / Rejected Approval',
      subtitle: 'Re-open approval review and notify assigned approvers.',
      confirmLabel: 'Resume Approval',
      btnClass: 'bg-blue-600 hover:bg-blue-700',
      needsReason: true
    }
  };
  const cfg = metaMap[actionType] || metaMap.approve;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (cfg.needsReason && !reason.trim()) {
      setErr('A mandatory reason/note is required for this action.');
      return;
    }
    if (actionType === 'approve' && requireCommentOnApprove && !comment.trim()) {
      setErr('An approval comment is required by this round rule.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await onConfirm({ actionType, comment: comment.trim(), reason: reason.trim() });
    } catch (error) {
      setErr(error?.message || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-action-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 id="approval-action-title" className="text-sm font-bold text-slate-900">
              {cfg.title}
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">{cfg.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close action dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-0.5">
            <div className="font-semibold text-slate-900">
              {detail.candidate_name} · {detail.round_name}
            </div>
            <div className="text-slate-600">
              Interviewer: <strong>{detail.interviewer_name}</strong> · Decision:{' '}
              <strong>{detail.decision || '—'}</strong>
            </div>
          </div>

          {err && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">
              {err}
            </div>
          )}

          {cfg.needsReason ? (
            <div className="space-y-1.5">
              <label htmlFor="approval-reason-input" className="block font-semibold text-slate-800">
                Mandatory Reason *
              </label>
              <textarea
                id="approval-reason-input"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Enter a clear reason for audit history..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="approval-comment-input" className="block font-semibold text-slate-800">
                Approval Comment {requireCommentOnApprove ? '*' : '(Optional)'}
              </label>
              <textarea
                id="approval-comment-input"
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Add approval notes or next-round guidance..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white font-semibold disabled:opacity-50 ${cfg.btnClass}`}
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {cfg.confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ApprovalCenterScreen({
  currentUser = null,
  onViewCandidate = null,
  onOpenAssignments = null,
  onActivityChanged = null,
  onSelectedCandidateChange = null,
  assistantDraft = null,
  onDiscardAssistantDraft = null
}) {
  const [approvals, setApprovals] = useState([]);
  const [summary, setSummary] = useState({
    total_awaiting: 0,
    my_pending: 0,
    approved: 0,
    rejected: 0,
    changes_requested: 0,
    on_hold: 0
  });
  const [meta, setMeta] = useState({
    job_titles: [],
    round_names: [],
    interviewers: [],
    candidates: []
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [quickFilter, setQuickFilter] = useState('all');
  const [q, setQ] = useState('');
  const [jobTitle, setJobTitle] = useState('all');
  const [candidateFilter, setCandidateFilter] = useState('all');
  const [roundName, setRoundName] = useState('all');
  const [interviewerId, setInterviewerId] = useState('all');
  const [approvalStatusFilter, setApprovalStatusFilter] = useState('all');
  const [decisionFilter, setDecisionFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [detailState, setDetailState] = useState({ open: false, loading: false, data: null });
  const [assignableApprovers, setAssignableApprovers] = useState([]);
  const [assignForm, setAssignForm] = useState({
    open: false,
    approver_user_ids: [],
    approval_mode: 'parallel',
    approval_requirement: 'all',
    quorum_count: 1,
    saving: false
  });
  const [actionModal, setActionModal] = useState({ open: false, actionType: 'approve' });
  const [resumeTarget, setResumeTarget] = useState(null);
  const [progressBusy, setProgressBusy] = useState(false);
  const [inlineCandId, setInlineCandId] = useState('');
  const [inlineOpen, setInlineOpen] = useState(true);
  const [inlineMode, setInlineMode] = useState(null);

  const approvalCandidateOptions = useMemo(() => {
    const map = new Map();
    approvals.forEach((a) => {
      if (!a.candidate_id) return;
      if (!map.has(a.candidate_id)) {
        map.set(a.candidate_id, {
          candidateId: a.candidate_id,
          candidateName: a.candidate_name || `Candidate #${a.candidate_id}`,
          jobTitle: a.job_title || ''
        });
      }
    });
    return Array.from(map.values());
  }, [approvals]);

  useEffect(() => {
    if (!approvalCandidateOptions.length) {
      setInlineCandId('');
      return;
    }
    const valid = approvalCandidateOptions.some((c) => String(c.candidateId) === String(inlineCandId));
    if (!valid) {
      setInlineCandId(String(approvalCandidateOptions[0].candidateId));
    }
  }, [approvalCandidateOptions, inlineCandId]);

  const canManageApprovals = hasAnyPermission(currentUser, ['review_feedback', 'manage_interviews']);

  const activityRef = useRef(onActivityChanged);
  useEffect(() => {
    activityRef.current = onActivityChanged;
  }, [onActivityChanged]);

  const loadApprovals = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getApprovalCenterList({
        q,
        job_title: jobTitle,
        candidate_id: candidateFilter,
        round_name: roundName,
        interviewer_user_id: interviewerId,
        approval_status: approvalStatusFilter,
        decision: decisionFilter,
        start_date: startDate,
        end_date: endDate,
        quick_filter: quickFilter
      });
      setApprovals(data.approvals || []);
      if (data.summary) setSummary(data.summary);
      setMeta({
        job_titles: data.job_titles || [],
        round_names: data.round_names || [],
        interviewers: data.interviewers || [],
        candidates: data.candidates || []
      });
    } catch (err) {
      setError(err?.message || 'Failed to load Feedback & Approval Center.');
    } finally {
      setLoading(false);
    }
  }, [
    q,
    jobTitle,
    candidateFilter,
    roundName,
    interviewerId,
    approvalStatusFilter,
    decisionFilter,
    startDate,
    endDate,
    quickFilter
  ]);

  useEffect(() => {
    loadApprovals();
  }, [loadApprovals]);

  const lastApDraftRevRef = useRef('');
  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) lastApDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastApDraftRevRef.current !== revKey && assistantDraft.data.feedback_id) {
      lastApDraftRevRef.current = revKey;
      openDetail(assistantDraft.data.feedback_id);
    }
  }, [assistantDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  const openDetail = async (feedbackId) => {
    setDetailState({ open: true, loading: true, data: null });
    try {
      const [detail, apList] = await Promise.all([
        getApprovalDetail(feedbackId),
        canManageApprovals ? getAssignableApprovers().catch(() => []) : Promise.resolve([])
      ]);
      setDetailState({ open: true, loading: false, data: detail });
      if (onSelectedCandidateChange && detail?.candidate_id) {
        onSelectedCandidateChange({ id: detail.candidate_id, name: detail.candidate_name });
      }
      if (Array.isArray(apList) && apList.length) setAssignableApprovers(apList);
      setAssignForm({
        open: false,
        approver_user_ids: (detail.assignments || []).map((a) => a.approver_user_id),
        approval_mode: detail.rule?.approval_mode || 'parallel',
        approval_requirement: detail.rule?.approval_requirement || 'all',
        quorum_count: detail.rule?.quorum_count || 1,
        saving: false
      });
    } catch (err) {
      toast.error(err?.message || 'Could not load approval detail.');
      setDetailState({ open: false, loading: false, data: null });
    }
  };

  const handleActionConfirm = async ({ actionType, comment, reason }) => {
    const fid = detailState.data?.feedback_id;
    if (!fid) return;
    let updated = null;
    if (actionType === 'approve') {
      updated = await approveFeedbackEvaluation(fid, comment);
      toast.success('Evaluation approved.');
    } else if (actionType === 'reject') {
      updated = await rejectFeedbackApproval(fid, reason, comment);
      toast.success('Approval rejected and routed to HR review.');
    } else if (actionType === 'request_changes') {
      updated = await requestFeedbackApprovalChanges(fid, reason, comment);
      toast.success('Change request sent to interviewer.');
    } else if (actionType === 'hold') {
      updated = await holdFeedbackApproval(fid, reason, comment);
      toast.success('Approval put on hold.');
    } else if (actionType === 'resume') {
      updated = await resumeHeldFeedbackApproval(fid, reason || comment);
      toast.success('Approval resumed cleanly.');
    }
    setActionModal({ open: false, actionType: 'approve' });
    if (updated) {
      setDetailState({ open: true, loading: false, data: updated });
    }
    await loadApprovals();
    if (activityRef.current) activityRef.current();
  };

  const handleSaveApprovers = async () => {
    const fid = detailState.data?.feedback_id;
    if (!fid || !assignForm.approver_user_ids.length) {
      toast.error('Select at least one approver.');
      return;
    }
    setAssignForm((prev) => ({ ...prev, saving: true }));
    try {
      const updated = await assignFeedbackApprovers(fid, {
        approver_user_ids: assignForm.approver_user_ids,
        approval_mode: assignForm.approval_mode,
        approval_requirement: assignForm.approval_requirement,
        quorum_count: Number(assignForm.quorum_count || 1)
      });
      setDetailState({ open: true, loading: false, data: updated });
      setAssignForm((prev) => ({ ...prev, open: false, saving: false }));
      toast.success('Approvers updated.');
      await loadApprovals();
      if (activityRef.current) activityRef.current();
    } catch (err) {
      toast.error(err?.message || 'Failed to update approvers.');
      setAssignForm((prev) => ({ ...prev, saving: false }));
    }
  };

  const handleProgressNextRound = async () => {
    const rid = detailState.data?.interview_round_id;
    if (!rid) return;
    setProgressBusy(true);
    try {
      const res = await progressCandidateRound(rid);
      toast.success(
        res?.next_round
          ? `Ready to schedule ${res.next_round.round_name}!`
          : 'Candidate workflow rounds complete.'
      );
      await openDetail(detailState.data.feedback_id);
      await loadApprovals();
      if (activityRef.current) activityRef.current();
    } catch (err) {
      toast.error(err?.message || 'Cannot advance candidate.');
    } finally {
      setProgressBusy(false);
    }
  };

  const overviewCards = [
    {
      id: 'pending_awaiting',
      label: 'Total Awaiting Approval',
      value: summary.total_awaiting,
      style: 'border-amber-200 bg-amber-50/70 text-amber-900'
    },
    {
      id: 'my_pending',
      label: 'My Pending Approvals',
      value: summary.my_pending,
      style: 'border-blue-200 bg-blue-50/70 text-blue-800'
    },
    {
      id: 'Approved',
      label: 'Approved Evaluations',
      value: summary.approved,
      style: 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
    },
    {
      id: 'Rejected',
      label: 'Rejected Approvals',
      value: summary.rejected,
      style: 'border-rose-200 bg-rose-50/70 text-rose-800'
    },
    {
      id: 'Changes Requested',
      label: 'Changes Requested',
      value: summary.changes_requested,
      style: 'border-orange-200 bg-orange-50/70 text-orange-800'
    },
    {
      id: 'On Hold',
      label: 'On Hold',
      value: summary.on_hold,
      style: 'border-slate-300 bg-slate-100 text-slate-800'
    }
  ];

  // Detail Workspace View
  if (detailState.open) {
    const d = detailState.data;
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setDetailState({ open: false, loading: false, data: null })}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            ← Back to Approval Center
          </button>

          {d && (
            <div className="flex flex-wrap items-center gap-2">
              {d.can_take_action && (
                <>
                  <button
                    type="button"
                    onClick={() => setActionModal({ open: true, actionType: 'approve' })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionModal({ open: true, actionType: 'request_changes' })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 shadow-xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Request Changes
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionModal({ open: true, actionType: 'hold' })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-white hover:bg-slate-900 shadow-xs"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    Put On Hold
                  </button>
                  <button
                    type="button"
                    onClick={() => setActionModal({ open: true, actionType: 'reject' })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 shadow-xs"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </>
              )}
              {d.can_resume && (
                <button
                  type="button"
                  onClick={() => setActionModal({ open: true, actionType: 'resume' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  Resume Approval
                </button>
              )}
              {(d.approval_status === 'Approved' || d.approval_status === 'Not Required') &&
                d.decision === 'Pass' &&
                !d.has_conflicting_decisions &&
                canManageApprovals && (
                  <button
                    type="button"
                    disabled={progressBusy}
                    onClick={handleProgressNextRound}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 shadow-xs"
                  >
                    <ArrowRightCircle className="w-3.5 h-3.5" />
                    Proceed to Next Round
                  </button>
                )}
            </div>
          )}
        </div>

        {detailState.loading || !d ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            Loading feedback approval details...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
            {/* Left 2 Columns: Candidate Info + Submitted Feedback + Peer Comparison */}
            <div className="lg:col-span-2 space-y-6">
              {/* Candidate Info */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">{d.candidate_name}</h2>
                    <p className="text-slate-500">
                      {d.job_title} · {d.round_name} ({d.interview_type}) ·{' '}
                      {d.interview_date || 'Scheduled'}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setResumeTarget({
                          candidate_id: d.candidate_id,
                          candidate_name: d.candidate_name
                        })
                      }
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      View Resume
                    </button>
                    {onViewCandidate && (
                      <button
                        type="button"
                        onClick={() => onViewCandidate(d.candidate_id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100"
                      >
                        Candidate Profile
                      </button>
                    )}
                    {onOpenAssignments && d.progression_status === 'Ready for Next Round' && (
                      <button
                        type="button"
                        onClick={onOpenAssignments}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200 hover:bg-emerald-100"
                      >
                        Schedule Next Round
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-slate-700">Screening Evaluation Summary:</span>{' '}
                    <span className="font-bold text-slate-900">
                      {d.candidate?.fitScore != null ? `${d.candidate.fitScore}%` : '—'}
                    </span>{' '}
                    {d.candidate?.fitBand && `(${d.candidate.fitBand})`}
                  </div>
                  <div className="text-slate-600">
                    Assigned Panel:{' '}
                    {(d.round_interviewers || []).map((iv) => iv.interviewer_name).join(', ') || '—'}
                  </div>
                </div>
              </section>

              {/* Submitted Feedback (Strictly Read-Only) */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Submitted Interviewer Feedback — {d.interviewer_name}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Read-only original evaluation submitted {formatTs(d.submitted_at)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getFeedbackStatusBadge(d.feedback_status).className
                        }`}
                    >
                      {d.feedback_status}
                    </span>
                    {d.decision && (
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getDecisionBadge(d.decision).className
                          }`}
                      >
                        Decision: {d.decision}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {[
                    ['Overall Rating', d.feedback?.overall_rating],
                    ['Technical / Role', d.feedback?.technical_rating],
                    ['Communication', d.feedback?.communication_rating],
                    ['Problem-Solving', d.feedback?.problem_solving_rating],
                    ['Relevant Experience', d.feedback?.experience_rating],
                    ['Professionalism', d.feedback?.professionalism_rating]
                  ].map(([lbl, val]) => (
                    <div key={lbl} className="p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                      <div className="text-[10px] font-semibold uppercase text-slate-400">{lbl}</div>
                      <div className="font-bold text-slate-900 mt-0.5">
                        {val ? `${val}/5 (${RATING_LABEL_MAP[val] || ''})` : '—'}
                      </div>
                    </div>
                  ))}
                </div>

                {Array.isArray(d.feedback?.skill_evaluations) &&
                  d.feedback.skill_evaluations.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-100">
                      <div className="text-[11px] font-bold uppercase text-slate-500">
                        Job-Specific Skill Ratings
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {d.feedback.skill_evaluations.map((sk) => (
                          <div
                            key={sk.skill_name}
                            className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 flex justify-between gap-2"
                          >
                            <div>
                              <div className="font-semibold text-slate-900">{sk.skill_name}</div>
                              {sk.observation && (
                                <div className="text-[11px] text-slate-600">{sk.observation}</div>
                              )}
                            </div>
                            <span className="font-bold text-slate-900 shrink-0">
                              {sk.rating ? `${sk.rating}/5` : '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                <div className="space-y-2 pt-2 border-t border-slate-100">
                  {[
                    ['Strengths', d.feedback?.key_strengths],
                    ['Improvement Areas', d.feedback?.areas_of_improvement],
                    ['Technical Observations', d.feedback?.technical_observations],
                    ['Concerns / Risks', d.feedback?.concerns_risks],
                    ['Questions Asked', d.feedback?.questions_asked],
                    ['Candidate Responses', d.feedback?.candidate_responses],
                    ['Additional Comments', d.feedback?.additional_comments],
                    ['Recommended Next Steps', d.feedback?.recommended_next_steps]
                  ]
                    .filter(([, text]) => String(text || '').trim())
                    .map(([lbl, text]) => (
                      <div key={lbl}>
                        <span className="font-semibold text-slate-800">{lbl}: </span>
                        <span className="text-slate-600 whitespace-pre-line">{text}</span>
                      </div>
                    ))}
                </div>
              </section>

              {/* Multi-Interviewer Comparison */}
              {Array.isArray(d.peer_feedbacks) && d.peer_feedbacks.length > 1 && (
                <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-blue-600" />
                      Multi-Interviewer Comparison ({d.peer_feedbacks.length} Submissions)
                    </h3>
                    {d.has_conflicting_decisions && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-200">
                        Conflicting Panel Decisions
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {d.peer_feedbacks.map((pf) => (
                      <div key={pf.id} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                        <div className="flex justify-between items-center">
                          <span className="font-bold text-slate-900">{pf.interviewer_name}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getDecisionBadge(pf.decision).className
                              }`}
                          >
                            {pf.decision || 'Pending'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Overall: {pf.overall_rating ? `${pf.overall_rating}/5` : 'Qual.'} ·{' '}
                          {pf.key_strengths || 'No summary'}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {/* Consolidated Candidate Feedback Overview (Short View / Long View) */}
              {d.candidate_id && (
                <ConsolidatedCandidateFeedbackPanel
                  candidateId={d.candidate_id}
                  currentUser={currentUser}
                  surface="approvals"
                  compactHeader
                />
              )}
            </div>

            {/* Right Column: Approval Progress + Assign Approvers + Immutable Timeline */}
            <div className="space-y-6">
              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-blue-600" />
                    Approval Status & Progress
                  </h3>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getApprovalStatusBadge(d.approval_status).className
                      }`}
                  >
                    {d.approval_status}
                  </span>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="font-semibold text-slate-900">{d.progress?.progress_label}</div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-600">
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 capitalize">
                      Mode: {d.rule?.approval_mode || 'parallel'}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 capitalize">
                      Rule: {d.rule?.approval_requirement || 'all'}
                      {d.rule?.approval_requirement === 'quorum'
                        ? ` (${d.rule?.quorum_count})`
                        : ''}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded border font-semibold ${getProgressionStatusBadge(d.progression_status).className
                        }`}
                    >
                      Progression: {d.progression_status}
                    </span>
                  </div>
                  {d.hold_reason && (
                    <div className="text-[11px] text-amber-800 pt-1">
                      <strong>Hold Reason:</strong> {d.hold_reason}
                    </div>
                  )}
                </div>

                {/* Assigned Approvers Queue */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase text-slate-400">
                      Approver Queue ({(d.assignments || []).length})
                    </span>
                    {canManageApprovals && (
                      <button
                        type="button"
                        onClick={() => setAssignForm((p) => ({ ...p, open: !p.open }))}
                        className="text-[11px] font-semibold text-blue-600 hover:underline"
                      >
                        {assignForm.open ? 'Cancel' : 'Configure / Assign Approvers'}
                      </button>
                    )}
                  </div>

                  {assignForm.open && (
                    <div className="p-3 rounded-xl bg-blue-50/50 border border-blue-200 space-y-2.5">
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={assignForm.approval_mode}
                          onChange={(e) =>
                            setAssignForm((p) => ({ ...p, approval_mode: e.target.value }))
                          }
                          className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px]"
                        >
                          <option value="parallel">Parallel</option>
                          <option value="sequential">Sequential</option>
                        </select>
                        <select
                          value={assignForm.approval_requirement}
                          onChange={(e) =>
                            setAssignForm((p) => ({ ...p, approval_requirement: e.target.value }))
                          }
                          className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px]"
                        >
                          <option value="all">All Approvers</option>
                          <option value="quorum">Quorum</option>
                        </select>
                      </div>
                      {assignForm.approval_requirement === 'quorum' && (
                        <input
                          type="number"
                          min={1}
                          value={assignForm.quorum_count}
                          onChange={(e) =>
                            setAssignForm((p) => ({ ...p, quorum_count: Number(e.target.value || 1) }))
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px]"
                          placeholder="Quorum count"
                        />
                      )}
                      <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {assignableApprovers.map((ap) => {
                          const idx = assignForm.approver_user_ids.indexOf(ap.user_id);
                          const picked = idx !== -1;
                          return (
                            <button
                              key={ap.user_id}
                              type="button"
                              onClick={() =>
                                setAssignForm((p) => ({
                                  ...p,
                                  approver_user_ids: picked
                                    ? p.approver_user_ids.filter((u) => u !== ap.user_id)
                                    : [...p.approver_user_ids, ap.user_id]
                                }))
                              }
                              className={`px-2 py-1 rounded-lg text-[11px] font-medium border ${picked
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-white text-slate-600 border-slate-200'
                                }`}
                            >
                              {picked && assignForm.approval_mode === 'sequential'
                                ? `${idx + 1}. `
                                : ''}
                              {ap.full_name}
                            </button>
                          );
                        })}
                      </div>
                      <button
                        type="button"
                        disabled={assignForm.saving}
                        onClick={handleSaveApprovers}
                        className="w-full py-1.5 rounded-lg bg-slate-900 text-white font-semibold text-[11px] hover:bg-slate-800 disabled:opacity-50"
                      >
                        {assignForm.saving ? 'Saving...' : 'Save Approvers'}
                      </button>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    {(d.assignments || []).map((a) => (
                      <div
                        key={a.id}
                        className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                            <UserCheck className="w-3.5 h-3.5 text-slate-500" />
                            {d.rule?.approval_mode === 'sequential' ? `#${a.sequence_order} · ` : ''}
                            {a.approver_name}
                          </div>
                          <div className="text-[10px] text-slate-500">{a.approver_email}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getApprovalStatusBadge(a.assignment_status).className
                            }`}
                        >
                          {a.assignment_status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              {/* Immutable Approval History */}
              <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <History className="w-4 h-4 text-slate-600" />
                  Approval Audit Timeline
                </h3>
                {(d.approval_history || []).length === 0 ? (
                  <p className="text-slate-400">No approval actions logged yet.</p>
                ) : (
                  <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                    {(d.approval_history || []).map((h) => (
                      <div
                        key={h.id}
                        className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1"
                      >
                        <div className="flex justify-between gap-2">
                          <span className="font-bold text-slate-900">
                            {formatApprovalHistoryAction(h.action)}
                          </span>
                          <span className="text-[10px] text-slate-400">{formatTs(h.created_at)}</span>
                        </div>
                        {h.previous_status && (
                          <div className="text-[11px] text-slate-600">
                            {h.previous_status} → <strong>{h.new_status}</strong>
                          </div>
                        )}
                        {(h.reason || h.comment || h.details) && (
                          <div className="text-[11px] text-slate-600 italic">
                            {h.reason || h.comment || h.details}
                          </div>
                        )}
                        <div className="text-[10px] text-slate-400">By {h.approver_name}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        <ApprovalActionModal
          open={actionModal.open}
          actionType={actionModal.actionType}
          detail={d}
          requireCommentOnApprove={Boolean(d?.rule?.require_approval_comment)}
          onConfirm={handleActionConfirm}
          onClose={() => setActionModal({ open: false, actionType: 'approve' })}
        />

        <ResumePreviewModal
          open={Boolean(resumeTarget)}
          candidateId={resumeTarget?.candidate_id}
          candidateName={resumeTarget?.candidate_name}
          onClose={() => setResumeTarget(null)}
        />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header & Overview Dashboard */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-bold text-slate-900">
                Feedback &amp; Approval Center
              </h1>
              <p className="text-xs text-slate-500">
                Centralized interview evaluation approvals, sequential/parallel tracking, and round progression control.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={loadApprovals}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* 6 Clickable Dashboard Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {overviewCards.map((card) => {
            const active = quickFilter === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => setQuickFilter((prev) => (prev === card.id ? 'all' : card.id))}
                className={`text-left p-3.5 rounded-xl border transition-all ${card.style} ${active ? 'ring-2 ring-blue-500/40 shadow-xs' : 'hover:shadow-xs'
                  }`}
              >
                <div className="text-[11px] font-semibold opacity-85">{card.label}</div>
                <div className="text-xl font-bold mt-1">{card.value}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Consolidated Candidate View Quick Bar (Phase 12F) */}
      {approvalCandidateOptions.length > 0 && (
        <div
          className="bg-gradient-to-r from-indigo-50 via-white to-blue-50 rounded-2xl border border-indigo-200 p-4 shadow-xs space-y-3"
          data-testid="approvals-consolidated-bar"
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <Layers className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-xs sm:text-sm font-bold text-slate-900">
                  Candidate Feedback Summary — Short View &amp; Long View
                </h2>
                <p className="text-[11px] text-slate-600">
                  Inspect cross-round management summaries or detailed round-by-round evaluations before approving.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Select candidate for approval summary view"
                value={inlineCandId}
                onChange={(e) => setInlineCandId(e.target.value)}
                className="px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-semibold text-slate-800"
              >
                {approvalCandidateOptions.map((c) => (
                  <option key={c.candidateId} value={c.candidateId}>
                    {c.candidateName} ({c.jobTitle})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setInlineMode('short');
                  setInlineOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Short View
              </button>
              <button
                type="button"
                onClick={() => {
                  setInlineMode('long');
                  setInlineOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white text-slate-800 border border-slate-300 hover:bg-slate-50"
              >
                <Layers className="w-3.5 h-3.5" />
                Long View
              </button>
              {inlineOpen && (
                <button
                  type="button"
                  onClick={() => setInlineOpen(false)}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-600 bg-white border border-slate-200 hover:bg-slate-100"
                >
                  Hide
                </button>
              )}
            </div>
          </div>

          {inlineOpen && inlineCandId && (
            <div className="pt-2 border-t border-indigo-100">
              <ConsolidatedCandidateFeedbackPanel
                candidateId={Number(inlineCandId)}
                currentUser={currentUser}
                surface="approvals"
                defaultViewMode={inlineMode}
                onViewModeChange={setInlineMode}
                compactHeader
              />
            </div>
          )}
        </div>
      )}

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-center text-xs">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search candidate, job, or interviewer..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs"
          />
        </div>
        <select
          aria-label="Filter approvals by job"
          value={jobTitle}
          onChange={(e) => setJobTitle(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Job Titles</option>
          {meta.job_titles.map((jt) => (
            <option key={jt} value={jt}>
              {jt}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter approvals by candidate"
          value={candidateFilter}
          onChange={(e) => setCandidateFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Candidates</option>
          {meta.candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter approvals by round"
          value={roundName}
          onChange={(e) => setRoundName(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Rounds</option>
          {meta.round_names.map((rn) => (
            <option key={rn} value={rn}>
              {rn}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter approvals by status"
          value={approvalStatusFilter}
          onChange={(e) => setApprovalStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Approval Statuses</option>
          <option value="Pending Approval">Pending Approval</option>
          <option value="In Review">In Review</option>
          <option value="Approved">Approved</option>
          <option value="Rejected">Rejected</option>
          <option value="Changes Requested">Changes Requested</option>
          <option value="On Hold">On Hold</option>
        </select>
        <select
          aria-label="Filter approvals by decision"
          value={decisionFilter}
          onChange={(e) => setDecisionFilter(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Decisions</option>
          <option value="Pass">Pass</option>
          <option value="Fail">Fail</option>
          <option value="Hold">Hold</option>
          <option value="Needs Further Review">Needs Further Review</option>
        </select>

        <div className="sm:col-span-2 lg:col-span-7 flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter approvals by interviewer"
              value={interviewerId}
              onChange={(e) => setInterviewerId(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs"
            >
              <option value="all">All Interviewers</option>
              {meta.interviewers.map((iv) => (
                <option key={iv.user_id} value={iv.user_id}>
                  {iv.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              aria-label="Approval start date filter"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
            />
            <input
              type="date"
              aria-label="Approval end date filter"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>
          {quickFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setQuickFilter('all')}
              className="text-xs font-semibold text-blue-600 hover:underline"
            >
              Clear dashboard filter ({quickFilter})
            </button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Centralized Table */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          Loading approval records...
        </div>
      ) : approvals.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <ShieldCheck className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-900">No feedback approvals match</p>
          <p className="text-xs text-slate-500">
            Submitted interview evaluations requiring review or approval will appear here.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 pl-5 pr-3">Candidate Name</th>
                  <th className="py-3 px-3">Job Title</th>
                  <th className="py-3 px-3">Interview Round</th>
                  <th className="py-3 px-3">Interview Date</th>
                  <th className="py-3 px-3">Interviewers</th>
                  <th className="py-3 px-3">Feedback Status</th>
                  <th className="py-3 px-3">Decision</th>
                  <th className="py-3 px-3">Approval Status</th>
                  <th className="py-3 px-3">Pending Approver</th>
                  <th className="py-3 px-3">Last Updated</th>
                  <th className="py-3 pl-3 pr-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {approvals.map((item) => {
                  const fbBadge = getFeedbackStatusBadge(item.feedback_status);
                  const decBadge = getDecisionBadge(item.decision);
                  const appBadge = getApprovalStatusBadge(item.approval_status);
                  return (
                    <tr key={item.feedback_id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 pl-5 pr-3">
                        <div className="font-bold text-slate-900">{item.candidate_name}</div>
                        <div className="text-[11px] text-slate-500">{item.candidate_email}</div>
                        {item.candidate_id && (
                          <button
                            type="button"
                            onClick={() => {
                              setInlineCandId(String(item.candidate_id));
                              setInlineMode('short');
                              setInlineOpen(true);
                            }}
                            className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                          >
                            <Layers className="w-3 h-3" />
                            Short / Long View
                          </button>
                        )}
                      </td>
                      <td className="py-3.5 px-3 font-medium text-slate-800">{item.job_title}</td>
                      <td className="py-3.5 px-3">
                        <div className="font-semibold text-slate-900">{item.round_name}</div>
                        <div className="text-[11px] text-slate-500">{item.interview_type}</div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap text-slate-600">
                        {item.interview_date || '—'}
                      </td>
                      <td className="py-3.5 px-3 font-medium text-slate-700">
                        {item.interviewer_name}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${fbBadge.className}`}
                        >
                          {fbBadge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${decBadge.className}`}
                        >
                          {decBadge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${appBadge.className}`}
                        >
                          {item.has_conflicting_decisions && <AlertTriangle className="w-3 h-3" />}
                          {appBadge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-[11px] text-slate-600 max-w-[180px]">
                        <div className="truncate">
                          {item.pending_approver_names?.length
                            ? item.pending_approver_names.join(', ')
                            : '—'}
                        </div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {item.progress?.progress_label}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap text-[11px] text-slate-500">
                        {formatTs(item.updated_at)}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openDetail(item.feedback_id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-700"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {item.can_take_action ? 'Review & Approve' : 'View'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {assistantDraft && assistantDraft.appliedToForm && (
        <div className="mb-4">
          <DraftStatusBanner
            draft={assistantDraft}
            actionHint="Review evaluation and manually confirm Approve, Hold, Request Changes, or Reject."
            onDiscard={onDiscardAssistantDraft}
          />
        </div>
      )}
    </div>
  );
}
