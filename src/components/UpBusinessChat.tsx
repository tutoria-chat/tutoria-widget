/**
 * UP Business Game assistant (?up_api_key=…&up_id=…&team_name=…).
 *
 * A separate product from the Tutoria learning widget: one chat, English UI,
 * authenticated by the UP Business API key. Everything else (students, staff,
 * professor agent) lives in the companion app.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/tokyo-night-dark.css';
import { SendHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { WidgetAPIClient } from '@/lib/api-client';
import { scrollParent, scrollToBottom } from '@/lib/scroll';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
}

function hex(value: string): string {
  return /^[0-9A-Fa-f]{6}$/.test(value) ? `#${value}` : '';
}

export default function UpBusinessChat({ apiBaseUrl }: { apiBaseUrl?: string }) {
  const params = useMemo(
    () => new URLSearchParams(typeof window !== 'undefined' ? window.location.search : ''),
    [],
  );
  const upApiKey = params.get('up_api_key') || '';
  const upId = params.get('up_id') || '';
  const teamName = params.get('team_name') || '';
  const darkParam = params.get('dark') ?? 'auto';
  const buttonColor = hex(params.get('buttonColor') || '');
  const userColor = hex(params.get('userMessageColor') || '');
  const agentColor = hex(params.get('agentMessageColor') || '');

  const apiClient = useMemo(() => new WidgetAPIClient(apiBaseUrl), [apiBaseUrl]);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const apply = (dark: boolean) => {
      document.documentElement.classList.toggle('dark', dark);
    };
    if (darkParam === 'true' || darkParam === 'false') {
      apply(darkParam === 'true');
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => apply(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [darkParam]);

  useEffect(() => {
    const end = endRef.current;
    if (end) scrollToBottom(scrollParent(end), 'smooth');
  }, [messages]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setBusy(true);
    try {
      const data = await apiClient.sendUpBusinessChatMessage({
        upApiKey,
        message: text,
        upId: upId || undefined,
        teamName: teamName || undefined,
        conversationId,
      });
      if (data.conversation_id) setConversationId(data.conversation_id);
      setMessages((prev) => [...prev, { role: 'assistant', content: data.response }]);
    } catch (error) {
      const m = error instanceof Error ? error.message : '';
      const content = m.includes('Network error')
        ? '🔌 Network error. Please check your internet connection.'
        : m.includes('timed out')
          ? '⏱️ Request timed out. Please try again.'
          : m.includes('Invalid or expired')
            ? '🔑 Your UP Business API key is invalid or expired. Please contact support.'
            : m.includes('Too many requests')
              ? '🚦 Too many requests. Please wait a moment before trying again.'
              : 'An error occurred while processing your message.';
      setMessages((prev) => [...prev, { role: 'assistant', content }]);
    } finally {
      setBusy(false);
    }
  };

  const sendBg = buttonColor || '#7C3AED';
  const userBg = userColor || '#7C3AED';

  return (
    <Card className="flex h-full flex-col !rounded-none !border-none">
      <style>
        {`
          .up-send { background-color: ${sendBg}; color: #fff; }
          .up-send:hover { opacity: 0.9; }
          .up-user { background-color: ${userBg}; color: #fff; }
          .up-agent { background-color: ${agentColor || 'var(--accent)'}; }
        `}
      </style>
      <CardHeader className="border-b">
        <CardTitle className="text-lg">UP Business Game</CardTitle>
        <p className="text-sm text-muted-foreground">{teamName || (upId ? `Team ${upId}` : 'Assistant')}</p>
      </CardHeader>

      <div className="flex flex-1 flex-col overflow-hidden">
        {!upApiKey ? (
          <CardContent className="flex flex-1 flex-col items-center justify-center text-center">
            <CardTitle className="text-xl">Authentication required</CardTitle>
            <p className="mt-2 text-sm text-muted-foreground">
              This widget needs a <code>up_api_key</code>.
            </p>
          </CardContent>
        ) : messages.length === 0 ? (
          <CardContent className="flex flex-1 flex-col items-center justify-center text-center">
            <CardTitle className="text-2xl">How can I help you with the UP Business Game?</CardTitle>
          </CardContent>
        ) : (
          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`rounded-lg px-4 py-3 ${m.role === 'user' ? 'up-user max-w-[80%]' : 'up-agent w-full'}`}>
                  {m.role === 'user' ? (
                    <div className="whitespace-pre-wrap break-words text-sm">{m.content}</div>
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
            {busy && (
              <div className="flex justify-start" role="status" aria-label="Thinking">
                <div className="flex space-x-2 rounded-lg bg-muted px-4 py-3">
                  <div className="h-2 w-2 animate-bounce rounded-full bg-gray-400"></div>
                  <div className="h-2 w-2 animate-bounce rounded-full bg-gray-400 [animation-delay:0.15s]"></div>
                  <div className="h-2 w-2 animate-bounce rounded-full bg-gray-400 [animation-delay:0.3s]"></div>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}

        <CardFooter className="mx-auto w-full flex-col gap-4 px-6 pb-6 pt-0 sm:max-w-4xl">
          <form
            className="w-full"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Type your question..."
              aria-label="Type your question"
              className="min-h-20 w-full resize-none !text-base"
            />
            <div className="mt-4 flex justify-end">
              <Button
                type="submit"
                disabled={busy || !input.trim() || !upApiKey}
                variant="primary"
                className="up-send flex items-center gap-2 rounded-full"
              >
                Send
                <SendHorizontal />
              </Button>
            </div>
          </form>
        </CardFooter>
      </div>
    </Card>
  );
}
