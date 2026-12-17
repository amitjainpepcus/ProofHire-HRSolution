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
  ROLE_PERMISSIONS,
  hasPermission
} from './utils/permissions';
import {
  formatShortDate,
  getMatchConfidence,
  matchesUploadDateFilter
} from './utils/format';
import { composeJobDescriptionText, formatExperienceRange } from './utils/jobFormat';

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

  beforeEach(() => {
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
      if (u.endsWith('/api/jobs')) {
        return { ok: true, json: async () => ({ success: true, jobs: [master1, master2] }) };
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
        const jm = [master1, master2].find((m) => Number(m.id) === Number(body.job_master_id));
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
        const jm = [master1, master2].find((m) => Number(m.id) === Number(body.job_master_id));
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
        return {
          ok: true,
          json: async () => ({
            success: true,
            round: r
              ? {
                  ...r,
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
                  my_preparation_notes: prep ? prep.notes : '',
                  my_preparation_notes_updated_at: prep ? prep.updated_at : null,
                  has_preparation_notes: Boolean(prep && prep.notes),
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
          approval_config: finalConfigStore
        };
      };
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
      if (u.includes('/api/assistant/conversations')) {
        return { ok: true, json: async () => ({ success: true, conversations: assistantConversationsStore }) };
      }
      if (u.includes('/api/assistant/chat') && method === 'POST') {
        const reply = {
          conversation_id: 8001,
          answer_text: `Pipeline currently tracks ${sampleCandidates.length} candidates across 2 active jobs.`,
          key_points: ['1 completed interview awaiting feedback.', '1 candidate ready for review.'],
          navigation_links: [{ label: 'Open Candidates', screen: 'candidates' }],
          agent_used: 'RecruitmentMonitorAgent',
          model_used: 'deterministic-orchestrator'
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
        const enriched = myList.map((r) => ({
          ...r,
          viewer_date: r.interview_date,
          viewer_start_time: r.start_time,
          viewer_end_time: r.end_time,
          viewer_timezone: r.timezone || 'UTC',
          has_preparation_notes: Boolean(prepNotesStore[`${r.id}:user-uuid-1`]?.notes)
        }));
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
});
