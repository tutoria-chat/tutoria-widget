/**
 * Released correction of one of the student's own attempts: total grade, the
 * teacher's general comment, then each question with the student's answer,
 * points earned and the teacher's comment. No PIN, no takeover. The API never
 * sends the answer key, so none is shown.
 *
 * The student can contest the correction (as a whole or one question): an
 * inline form posts the appeal, and the appeals with the professor's replies
 * are listed (general ones at the top, per-question ones under the question).
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Info, Loader2, MessageSquareText, Scale } from 'lucide-react';
import { apiClient, ExamApiError, type ExamAttemptResult, type ExamGradeAppeal } from '../../lib/api-client';
import { useI18n, useTranslations } from '../../i18n';
import { formatDateParts, formatScore } from './format';

interface ResultViewProps {
  moduleToken: string;
  moduleId: number | undefined;
  attemptId: number;
  /** Shown in the header while the result loads. */
  examTitle: string;
  onBack: () => void;
  onSessionExpired: () => void;
}

/** Max characters of an appeal message (server enforces the same). */
const APPEAL_MAX_CHARS = 2000;
/** Max appeals awaiting a reply per attempt (server answers 409 too_many_appeals past it). */
const MAX_OPEN_APPEALS = 3;

/** Which appeal form is open: the general one or a question's (by position). */
type AppealTarget = 'general' | number;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ExamAttemptResult }
  | { kind: 'error'; message: string; retry: boolean };

export default function ResultView({
  moduleToken,
  moduleId,
  attemptId,
  examTitle,
  onBack,
  onSessionExpired,
}: ResultViewProps) {
  const t = useTranslations('provas');
  const { locale } = useI18n();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [openForm, setOpenForm] = useState<AppealTarget | null>(null);
  const [justSent, setJustSent] = useState<AppealTarget | null>(null);
  /** Trigger buttons, to give focus back when a form closes. */
  const triggerRefs = useRef(new Map<AppealTarget, HTMLButtonElement>());

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const data = await apiClient.getExamAttemptResult(moduleToken, moduleId, attemptId);
      setState({ kind: 'ready', data });
    } catch (err) {
      if (err instanceof ExamApiError) {
        if (err.code === 'SESSION_EXPIRED') {
          onSessionExpired();
          return;
        }
        if (err.code === 'staff_preview') {
          setState({ kind: 'error', message: t('result.staffOnly'), retry: false });
          return;
        }
        if (err.status === 404) {
          setState({ kind: 'error', message: t('result.unavailable'), retry: false });
          return;
        }
        if (err.code === 'network') {
          setState({ kind: 'error', message: t('offline'), retry: true });
          return;
        }
      }
      setState({ kind: 'error', message: t('result.loadError'), retry: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleToken, moduleId, attemptId]);

  useEffect(() => {
    void load();
  }, [load]);

  const num = (v: number) => formatScore(v, locale);
  const data = state.kind === 'ready' ? state.data : null;
  const released = data?.released_at ? formatDateParts(data.released_at, locale) : null;
  const questions = data ? [...data.questions].sort((a, b) => a.position - b.position) : [];
  const appeals = data?.appeals ?? [];
  const generalAppeals = appeals.filter((a) => a.question_position == null);
  const limitReached = appeals.filter((a) => a.status === 'open').length >= MAX_OPEN_APPEALS;

  const openAppealForm = (target: AppealTarget) => {
    setJustSent(null);
    setOpenForm(target);
  };

  const closeAppealForm = (target: AppealTarget) => {
    setOpenForm(null);
    // Back to the button that opened it (it re-renders once the form is gone).
    requestAnimationFrame(() => triggerRefs.current.get(target)?.focus());
  };

  const onAppealSent = (target: AppealTarget, appeal: ExamGradeAppeal) => {
    setState((prev) =>
      prev.kind === 'ready'
        ? { kind: 'ready', data: { ...prev.data, appeals: [...(prev.data.appeals ?? []), appeal] } }
        : prev,
    );
    setOpenForm(null);
    setJustSent(target);
  };

  const setTriggerRef = (target: AppealTarget) => (el: HTMLButtonElement | null) => {
    if (el) triggerRefs.current.set(target, el);
    else triggerRefs.current.delete(target);
  };

  const renderAppealArea = (target: AppealTarget) => {
    if (openForm === target) {
      return (
        <AppealForm
          moduleToken={moduleToken}
          moduleId={moduleId}
          attemptId={attemptId}
          questionPosition={target === 'general' ? null : target}
          onCancel={() => closeAppealForm(target)}
          onSent={(appeal) => onAppealSent(target, appeal)}
          onSessionExpired={onSessionExpired}
        />
      );
    }
    return (
      <>
        {justSent === target && <SentNote text={t('result.appeal.sent')} />}
        {limitReached ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t('result.appeal.tooMany', { max: MAX_OPEN_APPEALS })}
          </p>
        ) : target === 'general' ? (
          <button
            ref={setTriggerRef(target)}
            type="button"
            onClick={() => openAppealForm(target)}
            className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-border px-4 py-2 text-sm font-medium hover:bg-muted sm:w-auto"
          >
            <Scale className="h-4 w-4" aria-hidden="true" />
            {t('result.appeal.contestGeneral')}
          </button>
        ) : (
          <button
            ref={setTriggerRef(target)}
            type="button"
            onClick={() => openAppealForm(target)}
            aria-label={t('result.appeal.contestQuestionAria', { n: target })}
            className="mt-2 inline-flex items-center gap-1 rounded text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 dark:text-[#c4b5fd]"
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            {t('result.appeal.contestQuestion')}
          </button>
        )}
      </>
    );
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-2xl">
        <button
          type="button"
          onClick={onBack}
          className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('backToList')}
        </button>

        <p className="text-xs font-semibold uppercase tracking-wide text-primary">{t('result.title')}</p>
        <h2 className="mt-0.5 break-words text-xl font-bold">{data?.exam_title || examTitle}</h2>
        {data && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[
              t('result.attempt', { n: data.attempt_number }),
              released ? t('result.releasedAt', { date: released.date, time: released.time }) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}

        {state.kind === 'loading' && (
          <div className="mt-16 text-center" role="status">
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-primary" aria-hidden="true" />
            <p className="mt-3 text-sm text-muted-foreground">{t('result.loading')}</p>
          </div>
        )}

        {state.kind === 'error' && (
          <div className="mt-16 text-center">
            <p role="alert" className="text-sm text-muted-foreground">
              {state.message}
            </p>
            {state.retry && (
              <button
                type="button"
                onClick={() => void load()}
                className="mt-4 rounded-xl border border-border px-4 py-2 text-sm hover:bg-muted"
              >
                {t('retry')}
              </button>
            )}
          </div>
        )}

        {data && (
          <>
            {/* Total grade */}
            <div className="mt-4 rounded-xl border border-border bg-card p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('result.scoreLabel')}
              </p>
              <p className="mt-1 text-2xl font-bold text-foreground">
                {num(data.score)}
                <span className="text-base font-medium text-muted-foreground">
                  {' '}
                  {t('result.of', { max: num(data.max_score) })}
                </span>
              </p>
              {data.assistant_used && (
                <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{data.assistant_notice?.trim() || t('result.assistantNotice')}</span>
                </p>
              )}
            </div>

            {data.comment?.trim() && (
              <div className="mt-3 rounded-xl border border-primary/20 bg-primary/5 p-4">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary dark:text-[#c4b5fd]">
                  <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('result.generalComment')}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{data.comment}</p>
              </div>
            )}

            {/* Contest the correction as a whole */}
            <section aria-labelledby="result-appeals" className="mt-3 rounded-xl border border-border bg-card p-4">
              <h3
                id="result-appeals"
                className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {t('result.appeal.heading')}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">{t('result.appeal.hint')}</p>
              {generalAppeals.length > 0 && <AppealList appeals={generalAppeals} />}
              {renderAppealArea('general')}
            </section>

            {questions.length > 0 && (
              <>
                <h3 className="mt-6 text-sm font-semibold text-foreground">{t('result.questionsHeading')}</h3>
                <ol className="mt-2 space-y-3">
                  {questions.map((q) => {
                    const rawAnswer = q.your_answer?.option_text ?? q.your_answer?.text ?? '';
                    const answer = rawAnswer.trim() ? rawAnswer : null;
                    const earned = typeof q.earned === 'number' ? q.earned : null;
                    const badge =
                      earned === null
                        ? 'bg-muted text-muted-foreground'
                        : earned >= q.points
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : earned <= 0
                            ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : 'bg-amber-500/10 text-amber-700 dark:text-amber-300';
                    const headingId = `result-q-${q.position}`;
                    const questionAppeals = appeals.filter((a) => a.question_position === q.position);
                    return (
                      <li key={q.position}>
                        <section aria-labelledby={headingId} className="rounded-xl border border-border bg-card p-4">
                          <div className="flex items-center justify-between gap-2">
                            <h4
                              id={headingId}
                              className="text-xs font-semibold uppercase tracking-wide text-primary dark:text-[#c4b5fd]"
                            >
                              {t('questionN', { n: q.position })}
                            </h4>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge}`}>
                              {t('result.earned', {
                                earned: earned === null ? '–' : num(earned),
                                points: num(q.points),
                              })}
                            </span>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{q.text}</p>

                          <div className="mt-3 rounded-lg bg-muted/60 p-3">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                              {t('answerLabel')}
                            </p>
                            {answer !== null ? (
                              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{answer}</p>
                            ) : (
                              <p className="mt-1 text-sm italic text-muted-foreground">{t('result.noAnswer')}</p>
                            )}
                          </div>

                          {q.comment?.trim() && (
                            <div className="mt-2 rounded-lg border border-primary/20 bg-primary/5 p-3">
                              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary dark:text-[#c4b5fd]">
                                <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                                {t('result.questionComment')}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap break-words text-sm">{q.comment}</p>
                            </div>
                          )}

                          {questionAppeals.length > 0 && <AppealList appeals={questionAppeals} />}
                          {renderAppealArea(q.position)}
                        </section>
                      </li>
                    );
                  })}
                </ol>
              </>
            )}

            <button
              type="button"
              onClick={onBack}
              className="mt-6 w-full rounded-xl border border-border px-4 py-2.5 text-sm font-medium hover:bg-muted sm:w-auto"
            >
              {t('backToList')}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** Polite confirmation after an appeal is sent; takes focus so it's read out. */
function SentNote({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role="status"
      className="mt-3 flex items-start gap-1.5 rounded-lg bg-emerald-500/10 p-2.5 text-sm text-emerald-700 outline-none dark:text-emerald-300"
    >
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}

/** The student's appeals, oldest first, each with its status and the professor's reply when present. */
export function AppealList({ appeals }: { appeals: ExamGradeAppeal[] }) {
  const t = useTranslations('provas');
  const { locale } = useI18n();
  const sorted = [...appeals].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);

  return (
    <ul className="mt-3 space-y-2">
      {sorted.map((a) => {
        const sent = formatDateParts(a.created_at, locale);
        const answered = a.status === 'answered';
        const title =
          a.question_position == null
            ? t('result.appeal.general')
            : t('result.appeal.question', { n: a.question_position });
        return (
          <li key={a.id} className="rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  answered
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                }`}
              >
                {answered ? t('result.appeal.statusAnswered') : t('result.appeal.statusOpen')}
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm">{a.message}</p>
            {sent && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t('result.appeal.sentAt', { date: sent.date, time: sent.time })}
              </p>
            )}
            {a.response?.trim() && (
              <div className="mt-2 rounded-lg border border-primary/20 bg-primary/5 p-2.5">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary dark:text-[#c4b5fd]">
                  <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                  {t('result.appeal.response')}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm">{a.response}</p>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

interface AppealFormProps {
  moduleToken: string;
  moduleId: number | undefined;
  attemptId: number;
  /** null = contest the correction as a whole. */
  questionPosition: number | null;
  onCancel: () => void;
  onSent: (appeal: ExamGradeAppeal) => void;
  onSessionExpired: () => void;
}

/** Inline appeal form: textarea (max 2000, counter), send + cancel; locked while sending. */
function AppealForm({
  moduleToken,
  moduleId,
  attemptId,
  questionPosition,
  onCancel,
  onSent,
  onSessionExpired,
}: AppealFormProps) {
  const t = useTranslations('provas');
  const uid = useId();
  const fieldId = `${uid}-message`;
  const counterId = `${uid}-counter`;
  const errorId = `${uid}-error`;
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label =
    questionPosition == null
      ? t('result.appeal.labelGeneral')
      : t('result.appeal.labelQuestion', { n: questionPosition });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    const text = message.trim();
    if (!text) {
      setError(t('result.appeal.empty'));
      return;
    }
    setSending(true);
    setError(null);
    try {
      const appeal = await apiClient.createExamAppeal(moduleToken, moduleId, attemptId, {
        message: text.slice(0, APPEAL_MAX_CHARS),
        ...(questionPosition != null ? { question_position: questionPosition } : {}),
      });
      onSent(appeal);
      return;
    } catch (err) {
      if (err instanceof ExamApiError) {
        if (err.code === 'SESSION_EXPIRED') {
          onSessionExpired();
          return;
        }
        const apiMessage = typeof err.detail?.message === 'string' ? err.detail.message.trim() : '';
        if (err.code === 'network') setError(t('offline'));
        else if (apiMessage) setError(apiMessage);
        else if (err.code === 'too_many_appeals') setError(t('result.appeal.tooMany', { max: MAX_OPEN_APPEALS }));
        else if (err.code === 'staff_preview') setError(t('result.appeal.staffOnly'));
        else setError(t('result.appeal.sendError'));
      } else {
        setError(t('result.appeal.sendError'));
      }
    }
    setSending(false);
  };

  return (
    <form onSubmit={submit} className="mt-3 space-y-2" aria-busy={sending} noValidate>
      <label htmlFor={fieldId} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      <textarea
        id={fieldId}
        value={message}
        onChange={(e) => {
          setMessage(e.target.value.slice(0, APPEAL_MAX_CHARS));
          if (error) setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !sending) {
            e.stopPropagation();
            onCancel();
          }
        }}
        maxLength={APPEAL_MAX_CHARS}
        rows={4}
        disabled={sending}
        autoFocus
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${counterId} ${errorId}` : counterId}
        className="block w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
      />
      <p id={counterId} className="text-right text-[11px] text-muted-foreground">
        {t('result.appeal.counter', { count: message.length, max: APPEAL_MAX_CHARS })}
      </p>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          onClick={onCancel}
          disabled={sending}
          className="rounded-xl border border-border px-4 py-2 text-sm hover:bg-muted disabled:opacity-60"
        >
          {t('result.appeal.cancel')}
        </button>
        <button
          type="submit"
          disabled={sending}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
        >
          {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {sending ? t('result.appeal.sending') : t('result.appeal.send')}
        </button>
      </div>
    </form>
  );
}
