import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'

/** Quotes open after the start, a space, a bracket or a dash; otherwise they close. */
const OPENS_AFTER = /[\s([{—–\-“‘/]/

export function curlyQuote(quote: '"' | "'", before: string): string {
  const open = before === '' || OPENS_AFTER.test(before)
  if (quote === '"') return open ? '“' : '”'
  return open ? '‘' : '’'
}

interface Change {
  from: number
  to: number
  original: string
}

const remember = StateEffect.define<Change | null>()

/** The last automatic change, as long as nothing else happened since. */
const lastChange = StateField.define<Change | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(remember)) return effect.value
    return tr.docChanged || tr.selection ? null : value
  },
})

function replace(view: EditorView, from: number, to: number, insert: string, original: string) {
  const end = from + insert.length
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: end },
    effects: remember.of({ from, to: end, original }),
    userEvent: 'input.type',
  })
}

/** A phone keyboard (IME) is composing a word: changing text under it makes it type extra characters. */
const composing = (view: EditorView) => view.composing || view.compositionStarted

const handler = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view
  // Left as typed; deferredQuotes curls the quotes once the keyboard is done with the word.
  if (composing(view)) return false
  if (text === '"' || text === "'") {
    if (from !== to) {
      // A selection gets quotes around it.
      const selected = state.sliceDoc(from, to)
      const [open, close] = text === '"' ? ['“', '”'] : ['‘', '’']
      view.dispatch({ changes: { from, to, insert: `${open}${selected}${close}` }, selection: { anchor: from + 1, head: to + 1 }, userEvent: 'input.type' })
      return true
    }
    replace(view, from, to, curlyQuote(text, state.sliceDoc(from - 1, from)), text)
    return true
  }
  if (from !== to) return false
  const before = state.sliceDoc(from - 1, from)
  if (text === '-' && before === '-') {
    replace(view, from - 1, to, '—', '--')
    return true
  }
  if (text === ' ' && before === '-') {
    const line = state.doc.lineAt(from)
    const ahead = state.sliceDoc(line.from, from - 1)
    // " - " inside a sentence; "- " at the start of a line is a list.
    if (/\s$/.test(ahead) && ahead.trim() !== '') {
      replace(view, from - 1, to, '– ', '- ')
      return true
    }
  }
  return false
})

const undoKey = Prec.high(
  keymap.of([
    {
      key: 'Backspace',
      run: (view) => {
        const change = view.state.field(lastChange, false)
        const selection = view.state.selection.main
        if (!change || !selection.empty || selection.head !== change.to) return false
        view.dispatch({ changes: { from: change.from, to: change.to, insert: change.original }, selection: { anchor: change.from + change.original.length }, userEvent: 'delete' })
        return true
      },
    },
  ]),
)

/**
 * Quotes, dashes and dots typed while a phone keyboard composed a word stay plain until the
 * composition is over; then only the text typed in it is converted (what was there before stays).
 * Pasted or completed text is left alone, as on a computer.
 */
const deferredQuotes = ViewPlugin.fromClass(
  class {
    /** Stretches typed during a composition, in the current document. */
    ranges: { from: number; to: number }[] = []
    timer: number | undefined
    constructor(readonly view: EditorView) {}
    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.ranges = this.ranges.map(({ from, to }) => ({ from: update.changes.mapPos(from, -1), to: update.changes.mapPos(to, 1) }))
        const typedWhileComposing = composing(update.view) || update.transactions.some((tr) => tr.isUserEvent('input.type.compose'))
        if (typedWhileComposing && update.transactions.some((tr) => tr.isUserEvent('input.type')))
          update.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
            if (toB > fromB) this.ranges.push({ from: fromB, to: toB })
          })
      }
      if (this.ranges.length && !composing(update.view)) this.schedule()
    }
    schedule() {
      window.clearTimeout(this.timer)
      // Never dispatch during an update; the keyboard also finishes its own work first.
      this.timer = window.setTimeout(() => this.curl(), 30)
    }
    curl() {
      const { view } = this
      if (!this.ranges.length || composing(view) || !view.dom.isConnected) return
      const typed = new Set<number>()
      for (const { from, to } of this.ranges) for (let pos = Math.max(0, from); pos < to; pos++) typed.add(pos)
      this.ranges = []
      const { state } = view
      const changes: Change[] = []
      // Left to right, each conversion seeing the ones before it (a quote after a curled quote opens).
      const converted = new Map<number, string>()
      const charAt = (pos: number) => converted.get(pos) ?? state.sliceDoc(pos, pos + 1)
      const positions = [...typed].filter((pos) => pos < state.doc.length).sort((a, b) => a - b)
      for (let index = 0; index < positions.length; index++) {
        const pos = positions[index]
        const char = state.sliceDoc(pos, pos + 1)
        if (char === '"' || char === "'") {
          const insert = curlyQuote(char, charAt(pos - 1))
          converted.set(pos, insert)
          changes.push({ from: pos, to: pos + 1, original: insert })
        } else if (char === '-' && typed.has(pos + 1) && state.sliceDoc(pos + 1, pos + 2) === '-' && state.sliceDoc(pos + 2, pos + 3) !== '-') {
          changes.push({ from: pos, to: pos + 2, original: '—' })
          index++
        } else if (char === '-' && /\s/.test(state.sliceDoc(pos - 1, pos)) && state.sliceDoc(pos + 1, pos + 2) === ' ') {
          // " - " inside a sentence; "- " at the start of a line is a list.
          const line = state.doc.lineAt(pos)
          if (state.sliceDoc(line.from, pos).trim() !== '') changes.push({ from: pos, to: pos + 1, original: '–' })
        } else if (char === '.' && state.sliceDoc(pos - 2, pos) === '..' && typed.has(pos - 1)) {
          changes.push({ from: pos - 2, to: pos + 1, original: '…' })
        }
      }
      if (!changes.length) return
      const spec = changes.map(({ from, to, original }) => ({ from, to, insert: original }))
      const single = changes.length === 1 ? changes[0] : null
      const head = view.state.selection.main
      // One change right before the cursor: Backspace takes it back, as when typing on a computer.
      const undoable = single && head.empty && head.head === single.to
        ? remember.of({ from: single.from, to: single.from + single.original.length, original: state.sliceDoc(single.from, single.to) })
        : remember.of(null)
      view.dispatch({ changes: spec, effects: undoable, userEvent: 'input.type' })
    }
    destroy() {
      window.clearTimeout(this.timer)
    }
  },
  {
    eventHandlers: {
      compositionend() {
        if (this.ranges.length) this.schedule()
      },
    },
  },
)

/** Curly quotes, dashes from "--" and " - " while typing. Backspace right after takes it back. */
export const smartTypography: Extension = [lastChange, handler, undoKey, deferredQuotes]

const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/

/** The same conversion for text already written. List markers and horizontal rules stay. */
export function typographic(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (RULE.test(line)) return line
      let out = ''
      for (let i = 0; i < line.length; i++) {
        const char = line[i]
        if (char === '"' || char === "'") out += curlyQuote(char, out.slice(-1))
        else if (char === '-' && line[i + 1] === '-' && line[i + 2] !== '-') {
          out += '—'
          i++
        } else if (char === '-' && /\s/.test(out.slice(-1)) && /\s/.test(line[i + 1] ?? '') && out.trim() !== '') out += '–'
        else out += char
      }
      return out
    })
    .join('\n')
}
