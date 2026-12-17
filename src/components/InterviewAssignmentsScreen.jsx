import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  Calendar,
  CalendarClock,
  UserPlus,
  Users,
  Eye,
  XCircle,
  RefreshCw,
  Loader2,
  X,
  Lock,
  ExternalLink,
  Mail
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getInterviewAssignments,
  getAvailableInterviewers,
  getInterviewRoundDetail,
  assignRoundInterviewers,
  scheduleInterviewRound,
  rescheduleInterviewRound,
  cancelInterviewRound
} from '../services/api';
import {
  INTERVIEW_ROUND_STATUSES,
  getRoundStatusBadge,
  formatScheduleSummary,
  isHttpUrl
} from '../utils/scheduling';
import {
  AssignInterviewerModal,
  ScheduleInterviewModal,
  CancelInterviewModal,
  InterviewRoundDetailModal
} from './InterviewSchedulingModals';
import { ResumePreviewModal } from './ShortlistModals';
import PrepareEmailModal from './PrepareEmailModal';

export default function InterviewAssignmentsScreen({
  onViewCandidate,
  onActivityChanged
}) {
  const [processes, setProcesses] = useState([]);
  const [emailRoundTarget, setEmailRoundTarget] = useState(null);
  const [summary, setSummary] = useState({
    total_processes: 0,
    total_rounds: 0,
    not_assigned: 0,
    assigned: 0,
    scheduled: 0,
    completed: 0,
    cancelled: 0
  });
  const [filterOptions, setFilterOptions] = useState({
    job_titles: [],
    round_names: [],
    statuses: INTERVIEW_ROUND_STATUSES
  });
  const [interviewers, setInterviewers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [jobFilter, setJobFilter] = useState('all');
  const [roundFilter, setRoundFilter] = useState('all');
  const [interviewerFilter, setInterviewerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [assignTarget, setAssignTarget] = useState(null);
  const [scheduleState, setScheduleState] = useState({ open: false, mode: 'schedule', round: null });
  const [cancelTarget, setCancelTarget] = useState(null);
  const [detailState, setDetailState] = useState({ open: false, round: null, loading: false });
  const [resumeTarget, setResumeTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);

  const onActivityChangedRef = useRef(onActivityChanged);
  onActivityChangedRef.current = onActivityChanged;

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [data, ivList] = await Promise.all([
        getInterviewAssignments(),
        getAvailableInterviewers().catch(() => [])
      ]);
      setProcesses(data.processes || []);
      if (data.summary) setSummary(data.summary);
      if (data.filter_options) setFilterOptions(data.filter_options);
      setInterviewers(Array.isArray(ivList) ? ivList : (ivList?.interviewers || []));
      if (onActivityChangedRef.current) onActivityChangedRef.current();
    } catch (err) {
      setLoadError(err?.message || 'Failed to load interview assignments.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredProcesses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const hasFilter =
      Boolean(q) ||
      jobFilter !== 'all' ||
      roundFilter !== 'all' ||
      interviewerFilter !== 'all' ||
      statusFilter !== 'all' ||
      Boolean(startDate) ||
      Boolean(endDate);

    return processes
      .map((proc) => {
        const rounds = proc.rounds || [];
        const matchedRounds = !hasFilter
          ? rounds
          : rounds.filter((r) => {
              if (q) {
                const hay = [
                  proc.candidate_name,
                  proc.candidate_email,
                  proc.job_title,
                  r.round_name
                ]
                  .filter(Boolean)
                  .join(' ')
                  .toLowerCase();
                if (!hay.includes(q)) return false;
              }
              if (jobFilter !== 'all' && (r.job_title || '') !== jobFilter) return false;
              if (roundFilter !== 'all' && (r.round_name || '') !== roundFilter) return false;
              if (interviewerFilter !== 'all') {
                const assigned = (r.interviewers || []).some(
                  (iv) => iv.interviewer_user_id === interviewerFilter
                );
                if (!assigned) return false;
              }
              if (statusFilter !== 'all' && r.status !== statusFilter) return false;
              if (startDate && (!r.interview_date || r.interview_date < startDate)) return false;
              if (endDate && (!r.interview_date || r.interview_date > endDate)) return false;
              return true;
            });
        return { ...proc, visibleRounds: matchedRounds };
      })
      .filter((proc) => !hasFilter || proc.visibleRounds.length > 0);
  }, [
    processes,
    searchQuery,
    jobFilter,
    roundFilter,
    interviewerFilter,
    statusFilter,
    startDate,
    endDate
  ]);

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    jobFilter !== 'all' ||
    roundFilter !== 'all' ||
    interviewerFilter !== 'all' ||
    statusFilter !== 'all' ||
    Boolean(startDate) ||
    Boolean(endDate);

  const clearFilters = () => {
    setSearchQuery('');
    setJobFilter('all');
    setRoundFilter('all');
    setInterviewerFilter('all');
    setStatusFilter('all');
    setStartDate('');
    setEndDate('');
  };

  const openRoundDetail = async (round) => {
    setDetailState({ open: true, round, loading: true });
    try {
      const full = await getInterviewRoundDetail(round.id);
      setDetailState({ open: true, round: full, loading: false });
    } catch (err) {
      toast.error(err.message || 'Could not load interview details.');
      setDetailState({ open: false, round: null, loading: false });
    }
  };

  const handleAssignSubmit = async (roundId, payload) => {
    setActionBusy(true);
    try {
      await assignRoundInterviewers(roundId, payload);
      setAssignTarget(null);
      toast.success('Interviewer assignment saved.');
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Failed to assign interviewer.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleScheduleSubmit = async (roundId, payload) => {
    setActionBusy(true);
    try {
      if (scheduleState.mode === 'reschedule') {
        await rescheduleInterviewRound(roundId, payload);
        toast.success('Interview rescheduled cleanly.');
      } else {
        await scheduleInterviewRound(roundId, payload);
        toast.success('Interview scheduled cleanly.');
      }
      setScheduleState({ open: false, mode: 'schedule', round: null });
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Could not save interview schedule.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelSubmit = async (roundId, reason) => {
    setActionBusy(true);
    try {
      await cancelInterviewRound(roundId, reason);
      setCancelTarget(null);
      toast.success('Interview round cancelled.');
      await loadData();
    } catch (err) {
      toast.error(err.message || 'Could not cancel interview.');
    } finally {
      setActionBusy(false);
    }
  };

  const summaryCards = [
    { label: 'Candidate Processes', value: summary.total_processes, accent: 'border-slate-200', filter: 'all' },
    { label: 'Not Assigned', value: summary.not_assigned, accent: 'border-slate-200', filter: 'Not Assigned' },
    { label: 'Assigned', value: summary.assigned, accent: 'border-indigo-200', filter: 'Assigned' },
    { label: 'Scheduled', value: summary.scheduled, accent: 'border-blue-200', filter: 'Scheduled' },
    { label: 'Cancelled', value: summary.cancelled, accent: 'border-rose-200', filter: 'Cancelled' }
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {summaryCards.map((c) => {
          const active = statusFilter === c.filter;
          return (
            <button
              key={c.label}
              type="button"
              onClick={() => setStatusFilter(c.filter)}
              className={`text-left bg-white rounded-xl border p-4 shadow-xs transition-all ${
                active ? 'ring-2 ring-blue-500/30 border-blue-500' : `${c.accent} hover:border-slate-300`
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">{c.label}</div>
              <div className="text-xl font-bold text-slate-900 mt-1">{c.value}</div>
            </button>
          );
        })}
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="relative md:col-span-3">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search candidate name or job..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
            />
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter by job title"
              value={jobFilter}
              onChange={(e) => setJobFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Job Titles</option>
              {(filterOptions.job_titles || []).map((jt) => (
                <option key={jt} value={jt}>
                  {jt}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter by interview round"
              value={roundFilter}
              onChange={(e) => setRoundFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Rounds</option>
              {(filterOptions.round_names || []).map((rn) => (
                <option key={rn} value={rn}>
                  {rn}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter by interviewer"
              value={interviewerFilter}
              onChange={(e) => setInterviewerFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Interviewers</option>
              {interviewers.map((iv) => (
                <option key={iv.user_id} value={iv.user_id}>
                  {iv.full_name || iv.email}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter by interview status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Statuses</option>
              {INTERVIEW_ROUND_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-1 flex justify-end">
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              title="Refresh"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <label htmlFor="assign-start-date" className="text-slate-600 font-medium">From:</label>
              <input
                id="assign-start-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-800"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <label htmlFor="assign-end-date" className="text-slate-600 font-medium">To:</label>
              <input
                id="assign-end-date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-800"
              />
            </div>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200"
            >
              <X className="w-3.5 h-3.5" />
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div role="alert" className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">
          {loadError}
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex items-center justify-center gap-2.5 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          Loading interview assignments &amp; schedules...
        </div>
      ) : filteredProcesses.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center">
            <CalendarClock className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            {processes.length === 0
              ? 'No interview processes initiated yet'
              : 'No interview rounds match your filters'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Initiate an interview process from Candidate Shortlist to assign interviewers and schedule each configured round.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredProcesses.map((proc) => (
            <div
              key={proc.id}
              className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden"
            >
              <div className="px-5 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onViewCandidate && onViewCandidate(proc.candidate_id)}
                      className="text-sm font-bold text-slate-900 hover:text-blue-600 text-left"
                    >
                      {proc.candidate_name}
                    </button>
                    <span className="px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-semibold inline-flex items-center gap-1">
                      <Lock className="w-3 h-3" />
                      {proc.workflow_name_snapshot} (v{proc.workflow_version_number})
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-medium">
                      {proc.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">
                    {proc.job_title} · {proc.total_rounds} Round{proc.total_rounds === 1 ? '' : 's'}
                    {proc.candidate_email ? ` · ${proc.candidate_email}` : ''}
                  </div>
                </div>
              </div>

              <div className="divide-y divide-slate-100">
                {proc.visibleRounds.map((round) => {
                  const statusBadge = getRoundStatusBadge(round.status);
                  const ivList = round.interviewers || [];
                  const isCompleted = round.status === 'Completed';
                  const isScheduledOrResched =
                    round.status === 'Scheduled' || round.status === 'Rescheduled' || round.status === 'In Progress';
                  const canScheduleInitial = round.status === 'Assigned' || round.status === 'Cancelled';

                  return (
                    <div
                      key={round.id}
                      className="p-4 px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/60"
                    >
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="w-6 h-6 rounded-lg bg-slate-900 text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0">
                            {round.sequence_order}
                          </span>
                          <span className="text-xs font-semibold text-slate-900">{round.round_name}</span>
                          <span className="text-[11px] text-slate-500">({round.interview_type})</span>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}>
                            {statusBadge.label}
                          </span>
                          {round.allow_multiple_interviewers && (
                            <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-medium">
                              Panel Allowed
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 pl-8">
                          <span className="inline-flex items-center gap-1">
                            <Users className="w-3.5 h-3.5 text-slate-400" />
                            {ivList.length > 0
                              ? ivList.map((iv) => iv.interviewer_name).join(', ')
                              : 'No interviewer assigned'}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <CalendarClock className="w-3.5 h-3.5 text-slate-400" />
                            {formatScheduleSummary(round)}
                          </span>
                          {round.interview_mode && (
                            <span className="font-medium text-slate-700">
                              {round.interview_mode}
                              {round.interview_mode === 'Online' && isHttpUrl(round.meeting_location) && (
                                <a
                                  href={round.meeting_location.trim()}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="ml-1.5 inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                                >
                                  Link <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pl-8 lg:pl-0">
                        {!isCompleted && (
                          <button
                            type="button"
                            onClick={() => setAssignTarget(round)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                          >
                            <UserPlus className="w-3.5 h-3.5 text-blue-600" />
                            {ivList.length > 0 ? 'Reassign' : 'Assign'}
                          </button>
                        )}

                        {canScheduleInitial && (
                          <button
                            type="button"
                            onClick={() => setScheduleState({ open: true, mode: 'schedule', round })}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-blue-600 text-white hover:bg-blue-700"
                          >
                            <CalendarClock className="w-3.5 h-3.5" />
                            Schedule
                          </button>
                        )}

                        {isScheduledOrResched && (
                          <>
                            <button
                              type="button"
                              onClick={() => setScheduleState({ open: true, mode: 'reschedule', round })}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                              Reschedule
                            </button>
                            <button
                              type="button"
                              onClick={() => setCancelTarget(round)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => setEmailRoundTarget(round)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
                        >
                          <Mail className="w-3.5 h-3.5 text-blue-600" />
                          Prepare Email
                        </button>
                        <button
                          type="button"
                          onClick={() => openRoundDetail(round)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Details &amp; History
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <AssignInterviewerModal
        open={Boolean(assignTarget)}
        round={assignTarget}
        availableInterviewers={interviewers}
        saving={actionBusy}
        onConfirm={handleAssignSubmit}
        onClose={() => !actionBusy && setAssignTarget(null)}
      />

      <ScheduleInterviewModal
        open={scheduleState.open}
        mode={scheduleState.mode}
        round={scheduleState.round}
        saving={actionBusy}
        onConfirm={handleScheduleSubmit}
        onClose={() =>
          !actionBusy && setScheduleState({ open: false, mode: 'schedule', round: null })
        }
      />

      <CancelInterviewModal
        open={Boolean(cancelTarget)}
        round={cancelTarget}
        saving={actionBusy}
        onConfirm={handleCancelSubmit}
        onClose={() => !actionBusy && setCancelTarget(null)}
      />

      <InterviewRoundDetailModal
        open={detailState.open}
        round={detailState.round}
        loading={detailState.loading}
        onPreviewResume={(cid, name) => setResumeTarget({ candidate_id: cid, candidate_name: name })}
        onClose={() => setDetailState({ open: false, round: null, loading: false })}
      />

      <ResumePreviewModal
        open={Boolean(resumeTarget)}
        candidateId={resumeTarget?.candidate_id}
        candidateName={resumeTarget?.candidate_name}
        onClose={() => setResumeTarget(null)}
      />

      <PrepareEmailModal
        open={Boolean(emailRoundTarget)}
        round={emailRoundTarget}
        defaultTemplateKey={
          emailRoundTarget?.status === 'Cancelled'
            ? 'interview_cancelled'
            : emailRoundTarget?.status === 'Rescheduled'
              ? 'interview_rescheduled'
              : 'interview_invitation'
        }
        onClose={() => setEmailRoundTarget(null)}
      />
    </div>
  );
}
