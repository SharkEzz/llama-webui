import { closeBrackets } from '@codemirror/autocomplete';
import { history } from '@codemirror/commands';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, placeholder as placeholderText } from '@codemirror/view';
import {
  type CSSProperties,
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { codeBox } from './box';
import { EDITING_KEYS } from './keys';
import { cursorDiagnostics, toCmDiagnostics } from './lint';
import type { CodeDiagnostic } from './ranges';
import { readOnlyOf } from './readOnly';
import { type CodeSize, sizeOf } from './size';
import { External, externalUpdate, LINE_SEPARATOR, pastedText } from './sync';
import { codeTheme } from './theme';

/** What a caller can do to the editor: put the focus or the selection in it, or reach the view. */
export interface CodeEditorHandle {
  focus: () => void;
  select: (from: number, to: number) => void;
  view: () => EditorView | null;
}

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** The field's language: colours, completion, keys. Reconfigured when it changes, so keep it stable. */
  extensions?: Extension;
  /** Problems in the current value, underlined in place. */
  diagnostics?: ReadonlyArray<CodeDiagnostic>;
  readOnly?: boolean;
  /** With `fixed`, the field keeps this many lines of height and scrolls beyond; without it, it grows with its text. */
  rows?: number;
  fixed?: boolean;
  /** The field grows with its text up to this many lines, then scrolls. */
  maxRows?: number;
  /** Line numbers and a marker in the margin on each line with a problem. */
  gutter?: boolean;
  placeholder?: string;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  onBlur?: () => void;
  onFocus?: () => void;
  /** The cursor's offset, at each move. */
  onCursor?: (head: number) => void;
  className?: string;
  ref?: Ref<CodeEditorHandle>;
}

// A compartment names a slot of a state's configuration; each editor's state has its own content in it
const LANGUAGE = new Compartment();
const READ_ONLY = new Compartment();
const ATTRIBUTES = new Compartment();
const PLACEHOLDER = new Compartment();
const GUTTER = new Compartment();

const gutterOf = (gutter: boolean): Extension => (gutter ? [lineNumbers(), lintGutter()] : []);

/**
 * A code field on CodeMirror 6: the value stays the caller's (each edit reported, an outside value brought in as one
 * change that keeps the cursor), the language comes from `extensions`, problems from `diagnostics`.
 */
export function CodeEditor({
  value,
  onChange,
  extensions,
  diagnostics,
  readOnly = false,
  rows,
  fixed = false,
  maxRows,
  gutter = false,
  placeholder,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledby,
  'aria-describedby': ariaDescribedby,
  'aria-invalid': ariaInvalid,
  onBlur,
  onFocus,
  onCursor,
  className,
  ref,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);

  // The texts reported to `onChange` that `value` has not brought back yet
  const reported = useRef<string[]>([]);

  const changed = useEffectEvent((text: string) => {
    reported.current.push(text);
    onChange(text);
  });
  const moved = useEffectEvent((head: number) => onCursor?.(head));
  const focused = useEffectEvent(() => onFocus?.());
  const blurred = useEffectEvent(() => onBlur?.());

  // Layout effects: the view, its text and its configuration are there before the field's first paint
  useLayoutEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        extensions: [
          LINE_SEPARATOR,
          LANGUAGE.of([]),
          READ_ONLY.of([]),
          ATTRIBUTES.of([]),
          PLACEHOLDER.of([]),
          GUTTER.of([]),
          history(),
          closeBrackets(),
          keymap.of(EDITING_KEYS),
          EditorView.clipboardInputFilter.of(pastedText),
          EditorView.lineWrapping,
          cursorDiagnostics,
          codeTheme,
          EditorView.updateListener.of((u) => {
            const typed = u.transactions.some((tr) => tr.docChanged && tr.annotation(External) !== true);
            if (typed) changed(u.state.doc.toString());
            if (u.selectionSet || u.docChanged) moved(u.state.selection.main.head);
          }),
          EditorView.domEventHandlers({
            focus: () => focused(),
            blur: () => blurred(),
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, []);

  // In this order: the document first, then what is computed from it
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    if (editor.state.doc.toString() === value) {
      reported.current = [];
      return;
    }
    const spec = externalUpdate(editor.state, value, reported.current);
    if (!spec) return;
    reported.current = [];
    editor.dispatch(spec);
  }, [value]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: LANGUAGE.reconfigure(extensions ?? []) });
  }, [extensions]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: READ_ONLY.reconfigure(readOnlyOf(readOnly)) });
  }, [readOnly]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: GUTTER.reconfigure(gutterOf(gutter)) });
  }, [gutter]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: PLACEHOLDER.reconfigure(placeholder ? placeholderText(placeholder) : []) });
  }, [placeholder]);

  useLayoutEffect(() => {
    const attributes: Record<string, string> = {};
    if (id !== undefined) attributes.id = id;
    if (ariaLabel !== undefined) attributes['aria-label'] = ariaLabel;
    if (ariaLabelledby !== undefined) attributes['aria-labelledby'] = ariaLabelledby;
    if (ariaDescribedby !== undefined) attributes['aria-describedby'] = ariaDescribedby;
    if (ariaInvalid) attributes['aria-invalid'] = 'true';
    view.current?.dispatch({ effects: ATTRIBUTES.reconfigure(EditorView.contentAttributes.of(attributes)) });
  }, [id, ariaLabel, ariaLabelledby, ariaDescribedby, ariaInvalid]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch(setDiagnostics(editor.state, toCmDiagnostics(diagnostics ?? [], editor.state.doc.length)));
  }, [diagnostics]);

  // A <label for> cannot target an editable element that is not a form control: its click focuses the editor here
  useEffect(() => {
    if (id === undefined) return;
    const selector = `label[for="${CSS.escape(id)}"]`;
    const click = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(selector)) view.current?.focus();
    };
    document.addEventListener('click', click);
    return () => document.removeEventListener('click', click);
  }, [id]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => view.current?.focus(),
      select: (from, to) => {
        const editor = view.current;
        if (!editor) return;
        const length = editor.state.doc.length;
        editor.dispatch({
          selection: EditorSelection.range(Math.min(from, length), Math.min(to, length)),
          scrollIntoView: true,
        });
        editor.focus();
      },
      view: () => view.current,
    }),
    [],
  );

  const size: CSSProperties & CodeSize = sizeOf({ rows, fixed, maxRows });

  return (
    <div
      // No overflow-hidden: under a backdrop-filter (the cards), CodeMirror places its tooltips inside the field, and
      // they must be able to leave it
      ref={host}
      data-invalid={ariaInvalid ? '' : undefined}
      style={size}
      className={codeBox(className)}
    />
  );
}
