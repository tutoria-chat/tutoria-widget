/**
 * Chat panel for the companion widget.
 *
 * One conversation per module (WhatsApp model): the thread shown here belongs
 * to the active module; switching modules swaps threads via AppContext.
 */
import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { Check, History, Loader2, Mic, SendHorizontal, SlidersHorizontal, Sparkles, Square, SquarePen, Volume2, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { apiClient, ChatLimitError, isExamInProgressError } from '../../lib/api-client';
import { useApp } from '../../app/AppContext';
import { useResponsive } from '../../app/ResponsiveContext';
import { useI18n, useTranslations } from '../../i18n';
import { useDialog } from '../../hooks/useDialog';
import { useTextToSpeech } from '../../hooks/useTextToSpeech';
import { useSpeechRatePref } from '../../hooks/useSpeechRatePref';
import ReadingText from './ReadingText';
import { useSpeechRecognition } from '../../hooks/useSpeechRecognition';
import { useReadAloudPref } from '../../hooks/useReadAloudPref';
import { useLearningProfile } from '../../hooks/useLearningProfile';
import { isProfileActive, learningRequestFields } from '../../lib/learningProfile';
import { scrollToBottom } from '../../lib/scroll';

const SPEECH_LANG: Record<string, string> = { 'pt-br': 'pt-BR', en: 'en-US', es: 'es-ES' };

interface ConversationSummary {
  conversation_id: string;
  preview: string;
  last_message_at: number;
  message_count: number;
}

interface ChatPanelProps {
  streaming: boolean;
  /** Opens Settings at "Seu jeito de aprender" (button under each answer). */
  onOpenLearningSettings?: () => void;
}

export default function ChatPanel({ streaming, onOpenLearningSettings }: ChatPanelProps) {
  const t = useTranslations('chat');
  const tCommon = useTranslations('common');
  const {
    moduleToken,
    session,
    activeModuleId,
    activeModule,
    getThread,
    updateThread,
    appendMessages,
    setMessages,
    consumeChatDraft,
    endSession,
  } = useApp();

  const { locale } = useI18n();
  const { compact } = useResponsive();
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  // Flipped when the server can't stream (e.g. 501) — we fall back permanently
  const [streamingDisabled, setStreamingDisabled] = useState(false);

  // Past conversations (90-day window)
  const [showHistory, setShowHistory] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Follow new text to the bottom unless the student scrolled up to re-read.
  const stickToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const historyDialogRef = useDialog<HTMLDivElement>(() => setShowHistory(false), showHistory);

  // Voice: read answers aloud (TTS) and dictate questions (STT).
  const speechLang = SPEECH_LANG[locale] ?? 'pt-BR';
  const [speechRate] = useSpeechRatePref();
  const tts = useTextToSpeech(speechLang, speechRate);
  const [readAloud] = useReadAloudPref();
  // Opt-in "jeito de aprender": only answer-style adaptations are sent — never
  // the conditions the student picked (those never leave this device).
  const [learningProfile] = useLearningProfile();
  const learningActive = isProfileActive(learningProfile);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  // Text present in the input when dictation began, so interim words append to it.
  const sttBaseRef = useRef('');
  const sttFinalRef = useRef('');
  const wasLoadingRef = useRef(false);

  const applyTranscript = (text: string) => {
    setInput(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
      }
    });
  };

  const stt = useSpeechRecognition({
    lang: speechLang,
    onInterim: (interim) => applyTranscript(sttBaseRef.current + sttFinalRef.current + interim),
    onFinal: (final) => {
      sttFinalRef.current = final;
      applyTranscript(sttBaseRef.current + final);
    },
    onError: (err) => {
      setVoiceError(err === 'not-allowed' || err === 'service-not-allowed' ? t('voiceDenied') : t('voiceError'));
    },
  });

  const toggleDictation = () => {
    if (stt.listening) {
      stt.stop();
      return;
    }
    setVoiceError(null);
    tts.stop(); // don't listen and speak at once
    sttBaseRef.current = input ? `${input.trimEnd()} ` : '';
    sttFinalRef.current = '';
    stt.start();
  };

  const thread = getThread(activeModuleId);
  const isDefaultModule = activeModuleId === session.default_module_id;

  // Auto-read a tutor answer once it finishes (when the student opted in).
  useEffect(() => {
    if (readAloud && tts.supported && wasLoadingRef.current && !isLoading) {
      const msgs = thread.messages;
      const last = msgs[msgs.length - 1];
      if (last && last.role === 'assistant' && !last.isThinking && last.content) {
        tts.speak(`msg-${msgs.length - 1}`, last.content);
      }
    }
    wasLoadingRef.current = isLoading;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, readAloud, tts.supported]);

  // Stop any narration when leaving the thread / module.
  useEffect(() => {
    return () => tts.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModuleId]);

  // Scroll only the message list (see lib/scroll.ts for why not scrollIntoView).
  useEffect(() => {
    stickToBottomRef.current = true;
    scrollToBottom(listRef.current, 'smooth');
  }, [thread.messages.length, activeModuleId]);

  // Keep a streaming answer in view as it grows.
  const lastMessageContent = thread.messages[thread.messages.length - 1]?.content;
  useEffect(() => {
    if (stickToBottomRef.current) scrollToBottom(listRef.current);
  }, [lastMessageContent]);

  const handleListScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const distance = list.scrollHeight - list.scrollTop - list.clientHeight;
    if (distance < 80) stickToBottomRef.current = true;
    else if (list.scrollTop < lastScrollTopRef.current) stickToBottomRef.current = false;
    lastScrollTopRef.current = list.scrollTop;
  };

  // Drafts staged by other panels (e.g. quiz result summaries) land in the
  // input ready to send — the student just hits Enter.
  useEffect(() => {
    const draft = consumeChatDraft(activeModuleId);
    if (draft) {
      setInput(draft);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.style.height = 'auto';
          el.style.height = `${el.scrollHeight}px`;
          el.focus();
        }
      });
    }
  }, [activeModuleId, consumeChatDraft]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const message = input.trim();
    if (!message || isLoading) return;

    const moduleId = activeModuleId;
    setInput('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setIsLoading(true);

    appendMessages(moduleId, [{ role: 'user', content: message }]);

    const params = {
      moduleToken,
      message,
      conversationId: getThread(moduleId).conversationId,
      // module_id only needs to be sent when targeting a non-default module
      moduleId: isDefaultModule ? null : moduleId,
      ...learningRequestFields(learningProfile),
    };

    try {
      if (streaming && !streamingDisabled) {
        appendMessages(moduleId, [{ role: 'assistant', content: '', isThinking: true }]);
        let accumulated = '';

        try {
          for await (const event of apiClient.sendChatMessageStream(params)) {
            if (event.type === 'chunk' && event.content) {
              accumulated += event.content;
              const text = accumulated;
              setMessages(moduleId, (prev) => {
                const next = [...prev];
                next[next.length - 1] = { role: 'assistant', content: text };
                return next;
              });
            } else if (event.type === 'formatted' && event.content) {
              accumulated = event.content;
              const text = accumulated;
              setMessages(moduleId, (prev) => {
                const next = [...prev];
                next[next.length - 1] = { role: 'assistant', content: text };
                return next;
              });
            } else if (event.type === 'done') {
              if (event.conversationId) {
                updateThread(moduleId, { conversationId: event.conversationId });
              }
            } else if (event.type === 'error') {
              throw new Error(event.error || 'stream error');
            }
          }
        } catch (streamErr: any) {
          // Streaming unavailable (e.g. disabled server-side) and nothing
          // rendered yet: fall back to the non-streaming endpoint transparently.
          const msg: string = streamErr?.message || '';
          const streamingUnavailable = msg.includes('501') || msg.toLowerCase().includes('streaming is not enabled');
          if (!accumulated && streamingUnavailable) {
            setStreamingDisabled(true);
            const data = await apiClient.sendChatMessage(params);
            setMessages(moduleId, (prev) => {
              const next = [...prev];
              next[next.length - 1] = { role: 'assistant', content: data.response };
              return next;
            });
            if (data.conversation_id) {
              updateThread(moduleId, { conversationId: data.conversation_id });
            }
            return;
          }
          throw streamErr;
        }

        // If nothing streamed, surface a generic error instead of an empty bubble
        if (!accumulated) {
          setMessages(moduleId, (prev) => {
            const next = [...prev];
            next[next.length - 1] = { role: 'assistant', content: t('errorGeneric') };
            return next;
          });
        }
      } else {
        const data = await apiClient.sendChatMessage(params);
        appendMessages(moduleId, [{ role: 'assistant', content: data.response }]);
        if (data.conversation_id) {
          updateThread(moduleId, { conversationId: data.conversation_id });
        }
      }
    } catch (err: any) {
      const message: string = err?.message || '';
      let friendly = t('errorGeneric');
      if (isExamInProgressError(err)) {
        // 423: a Prova is running for this student — the tutor is paused.
        friendly = t('errorExamInProgress');
      } else if (err instanceof ChatLimitError) {
        friendly = chatLimitMessage(err);
      } else if (message.includes('SESSION_EXPIRED') || message.includes('401')) {
        friendly = t('errorSession');
        endSession();
      } else if (message.includes('STAFF_TEST_LIMIT')) {
        friendly = t('errorStaffTestLimit');
      } else if (message.includes('429') || message.toLowerCase().includes('too many')) {
        friendly = t('errorRateLimit');
      }
      setMessages(moduleId, (prev) => {
        const next = [...prev];
        if (next.length > 0 && next[next.length - 1].isThinking) {
          next[next.length - 1] = { role: 'assistant', content: friendly };
          return next;
        }
        return [...next, { role: 'assistant', content: friendly }];
      });
    } finally {
      setIsLoading(false);
      // Nudge the title watcher — a question may have unlocked XP / a title.
      try {
        window.dispatchEvent(new Event('tutoria:gamification'));
        window.dispatchEvent(new Event('tutoria:chat-sent')); // staff test-mode counter
      } catch { /* SSR */ }
    }
  };

  /** Localized text for the institution's daily / monthly message limits. */
  const chatLimitMessage = (err: ChatLimitError): string => {
    if (err.code === 'daily_limit') return t('errorDailyLimit');
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(err.renewsAt ?? '');
    const localeTag = ({ 'pt-br': 'pt-BR', en: 'en-US', es: 'es-ES' } as const)[locale] ?? 'pt-BR';
    const date = match
      ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(localeTag, {
          day: 'numeric',
          month: 'long',
        })
      : null;
    if (err.scope === 'institution') {
      return date ? t('errorInstitutionMonthlyLimit', { date }) : t('errorInstitutionMonthlyLimitNoDate');
    }
    if (date && err.limit) return t('errorMonthlyLimit', { limit: err.limit, date });
    return t('errorMonthlyLimitNoDate');
  };

  const openHistory = async () => {
    setShowHistory(true);
    setHistoryLoading(true);
    try {
      const data = await apiClient.getConversations(
        moduleToken,
        isDefaultModule ? undefined : activeModuleId
      );
      setHistory(data.conversations);
    } catch {
      setHistory([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const restoreConversation = async (conversationId: string) => {
    setRestoringId(conversationId);
    try {
      const data = await apiClient.getConversationMessages(moduleToken, conversationId);
      updateThread(activeModuleId, { conversationId });
      setMessages(activeModuleId, () => data.messages);
      setShowHistory(false);
    } catch {
      /* keep the panel open; the row simply stops spinning */
    } finally {
      setRestoringId(null);
    }
  };

  const startNewChat = () => {
    updateThread(activeModuleId, { conversationId: null });
    setMessages(activeModuleId, () => []);
    setShowHistory(false);
  };

  const formatHistoryDate = (ms: number) => {
    try {
      const localeMap = { 'pt-br': 'pt-BR', en: 'en-US', es: 'es-ES' } as const;
      return new Date(ms).toLocaleString(localeMap[locale] ?? 'pt-BR', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${e.target.scrollHeight}px`;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend(e as unknown as React.FormEvent);
    }
  };

  const moduleName = activeModule?.name ?? '';

  return (
    <div className="flex flex-col h-full overflow-hidden relative">
      {/* Chat toolbar: history + new chat */}
      <div className="flex items-center justify-end gap-1 px-3 pt-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={openHistory}
          title={t('historyTitle')}
          className="text-muted-foreground hover:text-foreground"
        >
          <History className="w-4 h-4 mr-1" />
          <span className="text-xs">{t('historyTitle')}</span>
        </Button>
        {(thread.messages.length > 0 || thread.conversationId) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={startNewChat}
            title={t('newChat')}
            className="text-muted-foreground hover:text-foreground"
          >
            <SquarePen className="w-4 h-4 mr-1" />
            <span className="text-xs">{t('newChat')}</span>
          </Button>
        )}
      </div>

      {/* History overlay */}
      {showHistory && (
        <div
          ref={historyDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="chat-history-title"
          className="absolute inset-0 z-20 bg-background/95 backdrop-blur-sm flex flex-col"
        >
          <div className="flex items-center justify-between border-b px-4 py-3">
            <p id="chat-history-title" className="text-sm font-semibold flex items-center gap-2">
              <History className="w-4 h-4" aria-hidden="true" />
              {t('historyTitle')}
            </p>
            <button
              onClick={() => setShowHistory(false)}
              aria-label={tCommon('close')}
              className="p-1 rounded-md hover:bg-muted transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            {historyLoading ? (
              <div role="status" className="flex justify-center py-10">
                <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" aria-hidden="true" />
                <span className="sr-only">{tCommon('loading')}</span>
              </div>
            ) : history.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-10">
                {t('historyEmpty')}
              </p>
            ) : (
              <div className="space-y-2">
                <button
                  onClick={startNewChat}
                  className="w-full text-left p-3 rounded-lg border border-dashed text-sm text-primary hover:bg-primary/5 transition-colors flex items-center gap-2"
                >
                  <SquarePen className="w-4 h-4" />
                  {t('newChat')}
                </button>
                {history.map((conv) => (
                  <button
                    key={conv.conversation_id}
                    onClick={() => restoreConversation(conv.conversation_id)}
                    disabled={restoringId !== null}
                    className={`w-full text-left p-3 rounded-lg border text-sm transition-colors hover:border-primary hover:bg-muted/50 ${
                      conv.conversation_id === thread.conversationId ? 'border-primary bg-primary/5' : ''
                    }`}
                  >
                    <p className="font-medium line-clamp-2">{conv.preview || t('historyUntitled')}</p>
                    <p className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                      {restoringId === conv.conversation_id && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {formatHistoryDate(conv.last_message_at)} · {t('historyMessages', { count: conv.message_count })}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {thread.messages.length === 0 ? (
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center text-center px-6 py-4">
          <div
            className={`flex items-center justify-center rounded-2xl bg-gradient-to-br from-[#5e17eb] to-[#5ce1e6] shadow-xl shadow-[#5e17eb]/30 ${
              compact ? 'mb-3 h-11 w-11' : 'mb-5 h-16 w-16'
            }`}
          >
            <Sparkles className={compact ? 'h-6 w-6 text-white' : 'h-8 w-8 text-white'} />
          </div>
          <h2 className={`font-bold text-foreground ${compact ? 'text-lg' : 'text-2xl'}`}>
            {t('emptyTitle', { moduleName })}
          </h2>
          <p className={`text-muted-foreground mt-2 max-w-md ${compact ? 'text-xs' : 'text-[15px]'}`}>
            {t('emptySubtitle')}
          </p>
        </div>
      ) : (
        <div
          ref={listRef}
          onScroll={handleListScroll}
          role="log"
          aria-live="polite"
          aria-atomic="false"
          className="flex-1 min-h-0 overflow-y-auto space-y-4 w-full px-4 py-4 scrollbar scrollbar-w-2 scrollbar-thumb-rounded-full scrollbar-track-rounded-full scrollbar-thumb-border">
          {thread.messages.map((msg, idx) => (
            <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`rounded-lg px-4 py-3 ${
                  msg.role === 'user'
                    ? 'dynamic-user-message-color max-w-[80%]'
                    : 'dynamic-agent-message-color w-full'
                }`}
              >
                {msg.isThinking ? (
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <div className="flex space-x-1">
                      <div className="w-1.5 h-1.5 rounded-full bg-current animate-bounce"></div>
                      <div className="w-1.5 h-1.5 rounded-full bg-current animate-bounce [animation-delay:0.15s]"></div>
                      <div className="w-1.5 h-1.5 rounded-full bg-current animate-bounce [animation-delay:0.3s]"></div>
                    </div>
                    <span className="text-sm">{t('thinking')}</span>
                  </div>
                ) : msg.role === 'user' ? (
                  <div className="whitespace-pre-wrap w-full break-words text-sm">{msg.content}</div>
                ) : tts.speakingKey === `msg-${idx}` ? (
                  /* While reading: karaoke plain text with the spoken word lit up. */
                  <ReadingText text={tts.spokenText} charIndex={tts.charIndex} />
                ) : (
                  <div className="prose prose-sm dark:prose-invert max-w-none">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm, remarkMath]}
                      rehypePlugins={[rehypeKatex, rehypeHighlight]}
                    >
                      {msg.content}
                    </ReactMarkdown>
                  </div>
                )}

                {msg.role === 'assistant' && !msg.isThinking && msg.content && (tts.supported || onOpenLearningSettings) && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {/* Read-aloud (TTS) — a bright gradient pill so it's easy to spot. */}
                    {tts.supported && (() => {
                      const speaking = tts.speakingKey === `msg-${idx}`;
                      return (
                        <button
                          type="button"
                          onClick={() => tts.speak(`msg-${idx}`, msg.content)}
                          aria-pressed={speaking}
                          aria-label={speaking ? t('stopReading') : t('readAloud')}
                          title={speaking ? t('stopReading') : t('readAloud')}
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-white transition-all bg-gradient-to-r from-[#5e17eb] to-[#5ce1e6] shadow-md shadow-[#5e17eb]/30 hover:-translate-y-px hover:shadow-lg hover:shadow-[#5e17eb]/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5ce1e6] focus-visible:ring-offset-1 ${
                            speaking ? 'ring-2 ring-[#5ce1e6] ring-offset-1 animate-pulse' : ''
                          }`}
                        >
                          {speaking ? (
                            <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {speaking ? t('stopReading') : t('readAloud')}
                        </button>
                      );
                    })()}

                    {/* "Seu jeito de aprender" — opens the opt-in setting. Quieter than
                        the TTS pill; shows a check once the student has it on. */}
                    {onOpenLearningSettings && (
                      <button
                        type="button"
                        onClick={onOpenLearningSettings}
                        aria-label={learningActive ? t('adaptAnswersActiveTitle') : t('adaptAnswersTitle')}
                        title={learningActive ? t('adaptAnswersActiveTitle') : t('adaptAnswersTitle')}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5e17eb] focus-visible:ring-offset-1 ${
                          learningActive
                            ? 'border-[#5e17eb]/40 bg-[#5e17eb]/10 text-[#5e17eb] dark:text-[#c4b5fd]'
                            : 'border-[#5e17eb]/25 bg-background/60 text-[#5e17eb] hover:bg-[#5e17eb]/10 dark:text-[#c4b5fd]'
                        }`}
                      >
                        {learningActive ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {t('adaptAnswers')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {isLoading && !streaming && (
            <div className="flex justify-start">
              <div className="max-w-[80%] rounded-lg px-4 py-3 bg-muted">
                <div className="flex space-x-2">
                  <div className="w-2 h-2 rounded-full bg-gray-400 animate-bounce"></div>
                  <div className="w-2 h-2 rounded-full bg-gray-400 animate-bounce [animation-delay:0.15s]"></div>
                  <div className="w-2 h-2 rounded-full bg-gray-400 animate-bounce [animation-delay:0.3s]"></div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <div className={`w-full sm:max-w-4xl mx-auto ${compact ? 'px-2 pb-2 pt-1' : 'px-4 pb-4 pt-2'}`}>
        <form onSubmit={handleSend} className="w-full">
          <Textarea
            ref={textareaRef}
            value={input}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            placeholder={t('inputPlaceholder')}
            aria-label={t('inputPlaceholder')}
            className={`w-full resize-none overflow-y-auto !text-base placeholder:text-base max-h-40 scrollbar scrollbar-w-2 scrollbar-thumb-rounded-full scrollbar-track-rounded-full scrollbar-thumb-border ${
              compact ? 'min-h-11' : 'min-h-16'
            }`}
          />
          <div className={`flex flex-row items-center justify-between w-full ${compact ? 'mt-1.5' : 'mt-3'}`}>
            {stt.supported ? (
              <button
                type="button"
                onClick={toggleDictation}
                aria-pressed={stt.listening}
                aria-label={stt.listening ? t('voiceStop') : t('voiceInput')}
                title={stt.listening ? t('voiceStop') : t('voiceInput')}
                className={`inline-flex items-center justify-center rounded-full border transition-colors ${
                  compact ? 'h-8 w-8' : 'h-10 w-10'
                } ${
                  stt.listening
                    ? 'border-red-500/60 bg-red-500/10 text-red-500 animate-pulse'
                    : 'border-border text-muted-foreground hover:text-foreground hover:border-muted-foreground/40'
                }`}
              >
                {stt.listening ? <Square className="h-4 w-4 fill-current" aria-hidden="true" /> : <Mic className={compact ? 'h-4 w-4' : 'h-5 w-5'} aria-hidden="true" />}
              </button>
            ) : (
              <span />
            )}
            <Button
              type="submit"
              disabled={isLoading || !input.trim()}
              size={compact ? 'sm' : 'default'}
              className="dynamic-button-color max-w-40 rounded-full flex gap-2 items-center"
            >
              {tCommon('send')}
              <SendHorizontal />
            </Button>
          </div>
          {(stt.listening || voiceError) && (
            <p
              className={`mt-1.5 text-xs ${voiceError ? 'text-destructive' : 'text-muted-foreground'}`}
              role={voiceError ? 'alert' : 'status'}
              aria-live={voiceError ? 'assertive' : 'polite'}
            >
              {voiceError || t('listening')}
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
