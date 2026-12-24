import {
  type BenchDevice,
  benchArgIssue,
  CACHE_TYPES,
  FLASH_ATTN,
  SPLIT_MODES,
  serverArgIssue,
} from '@llama-webui/shared';
import { TriangleAlert } from 'lucide-react';
import { ArgsEditor } from '@/components/args/ArgsEditor';
import { EnvEditor } from '@/components/args/EnvEditor';
import { SpecTypeField } from '@/components/args/SpecTypeField';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { BenchForm as Form, FormField } from '@/lib/bench';
import { FieldMessage, OptionField, PathField, TextField } from './BenchFields';
import {
  argsFieldError,
  draftPatch,
  envFieldError,
  fieldProps,
  KIND_HINTS,
  shownDevices,
  type TextKey,
  toggleDevice,
} from './benchFormLook';

/* The sections of the benchmark form, in the order the form shows them. Each one reads the form from its props. */

interface SectionProps {
  form: Form;
  errors: Partial<Record<FormField, string>>;
  setForm: (patch: Partial<Form>) => void;
}

const NO_PROFILE = '__none';

/** The profile to start from and the tool. */
export function SourceFields({
  form,
  profiles,
  onProfile,
  setForm,
}: Omit<SectionProps, 'errors'> & {
  profiles: ReadonlyArray<{ id: number; name: string }>;
  onProfile: (id: number | null) => void;
}) {
  const profileItems = [
    { value: NO_PROFILE, label: 'None: model and flags' },
    ...profiles.map((p) => ({ value: String(p.id), label: p.name })),
  ];
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <Label>Start from a profile</Label>
        <Select
          items={profileItems}
          value={form.profileId === null ? NO_PROFILE : String(form.profileId)}
          onValueChange={(v) => onProfile(v && v !== NO_PROFILE ? Number(v) : null)}
        >
          <SelectTrigger className="w-full" aria-label="Starting profile">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {profileItems.map((i) => (
              <SelectItem key={i.value} value={i.value}>
                {i.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">Prefills the model and flags; the profile is not modified.</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label>Tool</Label>
        <Tabs value={form.kind} onValueChange={(v: Form['kind']) => setForm({ kind: v })}>
          <TabsList className="h-9 w-full p-1 *:px-3">
            <TabsTrigger value="bench">llama-bench</TabsTrigger>
            <TabsTrigger value="server">Server</TabsTrigger>
          </TabsList>
        </Tabs>
        <p className="text-xs text-muted-foreground">{KIND_HINTS[form.kind].tool}</p>
      </div>
    </div>
  );
}

/** The model, its projector, the draft model and the speculative decoding. */
export function ModelFields({ form, errors, setForm }: SectionProps) {
  const { ignored } = KIND_HINTS[form.kind];
  return (
    <>
      <PathField
        label="Model"
        kind="model"
        error={errors.modelPath}
        {...fieldProps(form, errors, setForm, 'modelPath')}
        onPick={(p) => setForm({ modelPath: p })}
      />
      <PathField
        label="Projector (optional)"
        kind="mmproj"
        error={errors.mmprojPath}
        hint={ignored}
        {...fieldProps(form, errors, setForm, 'mmprojPath')}
        onPick={(p) => setForm({ mmprojPath: p })}
      />
      <PathField
        label="Draft model (optional)"
        kind="draft"
        error={errors.draftPath}
        hint={ignored}
        {...fieldProps(form, errors, setForm, 'draftPath')}
        // An empty spec type gets the one the draft calls for.
        onPick={(p, draftType) => setForm(draftPatch(p, draftType, form.specType))}
      />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bench-specType">Speculative decoding (optional)</Label>
        <SpecTypeField
          id="bench-specType"
          value={form.specType}
          onChange={(text) => setForm({ specType: text })}
          error={errors.specType}
        />
        {ignored && <FieldMessage hint={ignored} />}
      </div>
    </>
  );
}

/** The flags of a run: layers, threads, batches, split, flash attention, cache types. */
export function RunFlags({ form, errors, setForm }: SectionProps) {
  const field = (k: TextKey) => fieldProps(form, errors, setForm, k);
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      <TextField label="-ngl" hint="number, all or auto" error={errors.ngl} {...field('ngl')} />
      <TextField label="-ncmoe" error={errors.ncmoe} {...field('ncmoe')} />
      <TextField label="-t" hint="threads" error={errors.t} {...field('t')} />
      <TextField label="-b" error={errors.b} {...field('b')} />
      <TextField label="-ub" error={errors.ub} {...field('ub')} />
      <OptionField
        label="-sm"
        options={SPLIT_MODES}
        value={form.sm}
        error={errors.sm}
        onChange={(v) => setForm({ sm: v })}
      />
      <OptionField
        label="-fa"
        options={FLASH_ATTN}
        value={form.fa}
        error={errors.fa}
        onChange={(v) => setForm({ fa: v })}
      />
      <OptionField
        label="-ctk"
        options={CACHE_TYPES}
        value={form.ctk}
        error={errors.ctk}
        onChange={(v) => setForm({ ctk: v })}
      />
      <OptionField
        label="-ctv"
        options={CACHE_TYPES}
        value={form.ctv}
        error={errors.ctv}
        onChange={(v) => setForm({ ctv: v })}
      />
    </div>
  );
}

/** The devices (-dev) and the split between them (-ts). */
export function DeviceFields({
  form,
  errors,
  setForm,
  devices,
}: SectionProps & { devices: readonly BenchDevice[] | null }) {
  const shown = shownDevices(devices, form.dev);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">-dev and -ts</legend>
      {devices === null ? (
        <p className="text-xs text-muted-foreground">Reading devices…</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No devices read (llama-bench not found?): the choice stays automatic.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
          {shown.map((d) => {
            const on = form.dev.includes(d.id);
            return (
              <div key={d.id} className="flex items-center gap-3">
                <Checkbox
                  id={`dev-${d.id}`}
                  checked={on}
                  onCheckedChange={(c) => setForm({ dev: toggleDevice(form.dev, d.id, c) })}
                />
                <Label htmlFor={`dev-${d.id}`} className="min-w-0 flex-1 font-normal">
                  <span className="font-mono text-xs">{d.id}</span>
                  {d.badge && <Badge variant="outline">{d.badge}</Badge>}
                  <span className="truncate text-muted-foreground" title={d.label}>
                    {d.label}
                  </span>
                </Label>
                {on && (
                  <Input
                    className="h-7 w-16 font-mono text-xs"
                    aria-label={`-ts proportion for ${d.id}`}
                    placeholder="ts"
                    value={form.ts[d.id] ?? ''}
                    onChange={(e) => setForm({ ts: { ...form.ts, [d.id]: e.target.value } })}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      {form.dev.length === 0 && (
        <div className="flex items-center gap-3">
          <Label htmlFor="bench-tsAll" className="font-mono text-xs font-normal">
            -ts
          </Label>
          <Input
            id="bench-tsAll"
            className="h-7 w-40 font-mono text-xs"
            placeholder="e.g. 3,1"
            aria-invalid={errors.ts ? true : undefined}
            value={form.tsAll}
            onChange={(e) => setForm({ tsAll: e.target.value })}
          />
        </div>
      )}
      <FieldMessage
        error={errors.dev ?? errors.ts}
        hint="Nothing checked: the tool picks the devices, -ts in their order. Devices checked: -ts per device, in the order checked."
      />
    </fieldset>
  );
}

/** The tensor overrides (-ot). */
export function OverrideField({ form, errors, setForm }: SectionProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="bench-ot">-ot</Label>
      <Textarea
        {...fieldProps(form, errors, setForm, 'ot')}
        rows={2}
        className="font-mono text-xs"
        placeholder="one rule per line, e.g. exps=CPU"
      />
      <FieldMessage error={errors.ot} />
    </div>
  );
}

/** The size of the test: prompt, generated tokens, repetitions. */
export function TestSizes({ form, errors, setForm }: SectionProps) {
  const field = (k: TextKey) => fieldProps(form, errors, setForm, k);
  return (
    <div className="grid grid-cols-3 gap-4">
      <TextField label="-p" hint="prompt tokens" error={errors.p} {...field('p')} />
      <TextField label="-n" hint="generated tokens" error={errors.n} {...field('n')} />
      <TextField label="-r" hint="repetitions" error={errors.r} {...field('r')} />
    </div>
  );
}

/** The other server flags, the llama-bench flags and the environment variables. */
export function ExtraFlags({ form, errors, setForm }: SectionProps) {
  const hints = KIND_HINTS[form.kind];
  const envError = envFieldError(form.env, errors.env);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bench-serverArgs">Other server flags</Label>
        <ArgsEditor
          id="bench-serverArgs"
          value={form.serverArgs}
          onChange={(text) => setForm({ serverArgs: text })}
          rows={3}
          fixed
          placeholder="--jinja -c 40000 --spec-draft-n-max 3"
          issue={serverArgIssue}
        />
        <FieldMessage
          error={argsFieldError(form.serverArgs, serverArgIssue, errors.serverArgs)}
          hint={hints.serverArgs}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bench-benchArgs">llama-bench flags</Label>
        <ArgsEditor
          id="bench-benchArgs"
          value={form.benchArgs}
          onChange={(text) => setForm({ benchArgs: text })}
          rows={3}
          fixed
          placeholder="--numa distribute --prio 2"
          issue={benchArgIssue}
          catalog={false}
        />
        <FieldMessage error={argsFieldError(form.benchArgs, benchArgIssue, errors.benchArgs)} hint={hints.benchArgs} />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="bench-env">Environment variables</Label>
        <EnvEditor
          id="bench-env"
          value={form.env}
          onChange={(text) => setForm({ env: text })}
          hint="One variable per line, KEY=value. Added to the variables of Settings and of the source profile, which they override."
          rows={3}
        />
        {envError && <p className="text-xs text-destructive">{envError}</p>}
      </div>
    </>
  );
}

/** What a llama-bench run of these server flags leaves out. */
export function IgnoredAlert({ ignored }: { ignored: ReadonlyArray<{ flag: string; why: string }> }) {
  return (
    <Alert>
      <TriangleAlert />
      <AlertTitle>llama-bench will not reproduce the whole profile</AlertTitle>
      <AlertDescription>
        <ul className="list-disc pl-4">
          {ignored.map((i) => (
            <li key={i.flag}>
              <span className="font-mono">{i.flag}</span>: {i.why}
            </li>
          ))}
        </ul>
        Its generation throughput is not directly comparable to a server run’s.
      </AlertDescription>
    </Alert>
  );
}

/** Asks before stopping the running profile for the run; `name` null: closed. */
export function StopServerDialog({
  name,
  onCancel,
  onConfirm,
}: {
  name: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={name !== null} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Stop llama-server?</AlertDialogTitle>
          <AlertDialogDescription>
            Profile “{name}” will be stopped during the benchmark, then restarted with the same command at the end, even
            if the run fails or is cancelled. Chat is unavailable in the meantime.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Stop and run</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
