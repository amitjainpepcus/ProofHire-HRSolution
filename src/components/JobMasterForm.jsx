import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  Sparkles,
  Plus,
  X,
  Save,
  Loader2,
  AlertCircle,
  CheckCircle2
} from 'lucide-react';
import toast from 'react-hot-toast';
import { generateJobDescription } from '../services/api';
import { emptyJobMasterForm, formToJobMasterPayload } from '../utils/jobFormat';

function TagInput({ label, items, onChange, placeholder, badgeClass = 'bg-slate-100 text-slate-800 border-slate-200' }) {
  const [draft, setDraft] = useState('');

  const addItem = () => {
    const parts = draft
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const existingLower = new Set(items.map((i) => i.toLowerCase()));
    const next = [...items];
    parts.forEach((p) => {
      if (!existingLower.has(p.toLowerCase())) {
        existingLower.add(p.toLowerCase());
        next.push(p);
      }
    });
    onChange(next);
    setDraft('');
  };

  const removeItem = (idx) => {
    onChange(items.filter((_, i) => i !== idx));
  };

  const updateItem = (idx, value) => {
    const next = [...items];
    next[idx] = value;
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <label className="block text-xs font-semibold text-slate-700">{label}</label>
      <div className="flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addItem();
            }
          }}
          placeholder={placeholder}
          className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
        />
        <button
          type="button"
          onClick={addItem}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </div>
      {items.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {items.map((item, idx) => (
            <div
              key={idx}
              className={`inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-lg border text-xs font-medium ${badgeClass}`}
            >
              <input
                type="text"
                value={item}
                onChange={(e) => updateItem(idx, e.target.value)}
                aria-label={`${label} item ${idx + 1}`}
                size={Math.max(4, Math.min(28, item.length + 1))}
                className="bg-transparent focus:outline-none text-xs font-medium"
              />
              <button
                type="button"
                onClick={() => removeItem(idx)}
                className="p-0.5 rounded hover:bg-slate-200/70 text-slate-500 hover:text-rose-600"
                title="Remove item"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function BulletListEditor({ label, items, onChange, placeholder }) {
  const [draft, setDraft] = useState('');

  const addItem = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onChange([...items, trimmed]);
    setDraft('');
  };

  const updateItem = (idx, value) => {
    const next = [...items];
    next[idx] = value;
    onChange(next);
  };

  const removeItem = (idx) => {
    onChange(items.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-2">
      <label className="block text-xs font-semibold text-slate-700">{label}</label>
      <div className="flex gap-2">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addItem();
            }
          }}
          placeholder={placeholder}
          className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
        />
        <button
          type="button"
          onClick={addItem}
          className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </div>
      {items.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {items.map((item, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-400 w-5 text-right flex-shrink-0">
                {idx + 1}.
              </span>
              <input
                type="text"
                value={item}
                onChange={(e) => updateItem(idx, e.target.value)}
                className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 bg-slate-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
              <button
                type="button"
                onClick={() => removeItem(idx)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                title="Remove item"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function JobMasterForm({
  initialForm,
  isEditing = false,
  saving = false,
  draftMeta = null,
  onFormChange,
  onManualDirtyChange,
  onDiscardDraft,
  onSave,
  onCancel
}) {
  const [form, setForm] = useState(() => initialForm || emptyJobMasterForm());
  const [errors, setErrors] = useState({});
  const [generating, setGenerating] = useState(false);
  const [aiDraftMeta, setAiDraftMeta] = useState(null);
  const syncedDraftRevRef = useRef(draftMeta?.revisionKey || '');

  useEffect(() => {
    const revKey = draftMeta?.revisionKey || '';
    if (!revKey) {
      syncedDraftRevRef.current = '';
      return;
    }
    if (syncedDraftRevRef.current !== revKey) {
      syncedDraftRevRef.current = revKey;
      setForm(initialForm || emptyJobMasterForm());
      setErrors({});
    }
  }, [draftMeta?.revisionKey, initialForm]);

  const suggestedSet = new Set(Array.isArray(draftMeta?.suggestedFields) ? draftMeta.suggestedFields : []);

  const setField = (key, value) => {
    const nextForm = { ...form, [key]: value };
    setForm(nextForm);
    if (onFormChange) onFormChange(nextForm);
    if (onManualDirtyChange) onManualDirtyChange(true);
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const validate = () => {
    const next = {};
    if (!form.job_title.trim()) {
      next.job_title = 'Job Title is required.';
    }
    const minVal = form.min_experience !== '' ? Number(form.min_experience) : null;
    const maxVal = form.max_experience !== '' ? Number(form.max_experience) : null;
    if (minVal !== null && (Number.isNaN(minVal) || minVal < 0)) {
      next.experience = 'Minimum experience must be 0 or greater.';
    } else if (maxVal !== null && (Number.isNaN(maxVal) || maxVal < 0)) {
      next.experience = 'Maximum experience must be 0 or greater.';
    } else if (minVal !== null && maxVal !== null && maxVal < minVal) {
      next.experience = 'Maximum experience must be greater than or equal to minimum experience.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleGenerate = async () => {
    if (!form.job_title.trim()) {
      setErrors((prev) => ({ ...prev, job_title: 'Enter a Job Title first to generate a description.' }));
      toast.error('Please enter a Job Title first.');
      return;
    }

    setGenerating(true);
    setErrors((prev) => {
      const next = { ...prev };
      delete next.ai;
      return next;
    });

    try {
      const payload = formToJobMasterPayload(form);
      const res = await generateJobDescription(payload);
      const draft = res.draft || {};
      setForm((prev) => ({
        ...prev,
        job_overview: draft.job_overview || prev.job_overview,
        job_description: draft.job_description || prev.job_description,
        key_responsibilities:
          Array.isArray(draft.key_responsibilities) && draft.key_responsibilities.length
            ? draft.key_responsibilities
            : prev.key_responsibilities,
        required_skills:
          Array.isArray(draft.required_skills) && draft.required_skills.length
            ? draft.required_skills
            : prev.required_skills,
        preferred_skills:
          Array.isArray(draft.preferred_skills) && draft.preferred_skills.length
            ? draft.preferred_skills
            : prev.preferred_skills,
        required_qualifications:
          Array.isArray(draft.required_qualifications) && draft.required_qualifications.length
            ? draft.required_qualifications
            : prev.required_qualifications,
        preferred_qualifications:
          Array.isArray(draft.preferred_qualifications) && draft.preferred_qualifications.length
            ? draft.preferred_qualifications
            : prev.preferred_qualifications,
        additional_requirements:
          draft.additional_requirements ||
          (draft.experience_requirements && !prev.additional_requirements
            ? `Experience Expectations: ${draft.experience_requirements}`
            : prev.additional_requirements)
      }));
      setAiDraftMeta({ generated: true });
      toast.success('Draft generated — review and edit before saving.');
    } catch (err) {
      const msg = err.message || 'Could not generate job description.';
      setErrors((prev) => ({ ...prev, ai: msg }));
      toast.error(msg);
    } finally {
      setGenerating(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;
    await onSave(formToJobMasterPayload(form));
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-6">
      {/* Top Form Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors self-start"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Job Master
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating || saving}
            title="Generate an editable draft with Job Description Assistant"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 shadow-xs transition-colors disabled:opacity-60"
          >
            {generating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-blue-400" />
            )}
            {generating ? 'Processing Draft...' : 'Job Description Assistant'}
          </button>

          <button
            type="submit"
            disabled={saving || generating}
            className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs transition-colors disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            {saving ? 'Saving...' : isEditing ? 'Save Changes' : 'Save Job Master'}
          </button>
        </div>
      </div>

      {draftMeta && (
        <div
          role="status"
          aria-label="Job Master Assistant Draft Status"
          className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full bg-amber-200/80 text-amber-900 font-bold text-[11px]">
                Draft – Not Saved
              </span>
              <span className="font-semibold">
                Populated from Hiring Workflow Assistant ({draftMeta.draftId})
              </span>
              {draftMeta.hasManualEdits && (
                <span className="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[10px] font-semibold text-amber-800">
                  Manual edits synced
                </span>
              )}
            </div>
            <p className="text-[11px] text-amber-900">
              <strong>Draft successfully applied. Please review and edit the job details before saving.</strong>{' '}
              This job is not saved in the database until you click{' '}
              <strong>{isEditing ? 'Save Changes' : 'Save Job Master'}</strong>.
            </p>
            {(draftMeta.warnings || []).length > 0 && (
              <p className="text-[11px] text-amber-800 font-medium">
                {draftMeta.warnings.join(' ')}
              </p>
            )}
          </div>
          {onDiscardDraft && (
            <button
              type="button"
              onClick={onDiscardDraft}
              className="px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-rose-700 font-semibold hover:bg-rose-50"
            >
              Discard Draft
            </button>
          )}
        </div>
      )}

      {aiDraftMeta && (
        <div className="p-3.5 px-4 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center gap-2.5">
          <CheckCircle2 className="w-4 h-4 text-blue-600 flex-shrink-0" />
          <span>
            <strong>Draft generated.</strong> Review and edit any section below, then click{' '}
            <strong>{isEditing ? 'Save Changes' : 'Save Job Master'}</strong> to save.
          </span>
        </div>
      )}

      {errors.ai && (
        <div className="p-3.5 px-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
          <span>{errors.ai}</span>
        </div>
      )}

      {/* Role Metadata Card */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5">
        <h3 className="text-sm font-semibold text-slate-900 pb-3 border-b border-slate-100">
          Role Details
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-5">
            <label htmlFor="jm-title" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Job Title <span className="text-rose-500">*</span>
            </label>
            <input
              id="jm-title"
              type="text"
              value={form.job_title}
              onChange={(e) => setField('job_title', e.target.value)}
              placeholder="e.g. Senior Full Stack Engineer"
              className={`w-full px-3.5 py-2.5 rounded-xl border text-sm text-slate-900 focus:outline-none focus:ring-2 ${
                errors.job_title
                  ? 'border-rose-300 focus:ring-rose-500/20 focus:border-rose-500'
                  : 'border-slate-200 focus:ring-blue-500/20 focus:border-blue-600'
              }`}
            />
            {errors.job_title && (
              <p className="mt-1.5 text-xs text-rose-600 flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5" /> {errors.job_title}
              </p>
            )}
          </div>

          <div className="md:col-span-3">
            <label htmlFor="jm-dept" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Department
            </label>
            <input
              id="jm-dept"
              type="text"
              value={form.department}
              onChange={(e) => setField('department', e.target.value)}
              placeholder="e.g. Engineering"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="jm-min-exp" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Min Exp (yrs)
            </label>
            <input
              id="jm-min-exp"
              type="number"
              min="0"
              step="0.5"
              value={form.min_experience}
              onChange={(e) => {
                setField('min_experience', e.target.value);
                if (errors.experience) setErrors((p) => ({ ...p, experience: undefined }));
              }}
              placeholder="e.g. 3"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="jm-max-exp" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Max Exp (yrs)
            </label>
            <input
              id="jm-max-exp"
              type="number"
              min="0"
              step="0.5"
              value={form.max_experience}
              onChange={(e) => {
                setField('max_experience', e.target.value);
                if (errors.experience) setErrors((p) => ({ ...p, experience: undefined }));
              }}
              placeholder="e.g. 7"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>
        </div>

        {errors.experience && (
          <p className="text-xs text-rose-600 flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5" /> {errors.experience}
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="jm-employment-type" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Employment Type
            </label>
            <select
              id="jm-employment-type"
              value={form.employment_type || ''}
              onChange={(e) => setField('employment_type', e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="">Not specified (select if applicable)</option>
              <option value="Full-Time">Full-Time</option>
              <option value="Part-Time">Part-Time</option>
              <option value="Contract">Contract</option>
              <option value="Internship">Internship</option>
              <option value="Temporary">Temporary</option>
            </select>
          </div>

          <div>
            <label htmlFor="jm-location" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Location
            </label>
            <input
              id="jm-location"
              type="text"
              value={form.location || ''}
              onChange={(e) => setField('location', e.target.value)}
              placeholder="e.g. Remote, Hybrid, or City (left blank unless specified)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>
        </div>

        <div className="flex items-center gap-3 pt-1">
          <span className="text-xs font-semibold text-slate-700">Job Status:</span>
          <div className="inline-flex bg-slate-100 p-1 rounded-xl text-xs font-semibold">
            {['active', 'inactive'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setField('status', st)}
                className={`px-3 py-1 rounded-lg capitalize transition-colors ${
                  form.status === st
                    ? st === 'active'
                      ? 'bg-white text-emerald-700 shadow-xs'
                      : 'bg-white text-slate-700 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Editable Job Description Sections */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5">
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-900">
            Job Description &amp; Requirements Editor
          </h3>
          <span className="text-[11px] text-slate-400">All sections are editable</span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div>
            <label htmlFor="jm-overview" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Job Overview{' '}
              {suggestedSet.has('job_overview') && (
                <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                  Suggested
                </span>
              )}
            </label>
            <textarea
              id="jm-overview"
              rows={4}
              value={form.job_overview}
              onChange={(e) => setField('job_overview', e.target.value)}
              placeholder="High-level purpose and scope of the role..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="jm-desc" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Job Description{' '}
              {suggestedSet.has('job_description') && (
                <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                  Suggested
                </span>
              )}
            </label>
            <textarea
              id="jm-desc"
              rows={4}
              value={form.job_description}
              onChange={(e) => setField('job_description', e.target.value)}
              placeholder="Detailed description of day-to-day work and impact..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>
        </div>

        <BulletListEditor
          label="Key Responsibilities"
          items={form.key_responsibilities}
          onChange={(vals) => setField('key_responsibilities', vals)}
          placeholder="Add a responsibility and press Enter..."
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
          <TagInput
            label="Required Skills"
            items={form.required_skills}
            onChange={(vals) => setField('required_skills', vals)}
            placeholder="e.g. React, Node.js, PostgreSQL (comma-separated or Enter)"
            badgeClass="bg-blue-50 text-blue-800 border-blue-200"
          />

          <TagInput
            label="Preferred Skills"
            items={form.preferred_skills}
            onChange={(vals) => setField('preferred_skills', vals)}
            placeholder="e.g. Docker, GraphQL, AWS"
            badgeClass="bg-slate-100 text-slate-700 border-slate-200"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
          <BulletListEditor
            label={
              suggestedSet.has('required_qualifications')
                ? 'Required Qualifications / Education (Suggested)'
                : 'Required Qualifications / Education'
            }
            items={form.required_qualifications}
            onChange={(vals) => setField('required_qualifications', vals)}
            placeholder="Add a required qualification/education and press Enter..."
          />

          <BulletListEditor
            label="Preferred Qualifications"
            items={form.preferred_qualifications}
            onChange={(vals) => setField('preferred_qualifications', vals)}
            placeholder="Add a preferred qualification and press Enter..."
          />
        </div>

        <div>
          <label htmlFor="jm-additional" className="block text-xs font-semibold text-slate-700 mb-1.5">
            Experience &amp; Additional Requirements
          </label>
          <textarea
            id="jm-additional"
            rows={3}
            value={form.additional_requirements}
            onChange={(e) => setField('additional_requirements', e.target.value)}
            placeholder="Additional role expectations, certifications, or experience context..."
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
          />
        </div>
      </div>
    </form>
  );
}

