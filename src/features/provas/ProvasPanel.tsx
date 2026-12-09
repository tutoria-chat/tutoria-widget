/**
 * "Provas" tab: official graded exams (not the practice quiz bank).
 *
 * Flow: list → PIN → consent ("Estou ciente") → fullscreen request → exam
 * view. While the exam view is up the Shell hides navigation
 * (onExamActiveChange) until the attempt is submitted, expires, or moves to
 * another device. The exam token lives only in this component's state.
 * Staff sessions get a read-only preview (no PIN, no attempt).
 * Released grades open the correction view (no PIN, no takeover). When the
 * professor replied to a contestation, the card says so: the reply opens in the
 * correction view, or in the appeals view while the correction is reopened.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  FileCheck2,
  Loader2,
  MessageSquareText,
  MonitorSmartphone,
  RefreshCw,
} from 'lucide-react';
import {
  apiClient,
  ExamApiError,
  type ExamAttemptPayload,
  type ExamListItem,
  type ExamListResponse,
} from '../../lib/api-client';
import { useApp } from '../../app/AppContext';
import { useI18n, useTranslations } from '../../i18n';
import PinDialog from './PinDialog';
import ConsentScreen from './ConsentScreen';
import ExamView from './ExamView';
import ResultView from './ResultView';
import AppealsView from './AppealsView';
import { exitExamFullscreen, requestExamFullscreen, type FullscreenResult } from './fullscreen';
import { formatClock, formatDateParts, formatScore } from './format';

type Stage =
  | { kind: 'list' }
  | { kind: 'consent'; exam: ExamListItem; examToken: string }
  | {
      kind: 'exam';
      exam: ExamListItem;
      examToken: string | null;
      payload: ExamAttemptPayload;
      offset: number;
      fullscreen: FullscreenResult;
    }
  | { kind: 'done'; variant: 'submitted' | 'expired' | 'moved' | 'unavailable' }
  | { kind: 'result'; exam: ExamListItem; attemptId: number }
  | { kind: 'appeals'; exam: ExamListItem; attemptId: number };

interface ProvasPanelProps {
  /** True while an exam (or staff preview) must take over the whole widget. */
  onExamActiveChange: (active: boolean) => void;
}

export default function ProvasPanel({ onExamActiveChange }: ProvasPanelProps) {
  const t = useTranslations('provas');
  const { locale } = useI18n();
  const { moduleToken, session, activeModuleId, endSession } = useApp();
  const moduleParam = activeModuleId === session.default_module_id ? undefined : activeModuleId;
  const isStaff = !!session.is_staff;

  const [stage, setStage] = useState<Stage>({ kind: 'list' });
  const [list, setList] = useState<ExamListResponse | null>(null);
  const [listOffset, setListOffset] = useState(0);
  const [listState, setListState] = useState<'loading' | 'ready' | 'error' | 'not_contracted'>('loading');
  const [listMessage, setListMessage] = useState<string | null>(null);
  const [pinFor, setPinFor] = useState<ExamListItem | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [busyExamId, setBusyExamId] = useState<number | null>(null);
  const [, setTick] = useState(0);

  // ── takeover ──────────────────────────────────────────────────────────────
  const takeover = stage.kind === 'exam';
  useEffect(() => {
    onExamActiveChange(takeover);
  }, [takeover, onExamActiveChange]);
  useEffect(() => () => onExamActiveChange(false), [onExamActiveChange]);

  // ── list ──────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    try {
      const res = await apiClient.listExams(moduleToken, moduleParam);
      const serverNow = Date.parse(res.server_time);
      setListOffset(Number.isFinite(serverNow) ? serverNow - Date.now() : 0);
      setList(res);
      setListState('ready');
    } catch (err) {
      if (err instanceof ExamApiError && err.code === 'exams_not_contracted') {
        setListState('not_contracted');
      } else if (err instanceof ExamApiError && err.code === 'SESSION_EXPIRED') {
        endSession();
      } else {
        setListState((prev) => (prev === 'ready' ? prev : 'error'));
      }
    }
  }, [moduleToken, moduleParam, endSession]);

  useEffect(() => {
    if (stage.kind !== 'list') return;
    void load();
    const timer = setInterval(() => void load(), 60000);
    return () => clearInterval(timer);
  }, [stage.kind, load]);

  // Live "Continuar · mm:ss" countdown on the list.
  const hasActive = !!list?.exams.some((e) => e.active_attempt);
  useEffect(() => {
    if (stage.kind !== 'list' || !hasActive) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [stage.kind, hasActive]);

  // ── error texts ───────────────────────────────────────────────────────────
  const startErrorMessage = (err: unknown): string => {
    if (!(err instanceof ExamApiError)) return t('genericError');
    switch (err.code) {
      case 'exam_not_open':
        return t('examNotOpen');
      case 'no_attempts_left':
        return t('noAttemptsLeft');
      case 'exams_not_contracted':
        return t('notContracted');
      case 'staff_preview':
        return t('staffPreviewOnly');
      case 'network':
        return t('offline');
    }
    if (err.status === 404) return t('unavailableText');
    return t('genericError');
  };
  /** 401 pin_required = the exam token is missing or expired: ask for the PIN again. */
  const isTokenRefused = (err: unknown) => err instanceof ExamApiError && err.code === 'pin_required';

  // ── actions ───────────────────────────────────────────────────────────────
  const openExam = async (exam: ExamListItem) => {
    setListMessage(null);
    setStartError(null);
    if (!isStaff) {
      setPinFor(exam);
      return;
    }
    // Staff: read-only preview — no PIN (the server refuses it with
    // staff_preview), no exam token, no attempt.
    setBusyExamId(exam.id);
    try {
      const payload = await apiClient.startExam(moduleToken, moduleParam, exam.id, null);
      setStage({
        kind: 'exam',
        exam,
        examToken: null,
        payload: { ...payload, preview: true },
        offset: offsetOf(payload),
        fullscreen: 'skip',
      });
    } catch (err) {
      setListMessage(startErrorMessage(err));
    } finally {
      setBusyExamId(null);
    }
  };

  const onPinOk = (exam: ExamListItem, examToken: string) => {
    setPinFor(null);
    setStage({ kind: 'consent', exam, examToken });
  };

  const startFromConsent = async (exam: ExamListItem, examToken: string) => {
    if (starting) return;
    // Fullscreen must be requested inside the click; awaited after the call.
    const fullscreenPromise = requestExamFullscreen();
    setStarting(true);
    setStartError(null);
    try {
      const payload = await apiClient.startExam(moduleToken, moduleParam, exam.id, examToken);
      const fullscreen = await fullscreenPromise;
      setStage({ kind: 'exam', exam, examToken, payload, offset: offsetOf(payload), fullscreen });
    } catch (err) {
      void fullscreenPromise.then(() => exitExamFullscreen());
      if (isTokenRefused(err)) {
        setStage({ kind: 'list' });
        setPinFor(exam);
      } else {
        setStartError(startErrorMessage(err));
      }
    } finally {
      setStarting(false);
    }
  };

  const backToList = () => {
    setStage({ kind: 'list' });
    setListState((prev) => (prev === 'ready' ? prev : 'loading'));
  };

  // ── stages ────────────────────────────────────────────────────────────────
  if (stage.kind === 'result') {
    return (
      <ResultView
        moduleToken={moduleToken}
        moduleId={moduleParam}
        attemptId={stage.attemptId}
        examTitle={stage.exam.title}
        onBack={backToList}
        onSessionExpired={endSession}
      />
    );
  }

  if (stage.kind === 'appeals') {
    return (
      <AppealsView
        moduleToken={moduleToken}
        moduleId={moduleParam}
        attemptId={stage.attemptId}
        examTitle={stage.exam.title}
        onBack={backToList}
        onSessionExpired={endSession}
      />
    );
  }

  if (stage.kind === 'exam') {
    return (
      <ExamView
        key={`${stage.payload.attempt_id ?? 'preview'}-${stage.payload.session_nonce ?? ''}`}
        moduleToken={moduleToken}
        moduleId={moduleParam}
        examToken={stage.examToken}
        payload={stage.payload}
        serverOffsetMs={stage.offset}
        fullscreenResult={stage.fullscreen}
        onFinished={(kind) => setStage({ kind: 'done', variant: kind })}
        onSessionMoved={() => setStage({ kind: 'done', variant: 'moved' })}
        onExit={backToList}
      />
    );
  }

  if (stage.kind === 'consent') {
    return (
      <ConsentScreen
        exam={stage.exam}
        starting={starting}
        error={startError}
        onStart={() => void startFromConsent(stage.exam, stage.examToken)}
        onBack={backToList}
      />
    );
  }

  if (stage.kind === 'done') {
    const moved = stage.variant === 'moved';
    const unavailable = stage.variant === 'unavailable';
    const copy = {
      submitted: [t('sentTitle'), t('sentText')],
      expired: [t('expiredTitle'), t('expiredText')],
      moved: [t('movedTitle'), t('movedText')],
      unavailable: [t('unavailableTitle'), t('unavailableText')],
    }[stage.variant];
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center">
        <div
          className={`flex h-14 w-14 items-center justify-center rounded-2xl ${
            moved
              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
              : unavailable
                ? 'bg-muted text-muted-foreground'
                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
          }`}
        >
          {moved ? (
            <MonitorSmartphone className="h-7 w-7" />
          ) : unavailable ? (
            <ClipboardCheck className="h-7 w-7" />
          ) : (
            <CheckCircle2 className="h-7 w-7" />
          )}
        </div>
        <h2 className="mt-4 text-xl font-bold">{copy[0]}</h2>
        <p className="mt-2 max-w-sm text-sm text-muted-foreground">{copy[1]}</p>
        <button
          type="button"
          onClick={backToList}
          className="mt-6 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          {t('backToList')}
        </button>
      </div>
    );
  }

  // ── list ──────────────────────────────────────────────────────────────────
  const exams = list?.exams ?? [];

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#5e17eb] to-[#5ce1e6] text-white shadow-lg shadow-[#5e17eb]/25">
            <ClipboardCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-foreground">{t('title')}</h2>
            <p className="truncate text-xs text-muted-foreground">{t('subtitle')}</p>
          </div>
        </div>
        {listState === 'ready' && (
          <button
            type="button"
            onClick={() => void load()}
            className="shrink-0 rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t('refresh')}
            aria-label={t('refresh')}
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        )}
      </div>

      {isStaff && (
        <p className="mt-4 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">{t('staffHint')}</p>
      )}

      {listMessage && (
        <p role="alert" className="mt-4 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {listMessage}
        </p>
      )}

      {listState === 'loading' && (
        <div className="mt-16 text-center">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-primary" />
          <p className="mt-3 text-sm text-muted-foreground">{t('loading')}</p>
        </div>
      )}

      {listState === 'error' && (
        <div className="mt-16 text-center">
          <p className="text-sm text-destructive">{t('loadError')}</p>
          <button
            type="button"
            onClick={() => {
              setListState('loading');
              void load();
            }}
            className="mt-4 rounded-xl border border-border px-4 py-2 text-sm hover:bg-muted"
          >
            {t('retry')}
          </button>
        </div>
      )}

      {listState === 'not_contracted' && (
        <p className="mt-16 text-center text-sm text-muted-foreground">{t('notContracted')}</p>
      )}

      {listState === 'ready' && exams.length === 0 && (
        <div className="mt-16 text-center">
          <ClipboardCheck className="mx-auto h-8 w-8 text-muted-foreground/60" />
          <p className="mt-3 text-sm text-muted-foreground">{t('empty')}</p>
        </div>
      )}

      {listState === 'ready' && exams.length > 0 && (
        <ul className="mt-5 space-y-3">
          {exams.map((exam) => (
            <ExamCard
              key={exam.id}
              exam={exam}
              locale={locale}
              serverOffset={listOffset}
              isStaff={isStaff}
              busy={busyExamId === exam.id}
              onOpen={() => void openExam(exam)}
              onViewResult={(attemptId) => {
                setListMessage(null);
                setStage({ kind: 'result', exam, attemptId });
              }}
              onViewAppeals={(attemptId) => {
                setListMessage(null);
                setStage({ kind: 'appeals', exam, attemptId });
              }}
            />
          ))}
        </ul>
      )}

      {pinFor && (
        <PinDialog
          moduleToken={moduleToken}
          moduleId={moduleParam}
          examId={pinFor.id}
          examTitle={pinFor.title}
          onSuccess={(token) => void onPinOk(pinFor, token)}
          onCancel={() => setPinFor(null)}
        />
      )}
    </div>
  );
}

function offsetOf(payload: ExamAttemptPayload): number {
  const serverNow = Date.parse(payload.server_time);
  return Number.isFinite(serverNow) ? serverNow - Date.now() : 0;
}

function ExamCard({
  exam,
  locale,
  serverOffset,
  isStaff,
  busy,
  onOpen,
  onViewResult,
  onViewAppeals,
}: {
  exam: ExamListItem;
  locale: string;
  serverOffset: number;
  isStaff: boolean;
  busy: boolean;
  onOpen: () => void;
  onViewResult: (attemptId: number) => void;
  onViewAppeals: (attemptId: number) => void;
}) {
  const t = useTranslations('provas');
  const active = exam.active_attempt;
  const submitted = !active && !!exam.last_submitted_at;
  const result = exam.result ?? null;
  // A finished attempt newer than the released one, still with the professor.
  const newerAwaiting = !!result && !!exam.awaiting_review;
  // The professor replied to a contestation. Staff never see it (403 staff_preview).
  const appeals = exam.appeals ?? null;
  const repliedAppeals = !isStaff && appeals && appeals.answered > 0 ? appeals : null;

  let remainingMs: number | null = null;
  if (active?.deadline_at) {
    const deadline = Date.parse(active.deadline_at);
    if (Number.isFinite(deadline)) remainingMs = Math.max(0, deadline - (Date.now() + serverOffset));
  }

  const chip = active
    ? { label: t('chip.inProgress'), cls: 'bg-primary/10 text-primary dark:text-[#c4b5fd]' }
    : result && !newerAwaiting && !exam.can_start
      ? { label: t('chip.graded'), cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
      : submitted && !exam.can_start
        ? { label: t('chip.submitted'), cls: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' }
        : exam.status === 'open'
          ? { label: t('chip.open'), cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' }
          : exam.status === 'upcoming'
            ? { label: t('chip.upcoming'), cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' }
            : { label: t('chip.closed'), cls: 'bg-muted text-muted-foreground' };

  const opens = exam.opens_at ? formatDateParts(exam.opens_at, locale) : null;
  const closes = exam.closes_at ? formatDateParts(exam.closes_at, locale) : null;

  const meta = [
    t(exam.question_count === 1 ? 'questionsOne' : 'questionsMany', { n: exam.question_count }),
    exam.time_limit_minutes ? t('timeLimit', { minutes: exam.time_limit_minutes }) : t('noTimeLimit'),
    t('attempts', { used: exam.attempts_used, max: exam.max_attempts }),
  ].join(' · ');

  let statusLine: string | null = null;
  if (active) statusLine = null;
  else if (result) statusLine = newerAwaiting ? t('newerAwaitingLine') : null;
  else if (submitted) statusLine = t('submittedLine');
  else if (exam.status === 'upcoming') {
    statusLine = opens ? `${t('opensSoon')} · ${t('opensAt', { date: opens.date, time: opens.time })}` : t('opensSoon');
  } else if (exam.status === 'open' && closes) statusLine = t('closesAt', { date: closes.date, time: closes.time });
  else if (exam.status === 'open' && !exam.can_start) statusLine = t('noAttemptsLeft');
  else if (exam.status === 'closed') statusLine = t('closedLine');

  let action: React.ReactNode = null;
  const btn =
    'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50';
  if (isStaff) {
    action = (
      <button type="button" onClick={onOpen} disabled={busy} className={`${btn} border border-border font-medium hover:bg-muted`}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
        {t('preview')}
      </button>
    );
  } else if (active) {
    action = (
      <button type="button" onClick={onOpen} className={`${btn} bg-primary text-primary-foreground`}>
        <Clock className="h-4 w-4" />
        {remainingMs !== null ? t('continueWithTime', { time: formatClock(remainingMs) }) : t('continue')}
      </button>
    );
  } else if (exam.status === 'open' && exam.can_start) {
    action = (
      <button type="button" onClick={onOpen} className={`${btn} bg-primary text-primary-foreground`}>
        {exam.attempts_used > 0 ? t('newAttempt') : t('start')}
      </button>
    );
  }
  const resultAction =
    result && !isStaff ? (
      <button
        type="button"
        onClick={() => onViewResult(result.attempt_id)}
        className={`${btn} border border-border font-medium hover:bg-muted`}
        aria-label={t('viewCorrectionFor', { title: exam.title })}
      >
        <FileCheck2 className="h-4 w-4" aria-hidden="true" />
        {t('viewCorrection')}
      </button>
    ) : null;
  // Reply readable in the correction view only while that attempt's grade is released;
  // when the correction is reopened, the appeals view loads the replies on their own.
  const openReply = repliedAppeals
    ? () =>
        !repliedAppeals.reopened && result?.attempt_id === repliedAppeals.attempt_id
          ? onViewResult(repliedAppeals.attempt_id)
          : onViewAppeals(repliedAppeals.attempt_id)
    : null;

  return (
    <li className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 flex-1 font-semibold leading-snug">{exam.title}</p>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${chip.cls}`}>{chip.label}</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{meta}</p>
      {result && (
        <p className="mt-2 text-sm font-semibold text-foreground">
          {t('gradeLine', { score: formatScore(result.score, locale), max: formatScore(result.max_score, locale) })}
          {exam.attempts_used > 1 && (
            <span className="font-normal text-muted-foreground"> · {t('gradeAttempt', { n: result.attempt_number })}</span>
          )}
        </p>
      )}
      {statusLine && <p className="mt-2 text-sm text-muted-foreground">{statusLine}</p>}
      {repliedAppeals && openReply && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-primary/20 bg-primary/5 p-2.5">
          <p className="flex min-w-0 flex-1 items-start gap-1.5 text-sm text-foreground">
            <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-primary dark:text-[#c4b5fd]" aria-hidden="true" />
            <span>{t(repliedAppeals.answered === 1 ? 'appealsAnsweredOne' : 'appealsAnsweredMany')}</span>
          </p>
          <button
            type="button"
            onClick={openReply}
            aria-label={t('viewAppealReplyFor', { title: exam.title })}
            className="shrink-0 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium hover:bg-muted"
          >
            {t('viewAppealReply')}
          </button>
        </div>
      )}
      {(action || resultAction) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {action}
          {resultAction}
        </div>
      )}
    </li>
  );
}
