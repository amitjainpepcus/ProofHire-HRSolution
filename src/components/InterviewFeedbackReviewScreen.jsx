import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  RefreshCw,
  Loader2,
  AlertTriangle,
  Eye,
  RotateCcw,
  SlidersHorizontal,
  X,
  Plus,
  Trash2,
  History,
  CheckCircle2,
  UserCheck,
  MessageSquare
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getFeedbackReviewList,
  requestFeedbackRevision,
  getEvaluationCriteria,
  saveEvaluationCriterion,
  deleteEvaluationCriterion,
  getJobMasters
} from '../services/api';
import {
  RATING_LABEL_MAP,
  getFeedbackStatusBadge,
  getDecisionBadge,
  formatFeedbackRevisionAction
} from '../utils/feedback';

function formatTs(ts) {
  if (!ts) return '—';
  const norm = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

function RequestRevisionModal({ open, feedback, round, onConfirm, onClose }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (open) {
      setReason('');
      setErr('');
    }
  }, [open, feedback?.id]);

  if (!open || !feedback) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!reason.trim()) {
      setErr('A mandatory reason is required when requesting a revision.');
      return;
    }
    setSubmitting(true);
    setErr('');
    try {
      await onConfirm(feedback.id, reason.trim());
    } catch (error) {
      setErr(error?.message || 'Failed to request revision.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="revision-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <RotateCcw className="w-4 h-4 text-amber-600" />
            <h3 id="revision-modal-title" className="text-sm font-bold text-slate-900">
              Request Feedback Revision
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close revision modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <div>
              <span className="font-semibold text-slate-900">{round?.candidate_name}</span> ·{' '}
              {round?.round_name}
            </div>
            <div className="text-slate-600">
              Interviewer: <strong>{feedback.interviewer_name}</strong> · Current Decision:{' '}
              <strong>{feedback.decision || '—'}</strong>
            </div>
          </div>

          {err && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700">
              {err}
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="revision-reason-input" className="block font-semibold text-slate-800">
              Mandatory Revision Reason *
            </label>
            <textarea
              id="revision-reason-input"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain what clarification or missing evaluation detail is needed..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 text-white font-semibold hover:bg-amber-700 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Send Revision Request
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function EvaluationCriteriaModal({ open, onClose }) {
  const [loading, setLoading] = useState(false);
  const [criteria, setCriteria] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [scopeType, setScopeType] = useState('global');
  const [jobMasterId, setJobMasterId] = useState('');
  const [evalMode, setEvalMode] = useState('numeric_rating');
  const [weight, setWeight] = useState(15);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, jRes] = await Promise.all([
        getEvaluationCriteria(),
        getJobMasters().catch(() => [])
      ]);
      setCriteria(cRes?.criteria || []);
      setJobs(Array.isArray(jRes) ? jRes : []);
    } catch (err) {
      toast.error(err?.message || 'Failed to load evaluation criteria.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) loadData();
  }, [open, loadData]);

  if (!open) return null;

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!label.trim()) return toast.error('Criterion label is required.');
    setSaving(true);
    try {
      await saveEvaluationCriterion({
        scope_type: scopeType,
        job_master_id: scopeType === 'job' && jobMasterId ? Number(jobMasterId) : null,
        label: label.trim(),
        description: description.trim(),
        evaluation_mode: evalMode,
        weight: evalMode === 'qualitative' ? 0 : Number(weight || 0),
        is_active: true
      });
      setLabel('');
      setDescription('');
      toast.success('Evaluation criterion saved.');
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Failed to save evaluation criterion.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteEvaluationCriterion(id);
      toast.success('Criterion deleted.');
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Could not delete criterion.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50"
      role="dialog"
      aria-modal="true"
      aria-labelledby="criteria-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 id="criteria-modal-title" className="text-sm font-bold text-slate-900">
              Configure Evaluation Categories & Criteria
            </h3>
            <p className="text-[11px] text-slate-500">
              Add role-specific numeric (1–5) or qualitative evaluation criteria globally or per Job Master.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close evaluation criteria modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          <form onSubmit={handleCreate} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="font-bold text-slate-900">Add Custom Evaluation Category</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Category label (e.g., Stakeholder Management)"
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
              />
              <select
                value={evalMode}
                onChange={(e) => setEvalMode(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
              >
                <option value="numeric_rating">Numeric Rating (1–5)</option>
                <option value="qualitative">Qualitative Text Only</option>
              </select>
              <select
                value={scopeType}
                onChange={(e) => setScopeType(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
              >
                <option value="global">All Jobs (Global)</option>
                <option value="job">Specific Job Master</option>
              </select>
              {scopeType === 'job' ? (
                <select
                  value={jobMasterId}
                  onChange={(e) => setJobMasterId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
                >
                  <option value="">Select Job Master...</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.job_title}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  min={0}
                  max={100}
                  disabled={evalMode === 'qualitative'}
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                  placeholder="Weight (%)"
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs disabled:bg-slate-100"
                />
              )}
            </div>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short guidance for interviewers..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Evaluation Category
            </button>
          </form>

          <div className="space-y-2">
            <div className="font-bold text-slate-900">Active Custom Criteria</div>
            {loading ? (
              <div className="py-6 text-center text-slate-500">Loading criteria...</div>
            ) : criteria.length === 0 ? (
              <p className="text-slate-500">
                No custom criteria added yet. Default 5 core categories remain active for all interviews.
              </p>
            ) : (
              criteria.map((c) => (
                <div
                  key={c.id}
                  className="p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {c.label}{' '}
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 ml-1">
                        {c.scope_type} · {c.evaluation_mode === 'qualitative' ? 'Qualitative' : `Weight ${c.weight}%`}
                      </span>
                    </div>
                    {c.description && <div className="text-[11px] text-slate-500">{c.description}</div>}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(c.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    title="Delete criterion"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function RoundFeedbackCompareModal({ open, round, onClose, onRequestRevision }) {
  if (!open || !round) return null;
  const panelEntries = round.panel_entries || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/70">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="compare-modal-title" className="text-base font-bold text-slate-900">
                Feedback Review — {round.candidate_name}
              </h3>
              {round.has_conflicting_decisions && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-300">
                  Conflicting Decisions · HR Review Required
                </span>
              )}
              {round.is_incomplete && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  Incomplete ({round.submitted_count}/{round.expected_count} submitted)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {round.job_title} · {round.round_name} ({round.interview_type}) ·{' '}
              {round.interview_date || 'Schedule pending'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600"
            aria-label="Close feedback comparison modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {/* Side-by-side Panelist Comparison Grid */}
          {panelEntries.length === 0 ? (
            <p className="text-slate-500">No interviewers assigned to this round.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {panelEntries.map((entry) => {
                const fb = entry.feedback;
                const stBadge = getFeedbackStatusBadge(entry.feedback_status);
                const decBadge = getDecisionBadge(entry.decision);
                const canReqRevision =
                  fb && (fb.status === 'Submitted' || fb.status === 'Resubmitted');

                return (
                  <div
                    key={entry.interviewer_user_id}
                    className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
                      <div>
                        <div className="font-bold text-slate-900 flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5 text-blue-600" />
                          {entry.interviewer_name}
                        </div>
                        <div className="text-[11px] text-slate-500">{entry.interviewer_email}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {fb?.feedback_mode && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 capitalize">
                            {fb.feedback_mode === 'short' ? 'Short Feedback' : 'Detailed Feedback'}
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${stBadge.className}`}>
                          {stBadge.label}
                        </span>
                        {entry.decision && (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${decBadge.className}`}>
                            {decBadge.label}
                          </span>
                        )}
                      </div>
                    </div>

                    {!fb ? (
                      <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-amber-900">
                        Feedback not started yet by this interviewer.
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                          <div>
                            <span className="text-[10px] text-slate-400 uppercase font-semibold">
                              Overall Rating
                            </span>
                            <div className="font-bold text-slate-900">
                              {fb.overall_rating
                                ? `${fb.overall_rating}/5 (${RATING_LABEL_MAP[fb.overall_rating] || ''})`
                                : 'Qualitative'}
                            </div>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-400 uppercase font-semibold">
                              Weighted Score
                            </span>
                            <div className="font-bold text-slate-900">
                              {fb.calculated_score != null ? `${fb.calculated_score}/100` : '—'}
                              {fb.meets_passing_score !== null && (
                                <span
                                  className={`ml-1 text-[10px] ${
                                    fb.meets_passing_score ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  ({fb.meets_passing_score ? 'Met' : 'Below Min'})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
                          {[
                            ['Technical / Role', fb.technical_rating],
                            ['Problem-Solving', fb.problem_solving_rating],
                            ['Experience', fb.experience_rating],
                            ['Communication', fb.communication_rating],
                            ['Professionalism', fb.professionalism_rating]
                          ].map(([lbl, val]) => (
                            <div key={lbl} className="flex justify-between">
                              <span className="text-slate-500">{lbl}</span>
                              <span className="font-semibold text-slate-800">
                                {val ? `${val}/5` : '—'}
                              </span>
                            </div>
                          ))}
                        </div>

                        {Array.isArray(fb.skill_evaluations) && fb.skill_evaluations.length > 0 && (
                          <div className="pt-2 border-t border-slate-100 space-y-1">
                            <div className="text-[10px] font-bold uppercase text-slate-400">
                              Skill-Wise Ratings
                            </div>
                            <div className="space-y-1">
                              {fb.skill_evaluations.map((sk) => (
                                <div key={sk.skill_name} className="flex justify-between gap-2 text-[11px]">
                                  <span className="text-slate-700">
                                    {sk.skill_name}
                                    {sk.observation ? ` — ${sk.observation}` : ''}
                                  </span>
                                  <span className="font-semibold text-slate-900 shrink-0">
                                    {sk.rating ? `${sk.rating}/5` : '—'}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="pt-2 border-t border-slate-100 space-y-1.5 text-[11px]">
                          {[
                            ['Strengths', fb.key_strengths],
                            ['Areas of Improvement', fb.areas_of_improvement],
                            ['Technical Observations', fb.technical_observations],
                            ['Communication', fb.communication_observations],
                            ['Concerns / Risks', fb.concerns_risks],
                            ['Questions Asked', fb.questions_asked],
                            ['Candidate Responses', fb.candidate_responses],
                            ['Supporting Evidence & Examples', fb.supporting_evidence],
                            ['Additional Comments', fb.additional_comments],
                            ['Recommended Next Steps', fb.recommended_next_steps],
                            ['Score Disagreement Explanation', fb.score_decision_disagreement_reason]
                          ]
                            .filter(([, val]) => String(val || '').trim())
                            .map(([lbl, val]) => (
                              <div key={lbl}>
                                <span className="font-semibold text-slate-700">{lbl}: </span>
                                <span className="text-slate-600">{val}</span>
                              </div>
                            ))}
                        </div>

                        {fb.revisions?.length > 0 && (
                          <div className="pt-2 border-t border-slate-100 space-y-1">
                            <div className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                              <History className="w-3 h-3" />
                              Revision Audit Trail ({fb.revisions.length})
                            </div>
                            <div className="space-y-1 max-h-28 overflow-y-auto">
                              {fb.revisions.map((rv) => (
                                <div key={rv.id} className="text-[10px] text-slate-600 flex justify-between gap-2">
                                  <span>
                                    <strong>{formatFeedbackRevisionAction(rv.action)}</strong> by {rv.actor_name}
                                    {rv.reason ? ` (${rv.reason})` : ''}
                                  </span>
                                  <span className="text-slate-400 shrink-0">{formatTs(rv.created_at)}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {canReqRevision && (
                          <div className="pt-2 border-t border-slate-100 flex justify-end">
                            <button
                              type="button"
                              onClick={() => onRequestRevision(fb, round)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Request Revision
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function InterviewFeedbackReviewScreen({
  onViewCandidate = null,
  onActivityChanged = null
}) {
  const [rounds, setRounds] = useState([]);
  const [summary, setSummary] = useState({
    total_rounds: 0,
    total_expected_feedback: 0,
    submitted_count: 0,
    pending_count: 0,
    conflict_rounds: 0,
    revision_requested_count: 0
  });
  const [filterMeta, setFilterMeta] = useState({
    job_titles: [],
    round_names: [],
    interviewers: []
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [q, setQ] = useState('');
  const [jobTitle, setJobTitle] = useState('all');
  const [roundName, setRoundName] = useState('all');
  const [interviewerId, setInterviewerId] = useState('all');
  const [feedbackStatus, setFeedbackStatus] = useState('all');
  const [decisionFilter, setDecisionFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [compareRound, setCompareRound] = useState(null);
  const [revisionTarget, setRevisionTarget] = useState({ open: false, feedback: null, round: null });
  const [criteriaOpen, setCriteriaOpen] = useState(false);

  const activityCallbackRef = useRef(onActivityChanged);
  useEffect(() => {
    activityCallbackRef.current = onActivityChanged;
  }, [onActivityChanged]);

  const loadReview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await getFeedbackReviewList({
        q,
        job_title: jobTitle,
        round_name: roundName,
        interviewer_user_id: interviewerId,
        feedback_status: feedbackStatus,
        decision: decisionFilter,
        start_date: startDate,
        end_date: endDate
      });
      const list = data.rounds || [];
      setRounds(list);
      if (data.summary) setSummary(data.summary);
      setFilterMeta({
        job_titles: data.job_titles || [],
        round_names: data.round_names || [],
        interviewers: data.interviewers || []
      });
      setCompareRound((prev) => (prev ? list.find((r) => r.id === prev.id) || prev : null));
    } catch (err) {
      setError(err?.message || 'Failed to load interview feedback review.');
    } finally {
      setLoading(false);
    }
  }, [q, jobTitle, roundName, interviewerId, feedbackStatus, decisionFilter, startDate, endDate]);

  useEffect(() => {
    loadReview();
  }, [loadReview]);

  const handleRequestRevisionConfirm = async (feedbackId, reason) => {
    await requestFeedbackRevision(feedbackId, reason);
    toast.success('Revision requested. Interviewer notified.');
    setRevisionTarget({ open: false, feedback: null, round: null });
    await loadReview();
    if (activityCallbackRef.current) activityCallbackRef.current();
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header & KPIs */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base sm:text-lg font-bold text-slate-900">
              Interview Feedback Review
            </h1>
            <p className="text-xs text-slate-500">
              Review panel evaluations, identify incomplete or conflicting feedback, and request revisions.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCriteriaOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Evaluation Criteria
            </button>
            <button
              type="button"
              onClick={loadReview}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
            <div className="text-[11px] font-semibold text-slate-500">Total Rounds</div>
            <div className="text-xl font-bold text-slate-900 mt-0.5">{summary.total_rounds}</div>
          </div>
          <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
            <div className="text-[11px] font-semibold text-slate-500">Expected Feedback</div>
            <div className="text-xl font-bold text-slate-900 mt-0.5">
              {summary.total_expected_feedback}
            </div>
          </div>
          <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/70">
            <div className="text-[11px] font-semibold text-emerald-700">Submitted</div>
            <div className="text-xl font-bold text-emerald-800 mt-0.5">
              {summary.submitted_count}
            </div>
          </div>
          <div className="p-3 rounded-xl border border-amber-200 bg-amber-50/70">
            <div className="text-[11px] font-semibold text-amber-800">Pending / Draft</div>
            <div className="text-xl font-bold text-amber-900 mt-0.5">{summary.pending_count}</div>
          </div>
          <div className="p-3 rounded-xl border border-rose-200 bg-rose-50/70">
            <div className="text-[11px] font-semibold text-rose-700">Conflicting Rounds</div>
            <div className="text-xl font-bold text-rose-800 mt-0.5">{summary.conflict_rounds}</div>
          </div>
          <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/70">
            <div className="text-[11px] font-semibold text-blue-700">Revision Requested</div>
            <div className="text-xl font-bold text-blue-800 mt-0.5">
              {summary.revision_requested_count}
            </div>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5 items-center text-xs">
        <div className="relative lg:col-span-2">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search candidate, job, or round..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs"
          />
        </div>
        <select
          aria-label="Filter feedback by job title"
          value={jobTitle}
          onChange={(e) => setJobTitle(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Job Titles</option>
          {filterMeta.job_titles.map((jt) => (
            <option key={jt} value={jt}>
              {jt}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter feedback by round"
          value={roundName}
          onChange={(e) => setRoundName(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Rounds</option>
          {filterMeta.round_names.map((rn) => (
            <option key={rn} value={rn}>
              {rn}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter feedback by interviewer"
          value={interviewerId}
          onChange={(e) => setInterviewerId(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Interviewers</option>
          {filterMeta.interviewers.map((iv) => (
            <option key={iv.user_id} value={iv.user_id}>
              {iv.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter feedback by status"
          value={feedbackStatus}
          onChange={(e) => setFeedbackStatus(e.target.value)}
          className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs"
        >
          <option value="all">All Feedback Statuses</option>
          <option value="Submitted">Submitted</option>
          <option value="Resubmitted">Resubmitted</option>
          <option value="Pending">Pending</option>
          <option value="Draft">Draft</option>
          <option value="Revision Requested">Revision Requested</option>
          <option value="Conflict Flagged">Conflict Flagged</option>
          <option value="Incomplete">Incomplete</option>
        </select>
        <select
          aria-label="Filter feedback by decision"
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
        <div className="sm:col-span-2 lg:col-span-7 flex flex-wrap items-center gap-2 pt-1">
          <span className="text-[11px] font-semibold text-slate-500">Interview Date Range:</span>
          <input
            type="date"
            aria-label="Feedback start date filter"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
          />
          <span className="text-slate-400">to</span>
          <input
            type="date"
            aria-label="Feedback end date filter"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs"
          />
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Table */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          Loading feedback review records...
        </div>
      ) : rounds.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
          <MessageSquare className="w-7 h-7 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-900">No interview feedback records match</p>
          <p className="text-xs text-slate-500">
            Assigned interview rounds and submitted panel evaluations will appear here for HR review.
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
                  <th className="py-3 px-3">Assigned Interviewers</th>
                  <th className="py-3 px-3">Submission Status</th>
                  <th className="py-3 px-3">Overall Ratings</th>
                  <th className="py-3 px-3">Decisions</th>
                  <th className="py-3 px-3">Submitted Dates</th>
                  <th className="py-3 px-3">Review Status</th>
                  <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rounds.map((r) => {
                  const reviewBadge = getFeedbackStatusBadge(r.hr_review_status);
                  const subFeedbacks = r.panel_entries.filter((p) => p.feedback);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3.5 pl-5 pr-3">
                        {onViewCandidate && r.candidate_id ? (
                          <button
                            type="button"
                            onClick={() => onViewCandidate(r.candidate_id)}
                            className="font-bold text-blue-700 hover:underline text-left"
                          >
                            {r.candidate_name}
                          </button>
                        ) : (
                          <div className="font-bold text-slate-900">{r.candidate_name}</div>
                        )}
                        <div className="text-[11px] text-slate-500">{r.candidate_email}</div>
                      </td>
                      <td className="py-3.5 px-3 font-medium text-slate-800">{r.job_title}</td>
                      <td className="py-3.5 px-3">
                        <div className="font-semibold text-slate-900">{r.round_name}</div>
                        <div className="text-[11px] text-slate-500">{r.interview_type}</div>
                      </td>
                      <td className="py-3.5 px-3 space-y-1">
                        {r.panel_entries.map((p) => (
                          <div key={p.interviewer_user_id} className="text-slate-700 font-medium">
                            {p.interviewer_name}
                          </div>
                        ))}
                      </td>
                      <td className="py-3.5 px-3 space-y-1">
                        <div className="font-semibold text-slate-900">
                          {r.submitted_count}/{r.expected_count} Submitted
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {r.panel_entries.map((p) => {
                            const b = getFeedbackStatusBadge(p.feedback_status);
                            return (
                              <span
                                key={p.interviewer_user_id}
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border ${b.className}`}
                              >
                                {p.feedback_status}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 space-y-1">
                        {subFeedbacks.length === 0 ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          subFeedbacks.map((p) => (
                            <div key={p.interviewer_user_id} className="text-slate-800">
                              {p.overall_rating ? `${p.overall_rating}/5` : 'Qual.'}
                              {p.calculated_score != null ? ` (${p.calculated_score}%)` : ''}
                            </div>
                          ))
                        )}
                      </td>
                      <td className="py-3.5 px-3 space-y-1">
                        {r.distinct_decisions.length === 0 ? (
                          <span className="text-slate-400">Pending</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {r.panel_entries
                              .filter((p) => p.decision)
                              .map((p) => {
                                const db = getDecisionBadge(p.decision);
                                return (
                                  <span
                                    key={p.interviewer_user_id}
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${db.className}`}
                                  >
                                    {db.label}
                                  </span>
                                );
                              })}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-[11px] text-slate-600 space-y-1">
                        {r.panel_entries.map((p) => (
                          <div key={p.interviewer_user_id}>
                            {p.submitted_at ? formatTs(p.submitted_at) : '—'}
                          </div>
                        ))}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${reviewBadge.className}`}
                        >
                          {r.has_conflicting_decisions && <AlertTriangle className="w-3 h-3" />}
                          {!r.has_conflicting_decisions && !r.is_incomplete && (
                            <CheckCircle2 className="w-3 h-3" />
                          )}
                          {reviewBadge.label}
                        </span>
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setCompareRound(r)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Review Feedback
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

      <RoundFeedbackCompareModal
        open={Boolean(compareRound)}
        round={compareRound}
        onClose={() => setCompareRound(null)}
        onRequestRevision={(fb, rd) =>
          setRevisionTarget({ open: true, feedback: fb, round: rd })
        }
      />

      <RequestRevisionModal
        open={revisionTarget.open}
        feedback={revisionTarget.feedback}
        round={revisionTarget.round}
        onConfirm={handleRequestRevisionConfirm}
        onClose={() => setRevisionTarget({ open: false, feedback: null, round: null })}
      />

      <EvaluationCriteriaModal
        open={criteriaOpen}
        onClose={() => setCriteriaOpen(false)}
      />
    </div>
  );
}
