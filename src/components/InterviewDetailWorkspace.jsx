import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  User,
  Briefcase,
  Layers,
  CalendarClock,
  FileText,
  Download,
  ExternalLink,
  PlayCircle,
  CheckCircle2,
  ClipboardList,
  Lock,
  Save,
  Loader2,
  Sparkles,
  History,
  MapPin,
  Mail,
  Phone,
  Building2,
  Award,
  ClipboardCheck
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  downloadCandidateResume,
  saveRoundPreparationNote,
  startInterviewRound,
  updateRoundLifecycle
} from '../services/api';
import {
  getRoundStatusBadge,
  formatHistoryActionLabel,
  canStartInterviewRound,
  canCompleteInterviewRound,
  isHttpUrl,
  getViewerTimeZone
} from '../utils/scheduling';
import ConfirmModal from './ConfirmModal';
import InterviewFeedbackModal from './InterviewFeedbackModal';

function formatTimestamp(ts) {
  if (!ts) return '—';
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) return ts;
  return dt.toLocaleString();
}

export default function InterviewDetailWorkspace({
  round,
  loading = false,
  currentUser = null,
  canSubmitFeedback = true,
  onBack,
  onRoundUpdated,
  onOpenResumePreview,
  onViewCandidate,
  onActivityChanged
}) {
  const [notes, setNotes] = useState('');
  const [notesUpdatedAt, setNotesUpdatedAt] = useState(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [downloadingResume, setDownloadingResume] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  const [lifecycleConfirm, setLifecycleConfirm] = useState({
    open: false,
    action: null, // 'start' | 'complete'
    loading: false
  });
  const [completionReason, setCompletionReason] = useState('');

  const activityCallbackRef = useRef(onActivityChanged);
  useEffect(() => {
    activityCallbackRef.current = onActivityChanged;
  }, [onActivityChanged]);

  useEffect(() => {
    setNotes(round?.my_preparation_notes || '');
    setNotesUpdatedAt(round?.my_preparation_notes_updated_at || null);
  }, [round?.id, round?.my_preparation_notes, round?.my_preparation_notes_updated_at]);

  if (loading) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
          <p className="text-sm font-medium text-slate-600">Loading interview workspace...</p>
        </div>
      </div>
    );
  }

  if (!round) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-700">Interview round details unavailable.</p>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to My Interviews
          </button>
        </div>
      </div>
    );
  }

  const badge = getRoundStatusBadge(round.status);
  const viewerTz = round.viewer_timezone || getViewerTimeZone();
  const displayDate = round.viewer_date || round.interview_date || 'Not scheduled';
  const displayStart = round.viewer_start_time || round.start_time || '';
  const displayEnd = round.viewer_end_time || round.end_time || '';
  const scheduledTimeChangedByTz =
    round.timezone &&
    viewerTz &&
    round.timezone !== viewerTz &&
    (displayDate !== round.interview_date || displayStart !== round.start_time);

  const canStart = canStartInterviewRound(round);
  const canComplete = canCompleteInterviewRound(round);
  const hasSavedNotesDiff = (notes || '') !== (round.my_preparation_notes || '');

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      const saved = await saveRoundPreparationNote(round.id, notes);
      setNotes(saved?.notes ?? notes);
      setNotesUpdatedAt(saved?.updated_at || new Date().toISOString());
      if (onRoundUpdated) {
        onRoundUpdated({
          ...round,
          my_preparation_notes: saved?.notes ?? notes,
          my_preparation_notes_updated_at: saved?.updated_at || null,
          has_preparation_notes: Boolean((saved?.notes || '').trim())
        });
      }
      toast.success('Private preparation notes saved.');
    } catch (err) {
      toast.error(err?.message || 'Failed to save preparation notes.');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleDownloadResume = async () => {
    if (!round.candidate_id) return;
    setDownloadingResume(true);
    try {
      await downloadCandidateResume(
        round.candidate_id,
        round.candidate_filename || `${round.candidate_name || 'candidate'}-resume`
      );
      toast.success('Resume download started.');
    } catch (err) {
      toast.error(err?.message || 'Failed to download candidate resume.');
    } finally {
      setDownloadingResume(false);
    }
  };

  const handleConfirmLifecycle = async () => {
    const action = lifecycleConfirm.action;
    if (!action) return;
    setLifecycleConfirm((prev) => ({ ...prev, loading: true }));
    try {
      const updated =
        action === 'start'
          ? await startInterviewRound(round.id)
          : await updateRoundLifecycle(round.id, 'Completed', completionReason.trim());
      if (onRoundUpdated && updated) {
        onRoundUpdated(updated);
      }
      if (activityCallbackRef.current) {
        activityCallbackRef.current();
      }
      toast.success(
        action === 'start'
          ? 'Interview marked In Progress.'
          : 'Interview marked Completed.'
      );
      setLifecycleConfirm({ open: false, action: null, loading: false });
      setCompletionReason('');
    } catch (err) {
      toast.error(err?.message || 'Failed to update interview status.');
      setLifecycleConfirm((prev) => ({ ...prev, loading: false }));
    }
  };

  const candidateSkills = Array.isArray(round.candidateSkills) ? round.candidateSkills : [];
  const requiredSkills = Array.isArray(round.job_required_skills) ? round.job_required_skills : [];
  const preferredSkills = Array.isArray(round.job_preferred_skills) ? round.job_preferred_skills : [];
  const decisionOptions = Array.isArray(round.decision_options) ? round.decision_options : [];
  const assignedInterviewers = Array.isArray(round.interviewers)
    ? round.interviewers
    : [];
  const strengths = Array.isArray(round.candidateStrengths) ? round.candidateStrengths : [];
  const gaps = Array.isArray(round.candidateGaps) ? round.candidateGaps : [];
  const suggestedTopics = Array.isArray(round.candidateSuggestedQuestions)
    ? round.candidateSuggestedQuestions
    : [];
  const history = Array.isArray(round.history) ? round.history : [];

  const experienceRange =
    round.job_min_experience != null || round.job_max_experience != null
      ? `${round.job_min_experience ?? 0}–${round.job_max_experience ?? '+'} yrs`
      : 'Not specified';

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Action Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to My Interviews
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900 truncate">
                  {round.candidate_name || 'Candidate'}
                </h1>
                <span
                  className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                >
                  {badge.label}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {round.job_title || 'Unassigned Job'} · Round {round.sequence_order || 1}:{' '}
                {round.round_name} ({round.interview_type})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onViewCandidate && round.candidate_id && (
              <button
                type="button"
                onClick={() => onViewCandidate(round.candidate_id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                <User className="w-3.5 h-3.5" />
                Candidate Profile
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenResumePreview && onOpenResumePreview(round)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <FileText className="w-3.5 h-3.5" />
              View Resume
            </button>
            <button
              type="button"
              onClick={handleDownloadResume}
              disabled={downloadingResume}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {downloadingResume ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Download Resume
            </button>
            {round.interview_mode === 'Online' && isHttpUrl(round.meeting_location) && (
              <a
                href={round.meeting_location.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Meeting Link
              </a>
            )}
            {canStart && (
              <button
                type="button"
                onClick={() =>
                  setLifecycleConfirm({ open: true, action: 'start', loading: false })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs"
              >
                <PlayCircle className="w-3.5 h-3.5" />
                Start Interview
              </button>
            )}
            {canComplete && (
              <button
                type="button"
                onClick={() => {
                  setCompletionReason('');
                  setLifecycleConfirm({ open: true, action: 'complete', loading: false });
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Mark Completed
              </button>
            )}
            {canSubmitFeedback && round.status !== 'Cancelled' && (
              <button
                type="button"
                onClick={() => setFeedbackOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 shadow-xs"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                Submit Interview Feedback
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Two-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left & Center Column (2/3 width) */}
        <div className="lg:col-span-2 space-y-6">
          {/* Candidate Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-bold text-slate-900">Candidate Information</h2>
              </div>
              {round.candidateRole && (
                <span className="text-xs font-medium text-slate-500">{round.candidateRole}</span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Contact
                </p>
                <p className="font-semibold text-slate-900">{round.candidate_name || 'Candidate'}</p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidate_email || 'Not provided'}
                </p>
                {round.candidate_phone && (
                  <p className="text-slate-600 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {round.candidate_phone}
                  </p>
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Experience & Background
                </p>
                <p className="font-semibold text-slate-900">
                  {round.candidateExperience ||
                    (round.candidateExperienceYears != null
                      ? `${round.candidateExperienceYears} years`
                      : 'Not stated')}
                </p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidateCurrentCompany || 'Company not stated'}
                </p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidateLocation || 'Location not stated'}
                </p>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">
                Key Skills
              </p>
              {candidateSkills.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {candidateSkills.slice(0, 18).map((sk) => (
                    <span
                      key={sk}
                      className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                    >
                      {sk}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">No skills extracted from resume.</p>
              )}
            </div>
          </section>

          {/* Job Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900">Job Information</h2>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-slate-500">
                {round.job_department && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold border border-indigo-100">
                    {round.job_department}
                  </span>
                )}
                <span>Experience: {experienceRange}</span>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-slate-900">{round.job_title || 'Job'}</h3>
              <p className="text-xs text-slate-600 whitespace-pre-line mt-1.5 leading-relaxed">
                {round.job_overview ||
                  round.job_description ||
                  'No job description attached to this workflow.'}
              </p>
            </div>

            {(requiredSkills.length > 0 || preferredSkills.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Required Skills
                  </p>
                  {requiredSkills.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {requiredSkills.map((sk) => (
                        <span
                          key={sk}
                          className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">None listed</p>
                  )}
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Preferred Skills
                  </p>
                  {preferredSkills.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {preferredSkills.map((sk) => (
                        <span
                          key={sk}
                          className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">None listed</p>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Interview Preparation & Private Notes */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-purple-600" />
                <h2 className="text-sm font-bold text-slate-900">Interview Preparation</h2>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                <Lock className="w-3 h-3" />
                Private Prep Workspace · Not Official Feedback
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  Resume Highlights (Read-Only Screening)
                </p>
                {strengths.length > 0 && (
                  <div>
                    <p className="font-semibold text-emerald-700 mb-1">Key Strengths</p>
                    <ul className="list-disc pl-4 space-y-1 text-slate-700">
                      {strengths.slice(0, 4).map((s, idx) => (
                        <li key={idx}>{typeof s === 'string' ? s : s?.text || JSON.stringify(s)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {gaps.length > 0 && (
                  <div>
                    <p className="font-semibold text-amber-700 mb-1">Areas to Probe</p>
                    <ul className="list-disc pl-4 space-y-1 text-slate-700">
                      {gaps.slice(0, 4).map((g, idx) => (
                        <li key={idx}>{typeof g === 'string' ? g : g?.text || JSON.stringify(g)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {strengths.length === 0 && gaps.length === 0 && (
                  <p className="text-slate-500">
                    {round.candidateSummary || 'Review candidate resume for highlights before joining.'}
                  </p>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-indigo-50/50 border border-indigo-100 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-indigo-700 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" />
                  Suggested Discussion Topics
                </p>
                {suggestedTopics.length > 0 ? (
                  <ul className="list-disc pl-4 space-y-1 text-slate-700">
                    {suggestedTopics.slice(0, 5).map((q, idx) => (
                      <li key={idx}>
                        {typeof q === 'string'
                          ? q
                          : q?.question || q?.topic || JSON.stringify(q)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-600">
                    Focus on {requiredSkills.slice(0, 3).join(', ') || 'role requirements'} and the
                    minimum passing criteria below.
                  </p>
                )}
              </div>
            </div>

            {/* Private Preparation Notes Editor */}
            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="interviewer-prep-notes"
                  className="text-xs font-bold text-slate-900 flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  My Private Preparation Notes
                </label>
                <span className="text-[11px] text-slate-500">
                  {notesUpdatedAt ? `Last saved ${formatTimestamp(notesUpdatedAt)}` : 'Not saved yet'}
                </span>
              </div>
              <textarea
                id="interviewer-prep-notes"
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Write private interview questions, key code/architecture areas to verify, or prep reminders. Only you can see these private prep notes — use Submit Interview Feedback for official evaluation."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  Strictly private to your account. Never shared with other interviewers or candidates.
                </p>
                <button
                  type="button"
                  onClick={handleSaveNotes}
                  disabled={savingNotes}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingNotes ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  {hasSavedNotesDiff ? 'Save Preparation Notes' : 'Save Notes'}
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column (1/3 width) */}
        <div className="space-y-6">
          {/* Interview Round Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600" />
              <h2 className="text-sm font-bold text-slate-900">Interview Round Information</h2>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Round Name</dt>
                <dd className="font-semibold text-slate-900 text-right">{round.round_name}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Interview Type</dt>
                <dd className="font-semibold text-slate-900 text-right">{round.interview_type}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Duration</dt>
                <dd className="font-semibold text-slate-900">
                  {round.duration_minutes || round.default_duration_minutes || 45} min
                </dd>
              </div>
              {round.round_description && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Round Description
                  </dt>
                  <dd className="text-slate-700 mt-1">{round.round_description}</dd>
                </div>
              )}
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Minimum Passing Criteria
                </dt>
                <dd className="text-slate-800 font-medium mt-1">
                  {round.min_passing_criteria || 'Standard competency bar for this round'}
                </dd>
              </div>
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Instructions for Interviewer
                </dt>
                <dd className="text-slate-700 mt-1 whitespace-pre-line">
                  {round.additional_instructions ||
                    round.interviewer_instructions ||
                    'No custom interviewer instructions specified.'}
                </dd>
              </div>
              {decisionOptions.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Allowed Decision Options (Reference)
                  </dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {decisionOptions.map((opt) => (
                      <span
                        key={opt}
                        className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                      >
                        {opt}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {/* Schedule Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-emerald-600" />
              <h2 className="text-sm font-bold text-slate-900">Schedule Information</h2>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Your Local Date</dt>
                <dd className="font-semibold text-slate-900">{displayDate}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Time ({viewerTz})</dt>
                <dd className="font-semibold text-slate-900">
                  {displayStart ? `${displayStart}${displayEnd ? ` – ${displayEnd}` : ''}` : 'Not scheduled'}
                </dd>
              </div>
              {scheduledTimeChangedByTz && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-[11px] text-slate-600">
                  Scheduled slot: <span className="font-semibold">{round.interview_date}</span> ·{' '}
                  <span className="font-semibold">
                    {round.start_time}
                    {round.end_time ? ` – ${round.end_time}` : ''}
                  </span>{' '}
                  ({round.timezone})
                </div>
              )}
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Mode</dt>
                <dd className="font-semibold text-slate-900">{round.interview_mode || 'Online'}</dd>
              </div>
              {round.meeting_location && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {round.interview_mode === 'Online' ? 'Meeting Link' : 'Location / Contact'}
                  </dt>
                  <dd className="mt-1 break-all">
                    {isHttpUrl(round.meeting_location) ? (
                      <a
                        href={round.meeting_location.trim()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        {round.meeting_location}
                      </a>
                    ) : (
                      <span className="text-slate-700">{round.meeting_location}</span>
                    )}
                  </dd>
                </div>
              )}
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                  Assigned Panel
                </dt>
                <dd className="space-y-1">
                  {assignedInterviewers.length ? (
                    assignedInterviewers.map((panelist) => (
                      <div
                        key={panelist.interviewer_user_id || panelist.id}
                        className="flex items-center justify-between text-xs text-slate-700"
                      >
                        <span className="font-medium">{panelist.interviewer_name}</span>
                        <span className="text-[11px] text-slate-400">
                          {panelist.interviewer_email}
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-slate-400">No panelists listed</span>
                  )}
                </dd>
              </div>
              {(round.started_at || round.completed_at) && (
                <div className="pt-2 border-t border-slate-100 space-y-1 text-[11px] text-slate-500">
                  {round.started_at && (
                    <p>Started: {formatTimestamp(round.started_at)}</p>
                  )}
                  {round.completed_at && (
                    <p>Completed: {formatTimestamp(round.completed_at)}</p>
                  )}
                </div>
              )}
            </dl>
          </section>

          {/* Read-Only Screening Evaluation Snapshot */}
          <section className="bg-slate-50 rounded-2xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-slate-700" />
                <h2 className="text-sm font-bold text-slate-900">Screening Evaluation</h2>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-600">
                Read-Only
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-500">Job Fit Score</span>
              <span className="text-lg font-bold text-slate-900">
                {round.fitScore != null ? `${round.fitScore}%` : 'Pending'}
                {round.fitBand && (
                  <span className="ml-1.5 text-xs font-semibold text-blue-700">
                    ({round.fitBand})
                  </span>
                )}
              </span>
            </div>

            {round.candidateTopStrength && round.candidateTopStrength !== '—' && (
              <div className="text-xs">
                <p className="text-[11px] font-semibold text-emerald-700">Top Strength</p>
                <p className="text-slate-700 mt-0.5">{round.candidateTopStrength}</p>
              </div>
            )}
            {round.candidateMainGap && round.candidateMainGap !== '—' && (
              <div className="text-xs">
                <p className="text-[11px] font-semibold text-amber-700">Main Screening Gap</p>
                <p className="text-slate-700 mt-0.5">{round.candidateMainGap}</p>
              </div>
            )}
          </section>

          {/* Schedule & Lifecycle History */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Lifecycle & Schedule History</h2>
            </div>

            {history.length === 0 ? (
              <p className="text-xs text-slate-400">No history entries recorded yet.</p>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {formatHistoryActionLabel(item.action)}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {formatTimestamp(item.changed_at || item.created_at)}
                      </span>
                    </div>
                    {(item.previous_status || item.new_status) && (
                      <p className="text-[11px] text-slate-600">
                        {item.previous_status || '—'} → {item.new_status || '—'}
                      </p>
                    )}
                    {item.reason && (
                      <p className="text-[11px] text-slate-600 italic">Reason: {item.reason}</p>
                    )}
                    {(item.changed_by_name || item.actor_name) && (
                      <p className="text-[10px] text-slate-400">
                        By {item.changed_by_name || item.actor_name}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Confirm Start / Mark Completed */}
      <ConfirmModal
        open={lifecycleConfirm.open}
        title={
          lifecycleConfirm.action === 'start'
            ? 'Start Interview?'
            : 'Mark Interview Completed?'
        }
        description={
          lifecycleConfirm.action === 'start'
            ? `This will move "${round.round_name}" for ${round.candidate_name} to In Progress and log the start timestamp.`
            : `Confirm that "${round.round_name}" with ${round.candidate_name} has finished. This updates the interview status to Completed without submitting an evaluation decision.`
        }
        confirmLabel={lifecycleConfirm.action === 'start' ? 'Start Interview' : 'Mark Completed'}
        destructive={false}
        loading={lifecycleConfirm.loading}
        onConfirm={handleConfirmLifecycle}
        onCancel={() => {
          if (!lifecycleConfirm.loading) {
            setLifecycleConfirm({ open: false, action: null, loading: false });
          }
        }}
      />

      <InterviewFeedbackModal
        open={feedbackOpen}
        roundId={round?.id}
        currentUser={currentUser}
        onClose={() => setFeedbackOpen(false)}
        onSubmitted={() => {
          if (activityCallbackRef.current) activityCallbackRef.current();
          if (onRoundUpdated && round) onRoundUpdated({ ...round });
        }}
      />
    </div>
  );
}
