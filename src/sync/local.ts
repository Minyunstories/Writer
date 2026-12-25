import { collectionFile, hasCollection, mergeCollections, parseCollection } from '../collection/collectionFile'
import { favoritesFile, mergeFavorites, parseFavorites } from '../collection/favoritesFile'
import { FAVORITES_ID } from '../storage/favorites'
import { modulesFile, parseModules } from '../modules/modulesFile'
import { parseShelf, shelfFile } from '../shelf/shelfFile'
import { mergeVocabulary, parseVocabulary, vocabularyFile } from '../vocabulary/vocabularyFile'
import { addressFile, mergeAddress, parseAddress } from '../address/addressFile'
import { mergeSketch, parseSketch, sketchFile } from '../sketches/sketchFile'
import { mergeStamps, parseStamps, stampsFile } from '../sketches/stampsFile'
import { COLLECTION_ID } from '../storage/collection'
import { STAMPS_ID } from '../storage/stamps'
import type { IDBPTransaction } from 'idb'
import { cleanPlace } from '../lib/bookStyle'
import { cleanSpelling } from '../storage/spelling'
import { cleanList, db, newId, type Schema } from '../storage/connection'
import type { Book, Chapter, ChapterComment, Collection, Favorites, FontId, StampLibrary, WikiEntry, WikiFolder, WikiImage } from '../types'
import {
  bundleToFiles,
  classifyPath,
  COLLECTION_PATH,
  FAVORITES_PATH,
  STAMPS_PATH,
  colorsFile as colorsText,
  parseTemplateBlocks,
  templateBlocksFile as templateBlocksText,
  notesFile,
  parseNotes,
  parseVersion,
  orderFile as orderText,
  parseColors,
  parseOrder,
  placeFile as placeText,
  styleFile as styleText,
  entryToFile,
  parseDates,
  parseStatus,
  parseComments,
  parseRelations,
  mergeRelations,
  relationsFile,
  graphFile,
  parseGraph,
  groupsFile,
  parseGroups,
  parseEntry,
  parseJson,
  parseStyle,
  stringList,
  text,
  parseTrash,
  type BookFile,
  type FileData,
  type FileSet,
} from './files'
import type { ShaMap } from './plan'

const STORES = ['books', 'chapters', 'wikiFolders', 'wikiEntries', 'wikiImages', 'shared', 'versions', 'trash'] as const
const FONTS: FontId[] = ['literata', 'inter', 'courier-prime']
const COPY_SUFFIX = ' (Fassung von diesem Gerät)'
const NOTE_SEPARATOR = '\n\n--- Fassung von diesem Gerät ---\n\n'
const IMAGE_TYPES: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif' }

type Tx = IDBPTransaction<Schema, typeof STORES extends readonly (infer S)[] ? S[] : never, 'readwrite'>

export interface ConflictNote {
  bookTitle: string
  kind: 'chapter' | 'entry' | 'outline' | 'book' | 'folders' | 'image' | 'tags' | 'templates' | 'style' | 'dates'
  name: string
}

export interface RemoteChange {
  /** Files that are new or changed in the repository. */
  write: FileSet
  /** Files deleted in the repository. */
  remove: string[]
  /** Files changed on both sides; the local version is whatever is stored now. */
  conflicts: { path: string; remote: FileData }[]
  /** The local files as they were when the run was planned. */
  snapshot: FileSet
}

/** Everything stored on this device, as repository files. */
export async function readLocalFiles(): Promise<FileSet> {
  const database = await db()
  const [books, chapters, folders, entries, images, collection, favorites, versions, trash, stamps] = await Promise.all([
    database.getAll('books'),
    database.getAll('chapters'),
    database.getAll('wikiFolders'),
    database.getAll('wikiEntries'),
    database.getAll('wikiImages'),
    database.get('shared', COLLECTION_ID),
    database.get('shared', FAVORITES_ID),
    database.getAll('versions'),
    database.getAll('trash'),
    database.get('shared', STAMPS_ID),
  ])
  const files: FileSet = new Map()
  if (collection && 'items' in collection && hasCollection(collection)) files.set(COLLECTION_PATH, collectionFile(collection))
  const favoritesText = favorites && 'marks' in favorites ? favoritesFile(favorites) : undefined
  if (favoritesText) files.set(FAVORITES_PATH, favoritesText)
  const stampsText = stamps && 'stamps' in stamps ? stampsFile(stamps) : null
  if (stampsText) files.set(STAMPS_PATH, stampsText)
  for (const book of books) {
    const own = <T extends { bookId: string }>(list: T[]) => list.filter((item) => item.bookId === book.id)
    const bundle = bundleToFiles({
      book,
      chapters: own(chapters),
      folders: own(folders),
      entries: own(entries),
      images: own(images),
      versions: own(versions),
      trash: own(trash),
    })
    for (const [path, data] of bundle) files.set(path, data)
  }
  return files
}

const KIND_ORDER = ['book', 'style', 'modules', 'shelf', 'place', 'folders', 'templates', 'templateBlocks', 'chapter', 'outline', 'tags', 'dates', 'status', 'groups', 'comments', 'entry', 'wikiOrder', 'folderColors', 'notes', 'relations', 'vocabulary', 'address', 'sketch', 'graph', 'stars', 'spelling', 'collection', 'favorites', 'stamps', 'version', 'trash', 'image']

/**
 * Applies changes from the repository to this device, file by file, in one transaction.
 * Only records whose file changed are touched. Where the stored text differs from what
 * the run saw when it was planned, both versions are kept. Returns one note per conflict
 * and the paths that could not be applied. If anything fails, nothing is changed.
 */
export async function applyRemoteFiles(change: RemoteChange): Promise<{ notes: ConflictNote[]; skipped: string[]; obsolete: string[]; createdBooks: string[] }> {
  const tx = (await db()).transaction([...STORES], 'readwrite') as unknown as Tx
  const books = tx.objectStore('books')
  const chapters = tx.objectStore('chapters')
  const folders = tx.objectStore('wikiFolders')
  const entries = tx.objectStore('wikiEntries')
  const images = tx.objectStore('wikiImages')
  const shared = tx.objectStore('shared')
  const versions = tx.objectStore('versions')
  const trash = tx.objectStore('trash')
  const pending: { bookId: string; kind: ConflictNote['kind']; name: string }[] = []
  const skipped: string[] = []
  /** Files the repository no longer needs: trash of a book that is not here (an older app deleted it). */
  const obsolete: string[] = []
  /** Books that were not here and had to be created for a file (new there, or deleted here while the run fetched). */
  const createdBooks: string[] = []
  const imageMeta = new Map<string, { entryId: string; type: string; width: number; height: number }>()
  const snapshotText = (path: string) => (change.snapshot.has(path) ? text(change.snapshot.get(path)) : undefined)
  const now = Date.now()
  /** Chapters whose text comes with this change. */
  const incomingText = new Set(
    [...change.write.keys(), ...change.conflicts.map((conflict) => conflict.path)].flatMap((path) => {
      const info = classifyPath(path)
      return info?.kind === 'chapter' ? [info.id] : []
    }),
  )
  /**
   * A chapter that is not here and whose text does not come with this change was deleted here (moved to the
   * trash, before or during the run). Another file of it must not bring it back as an empty chapter: its empty
   * text would then replace the real one in the repository, and restoring it would keep the empty text.
   */
  const deletedHere = async (id: string) => !incomingText.has(id) && !(await chapters.get(id))

  const ensureBook = async (bookId: string): Promise<Book> => {
    const existing = await books.get(bookId)
    if (existing) return existing
    const created: Book = { id: bookId, title: 'Unbenannt', font: 'literata', chapterOrder: [], createdAt: now, updatedAt: now }
    await books.put(created)
    createdBooks.push(bookId)
    return created
  }

  const ensureChapter = async (bookId: string, id: string): Promise<Chapter> => {
    const existing = await chapters.get(id)
    if (existing) return existing
    const book = await ensureBook(bookId)
    const created: Chapter = { id, bookId, title: 'Unbenannt', content: '', outline: '', updatedAt: now }
    await chapters.put(created)
    if (!book.chapterOrder.includes(id)) await books.put({ ...book, chapterOrder: [...book.chapterOrder, id] })
    return created
  }

  const entryFile = async (entry: WikiEntry): Promise<string> =>
    entryToFile(entry, await images.index('entryId').getAll(entry.id))

  async function writeBook(path: string, bookId: string, data: FileData, conflict: boolean) {
    const file = parseJson<BookFile>(data)
    if (!file || !Array.isArray(file.chapters)) {
      skipped.push(path)
      return
    }
    await ensureBook(bookId)
    const listed: BookFile['chapters'] = []
    for (const item of file.chapters) {
      if (item && typeof item.id === 'string' && !(await deletedHere(item.id))) listed.push(item)
    }
    for (const item of listed) {
      const chapter = await ensureChapter(bookId, item.id)
      const title = typeof item.title === 'string' && item.title.trim() ? item.title : chapter.title
      // Tags live in tags.json; a book.json never changes them.
      if (title !== chapter.title) await chapters.put({ ...chapter, title, updatedAt: now })
    }
    const book = (await books.get(bookId))!
    const listedIds = listed.map((item) => item.id)
    const localOnly = (await chapters.index('bookId').getAllKeys(bookId)).filter((id) => !listedIds.includes(id))
    // Local-only chapters keep their relative order and go to the end.
    localOnly.sort((a, b) => book.chapterOrder.indexOf(a) - book.chapterOrder.indexOf(b))
    const next: Book = {
      ...book,
      title: typeof file.title === 'string' && file.title.trim() ? file.title : book.title,
      font: FONTS.includes(file.font) ? file.font : book.font,
      createdAt: Number(file.createdAt) || book.createdAt,
      updatedAt: now,
      chapterOrder: [...listedIds, ...localOnly],
    }
    await books.put(next)
    if (conflict) pending.push({ bookId, kind: 'book', name: next.title })
  }

  async function writeChapter(path: string, bookId: string, id: string, data: FileData, conflict: boolean) {
    const remote = text(data)
    const chapter = await ensureChapter(bookId, id)
    const changedSincePlan = (snapshotText(path) ?? '') !== chapter.content
    if ((conflict || changedSincePlan) && chapter.content !== '' && chapter.content !== remote) {
      // Keep the local text as its own chapter right after this one.
      const copy: Chapter = { id: newId(), bookId, title: `${chapter.title}${COPY_SUFFIX}`, content: chapter.content, outline: '', updatedAt: now }
      await chapters.put(copy)
      const book = (await books.get(bookId))!
      const order = [...book.chapterOrder]
      order.splice(order.indexOf(id) + 1, 0, copy.id)
      await books.put({ ...book, chapterOrder: order, updatedAt: now })
      pending.push({ bookId, kind: 'chapter', name: chapter.title })
    }
    await chapters.put({ ...chapter, content: remote, updatedAt: now })
  }

  /** Named versions only change their name; whichever arrives is taken. */
  async function writeVersion(path: string, bookId: string, data: FileData | undefined) {
    const version = parseVersion(bookId, data)
    if (!version) {
      skipped.push(path)
      return
    }
    await versions.put(version)
  }

  /** A trash file never changes once written: take it as it is. */
  async function writeTrash(path: string, bookId: string, id: string, data: FileData) {
    // Books come first in a run, so a book that is still missing here does not exist any more.
    if (!(await books.get(bookId))) {
      obsolete.push(path)
      return
    }
    const item = parseTrash(bookId, id, data)
    if (!item) {
      skipped.push(path)
      return
    }
    await trash.put(item)
  }

  async function removeChapter(path: string, id: string) {
    const chapter = await chapters.get(id)
    if (!chapter) return
    // Changed since the run was planned: keep it; the next run uploads it again.
    if (snapshotText(path) !== chapter.content) return
    await chapters.delete(id)
    for (const key of await versions.index('chapterId').getAllKeys(id)) await versions.delete(key)
    const book = await books.get(chapter.bookId)
    if (book) await books.put({ ...book, chapterOrder: book.chapterOrder.filter((item) => item !== id), updatedAt: now })
  }

  async function writeOutline(path: string, bookId: string, id: string, data: FileData, conflict: boolean) {
    if (await deletedHere(id)) {
      // Nothing to attach it to; this device never writes it back, so the repository drops it.
      obsolete.push(path)
      return
    }
    const remote = text(data)
    const chapter = await ensureChapter(bookId, id)
    const local = chapter.outline ?? ''
    const changedSincePlan = (snapshotText(path) ?? '') !== local
    let outline = remote
    if ((conflict || changedSincePlan) && local !== '' && local !== remote) {
      outline = `${remote}${NOTE_SEPARATOR}${local}`
      pending.push({ bookId, kind: 'outline', name: chapter.title })
    }
    await chapters.put({ ...chapter, outline, updatedAt: now })
  }

  async function removeOutline(path: string, id: string) {
    const chapter = await chapters.get(id)
    if (!chapter || (snapshotText(path) ?? '') !== (chapter.outline ?? '')) return
    await chapters.put({ ...chapter, outline: '', updatedAt: now })
  }

  /** A file mapping ids to string lists (tags.json, wiki/templates.json); null when unreadable. */
  const listMap = (data: FileData | undefined): Record<string, string[]> | null => {
    if (data === undefined) return {}
    const parsed = parseJson<unknown>(data)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([id, list]) => [id, stringList(list)]))
  }
  const sameList = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b)

  /**
   * Takes over lists from the repository. Where this device changed a list since the run was
   * planned, or both sides changed the file, the two lists are merged so nothing is dropped.
   * Returns true when a merge kept something the repository did not have.
   */
  async function applyLists(
    path: string,
    data: FileData | undefined,
    conflict: boolean,
    items: { id: string; list: string[]; set: (list: string[]) => Promise<void> }[],
  ): Promise<boolean> {
    const remote = listMap(data)
    if (!remote) {
      skipped.push(path)
      return false
    }
    const planned = listMap(change.snapshot.get(path)) ?? {}
    let kept = false
    for (const item of items) {
      const theirs = remote[item.id] ?? []
      const changedHere = !sameList(planned[item.id] ?? [], item.list)
      const next = conflict || changedHere ? cleanList([...theirs, ...item.list]) : theirs
      if (!sameList(next, theirs)) kept = true
      if (!sameList(next, item.list)) await item.set(next)
    }
    return kept && conflict
  }

  async function writeTags(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const items = (await chapters.index('bookId').getAll(bookId)).map((chapter) => ({
      id: chapter.id,
      list: chapter.tags ?? [],
      set: async (tags: string[]) => {
        const next: Chapter = { ...chapter, updatedAt: now }
        if (tags.length > 0) next.tags = tags
        else delete next.tags
        await chapters.put(next)
      },
    }))
    if (await applyLists(path, data, conflict, items)) pending.push({ bookId, kind: 'tags', name: 'Tags' })
  }

  async function writeTemplates(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const items = (await folders.index('bookId').getAll(bookId)).map((folder) => ({
      id: folder.id,
      list: folder.template ?? [],
      set: async (template: string[]) => {
        const next: WikiFolder = { ...folder }
        if (template.length > 0) next.template = template
        else delete next.template
        await folders.put(next)
      },
    }))
    if (await applyLists(path, data, conflict, items)) pending.push({ bookId, kind: 'templates', name: 'Vorlagen' })
  }

  /** Cover and highlight: the repository's colours; on a conflict the other device wins, with a note. */
  async function writeStyle(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const style = parseStyle(data)
    if (!style) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    // Picked here after the run was planned: this device's colours stay and go up next time.
    if (!conflict && (snapshotText(path) ?? '') !== (styleText(book) ?? '')) return
    const next: Book = { ...book }
    delete next.cover
    delete next.highlight
    if (style.cover) next.cover = style.cover
    if (style.highlight) next.highlight = style.highlight
    if (next.cover !== book.cover || next.highlight !== book.highlight) {
      await books.put(next)
      if (conflict) pending.push({ bookId, kind: 'style', name: next.title })
    }
  }

  /** Module switches: the repository's, unless switched here since the run was planned. On conflict GitHub's. */
  async function writeModules(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseModules(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    if (!conflict && (snapshotText(path) ?? '') !== ((book.modules && modulesFile(book.modules)) ?? '')) return
    const next: Book = { ...book }
    if (Object.keys(remote).length) next.modules = remote
    else delete next.modules
    await books.put(next)
  }

  /** Star and cover pattern: the repository's, unless changed here since the run was planned. On conflict GitHub's. */
  async function writeShelf(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseShelf(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const local = (book.shelf && shelfFile(book.shelf)) ?? ''
    if (!conflict && (snapshotText(path) ?? '') !== local) return
    if ((shelfFile(remote) ?? '') === local) return
    const next: Book = { ...book }
    if (shelfFile(remote)) next.shelf = remote
    else delete next.shelf
    await books.put(next)
  }

  async function removeStyle(path: string, bookId: string) {
    const book = await books.get(bookId)
    if (!book || (snapshotText(path) ?? '') !== (styleText(book) ?? '')) return
    const next: Book = { ...book }
    delete next.cover
    delete next.highlight
    await books.put(next)
  }

  /**
   * The wiki order: the repository's, unless it was changed here after the run was planned.
   * When both sides changed it, the other device's order wins; items it does not list stay
   * visible at the end of their folder.
   */
  async function writeOrder(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const order = parseOrder(data)
    if (!order) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    if (!conflict && (snapshotText(path) ?? '') !== (orderText(book) ?? '')) return
    const next: Book = { ...book }
    if (Object.keys(order).length > 0) next.wikiOrder = order
    else delete next.wikiOrder
    await books.put(next)
  }

  /**
   * The notepad: the repository's. When it was also changed here (on conflict, or since the run
   * was planned), the notes are merged by note and the newer version of each note wins.
   */
  async function writeNotes(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseNotes(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const local = book.notes ?? []
    const localText = local.length > 0 ? notesFile(local) : ''
    const changedHere = (snapshotText(path) ?? '') !== localText
    let merged = remote
    if (conflict || changedHere) {
      const byId = new Map(remote.map((note) => [note.id, note]))
      for (const note of local) {
        const theirs = byId.get(note.id)
        if (!theirs || theirs.updatedAt < note.updatedAt) byId.set(note.id, note)
      }
      merged = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt)
    }
    const next: Book = { ...book }
    if (merged.length > 0) next.notes = merged
    else delete next.notes
    await books.put(next)
  }

  /**
   * The collection shared by all books: the repository's. When it was also changed here (on
   * conflict, or since the run was planned), items are merged and deletions from either side kept.
   */
  async function writeCollection(path: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseCollection(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const stored = await shared.get(COLLECTION_ID)
    const local: Collection = stored && 'items' in stored ? { items: stored.items, deleted: stored.deleted, guide: stored.guide } : { items: [] }
    const localText = hasCollection(local) ? collectionFile(local) : ''
    const changedHere = (snapshotText(path) ?? '') !== localText
    const next = conflict || changedHere ? mergeCollections(local, remote) : remote
    await shared.put({ ...next, id: COLLECTION_ID })
  }

  /** Favourites: the repository's, unless changed here after the run was planned; on conflict merged per word. */
  async function writeFavorites(path: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseFavorites(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const stored = await shared.get(FAVORITES_ID)
    const local: Favorites = stored && 'marks' in stored ? { marks: stored.marks, ...(stored.extra ? { extra: stored.extra } : {}) } : { marks: [] }
    // Changed here during the run: unlike a whole-file kind, favourites merge safely word by word.
    const changedHere = (snapshotText(path) ?? '') !== (favoritesFile(local) ?? '')
    const next = conflict || changedHere ? mergeFavorites(local, remote) : remote
    await shared.put({ ...next, id: FAVORITES_ID })
    // A file without marks is never written back by this device; remove it instead of fetching it forever.
    if (next.marks.length === 0) obsolete.push(path)
  }

  /** Relationships: the repository's; merged when also changed here (on conflict, or since the run was planned). */
  async function writeRelations(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseRelations(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const localText = (book.relations && relationsFile(book.relations)) ?? ''
    const changedHere = (snapshotText(path) ?? '') !== localText
    const next = book.relations && (conflict || changedHere) ? mergeRelations(book.relations, remote) : remote
    const updated: Book = { ...book }
    if (relationsFile(next)) updated.relations = next
    else delete updated.relations
    await books.put(updated)
  }

  /**
   * The vocabulary book: the repository's; merged word by word when it was also changed here (on conflict, or since
   * the run was planned – the run then records the repository's file as known, so keeping only ours would lose theirs).
   */
  async function writeVocabulary(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseVocabulary(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const localText = (book.vocabulary && vocabularyFile(book.vocabulary)) ?? ''
    const changedHere = (snapshotText(path) ?? '') !== localText
    const next = book.vocabulary && (conflict || changedHere) ? mergeVocabulary(book.vocabulary, remote) : remote
    const updated: Book = { ...book }
    if (vocabularyFile(next)) updated.vocabulary = next
    else delete updated.vocabulary
    await books.put(updated)
  }

  /** Forms of address: the repository's; merged per rank, person and form when also changed here (as the vocabulary). */
  async function writeAddress(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseAddress(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const localText = (book.address && addressFile(book.address)) ?? ''
    const changedHere = (snapshotText(path) ?? '') !== localText
    const next = book.address && (conflict || changedHere) ? mergeAddress(book.address, remote) : remote
    const updated: Book = { ...book }
    if (addressFile(next)) updated.address = next
    else delete updated.address
    await books.put(updated)
  }

  /**
   * A sketch: the repository's; merged stroke by stroke when it was also drawn on here (on conflict, or since the
   * run was planned – the run then records the repository's file as known, so keeping only ours would lose theirs).
   */
  async function writeSketch(path: string, bookId: string, id: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseSketch(data, id)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const local = book.sketches?.find((sketch) => sketch.id === id)
    const changedHere = (snapshotText(path) ?? '') !== (local ? sketchFile(local) : '')
    const next = local && (conflict || changedHere) ? mergeSketch(local, remote) : remote
    const others = (book.sketches ?? []).filter((sketch) => sketch.id !== id)
    const sketches = [...others, next].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    await books.put({ ...book, sketches })
  }

  /** A sketch deleted there: gone here too, unless drawn on here since the run was planned (drawing beats deleting). */
  async function removeSketch(path: string, bookId: string, id: string) {
    const book = await books.get(bookId)
    const local = book?.sketches?.find((sketch) => sketch.id === id)
    if (!book || !local) return
    if ((snapshotText(path) ?? '') !== sketchFile(local)) return
    const sketches = book.sketches!.filter((sketch) => sketch.id !== id)
    const updated: Book = { ...book, sketches }
    if (!sketches.length) delete updated.sketches
    await books.put(updated)
  }

  /** Own stamps (all books): merged per stamp when both sides changed them, else the repository's. */
  async function writeStamps(path: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseStamps(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const stored = await shared.get(STAMPS_ID)
    const local: StampLibrary = stored && 'stamps' in stored ? { stamps: stored.stamps, ...(stored.deleted ? { deleted: stored.deleted } : {}), ...(stored.extra ? { extra: stored.extra } : {}) } : { stamps: [] }
    const changedHere = (snapshotText(path) ?? '') !== (stampsFile(local) ?? '')
    const next = conflict || changedHere ? mergeStamps(local, remote) : remote
    await shared.put({ ...next, id: STAMPS_ID })
    // A file this device would not write back (nothing in it) is removed instead of fetched forever.
    if (!stampsFile(next)) obsolete.push(path)
  }

  /** Chapter groups: the repository's, unless changed here since the run was planned; on conflict joined (this device first). */
  async function writeGroups(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseGroups(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const own = await chapters.index('bookId').getAll(bookId)
    const ordered = [...book.chapterOrder.flatMap((id) => own.filter((chapter) => chapter.id === id)), ...own.filter((chapter) => !book.chapterOrder.includes(chapter.id))]
    const localText = groupsFile(book, ordered) ?? ''
    if (!conflict && (snapshotText(path) ?? '') !== localText) return
    const localGroups = book.chapterGroups ?? []
    const groups = conflict ? [...localGroups, ...remote.groups.filter((group) => !localGroups.some((mine) => mine.id === group.id))] : remote.groups
    const known = new Set(groups.map((group) => group.id))
    await books.put(groups.length ? { ...book, chapterGroups: groups } : (({ chapterGroups: _gone, ...rest }) => rest)(book))
    for (const chapter of own) {
      const wanted = conflict ? (chapter.group ?? remote.chapters[chapter.id]) : remote.chapters[chapter.id]
      const next = wanted && known.has(wanted) ? wanted : undefined
      if (next === chapter.group) continue
      const updated: Chapter = { ...chapter }
      if (next) updated.group = next
      else delete updated.group
      await chapters.put(updated)
    }
  }

  /** Network places: the repository's, unless moved here since the run was planned; on conflict joined, this device's places first. */
  async function writeGraph(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseGraph(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const localText = (book.graph && graphFile(book.graph)) ?? ''
    if (!conflict && (snapshotText(path) ?? '') !== localText) return
    const next = conflict ? { ...remote, ...book.graph } : remote
    const updated: Book = { ...book }
    if (Object.keys(next).length) updated.graph = next
    else delete updated.graph
    await books.put(updated)
  }

  /** Spelling settings: the repository's, unless changed here; if both changed, word lists are joined. */
  async function writeSpelling(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const parsed = parseJson<unknown>(data)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      skipped.push(path)
      return
    }
    const remote = cleanSpelling(parsed) ?? {}
    const book = await books.get(bookId)
    if (!book) return
    const localText = book.spelling ? `${JSON.stringify(book.spelling, null, 2)}\n` : ''
    if (!conflict && (snapshotText(path) ?? '') !== localText) return
    const merged = conflict
      ? cleanSpelling({
          dialect: remote.dialect ?? book.spelling?.dialect,
          words: [...(remote.words ?? []), ...(book.spelling?.words ?? [])],
          ignored: [...(remote.ignored ?? []), ...(book.spelling?.ignored ?? [])],
          rules: [...(remote.rules ?? []), ...(book.spelling?.rules ?? [])],
        })
      : cleanSpelling(remote)
    const next: Book = { ...book }
    if (merged) next.spelling = merged
    else delete next.spelling
    await books.put(next)
  }

  /** Stars in the wiki: the repository's, unless changed here after the run was planned. */
  async function writeStars(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const parsed = parseJson<unknown>(data)
    if (!Array.isArray(parsed)) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (!book) return
    const localText = book.wikiStars?.length ? `${JSON.stringify(book.wikiStars, null, 2)}\n` : ''
    if (!conflict && (snapshotText(path) ?? '') !== localText) return
    const stars = stringList(parsed)
    const next: Book = { ...book }
    if (stars.length > 0) next.wikiStars = stars
    else delete next.wikiStars
    await books.put(next)
  }

  /** Starred property blocks: the repository's, unless changed here after the run was planned. */
  async function writeTemplateBlocks(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const layouts = parseTemplateBlocks(data)
    if (!layouts) {
      skipped.push(path)
      return
    }
    const own = await folders.index('bookId').getAll(bookId)
    if (!conflict && (snapshotText(path) ?? '') !== (templateBlocksText(own) ?? '')) return
    for (const folder of own) {
      const layout = layouts[folder.id]
      const next: WikiFolder = { ...folder }
      delete next.templateBlocks
      delete next.templateGroups
      if (layout) {
        next.templateBlocks = layout.blocks
        if (Object.keys(layout.fields).length > 0) next.templateGroups = layout.fields
      }
      await folders.put(next)
    }
  }

  /** Folder colours: the repository's, unless changed here after the run was planned. */
  async function writeColors(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const colors = parseColors(data)
    if (!colors) {
      skipped.push(path)
      return
    }
    const own = await folders.index('bookId').getAll(bookId)
    if (!conflict && (snapshotText(path) ?? '') !== (colorsText(own) ?? '')) return
    for (const folder of own) {
      if ((folder.color ?? undefined) === colors[folder.id]) continue
      const next: WikiFolder = { ...folder }
      if (colors[folder.id]) next.color = colors[folder.id]
      else delete next.color
      await folders.put(next)
    }
  }

  /** The last place: the newer one wins, from wherever it comes. */
  async function writePlace(path: string, bookId: string, data: FileData) {
    const place = cleanPlace(parseJson<unknown>(data))
    if (!place) {
      skipped.push(path)
      return
    }
    const book = await books.get(bookId)
    if (book && (book.place?.at ?? -Infinity) < place.at) await books.put({ ...book, place })
  }

  async function removePlace(path: string, bookId: string) {
    const book = await books.get(bookId)
    if (!book?.place || (snapshotText(path) ?? '') !== (placeText(book) ?? '')) return
    const next: Book = { ...book }
    delete next.place
    await books.put(next)
  }

  /**
   * Timeline dates per chapter. A date changed here since the run was planned stays. When both
   * sides changed the file and a chapter has two different dates, both are kept, joined.
   */
  async function writeDates(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseDates(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const planned = parseDates(change.snapshot.get(path)) ?? {}
    let joined = false
    for (const chapter of await chapters.index('bookId').getAll(bookId)) {
      const local = chapter.date
      const theirs = remote[chapter.id]
      let next: string | undefined = theirs
      if (local !== planned[chapter.id]) next = local
      else if (conflict && local && theirs && local !== theirs) {
        next = `${theirs} / ${local}`
        joined = true
      } else if (conflict && local && !theirs) next = local
      if (next !== local) {
        const updated: Chapter = { ...chapter, updatedAt: now }
        if (next) updated.date = next
        else delete updated.date
        await chapters.put(updated)
      }
    }
    if (joined) pending.push({ bookId, kind: 'dates', name: 'Daten' })
  }

  /** Chapter status: the repository's, except where it was changed here since the run was planned. */
  async function writeStatus(path: string, bookId: string, data: FileData | undefined) {
    const remote = parseStatus(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const planned = parseStatus(change.snapshot.get(path)) ?? {}
    for (const chapter of await chapters.index('bookId').getAll(bookId)) {
      if (chapter.status !== planned[chapter.id]) continue
      const next = remote[chapter.id]
      if (next === chapter.status) continue
      const updated: Chapter = { ...chapter, updatedAt: now }
      if (next) updated.status = next
      else delete updated.status
      await chapters.put(updated)
    }
  }

  /**
   * Comments: the repository's, except for chapters whose comments changed here since the run
   * was planned. When both sides changed them, they are merged by comment and the newer one wins.
   */
  async function writeComments(path: string, bookId: string, data: FileData | undefined, conflict: boolean) {
    const remote = parseComments(data)
    if (!remote) {
      skipped.push(path)
      return
    }
    const planned = parseComments(change.snapshot.get(path)) ?? {}
    const same = (a: ChapterComment[] | undefined, b: ChapterComment[] | undefined) => JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
    for (const chapter of await chapters.index('bookId').getAll(bookId)) {
      const local = chapter.comments ?? []
      const theirs = remote[chapter.id] ?? []
      let next = theirs
      if (conflict) {
        const byId = new Map(theirs.map((comment) => [comment.id, comment]))
        for (const comment of local) {
          const other = byId.get(comment.id)
          if (!other || other.updatedAt < comment.updatedAt) byId.set(comment.id, comment)
        }
        next = [...byId.values()].sort((a, b) => a.from - b.from)
      } else if (!same(local, planned[chapter.id])) continue
      if (same(next, local)) continue
      const updated: Chapter = { ...chapter }
      if (next.length) updated.comments = next
      else delete updated.comments
      await chapters.put(updated)
    }
  }

  async function writeFolders(path: string, bookId: string, data: FileData, conflict: boolean) {
    const list = parseJson<Omit<WikiFolder, 'bookId'>[]>(data)
    if (!Array.isArray(list)) {
      skipped.push(path)
      return
    }
    await ensureBook(bookId)
    const remote = list.filter((folder) => folder && typeof folder.id === 'string')
    const remoteIds = new Set(remote.map((folder) => folder.id))
    // The folders as they were when the run was planned. A folder created, renamed, moved or deleted here since then
    // stays as it is here (the run then sends it up); the repository's file alone would undo that.
    const plannedList = parseJson<Omit<WikiFolder, 'bookId'>[]>(change.snapshot.get(path))
    const planned = new Map((Array.isArray(plannedList) ? plannedList : []).filter((folder) => folder && typeof folder.id === 'string').map((folder) => [folder.id, folder]))
    const changedHere = (folder: WikiFolder) => {
      const before = planned.get(folder.id)
      return !before || before.name !== folder.name || (before.parentId ?? null) !== folder.parentId
    }
    if (!conflict) {
      for (const folder of await folders.index('bookId').getAll(bookId)) {
        if (!remoteIds.has(folder.id) && !changedHere(folder)) await folders.delete(folder.id)
      }
    } else {
      pending.push({ bookId, kind: 'folders', name: 'Ordner' })
    }
    for (const folder of remote) {
      const here = await folders.get(folder.id)
      if (!conflict && here && changedHere(here)) continue
      const before = planned.get(folder.id)
      const unchangedThere = before && before.name === folder.name && (before.parentId ?? null) === (folder.parentId ?? null)
      if (!conflict && !here && unchangedThere) continue
      const next: WikiFolder = {
        id: folder.id,
        bookId,
        parentId: folder.parentId ?? null,
        name: typeof folder.name === 'string' && folder.name.trim() ? folder.name : 'Unbenannt',
        createdAt: Number(folder.createdAt) || now,
      }
      // Templates live in wiki/templates.json; folders.json never changes them.
      if (here?.template?.length) next.template = here.template
      // Colours live in wiki/colors.json.
      if (here?.color) next.color = here.color
      if (here?.templateBlocks) next.templateBlocks = here.templateBlocks
      if (here?.templateGroups) next.templateGroups = here.templateGroups
      await folders.put(next)
    }
  }

  async function writeEntry(path: string, bookId: string, data: FileData, conflict: boolean) {
    const remote = text(data)
    const parsed = parseEntry(bookId, remote)
    if (!parsed) {
      skipped.push(path)
      return
    }
    await ensureBook(bookId)
    const current = await entries.get(parsed.entry.id)
    if (current) {
      const currentFile = await entryFile(current)
      const changedSincePlan = snapshotText(path) !== currentFile
      if ((conflict || changedSincePlan) && currentFile !== remote) {
        await entries.put({ ...current, id: newId(), name: `${current.name}${COPY_SUFFIX}`, autoLink: false, imageIds: [], updatedAt: now })
        pending.push({ bookId, kind: 'entry', name: current.name })
      }
    }
    for (const meta of parsed.images) {
      imageMeta.set(meta.id, { entryId: parsed.entry.id, type: meta.type, width: Number(meta.width) || 0, height: Number(meta.height) || 0 })
    }
    await entries.put(parsed.entry)
  }

  async function removeEntry(path: string, id: string) {
    const current = await entries.get(id)
    if (!current || snapshotText(path) !== (await entryFile(current))) return
    for (const key of await images.index('entryId').getAllKeys(id)) await images.delete(key)
    await entries.delete(id)
  }

  async function writeImage(path: string, bookId: string, id: string, data: FileData) {
    if (typeof data === 'string') {
      skipped.push(path)
      return
    }
    let meta = imageMeta.get(id)
    if (!meta) {
      const existing = await images.get(id)
      const owner = (await entries.index('bookId').getAll(bookId)).find((entry) => entry.imageIds.includes(id))
      if (!existing && !owner) {
        skipped.push(path) // No entry refers to it: nothing to attach it to.
        return
      }
      const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
      meta = {
        entryId: existing?.entryId ?? owner!.id,
        type: existing?.type ?? IMAGE_TYPES[extension] ?? 'application/octet-stream',
        width: existing?.width ?? 0,
        height: existing?.height ?? 0,
      }
    }
    const image: WikiImage = { id, bookId, ...meta, data: data.slice().buffer as ArrayBuffer }
    await images.put(image)
  }

  async function removeImage(id: string) {
    const image = await images.get(id)
    if (!image) return
    await images.delete(id)
    const entry = await entries.get(image.entryId)
    if (entry?.imageIds.includes(id)) {
      await entries.put({ ...entry, imageIds: entry.imageIds.filter((item) => item !== id), updatedAt: now })
    }
  }

  /** True when something in the book was written after the run was planned. */
  async function bookChangedSincePlan(bookId: string): Promise<boolean> {
    for (const chapter of await chapters.index('bookId').getAll(bookId)) {
      const prefix = `books/${bookId}/`
      if (snapshotText(`${prefix}chapters/${chapter.id}.md`) !== chapter.content) return true
      if ((snapshotText(`${prefix}outline/${chapter.id}.md`) ?? '') !== (chapter.outline ?? '')) return true
    }
    for (const entry of await entries.index('bookId').getAll(bookId)) {
      if (snapshotText(`books/${bookId}/wiki/${entry.id}.md`) !== (await entryFile(entry))) return true
    }
    return false
  }

  async function removeBook(bookId: string) {
    for (const key of await chapters.index('bookId').getAllKeys(bookId)) await chapters.delete(key)
    for (const key of await folders.index('bookId').getAllKeys(bookId)) await folders.delete(key)
    for (const key of await entries.index('bookId').getAllKeys(bookId)) await entries.delete(key)
    for (const key of await images.index('bookId').getAllKeys(bookId)) await images.delete(key)
    for (const key of await versions.index('bookId').getAllKeys(bookId)) await versions.delete(key)
    for (const key of await trash.index('bookId').getAllKeys(bookId)) await trash.delete(key)
    await books.delete(bookId)
  }

  const notes: ConflictNote[] = []
  try {
    const byKind = <T extends { path: string }>(items: T[]) =>
      items
        .map((item) => ({ item, info: classifyPath(item.path) }))
        .filter((pair): pair is { item: T; info: NonNullable<ReturnType<typeof classifyPath>> } => pair.info !== null)
        .sort((a, b) => KIND_ORDER.indexOf(a.info.kind) - KIND_ORDER.indexOf(b.info.kind) || a.item.path.localeCompare(b.item.path))

    const writes = byKind([
      ...[...change.write].map(([path, data]) => ({ path, data, conflict: false })),
      ...change.conflicts.map(({ path, remote }) => ({ path, data: remote, conflict: true })),
    ])
    for (const { item, info } of writes) {
      const { path, data, conflict } = item
      if (info.kind === 'book') await writeBook(path, info.bookId, data, conflict)
      else if (info.kind === 'folders') await writeFolders(path, info.bookId, data, conflict)
      else if (info.kind === 'chapter') await writeChapter(path, info.bookId, info.id, data, conflict)
      else if (info.kind === 'outline') await writeOutline(path, info.bookId, info.id, data, conflict)
      else if (info.kind === 'entry') await writeEntry(path, info.bookId, data, conflict)
      else if (info.kind === 'tags') await writeTags(path, info.bookId, data, conflict)
      else if (info.kind === 'style') await writeStyle(path, info.bookId, data, conflict)
      else if (info.kind === 'modules') await writeModules(path, info.bookId, data, conflict)
      else if (info.kind === 'shelf') await writeShelf(path, info.bookId, data, conflict)
      else if (info.kind === 'place') await writePlace(path, info.bookId, data)
      else if (info.kind === 'dates') await writeDates(path, info.bookId, data, conflict)
      else if (info.kind === 'status') await writeStatus(path, info.bookId, data)
      else if (info.kind === 'groups') await writeGroups(path, info.bookId, data, conflict)
      else if (info.kind === 'comments') await writeComments(path, info.bookId, data, conflict)
      else if (info.kind === 'relations') await writeRelations(path, info.bookId, data, conflict)
      else if (info.kind === 'vocabulary') await writeVocabulary(path, info.bookId, data, conflict)
      else if (info.kind === 'address') await writeAddress(path, info.bookId, data, conflict)
      else if (info.kind === 'graph') await writeGraph(path, info.bookId, data, conflict)
      else if (info.kind === 'wikiOrder') await writeOrder(path, info.bookId, data, conflict)
      else if (info.kind === 'folderColors') await writeColors(path, info.bookId, data, conflict)
      else if (info.kind === 'notes') await writeNotes(path, info.bookId, data, conflict)
      else if (info.kind === 'templateBlocks') await writeTemplateBlocks(path, info.bookId, data, conflict)
      else if (info.kind === 'stars') await writeStars(path, info.bookId, data, conflict)
      else if (info.kind === 'spelling') await writeSpelling(path, info.bookId, data, conflict)
      else if (info.kind === 'templates') await writeTemplates(path, info.bookId, data, conflict)
      else if (info.kind === 'collection') await writeCollection(path, data, conflict)
      else if (info.kind === 'favorites') await writeFavorites(path, data, conflict)
      else if (info.kind === 'stamps') await writeStamps(path, data, conflict)
      else if (info.kind === 'sketch') await writeSketch(path, info.bookId, info.id, data, conflict)
      else if (info.kind === 'version') await writeVersion(path, info.bookId, data)
      else if (info.kind === 'trash') await writeTrash(path, info.bookId, info.id, data)
      else await writeImage(path, info.bookId, info.id, data)
    }

    const removals = byKind(change.remove.map((path) => ({ path })))
    const removedBooks = new Set(removals.filter(({ info }) => info.kind === 'book').map(({ info }) => info.bookId))
    for (const bookId of removedBooks) {
      // Still being worked on here: the book stays, whole, and the next run uploads it again.
      if (!(await bookChangedSincePlan(bookId))) await removeBook(bookId)
    }
    for (const { item, info } of removals) {
      if (removedBooks.has(info.bookId)) continue
      if (info.kind === 'chapter') await removeChapter(item.path, info.id)
      else if (info.kind === 'outline') await removeOutline(item.path, info.id)
      else if (info.kind === 'entry') await removeEntry(item.path, info.id)
      else if (info.kind === 'image') await removeImage(info.id)
      // Removed there: an empty file, so lists unchanged here are cleared and changed ones kept.
      else if (info.kind === 'tags') await writeTags(item.path, info.bookId, '{}', false)
      else if (info.kind === 'dates') await writeDates(item.path, info.bookId, '{}', false)
      else if (info.kind === 'status') await writeStatus(item.path, info.bookId, '{}')
      else if (info.kind === 'groups') await writeGroups(item.path, info.bookId, '{"groups":[]}', false)
      else if (info.kind === 'comments') await writeComments(item.path, info.bookId, '{}', false)
      else if (info.kind === 'relations') await writeRelations(item.path, info.bookId, '{"types":[],"relations":[]}', false)
      else if (info.kind === 'vocabulary') await writeVocabulary(item.path, info.bookId, '{"learners":[],"words":[]}', false)
      else if (info.kind === 'address') await writeAddress(item.path, info.bookId, '{"ranks":[],"people":[],"forms":[]}', false)
      else if (info.kind === 'graph') await writeGraph(item.path, info.bookId, '{}', false)
      else if (info.kind === 'style') await removeStyle(item.path, info.bookId)
      else if (info.kind === 'modules') await writeModules(item.path, info.bookId, '{}', false)
      else if (info.kind === 'shelf') await writeShelf(item.path, info.bookId, '{}', false)
      else if (info.kind === 'place') await removePlace(item.path, info.bookId)
      else if (info.kind === 'wikiOrder') await writeOrder(item.path, info.bookId, '{}', false)
      else if (info.kind === 'folderColors') await writeColors(item.path, info.bookId, '{}', false)
      else if (info.kind === 'notes') await writeNotes(item.path, info.bookId, '[]', false)
      else if (info.kind === 'templateBlocks') await writeTemplateBlocks(item.path, info.bookId, '{}', false)
      else if (info.kind === 'stars') await writeStars(item.path, info.bookId, '[]', false)
      else if (info.kind === 'spelling') await writeSpelling(item.path, info.bookId, '{}', false)
      else if (info.kind === 'templates') await writeTemplates(item.path, info.bookId, '{}', false)
      else if (info.kind === 'collection') await writeCollection(item.path, '{"items":[]}', false)
      else if (info.kind === 'favorites') await writeFavorites(item.path, '{"marks":[]}', false)
      else if (info.kind === 'stamps') await writeStamps(item.path, '{"stamps":[]}', false)
      else if (info.kind === 'sketch') await removeSketch(item.path, info.bookId, info.id)
      else if (info.kind === 'version') await versions.delete(info.id)
      else if (info.kind === 'trash') await trash.delete(info.id)
      // Removed there: like an empty list, so folders created or changed here during the run stay.
      else if (info.kind === 'folders') {
        if (await books.get(info.bookId)) await writeFolders(item.path, info.bookId, '[]', false)
      }
    }

    for (const { bookId, kind, name } of pending) {
      notes.push({ bookTitle: (await books.get(bookId))?.title ?? 'Unbenannt', kind, name })
    }
    await tx.done
  } catch (error) {
    // Leave everything as it was rather than half-applied.
    try {
      tx.abort()
    } catch {
      // Already finished or aborted.
    }
    await tx.done.catch(() => {})
    throw error
  }
  return { notes, skipped, obsolete, createdBooks }
}

const STATE_ID = 'state'

/** What was last synchronised with this repository, or undefined if nothing (or another repository) was. */
export async function loadSyncState(repository: string): Promise<{ base: ShaMap } | undefined> {
  const stored = await (await db()).get('syncState', STATE_ID)
  if (!stored || stored.repository !== repository) return undefined
  return { base: new Map(Object.entries(stored.base)) }
}

export async function saveSyncState(repository: string, base: ShaMap): Promise<void> {
  await (await db()).put('syncState', { id: STATE_ID, repository, base: Object.fromEntries(base) })
}

export async function clearSyncState(): Promise<void> {
  await (await db()).delete('syncState', STATE_ID)
}
