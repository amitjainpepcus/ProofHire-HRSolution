import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  Briefcase,
  Plus,
  Eye,
  Edit3,
  Trash2,
  ArrowLeft,
  Play,
  Loader2,
  CheckCircle2,
  Ban,
  GitBranch,
  PowerOff
} from 'lucide-react';
import toast from 'react-hot-toast';
import JobMasterForm from './JobMasterForm';
import JobTitleAutocomplete from './JobTitleAutocomplete';
import ConfirmModal from './ConfirmModal';
import { WorkflowRoundSequenceList } from './WorkflowPreviewModal';
import {
  createJobMaster,
  updateJobMaster,
  deleteJobMaster,
  getJobWorkflow,
  getWorkflows,
  setJobWorkflow,
  deactivateWorkflow
} from '../services/api';
import { formatShortDate } from '../utils/format';
import {
  emptyJobMasterForm,
  formatExperienceRange,
  jobMasterToForm
} from '../utils/jobFormat';
import { logDraftDiagnostic } from '../utils/assistantDrafts';

export default function JobMasterScreen({
  jobs = [],
  loading = false,
  canManageWorkflows = false,
  onRefreshJobs,
  onUseInScreening,
  onOpenWorkflows,
  onWorkflowChanged,
  assistantJobDraft = null,
  assistantWorkflowDraft = null,
  onApplyAssistantJobDraft,
  onAssistantJobDraftChange,
  onManualFormDirtyChange,
  onDiscardAssistantJobDraft,
  onAssistantJobDraftSaved,
  onOpenAssistant,
  focusedJobId = null,
  onClearFocusedJob
}) {
  const [mode, setMode] = useState('list'); // 'list' | 'view' | 'create' | 'edit'
  const [selectedJob, setSelectedJob] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilterJob, setSelectedFilterJob] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [saving, setSaving] = useState(false);

  const [confirmTarget, setConfirmTarget] = useState(null);
  const [discardDraftConfirmOpen, setDiscardDraftConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const lastAppliedJobDraftKeyRef = useRef('');

  const [jobWfLoading, setJobWfLoading] = useState(false);
  const [jobActiveWorkflow, setJobActiveWorkflow] = useState(null);
  const [allWorkflows, setAllWorkflows] = useState([]);
  const [selectedAssignWfId, setSelectedAssignWfId] = useState('');
  const [wfActionBusy, setWfActionBusy] = useState(false);
  const [wfReplaceConfirm, setWfReplaceConfirm] = useState(null);
  const [wfDeactivateConfirm, setWfDeactivateConfirm] = useState(false);

  const loadSelectedJobWorkflow = useCallback(async (jobId) => {
    if (!jobId) return;
    setJobWfLoading(true);
    try {
      const [wfData, allList] = await Promise.all([
        getJobWorkflow(jobId),
        canManageWorkflows ? getWorkflows().catch(() => []) : Promise.resolve([])
      ]);
      setJobActiveWorkflow(wfData?.active_workflow || null);
      setAllWorkflows(allList || []);
      setSelectedAssignWfId('');
    } catch (e) {
      setJobActiveWorkflow(null);
    } finally {
      setJobWfLoading(false);
    }
  }, [canManageWorkflows]);

  useEffect(() => {
    if (mode === 'view' && selectedJob?.id) {
      loadSelectedJobWorkflow(selectedJob.id);
    }
  }, [mode, selectedJob, loadSelectedJobWorkflow]);

  // Synchronize applied assistant Job Master draft cleanly into form
  useEffect(() => {
    if (!assistantJobDraft || !assistantJobDraft.appliedToForm || !assistantJobDraft.data) {
      if (!assistantJobDraft) lastAppliedJobDraftKeyRef.current = '';
      return;
    }
    const revKey = `${assistantJobDraft.draftId}:${assistantJobDraft.assistantRevision || 0}:applied`;
    if (lastAppliedJobDraftKeyRef.current !== revKey) {
      lastAppliedJobDraftKeyRef.current = revKey;
      const existingMatch = assistantJobDraft.existingJobId
        ? jobs.find((j) => Number(j.id) === Number(assistantJobDraft.existingJobId))
        : null;
      logDraftDiagnostic('job_master_screen_sync', {
        draftId: assistantJobDraft.draftId,
        revision: assistantJobDraft.assistantRevision || 0,
        targetMode: existingMatch && assistantJobDraft.mode === 'edit' ? 'edit' : 'create',
        hasTitle: Boolean(assistantJobDraft.data?.job_title)
      });
      if (existingMatch && assistantJobDraft.mode === 'edit') {
        setSelectedJob(existingMatch);
        setMode('edit');
      } else {
        setSelectedJob(null);
        setMode('create');
      }
    }
  }, [assistantJobDraft, jobs]);

  // Handle direct "Show the saved <Job>" or "Open Job Master" navigation to a saved job
  useEffect(() => {
    if (!focusedJobId || !jobs.length) return;
    const found = jobs.find((j) => Number(j.id) === Number(focusedJobId));
    if (found) {
      setSelectedJob(found);
      setMode('view');
    }
    if (onClearFocusedJob) onClearFocusedJob();
  }, [focusedJobId, jobs, onClearFocusedJob]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      const matchesStatus = statusFilter === 'all' || job.status === statusFilter;
      if (!matchesStatus) return false;

      if (selectedFilterJob) {
        return job.id === selectedFilterJob.id;
      }

      if (!q) return true;
      return (
        (job.job_title || '').toLowerCase().includes(q) ||
        (job.department || '').toLowerCase().includes(q) ||
        (job.required_skills || []).some((s) => s.toLowerCase().includes(q)) ||
        (job.preferred_skills || []).some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [jobs, searchQuery, selectedFilterJob, statusFilter]);

  const handleCreate = async (payload) => {
    setSaving(true);
    try {
      const created = await createJobMaster(payload);
      if (onRefreshJobs) await onRefreshJobs();
      if (onManualFormDirtyChange) onManualFormDirtyChange(false);
      if (onAssistantJobDraftSaved) onAssistantJobDraftSaved(created);
      setSelectedJob(created);
      setMode('view');
      toast.success(`Saved Job #${created.id}: "${created.job_title}" in Job Master.`);
    } catch (err) {
      toast.error(err.message || 'Failed to create job.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async (payload) => {
    if (!selectedJob) return;
    setSaving(true);
    try {
      const updated = await updateJobMaster(selectedJob.id, payload);
      if (onRefreshJobs) await onRefreshJobs();
      if (onManualFormDirtyChange) onManualFormDirtyChange(false);
      if (onAssistantJobDraftSaved) onAssistantJobDraftSaved(updated);
      setSelectedJob(updated);
      setMode('view');
      toast.success(`Saved updates to Job #${updated.id}: "${updated.job_title}".`);
    } catch (err) {
      toast.error(err.message || 'Failed to update job.');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    setDeleting(true);
    try {
      const res = await deleteJobMaster(confirmTarget.id);
      if (onRefreshJobs) await onRefreshJobs();
      if (selectedJob && selectedJob.id === confirmTarget.id) {
        setSelectedJob(res.job || null);
        if (res.action === 'deleted') setMode('list');
      }
      if (selectedFilterJob && selectedFilterJob.id === confirmTarget.id) {
        setSelectedFilterJob(null);
        setSearchQuery('');
      }
      setConfirmTarget(null);
      if (res.action === 'deactivated') {
        toast.success(
          res.message || `Marked "${confirmTarget.job_title}" as Inactive to protect evaluation history.`
        );
      } else {
        toast.success(`Deleted "${confirmTarget.job_title}".`);
      }
    } catch (err) {
      toast.error(err.message || 'Could not delete Job Master record.');
    } finally {
      setDeleting(false);
    }
  };

  if (mode === 'create') {
    const activeCreateDraftMeta =
      assistantJobDraft && assistantJobDraft.appliedToForm
        ? {
            draftId: assistantJobDraft.draftId,
            revisionKey: `${assistantJobDraft.draftId}:${assistantJobDraft.assistantRevision || 0}`,
            suggestedFields: assistantJobDraft.suggestedFields,
            warnings: assistantJobDraft.validation?.warnings || [],
            hasManualEdits: assistantJobDraft.hasManualEdits
          }
        : null;
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto">
        <JobMasterForm
          key={activeCreateDraftMeta ? `draft-${activeCreateDraftMeta.draftId}` : 'manual-create'}
          initialForm={activeCreateDraftMeta ? assistantJobDraft.data : emptyJobMasterForm()}
          isEditing={false}
          saving={saving}
          draftMeta={activeCreateDraftMeta}
          onFormChange={activeCreateDraftMeta ? onAssistantJobDraftChange : null}
          onManualDirtyChange={onManualFormDirtyChange}
          onDiscardDraft={activeCreateDraftMeta ? () => setDiscardDraftConfirmOpen(true) : null}
          onSave={handleCreate}
          onCancel={() => {
            lastAppliedJobDraftKeyRef.current = '';
            if (onManualFormDirtyChange) onManualFormDirtyChange(false);
            setMode('list');
          }}
        />
        <ConfirmModal
          open={discardDraftConfirmOpen}
          title="Discard unsaved Job Master draft?"
          description="This discards the AI-prepared Job Master draft and any unsaved edits in the form. Saved jobs in the database are unaffected."
          confirmLabel="Discard Draft"
          destructive
          onConfirm={() => {
            setDiscardDraftConfirmOpen(false);
            lastAppliedJobDraftKeyRef.current = '';
            if (onManualFormDirtyChange) onManualFormDirtyChange(false);
            if (onDiscardAssistantJobDraft) onDiscardAssistantJobDraft();
            setMode('list');
          }}
          onCancel={() => setDiscardDraftConfirmOpen(false)}
        />
      </div>
    );
  }

  if (mode === 'edit' && selectedJob) {
    const activeEditDraftMeta =
      assistantJobDraft &&
      assistantJobDraft.appliedToForm &&
      Number(assistantJobDraft.existingJobId) === Number(selectedJob.id)
        ? {
            draftId: assistantJobDraft.draftId,
            revisionKey: `${assistantJobDraft.draftId}:${assistantJobDraft.assistantRevision || 0}`,
            suggestedFields: assistantJobDraft.suggestedFields,
            warnings: assistantJobDraft.validation?.warnings || [],
            hasManualEdits: assistantJobDraft.hasManualEdits
          }
        : null;
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto">
        <JobMasterForm
          key={activeEditDraftMeta ? `edit-draft-${activeEditDraftMeta.draftId}` : `edit-${selectedJob.id}`}
          initialForm={activeEditDraftMeta ? assistantJobDraft.data : jobMasterToForm(selectedJob)}
          isEditing={true}
          saving={saving}
          draftMeta={activeEditDraftMeta}
          onFormChange={activeEditDraftMeta ? onAssistantJobDraftChange : null}
          onManualDirtyChange={onManualFormDirtyChange}
          onDiscardDraft={activeEditDraftMeta ? () => setDiscardDraftConfirmOpen(true) : null}
          onSave={handleUpdate}
          onCancel={() => {
            lastAppliedJobDraftKeyRef.current = '';
            if (onManualFormDirtyChange) onManualFormDirtyChange(false);
            setMode('view');
          }}
        />
        <ConfirmModal
          open={discardDraftConfirmOpen}
          title="Discard unsaved Job Master changes?"
          description="This discards the AI-prepared draft updates for this job without modifying the saved database record."
          confirmLabel="Discard Draft"
          destructive
          onConfirm={() => {
            setDiscardDraftConfirmOpen(false);
            lastAppliedJobDraftKeyRef.current = '';
            if (onManualFormDirtyChange) onManualFormDirtyChange(false);
            if (onDiscardAssistantJobDraft) onDiscardAssistantJobDraft();
            setMode('view');
          }}
          onCancel={() => setDiscardDraftConfirmOpen(false)}
        />
      </div>
    );
  }

  if (mode === 'view' && selectedJob) {
    const isActive = selectedJob.status === 'active';
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMode('list')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors self-start"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Job Master
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {onUseInScreening && (
              <button
                type="button"
                onClick={() => onUseInScreening(selectedJob)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                Use in Resume Screening
              </button>
            )}
            <button
              type="button"
              onClick={() => setMode('edit')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => setConfirmTarget(selectedJob)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50 shadow-xs transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {selectedJob.usage_count > 0 ? 'Deactivate' : 'Delete'}
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-xl font-bold text-slate-900">{selectedJob.job_title}</h2>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                  Saved Job #{selectedJob.id}
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                    isActive
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  {isActive ? <CheckCircle2 className="w-3 h-3" /> : <Ban className="w-3 h-3" />}
                  {isActive ? 'Active' : 'Inactive'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span>Department: <strong className="text-slate-700">{selectedJob.department || 'Not specified'}</strong></span>
                {selectedJob.employment_type && (
                  <span>Employment Type: <strong className="text-slate-700">{selectedJob.employment_type}</strong></span>
                )}
                {selectedJob.location && (
                  <span>Location: <strong className="text-slate-700">{selectedJob.location}</strong></span>
                )}
                <span>Experience: <strong className="text-slate-700">{formatExperienceRange(selectedJob.min_experience, selectedJob.max_experience)}</strong></span>
                <span>Linked Evaluations: <strong className="text-slate-700">{selectedJob.usage_count || 0}</strong></span>
              </div>
            </div>
            <div className="text-[11px] text-slate-400 text-right">
              <div>Created: {formatShortDate(selectedJob.created_at)}</div>
              <div>Updated: {formatShortDate(selectedJob.updated_at)}</div>
            </div>
          </div>

          {selectedJob.job_overview && (
            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Job Overview</h3>
              <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">{selectedJob.job_overview}</p>
            </div>
          )}

          {selectedJob.job_description && (
            <div className="space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Job Description</h3>
              <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">{selectedJob.job_description}</p>
            </div>
          )}

          {selectedJob.key_responsibilities?.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Key Responsibilities</h3>
              <ul className="space-y-1.5 text-xs text-slate-700 list-disc list-inside">
                {selectedJob.key_responsibilities.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Required Skills</h3>
              {selectedJob.required_skills?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {selectedJob.required_skills.map((s, i) => (
                    <span key={i} className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 text-xs font-medium">
                      {s}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400 italic">None specified</p>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Preferred Skills</h3>
              {selectedJob.preferred_skills?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {selectedJob.preferred_skills.map((s, i) => (
                    <span key={i} className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-xs font-medium">
                      {s}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400 italic">None specified</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Required Qualifications</h3>
              {selectedJob.required_qualifications?.length ? (
                <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside">
                  {selectedJob.required_qualifications.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-400 italic">None specified</p>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Preferred Qualifications</h3>
              {selectedJob.preferred_qualifications?.length ? (
                <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside">
                  {selectedJob.preferred_qualifications.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-400 italic">None specified</p>
              )}
            </div>
          </div>

          {selectedJob.additional_requirements && (
            <div className="space-y-1.5 pt-2 border-t border-slate-100">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Additional Requirements</h3>
              <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                {selectedJob.additional_requirements}
              </p>
            </div>
          )}
        </div>

        {/* Interview Workflow Integration Card */}
        <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center">
                <GitBranch className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Interview Workflow</h3>
                <p className="text-xs text-slate-500">
                  Active interview round structure for this job. Replacing or updating preserves existing candidate workflow versions.
                </p>
              </div>
            </div>

            {canManageWorkflows && onOpenWorkflows && (
              <button
                type="button"
                onClick={() => onOpenWorkflows(selectedJob.id, jobActiveWorkflow ? 'filter' : 'create')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Workflow for Job
              </button>
            )}
          </div>

          {assistantWorkflowDraft &&
            assistantWorkflowDraft.data &&
            (!assistantWorkflowDraft.jobMasterId || Number(assistantWorkflowDraft.jobMasterId) === Number(selectedJob.id)) && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[10px]">
                      Workflow Draft – Not Saved
                    </span>
                    <span className="font-semibold">
                      {assistantWorkflowDraft.data.name || `${selectedJob.job_title} Interview Workflow`} ({assistantWorkflowDraft.data.rounds?.length || 0} rounds)
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-900">
                    Open in Interview Workflow Builder to edit rounds, save, and activate for this job.
                  </p>
                </div>
                {canManageWorkflows && onOpenWorkflows && (
                  <button
                    type="button"
                    onClick={() => onOpenWorkflows(selectedJob.id, 'assistant_draft')}
                    className="px-3.5 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 shadow-xs"
                  >
                    Open in Workflow Builder
                  </button>
                )}
              </div>
            )}

          {jobWfLoading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Loading assigned workflow...
            </div>
          ) : jobActiveWorkflow ? (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">{jobActiveWorkflow.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                      Active • v{jobActiveWorkflow.current_version_number}
                    </span>
                    <span className="text-xs text-slate-600">
                      {jobActiveWorkflow.round_count} round{jobActiveWorkflow.round_count === 1 ? '' : 's'} ({jobActiveWorkflow.total_duration_minutes} mins)
                    </span>
                  </div>
                  {jobActiveWorkflow.description && (
                    <p className="text-xs text-slate-600 mt-1">{jobActiveWorkflow.description}</p>
                  )}
                </div>

                {canManageWorkflows && (
                  <button
                    type="button"
                    onClick={() => setWfDeactivateConfirm(true)}
                    disabled={wfActionBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50"
                  >
                    <PowerOff className="w-3.5 h-3.5" />
                    Deactivate Workflow
                  </button>
                )}
              </div>

              <WorkflowRoundSequenceList rounds={jobActiveWorkflow.rounds || []} />
            </div>
          ) : (
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              No active interview workflow is assigned to <strong>{selectedJob.job_title}</strong> yet. Create one or assign an existing workflow below.
            </div>
          )}

          {canManageWorkflows && allWorkflows.length > 0 && (
            <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center gap-2.5">
              <select
                aria-label="Select workflow to assign"
                value={selectedAssignWfId}
                onChange={(e) => setSelectedAssignWfId(e.target.value)}
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800 bg-white"
              >
                <option value="">Assign or replace with another workflow...</option>
                {allWorkflows
                  .filter((w) => !jobActiveWorkflow || w.id !== jobActiveWorkflow.id)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.round_count} rounds, v{w.current_version_number}
                      {w.job_title ? ` — ${w.job_title}` : ''})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={!selectedAssignWfId || wfActionBusy}
                onClick={async () => {
                  const wfId = Number(selectedAssignWfId);
                  if (!wfId) return;
                  if (jobActiveWorkflow) {
                    setWfReplaceConfirm(wfId);
                    return;
                  }
                  setWfActionBusy(true);
                  try {
                    await setJobWorkflow(selectedJob.id, { workflow_id: wfId, activate: true, replace_existing: false });
                    await loadSelectedJobWorkflow(selectedJob.id);
                    if (onRefreshJobs) await onRefreshJobs();
                    if (onWorkflowChanged) onWorkflowChanged();
                    toast.success('Workflow assigned and activated.');
                  } catch (err) {
                    if (err.status === 409) {
                      setWfReplaceConfirm(wfId);
                    } else {
                      toast.error(err.message || 'Could not assign workflow.');
                    }
                  } finally {
                    setWfActionBusy(false);
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white disabled:opacity-40"
              >
                {jobActiveWorkflow ? 'Replace Active Workflow' : 'Assign & Activate'}
              </button>
            </div>
          )}
        </div>

        <ConfirmModal
          open={Boolean(wfReplaceConfirm)}
          title="Replace active workflow for this job?"
          description={`"${jobActiveWorkflow?.name || 'Current workflow'}" will be deactivated for future candidates. Candidates already in progress retain their existing workflow version.`}
          confirmLabel="Replace & Activate"
          destructive={false}
          loading={wfActionBusy}
          onConfirm={async () => {
            setWfActionBusy(true);
            try {
              await setJobWorkflow(selectedJob.id, {
                workflow_id: wfReplaceConfirm,
                activate: true,
                replace_existing: true
              });
              setWfReplaceConfirm(null);
              await loadSelectedJobWorkflow(selectedJob.id);
              if (onRefreshJobs) await onRefreshJobs();
              if (onWorkflowChanged) onWorkflowChanged();
              toast.success('Active workflow replaced cleanly.');
            } catch (err) {
              toast.error(err.message || 'Failed to replace workflow.');
            } finally {
              setWfActionBusy(false);
            }
          }}
          onCancel={() => !wfActionBusy && setWfReplaceConfirm(null)}
        />

        <ConfirmModal
          open={wfDeactivateConfirm}
          title={`Deactivate "${jobActiveWorkflow?.name}"?`}
          description="New shortlisted candidates will not be able to start an interview process until another workflow is activated. Candidates already in progress retain their saved version."
          confirmLabel="Deactivate Workflow"
          loading={wfActionBusy}
          onConfirm={async () => {
            if (!jobActiveWorkflow) return;
            setWfActionBusy(true);
            try {
              await deactivateWorkflow(jobActiveWorkflow.id);
              setWfDeactivateConfirm(false);
              await loadSelectedJobWorkflow(selectedJob.id);
              if (onRefreshJobs) await onRefreshJobs();
              if (onWorkflowChanged) onWorkflowChanged();
              toast.success('Workflow deactivated.');
            } catch (err) {
              toast.error(err.message || 'Failed to deactivate workflow.');
            } finally {
              setWfActionBusy(false);
            }
          }}
          onCancel={() => !wfActionBusy && setWfDeactivateConfirm(false)}
        />

        <ConfirmModal
          open={Boolean(confirmTarget)}
          title={
            confirmTarget?.usage_count > 0
              ? `Deactivate "${confirmTarget?.job_title}"?`
              : `Delete "${confirmTarget?.job_title}"?`
          }
          description={
            confirmTarget?.usage_count > 0
              ? `This job has ${confirmTarget.usage_count} linked candidate evaluation(s). To protect historical evaluation reports, it will be marked Inactive instead of deleted.`
              : 'This permanently removes this Job Master record from the database.'
          }
          confirmLabel={confirmTarget?.usage_count > 0 ? 'Deactivate Job' : 'Delete Job'}
          loading={deleting}
          onConfirm={handleConfirmDelete}
          onCancel={() => !deleting && setConfirmTarget(null)}
        />

        <ConfirmModal
          open={discardDraftConfirmOpen}
          title="Discard unsaved Job Master draft?"
          description="This discards the AI-prepared Job Master draft without changing saved records."
          confirmLabel="Discard Draft"
          destructive
          onConfirm={() => {
            setDiscardDraftConfirmOpen(false);
            lastAppliedJobDraftKeyRef.current = '';
            if (onDiscardAssistantJobDraft) onDiscardAssistantJobDraft();
          }}
          onCancel={() => setDiscardDraftConfirmOpen(false)}
        />
      </div>
    );
  }

  // List View
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-5">
      {assistantJobDraft && assistantJobDraft.data && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[11px]">
              Draft – Not Saved
            </span>
            <span className="font-semibold">
              Assistant Job Draft: {assistantJobDraft.data.job_title || 'Untitled Job'}
              {assistantJobDraft.data.department ? ` (${assistantJobDraft.data.department})` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (onApplyAssistantJobDraft) {
                  onApplyAssistantJobDraft();
                } else {
                  setSelectedJob(null);
                  setMode('create');
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"
            >
              Open Draft Form
            </button>
            <button
              type="button"
              onClick={() => setDiscardDraftConfirmOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-rose-700 font-semibold hover:bg-rose-50"
            >
              Discard Draft
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="text-xs text-slate-500">
          <span className="font-semibold text-slate-900">{filteredJobs.length}</span> of{' '}
          <span className="font-semibold text-slate-900">{jobs.length}</span> Job Master record{jobs.length === 1 ? '' : 's'}
        </div>

        <button
          type="button"
          onClick={() => {
            if (onManualFormDirtyChange) onManualFormDirtyChange(false);
            setSelectedJob(null);
            setMode('create');
          }}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-colors self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" />
          Add New Job
        </button>
      </div>

      {/* Autocomplete Job Title Search + Status Filter */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="w-full md:w-96">
          <JobTitleAutocomplete
            id="job-master-filter-autocomplete"
            value={searchQuery}
            jobs={jobs}
            selectedJob={selectedFilterJob}
            onChangeText={(text) => {
              setSearchQuery(text);
              if (selectedFilterJob && text !== selectedFilterJob.job_title) {
                setSelectedFilterJob(null);
              }
            }}
            onSelectJob={(job) => {
              setSelectedFilterJob(job);
              setSearchQuery(job.job_title);
            }}
            onClear={() => {
              setSelectedFilterJob(null);
              setSearchQuery('');
            }}
            placeholder="Search Job Title, skills, or department..."
            emptyText="No saved Job Master records."
            allowCustomText={false}
          />
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {(searchQuery || selectedFilterJob || statusFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedFilterJob(null);
                setStatusFilter('all');
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors"
            >
              Clear Filters
            </button>
          )}

          <div className="flex items-center bg-slate-100 p-1 rounded-lg text-xs font-medium text-slate-600">
            {[
              { id: 'all', label: 'All' },
              { id: 'active', label: 'Active' },
              { id: 'inactive', label: 'Inactive' }
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`px-3 py-1 rounded-md transition-colors ${
                  statusFilter === opt.id
                    ? 'bg-white text-slate-900 font-semibold shadow-xs'
                    : 'hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-3">
          <Loader2 className="w-7 h-7 text-blue-600 animate-spin mx-auto" />
          <p className="text-sm font-medium text-slate-700">Loading Job Master records...</p>
        </div>
      ) : jobs.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto border border-blue-100">
            <Briefcase className="w-6 h-6" />
          </div>
          <h3 className="text-base font-semibold text-slate-900">No Job Master records yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
            Create reusable job profiles with skills, qualifications, and structured descriptions to select across Resume Screening.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setMode('create')}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Add New Job
            </button>
          </div>
        </div>
      ) : filteredJobs.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-12 text-center space-y-2.5">
          <p className="text-sm font-semibold text-slate-800">No matching jobs found</p>
          <p className="text-xs text-slate-500">Adjust your Job Title search or status filter.</p>
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setSelectedFilterJob(null);
              setStatusFilter('all');
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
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
                    <th className="py-3 pl-5 pr-3">Job Title</th>
                    <th className="py-3 px-3">Department</th>
                    <th className="py-3 px-3 whitespace-nowrap">Experience Range</th>
                    <th className="py-3 px-3">Required Skills</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3 whitespace-nowrap">Created</th>
                    <th className="py-3 px-3 whitespace-nowrap">Updated</th>
                    <th className="py-3 pr-5 pl-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredJobs.map((job) => {
                    const isActive = job.status === 'active';
                    return (
                      <tr key={job.id} className="hover:bg-slate-50/80 transition-colors align-top">
                        <td className="py-4 pl-5 pr-3">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedJob(job);
                              setMode('view');
                            }}
                            className="font-semibold text-slate-900 hover:text-blue-600 text-left transition-colors"
                          >
                            {job.job_title}
                          </button>
                          {job.usage_count > 0 && (
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {job.usage_count} candidate evaluation{job.usage_count === 1 ? '' : 's'}
                            </div>
                          )}
                          {job.active_workflow && (
                            <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-semibold">
                              <GitBranch className="w-2.5 h-2.5" />
                              {job.active_workflow.name} ({job.active_workflow.round_count}r • v{job.active_workflow.current_version_number})
                            </div>
                          )}
                        </td>
                        <td className="py-4 px-3 text-slate-600">
                          {job.department || <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-4 px-3 font-medium text-slate-700 whitespace-nowrap">
                          {formatExperienceRange(job.min_experience, job.max_experience)}
                        </td>
                        <td className="py-4 px-3 max-w-[230px]">
                          {job.required_skills?.length ? (
                            <div className="flex flex-wrap gap-1">
                              {job.required_skills.slice(0, 3).map((s, idx) => (
                                <span
                                  key={idx}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium"
                                >
                                  {s}
                                </span>
                              ))}
                              {job.required_skills.length > 3 && (
                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px] font-medium">
                                  +{job.required_skills.length - 3}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-4 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                              isActive
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isActive ? 'bg-emerald-500' : 'bg-slate-400'
                              }`}
                            />
                            {isActive ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="py-4 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          {formatShortDate(job.created_at)}
                        </td>
                        <td className="py-4 px-3 text-[11px] text-slate-500 whitespace-nowrap">
                          {formatShortDate(job.updated_at)}
                        </td>
                        <td className="py-4 pr-5 pl-3 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedJob(job);
                                setMode('view');
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 transition-colors"
                              title="View Job"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedJob(job);
                                setMode('edit');
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                              title="Edit Job"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmTarget(job)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                              title={job.usage_count > 0 ? 'Deactivate Job' : 'Delete Job'}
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

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {filteredJobs.map((job) => {
              const isActive = job.status === 'active';
              return (
                <div
                  key={job.id}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedJob(job);
                          setMode('view');
                        }}
                        className="font-semibold text-sm text-slate-900 text-left"
                      >
                        {job.job_title}
                      </button>
                      <p className="text-xs text-slate-500">
                        {job.department || 'No department'} ·{' '}
                        {formatExperienceRange(job.min_experience, job.max_experience)}
                      </p>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                        isActive
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      {isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  {job.required_skills?.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {job.required_skills.slice(0, 4).map((s, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px]"
                        >
                          {s}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Updated {formatShortDate(job.updated_at)}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedJob(job);
                          setMode('view');
                        }}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                        title="View"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedJob(job);
                          setMode('edit');
                        }}
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                        title="Edit"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmTarget(job)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600"
                        title="Delete or Deactivate"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <ConfirmModal
        open={Boolean(confirmTarget)}
        title={
          confirmTarget?.usage_count > 0
            ? `Deactivate "${confirmTarget?.job_title}"?`
            : `Delete "${confirmTarget?.job_title}"?`
        }
        description={
          confirmTarget?.usage_count > 0
            ? `This job has ${confirmTarget.usage_count} linked candidate evaluation(s). To protect historical evaluation reports, it will be marked Inactive instead of deleted.`
            : 'This permanently removes this Job Master record from the database.'
        }
        confirmLabel={confirmTarget?.usage_count > 0 ? 'Deactivate Job' : 'Delete Job'}
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => !deleting && setConfirmTarget(null)}
      />

      <ConfirmModal
        open={discardDraftConfirmOpen}
        title="Discard unsaved Job Master draft?"
        description="This discards the AI-prepared Job Master draft without modifying saved records."
        confirmLabel="Discard Draft"
        destructive
        onConfirm={() => {
          setDiscardDraftConfirmOpen(false);
          lastAppliedJobDraftKeyRef.current = '';
          if (onManualFormDirtyChange) onManualFormDirtyChange(false);
          if (onDiscardAssistantJobDraft) onDiscardAssistantJobDraft();
        }}
        onCancel={() => setDiscardDraftConfirmOpen(false)}
      />
    </div>
  );
}
