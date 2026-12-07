/**
 * The exam itself. Takes over the whole widget while an attempt is running
 * (the Shell hides navigation). One question at a time with a navigator,
 * server-synced countdown with auto-submit at 0:00, autosave (multiple choice
 * at once, text debounced 1 s, retried until the network is back) and the
 * always-on integrity signals.
 *
 * Staff preview (`payload.preview`): same layout, read-only, nothing is sent.
 *
 * The exam token lasts 4 h but a time limit can reach 10 h: on 401
 * pin_required the PIN dialog opens over the exam, and with the new token
 * the queued saves/events (and a pending submit) are retried — same attempt,
 * same nonce, typed text kept.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock,
  CloudOff,
  Eye,
  Loader2,
  Maximize2,
  Send,
  ShieldCheck,
  Check,
} from 'lucide-react';
import { apiClient, ExamApiError, type ExamAttemptPayload } from '../../lib/api-client';
import { useTranslations } from '../../i18n';
import { useIntegrity, type EventsResponse } from './useIntegrity';
import {
  exitExamFullscreen,
  fullscreenSupported,
  isFullscreen,
  requestExamFullscreen,
  type FullscreenResult,
} from './fullscreen';
import { formatClock } from './format';
import PinDialog from './PinDialog';

/** An answer not yet confirmed by the server. */
export interface AnswerDraft {
  selected_option_index?: number | null;
  text?: string | null;
}

type SaveState = 'saving' | 'saved' | 'error';
type Answer = { selected: number | null; text: string };

const TEXT_DEBOUNCE_MS = 1000;
const TEXT_MAX = 20000;
const FIVE_MIN = 5 * 60 * 1000;
const ONE_MIN = 60 * 1000;

interface ExamViewProps {
  moduleToken: string;
  moduleId: number | undefined;
  examToken: string | null;
  payload: ExamAttemptPayload;
  /** server_time − client time, measured when the payload arrived. */
  serverOffsetMs: number;
  fullscreenResult: FullscreenResult;
  /** 'unavailable' = the exam was hidden/deleted meanwhile (404). */
  onFinished: (kind: 'submitted' | 'expired' | 'unavailable') => void;
  onSessionMoved: () => void;
  /** Leave without submitting (preview, or giving up on the PIN re-entry). */
  onExit: () => void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function ExamView({
  moduleToken,
  moduleId,
  examToken,
  payload,
  serverOffsetMs,
  fullscreenResult,
  onFinished,
  onSessionMoved,
  onExit,
}: ExamViewProps) {
  const t = useTranslations('provas');

  const attemptId = payload.attempt_id;
  const nonce = payload.session_nonce;
  const preview = payload.preview || attemptId == null || !nonce;
  const live = !preview && !!examToken;

  const questions = useMemo(
    () => [...payload.questions].sort((a, b) => a.number - b.number),
    [payload.questions],
  );

  // ── answers ────────────────────────────────────────────────────────────────
  const initialAnswers = useMemo(() => {
    const map: Record<number, Answer> = {};
    for (const q of questions) {
      map[q.id] = { selected: q.answer?.selected_option_index ?? null, text: q.answer?.text ?? '' };
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [answers, setAnswers] = useState<Record<number, Answer>>(initialAnswers);
  const answersRef = useRef(answers);
  const [index, setIndex] = useState(0);

  // ── clock (server offset) ─────────────────────────────────────────────────
  const offsetRef = useRef(serverOffsetMs);
  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);
  const deadlineMs = useMemo(() => {
    if (payload.deadline_at) {
      const d = Date.parse(payload.deadline_at);
      if (Number.isFinite(d)) return d;
    }
    if (typeof payload.remaining_seconds === 'number') return serverNow() + payload.remaining_seconds * 1000;
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [remainingMs, setRemainingMs] = useState<number | null>(() =>
    deadlineMs === null ? null : Math.max(0, deadlineMs - serverNow()),
  );
  const warnedRef = useRef({
    five: remainingMs !== null && remainingMs <= FIVE_MIN,
    one: remainingMs !== null && remainingMs <= ONE_MIN,
  });
  const [warning, setWarning] = useState<string | null>(null);

  /** Re-sync the offset when the server reports a different remaining time. */
  const resync = useCallback(
    (remainingSeconds: number | null | undefined) => {
      if (deadlineMs === null || typeof remainingSeconds !== 'number') return;
      const expected = deadlineMs - serverNow();
      if (Math.abs(expected - remainingSeconds * 1000) > 3000) {
        offsetRef.current = deadlineMs - remainingSeconds * 1000 - Date.now();
      }
    },
    [deadlineMs, serverNow],
  );

  // ── lifecycle flags ───────────────────────────────────────────────────────
  const doneRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [rejectedError, setRejectedError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // ── exam token (renewed in place when the server asks for the PIN) ────────
  const tokenRef = useRef(examToken);
  const [pinNeeded, setPinNeeded] = useState(false);
  const pinNeededRef = useRef(false);
  /** A manual submit interrupted by pin_required resumes after the PIN. */
  const pendingSubmitRef = useRef(false);
  const requirePin = () => {
    if (pinNeededRef.current || doneRef.current) return;
    pinNeededRef.current = true;
    setPinNeeded(true);
    setConfirmOpen(false);
  };

  // ── autosave queue ────────────────────────────────────────────────────────
  const pendingRef = useRef(new Map<number, AnswerDraft>());
  const timersRef = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const inflightRef = useRef(new Set<number>());
  const retriesRef = useRef(new Map<number, number>());
  const [saveState, setSaveState] = useState<Record<number, SaveState>>({});
  const setQState = (qid: number, state: SaveState) => setSaveState((prev) => ({ ...prev, [qid]: state }));

  const clearTimers = () => {
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
  };

  const finish = (kind: 'submitted' | 'expired' | 'unavailable') => {
    if (doneRef.current) return;
    doneRef.current = true;
    clearTimers();
    integrity.stop();
    exitExamFullscreen();
    onFinished(kind);
  };

  const moved = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    clearTimers();
    integrity.stop();
    exitExamFullscreen();
    onSessionMoved();
  };

  const leave = () => {
    if (!doneRef.current) {
      doneRef.current = true;
      clearTimers();
      integrity.stop();
    }
    exitExamFullscreen();
    onExit();
  };

  /** Handles errors that end or pause the attempt. Returns true when handled. */
  const handleFatal = (err: unknown): boolean => {
    if (!(err instanceof ExamApiError)) return false;
    // attempt_closed is checked server-side before session_moved.
    if (err.code === 'attempt_closed') {
      finish('expired');
      return true;
    }
    if (err.code === 'session_moved') {
      moved();
      return true;
    }
    if (err.code === 'staff_preview') return true;
    if (err.code === 'pin_required' || (err.status === 401 && (err.code === null || err.code === 'SESSION_EXPIRED'))) {
      requirePin();
      return true;
    }
    // Hidden/deleted exam (404 everywhere) or access gone.
    if (err.status === 404 || err.code === 'exams_not_contracted') {
      finish('unavailable');
      return true;
    }
    return false;
  };

  const isTransient = (err: unknown) =>
    !(err instanceof ExamApiError) || err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;

  const schedule = (qid: number, delay: number) => {
    const existing = timersRef.current.get(qid);
    if (existing) clearTimeout(existing);
    timersRef.current.set(
      qid,
      setTimeout(() => {
        timersRef.current.delete(qid);
        void sendOne(qid);
      }, delay),
    );
  };

  const queueSave = (qid: number, draft: AnswerDraft, delay: number) => {
    if (!live || doneRef.current) return;
    pendingRef.current.set(qid, draft);
    retriesRef.current.delete(qid);
    setQState(qid, 'saving');
    schedule(qid, delay);
  };

  async function sendOne(qid: number): Promise<boolean> {
    const token = tokenRef.current;
    if (!live || doneRef.current || attemptId == null || !nonce || !token) return false;
    if (pinNeededRef.current) return false; // retried after the PIN
    if (inflightRef.current.has(qid)) {
      schedule(qid, 300);
      return false;
    }
    const draft = pendingRef.current.get(qid);
    if (!draft) return true;
    pendingRef.current.delete(qid);
    inflightRef.current.add(qid);
    try {
      const res = await apiClient.saveExamAnswer(moduleToken, moduleId, token, attemptId, qid, {
        session_nonce: nonce,
        ...draft,
      });
      retriesRef.current.delete(qid);
      resync(res.remaining_seconds);
      if (!pendingRef.current.has(qid)) setQState(qid, 'saved');
      return true;
    } catch (err) {
      // Keep the answer unless the student typed something newer meanwhile.
      if (!pendingRef.current.has(qid)) pendingRef.current.set(qid, draft);
      if (handleFatal(err)) return false;
      setQState(qid, 'error');
      if (isTransient(err)) {
        const n = (retriesRef.current.get(qid) ?? 0) + 1;
        retriesRef.current.set(qid, n);
        schedule(qid, Math.min(15000, 1000 * 2 ** n));
      } else {
        setRejectedError(t('saveRejected'));
      }
      return false;
    } finally {
      inflightRef.current.delete(qid);
    }
  }

  /** Send everything still pending (before submit). True when all saved. */
  const flushAll = async (): Promise<boolean> => {
    clearTimers();
    const started = Date.now();
    while (inflightRef.current.size > 0 && Date.now() - started < 10000) await sleep(100);
    let ok = true;
    for (const qid of [...pendingRef.current.keys()]) {
      if (doneRef.current) return false;
      if (!(await sendOne(qid))) ok = false;
    }
    return ok && pendingRef.current.size === 0;
  };

  // ── integrity signals ─────────────────────────────────────────────────────
  const integrity = useIntegrity({
    enabled: live,
    paused: pinNeeded,
    send: (events, keepalive) =>
      apiClient.sendExamEvents(
        moduleToken,
        moduleId,
        tokenRef.current || '',
        attemptId ?? 0,
        { session_nonce: nonce || '', events },
        keepalive,
      ),
    now: serverNow,
    fullscreenResult,
    onResponse: (res: EventsResponse) => {
      resync(res.remaining_seconds);
      if (res.status && res.status !== 'in_progress') finish(res.status === 'submitted' ? 'submitted' : 'expired');
    },
    onError: (err) => {
      handleFatal(err);
    },
  });

  // ── submit ────────────────────────────────────────────────────────────────
  const submit = async (auto: boolean) => {
    if (!live || doneRef.current || submittingRef.current || pinNeededRef.current) return;
    if (attemptId == null || !nonce || !tokenRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const saved = await flushAll();
      if (doneRef.current) return;
      if (pinNeededRef.current) {
        pendingSubmitRef.current = !auto; // auto-submit re-fires from the countdown
        return;
      }
      if (!saved && !auto) {
        setSubmitError(t('submitSaveFailed'));
        return;
      }
      await integrity.flush();
      if (doneRef.current) return;
      try {
        // Idempotent; may report "expired" when the deadline already passed.
        const res = await apiClient.submitExam(moduleToken, moduleId, tokenRef.current || '', attemptId, nonce);
        finish(res?.status === 'expired' ? 'expired' : 'submitted');
      } catch (err) {
        if (handleFatal(err)) {
          if (pinNeededRef.current) pendingSubmitRef.current = !auto;
          return;
        }
        if (auto) {
          // At the deadline the server finalizes the attempt by itself.
          finish('expired');
          return;
        }
        setSubmitError(t('submitFailed'));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  /** New exam token: retry everything that waited for it. */
  const onPinRenewed = (token: string) => {
    tokenRef.current = token;
    pinNeededRef.current = false;
    setPinNeeded(false);
    for (const qid of pendingRef.current.keys()) schedule(qid, 0);
    void integrity.flush();
    if (pendingSubmitRef.current) {
      pendingSubmitRef.current = false;
      void submitRef.current(false);
    }
  };

  // ── countdown ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (deadlineMs === null) return;
    const tick = () => {
      const left = Math.max(0, deadlineMs - serverNow());
      setRemainingMs(left);
      if (!live || doneRef.current || pinNeededRef.current) return;
      if (!warnedRef.current.five && left <= FIVE_MIN) {
        warnedRef.current.five = true;
        setWarning(t('warnFive'));
      }
      if (!warnedRef.current.one && left <= ONE_MIN) {
        warnedRef.current.one = true;
        warnedRef.current.five = true;
        setWarning(t('warnOne'));
      }
      if (left <= 0) {
        setConfirmOpen(false);
        void submitRef.current(true);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadlineMs, serverNow, live, t]);

  useEffect(() => {
    if (!warning) return;
    const timer = setTimeout(() => setWarning(null), 10000);
    return () => clearTimeout(timer);
  }, [warning]);

  // ── fullscreen button ─────────────────────────────────────────────────────
  const [fs, setFs] = useState(isFullscreen());
  useEffect(() => {
    const onChange = () => setFs(isFullscreen());
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      document.removeEventListener('webkitfullscreenchange', onChange);
    };
  }, []);
  const canFullscreen = live && fullscreenSupported() && !fs;

  // Stop timers if the view unmounts for any other reason.
  useEffect(
    () => () => {
      clearTimers();
    },
    [],
  );

  // ── answer handlers ───────────────────────────────────────────────────────
  const updateAnswer = (qid: number, patch: Partial<Answer>) => {
    const next = { ...answersRef.current, [qid]: { ...answersRef.current[qid], ...patch } };
    answersRef.current = next;
    setAnswers(next);
  };

  const selectOption = (qid: number, originalIndex: number) => {
    if (!live || doneRef.current) return;
    updateAnswer(qid, { selected: originalIndex });
    queueSave(qid, { selected_option_index: originalIndex }, 0);
  };

  const changeText = (qid: number, e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (!live || doneRef.current) return;
    const next = e.target.value.slice(0, TEXT_MAX);
    const prev = answersRef.current[qid]?.text ?? '';
    integrity.noteInput(qid, prev.length, next.length, (e.nativeEvent as InputEvent).inputType);
    updateAnswer(qid, { text: next });
    queueSave(qid, { text: next }, TEXT_DEBOUNCE_MS);
  };

  const isAnswered = (qid: number) => {
    const a = answers[qid];
    if (!a) return false;
    return a.selected !== null || a.text.trim().length > 0;
  };
  const unanswered = questions.filter((q) => !isAnswered(q.id)).map((q) => q.number);

  // ── render ────────────────────────────────────────────────────────────────
  const states = Object.values(saveState);
  const saveLabel = states.includes('error')
    ? { text: t('saveOffline'), icon: <CloudOff className="h-3.5 w-3.5" />, cls: 'text-destructive' }
    : states.includes('saving')
      ? { text: t('saving'), icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />, cls: 'text-muted-foreground' }
      : states.includes('saved')
        ? { text: t('saved'), icon: <Check className="h-3.5 w-3.5" />, cls: 'text-muted-foreground' }
        : null;

  const q = questions[index];
  const low = remainingMs !== null && remainingMs <= FIVE_MIN;

  return (
    <div className="relative flex h-full flex-col bg-background text-foreground" data-exam-root>
      {/* Header: title, integrity badge, save status, countdown */}
      <header className="flex items-center gap-2 border-b border-border/60 px-3 py-2 sm:gap-3 sm:px-5 sm:py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold sm:text-base">{payload.exam.title}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {live && (
              <span
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300"
                title={t('integrityBadgeHint')}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {t('integrityBadge')}
              </span>
            )}
            {preview && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                <Eye className="h-3.5 w-3.5" />
                {t('previewBadge')}
              </span>
            )}
            {saveLabel && (
              <span className={`inline-flex items-center gap-1 ${saveLabel.cls}`} role="status" aria-live="polite">
                {saveLabel.icon}
                {saveLabel.text}
              </span>
            )}
          </div>
        </div>
        {remainingMs !== null && (
          <div
            className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 font-semibold tabular-nums ${
              low ? 'bg-destructive/10 text-destructive' : 'bg-muted text-foreground'
            }`}
            aria-label={t('timeLeftLabel', { time: formatClock(remainingMs) })}
            role="timer"
          >
            <Clock className="h-4 w-4" />
            <span className="text-sm sm:text-base">{formatClock(remainingMs)}</span>
          </div>
        )}
        {canFullscreen && (
          <button
            type="button"
            onClick={() => void requestExamFullscreen()}
            className="shrink-0 rounded-lg border border-border p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t('fullscreen')}
            aria-label={t('fullscreen')}
          >
            <Maximize2 className="h-4 w-4" />
          </button>
        )}
      </header>

      {preview && (
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200 sm:px-5">
          {t('previewBanner')}
        </div>
      )}
      {warning && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/15 px-3 py-2 text-sm font-medium text-amber-800 dark:text-amber-200 sm:px-5"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {warning}
        </div>
      )}
      {rejectedError && (
        <div role="alert" className="border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive sm:px-5">
          {rejectedError}
        </div>
      )}

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl p-3 sm:p-6">
          {/* Navigator */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-muted-foreground">
              {t('questionOf', { n: q ? q.number : 0, total: questions.length })}
            </p>
          </div>
          <nav className="mb-4 flex flex-wrap gap-1.5" aria-label={t('navigatorLabel')}>
            {questions.map((item, i) => {
              const answered = isAnswered(item.id);
              const current = i === index;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-current={current ? 'step' : undefined}
                  aria-label={t(answered ? 'dotAnswered' : 'dotUnanswered', { n: item.number })}
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-semibold transition-colors ${
                    answered ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/70'
                  } ${current ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''}`}
                >
                  {item.number}
                </button>
              );
            })}
          </nav>

          {q && (
            <section
              key={q.id}
              data-question-id={q.id}
              className="rounded-xl border border-border bg-card p-4 sm:p-5"
              aria-labelledby={`exam-q-${q.id}`}
            >
              <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="font-semibold uppercase tracking-wide text-primary">
                  {t('questionN', { n: q.number })}
                </span>
                <span>{t('points', { points: formatPoints(q.points) })}</span>
              </div>
              <p
                id={`exam-q-${q.id}`}
                className="select-none whitespace-pre-wrap text-sm leading-relaxed sm:text-[15px]"
                draggable={false}
              >
                {q.text}
              </p>

              {q.type === 'multiple_choice' && q.options && (
                <div className="mt-4 space-y-2" role="radiogroup" aria-labelledby={`exam-q-${q.id}`}>
                  {q.options.map((opt, displayIdx) => {
                    const checked = answers[q.id]?.selected === opt.index;
                    return (
                      <label
                        key={opt.index}
                        className={`flex cursor-pointer select-none items-start gap-2.5 rounded-lg border p-2.5 text-sm transition-colors ${
                          checked ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'
                        } ${!live ? 'cursor-default' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`exam-q-${q.id}`}
                          className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                          checked={checked}
                          disabled={!live}
                          onChange={() => selectOption(q.id, opt.index)}
                        />
                        <span className="font-semibold text-muted-foreground">
                          {String.fromCharCode(65 + displayIdx)})
                        </span>
                        <span className="flex-1 whitespace-pre-wrap">{opt.text}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {q.type === 'open' && (
                <div className="mt-4">
                  <label htmlFor={`exam-a-${q.id}`} className="sr-only">
                    {t('answerLabel')}
                  </label>
                  <textarea
                    id={`exam-a-${q.id}`}
                    value={answers[q.id]?.text ?? ''}
                    onChange={(e) => changeText(q.id, e)}
                    readOnly={!live}
                    maxLength={TEXT_MAX}
                    rows={8}
                    placeholder={live ? t('answerPlaceholder') : ''}
                    className="min-h-40 w-full resize-y rounded-lg border border-border bg-background p-3 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                  <p className="mt-1 text-right text-[11px] text-muted-foreground">
                    {(answers[q.id]?.text ?? '').length.toLocaleString()} / {TEXT_MAX.toLocaleString()}
                  </p>
                </div>
              )}
            </section>
          )}

          {submitError && (
            <p role="alert" className="mt-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
              {submitError}
            </p>
          )}
        </div>
      </div>

      {/* Footer: prev / next / submit */}
      <footer className="flex items-center gap-2 border-t border-border/60 px-3 py-2 sm:px-5 sm:py-3">
        <button
          type="button"
          onClick={() => setIndex((i) => Math.max(0, i - 1))}
          disabled={index === 0}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" />
          <span className="max-sm:sr-only">{t('previous')}</span>
        </button>
        <button
          type="button"
          onClick={() => setIndex((i) => Math.min(questions.length - 1, i + 1))}
          disabled={index >= questions.length - 1}
          className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-40"
        >
          <span className="max-sm:sr-only">{t('next')}</span>
          <ChevronRight className="h-4 w-4" />
        </button>
        <div className="flex-1" />
        {live ? (
          <button
            type="button"
            onClick={() => {
              setSubmitError(null);
              setConfirmOpen(true);
            }}
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {t('submit')}
          </button>
        ) : (
          <button
            type="button"
            onClick={onExit}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            {t('exitPreview')}
          </button>
        )}
      </footer>

      {/* Submit confirmation */}
      {confirmOpen && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="exam-confirm-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-card p-5 text-card-foreground shadow-xl">
            <h2 id="exam-confirm-title" className="text-lg font-semibold">
              {t('confirmTitle')}
            </h2>
            {unanswered.length > 0 ? (
              <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">
                {t(unanswered.length === 1 ? 'confirmUnansweredOne' : 'confirmUnanswered', {
                  list: unanswered.join(', '),
                })}
              </p>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">{t('confirmAllAnswered')}</p>
            )}
            <p className="mt-2 text-sm text-muted-foreground">{t('confirmFinal')}</p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted"
                autoFocus
              >
                {t('confirmBack')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmOpen(false);
                  void submit(false);
                }}
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                <Send className="h-4 w-4" />
                {t('confirmSend')}
              </button>
            </div>
          </div>
        </div>
      )}

      {pinNeeded && (
        <PinDialog
          moduleToken={moduleToken}
          moduleId={moduleId}
          examId={payload.exam.id}
          examTitle={payload.exam.title}
          reason="reauth"
          onSuccess={onPinRenewed}
          onCancel={leave}
        />
      )}

      {submitting && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-background/80" role="status">
          <Loader2 className="h-7 w-7 animate-spin text-primary" />
          <p className="text-sm font-medium">{t('submitting')}</p>
        </div>
      )}
    </div>
  );
}

function formatPoints(points: number): string {
  return Number(points).toLocaleString(undefined, { maximumFractionDigits: 2 });
}
