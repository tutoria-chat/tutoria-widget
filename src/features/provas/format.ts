/** Countdown text: mm:ss, or h:mm:ss from one hour up. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

const INTL_LOCALE: Record<string, string> = { 'pt-br': 'pt-BR', en: 'en-US', es: 'es' };

/** { date: "dd/MM", time: "HH:mm" } in the student's locale. */
export function formatDateParts(iso: string, locale: string): { date: string; time: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const tag = INTL_LOCALE[locale] ?? locale;
  return {
    date: new Intl.DateTimeFormat(tag, { day: '2-digit', month: '2-digit' }).format(d),
    time: new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }).format(d),
  };
}

/** Grade/points in the student's locale: "7,5" in pt-BR, at most 2 decimals. */
export function formatScore(value: number, locale: string): string {
  const tag = INTL_LOCALE[locale] ?? locale;
  return new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(Number(value) || 0);
}
