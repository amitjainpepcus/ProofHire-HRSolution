import React from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Briefcase,
  GraduationCap,
  FolderGit2,
  Quote,
  Scale,
  ShieldCheck
} from 'lucide-react';
import { getFitBandBadge } from '../mock/candidatesData';
import { getMatchConfidence } from '../utils/format';

export default function CandidateComparisonScreen({
  candidateA,
  candidateB,
  allCandidates,
  onBack,
  onSelectCandidateA,
  onSelectCandidateB
}) {
  if (!candidateA || !candidateB) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center space-y-4">
        <p className="text-sm text-slate-600">Please select two candidates to compare.</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 bg-blue-600 text-white rounded-xl text-xs font-semibold hover:bg-blue-700 transition-colors"
        >
          Back to Candidates
        </button>
      </div>
    );
  }

  const badgeA = getFitBandBadge(candidateA.fitBand);
  const badgeB = getFitBandBadge(candidateB.fitBand);

  const skillsA = new Set(candidateA.skills);
  const skillsB = new Set(candidateB.skills);
  const sharedSkills = candidateA.skills.filter((s) => skillsB.has(s));
  const uniqueToA = candidateA.skills.filter((s) => !skillsB.has(s));
  const uniqueToB = candidateB.skills.filter((s) => !skillsA.has(s));

  const sameJob = Boolean(candidateA.jobId && candidateA.jobId === candidateB.jobId);
  const sameJobMaster = Boolean(
    candidateA.jobMasterId && candidateA.jobMasterId === candidateB.jobMasterId
  );
  const jobTitleA = candidateA.job?.title || 'Unspecified Role';
  const jobTitleB = candidateB.job?.title || 'Unspecified Role';
  const findMatchB = (reqA) =>
    (sameJob && candidateB.requirementMatches.find((r) => r.id === reqA.id)) ||
    candidateB.requirementMatches.find(
      (r) => r.requirement.trim().toLowerCase() === reqA.requirement.trim().toLowerCase()
    ) ||
    null;

  const initialsOf = (name) =>
    String(name || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((n) => n[0])
      .join('')
      .toUpperCase() || 'C';

  const EvidenceBox = ({ req, color }) =>
    req && req.evidence ? (
      <div className="p-3 rounded-lg bg-white border border-slate-200 text-xs text-slate-600 flex items-start gap-2">
        <Quote className={`w-3.5 h-3.5 ${color} flex-shrink-0 mt-0.5`} />
        <p className="italic text-[11px] leading-relaxed">&quot;{req.evidence}&quot;</p>
      </div>
    ) : (
      <div className="p-3 rounded-lg bg-white border border-dashed border-slate-200 text-[11px] text-slate-400 italic">
        {req ? 'No supporting evidence found in the resume.' : 'Not assessed for this requirement.'}
      </div>
    );

  const educationLine = (edu) =>
    edu && (edu.degree || edu.institution)
      ? { degree: edu.degree, rest: [edu.institution, edu.year].filter(Boolean).join(' · ') }
      : { degree: 'Not stated in resume', rest: '' };

  const getMatchIcon = (status) => {
    switch (status) {
      case 'full':
        return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />;
      case 'partial':
        return <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />;
      case 'missing':
      default:
        return <XCircle className="w-3.5 h-3.5 text-rose-500" />;
    }
  };

  const getMatchBadgeStyle = (status) => {
    switch (status) {
      case 'full':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'partial':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'missing':
      default:
        return 'bg-rose-50 text-rose-700 border-rose-200';
    }
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 shadow-xs transition-colors self-start"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Candidates
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {sameJob && candidateA.job?.title && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-800 border border-slate-200">
              <Briefcase className="w-3.5 h-3.5 text-slate-500" />
              Job: {candidateA.job.title}
            </div>
          )}
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 self-start sm:self-auto">
            <Scale className="w-3.5 h-3.5" />
            Side-by-Side Comparison
          </div>
        </div>
      </div>

      {!sameJob && (candidateA.jobId || candidateB.jobId) && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
            {sameJobMaster
              ? 'Evaluated against different versions of this Job Description'
              : 'Different Job Descriptions — Comparison Caution'}
          </div>
          <p className="leading-relaxed">
            <strong>{candidateA.name}</strong> was evaluated against{' '}
            <strong>{jobTitleA}</strong>, while <strong>{candidateB.name}</strong> was evaluated
            against <strong>{jobTitleB}</strong>. Select two candidates evaluated against the same job
            snapshot (or re-evaluate both in Resume Screening) for a direct, fair comparison.
          </p>
        </div>
      )}

      {/* Candidate Selector Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[
          { label: 'Candidate A', candidate: candidateA, badge: badgeA, other: candidateB, onSelect: onSelectCandidateA, avatarBg: 'bg-slate-900' },
          { label: 'Candidate B', candidate: candidateB, badge: badgeB, other: candidateA, onSelect: onSelectCandidateB, avatarBg: 'bg-blue-700' }
        ].map(({ label, candidate, badge, other, onSelect, avatarBg }) => (
          <div key={label} className="bg-white rounded-2xl p-5 sm:p-6 border border-slate-200 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-100 text-slate-600">
                {label}
              </span>
              <select
                value={candidate.id}
                onChange={(e) => {
                  const found = allCandidates.find((c) => c.id === e.target.value);
                  if (found) onSelect(found);
                }}
                aria-label={`Select ${label}`}
                className="text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none cursor-pointer"
              >
                {allCandidates.map((c) => (
                  <option key={c.id} value={c.id} disabled={c.id === other.id}>
                    {c.name} ({c.fitScore}%{c.job?.title ? ` — ${c.job.title}` : ''})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <div className={`w-12 h-12 rounded-xl ${avatarBg} text-white font-bold text-base flex items-center justify-center flex-shrink-0`}>
                  {initialsOf(candidate.name)}
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-slate-900 truncate">{candidate.name}</h2>
                  <p className="text-xs text-slate-600 font-medium truncate">{candidate.role}</p>
                  <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                    {candidate.job?.title ? `Job: ${candidate.job.title}` : candidate.location}
                  </p>
                </div>
              </div>

              <div className="text-right flex-shrink-0 space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Confidence Score
                </div>
                <span className={`text-2xl font-bold ${badge.scoreBg.split(' ')[0]}`}>
                  {candidate.fitScore}%
                </span>
                <div className="flex flex-col items-end gap-1">
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.bg}`}>
                    {candidate.fitBand}
                  </span>
                  {getMatchConfidence(candidate) && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border ${getMatchConfidence(candidate).className
                        }`}
                    >
                      {getMatchConfidence(candidate).label}
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Fit Score & Experience Overview */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
        <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider pb-2 border-b border-slate-100 flex items-center gap-2">
          <Briefcase className="w-4 h-4 text-blue-600" />
          Job Fit Score & Experience Overview
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 pt-1">
          {[
            { c: candidateA, barColor: 'bg-blue-600', textColor: 'text-blue-600' },
            { c: candidateB, barColor: 'bg-slate-800', textColor: 'text-slate-800' }
          ].map(({ c, barColor, textColor }) => (
            <div key={c.id} className="space-y-2.5">
              <div className="flex justify-between text-xs">
                <span className="font-semibold text-slate-800">{c.name}</span>
                <span className={`font-bold ${textColor}`}>{c.fitScore}% Job Fit</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
                <div className={`h-full rounded-full ${barColor}`} style={{ width: `${c.fitScore}%` }} />
              </div>
              <div className="flex justify-between text-xs text-slate-500">
                <span>
                  Experience: <strong className="text-slate-800">{c.experience}</strong>
                </span>
                <span>
                  Verified Matches:{' '}
                  <strong className="text-emerald-600">
                    {c.requirementMatches.filter((r) => r.status === 'full').length} of{' '}
                    {c.requirementMatches.length}
                  </strong>
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Requirement-Wise Evidence Comparison */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
        <div className="pb-3 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">
            Requirement-by-Requirement Evidence
          </h3>
          <span className="text-xs text-slate-400 font-medium">
            {candidateA.requirementMatches.length} requirements
          </span>
        </div>

        <div className="space-y-4">
          {candidateA.requirementMatches.map((reqA, idx) => {
            const reqB = findMatchB(reqA);
            return (
              <div
                key={idx}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-900 border-b border-slate-200/80 pb-2 flex items-center justify-between gap-2">
                  <span>
                    {reqA.id || `R${idx + 1}`}. {reqA.requirement}
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded flex-shrink-0 ${reqA.importance === 'must_have'
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-200 text-slate-700'
                      }`}
                  >
                    {reqA.importance === 'must_have' ? 'Must-have' : 'Nice-to-have'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">{candidateA.name}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border inline-flex items-center gap-1 ${getMatchBadgeStyle(
                          reqA.status
                        )}`}
                      >
                        {getMatchIcon(reqA.status)}
                        {reqA.statusLabel}
                      </span>
                    </div>
                    <EvidenceBox req={reqA} color="text-blue-500" />
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">{candidateB.name}</span>
                      {reqB ? (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border inline-flex items-center gap-1 ${getMatchBadgeStyle(
                            reqB.status
                          )}`}
                        >
                          {getMatchIcon(reqB.status)}
                          {reqB.statusLabel}
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-slate-100 text-slate-500 border-slate-200">
                          Not assessed
                        </span>
                      )}
                    </div>
                    <EvidenceBox req={reqB} color="text-slate-500" />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Strengths & Skill Gaps Side-by-Side */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {[candidateA, candidateB].map((c) => (
          <div key={c.id} className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
            <div className="font-semibold text-sm text-slate-900 pb-2 border-b border-slate-100">
              {c.name} — Strengths &amp; Gaps
            </div>

            <div className="space-y-2">
              <h4 className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wider flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" /> Strengths
              </h4>
              <ul className="space-y-1.5">
                {c.strengths.length === 0 && (
                  <li className="text-xs text-slate-400 italic">None recorded.</li>
                )}
                {c.strengths.map((s, idx) => (
                  <li
                    key={idx}
                    className="p-2.5 rounded-lg bg-emerald-50/50 border border-emerald-100 text-xs text-slate-700 leading-relaxed"
                  >
                    {s}
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 pt-1">
              <h4 className="text-[11px] font-semibold text-amber-700 uppercase tracking-wider flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Skill Gaps
              </h4>
              <ul className="space-y-1.5">
                {c.gaps.length === 0 && (
                  <li className="text-xs text-slate-400 italic">None recorded.</li>
                )}
                {c.gaps.map((g, idx) => (
                  <li
                    key={idx}
                    className="p-2.5 rounded-lg bg-amber-50/50 border border-amber-100 text-xs text-slate-700 leading-relaxed"
                  >
                    {g}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ))}
      </div>

      {/* Skills Overlap Breakdown */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
        <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider pb-2 border-b border-slate-100">
          Skills Match Overlap
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {[
            { title: `Unique to ${candidateA.name} (${uniqueToA.length})`, items: uniqueToA, cls: 'bg-blue-50 text-blue-700 border-blue-200' },
            { title: `Shared Skills (${sharedSkills.length})`, items: sharedSkills, cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
            { title: `Unique to ${candidateB.name} (${uniqueToB.length})`, items: uniqueToB, cls: 'bg-slate-100 text-slate-700 border-slate-200' }
          ].map(({ title, items, cls }) => (
            <div key={title} className="space-y-2">
              <span className="text-xs font-semibold text-slate-700 block">{title}</span>
              <div className="flex flex-wrap gap-1.5">
                {items.length === 0 ? (
                  <span className="text-xs text-slate-400 italic">None</span>
                ) : (
                  items.map((s, idx) => (
                    <span key={idx} className={`px-2 py-0.5 rounded-md border text-xs font-medium ${cls}`}>
                      {s}
                    </span>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Education & Projects */}
      <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
        <h3 className="text-xs font-semibold text-slate-900 uppercase tracking-wider pb-2 border-b border-slate-100">
          Education &amp; Projects
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {[candidateA, candidateB].map((c) => (
            <div key={c.id} className="space-y-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[11px] font-semibold text-slate-500 uppercase flex items-center gap-1.5 mb-1">
                  <GraduationCap className="w-3.5 h-3.5 text-blue-600" /> {c.name} — Education
                </span>
                <p className="text-xs font-semibold text-slate-900">{educationLine(c.education).degree}</p>
                {educationLine(c.education).rest && (
                  <p className="text-xs text-slate-600">{educationLine(c.education).rest}</p>
                )}
              </div>

              <div className="space-y-2">
                <span className="text-[11px] font-semibold text-slate-500 uppercase flex items-center gap-1.5">
                  <FolderGit2 className="w-3.5 h-3.5 text-blue-600" /> Projects
                </span>
                {c.projects.length === 0 && (
                  <p className="text-xs text-slate-400 italic">No projects listed.</p>
                )}
                {c.projects.map((p, idx) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                    <div className="font-semibold text-slate-800">
                      {p.name}{' '}
                      {p.tech && <span className="text-[11px] text-blue-600 font-normal">({p.tech})</span>}
                    </div>
                    {p.description && <p className="text-[11px] text-slate-500 mt-0.5">{p.description}</p>}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Decision Guidance Footer */}
      <div className="p-5 rounded-2xl bg-slate-900 text-white space-y-1.5">
        <div className="flex items-center gap-2 text-blue-400 font-semibold text-xs uppercase tracking-wider">
          <ShieldCheck className="w-4 h-4" />
          Recruiter Decision Support
        </div>
        <p className="text-xs text-slate-300 leading-relaxed max-w-4xl">
          ProofHire surfaces evidence-backed trade-offs without declaring an automatic winner.{' '}
          <strong className="text-white">{candidateA.name}</strong> highlights strength in{' '}
          <em>{candidateA.topStrength || 'listed requirements'}</em>, while{' '}
          <strong className="text-white">{candidateB.name}</strong> highlights strength in{' '}
          <em>{candidateB.topStrength || 'listed requirements'}</em>.
        </p>
      </div>
    </div>
  );
}
