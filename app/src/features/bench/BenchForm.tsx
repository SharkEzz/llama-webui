import { Play } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { GlassCard } from '@/components/glass/GlassCard';
import { Button } from '@/components/ui/button';
import { useBench } from '@/lib/bench';
import { useFlags } from '@/lib/flags';
import { useProfiles } from '@/lib/profiles';
import { useServer } from '@/lib/server';
import { confirmName, ignoredFlags, runDisabled } from './benchFormLook';
import {
  DeviceFields,
  ExtraFlags,
  IgnoredAlert,
  ModelFields,
  OverrideField,
  RunFlags,
  SourceFields,
  StopServerDialog,
  TestSizes,
} from './BenchFormSections';

/** Run form: model, tool, one field per flag, other server flags; asks for confirmation if the server is running. */
export function BenchForm() {
  const form = useBench((s) => s.form);
  const errors = useBench((s) => s.errors);
  const devices = useBench((s) => s.devices);
  const live = useBench((s) => s.live);
  const launching = useBench((s) => s.launching);
  const setForm = useBench((s) => s.setForm);
  const profiles = useProfiles((s) => s.profiles);
  const reloadProfiles = useProfiles((s) => s.reload);
  const server = useServer((s) => s.view);
  const { catalog } = useFlags();
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    void reloadProfiles();
    void useBench.getState().loadDevices();
  }, [reloadProfiles]);

  const external = server?.state.kind === 'external';
  const ignored = useMemo(() => ignoredFlags(form.serverArgs, catalog), [form.serverArgs, catalog]);

  const launch = async (stopServer = false) => {
    const r = await useBench.getState().launch(stopServer);
    if (r === 'confirm') setConfirm(confirmName(server?.state));
  };

  const section = { form, errors, setForm };

  return (
    <GlassCard title="New benchmark" icon={Play}>
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          void launch();
        }}
      >
        <SourceFields
          form={form}
          profiles={profiles}
          onProfile={(id) => void useBench.getState().fromProfile(id)}
          setForm={setForm}
        />
        <ModelFields {...section} />
        <RunFlags {...section} />
        <DeviceFields {...section} devices={devices} />
        <OverrideField {...section} />
        <TestSizes {...section} />
        <ExtraFlags {...section} />
        {form.kind === 'bench' && ignored.length > 0 && <IgnoredAlert ignored={ignored} />}

        <div className="flex items-center justify-end gap-3">
          {external && (
            <p className="text-xs text-muted-foreground">An external llama-server is running: stop it first.</p>
          )}
          <Button type="submit" disabled={runDisabled({ live, launching, external, modelPath: form.modelPath })}>
            <Play /> Run
          </Button>
        </div>
      </form>

      <StopServerDialog
        name={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          void launch(true);
        }}
      />
    </GlassCard>
  );
}
