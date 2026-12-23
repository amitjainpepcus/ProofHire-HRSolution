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
  Mail,
  Plus,
  AlertCircle
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getInterviewAssignments,
  getInterviewAssignmentOptions,
  createAndScheduleInterviewAssignment,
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
import DraftStatusBanner from './DraftStatusBanner';

export default function InterviewAssignmentsScreen({
  jobMasters = [],
  initialJobMasterId = null,
  initialJobTitle = '',
  onClearInitialIntent,
  onNavigateScreen,
  onViewCandidate,
  onActivityChanged,
  assistantDraft = null,
  onAssistantDraftChange = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null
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

  // Manual Interview Assignment & Schedule Creator (Section 6)
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [creatorLoading, setCreatorLoading] = useState(false);
  const [creatorSaving, setCreatorSaving] = useState(false);
  const [optionsData, setOptionsData] = useState({
    jobs: [],
    selected_job: null,
    candidates: [],
    workflows: [],
    interviewers: [],
    missing: []
  });
  const [creatorForm, setCreatorForm] = useState({
    job_master_id: '',
    candidate_id: '',
    workflow_id: '',
    sequence_order: '',
    interviewer_user_id: '',
    interview_date: '',
    start_time: '10:00',
    interview_mode: 'Online',
    meeting_location: ''
  });

  const onActivityChangedRef = useRef(onActivityChanged);
  onActivityChangedRef.current = onActivityChanged;
  const onClearInitialIntentRef = useRef(onClearInitialIntent);
  onClearInitialIntentRef.current = onClearInitialIntent;
  const lastAssignDraftRevRef = useRef('');

  const syncAssignmentDraft = (nextForm) => {
    if (onAssistantDraftChange && assistantDraft && assistantDraft.appliedToForm) {
      onAssistantDraftChange({
        ...assistantDraft.data,
        job_master_id: nextForm.job_master_id,
        candidate_id: nextForm.candidate_id,
        workflow_id: nextForm.workflow_id,
        sequence_order: nextForm.sequence_order,
        interviewer_user_ids: nextForm.interviewer_user_id ? [nextForm.interviewer_user_id] : [],
        interview_date: nextForm.interview_date,
        start_time: nextForm.start_time,
        interview_mode: nextForm.interview_mode,
        meeting_location: nextForm.meeting_location
      });
    }
  };

  const loadAssignmentOptions = useCallback(async (jmId = null, { preserveEmptySelections = false } = {}) => {
    setCreatorLoading(true);
    try {
      const res = await getInterviewAssignmentOptions(jmId || null);
      setOptionsData(res);
      const activeWf = (res.workflows || []).find((w) => w.status === 'active') || null;
      const firstRound = activeWf?.rounds?.[0] || null;
      setCreatorForm((prev) => ({
        ...prev,
        job_master_id: jmId ? String(jmId) : prev.job_master_id,
        candidate_id: preserveEmptySelections
          ? (res.candidates?.some((c) => String(c.id) === String(prev.candidate_id)) ? prev.candidate_id : '')
          : (res.candidates?.some((c) => String(c.id) === String(prev.candidate_id))
            ? prev.candidate_id
            : String(res.candidates?.[0]?.id || '')),
        workflow_id: preserveEmptySelections
          ? (prev.workflow_id || (activeWf ? String(activeWf.id) : ''))
          : (activeWf ? String(activeWf.id) : ''),
        sequence_order: preserveEmptySelections
          ? (prev.sequence_order || (firstRound ? String(firstRound.sequence_order) : ''))
          : (firstRound ? String(firstRound.sequence_order) : ''),
        interviewer_user_id: preserveEmptySelections
          ? (res.interviewers?.some((iv) => iv.user_id === prev.interviewer_user_id) ? prev.interviewer_user_id : '')
          : (res.interviewers?.some((iv) => iv.user_id === prev.interviewer_user_id)
            ? prev.interviewer_user_id
            : String(res.interviewers?.[0]?.user_id || ''))
      }));
    } catch (err) {
      setOptionsData((prev) => ({
        ...prev,
        missing: [err?.message || 'Could not load job assignment options.']
      }));
    } finally {
      setCreatorLoading(false);
    }
  }, []);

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

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) lastAssignDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastAssignDraftRevRef.current !== revKey) {
      lastAssignDraftRevRef.current = revKey;
      const d = assistantDraft.data;
      const normMode =
        String(d.interview_mode || '').toLowerCase() === 'in-person'
          ? 'In-person'
          : String(d.interview_mode || '').toLowerCase() === 'phone' || String(d.interview_mode || '').toLowerCase() === 'telephone'
            ? 'Telephone'
            : 'Online';
      setCreatorOpen(true);
      if (d.job_title) setJobFilter(d.job_title);
      setCreatorForm((prev) => ({
        ...prev,
        job_master_id: d.job_master_id ? String(d.job_master_id) : prev.job_master_id,
        candidate_id: d.candidate_id ? String(d.candidate_id) : prev.candidate_id,
        workflow_id: d.workflow_id ? String(d.workflow_id) : prev.workflow_id,
        sequence_order: d.sequence_order ? String(d.sequence_order) : prev.sequence_order,
        interviewer_user_id: d.interviewer_user_ids?.[0] || prev.interviewer_user_id,
        interview_date: d.interview_date ?? prev.interview_date,
        start_time: d.start_time || prev.start_time,
        interview_mode: normMode,
        meeting_location: d.meeting_location ?? prev.meeting_location
      }));
      loadAssignmentOptions(d.job_master_id ? Number(d.job_master_id) : null, { preserveEmptySelections: true }).then(() => {
        setCreatorForm((prev) => ({
          ...prev,
          job_master_id: d.job_master_id ? String(d.job_master_id) : prev.job_master_id,
          candidate_id: d.candidate_id ? String(d.candidate_id) : prev.candidate_id,
          workflow_id: d.workflow_id ? String(d.workflow_id) : prev.workflow_id,
          sequence_order: d.sequence_order ? String(d.sequence_order) : prev.sequence_order,
          interviewer_user_id: d.interviewer_user_ids?.[0] || prev.interviewer_user_id,
          interview_date: d.interview_date ?? prev.interview_date,
          start_time: d.start_time || prev.start_time,
          interview_mode: normMode,
          meeting_location: d.meeting_location ?? prev.meeting_location
        }));
      });
    }
  }, [assistantDraft, loadAssignmentOptions]);

  useEffect(() => {
    if (!initialJobMasterId && !initialJobTitle) return;
    const matchedMaster = (jobMasters || []).find((j) => Number(j.id) === Number(initialJobMasterId));
    const resolvedTitle = initialJobTitle || matchedMaster?.job_title || '';
    if (resolvedTitle) {
      setJobFilter(resolvedTitle);
    }
    if (initialJobMasterId) {
      loadAssignmentOptions(initialJobMasterId);
    }
    if (onClearInitialIntentRef.current) onClearInitialIntentRef.current();
  }, [initialJobMasterId, initialJobTitle, jobMasters, loadAssignmentOptions]);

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

  const availableJobFilterTitles = useMemo(() => {
    const base = Array.isArray(filterOptions.job_titles) ? [...filterOptions.job_titles] : [];
    (jobMasters || []).forEach((jm) => {
      if (jm?.job_title && !base.includes(jm.job_title)) base.push(jm.job_title);
    });
    if (jobFilter && jobFilter !== 'all' && !base.includes(jobFilter)) {
      base.push(jobFilter);
    }
    return base.sort((a, b) => a.localeCompare(b));
  }, [filterOptions.job_titles, jobMasters, jobFilter]);

  const handleOpenCreator = () => {
    const matchedJob =
      (jobMasters || []).find((j) => j.job_title === jobFilter) ||
      (initialJobMasterId ? (jobMasters || []).find((j) => Number(j.id) === Number(initialJobMasterId)) : null) ||
      (jobMasters || []).find((j) => j.status === 'active') ||
      null;
    setCreatorOpen(true);
    loadAssignmentOptions(matchedJob?.id || null);
  };

  const handleCreateDirectAssignment = async (e) => {
    e.preventDefault();
    if (!creatorForm.job_master_id || !creatorForm.candidate_id || !creatorForm.workflow_id || !creatorForm.sequence_order) {
      toast.error('Please select Job, Candidate, Workflow, and Round.');
      return;
    }
    if (!creatorForm.interviewer_user_id) {
      toast.error('Please assign an authorized interviewer.');
      return;
    }
    if (!creatorForm.interview_date || !creatorForm.start_time || !creatorForm.meeting_location.trim()) {
      toast.error('Please specify interview date, time, and meeting location/link.');
      return;
    }
    setCreatorSaving(true);
    try {
      await createAndScheduleInterviewAssignment({
        job_master_id: Number(creatorForm.job_master_id),
        candidate_id: Number(creatorForm.candidate_id),
        workflow_id: Number(creatorForm.workflow_id),
        sequence_order: Number(creatorForm.sequence_order),
        interviewer_user_ids: [creatorForm.interviewer_user_id],
        interview_date: creatorForm.interview_date,
        start_time: creatorForm.start_time,
        interview_mode: creatorForm.interview_mode,
        meeting_location: creatorForm.meeting_location.trim()
      });
      toast.success('Interview Assignment – Scheduled and saved.');
      setCreatorOpen(false);
      if (assistantDraft && onAssistantDraftSaved) onAssistantDraftSaved();
      await loadData();
    } catch (err) {
      toast.error(err?.message || 'Failed to save interview assignment.');
    } finally {
      setCreatorSaving(false);
    }
  };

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Interview Assignments &amp; Scheduling</h2>
          <p className="text-xs text-slate-500">
            Persisted candidate interview processes, assigned interviewers, and schedules.
          </p>
        </div>
        <button
          type="button"
          onClick={() => (creatorOpen ? setCreatorOpen(false) : handleOpenCreator())}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs"
        >
          <Plus className="w-3.5 h-3.5" />
          {creatorOpen ? 'Close Assignment Form' : 'Assign & Schedule Interview'}
        </button>
      </div>

      {creatorOpen && (
        <form
          onSubmit={handleCreateDirectAssignment}
          className="bg-white rounded-2xl border border-blue-200 shadow-xs p-5 space-y-4 text-xs"
          aria-label="Create Interview Assignment Form"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Assign Interviewer &amp; Schedule Round</h3>
              <p className="text-[11px] text-slate-500">
                Select a saved Job, Candidate, saved Workflow Round, Interviewer, and Schedule.
              </p>
            </div>
            {creatorLoading && <Loader2 className="w-4 h-4 animate-spin text-blue-600" />}
          </div>

          {assistantDraft && assistantDraft.appliedToForm && (
            <DraftStatusBanner
              draft={assistantDraft}
              actionHint="Verify candidate, workflow round, interviewer, date/time, and location before saving."
              onDiscard={() => {
                lastAssignDraftRevRef.current = '';
                if (onDiscardAssistantDraft) onDiscardAssistantDraft();
                setCreatorOpen(false);
              }}
            />
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label htmlFor="assign-create-job" className="block font-semibold text-slate-700 mb-1">
                1. Saved Job Master *
              </label>
              <select
                id="assign-create-job"
                value={creatorForm.job_master_id}
                onChange={(e) => loadAssignmentOptions(e.target.value ? Number(e.target.value) : null)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select a saved job...</option>
                {(optionsData.jobs?.length ? optionsData.jobs : jobMasters).map((jm) => (
                  <option key={jm.id} value={jm.id}>
                    {jm.job_title} {jm.department ? `(${jm.department})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="assign-create-cand" className="block font-semibold text-slate-700 mb-1">
                2. Candidate Associated with Job *
              </label>
              <select
                id="assign-create-cand"
                value={creatorForm.candidate_id}
                onChange={(e) => {
                  const next = { ...creatorForm, candidate_id: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                disabled={!(optionsData.candidates || []).length}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white disabled:bg-slate-50"
              >
                <option value="">
                  {(optionsData.candidates || []).length ? 'Select candidate...' : 'No candidates for this job'}
                </option>
                {(optionsData.candidates || []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.shortlist_status ? `(${c.shortlist_status})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="assign-create-wf" className="block font-semibold text-slate-700 mb-1">
                3. Saved Active Workflow *
              </label>
              <select
                id="assign-create-wf"
                value={creatorForm.workflow_id}
                onChange={(e) => {
                  const wfId = e.target.value;
                  const wfObj = (optionsData.workflows || []).find((w) => String(w.id) === String(wfId));
                  const next = {
                    ...creatorForm,
                    workflow_id: wfId,
                    sequence_order: wfObj?.rounds?.[0] ? String(wfObj.rounds[0].sequence_order) : ''
                  };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                disabled={!(optionsData.workflows || []).some((w) => w.status === 'active')}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white disabled:bg-slate-50"
              >
                <option value="">
                  {(optionsData.workflows || []).some((w) => w.status === 'active')
                    ? 'Select workflow...'
                    : 'No active saved workflow'}
                </option>
                {(optionsData.workflows || [])
                  .filter((w) => w.status === 'active')
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.rounds?.length || w.round_count || 0} rounds)
                    </option>
                  ))}
              </select>
            </div>
          </div>

          {(optionsData.missing || []).length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 space-y-1.5">
              <div className="font-bold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-amber-600" />
                Missing prerequisites for this job:
              </div>
              <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                {optionsData.missing.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
              </ul>
              {onNavigateScreen && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onNavigateScreen('upload')}
                    className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Open Resume Screening
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigateScreen('workflows')}
                    className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Open Interview Workflow
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <label htmlFor="assign-create-round" className="block font-semibold text-slate-700 mb-1">
                4. Workflow Round *
              </label>
              <select
                id="assign-create-round"
                value={creatorForm.sequence_order}
                onChange={(e) => {
                  const next = { ...creatorForm, sequence_order: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select round...</option>
                {(
                  (optionsData.workflows || []).find((w) => String(w.id) === String(creatorForm.workflow_id))
                    ?.rounds || []
                ).map((rd) => (
                  <option key={rd.sequence_order} value={rd.sequence_order}>
                    Round {rd.sequence_order}: {rd.round_name} ({rd.duration_minutes} min)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="assign-create-iv" className="block font-semibold text-slate-700 mb-1">
                5. Authorized Interviewer *
              </label>
              <select
                id="assign-create-iv"
                value={creatorForm.interviewer_user_id}
                onChange={(e) => {
                  const next = { ...creatorForm, interviewer_user_id: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="">Select interviewer...</option>
                {(optionsData.interviewers || []).map((iv) => (
                  <option key={iv.user_id} value={iv.user_id}>
                    {iv.full_name} ({iv.role})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="assign-create-date" className="block font-semibold text-slate-700 mb-1">
                6. Interview Date *
              </label>
              <input
                id="assign-create-date"
                type="date"
                value={creatorForm.interview_date}
                onChange={(e) => {
                  const next = { ...creatorForm, interview_date: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>

            <div>
              <label htmlFor="assign-create-time" className="block font-semibold text-slate-700 mb-1">
                Start Time *
              </label>
              <input
                id="assign-create-time"
                type="time"
                value={creatorForm.start_time}
                onChange={(e) => {
                  const next = { ...creatorForm, start_time: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>

            <div>
              <label htmlFor="assign-create-mode" className="block font-semibold text-slate-700 mb-1">
                Mode *
              </label>
              <select
                id="assign-create-mode"
                value={creatorForm.interview_mode}
                onChange={(e) => {
                  const next = { ...creatorForm, interview_mode: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="Online">Online</option>
                <option value="In-person">In-person</option>
                <option value="Telephone">Telephone</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="flex-1">
              <label htmlFor="assign-create-loc" className="block font-semibold text-slate-700 mb-1">
                Meeting Link / Room / Phone *
              </label>
              <input
                id="assign-create-loc"
                type="text"
                value={creatorForm.meeting_location}
                onChange={(e) => {
                  const next = { ...creatorForm, meeting_location: e.target.value };
                  setCreatorForm(next);
                  syncAssignmentDraft(next);
                }}
                placeholder="e.g. https://meet.example.com/hr-round or Conference Room B"
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
            <button
              type="submit"
              disabled={creatorSaving || (optionsData.missing || []).length > 0}
              className="px-5 py-2.5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
            >
              {creatorSaving ? 'Saving Assignment...' : 'Save Assignment'}
            </button>
          </div>
        </form>
      )}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {summaryCards.map((c) => {
          const active = statusFilter === c.filter;
          return (
            <button
              key={c.label}
              type="button"
              onClick={() => setStatusFilter(c.filter)}
              className={`text-left bg-white rounded-xl border p-4 shadow-xs transition-all ${active ? 'ring-2 ring-blue-500/30 border-blue-500' : `${c.accent} hover:border-slate-300`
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
              {(availableJobFilterTitles || []).map((jt) => (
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
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center">
            <CalendarClock className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            {jobFilter !== 'all'
              ? `No interview assignments found for ${jobFilter}`
              : processes.length === 0
                ? 'No interview processes initiated yet'
                : 'No interview rounds match your filters'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {jobFilter !== 'all'
              ? 'No interview assignments found for this job. Please select a candidate, assign an interviewer and schedule an interview.'
              : 'Select a saved job, candidate, and workflow round using Assign & Schedule Interview, or initiate from Candidate Shortlist.'}
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={handleOpenCreator}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              Assign &amp; Schedule Interview
            </button>
          </div>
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
                          {(round.status === 'Scheduled' || round.status === 'Rescheduled') && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                              Interview Assignment – Scheduled
                            </span>
                          )}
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
