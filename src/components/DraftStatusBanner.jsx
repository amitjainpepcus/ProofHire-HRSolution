import React from 'react';
import { getDraftStatusLabel } from '../utils/assistantDrafts';

/**
 * Reusable banner for all ProofHire forms populated by the Universal AI Draft Integration Framework.
 */
export default function DraftStatusBanner({
  draft,
  actionHint = 'Review all suggested fields before manually saving.',
  onDiscard = null
}) {
  if (!draft) return null;

  const statusLabel = draft.hasManualEdits
    ? 'Draft Edited – Not Saved'
    : getDraftStatusLabel(draft.status || 'draft_applied');
  const missing = Array.isArray(draft.missingRequired) ? draft.missingRequired : [];
  const warnings = Array.isArray(draft.validation?.warnings) ? draft.validation.warnings : [];

  return (
    <div
      role="status"
      aria-label={`${draft.moduleLabel || draft.module || 'Assistant'} Draft Status`}
      className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-2.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[11px]">
            {statusLabel}
          </span>
          <span className="font-semibold">
            {draft.summary || `Populated ${draft.moduleLabel || draft.module} from Hiring Workflow Assistant`}
          </span>
          {draft.hasManualEdits && (
            <span className="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[10px] font-semibold text-amber-800">
              Manual edits synced
            </span>
          )}
        </div>
        <p className="text-[11px] text-amber-900">
          <strong>Draft successfully applied.</strong> {actionHint}
        </p>
        {missing.length > 0 && (
          <p className="text-[11px] text-rose-800 font-semibold">
            Required manual fields: {missing.join(', ')}
          </p>
        )}
        {warnings.length > 0 && (
          <p className="text-[11px] text-amber-800 font-medium">{warnings.join(' ')}</p>
        )}
      </div>

      {onDiscard && (
        <button
          type="button"
          onClick={onDiscard}
          className="px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-rose-700 font-semibold hover:bg-rose-50 text-[11px]"
        >
          Discard Draft
        </button>
      )}
    </div>
  );
}
