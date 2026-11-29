import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, test } from 'vitest'
import { editorTheme } from './editorTheme'

/** The CSS the theme mounts, as text. */
function mountedCss(): string {
  const view = new EditorView({ state: EditorState.create({ extensions: editorTheme }), parent: document.body })
  const sheets = [...document.adoptedStyleSheets, ...[...document.querySelectorAll('style')].map((style) => style.sheet!)]
  const css = sheets.flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('\n')
  view.destroy()
  return css
}

test('group headings in the suggestion list scroll with it, so they never cover the chosen suggestion', () => {
  const rule = mountedCss()
    .split('\n')
    .find((line) => line.includes('completion-section'))
  expect(rule).toBeDefined()
  expect(rule).not.toMatch(/sticky/)
})
