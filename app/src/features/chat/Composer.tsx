import { defer } from '@llama-webui/shared';
import { ArrowUp, Square } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

interface ComposerProps {
  canSend: boolean;
  streaming: boolean;
  /** Whether the message was sent: the box keeps one that was not. */
  onSend: (text: string) => Promise<boolean>;
  onStop: () => void;
}

/** Input box: Enter sends, Shift+Enter adds a new line; Stop during a reply. */
export function Composer({ canSend, streaming, onSend, onStop }: ComposerProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (!canSend || streaming || sending || !text.trim()) return;
    setSending(true);
    using _sending = defer(() => setSending(false));
    // What was typed meanwhile stays.
    if (await onSend(text)) setText((now) => (now === text ? '' : now));
  };
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-2">
      {!canSend && (
        <Alert>
          <AlertDescription>
            <p>
              llama-server is not ready: start a profile from the{' '}
              <Link to="/server" className="underline underline-offset-4">
                Server
              </Link>{' '}
              page to chat.
            </p>
          </AlertDescription>
        </Alert>
      )}
      <div className="relative">
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder="Your message (Enter to send, Shift+Enter for a new line)"
          disabled={!canSend}
          aria-label="Message"
          className="max-h-60 min-h-12 resize-none bg-card pr-14 backdrop-blur-(--surface-blur)"
        />
        <div className="absolute right-2 bottom-2">
          {streaming ? (
            <Button size="icon-sm" variant="secondary" aria-label="Stop the reply" onClick={onStop}>
              <Square />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              aria-label="Send"
              disabled={!canSend || sending || !text.trim()}
              onClick={() => void submit()}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
