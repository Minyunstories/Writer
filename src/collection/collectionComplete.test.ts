import { CompletionContext, type Completion } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, test } from 'vitest'
import type { CollectionItem } from '../types'
import { collectionCompletionSource, describe, isImage, labelsOf, parseSense, senseOf, usesLine, type Preferences } from './collectionComplete'
import { favoriteKey } from './favoritesFile'

const items: CollectionItem[] = [
  { id: '1', text: 'She looked away.', category: 'Blicke', group: 'Ausweichen', createdAt: 1, updatedAt: 1 },
  { id: '2', text: 'He nodded once.', category: 'Nicken', createdAt: 1, updatedAt: 1 },
]
const source = collectionCompletionSource(() => items)
const complete = (doc: string) => source(new CompletionContext(EditorState.create({ doc }), doc.length, false))

test('"//" with a search word offers matching items from text, category and group', () => {
  expect(complete('Then //look')?.options.map((o) => o.label)).toEqual(['She looked away.'])
  expect(complete('//nick')?.options.map((o) => o.label)).toEqual(['He nodded once.'])
  expect(complete('//ausw')?.from).toBe(0)
})

test('web addresses and plain text do not open the list', () => {
  expect(complete('see https://look')).toBeNull()
  expect(complete('Then look')).toBeNull()
  expect(complete('//')).toBeNull()
})

const bank: CollectionItem[] = [
  { id: 'a', text: 'swift', category: 'Speed', group: 'fast', createdAt: 1, updatedAt: 1 },
  { id: 'b', text: 'rapid', category: 'Speed', group: 'fast', createdAt: 2, updatedAt: 2 },
  { id: 'c', text: 'breakneck', category: 'Speed', group: 'fast', createdAt: 3, updatedAt: 3 },
  { id: 'd', text: 'brisk', category: 'Speed', group: 'fast', createdAt: 4, updatedAt: 4 },
  { id: 'e', text: 'brisk', category: 'Temperature', group: 'cool', createdAt: 5, updatedAt: 5 },
  { id: 'f', text: 'crisp', category: 'Temperature', group: 'cool', createdAt: 6, updatedAt: 6 },
  { id: 'g', text: 'swiftly done', category: 'Phrases', createdAt: 7, updatedAt: 7 },
  { id: 'h', text: 'slow', category: 'Speed', group: 'slow', createdAt: 8, updatedAt: 8 },
  { id: 'i', text: 'Swift', category: 'Notes', createdAt: 9, updatedAt: 9 },
]
const completeIn = (list: CollectionItem[], doc: string) =>
  collectionCompletionSource(() => list)(new CompletionContext(EditorState.create({ doc }), doc.length, false))
const labels = (list: CollectionItem[], doc: string) => completeIn(list, doc)?.options.map((o) => o.label)

test('a search word that is an entry brings its whole group first, then the other matches', () => {
  expect(labels(bank, 'He was //swift')).toEqual(['swift', 'rapid', 'breakneck', 'brisk', 'swiftly done', 'Swift'])
  // Siblings stand under their group's heading, which says where they come from.
  expect(completeIn(bank, '//swift')?.options[1].section).toEqual({ name: 'fast · Speed', rank: 0 })
  expect(completeIn(bank, '//swift')?.options[1].detail).toBeUndefined()
})

test('a word in several groups offers all of them; partial words and entries without a group offer no siblings', () => {
  expect(labels(bank, '//brisk')).toEqual(['swift', 'rapid', 'breakneck', 'brisk', 'brisk', 'crisp'])
  expect(labels(bank, '//swif')).toEqual(['swift', 'swiftly done', 'Swift'])
  expect(labels([bank[6], bank[0]], '//swiftly done')).toEqual(['swiftly done'])
})

test('the list stays at 30', () => {
  const many: CollectionItem[] = Array.from({ length: 40 }, (_, n) => ({
    id: `m${n}`, text: n === 0 ? 'quick' : `quick ${n}`, category: 'Speed', group: n < 20 ? 'fast' : 'other', createdAt: n, updatedAt: n,
  }))
  const shown = labels(many, '//quick')!
  expect(shown).toHaveLength(30)
  expect(shown.slice(0, 30)).toEqual(many.slice(0, 30).map((i) => i.text))
})

const words: CollectionItem[] = [
  { id: 'n1', text: 'He was cold to her.', category: '1. Distance', group: 'Coldness', createdAt: 1, updatedAt: 1 },
  { id: 'n2', text: 'Holding his breath.', category: '2. Fear', createdAt: 2, updatedAt: 2 },
  { id: 'w1', text: 'chilly', category: 'Temperature', group: 'cold (air)', createdAt: 3, updatedAt: 3 },
  { id: 'w2', text: 'icy', category: 'Temperature', group: 'cold (air)', createdAt: 4, updatedAt: 4 },
  { id: 'w3', text: 'elderly', category: 'Age', group: 'old (people)', createdAt: 5, updatedAt: 5 },
  { id: 'w4', text: 'stone-cold', category: 'Temperature', group: 'cold (touch)', createdAt: 6, updatedAt: 6 },
  { id: 'w5', text: 'strolled', category: 'Verbs', group: 'walked (slowly)', createdAt: 7, updatedAt: 7 },
  { id: 'w6', text: 'ambled', category: 'Verbs', group: 'walked (slowly)', createdAt: 8, updatedAt: 8 },
  { id: 'w7', text: 'swift', category: 'Speed', group: 'fast', createdAt: 9, updatedAt: 9 },
  { id: 'w8', text: 'rapid', category: 'Speed', group: 'fast', createdAt: 10, updatedAt: 10 },
  { id: 'w9', text: 'restful', category: 'Mood', group: 'calm', createdAt: 11, updatedAt: 11 },
  { id: 'w10', text: 'tired', category: 'Body', group: 'weary', createdAt: 12, updatedAt: 12 },
  { id: 'w11', text: 'old as the hills', category: 'Age', group: 'ancient', createdAt: 13, updatedAt: 13 },
  { id: 'w12', text: 'bitter', category: 'Temperature', group: 'cold (air)', tags: ['Word Bank'], createdAt: 14, updatedAt: 14 },
]

test('only word starts match: "//old" finds old, not cold or holding', () => {
  expect(labels(words, '//old')).toEqual(['elderly', 'old as the hills'])
  expect(labels(words, '//red')).toBeUndefined()
  // A word start after a hyphen counts.
  expect(labels(words, '//cold')).toContain('stone-cold')
})

test('groups named after the word come first, then text matches, then category and tag matches', () => {
  // „Coldness“ is not a name for „cold“, so that beat only matches by its text.
  expect(labels(words, '//cold')).toEqual(['chilly', 'icy', 'bitter', 'stone-cold', 'He was cold to her.'])
  expect(labels(words, '//temp')).toEqual(['chilly', 'icy', 'stone-cold', 'bitter'])
  expect(labels(words, '//word bank')).toEqual(['bitter'])
})

test('inflected forms find their group: walking, walks, swiftly, colder', () => {
  expect(labels(words, '//walking')).toEqual(['strolled', 'ambled'])
  expect(labels(words, '//walks')).toEqual(['strolled', 'ambled'])
  expect(labels(words, '//swiftly')).toEqual(['swift', 'rapid'])
  // "Coldness" is no inflection of "cold" (-ness is not a form), so only the cold groups.
  expect(labels(words, '//colder')).toEqual(['chilly', 'icy', 'bitter', 'stone-cold'])
  // Forms of fewer than three letters never join words: "red" is not "rest…".
  expect(labels(words, '//rested')).toBeUndefined()
})

test('suggestions already in the chapter stay in place, marked with how often they occur', () => {
  const options = completeIn(words, 'The chilly night. Chilly, she thought. An icy-blue sky. //cold')!.options
  expect(options.map((o) => o.label)).toEqual(['chilly', 'icy', 'bitter', 'stone-cold', 'He was cold to her.'])
  expect(options[0].detail).toBe('2× im Kapitel')
  expect(options[1].detail).toBe('1× im Kapitel')
  expect(options[2].detail).toBeUndefined()
  expect(options.filter((o) => (o as { used?: boolean }).used).map((o) => o.label)).toEqual(['chilly', 'icy'])
  // The word being typed does not count itself.
  expect(completeIn(words, 'It was //chilly')!.options[0].detail).toBeUndefined()
})

test('only the names before the brackets lead to a group, as a whole: "thin" is not "things"', () => {
  const list: CollectionItem[] = [
    { id: 'x1', text: 'He hid his face.', category: '5. Shame', group: 'Light embarrassment', createdAt: 1, updatedAt: 1 },
    { id: 'x2', text: 'vast', category: 'Size', group: 'big / large (things, spaces)', createdAt: 2, updatedAt: 2 },
    { id: 'x3', text: 'slender', category: 'Size', group: 'thin (people)', createdAt: 3, updatedAt: 3 },
    { id: 'x4', text: 'featherlight', category: 'Weight', group: 'light (weight)', createdAt: 4, updatedAt: 4 },
    { id: 'x5', text: 'airy', category: 'Weight', group: 'light (weight)', createdAt: 5, updatedAt: 5 },
  ]
  expect(labels(list, '//thin')).toEqual(['slender'])
  // The beat group only matches as a group name, after the real groups.
  expect(labels(list, '//light')).toEqual(['featherlight', 'airy', 'He hid his face.'])
  expect(labels(list, '//large')).toEqual(['vast'])
})

test('within a group: favourites first, then recently used (newest first), then the rest in its order', () => {
  const group: CollectionItem[] = ['swift', 'rapid', 'speedy', 'brisk', 'hasty'].map((text, n) => ({
    id: `g${n}`, text, category: 'Speed', group: 'fast', createdAt: n, updatedAt: n,
  }))
  const prefs = () => ({
    favorites: new Set([favoriteKey('Speed', 'brisk')]),
    recent: new Map([[favoriteKey('Speed', 'rapid'), 1], [favoriteKey('Speed', 'hasty'), 2]]),
  })
  const source = collectionCompletionSource(() => group, prefs)
  const result = source(new CompletionContext(EditorState.create({ doc: '//fast' }), 6, false))!
  expect(result.options.map((o) => o.label)).toEqual(['brisk', 'hasty', 'rapid', 'swift', 'speedy'])
})

test('picking a suggestion puts it in place and tells which word was used', () => {
  const used: string[] = []
  const source = collectionCompletionSource(() => bank, undefined, (item) => used.push(item.text))
  const view = new EditorView({ state: EditorState.create({ doc: 'He was //swift' }), parent: document.body })
  const result = source(new CompletionContext(view.state, view.state.doc.length, false))!
  const rapid = result.options.find((o) => o.label === 'rapid')!
  ;(rapid.apply as (view: EditorView, completion: Completion, from: number, to: number) => void)(view, rapid, result.from, view.state.doc.length)
  expect(view.state.doc.toString()).toBe('He was rapid')
  expect(used).toEqual(['rapid'])
  view.destroy()
})

test('a hint and markers come first in the line under a suggestion', () => {
  const list: CollectionItem[] = [
    { id: 'h1', text: 'close', category: 'Temperature', group: 'hot (air)', note: 'schwül, stickig', tags: ['Word Bank', 'British'], createdAt: 1, updatedAt: 1 },
    { id: 'h2', text: 'baking', category: 'Temperature', group: 'hot (air)', tags: ['Word Bank'], createdAt: 2, updatedAt: 2 },
  ]
  const options = completeIn(list, 'It was close. //hot')!.options
  expect(options[0].detail).toBe('1× im Kapitel · schwül, stickig · British')
  expect(options[1].detail).toBeUndefined()
})

const scenes: CollectionItem[] = [
  { id: 'i0', text: 'gold burning in the firelight', category: 'Images · Jewellery', group: 'gold', tags: ['Sensory Images', 'sight'], createdAt: 0, updatedAt: 0 },
  { id: 'b1', text: 'chilly', category: 'Temperature', group: 'cold (air)', tags: ['Word Bank'], createdAt: 1, updatedAt: 1 },
  { id: 'b2', text: 'frosty', category: 'Temperature', group: 'cold (air)', tags: ['Word Bank'], createdAt: 2, updatedAt: 2 },
  { id: 'b3', text: 'golden', category: 'Colour & Shade', group: 'yellow / gold', tags: ['Word Bank'], createdAt: 3, updatedAt: 3 },
  { id: 'b4', text: 'gilt', category: 'Colour & Shade', group: 'yellow / gold', tags: ['Word Bank'], createdAt: 4, updatedAt: 4 },
  { id: 'i1', text: 'breath clouding in the air', category: 'Images · Seasons & Times', group: 'winter', tags: ['Sensory Images', 'sight'], createdAt: 5, updatedAt: 5 },
  { id: 'i2', text: 'the iron smell of frost', category: 'Images · Seasons & Times', group: 'winter', tags: ['Sensory Images', 'Smell'], createdAt: 6, updatedAt: 6 },
  { id: 'i3', text: 'a dark, cold night', category: 'Images · Seasons & Times', group: 'night', tags: ['Sensory Images', 'sight'], createdAt: 7, updatedAt: 7 },
]

test('//winter shows its image group', () => {
  expect(labels(scenes, 'It was //winter')).toEqual(['breath clouding in the air', 'the iron smell of frost'])
})

test('//cold leaves out images found only by text', () => {
  expect(labels(scenes, 'It was //cold')).toEqual(['chilly', 'frosty'])
})

test('///cold shows only images', () => {
  expect(labels(scenes, 'It was ///cold')).toEqual(['a dark, cold night'])
  expect(labels(scenes, '///winter')).toEqual(['breath clouding in the air', 'the iron smell of frost'])
})

test('//gold: word bank group first, image group after', () => {
  expect(labels(scenes, '//gold')).toEqual(['golden', 'gilt', 'gold burning in the firelight'])
})

test('sense filter in English, German and by prefix', () => {
  for (const sense of ['smell', 'riechen', 'sm', 'RI']) expect(labels(scenes, `//winter:${sense}`)).toEqual(['the iron smell of frost'])
  expect(labels(scenes, '///night:sehen')).toEqual(['a dark, cold night'])
  expect(labels(scenes, '//winter:')).toEqual(['breath clouding in the air', 'the iron smell of frost'])
  // Ambiguous (sight, sound, smell, schmecken) or unknown: no list.
  expect(labels(scenes, '//winter:s')).toBeUndefined()
  expect(labels(scenes, '//winter:xyz')).toBeUndefined()
})

test('three slashes in addresses open nothing', () => {
  expect(completeIn(scenes, 'see file:///winter')).toBeNull()
  expect(completeIn(scenes, 'path a////winter')).toBeNull()
})

test('parseSense knows the six senses in English and German', () => {
  expect(parseSense('Hören')).toBe('sound')
  expect(parseSense('kö')).toBe('body')
  expect(parseSense('touch')).toBe('touch')
  expect(parseSense('')).toBeUndefined()
  expect(parseSense('t')).toBeNull()
})

test('an image is tagged as one or lives in an Images area', () => {
  expect(isImage(scenes[0])).toBe(true)
  expect(isImage({ id: 'o', text: 'my own picture', category: 'Images · Mine', createdAt: 1, updatedAt: 1 })).toBe(true)
  expect(isImage(scenes[1])).toBe(false)
  expect(senseOf(scenes[6])).toBe('smell')
  expect(senseOf(scenes[1])).toBeUndefined()
})

test('an image group named after the word comes before word bank groups that only share a form of it', () => {
  const list: CollectionItem[] = [
    { id: 'f1', text: 'touching', category: 'Situations', group: 'tragic', tags: ['Word Bank'], createdAt: 1, updatedAt: 1 },
    { id: 'f2', text: 'moving', category: 'Situations', group: 'tragic', tags: ['Word Bank'], createdAt: 2, updatedAt: 2 },
    { id: 'f3', text: 'a brush of fingertips', category: 'Images · Sensations', group: 'touch / caress', tags: ['Sensory Images', 'touch'], createdAt: 3, updatedAt: 3 },
  ]
  expect(labels(list, '//touch')).toEqual(['a brush of fingertips', 'touching', 'moving'])
})

test('grouped suggestions sit under their group heading', () => {
  const options = completeIn(scenes, 'It was //winter')!.options
  expect(options[0].section).toEqual({ name: 'winter · Images · Seasons & Times', rank: 0 })
  expect(options[1].section).toEqual({ name: 'winter · Images · Seasons & Times', rank: 0 })
  // The heading says where it comes from, so the line under it only has hint, markers and sense.
  expect(options[0].detail).toBe('sight')
  const gold = completeIn(scenes, '//gold')!.options
  expect(gold.map((o) => (o.section as { name: string }).name)).toEqual(['yellow / gold · Colour & Shade', 'yellow / gold · Colour & Shade', 'gold · Images · Jewellery'])
  expect((gold[2].section as { rank: number }).rank).toBe(1)
})

test('text and tag matches stand under „Weitere Treffer“ with the full line', () => {
  const option = completeIn(scenes, '///cold')!.options[0]
  expect(option.section).toEqual({ name: 'Weitere Treffer', rank: 1e6 })
  expect(option.detail).toBe('sight · Images · Seasons & Times · night')
})

test('stock shows as a marker, the sense after the markers', () => {
  const item: CollectionItem = { id: 's', text: 'the dead of night', category: 'Images · Seasons & Times', group: 'midnight', note: 'tiefste Nacht', tags: ['Sensory Images', 'stock', 'sight'], createdAt: 1, updatedAt: 1 }
  expect(describe(item)).toBe('tiefste Nacht · stock · sight · Images · Seasons & Times · midnight')
  expect(labelsOf(item)).toEqual(['stock', 'sight'])
})

test('the line says how often an entry stands in the book and here', () => {
  expect(usesLine(1, 2, 5)).toBe('3× im Buch, davon 1× hier')
  expect(usesLine(0, 2, 5)).toBe('2× im Buch')
  expect(usesLine(1, 0, 5)).toBe('1× im Kapitel')
  expect(usesLine(0, 4, 1)).toBe('')
  expect(usesLine(2, 0, 1)).toBe('2× im Kapitel')
})

test('images and phrases count in the whole book; single words only in the chapter', () => {
  const book = () => 'the storm came. the iron smell of frost. rain fell. the iron smell of frost. chilly.'
  const source = collectionCompletionSource(() => scenes, undefined, undefined, book)
  const ask = (doc: string) => source(new CompletionContext(EditorState.create({ doc }), doc.length, false))!.options
  const frost = ask('The iron smell of frost. It was //winter').find((o) => o.label === 'the iron smell of frost')!
  expect(frost.detail).toBe('3× im Buch, davon 1× hier · smell')
  expect((frost as { used?: boolean }).used).toBe(true)
  const elsewhere = ask('It was //winter').find((o) => o.label === 'the iron smell of frost')!
  expect(elsewhere.detail).toBe('2× im Buch · smell')
  expect((elsewhere as { used?: boolean }).used).toBe(true)
  // „chilly“ stands in another chapter, but a single word is only counted where you write.
  const chilly = ask('It was //cold').find((o) => o.label === 'chilly')!
  expect(chilly.detail).toBeUndefined()
  expect((chilly as { used?: boolean }).used).toBeUndefined()
})

const pics: CollectionItem[] = ['a', 'b', 'c', 'd'].map((t, n) => ({
  id: `p${n}`, text: `image ${t} here`, category: 'Images · Test', group: 'scene', tags: ['Sensory Images', 'sight'], createdAt: n, updatedAt: n,
}))
const picKey = (t: string) => favoriteKey('Images · Test', `image ${t} here`)

test('used images move down: unused first, then older uses, the newest last', () => {
  const ask = (list: CollectionItem[], prefs: Preferences, book?: () => string) =>
    collectionCompletionSource(() => list, () => prefs, undefined, book)(new CompletionContext(EditorState.create({ doc: '//scene' }), 7, false))!.options.map((o) => o.label)
  const recent = new Map([[picKey('a'), 1], [picKey('b'), 2]])
  expect(ask(pics.slice(0, 3), { favorites: new Set(), recent })).toEqual(['image c here', 'image a here', 'image b here'])
  expect(ask(pics.slice(0, 3), { favorites: new Set([picKey('b')]), recent })).toEqual(['image b here', 'image c here', 'image a here'])
  // In the book but not used here lately: after the unused, before the recent ones.
  expect(ask(pics, { favorites: new Set(), recent }, () => 'the storm came. image c here.')).toEqual(['image d here', 'image c here', 'image a here', 'image b here'])
})
