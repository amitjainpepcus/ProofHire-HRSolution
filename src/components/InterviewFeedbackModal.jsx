import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  ClipboardCheck,
  Lock,
  Save,
  Eye,
  Send,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  History,
  ArrowLeft,
  Award,
  MessageSquare,
  Sparkles
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getRoundFeedbackContext,
  saveFeedbackDraft,
  submitRoundFeedback
} from '../services/api';
import {
  RATING_SCALE,
  RATING_LABEL_MAP,
  RECOMMENDED_NEXT_STEPS_OPTIONS,
  INTERVIEW_DECISION_META,
  getFeedbackStatusBadge,
  getDecisionBadge,
  formatFeedbackRevisionAction,
  computeWeightedFeedbackScore
} from '../utils/feedback';
import { getApprovalStatusBadge } from '../utils/approvals';
import DraftStatusBanner from './DraftStatusBanner';

const BUILTIN_KEYS = [
  'technical_rating',
  'problem_solving_rating',
  'experience_rating',
  'communication_rating',
  'professionalism_rating'
];

function emptyFormState(dynamicSkills = [], categories = []) {
  const customCategories = (categories || [])
    .filter((c) => !BUILTIN_KEYS.includes(c.category_key))
    .map((c) => ({
      category_key: c.category_key,
      label: c.label,
      evaluation_mode: c.evaluation_mode || 'numeric_rating',
      weight: c.weight || 0,
      rating: null,
      observation: ''
    }));

  return {
    overall_rating: null,
    technical_rating: null,
    communication_rating: null,
    problem_solving_rating: null,
    experience_rating: null,
    professionalism_rating: null,
    custom_category_ratings: customCategories,
    skill_evaluations: (dynamicSkills || []).map((sk) => ({
      skill_name: sk.skill_name,
      category: sk.category || 'required',
      evaluation_mode: 'numeric_rating',
      rating: null,
      observation: ''
    })),
    key_strengths: '',
    areas_of_improvement: '',
    technical_observations: '',
    communication_observations: '',
    experience_observations: '',
    concerns_risks: '',
    questions_asked: '',
    candidate_responses: '',
    additional_comments: '',
    recommended_next_steps: '',
    decision: '',
    score_decision_disagreement_reason: ''
  };
}

function hydrateFormFromFeedback(myFeedback, dynamicSkills = [], categories = []) {
  const base = emptyFormState(dynamicSkills, categories);
  if (!myFeedback) return base;

  const existingCustomMap = {};
  (myFeedback.custom_category_ratings || []).forEach((c) => {
    if (c?.category_key) existingCustomMap[c.category_key] = c;
  });
  const mergedCustom = base.custom_category_ratings.map((c) =>
    existingCustomMap[c.category_key]
      ? { ...c, ...existingCustomMap[c.category_key] }
      : c
  );

  const existingSkillMap = {};
  (myFeedback.skill_evaluations || []).forEach((sk) => {
    if (sk?.skill_name) existingSkillMap[sk.skill_name.toLowerCase()] = sk;
  });
  const mergedSkills = base.skill_evaluations.map((sk) => {
    const match = existingSkillMap[sk.skill_name.toLowerCase()];
    return match ? { ...sk, ...match } : sk;
  });
  (myFeedback.skill_evaluations || []).forEach((sk) => {
    if (
      sk?.skill_name &&
      !mergedSkills.some((m) => m.skill_name.toLowerCase() === sk.skill_name.toLowerCase())
    ) {
      mergedSkills.push(sk);
    }
  });

  return {
    ...base,
    overall_rating: myFeedback.overall_rating ?? null,
    technical_rating: myFeedback.technical_rating ?? null,
    communication_rating: myFeedback.communication_rating ?? null,
    problem_solving_rating: myFeedback.problem_solving_rating ?? null,
    experience_rating: myFeedback.experience_rating ?? null,
    professionalism_rating: myFeedback.professionalism_rating ?? null,
    custom_category_ratings: mergedCustom,
    skill_evaluations: mergedSkills,
    key_strengths: myFeedback.key_strengths || '',
    areas_of_improvement: myFeedback.areas_of_improvement || '',
    technical_observations: myFeedback.technical_observations || '',
    communication_observations: myFeedback.communication_observations || '',
    experience_observations: myFeedback.experience_observations || '',
    concerns_risks: myFeedback.concerns_risks || '',
    questions_asked: myFeedback.questions_asked || '',
    candidate_responses: myFeedback.candidate_responses || '',
    additional_comments: myFeedback.additional_comments || '',
    recommended_next_steps: myFeedback.recommended_next_steps || '',
    decision: myFeedback.decision || '',
    score_decision_disagreement_reason: myFeedback.score_decision_disagreement_reason || ''
  };
}

function formatTs(ts) {
  if (!ts) return '—';
  const norm = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(norm);
  return Number.isNaN(dt.getTime()) ? ts : dt.toLocaleString();
}

function RatingButtons({ value, onChange, disabled = false, labelPrefix = 'Rating' }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={labelPrefix}>
      {RATING_SCALE.map((r) => {
        const active = Number(value) === r.value;
        return (
          <button
            key={r.value}
            type="button"
            disabled={disabled}
            onClick={() => onChange(active ? null : r.value)}
            title={`${r.value} - ${r.label}`}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-60 ${active
              ? `${r.color} ring-2 ring-offset-1 ring-blue-500/30`
              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
          >
            {r.shortLabel}
          </button>
        );
      })}
    </div>
  );
}

function cloneFormState(f) {
  return {
    ...(f || emptyFormState()),
    custom_category_ratings: Array.isArray(f?.custom_category_ratings)
      ? f.custom_category_ratings.map((c) => ({ ...c }))
      : [],
    skill_evaluations: Array.isArray(f?.skill_evaluations)
      ? f.skill_evaluations.map((s) => ({ ...s }))
      : []
  };
}

function isSameRoundAssistantDraft(draft, targetRoundId, openedAtMs, savedFeedback) {
  if (!draft || !draft.appliedToForm || !draft.data || !targetRoundId) return false;
  const isAssistantOrigin =
    draft.lastModifiedBy === 'assistant' ||
    draft.source === 'assistant' ||
    draft.source === 'conduct_transfer';
  if (!isAssistantOrigin) return false;
  const draftRid = draft.data.round_id ? Number(draft.data.round_id) : null;
  if (draftRid && draftRid !== Number(targetRoundId)) return false;
  const updatedMs = Date.parse(draft.updatedAt || 0) || 0;
  // Unassociated drafts (no round_id) or existing DB drafts must not auto-apply stale cached suggestions
  if (!draftRid && updatedMs < openedAtMs - 5000) return false;
  if (savedFeedback && updatedMs < openedAtMs - 5000) return false;
  return true;
}

function applyAssistantFeedbackFields(baseForm, draftData = {}) {
  const next = { ...baseForm };
  [
    'overall_rating',
    'technical_rating',
    'communication_rating',
    'problem_solving_rating',
    'experience_rating',
    'professionalism_rating'
  ].forEach((rk) => {
    if (draftData[rk] !== null && draftData[rk] !== undefined && draftData[rk] !== '') {
      next[rk] = Number(draftData[rk]);
    }
  });
  [
    'key_strengths',
    'areas_of_improvement',
    'technical_observations',
    'communication_observations',
    'experience_observations',
    'concerns_risks',
    'questions_asked',
    'candidate_responses',
    'additional_comments',
    'recommended_next_steps',
    'decision',
    'score_decision_disagreement_reason'
  ].forEach((fk) => {
    if (draftData[fk] !== undefined && draftData[fk] !== null && String(draftData[fk]).trim() !== '') {
      next[fk] = String(draftData[fk]);
    }
  });
  return next;
}

export default function InterviewFeedbackModal({
  open,
  roundId,
  currentUser = null,
  assistantDraft = null,
  onDraftChange = null,
  onDiscardDraft = null,
  onOpenAssistant = null,
  onClose,
  onSubmitted
}) {
  const [loading, setLoading] = useState(false);
  const [context, setContext] = useState(null);
  const [form, setForm] = useState(() => emptyFormState());
  const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
  const [savingDraft, setSavingDraft] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [dismissedFollowUps, setDismissedFollowUps] = useState([]);
  const [assistantApplied, setAssistantApplied] = useState(false);
  const appliedFbRevRef = React.useRef('');
  const modalOpenedAtRef = React.useRef(Date.now());
  const preAssistantFormRef = React.useRef(cloneFormState(emptyFormState()));
  const formRef = React.useRef(form);
  formRef.current = form;

  useEffect(() => {
    if (!open || !roundId) return undefined;
    let active = true;
    const openedNow = Date.now();
    modalOpenedAtRef.current = openedNow;
    setLoading(true);
    setError('');
    setMode('edit');
    appliedFbRevRef.current = '';
    setAssistantApplied(false);
    getRoundFeedbackContext(roundId)
      .then((res) => {
        if (!active) return;
        setContext(res);
        let hydrated = hydrateFormFromFeedback(
          res?.my_feedback,
          res?.dynamic_skills || [],
          res?.categories || []
        );
        preAssistantFormRef.current = cloneFormState(hydrated);
        const lockedNow = ['Submitted', 'Resubmitted'].includes(res?.my_feedback?.status || '');
        if (
          !lockedNow &&
          isSameRoundAssistantDraft(assistantDraft, roundId, openedNow, res?.my_feedback)
        ) {
          appliedFbRevRef.current = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
          hydrated = applyAssistantFeedbackFields(hydrated, assistantDraft.data);
          setAssistantApplied(true);
        }
        setDismissedFollowUps([]);
        formRef.current = hydrated;
        setForm(hydrated);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Failed to load interview feedback context.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, roundId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || loading || !context?.round) return;
    if (!assistantDraft || !assistantDraft.appliedToForm || !assistantDraft.data) {
      if (!assistantDraft) {
        appliedFbRevRef.current = '';
        setAssistantApplied(false);
      }
      return;
    }
    const lockedNow = ['Submitted', 'Resubmitted'].includes(context?.my_feedback?.status || '');
    if (lockedNow) return;
    const draftRid = assistantDraft.data.round_id ? Number(assistantDraft.data.round_id) : null;
    if (draftRid && draftRid !== Number(roundId)) return;
    const isAssistantOrigin =
      assistantDraft.lastModifiedBy === 'assistant' ||
      assistantDraft.source === 'assistant' ||
      assistantDraft.source === 'conduct_transfer';
    if (!isAssistantOrigin) return;

    const revKey = `${assistantDraft.draftId}:${assistantDraft.assistantRevision || 0}`;
    if (appliedFbRevRef.current !== revKey) {
      appliedFbRevRef.current = revKey;
      if (!assistantApplied) {
        preAssistantFormRef.current = cloneFormState(formRef.current);
      }
      const next = applyAssistantFeedbackFields(formRef.current, assistantDraft.data);
      formRef.current = next;
      setForm(next);
      setAssistantApplied(true);
    }
  }, [open, loading, roundId, context?.round, context?.my_feedback?.status, assistantDraft, assistantApplied]);

  const round = context?.round || null;
  const categories = useMemo(() => context?.categories || [], [context?.categories]);
  const myFeedback = context?.my_feedback || null;
  const feedbackStatus = myFeedback?.status || 'Draft';
  const isLocked = feedbackStatus === 'Submitted' || feedbackStatus === 'Resubmitted';
  const threshold = round?.min_passing_score ?? null;
  const scoringEnabled = Boolean(round?.scoring_enabled) || threshold !== null;
  const allowedDecisions = useMemo(
    () =>
      Array.isArray(round?.decision_options) && round.decision_options.length > 0
        ? round.decision_options
        : ['Pass', 'Fail', 'Hold', 'Needs Further Review'],
    [round?.decision_options]
  );

  const calculatedScore = useMemo(
    () => computeWeightedFeedbackScore(form, categories),
    [form, categories]
  );

  const meetsPassing = useMemo(() => {
    if (threshold === null || calculatedScore === null) return null;
    return calculatedScore >= Number(threshold);
  }, [threshold, calculatedScore]);

  const scoreDecisionDisagrees = useMemo(() => {
    if (meetsPassing === null || !form.decision) return false;
    return (meetsPassing && form.decision === 'Fail') || (!meetsPassing && form.decision === 'Pass');
  }, [meetsPassing, form.decision]);

  if (!open) return null;

  const assistantMatchesThisRound = Boolean(
    roundId &&
      assistantDraft?.data &&
      (!assistantDraft.data.round_id || Number(assistantDraft.data.round_id) === Number(roundId))
  );

  const syncManualDraft = (nextForm, forceSeed = false) => {
    if (!onDraftChange || !roundId) return;
    if (!forceSeed && !(assistantApplied && assistantMatchesThisRound) && !assistantMatchesThisRound) {
      return;
    }
    onDraftChange(
      {
        ...(assistantMatchesThisRound ? assistantDraft?.data || {} : {}),
        round_id: roundId,
        candidate_id: round?.candidate_id || (assistantMatchesThisRound ? assistantDraft?.data?.candidate_id : null) || null,
        candidate_name: round?.candidate_name || (assistantMatchesThisRound ? assistantDraft?.data?.candidate_name : '') || '',
        ...nextForm
      },
      {
        createIfMissing: forceSeed,
        source: assistantApplied ? 'assistant' : 'manual_seed',
        draftId: assistantMatchesThisRound ? assistantDraft?.draftId : undefined
      }
    );
  };

  const handleOpenFeedbackAssistant = () => {
    if (!onOpenAssistant || isLocked) return;
    if (!assistantApplied) {
      preAssistantFormRef.current = cloneFormState(formRef.current);
    }
    syncManualDraft(formRef.current, true);
    onOpenAssistant();
  };

  const handleDiscardAssistantSuggestions = () => {
    const reverted = cloneFormState(preAssistantFormRef.current);
    formRef.current = reverted;
    setForm(reverted);
    appliedFbRevRef.current = '';
    setAssistantApplied(false);
    setDismissedFollowUps([]);
    if (onDiscardDraft) onDiscardDraft();
  };

  const updateField = (key, value) => {
    const next = { ...formRef.current, [key]: value };
    formRef.current = next;
    setForm(next);
    syncManualDraft(next);
  };

  const updateCustomCategory = (categoryKey, patch) => {
    const next = {
      ...formRef.current,
      custom_category_ratings: formRef.current.custom_category_ratings.map((item) =>
        item.category_key === categoryKey ? { ...item, ...patch } : item
      )
    };
    formRef.current = next;
    setForm(next);
    syncManualDraft(next);
  };

  const updateSkillItem = (skillName, patch) => {
    const next = {
      ...formRef.current,
      skill_evaluations: formRef.current.skill_evaluations.map((sk) =>
        sk.skill_name === skillName ? { ...sk, ...patch } : sk
      )
    };
    formRef.current = next;
    setForm(next);
    syncManualDraft(next);
  };

  const decisionMissing = round?.decision_mandatory !== false && !form.decision;
  const writtenCommentsMissing =
    round?.written_feedback_mandatory !== false &&
    ![
      form.key_strengths,
      form.areas_of_improvement,
      form.technical_observations,
      form.communication_observations,
      form.experience_observations,
      form.additional_comments
    ].some((v) => String(v || '').trim().length > 0);
  const scoringRatingMissing = scoringEnabled && calculatedScore === null;
  const disagreementReasonMissing =
    scoreDecisionDisagrees && !String(form.score_decision_disagreement_reason || '').trim();

  const missingMandatoryList = [
    ...(decisionMissing ? ['Overall Interview Decision (Pass / Fail / Hold / Needs Further Review)'] : []),
    ...(writtenCommentsMissing ? ['Written evaluation comments (strengths, improvements, or observations)'] : []),
    ...(scoringRatingMissing ? ['Numerical rating (1–5) for Overall Rating or evaluation categories'] : []),
    ...(disagreementReasonMissing ? ['Score vs Decision disagreement explanation'] : [])
  ];

  const assistantMeta =
    assistantApplied && assistantMatchesThisRound ? assistantDraft?.data?.assistant_meta || null : null;
  const activeFollowUps = (assistantMeta?.follow_up_questions || []).filter(
    (q) => !dismissedFollowUps.includes(q)
  );

  const validateForPreviewOrSubmit = () => {
    if (round?.decision_mandatory !== false && !form.decision) {
      return 'Please select an Overall Interview Decision before proceeding.';
    }
    if (round?.written_feedback_mandatory !== false) {
      const hasText = [
        form.key_strengths,
        form.areas_of_improvement,
        form.technical_observations,
        form.communication_observations,
        form.experience_observations,
        form.additional_comments
      ].some((v) => String(v || '').trim().length > 0);
      if (!hasText) {
        return 'Please enter written evaluation comments (strengths, improvements, or observations).';
      }
    }
    if (scoringEnabled && calculatedScore === null) {
      return 'Numerical scoring is enabled for this round; please rate Overall Rating or evaluation categories.';
    }
    if (scoreDecisionDisagrees && !String(form.score_decision_disagreement_reason || '').trim()) {
      return 'Your decision differs from the minimum passing score threshold. Please add an explanation.';
    }
    return '';
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setError('');
    try {
      const res = await saveFeedbackDraft(roundId, form);
      setContext(res);
      const savedHydrated = hydrateFormFromFeedback(
        res?.my_feedback,
        res?.dynamic_skills || [],
        res?.categories || []
      );
      preAssistantFormRef.current = cloneFormState(savedHydrated);
      formRef.current = savedHydrated;
      setForm(savedHydrated);
      setAssistantApplied(false);
      toast.success('Interview feedback saved as draft.');
      if (onSubmitted) onSubmitted(res);
    } catch (err) {
      const msg = err?.message || 'Could not save draft.';
      setError(msg);
      toast.error(msg);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleEnterPreview = () => {
    const validationErr = validateForPreviewOrSubmit();
    if (validationErr) {
      setError(validationErr);
      toast.error(validationErr);
      return;
    }
    setError('');
    setMode('preview');
  };

  const handleFinalSubmit = async () => {
    const validationErr = validateForPreviewOrSubmit();
    if (validationErr) {
      setError(validationErr);
      toast.error(validationErr);
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await submitRoundFeedback(roundId, form);
      setContext(res);
      setForm(
        hydrateFormFromFeedback(res?.my_feedback, res?.dynamic_skills || [], res?.categories || [])
      );
      setMode('edit');
      toast.success(
        res?.my_feedback?.status === 'Resubmitted'
          ? 'Revised interview feedback resubmitted.'
          : 'Interview feedback submitted cleanly.'
      );
      if (onSubmitted) onSubmitted(res);
    } catch (err) {
      const msg = err?.message || 'Failed to submit interview feedback.';
      setError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const statusBadge = getFeedbackStatusBadge(myFeedback ? myFeedback.status : 'Pending');
  const decisionBadge = getDecisionBadge(form.decision);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/50 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feedback-modal-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="feedback-modal-title" className="text-base font-bold text-slate-900 truncate">
                  {mode === 'preview' ? 'Confirm & Submit Interview Feedback' : 'Interview Feedback & Evaluation'}
                </h2>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${statusBadge.className}`}
                >
                  {statusBadge.label}
                </span>
                {!loading && (
                  <span
                    data-testid="feedback-entry-mode-badge"
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                      isLocked
                        ? 'bg-slate-100 text-slate-700 border-slate-200'
                        : assistantApplied
                          ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                          : myFeedback?.status === 'Draft'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                    }`}
                  >
                    {isLocked
                      ? 'Submitted (Read-Only)'
                      : assistantApplied
                        ? 'Assistant-Assisted Entry'
                        : myFeedback?.status === 'Draft'
                          ? 'Saved Draft · Manual Entry'
                          : 'Manual Entry'}
                  </span>
                )}
                {myFeedback?.approval_status && myFeedback.status !== 'Draft' && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getApprovalStatusBadge(myFeedback.approval_status).className
                      }`}
                  >
                    Approval: {myFeedback.approval_status}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 truncate">
                {round ? `${round.candidate_name} · ${round.job_title} · ${round.round_name}` : 'Loading round details...'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenAssistant && !isLocked && (
              <button
                type="button"
                onClick={handleOpenFeedbackAssistant}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Prepare Feedback with Assistant
              </button>
            )}
            {myFeedback?.revisions?.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHistory((prev) => !prev)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                <History className="w-3.5 h-3.5" />
                History ({myFeedback.revisions.length})
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              aria-label="Close feedback modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
              Loading interview feedback workspace...
            </div>
          ) : !round ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700">
              {error || 'Unable to load interview round details.'}
            </div>
          ) : (
            <>
              {assistantApplied && assistantMatchesThisRound && !isLocked && (
                <div className="space-y-2.5">
                  <DraftStatusBanner
                    draft={assistantDraft}
                    actionHint="Assistant suggestions applied. All fields remain editable — review, modify manually or continue via chat, discard suggestions, or click Save as Draft / Preview Feedback manually."
                    onDiscard={handleDiscardAssistantSuggestions}
                  />
                  {assistantMeta && (
                    <div className="p-3.5 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-indigo-900 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                          Conversational Feedback Summary &amp; Follow-Ups
                        </span>
                        {onOpenAssistant && (
                          <button
                            type="button"
                            onClick={handleOpenFeedbackAssistant}
                            className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                          >
                            Continue by Voice / Chat
                          </button>
                        )}
                      </div>
                      {Array.isArray(assistantMeta.interviewer_provided_fields) && assistantMeta.interviewer_provided_fields.length > 0 && (
                        <p className="text-[11px] text-slate-700">
                          <span className="font-semibold text-emerald-700">Interviewer-Provided Inputs:</span>{' '}
                          {assistantMeta.interviewer_provided_fields.join(', ')}
                        </p>
                      )}
                      {assistantMeta.ai_summary_notes && (
                        <p className="text-[11px] text-slate-600">
                          <span className="font-semibold text-indigo-800">Assistant Context Note:</span>{' '}
                          {assistantMeta.ai_summary_notes}
                        </p>
                      )}
                      {activeFollowUps.length > 0 && (
                        <div className="space-y-1.5 pt-1">
                          <p className="text-[10px] font-bold uppercase tracking-wide text-indigo-700">
                            Suggested Follow-Up Prompts (Optional — Skip Any Not Needed)
                          </p>
                          <div className="space-y-1">
                            {activeFollowUps.map((fq) => (
                              <div
                                key={fq}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-indigo-100 text-[11px] text-slate-700"
                              >
                                <span>{fq}</span>
                                <button
                                  type="button"
                                  onClick={() => setDismissedFollowUps((prev) => [...prev, fq])}
                                  className="text-[10px] font-semibold text-slate-400 hover:text-slate-700 shrink-0"
                                >
                                  Skip
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!isLocked && missingMandatoryList.length > 0 && (
                <div
                  data-testid="feedback-missing-mandatory"
                  className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1"
                >
                  <div className="font-bold flex items-center gap-1.5 text-xs">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    Missing Mandatory Fields Before Submission ({missingMandatoryList.length})
                  </div>
                  <ul className="list-disc pl-5 text-[11px] space-y-0.5">
                    {missingMandatoryList.map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {/* Revision Requested Banner */}
              {feedbackStatus === 'Revision Requested' && (
                <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 space-y-1">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-700" />
                    Revision Requested by {myFeedback?.revision_requested_by_name || 'HR'}
                  </div>
                  <p>{myFeedback?.revision_reason}</p>
                  <p className="text-[11px] opacity-80">
                    Update your feedback below and resubmit cleanly. All prior submissions remain in the revision history.
                  </p>
                </div>
              )}

              {/* Locked Submission Banner */}
              {isLocked && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-emerald-700 shrink-0" />
                    <div>
                      <span className="font-bold">Final Feedback Submitted & Locked.</span>{' '}
                      Submitted {formatTs(myFeedback?.resubmitted_at || myFeedback?.submitted_at)}.
                    </div>
                  </div>
                  <span className="text-[11px] text-emerald-800">
                    To edit submitted feedback, request an HR revision.
                  </span>
                </div>
              )}

              {/* Revision History Drawer */}
              {showHistory && myFeedback?.revisions?.length > 0 && (
                <section className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-slate-600" />
                      Feedback Audit & Revision History
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      {myFeedback.revisions.length} recorded event(s)
                    </span>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {myFeedback.revisions.map((rev) => (
                      <div
                        key={rev.id}
                        className="p-2.5 rounded-lg bg-white border border-slate-200 flex flex-wrap items-start justify-between gap-2"
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-slate-900">
                            {formatFeedbackRevisionAction(rev.action)}
                            {rev.new_snapshot?.decision ? ` · Decision: ${rev.new_snapshot.decision}` : ''}
                          </div>
                          {rev.reason && (
                            <p className="text-[11px] text-amber-800">Reason: {rev.reason}</p>
                          )}
                          <p className="text-[10px] text-slate-500">By {rev.actor_name}</p>
                        </div>
                        <span className="text-[10px] text-slate-400">{formatTs(rev.created_at)}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Read-Only Interview Information */}
              <section className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Candidate Name
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">{round.candidate_name}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Job Title
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">{round.job_title}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Interview Round
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">{round.round_name}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Interview Type
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">{round.interview_type}</div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Interviewer Name
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {myFeedback?.interviewer_name ||
                      currentUser?.full_name ||
                      currentUser?.email ||
                      'Assigned Interviewer'}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Interview Date
                  </span>
                  <div className="font-semibold text-slate-900 mt-0.5">
                    {round.interview_date || 'Scheduled'}{' '}
                    {round.start_time ? `· ${round.start_time}` : ''}
                  </div>
                </div>
              </section>

              {mode === 'preview' ? (
                /* PREVIEW & CONFIRMATION SUMMARY SCREEN */
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-900">
                    <div className="font-bold">Review Before Final Submission</div>
                    <p className="text-[11px] mt-0.5">
                      Once submitted, official feedback is locked from normal editing and made available for HR review.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                      <h3 className="font-bold text-slate-900">Overall Ratings & Score</h3>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Overall Rating</span>
                        <span className="font-semibold text-slate-900">
                          {form.overall_rating
                            ? `${form.overall_rating}/5 (${RATING_LABEL_MAP[form.overall_rating]})`
                            : 'Qualitative / Not rated'}
                        </span>
                      </div>
                      {categories.map((cat) => {
                        const isBuiltin = BUILTIN_KEYS.includes(cat.category_key);
                        const customObj = !isBuiltin
                          ? form.custom_category_ratings.find((c) => c.category_key === cat.category_key)
                          : null;
                        const val = isBuiltin ? form[cat.category_key] : customObj?.rating;
                        return (
                          <div key={cat.category_key} className="flex justify-between">
                            <span className="text-slate-500">{cat.label}</span>
                            <span className="font-medium text-slate-800">
                              {val
                                ? `${val}/5 (${RATING_LABEL_MAP[val]})`
                                : customObj?.observation || '—'}
                            </span>
                          </div>
                        );
                      })}
                      {calculatedScore !== null && (
                        <div className="pt-2 border-t border-slate-100 flex justify-between font-bold">
                          <span>Calculated Weighted Score</span>
                          <span>
                            {calculatedScore}/100
                            {threshold !== null ? ` (Min ${threshold}/100)` : ''}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                      <h3 className="font-bold text-slate-900">Decision & Recommendation</h3>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Overall Decision</span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${decisionBadge.className}`}
                        >
                          {decisionBadge.label}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Recommended Next Steps</span>
                        <span className="font-semibold text-slate-900">
                          {form.recommended_next_steps || '—'}
                        </span>
                      </div>
                      {scoreDecisionDisagrees && (
                        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                          <strong>Score vs Decision Explanation:</strong>{' '}
                          {form.score_decision_disagreement_reason}
                        </div>
                      )}
                    </div>
                  </div>

                  {form.skill_evaluations.some((s) => s.rating || s.observation) && (
                    <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                      <h3 className="font-bold text-slate-900">Job-Specific Skill Ratings</h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {form.skill_evaluations.map((sk) => (
                          <div
                            key={sk.skill_name}
                            className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex justify-between gap-2"
                          >
                            <div>
                              <div className="font-semibold text-slate-800">{sk.skill_name}</div>
                              {sk.observation && (
                                <div className="text-[11px] text-slate-500">{sk.observation}</div>
                              )}
                            </div>
                            <span className="font-semibold text-slate-900 shrink-0">
                              {sk.rating ? `${sk.rating}/5` : '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="p-4 rounded-xl border border-slate-200 space-y-2">
                    <h3 className="font-bold text-slate-900">Written Feedback Summary</h3>
                    {[
                      ['Key Strengths', form.key_strengths],
                      ['Areas of Improvement', form.areas_of_improvement],
                      ['Technical Observations', form.technical_observations],
                      ['Communication Observations', form.communication_observations],
                      ['Relevant Experience Observations', form.experience_observations],
                      ['Concerns / Risk Factors', form.concerns_risks],
                      ['Questions Asked', form.questions_asked],
                      ['Candidate Responses / Notes', form.candidate_responses],
                      ['Additional Comments', form.additional_comments]
                    ]
                      .filter(([, text]) => String(text || '').trim())
                      .map(([lbl, text]) => (
                        <div key={lbl}>
                          <span className="font-semibold text-slate-700">{lbl}:</span>{' '}
                          <span className="text-slate-600 whitespace-pre-line">{text}</span>
                        </div>
                      ))}
                  </div>
                </div>
              ) : (
                /* EDIT / READ-ONLY SUBMITTED FORM */
                <>
                  {/* Overall Evaluation & Categories */}
                  <section className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">Overall Evaluation (1–5 Scale)</h3>
                        <p className="text-[11px] text-slate-500">
                          1 = Poor · 2 = Below Expectations · 3 = Meets Expectations · 4 = Good · 5 = Excellent
                        </p>
                      </div>
                    </div>

                    <div className={`p-4 rounded-xl border space-y-3 bg-slate-50/40 ${scoringRatingMissing ? 'border-amber-400 ring-1 ring-amber-300' : 'border-slate-200'}`}>
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="font-bold text-slate-900">Overall Rating</div>
                          <div className="text-[11px] text-slate-500">
                            Holistic evaluation for this round
                          </div>
                        </div>
                        <RatingButtons
                          value={form.overall_rating}
                          disabled={isLocked}
                          labelPrefix="Overall Rating"
                          onChange={(val) => updateField('overall_rating', val)}
                        />
                      </div>

                      <div className="divide-y divide-slate-200/70 pt-2 border-t border-slate-200">
                        {categories.map((cat) => {
                          const isBuiltin = BUILTIN_KEYS.includes(cat.category_key);
                          const customItem = !isBuiltin
                            ? form.custom_category_ratings.find((c) => c.category_key === cat.category_key)
                            : null;
                          const val = isBuiltin ? form[cat.category_key] : customItem?.rating;
                          return (
                            <div
                              key={cat.category_key}
                              className="py-3 flex flex-wrap items-center justify-between gap-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-900 flex items-center gap-2">
                                  {cat.label}
                                  {cat.weight > 0 && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                      Weight {cat.weight}%
                                    </span>
                                  )}
                                </div>
                                {cat.description && (
                                  <div className="text-[11px] text-slate-500">{cat.description}</div>
                                )}
                              </div>
                              {cat.evaluation_mode === 'qualitative' ? (
                                <input
                                  type="text"
                                  disabled={isLocked}
                                  value={customItem?.observation || ''}
                                  onChange={(e) =>
                                    updateCustomCategory(cat.category_key, {
                                      observation: e.target.value
                                    })
                                  }
                                  placeholder="Qualitative assessment..."
                                  className="w-full sm:w-72 px-3 py-1.5 rounded-lg border border-slate-200 text-xs disabled:bg-slate-100"
                                />
                              ) : (
                                <RatingButtons
                                  value={val}
                                  disabled={isLocked}
                                  labelPrefix={cat.label}
                                  onChange={(newVal) => {
                                    if (isBuiltin) updateField(cat.category_key, newVal);
                                    else updateCustomCategory(cat.category_key, { rating: newVal });
                                  }}
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </section>

                  {/* Dynamic Job-Specific Skill Evaluation */}
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900">
                          Job-Specific Skill Evaluation
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          Dynamically loaded from the associated Job Master requirements ({form.skill_evaluations.length} skills). Rate applicable skills 1–5 or record qualitative observations.
                        </p>
                      </div>
                    </div>

                    {form.skill_evaluations.length === 0 ? (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-600">
                        No structured technical skills listed on this Job Master — use the qualitative observations below.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {form.skill_evaluations.map((sk) => (
                          <div
                            key={sk.skill_name}
                            className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-slate-900">{sk.skill_name}</span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 capitalize">
                                  {sk.category}
                                </span>
                              </div>
                              <RatingButtons
                                value={sk.rating}
                                disabled={isLocked}
                                labelPrefix={sk.skill_name}
                                onChange={(newVal) =>
                                  updateSkillItem(sk.skill_name, { rating: newVal })
                                }
                              />
                            </div>
                            <input
                              type="text"
                              disabled={isLocked}
                              value={sk.observation || ''}
                              onChange={(e) =>
                                updateSkillItem(sk.skill_name, { observation: e.target.value })
                              }
                              placeholder={`Short observation for ${sk.skill_name}...`}
                              className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs disabled:bg-slate-50"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Minimum Passing Criteria & Weighted Score Check */}
                  <section className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <Award className="w-4 h-4 text-blue-600" />
                        Minimum Passing Criteria
                      </h3>
                      {threshold !== null && (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                          Configured Min Score: {threshold}/100
                        </span>
                      )}
                    </div>
                    <p className="text-slate-700">
                      {round.min_passing_criteria || 'Qualitative & role competency evaluation configured for this round.'}
                    </p>
                    {(scoringEnabled || calculatedScore !== null) && (
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <span className="font-semibold text-slate-900">
                          Calculated Score: {calculatedScore !== null ? `${calculatedScore}/100` : 'Rate criteria above'}
                        </span>
                        {meetsPassing !== null && (
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${meetsPassing
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                          >
                            {meetsPassing ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" /> Meets Passing Threshold
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="w-3 h-3" /> Below Passing Threshold
                              </>
                            )}
                          </span>
                        )}
                      </div>
                    )}
                  </section>

                  {/* Structured Feedback Comments */}
                  <section className={`space-y-3 ${writtenCommentsMissing ? 'p-3.5 rounded-xl border border-amber-300 bg-amber-50/20' : ''}`}>
                    <h3 className="text-sm font-bold text-slate-900">
                      Interviewer Feedback &amp; Observations
                      {round.written_feedback_mandatory !== false && (
                        <span className="ml-1 text-rose-600">*</span>
                      )}
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                      {[
                        ['key_strengths', 'Key Strengths'],
                        ['areas_of_improvement', 'Areas of Improvement'],
                        ['technical_observations', 'Technical / Role Observations'],
                        ['communication_observations', 'Communication Observations'],
                        ['experience_observations', 'Relevant Experience Observations'],
                        ['concerns_risks', 'Concerns / Risk Factors'],
                        ['questions_asked', 'Questions Asked'],
                        ['candidate_responses', 'Candidate Responses / Notes']
                      ].map(([fieldKey, label]) => (
                        <div key={fieldKey} className="space-y-1">
                          <label
                            htmlFor={`fb-${fieldKey}`}
                            className="block font-semibold text-slate-800"
                          >
                            {label}
                          </label>
                          <textarea
                            id={`fb-${fieldKey}`}
                            rows={2}
                            disabled={isLocked}
                            value={form[fieldKey]}
                            onChange={(e) => updateField(fieldKey, e.target.value)}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs disabled:bg-slate-50"
                            placeholder={`Enter ${label.toLowerCase()}...`}
                          />
                        </div>
                      ))}
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="fb-additional_comments" className="block font-semibold text-slate-800">
                        Additional Comments
                      </label>
                      <textarea
                        id="fb-additional_comments"
                        rows={2}
                        disabled={isLocked}
                        value={form.additional_comments}
                        onChange={(e) => updateField('additional_comments', e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs disabled:bg-slate-50"
                        placeholder="Additional context for the hiring team..."
                      />
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="fb-next-steps" className="block font-semibold text-slate-800">
                        Recommended Next Steps (Advisory Recommendation — Not Final Hiring Decision)
                      </label>
                      <select
                        id="fb-next-steps"
                        disabled={isLocked}
                        value={form.recommended_next_steps}
                        onChange={(e) => updateField('recommended_next_steps', e.target.value)}
                        className="w-full sm:w-96 px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white disabled:bg-slate-50"
                      >
                        <option value="">Select recommended next step...</option>
                        {RECOMMENDED_NEXT_STEPS_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                  </section>

                  {/* Overall Interview Decision */}
                  <section className={`space-y-3 ${decisionMissing ? 'p-3.5 rounded-xl border border-amber-400 bg-amber-50/30' : ''}`}>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Overall Interview Decision
                        {round.decision_mandatory !== false && (
                          <span className="ml-1 text-rose-600">*</span>
                        )}
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Options shown match Part 3 workflow configuration for this round. Your decision is never automatically overridden by numerical score.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {allowedDecisions.map((opt) => {
                        const meta = INTERVIEW_DECISION_META[opt] || {
                          label: opt,
                          description: '',
                          badgeClass: 'bg-slate-100 text-slate-700 border-slate-200'
                        };
                        const selected = form.decision === opt;
                        return (
                          <button
                            key={opt}
                            type="button"
                            disabled={isLocked}
                            onClick={() => updateField('decision', opt)}
                            className={`text-left p-3.5 rounded-xl border transition-all disabled:opacity-70 ${selected
                              ? `${meta.badgeClass} ring-2 ring-blue-500/30`
                              : 'bg-white border-slate-200 hover:bg-slate-50'
                              }`}
                          >
                            <div className="font-bold text-slate-900">{meta.label}</div>
                            {meta.description && (
                              <div className="text-[11px] text-slate-600 mt-0.5">
                                {meta.description}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {scoreDecisionDisagrees && (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 space-y-1.5">
                        <label
                          htmlFor="fb-disagreement-reason"
                          className="block font-bold text-amber-900"
                        >
                          Explanation Required: Decision Differs From Numerical Passing Score *
                        </label>
                        <textarea
                          id="fb-disagreement-reason"
                          rows={2}
                          disabled={isLocked}
                          value={form.score_decision_disagreement_reason}
                          onChange={(e) =>
                            updateField('score_decision_disagreement_reason', e.target.value)
                          }
                          placeholder="Explain why your qualitative decision differs from the passing score threshold..."
                          className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs"
                        />
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>

        {/* Footer Actions */}
        {round && !loading && (
          <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={mode === 'preview' ? () => setMode('edit') : onClose}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
            >
              {mode === 'preview' ? (
                <>
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Edit
                </>
              ) : (
                'Close'
              )}
            </button>

            {!isLocked && (
              <div className="flex flex-wrap items-center gap-2">
                {mode === 'edit' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleSaveDraft}
                      disabled={savingDraft || submitting}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                    >
                      {savingDraft ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      Save as Draft
                    </button>
                    <button
                      type="button"
                      onClick={handleEnterPreview}
                      disabled={savingDraft || submitting}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Preview Feedback
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={handleFinalSubmit}
                    disabled={submitting}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
                  >
                    {submitting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    {feedbackStatus === 'Revision Requested'
                      ? 'Confirm & Resubmit Feedback'
                      : 'Submit Final Feedback'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
