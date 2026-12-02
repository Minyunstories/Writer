import { useEffect, useState, type CSSProperties } from 'react'
import { PatternEditor, patternStyle } from 'patterns/react'
import type { Pattern } from 'patterns'
import { COVER_INK, COVER_PRESETS, coverPattern, patternOf, patternValue } from '../shelf/shelf'
import type { Book } from '../types'

interface Props {
  book: Book
  cover: string
  onSave: (pattern: string | null) => void
  onCancel: () => void
}

/** The pattern generator for one book's cover: gallery, layers and every setting. */
export function PatternDialog({ book, cover, onSave, onCancel }: Props) {
  const [pattern, setPattern] = useState<Pattern | null>(() => coverPattern(patternOf(book)) ?? null)

  useEffect(() => {
    // Caught first: Esc closes only this dialog.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="dialog pattern-dialog" role="dialog" aria-modal="true" aria-label={`Muster für ${book.title}`}>
        <h2>Muster für „{book.title}“</h2>
        <span className="pattern-dialog-cover" style={patternStyle(pattern, cover) as CSSProperties} aria-hidden="true" />
        <PatternEditor value={pattern} onChange={setPattern} background={cover} presets={COVER_PRESETS} color={COVER_INK} preview={false} />
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            Abbrechen
          </button>
          <button type="button" className="primary" onClick={() => onSave(patternValue(pattern))}>
            Übernehmen
          </button>
        </div>
      </div>
    </div>
  )
}
