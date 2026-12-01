import { EditorView } from '@codemirror/view';
import { SCROLLER_SIZE } from './size';

// The glass surface of the app's popovers, for tooltips and the completion list. No overflow-hidden: the completion
// list's info panel is a child placed beside it
const SURFACE = {
  backgroundColor: 'var(--popover)',
  color: 'var(--popover-foreground)',
  border: '1px solid var(--border)',
  borderRadius: '0.5rem',
  boxShadow: 'var(--shadow-surface), var(--inset-shadow-highlight)',
  backdropFilter: 'blur(var(--surface-blur))',
};

const underline = (color: string) => ({
  backgroundImage: 'none',
  textDecoration: `underline wavy ${color}`,
  textDecorationSkipInk: 'none',
  textUnderlineOffset: '3px',
});

/** The code fields' look, from the theme's variables: light and dark follow it. */
export const codeTheme = EditorView.theme({
  '&': {
    flex: '1 1 auto',
    minHeight: '0',
    borderRadius: 'inherit',
    color: 'var(--foreground)',
    backgroundColor: 'transparent',
  },
  '&.cm-focused': { outline: 'none' },
  // The height `sizeOf` gives, or the text's; two lines at least; a handle to make it taller or shorter, as a textarea's
  '.cm-scroller': {
    borderRadius: 'inherit',
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    scrollbarGutter: 'stable',
    ...SCROLLER_SIZE,
    resize: 'vertical',
  },
  '.cm-content': { padding: '0.5rem 0', caretColor: 'var(--foreground)' },
  '.cm-line': { padding: '0 0.625rem' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
  '.cm-content ::selection, .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground':
    { backgroundColor: 'color-mix(in oklch, var(--primary) 30%, transparent)' },
  '.cm-placeholder': { color: 'var(--muted-foreground)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--muted-foreground)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 0.25rem 0 0.625rem', minWidth: '2ch' },
  '.cm-gutter-lint': { width: '1rem' },
  '.cm-gutter-lint .cm-gutterElement': {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '0',
  },
  '.cm-lint-marker': { content: 'normal', width: '0.5rem', height: '0.5rem', borderRadius: '9999px' },
  '.cm-lint-marker-error': { backgroundColor: 'var(--destructive)' },
  '.cm-lint-marker-warning': { backgroundColor: 'var(--warning)' },
  '.cm-lintRange-error': underline('var(--destructive)'),
  '.cm-lintRange-warning': underline('var(--warning)'),
  // A problem with no width (a missing end, say): the small triangle under the place, in the same colours
  '.cm-lintPoint-error:after': { borderBottomColor: 'var(--destructive)' },
  '.cm-lintPoint-warning:after': { borderBottomColor: 'var(--warning)' },
  '.cm-tooltip': SURFACE,
  '.cm-tooltip-lint, .cm-tooltip-hover, .cm-completionInfo': {
    fontFamily: 'var(--font-sans)',
    fontSize: '0.75rem',
    lineHeight: '1rem',
    maxWidth: '24rem',
  },
  '.cm-tooltip.cm-completionInfo': { padding: '0.375rem 0.5rem', whiteSpace: 'pre-wrap' },
  '.cm-tooltip-hover': { padding: '0.375rem 0.5rem' },
  '.cm-preset-hover': { display: 'flex', flexDirection: 'column', gap: '0.25rem' },
  '.cm-preset-hover code': { fontFamily: 'var(--font-mono)' },
  '.cm-hover-title': { fontWeight: '500' },
  '.cm-hover-help': { color: 'var(--muted-foreground)', whiteSpace: 'pre-wrap' },
  // A value can be a long list or string: it wraps anywhere rather than widening the tooltip
  '.cm-hover-value': { overflowWrap: 'anywhere' },
  '.cm-hover-failed': { color: 'var(--destructive)', overflowWrap: 'anywhere' },
  '.cm-diagnostic': { padding: '0.375rem 0.5rem', borderLeft: '3px solid transparent' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--destructive)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--warning)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily: 'inherit',
    maxHeight: '15rem',
    minWidth: '14rem',
    padding: '0.25rem',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '0.125rem 0.5rem', borderRadius: '0.25rem' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: 'var(--accent-foreground)',
  },
  '.cm-completionLabel': { color: 'var(--foreground)' },
  '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--primary)' },
  '.cm-completionDetail': { marginLeft: '0.75rem', fontStyle: 'normal', color: 'var(--muted-foreground)' },
});
