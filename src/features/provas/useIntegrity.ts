/**
 * Integrity signals for the exam view — ALWAYS on during a real attempt.
 *
 * Records signals, never verdicts (Resolução CNE/CP 1/2026): nothing here
 * blocks answering. Paste into an answer is allowed and only counted. Copying
 * question text and the context menu are blocked (and counted). No camera,
 * microphone, screen or clipboard CONTENTS are read — a paste is recorded as a
 * character count only.
 *
 * Events are batched and sent every 5 s; an empty batch every 30 s is the
 * heartbeat. On pagehide/hidden the queue is flushed with fetch keepalive
 * (sendBeacon can't carry the auth headers).
 */
import { useCallback, useEffect, useRef } from 'react';
import { ExamApiError, type ExamIntegrityEvent } from '../../lib/api-client';
import { detectAiExtensions } from './aiExtensions';
import { isFullscreen, type FullscreenResult } from './fullscreen';

const FLUSH_MS = 5000;
const HEARTBEAT_MS = 30000;
const MAX_BATCH = 100;
const MAX_QUEUE = 500;
/** Shorter absences (a notification stealing focus for a blink) are ignored. */
const MIN_AWAY_MS = 1000;
/** Characters appearing in one input event that count as an insertion. */
const KEYLESS_MIN_CHARS = 20;
/** A paste or keystroke this recent explains an insertion. */
const RECENT_MS = 1000;

export type EventsResponse = { remaining_seconds: number | null; status: string };

interface Options {
  enabled: boolean;
  /** Hold sending (queue keeps filling), e.g. while the PIN is re-entered. */
  paused: boolean;
  send: (events: ExamIntegrityEvent[], keepalive: boolean) => Promise<EventsResponse>;
  /** Server-adjusted clock (ms). */
  now: () => number;
  fullscreenResult: FullscreenResult;
  onResponse: (res: EventsResponse) => void;
  /** Non-network failures (session_moved, attempt_closed, auth) for the view to handle. */
  onError: (err: unknown) => void;
}

type NewEvent = Omit<ExamIntegrityEvent, 'occurred_at'>;

function questionIdOf(target: EventTarget | null): number | undefined {
  const el = target instanceof Element ? target.closest('[data-question-id]') : null;
  const id = el ? Number(el.getAttribute('data-question-id')) : NaN;
  return Number.isFinite(id) ? id : undefined;
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('textarea, input, [contenteditable="true"]');
}

export function useIntegrity({ enabled, paused, send, now, fullscreenResult, onResponse, onError }: Options) {
  const queue = useRef<ExamIntegrityEvent[]>([]);
  const inflight = useRef(false);
  const lastSent = useRef(0);
  const stopped = useRef(false);
  const ending = useRef(false);
  const lastPasteAt = useRef(0);
  const lastKeyAt = useRef(0);

  // Latest callbacks without re-binding listeners.
  const cb = useRef({ send, now, onResponse, onError });
  cb.current = { send, now, onResponse, onError };
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const record = useCallback(
    (ev: NewEvent) => {
      if (!enabled || stopped.current) return;
      if (queue.current.length >= MAX_QUEUE) return;
      queue.current.push({ ...ev, occurred_at: new Date(cb.current.now()).toISOString() });
    },
    [enabled],
  );

  const flush = useCallback(
    async (keepalive = false) => {
      if (!enabled || stopped.current || pausedRef.current) return;
      if (inflight.current && !keepalive) return;
      const batch = queue.current.splice(0, MAX_BATCH);
      inflight.current = true;
      try {
        const res = await cb.current.send(batch, keepalive);
        lastSent.current = Date.now();
        cb.current.onResponse(res);
      } catch (err) {
        const transient =
          err instanceof ExamApiError && (err.status === 0 || err.status === 429 || err.status >= 500);
        const needsPin = err instanceof ExamApiError && err.code === 'pin_required';
        if (transient || needsPin) {
          // Put the batch back in front; retried on the next tick (or after the PIN).
          queue.current = batch.concat(queue.current).slice(0, MAX_QUEUE);
        }
        if (!transient) cb.current.onError(err);
      } finally {
        inflight.current = false;
      }
    },
    [enabled],
  );

  /** Stop recording and sending (after submit / when the attempt closed). */
  const stop = useCallback(() => {
    stopped.current = true;
    ending.current = true;
  }, []);

  /** Leaving fullscreen on purpose (submit) must not count as an exit. */
  const markEnding = useCallback(() => {
    ending.current = true;
  }, []);

  /**
   * keyless_input: called from the answer textarea's change handler with the
   * length before and after one input event.
   */
  const noteInput = useCallback(
    (questionId: number, prevLength: number, nextLength: number, inputType: string | undefined) => {
      const delta = nextLength - prevLength;
      if (delta < KEYLESS_MIN_CHARS) return;
      if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop' || inputType === 'insertFromPasteAsQuotation') {
        return;
      }
      const t = Date.now();
      if (t - lastPasteAt.current < RECENT_MS || t - lastKeyAt.current < RECENT_MS) return;
      record({ type: 'keyless_input', question_id: questionId, chars: delta, detail: inputType || 'unknown' });
    },
    [record],
  );

  useEffect(() => {
    if (!enabled) return;
    stopped.current = false;
    ending.current = false;

    // ── fullscreen refusal at start ─────────────────────────────────────────
    if (fullscreenResult === 'denied') record({ type: 'fullscreen_exit', detail: 'denied' });

    // ── known AI extensions, once at start ──────────────────────────────────
    let cancelled = false;
    detectAiExtensions()
      .then((names) => {
        if (cancelled) return;
        for (const name of names) record({ type: 'ai_extension', detail: name.slice(0, 200) });
        if (names.length) void flush();
      })
      .catch(() => {});

    // ── left_page (tab hidden or window lost focus), with duration ──────────
    let away: { start: number; reason: string } | null = null;
    const goAway = (reason: string) => {
      if (!away) away = { start: Date.now(), reason };
    };
    const comeBack = () => {
      if (!away) return;
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      const duration = Date.now() - away.start;
      const reason = away.reason;
      away = null;
      if (duration >= MIN_AWAY_MS) record({ type: 'left_page', duration_ms: duration, detail: reason });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        goAway('tab_hidden');
        void flush(true); // the page may never come back (mobile)
      } else {
        comeBack();
      }
    };
    const onBlur = () => goAway('window_blur');
    const onFocus = () => comeBack();

    // ── paste / drop into answers: recorded (chars only), never blocked ─────
    const onPaste = (e: ClipboardEvent) => {
      lastPasteAt.current = Date.now();
      let chars = 0;
      try {
        chars = (e.clipboardData?.getData('text/plain') || '').length;
      } catch {
        chars = 0;
      }
      record({ type: 'paste', chars, question_id: questionIdOf(e.target) });
    };
    const onDrop = (e: DragEvent) => {
      lastPasteAt.current = Date.now();
      let chars = 0;
      try {
        chars = (e.dataTransfer?.getData('text/plain') || '').length;
      } catch {
        chars = 0;
      }
      record({ type: 'paste', chars, question_id: questionIdOf(e.target), detail: 'drop' });
    };
    const onKeyDown = () => {
      lastKeyAt.current = Date.now();
    };

    // ── copy/cut of question text: blocked + recorded ───────────────────────
    const onCopy = (e: ClipboardEvent) => {
      if (isEditable(e.target)) return; // the student's own answer
      e.preventDefault();
      record({ type: 'copy_blocked', question_id: questionIdOf(e.target), detail: e.type });
    };

    // ── context menu: blocked + recorded ────────────────────────────────────
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      record({ type: 'context_menu_blocked', question_id: questionIdOf(e.target) });
    };

    // ── fullscreen exit ─────────────────────────────────────────────────────
    let wasFullscreen = isFullscreen();
    const onFullscreenChange = () => {
      const fs = isFullscreen();
      if (wasFullscreen && !fs && !ending.current) record({ type: 'fullscreen_exit', detail: 'exit' });
      wasFullscreen = fs;
    };

    const onPageHide = () => void flush(true);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('drop', onDrop, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('copy', onCopy, true);
    document.addEventListener('cut', onCut, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    window.addEventListener('pagehide', onPageHide);

    function onCut(e: ClipboardEvent) {
      onCopy(e);
    }

    // Already away when the view mounts (e.g. started then switched tabs).
    if (document.visibilityState !== 'visible' || !document.hasFocus()) goAway('window_blur');

    // First batch right away (heartbeat + anything recorded at start).
    void flush();
    const timer = setInterval(() => {
      if (queue.current.length > 0 || Date.now() - lastSent.current >= HEARTBEAT_MS) void flush();
    }, FLUSH_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('drop', onDrop, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('copy', onCopy, true);
      document.removeEventListener('cut', onCut, true);
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      window.removeEventListener('pagehide', onPageHide);
      // Unmounting mid-attempt (not after submit): don't lose queued signals.
      if (!stopped.current && queue.current.length > 0) void flush(true);
    };
    // fullscreenResult is read once at start on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, record, flush]);

  return { record, flush, stop, markEnding, noteInput };
}
