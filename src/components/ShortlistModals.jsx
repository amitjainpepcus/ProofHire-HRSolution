import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  BookmarkCheck,
  Users,
  AlertTriangle,
  FileText,
  Loader2,
  CheckCircle2,
  Briefcase,
  Download
} from 'lucide-react';
import toast from 'react-hot-toast';
import { SHORTLIST_STATUSES } from '../utils/shortlist';
import { getCandidateResumeText, downloadCandidateResume } from '../services/api';
import { formatShortDate } from '../utils/format';

export function ShortlistSingleModal({
  open,
  candidate,
  saving = false,
  onConfirm,
  onClose
}) {
  const [status, setStatus] = useState('Shortlisted');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setStatus('Shortlisted');
    setNotes('');
    setError('');
  }, [open, candidate]);

  if (!open || !candidate) return null;

  const jobTitle = candidate.job?.title || '';
  const jobId = candidate.jobId || candidate.job?.id || null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!jobId) {
      setError('This candidate is not associated with an evaluated job.');
      return;
    }
    setError('');
    onConfirm({
      candidate_id: candidate.dbId || Number(String(candidate.id).replace(/^cand-/, '')),
      job_id: jobId,
      status,
      notes: notes.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortlist-single-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center justify-center flex-shrink-0">
              <BookmarkCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 id="shortlist-single-title" className="text-sm font-semibold text-slate-900">
                Shortlist Candidate
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Add <strong>{candidate.name}</strong> to the job shortlist.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
              Associated Job
            </div>
            <div className="font-semibold text-slate-900 flex items-center gap-1.5">
              <Briefcase className="w-3.5 h-3.5 text-blue-600" />
              <span>{jobTitle || 'No job associated'}</span>
            </div>
            <div className="text-[11px] text-slate-500">
              Job Fit Score: <strong className="text-slate-800">{candidate.fitScore}%</strong>
            </div>
          </div>

          <div>
            <label htmlFor="shortlist-status-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Shortlist Status
            </label>
            <select
              id="shortlist-status-select"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              {SHORTLIST_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="shortlist-notes-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Shortlist Note / Reason
            </label>
            <textarea
              id="shortlist-notes-input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Strong backend architecture and verified PostgreSQL experience."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          {error && (
            <p role="alert" className="text-xs text-rose-600 font-medium">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !jobId}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Confirm Shortlist
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function BulkShortlistModal({
  open,
  candidates = [],
  saving = false,
  onConfirm,
  onClose
}) {
  const [selectedJobId, setSelectedJobId] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [status, setStatus] = useState('Shortlisted');
  const [notes, setNotes] = useState('');
  const [confirmStep, setConfirmStep] = useState(false);
  const [error, setError] = useState('');

  const availableJobs = useMemo(() => {
    const byId = new Map();
    candidates.forEach((c) => {
      const jid = c.jobId || c.job?.id;
      const title = c.job?.title;
      if (jid && title && !byId.has(String(jid))) {
        byId.set(String(jid), { jobId: String(jid), title });
      }
    });
    return Array.from(byId.values());
  }, [candidates]);

  useEffect(() => {
    if (!open) return;
    const firstJob = availableJobs[0]?.jobId || '';
    setSelectedJobId(firstJob);
    setSelectedIds([]);
    setStatus('Shortlisted');
    setNotes('');
    setConfirmStep(false);
    setError('');
  }, [open, availableJobs]);

  const candidatesForJob = useMemo(() => {
    if (!selectedJobId) return [];
    return candidates.filter((c) => String(c.jobId || c.job?.id) === String(selectedJobId));
  }, [candidates, selectedJobId]);

  const eligibleCandidates = useMemo(
    () => candidatesForJob.filter((c) => !c.activeShortlist),
    [candidatesForJob]
  );

  if (!open) return null;

  const selectedJobObj = availableJobs.find((j) => j.jobId === String(selectedJobId));

  const toggleId = (dbId) => {
    setError('');
    setSelectedIds((prev) =>
      prev.includes(dbId) ? prev.filter((id) => id !== dbId) : [...prev, dbId]
    );
  };

  const toggleAllEligible = () => {
    setError('');
    const eligibleIds = eligibleCandidates.map((c) => c.dbId || Number(String(c.id).replace(/^cand-/, '')));
    if (selectedIds.length === eligibleIds.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(eligibleIds);
    }
  };

  const handleProceed = (e) => {
    e.preventDefault();
    if (!selectedJobId) {
      setError('Select a job first.');
      return;
    }
    if (selectedIds.length === 0) {
      setError('Select at least one eligible candidate for this job.');
      return;
    }
    setError('');
    if (!confirmStep) {
      setConfirmStep(true);
      return;
    }
    onConfirm({
      candidate_ids: selectedIds,
      job_id: Number(selectedJobId),
      status,
      notes: notes.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-shortlist-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center flex-shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 id="bulk-shortlist-title" className="text-base font-semibold text-slate-900">
                Bulk Shortlist Candidates
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Select a job, choose matching candidates, and shortlist them together.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleProceed} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="bulk-job-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Target Job <span className="text-rose-500">*</span>
              </label>
              <select
                id="bulk-job-select"
                value={selectedJobId}
                disabled={confirmStep}
                onChange={(e) => {
                  setSelectedJobId(e.target.value);
                  setSelectedIds([]);
                  setConfirmStep(false);
                }}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-900 bg-white disabled:bg-slate-100"
              >
                {availableJobs.length === 0 && <option value="">No screened jobs available</option>}
                {availableJobs.map((j) => (
                  <option key={j.jobId} value={j.jobId}>
                    {j.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="bulk-status-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Initial Status
              </label>
              <select
                id="bulk-status-select"
                value={status}
                disabled={confirmStep}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-xs font-medium text-slate-900 bg-white disabled:bg-slate-100"
              >
                {SHORTLIST_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!confirmStep ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    Candidates for {selectedJobObj?.title || 'Job'} ({selectedIds.length} selected)
                  </span>
                  {eligibleCandidates.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleAllEligible}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-700"
                    >
                      {selectedIds.length === eligibleCandidates.length
                        ? 'Deselect All'
                        : `Select All Eligible (${eligibleCandidates.length})`}
                    </button>
                  )}
                </div>

                <div className="max-h-56 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {candidatesForJob.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No candidates are associated with this job.
                    </div>
                  ) : (
                    candidatesForJob.map((c) => {
                      const dbId = c.dbId || Number(String(c.id).replace(/^cand-/, ''));
                      const already = Boolean(c.activeShortlist);
                      const checked = selectedIds.includes(dbId);
                      return (
                        <label
                          key={c.id}
                          className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs ${
                            already
                              ? 'bg-slate-50 opacity-65 cursor-not-allowed'
                              : 'hover:bg-slate-50 cursor-pointer'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={already}
                              onChange={() => toggleId(dbId)}
                              className="w-4 h-4 rounded text-blue-600 border-slate-300"
                            />
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 truncate">{c.name}</div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {c.email} · {c.experience}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 font-bold text-[11px]">
                              {c.fitScore}%
                            </span>
                            {already && (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                                Already {c.activeShortlist.status}
                              </span>
                            )}
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="bulk-shortlist-notes" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Shared Shortlist Note / Reason
                </label>
                <textarea
                  id="bulk-shortlist-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional note recorded on each shortlisted candidate..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400"
                />
              </div>
            </>
          ) : (
            <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-blue-600" />
                Confirm Bulk Shortlist
              </div>
              <p className="leading-relaxed">
                You are about to shortlist <strong>{selectedIds.length}</strong> candidate
                {selectedIds.length === 1 ? '' : 's'} for{' '}
                <strong>{selectedJobObj?.title}</strong> with status <strong>{status}</strong>.
              </p>
              {notes.trim() && (
                <p className="text-[11px] text-blue-800 italic">Note: &quot;{notes.trim()}&quot;</p>
              )}
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-600 font-medium">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            {confirmStep ? (
              <button
                type="button"
                onClick={() => setConfirmStep(false)}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Back
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving || availableJobs.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {confirmStep
                ? `Shortlist ${selectedIds.length} Candidate${selectedIds.length === 1 ? '' : 's'}`
                : 'Review & Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function EditShortlistNotesModal({
  open,
  shortlistItem,
  saving = false,
  onSave,
  onClose
}) {
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!open || !shortlistItem) return;
    setNotes(shortlistItem.notes || '');
  }, [open, shortlistItem]);

  if (!open || !shortlistItem) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    onSave(shortlistItem.id, notes.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-notes-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h3 id="edit-notes-title" className="text-sm font-semibold text-slate-900">
              Edit Shortlist Notes
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {shortlistItem.candidate_name} · {shortlistItem.job_title}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <textarea
            rows={4}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Add shortlist notes, role alignment comments, or next steps..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save Notes
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function RemoveShortlistModal({
  open,
  shortlistItem,
  saving = false,
  onConfirm,
  onClose
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setReason('');
    setError('');
  }, [open, shortlistItem]);

  if (!open || !shortlistItem) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('Please enter a mandatory reason for removing this candidate.');
      return;
    }
    setError('');
    onConfirm(shortlistItem.id, reason.trim());
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="remove-shortlist-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center flex-shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 id="remove-shortlist-title" className="text-sm font-semibold text-slate-900">
                Remove from Shortlist?
              </h3>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                Removing <strong>{shortlistItem.candidate_name}</strong> from{' '}
                <strong>{shortlistItem.job_title}</strong> keeps the candidate profile and records the removal reason in shortlist history.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="remove-reason-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Removal Reason <span className="text-rose-500">*</span>
            </label>
            <textarea
              id="remove-reason-input"
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError('');
              }}
              placeholder="e.g., Position filled, salary mismatch, or candidate withdrew..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
            />
            {error && (
              <p role="alert" className="mt-1.5 text-xs text-rose-600 font-medium">
                {error}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Remove Candidate
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function ResumePreviewModal({ open, candidateId, candidateName, onClose }) {
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [resumeData, setResumeData] = useState(null);

  useEffect(() => {
    if (!open || !candidateId) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    getCandidateResumeText(candidateId)
      .then((res) => {
        if (active) setResumeData(res);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Failed to load resume text.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, candidateId]);

  const handleDownload = async () => {
    if (!candidateId) return;
    setDownloading(true);
    try {
      await downloadCandidateResume(
        candidateId,
        resumeData?.filename || `${candidateName || 'candidate'}-resume`
      );
      toast.success('Resume download started.');
    } catch (err) {
      toast.error(err?.message || 'Failed to download resume.');
    } finally {
      setDownloading(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resume-preview-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center flex-shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="resume-preview-title" className="text-sm font-semibold text-slate-900 truncate">
                {resumeData?.name || candidateName || 'Candidate Resume'}
              </h3>
              <p className="text-[11px] text-slate-500 truncate">
                {resumeData?.filename || 'Extracted resume content'}
                {resumeData?.uploaded_at ? ` · Uploaded ${formatShortDate(resumeData.uploaded_at)}` : ''}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
            >
              {downloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Download Resume
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto flex-1">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              <span>Loading extracted resume text...</span>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
              {error}
            </div>
          ) : (
            <pre className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 font-mono text-xs leading-relaxed whitespace-pre-wrap select-text">
              {resumeData?.resume_text || 'No resume text available.'}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
