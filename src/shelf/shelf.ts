import type { Book } from '../types'

import { encode, isEncoded, PRESETS, resolve, toCss, type CssLayer, type Pattern, type Preset } from 'patterns'

/** Cover patterns are drawn as bands at the top and bottom of the cover, in the cover's light ink. */
const INK = '#f6eee0'

/** The five patterns the shelf had before the generator, by their stored ids. */
export const COVER_PATTERNS = [
  { id: 'stripes', name: 'Streifen', pattern: { layers: [{ shape: 'lines', cell: 11, stroke: 2, color: INK, opacity: 0.1, angle: 45 }] } },
  {
    id: 'diamonds',
    name: 'Rauten',
    pattern: {
      layers: [
        { shape: 'lines', cell: 13, stroke: 1, color: INK, opacity: 0.12, angle: 45 },
        { shape: 'lines', cell: 13, stroke: 1, color: INK, opacity: 0.12, angle: 135 },
      ],
    },
  },
  { id: 'dots', name: 'Punkte', pattern: { layers: [{ shape: 'dot', cell: 11, size: 0.3, color: INK, opacity: 0.17 }] } },
  { id: 'zigzag', name: 'Zickzack', pattern: { layers: [{ shape: 'zigzag', cell: 14, size: 0.43, stroke: 1.3, color: INK, opacity: 0.16 }] } },
  { id: 'scales', name: 'Schuppen', pattern: { layers: [{ shape: 'scales', cell: 16, stroke: 1.2, color: INK, opacity: 0.15 }] } },
] as const satisfies readonly Preset[]

export type CoverPattern = (typeof COVER_PATTERNS)[number]['id']

const LEGACY: Record<string, Pattern> = Object.fromEntries(COVER_PATTERNS.map((p) => [p.id, p.pattern]))

const same = (a: Pattern, b: Pattern) => encode(a) === encode(b)

/** The gallery in the pattern dialog: the five familiar patterns, then the generator's, in the cover ink. */
export const COVER_PRESETS: Preset[] = [
  ...COVER_PATTERNS,
  ...PRESETS.map((p) => ({ ...p, pattern: { ...p.pattern, layers: p.pattern.layers.map((l) => ({ ...l, color: INK })) } })).filter(
    // Same pattern or same name as a familiar one: the familiar one is enough.
    (p) => !COVER_PATTERNS.some((legacy) => legacy.name === p.name || same(legacy.pattern, p.pattern)),
  ),
]

/** Colour for new layers in the pattern dialog. */
export const COVER_INK = INK

/** One of the old ids or a pattern code from the generator. */
export function isCoverPattern(value: unknown): value is string {
  return (typeof value === 'string' && Object.prototype.hasOwnProperty.call(LEGACY, value)) || isEncoded(value)
}

export function isLegacyPattern(value: unknown): value is CoverPattern {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LEGACY, value)
}

/** The pattern behind a stored value. */
export function coverPattern(value: string | undefined): Pattern | undefined {
  return value ? resolve(value, LEGACY) : undefined
}

/** What to store: an old id when the pattern is exactly an old one (older versions still draw it), else the code. */
export function patternValue(pattern: Pattern | null): string | null {
  if (!pattern || pattern.layers.length === 0) return null
  const legacy = COVER_PATTERNS.find((p) => same(p.pattern, pattern))
  return legacy ? legacy.id : encode(pattern)
}

/** CSS custom properties that draw a stored pattern (see .book-cover[data-pattern] in Dashboard.css). */
export function patternVars(value: string | undefined): Record<'--pattern' | '--pattern-size', string> | undefined {
  const pattern = coverPattern(value)
  if (!pattern) return undefined
  const layers: CssLayer[] = toCss(pattern).layers
  if (!layers.length) return undefined
  return { '--pattern': layers.map((l) => l.image).join(', '), '--pattern-size': layers.map((l) => l.size).join(', ') }
}

export function isStarred(book: Pick<Book, 'shelf'>): boolean {
  return book.shelf?.starred === true
}

/** The stored pattern to draw; undefined for none or one this version does not know. */
export function patternOf(book: Pick<Book, 'shelf'>): string | undefined {
  const pattern = book.shelf?.pattern
  return isCoverPattern(pattern) ? pattern : undefined
}

/** The order on the shelf: starred books first, then the rest; in each, the last changed first. */
export function shelfOrder<T extends Pick<Book, 'shelf' | 'updatedAt'>>(books: T[]): T[] {
  return [...books].sort((a, b) => Number(isStarred(b)) - Number(isStarred(a)) || b.updatedAt - a.updatedAt)
}
