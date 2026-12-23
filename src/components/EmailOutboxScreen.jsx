import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  Inbox,
  Search,
  Eye,
  XCircle,
  Sparkles,
  Plus,
  AlertCircle,
  X
} from 'lucide-react';
import {
  getEmailOutbox,
  getEmailOutboxDetail,
  simulateOutboxEmail,
  cancelOutboxEmail
} from '../services/api';
import PrepareEmailModal from './PrepareEmailModal';

const STATUS_BADGE = {
  Draft: 'bg-slate-100 text-slate-700 border-slate-200',
  Queued: 'bg-amber-100 text-amber-800 border-amber-200',
  Simulated: 'bg-blue-100 text-blue-800 border-blue-200',
  Cancelled: 'bg-rose-100 text-rose-800 border-rose-200',
  Failed: 'bg-rose-100 text-rose-900 border-rose-300'
};

export default function EmailOutboxScreen({
  assistantDraft = null,
  onAssistantDraftChange = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null
}) {
  const [emails, setEmails] = useState([]);
  const [counts, setCounts] = useState({ total: 0, Draft: 0, Queued: 0, Simulated: 0, Cancelled: 0, Failed: 0 });
  const [providerSettings, setProviderSettings] = useState(null);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('All');
  const [triggerFilter, setTriggerFilter] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');

  const [detailEmail, setDetailEmail] = useState(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const lastEmailDraftRevRef = React.useRef('');

  const loadOutbox = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getEmailOutbox({
        status: statusFilter !== 'All' ? statusFilter : undefined,
        triggerSource: triggerFilter !== 'All' ? triggerFilter : undefined,
        q: searchQuery.trim() || undefined,
        limit: 150
      });
      setEmails(res.emails || []);
      if (res.counts) setCounts(res.counts);
      if (res.provider_settings) setProviderSettings(res.provider_settings);
    } catch (e) {
      toast.error(e.message || 'Failed to load email outbox.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, triggerFilter, searchQuery]);

  useEffect(() => {
    loadOutbox();
  }, [loadOutbox]);

  useEffect(() => {
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) lastEmailDraftRevRef.current = '';
      return;
    }
    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (lastEmailDraftRevRef.current !== revKey) {
      lastEmailDraftRevRef.current = revKey;
      setComposerOpen(true);
    }
  }, [assistantDraft]);

  const handleViewDetail = async (id) => {
    try {
      const res = await getEmailOutboxDetail(id);
      setDetailEmail(res.email || null);
    } catch (e) {
      toast.error(e.message || 'Failed to load email content.');
    }
  };

  const handleSimulate = async (id) => {
    try {
      await simulateOutboxEmail(id);
      toast.success('Email record marked Simulated in Development Mode.');
      await loadOutbox();
      if (detailEmail?.id === id) handleViewDetail(id);
    } catch (e) {
      toast.error(e.message || 'Failed to simulate email.');
    }
  };

  const handleCancel = async (id) => {
    try {
      await cancelOutboxEmail(id, 'Cancelled from Email Outbox');
      toast.success('Email record cancelled.');
      await loadOutbox();
      if (detailEmail?.id === id) handleViewDetail(id);
    } catch (e) {
      toast.error(e.message || 'Failed to cancel email.');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      <div className="p-3.5 px-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
          <span>
            <strong>Development Mode ({providerSettings?.active_provider || 'mock'}):</strong> MockEmailProvider stores simulated and draft emails locally. External sending is disabled.
          </span>
        </div>
        <span className="px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[10px] font-bold">
          {providerSettings?.status_message || 'Email provider is not configured.'}
        </span>
      </div>

      {/* Status Summary Cards (No Sent/Delivered) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {[
          { label: 'Total Records', value: counts.total, filter: 'All' },
          { label: 'Simulated', value: counts.Simulated, filter: 'Simulated' },
          { label: 'Draft', value: counts.Draft, filter: 'Draft' },
          { label: 'Queued', value: counts.Queued, filter: 'Queued' },
          { label: 'Cancelled', value: counts.Cancelled, filter: 'Cancelled' },
          { label: 'Failed', value: counts.Failed, filter: 'Failed' }
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => setStatusFilter(card.filter)}
            className={`p-3 rounded-xl border text-left transition-all ${
              statusFilter === card.filter
                ? 'border-blue-500 bg-blue-50/60 shadow-sm'
                : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <div className="text-xl font-bold text-slate-900">{card.value || 0}</div>
            <div className="text-[11px] font-semibold text-slate-600">{card.label}</div>
          </button>
        ))}
      </div>

      {/* Outbox Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search recipient, subject, template, candidate..."
                aria-label="Search email outbox"
                className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter outbox by status"
              className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
            >
              <option value="All">All Statuses</option>
              <option value="Simulated">Simulated</option>
              <option value="Draft">Draft</option>
              <option value="Queued">Queued</option>
              <option value="Cancelled">Cancelled</option>
              <option value="Failed">Failed</option>
            </select>
            <select
              value={triggerFilter}
              onChange={(e) => setTriggerFilter(e.target.value)}
              aria-label="Filter outbox by trigger source"
              className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
            >
              <option value="All">All Triggers</option>
              <option value="workflow_event">Workflow Event</option>
              <option value="manual_composer">Manual Composer</option>
              <option value="assistant_confirmed">Hiring Assistant</option>
              <option value="reminder_engine">Reminder Scheduler</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => setComposerOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" />
            Prepare Email
          </button>
        </div>

        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500">Loading email outbox...</div>
        ) : emails.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Inbox className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-700">No email records match this filter</div>
            <p className="text-xs text-slate-500">
              Workflow events and manual drafts appear here as Simulated or Draft records.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 text-slate-500 uppercase text-[10px] font-bold border-b border-slate-200">
                  <th className="py-3 px-4">Recipient</th>
                  <th className="py-3 px-4">Subject & Template</th>
                  <th className="py-3 px-4">Candidate / Job</th>
                  <th className="py-3 px-4">Trigger</th>
                  <th className="py-3 px-4">Created</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {emails.map((em) => (
                  <tr key={em.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{em.recipient_name || em.recipient_email}</div>
                      <div className="text-[11px] text-slate-500">{em.recipient_email}</div>
                    </td>
                    <td className="py-3 px-4 max-w-xs">
                      <div className="font-semibold text-slate-800 truncate">{em.subject}</div>
                      <div className="text-[11px] text-blue-700">{em.template_name || 'Custom'}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-800">{em.candidate_name || '—'}</div>
                      <div className="text-[11px] text-slate-500">{em.job_title_snapshot || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-[11px] text-slate-600">{em.trigger_source}</td>
                    <td className="py-3 px-4 text-[11px] text-slate-500">{em.created_at}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          STATUS_BADGE[em.status] || STATUS_BADGE.Draft
                        }`}
                      >
                        {em.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleViewDetail(em.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="w-3 h-3" /> Preview
                        </button>
                        {['Draft', 'Queued'].includes(em.status) && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleSimulate(em.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-semibold hover:bg-blue-700"
                            >
                              <Sparkles className="w-3 h-3" /> Simulate
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancel(em.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-200 text-rose-700 text-[11px] font-semibold hover:bg-rose-50"
                            >
                              <XCircle className="w-3 h-3" /> Cancel
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Email Content & Audit Preview Modal */}
      {detailEmail && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Outbox Email Preview"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{detailEmail.subject}</h3>
                <p className="text-[11px] text-slate-500">
                  To: {detailEmail.recipient_email} • Status: {detailEmail.status} ({detailEmail.provider_name})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailEmail(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-800 whitespace-pre-wrap leading-relaxed">
                {detailEmail.body_text}
              </div>

              {Array.isArray(detailEmail.history) && detailEmail.history.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-slate-700">Email Event History</h4>
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                    {detailEmail.history.map((h) => (
                      <div key={h.id} className="p-2.5 text-[11px] flex items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-800">{h.action}</span>{' '}
                          <span className="text-slate-600">→ {h.new_status}</span>
                          <div className="text-slate-500">{h.details}</div>
                        </div>
                        <span className="text-slate-400 flex-shrink-0">{h.created_at}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <PrepareEmailModal
        open={composerOpen}
        assistantDraft={assistantDraft}
        onDraftChange={onAssistantDraftChange}
        onDiscardDraft={() => {
          lastEmailDraftRevRef.current = '';
          if (onDiscardAssistantDraft) onDiscardAssistantDraft();
          setComposerOpen(false);
        }}
        onClose={() => setComposerOpen(false)}
        onSuccess={() => {
          if (assistantDraft && onAssistantDraftSaved) onAssistantDraftSaved();
          loadOutbox();
        }}
      />
    </div>
  );
}
