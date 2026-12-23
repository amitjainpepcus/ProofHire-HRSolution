import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  GitBranch,
  Plus,
  Search,
  Eye,
  Edit3,
  Copy,
  Power,
  PowerOff,
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Trash2,
  GripVertical,
  Loader2,
  RefreshCw,
  Briefcase,
  CheckCircle2,
  Ban,
  Clock,
  Layers,
  AlertTriangle
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getWorkflows,
  getWorkflowById,
  createWorkflow,
  updateWorkflow,
  previewWorkflow,
  activateWorkflow,
  deactivateWorkflow,
  duplicateWorkflow,
  getAssignableApprovers
} from '../services/api';
import { ROLES, ROLE_LABELS } from '../utils/permissions';
import {
  INTERVIEW_TYPE_OPTIONS,
  DECISION_OPTIONS,
  createEmptyRound,
  workflowToForm,
  serializeWorkflowPayload,
  getWorkflowStatusBadge
} from '../utils/workflow';
import { formatShortDate } from '../utils/format';
import ConfirmModal from './ConfirmModal';
import { WorkflowPreviewModal, WorkflowRoundSequenceList } from './WorkflowPreviewModal';

export default function InterviewWorkflowScreen({
  jobMasters = [],
  initialJobMasterId = null,
  initialMode = null,
  onClearInitialIntent,
  onWorkflowChanged,
  assistantDraft = null,
  onAssistantDraftChange,
  onDiscardAssistantDraft,
  onAssistantDraftSaved,
  onRegenerateDraftPart = null,
  onOpenAssistant
}) {
  const [workflows, setWorkflows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [mode, setMode] = useState('list'); // 'list' | 'view' | 'create' | 'edit'
  const [selectedWorkflow, setSelectedWorkflow] = useState(null);
  const [form, setForm] = useState(() => workflowToForm(null));
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [jobFilter, setJobFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [dragIndex, setDragIndex] = useState(null);
  const [previewState, setPreviewState] = useState({
    open: false,
    data: null,
    pendingAction: null
  });
  const [conflictConfirm, setConflictConfirm] = useState({
    open: false,
    message: '',
    onConfirmReplace: null
  });
  const [deactivateTarget, setDeactivateTarget] = useState(null);
  const [discardDraftConfirmOpen, setDiscardDraftConfirmOpen] = useState(false);
  const [busyActionId, setBusyActionId] = useState(null);
  const [regeneratingKey, setRegeneratingKey] = useState('');
  const [manualBlankCreate, setManualBlankCreate] = useState(false);
  const [assignableApprovers, setAssignableApprovers] = useState([]);

  const formRef = useRef(form);
  formRef.current = form;
  const lastSyncedDraftKeyRef = useRef('');

  const activeJobs = useMemo(
    () => (jobMasters || []).filter((j) => j.status === 'active'),
    [jobMasters]
  );

  const onWorkflowChangedRef = useRef(onWorkflowChanged);
  onWorkflowChangedRef.current = onWorkflowChanged;
  const onClearInitialIntentRef = useRef(onClearInitialIntent);
  onClearInitialIntentRef.current = onClearInitialIntent;

  const loadAllWorkflows = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const list = await getWorkflows();
      setWorkflows(list);
      if (onWorkflowChangedRef.current) onWorkflowChangedRef.current(list);
    } catch (err) {
      setLoadError(err?.message || 'Failed to load interview workflows.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAllWorkflows();
    getAssignableApprovers()
      .then((list) => setAssignableApprovers(Array.isArray(list) ? list : []))
      .catch(() => setAssignableApprovers([]));
  }, [loadAllWorkflows]);

  useEffect(() => {
    if (!initialJobMasterId && !initialMode) return;
    if (initialMode === 'create') {
      const targetJob = (jobMasters || []).find((j) => Number(j.id) === Number(initialJobMasterId));
      const base = workflowToForm(null);
      base.job_master_id = initialJobMasterId ? String(initialJobMasterId) : '';
      base.name = targetJob ? `${targetJob.job_title} Interview Workflow` : '';
      setSelectedWorkflow(null);
      setForm(base);
      setFormError('');
      setMode('create');
      if (onClearInitialIntentRef.current) onClearInitialIntentRef.current();
    } else if (initialJobMasterId) {
      setJobFilter(String(initialJobMasterId));
      if (onClearInitialIntentRef.current) onClearInitialIntentRef.current();
    }
  }, [initialJobMasterId, initialMode, jobMasters]);

  // Synchronize assistant structured draft into editable Workflow Builder without overwriting manual edits
  useEffect(() => {
    if (!assistantDraft || !assistantDraft.data) {
      lastSyncedDraftKeyRef.current = '';
      return;
    }
    const syncKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastSyncedDraftKeyRef.current !== syncKey) {
      lastSyncedDraftKeyRef.current = syncKey;
      setManualBlankCreate(false);
      setSelectedWorkflow(null);
      setForm(assistantDraft.data);
      setFormError('');
      setMode('create');
    }
  }, [assistantDraft]);

  const isEditingAssistantDraft = Boolean(assistantDraft && mode === 'create' && !manualBlankCreate);

  const updateFormAndSync = useCallback(
    (updater) => {
      const nextForm = typeof updater === 'function' ? updater(formRef.current) : updater;
      formRef.current = nextForm;
      setForm(nextForm);
      if (assistantDraft && mode === 'create' && onAssistantDraftChange) {
        onAssistantDraftChange(nextForm);
      }
    },
    [assistantDraft, mode, onAssistantDraftChange]
  );

  const handleConfirmDiscardDraft = () => {
    setDiscardDraftConfirmOpen(false);
    lastSyncedDraftKeyRef.current = '';
    if (onDiscardAssistantDraft) {
      onDiscardAssistantDraft();
    }
    setForm(workflowToForm(null));
    setFormError('');
    setMode('list');
  };

  const filteredWorkflows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (statusFilter !== 'all' && wf.status !== statusFilter) return false;
      if (jobFilter !== 'all' && String(wf.job_master_id || '') !== String(jobFilter)) return false;
      if (!q) return true;
      return (
        (wf.name || '').toLowerCase().includes(q) ||
        (wf.job_title || '').toLowerCase().includes(q) ||
        (wf.description || '').toLowerCase().includes(q)
      );
    });
  }, [workflows, searchQuery, jobFilter, statusFilter]);

  const summary = useMemo(() => {
    const active = workflows.filter((w) => w.status === 'active');
    const uniqueActiveJobs = new Set(active.map((w) => w.job_master_id).filter(Boolean));
    return {
      total: workflows.length,
      active: active.length,
      inactive: workflows.length - active.length,
      jobsCovered: uniqueActiveJobs.size
    };
  }, [workflows]);

  const startCreate = (presetJobId = '') => {
    setManualBlankCreate(true);
    const base = workflowToForm(null);
    base.job_master_id = presetJobId ? String(presetJobId) : '';
    setSelectedWorkflow(null);
    setForm(base);
    setFormError('');
    setMode('create');
  };

  const handleRegeneratePart = async (type, roundIndex = null) => {
    if (!onRegenerateDraftPart || regeneratingKey) return;
    const key = type === 'round' ? `round-${roundIndex}` : 'workflow';
    setRegeneratingKey(key);
    try {
      await onRegenerateDraftPart({ type, roundIndex, formData: formRef.current });
    } catch (err) {
      toast.error(err?.message || 'Could not regenerate workflow draft.');
    } finally {
      setRegeneratingKey('');
    }
  };

  const openView = async (wf) => {
    setBusyActionId(wf.id);
    try {
      const full = await getWorkflowById(wf.id);
      setSelectedWorkflow(full);
      setMode('view');
    } catch (err) {
      toast.error(err.message || 'Could not load workflow details.');
    } finally {
      setBusyActionId(null);
    }
  };

  const openEdit = async (wf) => {
    setBusyActionId(wf.id);
    try {
      const full = await getWorkflowById(wf.id);
      setSelectedWorkflow(full);
      setForm(workflowToForm(full));
      setFormError('');
      setMode('edit');
    } catch (err) {
      toast.error(err.message || 'Could not load workflow for editing.');
    } finally {
      setBusyActionId(null);
    }
  };

  const validateClientForm = (targetForm, requireJobForActivation = false) => {
    if (!targetForm.name.trim()) return 'Workflow name is required.';
    if (!targetForm.rounds || targetForm.rounds.length === 0) {
      return 'Add at least one interview round.';
    }
    for (let i = 0; i < targetForm.rounds.length; i += 1) {
      const r = targetForm.rounds[i];
      if (!r.round_name.trim()) return `Round #${i + 1}: Round name is required.`;
      const dur = Number(r.duration_minutes);
      if (Number.isNaN(dur) || dur < 5 || dur > 480) {
        return `Round #${i + 1}: Duration must be between 5 and 480 minutes.`;
      }
      if (r.scoring_enabled && r.min_passing_score !== '' && r.min_passing_score !== null) {
        const sc = Number(r.min_passing_score);
        if (Number.isNaN(sc) || sc < 0 || sc > 100) {
          return `Round #${i + 1}: Minimum passing score must be between 0 and 100.`;
        }
      }
    }
    if ((requireJobForActivation || targetForm.status === 'active') && !targetForm.job_master_id) {
      return 'Select an Associated Job before activating this workflow.';
    }
    return '';
  };

  const handleOpenPreviewFromForm = async (pendingAction = null) => {
    const err = validateClientForm(form, pendingAction === 'save_activate');
    if (err) {
      setFormError(err);
      return;
    }
    setFormError('');
    try {
      const payload = serializeWorkflowPayload(form);
      const preview = await previewWorkflow({
        name: payload.name,
        description: payload.description,
        job_master_id: payload.job_master_id,
        rounds: payload.rounds
      });
      setPreviewState({ open: true, data: preview, pendingAction });
    } catch (e) {
      setFormError(e.message || 'Could not generate preview.');
    }
  };

  const handleOpenPreviewFromList = async (wf) => {
    setBusyActionId(wf.id);
    try {
      const full = await getWorkflowById(wf.id);
      setPreviewState({
        open: true,
        pendingAction: null,
        data: {
          workflow_name: full.name,
          description: full.description,
          job_title: full.job_title || 'Unassigned',
          total_rounds: full.round_count,
          total_duration_minutes: full.total_duration_minutes,
          rounds: full.rounds || []
        }
      });
    } catch (err) {
      toast.error(err.message || 'Could not preview workflow.');
    } finally {
      setBusyActionId(null);
    }
  };

  const executeSaveForm = async (targetStatus, replaceExisting = false) => {
    const workingForm = { ...form, status: targetStatus };
    const validationErr = validateClientForm(workingForm, targetStatus === 'active');
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    setSaving(true);
    setFormError('');
    const payload = {
      ...serializeWorkflowPayload(workingForm),
      replace_existing: replaceExisting
    };

    try {
      let saved;
      if (mode === 'edit' && selectedWorkflow) {
        saved = await updateWorkflow(selectedWorkflow.id, payload);
        toast.success(
          `Saved "${saved.name}" as Version v${saved.current_version_number}. Existing candidates retain their original version.`
        );
      } else {
        saved = await createWorkflow(payload);
        toast.success(
          targetStatus === 'active'
            ? `Created & activated "${saved.name}".`
            : `Saved draft workflow "${saved.name}".`
        );
      }
      setPreviewState({ open: false, data: null, pendingAction: null });
      setConflictConfirm({ open: false, message: '', onConfirmReplace: null });
      setSelectedWorkflow(saved);
      if (onAssistantDraftSaved) onAssistantDraftSaved(saved);
      await loadAllWorkflows();
      setMode('view');
    } catch (err) {
      if (err.status === 409 && !replaceExisting) {
        setPreviewState({ open: false, data: null, pendingAction: null });
        setConflictConfirm({
          open: true,
          message: err.message,
          onConfirmReplace: () => executeSaveForm(targetStatus, true)
        });
      } else {
        setFormError(err.message || 'Failed to save workflow.');
        toast.error(err.message || 'Failed to save workflow.');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async (wf) => {
    setBusyActionId(wf.id);
    try {
      const copy = await duplicateWorkflow(wf.id, {});
      await loadAllWorkflows();
      toast.success(`Duplicated as "${copy.name}" (Inactive draft).`);
      setSelectedWorkflow(copy);
      setForm(workflowToForm(copy));
      setMode('edit');
    } catch (err) {
      toast.error(err.message || 'Could not duplicate workflow.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleActivate = async (wf, replaceExisting = false) => {
    setBusyActionId(wf.id);
    try {
      const updated = await activateWorkflow(wf.id, {
        job_master_id: wf.job_master_id || null,
        replace_existing: replaceExisting
      });
      await loadAllWorkflows();
      if (selectedWorkflow && selectedWorkflow.id === wf.id) {
        setSelectedWorkflow(updated);
      }
      setConflictConfirm({ open: false, message: '', onConfirmReplace: null });
      toast.success(`Activated "${updated.name}" for ${updated.job_title}.`);
    } catch (err) {
      if (err.status === 409 && !replaceExisting) {
        setConflictConfirm({
          open: true,
          message: err.message,
          onConfirmReplace: () => handleActivate(wf, true)
        });
      } else {
        toast.error(err.message || 'Failed to activate workflow.');
      }
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setBusyActionId(deactivateTarget.id);
    try {
      const updated = await deactivateWorkflow(deactivateTarget.id);
      await loadAllWorkflows();
      if (selectedWorkflow && selectedWorkflow.id === deactivateTarget.id) {
        setSelectedWorkflow(updated);
      }
      setDeactivateTarget(null);
      toast.success(`Deactivated "${updated.name}". Existing candidate processes remain unchanged.`);
    } catch (err) {
      toast.error(err.message || 'Failed to deactivate workflow.');
    } finally {
      setBusyActionId(null);
    }
  };

  // Round Builder Mutations (synchronized with live Assistant Draft state)
  const addRound = () => {
    updateFormAndSync((prev) => {
      const nextNum = prev.rounds.length + 1;
      return {
        ...prev,
        rounds: [
          ...prev.rounds,
          createEmptyRound(nextNum, {
            round_name: `Round ${nextNum}`,
            interview_type: 'Technical Interview'
          })
        ]
      };
    });
  };

  const updateRoundField = (idx, field, value) => {
    updateFormAndSync((prev) => {
      const nextRounds = prev.rounds.map((r, i) => (i === idx ? { ...r, [field]: value } : r));
      return { ...prev, rounds: nextRounds };
    });
  };

  const updateRoundApprovalRule = (idx, patch) => {
    updateFormAndSync((prev) => {
      const nextRounds = prev.rounds.map((r, i) =>
        i === idx
          ? {
              ...r,
              approval_rule: {
                approval_required: r.approval_required ?? true,
                approval_mode: 'parallel',
                approval_requirement: 'all',
                quorum_count: 1,
                approver_roles: ['admin', 'super_admin'],
                approver_user_ids: [],
                require_approval_comment: false,
                require_rejection_reason: true,
                allow_interviewer_self_approval: false,
                ...(r.approval_rule || {}),
                ...patch
              }
            }
          : r
      );
      return { ...prev, rounds: nextRounds };
    });
  };

  const toggleRoundApproverRole = (idx, roleId) => {
    const curr = form.rounds[idx]?.approval_rule?.approver_roles || [];
    const exists = curr.includes(roleId);
    const next = exists ? curr.filter((r) => r !== roleId) : [...curr, roleId];
    updateRoundApprovalRule(idx, { approver_roles: next });
  };

  const toggleRoundApproverUser = (idx, userId) => {
    const curr = form.rounds[idx]?.approval_rule?.approver_user_ids || [];
    const exists = curr.includes(userId);
    const next = exists ? curr.filter((u) => u !== userId) : [...curr, userId];
    updateRoundApprovalRule(idx, { approver_user_ids: next });
  };

  const toggleRoundDecisionOption = (idx, option) => {
    updateFormAndSync((prev) => {
      const current = prev.rounds[idx]?.decision_options || [];
      const exists = current.includes(option);
      const updated = exists
        ? current.filter((o) => o !== option)
        : DECISION_OPTIONS.filter((o) => o === option || current.includes(o));
      const finalOpts = updated.length > 0 ? updated : [option];
      return {
        ...prev,
        rounds: prev.rounds.map((r, i) => (i === idx ? { ...r, decision_options: finalOpts } : r))
      };
    });
  };

  const removeRound = (idx) => {
    if (form.rounds.length <= 1) {
      setFormError('At least one interview round is required.');
      return;
    }
    updateFormAndSync((prev) => ({
      ...prev,
      rounds: prev.rounds
        .filter((_, i) => i !== idx)
        .map((r, newIdx) => ({ ...r, sequence_order: newIdx + 1 }))
    }));
  };

  const moveRound = (fromIdx, toIdx) => {
    if (toIdx < 0 || toIdx >= form.rounds.length || fromIdx === toIdx) return;
    updateFormAndSync((prev) => {
      const next = [...prev.rounds];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return {
        ...prev,
        rounds: next.map((r, i) => ({ ...r, sequence_order: i + 1 }))
      };
    });
  };

  // -------------------------------------------------------------------------
  // Render: Create / Edit Workflow Form + Dynamic Round Builder
  // -------------------------------------------------------------------------
  if (mode === 'create' || mode === 'edit') {
    const isEditing = mode === 'edit' && selectedWorkflow;
    const activeConflict =
      form.job_master_id &&
      workflows.find(
        (w) =>
          w.status === 'active' &&
          Number(w.job_master_id) === Number(form.job_master_id) &&
          (!isEditing || w.id !== selectedWorkflow.id)
      );

    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMode(isEditing ? 'view' : 'list')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs"
          >
            <ArrowLeft className="w-4 h-4" />
            {isEditing ? 'Back to Workflow Details' : 'Back to Workflows'}
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleOpenPreviewFromForm(null)}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              <Eye className="w-3.5 h-3.5" />
              Preview Workflow
            </button>
            <button
              type="button"
              onClick={() => executeSaveForm('inactive')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200 hover:bg-slate-200 disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save as Draft
            </button>
            <button
              type="button"
              onClick={() => handleOpenPreviewFromForm('save_activate')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs disabled:opacity-60"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Review &amp; Activate
            </button>
          </div>
        </div>

        {isEditingAssistantDraft && (
          <div
            role="status"
            aria-label="Assistant Workflow Draft Status"
            className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[11px]">
                  Draft – Not Saved
                </span>
                <span className="font-semibold">
                  Prepared by Hiring Workflow Assistant ({assistantDraft.draftId})
                </span>
                {assistantDraft.hasManualEdits && (
                  <span className="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[10px] font-semibold text-amber-800">
                    Manual edits synced
                  </span>
                )}
              </div>
              <p className="text-[11px] text-amber-900">
                Review or edit fields below, or refine via chat. Nothing is stored in the database until you click Save as Draft or Review &amp; Activate.
              </p>
              {(assistantDraft.validation?.warnings || []).length > 0 && (
                <p className="text-[11px] text-amber-800 font-medium">
                  Note: {assistantDraft.validation.warnings.join(' ')}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onRegenerateDraftPart && (
                <button
                  type="button"
                  onClick={() => handleRegeneratePart('workflow')}
                  disabled={Boolean(regeneratingKey)}
                  aria-label="Regenerate complete workflow"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${regeneratingKey === 'workflow' ? 'animate-spin' : ''}`} />
                  Regenerate Workflow
                </button>
              )}
              {onOpenAssistant && (
                <button
                  type="button"
                  onClick={onOpenAssistant}
                  className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100"
                >
                  Refine in Assistant
                </button>
              )}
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

        {isEditing && selectedWorkflow.active_process_count > 0 && (
          <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-start gap-2.5">
            <Layers className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
            <div>
              <strong>Versioning Protection Active:</strong> {selectedWorkflow.active_process_count} candidate
              interview process(es) are already linked to this workflow. Saving changes creates{' '}
              <strong>Version v{(selectedWorkflow.current_version_number || 1) + 1}</strong> for future
              candidates while preserving earlier rounds for candidates currently in progress.
            </div>
          </div>
        )}

        {activeConflict && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <div>
              Selected job already has active workflow <strong>&quot;{activeConflict.name}&quot;</strong>.
              Saving as Draft will leave it active; activating this workflow will ask for confirmation
              before replacing it.
            </div>
          </div>
        )}

        {formError && (
          <div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
            {formError}
          </div>
        )}

        {/* Workflow Header Card */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              {isEditing ? `Edit Workflow: ${selectedWorkflow.name}` : 'Create Interview Workflow'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Define workflow metadata, associate it with a Job Master record, and configure interview rounds dynamically.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="wf-name-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Workflow Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="wf-name-input"
                type="text"
                value={form.name}
                onChange={(e) => updateFormAndSync((p) => ({ ...p, name: e.target.value }))}
                placeholder="e.g., Frontend Engineer Standard Hiring Flow"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="wf-job-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Associated Job (Job Master)
              </label>
              <select
                id="wf-job-select"
                value={form.job_master_id}
                onChange={(e) => updateFormAndSync((p) => ({ ...p, job_master_id: e.target.value }))}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              >
                <option value="">Unassigned (Draft Template)</option>
                {activeJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.job_title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="wf-description-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Description
            </label>
            <textarea
              id="wf-description-input"
              rows={2}
              value={form.description}
              onChange={(e) => updateFormAndSync((p) => ({ ...p, description: e.target.value }))}
              placeholder="Explain the goal, target seniority, and evaluation expectations for this interview workflow..."
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          {isEditing && (
            <div>
              <label htmlFor="wf-change-note" className="block text-xs font-semibold text-slate-700 mb-1.5">
                Version Change Note (creates v{(selectedWorkflow.current_version_number || 1) + 1})
              </label>
              <input
                id="wf-change-note"
                type="text"
                value={form.change_note}
                onChange={(e) => updateFormAndSync((p) => ({ ...p, change_note: e.target.value }))}
                placeholder="e.g., Added Coding Assessment round and updated passing criteria"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
              />
            </div>
          )}
        </div>

        {/* Dynamic Interview Round Builder */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Interview Rounds ({form.rounds.length})
              </h3>
              <p className="text-xs text-slate-500">
                Add, configure, drag-and-drop or reorder rounds. Any number of rounds is supported.
              </p>
            </div>
            <button
              type="button"
              onClick={addRound}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Round
            </button>
          </div>

          {form.rounds.map((round, idx) => (
            <div
              key={round.localKey || idx}
              draggable
              onDragStart={() => setDragIndex(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex !== null && dragIndex !== idx) moveRound(dragIndex, idx);
                setDragIndex(null);
              }}
              className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2.5">
                  <span
                    className="cursor-grab text-slate-400 hover:text-slate-600"
                    title="Drag to reorder round"
                  >
                    <GripVertical className="w-4 h-4" />
                  </span>
                  <span className="w-7 h-7 rounded-lg bg-blue-600 text-white text-xs font-bold flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <span className="text-sm font-semibold text-slate-900">
                    {round.round_name.trim() || `Round ${idx + 1}`}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700">
                    {round.interview_type}
                  </span>
                </div>

                <div className="flex items-center gap-1">
                  {mode === 'create' && onRegenerateDraftPart && (
                    <button
                      type="button"
                      onClick={() => handleRegeneratePart('round', idx)}
                      disabled={Boolean(regeneratingKey)}
                      title="Regenerate this round"
                      aria-label={`Regenerate round ${idx + 1}`}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold text-blue-700 bg-blue-50/70 hover:bg-blue-100 disabled:opacity-40"
                    >
                      <RefreshCw className={`w-3 h-3 ${regeneratingKey === `round-${idx}` ? 'animate-spin' : ''}`} />
                      <span className="hidden sm:inline">Regenerate</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => moveRound(idx, idx - 1)}
                    disabled={idx === 0}
                    title="Move Round Up"
                    aria-label={`Move round ${idx + 1} up`}
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-35"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveRound(idx, idx + 1)}
                    disabled={idx === form.rounds.length - 1}
                    title="Move Round Down"
                    aria-label={`Move round ${idx + 1} down`}
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 disabled:opacity-35"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeRound(idx)}
                    disabled={form.rounds.length <= 1}
                    title="Remove Round"
                    aria-label={`Remove round ${idx + 1}`}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-35"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Round Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    aria-label={`Round ${idx + 1} name`}
                    value={round.round_name}
                    onChange={(e) => updateRoundField(idx, 'round_name', e.target.value)}
                    placeholder="e.g., System Design & Architecture"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>

                <div className="md:col-span-5">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Interview Type
                  </label>
                  <select
                    aria-label={`Round ${idx + 1} type`}
                    value={round.interview_type}
                    onChange={(e) => updateRoundField(idx, 'interview_type', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 bg-white"
                  >
                    {INTERVIEW_TYPE_OPTIONS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Duration (min)
                  </label>
                  <input
                    type="number"
                    min={5}
                    max={480}
                    aria-label={`Round ${idx + 1} duration`}
                    value={round.duration_minutes}
                    onChange={(e) => updateRoundField(idx, 'duration_minutes', e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Round Description
                  </label>
                  <textarea
                    rows={2}
                    aria-label={`Round ${idx + 1} description`}
                    value={round.description}
                    onChange={(e) => updateRoundField(idx, 'description', e.target.value)}
                    placeholder="Scope and objectives covered in this round..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Instructions for Interviewer
                  </label>
                  <textarea
                    rows={2}
                    aria-label={`Round ${idx + 1} instructions`}
                    value={round.interviewer_instructions}
                    onChange={(e) => updateRoundField(idx, 'interviewer_instructions', e.target.value)}
                    placeholder="Key areas to probe, focus topics, or rubric notes..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1 text-xs">
                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} mandatory`}
                    checked={Boolean(round.is_mandatory)}
                    onChange={(e) => updateRoundField(idx, 'is_mandatory', e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Mandatory Round</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} approval required`}
                    checked={Boolean(round.approval_required)}
                    onChange={(e) => {
                      updateRoundField(idx, 'approval_required', e.target.checked);
                      updateRoundApprovalRule(idx, { approval_required: e.target.checked });
                    }}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Approval Required to Proceed</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} allow multiple interviewers`}
                    checked={Boolean(round.allow_multiple_interviewers)}
                    onChange={(e) => updateRoundField(idx, 'allow_multiple_interviewers', e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Allow Multiple Interviewers</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} feedback mandatory`}
                    checked={Boolean(round.written_feedback_mandatory)}
                    onChange={(e) => updateRoundField(idx, 'written_feedback_mandatory', e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Written Feedback Mandatory</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} decision mandatory`}
                    checked={Boolean(round.decision_mandatory)}
                    onChange={(e) => updateRoundField(idx, 'decision_mandatory', e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Decision Mandatory</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label={`Round ${idx + 1} scoring enabled`}
                    checked={Boolean(round.scoring_enabled)}
                    onChange={(e) => updateRoundField(idx, 'scoring_enabled', e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="font-medium text-slate-700">Enable Numerical Score</span>
                </label>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
                {round.scoring_enabled && (
                  <div className="md:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Min Passing Score (%)
                    </label>
                    <input
                      type="number"
                      aria-label={`Round ${idx + 1} passing score`}
                      min={0}
                      max={100}
                      value={round.min_passing_score}
                      onChange={(e) => updateRoundField(idx, 'min_passing_score', e.target.value)}
                      placeholder="e.g., 70"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                    />
                  </div>
                )}

                <div className={round.scoring_enabled ? 'md:col-span-4' : 'md:col-span-6'}>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Minimum Passing Criteria
                  </label>
                  <input
                    type="text"
                    aria-label={`Round ${idx + 1} passing criteria`}
                    value={round.min_passing_criteria}
                    onChange={(e) => updateRoundField(idx, 'min_passing_criteria', e.target.value)}
                    placeholder="e.g., Clear communication and Pass recommendation"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                  />
                </div>

                <div className={round.scoring_enabled ? 'md:col-span-5' : 'md:col-span-6'}>
                  <div className="text-[11px] font-semibold text-slate-600 mb-1.5">
                    Allowed Decision Options
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DECISION_OPTIONS.map((opt) => {
                      const activeOpt = (round.decision_options || []).includes(opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => toggleRoundDecisionOption(idx, opt)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                            activeOpt
                              ? 'bg-blue-50 text-blue-700 border-blue-200'
                              : 'bg-white text-slate-400 border-slate-200'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {round.approval_required && (
                <div className="mt-2 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Round Approval Rules
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Applies when feedback is submitted for this round
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Approval Mode
                      </label>
                      <select
                        aria-label={`Round ${idx + 1} approval mode`}
                        value={round.approval_rule?.approval_mode || 'parallel'}
                        onChange={(e) =>
                          updateRoundApprovalRule(idx, { approval_mode: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
                      >
                        <option value="parallel">Parallel Approval</option>
                        <option value="sequential">Sequential Approval</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Approval Requirement
                      </label>
                      <select
                        aria-label={`Round ${idx + 1} approval requirement`}
                        value={round.approval_rule?.approval_requirement || 'all'}
                        onChange={(e) =>
                          updateRoundApprovalRule(idx, { approval_requirement: e.target.value })
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
                      >
                        <option value="all">All Assigned Approvers</option>
                        <option value="quorum">Minimum Quorum</option>
                      </select>
                    </div>

                    {round.approval_rule?.approval_requirement === 'quorum' && (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Required Quorum Count
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={round.approval_rule?.quorum_count ?? 1}
                          onChange={(e) =>
                            updateRoundApprovalRule(idx, {
                              quorum_count: Math.max(1, Number(e.target.value || 1))
                            })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-900"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <div className="text-[11px] font-semibold text-slate-600 mb-1">
                        Eligible Approver Roles
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[ROLES.APPROVER, ROLES.ADMIN, ROLES.SUPER_ADMIN, ROLES.INTERVIEWER].map((roleId) => {
                          const activeRole = (round.approval_rule?.approver_roles || []).includes(roleId);
                          return (
                            <button
                              key={roleId}
                              type="button"
                              onClick={() => toggleRoundApproverRole(idx, roleId)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                                activeRole
                                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                                  : 'bg-white text-slate-500 border-slate-200'
                              }`}
                            >
                              {ROLE_LABELS[roleId]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-semibold text-slate-600 mb-1">
                        Specific Approvers {round.approval_rule?.approval_mode === 'sequential' ? '(Ordered)' : ''}
                      </div>
                      {assignableApprovers.length === 0 ? (
                        <p className="text-[11px] text-slate-400">
                          Role-based defaults active (all active HR/Super Admin users).
                        </p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {assignableApprovers.map((ap) => {
                            const selectedIdx = (round.approval_rule?.approver_user_ids || []).indexOf(
                              ap.user_id
                            );
                            const isPicked = selectedIdx !== -1;
                            return (
                              <button
                                key={ap.user_id}
                                type="button"
                                onClick={() => toggleRoundApproverUser(idx, ap.user_id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border ${
                                  isPicked
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                {isPicked && round.approval_rule?.approval_mode === 'sequential'
                                  ? `${selectedIdx + 1}. `
                                  : ''}
                                {ap.full_name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-slate-700">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(round.approval_rule?.require_approval_comment)}
                        onChange={(e) =>
                          updateRoundApprovalRule(idx, { require_approval_comment: e.target.checked })
                        }
                        className="rounded border-slate-300 text-blue-600"
                      />
                      Require comment on approval
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={round.approval_rule?.require_rejection_reason ?? true}
                        onChange={(e) =>
                          updateRoundApprovalRule(idx, { require_rejection_reason: e.target.checked })
                        }
                        className="rounded border-slate-300 text-blue-600"
                      />
                      Require reason on rejection
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(round.approval_rule?.allow_interviewer_self_approval)}
                        onChange={(e) =>
                          updateRoundApprovalRule(idx, {
                            allow_interviewer_self_approval: e.target.checked
                          })
                        }
                        className="rounded border-slate-300 text-blue-600"
                      />
                      Allow interviewer self-approval
                    </label>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        <WorkflowPreviewModal
          open={previewState.open}
          preview={previewState.data}
          saving={saving}
          confirmLabel={previewState.pendingAction === 'save_activate' ? 'Confirm & Activate Workflow' : ''}
          onConfirm={
            previewState.pendingAction === 'save_activate'
              ? () => executeSaveForm('active')
              : null
          }
          onClose={() => setPreviewState({ open: false, data: null, pendingAction: null })}
        />

        <ConfirmModal
          open={conflictConfirm.open}
          title="Replace active workflow for this job?"
          description={`${conflictConfirm.message} Continuing will deactivate the previous active workflow while preserving its version for candidates already in progress.`}
          confirmLabel="Replace & Activate"
          destructive={false}
          loading={saving}
          onConfirm={() => conflictConfirm.onConfirmReplace && conflictConfirm.onConfirmReplace()}
          onCancel={() => setConflictConfirm({ open: false, message: '', onConfirmReplace: null })}
        />

        <ConfirmModal
          open={discardDraftConfirmOpen}
          title="Discard unsaved assistant workflow draft?"
          description="This discards the temporary AI-prepared workflow draft and any unsaved manual edits in the builder. Existing saved workflows in the database are unaffected."
          confirmLabel="Discard Draft"
          destructive
          onConfirm={handleConfirmDiscardDraft}
          onCancel={() => setDiscardDraftConfirmOpen(false)}
        />
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Render: Workflow Detail View
  // -------------------------------------------------------------------------
  if (mode === 'view' && selectedWorkflow) {
    const statusBadge = getWorkflowStatusBadge(selectedWorkflow.status);
    const versions = selectedWorkflow.versions || [];

    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMode('list')}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Interview Workflows
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleOpenPreviewFromList(selectedWorkflow)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              <Eye className="w-3.5 h-3.5" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => openEdit(selectedWorkflow)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit
            </button>
            <button
              type="button"
              onClick={() => handleDuplicate(selectedWorkflow)}
              disabled={busyActionId === selectedWorkflow.id}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              <Copy className="w-3.5 h-3.5" />
              Duplicate
            </button>
            {selectedWorkflow.status === 'active' ? (
              <button
                type="button"
                onClick={() => setDeactivateTarget(selectedWorkflow)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-rose-600 border border-rose-200 hover:bg-rose-50"
              >
                <PowerOff className="w-3.5 h-3.5" />
                Deactivate
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleActivate(selectedWorkflow, false)}
                disabled={!selectedWorkflow.job_master_id || busyActionId === selectedWorkflow.id}
                title={selectedWorkflow.job_master_id ? 'Activate workflow' : 'Assign a job in Edit first'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Power className="w-3.5 h-3.5" />
                Activate
              </button>
            )}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-xl font-bold text-slate-900">{selectedWorkflow.name}</h2>
                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}>
                  {selectedWorkflow.status === 'active' ? <CheckCircle2 className="w-3 h-3" /> : <Ban className="w-3 h-3" />}
                  {statusBadge.label}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold">
                  Version v{selectedWorkflow.current_version_number}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                  Job: <strong className="text-slate-700">{selectedWorkflow.job_title || 'Unassigned'}</strong>
                </span>
                <span>Rounds: <strong className="text-slate-700">{selectedWorkflow.round_count}</strong></span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-slate-400" />
                  Total Duration: <strong className="text-slate-700">{selectedWorkflow.total_duration_minutes} min</strong>
                </span>
                <span>Created By: <strong className="text-slate-700">{selectedWorkflow.created_by_name || '—'}</strong></span>
              </div>
            </div>
            <div className="text-[11px] text-slate-400 text-right">
              <div>Created: {formatShortDate(selectedWorkflow.created_at)}</div>
              <div>Updated: {formatShortDate(selectedWorkflow.updated_at)}</div>
            </div>
          </div>

          {selectedWorkflow.description && (
            <p className="text-xs text-slate-700 leading-relaxed">{selectedWorkflow.description}</p>
          )}

          <div className="space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
              Active Round Sequence ({selectedWorkflow.round_count} Rounds)
            </h3>
            <WorkflowRoundSequenceList rounds={selectedWorkflow.rounds || []} />
          </div>

          {versions.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                Workflow Version History ({versions.length})
              </h3>
              <div className="space-y-2">
                {versions.map((v) => (
                  <div
                    key={v.id}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">v{v.version_number}</span>
                      {v.id === selectedWorkflow.current_version_id && (
                        <span className="ml-2 px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-semibold">
                          Latest
                        </span>
                      )}
                      <span className="ml-2 text-slate-600">{v.change_note || v.name}</span>
                    </div>
                    <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-3">
                      <span>{v.round_count} rounds</span>
                      <span>{v.candidate_count || 0} candidate(s) pinned</span>
                      <span>{v.created_by_name}</span>
                      <span>{formatShortDate(v.created_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <WorkflowPreviewModal
          open={previewState.open}
          preview={previewState.data}
          onClose={() => setPreviewState({ open: false, data: null, pendingAction: null })}
        />

        <ConfirmModal
          open={conflictConfirm.open}
          title="Replace active workflow for this job?"
          description={`${conflictConfirm.message} Continuing will deactivate the previous active workflow while preserving its version for candidates already in progress.`}
          confirmLabel="Replace & Activate"
          destructive={false}
          loading={busyActionId === selectedWorkflow.id}
          onConfirm={() => conflictConfirm.onConfirmReplace && conflictConfirm.onConfirmReplace()}
          onCancel={() => setConflictConfirm({ open: false, message: '', onConfirmReplace: null })}
        />

        <ConfirmModal
          open={Boolean(deactivateTarget)}
          title={`Deactivate "${deactivateTarget?.name}"?`}
          description="Deactivating this workflow prevents new candidates from starting on it. Existing candidates already in an interview process keep their saved workflow version."
          confirmLabel="Deactivate Workflow"
          loading={Boolean(deactivateTarget && busyActionId === deactivateTarget.id)}
          onConfirm={handleConfirmDeactivate}
          onCancel={() => setDeactivateTarget(null)}
        />
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Render: Workflow List Page
  // -------------------------------------------------------------------------
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {assistantDraft && assistantDraft.data && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[11px]">
              Draft – Not Saved
            </span>
            <span className="font-semibold">
              Unsaved Assistant Draft: {assistantDraft.data.name || 'Untitled Draft'} ({assistantDraft.data.rounds?.length || 0} rounds)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setManualBlankCreate(false);
                setSelectedWorkflow(null);
                setForm(assistantDraft.data);
                setMode('create');
              }}
              className="px-3 py-1.5 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700"
            >
              Resume Draft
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

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Total Workflows</div>
          <div className="text-xl font-bold text-slate-900 mt-1">{summary.total}</div>
        </div>
        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Active Workflows</div>
          <div className="text-xl font-bold text-emerald-700 mt-1">{summary.active}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Inactive Drafts</div>
          <div className="text-xl font-bold text-slate-700 mt-1">{summary.inactive}</div>
        </div>
        <div className="bg-white rounded-xl border border-blue-200 p-4 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Jobs With Active Flow</div>
          <div className="text-xl font-bold text-blue-700 mt-1">{summary.jobsCovered}</div>
        </div>
      </div>

      {/* Filters & Create Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 flex-1">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search workflow or job..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
            />
          </div>

          <select
            aria-label="Filter workflows by job"
            value={jobFilter}
            onChange={(e) => setJobFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
          >
            <option value="all">All Associated Jobs</option>
            {activeJobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.job_title}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter workflows by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadAllWorkflows}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => startCreate(jobFilter !== 'all' ? jobFilter : '')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            Create Workflow
          </button>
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
          Loading interview workflows...
        </div>
      ) : filteredWorkflows.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center">
            <GitBranch className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            {workflows.length === 0 ? 'No interview workflows created yet' : 'No workflows match your filters'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Create customizable multi-round interview pipelines per job, preview sequences, and assign an active workflow to each Job Master role.
          </p>
          <div>
            <button
              type="button"
              onClick={() => startCreate(jobFilter !== 'all' ? jobFilter : '')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              Create First Workflow
            </button>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 pl-5 pr-3">Workflow Name</th>
                  <th className="py-3 px-3">Associated Job</th>
                  <th className="py-3 px-3">Rounds</th>
                  <th className="py-3 px-3">Version</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Created By</th>
                  <th className="py-3 px-3">Updated</th>
                  <th className="py-3 pl-3 pr-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredWorkflows.map((wf) => {
                  const statusBadge = getWorkflowStatusBadge(wf.status);
                  const busy = busyActionId === wf.id;
                  return (
                    <tr key={wf.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 pl-5 pr-3 max-w-[240px]">
                        <div className="font-semibold text-slate-900">{wf.name}</div>
                        {wf.description && (
                          <div className="text-[11px] text-slate-500 truncate mt-0.5">{wf.description}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 font-medium text-slate-700">
                        {wf.job_title || <span className="text-slate-400 italic">Unassigned</span>}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap text-slate-700 font-medium">
                        {wf.round_count} rounds ({wf.total_duration_minutes}m)
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold">
                          v{wf.current_version_number}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}>
                          {statusBadge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-slate-600">{wf.created_by_name || '—'}</td>
                      <td className="py-3.5 px-3 text-slate-500 whitespace-nowrap">
                        {formatShortDate(wf.updated_at)}
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openView(wf)}
                            disabled={busy}
                            title="View Workflow"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEdit(wf)}
                            disabled={busy}
                            title="Edit Workflow"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenPreviewFromList(wf)}
                            disabled={busy}
                            title="Preview Workflow"
                            className="px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                          >
                            Preview
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicate(wf)}
                            disabled={busy}
                            title="Duplicate Workflow"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          {wf.status === 'active' ? (
                            <button
                              type="button"
                              onClick={() => setDeactivateTarget(wf)}
                              disabled={busy}
                              title="Deactivate Workflow"
                              className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"
                            >
                              <PowerOff className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleActivate(wf, false)}
                              disabled={busy || !wf.job_master_id}
                              title={wf.job_master_id ? 'Activate Workflow' : 'Assign a Job first to activate'}
                              className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 disabled:opacity-40"
                            >
                              <Power className="w-3.5 h-3.5" />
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

          <div className="lg:hidden divide-y divide-slate-100">
            {filteredWorkflows.map((wf) => {
              const statusBadge = getWorkflowStatusBadge(wf.status);
              return (
                <div key={wf.id} className="p-4 space-y-2.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-slate-900">{wf.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {wf.job_title || 'Unassigned'} • {wf.round_count} rounds • v{wf.current_version_number}
                      </div>
                    </div>
                    <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}>
                      {statusBadge.label}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => openView(wf)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold"
                    >
                      View
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(wf)}
                      className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 font-semibold"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(wf)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold"
                    >
                      Duplicate
                    </button>
                    {wf.status === 'active' ? (
                      <button
                        type="button"
                        onClick={() => setDeactivateTarget(wf)}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-600 font-semibold"
                      >
                        Deactivate
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleActivate(wf, false)}
                        disabled={!wf.job_master_id}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-semibold disabled:opacity-40"
                      >
                        Activate
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <WorkflowPreviewModal
        open={previewState.open}
        preview={previewState.data}
        onClose={() => setPreviewState({ open: false, data: null, pendingAction: null })}
      />

      <ConfirmModal
        open={conflictConfirm.open}
        title="Replace active workflow for this job?"
        description={`${conflictConfirm.message} Continuing will deactivate the previous active workflow while preserving its version for candidates already in progress.`}
        confirmLabel="Replace & Activate"
        destructive={false}
        loading={saving || busyActionId !== null}
        onConfirm={() => conflictConfirm.onConfirmReplace && conflictConfirm.onConfirmReplace()}
        onCancel={() => setConflictConfirm({ open: false, message: '', onConfirmReplace: null })}
      />

      <ConfirmModal
        open={Boolean(deactivateTarget)}
        title={`Deactivate "${deactivateTarget?.name}"?`}
        description="Deactivating this workflow prevents new candidates from starting on it. Existing candidates already in an interview process keep their saved workflow version."
        confirmLabel="Deactivate Workflow"
        loading={Boolean(deactivateTarget && busyActionId === deactivateTarget.id)}
        onConfirm={handleConfirmDeactivate}
        onCancel={() => setDeactivateTarget(null)}
      />

      <ConfirmModal
        open={discardDraftConfirmOpen}
        title="Discard unsaved assistant workflow draft?"
        description="This discards the temporary AI-prepared workflow draft and any unsaved manual edits. Existing saved workflows in the database are unaffected."
        confirmLabel="Discard Draft"
        destructive
        onConfirm={handleConfirmDiscardDraft}
        onCancel={() => setDiscardDraftConfirmOpen(false)}
      />
    </div>
  );
}
