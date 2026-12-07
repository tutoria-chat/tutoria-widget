/**
 * 6-digit exam PIN. Exchanges it for the short-lived exam token (kept only in
 * memory by the caller). Shows attempts left, the lock time and the
 * "ask your teacher" message.
 */
import React, { useEffect, useRef, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { apiClient, ExamApiError } from '../../lib/api-client';
import { useApp } from '../../app/AppContext';
import { useI18n, useTranslations } from '../../i18n';
import { formatDateParts } from './format';

interface PinDialogProps {
  moduleToken: string;
  moduleId: number | undefined;
  examId: number;
  examTitle: string;
  /** 'reauth' = the exam token expired mid-exam. */
  reason?: 'start' | 'reauth';
  onSuccess: (examToken: string) => void;
  onCancel?: () => void;
}

export default function PinDialog({
  moduleToken,
  moduleId,
  examId,
  examTitle,
  reason = 'start',
  onSuccess,
  onCancel,
}: PinDialogProps) {
  const t = useTranslations('provas');
  const { locale } = useI18n();
  const { endSession } = useApp();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.verifyExamPin(moduleToken, moduleId, examId, pin);
      onSuccess(res.exam_token);
    } catch (err) {
      setPin('');
      setError(pinErrorMessage(err));
      if (err instanceof ExamApiError && err.code === 'SESSION_EXPIRED') endSession();
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const pinErrorMessage = (err: unknown): string => {
    if (!(err instanceof ExamApiError)) return t('genericError');
    switch (err.code) {
      case 'invalid_pin': {
        const left = Number(err.detail.attempts_left);
        if (!Number.isFinite(left)) return t('pinWrong');
        if (left <= 0) return t('pinWrongNone');
        return left === 1 ? t('pinWrongOne') : t('pinWrongLeft', { n: left });
      }
      case 'pin_locked': {
        const parts = typeof err.detail.locked_until === 'string' ? formatDateParts(err.detail.locked_until, locale) : null;
        return parts ? t('pinLocked', { time: parts.time }) : t('pinLockedNoTime');
      }
      case 'no_pin':
        return t('noPin');
      case 'exams_not_contracted':
        return t('notContracted');
      case 'SESSION_EXPIRED':
        return t('sessionExpired');
      case 'network':
        return t('offline');
    }
    return t('genericError');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="exam-pin-title"
    >
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-card p-5 text-card-foreground shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <KeyRound className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 id="exam-pin-title" className="text-lg font-semibold leading-tight">
              {t('pinTitle')}
            </h2>
            <p className="truncate text-xs text-muted-foreground">{examTitle}</p>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{reason === 'reauth' ? t('pinReauth') : t('pinHint')}</p>

        <label htmlFor="exam-pin" className="sr-only">
          {t('pinTitle')}
        </label>
        <input
          ref={inputRef}
          id="exam-pin"
          type="password"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="one-time-code"
          maxLength={6}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          className="mt-4 w-full rounded-xl border border-border bg-background px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] focus:outline-none focus:ring-2 focus:ring-primary/40"
          aria-invalid={!!error}
          aria-describedby={error ? 'exam-pin-error' : undefined}
          disabled={busy}
        />
        {error && (
          <p id="exam-pin-error" role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-border px-4 py-2 text-sm hover:bg-muted"
              disabled={busy}
            >
              {t('cancel')}
            </button>
          )}
          <button
            type="submit"
            disabled={pin.length !== 6 || busy}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('pinSubmit')}
          </button>
        </div>
      </form>
    </div>
  );
}
