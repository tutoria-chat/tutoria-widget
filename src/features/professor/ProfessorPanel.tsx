/**
 * Professor agent: the staff member's own assistant. It knows their courses and the
 * class insights (aggregated, anonymous) and helps improve materials, give feedback,
 * stay up to date and fine-tune the learning support center.
 */
import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { Bot, SendHorizontal, SquarePen } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import SearchSelect from '../../components/ui/search-select';
import { apiClient, type ProfessorContext } from '../../lib/api-client';
import { useApp } from '../../app/AppContext';
import { useResponsive } from '../../app/ResponsiveContext';
import { useTranslations } from '../../i18n';
import { scrollToBottom } from '../../lib/scroll';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
}

const ALL = '';

function storageKey(universityId: number, userId: number) {
  return `tutoria-professor-agent-${universityId}-${userId}`;
}

export default function ProfessorPanel({ agent }: { agent: ProfessorContext | null }) {
  const t = useTranslations('professor');
  const { session, endSession } = useApp();
  const { compact } = useResponsive();
  const key = storageKey(session.university_id, session.student.id);

  const saved = (() => {
    try {
      const raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })();
  const [messages, setMessages] = useState<Msg[]>(saved?.messages ?? []);
  const [courseId, setCourseId] = useState<string>(saved?.courseId ?? ALL);
  const [moduleId, setModuleId] = useState<string>(saved?.moduleId ?? ALL);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const courses = agent?.courses ?? [];
  const course = courses.find((c) => String(c.id) === courseId) ?? null;

  // A single course is picked for them; a course that disappeared resets the choice.
  useEffect(() => {
    if (!agent) return;
    if (courseId && !course) {
      setCourseId(ALL);
      setModuleId(ALL);
    } else if (!courseId && courses.length === 1) {
      setCourseId(String(courses[0].id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent]);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ messages: messages.filter((m) => !m.pending).slice(-40), courseId, moduleId }),
      );
    } catch {
      /* storage unavailable */
    }
  }, [messages, courseId, moduleId, key]);

  useEffect(() => {
    if (listRef.current) scrollToBottom(listRef.current, 'smooth');
  }, [messages]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    const history = messages.filter((m) => !m.pending).map(({ role, content }) => ({ role, content }));
    setInput('');
    setBusy(true);
    setMessages((prev) => [...prev, { role: 'user', content: question }, { role: 'assistant', content: '', pending: true }]);
    let answer = '';
    const setLast = (content: string, pending = false) =>
      setMessages((prev) => {
        const next = [...prev];
        next[next.length - 1] = { role: 'assistant', content, pending };
        return next;
      });
    try {
      for await (const ev of apiClient.streamProfessorChat({
        message: question,
        courseId: course ? course.id : null,
        moduleId: course && moduleId ? Number(moduleId) : null,
        history,
      })) {
        if (ev.type === 'chunk' && ev.content) {
          answer += ev.content;
          setLast(answer, true);
        } else if (ev.type === 'error') {
          throw new Error(ev.error || 'error');
        }
      }
      setLast(answer || t('errorGeneric'));
    } catch (err: any) {
      const msg: string = err?.message || '';
      if (msg.includes('SESSION_EXPIRED')) {
        endSession();
        return;
      }
      setLast(answer ? `${answer}\n\n_${t('errorPartial')}_` : msg.includes('PROFESSOR_CHAT_403') ? t('errorForbidden') : msg.includes('PROFESSOR_CHAT_409') ? t('errorNoModules') : t('errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const suggestions = course
    ? [t('suggest.questions'), t('suggest.struggles'), t('suggest.materials'), t('suggest.activity'), t('suggest.tutor')]
    : [t('suggest.overview'), t('suggest.update'), t('suggest.feedback')];

  const courseOptions = [
    { value: ALL, label: t('allCourses') },
    ...courses.map((c) => ({ value: String(c.id), label: c.name, hint: c.code })),
  ];
  const moduleOptions = [
    { value: ALL, label: t('wholeCourse') },
    ...(course?.modules ?? []).map((m) => ({ value: String(m.id), label: m.name })),
  ];

  return (
    <section className="flex h-full flex-col" aria-labelledby="professor-agent-title">
      <div className={`flex flex-wrap items-center gap-2 border-b border-border/60 ${compact ? 'px-3 py-2' : 'px-5 py-3'}`}>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#5e17eb] to-[#5ce1e6] text-white shadow">
            <Bot className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 id="professor-agent-title" className="truncate text-sm font-semibold leading-tight">
              {agent?.agent_name ?? t('title')}
            </h2>
            {!compact && <p className="truncate text-xs text-muted-foreground">{t('subtitle')}</p>}
          </div>
        </div>
        <div className="flex w-full min-w-0 gap-2 sm:w-auto">
          <SearchSelect
            className="flex-1 sm:w-56"
            value={courseId}
            options={courseOptions}
            onChange={(v) => {
              setCourseId(v);
              setModuleId(ALL);
            }}
            placeholder={t('allCourses')}
            searchPlaceholder={t('searchCourse')}
            emptyText={t('noMatches')}
            ariaLabel={t('courseLabel')}
            disabled={!agent}
          />
          {course && course.modules.length > 0 && (
            <SearchSelect
              className="flex-1 sm:w-48"
              value={moduleId}
              options={moduleOptions}
              onChange={setModuleId}
              placeholder={t('wholeCourse')}
              searchPlaceholder={t('searchModule')}
              emptyText={t('noMatches')}
              ariaLabel={t('moduleLabel')}
            />
          )}
          {messages.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setMessages([])}
              disabled={busy}
              title={t('newConversation')}
              aria-label={t('newConversation')}
              className="shrink-0"
            >
              <SquarePen className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <div ref={listRef} className={`flex-1 overflow-y-auto ${compact ? 'px-3 py-3' : 'px-5 py-4'}`}>
        {messages.length === 0 ? (
          <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-6 text-center">
            <p className="text-base font-semibold">{t('emptyTitle')}</p>
            <p className="text-sm text-muted-foreground">
              {courses.length === 0 && agent ? t('noCourses') : course ? t('emptyCourse', { course: course.name }) : t('emptyAll')}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  disabled={busy || !agent}
                  className="rounded-full border border-border bg-card px-3 py-1.5 text-xs text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50"
                >
                  {s}
                </button>
              ))}
            </div>
            <p className="text-[0.6875rem] text-muted-foreground">{t('privacyNote')}</p>
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`rounded-2xl px-4 py-2.5 text-sm ${
                    m.role === 'user' ? 'dynamic-user-message-color max-w-[85%]' : 'dynamic-agent-message-color w-full'
                  }`}
                >
                  {m.role === 'user' ? (
                    <div className="whitespace-pre-wrap break-words">{m.content}</div>
                  ) : m.pending && !m.content ? (
                    <span className="text-muted-foreground" role="status">
                      {t('thinking')}
                    </span>
                  ) : (
                    <div className="prose prose-sm max-w-none dark:prose-invert">
                      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex, rehypeHighlight]}>
                        {m.content}
                      </ReactMarkdown>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <form
        className={`border-t border-border/60 ${compact ? 'p-2' : 'px-5 py-3'}`}
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
            placeholder={t('placeholder')}
            aria-label={t('placeholder')}
            rows={compact ? 1 : 2}
            className="min-h-0 flex-1 resize-none text-sm"
            disabled={!agent}
          />
          <Button
            type="submit"
            disabled={busy || !input.trim() || !agent}
            className="dynamic-button-color shrink-0 rounded-full"
            aria-label={t('send')}
            title={t('send')}
          >
            <SendHorizontal className="h-4 w-4" />
          </Button>
        </div>
      </form>
    </section>
  );
}
