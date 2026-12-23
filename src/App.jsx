import React, { useState, useEffect, useCallback, useRef } from 'react';
import { BrowserRouter, Routes, Route, useInRouterContext, useNavigate, useLocation } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import toast from 'react-hot-toast';
import { Bot, X } from 'lucide-react';
import Sidebar from './components/Sidebar';
import Header from './components/Header';
import LoginScreen from './components/LoginScreen';
import SignupScreen from './components/SignupScreen';
import VerifyEmailScreen from './components/VerifyEmailScreen';
import ForgotPasswordScreen from './components/ForgotPasswordScreen';
import ResetPasswordScreen from './components/ResetPasswordScreen';
import { ProtectedRoute, PublicOnlyRoute } from './components/ProtectedRoute';
import ConfirmModal from './components/ConfirmModal';
import ResumeUploadScreen from './components/ResumeUploadScreen';
import JobMasterScreen from './components/JobMasterScreen';
import CandidateListScreen from './components/CandidateListScreen';
import CandidateProfileScreen from './components/CandidateProfileScreen';
import CandidateComparisonScreen from './components/CandidateComparisonScreen';
import CandidateShortlistScreen from './components/CandidateShortlistScreen';
import InterviewWorkflowScreen from './components/InterviewWorkflowScreen';
import InterviewAssignmentsScreen from './components/InterviewAssignmentsScreen';
import MyInterviewsScreen from './components/MyInterviewsScreen';
import InterviewFeedbackReviewScreen from './components/InterviewFeedbackReviewScreen';
import ApprovalCenterScreen from './components/ApprovalCenterScreen';
import FinalHiringReviewScreen from './components/FinalHiringReviewScreen';
import HiringAssistantScreen from './components/HiringAssistantScreen';
import NotificationCenterScreen from './components/NotificationCenterScreen';
import EmailTemplatesScreen from './components/EmailTemplatesScreen';
import EmailOutboxScreen from './components/EmailOutboxScreen';
import EmailSettingsScreen from './components/EmailSettingsScreen';
import ExecutiveDashboardScreen from './components/ExecutiveDashboardScreen';
import RecruitmentAnalyticsScreen from './components/RecruitmentAnalyticsScreen';
import AuditLogsScreen from './components/AuditLogsScreen';
import ReportsScreen from './components/ReportsScreen';
import UserManagementScreen from './components/UserManagementScreen';
import RoleMasterScreen from './components/RoleMasterScreen';
import AssistantChatPanel from './components/AssistantChatPanel';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DEFAULT_JOB } from './mock/candidatesData';
import {
  getCandidates,
  getCandidateById,
  deleteCandidate,
  clearAllCandidates,
  reevaluateAll,
  reevaluateCandidate,
  getLlmStatus,
  getLatestJob,
  getJobMasters,
  getUsers,
  getShortlists,
  getWorkflows,
  getInterviewAssignments,
  getMyInterviews,
  getNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  getDailyTaskSummary,
  dismissDailySummary,
  askHiringAssistant
} from './services/api';
import { composeJobDescriptionText } from './utils/jobFormat';
import {
  DRAFT_MODULES,
  DRAFT_MUTATING_RESPONSE_TYPES,
  DRAFT_LIFECYCLE_STATUSES,
  MODULE_ADAPTERS,
  createJobMasterDraftRecord,
  createWorkflowDraftRecord,
  createUniversalDraftRecord,
  extractStructuredDraftsFromPayload,
  hydrateDraftsFromConversationMessages,
  validateIncomingJobMasterDraft,
  validateModuleDraft,
  loadPersistedAssistantDrafts,
  savePersistedAssistantDrafts,
  clearPersistedAssistantDrafts,
  serializeActiveDraftForAssistant,
  logDraftDiagnostic
} from './utils/assistantDrafts';

const keyOf = (c) => c && (c.dbId || c.id);

export const SCREEN_TO_PATH = {
  dashboard: '/dashboard',
  analytics: '/analytics',
  reports: '/reports',
  'audit-logs': '/audit-logs',
  upload: '/upload',
  jobs: '/jobs',
  workflows: '/workflows',
  assignments: '/interview-assignments',
  'my-interviews': '/my-interviews',
  'feedback-review': '/feedback-review',
  approvals: '/approvals',
  'final-review': '/final-review',
  assistant: '/assistant',
  notifications: '/notifications',
  'email-outbox': '/email-outbox',
  'email-templates': '/email-templates',
  'email-settings': '/email-settings',
  users: '/users',
  'role-master': '/role-master',
  candidates: '/candidates',
  shortlist: '/shortlist',
  compare: '/compare'
};

const HEADER_META = {
  dashboard: {
    title: 'Executive Dashboard',
    subtitle: 'Role-scoped real-time KPI summary, recruitment progress, and system overview.'
  },
  analytics: {
    title: 'Recruitment Analytics',
    subtitle: '8-stage recruitment funnel, interview activity metrics, and hiring performance.'
  },
  reports: {
    title: 'Reports & CSV Export',
    subtitle: 'Download filtered operational, pipeline, interview, and audit CSV reports.'
  },
  'audit-logs': {
    title: 'Centralized Audit Logs',
    subtitle: 'Append-only system, recruitment, security, and governance audit trail.'
  },
  upload: {
    title: 'Resume Screening',
    subtitle: 'Select a Job Title, review the Job Description, and upload candidate resumes.'
  },
  jobs: {
    title: 'Job Master',
    subtitle: 'Create and manage reusable Job Titles, Job Descriptions, and role requirements.'
  },
  workflows: {
    title: 'Interview Workflow',
    subtitle: 'Configure customizable multi-round interview pipelines and rules per job.'
  },
  candidates: {
    title: 'Candidates',
    subtitle: 'Review Job Fit Scores, Match Confidence, and Candidate Evaluation reports.'
  },
  profile: {
    title: 'Candidate Evaluation',
    subtitle: 'Requirement-by-requirement evidence, gaps, and Interview Questions.'
  },
  compare: {
    title: 'Candidate Comparison',
    subtitle: 'Side-by-side comparison of candidate qualifications and verified evidence.'
  },
  shortlist: {
    title: 'Candidate Shortlist',
    subtitle: 'Manage shortlisted candidates, shortlist statuses, notes, and removal history.'
  },
  assignments: {
    title: 'Interview Assignments',
    subtitle: 'Assign interviewers to configured rounds, manage schedules, and resolve conflicts.'
  },
  'my-interviews': {
    title: 'My Interviews',
    subtitle: 'View your assigned interview rounds, preparation details, and submit official feedback.'
  },
  'feedback-review': {
    title: 'Interview Feedback Review',
    subtitle: 'Review panel feedback, compare multi-interviewer decisions, and request revisions.'
  },
  approvals: {
    title: 'Feedback & Approval Center',
    subtitle: 'Approve or reject interview evaluations, track multi-stage progress, and manage candidate progression.'
  },
  'final-review': {
    title: 'Final Hiring Review',
    subtitle: 'Compare eligible candidates, review consolidated interview history, and record final selection decisions.'
  },
  assistant: {
    title: 'Hiring Workflow Assistant',
    subtitle: 'Agent-assisted workflow monitoring, natural-language Q&A, candidate insights, and confirmed actions.'
  },
  notifications: {
    title: 'Notification Center',
    subtitle: 'Role-based notifications, scheduled reminders, daily task summaries, and notification preferences.'
  },
  'email-outbox': {
    title: 'Email Outbox (Development Mode)',
    subtitle: 'Simulated and drafted emails created by ProofHire workflows, Assistant, and HR composer. No real emails are sent.'
  },
  'email-templates': {
    title: 'Email Templates & Automation Rules',
    subtitle: 'Manage communication templates, dynamic variables, sample previews, and automated workflow triggers.'
  },
  'email-settings': {
    title: 'Email Provider Settings',
    subtitle: 'Super Admin email mode status, MockEmailProvider inspection, and future provider placeholders.'
  },
  users: {
    title: 'User Management',
    subtitle: 'Manage user accounts, role assignments, permissions, and audit history.'
  },
  'role-master': {
    title: 'User Role Master',
    subtitle: 'Create and manage role templates, permission assignments, and role lifecycle.'
  }
};

function ProofHireWorkspace({ initialScreen = 'auto' }) {
  const { profileUser, profileError, refreshProfile, signOut, hasPermission } = useAuth();
  const userId = profileUser?.id || null;

  const canManageCandidates = hasPermission('manage_candidates');
  const canManageJobs = hasPermission('manage_jobs');
  const canShortlist = hasPermission('shortlist_candidates');
  const canManageWorkflows = hasPermission('manage_interviews');
  const canViewAssignedInterviews = hasPermission('view_assigned_interviews');
  const canReviewFeedback = hasPermission('review_feedback');
  const canAccessApprovals =
    hasPermission('approve_candidates') ||
    canReviewFeedback ||
    canManageWorkflows;
  const canAccessFinalReview =
    hasPermission('finalize_hiring') ||
    hasPermission('approve_final_hiring') ||
    canReviewFeedback ||
    hasPermission('manage_users');
  const canAccessAssistant =
    canManageCandidates ||
    canManageJobs ||
    canViewAssignedInterviews ||
    canReviewFeedback ||
    hasPermission('approve_candidates') ||
    hasPermission('approve_final_hiring') ||
    hasPermission('finalize_hiring') ||
    canManageWorkflows ||
    hasPermission('manage_users') ||
    hasPermission('view_reports') ||
    hasPermission('manage_email_templates') ||
    hasPermission('manage_permissions');
  const canManageEmail = hasPermission('manage_email_templates');
  const canManageSettings = hasPermission('manage_settings');
  const canManageUsers = hasPermission('manage_users');
  const canManageRoleMaster =
    (profileUser?.role || '').toLowerCase() === 'super_admin' &&
    hasPermission('manage_permissions');
  const canViewAnalytics =
    hasPermission('view_reports') ||
    canManageCandidates ||
    canManageJobs ||
    canManageWorkflows;
  const canViewReports =
    hasPermission('view_reports') ||
    canManageCandidates ||
    canManageJobs;
  const canViewAuditLogs = hasPermission('view_audit_logs');
  const defaultScreen = canManageCandidates
    ? 'upload'
    : canViewAssignedInterviews
      ? 'candidates'
      : hasPermission('approve_candidates')
        ? 'approvals'
        : 'dashboard';

  const resolvedInitialScreen =
    initialScreen === 'auto'
      ? defaultScreen
      : initialScreen === 'analytics' && !canViewAnalytics
        ? defaultScreen
        : initialScreen === 'reports' && !canViewReports
          ? defaultScreen
          : initialScreen === 'audit-logs' && !canViewAuditLogs
            ? defaultScreen
            : initialScreen === 'upload' && !canManageCandidates
        ? 'candidates'
        : initialScreen === 'jobs' && !canManageJobs
          ? defaultScreen
          : initialScreen === 'workflows' && !canManageWorkflows
            ? defaultScreen
            : initialScreen === 'assignments' && !canManageWorkflows
              ? defaultScreen
              : initialScreen === 'my-interviews' && !canViewAssignedInterviews
                ? defaultScreen
                : initialScreen === 'feedback-review' && !canReviewFeedback
                  ? defaultScreen
                  : initialScreen === 'approvals' && !canAccessApprovals
                    ? defaultScreen
                    : initialScreen === 'final-review' && !canAccessFinalReview
                      ? defaultScreen
                      : initialScreen === 'assistant' && !canAccessAssistant
                        ? defaultScreen
                        : initialScreen === 'email-outbox' && !canManageEmail
                          ? defaultScreen
                          : initialScreen === 'email-templates' && !canManageEmail
                            ? defaultScreen
                            : initialScreen === 'email-settings' && !canManageSettings
                              ? defaultScreen
                              : initialScreen === 'shortlist' && !canShortlist
                  ? defaultScreen
                  : initialScreen === 'users' && !canManageUsers
                    ? defaultScreen
                    : initialScreen === 'role-master' && !canManageRoleMaster
                      ? defaultScreen
                      : initialScreen;

  const navigate = useNavigate();
  const location = useLocation();
  const [activeScreen, setActiveScreen] = useState(resolvedInitialScreen);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [assistantDrawerOpen, setAssistantDrawerOpen] = useState(false);

  const [jobData, setJobData] = useState({ ...DEFAULT_JOB, jobMasterId: null });
  const [jobMasters, setJobMasters] = useState([]);
  const [selectedJobMaster, setSelectedJobMaster] = useState(null);
  const [activeInterviewRound, setActiveInterviewRound] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [shortlistCount, setShortlistCount] = useState(0);
  const [workflowsCount, setWorkflowsCount] = useState(0);
  const [assignmentsCount, setAssignmentsCount] = useState(0);
  const [myInterviewsCount, setMyInterviewsCount] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  const [notificationsTab, setNotificationsTab] = useState('all');
  const [dailyBanner, setDailyBanner] = useState(null);
  const [workflowIntent, setWorkflowIntent] = useState({ jobMasterId: null, mode: null });
  const [jobIntent, setJobIntent] = useState({ jobId: null });
  const [assignmentsIntent, setAssignmentsIntent] = useState({ jobMasterId: null, jobTitle: '' });
  const [assistantDrafts, setAssistantDrafts] = useState({
    [DRAFT_MODULES.JOB_MASTERS]: null,
    [DRAFT_MODULES.WORKFLOWS]: null
  });
  const [jobMasterFormDirty, setJobMasterFormDirty] = useState(false);
  const [pendingDraftReplace, setPendingDraftReplace] = useState(null);
  const handleViewProfileRef = useRef(null);
  const [usersCount, setUsersCount] = useState(0);
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [selectedCandidate, setSelectedCandidate] = useState(null);
  const [activeReviewCandidate, setActiveReviewCandidate] = useState(null);
  const [profileInitialTab, setProfileInitialTab] = useState('evaluation');
  const [selectedForCompare, setSelectedForCompare] = useState([]);

  const [llmStatus, setLlmStatus] = useState(null);
  const [backendOnline, setBackendOnline] = useState(true);
  const [isLoadingInitial, setIsLoadingInitial] = useState(true);
  const [isLoadingJobs, setIsLoadingJobs] = useState(false);
  const [isReevaluating, setIsReevaluating] = useState(false);
  const [notice, setNotice] = useState('');

  const [confirmState, setConfirmState] = useState({
    open: false,
    mode: null,
    candidate: null,
    loading: false
  });

  const navigateToScreen = useCallback(
    (targetScreen) => {
      if (!targetScreen) return;
      logDraftDiagnostic('navigate_to_screen', {
        targetScreen,
        targetPath: SCREEN_TO_PATH[targetScreen] || null,
        currentPath: location?.pathname || null
      });
      setActiveScreen(targetScreen);
      const targetPath = SCREEN_TO_PATH[targetScreen];
      if (targetPath && location?.pathname !== targetPath) {
        navigate(targetPath);
      }
    },
    [location?.pathname, navigate]
  );

  useEffect(() => {
    setActiveScreen(resolvedInitialScreen);
  }, [resolvedInitialScreen]);

  const resetWorkspaceState = useCallback(() => {
    setJobData({ ...DEFAULT_JOB, jobMasterId: null });
    setJobMasters([]);
    setSelectedJobMaster(null);
    setCandidates([]);
    setShortlistCount(0);
    setWorkflowsCount(0);
    setAssignmentsCount(0);
    setMyInterviewsCount(0);
    setNotifications([]);
    setUnreadNotificationsCount(0);
    setNotificationsTab('all');
    setDailyBanner(null);
    setWorkflowIntent({ jobMasterId: null, mode: null });
    setJobIntent({ jobId: null });
    setAssignmentsIntent({ jobMasterId: null, jobTitle: '' });
    setJobMasterFormDirty(false);
    setPendingDraftReplace(null);
    setUsersCount(0);
    setUploadedFiles([]);
    setSelectedCandidate(null);
    setSelectedForCompare([]);
    setNotice('');
  }, []);

  const refreshLlmStatus = useCallback(async () => {
    try {
      setLlmStatus(await getLlmStatus());
      setBackendOnline(true);
    } catch (e) {
      setLlmStatus(null);
      setBackendOnline(false);
    }
  }, []);

  const refreshJobMasters = useCallback(async () => {
    if (!canManageJobs) return [];
    setIsLoadingJobs(true);
    try {
      const list = await getJobMasters();
      setJobMasters(list || []);
      setSelectedJobMaster((prev) =>
        prev ? (list || []).find((j) => j.id === prev.id) || prev : null
      );
      return list || [];
    } catch (e) {
      return [];
    } finally {
      setIsLoadingJobs(false);
    }
  }, [canManageJobs]);

  const applyCandidateList = useCallback((list) => {
    setCandidates(list);
    const byKey = new Map(list.map((c) => [keyOf(c), c]));
    setSelectedForCompare((prev) => {
      const kept = prev.map((c) => byKey.get(keyOf(c))).filter(Boolean);
      if (kept.length) return kept;
      if (list.length >= 2) {
        const first = list[0];
        const sameJobMatch = list.slice(1).find((c) => c.jobId && c.jobId === first.jobId);
        return [first, sameJobMatch || list[1]];
      }
      return list.slice(0, 2);
    });
    setSelectedCandidate((prev) => (prev && byKey.get(keyOf(prev))) || list[0] || null);
  }, []);

  const refreshNotificationsAndCounts = useCallback(async () => {
    try {
      const [notifData, assignData, myData] = await Promise.all([
        getNotifications().catch(() => null),
        canManageWorkflows ? getInterviewAssignments().catch(() => null) : Promise.resolve(null),
        canViewAssignedInterviews ? getMyInterviews().catch(() => null) : Promise.resolve(null)
      ]);
      if (notifData) {
        setNotifications(notifData.notifications || []);
        setUnreadNotificationsCount(notifData.unread_count || 0);
      }
      if (typeof getDailyTaskSummary === 'function') {
        getDailyTaskSummary()
          .then((res) => setDailyBanner(res?.summary || null))
          .catch(() => {});
      }
      if (assignData?.summary) {
        setAssignmentsCount(assignData.summary.total_rounds || 0);
      }
      if (myData) {
        setMyInterviewsCount(myData.total_assigned ?? (myData.interviews || []).length);
      }
    } catch (e) {
      // ignore background refresh failures
    }
  }, [canManageWorkflows, canViewAssignedInterviews]);

  const refreshShortlistSummary = useCallback(async () => {
    if (!canShortlist) return;
    try {
      const [list, slData] = await Promise.all([
        getCandidates().catch(() => null),
        getShortlists().catch(() => null)
      ]);
      if (Array.isArray(list)) applyCandidateList(list);
      if (slData?.summary) setShortlistCount(slData.summary.total || 0);
      refreshNotificationsAndCounts();
    } catch (e) {
      // ignore background refresh failures
    }
  }, [canShortlist, applyCandidateList, refreshNotificationsAndCounts]);

  const loadWorkspaceData = useCallback(async () => {
    setIsLoadingInitial(true);
    await refreshLlmStatus();
    try {
      const [list, latest, masters, userList, slData, wfList, notifData, assignData, myData] = await Promise.all([
        getCandidates().catch(() => []),
        canManageJobs ? getLatestJob().catch(() => null) : Promise.resolve(null),
        canManageJobs || canManageWorkflows ? getJobMasters().catch(() => []) : Promise.resolve([]),
        canManageUsers ? getUsers().catch(() => []) : Promise.resolve([]),
        canShortlist ? getShortlists().catch(() => null) : Promise.resolve(null),
        canManageWorkflows ? getWorkflows().catch(() => []) : Promise.resolve([]),
        getNotifications().catch(() => null),
        canManageWorkflows ? getInterviewAssignments().catch(() => null) : Promise.resolve(null),
        canViewAssignedInterviews ? getMyInterviews().catch(() => null) : Promise.resolve(null)
      ]);
      applyCandidateList(list || []);
      setJobMasters(masters || []);
      if (canManageUsers && Array.isArray(userList)) {
        setUsersCount(userList.length);
      }
      if (canShortlist && slData?.summary) {
        setShortlistCount(slData.summary.total || 0);
      }
      if (canManageWorkflows && Array.isArray(wfList)) {
        setWorkflowsCount(wfList.length);
      }
      if (notifData) {
        setNotifications(notifData.notifications || []);
        setUnreadNotificationsCount(notifData.unread_count || 0);
      }
      if (typeof getDailyTaskSummary === 'function') {
        getDailyTaskSummary()
          .then((res) => setDailyBanner(res?.summary || null))
          .catch(() => {});
      }
      if (assignData?.summary) {
        setAssignmentsCount(assignData.summary.total_rounds || 0);
      }
      if (myData) {
        setMyInterviewsCount(myData.total_assigned ?? (myData.interviews || []).length);
      }
      if (latest) {
        const matchedMaster = latest.job_master_id
          ? (masters || []).find((m) => m.id === latest.job_master_id) || null
          : null;
        setSelectedJobMaster(matchedMaster);
        if (latest.description) {
          setJobData((prev) => ({
            ...prev,
            title: latest.title || prev.title,
            description: latest.description,
            jobMasterId: latest.job_master_id || null
          }));
        }
      }
    } catch (err) {
      setCandidates([]);
    } finally {
      setIsLoadingInitial(false);
    }
  }, [
    refreshLlmStatus,
    applyCandidateList,
    canManageJobs,
    canManageUsers,
    canShortlist,
    canManageWorkflows,
    canViewAssignedInterviews
  ]);

  const handleMarkNotificationRead = useCallback(async (notificationId) => {
    try {
      const res = await markNotificationRead(notificationId);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notificationId ? { ...n, is_read: true } : n))
      );
      if (typeof res?.unread_count === 'number') {
        setUnreadNotificationsCount(res.unread_count);
      }
    } catch (e) {
      // ignore
    }
  }, []);

  const handleMarkAllNotificationsRead = useCallback(async () => {
    try {
      await markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadNotificationsCount(0);
    } catch (e) {
      // ignore
    }
  }, []);

  const handleOpenWorkflows = useCallback(
    (jobMasterId = null, targetMode = 'filter') => {
      if (!canManageWorkflows) return;
      setWorkflowIntent({ jobMasterId: jobMasterId || null, mode: targetMode });
      setActiveScreen('workflows');
    },
    [canManageWorkflows]
  );

  const handleWorkflowChanged = useCallback(
    (wfs) => {
      if (Array.isArray(wfs)) {
        setWorkflowsCount(wfs.length);
      } else {
        getWorkflows()
          .then((list) => setWorkflowsCount((list || []).length))
          .catch(() => { });
      }
      refreshJobMasters();
    },
    [refreshJobMasters]
  );

  const handleClearWorkflowIntent = useCallback(() => {
    setWorkflowIntent({ jobMasterId: null, mode: null });
  }, []);

  const canModuleDraftBeAccessed = useCallback(
    (modKey) => {
      const adapter = MODULE_ADAPTERS[modKey];
      if (!adapter) return true;
      if (adapter.requiresSuperAdmin && !canManageRoleMaster) return false;
      const reqs = adapter.requiredPermissions || [];
      if (!reqs.length) return true;
      return reqs.some((perm) => hasPermission(perm));
    },
    [canManageRoleMaster, hasPermission]
  );

  const updateAssistantDrafts = useCallback(
    (updater) => {
      setAssistantDrafts((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (userId) savePersistedAssistantDrafts(userId, next);
        return next;
      });
    },
    [userId]
  );

  const handleAssistantStructuredDraft = useCallback(
    (reply) => {
      if (!reply || !DRAFT_MUTATING_RESPONSE_TYPES.has(reply.response_type)) return;
      const incoming = extractStructuredDraftsFromPayload(reply);
      if (!incoming.length) return;

      const hasJobDraft = incoming.some((d) => d.module === DRAFT_MODULES.JOB_MASTERS);
      const hasWfDraft = incoming.some((d) => d.module === DRAFT_MODULES.WORKFLOWS);
      const incomingJobSd = incoming.find((d) => d.module === DRAFT_MODULES.JOB_MASTERS) || null;
      const incomingWfSd = incoming.find((d) => d.module === DRAFT_MODULES.WORKFLOWS) || null;

      if (incomingJobSd) {
        const check = validateIncomingJobMasterDraft(incomingJobSd);
        if (!check.valid) {
          logDraftDiagnostic('structured_draft_invalid', { reason: check.reason });
          toast.error(check.reason);
          return;
        }
      }

      const existingJm = assistantDrafts[DRAFT_MODULES.JOB_MASTERS];
      const hasUnsavedManualJobEdits = Boolean(
        reply.response_type === 'structured_draft' &&
          incomingJobSd &&
          (existingJm?.hasManualEdits || (jobMasterFormDirty && activeScreen === 'jobs'))
      );

      if (hasUnsavedManualJobEdits) {
        logDraftDiagnostic('pending_replace_confirm_prompt', {
          existingDraftId: existingJm?.draftId || null,
          incomingDraftId: incomingJobSd?.draft_id || null
        });
        if (incomingWfSd && canManageWorkflows) {
          updateAssistantDrafts((prev) => ({
            ...prev,
            [DRAFT_MODULES.WORKFLOWS]: createWorkflowDraftRecord(
              incomingWfSd,
              prev[DRAFT_MODULES.WORKFLOWS],
              jobMasters
            )
          }));
        }
        setPendingDraftReplace({
          jobServerDraft: incomingJobSd,
          workflowServerDraft: incomingWfSd,
          navigateToJobs: activeScreen === 'jobs',
          sourceLabel: incomingJobSd?.data?.job_title || 'Assistant Job Draft'
        });
        return;
      }

      updateAssistantDrafts((prev) => {
        const next = { ...prev };
        incoming.forEach((sd) => {
          if (!sd.module || !canModuleDraftBeAccessed(sd.module)) return;
          if (sd.module === DRAFT_MODULES.JOB_MASTERS) {
            const sameDraftUpdate =
              Boolean(prev[DRAFT_MODULES.JOB_MASTERS]?.draftId) &&
              prev[DRAFT_MODULES.JOB_MASTERS]?.draftId === sd.draft_id;
            const alreadyApplied =
              Boolean(prev[DRAFT_MODULES.JOB_MASTERS]?.appliedToForm) ||
              reply.response_type === 'draft_update' ||
              activeScreen === 'jobs';
            next[DRAFT_MODULES.JOB_MASTERS] = createJobMasterDraftRecord(
              sd,
              sameDraftUpdate ? prev[DRAFT_MODULES.JOB_MASTERS] : null,
              alreadyApplied
            );
          } else if (sd.module === DRAFT_MODULES.WORKFLOWS) {
            next[DRAFT_MODULES.WORKFLOWS] = createWorkflowDraftRecord(
              sd,
              prev[DRAFT_MODULES.WORKFLOWS],
              jobMasters
            );
          } else {
            const targetSc = sd.target_screen || MODULE_ADAPTERS[sd.module]?.targetScreen;
            const applyNow =
              Boolean(prev[sd.module]?.appliedToForm) ||
              reply.response_type === 'draft_update' ||
              activeScreen === targetSc;
            next[sd.module] = createUniversalDraftRecord(
              sd,
              prev[sd.module]?.draftId === sd.draft_id ? prev[sd.module] : null,
              applyNow,
              jobMasters
            );
          }
        });
        return next;
      });

      if (hasWfDraft && !hasJobDraft && canManageWorkflows) {
        navigateToScreen('workflows');
        if (reply.response_type === 'structured_draft') {
          setAssistantDrawerOpen(true);
          toast.success('Workflow draft populated in Workflow Builder (Draft – Not Saved).');
        } else {
          toast.success('Updated Workflow Builder draft.');
        }
      } else if (reply.response_type === 'draft_update') {
        const updatedMod = incoming[0]?.module;
        const lbl = MODULE_ADAPTERS[updatedMod]?.label || updatedMod || 'Module';
        toast.success(`Updated ${lbl} draft.`);
      }
    },
    [
      assistantDrafts,
      jobMasterFormDirty,
      canModuleDraftBeAccessed,
      canManageWorkflows,
      jobMasters,
      activeScreen,
      navigateToScreen,
      updateAssistantDrafts
    ]
  );

  const handleHistoryDraftsHydrated = useCallback(
    (messages) => {
      updateAssistantDrafts((prev) => {
        const hydrated = hydrateDraftsFromConversationMessages(messages, prev, jobMasters);
        return hydrated || prev;
      });
    },
    [jobMasters, updateAssistantDrafts]
  );

  const applyJobDraftRecordAndOpen = useCallback(
    (jobServerOrRecord, extraWfServer = null) => {
      if (!canManageJobs) {
        toast.error('You do not have permission to manage Job Master.');
        return false;
      }
      const validationCheck = validateIncomingJobMasterDraft(jobServerOrRecord);
      if (!validationCheck.valid) {
        logDraftDiagnostic('apply_job_draft_rejected', { reason: validationCheck.reason });
        toast.error(validationCheck.reason);
        return false;
      }

      const isAlreadyRecord =
        Boolean(jobServerOrRecord?.draftId) &&
        jobServerOrRecord?.module === DRAFT_MODULES.JOB_MASTERS &&
        !jobServerOrRecord?.draft_id;

      let appliedDraftId = null;
      updateAssistantDrafts((prev) => {
        const prevJm = prev[DRAFT_MODULES.JOB_MASTERS];
        const nextJm = isAlreadyRecord
          ? {
              ...jobServerOrRecord,
              appliedToForm: true,
              status: jobServerOrRecord.hasManualEdits
                ? DRAFT_LIFECYCLE_STATUSES.EDITED
                : DRAFT_LIFECYCLE_STATUSES.APPLIED,
              assistantRevision: (jobServerOrRecord.assistantRevision || 0) + 1
            }
          : createJobMasterDraftRecord(
              jobServerOrRecord,
              prevJm?.draftId === jobServerOrRecord?.draft_id ? prevJm : null,
              true
            );
        appliedDraftId = nextJm.draftId;
        const next = {
          ...prev,
          [DRAFT_MODULES.JOB_MASTERS]: nextJm
        };
        if (extraWfServer && canManageWorkflows && !prev[DRAFT_MODULES.WORKFLOWS]) {
          next[DRAFT_MODULES.WORKFLOWS] = createWorkflowDraftRecord(extraWfServer, null, jobMasters);
        }
        return next;
      });

      logDraftDiagnostic('apply_job_draft_success', {
        draftId: appliedDraftId,
        screen: 'jobs',
        module: DRAFT_MODULES.JOB_MASTERS
      });
      setJobIntent({ jobId: null });
      navigateToScreen('jobs');
      toast.success('Draft successfully applied. Please review and edit the job details before saving.');
      return true;
    },
    [canManageJobs, canManageWorkflows, jobMasters, navigateToScreen, updateAssistantDrafts]
  );

  const handleAssistantNavigateScreen = useCallback(
    (screen, candidateId = null, navMeta = null) => {
      const sourceDrafts = extractStructuredDraftsFromPayload(navMeta?.sourceStructured);
      const sourceJobSd = sourceDrafts.find((d) => d.module === DRAFT_MODULES.JOB_MASTERS) || null;
      const sourceWfSd = sourceDrafts.find((d) => d.module === DRAFT_MODULES.WORKFLOWS) || null;

      if (
        navMeta?.action === 'apply_universal_draft' &&
        navMeta?.module &&
        navMeta.module !== DRAFT_MODULES.JOB_MASTERS
      ) {
        const targetMod = navMeta.module;
        if (!canModuleDraftBeAccessed(targetMod)) {
          toast.error(`You do not have permission to access ${MODULE_ADAPTERS[targetMod]?.label || targetMod}.`);
          return false;
        }
        const sourceModSd = sourceDrafts.find((d) => d.module === targetMod) || null;
        const candidateModDraft = sourceModSd || assistantDrafts[targetMod];
        const check = validateModuleDraft(targetMod, candidateModDraft);
        if (!check.valid) {
          logDraftDiagnostic('apply_universal_draft_invalid', {
            targetMod,
            reason: check.reason
          });
          toast.error(check.reason || 'Could not apply assistant draft: draft data is unavailable.');
          return false;
        }
        const isRecord = Boolean(candidateModDraft?.draftId) && !candidateModDraft?.draft_id;
        updateAssistantDrafts((prev) => ({
          ...prev,
          [targetMod]: isRecord
            ? {
                ...candidateModDraft,
                appliedToForm: true,
                source: candidateModDraft.source || 'assistant',
                lastModifiedBy: 'assistant',
                updatedAt: new Date().toISOString(),
                status: DRAFT_LIFECYCLE_STATUSES.APPLIED,
                assistantRevision: (candidateModDraft.assistantRevision || 0) + 1
              }
            : createUniversalDraftRecord(
                candidateModDraft,
                prev[targetMod]?.draftId === candidateModDraft?.draft_id ? prev[targetMod] : null,
                true,
                jobMasters
              )
        }));

        if (targetMod === DRAFT_MODULES.RESUME_SCREENING) {
          const rsData = candidateModDraft.data || {};
          const jmMatch = rsData.jobMasterId
            ? jobMasters.find((j) => Number(j.id) === Number(rsData.jobMasterId)) || null
            : null;
          setSelectedJobMaster(jmMatch);
          setJobData({
            title: rsData.title || jmMatch?.job_title || '',
            description: rsData.description || '',
            jobMasterId: rsData.jobMasterId || null
          });
        }

        const destScreen = screen || candidateModDraft.target_screen || candidateModDraft.targetScreen || MODULE_ADAPTERS[targetMod]?.targetScreen;
        logDraftDiagnostic('apply_universal_draft_success', {
          module: targetMod,
          destScreen,
          draftId: candidateModDraft?.draft_id || candidateModDraft?.draftId || null
        });
        if (destScreen) navigateToScreen(destScreen);
        const modLabel = MODULE_ADAPTERS[targetMod]?.label || targetMod;
        toast.success(`Draft successfully applied to ${modLabel}. Review and edit before saving.`);
        return true;
      }

      const isApplyJobRequest =
        navMeta?.action === 'apply_job_draft' ||
        (navMeta?.action === 'apply_universal_draft' && navMeta?.module === DRAFT_MODULES.JOB_MASTERS) ||
        (screen === 'jobs' &&
          !navMeta?.job_master_id &&
          Boolean(sourceJobSd || assistantDrafts[DRAFT_MODULES.JOB_MASTERS]));

      if (isApplyJobRequest) {
        if (!canManageJobs) {
          toast.error('You do not have permission to manage Job Master.');
          return false;
        }
        const existingJm = assistantDrafts[DRAFT_MODULES.JOB_MASTERS];
        const candidateDraft = sourceJobSd || existingJm;
        const check = validateIncomingJobMasterDraft(candidateDraft);
        if (!check.valid) {
          logDraftDiagnostic('apply_job_draft_missing', {
            action: navMeta?.action || 'jobs',
            hasSource: Boolean(sourceJobSd),
            hasState: Boolean(existingJm)
          });
          toast.error(check.reason || 'Could not apply assistant draft: draft data is unavailable.');
          return false;
        }

        const incomingId = sourceJobSd?.draft_id || existingJm?.draftId || null;
        const isSameEditedDraft =
          Boolean(existingJm?.hasManualEdits) &&
          Boolean(existingJm?.appliedToForm) &&
          (!incomingId || existingJm?.draftId === incomingId);

        if (isSameEditedDraft) {
          setJobIntent({ jobId: null });
          navigateToScreen('jobs');
          if (sourceWfSd && canManageWorkflows && !assistantDrafts[DRAFT_MODULES.WORKFLOWS]) {
            updateAssistantDrafts((prev) => ({
              ...prev,
              [DRAFT_MODULES.WORKFLOWS]: createWorkflowDraftRecord(sourceWfSd, null, jobMasters)
            }));
          }
          toast.success('Opened your edited Job Master draft (Draft – Not Saved).');
          return true;
        }

        const hasUnsavedManual = Boolean(
          existingJm?.hasManualEdits || (jobMasterFormDirty && activeScreen === 'jobs')
        );
        if (hasUnsavedManual) {
          setPendingDraftReplace({
            jobServerDraft: sourceJobSd || null,
            jobDraftRecord: !sourceJobSd ? candidateDraft : null,
            workflowServerDraft: sourceWfSd || null,
            navigateToJobs: true,
            sourceLabel:
              sourceJobSd?.data?.job_title || candidateDraft?.data?.job_title || 'Assistant Job Draft'
          });
          return true;
        }

        return applyJobDraftRecordAndOpen(candidateDraft, sourceWfSd);
      }

      if (navMeta?.action === 'apply_workflow_draft' && canManageWorkflows) {
        if (sourceWfSd) {
          updateAssistantDrafts((prev) => ({
            ...prev,
            [DRAFT_MODULES.WORKFLOWS]: createWorkflowDraftRecord(
              sourceWfSd,
              prev[DRAFT_MODULES.WORKFLOWS],
              jobMasters
            ),
            ...(sourceJobSd && !prev[DRAFT_MODULES.JOB_MASTERS] && canManageJobs
              ? { [DRAFT_MODULES.JOB_MASTERS]: createJobMasterDraftRecord(sourceJobSd, null, false) }
              : {})
          }));
        }
        navigateToScreen('workflows');
        return true;
      }

      if (screen === 'candidates' && candidateId) {
        if (handleViewProfileRef.current) handleViewProfileRef.current({ dbId: candidateId });
        return true;
      }
      if (screen === 'jobs' && navMeta?.job_master_id) {
        setJobIntent({ jobId: navMeta.job_master_id });
        navigateToScreen('jobs');
        return true;
      }
      if (screen === 'assignments') {
        setAssignmentsIntent({
          jobMasterId: navMeta?.job_master_id || null,
          jobTitle: navMeta?.job_title || ''
        });
        navigateToScreen('assignments');
        return true;
      }
      if (screen) {
        navigateToScreen(screen);
      }
      return true;
    },
    [
      activeScreen,
      applyJobDraftRecordAndOpen,
      assistantDrafts,
      canManageJobs,
      canManageWorkflows,
      canModuleDraftBeAccessed,
      jobMasterFormDirty,
      jobMasters,
      navigateToScreen,
      updateAssistantDrafts
    ]
  );

  const handleModuleDraftChange = useCallback(
    (modKey, nextFormData, options = {}) => {
      updateAssistantDrafts((prev) => {
        const curr = prev[modKey];
        const differentRound = Boolean(
          curr?.data?.round_id &&
            nextFormData?.round_id &&
            Number(curr.data.round_id) !== Number(nextFormData.round_id)
        );
        if (!curr || differentRound) {
          if (!options?.createIfMissing) return prev;
          const seedSource = options.source || 'manual_seed';
          return {
            ...prev,
            [modKey]: createUniversalDraftRecord(
              {
                draft_id: options.draftId || `draft-${modKey}-local-${Date.now().toString(36)}`,
                module: modKey,
                target_screen: MODULE_ADAPTERS[modKey]?.targetScreen || 'my-interviews',
                status: DRAFT_LIFECYCLE_STATUSES.EDITED,
                source: seedSource,
                lastModifiedBy: seedSource === 'conduct_transfer' ? 'conduct_transfer' : 'user',
                data: nextFormData
              },
              null,
              true,
              jobMasters
            )
          };
        }
        return {
          ...prev,
          [modKey]: {
            ...curr,
            hasManualEdits: true,
            status: DRAFT_LIFECYCLE_STATUSES.EDITED,
            lastModifiedBy: 'user',
            updatedAt: new Date().toISOString(),
            data: nextFormData
          }
        };
      });
    },
    [jobMasters, updateAssistantDrafts]
  );

  const handleDiscardModuleDraft = useCallback(
    (modKey) => {
      updateAssistantDrafts((prev) => ({ ...prev, [modKey]: null }));
      const lbl = MODULE_ADAPTERS[modKey]?.label || modKey;
      toast.success(`Discarded unsaved ${lbl} draft.`);
    },
    [updateAssistantDrafts]
  );

  const handleModuleDraftSaved = useCallback(
    (modKey) => {
      updateAssistantDrafts((prev) => ({ ...prev, [modKey]: null }));
    },
    [updateAssistantDrafts]
  );

  const handleJobMasterDraftChange = useCallback(
    (nextFormData) => {
      updateAssistantDrafts((prev) => {
        const curr = prev[DRAFT_MODULES.JOB_MASTERS];
        if (!curr) return prev;
        return {
          ...prev,
          [DRAFT_MODULES.JOB_MASTERS]: {
            ...curr,
            hasManualEdits: true,
            lastModifiedBy: 'user',
            updatedAt: new Date().toISOString(),
            data: nextFormData
          }
        };
      });
    },
    [updateAssistantDrafts]
  );

  const handleDiscardJobMasterDraft = useCallback(() => {
    setJobMasterFormDirty(false);
    updateAssistantDrafts((prev) => ({ ...prev, [DRAFT_MODULES.JOB_MASTERS]: null }));
    toast.success('Discarded unsaved Job Master draft.');
  }, [updateAssistantDrafts]);

  const handleJobMasterDraftSaved = useCallback(
    (savedJob) => {
      if (savedJob?.id) {
        setSelectedJobMaster(savedJob);
      }
      setJobMasterFormDirty(false);
      updateAssistantDrafts((prev) => {
        const next = { ...prev, [DRAFT_MODULES.JOB_MASTERS]: null };
        if (prev[DRAFT_MODULES.WORKFLOWS] && savedJob?.id) {
          next[DRAFT_MODULES.WORKFLOWS] = {
            ...prev[DRAFT_MODULES.WORKFLOWS],
            jobMasterId: savedJob.id,
            jobTitle: savedJob.job_title,
            assistantRevision: (prev[DRAFT_MODULES.WORKFLOWS].assistantRevision || 0) + 1,
            data: {
              ...prev[DRAFT_MODULES.WORKFLOWS].data,
              job_master_id: String(savedJob.id)
            }
          };
        }
        return next;
      });
    },
    [updateAssistantDrafts]
  );

  const handleWorkflowDraftChange = useCallback(
    (nextFormData) => {
      updateAssistantDrafts((prev) => {
        const curr = prev[DRAFT_MODULES.WORKFLOWS];
        if (!curr) return prev;
        const nextJobId = nextFormData.job_master_id ? Number(nextFormData.job_master_id) : null;
        return {
          ...prev,
          [DRAFT_MODULES.WORKFLOWS]: {
            ...curr,
            jobMasterId: nextJobId,
            hasManualEdits: true,
            lastModifiedBy: 'user',
            updatedAt: new Date().toISOString(),
            data: nextFormData
          }
        };
      });
    },
    [updateAssistantDrafts]
  );

  const handleDiscardWorkflowDraft = useCallback(() => {
    updateAssistantDrafts((prev) => ({ ...prev, [DRAFT_MODULES.WORKFLOWS]: null }));
    toast.success('Discarded unsaved workflow draft.');
  }, [updateAssistantDrafts]);

  const handleWorkflowDraftSaved = useCallback(() => {
    updateAssistantDrafts((prev) => ({ ...prev, [DRAFT_MODULES.WORKFLOWS]: null }));
  }, [updateAssistantDrafts]);

  const handleRegenerateWorkflowDraftPart = useCallback(
    async ({ type, roundIndex = null, formData }) => {
      if (!canManageWorkflows || !formData) return;
      const existingWf = assistantDrafts[DRAFT_MODULES.WORKFLOWS];
      const baseDraft = existingWf || {
        draftId: `draft-wf-local-${Date.now().toString(36)}`,
        module: DRAFT_MODULES.WORKFLOWS,
        targetScreen: 'workflows',
        mode: 'create',
        jobMasterId: formData.job_master_id ? Number(formData.job_master_id) : null,
        jobTitle:
          jobMasters.find((j) => Number(j.id) === Number(formData.job_master_id))?.job_title || '',
        data: formData
      };
      const activeForApi = serializeActiveDraftForAssistant({ ...baseDraft, data: formData });
      const questionText =
        type === 'round' && roundIndex !== null
          ? `Regenerate Round ${roundIndex + 1}`
          : 'Regenerate the complete workflow';
      const reply = await askHiringAssistant({
        question: questionText,
        screen: 'workflows',
        job_master_id: formData.job_master_id ? Number(formData.job_master_id) : null,
        input_mode: 'text',
        active_draft: activeForApi,
        active_drafts: { [DRAFT_MODULES.WORKFLOWS]: activeForApi }
      });
      if (reply?.structured_draft) {
        handleAssistantStructuredDraft({ ...reply, response_type: 'draft_update' });
      } else if (reply?.answer_text) {
        toast(reply.answer_text);
      }
    },
    [assistantDrafts, canManageWorkflows, handleAssistantStructuredDraft, jobMasters]
  );

  useEffect(() => {
    resetWorkspaceState();
    if (userId) {
      const persisted = loadPersistedAssistantDrafts(userId);
      setAssistantDrafts(
        persisted || {
          [DRAFT_MODULES.JOB_MASTERS]: null,
          [DRAFT_MODULES.WORKFLOWS]: null
        }
      );
      loadWorkspaceData();
    } else {
      setAssistantDrafts({
        [DRAFT_MODULES.JOB_MASTERS]: null,
        [DRAFT_MODULES.WORKFLOWS]: null
      });
    }
  }, [userId, profileUser?.role, resetWorkspaceState, loadWorkspaceData]);

  const handleLogout = async () => {
    setMobileMenuOpen(false);
    if (userId) clearPersistedAssistantDrafts(userId);
    setAssistantDrafts({
      [DRAFT_MODULES.JOB_MASTERS]: null,
      [DRAFT_MODULES.WORKFLOWS]: null
    });
    resetWorkspaceState();
    await signOut();
    toast.success('Signed out successfully.');
  };

  const handleSelectJobMaster = useCallback(
    (jm) => {
      if (!jm || !canManageCandidates) return;
      const composed = composeJobDescriptionText(jm);
      setSelectedJobMaster(jm);
      setJobData({
        title: jm.job_title,
        description: composed || jm.job_description || '',
        jobMasterId: jm.id
      });
      setActiveScreen('upload');
    },
    [canManageCandidates]
  );

  const handleClearJobMaster = useCallback(() => {
    setSelectedJobMaster(null);
    setJobData((prev) => ({ ...prev, jobMasterId: null }));
  }, []);

  const handleReloadJobMaster = useCallback(() => {
    if (!selectedJobMaster) return;
    const composed = composeJobDescriptionText(selectedJobMaster);
    setJobData({
      title: selectedJobMaster.job_title,
      description: composed || selectedJobMaster.job_description || '',
      jobMasterId: selectedJobMaster.id
    });
    toast.success(`Reloaded saved details for "${selectedJobMaster.job_title}".`);
  }, [selectedJobMaster]);

  const handleViewProfile = async (candidate, initialTab = 'evaluation') => {
    setProfileInitialTab(initialTab || 'evaluation');
    try {
      setSelectedCandidate(await getCandidateById(keyOf(candidate)));
    } catch (e) {
      setSelectedCandidate(candidate);
      toast.error('Could not load full candidate details; showing cached summary.');
    }
    setActiveScreen('profile');
  };
  handleViewProfileRef.current = handleViewProfile;

  const handleCompare = (candidatesToCompare) => {
    if (candidatesToCompare.length === 2) {
      setSelectedForCompare(candidatesToCompare);
      setActiveScreen('compare');
    }
  };

  const handleCompareWithCandidate = (candidate) => {
    const sameJobPeer = candidates.find(
      (c) => c.id !== candidate.id && c.jobId && c.jobId === candidate.jobId
    );
    const other = sameJobPeer || candidates.find((c) => c.id !== candidate.id) || candidate;
    setSelectedForCompare([candidate, other]);
    setActiveScreen('compare');
  };

  const handleAnalysisComplete = async (uploadResult) => {
    try {
      const freshList = await getCandidates();
      applyCandidateList(freshList || []);
      refreshJobMasters();
    } catch (e) {
      const fresh = uploadResult?.candidates || [];
      if (fresh.length) applyCandidateList([...fresh, ...candidates]);
    }
    if (uploadResult?.heuristic_fallback) {
      setNotice(
        `Assessment service unavailable for ${uploadResult.heuristic_fallback.length} resume(s) — keyword matching was used. Re-evaluate once service is ready.`
      );
    } else {
      setNotice('');
    }
    refreshLlmStatus();
    setActiveScreen('candidates');
  };

  const handleReevaluateAll = async () => {
    if (!canManageCandidates) return;
    setIsReevaluating(true);
    setNotice('');
    try {
      const result = await reevaluateAll(jobData);
      applyCandidateList(result.candidates);
      refreshJobMasters();

      const fallbacks = result.candidates.filter((c) => c.evaluationStatus === 'heuristic').length;
      if (fallbacks) {
        setNotice(`${fallbacks} candidate(s) were scored using keyword matching.`);
        toast(`Evaluated ${result.candidates.length} candidate(s) (${fallbacks} keyword fallback).`, {
          icon: '⚠️'
        });
      } else {
        toast.success(`Evaluated ${result.candidates.length} candidate(s) against "${jobData.title}".`);
      }
      setActiveScreen('candidates');
    } catch (err) {
      setNotice(err.message);
      toast.error(err.message || 'Evaluation failed.');
    } finally {
      setIsReevaluating(false);
      refreshLlmStatus();
    }
  };

  const handleReevaluateCandidate = async (candidate) => {
    if (!canManageCandidates) return;
    const targetId = keyOf(candidate);
    setIsReevaluating(true);
    try {
      const updated = await reevaluateCandidate(targetId, jobData);
      setCandidates((prev) => prev.map((c) => (keyOf(c) === keyOf(updated) ? updated : c)));
      setSelectedForCompare((prev) => prev.map((c) => (keyOf(c) === keyOf(updated) ? updated : c)));
      if (selectedCandidate && keyOf(selectedCandidate) === keyOf(updated)) {
        setSelectedCandidate(updated);
      }
      refreshJobMasters();

      if (updated.evaluationStatus === 'heuristic') {
        toast(`Evaluated ${updated.name} with keyword fallback.`, { icon: '⚠️' });
      } else {
        toast.success(`Evaluated ${updated.name} (${updated.fitScore}% Job Fit).`);
      }
    } catch (err) {
      toast.error(err.message || `Failed to evaluate ${candidate.name}.`);
    } finally {
      setIsReevaluating(false);
      refreshLlmStatus();
    }
  };

  const requestDeleteCandidate = (candidate) => {
    if (!canManageCandidates) return;
    setConfirmState({ open: true, mode: 'single', candidate, loading: false });
  };

  const requestClearAllCandidates = () => {
    if (!canManageCandidates) return;
    setConfirmState({ open: true, mode: 'all', candidate: null, loading: false });
  };

  const closeConfirmModal = () => {
    if (confirmState.loading) return;
    setConfirmState({ open: false, mode: null, candidate: null, loading: false });
  };

  const handleConfirmDelete = async () => {
    setConfirmState((prev) => ({ ...prev, loading: true }));
    if (confirmState.mode === 'single' && confirmState.candidate) {
      const target = confirmState.candidate;
      const idToDelete = keyOf(target);
      try {
        await deleteCandidate(idToDelete);
        const refreshed = await getCandidates();
        applyCandidateList(refreshed || []);
        refreshJobMasters();
        if (selectedCandidate && keyOf(selectedCandidate) === idToDelete) {
          setSelectedCandidate(null);
          if (activeScreen === 'profile') setActiveScreen('candidates');
        }
        setConfirmState({ open: false, mode: null, candidate: null, loading: false });
        toast.success(`Deleted "${target.name}".`);
      } catch (err) {
        setConfirmState((prev) => ({ ...prev, loading: false }));
        toast.error(err.message || `Failed to delete "${target.name}".`);
      }
      return;
    }

    if (confirmState.mode === 'all') {
      try {
        await clearAllCandidates();
        const refreshed = await getCandidates().catch(() => []);
        applyCandidateList(refreshed || []);
        refreshJobMasters();
        setSelectedCandidate(null);
        setNotice('');
        setConfirmState({ open: false, mode: null, candidate: null, loading: false });
        toast.success('All candidates deleted.');
      } catch (err) {
        setConfirmState((prev) => ({ ...prev, loading: false }));
        toast.error(err.message || 'Failed to delete all candidates.');
      }
    }
  };

  const headerInfo =
    activeScreen === 'candidates' && !canManageCandidates
      ? {
        title: 'Assigned Interviews',
        subtitle: 'Review assigned candidate profiles, resumes, and job descriptions.'
      }
      : HEADER_META[activeScreen] || HEADER_META.upload;

  return (
    <div className="flex min-h-screen bg-slate-50 font-sans antialiased text-slate-800">
      <Sidebar
        activeScreen={activeScreen}
        setActiveScreen={navigateToScreen}
        candidatesCount={candidates.length}
        shortlistCount={shortlistCount}
        jobMastersCount={jobMasters.filter((j) => j.status === 'active').length}
        workflowsCount={workflowsCount}
        assignmentsCount={assignmentsCount}
        myInterviewsCount={myInterviewsCount}
        unreadNotificationsCount={unreadNotificationsCount}
        usersCount={usersCount}
        currentUser={profileUser}
        llmStatus={llmStatus}
        backendOnline={backendOnline}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        <Header
          title={
            activeScreen === 'profile' && selectedCandidate
              ? selectedCandidate.name
              : headerInfo.title
          }
          subtitle={
            activeScreen === 'profile' && selectedCandidate
              ? `Evaluation report for ${selectedCandidate.job?.title || jobData.title || 'Target Role'}`
              : headerInfo.subtitle
          }
          user={profileUser}
          onLogout={handleLogout}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          notifications={notifications}
          unreadCount={unreadNotificationsCount}
          onMarkNotificationRead={handleMarkNotificationRead}
          onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
          onOpenNotificationsCenter={() => {
            setNotificationsTab('all');
            setActiveScreen('notifications');
          }}
          onOpenNotificationPreferences={() => {
            setNotificationsTab('preferences');
            setActiveScreen('notifications');
          }}
          onOpenNotificationItem={(item) => {
            if (item?.action_screen === 'candidates' && item?.candidate_id) {
              handleViewProfile({ dbId: item.candidate_id });
            } else if (item?.action_screen) {
              setActiveScreen(item.action_screen);
            } else {
              setNotificationsTab('all');
              setActiveScreen('notifications');
            }
          }}
          showAssistantButton={canAccessAssistant && activeScreen !== 'assistant'}
          onOpenAssistant={() => setAssistantDrawerOpen(true)}
        />

        <main className="flex-1 pb-12">
          {dailyBanner?.should_show_daily_banner && activeScreen !== 'notifications' && (
            <div className="mx-4 sm:mx-6 lg:mx-8 mt-4 p-3 px-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">Daily Summary ({dailyBanner.date}):</span>
                <span>
                  {dailyBanner.todays_interviews?.length || 0} today&apos;s interviews •{' '}
                  {dailyBanner.pending_feedback?.length || 0} pending feedback •{' '}
                  {dailyBanner.pending_approvals?.length || 0} pending approvals •{' '}
                  {dailyBanner.overdue_actions?.length || 0} overdue actions
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setNotificationsTab('all');
                    setActiveScreen('notifications');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700"
                >
                  Open Daily Tasks
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      if (typeof dismissDailySummary === 'function') await dismissDailySummary();
                    } catch (e) {
                      // ignore
                    }
                    setDailyBanner((prev) => (prev ? { ...prev, should_show_daily_banner: false } : prev));
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-blue-200 text-blue-800 font-semibold hover:bg-blue-100"
                >
                  Dismiss Today
                </button>
              </div>
            </div>
          )}
          {profileUser && !profileUser.rbacLoaded && (
            <div className="mx-4 sm:mx-6 lg:mx-8 mt-4 p-3.5 px-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-3">
              <span>
                <strong>Unable to verify your role from the backend API.</strong>{' '}
                {profileError || 'Make sure the FastAPI backend is running on port 8003.'}
              </span>
              <button
                type="button"
                onClick={async () => {
                  await refreshProfile();
                  await loadWorkspaceData();
                }}
                className="px-3 py-1 rounded-lg bg-white border border-amber-300 text-amber-800 font-semibold hover:bg-amber-100 transition-colors"
              >
                Retry Connection
              </button>
            </div>
          )}

          {activeScreen === 'dashboard' && (
            <ExecutiveDashboardScreen
              onNavigateScreen={(screen, candId) => {
                if (screen === 'candidates' && candId) {
                  handleViewProfile({ dbId: candId });
                } else if (screen) {
                  setActiveScreen(screen);
                }
              }}
            />
          )}

          {activeScreen === 'analytics' && canViewAnalytics && (
            <RecruitmentAnalyticsScreen
              assistantDraft={assistantDrafts[DRAFT_MODULES.ANALYTICS_REPORTS]}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
            />
          )}

          {activeScreen === 'upload' && canManageCandidates && (
            <ResumeUploadScreen
              jobData={jobData}
              setJobData={setJobData}
              jobMasters={jobMasters}
              selectedJobMaster={selectedJobMaster}
              onSelectJobMaster={handleSelectJobMaster}
              onClearJobMaster={handleClearJobMaster}
              onReloadJobMaster={handleReloadJobMaster}
              uploadedFiles={uploadedFiles}
              setUploadedFiles={setUploadedFiles}
              onAnalyze={handleAnalysisComplete}
              backendOnline={backendOnline}
              onRetryConnection={refreshLlmStatus}
              assistantDraft={assistantDrafts[DRAFT_MODULES.RESUME_SCREENING]}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.RESUME_SCREENING)}
            />
          )}

          {activeScreen === 'jobs' && canManageJobs && (
            <JobMasterScreen
              jobs={jobMasters}
              loading={isLoadingJobs}
              canManageWorkflows={canManageWorkflows}
              onRefreshJobs={refreshJobMasters}
              onUseInScreening={canManageCandidates ? handleSelectJobMaster : null}
              onOpenWorkflows={handleOpenWorkflows}
              onWorkflowChanged={handleWorkflowChanged}
              assistantJobDraft={assistantDrafts[DRAFT_MODULES.JOB_MASTERS]}
              assistantWorkflowDraft={assistantDrafts[DRAFT_MODULES.WORKFLOWS]}
              onApplyAssistantJobDraft={() =>
                applyJobDraftRecordAndOpen(assistantDrafts[DRAFT_MODULES.JOB_MASTERS])
              }
              onAssistantJobDraftChange={handleJobMasterDraftChange}
              onManualFormDirtyChange={setJobMasterFormDirty}
              onDiscardAssistantJobDraft={handleDiscardJobMasterDraft}
              onAssistantJobDraftSaved={handleJobMasterDraftSaved}
              onOpenAssistant={canAccessAssistant ? () => setAssistantDrawerOpen(true) : null}
              focusedJobId={jobIntent.jobId}
              onClearFocusedJob={() => setJobIntent({ jobId: null })}
            />
          )}

          {activeScreen === 'workflows' && canManageWorkflows && (
            <InterviewWorkflowScreen
              jobMasters={jobMasters}
              initialJobMasterId={workflowIntent.jobMasterId}
              initialMode={workflowIntent.mode}
              onClearInitialIntent={handleClearWorkflowIntent}
              onWorkflowChanged={handleWorkflowChanged}
              assistantDraft={assistantDrafts[DRAFT_MODULES.WORKFLOWS]}
              onAssistantDraftChange={handleWorkflowDraftChange}
              onDiscardAssistantDraft={handleDiscardWorkflowDraft}
              onAssistantDraftSaved={handleWorkflowDraftSaved}
              onRegenerateDraftPart={handleRegenerateWorkflowDraftPart}
              onOpenAssistant={canAccessAssistant ? () => setAssistantDrawerOpen(true) : null}
            />
          )}

          {activeScreen === 'candidates' && (
            <CandidateListScreen
              candidates={candidates}
              jobMasters={jobMasters}
              jobData={jobData}
              loading={isLoadingInitial}
              canManageCandidates={canManageCandidates}
              canShortlist={canShortlist}
              onShortlistChanged={refreshShortlistSummary}
              onViewProfile={handleViewProfile}
              onViewTimeline={(c) => handleViewProfile(c, 'timeline')}
              onCompare={handleCompare}
              onNavigateUpload={canManageCandidates ? () => setActiveScreen('upload') : null}
              selectedForCompare={selectedForCompare}
              setSelectedForCompare={setSelectedForCompare}
              onDeleteCandidate={canManageCandidates ? requestDeleteCandidate : null}
              onClearAllCandidates={canManageCandidates ? requestClearAllCandidates : null}
              onReevaluateAll={canManageCandidates ? handleReevaluateAll : null}
              isReevaluating={isReevaluating}
              notice={notice}
              onDismissNotice={() => setNotice('')}
            />
          )}

          {activeScreen === 'profile' && (
            <CandidateProfileScreen
              candidate={selectedCandidate}
              currentUser={profileUser}
              initialTab={profileInitialTab}
              jobData={jobData}
              canManageCandidates={canManageCandidates}
              canShortlist={canShortlist}
              canManageWorkflows={canManageWorkflows}
              onOpenWorkflows={handleOpenWorkflows}
              onShortlistUpdated={async (cand) => {
                await refreshShortlistSummary();
                try {
                  setSelectedCandidate(await getCandidateById(keyOf(cand)));
                } catch (e) {
                  // ignore
                }
              }}
              onBack={() => setActiveScreen('candidates')}
              onCompareWithCandidate={handleCompareWithCandidate}
              onDeleteCandidate={canManageCandidates ? requestDeleteCandidate : null}
              onReevaluate={canManageCandidates ? handleReevaluateCandidate : null}
              isReevaluating={isReevaluating}
              onNavigateScreen={(screen, candId) => {
                if (screen === 'candidates' && candId) {
                  handleViewProfile({ dbId: candId });
                } else if (screen) {
                  setActiveScreen(screen);
                }
              }}
            />
          )}

          {activeScreen === 'shortlist' && canShortlist && (
            <CandidateShortlistScreen
              candidates={candidates}
              canManageWorkflows={canManageWorkflows}
              onOpenWorkflows={handleOpenWorkflows}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onViewEvaluation={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onShortlistChanged={refreshShortlistSummary}
              assistantDraft={assistantDrafts[DRAFT_MODULES.SHORTLIST]}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.SHORTLIST)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.SHORTLIST)}
            />
          )}

          {activeScreen === 'assignments' && canManageWorkflows && (
            <InterviewAssignmentsScreen
              jobMasters={jobMasters}
              initialJobMasterId={assignmentsIntent.jobMasterId}
              initialJobTitle={assignmentsIntent.jobTitle}
              onClearInitialIntent={() => setAssignmentsIntent({ jobMasterId: null, jobTitle: '' })}
              onNavigateScreen={(screen) => screen && setActiveScreen(screen)}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onActivityChanged={refreshNotificationsAndCounts}
              assistantDraft={assistantDrafts[DRAFT_MODULES.INTERVIEW_ASSIGNMENTS]}
              onAssistantDraftChange={(d) => handleModuleDraftChange(DRAFT_MODULES.INTERVIEW_ASSIGNMENTS, d)}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.INTERVIEW_ASSIGNMENTS)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.INTERVIEW_ASSIGNMENTS)}
            />
          )}

          {activeScreen === 'my-interviews' && canViewAssignedInterviews && (
            <MyInterviewsScreen
              currentUser={profileUser}
              notifications={notifications}
              unreadCount={unreadNotificationsCount}
              onMarkNotificationRead={handleMarkNotificationRead}
              onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onActivityChanged={refreshNotificationsAndCounts}
              assistantQuestionsDraft={assistantDrafts[DRAFT_MODULES.INTERVIEW_QUESTIONS]}
              assistantConductDraft={assistantDrafts[DRAFT_MODULES.CONDUCT_INTERVIEW]}
              assistantFeedbackDraft={assistantDrafts[DRAFT_MODULES.INTERVIEW_FEEDBACK]}
              onAssistantDraftChange={handleModuleDraftChange}
              onAssistantDraftReceived={handleAssistantStructuredDraft}
              onDiscardAssistantDraft={handleDiscardModuleDraft}
              onAssistantDraftSaved={handleModuleDraftSaved}
              onSelectedRoundChange={setActiveInterviewRound}
              onOpenAssistant={canAccessAssistant ? () => setAssistantDrawerOpen(true) : null}
            />
          )}

          {activeScreen === 'feedback-review' && canReviewFeedback && (
            <InterviewFeedbackReviewScreen
              currentUser={profileUser}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onActivityChanged={refreshNotificationsAndCounts}
            />
          )}

          {activeScreen === 'approvals' && canAccessApprovals && (
            <ApprovalCenterScreen
              currentUser={profileUser}
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onOpenAssignments={() => setActiveScreen('assignments')}
              onActivityChanged={refreshNotificationsAndCounts}
              onSelectedCandidateChange={setActiveReviewCandidate}
              assistantDraft={assistantDrafts[DRAFT_MODULES.APPROVAL_CENTER]}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.APPROVAL_CENTER)}
            />
          )}

          {activeScreen === 'final-review' && canAccessFinalReview && (
            <FinalHiringReviewScreen
              currentUser={profileUser}
              onOpenAssignments={() => setActiveScreen('assignments')}
              onActivityChanged={refreshNotificationsAndCounts}
              onSelectedCandidateChange={setActiveReviewCandidate}
              assistantDraft={assistantDrafts[DRAFT_MODULES.FINAL_HIRING_REVIEW]}
              onAssistantDraftChange={(d) => handleModuleDraftChange(DRAFT_MODULES.FINAL_HIRING_REVIEW, d)}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.FINAL_HIRING_REVIEW)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.FINAL_HIRING_REVIEW)}
            />
          )}

          {activeScreen === 'assistant' && canAccessAssistant && (
            <HiringAssistantScreen
              currentUser={profileUser}
              candidates={candidates}
              activeDraft={
                assistantDrafts[DRAFT_MODULES.JOB_MASTERS] ||
                assistantDrafts[DRAFT_MODULES.WORKFLOWS] ||
                Object.values(assistantDrafts).find(Boolean) ||
                null
              }
              activeDrafts={assistantDrafts}
              onDraftReceived={handleAssistantStructuredDraft}
              onHistoryDraftsHydrated={handleHistoryDraftsHydrated}
              pageContext={{
                screen: activeScreen,
                roundId: activeInterviewRound?.id || null,
                jobMasterId:
                  selectedJobMaster?.id ||
                  jobData?.jobMasterId ||
                  activeInterviewRound?.job_master_id ||
                  null,
                jobTitle:
                  selectedJobMaster?.job_title ||
                  jobData?.title ||
                  activeInterviewRound?.job_title ||
                  null,
                candidateId: selectedCandidate
                  ? selectedCandidate.dbId || selectedCandidate.id
                  : activeInterviewRound?.candidate_id || null,
                candidateName: selectedCandidate
                  ? selectedCandidate.name
                  : activeInterviewRound?.candidate_name || null
              }}
              onNavigateScreen={handleAssistantNavigateScreen}
              onActivityChanged={refreshNotificationsAndCounts}
            />
          )}

          {activeScreen === 'notifications' && (
            <NotificationCenterScreen
              currentUser={profileUser}
              initialTab={notificationsTab}
              onNavigateScreen={(screen, candId) => {
                if (screen === 'candidates' && candId) {
                  handleViewProfile({ dbId: candId });
                } else if (screen) {
                  setActiveScreen(screen);
                }
              }}
              onNotificationsChanged={refreshNotificationsAndCounts}
            />
          )}

          {activeScreen === 'email-outbox' && canManageEmail && (
            <EmailOutboxScreen
              assistantDraft={assistantDrafts[DRAFT_MODULES.EMAIL_COMMUNICATION]}
              onAssistantDraftChange={(d) => handleModuleDraftChange(DRAFT_MODULES.EMAIL_COMMUNICATION, d)}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.EMAIL_COMMUNICATION)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.EMAIL_COMMUNICATION)}
            />
          )}

          {activeScreen === 'email-templates' && canManageEmail && (
            <EmailTemplatesScreen />
          )}

          {activeScreen === 'email-settings' && canManageSettings && (
            <EmailSettingsScreen />
          )}

          {activeScreen === 'reports' && canViewReports && (
            <ReportsScreen
              currentUser={profileUser}
              assistantDraft={assistantDrafts[DRAFT_MODULES.ANALYTICS_REPORTS]}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.ANALYTICS_REPORTS)}
            />
          )}

          {activeScreen === 'audit-logs' && canViewAuditLogs && (
            <AuditLogsScreen />
          )}

          {activeScreen === 'compare' && (
            <CandidateComparisonScreen
              candidateA={selectedForCompare[0] || candidates[0]}
              candidateB={selectedForCompare[1] || candidates[1]}
              allCandidates={candidates}
              onBack={() => setActiveScreen('candidates')}
              onSelectCandidateA={(newA) =>
                setSelectedForCompare([newA, selectedForCompare[1]])
              }
              onSelectCandidateB={(newB) =>
                setSelectedForCompare([selectedForCompare[0], newB])
              }
            />
          )}

          {activeScreen === 'users' && canManageUsers && (
            <UserManagementScreen
              currentUser={profileUser}
              onUsersCountChange={setUsersCount}
              assistantDraft={assistantDrafts[DRAFT_MODULES.USER_MANAGEMENT]}
              onAssistantDraftChange={(d) => handleModuleDraftChange(DRAFT_MODULES.USER_MANAGEMENT, d)}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.USER_MANAGEMENT)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.USER_MANAGEMENT)}
            />
          )}

          {activeScreen === 'role-master' && canManageRoleMaster && (
            <RoleMasterScreen
              assistantDraft={assistantDrafts[DRAFT_MODULES.ROLE_MASTER]}
              onAssistantDraftChange={(d) => handleModuleDraftChange(DRAFT_MODULES.ROLE_MASTER, d)}
              onDiscardAssistantDraft={() => handleDiscardModuleDraft(DRAFT_MODULES.ROLE_MASTER)}
              onAssistantDraftSaved={() => handleModuleDraftSaved(DRAFT_MODULES.ROLE_MASTER)}
            />
          )}
        </main>
      </div>

      <ConfirmModal
        open={confirmState.open}
        title={
          confirmState.mode === 'all'
            ? 'Clear all candidates?'
            : `Delete "${confirmState.candidate?.name || 'candidate'}"?`
        }
        description={
          confirmState.mode === 'all'
            ? 'This permanently removes all uploaded resumes and evaluation snapshots from the database. Saved Job Master templates are preserved.'
            : 'This permanently removes the candidate resume and saved evaluation report from the database.'
        }
        confirmLabel={confirmState.mode === 'all' ? 'Clear All Candidates' : 'Delete Candidate'}
        loading={confirmState.loading}
        onConfirm={handleConfirmDelete}
        onCancel={closeConfirmModal}
      />

      <ConfirmModal
        open={Boolean(pendingDraftReplace)}
        title={`Replace unsaved manual edits with "${pendingDraftReplace?.sourceLabel || 'Assistant Draft'}"?`}
        description="Your open Job Master form has unsaved manual edits. Confirm to replace them with the Assistant-prepared draft, or Cancel to keep your manual edits intact."
        confirmLabel="Replace With Assistant Draft"
        destructive={false}
        onConfirm={() => {
          const pending = pendingDraftReplace;
          setPendingDraftReplace(null);
          if (!pending) return;
          setJobMasterFormDirty(false);
          const payloadToApply = pending.jobServerDraft || pending.jobDraftRecord;
          applyJobDraftRecordAndOpen(payloadToApply, pending.workflowServerDraft);
        }}
        onCancel={() => setPendingDraftReplace(null)}
      />

      {assistantDrawerOpen && canAccessAssistant && (
        <div
          className="fixed inset-0 z-[60] flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Hiring Workflow Assistant Drawer"
        >
          <div className="w-full max-w-xl h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <Bot className="w-4 h-4 text-blue-600 flex-shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">Hiring Workflow Assistant</div>
                  <div className="text-[11px] text-slate-500 truncate">
                    Contextual chat &amp; voice support for {HEADER_META[activeScreen]?.title || activeScreen}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAssistantDrawerOpen(false);
                    navigateToScreen('assistant');
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-[11px] font-semibold text-blue-600 hover:bg-blue-50"
                >
                  Open Full Assistant
                </button>
                <button
                  type="button"
                  onClick={() => setAssistantDrawerOpen(false)}
                  aria-label="Close Assistant Drawer"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-hidden">
              <AssistantChatPanel
                currentUser={profileUser}
                candidates={candidates}
                compact
                activeDraft={
                  activeScreen === 'role-master'
                    ? assistantDrafts[DRAFT_MODULES.ROLE_MASTER]
                    : activeScreen === 'users'
                      ? assistantDrafts[DRAFT_MODULES.USER_MANAGEMENT]
                      : activeScreen === 'assignments'
                        ? assistantDrafts[DRAFT_MODULES.INTERVIEW_ASSIGNMENTS]
                        : activeScreen === 'email-outbox'
                          ? assistantDrafts[DRAFT_MODULES.EMAIL_COMMUNICATION]
                          : activeScreen === 'final-review'
                            ? assistantDrafts[DRAFT_MODULES.FINAL_HIRING_REVIEW]
                            : activeScreen === 'my-interviews'
                              ? assistantDrafts[DRAFT_MODULES.CONDUCT_INTERVIEW] ||
                                assistantDrafts[DRAFT_MODULES.INTERVIEW_QUESTIONS] ||
                                assistantDrafts[DRAFT_MODULES.INTERVIEW_FEEDBACK]
                              : activeScreen === 'shortlist'
                                ? assistantDrafts[DRAFT_MODULES.SHORTLIST]
                                : activeScreen === 'jobs'
                                  ? assistantDrafts[DRAFT_MODULES.JOB_MASTERS] || assistantDrafts[DRAFT_MODULES.WORKFLOWS]
                                  : assistantDrafts[DRAFT_MODULES.WORKFLOWS] ||
                                    assistantDrafts[DRAFT_MODULES.JOB_MASTERS] ||
                                    Object.values(assistantDrafts).find(Boolean) ||
                                    null
                }
                activeDrafts={assistantDrafts}
                onDraftReceived={handleAssistantStructuredDraft}
                onHistoryDraftsHydrated={handleHistoryDraftsHydrated}
                pageContext={{
                  screen: activeScreen,
                  roundId:
                    activeScreen === 'my-interviews' && activeInterviewRound?.id
                      ? activeInterviewRound.id
                      : null,
                  jobMasterId:
                    (activeScreen === 'my-interviews' && activeInterviewRound?.job_master_id) ||
                    assistantDrafts[DRAFT_MODULES.WORKFLOWS]?.jobMasterId ||
                    selectedCandidate?.jobMasterId ||
                    selectedJobMaster?.id ||
                    jobData?.jobMasterId ||
                    null,
                  jobTitle:
                    (activeScreen === 'my-interviews' && activeInterviewRound?.job_title) ||
                    selectedCandidate?.job?.title ||
                    selectedJobMaster?.job_title ||
                    jobData?.title ||
                    null,
                  candidateId:
                    activeScreen === 'profile' && selectedCandidate
                      ? selectedCandidate.dbId || selectedCandidate.id
                      : activeScreen === 'my-interviews' && activeInterviewRound?.candidate_id
                        ? activeInterviewRound.candidate_id
                        : ['final-review', 'approvals', 'feedback-review'].includes(activeScreen) && activeReviewCandidate?.id
                          ? activeReviewCandidate.id
                          : null,
                  candidateName:
                    activeScreen === 'profile' && selectedCandidate
                      ? selectedCandidate.name
                      : activeScreen === 'my-interviews' && activeInterviewRound?.candidate_name
                        ? activeInterviewRound.candidate_name
                        : ['final-review', 'approvals', 'feedback-review'].includes(activeScreen) && activeReviewCandidate?.name
                          ? activeReviewCandidate.name
                          : null
                }}
                onNavigateScreen={handleAssistantNavigateScreen}
                onCloseDrawer={() => setAssistantDrawerOpen(false)}
                onActivityLogged={refreshNotificationsAndCounts}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AppRoutes() {
  return (
    <>
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 4000,
          style: {
            fontSize: '13px',
            borderRadius: '12px',
            border: '1px solid #e2e8f0',
            color: '#0f172a',
            boxShadow: '0 10px 15px -3px rgba(15, 23, 42, 0.08)'
          }
        }}
      />
      <Routes>
        <Route
          path="/login"
          element={
            <PublicOnlyRoute>
              <LoginScreen />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/signup"
          element={
            <PublicOnlyRoute>
              <SignupScreen />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/verify-email"
          element={
            <PublicOnlyRoute>
              <VerifyEmailScreen />
            </PublicOnlyRoute>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <PublicOnlyRoute>
              <ForgotPasswordScreen />
            </PublicOnlyRoute>
          }
        />
        <Route path="/reset-password" element={<ResetPasswordScreen />} />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <ProofHireWorkspace initialScreen="dashboard" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/analytics"
          element={
            <ProtectedRoute requiredPermissions={['view_reports', 'manage_candidates', 'manage_jobs', 'manage_interviews']}>
              <ProofHireWorkspace initialScreen="analytics" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/reports"
          element={
            <ProtectedRoute requiredPermissions={['view_reports', 'manage_candidates', 'manage_jobs']}>
              <ProofHireWorkspace initialScreen="reports" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/audit-logs"
          element={
            <ProtectedRoute requiredPermission="view_audit_logs">
              <ProofHireWorkspace initialScreen="audit-logs" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/upload"
          element={
            <ProtectedRoute requiredPermission="manage_candidates">
              <ProofHireWorkspace initialScreen="upload" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/jobs"
          element={
            <ProtectedRoute requiredPermission="manage_jobs">
              <ProofHireWorkspace initialScreen="jobs" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/workflows"
          element={
            <ProtectedRoute requiredPermission="manage_interviews">
              <ProofHireWorkspace initialScreen="workflows" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/interview-assignments"
          element={
            <ProtectedRoute requiredPermission="manage_interviews">
              <ProofHireWorkspace initialScreen="assignments" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/assignments"
          element={
            <ProtectedRoute requiredPermission="manage_interviews">
              <ProofHireWorkspace initialScreen="assignments" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/my-interviews"
          element={
            <ProtectedRoute requiredPermission="view_assigned_interviews">
              <ProofHireWorkspace initialScreen="my-interviews" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/feedback-review"
          element={
            <ProtectedRoute requiredPermission="review_feedback">
              <ProofHireWorkspace initialScreen="feedback-review" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/approvals"
          element={
            <ProtectedRoute requiredPermissions={['approve_candidates', 'review_feedback', 'manage_interviews']}>
              <ProofHireWorkspace initialScreen="approvals" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/final-review"
          element={
            <ProtectedRoute requiredPermissions={['finalize_hiring', 'approve_final_hiring', 'review_feedback', 'manage_users']}>
              <ProofHireWorkspace initialScreen="final-review" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/assistant"
          element={
            <ProtectedRoute
              requiredPermissions={[
                'manage_candidates',
                'manage_jobs',
                'view_assigned_interviews',
                'review_feedback',
                'approve_candidates',
                'approve_final_hiring',
                'finalize_hiring',
                'manage_interviews',
                'manage_users',
                'view_reports',
                'manage_email_templates',
                'manage_permissions'
              ]}
            >
              <ProofHireWorkspace initialScreen="assistant" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/notifications"
          element={
            <ProtectedRoute>
              <ProofHireWorkspace initialScreen="notifications" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/email-outbox"
          element={
            <ProtectedRoute requiredPermission="manage_email_templates">
              <ProofHireWorkspace initialScreen="email-outbox" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/email-templates"
          element={
            <ProtectedRoute requiredPermission="manage_email_templates">
              <ProofHireWorkspace initialScreen="email-templates" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/email-settings"
          element={
            <ProtectedRoute requiredPermission="manage_settings">
              <ProofHireWorkspace initialScreen="email-settings" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/users"
          element={
            <ProtectedRoute requiredPermission="manage_users">
              <ProofHireWorkspace initialScreen="users" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/role-master"
          element={
            <ProtectedRoute requiredRole="super_admin" requiredPermission="manage_permissions">
              <ProofHireWorkspace initialScreen="role-master" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/candidates"
          element={
            <ProtectedRoute requiredPermissions={['manage_candidates', 'view_assigned_interviews']}>
              <ProofHireWorkspace initialScreen="candidates" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/shortlist"
          element={
            <ProtectedRoute requiredPermission="shortlist_candidates">
              <ProofHireWorkspace initialScreen="shortlist" />
            </ProtectedRoute>
          }
        />
        <Route
          path="/compare"
          element={
            <ProtectedRoute requiredPermissions={['manage_candidates', 'view_assigned_interviews']}>
              <ProofHireWorkspace initialScreen="compare" />
            </ProtectedRoute>
          }
        />
        <Route
          path="*"
          element={
            <ProtectedRoute>
              <ProofHireWorkspace initialScreen="auto" />
            </ProtectedRoute>
          }
        />
      </Routes>
    </>
  );
}

export default function App() {
  const inRouter = useInRouterContext();
  const content = (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
  return inRouter ? content : <BrowserRouter>{content}</BrowserRouter>;
}
