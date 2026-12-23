import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Search,
  Calendar,
  ArrowUpDown,
  Eye,
  FileText,
  ClipboardCheck,
  Edit3,
  Trash2,
  Users,
  BookmarkCheck,
  Loader2,
  RefreshCw,
  X,
  Briefcase,
  PlayCircle,
  GitBranch
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getShortlists,
  bulkShortlistCandidates,
  updateShortlistStatus,
  updateShortlistNotes,
  removeFromShortlist,
  getCandidateInterviewProcess,
  initiateCandidateInterviewProcess
} from '../services/api';
import {
  formatShortDate,
  getMatchConfidence,
  matchesUploadDateFilter
} from '../utils/format';
import { getFitBandBadge } from '../mock/candidatesData';
import {
  SHORTLIST_STATUSES,
  getShortlistStatusBadge
} from '../utils/shortlist';
import {
  BulkShortlistModal,
  EditShortlistNotesModal,
  RemoveShortlistModal,
  ResumePreviewModal
} from './ShortlistModals';
import { InitiateInterviewModal } from './WorkflowPreviewModal';
import DraftStatusBanner from './DraftStatusBanner';

export default function CandidateShortlistScreen({
  candidates = [],
  canManageWorkflows = false,
  onViewCandidate,
  onViewEvaluation,
  onShortlistChanged,
  onOpenWorkflows,
  assistantDraft = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null
}) {
  const [items, setItems] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    pending_review: 0,
    shortlisted: 0,
    on_hold: 0,
    rejected: 0,
    moved_to_interview: 0
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedJobTitle, setSelectedJobTitle] = useState('all');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [datePreset, setDatePreset] = useState('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [sortBy, setSortBy] = useState('date-desc');

  const [bulkOpen, setBulkOpen] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [removeItem, setRemoveItem] = useState(null);
  const [resumeTarget, setResumeTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [rowBusyId, setRowBusyId] = useState(null);
  const [processModal, setProcessModal] = useState({
    open: false,
    item: null,
    existingProcess: null,
    availableWorkflow: null,
    loading: false,
    saving: false
  });

  const loadShortlists = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await getShortlists();
      setItems(data.shortlists || []);
      if (data.summary) setSummary(data.summary);
    } catch (err) {
      setLoadError(err?.message || 'Failed to load shortlisted candidates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadShortlists();
  }, [loadShortlists]);

  const lastSlDraftRevRef = React.useRef('');
  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data || !items.length) {
      if (!assistantDraft) lastSlDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastSlDraftRevRef.current !== revKey) {
      lastSlDraftRevRef.current = revKey;
      const cid = Number(assistantDraft.data.candidate_id || 0);
      const match = items.find((it) => Number(it.candidate_id) === cid || Number(it.id) === Number(assistantDraft.data.shortlist_id));
      if (match) {
        setEditItem({ ...match, notes: assistantDraft.data.notes || match.notes });
      } else if (assistantDraft.data.candidate_name) {
        setSearchQuery(assistantDraft.data.candidate_name);
      }
    }
  }, [assistantDraft, items]);

  const jobFilterOptions = useMemo(() => {
    const titles = new Set();
    items.forEach((it) => {
      if (it.job_title) titles.add(it.job_title);
    });
    return Array.from(titles).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
    selectedJobTitle !== 'all' ||
    selectedStatus !== 'all' ||
    datePreset !== 'all' ||
    customStartDate ||
    customEndDate
  );

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedJobTitle('all');
    setSelectedStatus('all');
    setDatePreset('all');
    setCustomStartDate('');
    setCustomEndDate('');
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items
      .filter((it) => {
        if (q) {
          const matchesSearch =
            (it.candidate_name || '').toLowerCase().includes(q) ||
            (it.candidate_email || '').toLowerCase().includes(q);
          if (!matchesSearch) return false;
        }
        if (selectedJobTitle !== 'all' && (it.job_title || '') !== selectedJobTitle) {
          return false;
        }
        if (selectedStatus !== 'all' && it.status !== selectedStatus) {
          return false;
        }
        if (
          !matchesUploadDateFilter(
            it.shortlisted_at,
            datePreset,
            customStartDate,
            customEndDate
          )
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'date-asc') {
          return (a.shortlisted_at || '').localeCompare(b.shortlisted_at || '') || a.id - b.id;
        }
        if (sortBy === 'score-desc') {
          return (b.fitScore || 0) - (a.fitScore || 0) || b.id - a.id;
        }
        if (sortBy === 'score-asc') {
          return (a.fitScore || 0) - (b.fitScore || 0) || a.id - b.id;
        }
        return (b.shortlisted_at || '').localeCompare(a.shortlisted_at || '') || b.id - a.id;
      });
  }, [
    items,
    searchQuery,
    selectedJobTitle,
    selectedStatus,
    datePreset,
    customStartDate,
    customEndDate,
    sortBy
  ]);

  const notifySync = async () => {
    await loadShortlists();
    if (onShortlistChanged) await onShortlistChanged();
  };

  const handleStatusChange = async (item, nextStatus) => {
    if (item.status === nextStatus) return;
    setRowBusyId(item.id);
    try {
      await updateShortlistStatus(item.id, { status: nextStatus });
      toast.success(`Updated ${item.candidate_name} to "${nextStatus}".`);
      await notifySync();
    } catch (err) {
      toast.error(err?.message || 'Failed to update status.');
    } finally {
      setRowBusyId(null);
    }
  };

  const handleSaveNotes = async (shortlistId, notes) => {
    setActionBusy(true);
    try {
      await updateShortlistNotes(shortlistId, notes);
      setEditItem(null);
      toast.success('Shortlist notes updated.');
      await notifySync();
    } catch (err) {
      toast.error(err?.message || 'Failed to update notes.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRemove = async (shortlistId, reason) => {
    setActionBusy(true);
    try {
      await removeFromShortlist(shortlistId, reason);
      setRemoveItem(null);
      toast.success('Candidate removed from shortlist.');
      await notifySync();
    } catch (err) {
      toast.error(err?.message || 'Failed to remove candidate.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleBulkConfirm = async (payload) => {
    setActionBusy(true);
    try {
      const res = await bulkShortlistCandidates(payload);
      setBulkOpen(false);
      toast.success(
        `Shortlisted ${res.created_count} candidate${res.created_count === 1 ? '' : 's'}.`
      );
      await notifySync();
    } catch (err) {
      toast.error(err?.message || 'Bulk shortlisting failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const openInterviewProcessModal = async (item) => {
    setProcessModal({
      open: true,
      item,
      existingProcess: null,
      availableWorkflow: null,
      loading: true,
      saving: false
    });
    try {
      const ctx = await getCandidateInterviewProcess(item.candidate_id);
      setProcessModal((prev) => ({
        ...prev,
        existingProcess: ctx?.process || null,
        availableWorkflow: ctx?.available_workflow || null,
        loading: false
      }));
    } catch (err) {
      toast.error(err?.message || 'Could not load interview workflow details.');
      setProcessModal((prev) => ({ ...prev, loading: false }));
    }
  };

  const handleConfirmInitiateProcess = async (payload) => {
    setProcessModal((prev) => ({ ...prev, saving: true }));
    try {
      const proc = await initiateCandidateInterviewProcess(payload.candidate_id, {
        shortlist_id: payload.shortlist_id,
        workflow_id: payload.workflow_id,
        notes: payload.notes
      });
      setProcessModal((prev) => ({
        ...prev,
        saving: false,
        existingProcess: proc
      }));
      toast.success(
        `Interview process initiated (${proc.workflow_name_snapshot} v${proc.workflow_version_number}).`
      );
      await notifySync();
    } catch (err) {
      toast.error(err?.message || 'Failed to initiate interview process.');
      setProcessModal((prev) => ({ ...prev, saving: false }));
    }
  };

  const summaryCards = [
    {
      label: 'Total Shortlisted',
      value: summary.total,
      sub: `${summary.shortlisted} in Shortlisted`,
      filter: 'all',
      accent: 'border-slate-200'
    },
    {
      label: 'Pending Review',
      value: summary.pending_review,
      filter: 'Pending Review',
      accent: 'border-amber-200/80'
    },
    {
      label: 'On Hold',
      value: summary.on_hold,
      filter: 'On Hold',
      accent: 'border-slate-200'
    },
    {
      label: 'Rejected',
      value: summary.rejected,
      filter: 'Rejected',
      accent: 'border-rose-200/80'
    },
    {
      label: 'Moved to Interview',
      value: summary.moved_to_interview,
      filter: 'Moved to Interview',
      accent: 'border-blue-200/80'
    }
  ];

  const openCandidateDetail = (item, focusEval = false) => {
    if (focusEval && onViewEvaluation) {
      onViewEvaluation(item.candidate_id);
    } else if (onViewCandidate) {
      onViewCandidate(item.candidate_id);
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="text-xs text-slate-500">
          Showing <span className="font-semibold text-slate-900">{filteredItems.length}</span> of{' '}
          <span className="font-semibold text-slate-900">{items.length}</span> shortlisted candidate
          {items.length === 1 ? '' : 's'}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadShortlists}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => setBulkOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors"
          >
            <Users className="w-3.5 h-3.5" />
            Bulk Shortlist
          </button>
        </div>
      </div>

      {/* Summary Count Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {summaryCards.map((card) => {
          const isSelected = selectedStatus === card.filter;
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => setSelectedStatus(card.filter)}
              className={`text-left bg-white rounded-xl border p-4 shadow-xs transition-all ${isSelected ? 'ring-2 ring-blue-500/30 border-blue-500' : `${card.accent} hover:border-slate-300`
                }`}
            >
              <div className="text-[11px] font-medium text-slate-500">{card.label}</div>
              <div className="text-xl font-bold text-slate-900 mt-1">{card.value}</div>
              {card.sub && <div className="text-[10px] text-slate-400 mt-0.5">{card.sub}</div>}
            </button>
          );
        })}
      </div>

      {/* Filters & Search Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          <div className="relative md:col-span-4">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search candidate name or email..."
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-3">
            <div className="flex items-center gap-1.5 text-xs bg-white border border-slate-200 rounded-xl px-2.5 py-2">
              <Briefcase className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <select
                aria-label="Filter by job title"
                value={selectedJobTitle}
                onChange={(e) => setSelectedJobTitle(e.target.value)}
                className="w-full bg-transparent text-slate-700 font-medium text-xs focus:outline-none cursor-pointer"
              >
                <option value="all">All Job Titles</option>
                {jobFilterOptions.map((jt) => (
                  <option key={jt} value={jt}>
                    {jt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter by shortlist status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Statuses</option>
              {SHORTLIST_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <div className="flex-1 flex items-center gap-1.5 text-xs bg-white border border-slate-200 rounded-xl px-2.5 py-2">
              <Calendar className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <select
                aria-label="Filter by shortlist date"
                value={datePreset}
                onChange={(e) => setDatePreset(e.target.value)}
                className="w-full bg-transparent text-slate-700 font-medium text-xs focus:outline-none cursor-pointer"
              >
                <option value="all">All Dates</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="last7">Last 7 Days</option>
                <option value="last30">Last 30 Days</option>
                <option value="custom">Custom Range</option>
              </select>
            </div>

            <div className="flex-1 flex items-center gap-1.5 text-xs bg-white border border-slate-200 rounded-xl px-2.5 py-2">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <select
                aria-label="Sort shortlisted candidates"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className="w-full bg-transparent text-slate-700 font-medium text-xs focus:outline-none cursor-pointer"
              >
                <option value="date-desc">Shortlisted: Newest</option>
                <option value="date-asc">Shortlisted: Oldest</option>
                <option value="score-desc">Fit Score: High-Low</option>
                <option value="score-asc">Fit Score: Low-High</option>
              </select>
            </div>
          </div>
        </div>

        {datePreset === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <div className="flex items-center gap-2">
              <label htmlFor="sl-date-start" className="font-semibold text-slate-600">
                Start Date:
              </label>
              <input
                id="sl-date-start"
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="sl-date-end" className="font-semibold text-slate-600">
                End Date:
              </label>
              <input
                id="sl-date-end"
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800"
              />
            </div>
          </div>
        )}

        {hasActiveFilters && (
          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
              Clear Filters
            </button>
          </div>
        )}
      </div>

      {/* Content: Loading / Error / Empty / Table */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2.5">
          <Loader2 className="w-7 h-7 text-blue-600 animate-spin mx-auto" />
          <p className="text-sm font-medium text-slate-700">Loading candidate shortlist...</p>
        </div>
      ) : loadError ? (
        <div className="bg-white rounded-2xl border border-rose-200 p-8 text-center space-y-3">
          <p className="text-sm font-semibold text-rose-700">{loadError}</p>
          <button
            type="button"
            onClick={loadShortlists}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700"
          >
            Try Again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto border border-emerald-100">
            <BookmarkCheck className="w-6 h-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">No candidates shortlisted yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            Shortlist candidates individually from the Candidates list or Candidate Evaluation page, or use Bulk Shortlist to shortlist multiple candidates for a job.
          </p>
          <button
            type="button"
            onClick={() => setBulkOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 shadow-sm"
          >
            <Users className="w-4 h-4" />
            Bulk Shortlist Candidates
          </button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-2.5">
          <p className="text-sm font-semibold text-slate-800">No matching shortlisted candidates</p>
          <p className="text-xs text-slate-500">Adjust your search or filter criteria.</p>
          <button
            type="button"
            onClick={clearFilters}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <>
          {/* Desktop Responsive Table */}
          <div className="hidden lg:block bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Candidate Name</th>
                    <th className="py-3 px-4">Job Title</th>
                    <th className="py-3 px-4">Job Fit Score</th>
                    <th className="py-3 px-4">Match Confidence</th>
                    <th className="py-3 px-4">Experience</th>
                    <th className="py-3 px-4">Key Skills</th>
                    <th className="py-3 px-4">Shortlisted By</th>
                    <th className="py-3 px-4 whitespace-nowrap">Shortlisted Date</th>
                    <th className="py-3 px-4">Current Status</th>
                    <th className="py-3 pr-5 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredItems.map((item) => {
                    const bandBadge = getFitBandBadge(item.fitBand);
                    const confidence = getMatchConfidence(item);
                    const statusStyle = getShortlistStatusBadge(item.status);
                    const busy = rowBusyId === item.id;
                    const initials = String(item.candidate_name || 'C')
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((n) => n[0])
                      .join('')
                      .toUpperCase();

                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3.5 px-4 align-top">
                          <div className="flex items-start gap-2.5">
                            <div className="w-8 h-8 rounded-lg bg-slate-900 text-white text-[11px] font-semibold flex items-center justify-center flex-shrink-0">
                              {initials}
                            </div>
                            <div className="min-w-0 max-w-[180px]">
                              <button
                                type="button"
                                onClick={() => openCandidateDetail(item, false)}
                                className="font-semibold text-slate-900 hover:text-blue-600 text-left truncate block w-full"
                              >
                                {item.candidate_name}
                              </button>
                              <div className="text-[11px] text-slate-500 truncate">
                                {item.candidate_email || 'No email'}
                              </div>
                              {item.notes && (
                                <div
                                  className="text-[11px] text-slate-600 mt-1 line-clamp-2 italic"
                                  title={item.notes}
                                >
                                  &quot;{item.notes}&quot;
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top max-w-[190px]">
                          <span className="font-medium text-slate-800 line-clamp-2">
                            {item.job_title || '—'}
                          </span>
                          {item.interview_process ? (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-semibold">
                              <GitBranch className="w-2.5 h-2.5" />
                              {item.interview_process.workflow_name_snapshot} (v{item.interview_process.workflow_version_number})
                            </span>
                          ) : item.job_active_workflow ? (
                            <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-medium">
                              Workflow: {item.job_active_workflow.name}
                            </span>
                          ) : null}
                        </td>

                        <td className="py-3.5 px-4 align-top whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-lg text-xs font-bold border ${bandBadge.scoreBg}`}
                          >
                            {item.fitScore}%
                          </span>
                          <div className="w-16 h-1.5 rounded-full bg-slate-100 overflow-hidden mt-1.5">
                            <div
                              className="h-full rounded-full bg-blue-600"
                              style={{ width: `${item.fitScore}%` }}
                            />
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top whitespace-nowrap">
                          {confidence ? (
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${confidence.className}`}
                              title={confidence.detail}
                            >
                              {confidence.label}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 align-top text-slate-700 whitespace-nowrap font-medium">
                          {item.experience || 'Not stated'}
                        </td>

                        <td className="py-3.5 px-4 align-top max-w-[170px]">
                          {(item.skills || []).length === 0 ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {item.skills.slice(0, 3).map((sk, idx) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px]"
                                >
                                  {sk}
                                </span>
                              ))}
                              {item.skills.length > 3 && (
                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px]">
                                  +{item.skills.length - 3}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3.5 px-4 align-top text-slate-700">
                          <div className="font-medium truncate max-w-[130px]" title={item.shortlisted_by_name}>
                            {item.shortlisted_by_name || '—'}
                          </div>
                        </td>

                        <td className="py-3.5 px-4 align-top text-slate-500 whitespace-nowrap">
                          {formatShortDate(item.shortlisted_at)}
                        </td>

                        <td className="py-3.5 px-4 align-top whitespace-nowrap">
                          <select
                            aria-label={`Shortlist status for ${item.candidate_name}`}
                            value={item.status}
                            disabled={busy}
                            onChange={(e) => handleStatusChange(item, e.target.value)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${statusStyle.badge}`}
                          >
                            {SHORTLIST_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="py-3.5 pr-5 pl-3 align-top text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {canManageWorkflows && (item.interview_process || item.status !== 'Rejected') && (
                              <button
                                type="button"
                                onClick={() => openInterviewProcessModal(item)}
                                title={
                                  item.interview_process
                                    ? 'View Interview Process'
                                    : 'Initiate Interview Process'
                                }
                                className={`p-1.5 rounded-lg transition-colors ${item.interview_process
                                  ? 'text-purple-600 bg-purple-50 hover:bg-purple-100'
                                  : 'text-slate-500 hover:text-purple-600 hover:bg-purple-50'
                                  }`}
                              >
                                <PlayCircle className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openCandidateDetail(item, false)}
                              title="View Candidate"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setResumeTarget(item)}
                              title="View Resume"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                            >
                              <FileText className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openCandidateDetail(item, true)}
                              title="View Evaluation"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 transition-colors"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditItem(item)}
                              title="Edit Shortlist Notes"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRemoveItem(item)}
                              title="Remove from Shortlist"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile / Tablet Responsive Cards */}
          <div className="lg:hidden space-y-3">
            {filteredItems.map((item) => {
              const bandBadge = getFitBandBadge(item.fitBand);
              const confidence = getMatchConfidence(item);
              const statusStyle = getShortlistStatusBadge(item.status);
              return (
                <div
                  key={item.id}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => openCandidateDetail(item, false)}
                        className="font-semibold text-sm text-slate-900 hover:text-blue-600 text-left truncate block"
                      >
                        {item.candidate_name}
                      </button>
                      <div className="text-xs font-medium text-blue-700 truncate">
                        {item.job_title}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        Shortlisted by {item.shortlisted_by_name} on {formatShortDate(item.shortlisted_at)}
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded-lg text-xs font-bold border ${bandBadge.scoreBg}`}>
                      {item.fitScore}%
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {confidence && (
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] border ${confidence.className}`}>
                        {confidence.label}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-600 font-medium">{item.experience}</span>
                  </div>

                  {item.notes && (
                    <p className="text-xs text-slate-600 italic bg-slate-50 border border-slate-200/70 rounded-lg p-2.5">
                      &quot;{item.notes}&quot;
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <select
                      aria-label={`Mobile status for ${item.candidate_name}`}
                      value={item.status}
                      disabled={rowBusyId === item.id}
                      onChange={(e) => handleStatusChange(item, e.target.value)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${statusStyle.badge}`}
                    >
                      {SHORTLIST_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openCandidateDetail(item, false)}
                        className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => setResumeTarget(item)}
                        className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700"
                      >
                        Resume
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditItem(item)}
                        className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700"
                      >
                        Notes
                      </button>
                      <button
                        type="button"
                        onClick={() => setRemoveItem(item)}
                        className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-600 border border-rose-200"
                      >
                        Remove
                      </button>
                      {canManageWorkflows && (item.interview_process || item.status !== 'Rejected') && (
                        <button
                          type="button"
                          onClick={() => openInterviewProcessModal(item)}
                          className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-purple-50 text-purple-700 border border-purple-200"
                        >
                          {item.interview_process ? 'Interview Process' : 'Initiate Interview'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <BulkShortlistModal
        open={bulkOpen}
        candidates={candidates}
        saving={actionBusy}
        onConfirm={handleBulkConfirm}
        onClose={() => !actionBusy && setBulkOpen(false)}
      />

      <EditShortlistNotesModal
        open={Boolean(editItem)}
        shortlistItem={editItem}
        saving={actionBusy}
        onSave={async (id, notes) => {
          await handleSaveNotes(id, notes);
          if (assistantDraft && onAssistantDraftSaved) onAssistantDraftSaved();
        }}
        onClose={() => !actionBusy && setEditItem(null)}
      />

      {assistantDraft && assistantDraft.appliedToForm && (
        <div className="pt-2">
          <DraftStatusBanner
            draft={assistantDraft}
            actionHint="Candidate Shortlist note draft applied. Save notes or status manually."
            onDiscard={onDiscardAssistantDraft}
          />
        </div>
      )}

      <RemoveShortlistModal
        open={Boolean(removeItem)}
        shortlistItem={removeItem}
        saving={actionBusy}
        onConfirm={handleRemove}
        onClose={() => !actionBusy && setRemoveItem(null)}
      />

      <ResumePreviewModal
        open={Boolean(resumeTarget)}
        candidateId={resumeTarget?.candidate_id}
        candidateName={resumeTarget?.candidate_name}
        onClose={() => setResumeTarget(null)}
      />

      <InitiateInterviewModal
        open={processModal.open}
        shortlistItem={processModal.item}
        existingProcess={processModal.existingProcess}
        availableWorkflow={processModal.availableWorkflow}
        loadingContext={processModal.loading}
        saving={processModal.saving}
        onConfirm={handleConfirmInitiateProcess}
        onOpenWorkflows={onOpenWorkflows}
        onClose={() =>
          !processModal.saving &&
          setProcessModal({
            open: false,
            item: null,
            existingProcess: null,
            availableWorkflow: null,
            loading: false,
            saving: false
          })
        }
      />
    </div>
  );
}
