import React, { useState, useRef, useEffect } from 'react';
import { Search, ChevronDown, X } from 'lucide-react';
import { formatExperienceRange } from '../utils/jobFormat';

export default function JobTitleAutocomplete({
  id = 'job-title-autocomplete',
  value = '',
  jobs = [],
  selectedJob = null,
  onChangeText,
  onSelectJob,
  onClear,
  placeholder = 'Search saved Job Titles...',
  emptyText = 'No saved jobs found.',
  allowCustomText = true,
  inputClassName = ''
}) {
  const [open, setOpen] = useState(false);
  const [typingFilter, setTypingFilter] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
        setTypingFilter(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setTypingFilter(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const q = (value || '').trim().toLowerCase();
  const isExactSelectedMatch = Boolean(
    selectedJob && (selectedJob.job_title || '').trim().toLowerCase() === q
  );

  const filtered = jobs.filter((job) => {
    if (!typingFilter || !q || isExactSelectedMatch) return true;
    return (
      (job.job_title || '').toLowerCase().includes(q) ||
      (job.department || '').toLowerCase().includes(q) ||
      (job.required_skills || []).some((s) => s.toLowerCase().includes(q))
    );
  });

  return (
    <div className="relative" ref={containerRef}>
      <div className="relative flex items-center">
        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
        <input
          id={id}
          type="text"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setTypingFilter(true);
            if (onChangeText) onChangeText(e.target.value);
            setOpen(true);
          }}
          placeholder={placeholder}
          autoComplete="off"
          className={`w-full pl-9 pr-14 py-2 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 placeholder-slate-400 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600 transition-all ${inputClassName}`}
        />
        <div className="absolute right-2 flex items-center gap-0.5">
          {(value || selectedJob) && onClear && (
            <button
              type="button"
              onClick={() => {
                setTypingFilter(false);
                onClear();
                setOpen(false);
              }}
              className="p-1 rounded text-slate-400 hover:text-slate-700"
              aria-label="Clear job selection"
              title="Clear"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setTypingFilter(false);
              setOpen((prev) => !prev);
            }}
            className="p-1 rounded text-slate-400 hover:text-slate-700"
            aria-label="Toggle job title suggestions"
          >
            <ChevronDown className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div className="absolute left-0 right-0 mt-1.5 bg-white rounded-xl border border-slate-200 shadow-lg z-30 max-h-64 overflow-y-auto py-1">
          {jobs.length === 0 ? (
            <div className="px-3.5 py-2.5 text-xs text-slate-500">{emptyText}</div>
          ) : filtered.length === 0 ? (
            <div className="px-3.5 py-2.5 text-xs text-slate-500">
              {allowCustomText
                ? `No saved Job Title matches "${value}". You can continue with this custom title.`
                : `No Job Title matches "${value}".`}
            </div>
          ) : (
            filtered.map((job) => {
              const isSelected = selectedJob && selectedJob.id === job.id;
              const expText = formatExperienceRange(job.min_experience, job.max_experience);
              return (
                <button
                  key={job.id || job.job_title}
                  type="button"
                  onClick={() => {
                    setTypingFilter(false);
                    if (onSelectJob) onSelectJob(job);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 hover:bg-slate-50 transition-colors border-b border-slate-50 last:border-b-0 ${
                    isSelected ? 'bg-blue-50/70' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {job.job_title}
                    </span>
                    {expText !== 'Not specified' && (
                      <span className="text-[11px] font-medium text-slate-500 flex-shrink-0">
                        {expText}
                      </span>
                    )}
                  </div>
                  {(job.department || (job.required_skills && job.required_skills.length > 0)) && (
                    <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                      {job.department && <span>{job.department}</span>}
                      {job.department && job.required_skills?.length > 0 && <span>·</span>}
                      {job.required_skills?.length > 0 && (
                        <span className="truncate">
                          {job.required_skills.slice(0, 4).join(', ')}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
