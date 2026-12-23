import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { X, Mail, Eye, Save, Sparkles, AlertCircle } from 'lucide-react';
import { getEmailTemplates, previewEmailTemplate, composeEmail } from '../services/api';
import DraftStatusBanner from './DraftStatusBanner';

export default function PrepareEmailModal({
  open,
  candidate = null,
  round = null,
  defaultTemplateKey = 'internal_hr_notification',
  assistantDraft = null,
  onDraftChange = null,
  onDiscardDraft = null,
  onClose,
  onSuccess = null
}) {
  const [templates, setTemplates] = useState([]);
  const [selectedKey, setSelectedKey] = useState(defaultTemplateKey);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [previewMode, setPreviewMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingTpl, setLoadingTpl] = useState(false);

  const candId =
    candidate?.dbId ||
    candidate?.id ||
    candidate?.candidate_id ||
    round?.candidate_id ||
    (assistantDraft?.appliedToForm ? assistantDraft?.data?.candidate_id : null) ||
    null;
  const roundId =
    round?.id ||
    round?.round_id ||
    (assistantDraft?.appliedToForm ? assistantDraft?.data?.interview_round_id : null) ||
    null;

  const emitEmailDraftSync = (next) => {
    if (onDraftChange && assistantDraft && assistantDraft.appliedToForm) {
      onDraftChange({
        recipient_email: next.recipient_email ?? recipientEmail,
        recipient_name: next.recipient_name ?? recipientName,
        subject: next.subject ?? subject,
        body_text: next.body_text ?? bodyText,
        template_key: next.template_key ?? selectedKey,
        candidate_id: candId,
        interview_round_id: roundId
      });
    }
  };

  const applyTemplatePreview = useCallback(
    async (tplList, tplKey) => {
      const tpl = (tplList || []).find((t) => t.template_key === tplKey) || (tplList || [])[0];
      if (!tpl) return;
      try {
        const res = await previewEmailTemplate({
          subject_template: tpl.subject_template,
          body_template: tpl.body_template,
          candidate_id: candId ? Number(candId) : null,
          interview_round_id: roundId ? Number(roundId) : null
        });
        setSubject(res.subject || tpl.subject_template);
        setBodyText(res.body_text || tpl.body_template);
        emitEmailDraftSync({
          template_key: tplKey,
          subject: res.subject || tpl.subject_template,
          body_text: res.body_text || tpl.body_template
        });
      } catch (e) {
        setSubject(tpl.subject_template || '');
        setBodyText(tpl.body_template || '');
        emitEmailDraftSync({
          template_key: tplKey,
          subject: tpl.subject_template || '',
          body_text: tpl.body_template || ''
        });
      }
    },
    [candId, roundId] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    if (!open) return;
    setPreviewMode(false);
    if (assistantDraft && assistantDraft.appliedToForm && assistantDraft.data) {
      const d = assistantDraft.data;
      setRecipientEmail(d.recipient_email || '');
      setRecipientName(d.recipient_name || '');
      setSubject(d.subject || '');
      setBodyText(d.body_text || '');
      setSelectedKey(d.template_key || defaultTemplateKey || 'internal_hr_notification');
      getEmailTemplates(false)
        .then((res) => setTemplates(res.templates || []))
        .catch(() => { });
      return;
    }
    setRecipientEmail(candidate?.email || candidate?.candidate_email || round?.candidate_email || '');
    setRecipientName(candidate?.name || candidate?.candidate_name || round?.candidate_name || '');
    setSelectedKey(defaultTemplateKey || 'internal_hr_notification');

    setLoadingTpl(true);
    getEmailTemplates(false)
      .then((res) => {
        const list = res.templates || [];
        setTemplates(list);
        const preferred = list.find((t) => t.template_key === defaultTemplateKey)
          ? defaultTemplateKey
          : list[0]?.template_key || '';
        setSelectedKey(preferred);
        return applyTemplatePreview(list, preferred);
      })
      .catch(() => { })
      .finally(() => setLoadingTpl(false));
  }, [open, candidate, round, defaultTemplateKey, applyTemplatePreview, assistantDraft?.draftId, assistantDraft?.assistantRevision, assistantDraft?.appliedToForm]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const handleTemplateChange = async (newKey) => {
    setSelectedKey(newKey);
    await applyTemplatePreview(templates, newKey);
  };

  const handleSubmit = async (action) => {
    if (!recipientEmail.trim() || !recipientEmail.includes('@')) {
      toast.error('Please enter a valid recipient email.');
      return;
    }
    if (!subject.trim() || !bodyText.trim()) {
      toast.error('Subject and message body are required.');
      return;
    }
    setBusy(true);
    try {
      const tplObj = templates.find((t) => t.template_key === selectedKey);
      const res = await composeEmail({
        action,
        recipient_email: recipientEmail.trim(),
        recipient_name: recipientName.trim(),
        subject: subject.trim(),
        body_text: bodyText,
        template_id: tplObj ? tplObj.id : null,
        template_key: selectedKey || null,
        template_name: tplObj ? tplObj.name : 'Custom Email',
        candidate_id: candId ? Number(candId) : null,
        interview_round_id: roundId ? Number(roundId) : null,
        trigger_source: 'manual_composer'
      });
      toast.success(
        action === 'simulate'
          ? 'Simulated email generated in Outbox (Development Mode — not sent externally).'
          : 'Email draft saved in Outbox.'
      );
      if (onSuccess) onSuccess(res.email);
      onClose();
    } catch (err) {
      toast.error(err.message || 'Failed to prepare email.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Prepare Email Composer"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Mail className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Prepare Email (Development Mode)
              </h3>
              <p className="text-[11px] text-slate-500">
                No external email will be sent. Records are saved or simulated inside ProofHire Outbox.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            aria-label="Close email composer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {assistantDraft && assistantDraft.appliedToForm && (
            <DraftStatusBanner
              draft={assistantDraft}
              actionHint="Review recipient, subject, and body before clicking Save as Draft or Generate Simulated Email."
              onDiscard={onDiscardDraft}
            />
          )}
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <span>
              <strong>Development Mode Active:</strong> MockEmailProvider is used. Generating a simulated email stores an auditable Outbox record without contacting any external mail server.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Email Template
              </label>
              <select
                value={selectedKey}
                onChange={(e) => handleTemplateChange(e.target.value)}
                disabled={loadingTpl}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.template_key}>
                    {t.name} ({t.category})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Recipient Email *
              </label>
              <input
                aria-label="Recipient Email"
                type="email"
                value={recipientEmail}
                onChange={(e) => {
                  const v = e.target.value;
                  setRecipientEmail(v);
                  emitEmailDraftSync({ recipient_email: v });
                }}
                placeholder="candidate@example.com"
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
              />
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">Message Content</span>
            <button
              type="button"
              onClick={() => setPreviewMode((p) => !p)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Eye className="w-3.5 h-3.5" />
              {previewMode ? 'Edit Message' : 'Preview Email'}
            </button>
          </div>

          {previewMode ? (
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
              <div className="text-[11px] text-slate-500">
                To: <span className="font-semibold text-slate-800">{recipientName ? `${recipientName} <${recipientEmail}>` : recipientEmail}</span>
              </div>
              <div className="text-sm font-bold text-slate-900">{subject}</div>
              <div className="text-xs text-slate-700 whitespace-pre-wrap leading-relaxed bg-white p-3 rounded-lg border border-slate-200">
                {bodyText}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Subject *</label>
                <input
                  aria-label="Email Subject"
                  type="text"
                  value={subject}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSubject(v);
                    emitEmailDraftSync({ subject: v });
                  }}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Body *</label>
                <textarea
                  aria-label="Email Body"
                  rows={7}
                  value={bodyText}
                  onChange={(e) => {
                    const v = e.target.value;
                    setBodyText(v);
                    emitEmailDraftSync({ body_text: v });
                  }}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 font-sans"
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => handleSubmit('draft')}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 disabled:opacity-60"
          >
            <Save className="w-3.5 h-3.5" />
            Save as Draft
          </button>
          <button
            type="button"
            onClick={() => handleSubmit('simulate')}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Generate Simulated Email
          </button>
        </div>
      </div>
    </div>
  );
}
