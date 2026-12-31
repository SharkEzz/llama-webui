import type { Settings, SetupReport } from '@llama-webui/shared';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/api';
import { useProfiles } from '@/lib/profiles';
import type { SettingsChange, SettingsErrors } from '@/lib/settings';
import { getSetup } from '@/lib/setup';
import { useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';
import { BenchStep, BinaryStep, GpuStep, MachineStep, ModelsStep, NetworkStep, ProfileStep } from './steps';

/**
 * First-run checklist, on one page: two required steps (llama-server, models folder), the rest optional.
 * “Finish” records `onboardingDone`; `/` then shows the Dashboard. Until the required steps are done, “Skip for now”
 * records it too: the Dashboard also follows a llama-server started outside the app.
 */
export function SetupChecklist({
  settings,
  errors,
  save,
  onFinish,
}: {
  settings: Settings;
  errors: SettingsErrors;
  save: (change: SettingsChange, o?: { quiet?: boolean }) => Promise<boolean>;
  onFinish: () => void;
}) {
  const [report, setReport] = useState<SetupReport | null>(null);
  // The first load starts with the mount
  const [loading, setLoading] = useState(true);

  // Only the report asked for last is shown: an earlier one can end after it, and was read before the last change.
  const asked = useRef(0);
  const load = useCallback(() => {
    const turn = ++asked.current;
    const isLast = () => turn === asked.current;
    return getSetup()
      .then(
        (next) => isLast() && setReport(next),
        (e: unknown) => isLast() && toast.error(errorMessage(e)),
      )
      .finally(() => isLast() && setLoading(false));
  }, []);
  const refresh = useCallback(() => {
    setLoading(true);
    return load();
  }, [load]);

  useEffect(() => void load(), [load]);

  // Every step: the setup report, the machine checks (Tuning store) and the profiles.
  const checkAgain = () => {
    void useTuning.getState().loadChecks(null);
    void useProfiles.getState().reload();
    void refresh();
  };

  const saveAndCheck = async (change: SettingsChange) => {
    if (await save(change)) await refresh();
  };
  const steps = { report, settings, errors, save: saveAndCheck };
  const required = report ? [report.binary.path !== null, report.models.exists].filter(Boolean).length : 0;
  const finish = () => void save({ onboardingDone: true }, { quiet: true }).then((ok) => ok && onFinish());

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <h1 className="text-3xl font-semibold tracking-tight">Welcome to llama-webui</h1>
          <p className="max-w-prose text-muted-foreground">
            A few checks so llama-server runs well on this machine. Only the first two are required; everything else can
            be done later, from Settings or the System page.
          </p>
        </div>
        <Button variant="ghost" size="sm" disabled={loading} onClick={checkAgain}>
          <RefreshCw className={cn(loading && 'animate-spin')} /> Check again
        </Button>
      </header>

      <BinaryStep {...steps} />
      <ModelsStep {...steps} />
      <BenchStep report={report} />
      <GpuStep {...steps} />
      <MachineStep />
      <ProfileStep />
      <NetworkStep report={report} />

      <GlassCard>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            {report?.ready
              ? 'Required steps done. You can come back to this checklist from Settings.'
              : `${required} of 2 required steps done: llama-server and the models folder. You can skip them and come back to this checklist from Settings.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {report && !report.ready && (
              <Button variant="ghost" onClick={finish}>
                Skip for now
              </Button>
            )}
            <Button disabled={!report?.ready} onClick={finish}>
              Finish <ArrowRight />
            </Button>
          </div>
        </div>
      </GlassCard>
    </div>
  );
}
