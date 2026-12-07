/**
 * Staff (professor, gestor, tutor…) view of the widget, one place for every entry
 * point (matrícula login, direct login, dashboard buttons, old agent links):
 *
 *  - Agente do professor (default): their own assistant, see ProfessorPanel.
 *  - Modo teste: the student widget exactly as students see it, as a "fake student"
 *    (nothing counts toward stats; 100 chat messages per month).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, FlaskConical } from 'lucide-react';
import Shell, { type PanelKey } from './Shell';
import { useApp } from './AppContext';
import { useResponsive } from './ResponsiveContext';
import ProfessorPanel from '../features/professor/ProfessorPanel';
import { apiClient, type ProfessorContext, type TestModeUsage } from '../lib/api-client';
import { useTranslations } from '../i18n';

type Theme = 'light' | 'dark' | 'system';
type Mode = 'agent' | 'test';

interface Props {
  apiBaseUrl: string;
  streaming: boolean;
  isDark: boolean;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  initialPanel?: PanelKey;
  initialMode?: Mode;
  urlColors: { button?: string; userMessage?: string; agentMessage?: string };
}

export default function StaffShell(props: Props) {
  const t = useTranslations('staff');
  const { context, endSession } = useApp();
  const { compact } = useResponsive();
  const canTest = context.courses.some((c) => c.modules.length > 0);
  const [mode, setMode] = useState<Mode>(props.initialMode === 'test' && canTest ? 'test' : 'agent');
  // Shell mounts on first use and then stays mounted, so switching keeps both chats.
  const [testMounted, setTestMounted] = useState(mode === 'test');
  const [agent, setAgent] = useState<ProfessorContext | null>(null);
  const [usage, setUsage] = useState<TestModeUsage | null>(null);
  const endSessionRef = useRef(endSession);
  endSessionRef.current = endSession;

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getProfessorContext()
      .then((ctx) => {
        if (cancelled) return;
        setAgent(ctx);
        setUsage(ctx.test_mode);
      })
      .catch((err: Error) => {
        if (!cancelled && /_401\b/.test(err.message)) endSessionRef.current();
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshUsage = useCallback(() => {
    apiClient.getStaffUsage().then(setUsage).catch(() => {});
  }, []);

  useEffect(() => {
    if (mode !== 'test') return;
    refreshUsage();
    window.addEventListener('tutoria:chat-sent', refreshUsage);
    return () => window.removeEventListener('tutoria:chat-sent', refreshUsage);
  }, [mode, refreshUsage]);

  const choose = (next: Mode) => {
    if (next === 'test' && !canTest) return;
    if (next === 'test') setTestMounted(true);
    setMode(next);
  };

  const tab = (key: Mode, icon: React.ReactNode, label: string, disabled = false) => (
    <button
      type="button"
      role="tab"
      aria-selected={mode === key}
      disabled={disabled}
      title={disabled ? t('testUnavailable') : label}
      onClick={() => choose(key)}
      className={`flex min-w-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        mode === key
          ? key === 'test'
            ? 'bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/40 dark:text-amber-200'
            : 'bg-primary/10 text-primary ring-1 ring-primary/30 dark:text-[#c4b5fd]'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground'
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );

  const brand = props.urlColors.button && /^#?[0-9a-fA-F]{6}$/.test(props.urlColors.button)
    ? `#${props.urlColors.button.replace('#', '')}`
    : '#5E17EB';

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {/* Bubble/button colors for the agent view (Shell sets its own when mounted). */}
      <style>
        {`
          .staff-agent .dynamic-button-color { background-color: ${brand}; color: #fff; }
          .staff-agent .dynamic-user-message-color { background-color: ${brand}; color: #fff; }
          .staff-agent .dynamic-agent-message-color { background-color: var(--muted); }
        `}
      </style>
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-sidebar ${
          compact ? 'px-2 py-1.5' : 'px-4 py-2'
        }`}
      >
        <div role="tablist" aria-label={t('modeLabel')} className="flex min-w-0 items-center gap-1">
          {tab('agent', <Bot className="h-4 w-4 shrink-0" />, t('agentTab'))}
          {tab('test', <FlaskConical className="h-4 w-4 shrink-0" />, t('testTab'), !canTest)}
        </div>
        {mode === 'test' ? (
          <p className="text-[0.6875rem] text-amber-800 dark:text-amber-200" role="status">
            {usage ? t('testUsage', { used: usage.used, limit: usage.limit }) : t('testHint')}
          </p>
        ) : (
          !compact && <p className="truncate text-[0.6875rem] text-muted-foreground">{t('agentHint')}</p>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        <div className={`staff-agent h-full ${mode === 'agent' ? '' : 'hidden'}`}>
          <ProfessorPanel agent={agent} />
        </div>
        {testMounted && (
          <div className={`h-full ${mode === 'test' ? '' : 'hidden'}`}>
            <Shell
              apiBaseUrl={props.apiBaseUrl}
              streaming={props.streaming}
              isDark={props.isDark}
              theme={props.theme}
              onThemeChange={props.onThemeChange}
              initialPanel={props.initialPanel ?? 'chat'}
              urlColors={props.urlColors}
              hideStaffBanner
            />
          </div>
        )}
      </div>
    </div>
  );
}
