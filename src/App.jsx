import React, { useState, useEffect, useCallback } from 'react';
import { BrowserRouter, Routes, Route, useInRouterContext } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import toast from 'react-hot-toast';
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
  dismissDailySummary
} from './services/api';
import { composeJobDescriptionText } from './utils/jobFormat';

const keyOf = (c) => c && (c.dbId || c.id);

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
    canViewAssignedInterviews ||
    canReviewFeedback ||
    hasPermission('approve_final_hiring') ||
    hasPermission('finalize_hiring') ||
    canManageWorkflows ||
    hasPermission('manage_users');
  const canManageEmail = hasPermission('manage_email_templates');
  const canManageSettings = hasPermission('manage_settings');
  const canManageUsers = hasPermission('manage_users');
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
                    : initialScreen;

  const [activeScreen, setActiveScreen] = useState(resolvedInitialScreen);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [jobData, setJobData] = useState({ ...DEFAULT_JOB, jobMasterId: null });
  const [jobMasters, setJobMasters] = useState([]);
  const [selectedJobMaster, setSelectedJobMaster] = useState(null);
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
  const [usersCount, setUsersCount] = useState(0);
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [selectedCandidate, setSelectedCandidate] = useState(null);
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

  useEffect(() => {
    resetWorkspaceState();
    if (userId) {
      loadWorkspaceData();
    }
  }, [userId, profileUser?.role, resetWorkspaceState, loadWorkspaceData]);

  const handleLogout = async () => {
    setMobileMenuOpen(false);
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
        setActiveScreen={setActiveScreen}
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
            />
          )}

          {activeScreen === 'workflows' && canManageWorkflows && (
            <InterviewWorkflowScreen
              jobMasters={jobMasters}
              initialJobMasterId={workflowIntent.jobMasterId}
              initialMode={workflowIntent.mode}
              onClearInitialIntent={handleClearWorkflowIntent}
              onWorkflowChanged={handleWorkflowChanged}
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
            />
          )}

          {activeScreen === 'assignments' && canManageWorkflows && (
            <InterviewAssignmentsScreen
              onViewCandidate={(candidateId) => handleViewProfile({ dbId: candidateId })}
              onActivityChanged={refreshNotificationsAndCounts}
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
            />
          )}

          {activeScreen === 'feedback-review' && canReviewFeedback && (
            <InterviewFeedbackReviewScreen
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
            />
          )}

          {activeScreen === 'final-review' && canAccessFinalReview && (
            <FinalHiringReviewScreen
              currentUser={profileUser}
              onOpenAssignments={() => setActiveScreen('assignments')}
              onActivityChanged={refreshNotificationsAndCounts}
            />
          )}

          {activeScreen === 'assistant' && canAccessAssistant && (
            <HiringAssistantScreen
              currentUser={profileUser}
              candidates={candidates}
              onNavigateScreen={(screen, candId) => {
                if (screen === 'candidates' && candId) {
                  handleViewProfile({ dbId: candId });
                } else if (screen) {
                  setActiveScreen(screen);
                }
              }}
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
            <EmailOutboxScreen />
          )}

          {activeScreen === 'email-templates' && canManageEmail && (
            <EmailTemplatesScreen />
          )}

          {activeScreen === 'email-settings' && canManageSettings && (
            <EmailSettingsScreen />
          )}

          {activeScreen === 'reports' && canViewReports && (
            <ReportsScreen currentUser={profileUser} />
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
                'view_assigned_interviews',
                'review_feedback',
                'approve_final_hiring',
                'finalize_hiring',
                'manage_interviews',
                'manage_users'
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
