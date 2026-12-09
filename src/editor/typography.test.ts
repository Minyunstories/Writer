import { EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { afterEach, expect, test } from 'vitest'
import { smartTypography, typographic } from './typography'

let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
})

function setup(doc = '') {
  view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: smartTypography }), parent: document.body })
  return view
}

/** Types like a person: each character through the input handlers. */
function type(view: EditorView, text: string) {
  for (const char of text) {
    const { from, to } = view.state.selection.main
    const handled = view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, char, () => view.state.update({ changes: { from, to, insert: char } })))
    if (!handled) view.dispatch({ changes: { from, to, insert: char }, selection: { anchor: from + char.length }, userEvent: 'input.type' })
  }
}

test('quotes curl the right way while typing', () => {
  const view = setup()
  type(view, `"It's late," she said. 'Go.'`)
  expect(view.state.doc.toString()).toBe('“It’s late,” she said. ‘Go.’')
})

test('dashes: two hyphens become a long dash; a hyphen between spaces a dash, spaces kept', () => {
  const view = setup()
  type(view, 'She waited -- then left. Rain - always rain. A well-known road.')
  expect(view.state.doc.toString()).toBe('She waited — then left. Rain – always rain. A well-known road.')
})

test('a list marker at the start of a line stays a hyphen', () => {
  const view = setup()
  type(view, '- first')
  expect(view.state.doc.toString()).toBe('- first')
})

test('Backspace right after a change brings back the plain character', () => {
  const view = setup()
  type(view, '"')
  expect(view.state.doc.toString()).toBe('“')
  view.contentDOM.focus()
  runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Backspace' }), 'editor')
  expect(view.state.doc.toString()).toBe('"')
})

test('a whole text is converted the same way, leaving list markers and rules alone', () => {
  expect(typographic(`"Hi," he said - 'go.'\n- item\n---\nIt's done -- mostly.`)).toBe(`“Hi,” he said – ‘go.’\n- item\n---\nIt’s done — mostly.`)
})

/** Pretends a phone keyboard (IME) is composing a word, as Android keyboards do while typing. */
function setComposing(view: EditorView, on: boolean) {
  Object.defineProperty(view, 'composing', { configurable: true, get: () => on })
  Object.defineProperty(view, 'compositionStarted', { configurable: true, get: () => on })
}

test('while a phone keyboard composes a word, quotes are left alone and curled once it is done', async () => {
  const view = setup()
  setComposing(view, true)
  type(view, "don't")
  // Changing the text under the keyboard's composition makes it type extra characters.
  expect(view.state.doc.toString()).toBe("don't")
  setComposing(view, false)
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'))
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(view.state.doc.toString()).toBe('don’t')
  expect(view.state.selection.main.head).toBe(5)
})

test('quotes stay plain while the keyboard is still composing when the check runs', async () => {
  const view = setup()
  setComposing(view, true)
  type(view, "'Go")
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'))
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(view.state.doc.toString()).toBe("'Go")
  setComposing(view, false)
  type(view, ' ')
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(view.state.doc.toString()).toBe('‘Go ')
})

test('plain quotes that were there before a composition stay as they are', async () => {
  const view = setup(`He said "x".`)
  setComposing(view, true)
  type(view, ' ok')
  setComposing(view, false)
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'))
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(view.state.doc.toString()).toBe(`He said "x". ok`)
})

async function finishComposition(view: EditorView) {
  setComposing(view, false)
  view.contentDOM.dispatchEvent(new CompositionEvent('compositionend'))
  await new Promise((resolve) => setTimeout(resolve, 80))
}

test('dashes and dots typed while composing are converted once the word is done', async () => {
  const view = setup('A')
  setComposing(view, true)
  type(view, ' waited -- then - left...')
  await finishComposition(view)
  expect(view.state.doc.toString()).toBe('A waited — then – left…')
})

test('a list marker typed while composing stays a hyphen', async () => {
  const view = setup()
  setComposing(view, true)
  type(view, '- first')
  await finishComposition(view)
  expect(view.state.doc.toString()).toBe('- first')
})

test('two quotes typed together while composing curl the right way', async () => {
  const view = setup()
  setComposing(view, true)
  type(view, `"'Go`)
  await finishComposition(view)
  expect(view.state.doc.toString()).toBe('“‘Go')
})

test('pasted text keeps its plain quotes even while the keyboard is composing', async () => {
  const view = setup('x ')
  setComposing(view, true)
  view.dispatch({ changes: { from: 2, insert: `He said "x".` }, userEvent: 'input.paste' })
  await finishComposition(view)
  expect(view.state.doc.toString()).toBe(`x He said "x".`)
})

test('Backspace right after a deferred curl brings back the plain apostrophe', async () => {
  const view = setup('don')
  setComposing(view, true)
  type(view, "'")
  await finishComposition(view)
  expect(view.state.doc.toString()).toBe('don’')
  view.contentDOM.focus()
  runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Backspace' }), 'editor')
  expect(view.state.doc.toString()).toBe("don'")
})
