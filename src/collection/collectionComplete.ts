import {
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSection,
} from '@codemirror/autocomplete'
import { baseForms } from '../synonyms/thesaurus'
import type { CollectionItem } from '../types'
import { favoriteKey } from './favoritesFile'

/**
 * "//" at a word start (or "///" for sensory images only), then the search word and maybe ":sense".
 * Not after ":" or "/" (web addresses).
 */
const TRIGGER = /(?:^|[^:/\p{L}\p{N}])(\/\/(\/?)([\p{L}\p{N}'’ -]{1,40})(?::(\p{L}{0,12}))?)$/u
const MAX_OPTIONS = 30
/** The heading over text, area and tag matches; below every group. */
const MORE_MATCHES: CompletionSection = { name: 'Weitere Treffer', rank: 1e6 }
const LETTER = /[\p{L}\p{N}]/u

/** Markers the word bank uses (register, region); other tags such as the catalogue part are not shown. */
export const MARKERS = ['informal', 'slang', 'old-fashioned', 'literary', 'formal', 'British', 'Scottish', 'American', 'modern', 'archaic', 'regional', 'dated', 'rare', 'stock']
const MARKER_KEYS = new Set(MARKERS.map((marker) => marker.toLowerCase()))
export const markersOf = (item: CollectionItem) => (item.tags ?? []).filter((tag) => MARKER_KEYS.has(tag.trim().toLowerCase()))

/** A sensory image: tagged as part of the images, or kept in an area „Images · …“. */
export function isImage(item: CollectionItem): boolean {
  return item.category.startsWith('Images · ') || (item.tags ?? []).some((tag) => tag.trim().toLowerCase() === 'sensory images')
}

/** The senses an image can be tagged with; body = felt inside the body. */
export const SENSES = ['sight', 'sound', 'smell', 'taste', 'touch', 'body'] as const
export type Sense = (typeof SENSES)[number]
const SENSE_NAMES: [string, Sense][] = [
  ['sight', 'sight'], ['sehen', 'sight'], ['sound', 'sound'], ['hören', 'sound'], ['smell', 'smell'], ['riechen', 'smell'],
  ['taste', 'taste'], ['schmecken', 'taste'], ['touch', 'touch'], ['fühlen', 'touch'], ['body', 'body'], ['körper', 'body'],
]

/** The sense of an item, from its tags. */
export function senseOf(item: CollectionItem): Sense | undefined {
  for (const tag of item.tags ?? []) {
    const sense = SENSES.find((name) => name === tag.trim().toLowerCase())
    if (sense) return sense
  }
  return undefined
}

/** A sense from its English or German name or a unique start of one; undefined when empty, null when unknown or ambiguous. */
export function parseSense(word: string): Sense | null | undefined {
  const start = word.trim().toLowerCase()
  if (!start) return undefined
  const senses = new Set(SENSE_NAMES.filter(([name]) => name.startsWith(start)).map(([, sense]) => sense))
  return senses.size === 1 ? [...senses][0] : null
}


/** Markers, then the sense of an image: what is shown next to the hint. */
export function labelsOf(item: CollectionItem): string[] {
  const sense = senseOf(item)
  return sense ? [...markersOf(item), sense] : markersOf(item)
}

/** What a suggestion says about itself: hint, markers and sense. */
export function about(item: CollectionItem): string {
  return [item.note?.trim(), ...labelsOf(item)].filter(Boolean).join(' · ')
}

/** What a suggestion says about itself, then where it comes from. */
export function describe(item: CollectionItem): string {
  const where = item.group ? `${item.category} · ${item.group}` : item.category
  return [about(item), where].filter(Boolean).join(' · ')
}

/** Favourites (all devices) and recently used words (this device), by favourite key. */
export interface Preferences {
  favorites: Set<string>
  recent: Map<string, number>
  /** Whether an entry already stands in the book (a used image moves down). */
  usedInBook?: (item: CollectionItem) => boolean
}

/**
 * Within a group: favourites first. Then words: recently used (newest first), then the rest as it stands.
 * Images the other way round, so they do not repeat: unused first, then used ones (in the book or here
 * lately), older uses before newer, the image used last at the end.
 */
export function preferred(a: CollectionItem, b: CollectionItem, prefs: Preferences | undefined): number {
  if (!prefs) return 0
  const keyA = favoriteKey(a.category, a.text)
  const keyB = favoriteKey(b.category, b.text)
  const favorite = Number(prefs.favorites.has(keyB)) - Number(prefs.favorites.has(keyA))
  if (favorite) return favorite
  const recentA = prefs.recent.get(keyA) ?? 0
  const recentB = prefs.recent.get(keyB) ?? 0
  if (isImage(a) && isImage(b)) {
    const used = (item: CollectionItem, recent: number) => recent > 0 || !!prefs.usedInBook?.(item)
    return Number(used(a, recentA)) - Number(used(b, recentB)) || recentA - recentB
  }
  return recentB - recentA
}

/** A suggestion; `used` marks one that already stands in the chapter. */
export type CollectionCompletion = Completion & { used?: boolean }

/** Does one of the field's words begin with the search word? */
export function startsWord(field: string, query: string): boolean {
  const text = field === field.toLowerCase() ? field : field.toLowerCase()
  for (let at = text.indexOf(query); at !== -1; at = text.indexOf(query, at + 1))
    if (at === 0 || !LETTER.test(text[at - 1])) return true
  return false
}

/** The forms a word may come from, three letters or longer ("walking" → walk). */
export function formsOf(word: string): string[] {
  return baseForms(word.replace(/’/g, "'")).filter((form) => form.length >= 3)
}

/** A group is its name within its category. */
export const groupKey = (item: CollectionItem) => `${item.category}\u0000${item.group}`
const add = (index: Map<string, Set<string>>, word: string, key: string) => {
  const keys = index.get(word) ?? new Set<string>()
  keys.add(key)
  index.set(word, keys)
}

/**
 * Which words lead to which groups: each name of a group before the brackets ("fast / quick (…)" → fast,
 * quick) and each entry of it, as written and – for single words – in their base forms.
 * Built once per collection list.
 */
const indexes = new WeakMap<CollectionItem[], Map<string, Set<string>>>()
function groupIndex(items: CollectionItem[]): Map<string, Set<string>> {
  const cached = indexes.get(items)
  if (cached) return cached
  const index = new Map<string, Set<string>>()
  const words = (text: string, key: string) => {
    const word = text.trim().toLowerCase()
    if (!word) return
    add(index, word, key)
    if (!/\s/.test(word)) for (const form of formsOf(word)) add(index, `~${form}`, key)
  }
  for (const item of items) {
    if (!item.group) continue
    const key = groupKey(item)
    if (!index.has(`#${key}`)) {
      index.set(`#${key}`, new Set())
      for (const name of item.group.split('(')[0].split('/')) words(name, key)
    }
    words(item.text.replace(/\*\*|__|==|[*_]/g, ''), key)
  }
  indexes.set(items, index)
  return index
}

/** The groups that belong to the search word: named after it or holding it as an entry, also in another form. */
export function groupsFor(items: CollectionItem[], query: string): Set<string> {
  const index = groupIndex(items)
  const keys = new Set(index.get(query) ?? [])
  if (!/\s/.test(query)) for (const form of formsOf(query)) for (const key of index.get(`~${form}`) ?? []) keys.add(key)
  return keys
}

/** The groups named after the search word itself or holding it as an entry, without other forms. */
export function exactGroupsFor(items: CollectionItem[], query: string): Set<string> {
  return new Set(groupIndex(items).get(query) ?? [])
}

/** How often the text stands in the (lower-cased) chapter as a whole word or phrase. */
export function countIn(chapter: string, text: string): number {
  const plain = text.replace(/\*\*|__|==|[*_]/g, '').trim().toLowerCase()
  if (!plain) return 0
  let count = 0
  for (let at = chapter.indexOf(plain); at !== -1; at = chapter.indexOf(plain, at + 1)) {
    const end = at + plain.length
    if ((at === 0 || !LETTER.test(chapter[at - 1])) && (end === chapter.length || !LETTER.test(chapter[end]))) count++
  }
  return count
}

/** How often an entry stands here and in the rest of the book, as said under it; single words only count here. */
export function usesLine(here: number, elsewhere: number, words: number): string {
  if (words >= 2 && elsewhere) return here ? `${here + elsewhere}× im Buch, davon ${here}× hier` : `${elsewhere}× im Buch`
  return here ? `${here}× im Kapitel` : ''
}

const wordsIn = (text: string) => text.replace(/\*\*|__|==|[*_]/g, '').trim().split(/\s+/).filter(Boolean).length

/** Counts in the rest of the book, kept until its text changes (not at every key). */
let elsewhereCounts = { book: '', counts: new Map<string, number>() }
function countElsewhere(book: string, text: string): number {
  if (book !== elsewhereCounts.book) elsewhereCounts = { book, counts: new Map() }
  let count = elsewhereCounts.counts.get(text)
  if (count === undefined) elsewhereCounts.counts.set(text, (count = countIn(book, text)))
  return count
}

/** The searchable fields of each item, lower-cased once per collection list. */
const searchable = new WeakMap<CollectionItem[], { text: string; other: string[]; image: boolean }[]>()
function fieldsOf(items: CollectionItem[]) {
  const cached = searchable.get(items)
  if (cached) return cached
  const fields = items.map((item) => ({
    text: item.text.toLowerCase(),
    // Explanations in brackets („(things, spaces)“) do not count.
    other: [item.category, (item.group ?? '').split('(')[0], ...(item.tags ?? [])].map((field) => field.toLowerCase()),
    image: isImage(item),
  }))
  searchable.set(items, fields)
  return fields
}

/** The images of a collection list, kept once per list so the indexes above stay cached. */
const imageLists = new WeakMap<CollectionItem[], CollectionItem[]>()
function imagesOf(items: CollectionItem[]): CollectionItem[] {
  let images = imageLists.get(items)
  if (!images) imageLists.set(items, (images = items.filter(isImage)))
  return images
}

/**
 * Typing "//word" offers items from the collection; picking one puts its text in place.
 * Only word starts match. First come the groups for the word (named after it, also inflected,
 * or holding it as an entry), then entries whose text matches, then category and tag matches.
 * Sensory images come in "//" only as groups, after the other groups; "///" offers images alone.
 * ":sense" after the word keeps the entries with that sense.
 */
export function collectionCompletionSource(
  items: () => CollectionItem[],
  preferences?: () => Preferences,
  onUse?: (item: CollectionItem) => void,
  /** The other chapters of the book, lower-cased: images and phrases are counted there too. */
  book?: () => string,
) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos)
    const before = line.text.slice(0, context.pos - line.from)
    const match = TRIGGER.exec(before)
    if (!match) return null
    const imagesOnly = match[2] === '/'
    const query = match[3].trim().toLowerCase()
    if (!query) return null
    const sense = match[4] === undefined ? undefined : parseSense(match[4])
    if (sense === null) return null
    const from = context.pos - match[1].length
    const all = imagesOnly ? imagesOf(items()) : items()
    const groups = groupsFor(all, query)
    const groupOrder = [...groups]
    const fields = fieldsOf(all)
    let ranked: CollectionItem[][] = [[], [], []]
    all.forEach((item, i) => {
      if (item.group && groups.has(groupKey(item))) ranked[0].push(item)
      // In "//" an image comes only with its group.
      else if (!imagesOnly && fields[i].image) return
      else if (startsWord(fields[i].text, query)) ranked[1].push(item)
      else if (fields[i].other.some((field) => startsWord(field, query))) ranked[2].push(item)
    })
    if (sense) ranked = ranked.map((step) => step.filter((item) => senseOf(item) === sense))
    // Within the first step the groups stay together, in the order they first appear: groups for the word itself
    // before groups for another form of it, and at each of the two the image groups after the others.
    const chapter = (context.state.doc.sliceString(0, from) + context.state.doc.sliceString(context.pos)).toLowerCase()
    const rest = book?.() ?? ''
    // Phrases and images already in the book or this chapter (an image used there moves down in its group).
    const inBook = new Map<CollectionItem, boolean>()
    const usedInBook = (item: CollectionItem) => {
      let used = inBook.get(item)
      if (used === undefined)
        inBook.set(item, (used = wordsIn(item.text) >= 2 && (countIn(chapter, item.text) > 0 || (!!rest && countElsewhere(rest, item.text) > 0))))
      return used
    }
    const given = preferences?.()
    const prefs = given && { ...given, usedInBook }
    const exact = exactGroupsFor(all, query)
    const tiers = groupOrder.length
    const place = (item: CollectionItem) =>
      (exact.has(groupKey(item)) ? 0 : 2 * tiers) + (isImage(item) ? tiers : 0) + groupOrder.indexOf(groupKey(item))
    ranked[0].sort((a, b) => place(a) - place(b) || preferred(a, b, prefs))
    // Group matches stand under a heading per group (which says where they come from), the rest under one heading.
    const headings = new Map<string, CompletionSection>()
    const sectionOf = (item: CollectionItem) => {
      const key = groupKey(item)
      let heading = headings.get(key)
      if (!heading) headings.set(key, (heading = { name: `${item.group} · ${item.category}`, rank: headings.size }))
      return heading
    }
    const shown = ranked.flatMap((step, index) => step.map((item) => ({ item, grouped: index === 0 }))).slice(0, MAX_OPTIONS)
    const options: CollectionCompletion[] = shown.map(({ item, grouped }) => {
        const line = grouped ? about(item) : describe(item)
        const here = countIn(chapter, item.text)
        const words = wordsIn(item.text)
        const elsewhere = words >= 2 && rest ? countElsewhere(rest, item.text) : 0
        const detail = [usesLine(here, elsewhere, words), line].filter(Boolean).join(' · ')
        return {
          // Shown without markup; the text itself goes in as written.
          label: item.text.replace(/\*\*|__|==|[*_]/g, ''),
          ...(detail ? { detail } : {}),
          section: grouped ? sectionOf(item) : MORE_MATCHES,
          type: 'text',
          apply: (view, completion, start, end) => {
            view.dispatch({ ...insertCompletionText(view.state, item.text, start, end), annotations: pickedCompletion.of(completion) })
            onUse?.(item)
          },
          ...(here || elsewhere ? { used: true } : {}),
        }
      })
    if (options.length === 0) return null
    // The search word stays the filter, so the list keeps its order and is not re-ranked by label.
    return { from, options, filter: false }
  }
}
