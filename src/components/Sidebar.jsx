import React from 'react';
import {
  FileSearch,
  Users,
  Briefcase,
  ShieldCheck,
  UserCog,
  BookmarkCheck,
  GitBranch,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  Award,
  Bot,
  Bell,
  Mail,
  Inbox,
  Settings,
  LayoutDashboard,
  BarChart3,
  FileSpreadsheet,
  ShieldAlert,
  Shield,
  X
} from 'lucide-react';
import { hasPermission } from '../utils/permissions';

export default function Sidebar({
  activeScreen,
  setActiveScreen,
  candidatesCount = 0,
  shortlistCount = 0,
  jobMastersCount = 0,
  workflowsCount = 0,
  assignmentsCount = 0,
  myInterviewsCount = 0,
  unreadNotificationsCount = 0,
  usersCount = 0,
  currentUser = null,
  llmStatus,
  backendOnline = true,
  mobileOpen = false,
  onCloseMobile
}) {
  const usingLlm = llmStatus && llmStatus.provider !== 'heuristic' && llmStatus.api_key_configured;
  const dot = !backendOnline ? 'bg-rose-500' : usingLlm ? 'bg-emerald-400' : 'bg-amber-400';
  const statusText = !backendOnline
    ? 'Service offline'
    : !llmStatus
      ? 'Connecting...'
      : usingLlm
        ? 'Assessment ready'
        : 'Keyword matching mode';

  const canManageCandidates = hasPermission(currentUser, 'manage_candidates');
  const canManageJobs = hasPermission(currentUser, 'manage_jobs');
  const canShortlist = hasPermission(currentUser, 'shortlist_candidates');
  const canManageWorkflows = hasPermission(currentUser, 'manage_interviews');
  const canViewAssigned = hasPermission(currentUser, 'view_assigned_interviews');
  const canReviewFeedback = hasPermission(currentUser, 'review_feedback');
  const canAccessApprovals =
    hasPermission(currentUser, 'approve_candidates') ||
    canReviewFeedback ||
    canManageWorkflows;
  const canAccessFinalReview =
    hasPermission(currentUser, 'finalize_hiring') ||
    hasPermission(currentUser, 'approve_final_hiring') ||
    canReviewFeedback ||
    hasPermission(currentUser, 'manage_users');
  const canAccessAssistant =
    canManageCandidates ||
    canManageJobs ||
    canViewAssigned ||
    canReviewFeedback ||
    hasPermission(currentUser, 'approve_candidates') ||
    hasPermission(currentUser, 'approve_final_hiring') ||
    hasPermission(currentUser, 'finalize_hiring') ||
    canManageWorkflows ||
    hasPermission(currentUser, 'manage_users') ||
    hasPermission(currentUser, 'view_reports');
  const canViewCandidates = canManageCandidates || canViewAssigned;
  const canManageEmail = hasPermission(currentUser, 'manage_email_templates');
  const canManageSettings = hasPermission(currentUser, 'manage_settings');
  const canManageUsers = hasPermission(currentUser, 'manage_users');
  const canManageRoleMaster =
    (currentUser?.role || '').toLowerCase() === 'super_admin' &&
    hasPermission(currentUser, 'manage_permissions');
  const canViewAnalytics =
    hasPermission(currentUser, 'view_reports') ||
    canManageCandidates ||
    canManageJobs ||
    canManageWorkflows;
  const canViewReports =
    hasPermission(currentUser, 'view_reports') ||
    canManageCandidates ||
    canManageJobs;
  const canViewAuditLogs = hasPermission(currentUser, 'view_audit_logs');

  const navItems = [
    {
      id: 'dashboard',
      label: 'Executive Dashboard',
      icon: LayoutDashboard,
      badge: null
    },
    canViewAnalytics && {
      id: 'analytics',
      label: 'Recruitment Analytics',
      icon: BarChart3,
      badge: null
    },
    canManageCandidates && {
      id: 'upload',
      label: 'Resume Screening',
      icon: FileSearch,
      badge: null
    },
    canManageJobs && {
      id: 'jobs',
      label: 'Job Master',
      icon: Briefcase,
      badge: jobMastersCount > 0 ? jobMastersCount : null
    },
    canManageWorkflows && {
      id: 'workflows',
      label: 'Interview Workflow',
      icon: GitBranch,
      badge: workflowsCount > 0 ? workflowsCount : null
    },
    canViewCandidates && {
      id: 'candidates',
      label: canManageCandidates ? 'Candidates' : 'Assigned Interviews',
      icon: Users,
      badge: candidatesCount > 0 ? candidatesCount : null
    },
    canShortlist && {
      id: 'shortlist',
      label: 'Candidate Shortlist',
      icon: BookmarkCheck,
      badge: shortlistCount > 0 ? shortlistCount : null
    },
    canManageWorkflows && {
      id: 'assignments',
      label: 'Interview Assignments',
      icon: CalendarClock,
      badge: assignmentsCount > 0 ? assignmentsCount : null
    },
    canViewAssigned && {
      id: 'my-interviews',
      label: 'My Interviews',
      icon: CalendarDays,
      badge: myInterviewsCount > 0 ? myInterviewsCount : null
    },
    canReviewFeedback && {
      id: 'feedback-review',
      label: 'Interview Feedback Review',
      icon: ClipboardCheck,
      badge: null
    },
    canAccessApprovals && {
      id: 'approvals',
      label: 'Approval Center',
      icon: ShieldCheck,
      badge: null
    },
    canAccessFinalReview && {
      id: 'final-review',
      label: 'Final Hiring Review',
      icon: Award,
      badge: null
    },
    canAccessAssistant && {
      id: 'assistant',
      label: 'Hiring Assistant',
      icon: Bot,
      badge: null
    },
    {
      id: 'notifications',
      label: 'Notification Center',
      icon: Bell,
      badge: unreadNotificationsCount > 0 ? unreadNotificationsCount : null
    },
    canManageEmail && {
      id: 'email-outbox',
      label: 'Email Outbox',
      icon: Inbox,
      badge: null
    },
    canManageEmail && {
      id: 'email-templates',
      label: 'Email Templates',
      icon: Mail,
      badge: null
    },
    canManageSettings && {
      id: 'email-settings',
      label: 'Email Settings',
      icon: Settings,
      badge: null
    },
    canViewReports && {
      id: 'reports',
      label: 'Reports & Export',
      icon: FileSpreadsheet,
      badge: null
    },
    canViewAuditLogs && {
      id: 'audit-logs',
      label: 'Audit Logs',
      icon: ShieldAlert,
      badge: null
    },
    canManageRoleMaster && {
      id: 'role-master',
      label: 'User Role Master',
      icon: Shield,
      badge: null
    },
    canManageUsers && {
      id: 'users',
      label: 'User Management',
      icon: UserCog,
      badge: usersCount > 0 ? usersCount : null
    }
  ].filter(Boolean);

  const handleSelect = (id) => {
    setActiveScreen(id);
    if (onCloseMobile) onCloseMobile();
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-slate-900 text-slate-300 border-r border-slate-800 overflow-hidden">
      {/* Centered Brand Header */}
      <div className="relative px-5 py-6 border-b border-slate-800/80 flex flex-col items-center text-center flex-shrink-0">
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden absolute right-3 top-3 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            aria-label="Close navigation menu"
          >
            <X className="w-4 h-4" />
          </button>
        )}

        <div className="w-12 h-12 rounded-2xl bg-blue-600 flex items-center justify-center text-white shadow-md shadow-blue-600/20 mb-2.5">
          <ShieldCheck className="w-7 h-7 text-white" />
        </div>
        <span className="font-bold text-xl text-white tracking-tight leading-tight">
          ProofHire
        </span>
        <span className="text-[11px] text-slate-400 mt-0.5 leading-tight">
          Talent Assessment Platform
        </span>
      </div>

      {/* Navigation List */}
      <nav className="p-3.5 flex-1 min-h-0 overflow-y-auto overflow-x-hidden sidebar-scroll space-y-1">
        <div className="px-3 py-2 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
          Workspace
        </div>

        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive =
            activeScreen === item.id ||
            (item.id === 'candidates' && (activeScreen === 'profile' || activeScreen === 'compare'));

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium text-left transition-colors ${isActive
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/70'
                }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <Icon className={`w-4 h-4 flex-shrink-0 ${isActive ? 'text-white' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
              </div>
              {item.badge !== null && (
                <span
                  className={`flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] font-semibold ${isActive ? 'bg-blue-700/90 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Subtle System Status Footer */}
      <div className="p-4 m-3.5 flex-shrink-0 rounded-xl bg-slate-800/50 border border-slate-800 text-xs space-y-1.5">
        <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
          Assessment Service
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-200" title={statusText}>
          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dot}`} />
          <span className="truncate">{statusText}</span>
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          Evaluations verify supporting quotes directly against each resume.
        </p>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop fixed sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 flex-shrink-0 sticky top-0 h-screen bg-slate-900">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={onCloseMobile}
          />
          <aside className="relative w-64 max-w-[80vw] h-full z-10 flex flex-col bg-slate-900">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
