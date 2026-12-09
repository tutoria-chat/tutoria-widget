/**
 * The student's contestations of one attempt with the professor's replies,
 * read from the appeals endpoint. Used when the professor reopened the
 * correction (the grade is hidden, so ResultView can't load it) but the
 * replies must still reach the student. Read-only: no new appeals here.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Info, Loader2 } from 'lucide-react';
import { apiClient, ExamApiError, type ExamAttemptAppeals } from '../../lib/api-client';
import { useTranslations } from '../../i18n';
import { AppealList } from './ResultView';

interface AppealsViewProps {
  moduleToken: string;
  moduleId: number | undefined;
  attemptId: number;
  /** Shown in the header while the appeals load. */
  examTitle: string;
  onBack: () => void;
  onSessionExpired: () => void;
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ExamAttemptAppeals }
  | { kind: 'error'; message: string; retry: boolean };

export default function AppealsView({
  moduleToken,
  moduleId,
  attemptId,
  examTitle,
  onBack,
  onSessionExpired,
}: AppealsViewProps) {
  const t = useTranslations('provas');
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const data = await apiClient.getExamAttemptAppeals(moduleToken, moduleId, attemptId);
      setState({ kind: 'ready', data });
    } catch (err) {
      if (err instanceof ExamApiError) {
        if (err.code === 'SESSION_EXPIRED') {
          onSessionExpired();
          return;
        }
        if (err.code === 'staff_preview') {
          setState({ kind: 'error', message: t('appeals.staffOnly'), retry: false });
          return;
        }
        if (err.status === 404) {
          setState({ kind: 'error', message: t('appeals.unavailable'), retry: false });
          return;
        }
        if (err.code === 'network') {
          setState({ kind: 'error', message: t('offline'), retry: true });
          return;
        }
      }
      setState({ kind: 'error', message: t('appeals.loadError'), retry: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleToken, moduleId, attemptId]);

  useEffect(() => {
    void load();
  }, [load]);

  const data = state.kind === 'ready' ? state.data : null;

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

        <p className="text-xs font-semibold uppercase tracking-wide text-primary">{t('appeals.title')}</p>
        <h2 className="mt-0.5 break-words text-xl font-bold">{data?.exam_title || examTitle}</h2>
        {data && <p className="mt-0.5 text-xs text-muted-foreground">{t('result.attempt', { n: data.attempt_number })}</p>}

        {state.kind === 'loading' && (
          <div className="mt-16 text-center" role="status">
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-primary" aria-hidden="true" />
            <p className="mt-3 text-sm text-muted-foreground">{t('appeals.loading')}</p>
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
            {!data.released && (
              <p className="mt-4 flex items-start gap-1.5 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">
                <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t('appeals.reopened')}</span>
              </p>
            )}

            <section aria-labelledby="appeals-list" className="mt-3 rounded-xl border border-border bg-card p-4">
              <h3 id="appeals-list" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('result.appeal.heading')}
              </h3>
              <AppealList appeals={data.appeals} />
            </section>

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
