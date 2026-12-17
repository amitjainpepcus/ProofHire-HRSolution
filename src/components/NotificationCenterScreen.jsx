import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import {
  Bell,
  CheckCheck,
  Archive,
  ArchiveRestore,
  Clock,
  Sliders,
  ShieldAlert,
  Search,
  CalendarDays,
  AlertTriangle,
  Play,
  ExternalLink,
  CheckCircle2,
  ListTodo,
  Lock
} from 'lucide-react';
import {
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  archiveNotification,
  getNotificationPreferences,
  updateNotificationPreferences,
  getNotificationRules,
  updateNotificationRules,
  getScheduledReminders,
  runReminderEngine,
  getDailyTaskSummary,
  dismissDailySummary,
  getNotificationEscalations,
  getNotificationDeliveryLogs
} from '../services/api';
import { hasPermission } from '../utils/permissions';

const PRIORITY_BADGE = {
  Critical: 'bg-rose-100 text-rose-800 border-rose-200',
  High: 'bg-amber-100 text-amber-800 border-amber-200',
  Medium: 'bg-blue-100 text-blue-800 border-blue-200',
  Low: 'bg-slate-100 text-slate-700 border-slate-200'
};

const TABS = [
  { id: 'all', label: 'All Notifications' },
  { id: 'unread', label: 'Unread' },
  { id: 'read', label: 'Read' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'action_required', label: 'Action Required' },
  { id: 'archived', label: 'Archived' },
  { id: 'preferences', label: 'Preferences' },
  { id: 'rules', label: 'Rules & Escalation' }
];

const MINUTE_OPTIONS = [
  { value: 1440, label: '24 hours before' },
  { value: 120, label: '2 hours before' },
  { value: 60, label: '1 hour before' },
  { value: 30, label: '30 minutes before' },
  { value: 15, label: '15 minutes before' }
];

export default function NotificationCenterScreen({
  currentUser = null,
  initialTab = 'all',
  onNavigateScreen = null,
  onNotificationsChanged = null
}) {
  const isSuperAdmin = hasPermission(currentUser, 'manage_permissions');
  const canRunEngine = isSuperAdmin || hasPermission(currentUser, 'manage_interviews');
  const canViewEscalations =
    isSuperAdmin ||
    hasPermission(currentUser, 'manage_interviews') ||
    hasPermission(currentUser, 'view_audit_logs');

  const [activeTab, setActiveTab] = useState(initialTab || 'all');
  const [items, setItems] = useState([]);
  const [counts, setCounts] = useState({
    all: 0,
    unread: 0,
    read: 0,
    reminders: 0,
    action_required: 0,
    archived: 0
  });
  const [categories, setCategories] = useState([
    'Recruitment',
    'Interview',
    'Feedback',
    'Approval',
    'Final Hiring',
    'Assistant'
  ]);
  const [priorities, setPriorities] = useState(['Critical', 'High', 'Medium', 'Low']);
  const [loading, setLoading] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [dailySummary, setDailySummary] = useState(null);
  const [preferences, setPreferences] = useState(null);
  const [timezones, setTimezones] = useState(['UTC']);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [browserPermState, setBrowserPermState] = useState(() =>
    typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'unsupported'
  );

  const [rules, setRules] = useState(null);
  const [savingRules, setSavingRules] = useState(false);
  const [runningEngine, setRunningEngine] = useState(false);
  const [reminders, setReminders] = useState([]);
  const [escalations, setEscalations] = useState([]);
  const [deliveryLogs, setDeliveryLogs] = useState([]);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const loadFeed = useCallback(async () => {
    setLoading(true);
    try {
      const viewFilter = ['all', 'unread', 'read', 'reminders', 'action_required', 'archived'].includes(activeTab)
        ? activeTab
        : 'all';
      const data = await getNotifications({
        viewFilter,
        category: categoryFilter || undefined,
        priority: priorityFilter || undefined,
        q: searchQuery.trim() || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        limit: 150
      });
      setItems(data.notifications || []);
      if (data.counts) setCounts(data.counts);
      if (Array.isArray(data.categories)) setCategories(data.categories);
      if (Array.isArray(data.priorities)) setPriorities(data.priorities);
    } catch (e) {
      toast.error(e.message || 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [activeTab, categoryFilter, priorityFilter, searchQuery, startDate, endDate]);

  const loadDailySummary = useCallback(async () => {
    try {
      const data = await getDailyTaskSummary();
      setDailySummary(data.summary || null);
    } catch (e) {
      // ignore non-fatal
    }
  }, []);

  const loadPreferencesAndRules = useCallback(async () => {
    try {
      const [prefRes, rulesRes] = await Promise.all([
        getNotificationPreferences(),
        getNotificationRules()
      ]);
      if (prefRes?.preferences) setPreferences(prefRes.preferences);
      if (Array.isArray(prefRes?.timezones) && prefRes.timezones.length > 0) setTimezones(prefRes.timezones);
      if (rulesRes?.rules) setRules(rulesRes.rules);
    } catch (e) {
      // ignore non-fatal
    }
  }, []);

  const loadGovernanceLogs = useCallback(async () => {
    try {
      const scope = isSuperAdmin || canRunEngine ? 'all' : 'mine';
      const [remRes, logRes] = await Promise.all([
        getScheduledReminders(scope),
        getNotificationDeliveryLogs(isSuperAdmin ? 'all' : 'mine')
      ]);
      setReminders(remRes.reminders || []);
      setDeliveryLogs(logRes.logs || []);
      if (canViewEscalations) {
        const escRes = await getNotificationEscalations();
        setEscalations(escRes.escalations || []);
      }
    } catch (e) {
      // ignore
    }
  }, [isSuperAdmin, canRunEngine, canViewEscalations]);

  useEffect(() => {
    loadDailySummary();
    loadPreferencesAndRules();
  }, [loadDailySummary, loadPreferencesAndRules]);

  useEffect(() => {
    if (['all', 'unread', 'read', 'reminders', 'action_required', 'archived'].includes(activeTab)) {
      loadFeed();
    } else if (activeTab === 'rules') {
      loadGovernanceLogs();
    }
  }, [activeTab, loadFeed, loadGovernanceLogs]);

  const handleMarkRead = async (id) => {
    try {
      await markNotificationRead(id);
      await loadFeed();
      if (onNotificationsChanged) await onNotificationsChanged();
    } catch (e) {
      toast.error(e.message || 'Failed to mark as read.');
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await markAllNotificationsRead();
      toast.success('All notifications marked read.');
      await loadFeed();
      if (onNotificationsChanged) await onNotificationsChanged();
    } catch (e) {
      toast.error(e.message || 'Failed to mark all notifications read.');
    }
  };

  const handleArchiveToggle = async (item) => {
    const nextArchived = !item.is_archived;
    try {
      await archiveNotification(item.id, nextArchived);
      toast.success(nextArchived ? 'Notification archived.' : 'Notification restored.');
      await loadFeed();
      if (onNotificationsChanged) await onNotificationsChanged();
    } catch (e) {
      toast.error(e.message || 'Failed to update archive state.');
    }
  };

  const handleOpenNotification = async (item) => {
    if (!item.is_read) {
      try {
        await markNotificationRead(item.id);
        if (onNotificationsChanged) await onNotificationsChanged();
      } catch (e) {
        // ignore
      }
    }
    if (onNavigateScreen && item.action_screen) {
      onNavigateScreen(item.action_screen, item.candidate_id || null);
    }
  };

  const handleDismissDaily = async () => {
    try {
      await dismissDailySummary();
      setDailySummary((prev) => (prev ? { ...prev, should_show_daily_banner: false } : prev));
      toast.success('Daily summary dismissed for today.');
    } catch (e) {
      toast.error(e.message || 'Failed to dismiss daily summary.');
    }
  };

  const handleToggleBrowserPush = async (checked) => {
    if (!checked) {
      setPreferences((p) => (p ? { ...p, browser_push_enabled: false } : p));
      return;
    }
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setBrowserPermState('unsupported');
      toast.error('Browser notifications are not supported in this browser.');
      return;
    }
    let perm = window.Notification.permission;
    if (perm === 'default') {
      try {
        perm = await window.Notification.requestPermission();
      } catch (e) {
        perm = 'denied';
      }
    }
    setBrowserPermState(perm);
    if (perm !== 'granted') {
      toast.error('Browser notification permission was denied. In-app notifications will continue normally.');
      setPreferences((p) => (p ? { ...p, browser_push_enabled: false } : p));
      return;
    }
    setPreferences((p) => (p ? { ...p, browser_push_enabled: true } : p));
  };

  const handleSavePreferences = async (e) => {
    e.preventDefault();
    if (!preferences) return;
    setSavingPrefs(true);
    try {
      const res = await updateNotificationPreferences({
        in_app_enabled: preferences.in_app_enabled,
        reminder_enabled: preferences.reminder_enabled,
        browser_push_enabled: preferences.browser_push_enabled,
        daily_summary_enabled: preferences.daily_summary_enabled,
        quiet_hours_enabled: preferences.quiet_hours_enabled,
        quiet_hours_start: preferences.quiet_hours_start,
        quiet_hours_end: preferences.quiet_hours_end,
        timezone: preferences.timezone,
        interview_reminder_minutes: preferences.interview_reminder_minutes,
        feedback_overdue_hours: Number(preferences.feedback_overdue_hours),
        approval_pending_hours: Number(preferences.approval_pending_hours),
        category_toggles: preferences.category_toggles
      });
      setPreferences(res.preferences);
      toast.success('Notification preferences saved.');
      loadDailySummary();
    } catch (err) {
      toast.error(err.message || 'Failed to save preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSaveRules = async (e) => {
    e.preventDefault();
    if (!rules || !isSuperAdmin) return;
    setSavingRules(true);
    try {
      const res = await updateNotificationRules({
        interview_reminder_minutes: rules.interview_reminder_minutes,
        starting_soon_minutes: Number(rules.starting_soon_minutes),
        feedback_due_hours: Number(rules.feedback_due_hours),
        feedback_escalation_hours: Number(rules.feedback_escalation_hours),
        approval_reminder_hours: Number(rules.approval_reminder_hours),
        approval_escalation_hours: Number(rules.approval_escalation_hours),
        scheduling_overdue_hours: Number(rules.scheduling_overdue_hours),
        final_review_reminder_hours: Number(rules.final_review_reminder_hours),
        mandatory_categories: rules.mandatory_categories,
        max_user_interview_reminder_minutes: Number(rules.max_user_interview_reminder_minutes),
        max_user_feedback_hours: Number(rules.max_user_feedback_hours),
        max_user_approval_hours: Number(rules.max_user_approval_hours),
        scheduler_interval_seconds: Number(rules.scheduler_interval_seconds),
        escalation_enabled: Boolean(rules.escalation_enabled)
      });
      setRules(res.rules);
      await loadPreferencesAndRules();
      toast.success('Organization notification rules updated.');
    } catch (err) {
      toast.error(err.message || 'Failed to update rules.');
    } finally {
      setSavingRules(false);
    }
  };

  const handleRunReminderCycle = async () => {
    setRunningEngine(true);
    try {
      const res = await runReminderEngine();
      const s = res.summary || {};
      toast.success(
        `Reminder check complete: ${s.sent_reminders || 0} reminders sent, ${s.escalations_created || 0} escalations.`
      );
      await Promise.all([loadFeed(), loadGovernanceLogs(), loadDailySummary()]);
      if (onNotificationsChanged) await onNotificationsChanged();
    } catch (err) {
      toast.error(err.message || 'Failed to run reminder check.');
    } finally {
      setRunningEngine(false);
    }
  };

  const mandatoryCategories = rules?.mandatory_categories || preferences?.mandatory_categories || [];

  const togglePrefMinute = (mins) => {
    if (!preferences) return;
    const curr = new Set(preferences.interview_reminder_minutes || []);
    if (curr.has(mins)) curr.delete(mins);
    else curr.add(mins);
    const next = Array.from(curr).sort((a, b) => b - a);
    setPreferences({ ...preferences, interview_reminder_minutes: next.length > 0 ? next : [15] });
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-6">
      {/* My Daily Tasks Summary Card */}
      {dailySummary && (
        <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
                <ListTodo className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  My Daily Tasks ({dailySummary.date} • {dailySummary.timezone})
                </h2>
                <p className="text-xs text-slate-500">
                  Real-time summary of interviews, pending feedback, approvals, and workflow alerts.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {canRunEngine && (
                <button
                  type="button"
                  onClick={handleRunReminderCycle}
                  disabled={runningEngine}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 text-xs font-semibold hover:bg-blue-100 disabled:opacity-60"
                >
                  <Play className="w-3.5 h-3.5" />
                  {runningEngine ? 'Checking...' : 'Run Reminder Check'}
                </button>
              )}
              {dailySummary.should_show_daily_banner && (
                <button
                  type="button"
                  onClick={handleDismissDaily}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50"
                >
                  Dismiss Today
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: "Today's Interviews",
                count: dailySummary.todays_interviews?.length || 0,
                screen: 'my-interviews',
                tone: 'text-blue-700 bg-blue-50 border-blue-200'
              },
              {
                label: 'Pending Feedback',
                count: dailySummary.pending_feedback?.length || 0,
                screen: 'my-interviews',
                tone: 'text-amber-700 bg-amber-50 border-amber-200'
              },
              {
                label: 'Pending Approvals',
                count: dailySummary.pending_approvals?.length || 0,
                screen: 'approvals',
                tone: 'text-indigo-700 bg-indigo-50 border-indigo-200'
              },
              {
                label: 'Overdue Actions',
                count: dailySummary.overdue_actions?.length || 0,
                screen: 'assignments',
                tone: 'text-rose-700 bg-rose-50 border-rose-200'
              },
              {
                label: 'Final Reviews',
                count: dailySummary.final_reviews_requiring_attention?.length || 0,
                screen: 'final-review',
                tone: 'text-emerald-700 bg-emerald-50 border-emerald-200'
              },
              {
                label: 'Assistant Alerts',
                count: dailySummary.assistant_recommendations?.length || 0,
                screen: 'assistant',
                tone: 'text-purple-700 bg-purple-50 border-purple-200'
              }
            ].map((card) => (
              <button
                key={card.label}
                type="button"
                onClick={() => onNavigateScreen && onNavigateScreen(card.screen)}
                className={`p-3 rounded-xl border text-left transition-all hover:shadow-sm ${card.tone}`}
              >
                <div className="text-xl font-bold">{card.count}</div>
                <div className="text-[11px] font-semibold mt-0.5">{card.label}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Navigation Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {TABS.map((tab) => {
              const badgeCount = counts[tab.id];
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    active
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {tab.id === 'preferences' && <Sliders className="w-3.5 h-3.5" />}
                  {tab.id === 'rules' && <ShieldAlert className="w-3.5 h-3.5" />}
                  <span>{tab.label}</span>
                  {typeof badgeCount === 'number' && badgeCount > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                        active ? 'bg-blue-500 text-white' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {['all', 'unread', 'read', 'reminders', 'action_required'].includes(activeTab) && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              disabled={(counts.unread || 0) === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <CheckCheck className="w-3.5 h-3.5 text-blue-600" />
              Mark All Read
            </button>
          )}
        </div>

        {/* Feed Tabs */}
        {['all', 'unread', 'read', 'reminders', 'action_required', 'archived'].includes(activeTab) && (
          <div className="p-4 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="relative lg:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search notifications by title, candidate, or message..."
                  aria-label="Search notifications"
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Filter by category"
                className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
              >
                <option value="">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                aria-label="Filter by priority"
                className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
              >
                <option value="">All Priorities</option>
                {priorities.map((pr) => (
                  <option key={pr} value={pr}>
                    {pr}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="Start date"
                  className="w-1/2 px-2 py-2 text-xs rounded-xl border border-slate-200"
                />
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="End date"
                  className="w-1/2 px-2 py-2 text-xs rounded-xl border border-slate-200"
                />
              </div>
            </div>

            {loading ? (
              <div className="py-10 text-center text-xs text-slate-500">Loading notifications...</div>
            ) : items.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <Bell className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-700">No notifications in this view</div>
                <p className="text-xs text-slate-500">
                  Notifications across recruitment, interviews, feedback, approvals, final review, and assistant appear here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {items.map((n) => (
                  <div
                    key={n.id}
                    className={`p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 ${
                      !n.is_read && !n.is_archived ? 'bg-blue-50/40' : 'bg-white'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            PRIORITY_BADGE[n.priority] || PRIORITY_BADGE.Medium
                          }`}
                        >
                          {n.priority || 'Medium'}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                          {n.category || 'Recruitment'}
                        </span>
                        {n.is_reminder && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-700 inline-flex items-center gap-1">
                            <Clock className="w-2.5 h-2.5" /> Reminder
                          </span>
                        )}
                        {n.action_required && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 inline-flex items-center gap-1">
                            <AlertTriangle className="w-2.5 h-2.5" /> Action Required
                          </span>
                        )}
                        {!n.is_read && (
                          <span className="w-2 h-2 rounded-full bg-blue-600" title="Unread" />
                        )}
                      </div>

                      <div className="text-sm font-semibold text-slate-900">{n.title}</div>
                      <p className="text-xs text-slate-600 leading-relaxed">{n.message}</p>
                      <div className="text-[11px] text-slate-400">
                        {n.display_created_at || n.created_at}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-shrink-0">
                      {n.action_screen && onNavigateScreen && (
                        <button
                          type="button"
                          onClick={() => handleOpenNotification(n)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700"
                        >
                          <span>{n.action_label || 'Open'}</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                      {!n.is_read && (
                        <button
                          type="button"
                          onClick={() => handleMarkRead(n.id)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50"
                        >
                          Mark as read
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleArchiveToggle(n)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 text-xs font-semibold hover:bg-slate-50"
                        title={n.is_archived ? 'Restore from archive' : 'Archive notification'}
                      >
                        {n.is_archived ? (
                          <>
                            <ArchiveRestore className="w-3.5 h-3.5" /> Restore
                          </>
                        ) : (
                          <>
                            <Archive className="w-3.5 h-3.5" /> Archive
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Preferences Tab */}
        {activeTab === 'preferences' && preferences && (
          <form onSubmit={handleSavePreferences} className="p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Delivery Channels & Daily Banner</h3>
                <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                  <div>
                    <div className="text-xs font-semibold text-slate-800">In-App Notifications</div>
                    <div className="text-[11px] text-slate-500">Show workflow notifications inside ProofHire</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences.in_app_enabled)}
                    onChange={(e) => setPreferences({ ...preferences, in_app_enabled: e.target.checked })}
                    className="w-4 h-4 accent-blue-600"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                  <div>
                    <div className="text-xs font-semibold text-slate-800">Scheduled Reminders</div>
                    <div className="text-[11px] text-slate-500">Interview lead-time, feedback, and approval reminders</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences.reminder_enabled)}
                    onChange={(e) => setPreferences({ ...preferences, reminder_enabled: e.target.checked })}
                    className="w-4 h-4 accent-blue-600"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                  <div>
                    <div className="text-xs font-semibold text-slate-800">Daily Task Summary Banner</div>
                    <div className="text-[11px] text-slate-500">Show daily summary prompt once per day</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(preferences.daily_summary_enabled)}
                    onChange={(e) =>
                      setPreferences({ ...preferences, daily_summary_enabled: e.target.checked })
                    }
                    className="w-4 h-4 accent-blue-600"
                  />
                </label>

                <div className="p-3 rounded-xl border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-semibold text-slate-800">
                        Browser Push Notifications (Optional)
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Permission status: <span className="font-semibold">{browserPermState}</span>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={Boolean(preferences.browser_push_enabled)}
                      onChange={(e) => handleToggleBrowserPush(e.target.checked)}
                      className="w-4 h-4 accent-blue-600"
                    />
                  </div>
                  {browserPermState === 'denied' && (
                    <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
                      Browser notification permission is currently blocked. In-app notifications continue normally; enable notifications in browser site settings to receive desktop alerts.
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-4">
                <h3 className="text-sm font-bold text-slate-900">Timezone & Quiet Hours</h3>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Preferred Timezone
                  </label>
                  <select
                    value={preferences.timezone || 'UTC'}
                    onChange={(e) => setPreferences({ ...preferences, timezone: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white"
                  >
                    {timezones.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 space-y-3">
                  <label className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">Enable Quiet Hours</span>
                    <input
                      type="checkbox"
                      checked={Boolean(preferences.quiet_hours_enabled)}
                      onChange={(e) =>
                        setPreferences({ ...preferences, quiet_hours_enabled: e.target.checked })
                      }
                      className="w-4 h-4 accent-blue-600"
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Start (HH:MM)</label>
                      <input
                        type="time"
                        value={preferences.quiet_hours_start || '22:00'}
                        onChange={(e) =>
                          setPreferences({ ...preferences, quiet_hours_start: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">End (HH:MM)</label>
                      <input
                        type="time"
                        value={preferences.quiet_hours_end || '07:00'}
                        onChange={(e) =>
                          setPreferences({ ...preferences, quiet_hours_end: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                      />
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-slate-200 space-y-2">
                  <div className="text-xs font-semibold text-slate-800">Interview Reminder Lead Times</div>
                  <div className="flex flex-wrap gap-2">
                    {MINUTE_OPTIONS.map((opt) => {
                      const selected = (preferences.interview_reminder_minutes || []).includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => togglePrefMinute(opt.value)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border ${
                            selected
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-slate-700 border-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-3 pt-2">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">
                        Feedback Reminder (hrs)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={rules?.max_user_feedback_hours || 72}
                        value={preferences.feedback_overdue_hours || 24}
                        onChange={(e) =>
                          setPreferences({ ...preferences, feedback_overdue_hours: Number(e.target.value) })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">
                        Approval Reminder (hrs)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={rules?.max_user_approval_hours || 72}
                        value={preferences.approval_pending_hours || 24}
                        onChange={(e) =>
                          setPreferences({ ...preferences, approval_pending_hours: Number(e.target.value) })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-bold text-slate-900">Category Preferences</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {categories.map((cat) => {
                  const locked = mandatoryCategories.includes(cat);
                  const enabled = locked ? true : preferences.category_toggles?.[cat] !== false;
                  return (
                    <label
                      key={cat}
                      className={`flex items-center justify-between p-3 rounded-xl border ${
                        locked ? 'bg-slate-50 border-slate-200' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {locked && <Lock className="w-3.5 h-3.5 text-slate-500" />}
                        <span className="text-xs font-semibold text-slate-800">{cat}</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={enabled}
                        disabled={locked}
                        onChange={(e) =>
                          setPreferences({
                            ...preferences,
                            category_toggles: {
                              ...(preferences.category_toggles || {}),
                              [cat]: e.target.checked
                            }
                          })
                        }
                        className="w-4 h-4 accent-blue-600"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPrefs}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
              >
                {savingPrefs ? 'Saving...' : 'Save Preferences'}
              </button>
            </div>
          </form>
        )}

        {/* Rules & Escalation Tab */}
        {activeTab === 'rules' && (
          <div className="p-6 space-y-6">
            {rules && (
              <form onSubmit={handleSaveRules} className="space-y-4 border border-slate-200 rounded-xl p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Organization Reminder & Escalation Rules
                    </h3>
                    <p className="text-xs text-slate-500">
                      {isSuperAdmin
                        ? 'Configure SLA timing thresholds, escalation behavior, and mandatory notification categories.'
                        : 'Viewing active organization notification SLA thresholds (Super Admin required to edit).'}
                    </p>
                  </div>
                  {isSuperAdmin && (
                    <button
                      type="submit"
                      disabled={savingRules}
                      className="px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-60"
                    >
                      {savingRules ? 'Saving...' : 'Save Organization Rules'}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    { key: 'starting_soon_minutes', label: 'Starting Soon Alert (mins)' },
                    { key: 'feedback_due_hours', label: 'Feedback Overdue Reminder (hrs)' },
                    { key: 'feedback_escalation_hours', label: 'Feedback Escalation (hrs)' },
                    { key: 'approval_reminder_hours', label: 'Approval Reminder (hrs)' },
                    { key: 'approval_escalation_hours', label: 'Approval Escalation (hrs)' },
                    { key: 'scheduling_overdue_hours', label: 'Scheduling Overdue (hrs)' },
                    { key: 'final_review_reminder_hours', label: 'Final Review Reminder (hrs)' },
                    { key: 'scheduler_interval_seconds', label: 'Scheduler Interval (secs)' }
                  ].map((field) => (
                    <div key={field.key}>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        {field.label}
                      </label>
                      <input
                        type="number"
                        disabled={!isSuperAdmin}
                        value={rules[field.key] ?? ''}
                        onChange={(e) => setRules({ ...rules, [field.key]: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 disabled:bg-slate-50"
                      />
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-4 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      disabled={!isSuperAdmin}
                      checked={Boolean(rules.escalation_enabled)}
                      onChange={(e) => setRules({ ...rules, escalation_enabled: e.target.checked })}
                      className="w-4 h-4 accent-blue-600"
                    />
                    Escalations Enabled (Alert-only — never changes hiring or approval decisions)
                  </label>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Scheduled Reminders Queue */}
              <div className="border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                    <CalendarDays className="w-4 h-4 text-blue-600" />
                    Scheduled Reminder Queue ({reminders.length})
                  </h4>
                </div>
                {reminders.length === 0 ? (
                  <p className="text-xs text-slate-500">No scheduled reminders queued yet.</p>
                ) : (
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {reminders.slice(0, 30).map((r) => (
                      <div key={r.id} className="py-2 text-xs flex items-start justify-between gap-2">
                        <div>
                          <div className="font-semibold text-slate-800">{r.title}</div>
                          <div className="text-[11px] text-slate-500">
                            {r.reminder_type} • Due UTC: {r.scheduled_for_utc}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                          {r.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Escalation Audit History */}
              <div className="border border-slate-200 rounded-xl p-4 space-y-3">
                <h4 className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  Escalation Audit Log ({escalations.length})
                </h4>
                {escalations.length === 0 ? (
                  <p className="text-xs text-slate-500">No workflow escalations recorded.</p>
                ) : (
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {escalations.slice(0, 30).map((esc) => (
                      <div key={esc.id} className="py-2 text-xs">
                        <div className="font-semibold text-slate-800">
                          {esc.escalation_type} • {esc.candidate_name || `Candidate #${esc.candidate_id}`}
                        </div>
                        <div className="text-[11px] text-slate-500">{esc.reason}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Delivery Health Logs */}
            <div className="border border-slate-200 rounded-xl p-4 space-y-3">
              <h4 className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Notification Delivery Logs ({deliveryLogs.length})
              </h4>
              {deliveryLogs.length === 0 ? (
                <p className="text-xs text-slate-500">No delivery logs recorded yet.</p>
              ) : (
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                  {deliveryLogs.slice(0, 30).map((log) => (
                    <div key={log.id} className="py-2 text-xs flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-slate-800">{log.event_type || 'notification'}</span>
                        <span className="text-slate-500 ml-2">({log.channel})</span>
                        {log.error_details && (
                          <span className="text-rose-600 ml-2">{log.error_details}</span>
                        )}
                      </div>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                        {log.delivery_status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
