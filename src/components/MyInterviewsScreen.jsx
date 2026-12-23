import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Search,
  LayoutDashboard,
  List,
  CalendarDays,
  Bell,
  ChevronLeft,
  ChevronRight,
  Eye,
  User,
  FileText,
  Briefcase,
  ExternalLink,
  PlayCircle,
  RefreshCw,
  Loader2,
  CalendarClock,
  CheckCircle2,
  AlertTriangle,
  Clock,
  X,
  CheckCheck,
  Lock,
  ClipboardCheck,
  Sparkles
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getMyInterviews,
  getInterviewRoundDetail,
  startInterviewRound,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead
} from '../services/api';
import {
  INTERVIEW_ROUND_STATUSES,
  getRoundStatusBadge,
  canStartInterviewRound,
  isHttpUrl,
  getViewerTimeZone
} from '../utils/scheduling';
import { getFeedbackStatusBadge } from '../utils/feedback';
import { getApprovalStatusBadge } from '../utils/approvals';
import { ResumePreviewModal } from './ShortlistModals';
import ConfirmModal from './ConfirmModal';
import InterviewDetailWorkspace from './InterviewDetailWorkspace';
import InterviewFeedbackModal from './InterviewFeedbackModal';

function formatYmd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLocalTomorrowYmd() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return formatYmd(d);
}

function getLocalWeekBounds() {
  const now = new Date();
  const mondayOffset = (now.getDay() + 6) % 7;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { start: formatYmd(start), end: formatYmd(end) };
}

function formatNotificationTime(ts) {
  if (!ts) return '';
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) return ts;
  return dt.toLocaleString();
}

const QUICK_FILTERS = [
  { id: 'all', label: 'All Assigned' },
  { id: 'today', label: 'Today' },
  { id: 'tomorrow', label: 'Tomorrow' },
  { id: 'this_week', label: 'This Week' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'completed', label: 'Completed' }
];

function JobDescriptionPreviewModal({ open, round, loading, onClose }) {
  if (!open) return null;
  const requiredSkills = Array.isArray(round?.job_required_skills)
    ? round.job_required_skills
    : [];
  const preferredSkills = Array.isArray(round?.job_preferred_skills)
    ? round.job_preferred_skills
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="jd-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 border border-indigo-100 flex items-center justify-center shrink-0">
              <Briefcase className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="jd-modal-title" className="text-sm font-bold text-slate-900 truncate">
                {round?.job_title || 'Job Description'}
              </h3>
              <p className="text-[11px] text-slate-500 truncate">
                {round?.job_department || 'Department not specified'}
                {(round?.job_min_experience != null || round?.job_max_experience != null) &&
                  ` · ${round.job_min_experience ?? 0}–${round.job_max_experience ?? '+'} yrs exp`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
            aria-label="Close job description modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Loading job description...
            </div>
          ) : (
            <>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                  Overview & Responsibilities
                </p>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 whitespace-pre-line leading-relaxed">
                  {round?.job_overview ||
                    round?.job_description ||
                    'No job description details recorded.'}
                </div>
              </div>
              {requiredSkills.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Required Skills
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {requiredSkills.map((sk) => (
                      <span
                        key={sk}
                        className="px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 font-medium"
                      >
                        {sk}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {preferredSkills.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Preferred Skills
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {preferredSkills.map((sk) => (
                      <span
                        key={sk}
                        className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-medium"
                      >
                        {sk}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function MyInterviewsScreen({
  currentUser = null,
  notifications: externalNotifications = null,
  unreadCount: externalUnreadCount = null,
  onMarkNotificationRead = null,
  onMarkAllNotificationsRead = null,
  onViewCandidate = null,
  onActivityChanged = null,
  assistantQuestionsDraft = null,
  assistantConductDraft = null,
  assistantFeedbackDraft = null,
  onAssistantDraftChange = null,
  onAssistantDraftReceived = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null,
  onSelectedRoundChange = null,
  onOpenAssistant = null
}) {
  const viewerTz = useMemo(() => getViewerTimeZone(), []);
  const [interviews, setInterviews] = useState([]);
  const [summary, setSummary] = useState({
    total_assigned: 0,
    today: 0,
    upcoming: 0,
    completed: 0,
    cancelled_or_rescheduled: 0
  });
  const [availability, setAvailability] = useState({
    upcoming_interviews: [],
    conflicts: [],
    daily_workload: []
  });
  const [jobTitles, setJobTitles] = useState([]);
  const [roundNames, setRoundNames] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [activeTab, setActiveTab] = useState('dashboard'); // 'dashboard' | 'list' | 'calendar' | 'notifications'
  const [quickFilter, setQuickFilter] = useState('all');
  const [calendarScale, setCalendarScale] = useState('week'); // 'day' | 'week' | 'month'
  const [anchorDate, setAnchorDate] = useState(() => new Date());

  const [searchQuery, setSearchQuery] = useState('');
  const [jobFilter, setJobFilter] = useState('all');
  const [roundFilter, setRoundFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [workspaceState, setWorkspaceState] = useState({
    open: false,
    round: null,
    loading: false,
    conductFocus: false
  });
  const [resumeTarget, setResumeTarget] = useState(null);
  const [jdModal, setJdModal] = useState({ open: false, round: null, loading: false });
  const [startConfirm, setStartConfirm] = useState({
    open: false,
    round: null,
    loading: false
  });
  const [feedbackRoundId, setFeedbackRoundId] = useState(null);

  const [localNotifications, setLocalNotifications] = useState([]);
  const [loadingNotifications, setLoadingNotifications] = useState(false);

  const activityCallbackRef = useRef(onActivityChanged);
  useEffect(() => {
    activityCallbackRef.current = onActivityChanged;
  }, [onActivityChanged]);

  const loadMyInterviews = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await getMyInterviews({ viewer_timezone: viewerTz });
      const list = data.interviews || [];
      setInterviews(list);
      setJobTitles(data.job_titles || []);
      setRoundNames(
        data.round_names ||
        Array.from(new Set(list.map((iv) => iv.round_name).filter(Boolean))).sort()
      );
      setSummary(
        data.summary || {
          total_assigned: data.total_assigned ?? list.length,
          today: 0,
          upcoming: 0,
          completed: list.filter((iv) => iv.status === 'Completed').length,
          cancelled_or_rescheduled: list.filter((iv) =>
            ['Cancelled', 'Rescheduled'].includes(iv.status)
          ).length
        }
      );
      setAvailability(
        data.availability || {
          upcoming_interviews: [],
          conflicts: [],
          daily_workload: []
        }
      );
    } catch (err) {
      setLoadError(err?.message || 'Failed to load your assigned interviews.');
    } finally {
      setLoading(false);
    }
  }, [viewerTz]);

  const lastAutoDraftRef = useRef({});

  useEffect(() => {
    loadMyInterviews();
  }, [loadMyInterviews]);

  useEffect(() => {
    if (loading) return;
    const candidatesList = [
      assistantFeedbackDraft,
      assistantConductDraft,
      assistantQuestionsDraft
    ];
    candidatesList.forEach((d) => {
      if (!d || !d.appliedToForm) {
        if (d?.module) delete lastAutoDraftRef.current[d.module];
      }
    });
    const pendingDrafts = candidatesList.filter((d) => {
      if (!d?.appliedToForm || !d?.data) return false;
      const isAssistantOrTransfer =
        d.lastModifiedBy === 'assistant' ||
        d.source === 'assistant' ||
        d.source === 'conduct_transfer';
      if (!isAssistantOrTransfer) return false;
      const revKey = `${d.module}:${d.draftId}:${d.assistantRevision || 0}`;
      return lastAutoDraftRef.current[d.module] !== revKey;
    });
    if (!pendingDrafts.length) return;
    const activeD = pendingDrafts[0];
    const revKey = `${activeD.module}:${activeD.draftId}:${activeD.assistantRevision || 0}`;
    if (!interviews.length) {
      lastAutoDraftRef.current[activeD.module] = revKey;
      toast.error(
        'No assigned interview rounds were found for your account. Please ask an administrator to assign an interview round before applying feedback or question drafts.'
      );
      return;
    }
    const targetRoundId = activeD.data.round_id ? Number(activeD.data.round_id) : null;
    const targetCandId = activeD.data.candidate_id ? Number(activeD.data.candidate_id) : null;
    const matchedRound =
      (targetRoundId && interviews.find((iv) => Number(iv.id) === targetRoundId)) ||
      (targetCandId && interviews.find((iv) => Number(iv.candidate_id) === targetCandId)) ||
      interviews[0];
    if (matchedRound) {
      pendingDrafts.forEach((pd) => {
        lastAutoDraftRef.current[pd.module] = `${pd.module}:${pd.draftId}:${pd.assistantRevision || 0}`;
      });
      const alreadyOpenSameRound =
        (workspaceState.open && Number(workspaceState.round?.id) === Number(matchedRound.id)) ||
        (Boolean(feedbackRoundId) && Number(feedbackRoundId) === Number(matchedRound.id));
      if (!alreadyOpenSameRound) {
        openWorkspace(matchedRound);
      }
    }
  }, [loading, interviews, workspaceState.open, workspaceState.round?.id, feedbackRoundId, assistantQuestionsDraft, assistantConductDraft, assistantFeedbackDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (externalNotifications !== null) return;
    setLoadingNotifications(true);
    getNotifications()
      .then((res) => setLocalNotifications(res.notifications || []))
      .catch(() => { })
      .finally(() => setLoadingNotifications(false));
  }, [externalNotifications]);

  const notifications = externalNotifications !== null ? externalNotifications : localNotifications;
  const unreadNotifications =
    externalUnreadCount !== null
      ? externalUnreadCount
      : notifications.filter((n) => !n.is_read).length;

  const filteredInterviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const todayYmd = formatYmd(new Date());
    const tomorrowYmd = getLocalTomorrowYmd();
    const weekBounds = getLocalWeekBounds();

    return interviews.filter((iv) => {
      const localDate = iv.viewer_date || iv.interview_date || '';
      if (quickFilter === 'today' && localDate !== todayYmd) return false;
      if (quickFilter === 'tomorrow' && localDate !== tomorrowYmd) return false;
      if (
        quickFilter === 'this_week' &&
        (!localDate || localDate < weekBounds.start || localDate > weekBounds.end)
      ) {
        return false;
      }
      if (
        quickFilter === 'upcoming' &&
        (!localDate ||
          localDate < todayYmd ||
          iv.status === 'Cancelled' ||
          iv.status === 'Completed')
      ) {
        return false;
      }
      if (quickFilter === 'completed' && iv.status !== 'Completed') return false;

      if (jobFilter !== 'all' && (iv.job_title || '') !== jobFilter) return false;
      if (roundFilter !== 'all' && (iv.round_name || '') !== roundFilter) return false;
      if (statusFilter !== 'all' && iv.status !== statusFilter) return false;
      if (startDate && (!localDate || localDate < startDate)) return false;
      if (endDate && (!localDate || localDate > endDate)) return false;

      if (!q) return true;
      return (
        (iv.candidate_name || '').toLowerCase().includes(q) ||
        (iv.candidate_email || '').toLowerCase().includes(q) ||
        (iv.candidateRole || '').toLowerCase().includes(q) ||
        (iv.job_title || '').toLowerCase().includes(q) ||
        (iv.round_name || '').toLowerCase().includes(q)
      );
    });
  }, [
    interviews,
    quickFilter,
    searchQuery,
    jobFilter,
    roundFilter,
    statusFilter,
    startDate,
    endDate
  ]);

  const interviewsByDate = useMemo(() => {
    const map = {};
    filteredInterviews.forEach((iv) => {
      const dateKey = iv.viewer_date || iv.interview_date;
      if (!dateKey) return;
      if (!map[dateKey]) map[dateKey] = [];
      map[dateKey].push(iv);
    });
    return map;
  }, [filteredInterviews]);

  const calendarDays = useMemo(() => {
    const base = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
    if (calendarScale === 'day') return [base];
    if (calendarScale === 'week') {
      const dayOfWeek = base.getDay();
      const sunday = new Date(base);
      sunday.setDate(base.getDate() - dayOfWeek);
      return Array.from({ length: 7 }, (_, i) => {
        const d = new Date(sunday);
        d.setDate(sunday.getDate() + i);
        return d;
      });
    }
    const firstOfMonth = new Date(base.getFullYear(), base.getMonth(), 1);
    const gridStart = new Date(firstOfMonth);
    gridStart.setDate(firstOfMonth.getDate() - firstOfMonth.getDay());
    return Array.from({ length: 35 }, (_, i) => {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      return d;
    });
  }, [anchorDate, calendarScale]);

  const shiftCalendar = (dir) => {
    setAnchorDate((prev) => {
      const d = new Date(prev);
      if (calendarScale === 'day') d.setDate(d.getDate() + dir);
      else if (calendarScale === 'week') d.setDate(d.getDate() + dir * 7);
      else d.setMonth(d.getMonth() + dir);
      return d;
    });
  };

  useEffect(() => {
    return () => {
      if (onSelectedRoundChange) onSelectedRoundChange(null);
    };
  }, [onSelectedRoundChange]);

  const openWorkspace = async (item, { conductFocus = false } = {}) => {
    setWorkspaceState({ open: true, round: item, loading: true, conductFocus });
    if (onSelectedRoundChange) onSelectedRoundChange(item);
    try {
      const full = await getInterviewRoundDetail(item.id);
      const merged = {
        viewer_date: item.viewer_date,
        viewer_start_time: item.viewer_start_time,
        viewer_end_time: item.viewer_end_time,
        viewer_timezone: item.viewer_timezone || viewerTz,
        ...full
      };
      setWorkspaceState({
        open: true,
        round: merged,
        loading: false,
        conductFocus
      });
      if (onSelectedRoundChange) onSelectedRoundChange(merged);
    } catch (err) {
      toast.error(err?.message || 'Could not load interview details.');
      setWorkspaceState({ open: false, round: null, loading: false, conductFocus: false });
      if (onSelectedRoundChange) onSelectedRoundChange(null);
    }
  };

  const openJobDescription = async (item) => {
    setJdModal({ open: true, round: item, loading: true });
    try {
      const full = await getInterviewRoundDetail(item.id);
      setJdModal({ open: true, round: full, loading: false });
    } catch (err) {
      setJdModal({ open: true, round: item, loading: false });
    }
  };

  const handleConfirmStartInterview = async () => {
    const target = startConfirm.round;
    if (!target) return;
    setStartConfirm((prev) => ({ ...prev, loading: true }));
    try {
      await startInterviewRound(target.id);
      toast.success(`Started "${target.round_name}" with ${target.candidate_name}.`);
      setStartConfirm({ open: false, round: null, loading: false });
      await loadMyInterviews();
      if (activityCallbackRef.current) {
        activityCallbackRef.current();
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to start interview.');
      setStartConfirm((prev) => ({ ...prev, loading: false }));
    }
  };

  const handleMarkRead = async (notificationId) => {
    if (onMarkNotificationRead) {
      await onMarkNotificationRead(notificationId);
      return;
    }
    try {
      await markNotificationRead(notificationId);
      setLocalNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
    } catch (e) {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    if (onMarkAllNotificationsRead) {
      await onMarkAllNotificationsRead();
      return;
    }
    try {
      await markAllNotificationsRead();
      setLocalNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch (e) {
      // ignore
    }
  };

  const handleWorkspaceRoundUpdated = (updated) => {
    setWorkspaceState((prev) => {
      const merged = prev.round ? { ...prev.round, ...updated } : updated;
      if (onSelectedRoundChange) onSelectedRoundChange(merged);
      return { ...prev, round: merged };
    });
    loadMyInterviews();
  };

  if (workspaceState.open) {
    return (
      <>
        <InterviewDetailWorkspace
          round={workspaceState.round}
          loading={workspaceState.loading}
          conductFocus={workspaceState.conductFocus}
          currentUser={currentUser}
          assistantQuestionsDraft={assistantQuestionsDraft}
          assistantConductDraft={assistantConductDraft}
          assistantFeedbackDraft={assistantFeedbackDraft}
          onAssistantDraftChange={onAssistantDraftChange}
          onAssistantDraftReceived={onAssistantDraftReceived}
          onDiscardAssistantDraft={onDiscardAssistantDraft}
          onAssistantDraftSaved={onAssistantDraftSaved}
          onOpenAssistant={onOpenAssistant}
          onBack={() => {
            setWorkspaceState({ open: false, round: null, loading: false, conductFocus: false });
            if (onSelectedRoundChange) onSelectedRoundChange(null);
          }}
          onRoundUpdated={handleWorkspaceRoundUpdated}
          onOpenResumePreview={(r) =>
            setResumeTarget({
              candidate_id: r.candidate_id,
              candidate_name: r.candidate_name
            })
          }
          onViewCandidate={onViewCandidate}
          onActivityChanged={() => {
            if (activityCallbackRef.current) activityCallbackRef.current();
          }}
        />
        <ResumePreviewModal
          open={Boolean(resumeTarget)}
          candidateId={resumeTarget?.candidate_id}
          candidateName={resumeTarget?.candidate_name}
          onClose={() => setResumeTarget(null)}
        />
      </>
    );
  }

  const summaryCards = [
    {
      label: 'Total Assigned Interviews',
      value: summary.total_assigned ?? interviews.length,
      filter: 'all',
      accent: 'text-slate-900 bg-slate-50 border-slate-200'
    },
    {
      label: "Today's Interviews",
      value: summary.today ?? 0,
      filter: 'today',
      accent: 'text-blue-700 bg-blue-50/70 border-blue-200'
    },
    {
      label: 'Upcoming Interviews',
      value: summary.upcoming ?? 0,
      filter: 'upcoming',
      accent: 'text-indigo-700 bg-indigo-50/70 border-indigo-200'
    },
    {
      label: 'Completed Interviews',
      value: summary.completed ?? 0,
      filter: 'completed',
      accent: 'text-emerald-700 bg-emerald-50/70 border-emerald-200'
    },
    {
      label: 'Cancelled / Rescheduled',
      value: summary.cancelled_or_rescheduled ?? 0,
      filter: null,
      accent: 'text-amber-800 bg-amber-50/70 border-amber-200'
    }
  ];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Workspace Header & Navigation Tabs */}
      <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base sm:text-lg font-bold text-slate-900">
              My Interviews Workspace
            </h1>
            <p className="text-xs text-slate-500">
              {currentUser?.full_name ? `${currentUser.full_name} · ` : ''}
              Displaying times in <span className="font-semibold text-slate-700">{viewerTz}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'dashboard'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                  }`}
              >
                <LayoutDashboard className="w-3.5 h-3.5" />
                My Dashboard
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('list')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'list'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                  }`}
              >
                <List className="w-3.5 h-3.5" />
                My Interviews
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('calendar')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'calendar'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                  }`}
              >
                <CalendarDays className="w-3.5 h-3.5" />
                Calendar
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('notifications')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${activeTab === 'notifications'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                  }`}
              >
                <Bell className="w-3.5 h-3.5" />
                Notifications
                {unreadNotifications > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                    {unreadNotifications}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                loadMyInterviews();
                if (activityCallbackRef.current) activityCallbackRef.current();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {summaryCards.map((card) => (
            <button
              key={card.label}
              type="button"
              onClick={() => {
                if (card.filter) {
                  setQuickFilter(card.filter);
                  if (activeTab === 'notifications') setActiveTab('list');
                } else {
                  setQuickFilter('all');
                  setStatusFilter('Cancelled');
                  setActiveTab('list');
                }
              }}
              className={`text-left p-3.5 rounded-xl border transition-all hover:shadow-xs ${card.accent}`}
            >
              <div className="text-[11px] font-semibold opacity-80">{card.label}</div>
              <div className="text-2xl font-bold mt-1">{card.value}</div>
            </button>
          ))}
        </div>

        {/* Quick Filter Pills */}
        {activeTab !== 'notifications' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_FILTERS.map((qf) => (
                <button
                  key={qf.id}
                  type="button"
                  onClick={() => {
                    setQuickFilter(qf.id);
                    if (qf.id === 'all') setStatusFilter('all');
                  }}
                  className={`px-3 py-1 rounded-full text-xs font-semibold border transition-colors ${quickFilter === qf.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                >
                  {qf.label}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-slate-500">
              Showing {filteredInterviews.length} of {interviews.length} assigned interview
              {interviews.length === 1 ? '' : 's'}
            </span>
          </div>
        )}
      </div>

      {loadError && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700"
        >
          {loadError}
        </div>
      )}

      {/* Search & Detailed Filters (Dashboard & List & Calendar) */}
      {activeTab !== 'notifications' && (
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center">
          <div className="relative md:col-span-3">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search candidate, job, round..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
            />
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter my interviews by job"
              value={jobFilter}
              onChange={(e) => setJobFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Job Titles</option>
              {jobTitles.map((jt) => (
                <option key={jt} value={jt}>
                  {jt}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter my interviews by round"
              value={roundFilter}
              onChange={(e) => setRoundFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Rounds</option>
              {roundNames.map((rn) => (
                <option key={rn} value={rn}>
                  {rn}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="Filter my interviews by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-white"
            >
              <option value="all">All Statuses</option>
              {INTERVIEW_ROUND_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <input
              type="date"
              aria-label="Start date filter"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-700"
            />
            <input
              type="date"
              aria-label="End date filter"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full px-2.5 py-2 rounded-xl border border-slate-200 text-xs text-slate-700"
            />
          </div>
        </div>
      )}

      {/* TAB: NOTIFICATIONS */}
      {activeTab === 'notifications' ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Interview Reminders & Alerts</h2>
              <p className="text-xs text-slate-500">
                Assignments, schedule updates, cancellations, and starting-soon reminders for you.
              </p>
            </div>
            {unreadNotifications > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark All Read
              </button>
            )}
          </div>

          {loadingNotifications ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
              Loading notifications...
            </div>
          ) : notifications.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <Bell className="w-7 h-7 text-slate-300 mx-auto" />
              <p className="text-xs font-semibold text-slate-700">No notifications yet</p>
              <p className="text-[11px] text-slate-400">
                Upcoming reminders and schedule changes will appear here automatically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`py-3.5 px-3 rounded-xl flex flex-wrap items-start justify-between gap-3 ${n.is_read ? 'bg-white' : 'bg-blue-50/50'
                    }`}
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {!n.is_read && (
                        <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                      )}
                      <span className="text-xs font-bold text-slate-900">{n.title}</span>
                      {n.event_type === 'interview_starting_soon' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800">
                          Starting Soon
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600">{n.message}</p>
                    <p className="text-[10px] text-slate-400">
                      {formatNotificationTime(n.created_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {(n.interview_round_id || n.related_round_id) && (
                      <button
                        type="button"
                        onClick={() =>
                          openWorkspace({ id: n.interview_round_id || n.related_round_id })
                        }
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100"
                      >
                        Open Interview
                      </button>
                    )}
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={() => handleMarkRead(n.id)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
                      >
                        Mark Read
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex items-center justify-center gap-2.5 text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
          Loading your assigned interviews...
        </div>
      ) : activeTab === 'dashboard' ? (
        /* TAB: MY DASHBOARD */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  Assigned Interviews Queue ({filteredInterviews.length})
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('list')}
                  className="text-xs font-semibold text-blue-600 hover:underline"
                >
                  Open Full Table View →
                </button>
              </div>

              {filteredInterviews.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <CalendarClock className="w-7 h-7 text-slate-300 mx-auto" />
                  <p className="text-xs font-semibold text-slate-800">
                    {interviews.length === 0
                      ? 'No interviews assigned to you yet'
                      : 'No assigned interviews match the active quick filter'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    When HR assigns rounds to your account, they appear here with preparation details.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredInterviews.map((iv) => {
                    const statusBadge = getRoundStatusBadge(iv.status);
                    const localDate = iv.viewer_date || iv.interview_date;
                    const localStart = iv.viewer_start_time || iv.start_time;
                    const localEnd = iv.viewer_end_time || iv.end_time;
                    const canJoin = iv.interview_mode === 'Online' && isHttpUrl(iv.meeting_location);
                    const canStart = canStartInterviewRound(iv);

                    return (
                      <div
                        key={iv.id}
                        className="p-4 rounded-xl border border-slate-200 hover:border-slate-300 bg-slate-50/40 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">
                              {iv.candidate_name}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${statusBadge.className}`}
                            >
                              {statusBadge.label}
                            </span>
                            {iv.my_feedback_status && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getFeedbackStatusBadge(iv.my_feedback_status).className
                                  }`}
                              >
                                Feedback: {iv.my_feedback_status}
                              </span>
                            )}
                            {iv.my_feedback_approval_status &&
                              iv.my_feedback_status !== 'Pending' &&
                              iv.my_feedback_status !== 'Draft' && (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${getApprovalStatusBadge(iv.my_feedback_approval_status).className
                                    }`}
                                >
                                  Approval: {iv.my_feedback_approval_status}
                                </span>
                              )}
                            {iv.has_preparation_notes && (
                              <span
                                title="You have private preparation notes saved"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200"
                              >
                                <Lock className="w-2.5 h-2.5" />
                                Prep Notes
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600">
                            {iv.job_title} · <span className="font-semibold">{iv.round_name}</span>{' '}
                            ({iv.interview_type})
                          </p>
                          <p className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {localDate
                                ? `${localDate} · ${localStart || ''}${localEnd ? `–${localEnd}` : ''} (${iv.viewer_timezone || iv.timezone || viewerTz})`
                                : 'Schedule pending'}
                            </span>
                            <span>· {iv.interview_mode || 'Online'}</span>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {iv.status !== 'Cancelled' && (
                            <button
                              type="button"
                              onClick={() => openWorkspace(iv, { conductFocus: true })}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              Conduct Interview
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openWorkspace(iv)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View Details
                          </button>
                          {iv.status !== 'Cancelled' && (
                            <button
                              type="button"
                              onClick={() => {
                                if (onSelectedRoundChange) onSelectedRoundChange(iv);
                                setFeedbackRoundId(iv.id);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              {iv.my_feedback_status === 'Submitted' || iv.my_feedback_status === 'Resubmitted'
                                ? 'View Feedback'
                                : iv.my_feedback_status === 'Revision Requested'
                                  ? 'Revise Feedback'
                                  : iv.my_feedback_status === 'Draft'
                                    ? 'Edit Draft'
                                    : 'Submit Feedback'}
                            </button>
                          )}
                          {canStart && (
                            <button
                              type="button"
                              onClick={() =>
                                setStartConfirm({ open: true, round: iv, loading: false })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              <PlayCircle className="w-3.5 h-3.5" />
                              Start
                            </button>
                          )}
                          {canJoin && (
                            <a
                              href={iv.meeting_location.trim()}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                            >
                              Join
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Rail: Availability & Daily Workload */}
          <div className="space-y-4">
            <section className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">Availability & Daily Workload</h2>

              {(availability.conflicts || []).length > 0 ? (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-rose-700">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    Personal Schedule Conflicts Detected
                  </div>
                  {(availability.conflicts || []).map((c, idx) => (
                    <p key={idx} className="text-[11px] text-rose-700">
                      {c.date}: {c.first_candidate} ({c.first_time}) overlaps with{' '}
                      {c.second_candidate} ({c.second_time})
                    </p>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  No personal scheduling conflicts detected
                </div>
              )}

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">
                  Daily Interview Load
                </p>
                {(availability.daily_workload || []).length === 0 ? (
                  <p className="text-xs text-slate-400">No upcoming scheduled days yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {(availability.daily_workload || []).slice(0, 7).map((day) => (
                      <div
                        key={day.date}
                        className="flex items-center justify-between p-2 rounded-lg bg-slate-50 border border-slate-100 text-xs"
                      >
                        <span className="font-medium text-slate-700">{day.date}</span>
                        <span className="font-semibold text-slate-900">
                          {day.count} {day.count === 1 ? 'interview' : 'interviews'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(availability.upcoming_interviews || []).length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">
                    Next Assigned Slots
                  </p>
                  <div className="space-y-2">
                    {(availability.upcoming_interviews || []).slice(0, 4).map((slot) => (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => openWorkspace(slot)}
                        className="w-full text-left p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs space-y-0.5"
                      >
                        <div className="font-semibold text-slate-900 truncate">
                          {slot.candidate_name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {slot.viewer_date || slot.interview_date} ·{' '}
                          {slot.viewer_start_time || slot.start_time} · {slot.round_name}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      ) : activeTab === 'list' ? (
        /* TAB: DETAILED LIST VIEW */
        filteredInterviews.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-500 mx-auto flex items-center justify-center">
              <CalendarClock className="w-6 h-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              {interviews.length === 0
                ? 'No interviews assigned to you yet'
                : 'No assigned interviews match your filters'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Assigned interview rounds scheduled by HR will appear here with candidate profiles,
              resumes, job descriptions, and meeting links.
            </p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 pl-4 pr-2.5">Candidate Name</th>
                    <th className="py-3 px-2.5">Candidate Profile</th>
                    <th className="py-3 px-2.5">Job Title</th>
                    <th className="py-3 px-2.5">Experience</th>
                    <th className="py-3 px-2.5">Interview Round</th>
                    <th className="py-3 px-2.5">Interview Type</th>
                    <th className="py-3 px-2.5">Interview Date</th>
                    <th className="py-3 px-2.5">Start Time</th>
                    <th className="py-3 px-2.5">End Time</th>
                    <th className="py-3 px-2.5">Interview Mode</th>
                    <th className="py-3 px-2.5">Interview Status</th>
                    <th className="py-3 pl-2.5 pr-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredInterviews.map((iv) => {
                    const statusBadge = getRoundStatusBadge(iv.status);
                    const canJoin = iv.interview_mode === 'Online' && isHttpUrl(iv.meeting_location);
                    const canStart = canStartInterviewRound(iv);
                    const displayDate = iv.viewer_date || iv.interview_date;
                    const displayStart = iv.viewer_start_time || iv.start_time;
                    const displayEnd = iv.viewer_end_time || iv.end_time;

                    return (
                      <tr key={iv.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 pl-4 pr-2.5">
                          <div className="font-semibold text-slate-900">{iv.candidate_name}</div>
                          <div className="text-[11px] text-slate-500">
                            {iv.candidate_email || '—'}
                          </div>
                        </td>
                        <td className="py-3.5 px-2.5 text-slate-700">
                          <div className="font-medium truncate max-w-[140px]">
                            {iv.candidateRole || 'Candidate'}
                          </div>
                          {Array.isArray(iv.candidateSkills) && iv.candidateSkills.length > 0 && (
                            <div className="text-[10px] text-slate-500 truncate max-w-[140px]">
                              {iv.candidateSkills.slice(0, 3).join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-2.5 font-medium text-slate-800">
                          {iv.job_title}
                        </td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap text-slate-600">
                          {iv.candidateExperience ||
                            (iv.candidateExperienceYears != null
                              ? `${iv.candidateExperienceYears} yrs`
                              : '—')}
                        </td>
                        <td className="py-3.5 px-2.5 font-medium text-slate-900">
                          {iv.round_name}
                        </td>
                        <td className="py-3.5 px-2.5 text-slate-600">{iv.interview_type}</td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap text-slate-700 font-medium">
                          {displayDate || <span className="text-slate-400">Pending</span>}
                        </td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap text-slate-600">
                          {displayStart || '—'}
                        </td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap text-slate-600">
                          {displayEnd || '—'}
                        </td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap text-slate-700">
                          {iv.interview_mode || '—'}
                        </td>
                        <td className="py-3.5 px-2.5 whitespace-nowrap">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}
                          >
                            {statusBadge.label}
                          </span>
                        </td>
                        <td className="py-3.5 pl-2.5 pr-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            {iv.status !== 'Cancelled' && (
                              <button
                                type="button"
                                onClick={() => openWorkspace(iv, { conductFocus: true })}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                Conduct Interview
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openWorkspace(iv)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-blue-50 text-blue-700 hover:bg-blue-100"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              View Details
                            </button>
                            {onViewCandidate && iv.candidate_id && (
                              <button
                                type="button"
                                onClick={() => onViewCandidate(iv.candidate_id)}
                                title="View Candidate Profile"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                              >
                                <User className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setResumeTarget({
                                  candidate_id: iv.candidate_id,
                                  candidate_name: iv.candidate_name
                                })
                              }
                              title="View Resume"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                            >
                              <FileText className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openJobDescription(iv)}
                              title="View Job Description"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                            >
                              <Briefcase className="w-3.5 h-3.5" />
                            </button>
                            {canJoin && (
                              <a
                                href={iv.meeting_location.trim()}
                                target="_blank"
                                rel="noopener noreferrer"
                                title="Open Meeting Link"
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                              >
                                Join
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                            {canStart && (
                              <button
                                type="button"
                                onClick={() =>
                                  setStartConfirm({ open: true, round: iv, loading: false })
                                }
                                title="Start Interview"
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <PlayCircle className="w-3 h-3" />
                                Start
                              </button>
                            )}
                            {iv.status !== 'Cancelled' && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (onSelectedRoundChange) onSelectedRoundChange(iv);
                                  setFeedbackRoundId(iv.id);
                                }}
                                title="Submit Interview Feedback"
                                className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-900 text-white hover:bg-slate-800"
                              >
                                <ClipboardCheck className="w-3 h-3" />
                                {iv.my_feedback_status === 'Submitted' || iv.my_feedback_status === 'Resubmitted'
                                  ? 'Feedback'
                                  : iv.my_feedback_status === 'Revision Requested'
                                    ? 'Revise'
                                    : iv.my_feedback_status === 'Draft'
                                      ? 'Draft'
                                      : 'Submit Feedback'}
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

            {/* Mobile Card List */}
            <div className="lg:hidden divide-y divide-slate-100">
              {filteredInterviews.map((iv) => {
                const statusBadge = getRoundStatusBadge(iv.status);
                const canJoin = iv.interview_mode === 'Online' && isHttpUrl(iv.meeting_location);
                const canStart = canStartInterviewRound(iv);
                const displayDate = iv.viewer_date || iv.interview_date;
                const displayStart = iv.viewer_start_time || iv.start_time;
                const displayEnd = iv.viewer_end_time || iv.end_time;

                return (
                  <div key={iv.id} className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900">{iv.candidate_name}</div>
                        <div className="text-[11px] text-slate-600">
                          {iv.job_title} · {iv.round_name} ({iv.interview_type})
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}
                      >
                        {statusBadge.label}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {displayDate
                        ? `${displayDate} ${displayStart || ''}–${displayEnd || ''} (${iv.viewer_timezone || viewerTz})`
                        : 'Schedule pending'}
                      {iv.interview_mode ? ` · ${iv.interview_mode}` : ''}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openWorkspace(iv)}
                        className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 font-semibold"
                      >
                        View Details
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setResumeTarget({
                            candidate_id: iv.candidate_id,
                            candidate_name: iv.candidate_name
                          })
                        }
                        className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold"
                      >
                        Resume
                      </button>
                      <button
                        type="button"
                        onClick={() => openJobDescription(iv)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold"
                      >
                        Job Description
                      </button>
                      {canJoin && (
                        <a
                          href={iv.meeting_location.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-semibold"
                        >
                          Open Link
                        </a>
                      )}
                      {canStart && (
                        <button
                          type="button"
                          onClick={() =>
                            setStartConfirm({ open: true, round: iv, loading: false })
                          }
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
                        >
                          Start Interview
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : (
        /* TAB: CALENDAR VIEW (Day / Week / Month in Viewer Timezone) */
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => shiftCalendar(-1)}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                aria-label="Previous calendar period"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(new Date())}
                className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => shiftCalendar(1)}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
                aria-label="Next calendar period"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <span className="ml-2 text-sm font-semibold text-slate-900">
                {anchorDate.toLocaleDateString(undefined, {
                  month: 'long',
                  year: 'numeric',
                  ...(calendarScale === 'day' ? { day: 'numeric' } : {})
                })}
              </span>
            </div>

            <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs">
              {['day', 'week', 'month'].map((scale) => (
                <button
                  key={scale}
                  type="button"
                  onClick={() => setCalendarScale(scale)}
                  className={`px-3 py-1 rounded-lg font-semibold capitalize transition-colors ${calendarScale === scale
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                    }`}
                >
                  {scale}
                </button>
              ))}
            </div>
          </div>

          <div
            className={`grid gap-2 ${calendarScale === 'day' ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-7'
              }`}
          >
            {calendarDays.map((d) => {
              const ymd = formatYmd(d);
              const dayItems = interviewsByDate[ymd] || [];
              const inCurrentMonth = d.getMonth() === anchorDate.getMonth();
              return (
                <div
                  key={ymd}
                  className={`rounded-xl border p-2.5 min-h-[115px] space-y-1.5 ${calendarScale === 'month' && !inCurrentMonth
                    ? 'bg-slate-50/50 border-slate-100 text-slate-400'
                    : 'bg-white border-slate-200'
                    }`}
                >
                  <div className="text-[11px] font-semibold flex items-center justify-between">
                    <span>
                      {d.toLocaleDateString(undefined, {
                        weekday: calendarScale === 'month' ? undefined : 'short',
                        day: 'numeric',
                        ...(calendarScale === 'day' ? { month: 'short' } : {})
                      })}
                    </span>
                    {dayItems.length > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-blue-50 text-blue-700 text-[10px]">
                        {dayItems.length}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    {dayItems.map((iv) => {
                      const st = getRoundStatusBadge(iv.status);
                      const displayStart = iv.viewer_start_time || iv.start_time;
                      return (
                        <button
                          key={iv.id}
                          type="button"
                          onClick={() => openWorkspace(iv)}
                          className={`w-full text-left p-2 rounded-lg border text-[11px] hover:opacity-90 space-y-0.5 ${st.className}`}
                        >
                          <div className="font-semibold truncate">
                            {displayStart} · {iv.candidate_name}
                          </div>
                          <div className="truncate opacity-85">
                            {iv.job_title} · {iv.round_name}
                          </div>
                          <div className="text-[10px] font-semibold opacity-90">{st.label}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <ResumePreviewModal
        open={Boolean(resumeTarget)}
        candidateId={resumeTarget?.candidate_id}
        candidateName={resumeTarget?.candidate_name}
        onClose={() => setResumeTarget(null)}
      />

      <JobDescriptionPreviewModal
        open={jdModal.open}
        round={jdModal.round}
        loading={jdModal.loading}
        onClose={() => setJdModal({ open: false, round: null, loading: false })}
      />

      <ConfirmModal
        open={startConfirm.open}
        title="Start Interview?"
        description={
          startConfirm.round
            ? `Move "${startConfirm.round.round_name}" for ${startConfirm.round.candidate_name} to In Progress and record your start timestamp.`
            : ''
        }
        confirmLabel="Start Interview"
        destructive={false}
        loading={startConfirm.loading}
        onConfirm={handleConfirmStartInterview}
        onCancel={() => {
          if (!startConfirm.loading) {
            setStartConfirm({ open: false, round: null, loading: false });
          }
        }}
      />

      <InterviewFeedbackModal
        open={Boolean(feedbackRoundId)}
        roundId={feedbackRoundId}
        currentUser={currentUser}
        assistantDraft={assistantFeedbackDraft}
        onDraftChange={(nextData, opts) => onAssistantDraftChange && onAssistantDraftChange('interview_feedback', nextData, opts)}
        onDiscardDraft={() => onDiscardAssistantDraft && onDiscardAssistantDraft('interview_feedback')}
        onOpenAssistant={onOpenAssistant}
        onClose={() => {
          setFeedbackRoundId(null);
          if (onSelectedRoundChange) onSelectedRoundChange(null);
        }}
        onSubmitted={() => {
          if (assistantFeedbackDraft && onAssistantDraftSaved) onAssistantDraftSaved('interview_feedback');
          loadMyInterviews();
          if (activityCallbackRef.current) activityCallbackRef.current();
        }}
      />
    </div>
  );
}
