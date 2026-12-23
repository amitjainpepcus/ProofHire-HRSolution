export const ROLES = {
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  INTERVIEWER: 'interviewer',
  APPROVER: 'approver'
};

export const ROLE_LABELS = {
  super_admin: 'Super Admin',
  admin: 'Admin / HR',
  interviewer: 'Interviewer / User',
  approver: 'Approver'
};

export const ROLE_BADGE_STYLES = {
  super_admin: 'bg-purple-50 text-purple-700 border-purple-200',
  admin: 'bg-blue-50 text-blue-700 border-blue-200',
  interviewer: 'bg-slate-100 text-slate-700 border-slate-200',
  approver: 'bg-amber-50 text-amber-800 border-amber-200'
};

export const ALL_PERMISSIONS = [
  'manage_users',
  'manage_permissions',
  'manage_jobs',
  'manage_candidates',
  'shortlist_candidates',
  'manage_interviews',
  'view_assigned_interviews',
  'submit_feedback',
  'review_feedback',
  'approve_candidates',
  'approve_final_hiring',
  'finalize_hiring',
  'manage_email_templates',
  'manage_settings',
  'view_audit_logs',
  'view_reports'
];

export const PERMISSION_LABELS = {
  manage_users: 'Manage Users & Roles',
  manage_permissions: 'Manage Permissions',
  manage_jobs: 'Manage Job Master',
  manage_candidates: 'Screen & Manage Candidates',
  shortlist_candidates: 'Shortlist Candidates',
  manage_interviews: 'Manage Interview Workflows & Assignments',
  view_assigned_interviews: 'View Assigned Interviews & Profiles',
  submit_feedback: 'Submit Interview Feedback',
  review_feedback: 'Review Interviewer Feedback',
  approve_candidates: 'Approve / Reject / Hold Interview Feedback',
  approve_final_hiring: 'Approve Final Hiring Recommendations',
  finalize_hiring: 'Finalize Hiring Decisions',
  manage_email_templates: 'Manage Email Templates',
  manage_settings: 'Manage Application Settings',
  view_audit_logs: 'View Audit History',
  view_reports: 'View Reports'
};

export const PERMISSION_DESCRIPTIONS = {
  manage_users: 'Create, edit, activate/deactivate users and assign roles',
  manage_permissions: 'Configure and review role and permission definitions',
  manage_jobs: 'Create, edit, and manage Job Master templates',
  manage_candidates: 'Upload resumes, run AI screening, re-evaluate, and delete candidates',
  shortlist_candidates: 'Shortlist candidates for interviews',
  manage_interviews: 'Create interview workflows, assign interviewers, and schedule interviews',
  view_assigned_interviews: 'View assigned candidates, resumes, job descriptions, and interview history',
  submit_feedback: 'Submit interview feedback, criteria ratings, and Pass/Fail/Hold recommendations',
  review_feedback: 'Review submitted interviewer feedback',
  approve_candidates: 'Approve, reject, hold, or request changes on assigned interview feedback',
  approve_final_hiring: 'Approve or reject final hiring recommendations (management gate)',
  finalize_hiring: 'Complete final hiring decisions',
  manage_email_templates: 'Manage email templates and candidate communication',
  manage_settings: 'Manage application-level configuration and settings',
  view_audit_logs: 'Access role, permission, and activity audit history',
  view_reports: 'Access recruitment reports and evaluation analytics'
};

export const ROLE_PERMISSIONS = {
  super_admin: [...ALL_PERMISSIONS],
  admin: [
    'manage_jobs',
    'manage_candidates',
    'shortlist_candidates',
    'manage_interviews',
    'view_assigned_interviews',
    'submit_feedback',
    'review_feedback',
    'approve_candidates',
    'approve_final_hiring',
    'finalize_hiring',
    'manage_email_templates',
    'view_reports'
  ],
  interviewer: ['view_assigned_interviews', 'submit_feedback'],
  approver: ['approve_candidates']
};

export function getRoleLabel(role, customLabel) {
  if (customLabel && String(customLabel).trim()) return String(customLabel).trim();
  if (!role) return 'Interviewer / User';
  if (ROLE_LABELS[role]) return ROLE_LABELS[role];
  return String(role)
    .split('_')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

export function getRoleBadgeStyle(role) {
  return ROLE_BADGE_STYLES[role] || 'bg-indigo-50 text-indigo-700 border-indigo-200';
}

export function hasPermission(user, permission) {
  if (!user || !permission) return false;
  if (Array.isArray(user.permissions)) {
    return user.permissions.includes(permission);
  }
  const rolePerms = ROLE_PERMISSIONS[user.role] || [];
  return rolePerms.includes(permission);
}

export function hasAnyPermission(user, permissions = []) {
  return permissions.some((p) => hasPermission(user, p));
}
