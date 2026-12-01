import { complete } from '@llama-webui/presets';
import type { Diagnostic } from '@llama-webui/shared';
import { type Ref, useLayoutEffect, useRef, useState } from 'react';
import { CodeTextarea } from '@/components/CodeTextarea';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { accept } from './editor';
import { highlightPreset } from './highlight';

/** The room the list takes, so that it never leaves the field on the right. */
const LIST_WIDTH = 320;
/** `leading-5` of the code field. */
const LINE_HEIGHT = 20;

/** The ids cmdk gives its list and its selected option, onto the field (see `ArgsEditor`). */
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

/** The list under the cursor's line, where the highlighted layer puts its caret mark. */
function placeList(box: HTMLElement | null, pop: HTMLElement | null) {
  const caret = box?.querySelector<HTMLElement>('[data-caret]');
  const layer = box?.querySelector('pre');
  if (!box || !pop || !caret || !layer) return;
  pop.style.top = `${caret.offsetTop - layer.scrollTop + LINE_HEIGHT}px`;
  pop.style.left = `${Math.max(0, Math.min(caret.offsetLeft, box.clientWidth - LIST_WIDTH))}px`;
}

interface PresetCodeProps {
  id?: string;
  value: string;
  onChange: (source: string) => void;
  diagnostics: ReadonlyArray<Diagnostic>;
  readOnly?: boolean;
  ref?: Ref<HTMLTextAreaElement | null>;
  'aria-describedby'?: string;
}

/**
 * A preset's source: coloured as the language reads it, its diagnostics underlined, and what may be typed at the
 * cursor in a list under its line (Tab, or the arrows then Enter, picks; Escape closes).
 */
export function PresetCode({
  id,
  value,
  onChange,
  diagnostics,
  readOnly = false,
  ref: outerRef,
  'aria-describedby': describedBy,
}: PresetCodeProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  const [active, setActive] = useState(0);
  // Enter only completes after picking with the arrows; otherwise it starts a new line. Never rendered: a ref.
  const navigated = useRef(false);
  const [dismissed, setDismissed] = useState(true);

  const completion = complete({ source: value, offset: cursor });
  const typed = value.slice(completion.from, completion.to);
  // A list only while a word is typed or after a dot, and not when the word is already the only item
  const items =
    readOnly || dismissed || (typed === '' && value[cursor - 1] !== '.')
      ? []
      : completion.items.filter((item, _, all) => !(all.length === 1 && item.label === typed));
  const open = items.length > 0;

  const setRefs = (el: HTMLTextAreaElement | null) => {
    ref.current = el;
    if (typeof outerRef === 'function') outerRef(el);
    else if (outerRef) outerRef.current = el;
  };

  // Where the cursor goes once the field shows an accepted completion: set as the value is committed, before another
  // key can reach the field (a frame later, a fast typist's next characters would land before it)
  const pending = useRef<number | null>(null);
  const pick = (label: string) => {
    const next = accept({ source: value, completion, label });
    pending.current = next.cursor;
    onChange(next.source);
    setCursor(next.cursor);
    setActive(0);
    setDismissed(true);
    navigated.current = false;
  };

  useLayoutEffect(() => {
    if (pending.current === null) return;
    ref.current?.setSelectionRange(pending.current, pending.current);
    pending.current = null;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- value is a trigger: the accepted completion is in the field
  }, [value, ref, pending]);

  // Written on the field and the list, not rendered: cmdk's ids, and where the list goes (see `ArgsEditor`).
  useLayoutEffect(() => {
    const field = ref.current;
    const list = open ? listRef.current : null;
    if (!field) return;
    copyListIds(field, list);
    if (!list) return;
    placeList(box.current, pop.current);
    const observer = new MutationObserver(() => copyListIds(field, list));
    observer.observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-selected'] });
    return () => observer.disconnect();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- cursor and value are triggers: the caret mark moves with them
  }, [open, cursor, value, ref, listRef, box, pop]);

  useLayoutEffect(() => {
    if (open) listRef.current?.querySelector('[cmdk-item][data-selected=true]')?.scrollIntoView({ block: 'nearest' });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- active is a trigger: cmdk marks the item from it
  }, [open, active, listRef]);

  const track = () => setCursor(ref.current?.selectionStart ?? 0);

  return (
    <div ref={box} className="relative">
      <CodeTextarea
        id={id}
        ref={setRefs}
        value={value}
        highlight={(t) => highlightPreset(t, diagnostics, open ? cursor : undefined)}
        rows={22}
        fixed
        readOnly={readOnly}
        aria-describedby={describedBy}
        aria-invalid={diagnostics.some((d) => d.severity === 'error')}
        // oxlint-disable-next-line jsx-a11y/role-has-required-aria-props -- aria-controls is written by the layout effect above, from the id cmdk gives its list
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        onChange={(text, el) => {
          onChange(text);
          setCursor(el.selectionStart);
          setDismissed(false);
          setActive(0);
          navigated.current = false;
        }}
        onSelect={track}
        onClick={() => {
          track();
          setDismissed(true);
        }}
        onKeyUp={(e) => {
          if (!['ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Escape'].includes(e.key)) track();
        }}
        onScroll={() => placeList(box.current, pop.current)}
        onBlur={() => setDismissed(true)}
        onKeyDown={(e) => {
          if (!open) return;
          if (e.key === 'ArrowDown') {
            setActive((a) => (a + 1) % items.length);
            navigated.current = true;
          } else if (e.key === 'ArrowUp') {
            setActive((a) => (a - 1 + items.length) % items.length);
            navigated.current = true;
          } else if (e.key === 'Tab') pick((items[active] ?? items[0]!).label);
          // An Enter that ends an IME composition picks the text, it does not complete the word
          else if (e.key === 'Enter' && navigated.current && !e.nativeEvent.isComposing)
            pick((items[active] ?? items[0]!).label);
          // Closes the list, not the panel around the field
          else if (e.key === 'Escape') {
            setDismissed(true);
            e.stopPropagation();
          } else return;
          e.preventDefault();
        }}
      />
      {open && (
        <div ref={pop} className="absolute z-20" style={{ width: LIST_WIDTH }}>
          <Command
            shouldFilter={false}
            loop
            value={items[active]?.label ?? ''}
            onValueChange={(v) => {
              const i = items.findIndex((item) => item.label === v);
              if (i >= 0) setActive(i);
            }}
            // keep focus in the textarea while clicking an item
            onMouseDown={(e) => e.preventDefault()}
            className="h-auto rounded-lg! border border-border shadow-surface inset-shadow-highlight backdrop-blur-(--surface-blur)"
          >
            <CommandList ref={listRef} aria-label="Completions">
              {items.map((item) => (
                <CommandItem
                  key={item.label}
                  value={item.label}
                  onSelect={() => pick(item.label)}
                  className="items-baseline gap-3 [&>svg:last-child]:hidden"
                >
                  <span className="shrink-0 font-mono text-xs">{item.label}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{item.detail}</span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </div>
      )}
    </div>
  );
}
