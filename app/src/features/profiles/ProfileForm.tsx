import {
  DEFAULT_SETTINGS,
  defer,
  type DraftType,
  type Profile,
  profileModelPath,
  reservedFlag,
  type Settings,
  specTypeFor,
} from '@llama-webui/shared';
import { Copy, Download, Play, Save, Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { type BlockerFunction, useBeforeUnload, useBlocker } from 'react-router';
import { toast } from 'sonner';
import { ArgsEditor } from '@/components/args/ArgsEditor';
import { parseArgs, parseEnv } from '@/components/args/argsText';
import { EnvEditor } from '@/components/args/EnvEditor';
import { specTypeError } from '@/components/args/specType';
import { SpecTypeField } from '@/components/args/SpecTypeField';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import { ModelPicker } from '@/features/models/ModelPicker';
import { errorMessage } from '@/lib/api';
import { type PickerKind, useModels } from '@/lib/models';
import { createProfile, deleteProfile, duplicateProfile, type NewProfile, updateProfile } from '@/lib/profiles';
import { isRunning, restartServer, startProfile, useServer } from '@/lib/server';
import {
  commandChanged,
  type Draft,
  draftOf,
  followSaved,
  type FormState,
  isOutdated,
  keepsForm,
  sameDraft,
} from './draft';
import { type FieldErrors, fieldErrors } from './errors';

interface ProfileFormProps {
  profile: Profile | null;
  settings: Settings | null;
  /** Resolves once the saved profile is the one shown. */
  onSaved: (p: Profile) => Promise<void>;
  onDeleted: () => void;
  /** The saved profile the form holds unsaved edits of; null without any. */
  onEdited: (p: Profile | null) => void;
  /** Initial values of a new profile (“Create profile” from the Models page). */
  initial?: Partial<Draft> | undefined;
}

export function ProfileForm({ profile, settings, onSaved, onDeleted, onEdited, initial }: ProfileFormProps) {
  const [form, setForm] = useState<FormState>(() => ({ draft: draftOf(profile, initial), base: profile }));
  // The profile was saved by someone else: taken in the render that sees it, unless the form was edited.
  const followed = followSaved(form, profile);
  if (followed !== form) setForm(followed);
  const { draft, base } = followed;
  const outdated = isOutdated(followed, profile);
  const setDraft = (f: (d: Draft) => Draft) => setForm((now) => ({ ...now, draft: f(now.draft) }));
  const models = useModels((s) => s.list);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [saving, setSaving] = useState(false);
  const [restartAsk, setRestartAsk] = useState(false);
  const view = useServer((s) => s.view);
  const isActive = profile !== null && view?.profileId === profile.id && isRunning(view);
  // Until llama-server is gone, the server refuses to start another profile and to delete this one.
  const stopping = view?.state.kind === 'stopping';
  const inUse = isActive || (stopping && view.state.profileId === profile?.id);
  const dirty = useMemo(() => !sameDraft(draft, draftOf(base)), [draft, base]);
  // The fields a new profile is opened with are not an edit.
  const edited = base === null ? !sameDraft(draft, draftOf(null, initial)) : dirty;
  // An address that keeps this form on screen loses nothing.
  const blocks = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      edited &&
      !(
        nextLocation.pathname === currentLocation.pathname &&
        keepsForm(base, currentLocation.search, nextLocation.search)
      ),
    [edited, base],
  );
  const blocker = useBlocker(blocks);
  const editedBase = edited ? base : null;
  useEffect(() => {
    onEdited(editedBase);
    return () => onEdited(null);
  }, [editedBase, onEdited]);
  useBeforeUnload((e) => {
    if (edited) e.preventDefault();
  });

  const set = (k: keyof Draft) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [k]: e.target.value }));
  const args = parseArgs(draft.args);
  const env = parseEnv(draft.env);
  const specTypeProblem = specTypeError(draft.specType);
  // Reserved flags and an invalid spec type: the fields already flag them, the API would reject them.
  const blocked =
    !Array.isArray(args) || args.some((a) => reservedFlag(a)) || 'error' in env || specTypeProblem !== undefined;

  const save = async () => {
    if (blocked || !Array.isArray(args) || 'error' in env) return;
    const port = draft.port.trim();
    // An empty optional field is left out: the profile then takes the value of the settings.
    const optional = (key: 'mmproj' | 'draft' | 'specType' | 'cwd' | 'host') => {
      const value = draft[key].trim();
      return value ? { [key]: value } : {};
    };
    const input: NewProfile = {
      name: draft.name.trim(),
      model: draft.model.trim(),
      ...optional('mmproj'),
      ...optional('draft'),
      ...optional('specType'),
      ...optional('cwd'),
      ...optional('host'),
      ...(port ? { port: Number(port) } : {}),
      args,
      env,
    };
    setSaving(true);
    using _saving = defer(() => setSaving(false));
    try {
      const saved = profile ? await updateProfile(profile.id, input) : await createProfile(input);
      setErrors({});
      // What was typed while it was being saved stays, as an edit of the saved version.
      setForm((now) => ({ draft: now.draft === draft ? draftOf(saved) : now.draft, base: saved }));
      toast.success(profile ? 'Profile saved' : 'Profile created');
      // The running server still uses the previous version: offer to restart it.
      if (profile && isActive && commandChanged(profile, saved)) setRestartAsk(true);
      await onSaved(saved);
    } catch (e) {
      setErrors(fieldErrors(e));
      toast.error(errorMessage(e));
    }
  };

  /**
   * File chosen in the picker: fills the working directory if empty, relative path when possible; a draft model also
   * fills an empty spec type with the one its name calls for.
   */
  const pick = (k: 'model' | 'mmproj' | 'draft') => (abs: string, draftType: DraftType | null) => {
    const modelsDir = models?.setting ?? settings?.modelsDir ?? DEFAULT_SETTINGS.modelsDir;
    const { cwd, model } = profileModelPath(abs, { cwd: draft.cwd, modelsDir, home: models?.home ?? '' });
    setDraft((d) => ({
      ...d,
      cwd: cwd ?? d.cwd,
      [k]: model,
      ...(k === 'draft' && d.specType.trim() === '' ? { specType: specTypeFor(draftType) } : {}),
    }));
  };

  const fileField = (k: 'model' | 'mmproj' | 'draft', kind: PickerKind, label: string, placeholder: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`pf-${k}`}>{label}</Label>
      <InputGroup>
        <InputGroupInput
          id={`pf-${k}`}
          value={draft[k]}
          onChange={set(k)}
          placeholder={placeholder}
          aria-invalid={Boolean(errors[k])}
          className="font-mono text-xs"
          spellCheck={false}
        />
        <InputGroupAddon align="inline-end">
          <ModelPicker kind={kind} onSelect={pick(k)} />
        </InputGroupAddon>
      </InputGroup>
      {errors[k] && <p className="text-sm text-destructive">{errors[k]}</p>}
    </div>
  );

  const field = (k: keyof Draft, label: string, opts: { placeholder?: string; hint?: string; mono?: boolean } = {}) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`pf-${k}`}>{label}</Label>
      <Input
        id={`pf-${k}`}
        value={draft[k]}
        onChange={set(k)}
        placeholder={opts.placeholder}
        aria-invalid={Boolean(errors[k])}
        className={opts.mono ? 'font-mono text-xs' : undefined}
        spellCheck={false}
      />
      {errors[k] ? (
        <p className="text-sm text-destructive">{errors[k]}</p>
      ) : (
        opts.hint && <p className="text-xs text-muted-foreground">{opts.hint}</p>
      )}
    </div>
  );

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {outdated && profile && (
        <Alert>
          <TriangleAlert />
          <AlertTitle>This profile was changed elsewhere</AlertTitle>
          <AlertDescription>
            <p>Saving replaces that version with yours.</p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setForm({ draft: draftOf(profile), base: profile })}
            >
              Discard my changes and load it
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {/* A new profile takes another form once it is created: what would be typed meanwhile would be lost. */}
      <fieldset disabled={saving && profile === null} className="contents">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {field('name', 'Name')}
          {field('cwd', 'Working directory', {
            placeholder: settings?.modelsDir ?? DEFAULT_SETTINGS.modelsDir,
            hint: 'Relative model paths start from here.',
            mono: true,
          })}
          {fileField('model', 'model', 'Model (GGUF)', 'Qwen3.8-27B-IQ3_S.gguf')}
          {fileField('mmproj', 'mmproj', 'Multimodal projector', 'optional')}
          {fileField('draft', 'draft', 'Draft model', 'optional')}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pf-specType">Speculative decoding</Label>
            <SpecTypeField
              id="pf-specType"
              value={draft.specType}
              onChange={(text) => setDraft((d) => ({ ...d, specType: text }))}
              error={errors.specType}
            />
            {specTypeProblem === undefined && errors.specType === undefined && (
              <p className="text-xs text-muted-foreground">Types for --spec-type, separated by commas. Empty: none.</p>
            )}
          </div>
          {field('host', 'Host', {
            placeholder: settings?.host ?? DEFAULT_SETTINGS.host,
            hint: 'Empty: value from settings.',
            mono: true,
          })}
          {field('port', 'Port', {
            placeholder: String(settings?.port ?? DEFAULT_SETTINGS.port),
            hint: 'Empty: value from settings.',
            mono: true,
          })}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pf-args">llama-server arguments</Label>
          <ArgsEditor id="pf-args" value={draft.args} onChange={(text) => setDraft((d) => ({ ...d, args: text }))} />
          {errors.args && <p className="text-sm text-destructive">{errors.args}</p>}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pf-env">Environment variables</Label>
          <EnvEditor
            id="pf-env"
            value={draft.env}
            onChange={(text) => setDraft((d) => ({ ...d, env: text }))}
            hint="One variable per line, KEY=value. Added to the variables of Settings, which they override."
          />
        </div>
      </fieldset>

      <ConfirmDialog
        open={restartAsk}
        onOpenChange={setRestartAsk}
        title="Restart llama-server?"
        description={`“${draft.name.trim()}” is running with its previous settings. Restart it to apply the changes? Running requests will be interrupted.`}
        cancelLabel="Later"
        confirmLabel="Restart"
        onConfirm={restartServer}
      />

      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onCancel={() => blocker.reset?.()}
        title="Discard your changes?"
        description={`The changes to ${base ? `“${base.name}”` : 'the new profile'} are not saved.`}
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          // The next address may keep this form on screen (/profiles without an id): its edits go first.
          setForm({ draft: draftOf(base, base ? undefined : initial), base });
          blocker.proceed?.();
        }}
      />

      {errors.form && <p className="text-sm text-destructive">{errors.form}</p>}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-5">
        <Button type="submit" disabled={saving || !dirty || blocked}>
          <Save /> {profile ? 'Save' : 'Create profile'}
        </Button>
        {profile && (
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={dirty || isRunning(view) || stopping || view?.state.kind === 'external'}
              title={
                dirty
                  ? 'Save first'
                  : isRunning(view)
                    ? 'A server is already running: use Switch on the Server page'
                    : stopping
                      ? 'llama-server is stopping'
                      : undefined
              }
              onClick={() => void startProfile(profile.id)}
            >
              <Play /> Start this profile
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={dirty}
              title={dirty ? 'Save first' : undefined}
              onClick={() =>
                void duplicateProfile(profile.id)
                  .then((p) => {
                    toast.success(`Copy created: ${p.name}`);
                    return onSaved(p);
                  })
                  .catch((e: unknown) => toast.error(errorMessage(e)))
              }
            >
              <Copy /> Duplicate
            </Button>
            <Button
              type="button"
              variant="ghost"
              nativeButton={false}
              render={<a href={`/api/profiles/${profile.id}/export`} download />}
            >
              <Download /> Export
            </Button>
            <div className="ml-auto">
              <ConfirmDialog
                title={`Delete “${profile.name}”?`}
                description="The profile will be permanently deleted. Export it first if you want to keep it."
                confirmLabel="Delete"
                destructive
                onConfirm={() =>
                  deleteProfile(profile.id).then(
                    () => {
                      // Its edits go with it, without asking.
                      setForm({ draft: draftOf(base), base });
                      toast.success('Profile deleted');
                      onDeleted();
                    },
                    (e: unknown) => toast.error(errorMessage(e)),
                  )
                }
                trigger={
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={inUse}
                    title={isActive ? 'Stop the server first' : inUse ? 'llama-server is stopping' : undefined}
                  >
                    <Trash2 /> Delete
                  </Button>
                }
              />
            </div>
          </>
        )}
      </div>
    </form>
  );
}
