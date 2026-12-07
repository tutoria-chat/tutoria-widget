/**
 * Fullscreen helpers for the exam view. Fullscreen is requested on start but
 * never required: a refusal is only recorded as a signal. When the browser (or
 * the page embedding the widget without allow="fullscreen") doesn't support
 * it, nothing is recorded — that isn't the student's choice.
 */

/** 'skip' = don't request and don't record (e.g. re-entering the PIN mid-exam). */
export type FullscreenResult = 'granted' | 'denied' | 'unsupported' | 'skip';

type FsDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FsElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

export function fullscreenSupported(): boolean {
  if (typeof document === 'undefined') return false;
  const d = document as FsDocument;
  return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled);
}

export function isFullscreen(): boolean {
  if (typeof document === 'undefined') return false;
  const d = document as FsDocument;
  return !!(d.fullscreenElement || d.webkitFullscreenElement);
}

/**
 * Must be called synchronously inside a click handler (browsers only allow
 * fullscreen from a user gesture); the returned promise can be awaited later.
 */
export function requestExamFullscreen(): Promise<FullscreenResult> {
  if (!fullscreenSupported()) return Promise.resolve('unsupported');
  if (isFullscreen()) return Promise.resolve('granted');
  const el = document.documentElement as FsElement;
  try {
    if (el.requestFullscreen) {
      return el.requestFullscreen().then(
        () => 'granted' as const,
        () => 'denied' as const,
      );
    }
    // Older WebKit: no promise — wait briefly for the change event.
    return new Promise<FullscreenResult>((resolve) => {
      const done = () => {
        document.removeEventListener('webkitfullscreenchange', done);
        clearTimeout(timer);
        resolve(isFullscreen() ? 'granted' : 'denied');
      };
      const timer = setTimeout(done, 1500);
      document.addEventListener('webkitfullscreenchange', done);
      el.webkitRequestFullscreen?.();
    });
  } catch {
    return Promise.resolve('denied');
  }
}

export function exitExamFullscreen(): void {
  if (!isFullscreen()) return;
  const d = document as FsDocument;
  try {
    const result = d.exitFullscreen ? d.exitFullscreen() : d.webkitExitFullscreen?.();
    Promise.resolve(result).catch(() => {});
  } catch {
    /* already out */
  }
}
