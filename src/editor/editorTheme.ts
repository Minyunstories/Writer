import { EditorView } from '@codemirror/view'

export const editorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'transparent',
      color: 'var(--text)',
      fontSize: 'inherit',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': {
      fontFamily: 'inherit',
      lineHeight: '1.7',
      overflow: 'visible',
    },
    '.cm-content': {
      padding: '0',
      caretColor: 'var(--accent)',
      minHeight: '50vh',
    },
    '.cm-line': { padding: '0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection':
      { backgroundColor: 'rgba(170, 162, 154, 0.3)' },
    '.cm-mw-h1': { fontSize: '1.7em', fontWeight: '700', lineHeight: '1.3' },
    '.cm-mw-h2': { fontSize: '1.4em', fontWeight: '700', lineHeight: '1.3' },
    '.cm-mw-h3': { fontSize: '1.18em', fontWeight: '700', lineHeight: '1.4' },
    // Half a line between paragraphs instead of a full empty line.
    '.cm-mw-blank': { lineHeight: '0.85' },
    '.cm-mw-flash': { backgroundColor: 'rgba(217, 178, 106, 0.3)', borderRadius: '3px' },
    '.cm-tooltip.cm-tooltip-autocomplete': {
      backgroundColor: 'var(--surface-2)',
      border: '1px solid var(--border)',
      borderRadius: '10px',
      boxShadow: '0 10px 30px rgba(0, 0, 0, 0.5)',
      fontFamily: 'var(--font-ui)',
      fontSize: '14px',
      overflow: 'hidden',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      maxHeight: '20em',
      width: 'min(30rem, 86vw)',
      maxWidth: 'none',
      fontFamily: 'var(--font-ui)',
    },
    // Each suggestion: its text on top, where it comes from in small letters below.
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
      display: 'grid',
      gap: '0.15em',
      padding: '0.5em 0.85em',
      color: 'var(--text)',
      lineHeight: '1.4',
      borderBottom: '1px solid color-mix(in srgb, var(--border) 60%, transparent)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li:last-child': { borderBottom: 'none' },
    // A heading per group of the collection (and one for the other matches). It scrolls with the list: a heading that
    // stuck to the top would cover the suggestion chosen with the arrow keys (CodeMirror scrolls that one to the top edge).
    '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': {
      display: 'block',
      padding: '0.6em 0.85em 0.3em',
      fontSize: '11px',
      letterSpacing: '0.03em',
      lineHeight: '1.35',
      whiteSpace: 'normal',
      color: 'var(--text-muted)',
      backgroundColor: 'var(--surface-2)',
      opacity: '1',
      borderBottom: '1px solid color-mix(in srgb, var(--border) 60%, transparent)',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent-soft)', color: 'var(--text)' },
    '.cm-completionLabel': { whiteSpace: 'normal', fontFamily: 'var(--font-text)', fontSize: '15px' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-mw-used .cm-completionLabel': { opacity: 0.5 },
    // Up to two lines, so a hint does not push the group out of sight on a phone.
    '.cm-completionDetail': {
      marginLeft: '0',
      fontStyle: 'normal',
      fontSize: '11.5px',
      color: 'var(--text-muted)',
      whiteSpace: 'normal',
      overflow: 'hidden',
      display: '-webkit-box',
      WebkitBoxOrient: 'vertical',
      WebkitLineClamp: '2',
    },
    '.cm-mw-bold': { fontWeight: '700' },
    '.cm-mw-italic': { fontStyle: 'italic' },
    // The colour comes from the book (see BookView); copper when no book sets one.
    '.cm-mw-highlight': {
      backgroundColor: 'var(--mw-highlight, rgba(213, 141, 98, 0.30))',
      borderRadius: '3px',
      boxDecorationBreak: 'clone',
      WebkitBoxDecorationBreak: 'clone',
    },
    // Scene breaks (***) sit in the middle of the column.
    '.cm-mw-separator': {
      textAlign: 'center',
      color: 'var(--text-muted)',
      letterSpacing: '0.4em',
    },
    // A scene's name ("*** Arrival"): small and quiet under the stars; the top line shows only the name.
    '.cm-mw-scene': {
      display: 'inline-flex',
      flexDirection: 'column',
      alignItems: 'center',
      verticalAlign: 'top',
      lineHeight: '1.45',
      cursor: 'text',
    },
    '.cm-mw-scene-name': {
      fontFamily: 'var(--font-ui)',
      fontSize: '0.72em',
      letterSpacing: '0.03em',
      color: 'var(--text-muted)',
    },
    '.cm-mw-scene-name-raw': { letterSpacing: 'normal' },
    '.cm-mw-mark': { color: 'var(--text-muted)', opacity: '0.45', fontWeight: '400', fontStyle: 'normal' },
  },
  { dark: true },
)
