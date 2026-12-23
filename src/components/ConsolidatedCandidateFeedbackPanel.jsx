import React, { useState, useEffect, useCallback } from 'react';
import {
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  Sparkles,
  Users,
  TrendingUp,
  Layers,
  ShieldCheck,
  FileText,
  Lock
} from 'lucide-react';
import { getCandidateConsolidatedFeedback } from '../services/api';
import {
  RATING_LABEL_MAP,
  getDecisionBadge,
  getFeedbackStatusBadge
} from '../utils/feedback';
import { getApprovalStatusBadge } from '../utils/approvals';
import { hasAnyPermission } from '../utils/permissions';

export function getDefaultFeedbackViewMode(currentUser, surface = 'final-review') {
  const role = String(currentUser?.role || '').toLowerCase();
  // Management / Approvers default to Short View; detailed HR feedback review defaults to Long View
  if (surface === 'approvals') return 'short';
  if (surface === 'feedback-review') {
    return role === 'approver' ? 'short' : 'long';
  }
  if (role === 'approver' || role === 'super_admin') return 'short';
  if (hasAnyPermission(currentUser, ['approve_final_hiring']) && !hasAnyPermission(currentUser, ['review_feedback'])) {
    return 'short';
  }
  return hasAnyPermission(currentUser, ['review_feedback']) ? 'long' : 'short';
}

function formatTs(ts) {
  if (!ts) return '—';
  const norm = String(ts).includes('T') ? ts : `${ts}Z`.replace(' ', 'T');
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

export default function ConsolidatedCandidateFeedbackPanel({
  candidateId,
  consolidatedFeedback = null,
  currentUser = null,
  surface = 'final-review',
  defaultViewMode = null,
  onViewModeChange = null,
  compactHeader = false
}) {
  const initialMode = defaultViewMode || getDefaultFeedbackViewMode(currentUser, surface);
  const [viewMode, setViewMode] = useState(initialMode);
  const [data, setData] = useState(consolidatedFeedback);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [expandedRoundIds, setExpandedRoundIds] = useState({});

  const userIdKey = currentUser?.id || '';
  const userRoleKey = currentUser?.role || '';

  useEffect(() => {
    setViewMode(defaultViewMode || getDefaultFeedbackViewMode(currentUser, surface));
  }, [candidateId, surface, defaultViewMode, userIdKey, userRoleKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectViewMode = (mode) => {
    setViewMode(mode);
    if (onViewModeChange) onViewModeChange(mode);
  };

  const loadData = useCallback(async () => {
    if (!candidateId) return;
    setLoading(true);
    setError('');
    try {
      const res = await getCandidateConsolidatedFeedback(candidateId);
      setData(res);
    } catch (err) {
      setError(err?.message || 'Unable to load consolidated candidate feedback.');
    } finally {
      setLoading(false);
    }
  }, [candidateId]);

  useEffect(() => {
    if (consolidatedFeedback) {
      setData(consolidatedFeedback);
      setError('');
      return;
    }
    if (candidateId) {
      loadData();
    }
  }, [consolidatedFeedback, candidateId, loadData]);

  useEffect(() => {
    const rounds = data?.long_view?.rounds || [];
    if (rounds.length > 0) {
      const initMap = {};
      rounds.forEach((rd, idx) => {
        initMap[rd.round_id] = idx === 0 || (rd.submissions || []).length > 0;
      });
      setExpandedRoundIds(initMap);
    }
  }, [data?.overview?.candidate_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleRound = (rid) => {
    setExpandedRoundIds((prev) => ({ ...prev, [rid]: !prev[rid] }));
  };

  const setAllRounds = (expanded) => {
    const next = {};
    (data?.long_view?.rounds || []).forEach((rd) => {
      next[rd.round_id] = expanded;
    });
    setExpandedRoundIds(next);
  };

  if (loading && !data) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 p-8 flex items-center justify-center gap-2 text-xs text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
        Loading consolidated candidate feedback...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div role="alert" className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
        {error}
      </div>
    );
  }

  if (!data) return null;

  const ov = data.overview || {};
  const sv = data.short_view || {};
  const lv = data.long_view || {};
  const comp = data.comparison || {};
  const rounds = lv.rounds || [];
  const techAssess = sv.technical_assessment || {};
  const commAssess = sv.communication_assessment || {};
  const psAssess = sv.problem_solving_assessment || {};
  const finalRec = sv.final_recommendation || {};
  const traj = comp.improvement_between_rounds || {};

  return (
    <div className="space-y-4 text-xs" data-testid="consolidated-feedback-panel">
      {/* Section 1: Candidate Feedback Overview + Section 4: Instant View Switcher */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className={`${compactHeader ? 'text-sm' : 'text-base'} font-bold text-slate-900`}>
                Consolidated Candidate Feedback — {ov.candidate_name}
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                {ov.current_hiring_status || 'In Progress'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {ov.job_title || 'Role'}{ov.department ? ` · ${ov.department}` : ''} · Workflow: <strong>{ov.workflow_name || 'Not Assigned'}</strong>
            </p>
          </div>

          <div
            className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 shrink-0"
            role="group"
            aria-label="Consolidated Feedback View Mode"
          >
            <button
              type="button"
              data-testid="feedback-view-short"
              aria-pressed={viewMode === 'short'}
              onClick={() => selectViewMode('short')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                viewMode === 'short'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Short View
            </button>
            <button
              type="button"
              data-testid="feedback-view-long"
              aria-pressed={viewMode === 'long'}
              onClick={() => selectViewMode('long')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                viewMode === 'long'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              Long View
            </button>
          </div>
        </div>

        {/* Overview KPI Grid (Section 1) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Completed Rounds</div>
            <div className="text-sm font-bold text-slate-900 mt-0.5">
              {ov.completed_interview_rounds ?? 0} / {ov.total_rounds ?? 0}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Pending Rounds</div>
            <div className="text-sm font-bold text-amber-800 mt-0.5">{ov.pending_interview_rounds ?? 0}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Submitted Feedback</div>
            <div className="text-sm font-bold text-emerald-700 mt-0.5">{ov.total_submitted_feedback ?? 0}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Pending Feedback</div>
            <div className="text-sm font-bold text-amber-700 mt-0.5">{ov.pending_feedback ?? 0}</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[10px] font-semibold uppercase text-slate-500">Approval Status</div>
            <div className="text-[11px] font-bold text-slate-900 mt-0.5">
              {ov.approval_status?.round_approval_status || 'Pending'}
              {ov.approval_status?.final_approval_status && ov.approval_status.final_approval_status !== 'Not Required'
                ? ` · Final: ${ov.approval_status.final_approval_status}`
                : ''}
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-blue-50/70 border border-blue-200">
            <div className="text-[10px] font-semibold uppercase text-blue-700">Overall Recommendation</div>
            <div className="text-[11px] font-bold text-blue-900 mt-0.5">
              {ov.overall_recommendation || 'Pending'}
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 2: SHORT VIEW (Management Summary) */}
      {viewMode === 'short' && (
        <div className="space-y-4" data-testid="consolidated-short-view">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  Short View — Management Summary ({sv.candidate_name} · {sv.job_title})
                </h4>
                <p className="text-[11px] text-slate-600 mt-1">{sv.overall_performance_summary}</p>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                <Sparkles className="w-3 h-3" />
                {sv.assistant_summary_label || 'Assistant-Generated Summary (Advisory Only — Not an Interviewer Decision)'}
              </span>
            </div>

            {/* Assessment Snapshot */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Technical Assessment</span>
                  <span className="font-bold text-blue-700">
                    {techAssess.average_rating != null ? `${techAssess.average_rating} / 5` : '—'}
                  </span>
                </div>
                {techAssess.weighted_score_avg != null && (
                  <p className="text-[11px] text-slate-600">Avg Weighted Score: <strong>{techAssess.weighted_score_avg}/100</strong></p>
                )}
                {(techAssess.observations || []).slice(0, 2).map((o, idx) => (
                  <p key={idx} className="text-[11px] text-slate-600">
                    <strong>{o.round_name} ({o.interviewer_name}):</strong> {o.text}
                  </p>
                ))}
                {!techAssess.observations?.length && <p className="text-[11px] text-slate-400 italic">No technical observations yet.</p>}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Communication Assessment</span>
                  <span className="font-bold text-blue-700">
                    {commAssess.average_rating != null ? `${commAssess.average_rating} / 5` : '—'}
                  </span>
                </div>
                {(commAssess.observations || []).slice(0, 2).map((o, idx) => (
                  <p key={idx} className="text-[11px] text-slate-600">
                    <strong>{o.round_name} ({o.interviewer_name}):</strong> {o.text}
                  </p>
                ))}
                {!commAssess.observations?.length && <p className="text-[11px] text-slate-400 italic">No communication notes yet.</p>}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-800">Problem-Solving &amp; Core</span>
                  <span className="font-bold text-blue-700">
                    {psAssess.average_rating != null ? `${psAssess.average_rating} / 5` : '—'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">
                  Relevant Experience Avg: <strong>{psAssess.experience_rating != null ? `${psAssess.experience_rating}/5` : '—'}</strong>
                </p>
                <p className="text-[11px] text-slate-600">
                  Professionalism Avg: <strong>{psAssess.professionalism_rating != null ? `${psAssess.professionalism_rating}/5` : '—'}</strong>
                </p>
              </div>
            </div>

            {/* Strengths & Weaknesses */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1.5">
                <p className="font-bold text-emerald-900">Key Strengths</p>
                {(sv.key_strengths || []).length > 0 ? (
                  sv.key_strengths.map((s, idx) => (
                    <p key={idx} className="text-[11px] text-emerald-900">
                      • <strong>{s.round_name} ({s.interviewer}):</strong> {s.text}
                    </p>
                  ))
                ) : (
                  <p className="text-[11px] text-slate-500 italic">No strengths recorded in submitted feedback yet.</p>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-amber-50/60 border border-amber-200 space-y-1.5">
                <p className="font-bold text-amber-900">Key Weaknesses / Skill Gaps &amp; Concerns</p>
                {(sv.key_weaknesses || []).map((w, idx) => (
                  <p key={idx} className="text-[11px] text-amber-900">
                    • {w.text} {w.count > 1 ? `(${w.count}x)` : ''}
                  </p>
                ))}
                {(sv.important_concerns || []).map((c, idx) => (
                  <p key={`ic-${idx}`} className="text-[11px] text-rose-800">
                    ! <strong>{c.round_name} ({c.interviewer}):</strong> {c.text}
                  </p>
                ))}
                {!sv.key_weaknesses?.length && !sv.important_concerns?.length && (
                  <p className="text-[11px] text-slate-500 italic">No weaknesses or concerns raised in submitted feedback.</p>
                )}
              </div>
            </div>

            {/* Round-Wise Decisions & Interviewer Recommendations */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl border border-slate-200 space-y-2">
                <p className="font-bold text-slate-900">Round-Wise Decisions &amp; Approval Status</p>
                {(sv.round_wise_decisions || []).length === 0 ? (
                  <p className="text-[11px] text-slate-400 italic">No interview rounds scheduled.</p>
                ) : (
                  <div className="space-y-1.5">
                    {sv.round_wise_decisions.map((rw) => (
                      <div key={rw.round_id} className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-800">R{rw.sequence_order}: {rw.round_name}</span>
                          <span className="text-[11px] text-slate-500 ml-1.5">
                            ({rw.submitted_count}/{rw.expected_count} fb · {rw.avg_overall_rating != null ? `${rw.avg_overall_rating}/5` : 'Pending'})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(rw.decisions || []).map((dec, di) => (
                            <span key={di} className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getDecisionBadge(dec).className}`}>
                              {dec}
                            </span>
                          ))}
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getApprovalStatusBadge(rw.approval_status).className}`}>
                            {rw.approval_status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl border border-slate-200 space-y-2">
                <p className="font-bold text-slate-900">Interviewer Recommendations &amp; Final Advisory Signal</p>
                {(sv.interviewer_recommendations || []).length === 0 ? (
                  <p className="text-[11px] text-slate-400 italic">No interviewer recommendations submitted yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {sv.interviewer_recommendations.map((ir, idx) => (
                      <div key={idx} className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-800">
                          <strong>{ir.interviewer_name}</strong> ({ir.round_name})
                        </span>
                        <span className="text-[11px] font-semibold text-slate-900">
                          {ir.decision || '—'}{ir.recommended_next_steps ? ` · ${ir.recommended_next_steps}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200 text-[11px] text-blue-900">
                  <div>
                    <strong>Final Recommendation (Advisory):</strong> {finalRec.advisory_signal || 'Pending'}
                    {finalRec.human_final_decision ? ` · Confirmed Human Decision: ${finalRec.human_final_decision}` : ''}
                  </div>
                  <div className="text-[10px] text-blue-700 mt-0.5">{finalRec.disclaimer}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: LONG VIEW (Detailed Evaluation with Expand / Collapse Rounds) */}
      {viewMode === 'long' && (
        <div className="space-y-3" data-testid="consolidated-long-view">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <div>
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                Long View — Detailed Round-by-Round Evaluation
              </h4>
              <p className="text-[11px] text-slate-500">
                {lv.read_only_note || 'Original submitted feedback is read-only and preserved verbatim.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAllRounds(true)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200 text-[11px]"
              >
                Expand All
              </button>
              <button
                type="button"
                onClick={() => setAllRounds(false)}
                className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200 text-[11px]"
              >
                Collapse All
              </button>
            </div>
          </div>

          {rounds.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-slate-500">
              No interview rounds found for this candidate.
            </div>
          ) : (
            rounds.map((rd) => {
              const isOpen = Boolean(expandedRoundIds[rd.round_id]);
              return (
                <div key={rd.round_id} className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleRound(rd.round_id)}
                    aria-expanded={isOpen}
                    className="w-full px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 hover:bg-slate-100/70 text-left border-b border-slate-100"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isOpen ? (
                        <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-slate-900">
                          Round {rd.sequence_order}: {rd.round_name} ({rd.interview_type})
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Date: {rd.interview_date || 'Schedule Pending'}
                          {rd.start_time ? ` · ${rd.start_time}` : ''} · Panel: {(rd.interviewers || []).map((i) => i.interviewer_name).join(', ') || 'Unassigned'}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-700">
                        {rd.status}
                      </span>
                      {rd.approval_status && (
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getApprovalStatusBadge(rd.approval_status).className}`}>
                          Approval: {rd.approval_status}
                        </span>
                      )}
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                        {(rd.submissions || []).length} Feedback(s)
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="p-5 space-y-4">
                      {(rd.submissions || []).length === 0 ? (
                        <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-amber-900">
                          No submitted feedback yet for this round ({rd.pending_feedback_count || 0} pending submission(s)).
                        </div>
                      ) : (
                        rd.submissions.map((sub) => {
                          const stB = getFeedbackStatusBadge(sub.status);
                          const decB = getDecisionBadge(sub.decision);
                          return (
                            <div key={sub.feedback_id} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                                <div>
                                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                                    <ClipboardCheck className="w-3.5 h-3.5 text-blue-600" />
                                    {sub.interviewer_name}
                                  </div>
                                  <div className="text-[11px] text-slate-500">
                                    Submitted: {formatTs(sub.resubmitted_at || sub.submitted_at)}
                                    {sub.recommended_next_steps ? ` · Recommendation: ${sub.recommended_next_steps}` : ''}
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${stB.className}`}>
                                    {stB.label}
                                  </span>
                                  {sub.decision && (
                                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${decB.className}`}>
                                      Round Decision: {decB.label}
                                    </span>
                                  )}
                                  {sub.calculated_score != null && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-800">
                                      Score: {sub.calculated_score}/100
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* All Ratings */}
                              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                                {[
                                  ['Overall', sub.overall_rating],
                                  ['Technical', sub.technical_rating],
                                  ['Communication', sub.communication_rating],
                                  ['Problem-Solving', sub.problem_solving_rating],
                                  ['Experience', sub.experience_rating],
                                  ['Professionalism', sub.professionalism_rating]
                                ].map(([lbl, val]) => (
                                  <div key={lbl} className="p-2 rounded-lg bg-white border border-slate-200">
                                    <div className="text-[10px] text-slate-400 font-semibold uppercase">{lbl}</div>
                                    <div className="font-bold text-slate-900">
                                      {val ? `${val}/5 (${RATING_LABEL_MAP[val] || ''})` : '—'}
                                    </div>
                                  </div>
                                ))}
                              </div>

                              {Array.isArray(sub.skill_evaluations) && sub.skill_evaluations.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {sub.skill_evaluations.map((sk) => (
                                    <span key={sk.skill_name} className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-700">
                                      <strong>{sk.skill_name}:</strong> {sk.rating ? `${sk.rating}/5` : 'Rated'}
                                      {sk.observation ? ` — ${sk.observation}` : ''}
                                    </span>
                                  ))}
                                </div>
                              )}

                              {/* Narrative Fields (Questions, Candidate Answers, Observations, Strengths, Weaknesses, Concerns) */}
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                                {[
                                  ['Strengths', sub.key_strengths],
                                  ['Weaknesses / Improvement Areas', sub.areas_of_improvement],
                                  ['Technical Observations', sub.technical_observations],
                                  ['Communication Observations', sub.communication_observations],
                                  ['Experience Observations', sub.experience_observations],
                                  ['Concerns / Risk Factors', sub.concerns_risks],
                                  ['Questions Asked', sub.questions_asked],
                                  ['Candidate Answers', sub.candidate_responses],
                                  ['Additional Comments', sub.additional_comments],
                                  ['Interviewer Recommendation', sub.recommended_next_steps]
                                ]
                                  .filter(([, text]) => String(text || '').trim())
                                  .map(([lbl, text]) => (
                                    <div key={lbl} className="p-2.5 rounded-lg bg-white border border-slate-100">
                                      <div className="font-semibold text-slate-800">{lbl}</div>
                                      <div className="text-slate-600 whitespace-pre-line mt-0.5">{text}</div>
                                    </div>
                                  ))}
                              </div>
                            </div>
                          );
                        })
                      )}

                      {/* Approval Comments (subject to permissions) */}
                      {!rd.approver_comments_restricted && Array.isArray(rd.approver_comments) && rd.approver_comments.length > 0 && (
                        <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-1">
                          <p className="font-bold text-indigo-900 flex items-center gap-1.5">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Approval Comments
                          </p>
                          {rd.approver_comments.map((ac, idx) => (
                            <p key={idx} className="text-[11px] text-indigo-900">
                              <strong>{ac.approver_name}</strong> ({ac.action}, {formatTs(ac.created_at)}): {ac.comment || ac.reason}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* SECTION 5: Cross-Round Feedback Comparison */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3" data-testid="consolidated-feedback-comparison">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <TrendingUp className="w-4 h-4 text-blue-600" />
            Cross-Round Feedback Comparison &amp; Trajectory
          </h4>
          <span className="text-[11px] font-medium text-slate-500">
            {comp.attribution_note || 'Original observations are shown with interviewer attribution.'}
          </span>
        </div>

        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-slate-700">Improvement Between Rounds:</span>{' '}
            <strong className="text-slate-900">{traj.trend_summary || 'Single/Pending round data'}</strong>
          </div>
          {(traj.trajectory || []).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {traj.trajectory.map((pt) => (
                <span key={pt.round_id} className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] text-slate-700">
                  R{pt.sequence_order} ({pt.round_name}): <strong>{pt.avg_overall_rating}/5</strong>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-[11px]">
          <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-1">
            <p className="font-bold text-emerald-900 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> Consistent Strengths
            </p>
            {(comp.consistent_strengths || []).length ? (
              comp.consistent_strengths.slice(0, 4).map((cs, i) => (
                <p key={i} className="text-emerald-900">
                  • {cs.text} ({(cs.interviewers || []).join(', ')})
                </p>
              ))
            ) : (
              <p className="text-slate-500 italic">No repeated strengths recorded yet.</p>
            )}
          </div>

          <div className="p-3 rounded-xl bg-amber-50/50 border border-amber-200 space-y-1">
            <p className="font-bold text-amber-900 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> Repeated Skill Gaps
            </p>
            {(comp.repeated_skill_gaps || []).length ? (
              comp.repeated_skill_gaps.slice(0, 4).map((rg, i) => (
                <p key={i} className="text-amber-900">
                  • {rg.text} {rg.count > 1 ? `(${rg.count}x)` : ''}
                </p>
              ))
            ) : (
              <p className="text-slate-500 italic">No repeated skill gaps detected.</p>
            )}
          </div>

          <div className="p-3 rounded-xl bg-rose-50/50 border border-rose-200 space-y-1">
            <p className="font-bold text-rose-900 flex items-center gap-1">
              <Users className="w-3.5 h-3.5" /> Conflicting Observations
            </p>
            {(comp.conflicting_observations || []).length ? (
              comp.conflicting_observations.map((cf, i) => (
                <p key={i} className="text-rose-900">
                  • <strong>{cf.round_name}:</strong> {cf.details}
                </p>
              ))
            ) : (
              <p className="text-slate-500 italic">No conflicting panel observations detected.</p>
            )}
          </div>

          <div className="p-3 rounded-xl bg-blue-50/50 border border-blue-200 space-y-1">
            <p className="font-bold text-blue-900 flex items-center gap-1">
              <FileText className="w-3.5 h-3.5" /> Further Assessment Areas
            </p>
            {(comp.areas_requiring_further_assessment || []).length ? (
              comp.areas_requiring_further_assessment.slice(0, 4).map((fa, i) => (
                <p key={i} className="text-blue-900">• {fa}</p>
              ))
            ) : (
              <p className="text-slate-500 italic">All rounds and feedback areas addressed.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
