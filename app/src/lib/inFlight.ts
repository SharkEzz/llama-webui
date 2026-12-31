/**
 * What the push messages changed while a request was in flight: each item's last state (null: deleted), and the live
 * progress. Newer than the reply, read before them: the reply does not undo them.
 */
export interface Touched<T, L> {
  readonly items: Map<number, T | null>;
  live?: { readonly value: L };
}

/** Records, for each request awaited through `during`, what the messages change meanwhile. */
export const makeInFlight = <T extends { readonly id: number }, L = never>() => {
  /** One per request in flight. */
  const inFlight = new Set<Touched<T, L>>();
  return {
    /** `request`'s reply, and what the messages changed while it was awaited. */
    async during<A>(request: () => Promise<A>): Promise<{ readonly reply: A; readonly touched: Touched<T, L> }> {
      const touched: Touched<T, L> = { items: new Map() };
      inFlight.add(touched);
      try {
        return { reply: await request(), touched };
      } finally {
        inFlight.delete(touched);
      }
    },
    changed(item: T): void {
      for (const touched of inFlight) touched.items.set(item.id, item);
    },
    deleted(ids: Iterable<number>): void {
      const gone = [...ids];
      for (const touched of inFlight) for (const id of gone) touched.items.set(id, null);
    },
    progressed(value: L): void {
      for (const touched of inFlight) touched.live = { value };
    },
  };
};

/** The items a reply lists, with what the messages changed in place of what it says, and those it does not list yet. */
export const settle = <T extends { readonly id: number }>(
  items: ReadonlyArray<T>,
  touched: Touched<T, unknown>,
): { readonly listed: T[]; readonly added: T[] } => {
  const ids = new Set(items.map((i) => i.id));
  const listed = items.flatMap((i) => {
    const now = touched.items.get(i.id);
    return now === undefined ? [i] : now === null ? [] : [now];
  });
  const added = [...touched.items.values()].filter((i): i is T => i !== null && !ids.has(i.id));
  return { listed, added };
};
