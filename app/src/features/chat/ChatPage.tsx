import { contextUsed, servesRequests } from '@llama-webui/shared';
import { MessagesSquare, SlidersHorizontal } from 'lucide-react';
import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { GLASS } from '@/components/glass/glass';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { errorMessage } from '@/lib/api';
import { useChat } from '@/lib/chat';
import { formatInt } from '@/lib/format';
import { useServer } from '@/lib/server';
import { stem } from '@/lib/stem';
import { useDrawer } from '@/lib/useDrawer';
import { cn } from '@/lib/utils';
import { onOpen, useWs } from '@/lib/ws';
import { Composer } from './Composer';
import { ConversationList } from './ConversationList';
import { SamplingPanel } from './SamplingPanel';
import { Thread } from './Thread';
import { type ServerProps, useServerProps } from './useServerProps';

/** Context used by the conversation after the last reply (cached prompt + new prompt + reply) out of the server's. */
function ContextGauge({ props }: { props: ServerProps | null }) {
  const current = useChat((s) => s.current);
  const nCtx = props?.default_generation_settings?.n_ctx;
  const last = current?.messages.findLast((m) => m.role === 'assistant' && m.stats);
  if (!nCtx || !last?.stats) return null;
  const used = contextUsed(last.stats);
  const pct = Math.min(100, (used / nCtx) * 100);
  const high = pct >= 85;
  return (
    <div
      className="flex min-w-48 flex-col gap-1 max-md:flex-1"
      title="Conversation so far (cached prompt, new message and the last reply), out of the server context"
    >
      <div className={cn('flex justify-between gap-3 num text-xs', high ? 'text-warning' : 'text-muted-foreground')}>
        <span>Context</span>
        <span>
          {formatInt(used)} / {formatInt(nCtx)} tokens
        </span>
      </div>
      <Progress value={pct} aria-label="Context used" />
      {high && <p className="text-xs text-warning">Almost full: start a new conversation.</p>}
    </div>
  );
}

/** Chat with the active llama-server: conversations, streaming thread, per-conversation settings. */
export function ChatPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  // Selectors, not the whole store: the page renders again on a new conversation, not on each flush of a reply
  const currentId = useChat((s) => s.current?.id);
  const title = useChat((s) => s.current?.title);
  const modelPath = useChat((s) => s.current?.modelPath);
  const streaming = useChat((s) => s.streaming !== null && s.streaming.conversationId === s.current?.id);
  const loadList = useChat((s) => s.loadList);
  const open = useChat((s) => s.open);
  const reopen = useChat((s) => s.reopen);
  const create = useChat((s) => s.create);
  const send = useChat((s) => s.send);
  const stop = useChat((s) => s.stop);
  const canSend = useServer((s) => servesRequests(s.view?.state));
  const props = useServerProps();
  const drawer = useDrawer();
  const convId = id && Number.isInteger(Number(id)) ? Number(id) : null;

  useEffect(() => void loadList(), [loadList]);
  useEffect(() => void open(convId), [convId, open]);
  useEffect(() => onOpen(useWs, () => void reopen()), [reopen]);

  /** Whether the message was sent: to the conversation of the address, or to a new one without any. */
  const onSend = async (text: string): Promise<boolean> => {
    try {
      if (convId === null) {
        const created = await create();
        void navigate(`/chat/${created}`, { replace: true });
      } else if (currentId !== convId) {
        // Not read yet, or llama-webui did not answer: never sent to another one.
        await open(convId);
        if (useChat.getState().current?.id !== convId) return false;
      }
      return await send(text);
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };

  const serving = props?.model_path ? stem(props.model_path) : null;
  const started = modelPath ? stem(modelPath) : null;
  const conversations = (
    <ConversationList
      onNew={() => void create().then((n) => navigate(`/chat/${n}`))}
      onDeleted={(d) => {
        if (d === convId) void navigate('/chat', { replace: true });
      }}
    />
  );

  return (
    <div className="grid h-[calc(100dvh-5.5rem)] grid-cols-1 gap-4 md:grid-cols-[13rem_minmax(0,1fr)]">
      <aside className={cn(GLASS, 'flex min-h-0 flex-col p-2 max-md:hidden')}>{conversations}</aside>

      <section className={cn(GLASS, 'flex min-h-0 flex-col gap-2 p-4')}>
        <header className="flex flex-wrap items-start justify-between gap-2">
          {/* On a phone, two rows: the conversations (a drawer there) and the title, then the gauge and the settings. */}
          <div className="flex min-w-0 items-center gap-2 max-md:w-full">
            <Sheet {...drawer}>
              <SheetTrigger
                render={
                  <Button variant="secondary" size="icon" className="shrink-0 md:hidden" aria-label="Conversations" />
                }
              >
                <MessagesSquare />
              </SheetTrigger>
              <SheetContent side="left">
                <SheetHeader>
                  <SheetTitle>Conversations</SheetTitle>
                </SheetHeader>
                <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">{conversations}</div>
              </SheetContent>
            </Sheet>
            <div className="min-w-0">
              <h1 className="truncate text-2xl font-semibold tracking-tight">{title ?? 'Chat'}</h1>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {started ?? serving ?? 'No model loaded'}
                {started && serving && started !== serving && (
                  <span className="ml-2 font-sans">— the server now serves {serving}</span>
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3 max-md:w-full">
            <ContextGauge props={props} />
            {currentId !== undefined && (
              <Sheet>
                <SheetTrigger render={<Button variant="secondary" size="sm" />}>
                  <SlidersHorizontal /> Settings
                </SheetTrigger>
                <SheetContent className="overflow-y-auto">
                  <SheetHeader>
                    <SheetTitle>Conversation settings</SheetTitle>
                    <SheetDescription>Applied from the next reply.</SheetDescription>
                  </SheetHeader>
                  <div className="px-4 pb-4">
                    <SamplingPanel props={props} />
                  </div>
                </SheetContent>
              </Sheet>
            )}
          </div>
        </header>
        <Thread canSend={canSend} />
        <Composer canSend={canSend} streaming={streaming} onSend={onSend} onStop={() => void stop()} />
      </section>
    </div>
  );
}
