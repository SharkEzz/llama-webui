import type { ChatMessage } from '@llama-webui/shared';
import { Check, Copy, RotateCcw } from 'lucide-react';
import { memo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { copy } from '@/lib/clipboard';
import { Markdown } from './Markdown';
import { MessageStats } from './MessageStats';
import { Reasoning } from './Reasoning';

interface MessageProps {
  message: ChatMessage;
  /** Text being written (streaming reply). */
  live?: { content: string; reasoning: string } | undefined;
  canRegenerate: boolean;
  onRegenerate: () => void;
}

/** A message of the thread; memo: while a reply streams, only that reply renders again. */
export const Message = memo(function Message({ message, live, canRegenerate, onRegenerate }: MessageProps) {
  const [copied, setCopied] = useState(false);
  if (message.role === 'user')
    return (
      <div className="ml-auto max-w-[85%] rounded-lg bg-muted px-4 py-2.5 text-sm leading-6 whitespace-pre-wrap">
        {message.content}
      </div>
    );

  const content = live ? live.content : message.content;
  const reasoning = live ? live.reasoning : message.reasoning;
  const writing = live !== undefined;
  return (
    <div className="group flex flex-col gap-1 text-sm">
      {reasoning && <Reasoning text={reasoning} writing={writing && !content} />}
      {content ? (
        <Markdown text={content} />
      ) : (
        writing && !reasoning && <p className="animate-pulse text-muted-foreground">…</p>
      )}
      {message.status === 'stopped' && (
        <Badge variant="outline" className="w-fit">
          stopped
        </Badge>
      )}
      {message.status === 'error' && (
        <p className="flex items-start gap-2 text-destructive">
          <Badge variant="destructive" className="shrink-0">
            error
          </Badge>
          <span>{message.error}</span>
        </p>
      )}
      {!writing && (
        <div className="flex items-center gap-1">
          {message.stats && <MessageStats stats={message.stats} />}
          <div className="ml-auto flex gap-1 opacity-60 transition-opacity group-hover:opacity-100">
            {content && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Copy the reply"
                onClick={() =>
                  void copy(content).then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  })
                }
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            )}
            {canRegenerate && (
              <Button variant="ghost" size="icon-xs" aria-label="Regenerate the reply" onClick={onRegenerate}>
                <RotateCcw />
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
