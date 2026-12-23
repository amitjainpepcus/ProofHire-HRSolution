import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  TrendingUp,
  Users,
  CalendarClock,
  Award,
  Clock,
  X,
  Info,
  RotateCcw
} from 'lucide-react';
import {
  getRecruitmentAnalytics,
  getFunnelStageCandidates,
  getExecutiveDashboard
} from '../services/api';

function MetricMiniBar({ title, items = [], color = '#2563eb' }) {
  const maxVal = Math.max(1, ...items.map((x) => Number(x.count || 0)));
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
      <h4 className="text-xs font-bold text-slate-900">{title}</h4>
      {items.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-400">No data recorded yet.</div>
      ) : (
        <div className="space-y-2">
          {items.map((x) => (
            <div key={x.label} className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-slate-700 font-medium truncate pr-2">{x.label}</span>
                <strong className="text-slate-900">{x.count}</strong>
              </div>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${x.count > 0 ? Math.max(5, Math.round((x.count / maxVal) * 100)) : 0}%`,
                    backgroundColor: color
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function RecruitmentAnalyticsScreen({
  onViewCandidate = null,
  assistantDraft = null
}) {
  const [data, setData] = useState(null);
  const [filterOpts, setFilterOpts] = useState({ jobs: [], departments: [] });
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({
    start_date: '',
    end_date: '',
    job_master_id: '',
    department: '',
    round_name: ''
  });

  const [drillStage, setDrillStage] = useState(null);
  const [drillCandidates, setDrillCandidates] = useState([]);
  const [loadingDrill, setLoadingDrill] = useState(false);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const [anRes, dashRes] = await Promise.all([
        getRecruitmentAnalytics(filters),
        getExecutiveDashboard({})
      ]);
      setData(anRes);
      if (dashRes?.filter_options) setFilterOpts(dashRes.filter_options);
    } catch (e) {
      toast.error(e.message || 'Failed to load recruitment analytics.');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) return;
    const d = assistantDraft.data;
    setFilters((prev) => ({
      ...prev,
      job_master_id: d.job_master_id ? String(d.job_master_id) : prev.job_master_id,
      start_date: d.start_date || prev.start_date,
      end_date: d.end_date || prev.end_date
    }));
  }, [assistantDraft]);

  const handleOpenStage = async (stage) => {
    setDrillStage(stage);
    setLoadingDrill(true);
    try {
      const res = await getFunnelStageCandidates(stage.stage_key, filters);
      setDrillCandidates(res.candidates || []);
    } catch (e) {
      toast.error(e.message || 'Failed to load stage candidates.');
    } finally {
      setLoadingDrill(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6">
        <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
          Calculating real-time recruitment funnel and interview analytics...
        </div>
      </div>
    );
  }

  const funnel = data?.funnel || [];
  const iv = data?.interview_analytics || {};
  const hp = data?.hiring_performance || {};
  const maxFunnel = Math.max(1, ...funnel.map((s) => s.count));

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Job Filter</label>
          <select
            value={filters.job_master_id}
            onChange={(e) => setFilters((p) => ({ ...p, job_master_id: e.target.value }))}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
          >
            <option value="">All Jobs</option>
            {(filterOpts.jobs || []).map((j) => (
              <option key={j.id} value={j.id}>{j.job_title}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Department</label>
          <select
            value={filters.department}
            onChange={(e) => setFilters((p) => ({ ...p, department: e.target.value }))}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
          >
            <option value="">All Departments</option>
            {(filterOpts.departments || []).map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">From Date</label>
          <input
            type="date"
            value={filters.start_date}
            onChange={(e) => setFilters((p) => ({ ...p, start_date: e.target.value }))}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">To Date</label>
          <input
            type="date"
            value={filters.end_date}
            onChange={(e) => setFilters((p) => ({ ...p, end_date: e.target.value }))}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
          />
        </div>
        <button
          type="button"
          onClick={() => setFilters({ start_date: '', end_date: '', job_master_id: '', department: '', round_name: '' })}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Clear Filters
        </button>
      </div>

      {/* Section 3: 8-Stage Recruitment Funnel */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900">Recruitment Funnel (Click Any Stage to Inspect Candidates)</h3>
          </div>
          <div className="text-[11px] text-slate-500 inline-flex items-center gap-1">
            <Info className="w-3.5 h-3.5 text-slate-400" />
            {data?.counting_methodology}
          </div>
        </div>

        <div className="space-y-2.5">
          {funnel.map((st) => {
            const wPct = st.count > 0 ? Math.max(8, Math.round((st.count / maxFunnel) * 100)) : 0;
            return (
              <button
                key={st.stage_key}
                type="button"
                onClick={() => handleOpenStage(st)}
                className="w-full text-left p-2.5 rounded-xl border border-slate-200/80 hover:border-blue-300 hover:bg-blue-50/30 transition-all"
              >
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-slate-900">{st.label}</span>
                  <div className="flex items-center gap-2">
                    {st.conversion_from_prev_pct !== null && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600">
                        {st.conversion_from_prev_pct}% from prev
                      </span>
                    )}
                    <span className="font-bold text-blue-700">{st.count} candidates</span>
                  </div>
                </div>
                <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full rounded-full bg-blue-600" style={{ width: `${wPct}%` }} />
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Section 4: Interview Analytics */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-blue-600" />
          <h3 className="text-sm font-bold text-slate-900">Interview Analytics</h3>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {[
            { label: 'Total Scheduled', val: iv.total_scheduled ?? 0 },
            { label: 'Completed', val: iv.completed ?? 0 },
            { label: 'Upcoming', val: iv.upcoming ?? 0 },
            { label: 'Cancelled / Rescheduled', val: `${iv.cancelled ?? 0} / ${iv.rescheduled ?? 0}` },
            { label: 'Pending Feedback / Approvals', val: `${iv.pending_feedback ?? 0} / ${iv.pending_approvals ?? 0}` },
            { label: 'Completion Rate', val: iv.completion_rate_pct !== null && iv.completion_rate_pct !== undefined ? `${iv.completion_rate_pct}%` : 'N/A' },
            { label: 'Average Interview Rating', val: iv.average_rating !== null && iv.average_rating !== undefined ? `${iv.average_rating} / 5` : 'No ratings yet' },
            { label: 'Avg Duration', val: iv.average_duration_minutes !== null && iv.average_duration_minutes !== undefined ? `${iv.average_duration_minutes} min` : 'N/A' }
          ].map((m) => (
            <div key={m.label} className="bg-white rounded-xl border border-slate-200 p-3.5">
              <div className="text-lg font-bold text-slate-900">{m.val}</div>
              <div className="text-[11px] font-semibold text-slate-500 mt-0.5">{m.label}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <MetricMiniBar title="Interviews by Round" items={iv.interviews_by_round || []} color="#2563eb" />
          <MetricMiniBar title="Interviews by Job" items={iv.interviews_by_job || []} color="#4f46e5" />
          <MetricMiniBar title="Interview Decisions" items={iv.interview_decisions || []} color="#059669" />
          <MetricMiniBar title="Feedback Submission Status" items={iv.feedback_submission_status || []} color="#d97706" />
        </div>

        {/* Interviewer Workload Table (Explicitly NOT ranked by scores/pass rates) */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-blue-600" />
              Interviewer Workload (Alphabetical — Not Ranked by Pass Rate or Score)
            </h4>
          </div>
          {(iv.interviewer_workload || []).length === 0 ? (
            <p className="text-xs text-slate-400 py-4">No interviewer round assignments match active filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-[10px] uppercase text-slate-500">
                    <th className="py-2 px-3">Interviewer</th>
                    <th className="py-2 px-3">Assigned Rounds</th>
                    <th className="py-2 px-3">Completed Rounds</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {iv.interviewer_workload.map((w) => (
                    <tr key={w.interviewer_user_id}>
                      <td className="py-2 px-3 font-semibold text-slate-800">{w.interviewer_name}</td>
                      <td className="py-2 px-3">{w.assigned_rounds}</td>
                      <td className="py-2 px-3">{w.completed_rounds}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Section 5: Hiring Performance Analytics */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Award className="w-4 h-4 text-emerald-600" />
            <h3 className="text-sm font-bold text-slate-900">Hiring Performance Analytics</h3>
          </div>
          <span className="text-[11px] text-slate-500">{hp.stage_note}</span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
          {[
            { label: 'Selected (Final Review)', val: hp.total_selected ?? 0 },
            { label: 'Rejected', val: hp.total_rejected ?? 0 },
            { label: 'Talent Pool', val: hp.talent_pool ?? 0 },
            { label: 'On Hold', val: hp.on_hold ?? 0 },
            { label: 'Hired / Joined', val: 'Not tracked' },
            { label: 'Avg Days to Shortlist', val: hp.avg_days_to_shortlist !== null && hp.avg_days_to_shortlist !== undefined ? `${hp.avg_days_to_shortlist}d` : 'N/A' },
            { label: 'Avg Days to Final Decision', val: hp.avg_days_to_final_decision !== null && hp.avg_days_to_final_decision !== undefined ? `${hp.avg_days_to_final_decision}d` : 'N/A' }
          ].map((c) => (
            <div key={c.label} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-base font-bold text-slate-900">{c.val}</div>
              <div className="text-[11px] text-slate-600 font-medium mt-0.5 inline-flex items-center gap-1">
                <Clock className="w-3 h-3 text-slate-400" />
                {c.label}
              </div>
            </div>
          ))}
        </div>

        {/* Job-wise Hiring Progress */}
        {(hp.job_wise_progress || []).length > 0 && (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                  <th className="py-2.5 px-4">Job Title</th>
                  <th className="py-2.5 px-4">Department</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Applications</th>
                  <th className="py-2.5 px-4">Shortlisted</th>
                  <th className="py-2.5 px-4">Selected</th>
                  <th className="py-2.5 px-4">Rejected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hp.job_wise_progress.map((jp) => (
                  <tr key={jp.job_master_id}>
                    <td className="py-2.5 px-4 font-semibold text-slate-900">{jp.job_title}</td>
                    <td className="py-2.5 px-4 text-slate-600">{jp.department || '—'}</td>
                    <td className="py-2.5 px-4">{jp.job_status}</td>
                    <td className="py-2.5 px-4 font-semibold">{jp.applications}</td>
                    <td className="py-2.5 px-4">{jp.shortlisted}</td>
                    <td className="py-2.5 px-4 text-emerald-700 font-bold">{jp.selected}</td>
                    <td className="py-2.5 px-4 text-rose-700">{jp.rejected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Funnel Drilldown Modal */}
      {drillStage && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{drillStage.label} ({drillStage.count})</h3>
                <p className="text-[11px] text-slate-500">Actual candidates matching this workflow stage</p>
              </div>
              <button type="button" onClick={() => setDrillStage(null)} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-y-auto divide-y divide-slate-100 text-xs">
              {loadingDrill ? (
                <div className="py-8 text-center text-slate-500">Loading candidates...</div>
              ) : drillCandidates.length === 0 ? (
                <div className="py-8 text-center text-slate-400">No candidates in this stage.</div>
              ) : (
                drillCandidates.map((c) => (
                  <div key={c.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{c.name}</div>
                      <div className="text-[11px] text-slate-500">{c.job?.title || 'Target Role'} • Fit: {c.fitScore}%</div>
                    </div>
                    {onViewCandidate && (
                      <button
                        type="button"
                        onClick={() => {
                          setDrillStage(null);
                          onViewCandidate(c.id);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold"
                      >
                        View Candidate
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
