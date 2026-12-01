import { isPresetUrl, PRESET_URL_REFUSED } from '@llama-webui/shared';
import { Result } from 'effect';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api';
import { fetchPreset } from '@/lib/presets';
import { sourceOf } from './importFile';

/**
 * **From a URL…**: a raw GitHub or gist link, fetched by the server. What it gives goes to the same review as a file
 * (`onFetched`, with the address read); a link refused, a fetch that fails or a text that is not a preset source stays
 * here, under the field.
 */
export function FetchPreset({
  open,
  onOpenChange,
  onFetched,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFetched: (fetched: { from: string; source: string }) => void;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const link = url.trim();

  const submit = async () => {
    if (!isPresetUrl(link)) {
      setError(PRESET_URL_REFUSED);
      return;
    }
    setFetching(true);
    setError(null);
    try {
      const fetched = await fetchPreset(link);
      Result.match(sourceOf(fetched.source), {
        onFailure: (reason) => setError(`This file ${reason}`),
        onSuccess: (source) => {
          setUrl('');
          onFetched({ from: fetched.url, source });
        },
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setFetching(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import a preset from a URL</DialogTitle>
          <DialogDescription>Its source is shown for review before it comes in.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (link !== '' && !fetching) void submit();
          }}
        >
          <Input
            type="url"
            autoFocus
            aria-label="Preset URL"
            aria-invalid={error !== null}
            aria-describedby="preset-url-hint"
            placeholder="https://raw.githubusercontent.com/…"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              // The form submits on Enter: not while a composition is under way
              if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
            }}
          />
          <p id="preset-url-hint" className="text-xs text-muted-foreground">
            A raw GitHub or gist link
          </p>
          {error && (
            <p role="alert" className="text-sm wrap-break-word text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="mt-3">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={link === '' || fetching}>
              {fetching ? 'Fetching…' : 'Fetch'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
