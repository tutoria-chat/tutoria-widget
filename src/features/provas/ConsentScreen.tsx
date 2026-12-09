/**
 * Before the exam: what is recorded and what isn't, the time rules, and the
 * required "Estou ciente". The start button also requests fullscreen (it must
 * happen inside the click).
 */
import React, { useState } from 'react';
import { ArrowLeft, CheckCircle2, Clock, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import type { ExamListItem } from '../../lib/api-client';
import { useI18n, useTranslations } from '../../i18n';
import { formatDateParts } from './format';

interface ConsentScreenProps {
  exam: ExamListItem;
  starting: boolean;
  error: string | null;
  onStart: () => void;
  onBack: () => void;
}

export default function ConsentScreen({ exam, starting, error, onStart, onBack }: ConsentScreenProps) {
  const t = useTranslations('provas');
  const { locale } = useI18n();
  const [aware, setAware] = useState(false);
  const resuming = !!exam.active_attempt;
  const closes = exam.closes_at ? formatDateParts(exam.closes_at, locale) : null;

  const recorded = [
    t('consentRec.leftPage'),
    t('consentRec.paste'),
    t('consentRec.copy'),
    t('consentRec.contextMenu'),
    t('consentRec.keyless'),
    t('consentRec.fullscreen'),
    t('consentRec.aiExtension'),
    t('consentRec.concurrentSession'),
    t('consentRec.resumed'),
  ];
  const notRecorded = [t('consentNot.camera'), t('consentNot.screen'), t('consentNot.clipboard'), t('consentNot.outside')];

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-2xl">
        <button
          type="button"
          onClick={onBack}
          disabled={starting}
          className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('backToList')}
        </button>

        <h2 className="text-xl font-bold">{t('consentTitle')}</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{exam.title}</p>

        {exam.instructions && (
          <div className="mt-4 rounded-xl border border-border bg-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('instructions')}</p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{exam.instructions}</p>
          </div>
        )}

        {/* Time and attempts */}
        <div className="mt-4 rounded-xl border border-border bg-card p-4 text-sm">
          <p className="flex items-start gap-2">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <span>
              {resuming
                ? t('consentResume')
                : exam.time_limit_minutes
                  ? t('consentTimeLimit', { minutes: exam.time_limit_minutes })
                  : t('consentNoLimit')}
              {closes && ` ${t('consentClosesAt', { date: closes.date, time: closes.time })}`}
            </span>
          </p>
          <p className="mt-2 text-muted-foreground">
            {t('consentQuestions', { n: exam.question_count })}
            {!resuming && exam.max_attempts > 1 &&
              ` · ${t('consentAttempt', { n: exam.attempts_used + 1, max: exam.max_attempts })}`}
          </p>
          <p className="mt-2 text-muted-foreground">{t('consentAutoSubmit')}</p>
          <p className="mt-2 text-muted-foreground">{t('consentTutorPaused')}</p>
        </div>

        {/* What is and isn't recorded */}
        <div className="mt-4 rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            {t('consentRecordedTitle')}
          </p>
          <ul className="mt-2 space-y-1.5 text-sm">
            {recorded.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm font-semibold">{t('consentNotTitle')}</p>
          <ul className="mt-2 space-y-1.5 text-sm">
            {notRecorded.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 rounded-lg bg-background/70 p-3 text-sm text-muted-foreground">{t('consentHuman')}</p>
          {/* Transparency before the exam (CNE/CP 1/2026): the assistant may help prepare the correction. */}
          <p className="mt-2 text-xs text-muted-foreground">{t('consentAssistant')}</p>
          <p className="mt-2 text-xs text-muted-foreground">{t('consentFullscreen')}</p>
        </div>

        <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3">
          <input
            type="checkbox"
            checked={aware}
            onChange={(e) => setAware(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-primary"
            disabled={starting}
          />
          <span className="text-sm font-medium">{t('consentAware')}</span>
        </label>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={onStart}
          disabled={!aware || starting}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          {starting && <Loader2 className="h-4 w-4 animate-spin" />}
          {resuming ? t('consentContinue') : t('consentStart')}
        </button>
      </div>
    </div>
  );
}
