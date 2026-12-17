import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Bot,
  RefreshCw,
  Loader2,
  Send,
  CheckCircle2,
  ArrowRight,
  BarChart3,
  Activity,
  Sparkles,
  Settings,
  RotateCcw,
  ShieldAlert,
  X
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getAssistantDashboard,
  runAssistantMonitoring,
  updateAssistantConfig,
  getAssistantInsights,
  getAssistantCandidateSummary,
  askHiringAssistant,
  getAssistantConversations,
  prepareAssistantAction,
  getAssistantActions,
  confirmAssistantAction,
  cancelAssistantAction,
  getAssistantActionHistory,
  getAgentActivity,
  retryAgentTask,
  getAvailableInterviewers
} from '../services/api';
import { hasPermission, hasAnyPermission } from '../utils/permissions';

function formatTs(ts) {
  if (!ts) return '—';
  const norm = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

function PriorityBadge({ priority }) {
  const cls =
    priority === 'High'
      ? 'bg-rose-50 text-rose-700 border-rose-200'
      : priority === 'Medium'
        ? 'bg-amber-50 text-amber-800 border-amber-200'
        : 'bg-slate-100 text-slate-700 border-slate-200';
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold border ${cls}`}>
      {priority}
    </span>
  );
}

function StatusPill({ status }) {
  const map = {
    Completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Executed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    Running: 'bg-blue-50 text-blue-700 border-blue-200',
    Pending: 'bg-amber-50 text-amber-800 border-amber-200',
    'Pending Confirmation': 'bg-amber-50 text-amber-800 border-amber-200',
    'Requires Human Review': 'bg-indigo-50 text-indigo-700 border-indigo-200',
    Failed: 'bg-rose-50 text-rose-700 border-rose-200',
    Cancelled: 'bg-slate-100 text-slate-600 border-slate-200'
  };
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold border ${map[status] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
      {status}
    </span>
  );
}

function MonitoringConfigModal({ open, config, onSave, onClose }) {
  const [form, setForm] = useState({
    monitoring_interval_minutes: 15,
    screening_backlog_threshold: 3,
    overdue_grace_minutes: 30,
    idle_job_days: 7,
    auto_refresh_enabled: true
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && config) {
      setForm({
        monitoring_interval_minutes: Number(config.monitoring_interval_minutes || 15),
        screening_backlog_threshold: Number(config.screening_backlog_threshold || 3),
        overdue_grace_minutes: Number(config.overdue_grace_minutes ?? 30),
        idle_job_days: Number(config.idle_job_days || 7),
        auto_refresh_enabled: Boolean(config.auto_refresh_enabled ?? true)
      });
    }
  }, [open, config]);

  if (!open) return null;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSave(form);
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Failed to save configuration.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50" role="dialog" aria-modal="true" aria-label="Monitoring Settings">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Settings className="w-4 h-4 text-blue-600" />
            Recruitment Monitoring Settings
          </h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={submit} className="p-5 space-y-3.5 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Monitoring Interval (minutes)</label>
            <input
              type="number"
              min={1}
              max={1440}
              value={form.monitoring_interval_minutes}
              onChange={(e) => setForm((p) => ({ ...p, monitoring_interval_minutes: Number(e.target.value || 15) }))}
              className="w-full px-3 py-2 rounded-xl border border-slate-200"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Screening Backlog Threshold</label>
              <input
                type="number"
                min={1}
                value={form.screening_backlog_threshold}
                onChange={(e) => setForm((p) => ({ ...p, screening_backlog_threshold: Number(e.target.value || 3) }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Overdue Grace (mins)</label>
              <input
                type="number"
                min={0}
                value={form.overdue_grace_minutes}
                onChange={(e) => setForm((p) => ({ ...p, overdue_grace_minutes: Number(e.target.value || 0) }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={form.auto_refresh_enabled}
              onChange={(e) => setForm((p) => ({ ...p, auto_refresh_enabled: e.target.checked }))}
            />
            <span className="font-semibold text-slate-700">Enable automatic deduplicated dashboard checks</span>
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-200 font-semibold text-slate-700">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-60">
              {busy ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ActionConfirmModal({
  open,
  actionRequest,
  interviewers,
  onConfirm,
  onCancelRequest,
  onClose
}) {
  const [selectedInterviewers, setSelectedInterviewers] = useState([]);
  const [interviewDate, setInterviewDate] = useState('');
  const [startTime, setStartTime] = useState('10:00');
  const [mode, setMode] = useState('Online');
  const [message, setMessage] = useState('');
  const [emailTemplateKey, setEmailTemplateKey] = useState('internal_hr_notification');
  const [emailAction, setEmailAction] = useState('draft');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && actionRequest) {
      const p = actionRequest.payload || {};
      setSelectedInterviewers(p.interviewer_user_ids || []);
      setInterviewDate(p.interview_date || new Date().toISOString().slice(0, 10));
      setStartTime(p.start_time || '10:00');
      setMode(p.interview_mode || 'Online');
      setMessage(p.message || '');
      setEmailTemplateKey(p.suggested_template_key || p.template_key || 'internal_hr_notification');
      setEmailAction(p.action || 'draft');
    }
  }, [open, actionRequest]);

  if (!open || !actionRequest) return null;

  const at = actionRequest.action_type;

  const handleConfirm = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const overridePayload = {};
      if (at === 'assign_interviewer') overridePayload.interviewer_user_ids = selectedInterviewers;
      if (at === 'prepare_schedule_request') {
        overridePayload.interview_date = interviewDate;
        overridePayload.start_time = startTime;
        overridePayload.interview_mode = mode;
      }
      if (at === 'prepare_email_draft') {
        overridePayload.template_key = emailTemplateKey;
        overridePayload.action = emailAction;
      }
      if (message.trim()) overridePayload.message = message.trim();
      await onConfirm(actionRequest.id, overridePayload);
      onClose();
    } catch (err) {
      toast.error(err?.message || 'Action execution failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50" role="dialog" aria-modal="true" aria-label="Confirm Assistant Action">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Confirm Workflow Action</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">Human confirmation is required before modifying any record.</p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-3.5 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
            <p><span className="font-semibold text-slate-600">Action:</span> <strong className="text-slate-900">{actionRequest.action_title}</strong></p>
            <p><span className="font-semibold text-slate-600">Target:</span> <strong className="text-slate-900">{actionRequest.target_label}</strong></p>
            <p><span className="font-semibold text-slate-600">Expected Result:</span> {actionRequest.expected_result}</p>
          </div>

          {at === 'assign_interviewer' && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Select Interviewer(s)</label>
              <div className="max-h-32 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
                {interviewers.map((iv) => (
                  <label key={iv.id} className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-slate-50">
                    <input
                      type="checkbox"
                      checked={selectedInterviewers.includes(iv.id)}
                      onChange={() =>
                        setSelectedInterviewers((prev) =>
                          prev.includes(iv.id) ? prev.filter((x) => x !== iv.id) : [...prev, iv.id]
                        )
                      }
                    />
                    <span>{iv.full_name || iv.email}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {at === 'prepare_schedule_request' && (
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Date</label>
                <input type="date" value={interviewDate} onChange={(e) => setInterviewDate(e.target.value)} className="w-full px-2.5 py-2 rounded-xl border border-slate-200" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Start Time</label>
                <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className="w-full px-2.5 py-2 rounded-xl border border-slate-200" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Mode</label>
                <select value={mode} onChange={(e) => setMode(e.target.value)} className="w-full px-2.5 py-2 rounded-xl border border-slate-200 bg-white">
                  <option value="Online">Online</option>
                  <option value="In-person">In-person</option>
                  <option value="Telephone">Telephone</option>
                </select>
              </div>
            </div>
          )}

          {['prepare_feedback_followup', 'prepare_approval_reminder', 'prepare_candidate_review'].includes(at) && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Internal Reminder Message</label>
              <textarea
                rows={2}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Optional note included in the in-app notification..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>
          )}

          {at === 'prepare_email_draft' && (
            <div className="space-y-3 p-3 rounded-xl border border-blue-200 bg-blue-50/40">
              <div className="text-[11px] text-blue-900 font-semibold">
                Development Mode: Creates a Draft or Simulated Outbox record (no external email sent).
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Suggested Template</label>
                  <select
                    value={emailTemplateKey}
                    onChange={(e) => setEmailTemplateKey(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="candidate_selected">Candidate Selected</option>
                    <option value="candidate_rejected">Candidate Rejected</option>
                    <option value="talent_pool">Talent Pool</option>
                    <option value="candidate_shortlisted">Candidate Shortlisted</option>
                    <option value="interview_invitation">Interview Invitation</option>
                    <option value="feedback_reminder">Feedback Reminder</option>
                    <option value="internal_hr_notification">Internal HR Notification</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Outbox Status</label>
                  <select
                    value={emailAction}
                    onChange={(e) => setEmailAction(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="draft">Save as Draft</option>
                    <option value="simulate">Generate Simulated Record</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-between items-center pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={async () => {
                await onCancelRequest(actionRequest.id);
                onClose();
              }}
              className="px-3.5 py-2 rounded-xl border border-rose-200 text-rose-700 font-semibold hover:bg-rose-50"
            >
              Discard Request
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-xl border border-slate-200 text-slate-700 font-semibold">
                Close
              </button>
              <button type="submit" disabled={busy} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700 disabled:opacity-60">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {busy ? 'Executing...' : 'Confirm & Execute'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function HiringAssistantScreen({
  currentUser,
  candidates = [],
  onNavigateScreen,
  onActivityChanged
}) {
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'chat' | 'actions' | 'insights' | 'activity'
  const [loading, setLoading] = useState(true);
  const [dashboard, setDashboard] = useState(null);
  const [scanning, setScanning] = useState(false);

  // Chat state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [chatCandidateId, setChatCandidateId] = useState('');

  // Actions & Activity & Insights
  const [actionsList, setActionsList] = useState([]);
  const [actionHistory, setActionHistory] = useState([]);
  const [confirmModalAction, setConfirmModalAction] = useState(null);
  const [interviewers, setInterviewers] = useState([]);
  const [insightsReport, setInsightsReport] = useState(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [candidateSummary, setCandidateSummary] = useState(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [activityData, setActivityData] = useState({ tasks: [], logs: [] });
  const [configOpen, setConfigOpen] = useState(false);

  const isHrOrAdmin = hasAnyPermission(currentUser, ['manage_candidates', 'review_feedback', 'manage_interviews', 'finalize_hiring', 'approve_candidates']);
  const canViewInsights = hasAnyPermission(currentUser, ['manage_candidates', 'review_feedback', 'approve_candidates', 'finalize_hiring', 'view_reports', 'manage_users']);
  const canPrepareActions = hasAnyPermission(currentUser, ['manage_candidates', 'review_feedback', 'approve_candidates', 'finalize_hiring', 'manage_interviews']);
  const canViewActivity = hasAnyPermission(currentUser, ['manage_users', 'manage_settings', 'view_audit_logs', 'review_feedback', 'finalize_hiring']);
  const canConfigureMonitor = currentUser?.role === 'super_admin' || hasPermission(currentUser, 'manage_permissions') || hasPermission(currentUser, 'manage_settings');

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadDashboard = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const d = await getAssistantDashboard(forceRefresh);
      if (isMountedRef.current) setDashboard(d);
    } catch (err) {
      if (isMountedRef.current) toast.error(err?.message || 'Failed to load assistant dashboard.');
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  const loadExtras = useCallback(async () => {
    try {
      const convs = await getAssistantConversations();
      if (isMountedRef.current) {
        setConversations(convs);
        if (convs.length && !conversationId) {
          setConversationId(convs[0].id);
          setMessages(convs[0].messages || []);
        }
      }
      if (canPrepareActions) {
        const [acts, hist, ivs] = await Promise.all([
          getAssistantActions(),
          getAssistantActionHistory(),
          getAvailableInterviewers().catch(() => [])
        ]);
        if (isMountedRef.current) {
          setActionsList(acts);
          setActionHistory(hist);
          setInterviewers(ivs || []);
        }
      }
      if (canViewInsights) {
        const rep = await getAssistantInsights();
        if (isMountedRef.current) setInsightsReport(rep);
      }
      if (canViewActivity) {
        const act = await getAgentActivity();
        if (isMountedRef.current) setActivityData(act);
      }
    } catch (e) {
      // ignore partial permission loads
    }
  }, [canPrepareActions, canViewInsights, canViewActivity, conversationId]);

  useEffect(() => {
    loadDashboard(false);
    loadExtras();
  }, [loadDashboard, loadExtras]);

  const handleRunMonitoring = async () => {
    setScanning(true);
    try {
      await runAssistantMonitoring();
      await loadDashboard(true);
      if (canViewActivity) {
        const act = await getAgentActivity();
        setActivityData(act);
      }
      toast.success('Recruitment monitoring scan completed.');
    } catch (err) {
      toast.error(err?.message || 'Monitoring scan failed.');
    } finally {
      setScanning(false);
    }
  };

  const handleSaveConfig = async (payload) => {
    await updateAssistantConfig(payload);
    await loadDashboard(false);
    toast.success('Monitoring settings saved.');
  };

  const handleAsk = async (e, customQ = null) => {
    if (e) e.preventDefault();
    const qText = (customQ !== null ? customQ : question).trim();
    if (!qText) return;
    setAsking(true);
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, sender: 'user', question: qText, created_at: new Date().toISOString() }
    ]);
    if (customQ === null) setQuestion('');
    try {
      const reply = await askHiringAssistant({
        question: qText,
        conversation_id: conversationId,
        candidate_id: chatCandidateId ? Number(chatCandidateId) : null
      });
      setConversationId(reply.conversation_id);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          answer_text: reply.answer_text,
          agent_used: reply.agent_used,
          model_used: reply.model_used,
          structured: reply,
          created_at: new Date().toISOString()
        }
      ]);
      if (canViewActivity) {
        getAgentActivity().then((act) => isMountedRef.current && setActivityData(act)).catch(() => {});
      }
    } catch (err) {
      toast.error(err?.message || 'Assistant could not answer that question.');
    } finally {
      setAsking(false);
    }
  };

  const handlePrepareAction = async (rec) => {
    const actionType = rec.suggested_action_type || 'prepare_candidate_review';
    try {
      const created = await prepareAssistantAction({
        action_type: actionType,
        candidate_id: rec.candidate_id || null,
        job_master_id: rec.job_master_id || null,
        interview_round_id: rec.interview_round_id || null,
        feedback_id: rec.feedback_id || null,
        payload: { message: rec.recommended_action }
      });
      setActionsList((prev) => [created, ...prev]);
      setConfirmModalAction(created);
      toast.success('Action prepared. Please review and confirm before execution.');
    } catch (err) {
      toast.error(err?.message || 'Failed to prepare action.');
    }
  };

  const handleConfirmAction = async (actionId, overridePayload) => {
    const updated = await confirmAssistantAction(actionId, overridePayload);
    setActionsList((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    const hist = await getAssistantActionHistory();
    setActionHistory(hist);
    await loadDashboard(true);
    if (onActivityChanged) onActivityChanged();
    toast.success(`Executed: ${updated.action_title}`);
  };

  const handleCancelAction = async (actionId) => {
    const updated = await cancelAssistantAction(actionId, 'Discarded by user');
    setActionsList((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    const hist = await getAssistantActionHistory();
    setActionHistory(hist);
    toast.success('Prepared action discarded.');
  };

  const handleGenerateCandidateSummary = async (refresh = false) => {
    if (!selectedCandidateId) return;
    setLoadingSummary(true);
    try {
      const sum = await getAssistantCandidateSummary(Number(selectedCandidateId), refresh);
      setCandidateSummary(sum);
    } catch (err) {
      toast.error(err?.message || 'Failed to generate candidate summary.');
    } finally {
      setLoadingSummary(false);
    }
  };

  const handleRetryTask = async (taskId) => {
    try {
      await retryAgentTask(taskId);
      const act = await getAgentActivity();
      setActivityData(act);
      toast.success('Agent task retried successfully.');
    } catch (err) {
      toast.error(err?.message || 'Retry failed.');
    }
  };

  const ov = dashboard?.overview || {};
  const priorityActions = dashboard?.priority_actions || [];
  const overviewCards = isHrOrAdmin
    ? [
        { label: 'Active Jobs', val: ov.active_jobs ?? 0, screen: 'jobs' },
        { label: 'Total Candidates', val: ov.total_candidates ?? 0, screen: 'candidates' },
        { label: 'Under Screening', val: ov.under_screening ?? 0, screen: 'candidates' },
        { label: 'Shortlisted', val: ov.shortlisted ?? 0, screen: 'shortlist' },
        { label: 'Interviews Scheduled', val: ov.interviews_scheduled ?? 0, screen: 'assignments' },
        { label: 'Feedback Pending', val: ov.feedback_pending ?? 0, screen: 'feedback-review' },
        { label: 'Approvals Pending', val: ov.approvals_pending ?? 0, screen: 'approvals' },
        { label: 'Awaiting Final Review', val: ov.awaiting_final_review ?? 0, screen: 'final-review' },
        { label: 'Selected Candidates', val: ov.selected_candidates ?? 0, screen: 'final-review' }
      ]
    : [
        { label: 'Assigned Candidates', val: ov.total_candidates ?? 0, screen: 'candidates' },
        { label: 'Scheduled Interviews', val: ov.interviews_scheduled ?? 0, screen: 'my-interviews' },
        { label: 'My Feedback Pending', val: ov.feedback_pending ?? 0, screen: 'my-interviews' }
      ];

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'chat', label: 'Ask Hiring Assistant' },
    canPrepareActions && { id: 'actions', label: `Recommended Actions (${priorityActions.length})` },
    canViewInsights && { id: 'insights', label: 'Candidate Insights' },
    canViewActivity && { id: 'activity', label: 'Agent Activity' }
  ].filter(Boolean);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 flex items-center justify-center">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Hiring Workflow Assistant</h2>
            <p className="text-xs text-slate-500">
              Monitor all recruitment stages, review AI-assisted insights, ask questions, and confirm prepared workflow actions.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canConfigureMonitor && (
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <Settings className="w-3.5 h-3.5" />
              Monitor Config
            </button>
          )}
          {isHrOrAdmin && (
            <button
              type="button"
              onClick={handleRunMonitoring}
              disabled={scanning}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Run Monitoring Scan
            </button>
          )}
        </div>
      </div>

      {/* Navigation Tabs (Section 15) */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
              activeTab === t.id
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Overview */}
      {activeTab === 'overview' && (
        loading && !dashboard ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center">
            <Loader2 className="w-6 h-6 animate-spin text-blue-600 mx-auto" />
            <p className="text-xs text-slate-500 mt-2">Running pipeline monitoring checks...</p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* A. Recruitment Overview */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {overviewCards.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  onClick={() => onNavigateScreen && onNavigateScreen(c.screen)}
                  className="bg-white rounded-2xl border border-slate-200 p-4 text-left hover:border-blue-300 hover:shadow-xs transition-all"
                >
                  <p className="text-[11px] font-semibold text-slate-500">{c.label}</p>
                  <p className="text-2xl font-bold text-slate-900 mt-1">{c.val}</p>
                </button>
              ))}
            </div>

            {/* B. Assistant Insights */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-600" />
                Assistant Insights
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                {(dashboard?.insights || []).map((ins) => (
                  <button
                    key={ins.id}
                    type="button"
                    onClick={() => onNavigateScreen && onNavigateScreen(ins.target_screen)}
                    className={`p-3 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                      ins.severity === 'high' && ins.count > 0
                        ? 'bg-rose-50/70 border-rose-200 text-rose-900 hover:bg-rose-50'
                        : ins.severity === 'medium' && ins.count > 0
                          ? 'bg-amber-50/70 border-amber-200 text-amber-900 hover:bg-amber-50'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span>{ins.text}</span>
                    <ArrowRight className="w-3.5 h-3.5 flex-shrink-0 opacity-70" />
                  </button>
                ))}
              </div>
            </div>

            {/* C. Priority Action Center */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
              <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Priority Action Center</h3>
                <span className="text-[11px] text-slate-500">
                  Generated from live workflow states · Last check: {formatTs(dashboard?.as_of)}
                </span>
              </div>
              {priorityActions.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  No urgent bottlenecks or pending workflow tasks detected right now.
                </div>
              ) : (
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="p-3.5 font-bold">Priority</th>
                      <th className="p-3.5 font-bold">Stage</th>
                      <th className="p-3.5 font-bold">Task</th>
                      <th className="p-3.5 font-bold">Recommended Action</th>
                      <th className="p-3.5 font-bold">Reason</th>
                      <th className="p-3.5 font-bold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {priorityActions.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50/70">
                        <td className="p-3.5"><PriorityBadge priority={rec.priority} /></td>
                        <td className="p-3.5 font-semibold text-slate-700">{rec.stage}</td>
                        <td className="p-3.5">
                          <p className="font-bold text-slate-900">{rec.task_title}</p>
                          <p className="text-[11px] text-slate-500">{rec.issue_summary}</p>
                        </td>
                        <td className="p-3.5 text-slate-700">{rec.recommended_action}</td>
                        <td className="p-3.5 text-[11px] text-slate-500">{rec.reason}</td>
                        <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => onNavigateScreen && onNavigateScreen(rec.target_screen, rec.candidate_id)}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50"
                          >
                            Open
                          </button>
                          {canPrepareActions && (
                            <button
                              type="button"
                              onClick={() => handlePrepareAction(rec)}
                              className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700"
                            >
                              Prepare Action
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )
      )}

      {/* TAB 2: Ask Hiring Assistant */}
      {activeTab === 'chat' && (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 text-xs h-fit">
            <h3 className="text-sm font-bold text-slate-900">Quick Questions</h3>
            <div className="space-y-1.5">
              {[
                'How many candidates are currently in the recruitment pipeline?',
                'Which approvals are pending?',
                'What actions require my attention today?',
                'Which interviews are scheduled this week?',
                'Show candidates waiting for interviews.'
              ].map((promptTxt) => (
                <button
                  key={promptTxt}
                  type="button"
                  onClick={() => handleAsk(null, promptTxt)}
                  className="w-full text-left p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 hover:bg-blue-50 hover:border-blue-200 transition-colors"
                >
                  {promptTxt}
                </button>
              ))}
            </div>
            {conversations.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <p className="font-bold text-slate-700">Recent Sessions</p>
                {conversations.slice(0, 5).map((cv) => (
                  <button
                    key={cv.id}
                    type="button"
                    onClick={() => {
                      setConversationId(cv.id);
                      setMessages(cv.messages || []);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate ${
                      conversationId === cv.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {cv.title}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-200 flex flex-col min-h-[480px] shadow-xs">
            <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <Bot className="w-4 h-4 text-blue-600" />
                <span className="font-bold text-slate-900">Ask Hiring Assistant</span>
              </div>
              <select
                value={chatCandidateId}
                onChange={(e) => setChatCandidateId(e.target.value)}
                aria-label="Context Candidate"
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs"
              >
                <option value="">All accessible candidates</option>
                {candidates.map((c) => (
                  <option key={c.dbId || c.id} value={c.dbId || c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div className="flex-1 p-5 space-y-4 overflow-y-auto max-h-[420px] text-xs">
              {messages.length === 0 ? (
                <div className="py-12 text-center text-slate-400 space-y-1">
                  <Bot className="w-8 h-8 mx-auto text-slate-300" />
                  <p className="font-semibold text-slate-600">Ask a question about candidates, approvals, interviews, or workflow bottlenecks.</p>
                  <p>Answers use real database records only and obey your role permissions.</p>
                </div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={`flex ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl p-3.5 space-y-2 ${
                        m.sender === 'user'
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-50 border border-slate-200 text-slate-800'
                      }`}
                    >
                      {m.sender === 'user' ? (
                        <p>{m.question}</p>
                      ) : (
                        <>
                          <p className="font-medium leading-relaxed">{m.answer_text}</p>
                          {(m.structured?.key_points || []).length > 0 && (
                            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-600">
                              {m.structured.key_points.map((kp, i) => (
                                <li key={i}>{kp}</li>
                              ))}
                            </ul>
                          )}
                          {(m.structured?.navigation_links || []).length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {m.structured.navigation_links.map((nl, i) => (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => onNavigateScreen && onNavigateScreen(nl.screen, nl.candidate_id)}
                                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-blue-700 font-semibold hover:bg-blue-50 text-[11px]"
                                >
                                  {nl.label}
                                </button>
                              ))}
                            </div>
                          )}
                          <p className="text-[10px] text-slate-400">
                            {m.agent_used || 'Orchestrator'} · {m.model_used || 'verified-db'}
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={(e) => handleAsk(e, null)} className="p-4 border-t border-slate-100 flex gap-2">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about pending approvals, candidate strengths, feedback conflicts, or next actions..."
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs"
              />
              <button
                type="submit"
                disabled={asking || !question.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {asking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                Ask
              </button>
            </form>
          </div>
        </div>
      )}

      {/* TAB 3: Recommended Actions & Prepared Human Confirmations */}
      {activeTab === 'actions' && canPrepareActions && (
        <div className="space-y-5 text-xs">
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <span>
              Safeguard policy: The assistant never executes autonomous selections, rejections, feedback edits, or approvals. Prepared actions require explicit human confirmation.
            </span>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-100">
              <h3 className="text-sm font-bold text-slate-900">Prepared Actions Queue</h3>
            </div>
            {actionsList.length === 0 ? (
              <p className="p-6 text-slate-500 text-center">No prepared actions yet. Click &quot;Prepare Action&quot; on any recommendation to stage one for confirmation.</p>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="p-3.5 font-bold">Action</th>
                    <th className="p-3.5 font-bold">Target</th>
                    <th className="p-3.5 font-bold">Status</th>
                    <th className="p-3.5 font-bold">Result</th>
                    <th className="p-3.5 font-bold text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {actionsList.map((act) => (
                    <tr key={act.id}>
                      <td className="p-3.5 font-bold text-slate-900">{act.action_title}</td>
                      <td className="p-3.5 text-slate-700">{act.target_label}</td>
                      <td className="p-3.5"><StatusPill status={act.status} /></td>
                      <td className="p-3.5 text-slate-600">{act.execution_result || act.expected_result}</td>
                      <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                        {act.status === 'Pending Confirmation' && (
                          <>
                            <button
                              type="button"
                              onClick={() => setConfirmModalAction(act)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700"
                            >
                              Review &amp; Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCancelAction(act.id)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 font-semibold hover:bg-slate-50"
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {actionHistory.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5">
              <h3 className="text-sm font-bold text-slate-900">Action Confirmation Audit History</h3>
              {actionHistory.map((h) => (
                <div key={h.id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex justify-between gap-2">
                  <span><strong>{h.actor_name}</strong> · {h.event_type} ({h.action_type}) — {h.details}</span>
                  <span className="text-slate-500 flex-shrink-0">{formatTs(h.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Candidate Insights & Bottleneck Reports */}
      {activeTab === 'insights' && canViewInsights && (
        <div className="space-y-6 text-xs">
          {/* Candidate Analysis Agent Brief */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Candidate Summary Brief (13-Part Analysis)</h3>
                <p className="text-[11px] text-slate-500">Strictly separates Extracted Facts, Interviewer Observations, Assistant Analysis, and Human Decisions.</p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={selectedCandidateId}
                  onChange={(e) => setSelectedCandidateId(e.target.value)}
                  aria-label="Select candidate for summary"
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select candidate...</option>
                  {candidates.map((c) => (
                    <option key={c.dbId || c.id} value={c.dbId || c.id}>{c.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedCandidateId || loadingSummary}
                  onClick={() => handleGenerateCandidateSummary(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
                >
                  {loadingSummary ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  Generate Summary
                </button>
              </div>
            </div>

            {candidateSummary && (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-500">
                  <span>Generated: {formatTs(candidateSummary.generated_at)} · Model: <strong>{candidateSummary.model_used}</strong></span>
                  <span>Human Decision Status: <strong>{candidateSummary.provenance_separation?.human_decisions?.final_review_status}</strong></span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <p className="font-bold text-slate-900">1. Candidate Overview</p>
                    <p>{candidateSummary.sections?.['1_candidate_overview']}</p>
                    <p className="pt-1 font-bold text-slate-900">2. Relevant Experience</p>
                    <p>{candidateSummary.sections?.['2_relevant_experience']}</p>
                    <p className="pt-1 font-bold text-slate-900">5. Resume Screening Summary</p>
                    <p>Fit Score: {candidateSummary.sections?.['5_resume_screening_summary']?.fitScore ?? 'Unavailable'}% ({candidateSummary.sections?.['5_resume_screening_summary']?.fitBand})</p>
                  </div>
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                    <p className="font-bold text-slate-900">6. Interview Performance &amp; Conflicts</p>
                    <p>{candidateSummary.sections?.['6_interview_performance_summary']?.narrative}</p>
                    <p className="text-amber-800">{candidateSummary.sections?.['11_conflicting_interviewer_observations']}</p>
                    <p className="pt-1 font-bold text-slate-900">10. Missing / Unavailable Info</p>
                    <p>{(candidateSummary.sections?.['10_missing_skills_or_experience'] || []).join('; ')}</p>
                    <p className="pt-1 font-bold text-blue-800">13. Recommended Next Step</p>
                    <p className="font-semibold text-blue-900">{candidateSummary.sections?.['13_recommended_next_step']}</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section 11 Reports */}
          {insightsReport && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-blue-600" />
                  Recruitment Workflow Bottlenecks &amp; Stage Analytics
                </h3>
                <span className="text-[11px] text-slate-500">
                  Avg Feedback Turnaround: <strong>{insightsReport.avg_feedback_turnaround_hours != null ? `${insightsReport.avg_feedback_turnaround_hours} hrs` : 'Insufficient data'}</strong>
                </span>
              </div>
              <p className="text-[11px] text-slate-500">{insightsReport.date_range?.methodology}</p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <p className="font-bold text-slate-800">Stage Timings (Historical Averages)</p>
                  {(insightsReport.stage_timings || []).map((st) => (
                    <p key={st.stage} className="flex justify-between">
                      <span>{st.stage}</span>
                      <strong>{st.avg_days != null ? `${st.avg_days} days (n=${st.sample_size})` : 'No completed transitions'}</strong>
                    </p>
                  ))}
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                  <p className="font-bold text-slate-800">Jobs Screening Backlog</p>
                  {(insightsReport.screening_backlog_by_job || []).map((jb) => (
                    <p key={jb.job_title} className="flex justify-between">
                      <span>{jb.job_title}</span>
                      <strong>{jb.pending_screening} pending / {jb.total_candidates} total</strong>
                    </p>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: Agent Activity Center (Section 10) */}
      {activeTab === 'activity' && canViewActivity && (
        <div className="space-y-5 text-xs">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-x-auto">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Activity className="w-4 h-4 text-blue-600" />
                Agent Tasks &amp; Execution Status
              </h3>
              <span className="text-[11px] text-slate-500">Duplicate scheduled tasks are prevented automatically.</span>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="p-3.5 font-bold">Agent Name</th>
                  <th className="p-3.5 font-bold">Task</th>
                  <th className="p-3.5 font-bold">Status</th>
                  <th className="p-3.5 font-bold">Started</th>
                  <th className="p-3.5 font-bold">Completed</th>
                  <th className="p-3.5 font-bold">Result / Error</th>
                  <th className="p-3.5 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(activityData.tasks || []).map((t) => (
                  <tr key={t.id}>
                    <td className="p-3.5 font-bold text-slate-900">{t.agent_name}</td>
                    <td className="p-3.5 text-slate-700">{t.task_name}</td>
                    <td className="p-3.5"><StatusPill status={t.status} /></td>
                    <td className="p-3.5 text-slate-500">{formatTs(t.started_at)}</td>
                    <td className="p-3.5 text-slate-500">{formatTs(t.completed_at)}</td>
                    <td className="p-3.5 text-slate-700">{t.error_details || t.result_summary}</td>
                    <td className="p-3.5 text-right">
                      {t.status === 'Failed' && (
                        <button
                          type="button"
                          onClick={() => handleRetryTask(t.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700"
                        >
                          <RotateCcw className="w-3 h-3" />
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2">
            <h3 className="text-sm font-bold text-slate-900">Agent Activity Log</h3>
            {(activityData.logs || []).slice(0, 20).map((lg) => (
              <div key={lg.id} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex justify-between gap-2">
                <span><strong>{lg.agent_name}</strong> · {lg.task_name} ({lg.status}) — {lg.summary || lg.error_details}</span>
                <span className="text-slate-500 flex-shrink-0">{formatTs(lg.created_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <MonitoringConfigModal
        open={configOpen}
        config={dashboard?.monitoring_config}
        onSave={handleSaveConfig}
        onClose={() => setConfigOpen(false)}
      />
      <ActionConfirmModal
        open={Boolean(confirmModalAction)}
        actionRequest={confirmModalAction}
        interviewers={interviewers}
        onConfirm={handleConfirmAction}
        onCancelRequest={handleCancelAction}
        onClose={() => setConfirmModalAction(null)}
      />
    </div>
  );
}
