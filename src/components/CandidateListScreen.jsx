import React, { useState, useMemo } from 'react';
import {
  Search,
  ArrowUpDown,
  UploadCloud,
  GitCompare,
  ArrowRight,
  X,
  Trash2,
  RefreshCw,
  Info,
  FileText,
  Loader2,
  Calendar,
  BookmarkPlus,
  BookmarkCheck,
  Users,
  History
} from 'lucide-react';
import toast from 'react-hot-toast';
import { getFitBandBadge } from '../mock/candidatesData';
import JobTitleAutocomplete from './JobTitleAutocomplete';
import {
  formatShortDate,
  getEvaluationStatusBadge,
  getMatchConfidence,
  matchesUploadDateFilter
} from '../utils/format';
import { getShortlistStatusBadge } from '../utils/shortlist';
import { shortlistCandidate, bulkShortlistCandidates } from '../services/api';
import { ShortlistSingleModal, BulkShortlistModal } from './ShortlistModals';

export default function CandidateListScreen({
  candidates,
  jobMasters = [],
  jobData,
  loading = false,
  canManageCandidates = true,
  canShortlist = false,
  onShortlistChanged,
  onViewProfile,
  onViewTimeline = null,
  onCompare,
  onNavigateUpload,
  selectedForCompare,
  setSelectedForCompare,
  onDeleteCandidate,
  onClearAllCandidates,
  onReevaluateAll,
  isReevaluating = false,
  notice = '',
  onDismissNotice
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBand, setSelectedBand] = useState('All');
  const [jobTitleQuery, setJobTitleQuery] = useState('');
  const [selectedJobFilter, setSelectedJobFilter] = useState(null);
  const [datePreset, setDatePreset] = useState('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [sortBy, setSortBy] = useState('score-desc');
  const [shortlistTarget, setShortlistTarget] = useState(null);
  const [bulkShortlistOpen, setBulkShortlistOpen] = useState(false);
  const [shortlistSaving, setShortlistSaving] = useState(false);

  const handleConfirmSingleShortlist = async (payload) => {
    setShortlistSaving(true);
    try {
      await shortlistCandidate(payload);
      setShortlistTarget(null);
      toast.success('Candidate shortlisted.');
      if (onShortlistChanged) await onShortlistChanged();
    } catch (err) {
      toast.error(err?.message || 'Failed to shortlist candidate.');
    } finally {
      setShortlistSaving(false);
    }
  };

  const handleConfirmBulkShortlist = async (payload) => {
    setShortlistSaving(true);
    try {
      const res = await bulkShortlistCandidates(payload);
      setBulkShortlistOpen(false);
      toast.success(
        `Shortlisted ${res.created_count} candidate${res.created_count === 1 ? '' : 's'}.`
      );
      if (onShortlistChanged) await onShortlistChanged();
    } catch (err) {
      toast.error(err?.message || 'Failed to bulk shortlist candidates.');
    } finally {
      setShortlistSaving(false);
    }
  };

  // Combine Job Master records with any historical candidate job titles not in Job Master
  const jobFilterOptions = useMemo(() => {
    const byLowerTitle = new Map();
    const list = [];
    (jobMasters || []).forEach((jm) => {
      const key = (jm.job_title || '').trim().toLowerCase();
      if (key && !byLowerTitle.has(key)) {
        byLowerTitle.set(key, jm);
        list.push(jm);
      }
    });
    candidates.forEach((c) => {
      const t = (c.job?.title || '').trim();
      const key = t.toLowerCase();
      if (t && !byLowerTitle.has(key)) {
        const synthetic = {
          id: c.jobMasterId ? c.jobMasterId : `hist-${key}`,
          job_title: t,
          department: '',
          required_skills: []
        };
        byLowerTitle.set(key, synthetic);
        list.push(synthetic);
      }
    });
    return list;
  }, [jobMasters, candidates]);

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
    selectedBand !== 'All' ||
    jobTitleQuery.trim() ||
    selectedJobFilter ||
    datePreset !== 'all' ||
    customStartDate ||
    customEndDate
  );

  const clearAllFilters = () => {
    setSearchQuery('');
    setSelectedBand('All');
    setJobTitleQuery('');
    setSelectedJobFilter(null);
    setDatePreset('all');
    setCustomStartDate('');
    setCustomEndDate('');
  };

  const toggleSelectCandidate = (candidate) => {
    const isAlreadySelected = selectedForCompare.some((c) => c.id === candidate.id);
    if (isAlreadySelected) {
      setSelectedForCompare((prev) => prev.filter((c) => c.id !== candidate.id));
    } else if (selectedForCompare.length >= 2) {
      setSelectedForCompare([selectedForCompare[1], candidate]);
    } else {
      setSelectedForCompare((prev) => [...prev, candidate]);
    }
  };

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const jq = jobTitleQuery.trim().toLowerCase();

    return candidates
      .filter((c) => {
        const matchesSearch =
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.role.toLowerCase().includes(q) ||
          (c.job?.title || '').toLowerCase().includes(q) ||
          (c.filename || '').toLowerCase().includes(q) ||
          c.skills.some((s) => s.toLowerCase().includes(q)) ||
          (c.topStrength || '').toLowerCase().includes(q);

        const matchesBand = selectedBand === 'All' || c.fitBand === selectedBand;

        let matchesJob = true;
        if (selectedJobFilter) {
          const isNumericMasterId = typeof selectedJobFilter.id === 'number';
          const matchesMasterId = isNumericMasterId && c.jobMasterId === selectedJobFilter.id;
          const matchesTitle =
            (c.job?.title || '').trim().toLowerCase() ===
            (selectedJobFilter.job_title || '').trim().toLowerCase();
          matchesJob = matchesMasterId || matchesTitle;
        } else if (jq) {
          matchesJob = (c.job?.title || '').toLowerCase().includes(jq);
        }

        const matchesDate = matchesUploadDateFilter(
          c.uploaded_at,
          datePreset,
          customStartDate,
          customEndDate
        );

        return matchesSearch && matchesBand && matchesJob && matchesDate;
      })
      .sort((a, b) => {
        if (sortBy === 'score-desc') return b.fitScore - a.fitScore;
        if (sortBy === 'score-asc') return a.fitScore - b.fitScore;
        if (sortBy === 'exp-desc') return b.experienceYears - a.experienceYears;
        if (sortBy === 'date-desc') return (b.dbId || 0) - (a.dbId || 0);
        if (sortBy === 'name-asc') return a.name.localeCompare(b.name);
        return 0;
      });
  }, [
    candidates,
    searchQuery,
    selectedBand,
    selectedJobFilter,
    jobTitleQuery,
    datePreset,
    customStartDate,
    customEndDate,
    sortBy
  ]);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {/* Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-900">{filteredCandidates.length}</span>
          <span>of</span>
          <span className="font-semibold text-slate-900">{candidates.length}</span>
          <span>candidate{candidates.length === 1 ? '' : 's'}</span>
          {jobData?.title && (
            <>
              <span className="text-slate-300">•</span>
              <span>
                Active screening role:{' '}
                <strong className="text-slate-800">{jobData.title}</strong>
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canManageCandidates && onReevaluateAll && candidates.length > 0 && (
            <button
              type="button"
              onClick={onReevaluateAll}
              disabled={isReevaluating}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors disabled:opacity-60"
              title="Re-evaluate all candidates against the active job description"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-blue-600 ${isReevaluating ? 'animate-spin' : ''}`} />
              {isReevaluating ? 'Evaluating...' : 'Re-evaluate All'}
            </button>
          )}

          {canManageCandidates && onClearAllCandidates && candidates.length > 0 && (
            <button
              type="button"
              onClick={onClearAllCandidates}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50 shadow-xs transition-colors"
              title="Delete all candidate records"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear All
            </button>
          )}

          {canManageCandidates && onNavigateUpload && (
            <button
              type="button"
              onClick={onNavigateUpload}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors"
            >
              <UploadCloud className="w-3.5 h-3.5 text-blue-600" />
              Upload Resumes
            </button>
          )}

          {canShortlist && candidates.length > 0 && (
            <button
              type="button"
              onClick={() => setBulkShortlistOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors"
            >
              <Users className="w-3.5 h-3.5" />
              Bulk Shortlist
            </button>
          )}

          <button
            type="button"
            onClick={() => onCompare(selectedForCompare)}
            disabled={selectedForCompare.length !== 2}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${selectedForCompare.length === 2
                ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
                : 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
              }`}
          >
            <GitCompare className="w-3.5 h-3.5" />
            Compare ({selectedForCompare.length}/2)
          </button>
        </div>
      </div>

      {/* Warning / Fallback Banner */}
      {notice && (
        <div className="p-3.5 px-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start justify-between gap-3 text-xs text-amber-900">
          <div className="flex items-start gap-2.5">
            <Info className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
          {onDismissNotice && (
            <button
              type="button"
              onClick={onDismissNotice}
              className="text-amber-500 hover:text-amber-700 p-0.5"
              aria-label="Dismiss notice"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Comparison Selection Bar */}
      {selectedForCompare.length > 0 && (
        <div className="p-3 px-4 rounded-xl bg-blue-50 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-blue-900">
          <div className="flex items-center gap-2.5">
            <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center font-bold text-[11px] flex-shrink-0">
              {selectedForCompare.length}
            </span>
            <span>
              {selectedForCompare.length === 1 ? (
                <>
                  Selected <strong>{selectedForCompare[0].name}</strong>. Select one more candidate to compare side-by-side.
                </>
              ) : (
                <>
                  Ready to compare <strong>{selectedForCompare[0].name}</strong> and{' '}
                  <strong>{selectedForCompare[1].name}</strong>.
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {selectedForCompare.length === 2 && (
              <button
                type="button"
                onClick={() => onCompare(selectedForCompare)}
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 transition-colors"
              >
                Open Comparison
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedForCompare([])}
              className="p-1 text-blue-500 hover:text-blue-700"
              title="Clear selection"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Combined Filters Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3.5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          {/* Search candidate / filename / skills */}
          <div className="relative md:col-span-4">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, filename, skill, or insight..."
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

          {/* Searchable Autocomplete Job Title Filter */}
          <div className="md:col-span-4">
            <JobTitleAutocomplete
              id="candidates-job-filter"
              value={jobTitleQuery}
              jobs={jobFilterOptions}
              selectedJob={selectedJobFilter}
              onChangeText={(text) => {
                setJobTitleQuery(text);
                if (selectedJobFilter && text !== selectedJobFilter.job_title) {
                  setSelectedJobFilter(null);
                }
              }}
              onSelectJob={(job) => {
                setSelectedJobFilter(job);
                setJobTitleQuery(job.job_title);
              }}
              onClear={() => {
                setSelectedJobFilter(null);
                setJobTitleQuery('');
              }}
              placeholder="Filter by Job Title..."
              emptyText="No Job Master records available."
              allowCustomText={false}
              inputClassName="!text-xs"
            />
          </div>

          {/* Upload Date Preset Filter */}
          <div className="md:col-span-2">
            <div className="flex items-center gap-1.5 text-xs bg-white border border-slate-200 rounded-xl px-2.5 py-2">
              <Calendar className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <select
                value={datePreset}
                onChange={(e) => setDatePreset(e.target.value)}
                aria-label="Filter by upload date"
                className="w-full bg-transparent text-slate-700 font-medium text-xs focus:outline-none cursor-pointer"
              >
                <option value="all">All Dates</option>
                <option value="today">Today</option>
                <option value="yesterday">Yesterday</option>
                <option value="last7">Last 7 Days</option>
                <option value="last30">Last 30 Days</option>
                <option value="custom">Custom Date Range</option>
              </select>
            </div>
          </div>

          {/* Sort Dropdown */}
          <div className="md:col-span-2">
            <div className="flex items-center gap-1.5 text-xs bg-white border border-slate-200 rounded-xl px-2.5 py-2">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                aria-label="Sort candidates"
                className="w-full bg-transparent text-slate-700 font-medium text-xs focus:outline-none cursor-pointer"
              >
                <option value="score-desc">Job Fit Score: High-Low</option>
                <option value="score-asc">Job Fit Score: Low-High</option>
                <option value="exp-desc">Experience: High-Low</option>
                <option value="date-desc">Uploaded: Newest</option>
                <option value="name-asc">Name: A to Z</option>
              </select>
            </div>
          </div>
        </div>

        {/* Custom Date Range Inputs */}
        {datePreset === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <div className="flex items-center gap-2">
              <label htmlFor="date-start" className="font-semibold text-slate-600">
                Start Date:
              </label>
              <input
                id="date-start"
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>
            <div className="flex items-center gap-2">
              <label htmlFor="date-end" className="font-semibold text-slate-600">
                End Date:
              </label>
              <input
                id="date-end"
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>
          </div>
        )}

        {/* Match Category Filter Pills + Clear Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-slate-100">
          <div className="flex items-center flex-wrap bg-slate-100 p-1 rounded-lg text-xs font-medium text-slate-600">
            {['All', 'Strong Fit', 'Good Fit', 'Moderate Fit', 'Low Fit'].map((band) => (
              <button
                key={band}
                type="button"
                onClick={() => setSelectedBand(band)}
                className={`px-2.5 py-1 rounded-md transition-colors ${selectedBand === band
                    ? 'bg-white text-slate-900 font-semibold shadow-xs'
                    : 'hover:text-slate-900'
                  }`}
              >
                {band}
              </button>
            ))}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
              Clear Filters
            </button>
          )}
        </div>
      </div>

      {/* Loading / Empty / Table */}
      {loading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-3">
          <Loader2 className="w-7 h-7 text-blue-600 animate-spin mx-auto" />
          <p className="text-sm font-medium text-slate-700">Loading candidates...</p>
          <p className="text-xs text-slate-400">Retrieving saved candidate evaluations from database.</p>
        </div>
      ) : candidates.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto border border-blue-100">
            <UploadCloud className="w-6 h-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">
            {canManageCandidates ? 'No candidates screened yet' : 'No assigned interviews yet'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            {canManageCandidates
              ? 'Upload PDF or DOCX resumes in Resume Screening to extract candidate details, verify requirement matches, and view ranked Job Fit Scores.'
              : 'Candidates assigned to you by an Admin or HR recruiter will appear here along with their resume and job evaluation details.'}
          </p>
          {canManageCandidates && onNavigateUpload && (
            <div className="pt-1">
              <button
                type="button"
                onClick={onNavigateUpload}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors shadow-sm"
              >
                <UploadCloud className="w-4 h-4" />
                Go to Resume Screening
              </button>
            </div>
          )}
        </div>
      ) : filteredCandidates.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-2.5">
          <p className="text-sm font-semibold text-slate-800">No matching candidates</p>
          <p className="text-xs text-slate-500">
            No candidates match the selected Job Title, upload date, or search filters.
          </p>
          <button
            type="button"
            onClick={clearAllFilters}
            className="mt-1 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 pl-5 pr-2 w-10 text-center">Sel</th>
                    <th className="py-3 px-4">Candidate</th>
                    <th className="py-3 px-4">Job Title</th>
                    <th className="py-3 px-4">Confidence Score</th>
                    <th className="py-3 px-4">Match Category</th>
                    <th className="py-3 px-4">Match Confidence</th>
                    <th className="py-3 px-4">Experience</th>
                    <th className="py-3 px-4">Skills</th>
                    <th className="py-3 px-4 whitespace-nowrap">Uploaded Date</th>
                    <th className="py-3 px-4">Evaluation Status</th>
                    <th className="py-3 pr-5 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredCandidates.map((candidate) => {
                    const isSelected = selectedForCompare.some((c) => c.id === candidate.id);
                    const bandBadge = getFitBandBadge(candidate.fitBand);
                    const evalBadge = getEvaluationStatusBadge(candidate.evaluationStatus);
                    const confidence = getMatchConfidence(candidate);
                    const initials = candidate.name
                      .split(/\s+/)
                      .filter(Boolean)
                      .slice(0, 2)
                      .map((n) => n[0])
                      .join('')
                      .toUpperCase();

                    return (
                      <tr
                        key={candidate.id}
                        onClick={() => onViewProfile(candidate)}
                        className={`hover:bg-slate-50/90 transition-colors cursor-pointer ${isSelected ? 'bg-blue-50/40' : ''
                          }`}
                      >
                        <td
                          className="py-4 pl-5 pr-2 text-center align-top"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectCandidate(candidate)}
                            className="w-4 h-4 mt-1 rounded text-blue-600 focus:ring-blue-500 border-slate-300 cursor-pointer"
                            aria-label={`Select ${candidate.name} for comparison`}
                          />
                        </td>

                        {/* Candidate Name & Resume Filename */}
                        <td className="py-4 px-4 align-top">
                          <div className="flex items-start gap-3">
                            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white font-semibold text-xs flex items-center justify-center flex-shrink-0">
                              {initials || 'C'}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 hover:text-blue-600 transition-colors">
                                {candidate.name}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate max-w-[180px]">
                                {candidate.role}
                              </div>
                              {candidate.filename && (
                                <div className="flex items-center gap-1 text-[11px] text-slate-400 mt-1 truncate max-w-[190px]">
                                  <FileText className="w-3 h-3 flex-shrink-0" />
                                  <span className="truncate" title={candidate.filename}>
                                    {candidate.filename}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Job Title */}
                        <td className="py-4 px-4 align-top max-w-[170px]">
                          <span className="font-medium text-slate-800 line-clamp-2" title={candidate.job?.title || ''}>
                            {candidate.job?.title || <span className="text-slate-400">—</span>}
                          </span>
                        </td>

                        {/* Job Fit Score */}
                        <td className="py-4 px-4 align-top whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-lg text-xs font-bold border ${bandBadge.scoreBg}`}
                            >
                              {candidate.fitScore}%
                            </span>
                            {candidate.scoreBreakdown && (
                              <span className="text-[11px] text-slate-500">
                                {candidate.scoreBreakdown.mustHavesMet}
                              </span>
                            )}
                          </div>
                          <div className="w-20 h-1.5 rounded-full bg-slate-100 overflow-hidden mt-1.5">
                            <div
                              className="h-full rounded-full bg-blue-600"
                              style={{ width: `${candidate.fitScore}%` }}
                            />
                          </div>
                        </td>

                        {/* Match Category */}
                        <td className="py-4 px-4 align-top whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${bandBadge.bg}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${bandBadge.pill}`} />
                            {candidate.fitBand}
                          </span>
                        </td>

                        {/* Match Confidence */}
                        <td className="py-4 px-4 align-top whitespace-nowrap">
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

                        {/* Relevant Experience */}
                        <td className="py-4 px-4 align-top font-medium text-slate-700 whitespace-nowrap">
                          {candidate.experience}
                        </td>

                        {/* Skills */}
                        <td className="py-4 px-4 align-top max-w-[180px]">
                          {candidate.skills.length === 0 ? (
                            <span className="text-[11px] text-slate-400">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {candidate.skills.slice(0, 3).map((skill, idx) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium"
                                >
                                  {skill}
                                </span>
                              ))}
                              {candidate.skills.length > 3 && (
                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px] font-medium">
                                  +{candidate.skills.length - 3}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Uploaded Date */}
                        <td className="py-4 px-4 align-top text-[11px] text-slate-500 whitespace-nowrap">
                          {formatShortDate(candidate.uploaded_at)}
                        </td>

                        {/* Evaluation Status */}
                        <td className="py-4 px-4 align-top whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${evalBadge.className}`}
                            title={candidate.evaluationError || ''}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${evalBadge.dotClass}`} />
                            {evalBadge.label}
                          </span>
                        </td>

                        {/* Actions: Shortlist, View & Delete */}
                        <td
                          className="py-4 pr-5 pl-3 align-top text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-end gap-1.5">
                            {canShortlist && (
                              candidate.activeShortlist ? (
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                                    getShortlistStatusBadge(candidate.activeShortlist.status).badge
                                  }`}
                                  title={`Shortlisted by ${candidate.activeShortlist.shortlisted_by_name || 'HR'}`}
                                >
                                  <BookmarkCheck className="w-3 h-3" />
                                  {candidate.activeShortlist.status}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setShortlistTarget(candidate)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-600 hover:text-white transition-colors"
                                  title="Shortlist candidate"
                                >
                                  <BookmarkPlus className="w-3 h-3" />
                                  Shortlist
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onViewProfile(candidate);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-800 hover:bg-blue-600 hover:text-white transition-colors"
                            >
                              View
                              <ArrowRight className="w-3 h-3" />
                            </button>
                            {onViewTimeline && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onViewTimeline(candidate);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-600 hover:text-white transition-colors"
                                title="View Candidate Timeline"
                              >
                                <History className="w-3 h-3" />
                                Timeline
                              </button>
                            )}
                            {canManageCandidates && onDeleteCandidate && (
                              <button
                                type="button"
                                onClick={() => onDeleteCandidate(candidate)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                                title="Delete candidate"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {filteredCandidates.map((candidate) => {
              const isSelected = selectedForCompare.some((c) => c.id === candidate.id);
              const bandBadge = getFitBandBadge(candidate.fitBand);
              const evalBadge = getEvaluationStatusBadge(candidate.evaluationStatus);
              const confidence = getMatchConfidence(candidate);

              return (
                <div
                  key={candidate.id}
                  onClick={() => onViewProfile(candidate)}
                  className={`bg-white rounded-xl border p-4 space-y-3 shadow-xs cursor-pointer ${isSelected ? 'border-blue-400 bg-blue-50/20' : 'border-slate-200'
                    }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => toggleSelectCandidate(candidate)}
                        className="w-4 h-4 mt-1 rounded text-blue-600 border-slate-300"
                        aria-label={`Select ${candidate.name} for comparison`}
                      />
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-slate-900 truncate">
                          {candidate.name}
                        </div>
                        {candidate.job?.title && (
                          <div className="text-xs font-medium text-blue-700 truncate">
                            {candidate.job.title}
                          </div>
                        )}
                        {candidate.filename && (
                          <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5 truncate">
                            <FileText className="w-3 h-3 flex-shrink-0" />
                            {candidate.filename}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="text-right flex-shrink-0">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-lg text-xs font-bold border ${bandBadge.scoreBg}`}
                      >
                        {candidate.fitScore}%
                      </span>
                      <div className="text-[10px] text-slate-400 mt-1">
                        {formatShortDate(candidate.uploaded_at)}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${bandBadge.bg}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${bandBadge.pill}`} />
                      {candidate.fitBand}
                    </span>
                    {confidence && (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${confidence.className}`}
                      >
                        {confidence.label}
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${evalBadge.className}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${evalBadge.dotClass}`} />
                      {evalBadge.label}
                    </span>
                    <span className="text-[11px] text-slate-600 font-medium">
                      {candidate.experience}
                    </span>
                  </div>

                  {candidate.skills.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {candidate.skills.slice(0, 4).map((skill, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px]"
                        >
                          {skill}
                        </span>
                      ))}
                    </div>
                  )}

                  <div
                    className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {canManageCandidates && onDeleteCandidate ? (
                      <button
                        type="button"
                        onClick={() => onDeleteCandidate(candidate)}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : (
                      <span />
                    )}

                    <div className="flex items-center gap-1.5">
                      {canShortlist && !candidate.activeShortlist && (
                        <button
                          type="button"
                          onClick={() => setShortlistTarget(candidate)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                          Shortlist
                        </button>
                      )}
                      {canShortlist && candidate.activeShortlist && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                            getShortlistStatusBadge(candidate.activeShortlist.status).badge
                          }`}
                        >
                          {candidate.activeShortlist.status}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => onViewProfile(candidate)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700"
                      >
                        View Report
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <ShortlistSingleModal
        open={Boolean(shortlistTarget)}
        candidate={shortlistTarget}
        saving={shortlistSaving}
        onConfirm={handleConfirmSingleShortlist}
        onClose={() => !shortlistSaving && setShortlistTarget(null)}
      />

      <BulkShortlistModal
        open={bulkShortlistOpen}
        candidates={candidates}
        saving={shortlistSaving}
        onConfirm={handleConfirmBulkShortlist}
        onClose={() => !shortlistSaving && setBulkShortlistOpen(false)}
      />
    </div>
  );
}
