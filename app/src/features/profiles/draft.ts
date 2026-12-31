import type { Profile } from '@llama-webui/shared';
import { formatArgs, formatEnv } from '@/components/args/argsText';

/** The profile form's fields, as typed (the form's state: not to be mistaken for its draft model, `draft`). */
export interface Draft {
  name: string;
  model: string;
  mmproj: string;
  /** The draft model for speculative decoding (`-md`). */
  draft: string;
  specType: string;
  cwd: string;
  host: string;
  port: string;
  args: string;
  env: string;
}

export function draftOf(p: Profile | null, initial?: Partial<Draft>): Draft {
  return {
    name: p?.name ?? '',
    model: p?.model ?? '',
    mmproj: p?.mmproj ?? '',
    draft: p?.draft ?? '',
    specType: p?.specType ?? '',
    cwd: p?.cwd ?? '',
    host: p?.host ?? '',
    port: p?.port !== undefined ? String(p.port) : '',
    args: formatArgs(p?.args ?? []),
    env: formatEnv(p?.env ?? {}),
    ...initial,
  };
}

export const sameDraft = (a: Draft, b: Draft): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What the form holds: what is typed, and the saved profile it was typed over (null for a new one). */
export interface FormState {
  draft: Draft;
  base: Profile | null;
}

/**
 * The form once `profile`, the profile as now saved, is seen: an untouched form takes a newer version, an edited one
 * keeps its text. The same object when nothing changes.
 */
export function followSaved(form: FormState, profile: Profile | null): FormState {
  const { draft, base } = form;
  if (profile === null || base === null || profile.updatedAt <= base.updatedAt) return form;
  if (sameDraft(draft, draftOf(base))) return { draft: draftOf(profile), base: profile };
  // Saved again as it was: there is nothing to warn about.
  return sameDraft(draftOf(base), draftOf(profile)) ? { draft, base: profile } : form;
}

/** Whether `profile` was saved by someone else since the form was opened: saving would write over it. */
export const isOutdated = ({ base }: FormState, profile: Profile | null): boolean =>
  profile !== null && base !== null && profile.updatedAt > base.updatedAt;

/**
 * Whether going from `current` to `next` (the search of two addresses of the Profiles page) keeps the form of `base` on
 * screen, with what is typed in it: the same profile, or the same new one.
 */
export function keepsForm(base: Profile | null, current: string, next: string): boolean {
  const to = new URLSearchParams(next);
  if (base !== null) return !to.has('new') && to.get('id') === String(base.id);
  return to.get('new') === '1' && to.get('model') === new URLSearchParams(current).get('model');
}

/** Whether a saved change alters the llama-server command (everything but the name): a running server must restart. */
export function commandChanged(before: Profile, after: Profile): boolean {
  const { name: _a, ...a } = draftOf(before);
  const { name: _b, ...b } = draftOf(after);
  return JSON.stringify(a) !== JSON.stringify(b);
}
