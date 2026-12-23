import React, { useState, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  User,
  Briefcase,
  Layers,
  CalendarClock,
  FileText,
  Download,
  ExternalLink,
  PlayCircle,
  CheckCircle2,
  ClipboardList,
  Lock,
  Save,
  Loader2,
  Sparkles,
  History,
  MapPin,
  Mail,
  Phone,
  Building2,
  Award,
  ClipboardCheck,
  ArrowUp,
  ArrowDown,
  Trash2,
  Plus,
  MessageSquare,
  Wand2,
  ArrowRightCircle,
  HelpCircle
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  askHiringAssistant,
  downloadCandidateResume,
  saveRoundPreparationNote,
  startInterviewRound,
  updateRoundLifecycle
} from '../services/api';
import {
  DRAFT_MODULES,
  normalizeConductNotesObj,
  normalizeConductQuestionItem,
  serializeActiveDraftForAssistant
} from '../utils/assistantDrafts';
import {
  getRoundStatusBadge,
  formatHistoryActionLabel,
  canStartInterviewRound,
  canCompleteInterviewRound,
  isHttpUrl,
  getViewerTimeZone
} from '../utils/scheduling';
import ConfirmModal from './ConfirmModal';
import InterviewFeedbackModal from './InterviewFeedbackModal';
import DraftStatusBanner from './DraftStatusBanner';

function formatTimestamp(ts) {
  if (!ts) return '—';
  const normalized = ts.includes('T') ? ts : ts.replace(' ', 'T') + 'Z';
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) return ts;
  return dt.toLocaleString();
}

export default function InterviewDetailWorkspace({
  round,
  loading = false,
  conductFocus = false,
  currentUser = null,
  canSubmitFeedback = true,
  assistantQuestionsDraft = null,
  assistantConductDraft = null,
  assistantFeedbackDraft = null,
  onAssistantDraftChange = null,
  onAssistantDraftReceived = null,
  onDiscardAssistantDraft = null,
  onAssistantDraftSaved = null,
  onOpenAssistant = null,
  onBack,
  onRoundUpdated,
  onOpenResumePreview,
  onViewCandidate,
  onActivityChanged
}) {
  const [notes, setNotes] = useState('');
  const [questionItems, setQuestionItems] = useState([]);
  const [conductNotes, setConductNotes] = useState(() => normalizeConductNotesObj({}));
  const [customQuestionText, setCustomQuestionText] = useState('');
  const [customQuestionCategory, setCustomQuestionCategory] = useState('Technical Knowledge');
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [assistantActionLabel, setAssistantActionLabel] = useState('');
  const [notesUpdatedAt, setNotesUpdatedAt] = useState(null);
  const [savingNotes, setSavingNotes] = useState(false);
  const [downloadingResume, setDownloadingResume] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const conductSectionRef = useRef(null);
  const activePrepDraft =
    (assistantConductDraft?.appliedToForm ? assistantConductDraft : null) ||
    (assistantQuestionsDraft?.appliedToForm ? assistantQuestionsDraft : null);
  const syncedPrepRevRef = useRef('');
  const syncedFbRevRef = useRef('');

  const [lifecycleConfirm, setLifecycleConfirm] = useState({
    open: false,
    action: null, // 'start' | 'complete'
    loading: false
  });
  const [completionReason, setCompletionReason] = useState('');

  const activityCallbackRef = useRef(onActivityChanged);
  useEffect(() => {
    activityCallbackRef.current = onActivityChanged;
  }, [onActivityChanged]);

  useEffect(() => {
    if (loading || !round?.id) return;
    if (conductFocus && conductSectionRef.current && typeof conductSectionRef.current.scrollIntoView === 'function') {
      try {
        conductSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (e) {
        // ignore in jsdom
      }
    }
  }, [loading, round?.id, conductFocus]);

  useEffect(() => {
    if (loading || !round?.id) return;
    if (
      activePrepDraft?.appliedToForm &&
      activePrepDraft?.data &&
      (!activePrepDraft.data.round_id || Number(activePrepDraft.data.round_id) === Number(round.id))
    ) {
      return;
    }
    setNotes(round?.my_preparation_notes || '');
    const savedCd = round?.my_conduct_data || {};
    const savedQs = Array.isArray(savedCd.questions)
      ? savedCd.questions.map((q, idx) => normalizeConductQuestionItem(q, idx)).filter(Boolean)
      : [];
    setQuestionItems(savedQs);
    setConductNotes(normalizeConductNotesObj(savedCd.conduct_notes));
    setNotesUpdatedAt(round?.my_preparation_notes_updated_at || null);
  }, [loading, round?.id, round?.my_preparation_notes, round?.my_preparation_notes_updated_at, round?.my_conduct_data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (loading || !round?.id || !activePrepDraft?.appliedToForm || !activePrepDraft?.data) {
      if (!activePrepDraft) syncedPrepRevRef.current = '';
      return;
    }
    const revKey = `${activePrepDraft.module}:${activePrepDraft.draftId}:${activePrepDraft.assistantRevision || 0}:${round.id}`;
    if (syncedPrepRevRef.current !== revKey) {
      syncedPrepRevRef.current = revKey;
      if (activePrepDraft.data.notes) {
        setNotes(activePrepDraft.data.notes);
      }
      const incomingRaw =
        Array.isArray(activePrepDraft.data.question_items) && activePrepDraft.data.question_items.length > 0
          ? activePrepDraft.data.question_items
          : Array.isArray(activePrepDraft.data.questions)
            ? activePrepDraft.data.questions
            : null;
      if (incomingRaw) {
        setQuestionItems(
          incomingRaw.map((q, idx) => normalizeConductQuestionItem(q, idx)).filter(Boolean)
        );
      }
      if (activePrepDraft.data.conduct_notes) {
        setConductNotes(normalizeConductNotesObj(activePrepDraft.data.conduct_notes));
      }
    }
  }, [loading, round?.id, activePrepDraft]);

  useEffect(() => {
    if (!round?.id || !assistantFeedbackDraft?.appliedToForm) {
      if (!assistantFeedbackDraft) syncedFbRevRef.current = '';
      return;
    }
    const draftRid = assistantFeedbackDraft.data?.round_id ? Number(assistantFeedbackDraft.data.round_id) : null;
    if (draftRid && draftRid !== Number(round.id)) return;
    const isAssistantOrTransfer =
      assistantFeedbackDraft.lastModifiedBy === 'assistant' ||
      assistantFeedbackDraft.source === 'assistant' ||
      assistantFeedbackDraft.source === 'conduct_transfer';
    if (!isAssistantOrTransfer) return;
    const revKey = `${assistantFeedbackDraft.draftId}:${assistantFeedbackDraft.assistantRevision || 0}:${round.id}`;
    if (syncedFbRevRef.current !== revKey) {
      syncedFbRevRef.current = revKey;
      setFeedbackOpen(true);
    }
  }, [round?.id, assistantFeedbackDraft]);

  if (loading) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <div className="bg-white rounded-2xl border border-slate-200 p-12 flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
          <p className="text-sm font-medium text-slate-600">Loading interview workspace...</p>
        </div>
      </div>
    );
  }

  if (!round) {
    return (
      <div className="p-6 max-w-7xl mx-auto">
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
          <p className="text-sm font-semibold text-slate-700">Interview round details unavailable.</p>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to My Interviews
          </button>
        </div>
      </div>
    );
  }

  const badge = getRoundStatusBadge(round.status);
  const viewerTz = round.viewer_timezone || getViewerTimeZone();
  const displayDate = round.viewer_date || round.interview_date || 'Not scheduled';
  const displayStart = round.viewer_start_time || round.start_time || '';
  const displayEnd = round.viewer_end_time || round.end_time || '';
  const scheduledTimeChangedByTz =
    round.timezone &&
    viewerTz &&
    round.timezone !== viewerTz &&
    (displayDate !== round.interview_date || displayStart !== round.start_time);

  const canStart = canStartInterviewRound(round);
  const canComplete = canCompleteInterviewRound(round);
  const hasSavedNotesDiff = (notes || '') !== (round.my_preparation_notes || '');

  const formatNotesFromItems = (items, currNotes = notes) => {
    if (!items.length) return currNotes;
    const block = items
      .map((it, idx) => `${idx + 1}. [${it.category || 'Role Competency'}] ${it.question}`)
      .join('\n');
    const cleanBase = (currNotes || '').trim();
    if (!cleanBase || cleanBase.includes('Suggested Questions')) {
      return `Suggested Questions for ${round.candidate_name || 'Candidate'} (${round.round_name || 'Interview'}):\n${block}`;
    }
    return `${cleanBase}\n\nSuggested Questions for ${round.candidate_name || 'Candidate'} (${round.round_name || 'Interview'}):\n${block}`;
  };

  const syncConductDraft = (nextItems, nextConductNotes, nextNotesText = notes) => {
    if (!onAssistantDraftChange) return;
    const modKey = activePrepDraft?.module || DRAFT_MODULES.CONDUCT_INTERVIEW;
    onAssistantDraftChange(
      modKey,
      {
        ...(activePrepDraft?.data || {}),
        round_id: round.id,
        candidate_id: round.candidate_id || null,
        candidate_name: round.candidate_name || '',
        round_name: round.round_name || '',
        job_title: round.job_title || '',
        questions: nextItems.map((it) => it.question),
        question_items: nextItems,
        conduct_notes: nextConductNotes,
        notes: nextNotesText
      },
      { createIfMissing: true }
    );
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    try {
      const conductPayload = {
        questions: questionItems,
        conduct_notes: conductNotes
      };
      const saved = await saveRoundPreparationNote(round.id, notes, conductPayload);
      setNotes(saved?.notes ?? notes);
      if (saved?.conduct_data) {
        setQuestionItems(
          (saved.conduct_data.questions || [])
            .map((q, idx) => normalizeConductQuestionItem(q, idx))
            .filter(Boolean)
        );
        setConductNotes(normalizeConductNotesObj(saved.conduct_data.conduct_notes));
      }
      setNotesUpdatedAt(saved?.updated_at || new Date().toISOString());
      if (onRoundUpdated) {
        onRoundUpdated({
          ...round,
          my_preparation_notes: saved?.notes ?? notes,
          my_conduct_data: saved?.conduct_data || conductPayload,
          my_preparation_notes_updated_at: saved?.updated_at || null,
          has_preparation_notes:
            Boolean((saved?.notes || '').trim()) ||
            questionItems.length > 0 ||
            Object.values(conductNotes).some((v) => String(v || '').trim().length > 0)
        });
      }
      toast.success('Conduct interview questions & private preparation notes saved.');
      if (activePrepDraft && onAssistantDraftSaved) onAssistantDraftSaved(activePrepDraft.module);
    } catch (err) {
      toast.error(err?.message || 'Failed to save preparation notes.');
    } finally {
      setSavingNotes(false);
    }
  };

  const buildLocalActiveConductDraft = () => {
    const modKey = activePrepDraft?.module || DRAFT_MODULES.CONDUCT_INTERVIEW;
    const base = activePrepDraft || {
      draftId: `draft-conduct-local-${round.id}`,
      module: modKey,
      targetScreen: 'my-interviews',
      data: {}
    };
    return serializeActiveDraftForAssistant({
      ...base,
      data: {
        ...(base.data || {}),
        round_id: round.id,
        candidate_id: round.candidate_id || null,
        candidate_name: round.candidate_name || '',
        round_name: round.round_name || '',
        job_title: round.job_title || '',
        questions: questionItems.map((q) => q.question),
        question_items: questionItems,
        conduct_notes: conductNotes,
        notes
      }
    });
  };

  const handleRunConductAssistant = async (promptText, label = 'Working...') => {
    if (assistantBusy) return;
    setAssistantBusy(true);
    setAssistantActionLabel(label);
    try {
      const serialized = buildLocalActiveConductDraft();
      const modKey = serialized?.module || DRAFT_MODULES.CONDUCT_INTERVIEW;
      const res = await askHiringAssistant({
        question: promptText,
        screen: 'my-interviews',
        candidate_id: round.candidate_id || null,
        job_master_id: round.job_master_id || null,
        interview_round_id: round.id,
        input_mode: 'text',
        active_draft: serialized,
        active_drafts: serialized ? { [modKey]: serialized } : null
      });
      const reply = res?.reply || res;
      if (reply?.structured_draft && onAssistantDraftReceived) {
        onAssistantDraftReceived({
          ...reply,
          response_type: reply.response_type || 'structured_draft'
        });
        toast.success(reply.answer_text || 'Conduct workspace updated (Not Saved).');
      } else if (reply?.answer_text) {
        toast(reply.answer_text);
      }
    } catch (err) {
      toast.error(err?.message || 'Failed to run interview assistant action.');
    } finally {
      setAssistantBusy(false);
      setAssistantActionLabel('');
    }
  };

  const handleAddCustomQuestion = () => {
    const trimmed = customQuestionText.trim();
    if (!trimmed) {
      toast.error('Enter a question first.');
      return;
    }
    const nextItem = {
      id: `q-custom-${Date.now().toString(36)}`,
      question: trimmed,
      category: customQuestionCategory || 'Custom Question',
      source: 'manual',
      asked: false,
      note: '',
      candidate_answer: '',
      strong_answer_guide: ''
    };
    const nextItems = [...questionItems, nextItem];
    const nextNotesText = formatNotesFromItems(nextItems, notes);
    setQuestionItems(nextItems);
    setNotes(nextNotesText);
    setCustomQuestionText('');
    syncConductDraft(nextItems, conductNotes, nextNotesText);
    toast.success('Added custom question.');
  };

  const handleUpdateQuestionField = (idx, patch) => {
    const nextItems = questionItems.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    const nextNotesText = patch.question !== undefined ? formatNotesFromItems(nextItems, notes) : notes;
    setQuestionItems(nextItems);
    if (patch.question !== undefined) setNotes(nextNotesText);
    syncConductDraft(nextItems, conductNotes, nextNotesText);
  };

  const handleRemoveQuestion = (idx) => {
    const nextItems = questionItems.filter((_, i) => i !== idx);
    const nextNotesText = formatNotesFromItems(nextItems, notes);
    setQuestionItems(nextItems);
    setNotes(nextNotesText);
    syncConductDraft(nextItems, conductNotes, nextNotesText);
  };

  const handleMoveQuestion = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= questionItems.length) return;
    const nextItems = [...questionItems];
    const tmp = nextItems[idx];
    nextItems[idx] = nextItems[target];
    nextItems[target] = tmp;
    const nextNotesText = formatNotesFromItems(nextItems, notes);
    setQuestionItems(nextItems);
    setNotes(nextNotesText);
    syncConductDraft(nextItems, conductNotes, nextNotesText);
  };

  const handleConductNoteChange = (field, value) => {
    const nextCn = { ...conductNotes, [field]: value };
    setConductNotes(nextCn);
    syncConductDraft(questionItems, nextCn, notes);
  };

  const handleTransferToFeedback = () => {
    if (!canSubmitFeedback) {
      toast.error('You do not have permission to submit interview feedback.');
      return;
    }
    const discussed = questionItems.filter(
      (q) => q.asked || (q.candidate_answer || '').trim() || (q.note || '').trim()
    );
    const qsSource = discussed.length > 0 ? discussed : questionItems;
    const questionsAskedText = qsSource
      .map((q, i) => `${i + 1}. [${q.category || 'General'}] ${q.question}`)
      .join('\n');

    const perQAnswers = questionItems
      .filter((q) => (q.candidate_answer || '').trim())
      .map((q) => `Q: ${q.question}\nCandidate Response: ${q.candidate_answer.trim()}`)
      .join('\n\n');
    const overallCandAnswers = (conductNotes.candidate_answers || '').trim();
    const combinedResponses = [perQAnswers, overallCandAnswers].filter(Boolean).join('\n\n');

    const perQNotes = questionItems
      .filter((q) => (q.note || '').trim())
      .map((q) => `Note on "${q.question.slice(0, 70)}": ${q.note.trim()}`)
      .join('\n');
    const combinedObs = [(conductNotes.observations || '').trim(), perQNotes].filter(Boolean).join('\n\n');
    const combinedImprovements = [(conductNotes.weaknesses || '').trim(), (conductNotes.follow_up_notes || '').trim()]
      .filter(Boolean)
      .join('\n');

    const prevSameRoundFb =
      !assistantFeedbackDraft?.data?.round_id ||
        Number(assistantFeedbackDraft.data.round_id) === Number(round.id)
        ? assistantFeedbackDraft?.data
        : null;

    const feedbackDraftData = {
      ...(prevSameRoundFb || {}),
      round_id: round.id,
      candidate_id: round.candidate_id || null,
      candidate_name: round.candidate_name || '',
      overall_rating: prevSameRoundFb?.overall_rating ?? null,
      technical_rating: prevSameRoundFb?.technical_rating ?? null,
      communication_rating: prevSameRoundFb?.communication_rating ?? null,
      problem_solving_rating: prevSameRoundFb?.problem_solving_rating ?? null,
      experience_rating: prevSameRoundFb?.experience_rating ?? null,
      professionalism_rating: prevSameRoundFb?.professionalism_rating ?? null,
      questions_asked: questionsAskedText || prevSameRoundFb?.questions_asked || '',
      candidate_responses: combinedResponses || prevSameRoundFb?.candidate_responses || '',
      key_strengths: (conductNotes.strengths || '').trim() || prevSameRoundFb?.key_strengths || '',
      areas_of_improvement: combinedImprovements || prevSameRoundFb?.areas_of_improvement || '',
      technical_observations: combinedObs || prevSameRoundFb?.technical_observations || '',
      concerns_risks: (conductNotes.concerns || '').trim() || prevSameRoundFb?.concerns_risks || '',
      communication_observations: prevSameRoundFb?.communication_observations || '',
      experience_observations: prevSameRoundFb?.experience_observations || '',
      additional_comments: prevSameRoundFb?.additional_comments || '',
      recommended_next_steps: prevSameRoundFb?.recommended_next_steps || '',
      decision: prevSameRoundFb?.decision || ''
    };

    if (onAssistantDraftReceived) {
      onAssistantDraftReceived({
        response_type: 'structured_draft',
        structured_draft: {
          draft_id: assistantFeedbackDraft?.draftId || `draft-fb-transfer-${round.id}`,
          module: DRAFT_MODULES.INTERVIEW_FEEDBACK,
          source: 'conduct_transfer',
          target_screen: 'my-interviews',
          status: 'draft_ready_for_review',
          summary: `Conduct Transfer: ${round.candidate_name || 'Candidate'} (${round.round_name || 'Round'})`,
          data: feedbackDraftData
        }
      });
    } else if (onAssistantDraftChange) {
      onAssistantDraftChange(DRAFT_MODULES.INTERVIEW_FEEDBACK, feedbackDraftData, { createIfMissing: true, source: 'conduct_transfer' });
    }
    setFeedbackOpen(true);
    toast.success('Transferred recorded questions, answers, and notes into Interview Feedback (review & submit manually).');
  };

  const handleDownloadResume = async () => {
    if (!round.candidate_id) return;
    setDownloadingResume(true);
    try {
      await downloadCandidateResume(
        round.candidate_id,
        round.candidate_filename || `${round.candidate_name || 'candidate'}-resume`
      );
      toast.success('Resume download started.');
    } catch (err) {
      toast.error(err?.message || 'Failed to download candidate resume.');
    } finally {
      setDownloadingResume(false);
    }
  };

  const handleConfirmLifecycle = async () => {
    const action = lifecycleConfirm.action;
    if (!action) return;
    setLifecycleConfirm((prev) => ({ ...prev, loading: true }));
    try {
      const updated =
        action === 'start'
          ? await startInterviewRound(round.id)
          : await updateRoundLifecycle(round.id, 'Completed', completionReason.trim());
      if (onRoundUpdated && updated) {
        onRoundUpdated(updated);
      }
      if (activityCallbackRef.current) {
        activityCallbackRef.current();
      }
      toast.success(
        action === 'start'
          ? 'Interview marked In Progress.'
          : 'Interview marked Completed.'
      );
      setLifecycleConfirm({ open: false, action: null, loading: false });
      setCompletionReason('');
    } catch (err) {
      toast.error(err?.message || 'Failed to update interview status.');
      setLifecycleConfirm((prev) => ({ ...prev, loading: false }));
    }
  };

  const candidateSkills = Array.isArray(round.candidateSkills) ? round.candidateSkills : [];
  const requiredSkills = Array.isArray(round.job_required_skills) ? round.job_required_skills : [];
  const preferredSkills = Array.isArray(round.job_preferred_skills) ? round.job_preferred_skills : [];
  const decisionOptions = Array.isArray(round.decision_options) ? round.decision_options : [];
  const assignedInterviewers = Array.isArray(round.interviewers)
    ? round.interviewers
    : [];
  const strengths = Array.isArray(round.candidateStrengths) ? round.candidateStrengths : [];
  const gaps = Array.isArray(round.candidateGaps) ? round.candidateGaps : [];
  const suggestedTopics = Array.isArray(round.candidateSuggestedQuestions)
    ? round.candidateSuggestedQuestions
    : [];
  const history = Array.isArray(round.history) ? round.history : [];

  const experienceRange =
    round.job_min_experience != null || round.job_max_experience != null
      ? `${round.job_min_experience ?? 0}–${round.job_max_experience ?? '+'} yrs`
      : 'Not specified';

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Action Header */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to My Interviews
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold text-slate-900 truncate">
                  {round.candidate_name || 'Candidate'}
                </h1>
                <span
                  className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                >
                  {badge.label}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5 truncate">
                {round.job_title || 'Unassigned Job'} · Round {round.sequence_order || 1}:{' '}
                {round.round_name} ({round.interview_type})
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onViewCandidate && round.candidate_id && (
              <button
                type="button"
                onClick={() => onViewCandidate(round.candidate_id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
              >
                <User className="w-3.5 h-3.5" />
                Candidate Profile
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenResumePreview && onOpenResumePreview(round)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <FileText className="w-3.5 h-3.5" />
              View Resume
            </button>
            <button
              type="button"
              onClick={handleDownloadResume}
              disabled={downloadingResume}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {downloadingResume ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Download Resume
            </button>
            {round.interview_mode === 'Online' && isHttpUrl(round.meeting_location) && (
              <a
                href={round.meeting_location.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Meeting Link
              </a>
            )}
            {canStart && (
              <button
                type="button"
                onClick={() =>
                  setLifecycleConfirm({ open: true, action: 'start', loading: false })
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs"
              >
                <PlayCircle className="w-3.5 h-3.5" />
                Start Interview
              </button>
            )}
            {canComplete && (
              <button
                type="button"
                onClick={() => {
                  setCompletionReason('');
                  setLifecycleConfirm({ open: true, action: 'complete', loading: false });
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Mark Completed
              </button>
            )}
            {onOpenAssistant && round.status !== 'Cancelled' && (
              <button
                type="button"
                onClick={onOpenAssistant}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Ask Assistant (Chat / Voice)
              </button>
            )}
            {canSubmitFeedback && round.status !== 'Cancelled' && (
              <button
                type="button"
                onClick={() => setFeedbackOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 shadow-xs"
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                {round.my_feedback_status === 'Submitted' || round.my_feedback_status === 'Resubmitted'
                  ? 'View Submitted Feedback'
                  : round.my_feedback_status === 'Revision Requested'
                    ? 'Revise Interview Feedback'
                    : round.my_feedback_status === 'Draft'
                      ? 'Edit Feedback Draft'
                      : 'Submit Feedback'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Two-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left & Center Column (2/3 width) */}
        <div className="lg:col-span-2 space-y-6">
          {/* Candidate Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-bold text-slate-900">Candidate Information</h2>
              </div>
              {round.candidateRole && (
                <span className="text-xs font-medium text-slate-500">{round.candidateRole}</span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Contact
                </p>
                <p className="font-semibold text-slate-900">{round.candidate_name || 'Candidate'}</p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidate_email || 'Not provided'}
                </p>
                {round.candidate_phone && (
                  <p className="text-slate-600 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    {round.candidate_phone}
                  </p>
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Experience & Background
                </p>
                <p className="font-semibold text-slate-900">
                  {round.candidateExperience ||
                    (round.candidateExperienceYears != null
                      ? `${round.candidateExperienceYears} years`
                      : 'Not stated')}
                </p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidateCurrentCompany || 'Company not stated'}
                </p>
                <p className="text-slate-600 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  {round.candidateLocation || 'Location not stated'}
                </p>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">
                Key Skills
              </p>
              {candidateSkills.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {candidateSkills.slice(0, 18).map((sk) => (
                    <span
                      key={sk}
                      className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                    >
                      {sk}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">No skills extracted from resume.</p>
              )}
            </div>
          </section>

          {/* Job Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900">Job Information</h2>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-slate-500">
                {round.job_department && (
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold border border-indigo-100">
                    {round.job_department}
                  </span>
                )}
                <span>Experience: {experienceRange}</span>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-slate-900">{round.job_title || 'Job'}</h3>
              <p className="text-xs text-slate-600 whitespace-pre-line mt-1.5 leading-relaxed">
                {round.job_overview ||
                  round.job_description ||
                  'No job description attached to this workflow.'}
              </p>
            </div>

            {(requiredSkills.length > 0 || preferredSkills.length > 0) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Required Skills
                  </p>
                  {requiredSkills.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {requiredSkills.map((sk) => (
                        <span
                          key={sk}
                          className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">None listed</p>
                  )}
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Preferred Skills
                  </p>
                  {preferredSkills.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {preferredSkills.map((sk) => (
                        <span
                          key={sk}
                          className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                        >
                          {sk}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">None listed</p>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Interview Preparation & Private Notes */}
          {/* Interview Conduct & Preparation Workspace */}
          <section
            ref={conductSectionRef}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-purple-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  Conduct Interview &amp; Preparation Workspace
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {round.status !== 'Cancelled' && (
                  <button
                    type="button"
                    disabled={assistantBusy}
                    onClick={() =>
                      handleRunConductAssistant(
                        `Generate tailored interview questions for ${round.candidate_name || 'this candidate'}`,
                        'Generating contextual questions...'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50"
                  >
                    {assistantBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {questionItems.length > 0 ? 'Regenerate Questions' : 'Generate Interview Questions'}
                  </button>
                )}
                {round.status !== 'Cancelled' && questionItems.length > 0 && (
                  <button
                    type="button"
                    disabled={assistantBusy}
                    onClick={() =>
                      handleRunConductAssistant(
                        `Generate 3 additional non-duplicate interview questions for ${round.candidate_name || 'this candidate'}`,
                        'Generating additional questions...'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    More Questions
                  </button>
                )}
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                  <Lock className="w-3 h-3" />
                  Private Conduct Notes · Never Auto-Submitted
                </span>
              </div>
            </div>

            {assistantBusy && assistantActionLabel && (
              <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200 flex items-center gap-2 text-xs text-purple-800 font-medium">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                {assistantActionLabel}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  Resume Highlights (Read-Only Screening)
                </p>
                {strengths.length > 0 && (
                  <div>
                    <p className="font-semibold text-emerald-700 mb-1">Key Strengths</p>
                    <ul className="list-disc pl-4 space-y-1 text-slate-700">
                      {strengths.slice(0, 4).map((s, idx) => (
                        <li key={idx}>{typeof s === 'string' ? s : s?.text || JSON.stringify(s)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {gaps.length > 0 && (
                  <div>
                    <p className="font-semibold text-amber-700 mb-1">Areas to Probe</p>
                    <ul className="list-disc pl-4 space-y-1 text-slate-700">
                      {gaps.slice(0, 4).map((g, idx) => (
                        <li key={idx}>{typeof g === 'string' ? g : g?.text || JSON.stringify(g)}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {strengths.length === 0 && gaps.length === 0 && (
                  <p className="text-slate-500">
                    {round.candidateSummary || 'Review candidate resume for highlights before joining.'}
                  </p>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-indigo-50/50 border border-indigo-100 space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-indigo-700 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5" />
                  Suggested Discussion Topics
                </p>
                {suggestedTopics.length > 0 ? (
                  <ul className="list-disc pl-4 space-y-1 text-slate-700">
                    {suggestedTopics.slice(0, 5).map((q, idx) => (
                      <li key={idx}>
                        {typeof q === 'string'
                          ? q
                          : q?.question || q?.topic || JSON.stringify(q)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-600">
                    Focus on {requiredSkills.slice(0, 3).join(', ') || 'role requirements'} and the
                    minimum passing criteria below.
                  </p>
                )}
              </div>
            </div>

            {Array.isArray(round.previous_round_feedback) && round.previous_round_feedback.length > 0 && (
              <div className="p-3.5 rounded-xl bg-blue-50/50 border border-blue-200 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-blue-800">
                    Previous Round Feedback (Authorized Read-Only)
                  </p>
                  <span className="text-[10px] font-semibold text-blue-600">
                    {round.previous_round_feedback.length} prior submitted evaluation(s)
                  </span>
                </div>
                <div className="space-y-2">
                  {round.previous_round_feedback.map((pf, pIdx) => (
                    <div
                      key={`${pf.interview_round_id}-${pIdx}`}
                      className="p-2.5 rounded-lg bg-white border border-blue-100 space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">
                          {pf.round_name} ({pf.interview_type || 'Interview'})
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-700">
                          {pf.interviewer_name || 'Interviewer'} · Decision: {pf.decision || 'N/A'}
                          {pf.overall_rating != null ? ` · Rating ${pf.overall_rating}/5` : ''}
                        </span>
                      </div>
                      {pf.key_strengths && (
                        <p className="text-[11px] text-slate-700">
                          <span className="font-semibold text-emerald-700">Strengths:</span> {pf.key_strengths}
                        </p>
                      )}
                      {pf.areas_of_improvement && (
                        <p className="text-[11px] text-slate-700">
                          <span className="font-semibold text-amber-700">Areas to Probe:</span> {pf.areas_of_improvement}
                        </p>
                      )}
                      {pf.concerns_risks && (
                        <p className="text-[11px] text-slate-700">
                          <span className="font-semibold text-rose-700">Concerns:</span> {pf.concerns_risks}
                        </p>
                      )}
                      {pf.questions_asked && (
                        <p className="text-[11px] text-slate-500 whitespace-pre-line">
                          <span className="font-semibold text-slate-600">Previously Asked Questions (Avoided in New Suggestions):</span>{' '}
                          {pf.questions_asked}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Structured Editable Interview Questions Manager */}
            <div className="pt-2 border-t border-slate-100 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-900">
                  Interactive Interview Questions ({questionItems.length})
                </h3>
                <span className="text-[11px] text-slate-500">
                  All questions remain editable · Mark Asked · Add custom or AI-refined questions
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={customQuestionText}
                  onChange={(e) => setCustomQuestionText(e.target.value)}
                  placeholder="Add a custom interview question for this candidate..."
                  aria-label="Add a custom interview question"
                  className="flex-1 min-w-[220px] px-3 py-1.5 rounded-xl border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                <select
                  value={customQuestionCategory}
                  onChange={(e) => setCustomQuestionCategory(e.target.value)}
                  aria-label="Custom question category"
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs text-slate-700 bg-white"
                >
                  <option value="Technical Knowledge">Technical Knowledge</option>
                  <option value="Practical Experience">Practical Experience</option>
                  <option value="Problem Solving">Problem Solving</option>
                  <option value="Scenario-Based">Scenario-Based</option>
                  <option value="Communication">Communication</option>
                  <option value="Leadership & Decision-Making">Leadership &amp; Decision-Making</option>
                  <option value="Role Competency">Role Competency</option>
                  <option value="Custom Question">Custom Question</option>
                </select>
                <button
                  type="button"
                  onClick={handleAddCustomQuestion}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Custom Question
                </button>
              </div>

              {questionItems.length === 0 ? (
                <p className="text-xs text-slate-500 p-3 rounded-xl bg-slate-50 border border-dashed border-slate-200">
                  No structured questions staged yet. Click <span className="font-semibold">Generate Interview Questions</span> or ask the Assistant via text/voice to generate non-duplicate contextual questions.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {questionItems.map((qItem, qIdx) => (
                    <div
                      key={qItem.id || qIdx}
                      className={`p-3 rounded-xl border space-y-2 text-xs ${qItem.asked ? 'bg-emerald-50/40 border-emerald-200' : 'bg-slate-50/70 border-slate-200'
                        }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(qItem.asked)}
                              onChange={(e) => handleUpdateQuestionField(qIdx, { asked: e.target.checked })}
                              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            Q{qIdx + 1} · {qItem.asked ? 'Asked' : 'Mark Asked'}
                          </label>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                            {qItem.category || 'Role Competency'}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white text-slate-600 border border-slate-200">
                            {qItem.source === 'manual' ? 'Custom' : 'Assistant'}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={assistantBusy}
                            onClick={() =>
                              handleRunConductAssistant(
                                `Simplify question ${qIdx + 1}`,
                                `Simplifying Q${qIdx + 1}...`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Wand2 className="w-3 h-3" />
                            Simplify
                          </button>
                          <button
                            type="button"
                            disabled={assistantBusy}
                            onClick={() =>
                              handleRunConductAssistant(
                                `Improve question ${qIdx + 1}`,
                                `Improving Q${qIdx + 1}...`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <Sparkles className="w-3 h-3" />
                            Improve
                          </button>
                          <button
                            type="button"
                            disabled={assistantBusy}
                            onClick={() =>
                              handleRunConductAssistant(
                                `Explain what a strong answer should demonstrate for question ${qIdx + 1}`,
                                `Loading strong answer criteria for Q${qIdx + 1}...`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-indigo-50 border border-indigo-200 text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                          >
                            <HelpCircle className="w-3 h-3" />
                            Strong Answer Guide
                          </button>
                          <button
                            type="button"
                            disabled={qIdx === 0}
                            onClick={() => handleMoveQuestion(qIdx, -1)}
                            aria-label={`Move question ${qIdx + 1} up`}
                            className="p-1 rounded-lg text-slate-500 hover:bg-slate-200/70 disabled:opacity-30"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={qIdx === questionItems.length - 1}
                            onClick={() => handleMoveQuestion(qIdx, 1)}
                            aria-label={`Move question ${qIdx + 1} down`}
                            className="p-1 rounded-lg text-slate-500 hover:bg-slate-200/70 disabled:opacity-30"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveQuestion(qIdx)}
                            aria-label={`Remove question ${qIdx + 1}`}
                            className="p-1 rounded-lg text-rose-600 hover:bg-rose-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <input
                        type="text"
                        value={qItem.question}
                        onChange={(e) => handleUpdateQuestionField(qIdx, { question: e.target.value })}
                        aria-label={`Edit question ${qIdx + 1}`}
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                      />

                      {qItem.strong_answer_guide && (
                        <div className="p-2 rounded-lg bg-indigo-50/70 border border-indigo-200 text-[11px] text-indigo-900">
                          <span className="font-bold">AI Strong Answer Guide (Rubric Only — Not Candidate Response):</span>{' '}
                          {qItem.strong_answer_guide}
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold uppercase tracking-wide text-blue-700 mb-1">
                            Candidate&apos;s Actual Response (Human Entry)
                          </label>
                          <textarea
                            rows={2}
                            value={qItem.candidate_answer || ''}
                            onChange={(e) =>
                              handleUpdateQuestionField(qIdx, {
                                candidate_answer: e.target.value,
                                asked: e.target.value.trim() ? true : qItem.asked
                              })
                            }
                            aria-label={`Candidate answer for question ${qIdx + 1}`}
                            placeholder="Record what the candidate actually said (never auto-filled by AI)..."
                            className="w-full px-2.5 py-1.5 rounded-lg border border-blue-200 bg-white text-[11px] text-slate-800"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">
                            Interviewer Note for Question {qIdx + 1}
                          </label>
                          <textarea
                            rows={2}
                            value={qItem.note || ''}
                            onChange={(e) => handleUpdateQuestionField(qIdx, { note: e.target.value })}
                            aria-label={`Interviewer note for question ${qIdx + 1}`}
                            placeholder="Private interviewer observation on depth, clarity, or probing needed..."
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-[11px] text-slate-800"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Structured Conduct Notes (Separating Candidate Answers vs Interviewer Observations) */}
            <div className="pt-2 border-t border-slate-100 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-slate-900">
                  Live Interview Conduct Notes &amp; Answers
                </h3>
                <span className="text-[11px] text-slate-500">
                  Record via typing, voice assistant, or click Transfer to Feedback Form when done
                </span>
              </div>

              <div className="p-3 rounded-xl bg-blue-50/50 border border-blue-200 space-y-1.5">
                <label
                  htmlFor="conduct-candidate-answers"
                  className="block text-[11px] font-bold uppercase tracking-wide text-blue-800"
                >
                  Candidate Answers Summary (Actual Candidate Responses Only)
                </label>
                <textarea
                  id="conduct-candidate-answers"
                  rows={2}
                  value={conductNotes.candidate_answers}
                  onChange={(e) => handleConductNoteChange('candidate_answers', e.target.value)}
                  placeholder="Summarize the candidate's actual verbal answers recorded during the interview..."
                  className="w-full px-3 py-2 rounded-xl border border-blue-200 bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="conduct-observations" className="block text-[11px] font-bold text-slate-700 mb-1">
                    Interviewer Observations
                  </label>
                  <textarea
                    id="conduct-observations"
                    rows={2}
                    value={conductNotes.observations}
                    onChange={(e) => handleConductNoteChange('observations', e.target.value)}
                    placeholder="Technical depth, problem-solving approach, communication observations..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
                  />
                </div>
                <div>
                  <label htmlFor="conduct-strengths" className="block text-[11px] font-bold text-emerald-700 mb-1">
                    Observed Strengths
                  </label>
                  <textarea
                    id="conduct-strengths"
                    rows={2}
                    value={conductNotes.strengths}
                    onChange={(e) => handleConductNoteChange('strengths', e.target.value)}
                    placeholder="Key strengths demonstrated by candidate..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
                  />
                </div>
                <div>
                  <label htmlFor="conduct-weaknesses" className="block text-[11px] font-bold text-amber-700 mb-1">
                    Weaknesses / Areas of Improvement
                  </label>
                  <textarea
                    id="conduct-weaknesses"
                    rows={2}
                    value={conductNotes.weaknesses}
                    onChange={(e) => handleConductNoteChange('weaknesses', e.target.value)}
                    placeholder="Observed gaps, shallow areas, or topics needing deeper probing..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
                  />
                </div>
                <div>
                  <label htmlFor="conduct-concerns" className="block text-[11px] font-bold text-rose-700 mb-1">
                    Concerns / Risks
                  </label>
                  <textarea
                    id="conduct-concerns"
                    rows={2}
                    value={conductNotes.concerns}
                    onChange={(e) => handleConductNoteChange('concerns', e.target.value)}
                    placeholder="Any red flags, role alignment concerns, or constraints..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="conduct-followup-notes" className="block text-[11px] font-bold text-slate-700 mb-1">
                  Follow-Up Notes
                </label>
                <textarea
                  id="conduct-followup-notes"
                  rows={2}
                  value={conductNotes.follow_up_notes}
                  onChange={(e) => handleConductNoteChange('follow_up_notes', e.target.value)}
                  placeholder="Topics for next round or follow-up clarifications for HR..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs text-slate-800"
                />
              </div>
            </div>

            {/* Private Preparation Notes Editor */}
            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              {activePrepDraft && (
                <DraftStatusBanner
                  draft={activePrepDraft}
                  actionHint="Suggested questions & conduct notes synced below. Review/edit and save manually or transfer into Official Feedback."
                  onDiscard={() => onDiscardAssistantDraft && onDiscardAssistantDraft(activePrepDraft.module)}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="interviewer-prep-notes"
                  className="text-xs font-bold text-slate-900 flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  My Private Preparation Notes
                </label>
                <span className="text-[11px] text-slate-500">
                  {notesUpdatedAt ? `Last saved ${formatTimestamp(notesUpdatedAt)}` : 'Not saved yet'}
                </span>
              </div>
              <textarea
                id="interviewer-prep-notes"
                rows={4}
                value={notes}
                onChange={(e) => {
                  const val = e.target.value;
                  setNotes(val);
                  if (activePrepDraft && onAssistantDraftChange) {
                    onAssistantDraftChange(activePrepDraft.module, { ...activePrepDraft.data, notes: val });
                  }
                }}
                placeholder="Write private interview questions, key code/architecture areas to verify, or prep reminders. Only you can see these private prep notes — use Submit Interview Feedback for official evaluation."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  Strictly private to your account. Never shared with other interviewers or candidates.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {canSubmitFeedback && round.status !== 'Cancelled' && (
                    <button
                      type="button"
                      onClick={handleTransferToFeedback}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                    >
                      <ArrowRightCircle className="w-3.5 h-3.5" />
                      Transfer to Interview Feedback
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveNotes}
                    disabled={savingNotes}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {savingNotes ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    {hasSavedNotesDiff ? 'Save Preparation Notes' : 'Save Notes'}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Right Column (1/3 width) */}
        <div className="space-y-6">
          {/* Interview Round Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600" />
              <h2 className="text-sm font-bold text-slate-900">Interview Round Information</h2>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Round Name</dt>
                <dd className="font-semibold text-slate-900 text-right">{round.round_name}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Interview Type</dt>
                <dd className="font-semibold text-slate-900 text-right">{round.interview_type}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Duration</dt>
                <dd className="font-semibold text-slate-900">
                  {round.duration_minutes || round.default_duration_minutes || 45} min
                </dd>
              </div>
              {round.round_description && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Round Description
                  </dt>
                  <dd className="text-slate-700 mt-1">{round.round_description}</dd>
                </div>
              )}
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Minimum Passing Criteria
                </dt>
                <dd className="text-slate-800 font-medium mt-1">
                  {round.min_passing_criteria || 'Standard competency bar for this round'}
                </dd>
              </div>
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Instructions for Interviewer
                </dt>
                <dd className="text-slate-700 mt-1 whitespace-pre-line">
                  {round.additional_instructions ||
                    round.interviewer_instructions ||
                    'No custom interviewer instructions specified.'}
                </dd>
              </div>
              {decisionOptions.length > 0 && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                    Allowed Decision Options (Reference)
                  </dt>
                  <dd className="flex flex-wrap gap-1.5">
                    {decisionOptions.map((opt) => (
                      <span
                        key={opt}
                        className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-700 border border-slate-200"
                      >
                        {opt}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {/* Schedule Information */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-emerald-600" />
              <h2 className="text-sm font-bold text-slate-900">Schedule Information</h2>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Your Local Date</dt>
                <dd className="font-semibold text-slate-900">{displayDate}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Time ({viewerTz})</dt>
                <dd className="font-semibold text-slate-900">
                  {displayStart ? `${displayStart}${displayEnd ? ` – ${displayEnd}` : ''}` : 'Not scheduled'}
                </dd>
              </div>
              {scheduledTimeChangedByTz && (
                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-[11px] text-slate-600">
                  Scheduled slot: <span className="font-semibold">{round.interview_date}</span> ·{' '}
                  <span className="font-semibold">
                    {round.start_time}
                    {round.end_time ? ` – ${round.end_time}` : ''}
                  </span>{' '}
                  ({round.timezone})
                </div>
              )}
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Mode</dt>
                <dd className="font-semibold text-slate-900">{round.interview_mode || 'Online'}</dd>
              </div>
              {round.meeting_location && (
                <div className="pt-2 border-t border-slate-100">
                  <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    {round.interview_mode === 'Online' ? 'Meeting Link' : 'Location / Contact'}
                  </dt>
                  <dd className="mt-1 break-all">
                    {isHttpUrl(round.meeting_location) ? (
                      <a
                        href={round.meeting_location.trim()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                      >
                        <ExternalLink className="w-3 h-3 shrink-0" />
                        {round.meeting_location}
                      </a>
                    ) : (
                      <span className="text-slate-700">{round.meeting_location}</span>
                    )}
                  </dd>
                </div>
              )}
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1.5">
                  Assigned Panel
                </dt>
                <dd className="space-y-1">
                  {assignedInterviewers.length ? (
                    assignedInterviewers.map((panelist) => (
                      <div
                        key={panelist.interviewer_user_id || panelist.id}
                        className="flex items-center justify-between text-xs text-slate-700"
                      >
                        <span className="font-medium">{panelist.interviewer_name}</span>
                        <span className="text-[11px] text-slate-400">
                          {panelist.interviewer_email}
                        </span>
                      </div>
                    ))
                  ) : (
                    <span className="text-slate-400">No panelists listed</span>
                  )}
                </dd>
              </div>
              {(round.started_at || round.completed_at) && (
                <div className="pt-2 border-t border-slate-100 space-y-1 text-[11px] text-slate-500">
                  {round.started_at && (
                    <p>Started: {formatTimestamp(round.started_at)}</p>
                  )}
                  {round.completed_at && (
                    <p>Completed: {formatTimestamp(round.completed_at)}</p>
                  )}
                </div>
              )}
            </dl>
          </section>

          {/* Read-Only Screening Evaluation Snapshot */}
          <section className="bg-slate-50 rounded-2xl border border-slate-200 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-slate-700" />
                <h2 className="text-sm font-bold text-slate-900">Screening Evaluation</h2>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white border border-slate-200 text-slate-600">
                Read-Only
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <span className="text-xs text-slate-500">Job Fit Score</span>
              <span className="text-lg font-bold text-slate-900">
                {round.fitScore != null ? `${round.fitScore}%` : 'Pending'}
                {round.fitBand && (
                  <span className="ml-1.5 text-xs font-semibold text-blue-700">
                    ({round.fitBand})
                  </span>
                )}
              </span>
            </div>

            {round.candidateTopStrength && round.candidateTopStrength !== '—' && (
              <div className="text-xs">
                <p className="text-[11px] font-semibold text-emerald-700">Top Strength</p>
                <p className="text-slate-700 mt-0.5">{round.candidateTopStrength}</p>
              </div>
            )}
            {round.candidateMainGap && round.candidateMainGap !== '—' && (
              <div className="text-xs">
                <p className="text-[11px] font-semibold text-amber-700">Main Screening Gap</p>
                <p className="text-slate-700 mt-0.5">{round.candidateMainGap}</p>
              </div>
            )}
          </section>

          {/* Schedule & Lifecycle History */}
          <section className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center gap-2">
              <History className="w-4 h-4 text-slate-600" />
              <h2 className="text-sm font-bold text-slate-900">Lifecycle & Schedule History</h2>
            </div>

            {history.length === 0 ? (
              <p className="text-xs text-slate-400">No history entries recorded yet.</p>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {formatHistoryActionLabel(item.action)}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        {formatTimestamp(item.changed_at || item.created_at)}
                      </span>
                    </div>
                    {(item.previous_status || item.new_status) && (
                      <p className="text-[11px] text-slate-600">
                        {item.previous_status || '—'} → {item.new_status || '—'}
                      </p>
                    )}
                    {item.reason && (
                      <p className="text-[11px] text-slate-600 italic">Reason: {item.reason}</p>
                    )}
                    {(item.changed_by_name || item.actor_name) && (
                      <p className="text-[10px] text-slate-400">
                        By {item.changed_by_name || item.actor_name}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Confirm Start / Mark Completed */}
      <ConfirmModal
        open={lifecycleConfirm.open}
        title={
          lifecycleConfirm.action === 'start'
            ? 'Start Interview?'
            : 'Mark Interview Completed?'
        }
        description={
          lifecycleConfirm.action === 'start'
            ? `This will move "${round.round_name}" for ${round.candidate_name} to In Progress and log the start timestamp.`
            : `Confirm that "${round.round_name}" with ${round.candidate_name} has finished. This updates the interview status to Completed without submitting an evaluation decision.`
        }
        confirmLabel={lifecycleConfirm.action === 'start' ? 'Start Interview' : 'Mark Completed'}
        destructive={false}
        loading={lifecycleConfirm.loading}
        onConfirm={handleConfirmLifecycle}
        onCancel={() => {
          if (!lifecycleConfirm.loading) {
            setLifecycleConfirm({ open: false, action: null, loading: false });
          }
        }}
      />

      <InterviewFeedbackModal
        open={feedbackOpen}
        roundId={round?.id}
        currentUser={currentUser}
        assistantDraft={assistantFeedbackDraft}
        onDraftChange={(nextData, opts) => onAssistantDraftChange && onAssistantDraftChange('interview_feedback', nextData, opts)}
        onDiscardDraft={() => onDiscardAssistantDraft && onDiscardAssistantDraft('interview_feedback')}
        onOpenAssistant={onOpenAssistant}
        onClose={() => setFeedbackOpen(false)}
        onSubmitted={() => {
          if (assistantFeedbackDraft && onAssistantDraftSaved) onAssistantDraftSaved('interview_feedback');
          if (activityCallbackRef.current) activityCallbackRef.current();
          if (onRoundUpdated && round) onRoundUpdated({ ...round });
        }}
      />
    </div>
  );
}
