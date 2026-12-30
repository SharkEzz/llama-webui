import { shellQuote } from '@llama-webui/shared';
import { Pin } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/api';
import { flagNames, useFlags } from '@/lib/flags';
import { updateProfile, useProfiles } from '@/lib/profiles';
import { useServer } from '@/lib/server';
import { moeCachePin, pinnedInput } from './pinMoeCache';

/** Offers to write in the profile the arguments `--moe-cache-fit` picked at this launch. */
export function MoeCachePin() {
  const view = useServer((s) => s.view);
  const profiles = useProfiles((s) => s.profiles);
  const { catalog } = useFlags();
  const [saving, setSaving] = useState(false);
  const pin = moeCachePin(view, profiles);
  if (pin === null) return null;

  const save = async () => {
    setSaving(true);
    try {
      // Reread first: the profile may have been changed in another tab.
      await useProfiles.getState().reload();
      const now = moeCachePin(useServer.getState().view, useProfiles.getState().profiles);
      if (now === null || now.changed) {
        toast.error('The profile has changed since this launch: nothing was pinned');
        return;
      }
      await updateProfile(now.profile.id, pinnedInput(now, flagNames(catalog)));
      toast.success(`Pinned in “${now.profile.name}”, used from the next launch`);
      await useProfiles.getState().reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="MoE cache" className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          Picked by <span className="font-mono">--moe-cache-fit</span>
        </h3>
        <Button variant="secondary" size="sm" disabled={saving || pin.changed} onClick={() => void save()}>
          <Pin /> Pin in the profile
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-md bg-well p-3 font-mono text-xs leading-5 break-all whitespace-pre-wrap text-foreground/90 inset-shadow-well">
        {shellQuote(pin.picked)}
      </pre>
      <p className="text-xs text-muted-foreground">
        {pin.changed
          ? `“${pin.profile.name}” has changed since this launch. Restart it to pin what llama-server picks for it now.`
          : 'llama-server picks these at each launch, from the memory free at that time. Pinned, they stay the same: if less memory is free at a later launch, the model may not load.'}
      </p>
    </section>
  );
}
