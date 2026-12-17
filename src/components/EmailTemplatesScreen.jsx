import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  FileText,
  Plus,
  Edit3,
  Eye,
  Power,
  AlertCircle,
  Workflow,
  X
} from 'lucide-react';
import {
  getEmailTemplates,
  createEmailTemplate,
  updateEmailTemplate,
  toggleEmailTemplate,
  previewEmailTemplate,
  getEmailAutomationRules,
  updateEmailAutomationRule
} from '../services/api';

const DYNAMIC_VARIABLES = [
  'candidate_name',
  'job_title',
  'interview_date',
  'interview_time',
  'timezone',
  'interview_mode',
  'meeting_location',
  'round_name',
  'interviewer_name',
  'recruiter_name',
  'company_name',
  'notes',
  'decision_reason'
];

export default function EmailTemplatesScreen() {
  const [tab, setTab] = useState('templates');
  const [templates, setTemplates] = useState([]);
  const [categories, setCategories] = useState(['Candidate', 'Interview', 'Feedback', 'Decision', 'Internal']);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(true);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState(null);
  const [form, setForm] = useState({
    name: '',
    category: 'Candidate',
    subject_template: '',
    body_template: '',
    is_active: true
  });
  const [previewResult, setPreviewResult] = useState(null);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [tplRes, ruleRes] = await Promise.all([
        getEmailTemplates(true),
        getEmailAutomationRules()
      ]);
      setTemplates(tplRes.templates || []);
      if (Array.isArray(tplRes.categories)) setCategories(tplRes.categories);
      setRules(ruleRes.rules || []);
    } catch (e) {
      toast.error(e.message || 'Failed to load email templates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCreate = () => {
    setEditingTpl(null);
    setForm({
      name: '',
      category: 'Candidate',
      subject_template: 'Update on {{job_title}} at {{company_name}}',
      body_template: 'Hi {{candidate_name}},\n\n\n\nBest regards,\n{{recruiter_name}}\n{{company_name}}',
      is_active: true
    });
    setPreviewResult(null);
    setEditorOpen(true);
  };

  const openEdit = async (tpl) => {
    setEditingTpl(tpl);
    setForm({
      name: tpl.name,
      category: tpl.category,
      subject_template: tpl.subject_template,
      body_template: tpl.body_template,
      is_active: Boolean(tpl.is_active)
    });
    setEditorOpen(true);
    try {
      const prev = await previewEmailTemplate({
        subject_template: tpl.subject_template,
        body_template: tpl.body_template
      });
      setPreviewResult(prev);
    } catch (e) {
      setPreviewResult(null);
    }
  };

  const handleRunPreview = async () => {
    try {
      const prev = await previewEmailTemplate({
        subject_template: form.subject_template,
        body_template: form.body_template
      });
      setPreviewResult(prev);
    } catch (e) {
      toast.error(e.message || 'Failed to preview template.');
    }
  };

  const handleInsertVariable = (varName) => {
    setForm((prev) => ({
      ...prev,
      body_template: `${prev.body_template}${prev.body_template && !prev.body_template.endsWith(' ') && !prev.body_template.endsWith('\n') ? ' ' : ''}{{${varName}}}`
    }));
  };

  const handleSaveTemplate = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingTpl) {
        await updateEmailTemplate(editingTpl.id, form);
        toast.success('Email template updated.');
      } else {
        await createEmailTemplate(form);
        toast.success('Email template created.');
      }
      setEditorOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(err.message || 'Failed to save template.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleTemplate = async (tpl) => {
    try {
      await toggleEmailTemplate(tpl.id, !tpl.is_active);
      toast.success(`Template "${tpl.name}" ${tpl.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      toast.error(err.message || 'Failed to toggle template.');
    }
  };

  const handleUpdateRule = async (rule, patch) => {
    try {
      await updateEmailAutomationRule(rule.event_key, patch);
      toast.success(`Updated rule: ${rule.event_label}`);
      await loadAll();
    } catch (err) {
      toast.error(err.message || 'Failed to update automation rule.');
    }
  };

  const visibleTemplates =
    categoryFilter === 'All'
      ? templates
      : templates.filter((t) => t.category === categoryFilter);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      <div className="p-3.5 px-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2.5">
        <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
        <span>
          <strong>Development Mode Active (MockEmailProvider):</strong> Templates render simulated Outbox records and live previews with sample data. No external emails are sent.
        </span>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTab('templates')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 ${
                tab === 'templates' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Email Templates ({templates.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('rules')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 ${
                tab === 'rules' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Workflow className="w-3.5 h-3.5" />
              Automation Rules ({rules.length})
            </button>
          </div>

          {tab === 'templates' && (
            <div className="flex items-center gap-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Filter templates by category"
                className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-white"
              >
                <option value="All">All Categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
              >
                <Plus className="w-3.5 h-3.5" />
                New Template
              </button>
            </div>
          )}
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading email configuration...</div>
        ) : tab === 'templates' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-5">
            {visibleTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className={`rounded-xl border p-4 flex flex-col justify-between gap-3 ${
                  tpl.is_active ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-80'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700">
                        {tpl.category}
                      </span>
                      <h3 className="text-sm font-bold text-slate-900 mt-1.5">{tpl.name}</h3>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        tpl.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {tpl.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  <div className="text-xs font-semibold text-slate-700 truncate">{tpl.subject_template}</div>
                  <p className="text-[11px] text-slate-500 line-clamp-3 whitespace-pre-wrap">{tpl.body_template}</p>
                </div>

                <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(tpl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Edit3 className="w-3 h-3" /> Edit / Preview
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleTemplate(tpl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Power className="w-3 h-3" />
                    {tpl.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {rules.map((r) => (
              <div key={r.event_key} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-slate-900">{r.event_label}</div>
                  <div className="text-[11px] text-slate-500">{r.description}</div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    Template: <span className="font-semibold">{r.template_name || r.template_key}</span> • Recipient:{' '}
                    <span className="font-semibold">{r.recipient_type}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <select
                    value={r.default_status}
                    onChange={(e) => handleUpdateRule(r, { default_status: e.target.value })}
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white"
                  >
                    <option value="Simulated">Auto Simulated</option>
                    <option value="Draft">Save as Draft</option>
                    <option value="Queued">Queue Only</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => handleUpdateRule(r, { is_enabled: !r.is_enabled })}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                      r.is_enabled
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-slate-100 text-slate-600 border-slate-200'
                    }`}
                  >
                    {r.is_enabled ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Template Editor & Preview Modal */}
      {editorOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Email Template Editor"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                {editingTpl ? `Edit Template: ${editingTpl.name}` : 'Create Email Template'}
              </h3>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTemplate} className="p-5 overflow-y-auto grid grid-cols-1 lg:grid-cols-2 gap-5">
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Template Name *</label>
                    <input
                      type="text"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      required
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
                    <select
                      value={form.category}
                      onChange={(e) => setForm({ ...form, category: e.target.value })}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
                    >
                      {categories.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Subject Template *</label>
                  <input
                    type="text"
                    value={form.subject_template}
                    onChange={(e) => setForm({ ...form, subject_template: e.target.value })}
                    required
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
                  />
                </div>

                <div>
                  <div className="text-[11px] font-semibold text-slate-600 mb-1">
                    Click to Insert Dynamic Variable
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DYNAMIC_VARIABLES.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => handleInsertVariable(v)}
                        className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-[10px] font-mono text-slate-700 hover:text-blue-700"
                      >
                        {`{{${v}}}`}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Body Template *</label>
                  <textarea
                    rows={8}
                    value={form.body_template}
                    onChange={(e) => setForm({ ...form, body_template: e.target.value })}
                    required
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 font-sans"
                  />
                </div>

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={handleRunPreview}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100"
                  >
                    <Eye className="w-3.5 h-3.5" /> Preview with Sample Data
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
                  >
                    {saving ? 'Saving...' : 'Save Template'}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                  <span>Sample Data Preview (Simulated)</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-amber-100 text-amber-800">Not Sent</span>
                </div>
                {previewResult ? (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-slate-900">{previewResult.subject}</div>
                    <div className="p-3 rounded-lg bg-white border border-slate-200 text-xs text-slate-700 whitespace-pre-wrap leading-relaxed">
                      {previewResult.body_text}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Click &quot;Preview with Sample Data&quot; to inspect rendered variables before saving.
                  </p>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
