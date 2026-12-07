/**
 * Released correction of one of the student's own attempts: total grade, the
 * teacher's general comment, then each question with the student's answer,
 * points earned and the teacher's comment. No PIN, no takeover. The API never
 * sends the answer key, so none is shown.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Loader2, MessageSquareText } from 'lucide-react';
import { apiClient, ExamApiError, type ExamAttemptResult } from '../../lib/api-client';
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
