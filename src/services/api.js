// src/services/api.js - Frontend API Service for ProofHire
// Connects the React application to the FastAPI Python backend.

const RAW_BASE = process.env.REACT_APP_API_URL || process.env.REACT_APP_API_BASE_URL || 'http://localhost:8000';
const API_BASE = RAW_BASE.replace(/\/+$/, '').replace(/\/api$/, '');

const asArray = (v) => (Array.isArray(v) ? v : []);

let tokenProvider = null;
let unauthorizedHandler = null;

export function setAuthTokenProvider(provider) {
  tokenProvider = typeof provider === 'function' ? provider : null;
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : null;
}

/**
 * Standardizes a candidate record from the backend so every screen can render it safely.
 */
export function normalizeCandidate(c) {
  if (!c) return null;

  const evaluated = c.evaluationStatus && c.evaluationStatus !== 'pending';
  const score = typeof c.fitScore === 'number' ? c.fitScore : 0;
  const fallbackJob =
    c.job_title_snapshot || c.job_id
      ? {
        id: c.job_id || null,
        title: c.job_title_snapshot || '',
        description: c.job_description_snapshot || '',
        job_master_id: c.job_master_id || null
      }
      : null;

  return {
    id: c.id ? `cand-${c.id}` : `cand-${Date.now()}`,
    dbId: c.id,
    jobId: c.job_id || null,
    jobMasterId: c.job_master_id || c.job?.job_master_id || null,
    job: c.job || fallbackJob,
    name: c.name || 'Unnamed Candidate',
    email: c.email || 'Not provided',
    phone: c.phone || '',
    role: c.role || 'Not stated',
    location: c.location || 'Not stated',
    experience: c.experience || 'Not stated',
    experienceYears: typeof c.experienceYears === 'number' ? c.experienceYears : 0,
    fitScore: score,
    fitBand: c.fitBand || (evaluated ? 'Low Fit' : 'Not Evaluated'),
    scoreBreakdown: c.scoreBreakdown || null,
    topStrength: c.topStrength || '—',
    mainGap: c.mainGap || '—',
    summary: c.summary || c.text_preview || '',
    skills: asArray(c.skills),
    requirementMatches: asArray(c.requirementMatches).map((r, i) => ({
      id: r.id || `R${i + 1}`,
      requirement: r.requirement || 'Requirement',
      importance: r.importance || 'must_have',
      status: ['full', 'partial', 'missing'].includes(r.status) ? r.status : 'missing',
      statusLabel: r.statusLabel || 'Gap / Missing',
      evidence: r.evidence || '',
      evidenceVerified: Boolean(r.evidenceVerified),
      reasoning: r.reasoning || ''
    })),
    workHistory: asArray(c.workHistory).map((w) => ({ ...w, bullets: asArray(w.bullets) })),
    projects: asArray(c.projects),
    education: c.education || { degree: '', institution: '', year: '' },
    strengths: asArray(c.strengths),
    gaps: asArray(c.gaps),
    suggestedQuestions: asArray(c.suggestedQuestions),
    evaluationStatus: c.evaluationStatus || 'pending',
    evaluationModel: c.evaluationModel || c.evaluation_model || '',
    evaluationError: c.evaluationError || null,
    evaluatedAt: c.evaluated_at || null,
    filename: c.filename || '',
    resume_text: c.resume_text || '',
    uploaded_at: c.uploaded_at || '',
    activeShortlist: c.activeShortlist || null,
    shortlists: asArray(c.shortlists),
    shortlistHistory: asArray(c.shortlistHistory),
    interviewProcess: c.interviewProcess || null,
    assignedJobWorkflow: c.assignedJobWorkflow || null,
    interviewEvaluation: c.interviewEvaluation || null
  };
}

/** Parses a FastAPI response and throws a readable error message on failure. */
async function handle(response, fallbackMessage) {
  let data = null;
  try {
    data = await response.json();
  } catch (e) {
    data = null;
  }
  if (!response.ok) {
    const detail = data && data.detail;
    const message =
      typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map((d) => d?.msg || JSON.stringify(d)).join('; ')
          : detail?.message
            ? `${detail.message}${detail.errors ? ' ' + detail.errors.map((e) => `${e.filename}: ${e.error}`).join('; ') : ''}`
            : fallbackMessage;
    const err = new Error(message);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function buildAuthHeaders(existingHeaders = {}, explicitToken = null, forceOverride = false) {
  const headers = { ...existingHeaders };
  const existingAuthKey = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization');
  if (forceOverride && explicitToken) {
    if (existingAuthKey) delete headers[existingAuthKey];
    headers.Authorization = `Bearer ${explicitToken}`;
    return headers;
  }
  if (existingAuthKey) return headers;

  const token = explicitToken || (tokenProvider ? await tokenProvider() : null);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function request(path, options = {}, fallbackMessage = 'Request failed.') {
  const { _skipAuthRetry = false, ...fetchOptions } = options || {};
  let lastTokenSent = null;

  const performFetch = async (explicitToken = null, forceOverride = false) => {
    const headers = await buildAuthHeaders(fetchOptions.headers || {}, explicitToken, forceOverride);
    const authHeaderKey = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization');
    const authHeaderVal = authHeaderKey ? String(headers[authHeaderKey] || '') : '';
    lastTokenSent = authHeaderVal.replace(/^Bearer\s+/i, '').trim() || null;
    try {
      return await fetch(`${API_BASE}${path}`, { ...fetchOptions, headers });
    } catch (e) {
      throw new Error(`Cannot reach the ProofHire backend at ${API_BASE}. Is it running?`);
    }
  };

  let response = await performFetch();

  if (response.status === 401 && unauthorizedHandler && !_skipAuthRetry) {
    const refreshedToken = await unauthorizedHandler(lastTokenSent);
    if (refreshedToken) {
      response = await performFetch(refreshedToken, true);
    }
  }

  return handle(response, fallbackMessage);
}

const numericId = (candidateId) => String(candidateId).replace(/^cand-/, '');

const jobBody = (job) =>
  JSON.stringify(
    job && job.description
      ? {
        job_title: job.title || '',
        job_description: job.description,
        job_master_id: job.jobMasterId || job.job_master_id || null
      }
      : {}
  );

export async function getAuthMe(explicitToken = null, options = {}) {
  const headers = explicitToken ? { Authorization: `Bearer ${explicitToken}` } : {};
  const data = await request(
    '/api/auth/me',
    { headers, _skipAuthRetry: Boolean(options?._skipAuthRetry) },
    'Failed to load user profile.'
  );
  return data.user;
}

// -----------------------------------------------------------------------------
// User Management, Roles & Audit Logs (Super Admin)
// -----------------------------------------------------------------------------

export async function getUsers({ q = '', role = '', status = '' } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  if (role && role !== 'all') params.set('role', role);
  if (status && status !== 'all') params.set('status', status);
  const qs = params.toString();
  const data = await request(`/api/users${qs ? `?${qs}` : ''}`, {}, 'Failed to load users.');
  return asArray(data.users);
}

export async function createUser(payload) {
  const data = await request(
    '/api/users',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to create user.'
  );
  return data.user;
}

export async function updateUser(userId, payload) {
  const data = await request(
    `/api/users/${userId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update user.'
  );
  return data.user;
}

export async function changeUserRole(userId, role) {
  const data = await request(
    `/api/users/${userId}/role`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role })
    },
    'Failed to change user role.'
  );
  return data.user;
}

export async function changeUserStatus(userId, isActive) {
  const data = await request(
    `/api/users/${userId}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: Boolean(isActive) })
    },
    'Failed to update account status.'
  );
  return data.user;
}

export async function updateUserPermissions(userId, customPermissions) {
  const data = await request(
    `/api/users/${userId}/permissions`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(customPermissions)
    },
    'Failed to update user permissions.'
  );
  return data.user;
}

export async function getRolesCatalog() {
  return request('/api/roles', {}, 'Failed to load roles catalog.');
}

export async function getRoleMasterList({ q = '', status = '' } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  if (status && status !== 'all') params.set('status', status);
  const qs = params.toString();
  return request(`/api/role-master${qs ? `?${qs}` : ''}`, {}, 'Failed to load Role Master.');
}

export async function getRoleMasterDetail(roleId) {
  const data = await request(`/api/role-master/${roleId}`, {}, 'Failed to load role details.');
  return data.role;
}

export async function getRoleMasterPermissions() {
  return request('/api/role-master/permissions', {}, 'Failed to load system permissions.');
}

export async function createRoleMaster(payload) {
  const data = await request(
    '/api/role-master',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to create role.'
  );
  return data.role;
}

export async function updateRoleMaster(roleId, payload) {
  const data = await request(
    `/api/role-master/${roleId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update role.'
  );
  return data.role;
}

export async function duplicateRoleMaster(roleId, payload = {}) {
  const data = await request(
    `/api/role-master/${roleId}/duplicate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to duplicate role.'
  );
  return data.role;
}

export async function setRoleMasterStatus(roleId, isActive, reassignToRoleId = null) {
  const body = { is_active: Boolean(isActive) };
  if (reassignToRoleId !== null && reassignToRoleId !== undefined && reassignToRoleId !== '') {
    body.reassign_to_role_id = Number(reassignToRoleId);
  }
  const data = await request(
    `/api/role-master/${roleId}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    },
    'Failed to update role status.'
  );
  return data.role;
}

export async function deleteRoleMaster(roleId, reassignToRoleId = null) {
  const qs =
    reassignToRoleId !== null && reassignToRoleId !== undefined && reassignToRoleId !== ''
      ? `?reassign_to_role_id=${encodeURIComponent(reassignToRoleId)}`
      : '';
  return request(
    `/api/role-master/${roleId}${qs}`,
    { method: 'DELETE' },
    'Failed to delete role.'
  );
}

export async function getAuditLogs(limit = 100) {
  const data = await request(`/api/audit-logs?limit=${limit}`, {}, 'Failed to load audit logs.');
  return asArray(data.logs);
}

// -----------------------------------------------------------------------------
// Interviewer Assignments
// -----------------------------------------------------------------------------

export async function getAvailableInterviewers() {
  const data = await request('/api/interviewers', {}, 'Failed to load interviewers.');
  return asArray(data.interviewers);
}

export async function getCandidateAssignments(candidateId) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/assignments`,
    {},
    'Failed to load candidate assignments.'
  );
  return asArray(data.assignments);
}

export async function assignInterviewer(candidateId, payload) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/assignments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to assign interviewer.'
  );
  return data.assignment;
}

export async function unassignInterviewer(candidateId, interviewerUserId) {
  return request(
    `/api/candidates/${numericId(candidateId)}/assignments/${encodeURIComponent(interviewerUserId)}`,
    { method: 'DELETE' },
    'Failed to unassign interviewer.'
  );
}

// -----------------------------------------------------------------------------
// Candidate Shortlisting APIs (Part 2)
// -----------------------------------------------------------------------------

export async function getShortlists({ q = '', jobTitle = '', jobId = null, status = '', sortBy = 'date-desc', includeRemoved = false } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  if (jobTitle && jobTitle !== 'all') params.set('job_title', jobTitle);
  if (jobId) params.set('job_id', String(jobId));
  if (status && status !== 'all') params.set('status', status);
  if (sortBy) params.set('sort_by', sortBy);
  if (includeRemoved) params.set('include_removed', 'true');
  const qs = params.toString();
  return request(`/api/shortlists${qs ? `?${qs}` : ''}`, {}, 'Failed to load shortlisted candidates.');
}

export async function shortlistCandidate(payload) {
  const data = await request(
    '/api/shortlists',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to shortlist candidate.'
  );
  return data.shortlist;
}

export async function bulkShortlistCandidates(payload) {
  return request(
    '/api/shortlists/bulk',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to bulk shortlist candidates.'
  );
}

export async function getShortlistDetail(shortlistId) {
  const data = await request(`/api/shortlists/${shortlistId}`, {}, 'Failed to load shortlist details.');
  return data.shortlist;
}

export async function getCandidateShortlists(candidateId) {
  return request(
    `/api/candidates/${numericId(candidateId)}/shortlists`,
    {},
    'Failed to load candidate shortlist status.'
  );
}

export async function updateShortlistStatus(shortlistId, payload) {
  const data = await request(
    `/api/shortlists/${shortlistId}/status`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update shortlist status.'
  );
  return data.shortlist;
}

export async function updateShortlistNotes(shortlistId, notes) {
  const data = await request(
    `/api/shortlists/${shortlistId}/notes`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes })
    },
    'Failed to update shortlist notes.'
  );
  return data.shortlist;
}

export async function removeFromShortlist(shortlistId, reason) {
  const data = await request(
    `/api/shortlists/${shortlistId}/remove`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    },
    'Failed to remove candidate from shortlist.'
  );
  return data.shortlist;
}

// -----------------------------------------------------------------------------
// Job Master & AI Job Description Generator APIs
// -----------------------------------------------------------------------------

export async function getJobMasters({ q = '', status = '' } = {}) {
  const params = new URLSearchParams();
  if (q && q.trim()) params.set('q', q.trim());
  if (status && status !== 'all') params.set('status', status);
  const qs = params.toString();
  const data = await request(`/api/jobs${qs ? `?${qs}` : ''}`, {}, 'Failed to load Job Master records.');
  return asArray(data.jobs);
}

export async function searchJobMasters(query = '', includeInactive = false) {
  const params = new URLSearchParams();
  if (query && query.trim()) params.set('q', query.trim());
  if (includeInactive) params.set('include_inactive', 'true');
  const data = await request(`/api/jobs/search?${params.toString()}`, {}, 'Failed to search job titles.');
  return asArray(data.jobs);
}

export async function getJobMasterById(jobMasterId) {
  const data = await request(`/api/jobs/${jobMasterId}`, {}, `Job Master ${jobMasterId} not found.`);
  return data.job;
}

export async function createJobMaster(payload) {
  const data = await request(
    '/api/jobs',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to create Job Master record.'
  );
  return data.job;
}

export async function updateJobMaster(jobMasterId, payload) {
  const data = await request(
    `/api/jobs/${jobMasterId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update Job Master record.'
  );
  return data.job;
}

export async function deleteJobMaster(jobMasterId) {
  return request(`/api/jobs/${jobMasterId}`, { method: 'DELETE' }, 'Failed to delete Job Master record.');
}

export async function generateJobDescription(payload) {
  return request(
    '/api/jobs/generate-description',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to generate job description.'
  );
}

// -----------------------------------------------------------------------------
// Resume Upload, Screening & Candidate APIs
// -----------------------------------------------------------------------------

export async function uploadResumes(files, job) {
  const formData = new FormData();
  for (let i = 0; i < files.length; i++) {
    const actualFile = files[i].rawFile || files[i];
    formData.append('files', actualFile, actualFile.name);
  }
  if (job) {
    formData.append('job_title', job.title || '');
    formData.append('job_description', job.description || '');
    const masterId = job.jobMasterId || job.job_master_id;
    if (masterId) {
      formData.append('job_master_id', String(masterId));
    }
  }

  const data = await request(
    '/api/resumes/upload',
    { method: 'POST', body: formData },
    'Failed to upload resumes.'
  );
  return { ...data, candidates: asArray(data.candidates).map(normalizeCandidate) };
}

export async function getCandidates() {
  const data = await request('/api/candidates', {}, 'Failed to fetch candidates.');
  return asArray(data.candidates).map(normalizeCandidate);
}

export async function getCandidateById(candidateId) {
  const data = await request(`/api/candidates/${numericId(candidateId)}`, {}, `Candidate ${candidateId} not found.`);
  return normalizeCandidate(data.candidate);
}

export async function getCandidateResumeText(candidateId) {
  return request(`/api/candidates/${numericId(candidateId)}/resume`, {}, 'Resume text not found.');
}

export async function downloadCandidateResume(candidateId, fallbackFilename = 'candidate-resume') {
  const performFetch = async (explicitToken = null) => {
    const headers = await buildAuthHeaders({}, explicitToken);
    return fetch(`${API_BASE}/api/candidates/${numericId(candidateId)}/download`, { headers });
  };

  let response = await performFetch();
  if (response.status === 401 && unauthorizedHandler) {
    const refreshedToken = await unauthorizedHandler();
    if (refreshedToken) {
      response = await performFetch(refreshedToken);
    }
  }
  if (!response.ok) {
    return handle(response, 'Failed to download candidate resume.');
  }

  const blob = await response.blob();
  let filename = fallbackFilename;
  const disposition = response.headers.get('content-disposition') || '';
  const match = /filename\*?=(?:UTF-8''|"?)([^";]+)/i.exec(disposition);
  if (match && match[1]) {
    try {
      filename = decodeURIComponent(match[1].replace(/"/g, '').trim());
    } catch (e) {
      filename = match[1].replace(/"/g, '').trim();
    }
  }

  if (typeof window !== 'undefined' && window.URL && window.URL.createObjectURL) {
    const objectUrl = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.setAttribute('download', filename || 'resume');
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 1000);
  }
  return { filename, size: blob.size };
}

export async function reevaluateCandidate(candidateId, job) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/evaluate`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: jobBody(job) },
    'Re-evaluation failed.'
  );
  return normalizeCandidate(data.candidate);
}

export async function reevaluateAll(job) {
  const data = await request(
    '/api/candidates/evaluate-all',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: jobBody(job) },
    'Re-evaluation failed.'
  );
  return { ...data, candidates: asArray(data.candidates).map(normalizeCandidate) };
}

export async function getLlmStatus() {
  return request('/api/llm/status', {}, 'Could not read assessment service status.');
}

export async function getLatestJob() {
  const data = await request('/api/jobs/latest', {}, 'Could not read latest job.');
  return data.job;
}

export async function deleteCandidate(candidateId) {
  return request(`/api/candidates/${numericId(candidateId)}`, { method: 'DELETE' }, 'Failed to delete candidate.');
}

export async function clearAllCandidates() {
  return request('/api/candidates', { method: 'DELETE' }, 'Failed to clear candidates.');
}

// -----------------------------------------------------------------------------
// Interview Workflow Builder & Process Initialization (Part 3)
// -----------------------------------------------------------------------------

export async function getWorkflowMetadata() {
  return request('/api/workflows/metadata', {}, 'Failed to load workflow metadata.');
}

export async function getWorkflows(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.job_master_id) params.set('job_master_id', String(filters.job_master_id));
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  const qs = params.toString();
  const data = await request(
    `/api/workflows${qs ? `?${qs}` : ''}`,
    {},
    'Failed to load interview workflows.'
  );
  return data.workflows || [];
}

export async function getWorkflowById(workflowId) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}`,
    {},
    'Failed to load workflow details.'
  );
  return data.workflow;
}

export async function createWorkflow(payload) {
  const data = await request(
    '/api/workflows',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to create interview workflow.'
  );
  return data.workflow;
}

export async function updateWorkflow(workflowId, payload) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update interview workflow.'
  );
  return data.workflow;
}

export async function previewWorkflow(payload) {
  const data = await request(
    '/api/workflows/preview',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to generate workflow preview.'
  );
  return data.preview;
}

export async function activateWorkflow(workflowId, { job_master_id = null, replace_existing = false } = {}) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}/activate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_master_id: job_master_id ? Number(job_master_id) : null,
        replace_existing: Boolean(replace_existing)
      })
    },
    'Failed to activate workflow.'
  );
  return data.workflow;
}

export async function deactivateWorkflow(workflowId) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}/deactivate`,
    { method: 'POST' },
    'Failed to deactivate workflow.'
  );
  return data.workflow;
}

export async function duplicateWorkflow(workflowId, { name = null, job_master_id = null } = {}) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}/duplicate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: name || null,
        job_master_id: job_master_id ? Number(job_master_id) : null
      })
    },
    'Failed to duplicate workflow.'
  );
  return data.workflow;
}

export async function assignWorkflowToJob(
  workflowId,
  { job_master_id, activate = true, replace_existing = false }
) {
  const data = await request(
    `/api/workflows/${Number(workflowId)}/assign`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        job_master_id: Number(job_master_id),
        activate: Boolean(activate),
        replace_existing: Boolean(replace_existing)
      })
    },
    'Failed to assign workflow to job.'
  );
  return data.workflow;
}

export async function getJobWorkflow(jobMasterId) {
  return request(
    `/api/jobs/${Number(jobMasterId)}/workflow`,
    {},
    'Failed to load job interview workflow.'
  );
}

export async function setJobWorkflow(
  jobMasterId,
  { workflow_id, activate = true, replace_existing = false }
) {
  const data = await request(
    `/api/jobs/${Number(jobMasterId)}/workflow`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workflow_id: Number(workflow_id),
        activate: Boolean(activate),
        replace_existing: Boolean(replace_existing)
      })
    },
    'Failed to update job workflow.'
  );
  return data.workflow;
}

export async function getCandidateInterviewProcess(candidateId) {
  return request(
    `/api/candidates/${numericId(candidateId)}/interview-process`,
    {},
    'Failed to load candidate interview process.'
  );
}

export async function initiateCandidateInterviewProcess(
  candidateId,
  { shortlist_id = null, workflow_id = null, notes = '' } = {}
) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/interview-process`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shortlist_id: shortlist_id ? Number(shortlist_id) : null,
        workflow_id: workflow_id ? Number(workflow_id) : null,
        notes: notes || ''
      })
    },
    'Failed to initiate interview process.'
  );
  return data.process;
}

// -----------------------------------------------------------------------------
// Interview Assignment, Scheduling, My Interviews & Notifications (Part 4)
// -----------------------------------------------------------------------------

export async function getInterviewMetadata() {
  return request('/api/interviews/metadata', {}, 'Failed to load interview scheduling metadata.');
}

export async function getInterviewAssignments(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.job_master_id) params.set('job_master_id', String(filters.job_master_id));
  if (filters.job_title && filters.job_title !== 'all') params.set('job_title', filters.job_title);
  if (filters.round_name && filters.round_name !== 'all') params.set('round_name', filters.round_name);
  if (filters.interviewer_user_id && filters.interviewer_user_id !== 'all') {
    params.set('interviewer_user_id', filters.interviewer_user_id);
  }
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.start_date) params.set('start_date', filters.start_date);
  if (filters.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return request(
    `/api/interviews/assignments${qs ? `?${qs}` : ''}`,
    {},
    'Failed to load interview assignments.'
  );
}

export async function getInterviewAssignmentOptions(jobMasterId = null) {
  const qs = jobMasterId ? `?job_master_id=${encodeURIComponent(String(jobMasterId))}` : '';
  return request(
    `/api/interviews/assignment-options${qs}`,
    {},
    'Failed to load interview assignment options.'
  );
}

export async function createAndScheduleInterviewAssignment(payload) {
  return request(
    '/api/interviews/assignments',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to create and schedule interview assignment.'
  );
}

export async function getInterviewRoundDetail(roundInstanceId) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}`,
    {},
    'Failed to load interview round details.'
  );
  return data.round;
}

export async function assignRoundInterviewers(
  roundInstanceId,
  { interviewer_user_ids, reason = '', notes = '' }
) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/assign`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ interviewer_user_ids, reason, notes })
    },
    'Failed to assign interviewer(s).'
  );
  return data.round;
}

export async function checkRoundScheduleConflicts(roundInstanceId, payload) {
  return request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/check-conflicts`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to check scheduling conflicts.'
  );
}

export async function scheduleInterviewRound(roundInstanceId, payload) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/schedule`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to schedule interview.'
  );
  return data.round;
}

export async function rescheduleInterviewRound(roundInstanceId, payload) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/reschedule`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to reschedule interview.'
  );
  return data.round;
}

export async function cancelInterviewRound(roundInstanceId, reason) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/cancel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    },
    'Failed to cancel interview.'
  );
  return data.round;
}

export async function getRoundScheduleHistory(roundInstanceId) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/history`,
    {},
    'Failed to load scheduling history.'
  );
  return data.history || [];
}

export async function getMyInterviews(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.job_title && filters.job_title !== 'all') params.set('job_title', filters.job_title);
  if (filters.round_name && filters.round_name !== 'all') params.set('round_name', filters.round_name);
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.quick_filter && filters.quick_filter !== 'all') {
    params.set('quick_filter', filters.quick_filter);
  }
  if (filters.start_date) params.set('start_date', filters.start_date);
  if (filters.end_date) params.set('end_date', filters.end_date);
  if (filters.viewer_timezone) params.set('viewer_timezone', filters.viewer_timezone);
  const qs = params.toString();
  return request(`/api/my-interviews${qs ? `?${qs}` : ''}`, {}, 'Failed to load your interviews.');
}

export async function getRoundPreparationNote(roundInstanceId) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/preparation-notes`,
    {},
    'Failed to load preparation notes.'
  );
  return data.note;
}

export async function saveRoundPreparationNote(roundInstanceId, notes, conductData = null) {
  const payload = { notes };
  if (conductData !== null && conductData !== undefined) {
    payload.conduct_data = conductData;
  }
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/preparation-notes`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to save preparation notes.'
  );
  return data.note;
}

export async function startInterviewRound(roundInstanceId) {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/start`,
    { method: 'POST' },
    'Failed to start interview.'
  );
  return data.round;
}

export async function updateRoundLifecycle(roundInstanceId, status, reason = '') {
  const data = await request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/lifecycle`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, reason })
    },
    'Failed to update interview lifecycle status.'
  );
  return data.round;
}

export async function getNotifications(options = false) {
  const opts = typeof options === 'boolean' ? { unreadOnly: options } : (options || {});
  const qs = new URLSearchParams();
  if (opts.unreadOnly) qs.set('unread_only', 'true');
  if (opts.category) qs.set('category', opts.category);
  if (opts.priority) qs.set('priority', opts.priority);
  if (opts.q) qs.set('q', opts.q);
  if (opts.startDate) qs.set('start_date', opts.startDate);
  if (opts.endDate) qs.set('end_date', opts.endDate);
  if (opts.viewFilter) qs.set('view_filter', opts.viewFilter);
  if (opts.limit) qs.set('limit', String(opts.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/notifications${suffix}`, {}, 'Failed to load notifications.');
}

export async function getUnreadNotificationsCount() {
  return request('/api/notifications/unread-count', {}, 'Failed to load unread notification count.');
}

export async function markNotificationRead(notificationId) {
  return request(
    `/api/notifications/${Number(notificationId)}/read`,
    { method: 'POST' },
    'Failed to update notification.'
  );
}

export async function markAllNotificationsRead() {
  return request('/api/notifications/read-all', { method: 'POST' }, 'Failed to mark notifications read.');
}

export async function archiveNotification(notificationId, archived = true) {
  return request(
    `/api/notifications/${Number(notificationId)}/archive?archived=${archived ? 'true' : 'false'}`,
    { method: 'POST' },
    'Failed to archive notification.'
  );
}

export async function getNotificationPreferences() {
  return request('/api/notifications/preferences', {}, 'Failed to load notification preferences.');
}

export async function updateNotificationPreferences(payload) {
  return request(
    '/api/notifications/preferences',
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to save notification preferences.'
  );
}

export async function getNotificationRules() {
  return request('/api/notifications/rules', {}, 'Failed to load notification rules.');
}

export async function updateNotificationRules(payload) {
  return request(
    '/api/notifications/rules',
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to save notification rules.'
  );
}

export async function getScheduledReminders(scope = 'mine') {
  return request(
    `/api/notifications/reminders?scope=${encodeURIComponent(scope)}`,
    {},
    'Failed to load scheduled reminders.'
  );
}

export async function runReminderEngine() {
  return request(
    '/api/notifications/reminders/run',
    { method: 'POST' },
    'Failed to run reminder and escalation check.'
  );
}

export async function getDailyTaskSummary() {
  return request('/api/notifications/daily-summary', {}, 'Failed to load daily task summary.');
}

export async function dismissDailySummary() {
  return request('/api/notifications/daily-summary/dismiss', { method: 'POST' }, 'Failed to dismiss daily summary.');
}

export async function getNotificationEscalations() {
  return request('/api/notifications/escalations', {}, 'Failed to load escalation history.');
}

export async function getNotificationDeliveryLogs(scope = 'mine') {
  return request(
    `/api/notifications/delivery-logs?scope=${encodeURIComponent(scope)}`,
    {},
    'Failed to load delivery logs.'
  );
}

// -----------------------------------------------------------------------------
// Interview Feedback, Evaluation Criteria & HR Review (Part 6)
// -----------------------------------------------------------------------------

export async function getEvaluationCriteria({ job_master_id = null, workflow_round_id = null } = {}) {
  const params = new URLSearchParams();
  if (job_master_id) params.set('job_master_id', String(job_master_id));
  if (workflow_round_id) params.set('workflow_round_id', String(workflow_round_id));
  const qs = params.toString();
  return request(
    `/api/evaluation-criteria${qs ? `?${qs}` : ''}`,
    {},
    'Failed to load evaluation criteria.'
  );
}

export async function saveEvaluationCriterion(payload, criterionId = null) {
  const path = criterionId ? `/api/evaluation-criteria/${Number(criterionId)}` : '/api/evaluation-criteria';
  const method = criterionId ? 'PUT' : 'POST';
  const data = await request(
    path,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to save evaluation criterion.'
  );
  return data.criterion;
}

export async function deleteEvaluationCriterion(criterionId) {
  return request(
    `/api/evaluation-criteria/${Number(criterionId)}`,
    { method: 'DELETE' },
    'Failed to delete evaluation criterion.'
  );
}

export async function getRoundFeedbackContext(roundInstanceId) {
  return request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/feedback`,
    {},
    'Failed to load interview feedback form.'
  );
}

export async function saveFeedbackDraft(roundInstanceId, payload) {
  return request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/feedback/draft`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to save feedback draft.'
  );
}

export async function submitRoundFeedback(roundInstanceId, payload) {
  return request(
    `/api/interviews/rounds/${Number(roundInstanceId)}/feedback/submit`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to submit interview feedback.'
  );
}

export async function getFeedbackReviewList(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.job_title && filters.job_title !== 'all') params.set('job_title', filters.job_title);
  if (filters.round_name && filters.round_name !== 'all') params.set('round_name', filters.round_name);
  if (filters.interviewer_user_id && filters.interviewer_user_id !== 'all') {
    params.set('interviewer_user_id', filters.interviewer_user_id);
  }
  if (filters.feedback_status && filters.feedback_status !== 'all') {
    params.set('feedback_status', filters.feedback_status);
  }
  if (filters.decision && filters.decision !== 'all') params.set('decision', filters.decision);
  if (filters.start_date) params.set('start_date', filters.start_date);
  if (filters.end_date) params.set('end_date', filters.end_date);
  const qs = params.toString();
  return request(
    `/api/feedback/review${qs ? `?${qs}` : ''}`,
    {},
    'Failed to load interview feedback review.'
  );
}

export async function getFeedbackHistory(feedbackId) {
  return request(
    `/api/feedback/${Number(feedbackId)}/history`,
    {},
    'Failed to load feedback revision history.'
  );
}

export async function requestFeedbackRevision(feedbackId, reason) {
  const data = await request(
    `/api/feedback/${Number(feedbackId)}/request-revision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    },
    'Failed to request feedback revision.'
  );
  return data.feedback;
}

export async function getCandidateInterviewEvaluation(candidateId) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/interview-evaluation`,
    {},
    'Failed to load candidate interview evaluation.'
  );
  return data.interviewEvaluation;
}

export async function getCandidateConsolidatedFeedback(candidateId) {
  const data = await request(
    `/api/candidates/${numericId(candidateId)}/consolidated-feedback`,
    {},
    'Failed to load consolidated candidate feedback.'
  );
  return data.consolidated_feedback;
}

// -----------------------------------------------------------------------------
// Feedback & Approval Center, Rules & Progression (Part 7)
// -----------------------------------------------------------------------------

export async function getApprovalCenterList(filters = {}) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.job_title && filters.job_title !== 'all') params.set('job_title', filters.job_title);
  if (filters.candidate_id && filters.candidate_id !== 'all') {
    params.set('candidate_id', String(filters.candidate_id));
  }
  if (filters.round_name && filters.round_name !== 'all') params.set('round_name', filters.round_name);
  if (filters.interviewer_user_id && filters.interviewer_user_id !== 'all') {
    params.set('interviewer_user_id', filters.interviewer_user_id);
  }
  if (filters.approval_status && filters.approval_status !== 'all') {
    params.set('approval_status', filters.approval_status);
  }
  if (filters.decision && filters.decision !== 'all') params.set('decision', filters.decision);
  if (filters.start_date) params.set('start_date', filters.start_date);
  if (filters.end_date) params.set('end_date', filters.end_date);
  if (filters.quick_filter && filters.quick_filter !== 'all') {
    params.set('quick_filter', filters.quick_filter);
  }
  const qs = params.toString();
  return request(`/api/approvals${qs ? `?${qs}` : ''}`, {}, 'Failed to load Feedback & Approval Center.');
}

export async function getAssignableApprovers() {
  const data = await request('/api/approvals/approvers', {}, 'Failed to load assignable approvers.');
  return data.approvers || [];
}

export async function getApprovalDetail(feedbackId) {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}`,
    {},
    'Failed to load approval details.'
  );
  return data.approval;
}

export async function getApprovalProgress(feedbackId) {
  return request(`/api/approvals/${Number(feedbackId)}/progress`, {}, 'Failed to load approval progress.');
}

export async function getApprovalHistory(feedbackId) {
  return request(`/api/approvals/${Number(feedbackId)}/history`, {}, 'Failed to load approval history.');
}

export async function configureRoundApprovalRule(workflowRoundId, payload) {
  const data = await request(
    `/api/approvals/rules/${Number(workflowRoundId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to configure approval rule.'
  );
  return data.rule;
}

export async function assignFeedbackApprovers(feedbackId, payload) {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/assign-approvers`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to assign approvers.'
  );
  return data.approval;
}

export async function approveFeedbackEvaluation(feedbackId, comment = '') {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/approve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment })
    },
    'Failed to approve evaluation.'
  );
  return data.approval;
}

export async function rejectFeedbackApproval(feedbackId, reason, comment = '') {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/reject`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason, comment })
    },
    'Failed to reject approval.'
  );
  return data.approval;
}

export async function requestFeedbackApprovalChanges(feedbackId, reason, comment = '') {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/request-changes`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason, comment })
    },
    'Failed to request feedback changes.'
  );
  return data.approval;
}

export async function holdFeedbackApproval(feedbackId, reason, comment = '') {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/hold`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason, comment })
    },
    'Failed to put approval on hold.'
  );
  return data.approval;
}

export async function resumeHeldFeedbackApproval(feedbackId, comment) {
  const data = await request(
    `/api/approvals/${Number(feedbackId)}/resume`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment })
    },
    'Failed to resume approval.'
  );
  return data.approval;
}

export async function progressCandidateRound(roundInstanceId) {
  return request(
    `/api/approvals/rounds/${Number(roundInstanceId)}/progress`,
    { method: 'POST' },
    'Failed to progress candidate to next round.'
  );
}

// ---------------------------------------------------------------------------
// Part 8: Final Hiring Review & Selection, Approvals & Candidate Comparison
// ---------------------------------------------------------------------------

export async function getFinalReviewList(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== '' && v !== 'all') {
      qs.set(k, String(v));
    }
  });
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/final-review${suffix}`, {}, 'Failed to load Final Hiring Review list.');
}

export async function getFinalHiringConfig() {
  const data = await request('/api/final-review/config', {}, 'Failed to load final hiring approval configuration.');
  return data.config;
}

export async function updateFinalHiringConfig(payload) {
  const data = await request(
    '/api/final-review/config',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to save final hiring approval configuration.'
  );
  return data.config;
}

export async function getFinalReviewers() {
  return request('/api/final-review/reviewers', {}, 'Failed to load reviewers and approvers.');
}

export async function getFinalReviewDetail(candidateId) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}`,
    {},
    'Failed to load final hiring candidate profile.'
  );
  return data.detail;
}

export async function assignFinalReviewer(candidateId, reviewerUserId) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/assign-reviewer`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewer_user_id: reviewerUserId })
    },
    'Failed to assign final reviewer.'
  );
  return data.detail;
}

export async function saveFinalReviewDraft(candidateId, payload) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/draft`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to save final review draft.'
  );
  return data.detail;
}

export async function submitFinalRecommendation(candidateId, payload) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/recommend`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to submit final recommendation.'
  );
  return data.detail;
}

export async function approveFinalRecommendation(candidateId, comment = '') {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/approve`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment })
    },
    'Failed to approve final recommendation.'
  );
  return data.detail;
}

export async function rejectFinalRecommendation(candidateId, comment) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/reject-approval`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment })
    },
    'Failed to reject final recommendation.'
  );
  return data.detail;
}

export async function requestAdditionalFinalReview(candidateId, comment) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/request-additional-review`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ comment })
    },
    'Failed to request additional final review.'
  );
  return data.detail;
}

export async function recordFinalDecision(candidateId, payload) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to record final hiring decision.'
  );
  return data.detail;
}

export async function resumeFinalReview(candidateId, reason) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/resume`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    },
    'Failed to resume final review.'
  );
  return data.detail;
}

export async function requestAdditionalInterviewFromFinalReview(candidateId, payload) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/request-additional-interview`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to request additional interview round.'
  );
  return data.detail;
}

export async function compareFinalReviewCandidates(candidateIds) {
  const data = await request(
    '/api/final-review/compare',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ candidate_ids: candidateIds.map(Number) })
    },
    'Failed to compare candidates.'
  );
  return data.comparison;
}

export async function getFinalHiringHistory(candidateId) {
  const data = await request(
    `/api/final-review/${Number(candidateId)}/history`,
    {},
    'Failed to load final hiring history.'
  );
  return data.history || [];
}

// ---------------------------------------------------------------------------
// Part 9: Hiring Workflow Assistant (Multi-Agent System, Chat & Controlled Actions)
// ---------------------------------------------------------------------------

export async function getAssistantDashboard(forceRefresh = false) {
  const qs = forceRefresh ? '?force_refresh=true' : '';
  return request(`/api/assistant/dashboard${qs}`, {}, 'Failed to load Hiring Workflow Assistant dashboard.');
}

export async function runAssistantMonitoring() {
  return request('/api/assistant/monitor/run', { method: 'POST' }, 'Failed to run recruitment monitoring scan.');
}

export async function getAssistantConfig() {
  const data = await request('/api/assistant/config', {}, 'Failed to load assistant monitoring config.');
  return data.config;
}

export async function updateAssistantConfig(payload) {
  const data = await request(
    '/api/assistant/config',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to update monitoring configuration.'
  );
  return data.config;
}

export async function getAssistantInsights() {
  const data = await request('/api/assistant/insights', {}, 'Failed to load recruitment insights.');
  return data.insights;
}

export async function getAssistantRecommendations() {
  const data = await request('/api/assistant/recommendations', {}, 'Failed to load recommendations.');
  return data.recommendations || [];
}

export async function getAssistantCandidateSummary(candidateId, refresh = false) {
  const qs = refresh ? '?refresh=true' : '';
  const data = await request(
    `/api/assistant/candidates/${Number(candidateId)}/summary${qs}`,
    {},
    'Failed to generate candidate summary.'
  );
  return data.summary;
}

export async function askHiringAssistant(payload) {
  const data = await request(
    '/api/assistant/chat',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to get Hiring Assistant response.'
  );
  return data.reply;
}

export async function getAssistantContext({
  screen = '',
  candidateId = null,
  jobMasterId = null,
  interviewRoundId = null
} = {}) {
  const params = new URLSearchParams();
  if (screen) params.set('screen', screen);
  if (candidateId) params.set('candidate_id', String(candidateId));
  if (jobMasterId) params.set('job_master_id', String(jobMasterId));
  if (interviewRoundId) params.set('interview_round_id', String(interviewRoundId));
  const qs = params.toString();
  const data = await request(
    `/api/assistant/context${qs ? `?${qs}` : ''}`,
    {},
    'Failed to load assistant context.'
  );
  return data.context;
}

export async function getAssistantConversations() {
  const data = await request('/api/assistant/conversations', {}, 'Failed to load assistant chat history.');
  return data.conversations || [];
}

export async function clearAssistantConversation(conversationId) {
  return request(
    `/api/assistant/conversations/${conversationId}`,
    { method: 'DELETE' },
    'Failed to clear assistant conversation.'
  );
}

export async function prepareAssistantAction(payload) {
  const data = await request(
    '/api/assistant/actions/prepare',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    'Failed to prepare action.'
  );
  return data.action;
}

export async function getAssistantActions() {
  const data = await request('/api/assistant/actions', {}, 'Failed to load prepared actions.');
  return data.actions || [];
}

export async function confirmAssistantAction(actionId, payload = null) {
  const data = await request(
    `/api/assistant/actions/${Number(actionId)}/confirm`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload })
    },
    'Failed to confirm and execute action.'
  );
  return data.action;
}

export async function cancelAssistantAction(actionId, reason = '') {
  const data = await request(
    `/api/assistant/actions/${Number(actionId)}/cancel`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason })
    },
    'Failed to cancel prepared action.'
  );
  return data.action;
}

export async function getAssistantActionHistory() {
  const data = await request('/api/assistant/actions/history', {}, 'Failed to load action history.');
  return data.history || [];
}

export async function getAgentActivity() {
  return request('/api/assistant/activity', {}, 'Failed to load agent activity.');
}

export async function retryAgentTask(taskId) {
  const data = await request(
    `/api/assistant/tasks/${Number(taskId)}/retry`,
    { method: 'POST' },
    'Failed to retry agent task.'
  );
  return data.task;
}

// -----------------------------------------------------------------------------
// Part 11: Email Communication (Development Mode – Mock Provider)
// -----------------------------------------------------------------------------

export async function getEmailSummary() {
  return request('/api/email/summary', {}, 'Failed to load email summary.');
}

export async function getEmailTemplates(includeInactive = true) {
  return request(
    `/api/email/templates?include_inactive=${includeInactive ? 'true' : 'false'}`,
    {},
    'Failed to load email templates.'
  );
}

export async function createEmailTemplate(payload) {
  return request(
    '/api/email/templates',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to create email template.'
  );
}

export async function updateEmailTemplate(templateId, payload) {
  return request(
    `/api/email/templates/${Number(templateId)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to update email template.'
  );
}

export async function toggleEmailTemplate(templateId, isActive = null) {
  return request(
    `/api/email/templates/${Number(templateId)}/toggle`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isActive === null ? {} : { is_active: Boolean(isActive) })
    },
    'Failed to toggle email template.'
  );
}

export async function previewEmailTemplate(payload) {
  return request(
    '/api/email/templates/preview',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to preview email template.'
  );
}

export async function getEmailOutbox(filters = {}) {
  const qs = new URLSearchParams();
  if (filters.status) qs.set('status', filters.status);
  if (filters.templateKey) qs.set('template_key', filters.templateKey);
  if (filters.candidateId) qs.set('candidate_id', String(filters.candidateId));
  if (filters.triggerSource) qs.set('trigger_source', filters.triggerSource);
  if (filters.q) qs.set('q', filters.q);
  if (filters.limit) qs.set('limit', String(filters.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return request(`/api/email/outbox${suffix}`, {}, 'Failed to load email outbox.');
}

export async function getEmailOutboxDetail(outboxId) {
  return request(`/api/email/outbox/${Number(outboxId)}`, {}, 'Failed to load email details.');
}

export async function composeEmail(payload) {
  return request(
    '/api/email/outbox',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to save email record.'
  );
}

export async function simulateOutboxEmail(outboxId) {
  return request(
    `/api/email/outbox/${Number(outboxId)}/simulate`,
    { method: 'POST' },
    'Failed to generate simulated email.'
  );
}

export async function cancelOutboxEmail(outboxId, reason = '') {
  return request(
    `/api/email/outbox/${Number(outboxId)}/cancel`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) },
    'Failed to cancel email record.'
  );
}

export async function getEmailAutomationRules() {
  return request('/api/email/automation-rules', {}, 'Failed to load email automation rules.');
}

export async function updateEmailAutomationRule(eventKey, payload) {
  return request(
    `/api/email/automation-rules/${encodeURIComponent(eventKey)}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to update email automation rule.'
  );
}

export async function getEmailSettings() {
  return request('/api/email/settings', {}, 'Failed to load email provider settings.');
}

export async function updateEmailSettings(payload) {
  return request(
    '/api/email/settings',
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    'Failed to update email settings.'
  );
}

export async function testEmailSettings() {
  return request('/api/email/settings/test', { method: 'POST' }, 'Failed to test email settings.');
}

// -----------------------------------------------------------------------------
// Part 12: Executive Dashboard, Analytics, Candidate Timeline, Audit & Reports
// -----------------------------------------------------------------------------

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toLowerCase() !== 'all') {
      qs.set(k, String(v).trim());
    }
  });
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export async function getExecutiveDashboard(filters = {}) {
  return request(`/api/dashboard/executive${buildQuery(filters)}`, {}, 'Failed to load executive dashboard.');
}

export async function getRecruitmentAnalytics(filters = {}) {
  return request(`/api/analytics/recruitment${buildQuery(filters)}`, {}, 'Failed to load recruitment analytics.');
}

export async function getFunnelStageCandidates(stageKey, filters = {}) {
  return request(
    `/api/analytics/funnel/${encodeURIComponent(stageKey)}/candidates${buildQuery(filters)}`,
    {},
    'Failed to load funnel stage candidates.'
  );
}

export async function getCandidateTimeline(candidateId, filters = {}) {
  return request(
    `/api/candidates/${Number(candidateId)}/timeline${buildQuery(filters)}`,
    {},
    'Failed to load candidate timeline.'
  );
}

export async function getCentralAuditLogs(filters = {}) {
  return request(`/api/audit-logs${buildQuery(filters)}`, {}, 'Failed to load audit logs.');
}

export async function downloadReportCsv(reportType, filters = {}) {
  const q = buildQuery({ report_type: reportType, ...filters });
  const headers = await buildAuthHeaders();
  const res = await fetch(`${API_BASE}/api/reports/export${q}`, { headers });
  if (!res.ok) {
    let msg = 'Failed to export CSV report.';
    try {
      const d = await res.json();
      msg = d.detail || msg;
    } catch (e) {
      // ignore
    }
    throw new Error(msg);
  }
  const csvText = await res.text();
  const cd = res.headers.get('content-disposition') || '';
  const match = cd.match(/filename="([^"]+)"/);
  const filename = match ? match[1] : `proofhire_${reportType}.csv`;
  if (typeof window !== 'undefined' && typeof Blob !== 'undefined' && window.URL?.createObjectURL) {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  }
  return { filename, csvText };
}

export function describeModel(candidateOrStatus) {
  const status = candidateOrStatus?.evaluationStatus || candidateOrStatus?.provider;
  if (status === 'heuristic') return 'Keyword matching';
  if (status === 'pending') return 'Pending evaluation';
  return 'Standard assessment';
}

const apiService = {
  getAuthMe,
  getUsers,
  createUser,
  updateUser,
  changeUserRole,
  changeUserStatus,
  updateUserPermissions,
  getRolesCatalog,
  getRoleMasterList,
  getRoleMasterDetail,
  getRoleMasterPermissions,
  createRoleMaster,
  updateRoleMaster,
  duplicateRoleMaster,
  setRoleMasterStatus,
  deleteRoleMaster,
  getAuditLogs,
  getAvailableInterviewers,
  getCandidateAssignments,
  assignInterviewer,
  unassignInterviewer,
  getShortlists,
  shortlistCandidate,
  bulkShortlistCandidates,
  getShortlistDetail,
  getCandidateShortlists,
  updateShortlistStatus,
  updateShortlistNotes,
  removeFromShortlist,
  getJobMasters,
  searchJobMasters,
  getJobMasterById,
  createJobMaster,
  updateJobMaster,
  deleteJobMaster,
  generateJobDescription,
  getWorkflowMetadata,
  getWorkflows,
  getWorkflowById,
  createWorkflow,
  updateWorkflow,
  previewWorkflow,
  activateWorkflow,
  deactivateWorkflow,
  duplicateWorkflow,
  assignWorkflowToJob,
  getJobWorkflow,
  setJobWorkflow,
  getCandidateInterviewProcess,
  initiateCandidateInterviewProcess,
  getInterviewMetadata,
  getInterviewAssignments,
  getInterviewAssignmentOptions,
  createAndScheduleInterviewAssignment,
  getInterviewRoundDetail,
  assignRoundInterviewers,
  checkRoundScheduleConflicts,
  scheduleInterviewRound,
  rescheduleInterviewRound,
  cancelInterviewRound,
  getRoundScheduleHistory,
  getMyInterviews,
  getRoundPreparationNote,
  saveRoundPreparationNote,
  startInterviewRound,
  updateRoundLifecycle,
  getNotifications,
  getUnreadNotificationsCount,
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
  getNotificationDeliveryLogs,
  getEvaluationCriteria,
  saveEvaluationCriterion,
  deleteEvaluationCriterion,
  getRoundFeedbackContext,
  saveFeedbackDraft,
  submitRoundFeedback,
  getFeedbackReviewList,
  getFeedbackHistory,
  requestFeedbackRevision,
  getCandidateInterviewEvaluation,
  getCandidateConsolidatedFeedback,
  getApprovalCenterList,
  getAssignableApprovers,
  getApprovalDetail,
  getApprovalProgress,
  getApprovalHistory,
  configureRoundApprovalRule,
  assignFeedbackApprovers,
  approveFeedbackEvaluation,
  rejectFeedbackApproval,
  requestFeedbackApprovalChanges,
  holdFeedbackApproval,
  resumeHeldFeedbackApproval,
  progressCandidateRound,
  getFinalReviewList,
  getFinalHiringConfig,
  updateFinalHiringConfig,
  getFinalReviewers,
  getFinalReviewDetail,
  assignFinalReviewer,
  saveFinalReviewDraft,
  submitFinalRecommendation,
  approveFinalRecommendation,
  rejectFinalRecommendation,
  requestAdditionalFinalReview,
  recordFinalDecision,
  resumeFinalReview,
  requestAdditionalInterviewFromFinalReview,
  compareFinalReviewCandidates,
  getFinalHiringHistory,
  getAssistantDashboard,
  runAssistantMonitoring,
  getAssistantConfig,
  updateAssistantConfig,
  getAssistantInsights,
  getAssistantRecommendations,
  getAssistantCandidateSummary,
  getAssistantContext,
  askHiringAssistant,
  getAssistantConversations,
  clearAssistantConversation,
  prepareAssistantAction,
  getAssistantActions,
  confirmAssistantAction,
  cancelAssistantAction,
  getAssistantActionHistory,
  getAgentActivity,
  retryAgentTask,
  getEmailSummary,
  getEmailTemplates,
  createEmailTemplate,
  updateEmailTemplate,
  toggleEmailTemplate,
  previewEmailTemplate,
  getEmailOutbox,
  getEmailOutboxDetail,
  composeEmail,
  simulateOutboxEmail,
  cancelOutboxEmail,
  getEmailAutomationRules,
  updateEmailAutomationRule,
  getEmailSettings,
  updateEmailSettings,
  testEmailSettings,
  getExecutiveDashboard,
  getRecruitmentAnalytics,
  getFunnelStageCandidates,
  getCandidateTimeline,
  getCentralAuditLogs,
  downloadReportCsv,
  uploadResumes,
  getCandidates,
  getCandidateById,
  getCandidateResumeText,
  downloadCandidateResume,
  reevaluateCandidate,
  reevaluateAll,
  getLlmStatus,
  getLatestJob,
  deleteCandidate,
  clearAllCandidates,
  normalizeCandidate,
  describeModel,
  API_BASE
};

export default apiService;
