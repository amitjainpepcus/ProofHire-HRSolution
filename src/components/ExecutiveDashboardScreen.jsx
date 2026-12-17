import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  LayoutDashboard,
  Briefcase,
  Users,
  CheckCircle2,
  XCircle,
  Clock,
  BookmarkCheck,
  CalendarClock,
  ShieldCheck,
  Search,
  RefreshCw,
  ArrowUpRight,
  RotateCcw
} from 'lucide-react';
import { getExecutiveDashboard } from '../services/api';

function HorizontalBarChart({ title, data = [], emptyText = 'No records match these filters.', color = '#2563eb' }) {
  const maxVal = Math.max(1, ...data.map((d) => Number(d.count || 0)));
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
      <h3 className="text-xs font-bold text-slate-900">{title}</h3>
      {data.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">{emptyText}</div>
      ) : (
        <div className="space-y-2.5">
          {data.map((item) => {
            const cnt = Number(item.count || 0);
            const pct = Math.max(4, Math.round((cnt / maxVal) * 100));
            return (
              <div key={item.label || item.date} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-slate-700 truncate pr-2">{item.label || item.date}</span>
                  <span className="font-bold text-slate-900">{cnt}</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${cnt > 0 ? pct : 0}%`, backgroundColor: color }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MiniTimeSeriesChart({ title, data = [] }) {
  const maxVal = Math.max(1, ...data.map((d) => Number(d.count || 0)));
  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
      <h3 className="text-xs font-bold text-slate-900">{title}</h3>
      {data.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-400">No candidate uploads recorded for this period.</div>
      ) : (
        <div className="flex items-end gap-1.5 h-36 pt-4 overflow-x-auto">
          {data.map((pt) => {
            const hPct = Math.max(10, Math.round((Number(pt.count || 0) / maxVal) * 100));
            return (
              <div key={pt.date} className="flex flex-col items-center justify-end flex-1 min-w-[24px] h-full gap-1">
                <span className="text-[10px] font-bold text-slate-700">{pt.count}</span>
                <div
                  className="w-full max-w-[26px] rounded-t-md bg-blue-600/85"
                  style={{ height: `${hPct}%` }}
                  title={`${pt.date}: ${pt.count}`}
                />
                <span className="text-[9px] text-slate-400 truncate max-w-[38px]">{pt.date.slice(5)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const KPI_ORDER = [
  { key: 'total_jobs', icon: Briefcase, tone: 'text-slate-700 bg-slate-100' },
  { key: 'active_jobs', icon: CheckCircle2, tone: 'text-emerald-700 bg-emerald-50' },
  { key: 'total_candidates', icon: Users, tone: 'text-blue-700 bg-blue-50' },
  { key: 'new_candidates', icon: Users, tone: 'text-indigo-700 bg-indigo-50' },
  { key: 'shortlisted_candidates', icon: BookmarkCheck, tone: 'text-emerald-700 bg-emerald-50' },
  { key: 'candidates_in_interview', icon: CalendarClock, tone: 'text-amber-700 bg-amber-50' },
  { key: 'pending_approvals', icon: Clock, tone: 'text-rose-700 bg-rose-50' },
  { key: 'selected_candidates', icon: ShieldCheck, tone: 'text-emerald-700 bg-emerald-50' },
  { key: 'rejected_candidates', icon: XCircle, tone: 'text-rose-700 bg-rose-50' },
  { key: 'open_positions', icon: Briefcase, tone: 'text-blue-700 bg-blue-50' }
];

export default function ExecutiveDashboardScreen({ onNavigateScreen = null }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({
    start_date: '',
    end_date: '',
    job_master_id: '',
    department: '',
    q: ''
  });

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getExecutiveDashboard(filters);
      setData(res);
    } catch (e) {
      toast.error(e.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const clearFilters = () => {
    setFilters({ start_date: '', end_date: '', job_master_id: '', department: '', q: '' });
  };

  if (loading && !data) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 rounded-2xl bg-slate-200/70 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  // Approver Scoped View (Assigned Approvals & Own Approval History only)
  if (data?.role_scope === 'approver') {
    const kpis = data.kpis || {};
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-600/10 text-amber-700 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">My Approval Dashboard</h2>
              <p className="text-xs text-slate-500">
                Scoped overview of interview feedback approvals assigned to you and your approval history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: 'Assigned Approvals', val: kpis.assigned_approvals || 0 },
            { label: 'Pending My Decision', val: kpis.pending_approvals || 0 },
            { label: 'Approved by Me', val: kpis.approved_by_me || 0 },
            { label: 'Rejected / Hold / Changes', val: kpis.rejected_or_hold || 0 }
          ].map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={() => onNavigateScreen && onNavigateScreen('approvals')}
              className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-blue-300 transition-colors"
            >
              <div className="text-2xl font-bold text-slate-900">{c.val}</div>
              <div className="text-xs font-semibold text-slate-600 mt-1">{c.label}</div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h3 className="text-xs font-bold text-slate-900">Assigned Approval Requests</h3>
            {(data.pending_list || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-4">No pending approvals assigned to you right now.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {data.pending_list.map((r) => (
                  <div key={r.assignment_id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{r.candidate_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {r.job_title} • {r.round_name} ({r.interviewer_decision || 'Feedback'})
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigateScreen && onNavigateScreen('approvals')}
                      className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold"
                    >
                      Review Approval
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h3 className="text-xs font-bold text-slate-900">My Recent Approval History</h3>
            {(data.recent_history || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-4">No approval decisions recorded by you yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {data.recent_history.map((h) => (
                  <div key={h.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{h.candidate_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {h.job_title} • {h.round_name} — <strong>{h.decision_status}</strong>
                      </div>
                    </div>
                    <span className="text-[11px] text-slate-500">{(h.decided_at || '').slice(0, 10)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Interviewer Scoped View (Section 11)
  if (data?.role_scope === 'interviewer') {
    const kpis = data.kpis || {};
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
              <LayoutDashboard className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">My Interview Dashboard</h2>
              <p className="text-xs text-slate-500">
                Scoped overview of your assigned, upcoming, completed, and pending-feedback interviews.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={loadDashboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { label: 'My Assigned Interviews', val: kpis.my_assigned_interviews || 0 },
            { label: 'Upcoming Interviews', val: kpis.upcoming_interviews || 0 },
            { label: 'Pending Feedback', val: kpis.pending_feedback || 0 },
            { label: 'Completed Interviews', val: kpis.completed_interviews || 0 }
          ].map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={() => onNavigateScreen && onNavigateScreen('my-interviews')}
              className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-blue-300 transition-colors"
            >
              <div className="text-2xl font-bold text-slate-900">{c.val}</div>
              <div className="text-xs font-semibold text-slate-600 mt-1">{c.label}</div>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h3 className="text-xs font-bold text-slate-900">Upcoming Assigned Interviews</h3>
            {(data.upcoming_list || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-4">No upcoming interviews scheduled.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {data.upcoming_list.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{r.candidate_name}</div>
                      <div className="text-[11px] text-slate-500">{r.job_title} • {r.round_name}</div>
                    </div>
                    <span className="text-[11px] font-semibold text-blue-700">{r.interview_date} {r.start_time}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
            <h3 className="text-xs font-bold text-slate-900">Pending Feedback Submissions</h3>
            {(data.pending_feedback_list || []).length === 0 ? (
              <p className="text-xs text-slate-400 py-4">All completed interviews have submitted feedback.</p>
            ) : (
              <div className="divide-y divide-slate-100 text-xs">
                {data.pending_feedback_list.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{r.candidate_name}</div>
                      <div className="text-[11px] text-slate-500">{r.round_name} ({r.job_title})</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigateScreen && onNavigateScreen('my-interviews')}
                      className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold"
                    >
                      Submit Feedback
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const kpis = data?.kpis || {};
  const charts = data?.charts || {};
  const filterOpts = data?.filter_options || { jobs: [], departments: [] };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      {/* Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
        <div className="lg:col-span-2">
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Search Candidates / Jobs</label>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={filters.q}
              onChange={(e) => setFilters((p) => ({ ...p, q: e.target.value }))}
              placeholder="Name, email, or role..."
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Job Filter</label>
          <select
            value={filters.job_master_id}
            onChange={(e) => setFilters((p) => ({ ...p, job_master_id: e.target.value }))}
            aria-label="Dashboard Job Filter"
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
            aria-label="Dashboard Department Filter"
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
          >
            <option value="">All Departments</option>
            {(filterOpts.departments || []).map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>
        <div className="flex gap-1.5">
          <div className="w-1/2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">From</label>
            <input
              type="date"
              value={filters.start_date}
              onChange={(e) => setFilters((p) => ({ ...p, start_date: e.target.value }))}
              className="w-full px-2 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>
          <div className="w-1/2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">To</label>
            <input
              type="date"
              value={filters.end_date}
              onChange={(e) => setFilters((p) => ({ ...p, end_date: e.target.value }))}
              className="w-full px-2 py-2 text-xs rounded-xl border border-slate-200"
            />
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={clearFilters}
            className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Clear
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            className="p-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 10 Executive KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        {KPI_ORDER.map(({ key, icon: Icon, tone }) => {
          const item = kpis[key] || { label: key, value: 0, delta_pct: null, screen: 'candidates' };
          return (
            <button
              key={key}
              type="button"
              onClick={() => onNavigateScreen && item.screen && onNavigateScreen(item.screen)}
              className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-blue-300 hover:shadow-sm transition-all group"
            >
              <div className="flex items-center justify-between">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${tone}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-blue-600" />
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-3">{item.value ?? 0}</div>
              <div className="flex items-center justify-between gap-1 mt-1">
                <span className="text-[11px] font-semibold text-slate-600">{item.label}</span>
                {item.delta_pct !== null && item.delta_pct !== undefined && (
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.2 rounded-full ${
                      item.delta_pct >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                    }`}
                  >
                    {item.delta_pct >= 0 ? `+${item.delta_pct}%` : `${item.delta_pct}%`}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Recruitment Overview Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <MiniTimeSeriesChart title="Candidates Added Over Time" data={charts.candidates_over_time || []} />
        <HorizontalBarChart title="Applications by Job" data={charts.applications_by_job || []} color="#2563eb" />
        <HorizontalBarChart title="Candidate Pipeline Distribution" data={charts.candidate_pipeline_distribution || []} color="#4f46e5" />
        <HorizontalBarChart title="Shortlisted vs Rejected" data={charts.shortlisted_vs_rejected || []} color="#059669" />
        <HorizontalBarChart title="Interview Completion Status" data={charts.interview_completion_status || []} color="#0284c7" />
        <HorizontalBarChart title="Hiring Decisions & Open vs Closed Jobs" data={[...(charts.hiring_decisions_distribution || []), ...(charts.open_vs_closed_jobs || [])]} color="#7c3aed" />
      </div>

      {/* Super Admin System Overview */}
      {data?.system_overview && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-900">Super Admin System &amp; Communication Overview</h3>
            {onNavigateScreen && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => onNavigateScreen('audit-logs')}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Open Audit Logs ({data.system_overview.audit_logs_total})
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateScreen('email-settings')}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Email Mode: {data.system_overview.email_provider?.mode || 'development'}
                </button>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="font-semibold text-slate-600 mb-1">Active Users by Role</div>
              {(data.system_overview.users_summary || []).map((u, idx) => (
                <div key={idx} className="flex justify-between text-slate-800">
                  <span>{u.role} ({u.is_active ? 'active' : 'inactive'})</span>
                  <strong>{u.cnt}</strong>
                </div>
              ))}
            </div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="font-semibold text-slate-600 mb-1">Email Outbox (Simulated / Draft)</div>
              {Object.keys(data.system_overview.email_outbox_summary || {}).length === 0 ? (
                <div className="text-slate-400">No outbox records yet.</div>
              ) : (
                Object.entries(data.system_overview.email_outbox_summary).map(([st, cnt]) => (
                  <div key={st} className="flex justify-between text-slate-800">
                    <span>{st}</span>
                    <strong>{cnt}</strong>
                  </div>
                ))
              )}
            </div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="font-semibold text-slate-600 mb-1">Central Audit Log Total</div>
              <div className="text-xl font-bold text-slate-900">{data.system_overview.audit_logs_total}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">Append-only database records</div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
