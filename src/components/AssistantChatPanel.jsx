import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Bot,
  Send,
  Mic,
  MicOff,
  Loader2,
  Trash2,
  RotateCcw,
  PlusCircle,
  Sparkles,
  AlertCircle,
  ShieldCheck,
  FileText
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getAssistantContext,
  askHiringAssistant,
  getAssistantConversations,
  clearAssistantConversation
} from '../services/api';
import { hasAnyPermission } from '../utils/permissions';
import {
  MODULE_ADAPTERS,
  getDraftStatusLabel,
  logDraftDiagnostic,
  serializeActiveDraftForAssistant,
  serializeAllActiveDrafts
} from '../utils/assistantDrafts';

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function getDefaultPromptsForContext(currentUser, pageContext) {
  const screen = (pageContext?.screen || '').toLowerCase();
  const isHr = hasAnyPermission(currentUser, ['manage_candidates', 'review_feedback', 'manage_interviews']);
  const canJobs = hasAnyPermission(currentUser, ['manage_jobs']);
  const candName = pageContext?.candidateName;
  const jobTitle = pageContext?.jobTitle;

  if (candName) {
    return [
      `Summarize ${candName}'s strengths, gaps, and recruitment status`,
      `Suggest tailored interview questions for ${candName}`,
      `Prepare structured interview feedback points for ${candName}`
    ];
  }
  if ((screen === 'jobs' || screen === 'workflows') && canJobs) {
    return [
      jobTitle
        ? `Draft an interview workflow for ${jobTitle}`
        : 'Draft an interview workflow for a Senior Full Stack Engineer',
      'How many candidates are currently in the recruitment pipeline?'
    ];
  }
  if (isHr) {
    return [
      'How many candidates are currently in the recruitment pipeline?',
      'Which approvals are pending?',
      'What actions require my attention today?',
      'Which interviews are scheduled this week?',
      'Show candidates waiting for interviews.'
    ];
  }
  return [
    'Which interviews are scheduled for me?',
    'Help me prepare structured interview feedback points',
    'Explain my current role and available permissions'
  ];
}

export default function AssistantChatPanel({
  currentUser,
  candidates = [],
  pageContext = {},
  activeDraft = null,
  activeDrafts = null,
  onDraftReceived,
  onHistoryDraftsHydrated,
  compact = false,
  onNavigateScreen,
  onActivityLogged,
  onCloseDrawer
}) {
  const [question, setQuestion] = useState('');
  const [inputMode, setInputMode] = useState('text'); // 'text' | 'voice'
  const [asking, setAsking] = useState(false);
  const [applyingNavKey, setApplyingNavKey] = useState('');
  const [errorState, setErrorState] = useState(null); // { message, retryPayload }

  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [selectedCandidateId, setSelectedCandidateId] = useState(
    pageContext?.candidateId ? String(pageContext.candidateId) : ''
  );
  const [contextBundle, setContextBundle] = useState(null);

  // Voice recognition state (manual submit only, never background-recorded)
  const SpeechRecognitionCtor = getSpeechRecognitionCtor();
  const speechSupported = Boolean(SpeechRecognitionCtor);
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState('');
  const recognitionRef = useRef(null);
  const isMountedRef = useRef(true);
  const messagesEndRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch (e) {
          // ignore
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pageContext?.candidateId) {
      setSelectedCandidateId(String(pageContext.candidateId));
    }
  }, [pageContext?.candidateId]);

  const loadConversationsAndContext = useCallback(async () => {
    try {
      const [convs, ctx] = await Promise.all([
        getAssistantConversations().catch(() => []),
        getAssistantContext({
          screen: pageContext?.screen || '',
          candidateId: selectedCandidateId ? Number(selectedCandidateId) : null,
          jobMasterId: pageContext?.jobMasterId || null,
          interviewRoundId: pageContext?.roundId || null
        }).catch(() => null)
      ]);
      if (!isMountedRef.current) return;
      setConversations(Array.isArray(convs) ? convs : []);
      if (ctx) setContextBundle(ctx);
      if (Array.isArray(convs) && convs.length > 0 && !conversationId && messages.length === 0) {
        const msgs = convs[0].messages || [];
        setConversationId(convs[0].id);
        setMessages(msgs);
        if (onHistoryDraftsHydrated && msgs.length > 0) {
          onHistoryDraftsHydrated(msgs);
        }
      }
    } catch (e) {
      // handled gracefully via fallback defaults
    }
  }, [pageContext?.screen, pageContext?.jobMasterId, pageContext?.roundId, selectedCandidateId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadConversationsAndContext();
  }, [loadConversationsAndContext]);

  useEffect(() => {
    if (messagesEndRef.current && typeof messagesEndRef.current.scrollIntoView === 'function') {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, asking]);

  const stopVoiceRecognition = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch (e) {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (isMountedRef.current) {
      setIsListening(false);
      setInterimTranscript('');
    }
  }, []);

  const startVoiceRecognition = () => {
    if (!SpeechRecognitionCtor) {
      setVoiceNotice('Voice input is not supported in this browser. Please type your message below.');
      return;
    }
    setVoiceNotice('');
    try {
      const rec = new SpeechRecognitionCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = 'en-US';

      rec.onstart = () => {
        if (!isMountedRef.current) return;
        setIsListening(true);
        setInterimTranscript('');
      };

      rec.onresult = (event) => {
        if (!isMountedRef.current) return;
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          const text = res?.[0]?.transcript || '';
          if (res.isFinal) {
            finalChunk += `${text} `;
          } else {
            interimChunk += text;
          }
        }
        if (finalChunk.trim()) {
          setQuestion((prev) => {
            const base = prev.trim();
            return base ? `${base} ${finalChunk.trim()}` : finalChunk.trim();
          });
          setInputMode('voice');
        }
        setInterimTranscript(interimChunk.trim());
      };

      rec.onerror = (event) => {
        if (!isMountedRef.current) return;
        const errCode = event?.error || 'unknown';
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          setVoiceNotice(
            'Microphone permission was denied. Allow microphone access in your browser or continue typing your message.'
          );
        } else if (errCode === 'no-speech') {
          setVoiceNotice('No speech was detected. Click the microphone to try again or type your message.');
        } else if (errCode === 'audio-capture') {
          setVoiceNotice('No working microphone was detected. Continue using text input.');
        } else {
          setVoiceNotice('Voice recognition stopped unexpectedly. You can edit text and send manually.');
        }
        setIsListening(false);
        setInterimTranscript('');
        recognitionRef.current = null;
      };

      rec.onend = () => {
        if (!isMountedRef.current) return;
        setIsListening(false);
        setInterimTranscript('');
        recognitionRef.current = null;
      };

      recognitionRef.current = rec;
      rec.start();
    } catch (err) {
      setVoiceNotice('Could not start voice recognition. Please use text input.');
      setIsListening(false);
      recognitionRef.current = null;
    }
  };

  const toggleVoice = () => {
    if (isListening) {
      stopVoiceRecognition();
    } else {
      startVoiceRecognition();
    }
  };

  const submitPayload = async (payload, displayQuestion) => {
    if (isListening) {
      stopVoiceRecognition();
    }
    setAsking(true);
    setErrorState(null);
    const userMsgId = `u-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        sender: 'user',
        question: displayQuestion,
        input_mode: payload.input_mode || 'text',
        created_at: new Date().toISOString()
      }
    ]);

    try {
      const reply = await askHiringAssistant(payload);
      if (!isMountedRef.current) return;
      logDraftDiagnostic('assistant_response_received', {
        requestId: reply.request_id || null,
        detectedIntent: reply.detected_intent || null,
        targetModule: reply.target_module || reply.structured_draft?.module || null,
        responseType: reply.response_type || null,
        draftId: reply.structured_draft?.draft_id || null,
        navCount: Array.isArray(reply.navigation_links) ? reply.navigation_links.length : 0
      });
      setConversationId(reply.conversation_id);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          answer_text: reply.answer_text,
          agent_used: reply.agent_used,
          model_used: reply.model_used,
          structured: reply,
          created_at: new Date().toISOString()
        }
      ]);
      if (onDraftReceived) {
        onDraftReceived(reply);
      }
      setInputMode('text');
      const convs = await getAssistantConversations().catch(() => null);
      if (isMountedRef.current && Array.isArray(convs)) {
        setConversations(convs);
      }
      if (onActivityLogged) onActivityLogged();
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg = err?.message || 'Assistant could not process that request.';
      setErrorState({ message: msg, retryPayload: payload, retryQuestion: displayQuestion });
      toast.error(msg);
    } finally {
      if (isMountedRef.current) setAsking(false);
    }
  };

  const handleAsk = async (e, customQ = null) => {
    if (e) e.preventDefault();
    const qText = (customQ !== null ? customQ : question).trim();
    if (!qText || asking) return;
    const mode = customQ !== null ? 'text' : inputMode;
    if (customQ === null) {
      setQuestion('');
    }
    await submitPayload(
      {
        question: qText,
        conversation_id: conversationId,
        candidate_id: selectedCandidateId ? Number(selectedCandidateId) : null,
        job_master_id: pageContext?.jobMasterId || null,
        interview_round_id: pageContext?.roundId || null,
        screen: pageContext?.screen || 'assistant',
        input_mode: mode,
        active_draft: serializeActiveDraftForAssistant(activeDraft),
        active_drafts: serializeAllActiveDrafts(activeDrafts || (activeDraft ? { [activeDraft.module]: activeDraft } : {}))
      },
      qText
    );
  };

  const handleRetry = async () => {
    if (!errorState?.retryPayload || asking) return;
    const { retryPayload, retryQuestion } = errorState;
    await submitPayload(
      {
        ...retryPayload,
        active_draft: serializeActiveDraftForAssistant(activeDraft) || retryPayload.active_draft || null,
        active_drafts:
          serializeAllActiveDrafts(activeDrafts || (activeDraft ? { [activeDraft.module]: activeDraft } : {})) ||
          retryPayload.active_drafts ||
          null
      },
      retryQuestion
    );
  };

  const handleNewConversation = () => {
    stopVoiceRecognition();
    setConversationId(null);
    setMessages([]);
    setErrorState(null);
    setConfirmClearOpen(false);
  };

  const handleClearConversation = async () => {
    stopVoiceRecognition();
    setConfirmClearOpen(false);
    if (!conversationId) {
      setMessages([]);
      setErrorState(null);
      return;
    }
    setClearing(true);
    try {
      await clearAssistantConversation(conversationId);
      setConversations((prev) => prev.filter((c) => c.id !== conversationId));
      setConversationId(null);
      setMessages([]);
      setErrorState(null);
      toast.success('Conversation cleared.');
    } catch (err) {
      toast.error(err?.message || 'Failed to clear conversation.');
    } finally {
      setClearing(false);
    }
  };

  const suggestedPrompts =
    (contextBundle?.suggested_prompts && contextBundle.suggested_prompts.length > 0
      ? contextBundle.suggested_prompts
      : getDefaultPromptsForContext(currentUser, pageContext));

  const activeCandidateName =
    contextBundle?.candidate?.name ||
    pageContext?.candidateName ||
    candidates.find((c) => String(c.dbId || c.id) === String(selectedCandidateId))?.name ||
    null;

  const activeJobTitle =
    contextBundle?.selected_job?.job_title ||
    pageContext?.jobTitle ||
    null;

  return (
    <div className={compact ? 'flex flex-col h-full bg-white' : 'grid grid-cols-1 lg:grid-cols-4 gap-5'}>
      {!compact && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 text-xs h-fit">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">Quick Questions</h3>
            <button
              type="button"
              onClick={handleNewConversation}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 hover:text-blue-700"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              New Chat
            </button>
          </div>
          <div className="space-y-1.5">
            {suggestedPrompts.map((promptTxt) => (
              <button
                key={promptTxt}
                type="button"
                onClick={() => handleAsk(null, promptTxt)}
                disabled={asking}
                className="w-full text-left p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 hover:bg-blue-50 hover:border-blue-200 transition-colors disabled:opacity-50"
              >
                {promptTxt}
              </button>
            ))}
          </div>

          {conversations.length > 0 && (
            <div className="pt-2 border-t border-slate-100 space-y-1.5">
              <p className="font-bold text-slate-700">Recent Sessions</p>
              {conversations.slice(0, 6).map((cv) => (
                <button
                  key={cv.id}
                  type="button"
                  onClick={() => {
                    const msgs = cv.messages || [];
                    setConversationId(cv.id);
                    setMessages(msgs);
                    setErrorState(null);
                    if (onHistoryDraftsHydrated && msgs.length > 0) {
                      onHistoryDraftsHydrated(msgs);
                    }
                  }}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg truncate ${conversationId === cv.id ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                >
                  {cv.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div
        className={
          compact
            ? 'flex flex-col h-full min-h-0'
            : 'lg:col-span-3 bg-white rounded-2xl border border-slate-200 flex flex-col min-h-[520px] shadow-xs'
        }
      >
        {/* Top Context & Action Bar */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <Bot className="w-4 h-4 text-blue-600 flex-shrink-0" />
            <span className="font-bold text-slate-900">Ask Hiring Assistant</span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-semibold">
              {currentUser?.roleLabel || currentUser?.role || 'Authorized User'}
            </span>
            {pageContext?.screen && (
              <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10px] font-semibold">
                Page: {pageContext.screen}
              </span>
            )}
            {activeJobTitle && (
              <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 text-[10px] font-semibold max-w-[180px] truncate">
                Job: {activeJobTitle}
              </span>
            )}
            {activeCandidateName && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold max-w-[160px] truncate">
                Candidate: {activeCandidateName}
              </span>
            )}
            {activeDraft && (
              <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                {activeDraft.module === 'workflows'
                  ? `Draft Synced (${activeDraft.data?.rounds?.length || 0} rounds · Not Saved)`
                  : `${activeDraft.moduleLabel || MODULE_ADAPTERS[activeDraft.module]?.label || activeDraft.module} Draft Synced (${getDraftStatusLabel(activeDraft.status, 'Not Saved')})`}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {candidates.length > 0 && (
              <select
                value={selectedCandidateId}
                onChange={(e) => setSelectedCandidateId(e.target.value)}
                aria-label="Context Candidate"
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs max-w-[180px]"
              >
                <option value="">All accessible candidates</option>
                {candidates.map((c) => (
                  <option key={c.dbId || c.id} value={c.dbId || c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              disabled={clearing || (!conversationId && messages.length === 0)}
              aria-label="Clear conversation"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-rose-600 disabled:opacity-40 text-[11px] font-semibold"
            >
              {clearing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
              Clear
            </button>
          </div>
        </div>

        {confirmClearOpen && (
          <div
            role="dialog"
            aria-label="Confirm clear conversation"
            className="px-4 py-2.5 bg-rose-50 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-900"
          >
            <span className="font-medium">
              Clear this conversation? Messages will be removed from your chat history.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                disabled={clearing}
                className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50 text-[11px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleClearConversation}
                disabled={clearing}
                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 text-[11px]"
              >
                {clearing ? 'Clearing...' : 'Confirm Clear'}
              </button>
            </div>
          </div>
        )}

        {/* Compact suggested prompts strip inside contextual drawer */}
        {compact && suggestedPrompts.length > 0 && (
          <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-100 flex flex-wrap gap-1.5">
            {suggestedPrompts.slice(0, 3).map((promptTxt) => (
              <button
                key={promptTxt}
                type="button"
                onClick={() => handleAsk(null, promptTxt)}
                disabled={asking}
                className="text-left px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-700 hover:bg-blue-50 hover:border-blue-200 transition-colors"
              >
                {promptTxt}
              </button>
            ))}
          </div>
        )}

        {/* Messages Feed */}
        <div
          className={`flex-1 p-4 sm:p-5 space-y-4 overflow-y-auto text-xs ${compact ? 'min-h-0' : 'max-h-[430px]'
            }`}
        >
          {messages.length === 0 ? (
            <div className="py-10 text-center text-slate-400 space-y-2">
              <Bot className="w-8 h-8 mx-auto text-slate-300" />
              <p className="font-semibold text-slate-600">
                Ask by typing or using your microphone about candidates, workflows, feedback, or pending approvals.
              </p>
              <p className="text-[11px] text-slate-400">
                Responses use authorized ProofHire records only and never modify or submit data without human confirmation.
              </p>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`flex ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[88%] rounded-2xl p-3.5 space-y-2 ${m.sender === 'user'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-50 border border-slate-200 text-slate-800'
                    }`}
                >
                  {m.sender === 'user' ? (
                    <div className="space-y-1">
                      <p className="whitespace-pre-wrap">{m.question}</p>
                      {m.input_mode === 'voice' && (
                        <span className="inline-flex items-center gap-1 text-[10px] text-blue-100">
                          <Mic className="w-2.5 h-2.5" />
                          Voice input
                        </span>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="font-medium leading-relaxed whitespace-pre-wrap">{m.answer_text}</p>

                      {(m.structured?.key_points || []).length > 0 && (
                        <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-600">
                          {m.structured.key_points.map((kp, i) => (
                            <li key={i}>{kp}</li>
                          ))}
                        </ul>
                      )}

                      {(m.structured?.missing_data || []).length > 0 && (
                        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                          <strong>Missing / Unavailable:</strong> {m.structured.missing_data.join('; ')}
                        </div>
                      )}

                      {(m.structured?.structured_drafts?.length > 0 || m.structured?.structured_draft) ? (
                        <div className="space-y-1.5">
                          {(m.structured?.structured_drafts?.length
                            ? m.structured.structured_drafts
                            : [m.structured.structured_draft]
                          ).map((sdItem, sdIdx) => {
                            const modMeta = MODULE_ADAPTERS[sdItem.module];
                            const summaryText =
                              sdItem.summary ||
                              (sdItem.module === 'job_masters'
                                ? `Job Master Draft: ${sdItem.data?.job_title || 'Job'}${sdItem.data?.department ? ` (${sdItem.data.department})` : ''}`
                                : sdItem.module === 'workflows'
                                  ? `Synced to Interview Workflow Builder (${sdItem.round_count || sdItem.data?.rounds?.length || 0} rounds)`
                                  : `${modMeta?.label || sdItem.module} Draft Prepared`);
                            const badgeText = getDraftStatusLabel(
                              sdItem.status,
                              sdItem.module === 'workflows' ? 'Workflow Draft – Not Saved' : 'Draft – Not Saved'
                            );
                            return (
                              <div
                                key={sdItem.draft_id || sdIdx}
                                className="p-2.5 rounded-xl bg-white border border-emerald-200 text-[11px] flex flex-wrap items-center justify-between gap-2"
                              >
                                <span className="font-semibold text-emerald-800">{summaryText}</span>
                                <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                                  {badgeText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : m.structured?.draft_preview ? (
                        <div className="p-3 rounded-xl bg-white border border-blue-200 space-y-1.5 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-blue-900 flex items-center gap-1.5">
                              <FileText className="w-3.5 h-3.5 text-blue-600" />
                              {m.structured.draft_preview.title}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                              Preview Only — Not Saved
                            </span>
                          </div>
                          {m.structured.draft_preview.subject && (
                            <p className="text-slate-700">
                              <strong>Subject:</strong> {m.structured.draft_preview.subject}
                            </p>
                          )}
                          {m.structured.draft_preview.body && (
                            <p className="text-slate-600 whitespace-pre-wrap bg-slate-50 p-2 rounded-lg border border-slate-100">
                              {m.structured.draft_preview.body}
                            </p>
                          )}
                        </div>
                      ) : null}

                      {(m.structured?.navigation_links || []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {m.structured.navigation_links.map((nl, i) => {
                            const btnKey = `${m.id}-${i}`;
                            const isApplyingThis = applyingNavKey === btnKey;
                            return (
                              <button
                                key={i}
                                type="button"
                                disabled={Boolean(applyingNavKey)}
                                onClick={async () => {
                                  setApplyingNavKey(btnKey);
                                  logDraftDiagnostic('assistant_action_clicked', {
                                    screen: nl.screen || null,
                                    action: nl.action || null,
                                    module: nl.module || m.structured?.structured_draft?.module || null,
                                    requestId: m.structured?.request_id || null
                                  });
                                  try {
                                    let navOk = true;
                                    if (onNavigateScreen) {
                                      const res = await onNavigateScreen(nl.screen, nl.candidate_id, {
                                        ...nl,
                                        sourceStructured: m.structured || null,
                                        sourceMessageId: m.id
                                      });
                                      if (res === false) navOk = false;
                                    }
                                    if (navOk && onCloseDrawer) onCloseDrawer();
                                  } finally {
                                    if (isMountedRef.current) setApplyingNavKey('');
                                  }
                                }}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-semibold text-[11px] border disabled:opacity-60 ${nl.action === 'apply_job_draft' || nl.action === 'apply_universal_draft'
                                  ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                                  : 'bg-white border-slate-300 text-blue-700 hover:bg-blue-50'
                                  }`}
                              >
                                {isApplyingThis && <Loader2 className="w-3 h-3 animate-spin" />}
                                {isApplyingThis ? 'Applying Draft...' : nl.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {(m.structured?.follow_up_questions || []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {m.structured.follow_up_questions.slice(0, 3).map((fq, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setQuestion(fq)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 text-[10px] text-slate-600 hover:text-blue-700 hover:border-blue-200"
                            >
                              <Sparkles className="w-2.5 h-2.5 text-blue-500" />
                              {fq}
                            </button>
                          ))}
                        </div>
                      )}

                      <p className="text-[10px] text-slate-400">
                        {m.agent_used || 'Orchestrator'} · {m.model_used || 'verified-db'}
                      </p>
                    </>
                  )}
                </div>
              </div>
            ))
          )}

          {asking && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-slate-50 border border-slate-200 text-slate-600 text-xs">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                <span>Analyzing authorized workflow context...</span>
              </div>
            </div>
          )}

          {errorState && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                <span>{errorState.message}</span>
              </div>
              <button
                type="button"
                onClick={handleRetry}
                disabled={asking}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-rose-300 text-rose-700 font-semibold hover:bg-rose-100"
              >
                <RotateCcw className="w-3 h-3" />
                Retry
              </button>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Voice Status & Editable Composer */}
        <div className="p-3.5 sm:p-4 border-t border-slate-100 space-y-2 bg-white">
          {isListening && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-2 h-2 rounded-full bg-rose-600 animate-pulse flex-shrink-0" />
                <span className="font-semibold">
                  Listening... {interimTranscript ? `"${interimTranscript}"` : 'Speak naturally, then review and click Ask.'}
                </span>
              </div>
              <button
                type="button"
                onClick={stopVoiceRecognition}
                className="px-2.5 py-1 rounded-lg bg-white border border-rose-300 text-rose-700 font-semibold text-[11px]"
              >
                Stop
              </button>
            </div>
          )}

          {voiceNotice && (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-center justify-between gap-2">
              <span>{voiceNotice}</span>
              <button
                type="button"
                onClick={() => setVoiceNotice('')}
                className="text-amber-700 font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          <form onSubmit={(e) => handleAsk(e, null)} className="flex items-end gap-2">
            <button
              type="button"
              onClick={toggleVoice}
              disabled={asking}
              aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
              title={
                speechSupported
                  ? isListening
                    ? 'Stop voice input'
                    : 'Start voice input (populates editable text; manual submit required)'
                  : 'Voice input is not supported in this browser; type your message instead'
              }
              className={`p-2.5 rounded-xl border transition-colors flex-shrink-0 ${isListening
                ? 'bg-rose-600 text-white border-rose-600 hover:bg-rose-700'
                : speechSupported
                  ? 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  : 'bg-slate-100 text-slate-400 border-slate-200'
                }`}
            >
              {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            <textarea
              rows={compact ? 2 : 1}
              value={question}
              onChange={(e) => {
                setQuestion(e.target.value);
                if (!e.target.value.trim()) setInputMode('text');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleAsk(null, null);
                }
              }}
              placeholder="Ask or speak about candidates, workflows, interview questions, feedback, or approvals..."
              aria-label="Assistant message input"
              className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs text-slate-900 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />

            <button
              type="submit"
              disabled={asking || !question.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50 flex-shrink-0"
            >
              {asking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Ask
            </button>
          </form>

          <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-500" />
              Human-in-the-loop: assistant drafts &amp; explains only; never saves or submits autonomously.
            </span>
            <span>{speechSupported ? 'Voice + Text ready' : 'Text-only mode'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
