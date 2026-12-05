import { type RefObject, useLayoutEffect } from 'react';

/**
 * Copies onto the field the ids cmdk assigns itself (it writes `id` after the props it is given): the list's in
 * `aria-controls`, the selected option's in `aria-activedescendant`; without a list, neither.
 */
function copyListIds(field: HTMLElement, list: HTMLElement | null) {
  const ids = {
    'aria-controls': list?.id,
    'aria-activedescendant': list?.querySelector<HTMLElement>('[cmdk-item][data-selected=true]')?.id,
  };
  for (const [name, id] of Object.entries(ids)) {
    if (id) field.setAttribute(name, id);
    else field.removeAttribute(name);
  }
}

/**
 * The aria of a combobox field over cmdk's list, and the highlighted suggestion kept in view.
 *
 * aria-controls and aria-activedescendant are written on the field here, not rendered: they are ids cmdk sets in the
 * DOM, and the selected one moves when cmdk re-marks `data-selected`, without a render of the editor. No state, so
 * nothing here can render again. cmdk gives its list a new composed ref on every render: an object ref, never a
 * callback with effects.
 */
export function useListAria(
  fieldRef: RefObject<HTMLTextAreaElement | null>,
  listRef: RefObject<HTMLDivElement | null>,
  open: boolean,
  active: number,
): void {
  useLayoutEffect(() => {
    const field = fieldRef.current;
    const list = open ? listRef.current : null;
    if (!field) return;
    copyListIds(field, list);
    if (!list) return;
    const observer = new MutationObserver(() => copyListIds(field, list));
    observer.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-selected'] });
    return () => observer.disconnect();
    // The refs are listed although stable: they are handed to other components (CodeTextarea, cmdk's list)
  }, [open, fieldRef, listRef]);

  // Every matching flag is listed: keep the highlighted one in view while the arrows move through the list.
  useLayoutEffect(() => {
    if (open) listRef.current?.querySelector('[cmdk-item][data-selected=true]')?.scrollIntoView({ block: 'nearest' });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- active is a trigger: cmdk marks the item from it
  }, [open, active, listRef]);
}
