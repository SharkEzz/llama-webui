import type { QualityItemStatus } from '@llama-webui/shared';
import { lazy, Suspense, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { replyLabel, splitAtAnswer } from './answerLine';

// The chat's renderer, loaded with the first reply shown: its highlighter stays out of the Quality page's chunk.
const Markdown = lazy(async () => ({ default: (await import('@/features/chat/Markdown')).Markdown }));

/**
 * A reply rendered as the chat renders one, the line the grader read highlighted; “Raw” shows the text as it came
 * (a long reply keeps its start and end around a `[… N bytes cut …]` marker).
 */
export function ReplyView({
  content,
  status,
  className,
}: {
  content: string;
  status: QualityItemStatus;
  className?: string;
}) {
  const [raw, setRaw] = useState(false);
  const split = splitAtAnswer(content);
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{replyLabel(content, status)}</span>
        <Button variant="ghost" size="xs" aria-pressed={raw} onClick={() => setRaw((r) => !r)}>
          {raw ? 'Rendered' : 'Raw'}
        </Button>
      </div>
      {raw ? (
        <pre className="max-h-[32rem] overflow-auto rounded-md bg-well p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap inset-shadow-well">
          {content}
        </pre>
      ) : (
        <div className="max-h-[32rem] overflow-auto rounded-md bg-well px-3 py-2 text-sm leading-6 wrap-anywhere inset-shadow-well">
          <Suspense fallback={<pre className="font-mono text-xs whitespace-pre-wrap">{content}</pre>}>
            {split === null ? (
              <Markdown text={content} />
            ) : !split.standalone ? (
              // Inside a block (a list, a code block): the reply whole, the line the grader read recalled under it.
              <>
                <Markdown text={content} />
                <div className="-mx-1.5 mt-2 rounded-md border-l-2 border-tone-blue bg-tone-blue/10 px-1.5 font-mono text-xs leading-6">
                  <span className="text-muted-foreground">Graded line: </span>
                  {split.line.trim()}
                </div>
              </>
            ) : (
              <>
                {split.before.trim() !== '' && <Markdown text={split.before} />}
                <div className="-mx-1.5 my-1 rounded-md border-l-2 border-tone-blue bg-tone-blue/10 px-1.5">
                  <Markdown text={split.line} />
                </div>
                {split.after.trim() !== '' && <Markdown text={split.after} />}
              </>
            )}
          </Suspense>
        </div>
      )}
    </div>
  );
}
