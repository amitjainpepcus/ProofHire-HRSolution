export function formatExperienceRange(minExp, maxExp) {
  const hasMin = minExp !== null && minExp !== undefined && minExp !== '';
  const hasMax = maxExp !== null && maxExp !== undefined && maxExp !== '';
  if (hasMin && hasMax) {
    return Number(minExp) === Number(maxExp)
      ? `${minExp} yrs`
      : `${minExp}-${maxExp} yrs`;
  }
  if (hasMin) return `${minExp}+ yrs`;
  if (hasMax) return `Up to ${maxExp} yrs`;
  return 'Not specified';
}

export function emptyJobMasterForm() {
  return {
    job_title: '',
    department: '',
    employment_type: '',
    location: '',
    min_experience: '',
    max_experience: '',
    job_overview: '',
    job_description: '',
    key_responsibilities: [],
    required_skills: [],
    preferred_skills: [],
    required_qualifications: [],
    preferred_qualifications: [],
    additional_requirements: '',
    status: 'active'
  };
}

export function jobMasterToForm(job) {
  if (!job) return emptyJobMasterForm();
  return {
    job_title: job.job_title || '',
    department: job.department || '',
    employment_type: job.employment_type || '',
    location: job.location || '',
    min_experience:
      job.min_experience !== null && job.min_experience !== undefined
        ? String(job.min_experience)
        : '',
    max_experience:
      job.max_experience !== null && job.max_experience !== undefined
        ? String(job.max_experience)
        : '',
    job_overview: job.job_overview || '',
    job_description: job.job_description || '',
    key_responsibilities: Array.isArray(job.key_responsibilities) ? [...job.key_responsibilities] : [],
    required_skills: Array.isArray(job.required_skills) ? [...job.required_skills] : [],
    preferred_skills: Array.isArray(job.preferred_skills) ? [...job.preferred_skills] : [],
    required_qualifications: Array.isArray(job.required_qualifications) ? [...job.required_qualifications] : [],
    preferred_qualifications: Array.isArray(job.preferred_qualifications) ? [...job.preferred_qualifications] : [],
    additional_requirements: job.additional_requirements || '',
    status: job.status === 'inactive' ? 'inactive' : 'active'
  };
}

export function formToJobMasterPayload(form) {
  const parseNum = (val) => {
    if (val === '' || val === null || val === undefined) return null;
    const n = Number(val);
    return Number.isNaN(n) ? null : n;
  };
  return {
    job_title: (form.job_title || '').trim(),
    department: (form.department || '').trim(),
    employment_type: (form.employment_type || '').trim(),
    location: (form.location || '').trim(),
    min_experience: parseNum(form.min_experience),
    max_experience: parseNum(form.max_experience),
    job_overview: (form.job_overview || '').trim(),
    job_description: (form.job_description || '').trim(),
    key_responsibilities: (form.key_responsibilities || []).map((s) => s.trim()).filter(Boolean),
    required_skills: (form.required_skills || []).map((s) => s.trim()).filter(Boolean),
    preferred_skills: (form.preferred_skills || []).map((s) => s.trim()).filter(Boolean),
    required_qualifications: (form.required_qualifications || []).map((s) => s.trim()).filter(Boolean),
    preferred_qualifications: (form.preferred_qualifications || []).map((s) => s.trim()).filter(Boolean),
    additional_requirements: (form.additional_requirements || '').trim(),
    status: form.status === 'inactive' ? 'inactive' : 'active'
  };
}

/**
 * Composes a clean, structured plain-text Job Description from a Job Master record
 * for resume screening and requirement extraction.
 */
export function composeJobDescriptionText(job) {
  if (!job) return '';
  const sections = [];

  if (job.job_overview) {
    sections.push(`Job Overview:\n${job.job_overview}`);
  }
  if (job.job_description) {
    sections.push(`Job Description:\n${job.job_description}`);
  }
  if (Array.isArray(job.key_responsibilities) && job.key_responsibilities.length > 0) {
    sections.push(
      `Key Responsibilities:\n${job.key_responsibilities.map((r) => `• ${r}`).join('\n')}`
    );
  }
  if (Array.isArray(job.required_skills) && job.required_skills.length > 0) {
    sections.push(`Required Skills:\n${job.required_skills.map((s) => `• ${s}`).join('\n')}`);
  }
  if (Array.isArray(job.preferred_skills) && job.preferred_skills.length > 0) {
    sections.push(`Preferred Skills:\n${job.preferred_skills.map((s) => `• ${s}`).join('\n')}`);
  }
  if (Array.isArray(job.required_qualifications) && job.required_qualifications.length > 0) {
    sections.push(
      `Required Qualifications:\n${job.required_qualifications.map((q) => `• ${q}`).join('\n')}`
    );
  }
  if (Array.isArray(job.preferred_qualifications) && job.preferred_qualifications.length > 0) {
    sections.push(
      `Preferred Qualifications:\n${job.preferred_qualifications.map((q) => `• ${q}`).join('\n')}`
    );
  }
  const expText = formatExperienceRange(job.min_experience, job.max_experience);
  if (expText !== 'Not specified' || job.experience_requirements) {
    sections.push(
      `Experience Requirements:\n${job.experience_requirements || expText}`
    );
  }
  if (job.department) {
    sections.push(`Department: ${job.department}`);
  }
  if (job.employment_type) {
    sections.push(`Employment Type: ${job.employment_type}`);
  }
  if (job.location) {
    sections.push(`Location: ${job.location}`);
  }
  if (job.additional_requirements) {
    sections.push(`Additional Requirements:\n${job.additional_requirements}`);
  }

  return sections.join('\n\n').trim();
}

