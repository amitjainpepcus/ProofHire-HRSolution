import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import {
  isValidEmail,
  validatePassword,
  formatDisplayNameFromEmail,
  getInitials,
  buildAuthUser
} from './utils/auth';
import {
  ROLES,
  ROLE_LABELS,
  ROLE_PERMISSIONS,
  ALL_PERMISSIONS,
  PERMISSION_LABELS,
  PERMISSION_DESCRIPTIONS,
  hasPermission
} from './utils/permissions';
import {
  formatShortDate,
  getMatchConfidence,
  matchesUploadDateFilter
} from './utils/format';
import { composeJobDescriptionText, formatExperienceRange } from './utils/jobFormat';
import { getDefaultFeedbackViewMode } from './components/ConsolidatedCandidateFeedbackPanel';

global.IS_REACT_ACT_ENVIRONMENT = true;

const mockAuthState = {
  session: null,
  listeners: new Set(),
  signInWithPassword: jest.fn(),
  signUp: jest.fn(),
  signOut: jest.fn(),
  resend: jest.fn(),
  resetPasswordForEmail: jest.fn(),
  updateUser: jest.fn(),
  refreshSession: jest.fn()
};

jest.mock('./lib/supabaseClient', () => ({
  supabaseUrl: 'https://test-project.supabase.co',
  supabaseAnonKey: 'test-anon-key',
  isSupabaseConfigured: true,
  supabaseConfigError: '',
  supabase: {
    auth: {
      getSession: jest.fn(async () => ({ data: { session: mockAuthState.session }, error: null })),
      onAuthStateChange: jest.fn((cb) => {
        mockAuthState.listeners.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => mockAuthState.listeners.delete(cb)
            }
          }
        };
      }),
      signInWithPassword: (...args) => mockAuthState.signInWithPassword(...args),
      signUp: (...args) => mockAuthState.signUp(...args),
      signOut: (...args) => mockAuthState.signOut(...args),
      resend: (...args) => mockAuthState.resend(...args),
      resetPasswordForEmail: (...args) => mockAuthState.resetPasswordForEmail(...args),
      updateUser: (...args) => mockAuthState.updateUser(...args),
      refreshSession: (...args) => mockAuthState.refreshSession(...args)
    }
  }
}));

import App from './App';
import { supabase } from './lib/supabaseClient';

beforeAll(() => {
  if (!window.matchMedia) {
    window.matchMedia = () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => { },
      removeListener: () => { },
      addEventListener: () => { },
      removeEventListener: () => { },
      dispatchEvent: () => false
    });
  }
});

describe('Auth utilities, RBAC permissions, formatting, date filter, and Match Confidence helpers', () => {
  test('validates email, password, display name, initials, and role permissions', () => {
    expect(isValidEmail('john.doe@example.com')).toBe(true);
    expect(isValidEmail('invalid-email')).toBe(false);
    expect(validatePassword('short')).toContain('8 characters');
    expect(validatePassword('StrongPass123')).toBe('');

    const name = formatDisplayNameFromEmail('john.doe@example.com');
    expect(name).toBe('John Doe');
    expect(getInitials(name)).toBe('JD');

    const profile = buildAuthUser({
      id: 'user-123',
      email: 'jane.smith@example.com',
      user_metadata: { full_name: 'Jane Smith' },
      email_confirmed_at: '2026-01-01T00:00:00Z'
    });
    expect(profile).toMatchObject({
      id: 'user-123',
      email: 'jane.smith@example.com',
      displayName: 'Jane Smith',
      initials: 'JS'
    });

    expect(hasPermission({ role: ROLES.SUPER_ADMIN }, 'manage_users')).toBe(true);
    expect(hasPermission({ role: ROLES.ADMIN }, 'manage_users')).toBe(false);
    expect(hasPermission({ role: ROLES.ADMIN }, 'manage_candidates')).toBe(true);
    expect(hasPermission({ role: ROLES.INTERVIEWER }, 'manage_candidates')).toBe(false);
    expect(hasPermission({ role: ROLES.INTERVIEWER }, 'view_assigned_interviews')).toBe(true);
  });

  test('formats experience ranges and composes full JD sections', () => {
    expect(formatExperienceRange(3, 6)).toBe('3-6 yrs');
    expect(formatExperienceRange(5, null)).toBe('5+ yrs');
    const text = composeJobDescriptionText({
      department: 'Engineering',
      min_experience: 3,
      max_experience: 6,
      job_overview: 'Build core web apps.',
      job_description: 'Collaborate across product teams.',
      required_skills: ['React', 'Node.js'],
      preferred_skills: ['Docker'],
      required_qualifications: ['B.S. CS'],
      preferred_qualifications: ['AWS Cert'],
      key_responsibilities: ['Ship features'],
      additional_requirements: 'Strong testing discipline'
    });
    expect(text).toContain('Job Overview:');
    expect(text).toContain('Job Description:');
    expect(text).toContain('Key Responsibilities:');
    expect(text).toContain('Required Skills:');
    expect(text).toContain('Preferred Skills:');
    expect(text).toContain('Required Qualifications:');
    expect(text).toContain('Preferred Qualifications:');
    expect(text).toContain('Experience Requirements:');
    expect(text).toContain('Additional Requirements:');
  });

  test('evaluates upload date filters accurately (Today, Yesterday, Last 7, Last 30, Custom)', () => {
    const now = new Date();
    const todayIso = now.toISOString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const fiveDaysAgo = new Date(now);
    fiveDaysAgo.setDate(fiveDaysAgo.getDate() - 5);
    const fortyDaysAgo = new Date(now);
    fortyDaysAgo.setDate(fortyDaysAgo.getDate() - 40);

    expect(matchesUploadDateFilter(todayIso, 'today')).toBe(true);
    expect(matchesUploadDateFilter(yesterday.toISOString(), 'today')).toBe(false);
    expect(matchesUploadDateFilter(yesterday.toISOString(), 'yesterday')).toBe(true);
    expect(matchesUploadDateFilter(fiveDaysAgo.toISOString(), 'last7')).toBe(true);
    expect(matchesUploadDateFilter(fortyDaysAgo.toISOString(), 'last7')).toBe(false);
    expect(matchesUploadDateFilter(fortyDaysAgo.toISOString(), 'last30')).toBe(false);

    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayStr = `${yyyy}-${mm}-${dd}`;
    expect(matchesUploadDateFilter(todayIso, 'custom', todayStr, todayStr)).toBe(true);
    expect(matchesUploadDateFilter(fortyDaysAgo.toISOString(), 'custom', todayStr, todayStr)).toBe(false);
    expect(formatShortDate(todayIso)).not.toBe('—');
  });

  test('derives Match Confidence strictly from evidence support', () => {
    expect(
      getMatchConfidence({
        evaluationStatus: 'llm',
        requirementMatches: [
          { status: 'full', evidenceVerified: true },
          { status: 'partial', evidenceVerified: true }
        ]
      }).label
    ).toBe('High Confidence');

    expect(
      getMatchConfidence({
        evaluationStatus: 'llm',
        requirementMatches: [
          { status: 'full', evidenceVerified: true },
          { status: 'partial', evidenceVerified: false },
          { status: 'missing', evidenceVerified: false },
          { status: 'missing', evidenceVerified: false }
        ]
      }).label
    ).toBe('Moderate Confidence');

    expect(
      getMatchConfidence({
        evaluationStatus: 'heuristic',
        requirementMatches: [{ status: 'partial', evidenceVerified: true }]
      }).label
    ).toBe('Limited Evidence');
  });
});

describe('Supabase Auth flows, RBAC roles (Super Admin, Admin, Interviewer), and ProofHire UI', () => {
  jest.setTimeout(15000);
  let container;
  let root;
  let activeBackendRole = ROLES.ADMIN;

  const nowIso = new Date().toISOString();
  const oldDate = new Date(Date.now() - 15 * 86400 * 1000).toISOString();

  const fakeSession = {
    access_token: 'supabase-jwt-access-token',
    user: {
      id: 'user-uuid-1',
      email: 'john.doe@example.com',
      user_metadata: { full_name: 'John Doe' },
      email_confirmed_at: nowIso
    }
  };

  const master1 = {
    id: 1,
    job_title: 'Senior Full Stack Engineer',
    department: 'Engineering',
    min_experience: 4,
    max_experience: 7,
    job_overview: 'Lead full-stack web features.',
    job_description: 'Develop React and FastAPI systems.',
    key_responsibilities: ['Architect React UI'],
    required_skills: ['React', 'Python'],
    preferred_skills: ['Docker'],
    required_qualifications: ['B.S. in CS'],
    preferred_qualifications: [],
    additional_requirements: '',
    status: 'active',
    usage_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  };

  const master2 = {
    id: 2,
    job_title: 'QA Automation Engineer',
    department: 'Quality Engineering',
    min_experience: 2,
    max_experience: 5,
    job_overview: 'Own end-to-end test automation.',
    job_description: 'Build Playwright suites.',
    key_responsibilities: ['Maintain automated regression suites'],
    required_skills: ['Playwright', 'Python'],
    preferred_skills: [],
    required_qualifications: [],
    preferred_qualifications: [],
    additional_requirements: '',
    status: 'active',
    usage_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  };

  const sampleCandidates = [
    {
      id: 101,
      job_id: 1,
      job_master_id: 1,
      job_title_snapshot: 'Senior Full Stack Engineer',
      job_description_snapshot: 'Develop React and FastAPI systems.',
      name: 'Alice Tester',
      email: 'alice@example.com',
      filename: 'alice_resume.pdf',
      uploaded_at: nowIso,
      evaluationStatus: 'llm',
      evaluationModel: 'gemini-3.5-flash-lite',
      fitScore: 88,
      fitBand: 'Strong Fit',
      role: 'Full Stack Engineer',
      location: 'Remote',
      experience: '6 years',
      experienceYears: 6,
      skills: ['React', 'Python'],
      topStrength: 'Deep React experience',
      mainGap: 'Limited Docker exposure',
      summary: 'Experienced engineer.',
      strengths: ['Strong React architecture'],
      gaps: ['No Docker listed'],
      suggestedQuestions: ['Tell us about scaling React apps.'],
      requirementMatches: [
        {
          id: 'R1',
          requirement: '4+ years React experience',
          importance: 'must_have',
          status: 'full',
          statusLabel: 'Verified Match',
          evidence: '6 years building React web applications',
          evidenceVerified: true,
          reasoning: 'Meets requirement.'
        }
      ],
      workHistory: [],
      projects: [],
      education: { degree: 'B.S. CS', institution: 'State Univ', year: '2019' },
      scoreBreakdown: { mustHavesMet: '1/1', fullMatches: 1, partialMatches: 0, missing: 0 },
      resume_text: '6 years building React web applications'
    },
    {
      id: 102,
      job_id: 2,
      job_master_id: 2,
      job_title_snapshot: 'QA Automation Engineer',
      job_description_snapshot: 'Build Playwright suites.',
      name: 'Bob Quality',
      email: 'bob@example.com',
      filename: 'bob_qa.pdf',
      uploaded_at: oldDate,
      evaluationStatus: 'heuristic',
      evaluationModel: 'keyword-heuristic-v2',
      fitScore: 60,
      fitBand: 'Moderate Fit',
      role: 'QA Engineer',
      location: 'Austin, TX',
      experience: '3 years',
      experienceYears: 3,
      skills: ['Playwright', 'Python'],
      topStrength: 'Playwright test experience',
      mainGap: 'Limited CI setup',
      summary: 'QA automation specialist.',
      strengths: ['Playwright scripting'],
      gaps: ['No CI listed'],
      suggestedQuestions: ['Walk through your test framework design.'],
      requirementMatches: [
        {
          id: 'R1',
          requirement: 'Playwright automation',
          importance: 'must_have',
          status: 'partial',
          statusLabel: 'Partial Match',
          evidence: 'Built Playwright tests',
          evidenceVerified: true,
          reasoning: 'Matched keywords.'
        }
      ],
      workHistory: [],
      projects: [],
      education: { degree: '', institution: '', year: '' },
      scoreBreakdown: { mustHavesMet: '0/1', fullMatches: 0, partialMatches: 1, missing: 0 },
      resume_text: 'Built Playwright tests'
    }
  ];

  const sampleUsers = [
    {
      id: 1,
      supabase_user_id: 'user-uuid-1',
      full_name: 'John Doe',
      email: 'john.doe@example.com',
      role: ROLES.SUPER_ADMIN,
      is_active: true,
      permissions: ROLE_PERMISSIONS.super_admin,
      custom_permissions: { granted: [], revoked: [] },
      created_at: nowIso,
      last_login_at: nowIso
    },
    {
      id: 2,
      supabase_user_id: 'user-uuid-2',
      full_name: 'Sarah Interviewer',
      email: 'sarah@example.com',
      role: ROLES.INTERVIEWER,
      is_active: true,
      permissions: ROLE_PERMISSIONS.interviewer,
      custom_permissions: { granted: [], revoked: [] },
      created_at: nowIso,
      last_login_at: null
    }
  ];

  const flush = async () => {
    await act(async () => {
      for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
      }
    });
  };

  const setInputValue = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  let roleMasterStore = [];

  beforeEach(() => {
    window.localStorage.clear();
    roleMasterStore = [
      ROLES.SUPER_ADMIN,
      ROLES.ADMIN,
      ROLES.INTERVIEWER,
      ROLES.APPROVER
    ].map((rk, idx) => ({
      id: idx + 1,
      role_key: rk,
      role_name: ROLE_LABELS[rk] || rk,
      description: `${ROLE_LABELS[rk] || rk} built-in role`,
      is_system: true,
      is_active: true,
      permissions: [...(ROLE_PERMISSIONS[rk] || [])],
      permission_count: (ROLE_PERMISSIONS[rk] || []).length,
      assigned_user_count: sampleUsers.filter((u) => u.role === rk).length,
      created_at: nowIso,
      updated_at: nowIso
    }));
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = null;
    mockAuthState.listeners.clear();
    supabase.auth.getSession.mockImplementation(async () => ({
      data: { session: mockAuthState.session },
      error: null
    }));
    supabase.auth.onAuthStateChange.mockImplementation((cb) => {
      mockAuthState.listeners.add(cb);
      return {
        data: {
          subscription: {
            unsubscribe: () => mockAuthState.listeners.delete(cb)
          }
        }
      };
    });
    mockAuthState.signInWithPassword.mockReset();
    mockAuthState.signUp.mockReset();
    mockAuthState.signOut.mockReset().mockImplementation(async () => {
      mockAuthState.session = null;
      mockAuthState.listeners.forEach((cb) => cb('SIGNED_OUT', null));
      return { error: null };
    });
    mockAuthState.resend.mockReset().mockResolvedValue({ error: null });
    mockAuthState.resetPasswordForEmail.mockReset().mockResolvedValue({ error: null });
    mockAuthState.updateUser.mockReset().mockResolvedValue({ data: { user: fakeSession.user }, error: null });
    mockAuthState.refreshSession.mockReset().mockResolvedValue({ data: { session: null }, error: null });

    const jobMastersStore = [master1, master2];
    let nextJobMasterId = 10;
    const shortlistStore = [];
    const shortlistHistoryStore = [];
    const workflowStore = [];
    const processStore = [];
    const roundInstanceStore = [];
    const roundHistoryStore = [];
    const notificationStore = [];
    const prepNotesStore = {};
    const feedbackStore = [];
    const feedbackRevStore = [];
    const criteriaStore = [];
    const approvalAssignmentsStore = [];
    const approvalHistoryStore = [];
    let nextFeedbackId = 2100;
    let nextShortlistId = 500;
    let nextHistoryId = 900;
    let nextWorkflowId = 700;
    let nextProcessId = 800;
    let nextRoundInstanceId = 1200;
    let nextNotifId = 1500;
    const finalReviewStore = {};
    const finalHistoryStore = [];
    const finalConfigStore = {
      approval_required: false,
      approval_mode: 'parallel',
      approval_requirement: 'all',
      quorum_count: 1,
      approver_roles: ['super_admin'],
      approver_user_ids: [],
      require_decision_comment: true
    };
    const assistantActionsStore = [];
    const assistantActionHistoryStore = [];
    const assistantConversationsStore = [];
    const assistantConfigStore = {
      monitoring_interval_minutes: 15,
      screening_backlog_threshold: 3,
      overdue_grace_minutes: 30,
      idle_job_days: 7,
      auto_refresh_enabled: true
    };
    const assistantTasksStore = [
      {
        id: 5001,
        agent_name: 'RecruitmentMonitorAgent',
        task_name: 'Full Pipeline Monitoring Scan',
        status: 'Completed',
        started_at: nowIso,
        completed_at: nowIso,
        result_summary: 'Detected 1 priority recommendation.'
      }
    ];
    const assistantLogsStore = [
      {
        id: 6001,
        agent_name: 'RecruitmentMonitorAgent',
        task_name: 'Full Pipeline Monitoring Scan',
        status: 'Completed',
        summary: 'Monitored all 11 recruitment stages.',
        created_at: nowIso
      }
    ];

    const getActiveWorkflowForJobId = (jmId) =>
      workflowStore.find((w) => w.status === 'active' && Number(w.job_master_id) === Number(jmId)) || null;

    const buildShortlistSummary = () => {
      const active = shortlistStore.filter((s) => !s.is_removed);
      return {
        total: active.length,
        pending_review: active.filter((s) => s.status === 'Pending Review').length,
        shortlisted: active.filter((s) => s.status === 'Shortlisted').length,
        on_hold: active.filter((s) => s.status === 'On Hold').length,
        rejected: active.filter((s) => s.status === 'Rejected').length,
        moved_to_interview: active.filter((s) => s.status === 'Moved to Interview').length
      };
    };

    const decorateCandidate = (cand) => {
      const proc = processStore.find((p) => p.candidate_id === cand.id) || null;
      if (activeBackendRole === ROLES.INTERVIEWER) {
        return { ...cand, interviewProcess: proc };
      }
      const activeList = shortlistStore.filter((s) => s.candidate_id === cand.id && !s.is_removed);
      const historyList = shortlistHistoryStore
        .filter((h) => h.candidate_id === cand.id)
        .sort((a, b) => b.id - a.id);
      return {
        ...cand,
        activeShortlist: activeList[0] || null,
        shortlists: activeList,
        shortlistHistory: historyList,
        interviewProcess: proc,
        assignedJobWorkflow: getActiveWorkflowForJobId(cand.job_master_id),
        interviewEvaluation: proc
          ? {
            total_rounds: (proc.rounds || []).length,
            completed_rounds: (proc.rounds || []).filter((r) => r.status === 'Completed').length,
            pending_feedback_count: (proc.rounds || []).reduce((acc, r) => {
              const subs = feedbackStore.filter(
                (f) => f.interview_round_id === r.id && ['Submitted', 'Resubmitted'].includes(f.status)
              );
              return acc + Math.max(0, (r.interviewers || []).length - subs.length);
            }, 0),
            submitted_feedback_count: feedbackStore.filter(
              (f) => f.candidate_id === cand.id && ['Submitted', 'Resubmitted'].includes(f.status)
            ).length,
            overall_progress_pct: 50,
            has_conflicting_decisions: false,
            rounds: (proc.rounds || []).map((r) => ({
              ...r,
              feedbacks: feedbackStore.filter((f) => f.interview_round_id === r.id)
            })),
            final_hiring_decision: {
              status: 'Pending Final Hiring Decision',
              locked: false,
              note: 'Tracked separately from Resume Screening and Interview Round Evaluations.'
            }
          }
          : null
      };
    };

    global.fetch = jest.fn(async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      const body = opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : {};

      if (u.endsWith('/api/auth/me')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            user: {
              id: 'user-uuid-1',
              app_user_id: 1,
              email: 'john.doe@example.com',
              full_name: 'John Doe',
              role: activeBackendRole,
              is_active: true,
              permissions: ROLE_PERMISSIONS[activeBackendRole]
            }
          })
        };
      }
      if (u.endsWith('/api/llm/status')) {
        return {
          ok: true,
          json: async () => ({ provider: 'gemini', model: 'gemini-3.5-flash-lite', api_key_configured: true })
        };
      }
      if (u.endsWith('/api/roles')) {
        const activeList = roleMasterStore
          .filter((r) => r.is_active)
          .map((r) => ({
            id: r.role_key,
            role_id: r.id,
            role_key: r.role_key,
            label: r.role_name,
            role_name: r.role_name,
            description: r.description,
            is_system: r.is_system,
            is_active: r.is_active,
            assigned_user_count: r.assigned_user_count,
            permissions: r.permissions,
            default_permissions: r.permissions
          }));
        return {
          ok: true,
          json: async () => ({
            success: true,
            roles: activeList,
            permissions: ALL_PERMISSIONS.map((id) => ({
              id,
              label: PERMISSION_LABELS[id] || id,
              description: PERMISSION_DESCRIPTIONS[id] || ''
            }))
          })
        };
      }
      if (u.endsWith('/api/role-master') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            count: roleMasterStore.length,
            roles: roleMasterStore,
            permissions: ALL_PERMISSIONS.map((id) => ({
              id,
              label: PERMISSION_LABELS[id] || id,
              description: PERMISSION_DESCRIPTIONS[id] || ''
            }))
          })
        };
      }
      if (u.endsWith('/api/role-master') && method === 'POST') {
        const nextId = Math.max(0, ...roleMasterStore.map((r) => r.id)) + 1;
        const rk = String(body.role_name || 'custom_role')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_|_$/g, '');
        const created = {
          id: nextId,
          role_key: rk,
          role_name: body.role_name,
          description: body.description || '',
          is_system: false,
          is_active: body.is_active !== false,
          permissions: body.permissions || [],
          permission_count: (body.permissions || []).length,
          assigned_user_count: 0,
          created_at: nowIso,
          updated_at: nowIso
        };
        roleMasterStore = [...roleMasterStore, created];
        return { ok: true, json: async () => ({ success: true, role: created }) };
      }
      if (/\/api\/role-master\/\d+\/duplicate$/.test(u) && method === 'POST') {
        const id = Number(u.split('/').slice(-2)[0]);
        const src = roleMasterStore.find((r) => r.id === id);
        const nextId = Math.max(0, ...roleMasterStore.map((r) => r.id)) + 1;
        const dupName = body.role_name || `${src?.role_name || 'Role'} (Copy)`;
        const dup = {
          id: nextId,
          role_key: dupName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''),
          role_name: dupName,
          description: body.description ?? (src?.description || ''),
          is_system: false,
          is_active: body.is_active !== false,
          permissions: [...(src?.permissions || [])],
          permission_count: (src?.permissions || []).length,
          assigned_user_count: 0,
          created_at: nowIso,
          updated_at: nowIso
        };
        roleMasterStore = [...roleMasterStore, dup];
        return { ok: true, json: async () => ({ success: true, role: dup }) };
      }
      if (/\/api\/role-master\/\d+\/status$/.test(u) && method === 'PATCH') {
        const id = Number(u.split('/').slice(-2)[0]);
        roleMasterStore = roleMasterStore.map((r) =>
          r.id === id ? { ...r, is_active: Boolean(body.is_active), updated_at: nowIso } : r
        );
        const updated = roleMasterStore.find((r) => r.id === id);
        return { ok: true, json: async () => ({ success: true, role: updated }) };
      }
      if (/\/api\/role-master\/\d+$/.test(u) && method === 'GET') {
        const id = Number(u.split('/').pop());
        const found = roleMasterStore.find((r) => r.id === id);
        return {
          ok: true,
          json: async () => ({
            success: true,
            role: {
              ...found,
              assigned_users: sampleUsers.filter((usr) => usr.role === found?.role_key)
            }
          })
        };
      }
      if (/\/api\/role-master\/\d+$/.test(u) && method === 'PUT') {
        const id = Number(u.split('/').pop());
        roleMasterStore = roleMasterStore.map((r) =>
          r.id === id
            ? {
              ...r,
              role_name: body.role_name ?? r.role_name,
              description: body.description ?? r.description,
              permissions: body.permissions ?? r.permissions,
              permission_count: (body.permissions ?? r.permissions).length,
              is_active: body.is_active ?? r.is_active,
              updated_at: nowIso
            }
            : r
        );
        const updated = roleMasterStore.find((r) => r.id === id);
        return { ok: true, json: async () => ({ success: true, role: updated }) };
      }
      if (u.endsWith('/api/users')) {
        return { ok: true, json: async () => ({ success: true, count: sampleUsers.length, users: sampleUsers }) };
      }
      if (u.includes('/api/audit-logs')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            count: 2,
            total: 2,
            page: 1,
            page_size: 40,
            categories: ['User Management', 'Job Management', 'Security'],
            actions: ['role_changed', 'job_created', 'unauthorized_access_blocked'],
            logs: [
              {
                id: 1,
                audit_uuid: '11111111aaaa',
                category: 'User Management',
                action: 'role_changed',
                entity_type: 'app_user',
                entity_id: '2',
                actor_name: 'John Doe',
                actor_email: 'john.doe@example.com',
                target_email: 'sarah@example.com',
                source: 'User',
                reason: 'Changed role from interviewer to admin',
                details: 'Changed role from interviewer to admin',
                created_at: nowIso,
                created_at_utc: nowIso
              },
              {
                id: 2,
                audit_uuid: '22222222bbbb',
                category: 'Job Management',
                action: 'job_created',
                entity_type: 'job_master',
                entity_id: '1',
                actor_name: 'John Doe',
                actor_email: 'john.doe@example.com',
                target_email: '',
                source: 'User',
                reason: 'Created job master Senior Frontend Engineer',
                details: 'Created job master Senior Frontend Engineer',
                created_at: nowIso,
                created_at_utc: nowIso
              }
            ]
          })
        };
      }
      if (u.endsWith('/api/jobs/latest')) {
        return { ok: true, json: async () => ({ success: true, job: null }) };
      }
      if (u.endsWith('/api/jobs') && method === 'POST') {
        const dup = jobMastersStore.find(
          (j) => (j.job_title || '').trim().toLowerCase() === (body.job_title || '').trim().toLowerCase()
        );
        if (dup) {
          return { ok: false, status: 409, json: async () => ({ detail: `Duplicate job ${dup.job_title}` }) };
        }
        const createdJob = {
          ...body,
          id: nextJobMasterId++,
          usage_count: 0,
          created_at: nowIso,
          updated_at: nowIso
        };
        jobMastersStore.unshift(createdJob);
        return { ok: true, status: 201, json: async () => ({ success: true, job: createdJob }) };
      }
      if (u.endsWith('/api/jobs')) {
        return { ok: true, json: async () => ({ success: true, jobs: jobMastersStore }) };
      }
      if (u.includes('/api/shortlists/bulk') && method === 'POST') {
        const created = [];
        const skipped = [];
        (body.candidate_ids || []).forEach((cid) => {
          const cand = sampleCandidates.find((c) => c.id === Number(cid));
          if (!cand) return;
          const dup = shortlistStore.find(
            (s) => s.candidate_id === cand.id && s.job_id === cand.job_id && !s.is_removed
          );
          if (dup) {
            skipped.push({ candidate_id: cand.id, reason: 'Already shortlisted' });
            return;
          }
          const rec = {
            id: nextShortlistId++,
            candidate_id: cand.id,
            candidate_name: cand.name,
            candidate_email: cand.email,
            job_id: cand.job_id,
            job_master_id: cand.job_master_id,
            job_title: cand.job_title_snapshot,
            fitScore: cand.fitScore,
            fitBand: cand.fitBand,
            experience: cand.experience,
            skills: cand.skills,
            filename: cand.filename,
            status: body.status || 'Shortlisted',
            notes: body.notes || '',
            shortlisted_by: 'user-uuid-1',
            shortlisted_by_name: 'John Doe',
            shortlisted_at: nowIso,
            is_removed: false,
            removal_reason: ''
          };
          shortlistStore.push(rec);
          shortlistHistoryStore.push({
            id: nextHistoryId++,
            shortlist_id: rec.id,
            candidate_id: cand.id,
            job_id: cand.job_id,
            action: 'created',
            from_status: null,
            to_status: rec.status,
            notes: rec.notes,
            reason: '',
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
          created.push(rec);
        });
        return {
          ok: true,
          json: async () => ({
            success: true,
            created_count: created.length,
            skipped_count: skipped.length,
            shortlists: created,
            skipped
          })
        };
      }
      const slStatusMatch = u.match(/\/api\/shortlists\/(\d+)\/status$/);
      if (slStatusMatch && method === 'PATCH') {
        const sid = Number(slStatusMatch[1]);
        const rec = shortlistStore.find((s) => s.id === sid);
        if (rec) {
          const prev = rec.status;
          rec.status = body.status;
          if (typeof body.notes === 'string') rec.notes = body.notes;
          shortlistHistoryStore.push({
            id: nextHistoryId++,
            shortlist_id: rec.id,
            candidate_id: rec.candidate_id,
            job_id: rec.job_id,
            action: 'status_changed',
            from_status: prev,
            to_status: body.status,
            notes: rec.notes,
            reason: body.reason || '',
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, shortlist: rec }) };
      }
      const slNotesMatch = u.match(/\/api\/shortlists\/(\d+)\/notes$/);
      if (slNotesMatch && method === 'PATCH') {
        const sid = Number(slNotesMatch[1]);
        const rec = shortlistStore.find((s) => s.id === sid);
        if (rec) {
          rec.notes = body.notes || '';
          shortlistHistoryStore.push({
            id: nextHistoryId++,
            shortlist_id: rec.id,
            candidate_id: rec.candidate_id,
            job_id: rec.job_id,
            action: 'notes_updated',
            from_status: rec.status,
            to_status: rec.status,
            notes: rec.notes,
            reason: '',
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, shortlist: rec }) };
      }
      const slRemoveMatch = u.match(/\/api\/shortlists\/(\d+)\/remove$/);
      if (slRemoveMatch && method === 'POST') {
        const sid = Number(slRemoveMatch[1]);
        const rec = shortlistStore.find((s) => s.id === sid);
        if (rec) {
          rec.is_removed = true;
          rec.removal_reason = body.reason || '';
          shortlistHistoryStore.push({
            id: nextHistoryId++,
            shortlist_id: rec.id,
            candidate_id: rec.candidate_id,
            job_id: rec.job_id,
            action: 'removed',
            from_status: rec.status,
            to_status: null,
            notes: '',
            reason: rec.removal_reason,
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, shortlist: rec }) };
      }
      if (u.includes('/api/shortlists') && method === 'POST') {
        const cand = sampleCandidates.find((c) => c.id === Number(body.candidate_id));
        const rec = {
          id: nextShortlistId++,
          candidate_id: cand.id,
          candidate_name: cand.name,
          candidate_email: cand.email,
          job_id: cand.job_id,
          job_master_id: cand.job_master_id,
          job_title: cand.job_title_snapshot,
          fitScore: cand.fitScore,
          fitBand: cand.fitBand,
          experience: cand.experience,
          skills: cand.skills,
          filename: cand.filename,
          status: body.status || 'Shortlisted',
          notes: body.notes || '',
          shortlisted_by: 'user-uuid-1',
          shortlisted_by_name: 'John Doe',
          shortlisted_at: nowIso,
          is_removed: false,
          removal_reason: ''
        };
        shortlistStore.push(rec);
        shortlistHistoryStore.push({
          id: nextHistoryId++,
          shortlist_id: rec.id,
          candidate_id: cand.id,
          job_id: cand.job_id,
          action: 'created',
          from_status: null,
          to_status: rec.status,
          notes: rec.notes,
          reason: '',
          changed_by_name: 'John Doe',
          changed_at: nowIso
        });
        return { ok: true, json: async () => ({ success: true, shortlist: rec }) };
      }
      if (u.endsWith('/api/shortlists') && method === 'GET' || (u.includes('/api/shortlists?') && method === 'GET')) {
        const active = shortlistStore.filter((s) => !s.is_removed).map((s) => ({
          ...s,
          interview_process: processStore.find((p) => p.candidate_id === s.candidate_id) || null,
          job_active_workflow: getActiveWorkflowForJobId(s.job_master_id)
        }));
        const jobsMap = {};
        active.forEach((s) => {
          if (s.job_title && !jobsMap[s.job_title]) {
            jobsMap[s.job_title] = { job_id: s.job_id, job_master_id: s.job_master_id, job_title: s.job_title };
          }
        });
        return {
          ok: true,
          json: async () => ({
            success: true,
            count: active.length,
            summary: buildShortlistSummary(),
            jobs: Object.values(jobsMap),
            shortlists: active
          })
        };
      }
      if (u.includes('/api/workflows/metadata')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            interview_types: [
              'HR Screening',
              'Technical Interview',
              'Coding / Practical Assessment',
              'Technical Manager Round',
              'Project / Domain Discussion',
              'Final Management Round',
              'Custom Round'
            ],
            decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
          })
        };
      }
      if (u.includes('/api/workflows/preview') && method === 'POST') {
        const jm = jobMastersStore.find((m) => Number(m.id) === Number(body.job_master_id));
        const rds = (body.rounds || []).map((r, i) => ({ ...r, sequence_order: i + 1 }));
        return {
          ok: true,
          json: async () => ({
            success: true,
            preview: {
              workflow_name: body.name,
              description: body.description || '',
              job_master_id: body.job_master_id || null,
              job_title: jm ? jm.job_title : 'Unassigned',
              total_rounds: rds.length,
              total_duration_minutes: rds.reduce((s, r) => s + Number(r.duration_minutes || 45), 0),
              rounds: rds
            }
          })
        };
      }
      const wfDupMatch = u.match(/\/api\/workflows\/(\d+)\/duplicate$/);
      if (wfDupMatch && method === 'POST') {
        const src = workflowStore.find((w) => w.id === Number(wfDupMatch[1]));
        const copy = {
          ...src,
          id: nextWorkflowId++,
          name: body.name || `${src.name} (Copy)`,
          status: 'inactive',
          current_version_number: 1,
          created_at: nowIso,
          updated_at: nowIso,
          versions: [
            {
              id: nextWorkflowId * 10,
              version_number: 1,
              name: body.name || `${src.name} (Copy)`,
              change_note: 'Duplicated workflow',
              round_count: src.round_count,
              candidate_count: 0,
              created_by_name: 'John Doe',
              created_at: nowIso
            }
          ]
        };
        workflowStore.push(copy);
        return { ok: true, json: async () => ({ success: true, workflow: copy }) };
      }
      const wfDeactMatch = u.match(/\/api\/workflows\/(\d+)\/deactivate$/);
      if (wfDeactMatch && method === 'POST') {
        const wf = workflowStore.find((w) => w.id === Number(wfDeactMatch[1]));
        if (wf) wf.status = 'inactive';
        return { ok: true, json: async () => ({ success: true, workflow: wf }) };
      }
      const wfActMatch = u.match(/\/api\/workflows\/(\d+)\/activate$/);
      if (wfActMatch && method === 'POST') {
        const wf = workflowStore.find((w) => w.id === Number(wfActMatch[1]));
        if (wf) {
          const conflict = workflowStore.find(
            (w) => w.status === 'active' && w.id !== wf.id && Number(w.job_master_id) === Number(wf.job_master_id)
          );
          if (conflict && !body.replace_existing) {
            return {
              ok: false,
              status: 409,
              json: async () => ({ detail: `Job already has active workflow '${conflict.name}'.` })
            };
          }
          if (conflict) conflict.status = 'inactive';
          wf.status = 'active';
        }
        return { ok: true, json: async () => ({ success: true, workflow: wf }) };
      }
      const wfIdMatch = u.match(/\/api\/workflows\/(\d+)$/);
      if (wfIdMatch && method === 'GET') {
        const wf = workflowStore.find((w) => w.id === Number(wfIdMatch[1]));
        return { ok: true, json: async () => ({ success: true, workflow: wf }) };
      }
      if (wfIdMatch && method === 'PUT') {
        const wf = workflowStore.find((w) => w.id === Number(wfIdMatch[1]));
        if (wf) {
          const jm = [master1, master2].find((m) => Number(m.id) === Number(body.job_master_id));
          wf.name = body.name;
          wf.description = body.description || '';
          wf.job_master_id = body.job_master_id || null;
          wf.job_title = jm ? jm.job_title : 'Unassigned';
          wf.status = body.status || wf.status;
          wf.current_version_number += 1;
          wf.rounds = (body.rounds || []).map((r, i) => ({ ...r, id: i + 100, sequence_order: i + 1 }));
          wf.round_count = wf.rounds.length;
          wf.total_duration_minutes = wf.rounds.reduce((s, r) => s + Number(r.duration_minutes || 45), 0);
          wf.updated_at = nowIso;
          wf.versions = [
            {
              id: wf.id * 10 + wf.current_version_number,
              version_number: wf.current_version_number,
              name: wf.name,
              change_note: body.change_note || `Updated to v${wf.current_version_number}`,
              round_count: wf.round_count,
              candidate_count: 0,
              created_by_name: 'John Doe',
              created_at: nowIso
            },
            ...(wf.versions || [])
          ];
        }
        return { ok: true, json: async () => ({ success: true, workflow: wf }) };
      }
      if ((u.endsWith('/api/workflows') || u.includes('/api/workflows?')) && method === 'GET') {
        return { ok: true, json: async () => ({ success: true, count: workflowStore.length, workflows: workflowStore }) };
      }
      if (u.endsWith('/api/workflows') && method === 'POST') {
        const jm = jobMastersStore.find((m) => Number(m.id) === Number(body.job_master_id));
        if (body.status === 'active' && body.job_master_id) {
          const conflict = getActiveWorkflowForJobId(body.job_master_id);
          if (conflict && !body.replace_existing) {
            return {
              ok: false,
              status: 409,
              json: async () => ({ detail: `Job already has active workflow '${conflict.name}'.` })
            };
          }
          if (conflict) conflict.status = 'inactive';
        }
        const rds = (body.rounds || []).map((r, i) => ({ ...r, id: nextWorkflowId * 10 + i + 1, sequence_order: i + 1 }));
        const wf = {
          id: nextWorkflowId++,
          name: body.name,
          description: body.description || '',
          job_master_id: body.job_master_id || null,
          job_title: jm ? jm.job_title : 'Unassigned',
          status: body.status || 'inactive',
          current_version_id: nextWorkflowId * 100,
          current_version_number: 1,
          round_count: rds.length,
          total_duration_minutes: rds.reduce((s, r) => s + Number(r.duration_minutes || 45), 0),
          active_process_count: 0,
          rounds: rds,
          created_by_name: 'John Doe',
          created_at: nowIso,
          updated_at: nowIso,
          versions: [
            {
              id: nextWorkflowId * 100,
              version_number: 1,
              name: body.name,
              change_note: 'Initial workflow configuration',
              round_count: rds.length,
              candidate_count: 0,
              created_by_name: 'John Doe',
              created_at: nowIso
            }
          ]
        };
        workflowStore.push(wf);
        return { ok: true, json: async () => ({ success: true, workflow: wf }) };
      }
      const jobWfMatch = u.match(/\/api\/jobs\/(\d+)\/workflow$/);
      if (jobWfMatch && method === 'GET') {
        const jmId = Number(jobWfMatch[1]);
        return {
          ok: true,
          json: async () => ({
            success: true,
            job_master_id: jmId,
            active_workflow: getActiveWorkflowForJobId(jmId),
            workflows: workflowStore.filter((w) => Number(w.job_master_id) === jmId)
          })
        };
      }
      const candProcMatch = u.match(/\/api\/candidates\/(\d+)\/interview-process$/);
      if (candProcMatch && method === 'GET') {
        const cid = Number(candProcMatch[1]);
        const cand = sampleCandidates.find((c) => c.id === cid);
        const proc = processStore.find((p) => p.candidate_id === cid) || null;
        return {
          ok: true,
          json: async () => ({
            success: true,
            process: proc,
            available_workflow:
              activeBackendRole === ROLES.INTERVIEWER
                ? undefined
                : getActiveWorkflowForJobId(cand?.job_master_id)
          })
        };
      }
      if (candProcMatch && method === 'POST') {
        const cid = Number(candProcMatch[1]);
        const cand = sampleCandidates.find((c) => c.id === cid);
        const wf = getActiveWorkflowForJobId(cand?.job_master_id);
        const proc = {
          id: nextProcessId++,
          candidate_id: cid,
          shortlist_id: body.shortlist_id || null,
          job_id: cand.job_id,
          job_master_id: cand.job_master_id,
          workflow_id: wf.id,
          workflow_version_number: wf.current_version_number,
          latest_workflow_version_number: wf.current_version_number,
          workflow_name_snapshot: wf.name,
          status: 'Initialized',
          notes: body.notes || '',
          initiated_by_name: 'John Doe',
          initiated_at: nowIso,
          rounds: [...wf.rounds],
          round_count: wf.rounds.length
        };
        processStore.push(proc);
        wf.rounds.forEach((wr, idx) => {
          roundInstanceStore.push({
            id: nextRoundInstanceId++,
            process_id: proc.id,
            candidate_id: cand.id,
            candidate_name: cand.name,
            candidate_email: cand.email,
            job_id: cand.job_id,
            job_master_id: cand.job_master_id,
            job_title: cand.job_title_snapshot,
            job_description: cand.job_description_snapshot,
            workflow_id: wf.id,
            workflow_name: wf.name,
            workflow_version_number: wf.current_version_number,
            sequence_order: wr.sequence_order || idx + 1,
            round_name: wr.round_name,
            interview_type: wr.interview_type,
            round_description: wr.description || '',
            allow_multiple_interviewers: Boolean(wr.allow_multiple_interviewers),
            default_duration_minutes: wr.duration_minutes || 45,
            duration_minutes: wr.duration_minutes || 45,
            min_passing_criteria: wr.min_passing_criteria || '',
            interviewer_instructions: wr.interviewer_instructions || 'Assess system skills.',
            status: 'Not Assigned',
            interviewers: [],
            interview_date: null,
            start_time: null,
            end_time: null,
            timezone: 'Asia/Kolkata',
            interview_mode: null,
            meeting_location: '',
            additional_instructions: '',
            cancellation_reason: '',
            fitScore: cand.fitScore,
            fitBand: cand.fitBand,
            candidateSummary: cand.summary,
            candidateExperience: cand.experience
          });
        });
        const sl = shortlistStore.find((s) => s.candidate_id === cid && !s.is_removed);
        if (sl) sl.status = 'Moved to Interview';
        return { ok: true, json: async () => ({ success: true, process: proc }) };
      }
      if (u.endsWith('/api/interviewers')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            interviewers: sampleUsers.map((usr) => ({
              app_user_id: usr.id,
              user_id: usr.supabase_user_id,
              full_name: usr.full_name,
              email: usr.email,
              role: usr.role
            }))
          })
        };
      }
      if (u.includes('/api/interviews/assignment-options')) {
        const jmMatch = u.match(/job_master_id=(\d+)/);
        const selJmId = jmMatch ? Number(jmMatch[1]) : null;
        const selJob = selJmId ? jobMastersStore.find((j) => Number(j.id) === selJmId) || null : null;
        const candsForJob = selJob
          ? sampleCandidates.filter((c) => Number(c.job_master_id) === Number(selJob.id) || (c.job_title_snapshot || '').toLowerCase() === (selJob.job_title || '').toLowerCase())
          : [];
        const wfsForJob = selJob ? workflowStore.filter((w) => Number(w.job_master_id) === Number(selJob.id)) : [];
        const ivs = sampleUsers.filter((usr) => usr.status === 'active');
        const missing = [];
        if (selJob && candsForJob.length === 0) missing.push(`No candidates are associated with '${selJob.job_title}' yet.`);
        if (selJob && !wfsForJob.some((w) => w.status === 'active')) missing.push(`No active saved interview workflow exists for '${selJob.job_title}'.`);
        if (selJob && ivs.length === 0) missing.push('No authorized active interviewers found.');
        return {
          ok: true,
          json: async () => ({
            success: true,
            jobs: jobMastersStore,
            selected_job: selJob,
            candidates: candsForJob,
            workflows: wfsForJob,
            interviewers: ivs.map((usr) => ({ app_user_id: usr.id, user_id: usr.supabase_user_id, full_name: usr.full_name, email: usr.email, role: usr.role })),
            missing
          })
        };
      }
      if (u.endsWith('/api/interviews/assignments') && method === 'POST') {
        const selJob = jobMastersStore.find((j) => Number(j.id) === Number(body.job_master_id));
        const cand = sampleCandidates.find((c) => Number(c.id) === Number(body.candidate_id));
        const wf = workflowStore.find((w) => Number(w.id) === Number(body.workflow_id));
        const rd = (wf?.rounds || []).find((r) => Number(r.sequence_order) === Number(body.sequence_order));
        const iv = sampleUsers.find((usr) => (body.interviewer_user_ids || []).includes(usr.supabase_user_id));
        const newProcId = nextProcessId++;
        processStore.push({
          id: newProcId,
          candidate_id: cand.id,
          job_master_id: selJob.id,
          workflow_id: wf.id,
          workflow_name_snapshot: wf.name,
          workflow_version_number: wf.current_version_number || 1,
          status: 'In Progress',
          total_rounds: (wf.rounds || []).length
        });
        const newRound = {
          id: nextRoundInstanceId++,
          process_id: newProcId,
          candidate_id: cand.id,
          candidate_name: cand.name,
          job_master_id: selJob.id,
          job_title: selJob.job_title,
          sequence_order: Number(body.sequence_order),
          round_name: rd?.round_name || 'Round 1',
          interview_type: rd?.interview_type || 'HR Screening',
          status: 'Scheduled',
          interview_date: body.interview_date,
          start_time: body.start_time,
          interview_mode: body.interview_mode,
          meeting_location: body.meeting_location,
          interviewers: iv ? [{ interviewer_user_id: iv.supabase_user_id, interviewer_name: iv.full_name }] : []
        };
        roundInstanceStore.push(newRound);
        return { ok: true, status: 201, json: async () => ({ success: true, round: newRound }) };
      }
      if (u.includes('/api/interviews/assignments')) {
        const procsWithRounds = processStore.map((p) => {
          const cand = sampleCandidates.find((c) => c.id === p.candidate_id);
          const pRounds = roundInstanceStore.filter((r) => r.process_id === p.id);
          return {
            ...p,
            candidate_name: cand?.name || 'Candidate',
            candidate_email: cand?.email || '',
            job_title: cand?.job_title_snapshot || '',
            rounds: pRounds
          };
        });
        const jobTitles = Array.from(new Set(roundInstanceStore.map((r) => r.job_title).filter(Boolean)));
        const roundNames = Array.from(new Set(roundInstanceStore.map((r) => r.round_name).filter(Boolean)));
        return {
          ok: true,
          json: async () => ({
            success: true,
            processes: procsWithRounds,
            rounds: roundInstanceStore,
            summary: {
              total_processes: processStore.length,
              total_rounds: roundInstanceStore.length,
              not_assigned: roundInstanceStore.filter((r) => r.status === 'Not Assigned').length,
              assigned: roundInstanceStore.filter((r) => r.status === 'Assigned').length,
              scheduled: roundInstanceStore.filter((r) => r.status === 'Scheduled' || r.status === 'Rescheduled').length,
              completed: roundInstanceStore.filter((r) => r.status === 'Completed').length,
              cancelled: roundInstanceStore.filter((r) => r.status === 'Cancelled').length
            },
            filter_options: { job_titles: jobTitles, round_names: roundNames }
          })
        };
      }
      const roundAssignMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/assign$/);
      if (roundAssignMatch && method === 'POST') {
        const rid = Number(roundAssignMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid);
        if (r) {
          const prevIvs = [...r.interviewers];
          r.interviewers = (body.interviewer_user_ids || []).map((ivUid) => {
            const usr = sampleUsers.find((su) => su.supabase_user_id === ivUid) || sampleUsers[0];
            return {
              interviewer_user_id: usr.supabase_user_id,
              interviewer_name: usr.full_name,
              interviewer_email: usr.email
            };
          });
          const prevStatus = r.status;
          if (r.status === 'Not Assigned') r.status = 'Assigned';
          roundHistoryStore.unshift({
            id: nextHistoryId++,
            interview_round_id: rid,
            action: prevIvs.length ? 'interviewer_changed' : 'assigned',
            previous_status: prevStatus,
            new_status: r.status,
            reason: body.reason || '',
            details: `Assigned interviewer(s): ${r.interviewers.map((x) => x.interviewer_name).join(', ')}`,
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
          notificationStore.unshift({
            id: nextNotifId++,
            event_type: prevIvs.length ? 'interviewer_changed' : 'new_assignment',
            title: `Interview Assigned: ${r.candidate_name}`,
            message: `${r.round_name} assigned to ${r.interviewers.map((x) => x.interviewer_name).join(', ')}`,
            is_read: false,
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, round: r }) };
      }
      const roundCheckMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/check-conflicts$/);
      if (roundCheckMatch && method === 'POST') {
        const rid = Number(roundCheckMatch[1]);
        const target = roundInstanceStore.find((item) => item.id === rid);
        const ivIds = new Set((target?.interviewers || []).map((iv) => iv.interviewer_user_id));
        const clash = roundInstanceStore.find(
          (other) =>
            other.id !== rid &&
            (other.status === 'Scheduled' || other.status === 'Rescheduled') &&
            other.interview_date === body.interview_date &&
            other.start_time === body.start_time &&
            ((other.interviewers || []).some((iv) => ivIds.has(iv.interviewer_user_id)) ||
              other.candidate_id === target?.candidate_id)
        );
        return {
          ok: true,
          json: async () => ({
            success: true,
            has_conflicts: Boolean(clash),
            interviewer_conflicts: clash ? [clash] : [],
            candidate_conflicts: [],
            messages: clash
              ? [`Interviewer conflict: overlaps ${clash.round_name} for ${clash.candidate_name}`]
              : []
          })
        };
      }
      const roundSchedMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/(schedule|reschedule)$/);
      if (roundSchedMatch && method === 'POST') {
        const rid = Number(roundSchedMatch[1]);
        const op = roundSchedMatch[2];
        const r = roundInstanceStore.find((item) => item.id === rid);
        if (r) {
          const prevStatus = r.status;
          const prevDate = r.interview_date;
          const prevStart = r.start_time;
          const prevTz = r.timezone;
          r.status = op === 'reschedule' ? 'Rescheduled' : 'Scheduled';
          r.interview_date = body.interview_date;
          r.start_time = body.start_time;
          r.duration_minutes = body.duration_minutes || r.duration_minutes;
          r.end_time = body.end_time || '10:30';
          r.timezone = body.timezone || 'Asia/Kolkata';
          r.interview_mode = body.interview_mode || r.interview_mode || 'Online';
          r.meeting_location = body.meeting_location || r.meeting_location;
          r.additional_instructions = body.additional_instructions || r.additional_instructions || '';
          roundHistoryStore.unshift({
            id: nextHistoryId++,
            interview_round_id: rid,
            action: op === 'reschedule' ? 'rescheduled' : 'scheduled',
            previous_status: prevStatus,
            new_status: r.status,
            previous_date: prevDate,
            previous_start_time: prevStart,
            previous_timezone: prevTz,
            new_date: r.interview_date,
            new_start_time: r.start_time,
            new_end_time: r.end_time,
            new_timezone: r.timezone,
            reason: body.reason || '',
            details: `${op === 'reschedule' ? 'Rescheduled' : 'Scheduled'} ${r.round_name} on ${r.interview_date} ${r.start_time}`,
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
          notificationStore.unshift({
            id: nextNotifId++,
            event_type: op === 'reschedule' ? 'interview_rescheduled' : 'interview_scheduled',
            title: `Interview ${op === 'reschedule' ? 'Rescheduled' : 'Scheduled'}: ${r.candidate_name}`,
            message: `${r.round_name} set for ${r.interview_date} ${r.start_time} (${r.timezone})`,
            is_read: false,
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, round: r }) };
      }
      const roundCancelMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/cancel$/);
      if (roundCancelMatch && method === 'POST') {
        const rid = Number(roundCancelMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid);
        if (r) {
          const prevStatus = r.status;
          r.status = 'Cancelled';
          r.cancellation_reason = body.reason || '';
          roundHistoryStore.unshift({
            id: nextHistoryId++,
            interview_round_id: rid,
            action: 'cancelled',
            previous_status: prevStatus,
            new_status: 'Cancelled',
            reason: r.cancellation_reason,
            details: `Interview cancelled. Reason: ${r.cancellation_reason}`,
            changed_by_name: 'John Doe',
            changed_at: nowIso
          });
          notificationStore.unshift({
            id: nextNotifId++,
            event_type: 'interview_cancelled',
            title: `Interview Cancelled: ${r.candidate_name}`,
            message: `${r.round_name} cancelled. Reason: ${r.cancellation_reason}`,
            is_read: false,
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, round: r }) };
      }
      const roundPrepMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/preparation-notes$/);
      if (roundPrepMatch) {
        const rid = Number(roundPrepMatch[1]);
        const key = `${rid}:user-uuid-1`;
        if (method === 'PUT') {
          prepNotesStore[key] = {
            interview_round_id: rid,
            candidate_id: 101,
            author_user_id: 'user-uuid-1',
            notes: body.notes || '',
            conduct_data: body.conduct_data || prepNotesStore[key]?.conduct_data || { questions: [], conduct_notes: {} },
            updated_at: nowIso
          };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            note: prepNotesStore[key] || {
              interview_round_id: rid,
              candidate_id: 101,
              author_user_id: 'user-uuid-1',
              notes: '',
              conduct_data: { questions: [], conduct_notes: {} },
              updated_at: null
            }
          })
        };
      }
      const roundStartMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/start$/);
      if (roundStartMatch && method === 'POST') {
        const rid = Number(roundStartMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid);
        if (r) {
          const prevStatus = r.status;
          r.status = 'In Progress';
          r.started_at = nowIso;
          roundHistoryStore.unshift({
            id: nextHistoryId++,
            interview_round_id: rid,
            action: 'started',
            previous_status: prevStatus,
            new_status: 'In Progress',
            reason: '',
            details: 'Interview started',
            changed_by_name: 'John Doe',
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, round: r }) };
      }
      const roundLifecycleMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/lifecycle$/);
      if (roundLifecycleMatch && method === 'PATCH') {
        const rid = Number(roundLifecycleMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid);
        if (r) {
          const prevStatus = r.status;
          r.status = body.status || 'Completed';
          if (r.status === 'Completed') r.completed_at = nowIso;
          roundHistoryStore.unshift({
            id: nextHistoryId++,
            interview_round_id: rid,
            action: r.status === 'Completed' ? 'completed' : 'started',
            previous_status: prevStatus,
            new_status: r.status,
            reason: body.reason || '',
            details: `Interview ${r.status}`,
            changed_by_name: 'John Doe',
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, round: r }) };
      }
      const roundDetailMatch = u.match(/\/api\/interviews\/rounds\/(\d+)$/);
      if (roundDetailMatch && method === 'GET') {
        const rid = Number(roundDetailMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid);
        const prep = prepNotesStore[`${rid}:user-uuid-1`];
        const roundFbEntry = feedbackStore.find((f) => f.interview_round_id === r?.id && f.interviewer_user_id === 'user-uuid-1');
        return {
          ok: true,
          json: async () => ({
            success: true,
            round: r
              ? {
                ...r,
                my_feedback_id: roundFbEntry ? roundFbEntry.id : null,
                my_feedback_status: roundFbEntry ? roundFbEntry.status : 'Pending',
                job_department: 'Engineering',
                job_overview: 'Build React and Python services.',
                job_min_experience: 4,
                job_max_experience: 8,
                job_required_skills: ['React', 'Python'],
                job_preferred_skills: ['Playwright'],
                decision_options: ['Pass', 'Hold', 'Fail'],
                min_passing_criteria: 'Clean state architecture & debugging depth',
                fitScore: 86,
                fitBand: 'High Fit',
                candidateRole: 'Frontend Engineer',
                candidateSkills: ['React', 'Playwright'],
                candidateExperience: '5 years',
                candidateStrengths: ['Strong Playwright scripting'],
                candidateGaps: ['Limited CI setup'],
                candidateSuggestedQuestions: ['Walk through your test framework design.'],
                previous_round_feedback: [
                  {
                    interview_round_id: Math.max(1, rid - 1),
                    round_name: 'Initial Screening',
                    interview_type: 'HR Screening',
                    interviewer_name: 'HR Admin',
                    decision: 'Pass',
                    overall_rating: 4,
                    key_strengths: 'Clear communication',
                    areas_of_improvement: 'Verify React rendering optimization depth',
                    concerns_risks: '',
                    questions_asked: '1. Walk through your career trajectory so far.'
                  }
                ],
                my_preparation_notes: prep ? prep.notes : '',
                my_conduct_data: prep && prep.conduct_data ? prep.conduct_data : { questions: [], conduct_notes: {} },
                my_preparation_notes_updated_at: prep ? prep.updated_at : null,
                has_preparation_notes: Boolean(prep && (prep.notes || (prep.conduct_data?.questions || []).length > 0)),
                history: roundHistoryStore.filter((h) => h.interview_round_id === rid)
              }
              : null
          })
        };
      }
      if (u.includes('/api/evaluation-criteria')) {
        if (method === 'POST') {
          const item = { id: criteriaStore.length + 1, ...body, is_active: true };
          criteriaStore.push(item);
          return { ok: true, json: async () => ({ success: true, criterion: item }) };
        }
        return { ok: true, json: async () => ({ success: true, criteria: criteriaStore }) };
      }
      const roundFbCtxMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/feedback$/);
      if (roundFbCtxMatch && method === 'GET') {
        const rid = Number(roundFbCtxMatch[1]);
        const r = roundInstanceStore.find((item) => item.id === rid) || roundInstanceStore[0];
        const myFb = feedbackStore.find(
          (f) => f.interview_round_id === rid && f.interviewer_user_id === 'user-uuid-1'
        );
        return {
          ok: true,
          json: async () => ({
            success: true,
            round: r,
            categories: [
              { category_key: 'technical_rating', label: 'Technical / Role-Specific', evaluation_mode: 'numeric_rating', weight: 25 },
              { category_key: 'problem_solving_rating', label: 'Problem-Solving', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'experience_rating', label: 'Relevant Experience', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'communication_rating', label: 'Communication', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'professionalism_rating', label: 'Professionalism', evaluation_mode: 'numeric_rating', weight: 15 }
            ],
            dynamic_skills: [
              { skill_name: 'React', category: 'required' },
              { skill_name: 'JavaScript', category: 'required' }
            ],
            my_feedback: myFb
              ? { ...myFb, revisions: feedbackRevStore.filter((rv) => rv.feedback_id === myFb.id) }
              : null,
            all_feedbacks: feedbackStore.filter((f) => f.interview_round_id === rid),
            submission_progress: { expected_count: 1, submitted_count: myFb ? 1 : 0 }
          })
        };
      }
      const roundFbActionMatch = u.match(/\/api\/interviews\/rounds\/(\d+)\/feedback\/(draft|submit)$/);
      if (roundFbActionMatch) {
        const rid = Number(roundFbActionMatch[1]);
        const actionType = roundFbActionMatch[2];
        const r = roundInstanceStore.find((item) => item.id === rid) || roundInstanceStore[0];
        let fb = feedbackStore.find(
          (f) => f.interview_round_id === rid && f.interviewer_user_id === 'user-uuid-1'
        );
        const nextStatus =
          actionType === 'draft'
            ? fb?.status === 'Revision Requested'
              ? 'Revision Requested'
              : 'Draft'
            : fb?.status === 'Revision Requested'
              ? 'Resubmitted'
              : 'Submitted';
        if (!fb) {
          fb = {
            id: nextFeedbackId++,
            interview_round_id: rid,
            candidate_id: r?.candidate_id || 101,
            interviewer_user_id: 'user-uuid-1',
            interviewer_name: 'John Doe',
            interviewer_email: 'john.doe@example.com',
            ...body,
            status: nextStatus,
            submitted_at: nextStatus === 'Draft' ? null : nowIso
          };
          feedbackStore.push(fb);
        } else {
          Object.assign(fb, body, {
            status: nextStatus,
            submitted_at: fb.submitted_at || (nextStatus === 'Draft' ? null : nowIso)
          });
        }
        feedbackRevStore.unshift({
          id: nextHistoryId++,
          feedback_id: fb.id,
          action: actionType === 'draft' ? 'draft_saved' : nextStatus === 'Resubmitted' ? 'resubmitted' : 'submitted',
          actor_name: 'John Doe',
          new_snapshot: { decision: fb.decision },
          created_at: nowIso
        });
        if (actionType === 'submit') {
          fb.approval_status = 'Pending Approval';
          if (r) {
            r.approval_status = 'Pending Approval';
            r.progression_status = 'Locked';
          }
          if (!approvalAssignmentsStore.some((a) => a.feedback_id === fb.id)) {
            approvalAssignmentsStore.push({
              id: nextHistoryId++,
              feedback_id: fb.id,
              approver_user_id: 'user-uuid-1',
              approver_name: 'John Doe',
              approver_email: 'john.doe@example.com',
              approver_role: 'admin',
              sequence_order: 1,
              assignment_status: 'Pending'
            });
          } else {
            approvalAssignmentsStore.forEach((a) => {
              if (a.feedback_id === fb.id) a.assignment_status = 'Pending';
            });
          }
          approvalHistoryStore.unshift({
            id: nextHistoryId++,
            feedback_id: fb.id,
            action: 'approval_initiated',
            previous_status: '',
            new_status: 'Pending Approval',
            approver_name: 'John Doe',
            details: 'Feedback routed to approval.',
            created_at: nowIso
          });
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            round: r,
            categories: [
              { category_key: 'technical_rating', label: 'Technical / Role-Specific', evaluation_mode: 'numeric_rating', weight: 25 },
              { category_key: 'problem_solving_rating', label: 'Problem-Solving', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'experience_rating', label: 'Relevant Experience', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'communication_rating', label: 'Communication', evaluation_mode: 'numeric_rating', weight: 20 },
              { category_key: 'professionalism_rating', label: 'Professionalism', evaluation_mode: 'numeric_rating', weight: 15 }
            ],
            dynamic_skills: [
              { skill_name: 'React', category: 'required' },
              { skill_name: 'JavaScript', category: 'required' }
            ],
            my_feedback: { ...fb, revisions: feedbackRevStore.filter((rv) => rv.feedback_id === fb.id) }
          })
        };
      }
      if (u.includes('/api/feedback/review')) {
        const list = roundInstanceStore.map((r) => {
          const panel = (r.interviewers || []).map((iv) => {
            const fb = feedbackStore.find(
              (f) => f.interview_round_id === r.id && f.interviewer_user_id === iv.interviewer_user_id
            );
            return {
              ...iv,
              feedback: fb ? { ...fb, revisions: feedbackRevStore.filter((rv) => rv.feedback_id === fb.id) } : null,
              feedback_status: fb ? fb.status : 'Pending',
              overall_rating: fb?.overall_rating ?? null,
              calculated_score: fb?.calculated_score ?? null,
              decision: fb?.decision || '',
              submitted_at: fb?.submitted_at || null
            };
          });
          const distinctDecs = Array.from(new Set(panel.map((p) => p.decision).filter(Boolean)));
          return {
            ...r,
            panel_entries: panel,
            submitted_count: panel.filter((p) => ['Submitted', 'Resubmitted'].includes(p.feedback_status)).length,
            expected_count: panel.length,
            pending_count: panel.filter((p) => ['Pending', 'Draft'].includes(p.feedback_status)).length,
            revision_requested_count: panel.filter((p) => p.feedback_status === 'Revision Requested').length,
            distinct_decisions: distinctDecs,
            has_conflicting_decisions: distinctDecs.length > 1,
            is_incomplete: panel.some((p) => ['Pending', 'Draft'].includes(p.feedback_status)),
            hr_review_status: panel.some((p) => p.feedback_status === 'Revision Requested')
              ? 'Revision Requested'
              : distinctDecs.length > 1
                ? 'Conflict Flagged'
                : 'Submitted'
          };
        });
        return {
          ok: true,
          json: async () => ({
            success: true,
            rounds: list,
            summary: {
              total_rounds: list.length,
              total_expected_feedback: list.reduce((a, b) => a + b.expected_count, 0),
              submitted_count: list.reduce((a, b) => a + b.submitted_count, 0),
              pending_count: list.reduce((a, b) => a + b.pending_count, 0),
              conflict_rounds: list.filter((x) => x.has_conflicting_decisions).length,
              revision_requested_count: list.reduce((a, b) => a + b.revision_requested_count, 0)
            },
            job_titles: Array.from(new Set(list.map((x) => x.job_title).filter(Boolean))),
            round_names: Array.from(new Set(list.map((x) => x.round_name).filter(Boolean))),
            interviewers: [{ user_id: 'user-uuid-1', name: 'John Doe' }]
          })
        };
      }
      const reqRevMatch = u.match(/\/api\/feedback\/(\d+)\/request-revision$/);
      if (reqRevMatch && method === 'POST') {
        const fid = Number(reqRevMatch[1]);
        const target = feedbackStore.find((f) => f.id === fid);
        if (target) {
          target.status = 'Revision Requested';
          target.revision_reason = body.reason || '';
          feedbackRevStore.unshift({
            id: nextHistoryId++,
            feedback_id: fid,
            action: 'revision_requested',
            reason: body.reason || '',
            actor_name: 'John Doe',
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, feedback: target }) };
      }
      if (u.includes('/api/approvals/approvers')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            approvers: sampleUsers.map((su) => ({
              id: su.id,
              user_id: su.supabase_user_id,
              full_name: su.full_name,
              email: su.email,
              role: su.role,
              has_approve_permission: true
            }))
          })
        };
      }
      const progMatch = u.match(/\/api\/approvals\/rounds\/(\d+)\/progress$/);
      if (progMatch && method === 'POST') {
        const rid = Number(progMatch[1]);
        const rd = roundInstanceStore.find((item) => item.id === rid);
        if (rd) rd.progression_status = 'Ready for Next Round';
        return {
          ok: true,
          json: async () => ({
            success: true,
            progressed: true,
            status: 'Ready for Next Round',
            next_round: null
          })
        };
      }
      const buildApprovalItem = (fb) => {
        const rd = roundInstanceStore.find((r) => r.id === fb.interview_round_id) || roundInstanceStore[0];
        const cand = sampleCandidates.find((c) => c.id === fb.candidate_id) || sampleCandidates[0];
        const assigns = approvalAssignmentsStore.filter((a) => a.feedback_id === fb.id);
        const approvedCnt = assigns.filter((a) => a.assignment_status === 'Approved').length;
        const appStatus = fb.approval_status || 'Pending Approval';
        return {
          feedback_id: fb.id,
          interview_round_id: fb.interview_round_id,
          process_id: 800,
          candidate_id: fb.candidate_id,
          candidate_name: cand?.name || 'Alice Tester',
          candidate_email: cand?.email || 'alice@example.com',
          job_id: 1,
          job_master_id: 1,
          job_title: rd?.job_title || 'Senior Frontend Engineer',
          round_name: rd?.round_name || 'Technical Round',
          interview_type: rd?.interview_type || 'Technical Interview',
          interview_date: rd?.interview_date || nowIso.slice(0, 10),
          round_status: rd?.status || 'Scheduled',
          progression_status: rd?.progression_status || 'Locked',
          has_conflicting_decisions: false,
          interviewer_user_id: fb.interviewer_user_id,
          interviewer_name: fb.interviewer_name,
          interviewer_email: fb.interviewer_email,
          feedback_status: fb.status,
          overall_rating: fb.overall_rating,
          decision: fb.decision || '',
          recommended_next_steps: fb.recommended_next_steps || '',
          approval_status: appStatus,
          hold_reason: fb.hold_reason || '',
          submitted_at: fb.submitted_at,
          updated_at: nowIso,
          rule: { approval_required: true, approval_mode: 'parallel', approval_requirement: 'all', quorum_count: 1 },
          assignments: assigns,
          progress: {
            completed_count: approvedCnt,
            required_count: Math.max(1, assigns.length),
            pending_approvers: assigns.filter((a) => a.assignment_status === 'Pending').map((a) => a.approver_name),
            progress_label:
              appStatus === 'Approved'
                ? 'All required approvals completed (1 of 1)'
                : `${approvedCnt} of ${Math.max(1, assigns.length)} approvals completed`
          },
          pending_approver_names: assigns.filter((a) => a.assignment_status === 'Pending').map((a) => a.approver_name),
          can_take_action: appStatus === 'Pending Approval' || appStatus === 'In Review',
          can_resume: appStatus === 'On Hold' || appStatus === 'Rejected',
          is_my_pending: appStatus === 'Pending Approval',
          candidate: {
            id: cand?.id || 101,
            name: cand?.name || 'Alice Tester',
            fitScore: cand?.fitScore || 86,
            fitBand: cand?.fitBand || 'High Fit'
          },
          round_interviewers: rd?.interviewers || [],
          feedback: fb,
          peer_feedbacks: [fb],
          approval_history: approvalHistoryStore.filter((h) => h.feedback_id === fb.id)
        };
      };
      const appActMatch = u.match(/\/api\/approvals\/(\d+)\/(approve|reject|request-changes|hold|resume|assign-approvers)$/);
      if (appActMatch && method === 'POST') {
        const fid = Number(appActMatch[1]);
        const op = appActMatch[2];
        const fb = feedbackStore.find((f) => f.id === fid);
        const rd = fb ? roundInstanceStore.find((r) => r.id === fb.interview_round_id) : null;
        if (fb) {
          const prevSt = fb.approval_status || 'Pending Approval';
          if (op === 'approve') {
            fb.approval_status = 'Approved';
            approvalAssignmentsStore.forEach((a) => {
              if (a.feedback_id === fid) a.assignment_status = 'Approved';
            });
            if (rd) {
              rd.approval_status = 'Approved';
              rd.progression_status = fb.decision === 'Pass' ? 'Ready for Next Round' : 'HR Review Required';
            }
          } else if (op === 'reject') {
            fb.approval_status = 'Rejected';
            if (rd) {
              rd.approval_status = 'Rejected';
              rd.progression_status = 'HR Review Required';
            }
          } else if (op === 'request-changes') {
            fb.approval_status = 'Changes Requested';
            fb.status = 'Revision Requested';
            if (rd) rd.approval_status = 'Changes Requested';
          } else if (op === 'hold') {
            fb.approval_status = 'On Hold';
            fb.hold_reason = body.reason || '';
            if (rd) {
              rd.approval_status = 'On Hold';
              rd.progression_status = 'Paused';
            }
          } else if (op === 'resume') {
            fb.approval_status = 'Pending Approval';
            approvalAssignmentsStore.forEach((a) => {
              if (a.feedback_id === fid) a.assignment_status = 'Pending';
            });
            if (rd) {
              rd.approval_status = 'Pending Approval';
              rd.progression_status = 'Locked';
            }
          }
          approvalHistoryStore.unshift({
            id: nextHistoryId++,
            feedback_id: fid,
            action: op.replace('-', '_'),
            previous_status: prevSt,
            new_status: fb.approval_status,
            reason: body.reason || '',
            comment: body.comment || '',
            approver_name: 'John Doe',
            created_at: nowIso
          });
        }
        return { ok: true, json: async () => ({ success: true, approval: buildApprovalItem(fb) }) };
      }
      const appDetailMatch = u.match(/\/api\/approvals\/(\d+)$/);
      if (appDetailMatch && method === 'GET') {
        const fid = Number(appDetailMatch[1]);
        const fb = feedbackStore.find((f) => f.id === fid);
        return { ok: true, json: async () => ({ success: true, approval: fb ? buildApprovalItem(fb) : null }) };
      }
      if (u.includes('/api/approvals')) {
        const items = feedbackStore
          .filter((f) => f.status !== 'Draft')
          .map(buildApprovalItem);
        return {
          ok: true,
          json: async () => ({
            success: true,
            approvals: items,
            summary: {
              total_awaiting: items.filter((i) => ['Pending Approval', 'In Review'].includes(i.approval_status)).length,
              my_pending: items.filter((i) => i.is_my_pending).length,
              approved: items.filter((i) => i.approval_status === 'Approved').length,
              rejected: items.filter((i) => i.approval_status === 'Rejected').length,
              changes_requested: items.filter((i) => i.approval_status === 'Changes Requested').length,
              on_hold: items.filter((i) => i.approval_status === 'On Hold').length
            },
            job_titles: Array.from(new Set(items.map((x) => x.job_title))),
            round_names: Array.from(new Set(items.map((x) => x.round_name))),
            interviewers: [{ user_id: 'user-uuid-1', name: 'John Doe' }],
            candidates: [{ id: 101, name: 'Alice Tester' }]
          })
        };
      }
      if (u.includes('/api/final-review/reviewers')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            reviewers: sampleUsers.map((su) => ({
              user_id: su.supabase_user_id,
              full_name: su.full_name,
              email: su.email,
              role: su.role
            })),
            approvers: sampleUsers.map((su) => ({
              user_id: su.supabase_user_id,
              full_name: su.full_name,
              email: su.email,
              role: su.role
            }))
          })
        };
      }
      if (u.includes('/api/final-review/config')) {
        if (method === 'PUT') Object.assign(finalConfigStore, body);
        return { ok: true, json: async () => ({ success: true, config: finalConfigStore }) };
      }
      const buildConsolidatedMock = (cid) => {
        const cand = sampleCandidates.find((c) => c.id === Number(cid)) || sampleCandidates[0];
        const proc = processStore.find((p) => p.candidate_id === cand.id);
        const wf = proc ? workflowStore.find((w) => w.id === proc.workflow_id) : null;
        const rds = (proc ? roundInstanceStore.filter((r) => r.process_id === proc.id) : [])
          .slice()
          .sort((a, b) => Number(a.sequence_order || 1) - Number(b.sequence_order || 1));
        const fr = finalReviewStore[cand.id];
        const submittedFbs = feedbackStore.filter((f) => f.candidate_id === cand.id && f.status !== 'Draft');
        const roundNameById = Object.fromEntries(rds.map((r) => [r.id, r.round_name]));
        const avgField = (field) => {
          const vals = submittedFbs.map((f) => Number(f[field])).filter((n) => Number.isFinite(n) && n > 0);
          return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : null;
        };
        const decisions = submittedFbs.map((f) => f.decision).filter(Boolean);
        const hasFail = decisions.includes('Fail');
        const hasHold = decisions.some((d) => d === 'Hold' || d === 'Needs Further Review');
        const hasPass = decisions.includes('Pass');
        const advisoryRec = !submittedFbs.length
          ? 'Pending Evaluation'
          : hasFail || (hasPass && hasHold)
            ? 'Mixed / Management Review Recommended'
            : hasHold
              ? 'Hold / Further Assessment'
              : 'Proceed / Hire Consideration';

        const conflicts = [];
        rds.forEach((r) => {
          const rfbs = submittedFbs.filter((f) => f.interview_round_id === r.id);
          const uDecs = Array.from(new Set(rfbs.map((f) => f.decision).filter(Boolean)));
          if (uDecs.length > 1) {
            conflicts.push({
              round_id: r.id,
              round_name: r.round_name,
              details: rfbs.map((f) => `${f.interviewer_name}: ${f.decision}`).join(' vs ')
            });
          }
        });
        if (!conflicts.length && hasPass && (hasHold || hasFail)) {
          conflicts.push({
            round_id: null,
            round_name: 'Cross-Round Decision Variance',
            details: submittedFbs.map((f) => `${roundNameById[f.interview_round_id] || 'Round'} (${f.interviewer_name}): ${f.decision}`).join(' vs ')
          });
        }

        const strengthCounts = {};
        const gapCounts = {};
        submittedFbs.forEach((f) => {
          if (f.key_strengths) {
            const k = f.key_strengths.trim();
            if (!strengthCounts[k]) strengthCounts[k] = { text: k, count: 0, interviewers: [] };
            strengthCounts[k].count += 1;
            strengthCounts[k].interviewers.push(f.interviewer_name);
          }
          if (f.areas_of_improvement) {
            const k = f.areas_of_improvement.trim();
            if (!gapCounts[k]) gapCounts[k] = { text: k, count: 0, interviewers: [] };
            gapCounts[k].count += 1;
            gapCounts[k].interviewers.push(f.interviewer_name);
          }
        });

        const trajectory = rds
          .map((r) => {
            const rfbs = submittedFbs.filter((f) => f.interview_round_id === r.id && Number(f.overall_rating) > 0);
            if (!rfbs.length) return null;
            const avgO = Number((rfbs.reduce((s, f) => s + Number(f.overall_rating), 0) / rfbs.length).toFixed(2));
            return {
              round_id: r.id,
              round_name: r.round_name,
              sequence_order: r.sequence_order || 1,
              avg_overall_rating: avgO
            };
          })
          .filter(Boolean);

        const trendSummary =
          trajectory.length >= 2
            ? trajectory[trajectory.length - 1].avg_overall_rating > trajectory[0].avg_overall_rating
              ? `Improved across rounds (+${(trajectory[trajectory.length - 1].avg_overall_rating - trajectory[0].avg_overall_rating).toFixed(2)} pts)`
              : trajectory[trajectory.length - 1].avg_overall_rating < trajectory[0].avg_overall_rating
                ? `Lower rating in later round (${(trajectory[trajectory.length - 1].avg_overall_rating - trajectory[0].avg_overall_rating).toFixed(2)} pts)`
                : 'Consistent performance across rounds'
            : 'Single/Pending round data';

        const completedRounds = rds.filter((r) => r.status === 'Completed').length;
        const jobTitle = cand.job?.title || cand.job_title_snapshot || 'Senior Backend Engineer';

        return {
          overview: {
            candidate_id: cand.id,
            candidate_name: cand.name,
            job_title: jobTitle,
            department: 'Engineering',
            current_hiring_status: fr?.status || cand.shortlist_status || 'In Progress',
            workflow_name: wf?.name || 'Standard Interview Workflow',
            total_rounds: rds.length,
            completed_interview_rounds: completedRounds,
            pending_interview_rounds: Math.max(0, rds.length - completedRounds),
            total_submitted_feedback: submittedFbs.length,
            pending_feedback: Math.max(0, rds.length - submittedFbs.length),
            approval_status: {
              round_approval_status: rds.length && rds.every((r) => r.approval_status === 'Approved') ? 'All Rounds Approved' : 'Pending Approval',
              final_approval_status: fr?.approval_status || 'Not Required'
            },
            overall_recommendation: advisoryRec
          },
          short_view: {
            candidate_name: cand.name,
            job_title: jobTitle,
            assistant_summary_label: 'Assistant-Generated Summary (Advisory Only — Not an Interviewer Decision)',
            overall_performance_summary: `${cand.name} has ${completedRounds} of ${rds.length} round(s) completed with ${submittedFbs.length} submitted evaluation(s).`,
            technical_assessment: {
              average_rating: avgField('technical_rating'),
              weighted_score_avg: submittedFbs.length ? 86 : null,
              observations: submittedFbs
                .filter((f) => f.technical_observations)
                .map((f) => ({ round_name: roundNameById[f.interview_round_id] || 'Round', interviewer_name: f.interviewer_name, text: f.technical_observations }))
            },
            communication_assessment: {
              average_rating: avgField('communication_rating'),
              observations: submittedFbs
                .filter((f) => f.communication_observations)
                .map((f) => ({ round_name: roundNameById[f.interview_round_id] || 'Round', interviewer_name: f.interviewer_name, text: f.communication_observations }))
            },
            problem_solving_assessment: {
              average_rating: avgField('problem_solving_rating'),
              experience_rating: avgField('experience_rating'),
              professionalism_rating: avgField('professionalism_rating')
            },
            key_strengths: submittedFbs
              .filter((f) => f.key_strengths)
              .map((f) => ({ round_name: roundNameById[f.interview_round_id] || 'Round', interviewer: f.interviewer_name, text: f.key_strengths })),
            key_weaknesses: Object.values(gapCounts),
            important_concerns: submittedFbs
              .filter((f) => f.concerns_risks)
              .map((f) => ({ round_name: roundNameById[f.interview_round_id] || 'Round', interviewer: f.interviewer_name, text: f.concerns_risks })),
            round_wise_decisions: rds.map((r) => {
              const rfbs = submittedFbs.filter((f) => f.interview_round_id === r.id);
              const rVals = rfbs.map((f) => Number(f.overall_rating)).filter((n) => n > 0);
              return {
                round_id: r.id,
                sequence_order: r.sequence_order || 1,
                round_name: r.round_name,
                submitted_count: rfbs.length,
                expected_count: Math.max(1, rfbs.length),
                avg_overall_rating: rVals.length ? Number((rVals.reduce((a, b) => a + b, 0) / rVals.length).toFixed(2)) : null,
                decisions: rfbs.map((f) => f.decision).filter(Boolean),
                approval_status: r.approval_status || 'Pending Approval'
              };
            }),
            interviewer_recommendations: submittedFbs.map((f) => ({
              interviewer_name: f.interviewer_name,
              round_name: roundNameById[f.interview_round_id] || 'Round',
              decision: f.decision,
              recommended_next_steps: f.recommended_next_steps || ''
            })),
            final_recommendation: {
              advisory_signal: advisoryRec,
              human_final_decision: fr?.current_decision || '',
              disclaimer: 'Assistant-generated advisory summary only. Authorized human review and manual confirmation required.'
            }
          },
          long_view: {
            read_only_note: 'Original submitted feedback is read-only and preserved verbatim.',
            rounds: rds.map((r) => {
              const rfbs = submittedFbs.filter((f) => f.interview_round_id === r.id);
              const fbIds = new Set(rfbs.map((f) => f.id));
              return {
                round_id: r.id,
                sequence_order: r.sequence_order || 1,
                round_name: r.round_name,
                interview_type: r.interview_type || 'Technical Interview',
                interview_date: r.interview_date || nowIso.slice(0, 10),
                start_time: r.start_time || '10:00',
                interviewers: (r.interviewers || []).length ? r.interviewers : [{ interviewer_name: rfbs[0]?.interviewer_name || 'Assigned Interviewer' }],
                status: r.status || 'Completed',
                approval_status: r.approval_status || 'Pending Approval',
                pending_feedback_count: rfbs.length ? 0 : 1,
                submissions: rfbs.map((f) => ({
                  ...f,
                  feedback_id: f.id,
                  calculated_score: 88
                })),
                approver_comments_restricted: false,
                approver_comments: approvalHistoryStore.filter((h) => fbIds.has(h.feedback_id))
              };
            })
          },
          comparison: {
            attribution_note: 'Original observations are shown with interviewer attribution.',
            improvement_between_rounds: {
              trend_summary: trendSummary,
              trajectory
            },
            consistent_strengths: Object.values(strengthCounts),
            repeated_skill_gaps: Object.values(gapCounts),
            conflicting_observations: conflicts,
            areas_requiring_further_assessment: conflicts.length
              ? ['Review conflicting round recommendations before final decision.']
              : rds.filter((r) => submittedFbs.filter((f) => f.interview_round_id === r.id).length === 0).map((r) => `Pending feedback for ${r.round_name}`)
          }
        };
      };
      const buildFinalDetail = (cid) => {
        const cand = sampleCandidates.find((c) => c.id === Number(cid)) || sampleCandidates[0];
        const proc = processStore.find((p) => p.candidate_id === cand.id);
        const rds = proc ? roundInstanceStore.filter((r) => r.process_id === proc.id) : [];
        const fr = finalReviewStore[cand.id] || {
          id: 900 + cand.id,
          candidate_id: cand.id,
          job_id: cand.job_id || 1,
          job_master_id: cand.job_master_id || 1,
          process_id: proc?.id || 800,
          status: 'Ready for Final Review',
          approval_status: 'Not Required',
          final_review_comments: '',
          management_review_comments: '',
          additional_considerations: '',
          overall_suitability: '',
          recommendation: '',
          current_decision: '',
          version_number: 1
        };
        finalReviewStore[cand.id] = fr;
        return {
          candidate: {
            id: cand.id,
            name: cand.name,
            email: cand.email,
            phone: cand.phone,
            filename: cand.filename,
            application_date: cand.uploadedAt,
            job_title: cand.job?.title || cand.job_title_snapshot || 'Senior Backend Engineer',
            department: 'Engineering',
            experience_years: 6,
            skills: cand.skills || [],
            shortlist_status: 'Moved to Interview',
            final_review_status: fr.status
          },
          resume_screening: {
            fitScore: cand.fitScore,
            fitBand: cand.fitBand,
            matchConfidence: 'High',
            topStrength: cand.topStrength || 'React & Python',
            mainGap: cand.mainGap || 'None',
            summary: cand.summary || '',
            requirementMatches: cand.requirementMatches || [],
            note: 'Original Resume Screening results are preserved independently.'
          },
          eligibility: {
            eligible: true,
            reasons: [],
            total_rounds: rds.length,
            completed_rounds: rds.filter((r) => r.status === 'Completed').length,
            overall_round_approval_status: 'All Rounds Approved'
          },
          interview_history: rds.map((r) => ({
            ...r,
            approval_status: r.approval_status || 'Approved',
            feedbacks: feedbackStore.filter((f) => f.interview_round_id === r.id),
            approval_history: []
          })),
          interview_summary: {
            submitted_feedback_count: feedbackStore.filter((f) => f.candidate_id === cand.id).length,
            missing_feedback_rounds: [],
            has_missing_feedback: false,
            has_conflicting_assessments: false,
            conflicting_assessments: [],
            averages: { overall_rating: 5, technical_rating: 5, communication_rating: 4, problem_solving_rating: 5, experience_rating: 4, professionalism_rating: 5 },
            skill_performance: [],
            strengths_across_rounds: [{ round_name: 'Technical Round', text: 'Strong architecture.' }],
            repeated_improvement_areas: [],
            concerns: []
          },
          final_review: fr,
          final_approvals: [],
          review_assignments: [],
          decision_versions: [],
          final_history: finalHistoryStore.filter((h) => h.candidate_id === cand.id),
          approval_config: finalConfigStore,
          consolidated_feedback: buildConsolidatedMock(cand.id)
        };
      };
      const consFbMatch = u.match(/\/api\/candidates\/(\d+)\/consolidated-feedback/);
      if (consFbMatch && method === 'GET') {
        const cid = Number(consFbMatch[1]);
        return {
          ok: true,
          json: async () => ({
            success: true,
            consolidated_feedback: buildConsolidatedMock(cid)
          })
        };
      }
      const frDraftMatch = u.match(/\/api\/final-review\/(\d+)\/draft$/);
      if (frDraftMatch && method === 'PUT') {
        const cid = Number(frDraftMatch[1]);
        const d = buildFinalDetail(cid);
        const prev = d.final_review.status;
        Object.assign(d.final_review, body, {
          status: prev === 'Ready for Final Review' ? 'Under Final Review' : prev
        });
        finalHistoryStore.unshift({
          id: nextHistoryId++,
          candidate_id: cid,
          action: 'draft_saved',
          previous_status: prev,
          new_status: d.final_review.status,
          actor_name: 'John Doe',
          comments: body.final_review_comments || '',
          details: 'Final review draft saved.',
          created_at: nowIso
        });
        return { ok: true, json: async () => ({ success: true, detail: buildFinalDetail(cid) }) };
      }
      const frResumeMatch = u.match(/\/api\/final-review\/(\d+)\/resume$/);
      if (frResumeMatch && method === 'POST') {
        const cid = Number(frResumeMatch[1]);
        const d = buildFinalDetail(cid);
        const prev = d.final_review.status;
        d.final_review.status = 'Under Final Review';
        finalHistoryStore.unshift({
          id: nextHistoryId++,
          candidate_id: cid,
          action: 'review_resumed',
          previous_status: prev,
          new_status: 'Under Final Review',
          actor_name: 'John Doe',
          comments: body.reason || '',
          details: 'Final review resumed.',
          created_at: nowIso
        });
        return { ok: true, json: async () => ({ success: true, detail: buildFinalDetail(cid) }) };
      }
      const frDecMatch = u.match(/\/api\/final-review\/(\d+)\/decision$/);
      if (frDecMatch && method === 'POST') {
        const cid = Number(frDecMatch[1]);
        const d = buildFinalDetail(cid);
        const prev = d.final_review.status;
        const map = {
          'Select / Hire': 'Selected',
          Reject: 'Rejected',
          'Keep in Talent Pool': 'Talent Pool',
          'On Hold': 'On Hold'
        };
        d.final_review.status = map[body.decision_type] || 'Selected';
        d.final_review.current_decision = body.decision_type;
        if (body.management_comments !== undefined) {
          d.final_review.management_review_comments = body.management_comments;
          d.final_review.management_comments = body.management_comments;
        }
        if (body.additional_notes !== undefined) {
          d.final_review.additional_considerations = body.additional_notes;
          d.final_review.additional_notes = body.additional_notes;
        }
        finalHistoryStore.unshift({
          id: nextHistoryId++,
          candidate_id: cid,
          action: 'final_decision_recorded',
          previous_status: prev,
          new_status: d.final_review.status,
          actor_name: 'John Doe',
          comments: body.reason || body.comment || '',
          details: `Recorded ${body.decision_type}`,
          created_at: nowIso
        });
        return { ok: true, json: async () => ({ success: true, detail: buildFinalDetail(cid) }) };
      }
      const frDetailMatch = u.match(/\/api\/final-review\/(\d+)$/);
      if (frDetailMatch && method === 'GET') {
        return { ok: true, json: async () => ({ success: true, detail: buildFinalDetail(Number(frDetailMatch[1])) }) };
      }
      if (u.includes('/api/final-review')) {
        const eligibleCands = processStore.map((p) => {
          const cand = sampleCandidates.find((c) => c.id === p.candidate_id) || sampleCandidates[0];
          const rds = roundInstanceStore.filter((r) => r.process_id === p.id);
          const allOk = rds.length > 0 && rds.every((r) => r.status === 'Completed' && r.approval_status === 'Approved');
          const fr = finalReviewStore[cand.id];
          if (!allOk && !fr) return null;
          const st = fr?.status || 'Ready for Final Review';
          return {
            final_review_id: fr?.id || null,
            candidate_id: cand.id,
            job_id: cand.job_id || 1,
            candidate_name: cand.name,
            candidate_email: cand.email,
            job_title: cand.job?.title || cand.job_title_snapshot || 'Senior Backend Engineer',
            department: 'Engineering',
            total_interview_rounds: rds.length,
            completed_rounds: rds.filter((r) => r.status === 'Completed').length,
            overall_interview_rating: 5,
            overall_interview_score: 92,
            interview_decisions: ['Pass'],
            round_approval_status: 'All Rounds Approved',
            final_approval_status: fr?.approval_status || 'Not Required',
            last_interview_date: '2026-12-10',
            final_review_status: st
          };
        }).filter(Boolean);
        return {
          ok: true,
          json: async () => ({
            success: true,
            reviews: eligibleCands,
            summary: {
              ready_for_final_review: eligibleCands.filter((x) => x.final_review_status === 'Ready for Final Review').length,
              under_review: eligibleCands.filter((x) => x.final_review_status === 'Under Final Review').length,
              pending_final_approval: eligibleCands.filter((x) => x.final_review_status === 'Decision Pending').length,
              selected: eligibleCands.filter((x) => x.final_review_status === 'Selected').length,
              rejected: eligibleCands.filter((x) => x.final_review_status === 'Rejected').length,
              talent_pool: eligibleCands.filter((x) => x.final_review_status === 'Talent Pool').length,
              on_hold: eligibleCands.filter((x) => x.final_review_status === 'On Hold').length
            },
            job_titles: ['Senior Backend Engineer'],
            departments: ['Engineering'],
            candidates: eligibleCands.map((x) => ({ id: x.candidate_id, name: x.candidate_name })),
            approval_config: finalConfigStore
          })
        };
      }
      if (u.includes('/api/assistant/dashboard')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            overview: {
              active_jobs: 2,
              total_candidates: sampleCandidates.length,
              under_screening: 0,
              shortlisted: shortlistStore.filter((s) => !s.is_removed).length,
              interviews_scheduled: roundInstanceStore.filter((r) => ['Scheduled', 'Rescheduled'].includes(r.status)).length,
              feedback_pending: 1,
              approvals_pending: feedbackStore.filter((f) => f.approval_status === 'Pending Approval').length,
              awaiting_final_review: 1,
              selected_candidates: Object.values(finalReviewStore).filter((f) => f.status === 'Selected').length
            },
            insights: [
              { id: 'fb_pending', severity: 'high', count: 1, text: '1 completed interview round is waiting for feedback.', target_screen: 'feedback-review' }
            ],
            priority_actions: [
              {
                id: 7001,
                priority: 'High',
                stage: 'Interview Feedback',
                task_title: 'Pending feedback for Alice Tester',
                issue_summary: 'Completed round awaiting feedback follow-up.',
                recommended_action: 'Follow up with assigned interviewer.',
                reason: 'Completed round missing submission.',
                target_screen: 'my-interviews',
                candidate_id: 101,
                suggested_action_type: 'prepare_feedback_followup'
              }
            ],
            monitoring_config: assistantConfigStore,
            as_of: nowIso
          })
        };
      }
      if (u.includes('/api/assistant/monitor/run') && method === 'POST') {
        return { ok: true, json: async () => ({ success: true, ran: true, recommendations_count: 1 }) };
      }
      if (u.includes('/api/assistant/config')) {
        if (method === 'PUT') Object.assign(assistantConfigStore, body);
        return { ok: true, json: async () => ({ success: true, config: assistantConfigStore }) };
      }
      if (u.includes('/api/assistant/insights')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            insights: {
              date_range: { methodology: 'Computed from SQLite timestamps.' },
              pipeline_distribution: { total_uploaded: sampleCandidates.length, screened: sampleCandidates.length },
              stage_timings: [{ stage: 'Upload to Shortlist', avg_days: 0.5, sample_size: 1 }],
              avg_feedback_turnaround_hours: 2.5,
              screening_backlog_by_job: [{ job_title: 'Senior Backend Engineer', pending_screening: 0, total_candidates: 2 }]
            }
          })
        };
      }
      if (u.includes('/api/assistant/context')) {
        const isJobs = u.includes('screen=jobs');
        return {
          ok: true,
          json: async () => ({
            success: true,
            context: {
              user: { role: activeBackendRole, role_name: activeBackendRole, permissions: ROLE_PERMISSIONS[activeBackendRole] },
              page: { screen: isJobs ? 'jobs' : 'assistant' },
              selected_job: isJobs ? master1 : null,
              candidate: null,
              interview_round: null,
              suggested_prompts: isJobs
                ? ['Draft an interview workflow for Senior Full Stack Engineer', 'How many candidates are currently in the recruitment pipeline?']
                : [
                  'How many candidates are currently in the recruitment pipeline?',
                  'Which approvals are pending?',
                  'What actions require my attention today?'
                ]
            }
          })
        };
      }
      if (/\/api\/assistant\/conversations\/\d+$/.test(u) && method === 'DELETE') {
        const cid = Number(u.split('/').pop());
        const idx = assistantConversationsStore.findIndex((c) => c.id === cid);
        if (idx >= 0) assistantConversationsStore.splice(idx, 1);
        return { ok: true, json: async () => ({ success: true, cleared: true, conversation_id: cid }) };
      }
      if (u.includes('/api/assistant/conversations')) {
        return { ok: true, json: async () => ({ success: true, conversations: assistantConversationsStore }) };
      }
      if (u.includes('/api/assistant/chat') && method === 'POST') {
        if (global.__failNextAssistantChat) {
          global.__failNextAssistantChat = false;
          return { ok: false, status: 503, json: async () => ({ detail: 'Simulated Gemini API error' }) };
        }
        const qLower = String(body.question || '').toLowerCase();
        const isEmptyDraftCase = qLower.includes('empty job draft');
        const isAltJobCreate = qLower.includes('senior hr partner');
        const isStep6JobOnly = qLower.includes('prepare a job master draft for hr manager');
        const isJobDeptUpdate = (body.active_draft?.module === 'job_masters' || body.active_drafts?.job_masters) && qLower.includes('department') && qLower.includes('administration');
        const isJobDescUpdate = (body.active_draft?.module === 'job_masters' || body.active_drafts?.job_masters) && qLower.includes('job description');
        const isShowCurrentJobDraft = (body.active_draft?.module === 'job_masters' || body.active_drafts?.job_masters) && qLower.includes('current draft');
        const isRoleCreate = qLower.includes('talent operations role') && qLower.includes('create');
        const isRoleUpdate = (body.active_draft?.module === 'role_master' || body.active_drafts?.role_master) && qLower.includes('role description');
        const isUserCreate = qLower.includes('neha verma') && qLower.includes('add user');
        const isAssignDraft = qLower.includes('prepare an interview assignment');
        const isQDraft = qLower.includes('suggest interview questions for alice');
        const isFbDraft = qLower.includes('prepare structured feedback for alice');
        const isFbUpdate = (body.active_draft?.module === 'interview_feedback' || body.active_drafts?.interview_feedback) && qLower.includes('communication feedback');
        const isEmailDraft = qLower.includes('prepare an email for alice');
        const isEmailPolish = (body.active_draft?.module === 'email_communication' || body.active_drafts?.email_communication) && qLower.includes('more professional');
        const isFinalReportDraft = qLower.includes('final hiring report for alice');
        const isReportPreviewDraft = qLower.includes('pipeline report preview');
        const isHrManagerCompound = !isEmptyDraftCase && !isAltJobCreate && !isStep6JobOnly && !isRoleCreate && qLower.includes('hr manager') && qLower.includes('workflow');
        const isOpenAssignQ = qLower.includes('open interview assignments');
        const isActionableCreate = !isHrManagerCompound && !isEmptyDraftCase && !isAltJobCreate && !isStep6JobOnly && !isRoleCreate && qLower.includes('create') && qLower.includes('workflow');
        const isChangeRound2 = (body.active_draft || body.active_drafts?.workflows) && qLower.includes('round 2') && qLower.includes('60');
        const isAddTech = (body.active_draft || body.active_drafts?.workflows) && qLower.includes('add') && qLower.includes('technical assessment');
        const isShowWf = (body.active_draft || body.active_drafts?.workflows) && qLower.includes('complete workflow');
        const isAmbiguousWf = qLower === 'draft an interview workflow';
        const isLegacyDraft = !isActionableCreate && !isHrManagerCompound && !isAmbiguousWf && !isEmptyDraftCase && !isAltJobCreate && !isStep6JobOnly && !isRoleCreate && qLower.includes('draft') && qLower.includes('workflow');

        if (isStep6JobOnly || isJobDeptUpdate || isJobDescUpdate || isShowCurrentJobDraft) {
          const prevJmDraft = body.active_drafts?.job_masters || (body.active_draft?.module === 'job_masters' ? body.active_draft : null) || {};
          const prevJmData = prevJmDraft.data || {};
          if (isShowCurrentJobDraft) {
            return {
              ok: true,
              json: async () => ({
                success: true,
                reply: {
                  conversation_id: 8001,
                  response_type: 'conversational_answer',
                  request_id: 'req-jm-show-1',
                  detected_intent: 'show_current_draft',
                  target_module: 'job_masters',
                  answer_text: `Current Job Master draft for '${prevJmData.job_title || 'HR Manager'}' (${prevJmData.department || ''}${prevJmData.location ? `, ${prevJmData.location}` : ''}, Draft – Not Saved).`,
                  key_points: [
                    `Job Title: ${prevJmData.job_title || ''}`,
                    `Department: ${prevJmData.department || ''}`,
                    `Location: ${prevJmData.location || '(blank)'}`,
                    `Description: ${prevJmData.job_description || ''}`
                  ],
                  structured_draft: null,
                  navigation_links: [{ label: 'Open Job Master', screen: 'jobs' }],
                  agent_used: 'AssistantOrchestrator',
                  model_used: 'deterministic-orchestrator'
                }
              })
            };
          }
          const nextJmData = {
            job_title: prevJmData.job_title || 'HR Manager',
            department: isJobDeptUpdate ? 'Administration' : (prevJmData.department || 'Human Resources'),
            employment_type: prevJmData.employment_type || '',
            location: prevJmData.location || '',
            min_experience: prevJmData.min_experience ?? 5,
            max_experience: prevJmData.max_experience ?? 8,
            job_overview: prevJmData.job_overview || 'Lead HR operations, talent acquisition, and compliance.',
            job_description: isJobDescUpdate
              ? `Lead ${prevJmData.department || 'Administration'} programs, policy governance, and organizational coordination for ${prevJmData.job_title || 'HR Manager'}.`
              : (prevJmData.job_description || 'Manage HR policies, talent acquisition, and employee relations.'),
            key_responsibilities: prevJmData.key_responsibilities || ['Lead HR policy and compliance programs'],
            required_skills: prevJmData.required_skills || ['HR Operations', 'Employee Relations'],
            preferred_skills: prevJmData.preferred_skills || [],
            required_qualifications: prevJmData.required_qualifications || ["Bachelor's degree in HR or related field"],
            preferred_qualifications: prevJmData.preferred_qualifications || [],
            additional_requirements: prevJmData.additional_requirements || '',
            status: prevJmData.status || 'active'
          };
          const jmSd = {
            draft_id: prevJmDraft.draft_id || 'draft-jm-step6-1',
            module: 'job_masters',
            module_label: 'Job Master',
            target_screen: 'jobs',
            target_form: 'JobMasterForm',
            action_label: 'Apply to Job Master',
            mode: 'create',
            status: isStep6JobOnly ? 'draft_generated' : 'draft_edited',
            saved: false,
            requires_human_action: true,
            suggested_fields: ['job_overview', 'job_description', 'key_responsibilities', 'required_skills'],
            validation: { valid: true, errors: [], warnings: [] },
            data: nextJmData
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isStep6JobOnly ? 'structured_draft' : 'draft_update',
                request_id: 'req-jm-step6-1',
                detected_intent: isStep6JobOnly ? 'job_master_draft' : 'job_master_update',
                target_module: 'job_masters',
                answer_text: isStep6JobOnly
                  ? "Prepared an editable Job Master draft for 'HR Manager' (Human Resources). Draft – Not Saved."
                  : isJobDeptUpdate
                    ? "Updated draft Department to 'Administration' (Draft – Not Saved)."
                    : 'Updated draft Job Description while preserving your existing edits (Draft – Not Saved).',
                key_points: [`Job Title: ${nextJmData.job_title}`, `Department: ${nextJmData.department}`],
                structured_draft: jmSd,
                structured_drafts: [jmSd],
                navigation_links: [{ label: 'Apply to Job Master', screen: 'jobs', action: 'apply_universal_draft', module: 'job_masters' }],
                agent_used: 'AssistantOrchestrator',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isRoleCreate || isRoleUpdate) {
          const prevData = (body.active_drafts?.role_master || body.active_draft)?.data || {};
          const roleSd = {
            draft_id: 'draft-role-ops-1',
            draft_type: 'role_master',
            module: 'role_master',
            module_label: 'User Role Master',
            target_screen: 'role-master',
            target_form: 'RoleFormModal',
            action_label: 'Apply to User Role Master',
            mode: 'create',
            status: isRoleUpdate ? 'draft_edited' : 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Role: Talent Operations (2 permissions)',
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              role_name: prevData.role_name || 'Talent Operations',
              description: isRoleUpdate ? 'Leads talent operations and shortlisting.' : 'Coordinates job intake and shortlists.',
              is_active: true,
              permissions: ['manage_jobs', 'shortlist_candidates']
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isRoleUpdate ? 'draft_update' : 'structured_draft',
                answer_text: isRoleUpdate ? 'Updated User Role Master draft.' : 'Prepared User Role Master draft for Talent Operations.',
                key_points: [],
                structured_draft: roleSd,
                structured_drafts: [roleSd],
                navigation_links: [{ label: 'Apply to User Role Master', screen: 'role-master', action: 'apply_universal_draft', module: 'role_master' }],
                agent_used: 'AssistantOrchestrator',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isUserCreate) {
          const userSd = {
            draft_id: 'draft-user-1',
            module: 'user_management',
            module_label: 'User Management',
            target_screen: 'users',
            target_form: 'UserFormModal',
            action_label: 'Apply to User Form',
            mode: 'create',
            status: 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'User: Neha Verma (interviewer)',
            validation: { valid: true, errors: [], warnings: [] },
            data: { full_name: 'Neha Verma', email: 'neha@acme.com', role: 'interviewer', is_active: true }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared User Management draft for Neha Verma.',
                structured_draft: userSd,
                structured_drafts: [userSd],
                navigation_links: [{ label: 'Apply to User Form', screen: 'users', action: 'apply_universal_draft', module: 'user_management' }],
                agent_used: 'AssistantOrchestrator',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isAssignDraft) {
          const assignSd = {
            draft_id: 'draft-assign-1',
            module: 'interview_assignments',
            module_label: 'Interview Assignment & Scheduling',
            target_screen: 'assignments',
            target_form: 'InterviewAssignmentsScreen',
            action_label: 'Apply to Interview Assignment',
            mode: 'create',
            status: 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Assignment Draft: Alice Tester',
            validation: { valid: true, errors: [], warnings: ['Select interview date before saving.'] },
            data: {
              job_master_id: '1',
              job_title: 'Senior Backend Engineer',
              candidate_id: '101',
              candidate_name: 'Alice Tester',
              workflow_id: '10',
              sequence_order: '1',
              interviewer_user_ids: ['sub-interviewer-1'],
              interview_date: '2026-12-23',
              start_time: '14:00',
              interview_mode: 'Online',
              meeting_location: ''
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared Interview Assignment draft for Alice Tester.',
                structured_draft: assignSd,
                structured_drafts: [assignSd],
                navigation_links: [{ label: 'Apply to Interview Assignment', screen: 'assignments', action: 'apply_universal_draft', module: 'interview_assignments' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isQDraft) {
          const iqSd = {
            draft_id: 'draft-iq-1',
            module: 'interview_questions',
            module_label: 'Interview Questions',
            target_screen: 'my-interviews',
            target_form: 'InterviewDetailWorkspace',
            action_label: 'Apply to Conduct Interview Questions',
            mode: 'create',
            status: 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Alice Tester · Interview Questions',
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              round_id: 1200,
              candidate_id: 101,
              candidate_name: 'Alice Tester',
              questions: ['Explain Postgres indexing choices.', 'Describe distributed cache invalidation.'],
              notes: 'Suggested Questions for Alice Tester:\n1. Explain Postgres indexing choices.\n2. Describe distributed cache invalidation.'
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared tailored interview questions for Alice Tester.',
                structured_draft: iqSd,
                structured_drafts: [iqSd],
                navigation_links: [{ label: 'Apply to Conduct Interview Questions', screen: 'my-interviews', action: 'apply_universal_draft', module: 'interview_questions' }],
                agent_used: 'CandidateAnalysisAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        const isP12dGenQ =
          qLower.includes('generate tailored interview questions') ||
          qLower.includes('generate five technical questions');
        const isP12dMoreQ =
          (qLower.includes('additional') && qLower.includes('questions')) ||
          qLower.includes('react performance');
        const isP12dSimplifyQ = qLower.includes('simplify question');
        const isP12dStrongGuide = qLower.includes('strong answer should demonstrate');
        const isP12dVoiceAns = qLower.includes('candidate answer:');

        if (isP12dGenQ || isP12dMoreQ || isP12dSimplifyQ || isP12dStrongGuide || isP12dVoiceAns) {
          const prevCd =
            body.active_drafts?.conduct_interview ||
            (body.active_draft?.module === 'conduct_interview' ? body.active_draft : null) ||
            {};
          const prevData = prevCd.data || {};
          const prevItems = Array.isArray(prevData.question_items) ? prevData.question_items.map((x) => ({ ...x })) : [];
          const prevCn = { ...(prevData.conduct_notes || {}) };
          const targetRid = body.interview_round_id || prevData.round_id || 1200;

          let nextItems = prevItems;
          let respType = 'draft_update';
          if (isP12dGenQ) {
            respType = 'structured_draft';
            nextItems = [
              { id: 'q-1', question: 'How do you isolate re-render bottlenecks in complex React trees?', category: 'Technical Knowledge', source: 'assistant', asked: false, note: '', candidate_answer: '', strong_answer_guide: '' },
              { id: 'q-2', question: 'Describe how you architect backend API pagination, caching, and error retries for high-load endpoints.', category: 'Technical Knowledge', source: 'assistant', asked: false, note: '', candidate_answer: '', strong_answer_guide: '' },
              { id: 'q-3', question: 'Walk through an intermittent CI test flake or state synchronization bug you diagnosed end-to-end.', category: 'Problem Solving', source: 'assistant', asked: false, note: '', candidate_answer: '', strong_answer_guide: '' },
              { id: 'q-4', question: 'How do you align technical refactoring trade-offs with product release timelines?', category: 'Communication', source: 'assistant', asked: false, note: '', candidate_answer: '', strong_answer_guide: '' },
              { id: 'q-5', question: 'Scenario: Production latency spikes 4x after a schema release. Walk through your mitigation steps.', category: 'Scenario-Based', source: 'assistant', asked: false, note: '', candidate_answer: '', strong_answer_guide: '' }
            ];
          } else if (isP12dMoreQ) {
            nextItems.push({
              id: `q-more-${nextItems.length + 1}`,
              question: 'Scenario (React performance): How do you diagnose unnecessary context consumer re-renders under streaming updates?',
              category: 'Scenario-Based',
              source: 'assistant',
              asked: false,
              note: '',
              candidate_answer: '',
              strong_answer_guide: ''
            });
          } else if (isP12dSimplifyQ && nextItems[1]) {
            nextItems[1].question = 'In simple terms, how do you paginate and cache an API endpoint safely?';
          } else if (isP12dStrongGuide && nextItems[0]) {
            nextItems[0].strong_answer_guide =
              'Explains React profiler diagnostics, state colocation, memoization trade-offs, and before/after render metrics.';
          } else if (isP12dVoiceAns) {
            const cleaned = body.question.replace(/^candidate answer:\s*/i, '').trim();
            prevCn.candidate_answers = prevCn.candidate_answers ? `${prevCn.candidate_answers}\n- ${cleaned}` : cleaned;
          }

          const cdSd = {
            draft_id: prevCd.draft_id || 'draft-conduct-12d',
            module: 'conduct_interview',
            module_label: 'Conduct Interview',
            target_screen: 'my-interviews',
            target_form: 'InterviewDetailWorkspace',
            action_label: 'Open Conduct Interview Workspace',
            mode: 'create',
            status: isP12dGenQ ? 'draft_generated' : 'draft_edited',
            saved: false,
            requires_human_action: true,
            summary: `Alice Tester · Technical Round (${nextItems.length} questions)`,
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              round_id: targetRid,
              candidate_id: 101,
              candidate_name: 'Alice Tester',
              round_name: 'Technical Round',
              job_title: 'Senior Engineer',
              questions: nextItems.map((q) => q.question),
              question_items: nextItems,
              conduct_notes: prevCn,
              notes: `Suggested Questions for Alice Tester:\n${nextItems.map((q, idx) => `${idx + 1}. [${q.category}] ${q.question}`).join('\n')}`
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: respType,
                input_mode: body.input_mode || 'text',
                answer_text: 'Updated Conduct Interview draft cleanly.',
                structured_draft: cdSd,
                structured_drafts: [cdSd],
                navigation_links: [{ label: 'Open Conduct Interview Workspace', screen: 'my-interviews', action: 'apply_universal_draft', module: 'conduct_interview' }],
                agent_used: 'CandidateAnalysisAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        const isP12eFbInitial =
          qLower.includes('strong react knowledge') && qLower.includes('recommend pass');
        const isP12eFbRefine =
          (body.active_draft?.module === 'interview_feedback' || body.active_drafts?.interview_feedback) &&
          (qLower.includes('communication rating to 4') || qLower.includes('explained technical concepts clearly'));

        if (isP12eFbInitial || isP12eFbRefine) {
          const prevFb =
            body.active_drafts?.interview_feedback ||
            (body.active_draft?.module === 'interview_feedback' ? body.active_draft : null) ||
            {};
          const prevData = prevFb.data || {};
          const mergedData = {
            round_id: prevData.round_id || body.interview_round_id || 1200,
            candidate_id: prevData.candidate_id || 101,
            candidate_name: prevData.candidate_name || 'Alice Tester',
            overall_rating: prevData.overall_rating ?? null,
            technical_rating: prevData.technical_rating ?? null,
            communication_rating: isP12eFbRefine ? 4 : (prevData.communication_rating ?? null),
            problem_solving_rating: prevData.problem_solving_rating ?? null,
            experience_rating: prevData.experience_rating ?? null,
            professionalism_rating: prevData.professionalism_rating ?? null,
            key_strengths: isP12eFbInitial
              ? 'Strong React knowledge, good component design skills.'
              : (prevData.key_strengths || ''),
            areas_of_improvement: isP12eFbInitial
              ? 'Performance optimization.'
              : (prevData.areas_of_improvement || ''),
            technical_observations: isP12eFbRefine
              ? `${prevData.technical_observations ? `${prevData.technical_observations}\n` : ''}Explained technical concepts clearly.`
              : (prevData.technical_observations || 'Demonstrated strong React knowledge, good component design skills.'),
            communication_observations: isP12eFbRefine
              ? `${prevData.communication_observations ? `${prevData.communication_observations}\n` : ''}Explained technical concepts clearly.`
              : isP12eFbInitial
                ? 'Communication was good.'
                : (prevData.communication_observations || ''),
            experience_observations: prevData.experience_observations || '',
            concerns_risks: prevData.concerns_risks || '',
            questions_asked: prevData.questions_asked || '',
            candidate_responses: prevData.candidate_responses || '',
            additional_comments: prevData.additional_comments || '',
            recommended_next_steps: prevData.recommended_next_steps || '',
            decision: prevData.decision || (isP12eFbInitial ? 'Pass' : ''),
            assistant_meta: {
              interviewer_provided_fields: isP12eFbRefine
                ? ['key_strengths', 'areas_of_improvement', 'communication_rating', 'technical_observations', 'communication_observations', 'decision']
                : ['key_strengths', 'areas_of_improvement', 'communication_observations', 'decision'],
              ai_summary_notes: 'Captured strictly from interviewer statements; unstated ratings remain blank.',
              missing_mandatory_fields: [],
              missing_optional_fields: ['Problem-Solving Rating', 'Overall Rating'],
              follow_up_questions: [
                'You noted strong React skills. Can you provide one specific example observed?',
                'You have not provided a problem-solving rating yet. Would you like to add one (1–5) or skip?'
              ],
              pending_decision_confirmation: true
            }
          };
          const fbSd12e = {
            draft_id: prevFb.draft_id || 'draft-fb-12e',
            module: 'interview_feedback',
            module_label: 'Interview Feedback',
            target_screen: 'my-interviews',
            target_form: 'InterviewFeedbackModal',
            action_label: 'Apply to Feedback Form',
            mode: 'create',
            status: isP12eFbRefine ? 'draft_edited' : 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Feedback Draft: Alice Tester (Pass)',
            validation: { valid: true, errors: [], warnings: [] },
            data: mergedData
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isP12eFbRefine ? 'draft_update' : 'structured_draft',
                input_mode: body.input_mode || 'text',
                answer_text: isP12eFbRefine
                  ? 'Updated communication rating to 4/5 and added clarity observation without overwriting manual edits.'
                  : 'Prepared structured Interview Feedback draft from your observations (recommended Pass). Review in Feedback Form before saving or submitting.',
                follow_up_questions: mergedData.assistant_meta.follow_up_questions,
                structured_draft: fbSd12e,
                structured_drafts: [fbSd12e],
                navigation_links: [{ label: 'Apply to Feedback Form', screen: 'my-interviews', action: 'apply_universal_draft', module: 'interview_feedback' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isFbDraft || isFbUpdate) {
          const fbSd = {
            draft_id: 'draft-fb-1',
            module: 'interview_feedback',
            module_label: 'Interview Feedback',
            target_screen: 'my-interviews',
            target_form: 'InterviewFeedbackModal',
            action_label: 'Apply to Feedback Form',
            mode: 'create',
            status: isFbUpdate ? 'draft_edited' : 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Feedback Draft: Alice Tester',
            validation: { valid: true, errors: [], warnings: ['Ratings & decision stay blank for interviewer input.'] },
            data: {
              round_id: 1200,
              candidate_id: 101,
              candidate_name: 'Alice Tester',
              overall_rating: null,
              key_strengths: 'Focus on backend API architecture depth.',
              communication_observations: isFbUpdate ? 'Clear and concise stakeholder communication.' : '',
              decision: ''
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isFbUpdate ? 'draft_update' : 'structured_draft',
                answer_text: isFbUpdate ? 'Updated communication feedback observation.' : 'Prepared structured feedback draft for Alice Tester.',
                structured_draft: fbSd,
                structured_drafts: [fbSd],
                navigation_links: [{ label: 'Apply to Feedback Form', screen: 'my-interviews', action: 'apply_universal_draft', module: 'interview_feedback' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isEmailDraft || isEmailPolish) {
          const emSd = {
            draft_id: 'draft-email-1',
            module: 'email_communication',
            module_label: 'Email Communication',
            target_screen: 'email-outbox',
            target_form: 'PrepareEmailModal',
            action_label: 'Apply to Email Composer',
            mode: 'create',
            status: isEmailPolish ? 'draft_edited' : 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Email Draft to Alice Tester',
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              recipient_email: 'alice@example.com',
              recipient_name: 'Alice Tester',
              subject: 'Interview Invitation — Senior Backend Engineer',
              body_text: isEmailPolish
                ? 'Dear Alice Tester, we sincerely appreciate your time and would like to coordinate your next interview step.'
                : 'Hi Alice Tester, we would like to coordinate your interview step.',
              template_key: 'interview_invitation',
              candidate_id: 101
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isEmailPolish ? 'draft_update' : 'structured_draft',
                answer_text: isEmailPolish ? 'Refined email draft tone.' : 'Prepared Email Composer draft for Alice Tester.',
                structured_draft: emSd,
                structured_drafts: [emSd],
                navigation_links: [{ label: 'Apply to Email Composer', screen: 'email-outbox', action: 'apply_universal_draft', module: 'email_communication' }],
                agent_used: 'AssistantOrchestrator',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isFinalReportDraft) {
          const frSd = {
            draft_id: 'draft-fr-1',
            module: 'final_hiring_review',
            module_label: 'Final Hiring Review',
            target_screen: 'final-review',
            target_form: 'FinalHiringReviewScreen',
            action_label: 'Apply to Final Hiring Review',
            mode: 'create',
            status: 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Final Hiring Report: Alice Tester',
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              candidate_id: 101,
              candidate_name: 'Alice Tester',
              job_title: 'Senior Backend Engineer',
              final_review_comments: 'Verified Final Hiring Report for Alice Tester: Strong fit across completed technical rounds.',
              additional_considerations: 'Confirm notice period.'
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared Final Hiring Review report for Alice Tester.',
                structured_draft: frSd,
                structured_drafts: [frSd],
                navigation_links: [{ label: 'Apply to Final Hiring Review', screen: 'final-review', action: 'apply_universal_draft', module: 'final_hiring_review', candidate_id: 101 }],
                agent_used: 'HiringReviewAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isReportPreviewDraft) {
          const repSd = {
            draft_id: 'draft-rep-1',
            module: 'analytics_reports',
            module_label: 'Recruitment Analytics & Reports',
            target_screen: 'reports',
            target_form: 'ReportsScreen',
            action_label: 'Open Analytics & Reports',
            mode: 'preview',
            status: 'draft_generated',
            saved: false,
            requires_human_action: true,
            summary: 'Report Preview: Candidate Pipeline',
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              report_key: 'candidate_pipeline',
              kpis: { total_candidates: 2, shortlisted: 1, scheduled_interviews: 1, selected: 0 }
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared live Recruitment Pipeline Report preview.',
                structured_draft: repSd,
                structured_drafts: [repSd],
                navigation_links: [{ label: 'Open Analytics & Reports', screen: 'reports', action: 'apply_universal_draft', module: 'analytics_reports' }],
                agent_used: 'RecruitmentMonitorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isEmptyDraftCase) {
          const emptyJm = {
            draft_id: 'draft-jm-empty-1',
            module: 'job_masters',
            target_screen: 'jobs',
            action_label: 'Apply to Job Master',
            mode: 'create',
            data: {}
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'conversational_answer',
                answer_text: 'Incomplete draft payload returned.',
                key_points: [],
                structured_draft: emptyJm,
                navigation_links: [{ label: 'Apply to Job Master', screen: 'jobs', action: 'apply_job_draft' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isAltJobCreate) {
          const altJm = {
            draft_id: 'draft-jm-sr-hr-2',
            module: 'job_masters',
            target_screen: 'jobs',
            action_label: 'Apply to Job Master',
            mode: 'create',
            saved: false,
            requires_human_action: true,
            suggested_fields: ['job_overview', 'job_description'],
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              job_title: 'Senior HR Partner',
              department: 'People Team',
              job_overview: 'Partner with department heads on organizational design.',
              job_description: 'Suggested description for Senior HR Partner.',
              key_responsibilities: ['Lead talent strategy'],
              required_skills: ['People Analytics'],
              required_qualifications: ["Bachelor's degree"],
              status: 'active'
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: "Prepared an editable Job Master draft for 'Senior HR Partner' (People Team).",
                key_points: ['Job Title: Senior HR Partner'],
                structured_draft: altJm,
                structured_drafts: [altJm],
                navigation_links: [{ label: 'Apply to Job Master', screen: 'jobs', action: 'apply_job_draft' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (isHrManagerCompound) {
          const jmDraft = {
            draft_id: 'draft-jm-hr-1',
            module: 'job_masters',
            target_screen: 'jobs',
            action_label: 'Apply to Job Master',
            mode: 'create',
            existing_job_id: null,
            saved: false,
            requires_human_action: true,
            suggested_fields: ['job_overview', 'job_description', 'key_responsibilities', 'required_skills', 'required_qualifications'],
            validation: { valid: true, errors: [], warnings: ['Location was not specified—left blank for HR review.'] },
            data: {
              job_title: 'HR Manager',
              department: 'Human Resources',
              employment_type: '',
              location: '',
              min_experience: 5,
              max_experience: 8,
              job_overview: 'Lead HR operations, talent acquisition, and employee relations.',
              job_description: 'Suggested Job Description for HR Manager (Human Resources).',
              key_responsibilities: ['Lead employee lifecycle and compliance programs'],
              required_skills: ['HR Operations', 'Employee Relations', 'Compliance'],
              preferred_skills: ['HRIS'],
              required_qualifications: ["Bachelor's degree in HR or related field"],
              preferred_qualifications: [],
              additional_requirements: '',
              status: 'active'
            }
          };
          const wfDraft = {
            draft_id: 'draft-wf-hr-1',
            module: 'workflows',
            target_screen: 'workflows',
            mode: 'create',
            job_master_id: null,
            job_title: 'HR Manager',
            round_count: 3,
            saved: false,
            requires_human_action: true,
            validation: { valid: true, errors: [], warnings: [] },
            data: {
              name: 'HR Manager Interview Workflow',
              description: '3-round workflow for HR Manager.',
              job_master_id: null,
              status: 'inactive',
              rounds: [
                { sequence_order: 1, round_name: 'Initial HR Screening', interview_type: 'HR Screening', duration_minutes: 30, description: 'Screen alignment', interviewer_instructions: 'Check basics', min_passing_criteria: 'Pass', is_mandatory: true, approval_required: true, decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review'] },
                { sequence_order: 2, round_name: 'HR Operations & Compliance Assessment', interview_type: 'Project / Domain Discussion', duration_minutes: 45, description: 'Compliance review', interviewer_instructions: 'Probe compliance', min_passing_criteria: 'Strong operational bar', is_mandatory: true, approval_required: true, decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review'] },
                { sequence_order: 3, round_name: 'Leadership & Final Culture Fit Interview', interview_type: 'Final Management Round', duration_minutes: 45, description: 'Leadership alignment', interviewer_instructions: 'Evaluate culture & leadership', min_passing_criteria: 'Leadership sign-off', is_mandatory: true, approval_required: true, decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review'] }
              ]
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: "Prepared an editable Job Master draft for 'HR Manager' (Human Resources) along with a 3-round workflow draft (Draft – Not Saved).",
                key_points: ['Job Title: HR Manager', 'Round 1: Initial HR Screening'],
                structured_draft: jmDraft,
                structured_drafts: [jmDraft, wfDraft],
                navigation_links: [
                  { label: 'Apply to Job Master', screen: 'jobs', action: 'apply_job_draft' },
                  { label: 'Open in Workflow Builder', screen: 'workflows', action: 'apply_workflow_draft' }
                ],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator',
                input_mode: body.input_mode || 'text'
              }
            })
          };
        }

        if (isOpenAssignQ) {
          const hrJob = jobMastersStore.find((j) => (j.job_title || '').toLowerCase() === 'hr manager');
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'suggested_action',
                answer_text: `No interview assignments found for '${hrJob?.job_title || 'HR Manager'}'.`,
                key_points: [],
                structured_draft: null,
                navigation_links: [{ label: 'Open Interview Assignments', screen: 'assignments', job_master_id: hrJob?.id || null, job_title: hrJob?.job_title || 'HR Manager' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator',
                input_mode: body.input_mode || 'text'
              }
            })
          };
        }

        if (isAmbiguousWf) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'follow_up_question',
                answer_text: 'Which job role should I draft an interview workflow for, and how many rounds do you need?',
                key_points: [],
                follow_up_questions: ['Create a three-round interview workflow for Senior Full Stack Engineer'],
                needs_clarification: true,
                structured_draft: null,
                draft_preview: null,
                navigation_links: [],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator',
                input_mode: body.input_mode || 'text'
              }
            })
          };
        }

        if (isActionableCreate || isChangeRound2 || isAddTech) {
          const prevRounds = Array.isArray(body.active_draft?.data?.rounds) ? body.active_draft.data.rounds : [];
          let nextRounds = prevRounds;
          if (isActionableCreate) {
            nextRounds = [
              {
                sequence_order: 1,
                round_name: 'HR Screening',
                interview_type: 'HR Screening',
                duration_minutes: 30,
                description: 'Initial HR alignment and communication screen.',
                interviewer_instructions: 'Verify role interest and baseline alignment.',
                min_passing_criteria: 'Clear alignment and communication.',
                is_mandatory: true,
                approval_required: true,
                allow_multiple_interviewers: false,
                scoring_enabled: false,
                written_feedback_mandatory: true,
                decision_mandatory: true,
                decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
              },
              {
                sequence_order: 2,
                round_name: 'Functional Interview',
                interview_type: 'Project / Domain Discussion',
                duration_minutes: 45,
                description: 'Deep dive into functional skills.',
                interviewer_instructions: 'Probe project ownership.',
                min_passing_criteria: 'Demonstrated functional mastery.',
                is_mandatory: true,
                approval_required: true,
                allow_multiple_interviewers: false,
                scoring_enabled: false,
                written_feedback_mandatory: true,
                decision_mandatory: true,
                decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
              },
              {
                sequence_order: 3,
                round_name: 'Management Round',
                interview_type: 'Final Management Round',
                duration_minutes: 45,
                description: 'Leadership and executive panel.',
                interviewer_instructions: 'Assess strategic fit.',
                min_passing_criteria: 'Executive leadership sign-off.',
                is_mandatory: true,
                approval_required: true,
                allow_multiple_interviewers: false,
                scoring_enabled: false,
                written_feedback_mandatory: true,
                decision_mandatory: true,
                decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
              }
            ];
          } else if (isChangeRound2 && prevRounds.length >= 2) {
            nextRounds = prevRounds.map((r, i) => (i === 1 ? { ...r, duration_minutes: 60 } : r));
          } else if (isAddTech) {
            const copy = [...prevRounds];
            copy.splice(Math.max(0, copy.length - 1), 0, {
              sequence_order: copy.length,
              round_name: 'Technical Assessment',
              interview_type: 'Coding / Practical Assessment',
              duration_minutes: 60,
              description: 'Hands-on technical evaluation.',
              interviewer_instructions: 'Assess practical problem solving.',
              min_passing_criteria: 'Practical execution passes bar.',
              is_mandatory: true,
              approval_required: true,
              allow_multiple_interviewers: false,
              scoring_enabled: false,
              written_feedback_mandatory: true,
              decision_mandatory: true,
              decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
            });
            nextRounds = copy.map((r, i) => ({ ...r, sequence_order: i + 1 }));
          }
          const jobObj = [master1, master2].find((j) => Number(j.id) === Number(body.job_master_id || 1)) || master1;
          const wfPayload = {
            name: body.active_draft?.data?.name || `${jobObj?.job_title || 'Senior Full Stack Engineer'} Interview Workflow`,
            description: body.active_draft?.data?.description || 'Structured interview workflow generated by Assistant.',
            job_master_id: body.active_draft?.data?.job_master_id ?? jobObj?.id ?? 1,
            status: 'inactive',
            rounds: nextRounds
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: isActionableCreate ? 'structured_draft' : 'draft_update',
                answer_text: isActionableCreate
                  ? `Populated ${nextRounds.length}-round draft in Workflow Builder (Draft – Not Saved).`
                  : `Updated Workflow Builder draft (${nextRounds.length} rounds, Draft – Not Saved).`,
                key_points: nextRounds.map((r, i) => `Round ${i + 1}: ${r.round_name} (${r.duration_minutes} min)`),
                follow_up_questions: ['Show me the complete workflow.'],
                needs_clarification: false,
                structured_draft: {
                  draft_id: body.active_draft?.draft_id || 'draft-wf-ui-1',
                  module: 'workflows',
                  target_screen: 'workflows',
                  mode: 'create',
                  job_master_id: wfPayload.job_master_id,
                  job_title: jobObj?.job_title || 'Senior Full Stack Engineer',
                  round_count: nextRounds.length,
                  saved: false,
                  requires_human_action: true,
                  validation: { valid: true, errors: [], warnings: [] },
                  data: wfPayload
                },
                draft_preview: null,
                navigation_links: [{ label: 'Open in Workflow Builder', screen: 'workflows' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator',
                input_mode: body.input_mode || 'text'
              }
            })
          };
        }

        if (isShowWf) {
          const curRounds = body.active_draft?.data?.rounds || [];
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'conversational_answer',
                answer_text: `Current workflow draft '${body.active_draft?.data?.name}' (Draft – Not Saved): ${curRounds.length} round(s).`,
                key_points: curRounds.map((r, i) => `Round ${i + 1}: ${r.round_name} (${r.duration_minutes} min)`),
                follow_up_questions: [],
                structured_draft: null,
                draft_preview: null,
                navigation_links: [{ label: 'Open Interview Workflow', screen: 'workflows' }],
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator',
                input_mode: body.input_mode || 'text'
              }
            })
          };
        }

        const reply = {
          conversation_id: 8001,
          response_type: 'conversational_answer',
          answer_text: isLegacyDraft
            ? 'Prepared a 3-round draft interview workflow preview for Senior Full Stack Engineer. Nothing has been saved.'
            : `Pipeline currently tracks ${sampleCandidates.length} candidates across 2 active jobs.`,
          key_points: isLegacyDraft
            ? ['Round 1: Screening (30 min)', 'Round 2: Technical Interview (60 min)']
            : ['1 completed interview awaiting feedback.', '1 candidate ready for review.'],
          follow_up_questions: ['Suggest tailored interview questions'],
          draft_preview: isLegacyDraft
            ? { kind: 'interview_workflow_draft', title: 'Draft Workflow Preview: Senior Full Stack Engineer', saved: false, requires_human_action: true }
            : null,
          structured_draft: null,
          navigation_links: [{ label: 'Open Candidates', screen: 'candidates' }],
          agent_used: 'RecruitmentMonitorAgent',
          model_used: 'gemini-3.5-flash-lite',
          input_mode: body.input_mode || 'text'
        };
        return { ok: true, json: async () => ({ success: true, reply }) };
      }
      const asstCandSumMatch = u.match(/\/api\/assistant\/candidates\/(\d+)\/summary/);
      if (asstCandSumMatch) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            summary: {
              candidate_id: Number(asstCandSumMatch[1]),
              generated_at: nowIso,
              model_used: 'deterministic-db-summary',
              sections: {
                '1_candidate_overview': 'Alice Tester applied for Senior Backend Engineer.',
                '2_relevant_experience': '6 years software engineering.',
                '5_resume_screening_summary': { fitScore: 86, fitBand: 'Strong Fit' },
                '6_interview_performance_summary': { narrative: 'Strong technical panel evaluation.' },
                '10_missing_skills_or_experience': ['No missing info.'],
                '11_conflicting_interviewer_observations': 'No conflicting observations.',
                '13_recommended_next_step': 'Proceed to Final Hiring Review.'
              },
              provenance_separation: { human_decisions: { final_review_status: 'Ready for Final Review' } }
            }
          })
        };
      }
      if (u.includes('/api/assistant/actions/prepare') && method === 'POST') {
        const actObj = {
          id: 9001 + assistantActionsStore.length,
          action_type: body.action_type,
          action_title: 'Send Feedback Follow-Up Reminder',
          target_label: 'Alice Tester',
          expected_result: 'Send an internal in-app reminder to interviewer(s).',
          status: 'Pending Confirmation',
          payload: body.payload || {}
        };
        assistantActionsStore.unshift(actObj);
        assistantActionHistoryStore.unshift({ id: nextHistoryId++, actor_name: 'John Doe', event_type: 'prepared', action_type: actObj.action_type, details: 'Prepared reminder', created_at: nowIso });
        return { ok: true, json: async () => ({ success: true, action: actObj }) };
      }
      const asstConfirmMatch = u.match(/\/api\/assistant\/actions\/(\d+)\/confirm$/);
      if (asstConfirmMatch && method === 'POST') {
        const target = assistantActionsStore.find((a) => a.id === Number(asstConfirmMatch[1]));
        if (target) {
          target.status = 'Executed';
          target.execution_result = 'In-app feedback follow-up notification sent.';
          assistantActionHistoryStore.unshift({ id: nextHistoryId++, actor_name: 'John Doe', event_type: 'executed', action_type: target.action_type, details: target.execution_result, created_at: nowIso });
        }
        return { ok: true, json: async () => ({ success: true, action: target }) };
      }
      const asstCancelMatch = u.match(/\/api\/assistant\/actions\/(\d+)\/cancel$/);
      if (asstCancelMatch && method === 'POST') {
        const target = assistantActionsStore.find((a) => a.id === Number(asstCancelMatch[1]));
        if (target) target.status = 'Cancelled';
        return { ok: true, json: async () => ({ success: true, action: target }) };
      }
      if (u.includes('/api/assistant/actions/history')) {
        return { ok: true, json: async () => ({ success: true, history: assistantActionHistoryStore }) };
      }
      if (u.includes('/api/assistant/actions')) {
        return { ok: true, json: async () => ({ success: true, actions: assistantActionsStore }) };
      }
      if (u.includes('/api/assistant/activity')) {
        return { ok: true, json: async () => ({ success: true, tasks: assistantTasksStore, logs: assistantLogsStore }) };
      }
      if (u.includes('/api/my-interviews')) {
        const myList = roundInstanceStore.filter((r) =>
          (r.interviewers || []).some((iv) => iv.interviewer_user_id === 'user-uuid-1')
        );
        const todayStr = new Date().toISOString().slice(0, 10);
        const enriched = myList.map((r) => {
          const fbEntry = feedbackStore.find((f) => f.interview_round_id === r.id && f.interviewer_user_id === 'user-uuid-1');
          return {
            ...r,
            viewer_date: r.interview_date,
            viewer_start_time: r.start_time,
            viewer_end_time: r.end_time,
            viewer_timezone: r.timezone || 'UTC',
            has_preparation_notes: Boolean(prepNotesStore[`${r.id}:user-uuid-1`]?.notes),
            my_feedback_id: fbEntry ? fbEntry.id : null,
            my_feedback_status: fbEntry ? fbEntry.status : 'Pending'
          };
        });
        return {
          ok: true,
          json: async () => ({
            success: true,
            interviews: enriched,
            count: enriched.length,
            total_assigned: enriched.length,
            summary: {
              total_assigned: enriched.length,
              today: enriched.filter((x) => x.interview_date === todayStr).length,
              upcoming: enriched.filter((x) => !['Completed', 'Cancelled'].includes(x.status)).length,
              completed: enriched.filter((x) => x.status === 'Completed').length,
              cancelled_or_rescheduled: enriched.filter((x) =>
                ['Cancelled', 'Rescheduled'].includes(x.status)
              ).length
            },
            availability: {
              upcoming_interviews: enriched.filter((x) => x.status !== 'Completed'),
              conflicts: [],
              daily_workload: enriched
                .filter((x) => x.interview_date)
                .map((x) => ({ date: x.interview_date, count: 1 }))
            },
            job_titles: Array.from(new Set(enriched.map((i) => i.job_title).filter(Boolean))),
            round_names: Array.from(new Set(enriched.map((i) => i.round_name).filter(Boolean)))
          })
        };
      }
      let notifPrefsState = {
        recruitment_enabled: true,
        interview_enabled: true,
        feedback_enabled: true,
        approval_enabled: true,
        final_hiring_enabled: true,
        assistant_enabled: true,
        category_toggles: {
          Recruitment: true,
          Interview: true,
          Feedback: true,
          Approval: true,
          'Final Hiring': true,
          Assistant: true
        },
        mandatory_categories: ['Approval', 'Final Hiring'],
        in_app_enabled: true,
        reminder_enabled: true,
        browser_push_enabled: false,
        daily_summary_enabled: true,
        quiet_hours_enabled: false,
        quiet_hours_start: '22:00',
        quiet_hours_end: '08:00',
        timezone: 'UTC',
        interview_reminder_minutes: [1440, 120, 30, 15],
        feedback_overdue_hours: 12,
        approval_pending_hours: 24
      };
      let notifRulesState = {
        interview_intervals: [1440, 120, 30, 15],
        starting_soon_minutes: 15,
        feedback_due_hours: 12,
        feedback_escalation_hours: 36,
        approval_reminder_hours: 24,
        approval_escalation_hours: 48,
        scheduling_overdue_hours: 48,
        final_review_reminder_hours: 48,
        max_user_feedback_hours: 36,
        max_user_approval_hours: 48,
        scheduler_interval_seconds: 60,
        escalation_enabled: true,
        mandatory_categories: ['Approval', 'Final Hiring']
      };
      let dailyBannerDismissed = false;

      if (u.includes('/api/email/summary') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            provider_settings: { mode: 'development', active_provider: 'mock', status_message: 'Email provider is not configured.' },
            counts: { total: 1, Draft: 0, Queued: 0, Simulated: 1, Cancelled: 0, Failed: 0 },
            templates_total: 12,
            templates_active: 12
          })
        };
      }
      if (u.includes('/api/email/templates/preview') && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            subject: 'Preview Subject: Alice Johnson',
            body_text: 'Preview Body for Alice Johnson in Development Mode.',
            mode: 'development'
          })
        };
      }
      if (u.includes('/api/email/templates') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            templates: [
              {
                id: 1,
                template_key: 'candidate_shortlisted',
                name: 'Candidate Shortlisted',
                category: 'Candidate',
                subject_template: 'Shortlisted: {{job_title}}',
                body_template: 'Hi {{candidate_name}}, shortlisted!',
                is_active: true
              }
            ],
            categories: ['Candidate', 'Interview', 'Feedback', 'Decision', 'Internal']
          })
        };
      }
      if (u.includes('/api/email/automation-rules') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            rules: [
              {
                event_key: 'candidate_shortlisted',
                event_label: 'Candidate Shortlisted',
                template_key: 'candidate_shortlisted',
                template_name: 'Candidate Shortlisted',
                is_enabled: true,
                default_status: 'Simulated',
                recipient_type: 'candidate',
                description: 'Auto generate shortlist notice.'
              }
            ]
          })
        };
      }
      if (u.includes('/api/email/outbox') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            emails: [
              {
                id: 801,
                recipient_email: 'alice@example.com',
                recipient_name: 'Alice Johnson',
                subject: 'Update on your application',
                template_name: 'Candidate Shortlisted',
                candidate_name: 'Alice Johnson',
                job_title_snapshot: 'Senior Engineer',
                trigger_source: 'workflow_event',
                status: 'Simulated',
                provider_name: 'MockEmailProvider',
                body_text: 'Simulated shortlist body.',
                created_at: '2026-12-08 12:00:00'
              }
            ],
            counts: { total: 1, Draft: 0, Queued: 0, Simulated: 1, Cancelled: 0, Failed: 0 },
            provider_settings: { mode: 'development', active_provider: 'mock', status_message: 'Email provider is not configured.' }
          })
        };
      }
      if (u.includes('/api/email/outbox') && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            email: { id: 802, status: 'Draft', recipient_email: 'alice@example.com' }
          })
        };
      }
      if (u.includes('/api/email/settings/test') && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            development_simulation_ready: true,
            production_ready: false,
            external_delivery_enabled: false,
            message: 'Development Mode is active (MockEmailProvider ready). Email provider is not configured.'
          })
        };
      }
      if (u.includes('/api/email/settings') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            settings: {
              mode: 'development',
              active_provider: 'mock',
              provider_configured: false,
              provider_verified: false,
              from_name: 'ProofHire Recruiting',
              from_email: 'noreply@proofhire.local',
              company_name: 'ProofHire',
              smtp_host_placeholder: '',
              status_message: 'Email provider is not configured.'
            }
          })
        };
      }
      if (u.includes('/api/notifications/preferences') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            preferences: notifPrefsState,
            timezones: ['UTC', 'America/New_York', 'Asia/Kolkata']
          })
        };
      }
      if (u.includes('/api/notifications/preferences') && method === 'PUT') {
        const body = options?.body ? JSON.parse(options.body) : {};
        notifPrefsState = { ...notifPrefsState, ...body };
        return { ok: true, json: async () => ({ success: true, preferences: notifPrefsState }) };
      }
      if (u.includes('/api/notifications/rules') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            rules: notifRulesState,
            categories: ['Recruitment', 'Interview', 'Feedback', 'Approval', 'Final Hiring', 'Assistant'],
            priorities: ['Critical', 'High', 'Medium', 'Low']
          })
        };
      }
      if (u.includes('/api/notifications/rules') && method === 'PUT') {
        const body = options?.body ? JSON.parse(options.body) : {};
        notifRulesState = { ...notifRulesState, ...body };
        return { ok: true, json: async () => ({ success: true, rules: notifRulesState }) };
      }
      if (u.includes('/api/notifications/daily-summary/dismiss') && method === 'POST') {
        dailyBannerDismissed = true;
        return { ok: true, json: async () => ({ success: true, should_show_daily_banner: false }) };
      }
      if (u.includes('/api/notifications/daily-summary') && method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            summary: {
              date: '2026-12-08',
              timezone: notifPrefsState.timezone,
              should_show_daily_banner: !dailyBannerDismissed,
              todays_interviews: [],
              upcoming_interviews: [],
              pending_feedback: [{ round_id: 701, candidate_name: 'Alice Johnson' }],
              pending_approvals: [],
              overdue_actions: [],
              final_reviews_requiring_attention: [],
              assistant_recommendations: []
            }
          })
        };
      }
      if (u.includes('/api/notifications/reminders/run') && method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            summary: { sent_reminders: 1, failed_reminders: 0, escalations_created: 0 }
          })
        };
      }
      if (u.includes('/api/notifications/reminders') && method === 'GET') {
        return { ok: true, json: async () => ({ success: true, reminders: [] }) };
      }
      if (u.includes('/api/notifications/escalations') && method === 'GET') {
        return { ok: true, json: async () => ({ success: true, escalations: [] }) };
      }
      if (u.includes('/api/notifications/delivery-logs') && method === 'GET') {
        return { ok: true, json: async () => ({ success: true, logs: [] }) };
      }
      const archiveMatch = u.match(/\/api\/notifications\/(\d+)\/archive/);
      if (archiveMatch && method === 'POST') {
        const nid = Number(archiveMatch[1]);
        const target = notificationStore.find((n) => n.id === nid);
        if (target) target.is_archived = u.includes('archived=true');
        return { ok: true, json: async () => ({ success: true, id: nid }) };
      }
      const singleReadMatch = u.match(/\/api\/notifications\/(\d+)\/read$/);
      if (singleReadMatch && method === 'POST') {
        const nid = Number(singleReadMatch[1]);
        const target = notificationStore.find((n) => n.id === nid);
        if (target) target.is_read = true;
        return {
          ok: true,
          json: async () => ({
            success: true,
            unread_count: notificationStore.filter((n) => !n.is_read && !n.is_archived).length
          })
        };
      }
      if (u.includes('/api/notifications/read-all') && method === 'POST') {
        notificationStore.forEach((n) => {
          n.is_read = true;
        });
        return { ok: true, json: async () => ({ success: true, unread_count: 0 }) };
      }
      if (u.includes('/api/notifications') && method === 'GET') {
        const showArch = u.includes('view_filter=archived');
        const filteredNotifs = notificationStore.filter((n) => (showArch ? n.is_archived : !n.is_archived));
        return {
          ok: true,
          json: async () => ({
            success: true,
            notifications: filteredNotifs,
            unread_count: notificationStore.filter((n) => !n.is_read && !n.is_archived).length,
            counts: {
              all: notificationStore.filter((n) => !n.is_archived).length,
              unread: notificationStore.filter((n) => !n.is_read && !n.is_archived).length,
              read: notificationStore.filter((n) => n.is_read && !n.is_archived).length,
              reminders: 0,
              action_required: 0,
              archived: notificationStore.filter((n) => n.is_archived).length
            },
            categories: ['Recruitment', 'Interview', 'Feedback', 'Approval', 'Final Hiring', 'Assistant'],
            priorities: ['Critical', 'High', 'Medium', 'Low']
          })
        };
      }
      if (u.includes('/api/dashboard/executive')) {
        if (activeBackendRole === ROLES.APPROVER) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              role_scope: 'approver',
              kpis: {
                assigned_approvals: 1,
                pending_approvals: 1,
                approved_by_me: 0,
                rejected_or_hold: 0
              },
              pending_list: [
                {
                  assignment_id: 1,
                  feedback_id: 2100,
                  candidate_name: 'Alice Tester',
                  job_title: 'Senior Full Stack Engineer',
                  round_name: 'Technical Round',
                  interviewer_decision: 'Pass'
                }
              ],
              recent_history: []
            })
          };
        }
        if (activeBackendRole === ROLES.INTERVIEWER) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              role_scope: 'interviewer',
              kpis: {
                my_assigned_interviews: 1,
                upcoming_interviews: 1,
                pending_feedback: 1,
                completed_interviews: 0
              },
              upcoming_list: roundInstanceStore.slice(0, 1),
              pending_feedback_list: roundInstanceStore.slice(0, 1)
            })
          };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            role_scope: activeBackendRole === ROLES.SUPER_ADMIN ? 'super_admin' : 'admin',
            kpis: {
              total_jobs: { label: 'Total Jobs', value: 2, delta_pct: null, screen: 'jobs' },
              active_jobs: { label: 'Active Jobs', value: 2, delta_pct: null, screen: 'jobs' },
              total_candidates: { label: 'Total Candidates', value: sampleCandidates.length, delta_pct: null, screen: 'candidates' },
              new_candidates: { label: 'New Candidates', value: 1, delta_pct: null, screen: 'candidates' },
              shortlisted_candidates: { label: 'Shortlisted Candidates', value: shortlistStore.length, delta_pct: null, screen: 'shortlist' },
              candidates_in_interview: { label: 'Candidates in Interview', value: 1, delta_pct: null, screen: 'assignments' },
              pending_approvals: { label: 'Pending Approvals', value: 1, delta_pct: null, screen: 'approvals' },
              selected_candidates: { label: 'Selected Candidates', value: 0, delta_pct: null, screen: 'final-review' },
              rejected_candidates: { label: 'Rejected Candidates', value: 0, delta_pct: null, screen: 'final-review' },
              open_positions: { label: 'Open Positions', value: 2, delta_pct: null, screen: 'jobs' }
            },
            charts: {
              candidates_over_time: [{ date: nowIso.slice(0, 10), count: sampleCandidates.length }],
              applications_by_job: [{ label: 'Senior Full Stack Engineer', count: sampleCandidates.length }],
              candidate_pipeline_distribution: [{ label: 'Shortlisted', count: shortlistStore.length }],
              shortlisted_vs_rejected: [{ label: 'Shortlisted', count: shortlistStore.length }],
              interview_completion_status: [{ label: 'Scheduled', count: 1 }],
              hiring_decisions_distribution: [],
              open_vs_closed_jobs: [{ label: 'Open / Active Jobs', count: 2 }]
            },
            filter_options: {
              jobs: [master1, master2].map((j) => ({ id: j.id, job_title: j.job_title, department: j.department })),
              departments: ['Engineering', 'Quality Engineering']
            },
            ...(activeBackendRole === ROLES.SUPER_ADMIN
              ? {
                system_overview: {
                  users_summary: [{ role: 'super_admin', is_active: 1, cnt: 1 }],
                  email_outbox_summary: { Simulated: 1 },
                  email_provider: { mode: 'development' },
                  audit_logs_total: 12
                }
              }
              : {})
          })
        };
      }
      if (u.includes('/api/analytics/recruitment')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            counting_methodology: 'Unique candidate applications across stages.',
            funnel: [
              { stage_key: 'application_received', label: 'Application Received', count: sampleCandidates.length, conversion_from_prev_pct: null },
              { stage_key: 'shortlisted', label: 'Shortlisted', count: shortlistStore.length, conversion_from_prev_pct: 50.0 }
            ],
            interview_analytics: {
              total_scheduled: 1,
              completed: 0,
              upcoming: 1,
              cancelled: 0,
              rescheduled: 0,
              pending_feedback: 1,
              pending_approvals: 1,
              completion_rate_pct: 0.0,
              average_rating: null,
              average_duration_minutes: 60.0,
              interviews_by_round: [{ label: 'Technical Round', count: 1 }],
              interviews_by_job: [{ label: 'Senior Full Stack Engineer', count: 1 }],
              interview_decisions: [],
              feedback_submission_status: [{ label: 'Pending Feedback', count: 1 }],
              interviewer_workload: [
                { interviewer_user_id: 'iv-1', interviewer_name: 'Panelist One', assigned_rounds: 1, completed_rounds: 0 }
              ]
            },
            hiring_performance: {
              total_selected: 0,
              total_rejected: 0,
              talent_pool: 0,
              on_hold: 0,
              stage_note: 'Selected vs Hired Stage Distinction: only Final Review Selected candidates are counted.',
              avg_days_to_shortlist: 1.0,
              avg_days_to_final_decision: null,
              job_wise_progress: [
                {
                  job_master_id: 1,
                  job_title: 'Senior Full Stack Engineer',
                  department: 'Engineering',
                  job_status: 'active',
                  applications: sampleCandidates.length,
                  shortlisted: shortlistStore.length,
                  selected: 0,
                  rejected: 0
                }
              ]
            }
          })
        };
      }
      if (u.includes('/api/analytics/funnel/')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            stage: { stage_key: 'shortlisted', label: 'Shortlisted' },
            candidates: sampleCandidates.slice(0, 1).map((c) => ({
              candidate_id: c.id,
              candidate_name: c.name,
              job_title: c.job_title_snapshot,
              stage_status: 'Shortlisted',
              updated_at: nowIso
            }))
          })
        };
      }
      if (u.match(/\/api\/candidates\/\d+\/timeline/)) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            events: [
              {
                id: 7001,
                event_type: 'candidate_uploaded',
                event_title: 'Application Received & Screened',
                description: 'Resume parsed and evaluated for Senior Full Stack Engineer.',
                status: 'Evaluated',
                source: 'System',
                actor_name: 'HR Admin',
                job_master_id: 1,
                job_title_snapshot: 'Senior Full Stack Engineer',
                occurred_at_utc: nowIso,
                target_screen: 'candidates'
              }
            ],
            total: 1,
            page: 1,
            page_size: 40,
            available_jobs: [{ job_master_id: 1, job_title: 'Senior Frontend Engineer' }],
            available_event_types: ['candidate_uploaded']
          })
        };
      }
      if (u.includes('/api/audit-logs')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            logs: [
              {
                id: 8001,
                category: 'Job Management',
                action: 'job_created',
                source: 'User',
                actor_name: 'Super Admin',
                summary: 'Created job master Senior Frontend Engineer',
                created_at: nowIso,
                metadata: { department: 'Engineering' }
              }
            ],
            total: 1,
            page: 1,
            page_size: 40,
            categories: ['Job Management', 'Security'],
            actions: ['job_created', 'unauthorized_access_blocked']
          })
        };
      }
      if (u.includes('/api/reports/export')) {
        return {
          ok: true,
          text: async () => 'Metric,Value\nTotal Candidates,2\n',
          headers: { get: () => 'text/csv; charset=utf-8' }
        };
      }
      if (u.endsWith('/api/candidates')) {
        const list = activeBackendRole === ROLES.INTERVIEWER ? [sampleCandidates[0]] : sampleCandidates;
        return { ok: true, json: async () => ({ success: true, candidates: list.map(decorateCandidate) }) };
      }
      if (u.match(/\/api\/candidates\/\d+\/resume$/)) {
        const id = Number(u.split('/').slice(-2, -1)[0]);
        const found = sampleCandidates.find((c) => c.id === id);
        return {
          ok: true,
          json: async () => ({
            success: true,
            candidate_id: id,
            name: found?.name || '',
            filename: found?.filename || 'resume.pdf',
            resume_text: found?.resume_text || ''
          })
        };
      }
      if (u.match(/\/api\/candidates\/\d+$/)) {
        const id = Number(u.split('/').pop());
        const found = sampleCandidates.find((c) => c.id === id);
        return { ok: true, json: async () => ({ success: true, candidate: decorateCandidate(found) }) };
      }
      return { ok: true, json: async () => ({ success: true }) };
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    jest.restoreAllMocks();
  });

  test('redirects unauthenticated users from protected route to Login', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/candidates']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Sign in to your workspace');
    expect(container.textContent).not.toContain('Alice Tester');
  });

  test('supports Signup with validation and Email Verification flow', async () => {
    mockAuthState.signUp.mockResolvedValue({
      data: { user: fakeSession.user, session: null },
      error: null
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/signup']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    await act(async () => {
      setInputValue(container.querySelector('#signup-name'), 'Jane Recruiter');
      setInputValue(container.querySelector('#signup-email'), 'jane@company.com');
      setInputValue(container.querySelector('#signup-password'), 'Password123!');
      setInputValue(container.querySelector('#signup-confirm-password'), 'Different123!');
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain('Passwords do not match');

    await act(async () => {
      setInputValue(container.querySelector('#signup-confirm-password'), 'Password123!');
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(mockAuthState.signUp).toHaveBeenCalled();
    expect(container.textContent).toContain('Verify your email address');
  });

  test('supports Forgot Password and Reset Password flows', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/forgot-password']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    await act(async () => {
      setInputValue(container.querySelector('#forgot-email'), 'john.doe@example.com');
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(container.textContent).toContain('a password reset link has been sent');

    mockAuthState.session = fakeSession;
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <MemoryRouter initialEntries={['/reset-password']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    await act(async () => {
      setInputValue(container.querySelector('#reset-password'), 'NewSecurePass123!');
      setInputValue(container.querySelector('#reset-confirm-password'), 'NewSecurePass123!');
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(mockAuthState.updateUser).toHaveBeenCalledWith({ password: 'NewSecurePass123!' });
  });

  test('Admin / HR workflow works and hides Super Admin User Management', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.signInWithPassword.mockImplementation(async () => {
      mockAuthState.session = fakeSession;
      return { data: { session: fakeSession, user: fakeSession.user }, error: null };
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/login']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    await act(async () => {
      setInputValue(container.querySelector('#login-email'), 'john.doe@example.com');
      setInputValue(container.querySelector('#login-password'), 'ValidPass123!');
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();

    // Header shows user's name, initials, and Admin / HR role badge
    expect(container.textContent).toContain('John Doe');
    expect(container.textContent).toContain('JD');
    expect(container.textContent).toContain('Admin / HR');
    expect(container.textContent).not.toContain('User Management');

    // API calls carried Authorization: Bearer <access_token>
    const authHeadersSeen = global.fetch.mock.calls.map(([, opts]) => opts?.headers?.Authorization);
    expect(authHeadersSeen.length).toBeGreaterThan(0);
    expect(authHeadersSeen.every((h) => h === 'Bearer supabase-jwt-access-token')).toBe(true);

    // Job Master & Candidates screens work for Admin
    const jmNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Job Master')
    );
    await act(async () => {
      jmNav.click();
    });
    expect(container.textContent).toContain('Senior Full Stack Engineer');

    const candNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Candidates')
    );
    await act(async () => {
      candNav.click();
    });
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('Bob Quality');
    expect(container.textContent).toContain('Re-evaluate All');

    // Logout works
    const profileTrigger = container.querySelector('button[aria-haspopup="menu"]');
    await act(async () => {
      profileTrigger.click();
    });
    const logoutBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Log out')
    );
    await act(async () => {
      logoutBtn.click();
    });
    await flush();
    expect(mockAuthState.signOut).toHaveBeenCalled();
    expect(container.textContent).toContain('Sign in to your workspace');
  });

  test('Super Admin sees User Management, users table, and Role Audit Logs', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/users']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Super Admin');
    expect(container.textContent).toContain('User Management');
    expect(container.textContent).toContain('Sarah Interviewer');
    expect(container.textContent).toContain('sarah@example.com');
    expect(container.textContent).toContain('Add User');

    const auditTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Role Audit Logs')
    );
    await act(async () => {
      auditTab.click();
    });
    expect(container.textContent).toContain('role_changed');
  });

  test('Interviewer sees only Assigned Interviews and unauthorized admin/screening UI is hidden', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/jobs']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Redirected away from /jobs to Assigned Interviews (candidates)
    expect(container.textContent).toContain('Interviewer / User');
    expect(container.textContent).toContain('Assigned Interviews');
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).not.toContain('Resume Screening');
    expect(container.textContent).not.toContain('Job Master');
    expect(container.textContent).not.toContain('User Management');
    expect(container.textContent).not.toContain('Re-evaluate All');
    expect(container.textContent).not.toContain('Clear All');
    expect(container.textContent).not.toContain('Upload Resumes');
    expect(container.textContent).not.toContain('Candidate Shortlist');
  });

  test('Admin / HR can shortlist candidate, edit notes/status, inspect history, and remove with mandatory reason', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    const setFieldValue = (el, value, proto) => {
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/candidates']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Open single shortlist modal for Alice Tester
    const shortlistBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent.trim() === 'Shortlist'
    );
    expect(shortlistBtns.length).toBeGreaterThan(0);
    await act(async () => {
      shortlistBtns[0].click();
    });
    expect(container.textContent).toContain('Shortlist Candidate');

    const notesArea = container.querySelector('#shortlist-notes-input');
    await act(async () => {
      setFieldValue(notesArea, 'Strong React architecture skills.', window.HTMLTextAreaElement.prototype);
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();

    // Navigate to Candidate Shortlist screen via sidebar
    const shortlistNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Candidate Shortlist')
    );
    expect(shortlistNav).toBeTruthy();
    await act(async () => {
      shortlistNav.click();
    });
    await flush();

    expect(container.textContent).toContain('Total Shortlisted');
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('Senior Full Stack Engineer');
    expect(container.textContent).toContain('Strong React architecture skills.');

    // Change status inline to Moved to Interview
    const rowStatusSelect = container.querySelector('tbody select');
    expect(rowStatusSelect).toBeTruthy();
    await act(async () => {
      setFieldValue(rowStatusSelect, 'Moved to Interview', window.HTMLSelectElement.prototype);
    });
    await flush();

    // Edit shortlist notes
    const editNotesBtn = container.querySelector('button[title="Edit Shortlist Notes"]');
    expect(editNotesBtn).toBeTruthy();
    await act(async () => {
      editNotesBtn.click();
    });
    const modalTextarea = container.querySelector('div[role="dialog"] textarea');
    await act(async () => {
      setFieldValue(modalTextarea, 'Updated technical panel notes.', window.HTMLTextAreaElement.prototype);
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Updated technical panel notes.');

    // View Candidate opens Candidate Profile with Shortlist Status & History
    const viewCandBtn = container.querySelector('button[title="View Candidate"]');
    await act(async () => {
      viewCandBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Shortlist Status & History');
    expect(container.textContent).toContain('Moved to Interview');

    // Attempt Remove with empty reason shows validation error, then succeed with reason
    const removeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Remove'
    );
    await act(async () => {
      removeBtn.click();
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(container.textContent).toContain('Please enter a mandatory reason');

    const reasonInput = container.querySelector('#remove-reason-input');
    await act(async () => {
      setFieldValue(reasonInput, 'Role filled internally.', window.HTMLTextAreaElement.prototype);
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Role filled internally.');
  });

  test('Admin / HR can bulk shortlist eligible candidates for a job', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/shortlist']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    const bulkBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Bulk Shortlist')
    );
    expect(bulkBtn).toBeTruthy();
    await act(async () => {
      bulkBtn.click();
    });

    const selectAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Select All Eligible')
    );
    expect(selectAllBtn).toBeTruthy();
    await act(async () => {
      selectAllBtn.click();
    });
    // Step 1 -> Step 2 review
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    // Step 2 confirm
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(container.textContent).toContain('Alice Tester');
  });

  test('Interviewer is redirected from /shortlist and sees no shortlist actions on candidate profile', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/shortlist']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Redirected away from /shortlist to Assigned Interviews (/candidates)
    expect(container.textContent).toContain('Assigned Interviews');
    expect(container.textContent).not.toContain('Bulk Shortlist');
    expect(container.textContent).not.toContain('Candidate Shortlist');

    // Open assigned candidate profile
    const aliceRow = Array.from(container.querySelectorAll('tr')).find((tr) =>
      tr.textContent.includes('Alice Tester')
    );
    await act(async () => {
      aliceRow.click();
    });
    await flush();

    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).not.toContain('Shortlist Candidate');
    expect(container.textContent).not.toContain('Shortlist Status & History');
  });

  test('Admin / HR can create, reorder, preview, activate, edit (v2), and duplicate an Interview Workflow', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    const setFieldValue = (el, value, proto) => {
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/workflows']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Create workflow
    const createBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Create Workflow') || b.textContent.includes('Create First Workflow')
    );
    expect(createBtn).toBeTruthy();
    await act(async () => {
      createBtn.click();
    });

    await act(async () => {
      setFieldValue(container.querySelector('#wf-name-input'), 'Full Stack Loop', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('#wf-job-select'), '1', window.HTMLSelectElement.prototype);
      setFieldValue(container.querySelector('input[aria-label="Round 1 name"]'), 'HR Screen', window.HTMLInputElement.prototype);
    });

    // Add second Custom Round
    const addRoundBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Add Round')
    );
    await act(async () => {
      addRoundBtn.click();
    });

    await act(async () => {
      setFieldValue(container.querySelector('input[aria-label="Round 2 name"]'), 'Architecture Panel', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('select[aria-label="Round 2 type"]'), 'Custom Round', window.HTMLSelectElement.prototype);
    });

    // Reorder Round 2 up -> becomes Round 1
    const moveUpBtn = container.querySelector('button[aria-label="Move round 2 up"]');
    expect(moveUpBtn).toBeTruthy();
    await act(async () => {
      moveUpBtn.click();
    });
    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('Architecture Panel');

    // Preview & Activate
    const reviewActivateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Review & Activate')
    );
    await act(async () => {
      reviewActivateBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Workflow Preview');
    expect(container.textContent).toContain('Senior Full Stack Engineer');
    expect(container.textContent).toContain('Full Stack Loop');

    const confirmActivateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Confirm & Activate Workflow')
    );
    await act(async () => {
      confirmActivateBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Full Stack Loop');
    expect(container.textContent).toContain('Version v1');
    expect(container.textContent).toContain('Active');

    // Duplicate creates Inactive draft
    const dupBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Duplicate')
    );
    await act(async () => {
      dupBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Full Stack Loop (Copy)');
  });

  test('Job Master and Candidate Shortlist integrate with Interview Workflows and preserve candidate versions', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    // Seed an active workflow on Job Master 1 and a shortlist for Alice Tester (101)
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          { round_name: 'HR Screening', interview_type: 'HR Screening', duration_minutes: 30 },
          { round_name: 'Technical Round', interview_type: 'Technical Interview', duration_minutes: 60 }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted', notes: 'Top candidate' })
    });

    // Check Job Master Detail displays assigned workflow
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/jobs']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    const jobTitleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Senior Full Stack Engineer'
    );
    await act(async () => {
      jobTitleBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('SE Hiring Loop');
    expect(container.textContent).toContain('Technical Round');

    // Navigate to Candidate Shortlist -> Initiate Interview Process for Alice Tester
    const slNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Candidate Shortlist')
    );
    await act(async () => {
      slNav.click();
    });
    await flush();

    const initIconBtn = container.querySelector('button[title="Initiate Interview Process"]');
    expect(initIconBtn).toBeTruthy();
    await act(async () => {
      initIconBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Active Job Workflow: SE Hiring Loop');
    const confirmInitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Initiate Interview Process'
    );
    await act(async () => {
      confirmInitBtn.click();
    });
    await flush();

    // Open Alice Candidate Profile -> verify pinned workflow version v1 is displayed
    const viewCandBtn = container.querySelector('button[title="View Candidate"]');
    await act(async () => {
      viewCandBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Interview Process & Workflow');
    expect(container.textContent).toContain('SE Hiring Loop • Version v1');
  });

  test('Interviewer is redirected from /workflows and does not see workflow management nav', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/workflows']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Assigned Interviews');
    expect(container.textContent).not.toContain('Interview Workflow');
    expect(container.textContent).not.toContain('Create Workflow');
  });

  test('Admin / HR assigns interviewer, schedules, reschedules with history, and cancels with reason', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    const setFieldValue = (el, value, proto) => {
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    // Seed workflow, shortlist, and initialized interview process
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          { round_name: 'HR Screening', interview_type: 'HR Screening', duration_minutes: 30 },
          { round_name: 'Technical Panel', interview_type: 'Technical Interview', duration_minutes: 60, allow_multiple_interviewers: true }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/interview-assignments']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('HR Screening');
    expect(container.textContent).toContain('Not Assigned');

    // Assign Sarah Interviewer to Round 1
    const assignBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent.trim() === 'Assign'
    );
    await act(async () => {
      assignBtns[0].click();
    });
    const sarahRadio = Array.from(container.querySelectorAll('div[role="dialog"] label')).find((l) =>
      l.textContent.includes('Sarah Interviewer')
    );
    await act(async () => {
      sarahRadio.click();
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(container.textContent).toContain('Sarah Interviewer');
    expect(container.textContent).toContain('Assigned');

    // Schedule Round 1
    const schedBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Schedule'
    );
    await act(async () => {
      schedBtn.click();
    });
    await act(async () => {
      setFieldValue(container.querySelector('#sched-date'), '2026-12-20', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('#sched-start'), '10:00', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('#sched-duration'), '30', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('#sched-location'), 'https://meet.google.com/round1', window.HTMLInputElement.prototype);
    });
    // Step 1 -> Review & Schedule
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Confirm Interview Schedule');
    // Step 2 -> Confirm Schedule
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Scheduled');

    // Reschedule Round 1
    const reschedBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Reschedule'
    );
    await act(async () => {
      reschedBtn.click();
    });
    await act(async () => {
      setFieldValue(container.querySelector('#sched-date'), '2026-12-21', window.HTMLInputElement.prototype);
      setFieldValue(container.querySelector('#resched-reason'), 'Candidate asked for next day', window.HTMLInputElement.prototype);
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Rescheduled');

    // View Details & History preserves actions
    const detailsBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.includes('Details & History')
    );
    await act(async () => {
      detailsBtns[0].click();
    });
    await flush();
    expect(container.textContent).toContain('Scheduling History & Audit Trail');
    expect(container.textContent).toContain('Interview Rescheduled');

    const closeDetailBtn = container.querySelector('div[role="dialog"] button[aria-label="Close detail modal"]');
    await act(async () => {
      closeDetailBtn.click();
    });

    // Cancel requires mandatory reason
    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Cancel'
    );
    await act(async () => {
      cancelBtn.click();
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    expect(container.textContent).toContain('mandatory cancellation reason');
    await act(async () => {
      setFieldValue(container.querySelector('#cancel-reason-input'), 'Role paused temporarily', window.HTMLTextAreaElement.prototype);
    });
    await act(async () => {
      container.querySelector('div[role="dialog"] form').dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true })
      );
    });
    await flush();
    expect(container.textContent).toContain('Cancelled');
  });

  test('Interviewer views My Interviews in List & Calendar views, opens Notifications, and is blocked from /interview-assignments', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    // Seed assigned scheduled interview for logged-in interviewer (user-uuid-1)
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            interviewer_instructions: 'Focus on React hooks.'
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const todayYmd = new Date().toISOString().slice(0, 10);
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: todayYmd,
        start_time: '11:00',
        duration_minutes: 45,
        timezone: 'Asia/Kolkata',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/my-iv'
      })
    });

    // Attempting unauthorized /interview-assignments redirects Interviewer
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/interview-assignments']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('Interview Assignments');
    expect(container.textContent).toContain('My Interviews');

    // Navigate to My Interviews
    const myNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('My Interviews')
    );
    await act(async () => {
      myNav.click();
    });
    await flush();

    // Part 5 Dashboard shows summary cards & Alice Tester in queue
    expect(container.textContent).toContain('Total Assigned Interviews');
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('Technical Round');
    expect(container.textContent).toContain('Online');

    // Switch to My Interviews List View tab
    const listTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'My Interviews'
    );
    await act(async () => {
      listTabBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Alice Tester');

    // Switch to Calendar tab (Day / Week / Month)
    const calViewBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Calendar'
    );
    await act(async () => {
      calViewBtn.click();
    });
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('month');

    // Notifications bell opens dropdown & supports Mark all read
    const notifBtn = container.querySelector('button[aria-label="Notifications"]');
    await act(async () => {
      notifBtn.click();
    });
    expect(container.textContent).toContain('Interview Scheduled: Alice Tester');
    const markAllBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Mark all read')
    );
    await act(async () => {
      markAllBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Notifications (0 unread)');
  });

  test('Part 5 Interviewer Workspace supports private prep notes, lifecycle start/complete, and notifications tab', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            interviewer_instructions: 'Focus on React hooks and testing.'
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const todayYmd = new Date().toISOString().slice(0, 10);
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: todayYmd,
        start_time: '11:00',
        duration_minutes: 45,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/part5-iv'
      })
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/my-interviews']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Open Notifications tab inside My Interviews
    const notifTabBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.includes('Notifications') && !b.getAttribute('aria-label')
    );
    await act(async () => {
      notifTabBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Interview Scheduled: Alice Tester');

    // Switch back to My Dashboard and open Interview Detail Workspace
    const dashTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('My Dashboard')
    );
    await act(async () => {
      dashTabBtn.click();
    });
    await flush();

    const detailsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('View Details')
    );
    await act(async () => {
      detailsBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('My Private Preparation Notes');
    expect(container.textContent).toContain('Read-Only');
    expect(container.textContent).toContain('Download Resume');

    // Save private preparation notes
    const textarea = container.querySelector('#interviewer-prep-notes');
    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => {
      taSetter.call(textarea, 'Private note: Check state lifecycle cleanup.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const saveNotesBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Save')
    );
    await act(async () => {
      saveNotesBtn.click();
    });
    await flush();

    // Start Interview -> ConfirmModal -> In Progress -> Mark Completed -> ConfirmModal -> Completed
    const startBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Start Interview'
    );
    await act(async () => {
      startBtn.click();
    });
    const confirmStartBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent.trim() === 'Start Interview'
    );
    await act(async () => {
      confirmStartBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('In Progress');

    const completeBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Mark Completed'
    );
    await act(async () => {
      completeBtn.click();
    });
    const confirmCompleteBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent.trim() === 'Mark Completed'
    );
    await act(async () => {
      confirmCompleteBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Completed');
  });

  test('Part 6 Interviewer submits feedback via Draft -> Preview -> Final Submit and HR reviews / requests revision', async () => {
    activeBackendRole = ROLES.INTERVIEWER;
    mockAuthState.session = fakeSession;

    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            decision_options: ['Pass', 'Fail', 'Hold']
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: new Date().toISOString().slice(0, 10),
        start_time: '12:00',
        duration_minutes: 45,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/fb-test'
      })
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/my-interviews']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Open Submit Feedback modal
    const fbBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Submit Feedback')
    );
    await act(async () => {
      fbBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Interview Feedback & Evaluation');
    expect(container.textContent).toContain('React');

    // Rate Overall 4/5, enter key strengths, choose Pass, Save Draft -> Preview -> Final Submit
    const overallGroup = container.querySelector('[aria-label="Overall Rating"]');
    const fourBtn = Array.from(overallGroup.querySelectorAll('button')).find((b) =>
      b.textContent.includes('4')
    );
    await act(async () => {
      fourBtn.click();
    });

    const strengthsInput = container.querySelector('#fb-key_strengths');
    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => {
      taSetter.call(strengthsInput, 'Strong React architecture and debugging discipline.');
      strengthsInput.dispatchEvent(new Event('input', { bubbles: true }));
      strengthsInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const passBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Candidate meets the requirements of this interview round')
    );
    await act(async () => {
      passBtn.click();
    });

    const saveDraftBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Save as Draft')
    );
    await act(async () => {
      saveDraftBtn.click();
    });
    await flush();

    const previewBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Preview Feedback')
    );
    await act(async () => {
      previewBtn.click();
    });
    expect(container.textContent).toContain('Confirm & Submit Interview Feedback');

    const finalSubmitBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Submit Final Feedback')
    );
    await act(async () => {
      finalSubmitBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Final Feedback Submitted & Locked');

    // Switch to Admin / HR and inspect Interview Feedback Review & Request Revision + Candidate Profile
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.ADMIN;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/feedback-review']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Interview Feedback Review');
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('1/1 Submitted');

    const revBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Review Feedback')
    );
    await act(async () => {
      revBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Strong React architecture and debugging discipline.');

    const reqRevisionBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Request Revision')
    );
    await act(async () => {
      reqRevisionBtn.click();
    });
    const revInput = container.querySelector('#revision-reason-input');
    await act(async () => {
      taSetter.call(revInput, 'Please clarify coding test edge cases.');
      revInput.dispatchEvent(new Event('input', { bubbles: true }));
      revInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const sendRevBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Send Revision Request')
    );
    await act(async () => {
      sendRevBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Revision Requested');
  });

  test('Part 7 Approval Center supports Hold -> Resume -> Approve progression and blocks unauthorized Interviewer', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Approval Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            approval_required: true,
            decision_options: ['Pass', 'Fail', 'Hold']
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/feedback/submit', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overall_rating: 5,
        key_strengths: 'Strong architecture.',
        decision: 'Pass'
      })
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/approvals']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Feedback & Approval Center');
    expect(container.textContent).toContain('Total Awaiting Approval');
    expect(container.textContent).toContain('Alice Tester');

    const reviewBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Review & Approve')
    );
    await act(async () => {
      reviewBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Approval Status & Progress');

    // Put On Hold with mandatory reason
    const holdBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Put On Hold')
    );
    await act(async () => {
      holdBtn.click();
    });
    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const reasonEl = container.querySelector('#approval-reason-input');
    await act(async () => {
      taSetter.call(reasonEl, 'Awaiting panel calibration');
      reasonEl.dispatchEvent(new Event('input', { bubbles: true }));
      reasonEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirmHold = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm Hold')
    );
    await act(async () => {
      confirmHold.click();
    });
    await flush();
    expect(container.textContent).toContain('On Hold');

    // HR Resumes Hold -> Approves evaluation
    const resumeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Resume Approval')
    );
    await act(async () => {
      resumeBtn.click();
    });
    const resReasonEl = container.querySelector('#approval-reason-input');
    await act(async () => {
      taSetter.call(resReasonEl, 'Calibration finished');
      resReasonEl.dispatchEvent(new Event('input', { bubbles: true }));
      resReasonEl.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirmResume = Array.from(container.querySelectorAll('[role="dialog"] button')).find(
      (b) => b.textContent.trim() === 'Resume Approval' && b.type === 'submit'
    );
    await act(async () => {
      confirmResume.click();
    });
    await flush();

    const approveBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === 'Approve'
    );
    await act(async () => {
      approveBtn.click();
    });
    const confirmApprove = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm Approve')
    );
    await act(async () => {
      confirmApprove.click();
    });
    await flush();
    expect(container.textContent).toContain('Approved');
    expect(container.textContent).toContain('Ready for Next Round');

    // Unauthorized plain Interviewer is redirected from /approvals
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.INTERVIEWER;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/approvals']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('Feedback & Approval Center');
  });

  test('Part 8 Final Hiring Review displays eligible candidate, saves draft, handles On Hold -> Resume -> Select, and blocks Interviewer', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Final Review Pipeline',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            approval_required: true
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/lifecycle', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Completed' })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/feedback/submit', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overall_rating: 5,
        key_strengths: 'Strong architecture.',
        decision: 'Pass'
      })
    });
    await global.fetch('http://localhost:8002/api/approvals/2100/approve', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: 'Approved' })
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/final-review']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Final Hiring Review');
    expect(container.textContent).toContain('Alice Tester');
    expect(container.textContent).toContain('Ready for Final Review');

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Open Review')
    );
    await act(async () => {
      openBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Overall Interview Summary');

    const finalTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Final Review & Decision')
    );
    await act(async () => {
      finalTab.click();
    });
    await flush();

    // Save draft -> moves status to Under Final Review
    const saveDraftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Save Draft')
    );
    await act(async () => {
      saveDraftBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Under Final Review');

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;

    // Place On Hold -> Resume Review -> Record Select / Hire
    const holdBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'On Hold'
    );
    await act(async () => {
      holdBtn.click();
    });
    const holdTa = container.querySelector('[role="dialog"] textarea');
    await act(async () => {
      taSetter.call(holdTa, 'Awaiting budget confirmation');
      holdTa.dispatchEvent(new Event('input', { bubbles: true }));
      holdTa.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirmHold = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm On Hold')
    );
    await act(async () => {
      confirmHold.click();
    });
    await flush();
    expect(container.textContent).toContain('On Hold');

    const resumeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Resume Review')
    );
    await act(async () => {
      resumeBtn.click();
    });
    const resumeTa = container.querySelector('[role="dialog"] textarea');
    await act(async () => {
      taSetter.call(resumeTa, 'Budget approved');
      resumeTa.dispatchEvent(new Event('input', { bubbles: true }));
      resumeTa.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirmResume = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm Resume')
    );
    await act(async () => {
      confirmResume.click();
    });
    await flush();

    // Record Select / Hire final decision via confirmation dialog
    const selectBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Select / Hire'
    );
    await act(async () => {
      selectBtn.click();
    });
    const dialogTa = container.querySelector('[role="dialog"] textarea');
    await act(async () => {
      taSetter.call(dialogTa, 'Unanimous panel recommendation and strong role fit.');
      dialogTa.dispatchEvent(new Event('input', { bubbles: true }));
      dialogTa.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirmSelect = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm Select / Hire')
    );
    await act(async () => {
      confirmSelect.click();
    });
    await flush();
    expect(container.textContent).toContain('Selected');

    // Unauthorized plain Interviewer is redirected from /final-review
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.INTERVIEWER;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/final-review']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('Final Hiring Review & Selection');
  });

  test('Part 9 Hiring Workflow Assistant renders Overview, Ask Assistant Q&A, Prepared Action Confirmation, and scopes Interviewer', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    expect(container.textContent).toContain('Hiring Workflow Assistant');
    expect(container.textContent).toContain('Priority Action Center');
    expect(container.textContent).toContain('Pending feedback for Alice Tester');

    // Prepare Action -> Confirmation modal -> Confirm & Execute
    const prepBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Prepare Action')
    );
    await act(async () => {
      prepBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Confirm Workflow Action');

    const execBtn = Array.from(container.querySelectorAll('[role="dialog"] button')).find((b) =>
      b.textContent.includes('Confirm & Execute')
    );
    await act(async () => {
      execBtn.click();
    });
    await flush();

    // Ask Hiring Assistant tab Q&A
    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();

    const quickQ = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('How many candidates are currently in the recruitment pipeline?')
    );
    await act(async () => {
      quickQ.click();
    });
    await flush();
    expect(container.textContent).toContain('Pipeline currently tracks');

    // Agent Activity tab
    const actTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Agent Activity')
    );
    await act(async () => {
      actTab.click();
    });
    await flush();
    expect(container.textContent).toContain('RecruitmentMonitorAgent');

    // Interviewer sees scoped assistant without HR Agent Activity or Candidate Insights tabs
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.INTERVIEWER;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Hiring Workflow Assistant');
    expect(container.textContent).not.toContain('Agent Activity');
    expect(container.textContent).not.toContain('Candidate Insights');
  });

  test('Part 10 Notification Center displays Daily Tasks, notification feed, Preferences, and Rules tabs', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/notifications']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Notification Center');
    expect(container.textContent).toContain('My Daily Tasks');
    expect(container.textContent).toContain('Pending Feedback');

    const prefsTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Preferences')
    );
    await act(async () => {
      prefsTab.click();
    });
    await flush();
    expect(container.textContent).toContain('Delivery Channels & Daily Banner');
    expect(container.textContent).toContain('Quiet Hours');

    const rulesTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Rules & Escalation')
    );
    await act(async () => {
      rulesTab.click();
    });
    await flush();
    expect(container.textContent).toContain('Organization Reminder & Escalation Rules');
    expect(container.textContent).toContain('Scheduled Reminder Queue');
  });

  test('Part 11 Email Outbox, Templates, Settings render Development Mode and restrict unauthorized users', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/email-outbox']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Email Outbox (Development Mode)');
    expect(container.textContent).toContain('Simulated');
    expect(container.textContent).not.toContain('Delivered');

    // Navigate to Email Settings as Super Admin
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/email-settings']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Email provider is not configured.');
    expect(container.textContent).toContain('MockEmailProvider');

    // Admin/HR cannot access Super Admin Email Settings
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.ADMIN;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/email-settings']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('Provider Configuration & Placeholders');
  });

  test('Part 12 Executive Dashboard, Analytics, Reports, Audit Logs, and Candidate Timeline respect RBAC', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;

    // 1. Super Admin Executive Dashboard
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Executive Dashboard');
    expect(container.textContent).toContain('Total Candidates');
    expect(container.textContent).toContain('Super Admin System & Communication Overview');

    // 2. Super Admin Audit Logs
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/audit-logs']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Immutable Append-Only Audit Trail');
    expect(container.textContent).toContain('Created job master Senior Frontend Engineer');

    // 3. HR Admin Analytics & Reports work, while Audit Logs is blocked
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.ADMIN;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/analytics']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Recruitment Funnel (Click Any Stage to Inspect Candidates)');
    expect(container.textContent).toContain('Selected vs Hired Stage Distinction');

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/audit-logs']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('Immutable Append-Only Audit Trail');

    // 4. Interviewer sees strictly scoped Executive Dashboard
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.INTERVIEWER;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('My Assigned Interviews');
    expect(container.textContent).not.toContain('Super Admin System & Communication Overview');

    // 5. Candidate Profile displays Candidate Journey Timeline directly & via Timeline button
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.ADMIN;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/candidates']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    const tlQuickBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Timeline'
    );
    expect(tlQuickBtn).toBeTruthy();
    await act(async () => {
      tlQuickBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Candidate Journey Timeline');
    expect(container.textContent).toContain('Application Received & Screened');
  });

  test('Approver user role appears in User Management dropdowns, sees scoped Dashboard/Approval Center, and is blocked from Admin/Final Hiring routes', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/users']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Approvers');

    const roleSelect = container.querySelector('select[aria-label="Filter by role"]');
    expect(roleSelect).toBeTruthy();
    expect(Array.from(roleSelect.options).map((o) => o.value)).toContain('approver');

    // Table inline Role dropdown for non-self rows also contains all 4 roles including Approver
    const tableRoleSel = container.querySelector('select[aria-label^="Role for "]');
    expect(tableRoleSel).toBeTruthy();
    expect(Array.from(tableRoleSel.options).map((o) => o.value)).toEqual([
      'super_admin',
      'admin',
      'interviewer',
      'approver',
    ]);

    // Open Add User modal and check Approver in role dropdown
    const addUserBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Add User')
    );
    await act(async () => {
      addUserBtn.click();
    });
    const modalRoleSel = container.querySelector('#um-role');
    expect(modalRoleSel).toBeTruthy();
    expect(Array.from(modalRoleSel.options).map((o) => o.value)).toContain('approver');

    // Switch to Approver role -> lands on Approval Center, sees scoped nav & dashboard, blocked from Final Review / Users
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.APPROVER;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('My Approval Dashboard');
    expect(container.textContent).toContain('Assigned Approval Requests');
    expect(container.textContent).toContain('Approval Center');
    expect(container.textContent).not.toContain('Final Hiring Review');
    expect(container.textContent).not.toContain('User Management');
    expect(container.textContent).not.toContain('Resume Screening');

    // Direct navigation to /final-review is blocked back to default Approver screen (Approval Center)
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/final-review']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).toContain('Feedback & Approval Center');
    expect(container.textContent).not.toContain('Final Review Candidates');
  });

  test('Phase 12A User Role Master creates, duplicates, views, deactivates roles, integrates read-only permissions into User Management, and blocks non-Super-Admins', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/role-master']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Super Admin sees User Role Master and built-in roles
    expect(container.textContent).toContain('User Role Master');
    expect(container.textContent).toContain('Super Admin');
    expect(container.textContent).toContain('Admin / HR');
    expect(container.textContent).toContain('Interviewer / User');
    expect(container.textContent).toContain('Approver');

    // Open Create Role modal and verify all 16 existing permissions are selectable checkboxes
    const createRoleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Create Role')
    );
    await act(async () => {
      createRoleBtn.click();
    });
    const permCheckboxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
    expect(permCheckboxes.length).toBe(ALL_PERMISSIONS.length);

    setInputValue(container.querySelector('#rm-role-name'), 'Talent Operations');
    const descEl = container.querySelector('#rm-role-desc');
    const descSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    descSetter.call(descEl, 'Manages job templates and candidate shortlisting.');
    descEl.dispatchEvent(new Event('input', { bubbles: true }));
    descEl.dispatchEvent(new Event('change', { bubbles: true }));

    // Check manage_jobs and shortlist_candidates
    await act(async () => {
      permCheckboxes[2].click(); // manage_jobs
      permCheckboxes[4].click(); // shortlist_candidates
    });

    const submitRoleBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent.includes('Create Role')
    );
    await act(async () => {
      submitRoleBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Talent Operations');
    expect(container.textContent).toContain('talent_operations');

    // Duplicate the newly created role
    const dupButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Duplicate'
    );
    await act(async () => {
      dupButtons[dupButtons.length - 1].click();
    });
    const submitDupBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent.includes('Create Duplicate Role')
    );
    await act(async () => {
      submitDupBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Talent Operations (Copy)');

    // Deactivate the duplicated role via confirmation modal
    const deactButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Deactivate'
    );
    await act(async () => {
      deactButtons[deactButtons.length - 1].click();
    });
    const confirmDeactBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Deactivate Role')
    );
    await act(async () => {
      confirmDeactBtn.click();
    });
    await flush();
    expect(container.textContent).toContain('Inactive');

    // Navigate to User Management -> Add User modal shows active Talent Operations role & read-only permissions
    const userMgmtNav = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('User Management')
    );
    await act(async () => {
      userMgmtNav.click();
    });
    await flush();

    const addUserBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Add User')
    );
    await act(async () => {
      addUserBtn.click();
    });
    const roleSelect = container.querySelector('#um-role');
    const optionValues = Array.from(roleSelect.options).map((o) => o.value);
    expect(optionValues).toContain('talent_operations');
    expect(optionValues).not.toContain('talent_operations_copy');
    expect(container.textContent).toContain('Role Permissions — Read-Only');
    // All permission checkboxes inside User Management assignment modal are read-only (disabled)
    const userModalPermBoxes = Array.from(container.querySelectorAll('input[type="checkbox"]'));
    expect(userModalPermBoxes.length).toBe(ALL_PERMISSIONS.length);
    expect(userModalPermBoxes.every((cb) => cb.disabled)).toBe(true);

    // Non-Super-Admin (Admin / HR) cannot see User Role Master or access /role-master
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    activeBackendRole = ROLES.ADMIN;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/role-master']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    expect(container.textContent).not.toContain('User Role Master');
    expect(container.textContent).not.toContain('Create Role');
  });

  test('Phase 12B Central Assistant supports contextual drawer, editable voice input without auto-submit, retry on error, clear conversation, and text fallback', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    // Mock browser SpeechRecognition
    let recInstance = null;
    class FakeSpeechRecognition {
      constructor() {
        this.continuous = false;
        this.interimResults = false;
        this.lang = 'en-US';
        this.onstart = null;
        this.onresult = null;
        this.onerror = null;
        this.onend = null;
        recInstance = this;
      }
      start() {
        if (this.onstart) this.onstart();
      }
      stop() {
        if (this.onend) this.onend();
      }
      abort() {
        if (this.onend) this.onend();
      }
    }
    window.webkitSpeechRecognition = FakeSpeechRecognition;

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/jobs']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      // Contextual entry point "Ask Assistant" button is present on Job Master page
      const openDrawerBtn = container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]');
      expect(openDrawerBtn).toBeTruthy();
      await act(async () => {
        openDrawerBtn.click();
      });
      await flush();

      expect(container.textContent).toContain('Contextual chat & voice support for Job Master');
      expect(container.textContent).toContain('Draft an interview workflow for Senior Full Stack Engineer');

      // Start voice input -> populates editable textarea WITHOUT auto-submitting
      const micBtn = container.querySelector('button[aria-label="Start voice input"]');
      expect(micBtn).toBeTruthy();
      await act(async () => {
        micBtn.click();
      });
      expect(container.textContent).toContain('Listening...');

      await act(async () => {
        recInstance.onresult({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript: 'Draft an interview workflow' } }]
        });
      });

      const chatInput = container.querySelector('textarea[aria-label="Assistant message input"]');
      expect(chatInput.value).toBe('Draft an interview workflow');
      // Must NOT auto-submit recognized speech
      expect(container.textContent).not.toContain('Preview Only — Not Saved');

      // User manually edits recognized text before sending
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      await act(async () => {
        taSetter.call(chatInput, 'Draft an interview workflow for Senior Full Stack Engineer');
        chatInput.dispatchEvent(new Event('input', { bubbles: true }));
        chatInput.dispatchEvent(new Event('change', { bubbles: true }));
      });

      // Simulate transient API failure -> error banner + Retry button works
      global.__failNextAssistantChat = true;
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();
      expect(container.textContent).toContain('Simulated Gemini API error');

      const retryBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Retry'
      );
      expect(retryBtn).toBeTruthy();
      await act(async () => {
        retryBtn.click();
      });
      await flush();

      expect(container.textContent).toContain('Preview Only — Not Saved');
      expect(container.textContent).toContain('Voice input');

      // Clear conversation opens confirmation dialog and resets messages on confirm
      const clearBtn = container.querySelector('button[aria-label="Clear conversation"]');
      await act(async () => {
        clearBtn.click();
      });
      await flush();
      expect(container.querySelector('[role="dialog"][aria-label="Confirm clear conversation"]')).toBeTruthy();
      expect(container.textContent).toContain('Clear this conversation?');
      // Messages remain until confirmed
      expect(container.textContent).toContain('Preview Only — Not Saved');
      const confirmClearBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Confirm Clear')
      );
      await act(async () => {
        confirmClearBtn.click();
      });
      await flush();
      expect(container.textContent).not.toContain('Preview Only — Not Saved');

      // Handle microphone permission denial gracefully
      await act(async () => {
        container.querySelector('button[aria-label="Start voice input"]').click();
      });
      await act(async () => {
        recInstance.onerror({ error: 'not-allowed' });
      });
      expect(container.textContent).toContain('Microphone permission was denied');
    } finally {
      delete window.webkitSpeechRecognition;
    }

    // Unsupported browser gracefully renders text-only fallback
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();
    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();
    expect(container.textContent).toContain('Text-only mode');
  });

  test('Phase 12B Correction: Actionable Assistant populates Workflow Builder, syncs manual & chat edits, discards, and saves manually', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;
    const getWfCount = async () => {
      const res = await global.fetch('http://localhost:8003/api/workflows', {
        headers: { Authorization: 'Bearer tok' }
      });
      const json = await res.json();
      return (json.workflows || []).length;
    };
    const wfCountBefore = await getWfCount();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // Switch to Ask Hiring Assistant tab
    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const sendChat = async (msg) => {
      const input = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(input, msg);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();
    };

    // 1) Missing info triggers follow-up question without creating draft
    await sendChat('Draft an interview workflow');
    expect(container.textContent).toContain('Which job role should I draft');
    expect(container.querySelector('#wf-name-input')).toBeNull();

    // 2) Create 3-round workflow -> automatically navigates/populates Workflow Builder + opens drawer
    await sendChat(
      'Create a three-round interview workflow for Senior Full Stack Engineer. Include HR Screening, Functional Interview and Management Round.'
    );
    expect(container.textContent).toContain('Draft – Not Saved');
    const wfNameInput = container.querySelector('#wf-name-input');
    expect(wfNameInput).toBeTruthy();
    expect(wfNameInput.value).toContain('Interview Workflow');
    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('HR Screening');
    expect(container.querySelector('input[aria-label="Round 2 name"]').value).toBe('Functional Interview');
    expect(container.querySelector('input[aria-label="Round 3 name"]').value).toBe('Management Round');
    expect(await getWfCount()).toBe(wfCountBefore);

    // 3) Manually edit Round 1 name in Workflow Builder
    const r1Input = container.querySelector('input[aria-label="Round 1 name"]');
    const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      inSetter.call(r1Input, 'People & HR Alignment');
      r1Input.dispatchEvent(new Event('input', { bubbles: true }));
      r1Input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('Manual edits synced');

    // 4) Unrelated chat response leaves manual edit intact
    await sendChat('How many candidates are currently in the recruitment pipeline?');
    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('People & HR Alignment');

    // 5) Chat updates Round 2 duration to 60 minutes & keeps manual Round 1 edit
    await sendChat('Change Round 2 duration to 60 minutes.');
    expect(container.querySelector('input[aria-label="Round 2 duration"]').value).toBe('60');
    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('People & HR Alignment');

    // 6) Chat adds technical assessment before final round -> 4 editable rounds appear
    await sendChat('Add a technical assessment before the final round.');
    expect(container.querySelector('input[aria-label="Round 3 name"]').value).toBe('Technical Assessment');
    expect(container.querySelector('input[aria-label="Round 4 name"]').value).toBe('Management Round');

    // 7) Chat summarizes complete live workflow without overwriting draft
    await sendChat('Show me the complete workflow.');
    expect(container.textContent).toContain('4 round(s)');
    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('People & HR Alignment');

    // 8) Manual reorder (Move Round 3 up -> Technical Assessment becomes Round 2) & manual remove Round 4
    const moveUp3 = container.querySelector('button[aria-label="Move round 3 up"]');
    await act(async () => {
      moveUp3.click();
    });
    expect(container.querySelector('input[aria-label="Round 2 name"]').value).toBe('Technical Assessment');
    expect(await getWfCount()).toBe(wfCountBefore);

    // 9) Discard Draft opens confirmation and clears unsaved draft cleanly without DB save
    const closeDrawerBtn = container.querySelector('button[aria-label="Close Assistant Drawer"]');
    if (closeDrawerBtn) {
      await act(async () => {
        closeDrawerBtn.click();
      });
    }
    const discardBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Discard Draft'
    );
    await act(async () => {
      discardBtn.click();
    });
    await flush();
    const confirmDiscardBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Discard Draft'
    );
    await act(async () => {
      confirmDiscardBtns[confirmDiscardBtns.length - 1].click();
    });
    await flush();
    expect(container.querySelector('#wf-name-input')).toBeNull();
    expect(await getWfCount()).toBe(wfCountBefore);

    // 10) Recreate via drawer Assistant, manually add round, then Save as Draft via explicit human action
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat(
      'Create a three-round interview workflow for Senior Full Stack Engineer. Include HR Screening, Functional Interview and Management Round.'
    );
    const addRoundBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Add Round')
    );
    await act(async () => {
      addRoundBtn.click();
    });
    expect(container.querySelector('input[aria-label="Round 4 name"]')).toBeTruthy();
    const removeRound4 = container.querySelector('button[aria-label="Remove round 4"]');
    await act(async () => {
      removeRound4.click();
    });
    expect(container.querySelector('input[aria-label="Round 4 name"]')).toBeNull();
    expect(await getWfCount()).toBe(wfCountBefore);

    const saveDraftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Save as Draft')
    );
    await act(async () => {
      saveDraftBtn.click();
    });
    await flush();
    expect(await getWfCount()).toBe(wfCountBefore + 1);
  });

  test('Phase 12B End-to-End: Assistant prepares HR Manager Job Master + 3-Round Workflow -> Apply -> Save -> Workflow Save -> Interview Assignment & Filter', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // 1) Ask assistant to prepare HR Manager job + 3-round workflow
    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const sendChat = async (msg) => {
      const input = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(input, msg);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();
    };

    await sendChat('Create an HR Manager job with Human Resources department and prepare a three-round interview workflow.');
    expect(container.textContent).not.toContain('placeholder dummy data');
    expect(container.textContent).toContain('Job Master Draft: HR Manager (Human Resources)');

    // 2) Click "Apply to Job Master" -> navigates to real Job Master form pre-populated & editable
    const applyJobBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Apply to Job Master'
    );
    expect(applyJobBtn).toBeTruthy();
    await act(async () => {
      applyJobBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Draft – Not Saved');
    expect(container.querySelector('#jm-title').value).toBe('HR Manager');
    expect(container.querySelector('#jm-dept').value).toBe('Human Resources');

    // Manual edit preserved before saving
    const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      const locInput = container.querySelector('#jm-location');
      inSetter.call(locInput, 'Remote');
      locInput.dispatchEvent(new Event('input', { bubbles: true }));
      locInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // 3) Click "Save Job Master" -> persists to DB & shows Saved Job view + Workflow Draft Not Saved banner
    const saveJmBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent.includes('Save Job Master')
    );
    await act(async () => {
      saveJmBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Saved Job #');
    expect(container.textContent).toContain('HR Manager');
    expect(container.textContent).toContain('Workflow Draft – Not Saved');

    // 4) Open staged workflow draft in Workflow Builder -> verify exact 3 HR Manager rounds & manually save/activate
    const openWfBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Open in Workflow Builder'
    );
    await act(async () => {
      openWfBtn.click();
    });
    await flush();

    expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('Initial HR Screening');
    expect(container.querySelector('input[aria-label="Round 2 name"]').value).toBe('HR Operations & Compliance Assessment');
    expect(container.querySelector('input[aria-label="Round 3 name"]').value).toBe('Leadership & Final Culture Fit Interview');

    const revActBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Review & Activate')
    );
    await act(async () => {
      revActBtn.click();
    });
    await flush();
    const confirmActBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Confirm & Activate Workflow')
    );
    await act(async () => {
      confirmActBtn.click();
    });
    await flush();

    // 5) Open assistant drawer -> "Open interview assignments for HR Manager." -> click "Open Interview Assignments"
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Open interview assignments for HR Manager.');
    const openAssignBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Open Interview Assignments'
    );
    await act(async () => {
      openAssignBtn.click();
    });
    await flush();

    // Shows clear job-filtered empty state rather than unrelated jobs or fake data
    expect(container.textContent).toContain('No interview assignments found for HR Manager');
    expect(container.textContent).toContain('Please select a candidate, assign an interviewer and schedule an interview.');

    // 6) Open Assign & Schedule Interview creator -> verifies missing candidate warning cleanly when 0 HR Manager candidates exist
    const createAssignBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Assign & Schedule Interview')
    );
    await act(async () => {
      createAssignBtn.click();
    });
    await flush();
    expect(container.textContent).toContain("No candidates are associated with 'HR Manager' yet.");
  });

  test('Critical Bug Fix: Assistant Job Draft populates Job Master form across navigation, reload/history, protects manual edits, and rejects empty drafts', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    // 1) Pre-seed persisted conversation history WITHOUT any client memory state -> simulates page refresh / clicking historical message button
    const historyResp = {
      id: 9001,
      title: 'HR Manager Setup',
      messages: [
        {
          id: 1,
          sender: 'user',
          question: 'Prepare an HR Manager job and three-round interview workflow.'
        },
        {
          id: 2,
          sender: 'assistant',
          answer_text: "Prepared an editable Job Master draft for 'HR Manager' (Human Resources) along with a 3-round workflow draft (Draft – Not Saved).",
          structured: {
            response_type: 'structured_draft',
            structured_draft: {
              draft_id: 'draft-jm-hist-1',
              module: 'job_masters',
              target_screen: 'jobs',
              action_label: 'Apply to Job Master',
              mode: 'create',
              suggested_fields: ['job_overview', 'job_description', 'key_responsibilities', 'required_skills', 'required_qualifications'],
              validation: { valid: true, errors: [], warnings: ['Location was not specified—left blank for HR review.'] },
              data: {
                job_title: 'HR Manager',
                department: 'Human Resources',
                employment_type: 'Full-Time',
                location: '',
                min_experience: 5,
                max_experience: 8,
                job_overview: 'Lead HR strategy and operations.',
                job_description: 'Full HR Manager description for Human Resources.',
                key_responsibilities: ['Manage employee lifecycle and labor compliance'],
                required_skills: ['Employee Relations', 'HRIS'],
                required_qualifications: ["Bachelor's degree in HR"]
              }
            },
            structured_drafts: [
              {
                draft_id: 'draft-jm-hist-1',
                module: 'job_masters',
                target_screen: 'jobs',
                action_label: 'Apply to Job Master',
                mode: 'create',
                suggested_fields: ['job_overview', 'job_description'],
                validation: { valid: true, errors: [], warnings: [] },
                data: {
                  job_title: 'HR Manager',
                  department: 'Human Resources',
                  employment_type: 'Full-Time',
                  location: '',
                  min_experience: 5,
                  max_experience: 8,
                  job_overview: 'Lead HR strategy and operations.',
                  job_description: 'Full HR Manager description for Human Resources.',
                  key_responsibilities: ['Manage employee lifecycle and labor compliance'],
                  required_skills: ['Employee Relations', 'HRIS'],
                  required_qualifications: ["Bachelor's degree in HR"]
                }
              },
              {
                draft_id: 'draft-wf-hist-1',
                module: 'workflows',
                target_screen: 'workflows',
                mode: 'create',
                round_count: 3,
                data: {
                  name: 'HR Manager Interview Workflow',
                  rounds: [
                    { sequence_order: 1, round_name: 'Initial HR Screening', interview_type: 'HR Screening', duration_minutes: 30 },
                    { sequence_order: 2, round_name: 'HR Operations & Compliance Assessment', interview_type: 'Project / Domain Discussion', duration_minutes: 45 },
                    { sequence_order: 3, round_name: 'Leadership & Final Culture Fit Interview', interview_type: 'Final Management Round', duration_minutes: 45 }
                  ]
                }
              }
            ],
            navigation_links: [{ label: 'Open Job Master', screen: 'jobs', action: 'apply_job_draft' }]
          }
        }
      ]
    };

    const origFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('/api/assistant/conversations')) {
        return { ok: true, json: async () => ({ success: true, conversations: [historyResp] }) };
      }
      return origFetch(url, opts);
    };

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/assistant']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Ask Hiring Assistant')
      );
      await act(async () => {
        chatTab.click();
      });
      await flush();

      // 2) Click "Open Job Master" from persisted history message -> populates form immediately with all schema fields
      const openJmBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Open Job Master'
      );
      expect(openJmBtn).toBeTruthy();
      await act(async () => {
        openJmBtn.click();
      });
      await flush();

      expect(container.textContent).toContain('Draft successfully applied. Please review and edit the job details before saving.');
      expect(container.textContent).toContain('Draft – Not Saved');
      expect(container.querySelector('#jm-title').value).toBe('HR Manager');
      expect(container.querySelector('#jm-dept').value).toBe('Human Resources');
      expect(container.querySelector('#jm-employment-type').value).toBe('Full-Time');
      expect(container.querySelector('#jm-min-exp').value).toBe('5');
      expect(container.querySelector('#jm-max-exp').value).toBe('8');
      expect(container.querySelector('#jm-overview').value).toBe('Lead HR strategy and operations.');
      expect(container.querySelector('#jm-desc').value).toBe('Full HR Manager description for Human Resources.');
      expect(container.querySelector('input[aria-label="Required Skills item 1"]').value).toBe('Employee Relations');

      // 3) Edit Job Title manually, navigate away, then return to Job Master -> draft + manual edit survive navigation & refresh storage
      const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        const titleInput = container.querySelector('#jm-title');
        inSetter.call(titleInput, 'HR Manager - Corporate');
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        titleInput.dispatchEvent(new Event('change', { bubbles: true }));
      });

      const dashNav = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Executive Dashboard')
      );
      await act(async () => {
        dashNav.click();
      });
      await flush();

      const jobsNav = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Job Master')
      );
      await act(async () => {
        jobsNav.click();
      });
      await flush();
      expect(container.querySelector('#jm-title').value).toBe('HR Manager - Corporate');

      // 4) New incoming assistant draft does NOT overwrite manual edits silently; prompts user first, and Cancel keeps manual edits
      await act(async () => {
        container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
      });
      await flush();
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      const sendChat = async (msg) => {
        const input = container.querySelector('textarea[aria-label="Assistant message input"]');
        await act(async () => {
          taSetter.call(input, msg);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
          b.textContent.includes('Ask')
        );
        await act(async () => {
          askBtn.click();
        });
        await flush();
      };

      await sendChat('Create a Senior HR Partner job master.');
      expect(container.textContent).toContain('Replace unsaved manual edits');
      const cancelReplaceBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Cancel'
      );
      await act(async () => {
        cancelReplaceBtn.click();
      });
      await flush();
      expect(container.querySelector('#jm-title').value).toBe('HR Manager - Corporate');

      // 5) Empty draft payload cannot falsely claim success or overwrite manual form
      await sendChat('Check empty job draft payload');
      const applyEmptyBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
        b.textContent.trim() === 'Apply to Job Master'
      );
      await act(async () => {
        applyEmptyBtns[applyEmptyBtns.length - 1].click();
      });
      await flush();
      expect(container.textContent).toContain('empty or incomplete');
      expect(container.querySelector('#jm-title').value).toBe('HR Manager - Corporate');
    } finally {
      global.fetch = origFetch;
    }
  });

  test('Universal AI Draft Integration: Role Master, User Form, Interview Assignment, Questions, Feedback, Email Composer, Final Review & Analytics Preview populate real forms & sync edits', async () => {
    activeBackendRole = ROLES.SUPER_ADMIN;
    mockAuthState.session = fakeSession;

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const sendChat = async (msg) => {
      const input = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(input, msg);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();
    };

    // 1) User Role Master draft -> Apply -> Form populates + chat update syncs live without auto-saving
    await sendChat('Create a Talent Operations role with manage_jobs permissions.');
    const applyRoleBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Apply to User Role Master'
    );
    await act(async () => {
      applyRoleBtn.click();
    });
    await flush();
    expect(container.querySelector('#rm-role-name').value).toBe('Talent Operations');
    expect(container.querySelector('#rm-role-desc').value).toBe('Coordinates job intake and shortlists.');
    expect(container.textContent).toContain('Draft Applied – Not Saved');

    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Change the role description to Leads talent operations.');
    expect(container.querySelector('#rm-role-desc').value).toBe('Leads talent operations and shortlisting.');

    // Close drawer & Role modal cleanly
    const closeRmBtn = container.querySelector('button[aria-label="Close role modal"]');
    if (closeRmBtn) {
      await act(async () => {
        closeRmBtn.click();
      });
    }

    // 2) User Management draft -> Apply -> UserFormModal populates full_name, email, role
    await sendChat('Add user Neha Verma neha@acme.com as Interviewer');
    const applyUserBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to User Form'
    );
    await act(async () => {
      applyUserBtns[applyUserBtns.length - 1].click();
    });
    await flush();
    expect(container.querySelector('#um-full-name').value).toBe('Neha Verma');
    expect(container.querySelector('#um-email').value).toBe('neha@acme.com');
    expect(container.querySelector('#um-role').value).toBe('interviewer');
    await act(async () => {
      container.querySelector('button[aria-label="Close modal"]').click();
    });

    // 3) Interview Assignment draft -> Apply -> Assignment Creator form opens & populates
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Prepare an interview assignment for Alice');
    const applyAssignBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to Interview Assignment'
    );
    await act(async () => {
      applyAssignBtns[applyAssignBtns.length - 1].click();
    });
    await flush();
    expect(container.querySelector('#assign-create-job')).toBeTruthy();
    expect(container.querySelector('#assign-create-date').value).toBe('2026-12-23');

    // 4) Email Communication draft -> Apply -> PrepareEmailModal opens & chat update ("Make the email more professional.") syncs
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Prepare an email for Alice regarding interview');
    const applyEmailBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to Email Composer'
    );
    await act(async () => {
      applyEmailBtns[applyEmailBtns.length - 1].click();
    });
    await flush();
    expect(container.querySelector('input[aria-label="Recipient Email"]').value).toBe('alice@example.com');
    expect(container.querySelector('textarea[aria-label="Email Body"]').value).toContain('Hi Alice Tester');

    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Make the email more professional.');
    expect(container.querySelector('textarea[aria-label="Email Body"]').value).toContain('Dear Alice Tester');
    await act(async () => {
      container.querySelector('button[aria-label="Close email composer"]').click();
    });

    // 5) Final Hiring Review report & Analytics preview
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Generate final hiring report for Alice');
    const applyFrBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to Final Hiring Review'
    );
    await act(async () => {
      applyFrBtns[applyFrBtns.length - 1].click();
    });
    await flush();
    expect(container.textContent).toContain('Verified Final Hiring Report for Alice Tester');

    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Show pipeline report preview');
    const applyRepBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Open Analytics & Reports'
    );
    await act(async () => {
      applyRepBtns[applyRepBtns.length - 1].click();
    });
    await flush();
    expect(container.textContent).toContain('Total Candidates');
    expect(container.textContent).toContain('Draft Applied – Not Saved');

    // 6) Interviewer scoped flow: Interview Questions -> Conduct Interview Prep Notes -> Feedback Form + chat sync
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SE Hiring Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            interviewer_instructions: 'Focus on React hooks and testing.'
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const todayYmd = new Date().toISOString().slice(0, 10);
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: todayYmd,
        start_time: '11:00',
        duration_minutes: 45,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/u12-iv'
      })
    });
    activeBackendRole = ROLES.INTERVIEWER;
    window.localStorage.clear();
    await act(async () => {
      root.render(
        <MemoryRouter key="interviewer-app" initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    const intChatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      intChatTab.click();
    });
    await flush();

    await sendChat('Suggest interview questions for Alice');
    const applyQBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to Conduct Interview Questions'
    );
    await act(async () => {
      applyQBtns[applyQBtns.length - 1].click();
    });
    await flush();
    expect(container.querySelector('#interviewer-prep-notes').value).toContain('Explain Postgres indexing choices.');

    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Prepare structured feedback for Alice');
    const applyFbBtns = Array.from(container.querySelectorAll('button')).filter((b) =>
      b.textContent.trim() === 'Apply to Feedback Form'
    );
    await act(async () => {
      applyFbBtns[applyFbBtns.length - 1].click();
    });
    await flush();
    expect(container.textContent).toContain('Interview Feedback & Evaluation');
    expect(container.textContent).toContain('Focus on backend API architecture depth.');

    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Add communication feedback: Clear and concise stakeholder communication.');
    expect(container.textContent).toContain('Clear and concise stakeholder communication.');
  });

  test('Critical Repair Step 6 & Step 7: Job Master single prompt applies via universal action, preserves manual edits across chat updates, summarizes latest draft, and requires manual Save', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;
    const countJobPostCalls = () =>
      global.fetch.mock.calls.filter(
        ([u, opts]) => String(u).includes('/api/job') && String(opts?.method || '').toUpperCase() === 'POST'
      ).length;
    const postCallsBefore = countJobPostCalls();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/assistant']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Ask Hiring Assistant')
    );
    await act(async () => {
      chatTab.click();
    });
    await flush();

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const sendChat = async (msg) => {
      const input = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(input, msg);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();
    };

    // Step 6: single Job Master prompt -> Apply -> form populates & zero DB record yet
    await sendChat('Prepare a Job Master draft for HR Manager in the Human Resources department.');
    const applyJobBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Apply to Job Master'
    );
    expect(applyJobBtn).toBeTruthy();
    await act(async () => {
      applyJobBtn.click();
    });
    await flush();

    expect(container.querySelector('#jm-title').value).toBe('HR Manager');
    expect(container.querySelector('#jm-dept').value).toBe('Human Resources');
    expect(container.querySelector('main').textContent).toContain('Draft – Not Saved');
    expect(container.querySelector('main').textContent).not.toContain('Saved Job #');
    expect(countJobPostCalls()).toBe(postCallsBefore);

    // Manual edit in location input before chat updates
    await act(async () => {
      const locInput = container.querySelector('#jm-location');
      inSetter.call(locInput, 'Bengaluru (Hybrid)');
      locInput.dispatchEvent(new Event('input', { bubbles: true }));
      locInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    // Step 7a: Change department via drawer chat -> preserves manual location edit
    await act(async () => {
      container.querySelector('button[aria-label="Open Hiring Workflow Assistant"]').click();
    });
    await flush();
    await sendChat('Change the department to Administration.');
    expect(container.querySelector('#jm-dept').value).toBe('Administration');
    expect(container.querySelector('#jm-location').value).toBe('Bengaluru (Hybrid)');

    // Step 7b: "Update the job description." -> updates description & preserves dept + manual location
    await sendChat('Update the job description.');
    expect(container.querySelector('#jm-desc').value).toContain('policy governance');
    expect(container.querySelector('#jm-dept').value).toBe('Administration');
    expect(container.querySelector('#jm-location').value).toBe('Bengaluru (Hybrid)');

    // Step 7c: "Show me the current draft." -> summarizes latest Administration + Bengaluru draft
    await sendChat('Show me the current draft.');
    expect(container.textContent).toContain('Administration');
    expect(container.textContent).toContain('Bengaluru (Hybrid)');
    expect(countJobPostCalls()).toBe(postCallsBefore);

    // Manual Save creates 1 real DB record
    const saveJmBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
      b.textContent.includes('Save Job Master')
    );
    await act(async () => {
      saveJmBtn.click();
    });
    await flush();
    expect(countJobPostCalls()).toBe(postCallsBefore + 1);
    expect(container.textContent).toContain('Saved Job #');
  });

  test('Auth resilience: concurrent 401 storm + StrictMode + TOKEN_REFRESHED performs single-flight refresh, overrides stale Authorization header, and never triggers signOut loop', async () => {
    activeBackendRole = ROLES.ADMIN;
    const staleSession = { ...fakeSession, access_token: 'expired-jwt-token' };
    const freshSession = { ...fakeSession, access_token: 'fresh-jwt-token' };
    mockAuthState.session = staleSession;

    let refreshCount = 0;
    mockAuthState.refreshSession.mockImplementation(async () => {
      refreshCount += 1;
      if (refreshCount > 1) {
        return { data: { session: null }, error: { message: 'Invalid Refresh Token: Already Used' } };
      }
      await Promise.resolve();
      mockAuthState.session = freshSession;
      mockAuthState.listeners.forEach((cb) => cb('TOKEN_REFRESHED', freshSession));
      return { data: { session: freshSession }, error: null };
    });

    const baseFetch = global.fetch;
    global.fetch = jest.fn(async (url, opts = {}) => {
      const authHdr = opts?.headers?.Authorization || opts?.headers?.authorization || '';
      if (!authHdr || authHdr.includes('expired-jwt-token')) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ detail: 'Session expired. Please sign in again.' })
        };
      }
      return baseFetch(url, opts);
    });

    await act(async () => {
      root.render(
        <React.StrictMode>
          <MemoryRouter initialEntries={['/email-outbox']}>
            <App />
          </MemoryRouter>
        </React.StrictMode>
      );
    });
    await flush();
    await flush();

    expect(refreshCount).toBe(1);
    expect(mockAuthState.signOut).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Email Outbox (Development Mode)');
    expect(container.textContent).not.toContain('Unable to verify your role from the backend API');
    expect(container.textContent).not.toContain('Restoring your ProofHire session');
  });

  test('Phase 12C AI Workflow Builder: voice workflow draft populates all fields, supports scoring/manual edits, single-round & full regeneration, draft recovery across navigation, and manual save only', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    const baseFetch = global.fetch;
    global.fetch = jest.fn(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/assistant/chat') && String(opts?.method || '').toUpperCase() === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        const q = String(body.question || '');
        const ql = q.toLowerCase();

        if (ql.includes('senior frontend developer') && ql.includes('technical assessment')) {
          const sd = {
            draft_id: 'draft-wf-12c-1',
            module: 'workflows',
            target_screen: 'workflows',
            action_label: 'Open in Workflow Builder',
            mode: 'create',
            job_master_id: null,
            job_title: 'Senior Frontend Developer',
            round_count: 3,
            saved: false,
            requires_human_action: true,
            validation: { valid: true, errors: [], warnings: ['Select an Associated Job before activation.'] },
            data: {
              name: 'Senior Frontend Developer Interview Workflow',
              description: 'Structured 3-round workflow for Senior Frontend Developer.',
              job_master_id: '',
              status: 'inactive',
              rounds: [
                {
                  localKey: 'r12c-1',
                  sequence_order: 1,
                  round_name: 'Technical Assessment',
                  interview_type: 'Technical Interview',
                  duration_minutes: 60,
                  description: 'Assess React architecture and JavaScript fundamentals.',
                  interviewer_instructions: 'Probe state management and browser performance.',
                  min_passing_criteria: 'Sound frontend engineering fundamentals',
                  is_mandatory: true,
                  approval_required: true,
                  allow_multiple_interviewers: false,
                  scoring_enabled: false,
                  min_passing_score: '',
                  written_feedback_mandatory: true,
                  decision_mandatory: true,
                  decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
                },
                {
                  localKey: 'r12c-2',
                  sequence_order: 2,
                  round_name: 'Coding Round',
                  interview_type: 'Coding / Practical Assessment',
                  duration_minutes: 60,
                  description: 'Live UI component coding exercise.',
                  interviewer_instructions: 'Evaluate clean state modeling and accessibility.',
                  min_passing_criteria: 'Clean, working accessible implementation',
                  is_mandatory: true,
                  approval_required: true,
                  allow_multiple_interviewers: false,
                  scoring_enabled: false,
                  min_passing_score: '',
                  written_feedback_mandatory: true,
                  decision_mandatory: true,
                  decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
                },
                {
                  localKey: 'r12c-3',
                  sequence_order: 3,
                  round_name: 'Final Managerial Discussion',
                  interview_type: 'Final Management Round',
                  duration_minutes: 45,
                  description: 'Ownership, team mentoring, and product delivery alignment.',
                  interviewer_instructions: 'Evaluate stakeholder communication.',
                  min_passing_criteria: 'Strong ownership and team fit',
                  is_mandatory: true,
                  approval_required: true,
                  allow_multiple_interviewers: false,
                  scoring_enabled: false,
                  min_passing_score: '',
                  written_feedback_mandatory: true,
                  decision_mandatory: true,
                  decision_options: ['Pass', 'Fail', 'Hold', 'Needs Further Review']
                }
              ]
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'structured_draft',
                answer_text: 'Prepared 3-round Senior Frontend Developer workflow in Workflow Builder (Draft – Not Saved).',
                key_points: ['Round 1: Technical Assessment', 'Round 2: Coding Round', 'Round 3: Final Managerial Discussion'],
                structured_draft: sd,
                structured_drafts: [sd],
                navigation_links: [{ label: 'Open in Workflow Builder', screen: 'workflows', action: 'apply_workflow_draft', module: 'workflows' }],
                input_mode: body.input_mode || 'text',
                agent_used: 'InterviewCoordinatorAgent',
                model_used: 'deterministic-orchestrator'
              }
            })
          };
        }

        if (ql === 'regenerate round 2') {
          const prevData = body.active_draft?.data || {};
          const prevRounds = Array.isArray(prevData.rounds) ? [...prevData.rounds] : [];
          if (prevRounds[1]) {
            prevRounds[1] = {
              ...prevRounds[1],
              description: 'Regenerated Coding Round focused on React hooks & performance profiling.',
              interviewer_instructions: 'Evaluate async rendering and component edge cases.'
            };
          }
          const updSd = {
            ...body.active_draft,
            module: 'workflows',
            target_screen: 'workflows',
            saved: false,
            data: { ...prevData, rounds: prevRounds }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'draft_update',
                answer_text: 'Regenerated Round 2 while keeping your other rounds intact (Draft – Not Saved).',
                structured_draft: updSd,
                structured_drafts: [updSd],
                navigation_links: [{ label: 'Open in Workflow Builder', screen: 'workflows', action: 'apply_workflow_draft', module: 'workflows' }]
              }
            })
          };
        }

        if (ql.includes('regenerate the complete workflow')) {
          const prevData = body.active_draft?.data || {};
          const fullSd = {
            ...body.active_draft,
            module: 'workflows',
            target_screen: 'workflows',
            saved: false,
            data: {
              ...prevData,
              description: 'Regenerated full 3-round frontend architecture & delivery pipeline.',
              rounds: (prevData.rounds || []).map((r, i) =>
                i === 0 ? { ...r, round_name: 'Frontend Architecture Review' } : r
              )
            }
          };
          return {
            ok: true,
            json: async () => ({
              success: true,
              reply: {
                conversation_id: 8001,
                response_type: 'draft_update',
                answer_text: 'Regenerated complete workflow draft (Draft – Not Saved).',
                structured_draft: fullSd,
                structured_drafts: [fullSd],
                navigation_links: [{ label: 'Open in Workflow Builder', screen: 'workflows', action: 'apply_workflow_draft', module: 'workflows' }]
              }
            })
          };
        }
      }
      return baseFetch(url, opts);
    });

    const countWfSaves = () =>
      global.fetch.mock.calls.filter(
        ([u, opts]) => String(u).endsWith('/api/workflows') && String(opts?.method || '').toUpperCase() === 'POST'
      ).length;
    const savesBefore = countWfSaves();

    // Mock Web Speech API so workflow generation runs via voice recognition + manual review + submit
    const origSpeech = window.SpeechRecognition;
    let speechInst = null;
    window.SpeechRecognition = jest.fn(() => {
      speechInst = {
        continuous: false,
        interimResults: false,
        lang: 'en-US',
        onstart: null,
        onresult: null,
        onerror: null,
        onend: null,
        start: jest.fn(() => { if (speechInst.onstart) speechInst.onstart(); }),
        stop: jest.fn(() => { if (speechInst.onend) speechInst.onend(); }),
        abort: jest.fn()
      };
      return speechInst;
    });

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/assistant']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      const chatTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Ask Hiring Assistant')
      );
      await act(async () => {
        chatTab.click();
      });
      await flush();

      // Speak into voice control (never auto-submits), verify editable textarea, then click Ask
      const micBtn = container.querySelector('button[aria-label="Start voice input"]');
      await act(async () => {
        micBtn.click();
      });
      await act(async () => {
        speechInst.onresult({
          resultIndex: 0,
          results: [
            Object.assign(
              [{ transcript: 'Create a 3-round interview workflow for Senior Frontend Developer. Include technical assessment, coding round and final managerial discussion.' }],
              { isFinal: true }
            )
          ]
        });
      });
      await flush();

      const ta = container.querySelector('textarea[aria-label="Assistant message input"]');
      expect(ta.value).toContain('Senior Frontend Developer');
      expect(countWfSaves()).toBe(savesBefore);

      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();

      // Actual Workflow Builder opens and populates all 3 rounds & fields
      expect(container.querySelector('#wf-name-input').value).toBe('Senior Frontend Developer Interview Workflow');
      expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('Technical Assessment');
      expect(container.querySelector('select[aria-label="Round 1 type"]').value).toBe('Technical Interview');
      expect(container.querySelector('input[aria-label="Round 2 name"]').value).toBe('Coding Round');
      expect(container.querySelector('select[aria-label="Round 2 type"]').value).toBe('Coding / Practical Assessment');
      expect(container.querySelector('input[aria-label="Round 3 name"]').value).toBe('Final Managerial Discussion');
      expect(container.querySelector('select[aria-label="Round 3 type"]').value).toBe('Final Management Round');
      expect(container.querySelector('main').textContent).toContain('Draft – Not Saved');
      expect(countWfSaves()).toBe(savesBefore);

      // Manual edit on Round 1 + enable scoring on Round 2 -> Regenerate Round 2 -> preserves Round 1 manual edit!
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      await act(async () => {
        const r1Desc = container.querySelector('textarea[aria-label="Round 1 description"]');
        taSetter.call(r1Desc, 'Custom manually edited React rubric.');
        r1Desc.dispatchEvent(new Event('input', { bubbles: true }));
        r1Desc.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      await act(async () => {
        container.querySelector('button[aria-label="Regenerate round 2"]').click();
      });
      await flush();
      expect(container.querySelector('textarea[aria-label="Round 1 description"]').value).toBe('Custom manually edited React rubric.');
      expect(container.querySelector('textarea[aria-label="Round 2 description"]').value).toContain('React hooks');

      // Enable numeric scoring & enter min passing score, add & delete round, move round
      await act(async () => {
        container.querySelector('input[aria-label="Round 2 scoring enabled"]').click();
      });
      await flush();
      const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      await act(async () => {
        const scIn = container.querySelector('input[aria-label="Round 2 passing score"]');
        inSetter.call(scIn, '75');
        scIn.dispatchEvent(new Event('input', { bubbles: true }));
        scIn.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(container.querySelector('input[aria-label="Round 2 passing score"]').value).toBe('75');

      const addRoundBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Add Round'));
      await act(async () => {
        addRoundBtn.click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Round 4 name"]')).toBeTruthy();

      await act(async () => {
        container.querySelector('button[aria-label="Move round 4 up"]').click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Round 3 name"]').value).toBe('Round 4');

      await act(async () => {
        container.querySelector('button[aria-label="Remove round 3"]').click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Round 4 name"]')).toBeFalsy();

      // Regenerate complete workflow button
      await act(async () => {
        container.querySelector('button[aria-label="Regenerate complete workflow"]').click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('Frontend Architecture Review');
      expect(countWfSaves()).toBe(savesBefore);

      // Navigate away to Candidates and return to Interview Workflow -> draft recovers cleanly!
      const candNav = Array.from(container.querySelectorAll('aside button')).find((b) => b.textContent.includes('Candidates'));
      await act(async () => {
        candNav.click();
      });
      await flush();
      const wfNav = Array.from(container.querySelectorAll('aside button')).find((b) => b.textContent.includes('Interview Workflow'));
      await act(async () => {
        wfNav.click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Round 1 name"]').value).toBe('Frontend Architecture Review');
      expect(container.querySelector('main').textContent).toContain('Draft – Not Saved');
      expect(countWfSaves()).toBe(savesBefore);

      // Manual Save as Draft creates 1 workflow record cleanly
      const saveDraftBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Save as Draft');
      await act(async () => {
        saveDraftBtn.click();
      });
      await flush();
      expect(countWfSaves()).toBe(savesBefore + 1);
    } finally {
      window.SpeechRecognition = origSpeech;
    }
  });

  test('Phase 12D – Conduct Interview Workspace, Contextual Questions, Voice/Chat Sync & Feedback Transfer', async () => {
    window.history.pushState({}, '', '/');
    window.localStorage.clear();
    mockAuthState.session = fakeSession;
    activeBackendRole = ROLES.HR_ADMIN;
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'P12D Frontend Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Deep Architecture Round',
            interview_type: 'Technical Interview',
            duration_minutes: 60,
            interviewer_instructions: 'Focus on React state optimization and API scaling.'
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const todayYmd = new Date().toISOString().slice(0, 10);
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: todayYmd,
        start_time: '14:00',
        duration_minutes: 60,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/p12d-live'
      })
    });

    activeBackendRole = ROLES.INTERVIEWER;
    const countFbSubmits = () =>
      global.fetch.mock.calls.filter(([u, opts]) => String(u).includes('/feedback/submit') && String(opts?.method || '').toUpperCase() === 'POST').length;
    const fbSubmitsBefore = countFbSubmits();

    const origSpeech = window.SpeechRecognition;
    let speechInst = null;
    window.SpeechRecognition = jest.fn(() => {
      speechInst = {
        continuous: false,
        interimResults: false,
        lang: 'en-US',
        onstart: null,
        onresult: null,
        onerror: null,
        onend: null,
        start: jest.fn(() => { if (speechInst.onstart) speechInst.onstart(); }),
        stop: jest.fn(() => { if (speechInst.onend) speechInst.onend(); }),
        abort: jest.fn()
      };
      return speechInst;
    });

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/my-interviews']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      // 1) Click explicit Conduct Interview button
      const conductBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Conduct Interview'
      );
      expect(conductBtn).toBeTruthy();
      await act(async () => {
        conductBtn.click();
      });
      await flush();

      // Verify authorized Previous Round Feedback & Conduct Workspace render
      expect(container.textContent).toContain('Previous Round Feedback (Authorized Read-Only)');
      expect(container.textContent).toContain('Clear communication');
      expect(container.textContent).toContain('Conduct Interview & Preparation Workspace');

      // 2) Click Generate Interview Questions
      const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Generate Interview Questions')
      );
      await act(async () => {
        genBtn.click();
      });
      await flush();

      expect(container.querySelector('input[aria-label="Edit question 1"]').value).toContain('How do you isolate re-render bottlenecks');
      expect(container.querySelector('input[aria-label="Edit question 5"]')).toBeTruthy();

      // 3) Add custom question, edit manually, move, mark asked, Simplify Q2, Strong Answer Guide Q1
      const inSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      const customIn = container.querySelector('input[aria-label="Add a custom interview question"]');
      await act(async () => {
        inSetter.call(customIn, 'Custom: How would you design zero-downtime DB migrations?');
        customIn.dispatchEvent(new Event('input', { bubbles: true }));
        customIn.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const addCustomBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Add Custom Question')
      );
      await act(async () => {
        addCustomBtn.click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Edit question 6"]').value).toContain('zero-downtime DB migrations');

      // Move custom Q6 up to Q5, then record human answer on Q1 (which stays distinct from Strong Answer Guide)
      await act(async () => {
        container.querySelector('button[aria-label="Move question 6 up"]').click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Edit question 5"]').value).toContain('zero-downtime DB migrations');

      const q1Ans = container.querySelector('textarea[aria-label="Candidate answer for question 1"]');
      await act(async () => {
        taSetter.call(q1Ans, 'Candidate profiled component trees with React DevTools and stabilized memoized selectors.');
        q1Ans.dispatchEvent(new Event('input', { bubbles: true }));
        q1Ans.dispatchEvent(new Event('change', { bubbles: true }));
      });

      const obsTa = container.querySelector('#conduct-observations');
      await act(async () => {
        taSetter.call(obsTa, 'Demonstrated disciplined frontend profiling habits.');
        obsTa.dispatchEvent(new Event('input', { bubbles: true }));
        obsTa.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const strTa = container.querySelector('#conduct-strengths');
      await act(async () => {
        taSetter.call(strTa, 'Strong React profiling & state optimization.');
        strTa.dispatchEvent(new Event('input', { bubbles: true }));
        strTa.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      // Request AI Strong Answer Guide on Q1 and Simplify on Q2 -> Candidate answer stays untouched!
      const simplifyBtns = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent.trim() === 'Simplify');
      await act(async () => {
        simplifyBtns[1].click();
      });
      await flush();
      expect(container.querySelector('input[aria-label="Edit question 2"]').value).toContain('In simple terms');
      expect(container.querySelector('textarea[aria-label="Candidate answer for question 1"]').value).toContain('React DevTools');

      const guideBtns = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent.includes('Strong Answer Guide'));
      await act(async () => {
        guideBtns[0].click();
      });
      await flush();
      expect(container.textContent).toContain('AI Strong Answer Guide (Rubric Only — Not Candidate Response)');
      expect(container.querySelector('textarea[aria-label="Candidate answer for question 1"]').value).toContain('React DevTools');

      // 4) Open Ask Assistant (Chat / Voice) drawer directly from workspace, use Voice input (editable), then submit
      const openAsstBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Ask Assistant (Chat / Voice)')
      );
      await act(async () => {
        openAsstBtn.click();
      });
      await flush();

      const micBtn = container.querySelector('button[aria-label="Start voice input"]');
      await act(async () => {
        micBtn.click();
      });
      await act(async () => {
        speechInst.onresult({
          resultIndex: 0,
          results: [
            Object.assign(
              [{ transcript: 'Candidate answer: Explained memoization clearly' }],
              { isFinal: true }
            )
          ]
        });
      });
      await flush();
      const chatIn = container.querySelector('textarea[aria-label="Assistant message input"]');
      expect(chatIn.value).toContain('Explained memoization cleanly'.replace('cleanly', 'clearly'));
      await act(async () => {
        taSetter.call(chatIn, `${chatIn.value} with production metrics.`);
        chatIn.dispatchEvent(new Event('input', { bubbles: true }));
        chatIn.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const askBtn = Array.from(container.querySelectorAll('button[type="submit"]')).find((b) =>
        b.textContent.includes('Ask')
      );
      await act(async () => {
        askBtn.click();
      });
      await flush();

      expect(container.querySelector('#conduct-candidate-answers').value).toContain('with production metrics');

      // Close assistant drawer
      await act(async () => {
        container.querySelector('button[aria-label="Close Assistant Drawer"]').click();
      });
      await flush();

      // 5) Save private Conduct & Prep notes manually
      const savePrepBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Save') && b.textContent.includes('Notes')
      );
      await act(async () => {
        savePrepBtn.click();
      });
      await flush();
      expect(countFbSubmits()).toBe(fbSubmitsBefore);

      // 6) Transfer recorded notes & responses into Interview Feedback Modal (NO auto-submit!)
      const transferBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Transfer to Interview Feedback')
      );
      await act(async () => {
        transferBtn.click();
      });
      await flush();

      expect(container.querySelector('#fb-questions_asked').value).toContain('How do you isolate re-render bottlenecks');
      expect(container.querySelector('#fb-candidate_responses').value).toContain('React DevTools');
      expect(container.querySelector('#fb-candidate_responses').value).toContain('with production metrics');
      expect(container.querySelector('#fb-key_strengths').value).toContain('Strong React profiling');
      expect(container.querySelector('#fb-technical_observations').value).toContain('disciplined frontend profiling');
      // Never auto-submitted!
      expect(countFbSubmits()).toBe(fbSubmitsBefore);
    } finally {
      window.SpeechRecognition = origSpeech;
    }
  });

  test('Phase 12E – Voice/Chat Conversational Feedback Extraction, Form Sync, Manual Edits & Submission', async () => {
    window.history.pushState({}, '', '/');
    window.localStorage.clear();
    mockAuthState.session = fakeSession;
    activeBackendRole = ROLES.HR_ADMIN;

    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'P12E Frontend Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Senior React Screen',
            interview_type: 'Technical Interview',
            duration_minutes: 60,
            decision_mandatory: true,
            written_feedback_mandatory: true
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const todayYmd = new Date().toISOString().slice(0, 10);
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: todayYmd,
        start_time: '15:00',
        duration_minutes: 60,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/p12e-live'
      })
    });

    activeBackendRole = ROLES.INTERVIEWER;
    const countDraftSaves = () =>
      global.fetch.mock.calls.filter(([u, opts]) => String(u).includes('/feedback/draft') && String(opts?.method || '').toUpperCase() === 'PUT').length;
    const countFbSubmits = () =>
      global.fetch.mock.calls.filter(([u, opts]) => String(u).includes('/feedback/submit') && String(opts?.method || '').toUpperCase() === 'POST').length;
    const draftSavesBefore = countDraftSaves();
    const fbSubmitsBefore = countFbSubmits();

    const origSpeech = window.SpeechRecognition;
    let speechInst = null;
    window.SpeechRecognition = jest.fn(() => {
      speechInst = {
        continuous: false,
        interimResults: false,
        lang: 'en-US',
        onstart: null,
        onresult: null,
        onerror: null,
        onend: null,
        start: jest.fn(() => { if (speechInst.onstart) speechInst.onstart(); }),
        stop: jest.fn(() => { if (speechInst.onend) speechInst.onend(); }),
        abort: jest.fn()
      };
      return speechInst;
    });

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/my-interviews']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      // 1) Open Interview Feedback Modal manually -> Blank Manual Entry form & missing mandatory checklist visible initially
      const fbBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Submit Feedback'
      );
      expect(fbBtn).toBeTruthy();
      await act(async () => {
        fbBtn.click();
      });
      await flush();
      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Manual Entry');
      expect(container.querySelector('#fb-key_strengths').value).toBe('');
      expect(container.querySelector('#fb-areas_of_improvement').value).toBe('');
      expect(container.querySelector('#fb-technical_observations').value).toBe('');
      expect(container.querySelector('[data-testid="feedback-missing-mandatory"]')).toBeTruthy();

      // 2) Launch Prepare Feedback with Assistant directly from inside the modal
      const openVoiceFbBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.includes('Prepare Feedback with Assistant')
      );
      expect(openVoiceFbBtn).toBeTruthy();
      await act(async () => {
        openVoiceFbBtn.click();
      });
      await flush();

      // 3) Speak first conversational feedback turn via Voice, verify editable transcription, then submit Ask
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      await act(async () => {
        container.querySelector('button[aria-label="Start voice input"]').click();
      });
      await act(async () => {
        speechInst.onresult({
          resultIndex: 0,
          results: [
            Object.assign(
              [{ transcript: 'The candidate has strong React knowledge, good component design skills, but needs improvement in performance optimization. Communication was good. Overall, I recommend Pass.' }],
              { isFinal: true }
            )
          ]
        });
      });
      await flush();

      const chatInput = container.querySelector('textarea[aria-label="Assistant message input"]');
      expect(chatInput.value).toContain('strong React knowledge');
      // Never auto-submitted!
      expect(countDraftSaves()).toBe(draftSavesBefore);
      expect(countFbSubmits()).toBe(fbSubmitsBefore);

      await act(async () => {
        Array.from(container.querySelectorAll('button[type="submit"]')).find((b) => b.textContent.includes('Ask')).click();
      });
      await flush();

      // 4) Actual Feedback Form populates cleanly with observations, decision, provenance, and skippable follow-ups
      expect(container.querySelector('#fb-key_strengths').value).toContain('Strong React knowledge');
      expect(container.querySelector('#fb-areas_of_improvement').value).toContain('Performance optimization');
      expect(container.querySelector('#fb-communication_observations').value).toContain('Communication was good');
      expect(container.textContent).toContain('Conversational Feedback Summary & Follow-Ups');
      expect(container.textContent).toContain('You noted strong React skills. Can you provide one specific example observed?');

      // Dismiss one optional follow-up prompt (not forced!)
      const skipBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Skip');
      await act(async () => {
        skipBtn.click();
      });
      await flush();

      // Close drawer briefly to make manual form edits on Technical Rating = 5 & Concerns
      await act(async () => {
        container.querySelector('button[aria-label="Close Assistant Drawer"]').click();
      });
      await flush();

      const techGroup = container.querySelector('[role="group"][aria-label="Technical / Role-Specific"]');
      const techBtn5 = Array.from(techGroup.querySelectorAll('button')).find((b) => b.textContent.trim().startsWith('5'));
      await act(async () => {
        techBtn5.click();
      });
      const concernsTa = container.querySelector('#fb-concerns_risks');
      await act(async () => {
        taSetter.call(concernsTa, 'Check notice period flexibility.');
        concernsTa.dispatchEvent(new Event('input', { bubbles: true }));
        concernsTa.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();

      // 5) Re-open Prepare Feedback with Assistant and refine ONLY communication rating & clarity observation
      await act(async () => {
        Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Prepare Feedback with Assistant')).click();
      });
      await flush();
      const chatIn2 = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(chatIn2, 'Change the communication rating to 4 and add that the candidate explained technical concepts clearly.');
        chatIn2.dispatchEvent(new Event('input', { bubbles: true }));
        chatIn2.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => {
        Array.from(container.querySelectorAll('button[type="submit"]')).find((b) => b.textContent.includes('Ask')).click();
      });
      await flush();
      await act(async () => {
        container.querySelector('button[aria-label="Close Assistant Drawer"]').click();
      });
      await flush();

      // Verify Communication Rating updated to 4, observation appended, AND manual Technical=5 + Concerns stayed intact!
      const commGroup = container.querySelector('[role="group"][aria-label="Communication"]');
      const commBtn4 = Array.from(commGroup.querySelectorAll('button')).find((b) => b.textContent.trim().startsWith('4'));
      expect(commBtn4.className).toContain('ring-2');
      const techGroupAfter = container.querySelector('[role="group"][aria-label="Technical / Role-Specific"]');
      const techBtn5After = Array.from(techGroupAfter.querySelectorAll('button')).find((b) => b.textContent.trim().startsWith('5'));
      expect(techBtn5After.className).toContain('ring-2');
      expect(container.querySelector('#fb-concerns_risks').value).toBe('Check notice period flexibility.');
      expect(container.querySelector('#fb-communication_observations').value).toContain('Explained technical concepts clearly');
      expect(countDraftSaves()).toBe(draftSavesBefore);
      expect(countFbSubmits()).toBe(fbSubmitsBefore);

      // 6) Manual Save as Draft -> Preview Feedback -> Final Submit -> Locked
      const saveDraftBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Save as Draft'));
      await act(async () => {
        saveDraftBtn.click();
      });
      await flush();
      expect(countDraftSaves()).toBe(draftSavesBefore + 1);
      expect(countFbSubmits()).toBe(fbSubmitsBefore);

      const previewBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Preview Feedback'));
      await act(async () => {
        previewBtn.click();
      });
      await flush();
      expect(container.textContent).toContain('Review Before Final Submission');

      const submitFinalBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Submit Final Feedback'));
      await act(async () => {
        submitFinalBtn.click();
      });
      await flush();
      expect(countFbSubmits()).toBe(fbSubmitsBefore + 1);
      expect(container.textContent).toContain('Final Feedback Submitted & Locked');
      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Submitted (Read-Only)');
    } finally {
      window.SpeechRecognition = origSpeech;
    }
  });

  test('Critical UX Correction – Interview Feedback: Blank Manual Default, Explicit Assistant Mode, Discard Suggestions & Saved Draft Protection', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'UX Correction Frontend Loop',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'Technical Round',
            interview_type: 'Technical Interview',
            duration_minutes: 45,
            decision_mandatory: true,
            written_feedback_mandatory: true
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/schedule', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        interview_date: new Date().toISOString().slice(0, 10),
        start_time: '10:00',
        duration_minutes: 45,
        timezone: 'UTC',
        interview_mode: 'Online',
        meeting_location: 'https://meet.google.com/ux-check'
      })
    });
    activeBackendRole = ROLES.INTERVIEWER;

    // Seed stale assistant feedback draft for a DIFFERENT round (9999) in localStorage before opening round 1200
    window.localStorage.setItem(
      'proofhire_assistant_drafts_user-uuid-1',
      JSON.stringify({
        ownerUserId: 'user-uuid-1',
        expiresAt: Date.now() + 3600000,
        drafts: {
          interview_feedback: {
            draftId: 'draft-stale-9999',
            module: 'interview_feedback',
            source: 'assistant',
            lastModifiedBy: 'assistant',
            appliedToForm: true,
            updatedAt: new Date(Date.now() - 60000).toISOString(),
            data: {
              round_id: 9999,
              key_strengths: 'STALE OTHER ROUND STRENGTH',
              decision: 'Fail',
              overall_rating: 1
            }
          }
        }
      })
    );

    const origSpeech = window.SpeechRecognition;
    window.SpeechRecognition = jest.fn(() => ({
      continuous: false,
      interimResults: false,
      lang: 'en-US',
      start: jest.fn(),
      stop: jest.fn(),
      abort: jest.fn()
    }));

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/my-interviews']}>
            <App />
          </MemoryRouter>
        );
      });
      await flush();

      // 1) Open new feedback form for Round 1200 -> MUST be completely blank & Manual Entry (stale round 9999 draft ignored!)
      const fbBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Submit Feedback'
      );
      expect(fbBtn).toBeTruthy();
      await act(async () => {
        fbBtn.click();
      });
      await flush();

      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Manual Entry');
      expect(container.querySelector('#fb-key_strengths').value).toBe('');
      expect(container.querySelector('#fb-areas_of_improvement').value).toBe('');
      expect(container.querySelector('#fb-concerns_risks').value).toBe('');
      expect(container.textContent).not.toContain('STALE OTHER ROUND STRENGTH');
      expect(container.textContent).not.toContain('Assistant suggestions applied');

      // 2) Manual entry works cleanly first without assistant
      const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      const manualConcern = container.querySelector('#fb-concerns_risks');
      await act(async () => {
        taSetter.call(manualConcern, 'Manual availability concern.');
        manualConcern.dispatchEvent(new Event('input', { bubbles: true }));
        manualConcern.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();
      expect(container.querySelector('#fb-concerns_risks').value).toBe('Manual availability concern.');

      // 3) Explicitly request Assistant help -> preserves manual entry, populates assistant suggestions, all editable
      await act(async () => {
        Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Prepare Feedback with Assistant')).click();
      });
      await flush();

      const chatInput = container.querySelector('textarea[aria-label="Assistant message input"]');
      await act(async () => {
        taSetter.call(chatInput, 'The candidate has strong React knowledge, good component design skills, but needs improvement in performance optimization. Communication was good. Overall, I recommend Pass.');
        chatInput.dispatchEvent(new Event('input', { bubbles: true }));
        chatInput.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => {
        Array.from(container.querySelectorAll('button[type="submit"]')).find((b) => b.textContent.includes('Ask')).click();
      });
      await flush();
      await act(async () => {
        container.querySelector('button[aria-label="Close Assistant Drawer"]').click();
      });
      await flush();

      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Assistant-Assisted Entry');
      expect(container.querySelector('#fb-key_strengths').value).toContain('Strong React knowledge');
      expect(container.querySelector('#fb-concerns_risks').value).toBe('Manual availability concern.');
      expect(container.querySelector('#fb-key_strengths').disabled).toBe(false);

      // 4) Reject / Discard assistant suggestions -> reverts to pre-assistant manual entry cleanly
      const discardBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Discard Draft');
      expect(discardBtn).toBeTruthy();
      await act(async () => {
        discardBtn.click();
      });
      await flush();

      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Manual Entry');
      expect(container.querySelector('#fb-key_strengths').value).toBe('');
      expect(container.querySelector('#fb-concerns_risks').value).toBe('Manual availability concern.');

      // 5) Manual Save as Draft -> Close -> Reopen -> Saved Draft loads cleanly without auto-prefill
      await act(async () => {
        taSetter.call(container.querySelector('#fb-key_strengths'), 'Manual strengths verified directly.');
        container.querySelector('#fb-key_strengths').dispatchEvent(new Event('input', { bubbles: true }));
        container.querySelector('#fb-key_strengths').dispatchEvent(new Event('change', { bubbles: true }));
      });
      await act(async () => {
        Array.from(container.querySelectorAll('button')).find((b) => b.textContent.includes('Save as Draft')).click();
      });
      await flush();
      await act(async () => {
        container.querySelector('button[aria-label="Close feedback modal"]').click();
      });
      await flush();

      // Re-open draft via "Edit Draft" button
      const editDraftBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent.trim() === 'Edit Draft'
      );
      expect(editDraftBtn).toBeTruthy();
      await act(async () => {
        editDraftBtn.click();
      });
      await flush();

      expect(container.querySelector('[data-testid="feedback-entry-mode-badge"]').textContent).toContain('Saved Draft');
      expect(container.querySelector('#fb-key_strengths').value).toBe('Manual strengths verified directly.');
      expect(container.querySelector('#fb-concerns_risks').value).toBe('Manual availability concern.');
    } finally {
      window.SpeechRecognition = origSpeech;
    }
  });

  test('Phase 12F – Consolidated Feedback Short View / Long View, Role Defaults, Cross-Round Comparison & Final Decision Controls', async () => {
    activeBackendRole = ROLES.ADMIN;
    mockAuthState.session = fakeSession;

    // Seed two-round workflow and multi-round feedback with conflicting decisions + approval comment
    await global.fetch('http://localhost:8002/api/workflows', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Phase 12F Panel Workflow',
        job_master_id: 1,
        status: 'active',
        rounds: [
          {
            round_name: 'HR Screening',
            interview_type: 'HR Screening',
            duration_minutes: 30,
            approval_required: true
          },
          {
            round_name: 'Technical Deep Dive',
            interview_type: 'Technical Interview',
            duration_minutes: 60,
            approval_required: true
          }
        ]
      })
    });
    await global.fetch('http://localhost:8002/api/shortlists', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_id: 101, job_id: 1, status: 'Shortlisted' })
    });
    await global.fetch('http://localhost:8002/api/candidates/101/interview-process', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-1'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1201/assign', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids: ['user-uuid-2'] })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/lifecycle', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Completed' })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1201/lifecycle', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'Completed' })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1200/feedback/submit', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overall_rating: 3,
        technical_rating: 4,
        communication_rating: 4,
        problem_solving_rating: 4,
        experience_rating: 4,
        professionalism_rating: 5,
        key_strengths: 'Strong API fundamentals and clear collaboration.',
        areas_of_improvement: 'Needs deeper caching strategy depth.',
        technical_observations: 'Solved concurrency scenario cleanly.',
        communication_observations: 'Structured verbal explanations.',
        concerns_risks: 'Notice period timeline needs alignment.',
        questions_asked: 'Q1: Explain idempotent webhook design.',
        candidate_responses: 'A1: Described deduplication keys and transactional outbox.',
        recommended_next_steps: 'Proceed to deep dive with caching focus.',
        decision: 'Hold'
      })
    });
    await global.fetch('http://localhost:8002/api/approvals/2100/approve', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: 'Approved R1 HR Screening feedback for progression.' })
    });
    await global.fetch('http://localhost:8002/api/interviews/rounds/1201/feedback/submit', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        overall_rating: 5,
        technical_rating: 5,
        communication_rating: 4,
        problem_solving_rating: 5,
        experience_rating: 5,
        professionalism_rating: 5,
        key_strengths: 'Strong API fundamentals and clear collaboration.',
        areas_of_improvement: 'Minor edge case on cache invalidation TTL.',
        technical_observations: 'Mastered distributed locking and Postgres indexing.',
        communication_observations: 'Crisp trade-off walkthrough.',
        questions_asked: 'Q2: Design high-throughput Redis rate limiter.',
        candidate_responses: 'A2: Built sliding-window Lua script design.',
        recommended_next_steps: 'Strong Hire recommendation.',
        decision: 'Pass'
      })
    });
    await global.fetch('http://localhost:8002/api/approvals/2101/approve', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment: 'Approved R2 Technical feedback.' })
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/feedback-review']}>
          <App />
        </MemoryRouter>
      );
    });
    await flush();

    // 1. Interview Feedback Review ("feedback-review"): immediately shows inline Consolidated Long View by default for HR/Admin
    expect(container.querySelector('[data-testid="consolidated-feedback-panel"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="consolidated-long-view"]')).toBeTruthy();

    // Row button ("Long / Short View") also opens the full Consolidated Feedback modal cleanly
    const longShortBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Long / Short View')
    );
    expect(longShortBtn).toBeTruthy();
    await act(async () => {
      longShortBtn.click();
    });
    await flush();

    const consDialog = container.querySelector('[role="dialog"]');
    expect(consDialog).toBeTruthy();
    const longView = consDialog.querySelector('[data-testid="consolidated-long-view"]');
    expect(longView).toBeTruthy();
    // Original submitted feedback in Long View must be strictly read-only (no form controls inside)
    expect(longView.querySelectorAll('input, textarea, select').length).toBe(0);
    expect(longView.textContent).toContain('Round 1: HR Screening');
    expect(longView.textContent).toContain('Round 2: Technical Deep Dive');
    expect(longView.textContent).toContain('Q1: Explain idempotent webhook design.');
    expect(longView.textContent).toContain('A2: Built sliding-window Lua script design.');
    expect(longView.textContent).toContain('Approved R1 HR Screening feedback for progression.');

    // Cross-Round Comparison & Trajectory
    const compPanel = consDialog.querySelector('[data-testid="consolidated-feedback-comparison"]');
    expect(compPanel).toBeTruthy();
    expect(compPanel.textContent).toContain('Improved across rounds');
    expect(compPanel.textContent).toContain('Strong API fundamentals and clear collaboration.');
    expect(compPanel.textContent).toContain('Hold');
    expect(compPanel.textContent).toContain('Pass');

    // Expand / Collapse Accordion toggle in Long View
    const collapseBtn = Array.from(longView.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Collapse All');
    await act(async () => {
      collapseBtn.click();
    });
    await flush();
    expect(longView.textContent).not.toContain('Q1: Explain idempotent webhook design.');

    const expandBtn = Array.from(longView.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Expand All');
    await act(async () => {
      expandBtn.click();
    });
    await flush();
    expect(longView.textContent).toContain('Q1: Explain idempotent webhook design.');

    // Toggle Long View -> Short View instantly
    await act(async () => {
      consDialog.querySelector('[data-testid="feedback-view-short"]').click();
    });
    await flush();
    const shortView = consDialog.querySelector('[data-testid="consolidated-short-view"]');
    expect(shortView).toBeTruthy();
    expect(shortView.textContent).toContain('Assistant-Generated Summary (Advisory Only');
    expect(shortView.textContent).toContain('Technical Assessment');
    expect(shortView.textContent).toContain('Communication Assessment');
    expect(shortView.textContent).toContain('Solved concurrency scenario cleanly.');
    expect(shortView.textContent).toContain('Strong Hire recommendation.');

    // Close modal before switching screens
    const closeConsModalBtn = container.querySelector('button[aria-label="Close consolidated feedback modal"]');
    if (closeConsModalBtn) {
      await act(async () => {
        closeConsModalBtn.click();
      });
      await flush();
    }

    // 2. Approval Center immediately shows inline Short View default and allows instant switch to Long View
    const approvalsNav = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent.includes('Approval Center')
    );
    expect(approvalsNav).toBeTruthy();
    await act(async () => {
      approvalsNav.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="consolidated-short-view"]')).toBeTruthy();

    const inspectApprovalBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Review & Approve') || b.textContent.trim() === 'View'
    );
    expect(inspectApprovalBtn).toBeTruthy();
    await act(async () => {
      inspectApprovalBtn.click();
    });
    await flush();
    const approvalScope = container.querySelector('[role="dialog"]') || container;
    expect(approvalScope.querySelector('[data-testid="consolidated-short-view"]')).toBeTruthy();
    await act(async () => {
      approvalScope.querySelector('[data-testid="feedback-view-long"]').click();
    });
    await flush();
    expect(approvalScope.querySelector('[data-testid="consolidated-long-view"]')).toBeTruthy();

    // 3. Final Hiring Review integrates Consolidated Panel + Management Comments + Additional Notes + Manual Decision Confirmation
    const finalReviewNav = Array.from(container.querySelectorAll('nav button')).find((b) =>
      b.textContent.includes('Final Hiring Review')
    );
    expect(finalReviewNav).toBeTruthy();
    await act(async () => {
      finalReviewNav.click();
    });
    await flush();

    const reviewCandBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Open Review')
    );
    expect(reviewCandBtn).toBeTruthy();
    await act(async () => {
      reviewCandBtn.click();
    });
    await flush();

    // Verify role-based view defaults: Management/Approvers/Approval Center -> Short View; HR detailed review -> Long View
    expect(getDefaultFeedbackViewMode({ role: ROLES.SUPER_ADMIN }, 'final-review')).toBe('short');
    expect(getDefaultFeedbackViewMode({ role: ROLES.APPROVER }, 'final-review')).toBe('short');
    expect(getDefaultFeedbackViewMode({ role: ROLES.APPROVER }, 'feedback-review')).toBe('short');
    expect(getDefaultFeedbackViewMode({ role: ROLES.ADMIN, permissions: ['review_feedback'] }, 'approvals')).toBe('short');
    expect(getDefaultFeedbackViewMode({ role: ROLES.ADMIN, permissions: ['review_feedback'] }, 'feedback-review')).toBe('long');
    expect(getDefaultFeedbackViewMode({ role: ROLES.ADMIN, permissions: ['review_feedback'] }, 'final-review')).toBe('long');

    // HR Admin defaults to Long View on Final Hiring Review overview tab and can toggle instantly to Short View
    expect(container.querySelector('[data-testid="consolidated-feedback-panel"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="consolidated-long-view"]')).toBeTruthy();
    await act(async () => {
      container.querySelector('[data-testid="feedback-view-short"]').click();
    });
    await flush();
    expect(container.querySelector('[data-testid="consolidated-short-view"]')).toBeTruthy();

    // Switch to Final Review & Decision tab
    const finalDecTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Final Review & Decision')
    );
    expect(finalDecTab).toBeTruthy();
    await act(async () => {
      finalDecTab.click();
    });
    await flush();
    expect(container.querySelector('[data-testid="consolidated-feedback-panel"]')).toBeTruthy();

    const selectHireBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent.trim() === 'Select / Hire'
    );
    expect(selectHireBtn).toBeTruthy();
    await act(async () => {
      selectHireBtn.click();
    });
    await flush();

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('Manual Confirmation Required:');
    const textareas = dialog.querySelectorAll('textarea');
    expect(textareas.length).toBeGreaterThanOrEqual(3);

    const taSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    const setTextareaValue = (el, val) => {
      taSetter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    await act(async () => {
      setTextareaValue(textareas[0], 'Unanimous technical alignment after clarifying R1 hold concern.');
      setTextareaValue(textareas[1], 'Approved L5 compensation band with Engineering VP sign-off.');
      setTextareaValue(textareas[2], 'Schedule onboarding buddy match after offer acceptance.');
    });
    await flush();

    const confirmDecisionBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent.includes('Confirm Select / Hire')
    );
    expect(confirmDecisionBtn).toBeTruthy();
    await act(async () => {
      confirmDecisionBtn.click();
    });
    await flush();

    expect(container.textContent).toContain('Selected');
    const persistedTextareas = Array.from(container.querySelectorAll('textarea')).map((t) => t.value);
    expect(persistedTextareas).toContain('Approved L5 compensation band with Engineering VP sign-off.');
    expect(persistedTextareas).toContain('Schedule onboarding buddy match after offer acceptance.');
  });
});
