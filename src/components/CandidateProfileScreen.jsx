import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Briefcase,
  GraduationCap,
  FolderGit2,
  HelpCircle,
  Copy,
  Check,
  GitCompare,
  Mail,
  MapPin,
  Clock,
  Quote,
  FileText,
  Phone,
  Trash2,
  RefreshCw,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Calendar,
  BookmarkCheck,
  BookmarkPlus,
  Edit3,
  History,
  GitBranch,
  PlayCircle,
  Lock,
  ClipboardCheck,
  Layers
} from 'lucide-react';
import toast from 'react-hot-toast';
import { getFitBandBadge } from '../mock/candidatesData';
import {
  getFeedbackStatusBadge,
  getDecisionBadge,
  formatFeedbackRevisionAction
} from '../utils/feedback';
import { getApprovalStatusBadge, getProgressionStatusBadge } from '../utils/approvals';
import {
  describeModel,
  shortlistCandidate,
  updateShortlistStatus,
  updateShortlistNotes,
  removeFromShortlist,
  initiateCandidateInterviewProcess
} from '../services/api';
import {
  formatShortDate,
  getEvaluationStatusBadge,
  getMatchConfidence,
  getMatchStatusBadge
} from '../utils/format';
import {
  SHORTLIST_STATUSES,
  getShortlistStatusBadge,
  formatShortlistActionLabel
} from '../utils/shortlist';
import {
  ShortlistSingleModal,
  EditShortlistNotesModal,
  RemoveShortlistModal
} from './ShortlistModals';
import { WorkflowRoundSequenceList, InitiateInterviewModal } from './WorkflowPreviewModal';
import PrepareEmailModal from './PrepareEmailModal';
import CandidateTimelinePanel from './CandidateTimelinePanel';
import ConsolidatedCandidateFeedbackPanel from './ConsolidatedCandidateFeedbackPanel';
import { hasAnyPermission } from '../utils/permissions';

const Empty = ({ children }) => <p className="text-xs text-slate-400 italic">{children}</p>;

export default function CandidateProfileScreen({
  candidate,
  currentUser = null,
  initialTab = 'evaluation',
  jobData,
  canManageCandidates = true,
  canShortlist = false,
  canManageWorkflows = false,
  onShortlistUpdated,
  onOpenWorkflows,
  onBack,
  onCompareWithCandidate,
  onDeleteCandidate,
  onReevaluate,
  isReevaluating = false,
  onNavigateScreen = null
}) {
  const [profileTab, setProfileTab] = useState(initialTab || 'evaluation');
  const [copiedQuestionIdx, setCopiedQuestionIdx] = useState(null);
  const [showResumeText, setShowResumeText] = useState(false);
  const [showJobSnapshot, setShowJobSnapshot] = useState(false);
  const [shortlistOpen, setShortlistOpen] = useState(false);
  const [editNotesItem, setEditNotesItem] = useState(null);
  const [removeItem, setRemoveItem] = useState(null);
  const [shortlistBusy, setShortlistBusy] = useState(false);
  const [initiateModalOpen, setInitiateModalOpen] = useState(false);
  const [initiateBusy, setInitiateBusy] = useState(false);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [showRawRoundList, setShowRawRoundList] = useState(false);

  useEffect(() => {
    setProfileTab(initialTab || 'evaluation');
  }, [candidate?.dbId, candidate?.id, initialTab]);

  if (!candidate) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center space-y-3">
        <p className="text-sm text-slate-600 font-medium">No candidate selected.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors"
        >
          Back to Candidates
        </button>
      </div>
    );
  }

  const bandBadge = getFitBandBadge(candidate.fitBand);
  const evalBadge = getEvaluationStatusBadge(candidate.evaluationStatus);
  const matchConfidence = getMatchConfidence(candidate);
  const initials = candidate.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0])
    .join('')
    .toUpperCase();

  const copyQuestion = async (text, idx) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedQuestionIdx(idx);
      toast.success('Interview question copied');
      setTimeout(() => setCopiedQuestionIdx(null), 2000);
    } catch (err) {
      toast.error('Could not copy to clipboard');
    }
  };

  const getMatchIcon = (status) => {
    switch (status) {
      case 'full':
        return <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />;
      case 'partial':
        return <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />;
      case 'missing':
      default:
        return <XCircle className="w-4 h-4 text-rose-500 flex-shrink-0" />;
    }
  };

  const missingOrPartial = (candidate.requirementMatches || []).filter(
    (r) => r.status === 'missing' || r.status === 'partial'
  );

  const shortlists = Array.isArray(candidate.shortlists) ? candidate.shortlists : [];
  const shortlistHistory = Array.isArray(candidate.shortlistHistory) ? candidate.shortlistHistory : [];
  const activeForCurrentJob = shortlists.find(
    (s) => !s.is_removed && (!candidate.jobId || s.job_id === candidate.jobId)
  );

  const handleConfirmShortlist = async (payload) => {
    setShortlistBusy(true);
    try {
      await shortlistCandidate(payload);
      setShortlistOpen(false);
      toast.success('Candidate shortlisted.');
      if (onShortlistUpdated) await onShortlistUpdated(candidate);
    } catch (err) {
      toast.error(err?.message || 'Failed to shortlist candidate.');
    } finally {
      setShortlistBusy(false);
    }
  };

  const handleShortlistStatusChange = async (slItem, nextStatus) => {
    if (slItem.status === nextStatus) return;
    setShortlistBusy(true);
    try {
      await updateShortlistStatus(slItem.id, { status: nextStatus });
      toast.success(`Updated shortlist status to "${nextStatus}".`);
      if (onShortlistUpdated) await onShortlistUpdated(candidate);
    } catch (err) {
      toast.error(err?.message || 'Failed to update shortlist status.');
    } finally {
      setShortlistBusy(false);
    }
  };

  const handleSaveShortlistNotes = async (shortlistId, notes) => {
    setShortlistBusy(true);
    try {
      await updateShortlistNotes(shortlistId, notes);
      setEditNotesItem(null);
      toast.success('Shortlist notes updated.');
      if (onShortlistUpdated) await onShortlistUpdated(candidate);
    } catch (err) {
      toast.error(err?.message || 'Failed to update shortlist notes.');
    } finally {
      setShortlistBusy(false);
    }
  };

  const handleRemoveShortlist = async (shortlistId, reason) => {
    setShortlistBusy(true);
    try {
      await removeFromShortlist(shortlistId, reason);
      setRemoveItem(null);
      toast.success('Candidate removed from shortlist.');
      if (onShortlistUpdated) await onShortlistUpdated(candidate);
    } catch (err) {
      toast.error(err?.message || 'Failed to remove candidate from shortlist.');
    } finally {
      setShortlistBusy(false);
    }
  };

  const handleConfirmInitiateProcess = async (payload) => {
    setInitiateBusy(true);
    try {
      const proc = await initiateCandidateInterviewProcess(payload.candidate_id, {
        shortlist_id: payload.shortlist_id,
        workflow_id: payload.workflow_id,
        notes: payload.notes
      });
      setInitiateModalOpen(false);
      toast.success(
        `Interview process initiated (${proc.workflow_name_snapshot} v${proc.workflow_version_number}).`
      );
      if (onShortlistUpdated) await onShortlistUpdated(candidate);
    } catch (err) {
      toast.error(err?.message || 'Failed to initiate interview process.');
    } finally {
      setInitiateBusy(false);
    }
  };

  const canViewConsolidatedFeedback =
    currentUser?.role === 'super_admin' ||
    hasAnyPermission(currentUser, [
      'review_feedback',
      'approve_candidates',
      'approve_feedback',
      'approve_final_hiring',
      'finalize_hiring',
      'manage_users'
    ]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors self-start"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Candidates
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {canShortlist && !activeForCurrentJob && (
            <button
              type="button"
              onClick={() => setShortlistOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs transition-colors"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              Shortlist Candidate
            </button>
          )}
          {canManageCandidates && (
            <button
              type="button"
              onClick={() => setEmailModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors"
            >
              <Mail className="w-3.5 h-3.5 text-blue-600" />
              Prepare Email
            </button>
          )}
          {canManageCandidates && onReevaluate && (
            <button
              type="button"
              onClick={() => onReevaluate(candidate)}
              disabled={isReevaluating}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-blue-600 ${isReevaluating ? 'animate-spin' : ''}`} />
              {isReevaluating ? 'Evaluating...' : 'Re-evaluate'}
            </button>
          )}
          {canManageCandidates && onDeleteCandidate && (
            <button
              type="button"
              onClick={() => onDeleteCandidate(candidate)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50 shadow-xs transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete
            </button>
          )}
          <button
            type="button"
            onClick={() => onCompareWithCandidate(candidate)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-sm transition-colors"
          >
            <GitCompare className="w-3.5 h-3.5" />
            Compare
          </button>
        </div>
      </div>

      {/* Section Tabs: Evaluation Report vs Candidate Timeline */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setProfileTab('evaluation')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
            profileTab === 'evaluation'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          Evaluation Report
        </button>
        <button
          type="button"
          onClick={() => setProfileTab('timeline')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
            profileTab === 'timeline'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          Candidate Timeline
        </button>
        {canViewConsolidatedFeedback && (
          <button
            type="button"
            onClick={() => setProfileTab('consolidated-feedback')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              profileTab === 'consolidated-feedback'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Consolidated Feedback (Short / Long)
          </button>
        )}
      </div>

      {profileTab === 'timeline' ? (
        <CandidateTimelinePanel
          candidateId={candidate.dbId || candidate.id}
          onNavigateScreen={onNavigateScreen}
        />
      ) : profileTab === 'consolidated-feedback' && canViewConsolidatedFeedback ? (
        <ConsolidatedCandidateFeedbackPanel
          candidateId={candidate.dbId || candidate.id}
          currentUser={currentUser}
          surface="feedback-review"
        />
      ) : (
        <>
      {/* 1. Candidate Overview */}
      <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-xl bg-slate-900 text-white font-bold text-lg flex items-center justify-center flex-shrink-0">
              {initials || 'C'}
            </div>
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                  {candidate.name}
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${bandBadge.bg}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${bandBadge.pill}`} />
                  {candidate.fitBand}
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${evalBadge.className}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${evalBadge.dotClass}`} />
                  {evalBadge.label}
                </span>
              </div>

              <p className="text-sm font-medium text-slate-600">{candidate.role}</p>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500 pt-1">
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {candidate.email}
                </span>
                {candidate.phone && candidate.phone !== 'Not provided' && (
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {candidate.phone}
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  {candidate.location}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  {candidate.experience} experience
                </span>
                {candidate.filename && (
                  <span className="inline-flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-slate-400" />
                    {candidate.filename}
                  </span>
                )}
                {candidate.uploaded_at && (
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    Uploaded {formatShortDate(candidate.uploaded_at)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Job Fit Score & Match Confidence Panel */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center justify-between gap-4 lg:min-w-[320px]">
            <div className="space-y-1.5 min-w-0">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Confidence Score
              </div>
              <div className="text-xs text-slate-600 truncate">
                Role:{' '}
                <strong className="text-slate-900">
                  {candidate.job?.title || jobData.title || 'Target Role'}
                </strong>
              </div>
              {candidate.scoreBreakdown && (
                <div className="text-[11px] text-slate-500">
                  Must-haves: <strong className="text-slate-800">{candidate.scoreBreakdown.mustHavesMet}</strong>
                  {' · '}
                  {candidate.scoreBreakdown.fullMatches} full / {candidate.scoreBreakdown.partialMatches} partial / {candidate.scoreBreakdown.missing} missing
                </div>
              )}
              {matchConfidence && (
                <div className="pt-1 flex items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-500">Match Confidence:</span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${matchConfidence.className}`}
                    title={matchConfidence.detail}
                  >
                    {matchConfidence.label}
                  </span>
                </div>
              )}
            </div>

            <div className="w-16 h-16 rounded-xl bg-white border border-slate-200 flex flex-col items-center justify-center flex-shrink-0">
              <span className={`text-xl font-bold ${bandBadge.scoreBg.split(' ')[0]}`}>
                {candidate.fitScore}%
              </span>
              <span className="text-[10px] font-medium text-slate-400">Job Fit</span>
            </div>
          </div>
        </div>

        {/* 2. Evaluation Summary */}
        <div className="pt-5 border-t border-slate-100 space-y-3">
          <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
            Candidate Evaluation Summary
          </h3>
          {candidate.summary ? (
            <p className="text-sm text-slate-700 leading-relaxed">{candidate.summary}</p>
          ) : (
            <Empty>No summary extracted for this candidate.</Empty>
          )}

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs text-slate-600 flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-slate-800">Scoring methodology: </span>
              Assessed using <strong>{describeModel(candidate)}</strong>. Verified full matches earn 1 point, partial matches earn 0.5, and missing requirements earn 0 (must-have requirements are weighted 2x). Quoted evidence is verified directly against the resume text.
              {matchConfidence && (
                <span className="block mt-1 text-slate-500">
                  <strong>Match Confidence ({matchConfidence.label}):</strong> {matchConfidence.detail}. Represents how well resume evidence supports the assessment.
                </span>
              )}
              {candidate.evaluationStatus === 'heuristic' && (
                <span className="block mt-1.5 text-amber-800 font-medium">
                  Fallback used{candidate.evaluationError ? `: ${candidate.evaluationError.slice(0, 160)}` : '.'} Use &quot;Re-evaluate&quot; to retry assessment.
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 2b. Candidate Shortlist Status & Activity History (Admin / Super Admin Only) */}
      {canShortlist && (
        <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <BookmarkCheck className="w-4 h-4 text-emerald-600" />
              Shortlist Status &amp; History
            </h3>
            {!activeForCurrentJob && (
              <button
                type="button"
                onClick={() => setShortlistOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                Shortlist for {candidate.job?.title || 'Job'}
              </button>
            )}
          </div>

          {shortlists.length === 0 ? (
            <p className="text-xs text-slate-500">
              This candidate has not been shortlisted for any job yet.
            </p>
          ) : (
            <div className="space-y-3">
              {shortlists.map((sl) => {
                const stBadge = getShortlistStatusBadge(sl.status);
                return (
                  <div
                    key={sl.id}
                    className={`p-4 rounded-xl border text-xs space-y-2.5 ${
                      sl.is_removed ? 'bg-slate-50 border-slate-200 opacity-85' : 'bg-slate-50/70 border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="font-semibold text-slate-900 flex items-center gap-2">
                          <span>{sl.job_title || 'Target Role'}</span>
                          {sl.is_removed ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                              Removed
                            </span>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${stBadge.badge}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${stBadge.dot}`} />
                              {sl.status}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Shortlisted by <strong className="text-slate-700">{sl.shortlisted_by_name || 'HR'}</strong> on{' '}
                          {formatShortDate(sl.shortlisted_at)}
                        </div>
                      </div>

                      {!sl.is_removed && (
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Update shortlist status for ${sl.job_title}`}
                            value={sl.status}
                            disabled={shortlistBusy}
                            onChange={(e) => handleShortlistStatusChange(sl, e.target.value)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${stBadge.badge}`}
                          >
                            {SHORTLIST_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setEditNotesItem(sl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit Notes
                          </button>
                          <button
                            type="button"
                            onClick={() => setRemoveItem(sl)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove
                          </button>
                        </div>
                      )}
                    </div>

                    {sl.notes && (
                      <div className="text-xs text-slate-700 bg-white border border-slate-200/80 rounded-lg p-2.5">
                        <span className="font-semibold text-slate-800">Notes: </span>
                        {sl.notes}
                      </div>
                    )}

                    {sl.is_removed && sl.removal_reason && (
                      <div className="text-xs text-rose-700 bg-rose-50/80 border border-rose-200 rounded-lg p-2.5">
                        <span className="font-semibold">Removal Reason: </span>
                        {sl.removal_reason}
                        {sl.removed_by_name ? ` — ${sl.removed_by_name}` : ''}
                        {sl.removed_at ? ` (${formatShortDate(sl.removed_at)})` : ''}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {shortlistHistory.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2.5">
              <div className="text-xs font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-slate-400" />
                Shortlist Activity History
              </div>
              <div className="space-y-2">
                {shortlistHistory.map((h) => (
                  <div
                    key={h.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 text-xs p-2.5 rounded-lg bg-slate-50 border border-slate-200/70"
                  >
                    <div className="space-y-0.5">
                      <span className="font-semibold text-slate-900">
                        {formatShortlistActionLabel(h.action)}
                      </span>
                      {h.job_title && (
                        <span className="text-slate-500"> · {h.job_title}</span>
                      )}
                      {h.action === 'status_changed' && h.from_status && h.to_status && (
                        <span className="text-slate-700">
                          {' '}({h.from_status} → <strong>{h.to_status}</strong>)
                        </span>
                      )}
                      {(h.action === 'created' || h.action === 'restored') && h.to_status && (
                        <span className="text-slate-700"> as <strong>{h.to_status}</strong></span>
                      )}
                      {h.reason && (
                        <div className="text-[11px] text-slate-600">Reason: {h.reason}</div>
                      )}
                      {h.notes && (
                        <div className="text-[11px] text-slate-600 italic">Note: &quot;{h.notes}&quot;</div>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 whitespace-nowrap">
                      {h.changed_by_name || 'HR'} · {formatShortDate(h.changed_at)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* 2c. Interview Process & Configured Workflow Version */}
      {(candidate.interviewProcess || (canManageWorkflows && activeForCurrentJob)) && (
        <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-purple-600" />
              Interview Process &amp; Workflow
            </h3>

            {candidate.interviewProcess ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                <Lock className="w-3.5 h-3.5" />
                {candidate.interviewProcess.workflow_name_snapshot} • Version v
                {candidate.interviewProcess.workflow_version_number} ({candidate.interviewProcess.status})
              </span>
            ) : (
              canManageWorkflows &&
              activeForCurrentJob &&
              activeForCurrentJob.status !== 'Rejected' && (
                <button
                  type="button"
                  onClick={() => setInitiateModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-purple-600 hover:bg-purple-700 text-white shadow-xs transition-colors"
                >
                  <PlayCircle className="w-3.5 h-3.5" />
                  Initiate Interview Process
                </button>
              )
            )}
          </div>

          {candidate.interviewProcess ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  Initiated by <strong className="text-slate-800">{candidate.interviewProcess.initiated_by_name}</strong> on{' '}
                  {formatShortDate(candidate.interviewProcess.initiated_at)}
                </span>
                {candidate.interviewProcess.latest_workflow_version_number >
                  candidate.interviewProcess.workflow_version_number && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-medium">
                    Preserved on original v{candidate.interviewProcess.workflow_version_number} (workflow now at v
                    {candidate.interviewProcess.latest_workflow_version_number})
                  </span>
                )}
              </div>
              <WorkflowRoundSequenceList rounds={candidate.interviewProcess.rounds || []} />
            </div>
          ) : candidate.assignedJobWorkflow ? (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-900">
                Ready to initiate using active job workflow{' '}
                <strong>{candidate.assignedJobWorkflow.name}</strong> (v
                {candidate.assignedJobWorkflow.current_version_number} ·{' '}
                {candidate.assignedJobWorkflow.round_count} rounds).
              </div>
              <WorkflowRoundSequenceList rounds={candidate.assignedJobWorkflow.rounds || []} />
            </div>
          ) : (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>
                No active interview workflow is configured for{' '}
                <strong>{candidate.job?.title || 'this job'}</strong> yet.
              </span>
              {onOpenWorkflows && (
                <button
                  type="button"
                  onClick={() => onOpenWorkflows(candidate.jobMasterId || null, 'create')}
                  className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Configure Workflow
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* 2d. Interview Evaluation Summary (Distinct from Resume Screening & Final Hiring Decision) */}
      {candidate.interviewEvaluation && (
        <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <ClipboardCheck className="w-4 h-4 text-blue-600" />
                Interview Evaluation
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Round-wise interviewer evaluations and feedback history — tracked independently from Resume Screening ({candidate.fitScore}%) and Final Hiring Decision.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canViewConsolidatedFeedback &&
                (candidate.interviewEvaluation.total_rounds > 0 ||
                  (candidate.interviewEvaluation.rounds || []).length > 0) && (
                <button
                  type="button"
                  onClick={() => setShowRawRoundList((p) => !p)}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200"
                >
                  {showRawRoundList ? 'Show Short / Long View' : 'Show Round Cards'}
                </button>
              )}
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                {candidate.interviewEvaluation.final_hiring_decision?.status || 'Pending Final Hiring Decision'}
              </span>
            </div>
          </div>

          {canViewConsolidatedFeedback &&
          !showRawRoundList &&
          (candidate.interviewEvaluation.total_rounds > 0 ||
            (candidate.interviewEvaluation.rounds || []).length > 0) ? (
            <ConsolidatedCandidateFeedbackPanel
              candidateId={candidate.dbId || candidate.id}
              currentUser={currentUser}
              surface="feedback-review"
              compactHeader
            />
          ) : (
            <>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500 font-medium">Total Interview Rounds</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {candidate.interviewEvaluation.total_rounds ?? 0}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200">
              <div className="text-[11px] text-emerald-700 font-medium">Completed Rounds</div>
              <div className="text-lg font-bold text-emerald-800 mt-0.5">
                {candidate.interviewEvaluation.completed_rounds ?? 0}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200">
              <div className="text-[11px] text-amber-800 font-medium">Pending Feedback</div>
              <div className="text-lg font-bold text-amber-900 mt-0.5">
                {candidate.interviewEvaluation.pending_feedback_count ?? 0}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200">
              <div className="text-[11px] text-blue-700 font-medium">Overall Interview Progress</div>
              <div className="text-lg font-bold text-blue-800 mt-0.5">
                {candidate.interviewEvaluation.overall_progress_pct ?? 0}%
              </div>
            </div>
          </div>

          {candidate.interviewEvaluation.has_conflicting_decisions && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2 font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
              Conflicting interviewer decisions detected in one or more rounds — HR review required.
            </div>
          )}

          {(candidate.interviewEvaluation.rounds || []).length === 0 ? (
            <Empty>No interview evaluation rounds initialized for this candidate yet.</Empty>
          ) : (
            <div className="space-y-3">
              {(candidate.interviewEvaluation.rounds || []).map((rd) => {
                const feedbacks = rd.feedbacks || [];
                return (
                  <div
                    key={rd.id}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900">
                          Round {rd.sequence_order || 1}: {rd.round_name}
                        </span>
                        <span className="text-slate-500"> · {rd.interview_type}</span>
                        {rd.interview_date && (
                          <span className="text-slate-500"> · {rd.interview_date}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-700">
                          {rd.status}
                        </span>
                        {rd.has_conflicting_decisions && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-800 border border-rose-200">
                            Conflicting Decisions
                          </span>
                        )}
                      </div>
                    </div>

                    {feedbacks.length === 0 ? (
                      <p className="text-[11px] text-slate-500 italic">
                        No submitted feedback visible yet for this round.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {feedbacks.map((fb) => {
                          const fbSt = getFeedbackStatusBadge(fb.status);
                          const decSt = getDecisionBadge(fb.decision);
                          return (
                            <div
                              key={fb.id}
                              className="p-3 rounded-xl bg-white border border-slate-200 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-semibold text-slate-900">
                                  {fb.interviewer_name}
                                  {fb.submitted_at && (
                                    <span className="text-[11px] font-normal text-slate-400 ml-2">
                                      Submitted {formatShortDate(fb.submitted_at)}
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {fb.overall_rating && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-800">
                                      Overall: {fb.overall_rating}/5
                                    </span>
                                  )}
                                  {fb.calculated_score != null && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                      Score: {fb.calculated_score}/100
                                    </span>
                                  )}
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${fbSt.className}`}
                                  >
                                    {fbSt.label}
                                  </span>
                                  {fb.decision && (
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${decSt.className}`}
                                    >
                                      {decSt.label}
                                    </span>
                                  )}
                                  {fb.approval_status && (
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                        getApprovalStatusBadge(fb.approval_status).className
                                      }`}
                                    >
                                      Approval: {fb.approval_status}
                                    </span>
                                  )}
                                  {rd.progression_status && (
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                        getProgressionStatusBadge(rd.progression_status).className
                                      }`}
                                    >
                                      {rd.progression_status}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {fb.key_strengths && (
                                <p className="text-[11px] text-slate-700">
                                  <strong className="text-emerald-700">Key Strengths:</strong> {fb.key_strengths}
                                </p>
                              )}
                              {fb.areas_of_improvement && (
                                <p className="text-[11px] text-slate-700">
                                  <strong className="text-amber-700">Areas Requiring Improvement:</strong>{' '}
                                  {fb.areas_of_improvement}
                                </p>
                              )}
                              {fb.revisions?.length > 0 && (
                                <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-100 flex flex-wrap gap-x-3 gap-y-1">
                                  {fb.revisions.slice(0, 4).map((rv) => (
                                    <span key={rv.id}>
                                      {formatFeedbackRevisionAction(rv.action)} ({formatShortDate(rv.created_at)})
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
            <strong className="text-slate-800">Evaluation Separation Notice:</strong>{' '}
            1. Resume Screening Score ({candidate.fitScore}%) · 2. Interview Round Evaluation (above) · 3. Final Hiring Decision ({candidate.interviewEvaluation.final_hiring_decision?.status || 'Pending Final Hiring Decision'}).
          </div>
            </>
          )}
        </section>
      )}

      {/* 3. Skills Match + 4. Strengths & Skill Gaps */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Skills Match ({candidate.skills.length})
          </h3>
          {candidate.skills.length === 0 ? (
            <Empty>No skills extracted from resume.</Empty>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {candidate.skills.map((skill, idx) => (
                <span
                  key={idx}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-medium border border-slate-200/70"
                >
                  {skill}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            Strengths
          </h3>
          {candidate.strengths.length === 0 ? (
            <Empty>No strengths recorded yet.</Empty>
          ) : (
            <ul className="space-y-2">
              {candidate.strengths.map((str, idx) => (
                <li
                  key={idx}
                  className="p-2.5 rounded-xl bg-emerald-50/50 border border-emerald-100 text-xs text-slate-700 leading-relaxed flex items-start gap-2"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />
                  <span>{str}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="lg:col-span-4 bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-500" />
            Skill Gaps
          </h3>
          {candidate.gaps.length === 0 && missingOrPartial.length === 0 ? (
            <Empty>No missing or partial requirements identified.</Empty>
          ) : (
            <div className="space-y-2">
              {candidate.gaps.map((gap, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-xl bg-amber-50/50 border border-amber-200/60 text-xs text-slate-700 leading-relaxed flex items-start gap-2"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                  <span>{gap}</span>
                </div>
              ))}
              {missingOrPartial.length > 0 && (
                <div className="pt-1 border-t border-slate-100 space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    Missing / Partial Requirements
                  </div>
                  {missingOrPartial.map((r, i) => (
                    <div key={r.id || i} className="text-xs text-slate-600 flex items-start gap-2">
                      {getMatchIcon(r.status)}
                      <span>
                        <strong className="text-slate-800">{r.status === 'partial' ? 'Partial:' : 'Missing:'}</strong>{' '}
                        {r.requirement}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 5. Requirement Breakdown */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Requirement Breakdown</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Requirement-by-requirement verification with resume evidence and explanation.
            </p>
          </div>
          <span className="text-xs text-slate-500 font-medium">
            {candidate.requirementMatches.length} requirements
          </span>
        </div>

        {candidate.requirementMatches.length === 0 ? (
          <div className="p-6">
            <Empty>This candidate has not been evaluated yet. Click &quot;Re-evaluate&quot; above.</Empty>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 pl-6 pr-3 w-1/4">Requirement</th>
                    <th className="py-3 px-3 whitespace-nowrap">Importance</th>
                    <th className="py-3 px-3 whitespace-nowrap">Match Status</th>
                    <th className="py-3 px-3 w-1/3">Evidence</th>
                    <th className="py-3 pl-3 pr-6 w-1/4">Explanation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {candidate.requirementMatches.map((req, idx) => {
                    const badge = getMatchStatusBadge(req.status, req.statusLabel);
                    return (
                      <tr key={req.id || idx} className="align-top hover:bg-slate-50/60">
                        <td className="py-4 pl-6 pr-3 font-medium text-slate-900">
                          <div className="flex items-start gap-2">
                            <span className="text-[11px] font-semibold text-slate-400 mt-0.5">
                              {req.id || `R${idx + 1}`}
                            </span>
                            <span>{req.requirement}</span>
                          </div>
                        </td>
                        <td className="py-4 px-3 whitespace-nowrap">
                          <span
                            className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-md ${req.importance === 'must_have'
                              ? 'bg-slate-900 text-white'
                              : 'bg-slate-100 text-slate-600'
                              }`}
                          >
                            {req.importance === 'must_have' ? 'Must-have' : 'Nice-to-have'}
                          </span>
                        </td>
                        <td className="py-4 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                          >
                            {getMatchIcon(req.status)}
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-4 px-3">
                          {req.evidence ? (
                            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                              <p className="italic text-slate-700 leading-relaxed">&quot;{req.evidence}&quot;</p>
                              {req.evidenceVerified && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                                  <Check className="w-3 h-3" /> Verified in resume
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 italic">No supporting evidence found</span>
                          )}
                        </td>
                        <td className="py-4 pl-3 pr-6 text-slate-600 leading-relaxed">
                          {req.reasoning || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Stacked Cards */}
            <div className="md:hidden divide-y divide-slate-100">
              {candidate.requirementMatches.map((req, idx) => {
                const badge = getMatchStatusBadge(req.status, req.statusLabel);
                return (
                  <div key={req.id || idx} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-slate-900">
                        {req.id || `R${idx + 1}`}. {req.requirement}
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border flex-shrink-0 ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <div>
                      <span
                        className={`inline-block text-[10px] font-semibold px-2 py-0.5 rounded ${req.importance === 'must_have'
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600'
                          }`}
                      >
                        {req.importance === 'must_have' ? 'Must-have' : 'Nice-to-have'}
                      </span>
                    </div>
                    {req.evidence ? (
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2">
                        <Quote className="w-3.5 h-3.5 text-blue-500 flex-shrink-0 mt-0.5" />
                        <p className="italic text-slate-700">&quot;{req.evidence}&quot;</p>
                      </div>
                    ) : (
                      <p className="text-slate-400 italic">No supporting evidence found</p>
                    )}
                    {req.reasoning && <p className="text-slate-600">{req.reasoning}</p>}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {/* 6. Relevant Experience & Projects + 7. Interview Questions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-6">
          {/* Relevant Work Experience */}
          <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2 pb-3 border-b border-slate-100">
              <Briefcase className="w-4 h-4 text-blue-600" />
              Relevant Experience
            </h3>
            {candidate.workHistory.length === 0 ? (
              <Empty>No work history extracted from resume.</Empty>
            ) : (
              <div className="space-y-5">
                {candidate.workHistory.map((work, idx) => (
                  <div
                    key={idx}
                    className="relative pl-5 before:absolute before:left-1.5 before:top-2 before:bottom-0 before:w-px before:bg-slate-200 last:before:hidden"
                  >
                    <div className="absolute left-0 top-1.5 w-3 h-3 rounded-full bg-blue-600 ring-4 ring-white" />
                    <div className="text-sm font-semibold text-slate-900">
                      {work.role || 'Role not stated'}
                    </div>
                    <div className="text-xs text-slate-500 font-medium mt-0.5">
                      {[work.company, work.period].filter(Boolean).join(' · ')}
                    </div>
                    {work.bullets.length > 0 && (
                      <ul className="mt-2 space-y-1 text-xs text-slate-600 list-disc list-inside">
                        {work.bullets.map((b, bIdx) => (
                          <li key={bIdx} className="leading-relaxed">
                            {b}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Projects & Education */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 pb-2 border-b border-slate-100">
                <FolderGit2 className="w-4 h-4 text-blue-600" />
                Projects
              </h3>
              {candidate.projects.length === 0 ? (
                <Empty>No projects listed in the resume.</Empty>
              ) : (
                <div className="space-y-2.5">
                  {candidate.projects.map((proj, pIdx) => (
                    <div
                      key={pIdx}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 space-y-1"
                    >
                      <div className="font-semibold text-xs text-slate-900">{proj.name}</div>
                      {proj.tech && (
                        <div className="text-[11px] font-medium text-blue-600">{proj.tech}</div>
                      )}
                      {proj.description && (
                        <p className="text-xs text-slate-600 leading-relaxed">{proj.description}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2 pb-2 border-b border-slate-100">
                <GraduationCap className="w-4 h-4 text-blue-600" />
                Education
              </h3>
              {candidate.education.degree || candidate.education.institution ? (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-0.5">
                  <div className="font-semibold text-xs text-slate-900">
                    {candidate.education.degree || 'Degree not stated'}
                  </div>
                  <div className="text-xs text-slate-600">{candidate.education.institution}</div>
                  {candidate.education.year && (
                    <div className="text-[11px] text-slate-400 pt-0.5">
                      {candidate.education.year}
                    </div>
                  )}
                </div>
              ) : (
                <Empty>Education not stated in the resume.</Empty>
              )}
            </section>
          </div>
        </div>

        {/* 7. Suggested Interview Questions */}
        <section className="lg:col-span-5 bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4 self-start">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-blue-600" />
              Interview Questions
            </h3>
            <span className="text-[11px] font-medium text-slate-500">
              {candidate.suggestedQuestions.length} questions
            </span>
          </div>

          {candidate.suggestedQuestions.length === 0 ? (
            <Empty>No interview questions generated yet.</Empty>
          ) : (
            <div className="space-y-3">
              {candidate.suggestedQuestions.map((q, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-blue-600">
                      Question {idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyQuestion(q, idx)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-600 transition-colors"
                      title="Copy question"
                    >
                      {copiedQuestionIdx === idx ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-600 font-medium">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-xs text-slate-800 leading-relaxed font-medium">{q}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Collapsible Evaluated Job Description Snapshot */}
      {/* {candidate.job?.description && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setShowJobSnapshot((prev) => !prev)}
            className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <Briefcase className="w-4 h-4 text-blue-600" />
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Evaluated Job Description Snapshot
                </div>
                <div className="text-xs text-slate-500">
                  Exact version used for this report: {candidate.job.title || 'Target Role'}
                </div>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
              {showJobSnapshot ? 'Hide' : 'Show'}
              {showJobSnapshot ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </span>
          </button>

          {showJobSnapshot && (
            <div className="px-6 pb-6 pt-2 border-t border-slate-100">
              <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-sans text-xs max-h-72 overflow-y-auto leading-relaxed whitespace-pre-wrap select-text">
                {candidate.job.description}
              </pre>
            </div>
          )}
        </section>
      )} */}

      {/* Collapsible Extracted Resume Text */}
      {/* {candidate.resume_text && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <button
            type="button"
            onClick={() => setShowResumeText((prev) => !prev)}
            className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <FileText className="w-4 h-4 text-blue-600" />
              <div>
                <div className="text-sm font-semibold text-slate-900">Extracted Resume Text</div>
                <div className="text-xs text-slate-500">
                  Source text parsed from {candidate.filename || 'uploaded file'}
                </div>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
              {showResumeText ? 'Hide' : 'Show'}
              {showResumeText ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </span>
          </button>

          {showResumeText && (
            <div className="px-6 pb-6 pt-2 border-t border-slate-100">
              <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-mono text-xs max-h-80 overflow-y-auto leading-relaxed whitespace-pre-wrap select-text">
                {candidate.resume_text}
              </pre>
            </div>
          )}
        </section>
      )} */}
      <CandidateTimelinePanel
        candidateId={candidate.dbId || candidate.id}
        onNavigateScreen={onNavigateScreen}
      />
        </>
      )}
      <ShortlistSingleModal
        open={shortlistOpen}
        candidate={candidate}
        saving={shortlistBusy}
        onConfirm={handleConfirmShortlist}
        onClose={() => !shortlistBusy && setShortlistOpen(false)}
      />

      <EditShortlistNotesModal
        open={Boolean(editNotesItem)}
        shortlistItem={editNotesItem}
        saving={shortlistBusy}
        onSave={handleSaveShortlistNotes}
        onClose={() => !shortlistBusy && setEditNotesItem(null)}
      />

      <RemoveShortlistModal
        open={Boolean(removeItem)}
        shortlistItem={removeItem}
        saving={shortlistBusy}
        onConfirm={handleRemoveShortlist}
        onClose={() => !shortlistBusy && setRemoveItem(null)}
      />

      <InitiateInterviewModal
        open={initiateModalOpen}
        shortlistItem={
          activeForCurrentJob
            ? {
                ...activeForCurrentJob,
                candidate_id: candidate.dbId,
                candidate_name: candidate.name,
                job_title: candidate.job?.title || activeForCurrentJob.job_title,
                job_master_id: candidate.jobMasterId || activeForCurrentJob.job_master_id
              }
            : null
        }
        existingProcess={candidate.interviewProcess || null}
        availableWorkflow={candidate.assignedJobWorkflow || null}
        saving={initiateBusy}
        onConfirm={handleConfirmInitiateProcess}
        onOpenWorkflows={onOpenWorkflows}
        onClose={() => !initiateBusy && setInitiateModalOpen(false)}
      />

      <PrepareEmailModal
        open={emailModalOpen}
        candidate={candidate}
        defaultTemplateKey={activeForCurrentJob ? 'candidate_shortlisted' : 'application_received'}
        onClose={() => setEmailModalOpen(false)}
      />
    </div>
  );
}
