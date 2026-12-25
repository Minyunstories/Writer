import { deleteDB } from 'idb'
import { beforeEach, expect, test } from 'vitest'
import { useDatabaseForTests } from '../storage/connection'
import { createBook, createChapter, deleteBook, deleteChapter, getChapter, listBooks, listChapters, updateBook, updateChapter } from '../storage/db'
import { addImage, createEntry, createFolder, getImage, listEntries, listFolders, setFolderTemplate, updateEntry } from '../storage/wiki'
import { runSync } from './engine'
import { createFakeGitHub } from './fakeGitHub'
import { GitHubError } from './github'
import { loadSyncState, readLocalFiles } from './local'
import type { RemoteApi } from './github'

const A = 'device-a'
const B = 'device-b'
const on = (device: string) => useDatabaseForTests(device)
let repo: ReturnType<typeof createFakeGitHub>

async function sync(device: string, confirmBookDeletion: (titles: string[]) => Promise<boolean> = async () => true) {
  await on(device)
  return runSync(repo, { confirmBookDeletion })
}

const chaptersOf = async (device: string) => {
  await on(device)
  const [book] = await listBooks()
  return book ? (await listChapters(book.id)).map((c) => [c.title, c.content]) : []
}

async function seedA() {
  await on(A)
  const book = await createBook('Sturmlied')
  const one = await createChapter(book.id, 'Anfang', 'eins')
  const two = await createChapter(book.id, 'Sturm', 'zwei')
  return { book, one, two }
}

beforeEach(async () => {
  await on('minyunwriter')
  await deleteDB(A)
  await deleteDB(B)
  repo = createFakeGitHub()
})

test('first sync fills an empty repository; a second run changes nothing', async () => {
  const { book, one } = await seedA()
  expect(await sync(A)).toMatchObject({ pushed: 3, pulled: 0, conflicts: [], head: (await repo.getHead())?.commit })
  expect((await repo.files()).get(`books/${book.id}/chapters/${one.id}.md`)).toBe('eins')
  expect(repo.commits).toBe(1)
  expect(await sync(A)).toMatchObject({ pushed: 0, pulled: 0, conflicts: [] })
  expect(repo.commits).toBe(1)
})

test('a second device without data receives everything, images included', async () => {
  const { book } = await seedA()
  const entry = await createEntry(book.id, 'Pascal')
  const image = await addImage(entry.id, { type: 'image/webp', data: new Uint8Array([9, 0, 255, 13]).buffer, width: 2, height: 2 })
  await sync(A)
  const result = await sync(B)
  // book.json, two chapters, the entry, its image and the wiki order.
  expect(result.pulled).toBe(6)
  expect(result.pushed).toBe(0)
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
  expect((await listEntries(book.id))[0]).toMatchObject({ name: 'Pascal', imageIds: [image.id] })
  expect([...new Uint8Array((await getImage(image.id))!.data)]).toEqual([9, 0, 255, 13])
  expect(repo.commits).toBe(1)
})

test('edits travel both ways and different chapters merge without conflict', async () => {
  const { one, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { content: 'eins von A' })
  await on(B)
  await updateChapter(two.id, { content: 'zwei von B', outline: 'Notiz von B' })
  expect((await sync(A)).conflicts).toEqual([])
  expect((await sync(B)).conflicts).toEqual([])
  await sync(A)
  for (const device of [A, B]) {
    expect(await chaptersOf(device)).toEqual([['Anfang', 'eins von A'], ['Sturm', 'zwei von B']])
  }
  await on(A)
  expect((await getChapter(two.id))!.outline).toBe('Notiz von B')
  const commits = repo.commits
  await sync(A)
  await sync(B)
  expect(repo.commits).toBe(commits)
})

test('the same chapter edited on both devices: both versions survive everywhere', async () => {
  const { one } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { content: 'Fassung A' })
  await on(B)
  await updateChapter(one.id, { content: 'Fassung B' })
  await sync(A)
  const result = await sync(B)
  expect(result.conflicts).toEqual([{ bookTitle: 'Sturmlied', kind: 'chapter', name: 'Anfang' }])
  await sync(A)
  const expected = [['Anfang', 'Fassung A'], ['Anfang (Fassung von diesem Gerät)', 'Fassung B'], ['Sturm', 'zwei']]
  expect(await chaptersOf(B)).toEqual(expected)
  expect(await chaptersOf(A)).toEqual(expected)
  const commits = repo.commits
  await sync(B)
  await sync(A)
  expect(repo.commits).toBe(commits)
})

test('renames, reordering and deletions propagate', async () => {
  const { book, one, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { title: 'Prolog' })
  await updateBook(book.id, { chapterOrder: [two.id, one.id], title: 'Sturmlied II' })
  await sync(A)
  await sync(B)
  expect(await chaptersOf(B)).toEqual([['Sturm', 'zwei'], ['Prolog', 'eins']])
  expect((await listBooks())[0].title).toBe('Sturmlied II')
  await deleteChapter(two.id)
  await sync(B)
  await sync(A)
  expect(await chaptersOf(A)).toEqual([['Prolog', 'eins']])
  await deleteBook(book.id)
  await sync(A)
  await sync(B)
  expect(await listBooks()).toEqual([])
  expect([...(await repo.files()).keys()]).toEqual([])
})

test('a book deleted on one device but edited on the other comes back whole', async () => {
  const { book, one } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await deleteBook(book.id)
  await on(B)
  await updateChapter(one.id, { content: 'noch gebraucht' })
  await sync(A)
  await sync(B)
  await sync(A)
  expect(await chaptersOf(A)).toEqual([['Anfang', 'noch gebraucht'], ['Sturm', 'zwei']])
  expect(await chaptersOf(B)).toEqual([['Anfang', 'noch gebraucht'], ['Sturm', 'zwei']])
})

test('wiki entries sync and conflict by keeping both', async () => {
  const { book } = await seedA()
  const entry = await createEntry(book.id, 'Pascal')
  await sync(A)
  await sync(B)
  await on(A)
  await updateEntry(entry.id, { body: 'von A' })
  await on(B)
  await updateEntry(entry.id, { body: 'von B' })
  await sync(A)
  expect((await sync(B)).conflicts).toEqual([{ bookTitle: 'Sturmlied', kind: 'entry', name: 'Pascal' }])
  await sync(A)
  await on(A)
  expect((await listEntries(book.id)).map((e) => [e.name, e.body])).toEqual([
    ['Pascal', 'von A'],
    ['Pascal (Fassung von diesem Gerät)', 'von B'],
  ])
})

test('a run interrupted before the commit converges on the next run', async () => {
  const { one } = await seedA()
  await sync(A)
  await on(A)
  await updateChapter(one.id, { content: 'neu' })
  repo.failNext('offline', 2) // head and tree succeed; the commit fails
  await expect(sync(A)).rejects.toBeInstanceOf(GitHubError)
  expect(repo.commits).toBe(1)
  expect((await sync(A)).pushed).toBe(1)
  expect(repo.commits).toBe(2)
  await sync(B)
  expect((await chaptersOf(B))[0]).toEqual(['Anfang', 'neu'])
})

test('a run interrupted after the commit does not commit twice', async () => {
  const { one } = await seedA()
  await sync(A)
  await on(A)
  await updateChapter(one.id, { content: 'neu' })
  const files = await readLocalFiles()
  // Play the commit by hand, as if the app died before it could store the new state.
  const sha = await repo.createBlob('neu')
  const head = (await repo.getHead())!
  await repo.commit({ parent: head.commit, baseTree: head.tree, write: new Map([[[...files.keys()].find((p) => p.endsWith(`${one.id}.md`))!, sha]]), remove: [], inline: new Map(), message: 'm' })
  const commits = repo.commits
  expect(await sync(A)).toMatchObject({ pushed: 0, pulled: 0, conflicts: [] })
  expect(repo.commits).toBe(commits)
  expect((await loadSyncState(repo.id))!.base.size).toBe(files.size)
})

test('a branch that moved during the run restarts the run', async () => {
  const { one, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(B)
  await updateChapter(two.id, { content: 'zwei von B' })
  await on(A)
  await updateChapter(one.id, { content: 'eins von A' })
  // B slips in between A's planning and A's commit.
  const original = repo.commit.bind(repo)
  let slipped = false
  repo.commit = async (input) => {
    if (!slipped) {
      slipped = true
      await sync(B)
      await on(A)
    }
    return original(input)
  }
  await sync(A)
  repo.commit = original
  await sync(B)
  expect(await chaptersOf(A)).toEqual([['Anfang', 'eins von A'], ['Sturm', 'zwei von B']])
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins von A'], ['Sturm', 'zwei von B']])
})

test('two devices that each started their own book end up with both', async () => {
  await seedA()
  await on(B)
  const other = await createBook('Zweites')
  await createChapter(other.id, 'Solo', 'b')
  await sync(A)
  await sync(B)
  await sync(A)
  await on(A)
  expect((await listBooks()).map((b) => b.title).sort()).toEqual(['Sturmlied', 'Zweites'])
  await on(B)
  expect((await listBooks()).map((b) => b.title).sort()).toEqual(['Sturmlied', 'Zweites'])
})

test('files the app does not manage are left alone', async () => {
  await seedA()
  const readme = await repo.createBlob('# Meins')
  await repo.commit({ parent: null, baseTree: null, write: new Map([['README.md', readme], ['notizen/frei.txt', readme]]), remove: [], inline: new Map(), message: 'm' })
  await sync(A)
  await sync(A)
  const files = await repo.files()
  expect(files.get('README.md')).toBe('# Meins')
  expect(files.get('notizen/frei.txt')).toBe('# Meins')
})

test('a repository that suddenly looks empty never deletes local books; they are uploaded again', async () => {
  await seedA()
  await sync(A)
  await sync(B)
  repo = createFakeGitHub() // recreated: same name, nothing in it
  const result = await sync(A, async () => {
    throw new Error('must not even ask')
  })
  expect(result.pulled).toBe(0)
  expect(await chaptersOf(A)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
  expect((await repo.files()).size).toBe(3)
  await sync(B)
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
})

test('what was synced with one repository is not used for another', async () => {
  await seedA()
  await sync(A)
  const other = createFakeGitHub('someone/else')
  const blob = await other.createBlob('fremd')
  await other.commit({ parent: null, baseTree: null, write: new Map([['books/x/chapters/y.md', blob]]), remove: [], inline: new Map(), message: 'm' })
  repo = other
  await sync(A)
  await on(A)
  expect((await listBooks()).length).toBe(2)
  expect((await chaptersOf(A)).length).toBeGreaterThan(0)
})

test('a book deleted on another device is only deleted here after consent', async () => {
  const { book } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await deleteBook(book.id)
  await sync(A)

  const asked: string[][] = []
  await sync(B, async (titles) => {
    asked.push(titles)
    return false
  })
  expect(asked).toEqual([['Sturmlied']])
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
  expect((await repo.files()).size).toBe(3) // kept means: back in the repository

  await on(A)
  await sync(A)
  await deleteBook(book.id)
  await sync(A)
  await sync(B, async () => true)
  await on(B)
  expect(await listBooks()).toEqual([])
})

test('an interrupted run does not merge an outline note twice', async () => {
  const { one } = await seedA()
  await updateChapter(one.id, { outline: 'Basis' })
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { outline: 'von A' })
  await on(B)
  await updateChapter(one.id, { outline: 'von B' })
  await sync(B)
  await on(A)
  const original = repo.commit.bind(repo)
  let failed = false
  repo.commit = async (input) => {
    if (!failed) {
      failed = true
      throw new GitHubError('offline', 'dropped')
    }
    return original(input)
  }
  await expect(sync(A)).rejects.toBeInstanceOf(GitHubError)
  const result = await sync(A)
  repo.commit = original
  await on(A)
  expect((await getChapter(one.id))!.outline).toBe('von B\n\n--- Fassung von diesem Gerät ---\n\nvon A')
  expect(result.conflicts).toEqual([])
})

test('a restarted run does not turn the other device\'s text into a "this device" copy', async () => {
  const { one } = await seedA()
  await sync(A)
  await sync(B)
  await on(B)
  await updateChapter(one.id, { content: 'v1 von B' })
  await sync(B)
  // While A is committing its own change to another chapter, B pushes v2.
  await on(A)
  const [, second] = await listChapters((await listBooks())[0].id)
  await updateChapter(second.id, { content: 'zwei von A' })
  const original = repo.commit.bind(repo)
  let slipped = false
  repo.commit = async (input) => {
    if (!slipped) {
      slipped = true
      await on(B)
      await updateChapter(one.id, { content: 'v2 von B' })
      await runSync({ ...repo, commit: original } as RemoteApi, { confirmBookDeletion: async () => true })
      await on(A)
    }
    return original(input)
  }
  const result = await sync(A)
  repo.commit = original
  expect(result.conflicts).toEqual([])
  expect(await chaptersOf(A)).toEqual([['Anfang', 'v2 von B'], ['Sturm', 'zwei von A']])
})

test('text files travel inside the commit; only images need separate uploads', async () => {
  const { book } = await seedA()
  const entry = await createEntry(book.id, 'Pascal')
  await addImage(entry.id, { type: 'image/webp', data: new Uint8Array([1, 2, 3]).buffer, width: 1, height: 1 })
  let blobs = 0
  const original = repo.createBlob.bind(repo)
  repo.createBlob = async (data) => {
    blobs++
    return original(data)
  }
  await sync(A)
  expect(blobs).toBe(1)
  expect((await repo.files()).size).toBe(6)
  await sync(B)
  expect((await chaptersOf(B)).length).toBe(2)
})

test('books/ emptied by hand is not read as "delete everything"', async () => {
  await seedA()
  await sync(A)
  const head = (await repo.getHead())!
  const all = [...(await repo.getTree(head.tree)).keys()]
  await repo.commit({ parent: head.commit, baseTree: head.tree, write: new Map(), inline: new Map(), remove: all, message: 'aufgeräumt' })
  await sync(A, async () => {
    throw new Error('must not even ask')
  })
  expect(await chaptersOf(A)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
  expect((await repo.files()).size).toBe(3)
})

test('deleting the last book still reaches the other device', async () => {
  const { book } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await deleteBook(book.id)
  await sync(A)
  await sync(B, async () => true)
  await on(B)
  expect(await listBooks()).toEqual([])
})

test('tags and templates reach the other device', async () => {
  const { book, two } = await seedA()
  const folder = await createFolder(book.id, 'Characters')
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(two.id, { tags: ['PoV: Pascal'] })
  await setFolderTemplate(folder.id, ['Augenfarbe', 'Alter'])
  await sync(A)
  await sync(B)
  await on(B)
  expect((await getChapter(two.id))!.tags).toEqual(['PoV: Pascal'])
  expect((await listFolders(book.id))[0].template).toEqual(['Augenfarbe', 'Alter'])
  const commits = repo.commits
  await sync(B)
  await sync(A)
  expect(repo.commits).toBe(commits)
})

test('a chapter trashed on one device can be restored on the other', async () => {
  const { listTrash, restoreTrash, trashChapter } = await import('../storage/trash')
  const { book, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await trashChapter(two.id)
  await sync(A)
  await sync(B)
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins']])
  await on(B)
  const [item] = await listTrash(book.id)
  expect(item.title).toBe('Sturm')
  expect(await restoreTrash(item.id)).toEqual({ kind: 'chapter', targetId: two.id })
  await sync(B)
  await sync(A)
  expect(await chaptersOf(A)).toEqual([['Anfang', 'eins'], ['Sturm', 'zwei']])
  await on(A)
  expect(await listTrash(book.id)).toEqual([])
  await on(B)
  expect(await listTrash(book.id)).toEqual([])
})

test('restoring after the other device kept editing brings back what only the trash still had', async () => {
  const { listTrash, restoreTrash, trashChapter, trashEntry } = await import('../storage/trash')
  const { saveVersion, listVersions } = await import('../storage/versions')
  const { changeChapterTags } = await import('../storage/db')
  const { book, two } = await seedA()
  await updateChapter(two.id, { outline: 'Regen' })
  await changeChapterTags(two.id, { add: 'Mira' })
  await saveVersion(two, 'zwei, früher', 'Vor dem Umbau')
  const entry = await createEntry(book.id, 'Pascal')
  const image = await addImage(entry.id, { type: 'image/webp', data: new Uint8Array([5, 6, 7, 200]).buffer, width: 2, height: 2 })
  await sync(A)
  await sync(B)

  await on(A)
  await trashChapter(two.id)
  await trashEntry(entry.id)
  await on(B)
  await updateChapter(two.id, { content: 'zwei, neu' })
  await updateEntry(entry.id, { body: 'neu' })
  await sync(A)
  await sync(B)
  await sync(A)

  await on(A)
  for (const item of await listTrash(book.id)) await restoreTrash(item.id)
  const chapter = await getChapter(two.id)
  expect(chapter).toMatchObject({ content: 'zwei, neu', outline: 'Regen', tags: ['Mira'] })
  expect((await listVersions(two.id)).map((v) => v.label)).toContain('Vor dem Umbau')
  const back = (await listEntries(book.id)).find((e) => e.id === entry.id)!
  expect(back.body).toBe('neu')
  expect(back.imageIds).toEqual([image.id])
  expect([...new Uint8Array((await getImage(image.id))!.data)]).toEqual([5, 6, 7, 200])

  await sync(A)
  await sync(B)
  await on(B)
  expect((await getChapter(two.id))!.outline).toBe('Regen')
  expect((await listEntries(book.id)).find((e) => e.id === entry.id)!.imageIds).toEqual([image.id])
})

test('trash files of a book that no longer exists are cleared from the repository', async () => {
  const { trashChapter } = await import('../storage/trash')
  const { book, two } = await seedA()
  await trashChapter(two.id)
  await sync(A)
  // An older app version deleted the book: it removes only the files it knows.
  const head = await repo.getHead()
  const prefix = `books/${book.id}/`
  const left = [...(await repo.files()).keys()].filter((path) => path.startsWith(prefix) && !path.startsWith(`${prefix}trash/`))
  await repo.commit({ parent: head!.commit, baseTree: head!.tree, write: new Map(), inline: new Map(), remove: left, message: 'old app' })

  await sync(B)
  const again = await sync(B)
  expect(again.pulled).toBe(0)
  expect([...(await repo.files()).keys()].filter((path) => path.startsWith(prefix))).toEqual([])
  expect((await sync(B)).pulled).toBe(0)
})

test('favourites marked on two devices meet; unmarking on one wins over the older mark on the other', async () => {
  const { toggleFavorite, getFavorites } = await import('../storage/favorites')
  const { favoriteKeys, favoriteKey } = await import('../collection/favoritesFile')
  await seedA()
  await toggleFavorite('Speed', 'swift')
  await sync(A)
  await sync(B)
  await toggleFavorite('Speed', 'rapid')
  await on(A)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await toggleFavorite('Speed', 'swift')
  await sync(A)
  await sync(B)
  await sync(A)
  for (const device of [A, B]) {
    await on(device)
    expect([...favoriteKeys(await getFavorites())]).toEqual([favoriteKey('Speed', 'rapid')])
  }
})

test('sketches: a stroke drawn on B while B fetches A’s stroke keeps both; an erase on A stays erased', async () => {
  const { addStroke, createSketch, removeItems } = await import('../storage/sketches')
  const { getBook } = await import('../storage/db')
  const firstPoints = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return ((await getBook(book.id))!.sketches?.[0]?.strokes ?? []).map((stroke) => stroke.points[0]).sort((a, b) => a - b)
  }
  await on(A)
  const book = await createBook('Sturmlied')
  const sketch = await createSketch(book.id, 'Karte')
  const old = await addStroke(book.id, sketch.id, { color: '#fff', width: 2, points: [5, 5, 6, 6] })
  await sync(A)
  await sync(B)
  await on(A)
  await addStroke(book.id, sketch.id, { color: '#fff', width: 2, points: [1, 1, 2, 2] })
  await removeItems(book.id, sketch.id, [old.id])
  await sync(A)
  // B draws while its run fetches A's file.
  const original = repo.getBlob.bind(repo)
  let drawn = false
  repo.getBlob = async (sha) => {
    const data = await original(sha)
    if (!drawn) {
      drawn = true
      await addStroke(book.id, sketch.id, { color: '#fff', width: 2, points: [9, 9, 8, 8] })
    }
    return data
  }
  await sync(B)
  repo.getBlob = original
  await sync(A)
  await sync(B)
  expect(await firstPoints(A)).toEqual([1, 9])
  expect(await firstPoints(B)).toEqual([1, 9])
})

test('sketches: a rename on A survives a later stroke on B', async () => {
  const { addStroke, createSketch, renameSketch } = await import('../storage/sketches')
  const { getBook } = await import('../storage/db')
  await on(A)
  const book = await createBook('Sturmlied')
  const sketch = await createSketch(book.id, 'Karte')
  await sync(A)
  await sync(B)
  await on(A)
  await renameSketch(book.id, sketch.id, 'Burg')
  await sync(A)
  await new Promise((done) => setTimeout(done, 5))
  await on(B)
  await addStroke(book.id, sketch.id, { color: '#fff', width: 2, points: [9, 9, 8, 8] })
  await sync(B)
  await sync(A)
  for (const device of [A, B]) {
    await on(device)
    expect((await getBook(book.id))!.sketches![0]).toMatchObject({ name: 'Burg', strokes: [expect.objectContaining({ points: [9, 9, 8, 8] })] })
  }
})

/** Wraps repo.getBlob so that `action` runs on this device while its run fetches the first file. */
function duringFetch(action: () => Promise<unknown>) {
  const original = repo.getBlob.bind(repo)
  let done = false
  repo.getBlob = async (sha) => {
    const data = await original(sha)
    if (!done) {
      done = true
      await action()
    }
    return data
  }
  return () => {
    repo.getBlob = original
  }
}

test('vocabulary: a word added on B while B fetches A’s changes keeps both; a word deleted on A stays deleted', async () => {
  const { addWord, deleteWord } = await import('../storage/vocabulary')
  const { getBook } = await import('../storage/db')
  const words = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return ((await getBook(book.id))!.vocabulary?.words ?? []).map((word) => word.word).sort()
  }
  await on(A)
  const book = await createBook('Sturmlied')
  const old = await addWord(book.id, { word: 'stone' })
  await sync(A)
  await sync(B)
  await on(A)
  await addWord(book.id, { word: 'bread' })
  await deleteWord(book.id, old.id)
  await sync(A)
  const restore = duringFetch(() => addWord(book.id, { word: 'salt' }))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await words(A)).toEqual(['bread', 'salt'])
  expect(await words(B)).toEqual(['bread', 'salt'])
})

test('address: a rank added on B while B fetches A’s changes keeps both; a rank deleted on A stays deleted', async () => {
  const { addRank, deleteRank } = await import('../storage/address')
  const { getBook } = await import('../storage/db')
  const ranks = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return ((await getBook(book.id))!.address?.ranks ?? []).map((rank) => rank.name).sort()
  }
  await on(A)
  const book = await createBook('Sturmlied')
  const old = await addRank(book.id, 'Sergeant')
  await sync(A)
  await sync(B)
  await on(A)
  await addRank(book.id, 'Captain')
  await deleteRank(book.id, old.id)
  await sync(A)
  const restore = duringFetch(() => addRank(book.id, 'Admiral'))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await ranks(A)).toEqual(['Admiral', 'Captain'])
  expect(await ranks(B)).toEqual(['Admiral', 'Captain'])
})

test('collection: an item added on B while B fetches A’s changes keeps both; an item deleted on A stays deleted', async () => {
  const { addToCollection, deleteCollectionItem, getCollection } = await import('../storage/collection')
  const texts = async (device: string) => {
    await on(device)
    return (await getCollection()).items.map((item) => item.text).sort()
  }
  await seedA()
  const old = (await addToCollection({ text: 'The storm came.', category: 'Wetter' }))!
  await sync(A)
  await sync(B)
  await on(A)
  await addToCollection({ text: 'Rain fell.', category: 'Wetter' })
  await deleteCollectionItem(old.id)
  await sync(A)
  const restore = duringFetch(() => addToCollection({ text: 'The wind rose.', category: 'Wetter' }))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await texts(A)).toEqual(['Rain fell.', 'The wind rose.'])
  expect(await texts(B)).toEqual(['Rain fell.', 'The wind rose.'])
})

test('notes: a note added on B while B fetches A’s changes keeps both', async () => {
  const { addNote, updateNote } = await import('../storage/notes')
  const { getBook } = await import('../storage/db')
  const notes = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return ((await getBook(book.id))!.notes ?? []).map((note) => `${note.text}${note.done ? ' ✓' : ''}`).sort()
  }
  const { book } = await seedA()
  const old = (await addNote(book.id, 'Check the map.'))!
  await sync(A)
  await sync(B)
  await on(A)
  await addNote(book.id, 'Rain fell.')
  await updateNote(book.id, old.id, { done: true })
  await sync(A)
  const restore = duringFetch(() => addNote(book.id, 'The wind rose.'))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await notes(A)).toEqual(['Check the map. ✓', 'Rain fell.', 'The wind rose.'])
  expect(await notes(B)).toEqual(['Check the map. ✓', 'Rain fell.', 'The wind rose.'])
})

test('relationships: a relation added on B while B fetches A’s changes keeps both; one deleted on A stays deleted', async () => {
  const { addRelation, addRelationType, deleteRelation } = await import('../storage/relations')
  const { getBook } = await import('../storage/db')
  const relations = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return ((await getBook(book.id))!.relations?.relations ?? []).map((relation) => `${relation.from}-${relation.to}`).sort()
  }
  const { book } = await seedA()
  const type = await addRelationType(book.id, 'Freund von')
  const old = await addRelation(book.id, { from: 'a', to: 'b', typeId: type.id })
  await sync(A)
  await sync(B)
  await on(A)
  await addRelation(book.id, { from: 'c', to: 'd', typeId: type.id })
  await deleteRelation(book.id, old.id)
  await sync(A)
  const restore = duringFetch(() => addRelation(book.id, { from: 'e', to: 'f', typeId: type.id }))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await relations(A)).toEqual(['c-d', 'e-f'])
  expect(await relations(B)).toEqual(['c-d', 'e-f'])
})

test('a chapter trashed on B while A renamed another stays in the trash; no empty copy comes back, restoring brings its text', async () => {
  const { listTrash, restoreTrash, trashChapter } = await import('../storage/trash')
  const { book, one, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { title: 'Prolog' })
  await sync(A)
  await on(B)
  await trashChapter(two.id)
  await sync(B)
  await sync(A)
  await sync(B)
  expect(await chaptersOf(A)).toEqual([['Prolog', 'eins']])
  expect(await chaptersOf(B)).toEqual([['Prolog', 'eins']])
  expect((await repo.files()).has(`books/${book.id}/chapters/${two.id}.md`)).toBe(false)
  await on(A)
  const [item] = await listTrash(book.id)
  await restoreTrash(item.id)
  await sync(A)
  await sync(B)
  expect(await chaptersOf(A)).toEqual([['Prolog', 'eins'], ['Sturm', 'zwei']])
  expect(await chaptersOf(B)).toEqual([['Prolog', 'eins'], ['Sturm', 'zwei']])
})

test('a chapter added on A while B trashes another: the trashed one stays gone, the new one arrives', async () => {
  const { trashChapter } = await import('../storage/trash')
  const { book, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await createChapter(book.id, 'Drei', 'drei')
  await sync(A)
  await on(B)
  await trashChapter(two.id)
  await sync(B)
  await sync(A)
  expect(await chaptersOf(A)).toEqual([['Anfang', 'eins'], ['Drei', 'drei']])
  expect(await chaptersOf(B)).toEqual([['Anfang', 'eins'], ['Drei', 'drei']])
})

test('a chapter trashed on B while B fetches A’s rename of another stays in the trash on both devices', async () => {
  const { listTrash, restoreTrash, trashChapter } = await import('../storage/trash')
  const { book, one, two } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { title: 'Prolog' })
  await sync(A)
  const restore = duringFetch(() => trashChapter(two.id))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  expect(await chaptersOf(A)).toEqual([['Prolog', 'eins']])
  expect(await chaptersOf(B)).toEqual([['Prolog', 'eins']])
  await on(A)
  const [item] = await listTrash(book.id)
  await restoreTrash(item.id)
  await sync(A)
  await sync(B)
  expect(await chaptersOf(B)).toEqual([['Prolog', 'eins'], ['Sturm', 'zwei']])
})

test('an outline cleared on B while B fetches A’s changes stays cleared', async () => {
  const { book, one, two } = await seedA()
  await updateChapter(two.id, { outline: 'Regen' })
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { title: 'Prolog' })
  await sync(A)
  const restore = duringFetch(() => updateChapter(two.id, { outline: '' }))
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  for (const device of [A, B]) {
    await on(device)
    expect((await getChapter(two.id))!.outline ?? '').toBe('')
  }
  expect((await repo.files()).has(`books/${book.id}/outline/${two.id}.md`)).toBe(false)
})

test('wiki folders: a folder created on B while B fetches A’s new folder keeps both, with its entry', async () => {
  const folderNames = async (device: string) => {
    await on(device)
    const [book] = await listBooks()
    return (await listFolders(book.id)).map((folder) => folder.name).sort()
  }
  const { book } = await seedA()
  await createFolder(book.id, 'Orte')
  await sync(A)
  await sync(B)
  await on(A)
  await createFolder(book.id, 'Figuren')
  await sync(A)
  let entryId = ''
  const restore = duringFetch(async () => {
    const folder = await createFolder(book.id, 'Neu')
    entryId = (await createEntry(book.id, 'Pascal', folder.id)).id
  })
  await sync(B)
  restore()
  await sync(A)
  await sync(B)
  for (const device of [A, B]) {
    expect(await folderNames(device)).toEqual(['Figuren', 'Neu', 'Orte'])
    const folder = (await listFolders(book.id)).find((item) => item.name === 'Neu')!
    expect((await listEntries(book.id)).find((entry) => entry.id === entryId)!.folderId).toBe(folder.id)
  }
})

test('a book deleted on B while B fetches A’s edit to it comes back whole, nothing is dropped without asking', async () => {
  const { book, one } = await seedA()
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { content: 'eins von A' })
  await sync(A)
  const asked: string[][] = []
  const restore = duringFetch(() => deleteBook(book.id))
  await sync(B)
  restore()
  for (const device of [A, B, A, B]) await sync(device, async (titles) => (asked.push(titles), true))
  expect(asked).toEqual([])
  // Every chapter keeps its text. (Titles of a book recreated this way are a known gap, see the handbook.)
  for (const device of [A, B]) expect((await chaptersOf(device)).map(([, content]) => content)).toEqual(['eins von A', 'zwei'])
})

test('a book deleted on B during a run whose commit fails comes back whole on the next run', async () => {
  const { book, one } = await seedA()
  await createChapter(book.id, 'Drei', 'drei')
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { content: 'eins von A' })
  await sync(A)
  const asked: string[][] = []
  const restore = duringFetch(() => deleteBook(book.id))
  const original = repo.commit.bind(repo)
  repo.commit = async () => {
    repo.commit = original
    throw new GitHubError('offline', 'offline')
  }
  await expect(sync(B)).rejects.toBeInstanceOf(GitHubError)
  restore()
  for (const device of [B, A, B, A]) await sync(device, async (titles) => (asked.push(titles), true))
  expect(asked).toEqual([])
  // Every chapter keeps its text (order and titles of a book recreated this way are a known gap).
  for (const device of [A, B]) expect((await chaptersOf(device)).map(([, content]) => content).sort()).toEqual(['drei', 'eins von A', 'zwei'])
})

test('a book deleted on B during a run that A’s commit interrupts comes back whole after the retry', async () => {
  const { book, one } = await seedA()
  const three = await createChapter(book.id, 'Drei', 'drei')
  await sync(A)
  await sync(B)
  await on(A)
  await updateChapter(one.id, { content: 'eins von A' })
  await sync(A)
  await updateChapter(three.id, { content: 'drei von A' })
  const asked: string[][] = []
  const restore = duringFetch(() => deleteBook(book.id))
  // A slips in between B's planning and B's commit.
  const original = repo.commit.bind(repo)
  repo.commit = async (input) => {
    repo.commit = original
    await sync(A)
    await on(B)
    return original(input)
  }
  await sync(B)
  restore()
  for (const device of [A, B, A]) await sync(device, async (titles) => (asked.push(titles), true))
  expect(asked).toEqual([])
  for (const device of [A, B]) expect((await chaptersOf(device)).map(([, content]) => content).sort()).toEqual(['drei von A', 'eins von A', 'zwei'])
})
