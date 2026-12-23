import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { Download, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { downloadReportCsv, getExecutiveDashboard, getCandidates } from '../services/api';
import { hasPermission } from '../utils/permissions';
import DraftStatusBanner from './DraftStatusBanner';

const REPORT_DEFS = [
  {
    key: 'recruitment_overview',
    title: 'Recruitment Overview Report',
    desc: 'Executive KPI totals with optional previous-period comparison.'
  },
  {
    key: 'candidate_pipeline',
    title: 'Candidate Pipeline Report',
    desc: '8-stage recruitment funnel counts and conversion percentages.'
  },
  {
    key: 'job_wise_recruitment',
    title: 'Job-wise Recruitment Report',
    desc: 'Applications, shortlisted, selected, and rejected breakdown by job.'
  },
  {
    key: 'interview_performance',
    title: 'Interview Performance Report',
    desc: 'Interviewer assigned and completed round workload counts.'
  },
  {
    key: 'hiring_decisions',
    title: 'Hiring Decisions Report',
    desc: 'Final review statuses, decisions, reasons, and timestamps.'
  },
  {
    key: 'pending_approvals',
    title: 'Pending Approvals Report',
    desc: 'Open evaluation approvals awaiting review or completion.'
  },
  {
    key: 'candidate_timeline',
    title: 'Candidate Timeline Export',
    desc: 'Complete chronological audit trail for the selected candidate.',
    needsCandidate: true
  },
  {
    key: 'audit_logs',
    title: 'Centralized Audit Logs Export',
    desc: 'Super Admin immutable system, user, and recruitment audit trail.',
    requiresAuditPerm: true
  }
];

export default function ReportsScreen({
  currentUser = null,
  assistantDraft = null,
  onDiscardAssistantDraft = null
}) {
  const canExportAudit = hasPermission(currentUser, 'view_audit_logs');
  const [jobs, setJobs] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [filters, setFilters] = useState({
    job_master_id: '',
    start_date: '',
    end_date: '',
    candidate_id: ''
  });
  const [exportingKey, setExportingKey] = useState('');

  useEffect(() => {
    Promise.all([
      getExecutiveDashboard({}).catch(() => null),
      getCandidates().catch(() => [])
    ]).then(([dash, cands]) => {
      if (dash?.filter_options?.jobs) setJobs(dash.filter_options.jobs);
      if (Array.isArray(cands)) setCandidates(cands);
    });
  }, []);

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) return;
    const d = assistantDraft.data;
    setFilters((prev) => ({
      ...prev,
      job_master_id: d.job_master_id ? String(d.job_master_id) : prev.job_master_id,
      candidate_id: d.candidate_id ? String(d.candidate_id) : prev.candidate_id,
      start_date: d.start_date || prev.start_date,
      end_date: d.end_date || prev.end_date
    }));
  }, [assistantDraft]);

  const handleExport = async (rep) => {
    if (rep.needsCandidate && !filters.candidate_id) {
      toast.error('Please select a candidate for Candidate Timeline export.');
      return;
    }
    setExportingKey(rep.key);
    try {
      const res = await downloadReportCsv(rep.key, filters);
      toast.success(`Exported ${res.filename}`);
    } catch (e) {
      toast.error(e.message || 'Export failed.');
    } finally {
      setExportingKey('');
    }
  };

  const visibleReports = REPORT_DEFS.filter((r) => !r.requiresAuditPerm || canExportAudit);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      {assistantDraft && assistantDraft.appliedToForm && assistantDraft.data && (
        <div className="space-y-3">
          <DraftStatusBanner
            draft={assistantDraft}
            actionHint="Live recruitment report preview generated from authorized ProofHire data. Use Export CSV below to download."
            onDiscard={onDiscardAssistantDraft}
          />
          {assistantDraft.data.kpis && Object.keys(assistantDraft.data.kpis).length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-white rounded-2xl border border-slate-200 p-4 text-xs">
              <div><span className="text-slate-500">Total Candidates</span><div className="text-lg font-bold text-slate-900">{assistantDraft.data.kpis.total_candidates ?? 0}</div></div>
              <div><span className="text-slate-500">Shortlisted</span><div className="text-lg font-bold text-slate-900">{assistantDraft.data.kpis.shortlisted ?? 0}</div></div>
              <div><span className="text-slate-500">Scheduled Interviews</span><div className="text-lg font-bold text-slate-900">{assistantDraft.data.kpis.scheduled_interviews ?? 0}</div></div>
              <div><span className="text-slate-500">Selected</span><div className="text-lg font-bold text-emerald-700">{assistantDraft.data.kpis.selected ?? 0}</div></div>
            </div>
          )}
        </div>
      )}
      <div className="p-3.5 px-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs flex items-center gap-2">
        <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0" />
        <span>
          <strong>Permission-Safe CSV Exports:</strong> Reports respect active filters and user permissions, and exclude credentials, tokens, and private interviewer preparation notes.
        </span>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Job Filter</label>
          <select
            value={filters.job_master_id}
            onChange={(e) => setFilters((p) => ({ ...p, job_master_id: e.target.value }))}
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
          >
            <option value="">All Jobs</option>
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>{j.job_title}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-500 mb-1">Candidate (for Timeline)</label>
          <select
            value={filters.candidate_id}
            onChange={(e) => setFilters((p) => ({ ...p, candidate_id: e.target.value }))}
            aria-label="Report candidate selector"
            className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
          >
            <option value="">Select candidate...</option>
            {candidates.map((c) => (
              <option key={c.dbId || c.id} value={c.dbId || c.id}>
                {c.name} ({c.job?.title || 'Candidate'})
              </option>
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
      </div>

      {/* Report Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {visibleReports.map((rep) => (
          <div
            key={rep.key}
            className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col justify-between gap-4"
          >
            <div className="space-y-1.5">
              <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                <FileSpreadsheet className="w-4 h-4" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">{rep.title}</h3>
              <p className="text-xs text-slate-500 leading-relaxed">{rep.desc}</p>
            </div>
            <button
              type="button"
              onClick={() => handleExport(rep)}
              disabled={exportingKey === rep.key}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
            >
              <Download className="w-3.5 h-3.5" />
              {exportingKey === rep.key ? 'Exporting...' : 'Export CSV'}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
