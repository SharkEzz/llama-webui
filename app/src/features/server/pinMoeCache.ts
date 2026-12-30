import { mergeFlags, type Profile, type ProfileInput, type ServerView, servesRequests } from '@llama-webui/shared';

const FIT = '--moe-cache-fit';

/** `--moe-cache-fit`, as llama-server reads a long flag: with `-` or `_`. */
const isFit = (arg: string): boolean => arg.replaceAll('_', '-') === FIT;

export interface MoeCachePin {
  readonly profile: Profile;
  /** The arguments llama-server picked at the launch. */
  readonly picked: ReadonlyArray<string>;
  /** The profile was changed since: what was picked may be for another model or another context. */
  readonly changed: boolean;
}

/**
 * What the running server lets its profile pin: the arguments `--moe-cache-fit` picked, while the profile still has
 * this flag. Only once the model has loaded with them.
 */
export function moeCachePin(view: ServerView | null, profiles: ReadonlyArray<Profile>): MoeCachePin | null {
  if (!view?.moeCache || view.state.kind === 'external' || !servesRequests(view.state)) return null;
  const { args: picked, profileUpdatedAt } = view.moeCache;
  const profile = profiles.find((p) => p.id === view.profileId);
  if (!profile?.args.some(isFit)) return null;
  return { profile, picked, changed: profile.updatedAt !== profileUpdatedAt };
}

/** The profile with the picked arguments in place of `--moe-cache-fit` and of its own values of the same flags. */
export function pinnedInput(
  { profile, picked }: MoeCachePin,
  namesOf?: (flag: string) => ReadonlyArray<string>,
): ProfileInput {
  const { id: _id, source: _source, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = profile;
  const others = profile.args.filter((arg) => !isFit(arg));
  // The profile's flags keep their place, the picked ones follow.
  const kept = mergeFlags(picked, others, namesOf).args.slice(picked.length);
  return { ...input, args: [...kept, ...picked] };
}
