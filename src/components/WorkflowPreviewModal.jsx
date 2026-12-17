import React, { useState, useEffect } from 'react';
import {
  X,
  Briefcase,
  Clock,
  CheckCircle2,
  ShieldAlert,
  Users,
  MessageSquare,
  FileCheck2,
  GitBranch,
  PlayCircle,
  AlertTriangle,
  Loader2,
  Lock
} from 'lucide-react';
import { formatShortDate } from '../utils/format';

export function WorkflowRoundSequenceList({ rounds = [] }) {
  if (!rounds.length) {
    return (
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 italic">
        No rounds configured in this workflow.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {rounds.map((r, idx) => (
        <div
          key={r.id || r.localKey || idx}
          className="p-4 rounded-xl bg-slate-50/80 border border-slate-200 space-y-2.5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <span className="w-6 h-6 rounded-lg bg-blue-600 text-white text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                {r.sequence_order || idx + 1}
              </span>
              <div>
                <div className="text-sm font-semibold text-slate-900">{r.round_name}</div>
                <div className="text-xs text-slate-500 mt-0.5">{r.interview_type}</div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-white border border-slate-200 text-slate-700">
                <Clock className="w-3 h-3 text-slate-400" />
                {r.duration_minutes} min
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  r.is_mandatory
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {r.is_mandatory ? 'Mandatory' : 'Optional'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  r.approval_required
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {r.approval_required ? 'Approval Required' : 'Auto-Proceed'}
              </span>
            </div>
          </div>

          {r.description && (
            <p className="text-xs text-slate-700 leading-relaxed pl-8">{r.description}</p>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 pl-8">
            <span className="inline-flex items-center gap-1">
              <Users className="w-3 h-3 text-slate-400" />
              {r.allow_multiple_interviewers ? 'Multiple Interviewers Allowed' : 'Single Interviewer'}
            </span>
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="w-3 h-3 text-slate-400" />
              {r.written_feedback_mandatory ? 'Written Feedback Mandatory' : 'Feedback Optional'}
            </span>
            <span className="inline-flex items-center gap-1">
              <FileCheck2 className="w-3 h-3 text-slate-400" />
              {r.decision_mandatory ? 'Decision Mandatory' : 'Decision Optional'}
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-slate-400" />
              {r.scoring_enabled
                ? r.min_passing_score !== null && r.min_passing_score !== undefined && r.min_passing_score !== ''
                  ? `Min Score: ${r.min_passing_score}%`
                  : 'Numeric Scoring Enabled'
                : 'Qualitative Evaluation'}
            </span>
          </div>

          {(r.min_passing_criteria || r.interviewer_instructions || (r.decision_options && r.decision_options.length > 0)) && (
            <div className="pl-8 pt-1 space-y-1 text-[11px] text-slate-600">
              {r.min_passing_criteria && (
                <div>
                  <strong className="text-slate-700">Passing Criteria:</strong> {r.min_passing_criteria}
                </div>
              )}
              {r.interviewer_instructions && (
                <div>
                  <strong className="text-slate-700">Interviewer Instructions:</strong> {r.interviewer_instructions}
                </div>
              )}
              {Array.isArray(r.decision_options) && r.decision_options.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  <strong className="text-slate-700 mr-1">Decisions:</strong>
                  {r.decision_options.map((opt) => (
                    <span
                      key={opt}
                      className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 text-[10px] font-medium"
                    >
                      {opt}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function WorkflowPreviewModal({
  open,
  preview,
  saving = false,
  confirmLabel = '',
  onConfirm = null,
  onClose
}) {
  if (!open || !preview) return null;

  const rounds = preview.rounds || [];
  const totalRounds = preview.total_rounds ?? rounds.length;
  const totalMinutes =
    preview.total_duration_minutes ??
    rounds.reduce((sum, r) => sum + (Number(r.duration_minutes) || 0), 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workflow-preview-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 flex items-center justify-center flex-shrink-0">
              <GitBranch className="w-5 h-5" />
            </div>
            <div>
              <h3 id="workflow-preview-title" className="text-base font-semibold text-slate-900">
                Workflow Preview
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Review sequence, round configuration, duration, and approvals before saving or activating.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close preview modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Job Title
              </div>
              <div className="text-sm font-semibold text-slate-900 mt-1 flex items-center gap-1.5">
                <Briefcase className="w-3.5 h-3.5 text-blue-600 flex-shrink-0" />
                <span>{preview.job_title || 'Unassigned'}</span>
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                Workflow Name
              </div>
              <div className="text-sm font-semibold text-slate-900 mt-1">
                {preview.workflow_name || preview.name}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200">
              <div className="text-[11px] font-semibold text-blue-700 uppercase tracking-wider">
                Total Rounds &amp; Duration
              </div>
              <div className="text-sm font-bold text-blue-900 mt-1">
                {totalRounds} Round{totalRounds === 1 ? '' : 's'} ({totalMinutes} mins)
              </div>
            </div>
          </div>

          {preview.description && (
            <div className="text-xs text-slate-600 bg-white border border-slate-200 rounded-xl p-3.5">
              <strong className="text-slate-800">Description:</strong> {preview.description}
            </div>
          )}

          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
              Configured Round Sequence ({totalRounds})
            </div>
            <WorkflowRoundSequenceList rounds={rounds} />
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          >
            Close Preview
          </button>
          {onConfirm && confirmLabel && (
            <button
              type="button"
              onClick={onConfirm}
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function InitiateInterviewModal({
  open,
  shortlistItem,
  existingProcess = null,
  availableWorkflow = null,
  loadingContext = false,
  saving = false,
  onConfirm,
  onOpenWorkflows,
  onClose
}) {
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setNotes('');
    setError('');
  }, [open, shortlistItem]);

  if (!open || !shortlistItem) return null;

  const isAlreadyInitiated = Boolean(existingProcess);
  const workflowToDisplay = isAlreadyInitiated
    ? {
        name: existingProcess.workflow_name_snapshot,
        version: existingProcess.workflow_version_number,
        rounds: existingProcess.rounds || []
      }
    : availableWorkflow
      ? {
          name: availableWorkflow.name,
          version: availableWorkflow.current_version_number,
          rounds: availableWorkflow.rounds || []
        }
      : null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!availableWorkflow && !isAlreadyInitiated) {
      setError('Configure and activate an interview workflow for this job before initializing.');
      return;
    }
    setError('');
    onConfirm({
      candidate_id: shortlistItem.candidate_id,
      shortlist_id: shortlistItem.id,
      workflow_id: availableWorkflow?.id || null,
      notes: notes.trim()
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="initiate-interview-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-700 border border-purple-200 flex items-center justify-center flex-shrink-0">
              <PlayCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 id="initiate-interview-title" className="text-base font-semibold text-slate-900">
                {isAlreadyInitiated ? 'Candidate Interview Process' : 'Initiate Interview Process'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {shortlistItem.candidate_name} — <strong>{shortlistItem.job_title}</strong>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close interview process modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          {loadingContext ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Loading job interview workflow...
            </div>
          ) : isAlreadyInitiated ? (
            <>
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-emerald-700" />
                  Interview Process Initialized ({existingProcess.status})
                </div>
                <div>
                  Locked to <strong>{existingProcess.workflow_name_snapshot}</strong> (Version{' '}
                  <strong>v{existingProcess.workflow_version_number}</strong>). Initiated by{' '}
                  {existingProcess.initiated_by_name} on {formatShortDate(existingProcess.initiated_at)}.
                </div>
                {existingProcess.notes && (
                  <div className="pt-1 text-emerald-800">
                    <strong>Notes:</strong> {existingProcess.notes}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                  Round Sequence (v{existingProcess.workflow_version_number} — {workflowToDisplay.rounds.length} Rounds)
                </div>
                <WorkflowRoundSequenceList rounds={workflowToDisplay.rounds} />
              </div>
            </>
          ) : workflowToDisplay ? (
            <form id="initiate-interview-form" onSubmit={handleSubmit} className="space-y-4">
              <div className="p-3.5 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-blue-900 space-y-1">
                <div className="font-semibold flex items-center justify-between gap-2">
                  <span>Active Job Workflow: {workflowToDisplay.name}</span>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-blue-200 text-blue-700 text-[11px]">
                    Version v{workflowToDisplay.version} • {workflowToDisplay.rounds.length} Rounds
                  </span>
                </div>
                <p className="text-[11px] text-blue-800">
                  Initiating locks this candidate to workflow version <strong>v{workflowToDisplay.version}</strong> so later workflow edits will not disrupt rounds in progress.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                  Configured Rounds
                </div>
                <WorkflowRoundSequenceList rounds={workflowToDisplay.rounds} />
              </div>

              <div>
                <label htmlFor="init-process-notes" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Initialization Notes (Optional)
                </label>
                <textarea
                  id="init-process-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional kickoff note for interview coordinators..."
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-900"
                />
              </div>

              {error && (
                <p role="alert" className="text-xs text-rose-600 font-medium">
                  {error}
                </p>
              )}
            </form>
          ) : (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-2.5">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                No Active Interview Workflow Configured
              </div>
              <p>
                No active interview workflow is assigned to <strong>{shortlistItem.job_title}</strong> yet.
                Create and activate a workflow in <strong>Interview Workflow</strong> first.
              </p>
              {onOpenWorkflows && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenWorkflows(shortlistItem.job_master_id || null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Configure Interview Workflow
                </button>
              )}
            </div>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
          >
            Close
          </button>
          {!isAlreadyInitiated && workflowToDisplay && (
            <button
              type="submit"
              form="initiate-interview-form"
              disabled={saving || loadingContext}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-purple-600 hover:bg-purple-700 text-white shadow-sm disabled:opacity-60"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Initiate Interview Process
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
