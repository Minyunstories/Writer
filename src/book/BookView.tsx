import type { Extension } from '@codemirror/state'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { CHANGED_EVENT, SYNCED_EVENT } from '../storage/connection'
import { createChapter, getBook, getChapter, listChapters, updateChapter } from '../storage/db'
import { createEntry, createFolder, deleteFolder, getImage, listEntries, listFolders, moveWikiItem, renameFolder, setFolderColor, stepWikiItem } from '../storage/wiki'
import type { Book, BookPlace, Chapter, ChapterGroup, CollectionItem, WikiEntry, WikiFolder } from '../types'
import { Outline } from '../outline/Outline'
import { SyncStatus } from '../sync/SyncStatus'
import type { JumpTarget } from '../editor/Editor'
import { wikiCompletion } from '../editor/wikiComplete'
import { ConfirmDialog, PromptDialog } from '../ui/Dialogs'
import { useWakeLock } from '../lib/wakeLock'
import { listTrash, purgeTrash, trashChapter } from '../storage/trash'
import { mergeWithNext, splitChapter } from '../storage/split'
import { splitButton } from '../editor/splitButton'
import { TrashDialog } from '../trash/TrashDialog'
import { ChapterReader } from './ChapterReader'
import { ShortcutsDialog } from '../help/ShortcutsDialog'
import { isHelpKey } from '../help/shortcuts'
import { JumpDialog } from '../jump/JumpDialog'
import { isJumpKey, type JumpHit } from '../jump/jump'
import { Icon } from '../ui/Icon'
import { buildMatcher } from '../wiki/linker'
import { entriesIn } from '../wiki/mentions'
import { ModuleDrawer } from '../modules/ModuleDrawer'
import { useDrawerHeight, useStored } from '../modules/drawerState'
import { drawerModules, isModuleOn, MODULES, type ModuleId } from '../modules/modules'
import { SketchesPanel } from '../sketches/SketchesPanel'
import { SketchesPage } from '../sketches/SketchesPage'
import { SketchLinks } from '../sketches/SketchLinks'
import { useStamps } from '../sketches/useStamps'
import { VocabularyPanel } from '../vocabulary/VocabularyPanel'
import { PersonSection } from '../address/PersonSection'
import { RanksPage } from '../address/RanksPage'
import { AddressPanel } from '../address/AddressPanel'
import { activeLearners, spellingNames } from '../vocabulary/knowledge'
import { captureWord } from '../storage/vocabulary'
import { WikiEntryEditor } from '../wiki/WikiEntryEditor'
import { createWikiLinks } from '../wiki/wikiLinks'
import { previewCard, previewData } from '../wiki/wikiPreview'
import { grammarCheck } from '../grammar/grammarCheck'
import { GRAMMAR_EVENT, isAddressCheckOn, isGrammarOn, isRepeatsOn, recheckAll } from '../grammar/grammarSetting'
import { repeatMarks } from '../repeats/repeatMarks'
import { addressMarks } from '../address/addressMarks'
import { checkAddress } from '../address/addressCheck'
import { figuresOf } from '../address/resolve'
import { checkText, knownWords } from '../grammar/harper'
import { Manuscript } from '../manuscript/Manuscript'
import { NotesPanel } from '../notes/NotesPanel'
import type { FindOptions } from '../search/find'
import { replaceMatches } from '../search/find'
import { SearchPanel } from '../search/SearchPanel'
import { updateSpelling } from '../storage/spelling'
import { autoVersion } from '../storage/versions'
import { typographic } from '../editor/typography'
import { mapPosition, separateParagraphs } from '../editor/paragraphs'
import { placeComments, resolveAnchor } from '../storage/comments'
import { addNote, deleteNote, moveNoteToChapter, moveNoteToEntry, setEntryStar, updateNote } from '../storage/notes'
import { WikiHome } from '../wiki/WikiHome'
import { ownPlaceAt, rememberSpot, spotIn } from './lastSpot'
import { FOCUS_EVENT, isFocusMode } from '../editor/focusMode'
import { RelationsSection } from '../wiki/RelationsSection'
import { RelationGraph } from '../graph/RelationGraph'
import { ChapterDialog, type GroupChoice } from './ChapterDialog'
import { createGroup, deleteGroup, renameGroup, setChapterGroup } from '../storage/groups'
import { WikiSidebar } from '../wiki/WikiSidebar'
import { PanelHandle, SidebarHandle, usePanelWidth, useSidebarWidth } from './SidebarHandle'
import { Sidebar, type Section } from './Sidebar'
import { FEATHER } from '../dashboard/Dashboard'
import { highlightOf } from '../lib/bookStyle'
import { AddToCollectionDialog } from '../collection/AddToCollectionDialog'
import { collectionCompletionSource } from '../collection/collectionComplete'
import { synonymCollection } from '../synonyms/synonymBox'
import { favoriteKeys } from '../collection/favoritesFile'
import { recentUses, recordUse } from '../collection/recent'
import { useOtherChapters } from '../collection/useOtherChapters'
import { useFavorites } from '../collection/useFavorites'
import { setFavorite } from '../storage/favorites'
import { parseCatalogue } from '../collection/collectionFile'
import { CollectionPanel } from '../collection/CollectionPanel'
import { CommentsPanel } from '../comments/CommentsPanel'
import { useCollection } from '../collection/useCollection'
import { maskSceneNames } from '../lib/sceneBreak'
import { renameScene, splitScenes, type Scene } from '../lib/scenes'
import { addToCollection, deleteCollectionCategory, deleteCollectionItem, importIntoCollection } from '../storage/collection'
import { EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import './book.css'

export interface ChapterRenderProps {
  book: Book
  chapter: Chapter
  /** Call after the book or chapter was changed so lists and titles refresh. */
  onChanged: () => void
  /** Editor extensions provided by the book view, e.g. wiki links. */
  extensions: Extension[]
  /** Where to jump in this chapter, e.g. from "Erwähnt in". */
  jumpTo?: JumpTarget
  /** Call once the jump happened, so a later visit to the chapter does not jump again. */
  onJumped: () => void
}

interface Props {
  renderChapter?: (props: ChapterRenderProps) => ReactNode
}

type DialogState =
  | { kind: 'rename'; chapter: Chapter }
  | { kind: 'renameGroup'; group: ChapterGroup }
  | { kind: 'deleteGroup'; group: ChapterGroup }
  | { kind: 'delete'; chapter: Chapter }
  | { kind: 'merge'; chapter: Chapter; next: Chapter }
  | { kind: 'newFolder'; parentId: string | null }
  | { kind: 'renameFolder'; folder: WikiFolder }
  | { kind: 'deleteFolder'; folder: WikiFolder }
  | null

/** The first "Kapitel N" that is not taken yet. */
function nextChapterTitle(chapters: Chapter[]): string {
  const taken = new Set(chapters.map((chapter) => chapter.title))
  let number = chapters.length + 1
  while (taken.has(`Kapitel ${number}`)) number++
  return `Kapitel ${number}`
}

const SECTIONS: Section[] = ['chapters', 'wiki', 'outline', 'manuscript']

/** A mouse or trackpad: focusing the text does not open an on-screen keyboard. */
function canHover(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover)').matches
}

/** Two places close enough that jumping from one to the other changes nothing worth offering. */
function isNear(a: { chapterId: string; offset: number }, b: { chapterId: string; offset: number }): boolean {
  return a.chapterId === b.chapterId && Math.abs(a.offset - b.offset) < 80
}

type WikiView = 'home' | 'graph' | 'address' | 'sketches'

function isNarrow(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 720px)').matches
}

export function BookView({ renderChapter }: Props) {
  const { bookId = '', section: rawSection, itemId } = useParams()
  const section: Section = SECTIONS.includes(rawSection as Section) ? (rawSection as Section) : 'chapters'
  const navigate = useNavigate()

  const [book, setBook] = useState<Book | null | undefined>(undefined)
  const [loadFailed, setLoadFailed] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [folders, setFolders] = useState<WikiFolder[]>([])
  const [entries, setEntries] = useState<WikiEntry[]>([])
  /** Entries opened in the panel; the last one is shown, "Zurück" goes one step back. */
  const [panelStack, setPanelStack] = useState<string[]>([])
  const panelEntryId = panelStack[panelStack.length - 1] ?? null
  const [jump, setJump] = useState<(JumpTarget & { chapterId: string }) | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrow())
  /** The entry just created here: its name gets the cursor. */
  const [freshEntryId, setFreshEntryId] = useState<string | null>(null)
  const [sidebarWidth, setSidebarWidth] = useSidebarWidth()
  const [panelWidth, setPanelWidth] = usePanelWidth()
  const [notesOpen, setNotesOpen] = useState(false)
  const [wikiView, setWikiView] = useState<WikiView>(() => {
    try {
      const stored = localStorage.getItem('mw:wiki-view')
      return stored === 'graph' || stored === 'address' || stored === 'sketches' ? stored : 'home'
    } catch {
      return 'home'
    }
  })
  const switchWikiView = (next: WikiView) => {
    setWikiView(next)
    try {
      localStorage.setItem('mw:wiki-view', next)
    } catch {
      // Only a convenience.
    }
  }
  const [notesTab, setNotesTab] = useState<'notes' | 'collection' | 'comments' | 'reader' | 'sketches'>('notes')
  /** Sketches: the one chosen (remembered on this device), the panel laid over the book, a point to show. */
  const [sketchId, setSketchId] = useStored<string>(`mw:sketch:${bookId}`, '')
  const [sketchesWide, setSketchesWide] = useState(false)
  const [sketchFocus, setSketchFocus] = useState<{ x: number; y: number } | null>(null)
  const stamps = useStamps()
  const collection = useCollection()
  const collectionRef = useRef(collection)
  collectionRef.current = collection
  const favorites = useFavorites()
  const favoriteSet = useMemo(() => favoriteKeys(favorites), [favorites])
  const favoritesRef = useRef(favoriteSet)
  favoritesRef.current = favoriteSet
  // Favourites (all devices) and recently used words (this device) order the words within a group.
  const preferencesRef = useRef(() => ({ favorites: favoritesRef.current, recent: recentUses() }))
  const useWord = useRef((item: CollectionItem) => recordUse(item.category, item.text))
  // The rest of the book, for „schon im Buch“ under images and phrases.
  const otherChapters = useOtherChapters(bookId, section === 'chapters' ? (itemId ?? null) : null)
  /** Text on its way into the collection, with where it came from. */
  const [collecting, setCollecting] = useState<{ text: string; source?: { chapterId: string; offset: number } } | null>(null)
  /** The chapter editor, for putting collection items in at the cursor. */
  const editorViewRef = useRef<EditorView | null>(null)
  /** Scenes of the open chapter, from the text as it is being written. */
  const [scenes, setScenes] = useState<Scene[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  /** The module drawer: open or not, its height and the vocabulary's point of view, remembered on this device. */
  const [drawerFlag, setDrawerFlag] = useStored<string>(`mw:drawer-open:${bookId}`, '')
  const [drawerHeight, setDrawerHeight] = useDrawerHeight()
  const [viewer, setViewer] = useStored<string>(`mw:vocab-viewer:${bookId}`, '')
  const [speaker, setSpeaker] = useStored<string>(`mw:address-speaker:${bookId}`, '')
  const [drawerTab, setDrawerTab] = useState<ModuleId>('vocabulary')
  /** A word to open in the vocabulary, e.g. one just taken from the text; null opens an empty row. */
  const [vocabEditing, setVocabEditing] = useState<{ wordId: string | null; key: number }>()
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  /** On a phone the drawer and the right panel are both sheets from the bottom: one at a time. */
  const closeDrawerOnPhone = useCallback(() => {
    if (isNarrow()) setDrawerFlag('')
  }, [setDrawerFlag])

  /** Reloads folders and entries only; cheap enough to run after every wiki edit. */
  const reloadWiki = useCallback(async () => {
    try {
      const [loadedFolders, loadedEntries] = await Promise.all([listFolders(bookId), listEntries(bookId)])
      setFolders(loadedFolders)
      setEntries(loadedEntries)
    } catch {
      setActionError(true)
    }
  }, [bookId])

  /** Only the book (sketches change it at every stroke; chapters and wiki stay as they are). */
  const reloadBook = useCallback(async () => {
    try {
      setBook((await getBook(bookId)) ?? null)
    } catch {
      setActionError(true)
    }
  }, [bookId])

  const reload = useCallback(async () => {
    try {
      // Book and chapters together: a book without its chapters would "correct" a chapter link.
      const [loaded, loadedChapters] = await Promise.all([getBook(bookId), listChapters(bookId)])
      setBook(loaded ?? null)
      setChapters(loaded ? loadedChapters : [])
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
      return
    }
    await reloadWiki()
  }, [bookId, reloadWiki])

  useEffect(() => {
    setBook(undefined)
    setPanelStack([])
    void reload()
  }, [reload])

  // Each section saves on its own; refresh the shared lists when the writer switches,
  // so no section starts from an outdated copy.
  // A sync run may have changed anything in this book.
  useEffect(() => {
    const onSynced = () => void reload()
    window.addEventListener(SYNCED_EVENT, onSynced)
    return () => window.removeEventListener(SYNCED_EVENT, onSynced)
  }, [reload])

  // The trash: what has been there for 30 days goes when the book is opened; the button shows
  // how much is left, kept fresh after every change here and every sync run.
  const [trashCount, setTrashCount] = useState(0)
  const [trashOpen, setTrashOpen] = useState(false)
  useEffect(() => {
    let current = true
    const count = () =>
      listTrash(bookId)
        .then((items) => current && setTrashCount(items.length))
        .catch(() => {})
    void purgeTrash(bookId)
      .catch(() => 0)
      .then(count)
    window.addEventListener(CHANGED_EVENT, count)
    window.addEventListener(SYNCED_EVENT, count)
    return () => {
      current = false
      window.removeEventListener(CHANGED_EVENT, count)
      window.removeEventListener(SYNCED_EVENT, count)
    }
  }, [bookId])

  const firstSection = useRef(true)
  useEffect(() => {
    if (firstSection.current) {
      // The book is loaded by the effect above on first render.
      firstSection.current = false
      return
    }
    void reload()
    // Only the switch matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section])

  /** Opens an entry in the panel as a fresh start, e.g. from the chapter text or the outline. */
  // In focus mode the panels stay hidden, except one opened from a name in focus mode itself.
  const [panelInFocus, setPanelInFocus] = useState(false)
  useEffect(() => {
    const reset = () => setPanelInFocus(false)
    window.addEventListener(FOCUS_EVENT, reset)
    return () => window.removeEventListener(FOCUS_EVENT, reset)
  }, [])
  const openPanel = useCallback(
    (entryId: string) => {
      setPanelInFocus(isFocusMode())
      setNotesOpen(false)
      setSearchOpen(false)
      closeDrawerOnPhone()
      setPanelStack([entryId])
      // Chapters may have changed since they were loaded; "Erwähnt in" should be current.
      void reload()
    },
    [reload, closeDrawerOnPhone],
  )
  const pushPanel = (entryId: string) => setPanelStack((stack) => (stack[stack.length - 1] === entryId ? stack : [...stack, entryId]))

  // Latest lists for the editor extensions, which are created once per book.
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const foldersRef = useRef(folders)
  foldersRef.current = folders
  const openPanelRef = useRef(openPanel)
  openPanelRef.current = openPanel

  // Names in the chapter text link to their wiki entry; a click opens the panel.
  const links = useMemo(
    () =>
      createWikiLinks({
        onOpen: (entryId) => openPanelRef.current(entryId),
        // The card for a name the mouse rests on: portrait, aliases, first properties.
        preview: async (entryId) => {
          const entry = entriesRef.current.find((item) => item.id === entryId)
          if (!entry) return null
          const data = previewData(entry, foldersRef.current)
          const portrait = entry.imageIds[0] ? await getImage(entry.imageIds[0]).catch(() => undefined) : undefined
          return () => previewCard(data, portrait ?? null)
        },
      }),
    // One instance per book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookId],
  )
  const bookRef = useRef(book)
  bookRef.current = book
  // The open chapter and the chapter order, for the address check (its extension is made once per book).
  const chapterOrderRef = useRef<string[]>([])
  chapterOrderRef.current = chapters.map((chapter) => chapter.id)
  const chapterIdRef = useRef<string | null>(null)
  chapterIdRef.current = section === 'chapters' ? (itemId ?? null) : null
  const collectRef = useRef<(view: EditorView) => void>(() => {})
  collectRef.current = (view) => {
    const selection = view.state.selection.main
    const chapterId = activeChapterRef.current?.id
    setCollecting({
      text: view.state.sliceDoc(selection.from, selection.to).trim(),
      source: chapterId && !selection.empty ? { chapterId, offset: selection.from } : undefined,
    })
  }
  /** Strg+Umschalt+L: the marked text into the vocabulary book. False (nothing happens) while the module is off. */
  const takeWordRef = useRef<(view: EditorView) => boolean>(() => false)
  takeWordRef.current = (view) => {
    const current = bookRef.current
    const chapterId = activeChapterRef.current?.id
    if (!current || !chapterId || !isModuleOn(current, 'vocabulary')) return false
    const selection = view.state.selection.main
    const text = view.state.sliceDoc(selection.from, selection.to)
    const learning = activeLearners(current.vocabulary, entriesRef.current).some((entry) => entry.id === viewerRef.current)
    void (async () => {
      let taken: Awaited<ReturnType<typeof captureWord>> = null
      try {
        taken = await captureWord(current.id, text, learning ? { entryId: viewerRef.current, chapterId } : undefined)
      } catch {
        setActionError(true)
      }
      if (isNarrow()) {
        setPanelStack([])
        setNotesOpen(false)
        setSearchOpen(false)
      }
      setDrawerTab('vocabulary')
      setDrawerFlag('1')
      setVocabEditing({ wordId: taken?.word.id ?? null, key: Date.now() })
      await reload()
    })()
    return true
  }
  /**
   * "In neues Kapitel" on a ## line: save what the editor still holds, split the stored text,
   * let the editor take the shortened text, then open the new chapter.
   */
  const splitAt = async (lineFrom: number) => {
    const chapter = activeChapterRef.current
    if (!chapter || !book) return
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    try {
      const stored = await getChapter(chapter.id)
      // Only when the stored text is what the editor shows; otherwise the line could be elsewhere.
      if (!stored || stored.content !== editorViewRef.current?.state.doc.toString()) throw new Error('not saved yet')
      const created = await splitChapter(chapter.id, lineFrom)
      if (!created) throw new Error('no ## line')
      await reload()
      window.dispatchEvent(new Event(SYNCED_EVENT))
      navigate(`/book/${book.id}/chapters/${created.id}`)
    } catch {
      setActionError(true)
    }
  }
  /** Merges a chapter with the next one (the next goes to the trash), after saving the editor. */
  const mergeChapter = async (chapter: Chapter) => {
    setDialog(null)
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    try {
      if (!(await mergeWithNext(chapter.id))) throw new Error('nothing to merge')
    } catch {
      setActionError(true)
    }
    await reload()
    window.dispatchEvent(new Event(SYNCED_EVENT))
    // Show the result (the next chapter, maybe open right now, is in the trash).
    if (book) navigate(`/book/${book.id}/chapters/${chapter.id}`)
  }
  const splitAtRef = useRef(splitAt)
  splitAtRef.current = splitAt

  const extensions = useMemo(
    () => [
      links.extension,
      splitButton((lineFrom) => void splitAtRef.current(lineFrom)),
      ViewPlugin.define((view) => {
        editorViewRef.current = view
        setScenes(splitScenes(view.state.doc.toString()))
        const spotChapter = activeChapterRef.current?.id
        const spotBook = bookId
        if (spotChapter) rememberSpot(spotBook, spotChapter, view.state.selection.main.head)
        let timer: ReturnType<typeof setTimeout> | undefined
        return {
          update: (update) => {
            if (spotChapter && (update.selectionSet || update.docChanged)) rememberSpot(spotBook, spotChapter, update.state.selection.main.head)
            if (!update.docChanged) return
            clearTimeout(timer)
            timer = setTimeout(() => setScenes(splitScenes(update.view.state.doc.toString())), 600)
          },
          destroy: () => {
            clearTimeout(timer)
            if (editorViewRef.current === view) {
              editorViewRef.current = null
              setScenes([])
            }
          },
        }
      }),
      Prec.high(
        keymap.of([
          {
            key: 'Mod-Shift-k',
            preventDefault: true,
            run: (view) => {
              collectRef.current(view)
              return true
            },
          },
          { key: 'Mod-Shift-l', run: (view) => takeWordRef.current(view) },
        ]),
      ),
      repeatMarks({
        enabled: isRepeatsOn,
        recheckEvent: GRAMMAR_EVENT,
        names: () => entriesRef.current.flatMap((entry) => [entry.name, ...entry.aliases]),
      }),
      addressMarks({
        enabled: () => isAddressCheckOn() && !!bookRef.current && isModuleOn(bookRef.current, 'address'),
        recheckEvent: GRAMMAR_EVENT,
        check: (text) => {
          const current = bookRef.current
          if (!current) return []
          const figures = figuresOf(current.address, entriesRef.current, foldersRef.current)
          const named = new Set(buildMatcher(entriesRef.current).find(text).map((match) => match.entryId))
          return checkAddress(text, {
            address: current.address,
            figures,
            present: figures.filter((figure) => named.has(figure.id)).map((figure) => figure.id),
            chapterOrder: chapterOrderRef.current,
            chapterId: chapterIdRef.current,
          })
        },
      }),
      grammarCheck({
        enabled: isGrammarOn,
        recheckEvent: GRAMMAR_EVENT,
        check: (text) => {
          const spelling = bookRef.current?.spelling
          const current = bookRef.current
          const names = current ? spellingNames(current, entriesRef.current) : entriesRef.current.flatMap((entry) => [entry.name, ...entry.aliases])
          // Scene names (after ***) are labels, often German: not checked.
          return checkText(maskSceneNames(text), spelling, knownWords(spelling, names))
        },
        onAddWord: (word) =>
          void attempt(async () => {
            await updateSpelling(bookId, (current) => ({ ...current, words: [...(current.words ?? []), word] }))
          }).then(recheckAll),
        onDisableRule: (rule) =>
          void attempt(async () => {
            await updateSpelling(bookId, (current) => ({ ...current, rules: [...(current.rules ?? []), rule] }))
          }).then(recheckAll),
        onIgnore: (hash) =>
          void attempt(async () => {
            await updateSpelling(bookId, (current) => ({ ...current, ignored: [...(current.ignored ?? []), hash] }))
          }).then(recheckAll),
      }),
      wikiCompletion(
        {
        entries: () => entriesRef.current,
        topFolders: () => foldersRef.current.filter((folder) => !folder.parentId),
        create: async (name, folderId) => {
          try {
            await createEntry(bookId, name, folderId)
          } catch {
            setActionError(true)
          }
          await reloadWiki()
        },
        },
        [collectionCompletionSource(() => collectionRef.current.items, preferencesRef.current, useWord.current, () => otherChapters.current)],
      ),
      synonymCollection({
        items: () => collectionRef.current.items,
        preferences: preferencesRef.current,
        onToggleFavorite: (item, on) => void attempt(() => setFavorite(item.category, item.text, on)),
        onUse: useWord.current,
      }),
    ],
    // One set per book; the lists are read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [links, bookId],
  )
  useEffect(() => {
    links.setMatcher(buildMatcher(entries))
  }, [links, entries])
  // New wiki names or another English variant: check again.
  // The vocabulary counts too while its module is on, so taking or editing a word checks again.
  // Changed forms of address or the module switched: the address check looks again.
  const addressKey = JSON.stringify([book?.modules?.address, book?.address, entries.map((entry) => [entry.id, entry.name, entry.aliases, entry.folderId])])
  useEffect(() => {
    if (book && isModuleOn(book, 'address')) recheckAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressKey])
  const spellingKey = JSON.stringify([book?.spelling?.dialect, book ? spellingNames(book, entries) : entries.map((entry) => [entry.name, entry.aliases])])
  useEffect(() => {
    recheckAll()
  }, [spellingKey])

  const activeChapter = section === 'chapters' ? chapters.find((c) => c.id === itemId) : undefined
  const activeChapterRef = useRef(activeChapter)
  activeChapterRef.current = activeChapter
  useWakeLock(section === 'chapters' && !!activeChapter)

  // Keep the URL pointing at an existing chapter. Opening the book itself continues where text
  // was last changed; the chapter list and links open what they point at.
  useEffect(() => {
    if (!book || section !== 'chapters' || activeChapter) return
    const place = rawSection === undefined ? book.place : undefined
    if (place && chapters.some((chapter) => chapter.id === place.chapterId)) {
      setJump({ chapterId: place.chapterId, from: place.offset, to: place.offset, key: Date.now(), focus: canHover() })
      navigate(`/book/${book.id}/chapters/${place.chapterId}`, { replace: true })
    } else if (chapters.length > 0) {
      navigate(`/book/${book.id}/chapters/${chapters[0].id}`, { replace: true })
    } else if (itemId) {
      navigate(`/book/${book.id}/chapters`, { replace: true })
    }
  }, [book, section, rawSection, activeChapter, chapters, itemId, navigate])

  // A sync run brought a newer place from the other device while this book is open: offer it
  // (opening the book jumps there by itself; later on, jumping away from the text would be rude).
  const seenPlace = useRef<{ bookId: string; at: number } | null>(null)
  const [placeHint, setPlaceHint] = useState<BookPlace | null>(null)
  useEffect(() => {
    if (!book) return
    const place = book.place
    const at = place?.at ?? -Infinity
    if (seenPlace.current?.bookId !== book.id) {
      seenPlace.current = { bookId: book.id, at }
      setPlaceHint(null)
      return
    }
    if (!place || at <= seenPlace.current.at) return
    seenPlace.current = { bookId: book.id, at }
    if (at <= ownPlaceAt(book.id)) return
    const spot = spotIn(book.id)
    if (spot && isNear(spot, place)) return
    setPlaceHint(place)
  }, [book])
  const placeHintChapter = placeHint ? chapters.find((chapter) => chapter.id === placeHint.chapterId) : undefined

  const modules = book ? drawerModules(book) : []
  const drawerAvailable = section === 'chapters' && !!activeChapter && modules.length > 0
  const drawerShown = drawerAvailable && drawerFlag === '1'
  const drawerTabShown = modules.includes(drawerTab) ? drawerTab : modules[0]
  const toggleDrawer = () => {
    if (drawerFlag === '1') {
      setDrawerFlag('')
      return
    }
    if (isNarrow()) {
      setPanelStack([])
      setNotesOpen(false)
      setSearchOpen(false)
    }
    setDrawerFlag('1')
  }
  // A request to open a word is for this opening of the drawer only.
  useEffect(() => {
    if (!drawerShown) setVocabEditing(undefined)
  }, [drawerShown])
  const matcher = useMemo(() => buildMatcher(entries), [entries])
  const mentioned = useMemo(() => (activeChapter ? entriesIn(activeChapter, matcher) : []), [activeChapter, matcher])

  const openNotes = (book?.notes ?? []).filter((note) => !note.done).length
  const toggleNotes = () =>
    setNotesOpen((open) => {
      if (!open) {
        setPanelStack([])
        setSearchOpen(false)
        closeDrawerOnPhone()
      }
      return !open
    })
  const toggleSearch = () =>
    setSearchOpen((open) => {
      if (!open) {
        setPanelStack([])
        setNotesOpen(false)
        closeDrawerOnPhone()
        // Unsaved typing first, so the search sees the current text.
        window.dispatchEvent(new Event('pagehide'))
        void reload()
      }
      return !open
    })
  const toggleSearchRef = useRef(toggleSearch)
  toggleSearchRef.current = toggleSearch

  /** Replaces in every chapter, each against its stored text; open editors pick up the result. */
  const replaceEverywhere = async (query: string, replacement: string, options: FindOptions) => {
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    let count = 0
    try {
      for (const chapter of await listChapters(bookId)) {
        const result = replaceMatches(chapter.content, query, replacement, options)
        if (result.count === 0) continue
        await autoVersion(chapter, chapter.content, { label: 'Vor „Alle ersetzen“', always: true })
        await updateChapter(chapter.id, { content: result.text }, { expectedContent: chapter.content })
        count += result.count
      }
    } catch {
      setActionError(true)
    }
    await reload()
    window.dispatchEvent(new Event(SYNCED_EVENT))
    return count
  }
  /** After renaming a wiki entry: the old name becomes the new one in every chapter, each with a version first. */
  const replaceName = async (oldName: string, newName: string) => {
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    try {
      for (const chapter of await listChapters(bookId)) {
        const result = replaceMatches(chapter.content, oldName, newName, { caseSensitive: true, wholeWord: true })
        if (result.count === 0) continue
        await autoVersion(chapter, chapter.content, { label: 'Vor dem Umbenennen', always: true })
        await updateChapter(chapter.id, { content: result.text }, { expectedContent: chapter.content })
      }
    } catch {
      setActionError(true)
    }
    await reload()
    window.dispatchEvent(new Event(SYNCED_EVENT))
  }
  /** Curly quotes and dashes in every chapter, each against its stored text. */
  const typographyEverywhere = async () => {
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    let count = 0
    try {
      for (const chapter of await listChapters(bookId)) {
        const converted = typographic(chapter.content)
        if (converted === chapter.content) continue
        await autoVersion(chapter, chapter.content, { label: 'Vor der Typografie', always: true })
        await updateChapter(chapter.id, { content: converted }, { expectedContent: chapter.content })
        count++
      }
    } catch {
      setActionError(true)
    }
    await reload()
    window.dispatchEvent(new Event(SYNCED_EVENT))
    return count
  }
  /** A blank line between paragraphs in every chapter, each against its stored text; comments keep their words. */
  const paragraphsEverywhere = async () => {
    window.dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    let count = 0
    try {
      for (const chapter of await listChapters(bookId)) {
        const { text, added } = separateParagraphs(chapter.content)
        if (text === chapter.content) continue
        await autoVersion(chapter, chapter.content, { label: 'Vor dem Trennen der Absätze', always: true })
        await updateChapter(chapter.id, { content: text }, { expectedContent: chapter.content })
        if (chapter.comments?.length)
          await placeComments(
            chapter.id,
            chapter.comments.map((comment) => {
              // Stored places can be out of date (Ersetzen, Typografie); the quote finds them first.
              const at = resolveAnchor(chapter.content, comment)
              const from = mapPosition(added, at.from)
              const to = mapPosition(added, at.to)
              return { id: comment.id, from, to, quote: text.slice(from, to) }
            }),
          )
        count++
      }
    } catch {
      setActionError(true)
    }
    await reload()
    window.dispatchEvent(new Event(SYNCED_EVENT))
    return count
  }
  const toggleNotesRef = useRef(toggleNotes)
  toggleNotesRef.current = toggleNotes

  // Strg+/: the shortcut overview. Caught before the editors see it (CodeMirror would wrap the
  // line in an HTML comment).
  // Strg+O: the quick jump, caught the same way (the browser would offer to open a file).
  const [helpOpen, setHelpOpen] = useState(false)
  const [jumpOpen, setJumpOpen] = useState(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const help = isHelpKey(event)
      if (!help && !isJumpKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (help) setHelpOpen((open) => !open)
      else setJumpOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // Ctrl+Shift+N: the notepad from anywhere. Ctrl+B outside text fields: the sidebar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'n' && event.shiftKey) {
        event.preventDefault()
        toggleNotesRef.current()
        return
      }
      if (key === 'f' && event.shiftKey) {
        event.preventDefault()
        toggleSearchRef.current()
        return
      }
      if (key === 'b' && !event.shiftKey) {
        const target = event.target as HTMLElement | null
        if (target?.closest?.('.cm-editor, input, textarea, select, [contenteditable="true"]')) return
        event.preventDefault()
        setSidebarOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const closeSidebarOnPhone = () => {
    if (isNarrow()) setSidebarOpen(false)
  }

  /** Runs a storage action and tells the writer when it failed. */
  const attempt = async (action: () => Promise<void>) => {
    setActionError(false)
    try {
      await action()
    } catch {
      setActionError(true)
    }
    await reload()
  }

  /** Creates a chapter. From the outline the writer stays in the outline. */
  const handleCreate = (open = true) =>
    attempt(async () => {
      if (!book) return
      const chapter = await createChapter(book.id, nextChapterTitle(chapters))
      if (!open) return
      // The list must know the chapter first, or the URL is "corrected" to the first chapter.
      setChapters(await listChapters(book.id))
      navigate(`/book/${book.id}/chapters/${chapter.id}`)
      closeSidebarOnPhone()
    })

  const handleRename = (chapter: Chapter, title: string, group?: GroupChoice) => {
    setDialog(null)
    return attempt(async () => {
      await updateChapter(chapter.id, { title })
      if (!group || !book) return
      const groupId = 'newName' in group ? (await createGroup(book.id, group.newName)).id : group.id
      await setChapterGroup(chapter.id, groupId)
    })
  }

  const handleDelete = (chapter: Chapter) => {
    setDialog(null)
    return attempt(async () => {
      if (!book) return
      const index = chapters.findIndex((c) => c.id === chapter.id)
      const remaining = chapters.filter((c) => c.id !== chapter.id)
      await trashChapter(chapter.id)
      if (chapter.id === itemId) {
        const next = remaining[Math.min(index, remaining.length - 1)]
        navigate(next ? `/book/${book.id}/chapters/${next.id}` : `/book/${book.id}/chapters`, { replace: true })
      }
    })
  }

  const handleCreateFolder = (parentId: string | null, name: string) => {
    setDialog(null)
    return attempt(async () => {
      if (book) await createFolder(book.id, name, parentId)
    })
  }

  const handleCreateEntry = (folderId: string | null) =>
    attempt(async () => {
      if (!book) return
      const entry = await createEntry(book.id, 'Unbenannt', folderId)
      setFreshEntryId(entry.id)
      navigate(`/book/${book.id}/wiki/${entry.id}`)
      closeSidebarOnPhone()
    })

  const handleRenameFolder = (folder: WikiFolder, name: string) => {
    setDialog(null)
    return attempt(async () => {
      await renameFolder(folder.id, name)
    })
  }

  const handleDeleteFolder = (folder: WikiFolder) => {
    setDialog(null)
    return attempt(async () => {
      await deleteFolder(folder.id)
    })
  }

  const activeEntry = section === 'wiki' ? entries.find((entry) => entry.id === itemId) : undefined
  // In the wiki the entry is the page itself; only the network shows entries beside it.
  const sketchesOn = !!book && isModuleOn(book, 'sketches')
  /** The panel tab shown: sketches only while the module is on. */
  const shownTab = notesTab === 'sketches' && !sketchesOn ? 'notes' : notesTab
  const besideNetwork = section === 'wiki' && !itemId && (wikiView === 'graph' || (wikiView === 'sketches' && sketchesOn))
  const panelEntry = section !== 'wiki' || besideNetwork ? entries.find((entry) => entry.id === panelEntryId) : undefined

  /** Opens a chapter and marks a place in it. */
  const panelTabs = (
    <span className="panel-tabs" role="tablist" aria-label="Seitenleiste">
      <button role="tab" aria-selected={shownTab === 'notes'} onClick={() => setNotesTab('notes')}>
        Notizen
      </button>
      <button role="tab" aria-selected={shownTab === 'collection'} onClick={() => setNotesTab('collection')}>
        Sammlung
      </button>
      <button role="tab" aria-selected={shownTab === 'comments'} onClick={() => setNotesTab('comments')}>
        Kommentare
      </button>
      <button role="tab" aria-selected={shownTab === 'reader'} onClick={() => setNotesTab('reader')}>
        Kapitel
      </button>
      {sketchesOn && (
        <button role="tab" aria-selected={shownTab === 'sketches'} onClick={() => setNotesTab('sketches')}>
          Skizzen
        </button>
      )}
    </span>
  )

  /** „Auf Skizzen“ in a wiki entry: the sketch on the wiki page, with the stamp in the middle. */
  const openSketch = (id: string, point: { x: number; y: number }) => {
    if (!book) return
    setSketchId(id)
    setSketchFocus({ ...point })
    switchWikiView('sketches')
    setPanelStack([])
    navigate(`/book/${book.id}/wiki`)
  }
  const sketchLinks = (entryId: string) => book && <SketchLinks book={book} entryId={entryId} onOpen={(sketch, stamp) => openSketch(sketch.id, stamp)} />

  const openChapterAt = (chapterId: string, range: { from: number; to: number }) => {
    if (!book) return
    setJump({ chapterId, ...range, key: Date.now() })
    navigate(`/book/${book.id}/chapters/${chapterId}`)
    closeSidebarOnPhone()
    // On a phone the panel covers the text: close it so the place is visible.
    if (isNarrow()) setPanelStack([])
  }

  if (loadFailed && !book) {
    return (
      <div className="book-message">
        <p>Das Buch konnte nicht geladen werden.</p>
        <button className="primary" onClick={() => void reload()}>
          Erneut versuchen
        </button>
        <Link to="/" className="book-back-link">
          Zurück zur Übersicht
        </Link>
      </div>
    )
  }

  if (book === undefined) return <div className="book-message muted">Lädt …</div>

  if (book === null) {
    return (
      <div className="book-message">
        <p>Buch nicht gefunden</p>
        <Link to="/" className="book-back-link">
          Zurück zur Übersicht
        </Link>
      </div>
    )
  }

  return (
    <div
      className={`book book-view${sidebarOpen ? ' sidebar-open' : ''}${panelInFocus && panelEntry && !notesOpen && !searchOpen ? ' focus-panel' : ''}`}
      // The book's highlight colour for every text field inside.
      style={{ '--mw-highlight': highlightOf(book) } as CSSProperties}
    >
      <header className="book-header">
        <button
          className="ghost icon"
          aria-label={sidebarOpen ? 'Navigation ausblenden' : 'Navigation einblenden'}
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((open) => !open)}
        >
          ☰
        </button>
        <Link to="/" className="book-back" aria-label="Zurück zur Übersicht" title="Zurück zur Übersicht">
          ←
        </Link>
        <img className="book-logo" src={FEATHER} alt="" />
        <h1>{book.title}</h1>
        <span className="book-header-space" />
        <button
          className="notes-button search-button help-button"
          aria-pressed={helpOpen}
          aria-label="Tastenkürzel"
          title="Tastenkürzel (Strg+/)"
          onClick={() => setHelpOpen((open) => !open)}
        >
          <Icon name="keyboard" />
        </button>
        <button
          className="notes-button search-button"
          aria-pressed={searchOpen}
          aria-label="Suchen und Ersetzen"
          title="Im ganzen Buch suchen und ersetzen (Strg+Umschalt+F)"
          onClick={() => toggleSearch()}
        >
          ⌕
        </button>
        {drawerAvailable && (
          <button className="notes-button module-button" aria-pressed={drawerShown} title={modules.length === 1 && modules[0] === 'vocabulary' ? 'Vokabelheft (Strg+Umschalt+L übernimmt markierten Text)' : 'Module'} onClick={toggleDrawer}>
            {modules.length === 1 ? MODULES.find((module) => module.id === modules[0])?.tab : 'Module'}
          </button>
        )}
        <button
          className="notes-button"
          aria-pressed={notesOpen}
          aria-label={openNotes > 0 ? `Notizblock, ${openNotes} offen` : 'Notizblock'}
          title="Notizblock (Strg+Umschalt+N)"
          onClick={() => toggleNotes()}
        >
          ✎ <span className="notes-button-label">Notizen</span>
          {openNotes > 0 && <span className="notes-count">{openNotes}</span>}
        </button>
        <SyncStatus />
      </header>

      {actionError && (
        <p className="book-error" role="alert">
          Das hat nicht geklappt. Bitte versuche es noch einmal.
          <button className="ghost" onClick={() => setActionError(false)}>
            Schließen
          </button>
        </p>
      )}

      <div className="book-body" style={{ '--panel-width': `${panelWidth}px` } as CSSProperties}>
        <div className="sidebar-wrap" style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
          <Sidebar
            book={book}
            chapters={chapters}
            section={section}
            activeChapterId={activeChapter?.id}
            onSelectSection={(next) => {
              // Back to the text: where the cursor was during this visit, else where text was last changed.
              const spot =
                next === 'chapters' && section !== 'chapters'
                  ? [spotIn(book.id), book.place].find((candidate) => candidate && chapters.some((chapter) => chapter.id === candidate.chapterId))
                  : undefined
              if (spot) {
                if (placeHint && isNear(placeHint, spot)) setPlaceHint(null)
                setJump({ chapterId: spot.chapterId, from: spot.offset, to: spot.offset, key: Date.now(), focus: canHover() })
                navigate(`/book/${book.id}/chapters/${spot.chapterId}`)
              } else navigate(`/book/${book.id}/${next}`)
            }}
            onNavigate={closeSidebarOnPhone}
            onCreateChapter={() => void handleCreate()}
            onRenameChapter={(chapter) => setDialog({ kind: 'rename', chapter })}
            onDeleteChapter={(chapter) => setDialog({ kind: 'delete', chapter })}
            onRenameGroup={(group) => setDialog({ kind: 'renameGroup', group })}
            onDeleteGroup={(group) => setDialog({ kind: 'deleteGroup', group })}
            footer={
              trashCount > 0 && (
                <button
                  className="sidebar-trash"
                  onClick={() => {
                    setTrashOpen(true)
                    closeSidebarOnPhone()
                  }}
                >
                  Papierkorb · {trashCount}
                </button>
              )
            }
            scenes={scenes}
            onOpenScene={(index) => {
              const view = editorViewRef.current
              if (!view) return
              const scene = splitScenes(view.state.doc.toString())[index]
              if (!scene) return
              view.dispatch({ selection: { anchor: scene.from }, effects: EditorView.scrollIntoView(scene.from, { y: 'start', yMargin: 80 }) })
              view.focus()
              closeSidebarOnPhone()
            }}
            onRenameScene={(index, name) => {
              const view = editorViewRef.current
              if (!view) return
              const change = renameScene(view.state.doc.toString(), index, name)
              if (change) {
                const changes = view.state.changes(change)
                // The cursor stays with its text, also when the name line goes in right where it is.
                view.dispatch({ changes, selection: view.state.selection.map(changes, 1), userEvent: 'scene-name' })
              }
              setScenes(splitScenes(view.state.doc.toString()))
            }}
            outline={
              chapters.length === 0 ? (
                <p className="muted sidebar-empty">Noch keine Kapitel</p>
              ) : (
                <ol className="outline-jump">
                  {chapters.map((chapter) => (
                    <li key={chapter.id}>
                      <button
                        className="ghost"
                        aria-label={`Zu ${chapter.title} springen`}
                        onClick={() => {
                          document.getElementById(`outline-${chapter.id}`)?.scrollIntoView?.({ block: 'start' })
                          closeSidebarOnPhone()
                        }}
                      >
                        {chapter.title}
                      </button>
                    </li>
                  ))}
                </ol>
              )
            }
            wiki={
              <WikiSidebar
                bookId={book.id}
                folders={folders}
                entries={entries}
                activeEntryId={activeEntry?.id}
                onNavigate={closeSidebarOnPhone}
                onCreateFolder={(parentId) => setDialog({ kind: 'newFolder', parentId })}
                onCreateEntry={handleCreateEntry}
                onRenameFolder={(folder) => setDialog({ kind: 'renameFolder', folder })}
                onDeleteFolder={(folder) => setDialog({ kind: 'deleteFolder', folder })}
                order={book.wikiOrder}
                stars={book.wikiStars}
                onMove={(item, target) =>
                  void attempt(async () => {
                    await moveWikiItem(book.id, item, target)
                  })
                }
                onStep={(item, direction) => void attempt(() => stepWikiItem(book.id, item, direction))}
                onColor={(folderId, color) =>
                  void attempt(async () => {
                    await setFolderColor(folderId, color)
                  })
                }
              />
            }
          />
        </div>
        {sidebarOpen && <SidebarHandle width={sidebarWidth} onWidth={setSidebarWidth} onCollapse={() => setSidebarOpen(false)} />}
        <div className="sidebar-scrim" onClick={() => setSidebarOpen(false)} />

        <main className="book-main">
          {section === 'chapters' && placeHint && placeHintChapter && (
            <div className="place-hint" role="status" aria-label="Schreibstelle vom anderen Gerät">
              <span>Am anderen Gerät zuletzt geschrieben: „{placeHintChapter.title}“</span>
              <button
                className="primary"
                onClick={() => {
                  setPlaceHint(null)
                  setJump({ chapterId: placeHint.chapterId, from: placeHint.offset, to: placeHint.offset, key: Date.now(), focus: canHover() })
                  navigate(`/book/${book.id}/chapters/${placeHint.chapterId}`)
                }}
              >
                Dorthin springen
              </button>
              <button className="ghost icon" aria-label="Hinweis schließen" title="Schließen" onClick={() => setPlaceHint(null)}>
                ×
              </button>
            </div>
          )}
          {section === 'chapters' && activeChapter && (
            renderChapter ? (
              renderChapter({
                book,
                chapter: activeChapter,
                onChanged: reload,
                extensions,
                jumpTo: jump?.chapterId === activeChapter.id ? jump : undefined,
                onJumped: () => setJump(null),
              })
            ) : (
              <p className="book-message muted">{activeChapter.title}</p>
            )
          )}
          {section === 'chapters' && !activeChapter && chapters.length === 0 && (
            <div className="book-message">
              <p className="muted">Dieses Buch hat noch keine Kapitel.</p>
              <button className="primary" onClick={() => void handleCreate()}>
                Erstes Kapitel anlegen
              </button>
            </div>
          )}
          {section === 'wiki' && activeEntry && (
            <div className="book-scroll">
              <WikiEntryEditor
                key={activeEntry.id}
                entryId={activeEntry.id}
                starred={book.wikiStars?.includes(activeEntry.id) ?? false}
                onStar={(starred) => void attempt(() => setEntryStar(book.id, activeEntry.id, starred))}
                folders={folders}
                entries={entries}
                chapters={chapters}
                zoomArea="wiki"
                onOpenEntry={(entryId) => navigate(`/book/${book.id}/wiki/${entryId}`)}
                relations={
                  <RelationsSection book={book} entryId={activeEntry.id} entries={entries} onOpenEntry={(entryId) => navigate(`/book/${book.id}/wiki/${entryId}`)} onChanged={() => void reload()} />
                }
                address={<PersonSection book={book} entry={activeEntry} entries={entries} folders={folders} chapters={chapters} chapterId={null} onChanged={() => void reload()} />}
                sketches={sketchLinks(activeEntry.id)}
                onOpenChapter={openChapterAt}
                onReplaceName={replaceName}
                focusName={activeEntry.id === freshEntryId}
                onChanged={reloadWiki}
                onSaveFailed={() => setActionError(true)}
                onDeleted={() => {
                  navigate(`/book/${book.id}/wiki`, { replace: true })
                  void reloadWiki()
                }}
              />
            </div>
          )}
          {section === 'wiki' && !activeEntry && entries.length > 0 && (
            <div className={wikiView === 'graph' || (wikiView === 'sketches' && sketchesOn) ? 'book-scroll graph-mode' : 'book-scroll'}>
              <div className="wiki-view-tabs" role="tablist" aria-label="Wiki-Ansicht">
                <button
                  role="tab"
                  aria-selected={wikiView === 'home' || (wikiView === 'address' && !isModuleOn(book, 'address')) || (wikiView === 'sketches' && !sketchesOn)}
                  onClick={() => switchWikiView('home')}
                >
                  Übersicht
                </button>
                <button role="tab" aria-selected={wikiView === 'graph'} onClick={() => switchWikiView('graph')}>
                  Beziehungsnetz
                </button>
                {isModuleOn(book, 'address') && (
                  <button role="tab" aria-selected={wikiView === 'address'} onClick={() => switchWikiView('address')}>
                    Anreden
                  </button>
                )}
                {sketchesOn && (
                  <button role="tab" aria-selected={wikiView === 'sketches'} onClick={() => switchWikiView('sketches')}>
                    Skizzen
                  </button>
                )}
              </div>
              {wikiView === 'sketches' && sketchesOn ? (
                <SketchesPage
                  book={book}
                  entries={entries}
                  stamps={stamps}
                  editable={!isNarrow()}
                  sketchId={sketchId}
                  onSketch={(id) => {
                    setSketchFocus(null)
                    setSketchId(id)
                  }}
                  focus={sketchFocus}
                  onOpenEntry={openPanel}
                  onChanged={() => void reloadBook()}
                />
              ) : wikiView === 'address' && isModuleOn(book, 'address') ? (
                <RanksPage book={book} folders={folders} entries={entries} onChanged={() => void reload()} />
              ) : wikiView === 'graph' ? (
                <div className="wiki-graph-page">
                  <RelationGraph book={book} entries={entries} folders={folders} onOpenEntry={openPanel} onChanged={() => void reload()} />
                </div>
              ) : (
                <WikiHome
                  bookId={book.id}
                  folders={folders}
                  entries={entries}
                  order={book.wikiOrder}
                  stars={book.wikiStars}
                  onCreateEntry={(folderId) => void handleCreateEntry(folderId)}
                />
              )}
            </div>
          )}
          {section === 'wiki' && !activeEntry && entries.length === 0 && (
            <div className="book-message">
              <p className="muted">
                {entries.length === 0
                  ? 'Das Wiki ist noch leer. Lege Personen, Orte oder Begriffe an; ihre Namen werden im Text automatisch verlinkt.'
                  : 'Wähle einen Eintrag aus der Liste.'}
              </p>
              {entries.length === 0 && (
                <button className="primary" onClick={() => void handleCreateEntry(null)}>
                  Ersten Eintrag anlegen
                </button>
              )}
            </div>
          )}
          {section === 'manuscript' && (
            <div className="book-scroll">
              <Manuscript
                title={book.title}
                chapters={chapters}
                onOpen={(chapterId, offset) => openChapterAt(chapterId, { from: offset, to: offset })}
              />
            </div>
          )}
          {section === 'outline' && (
            <div className="book-scroll">
              <Outline
                book={book}
                chapters={chapters}
                onChanged={reload}
                onError={() => setActionError(true)}
                onCreateChapter={() => void handleCreate(false)}
                entries={entries}
                folders={folders}
                onOpenEntry={openPanel}
              />
            </div>
          )}
          {drawerShown && activeChapter && (
            <ModuleDrawer
              modules={modules}
              tab={drawerTabShown}
              onTab={setDrawerTab}
              chapterTitle={activeChapter.title}
              height={drawerHeight}
              onHeight={setDrawerHeight}
              onClose={() => setDrawerFlag('')}
            >
              {drawerTabShown === 'vocabulary' && (
                <VocabularyPanel
                  book={book}
                  entries={entries}
                  chapters={chapters}
                  chapterId={activeChapter.id}
                  mentioned={mentioned}
                  viewer={viewer}
                  onViewer={setViewer}
                  editing={vocabEditing}
                  onChanged={() => void reload()}
                />
              )}
              {drawerTabShown === 'address' && (
                <AddressPanel
                  book={book}
                  entries={entries}
                  folders={folders}
                  chapters={chapters}
                  chapterId={activeChapter.id}
                  mentioned={mentioned}
                  speaker={speaker}
                  onSpeaker={setSpeaker}
                  onChanged={() => void reload()}
                />
              )}
            </ModuleDrawer>
          )}
        </main>

        {(searchOpen || notesOpen || panelEntry) && book && !(notesOpen && shownTab === 'sketches' && sketchesWide) && <PanelHandle width={panelWidth} onWidth={setPanelWidth} />}
        {searchOpen && book && (
          <SearchPanel
            chapters={chapters}
            onOpen={(chapterId, range) => openChapterAt(chapterId, range)}
            onReplaceAll={replaceEverywhere}
            onTypography={typographyEverywhere}
            onParagraphs={paragraphsEverywhere}
            onClose={() => setSearchOpen(false)}
          />
        )}
        {notesOpen && book && shownTab === 'sketches' && (
          <SketchesPanel
            tabs={panelTabs}
            wide={sketchesWide}
            onWide={setSketchesWide}
            onClose={() => setNotesOpen(false)}
            book={book}
            entries={entries}
            stamps={stamps}
            editable={!isNarrow()}
            sketchId={sketchId}
            onSketch={setSketchId}
            onOpenEntry={openPanel}
            onChanged={() => void reloadBook()}
          />
        )}
        {notesOpen && book && shownTab === 'reader' && (
          <ChapterReader
            bookId={book.id}
            chapters={chapters}
            currentId={section === 'chapters' ? (activeChapter?.id ?? null) : null}
            tabs={panelTabs}
            onOpen={(chapterId) => {
              navigate(`/book/${book.id}/chapters/${chapterId}`)
              closeSidebarOnPhone()
            }}
            onClose={() => setNotesOpen(false)}
          />
        )}
        {notesOpen && book && shownTab === 'comments' && (
          <CommentsPanel bookId={book.id} tabs={panelTabs} onOpen={(chapterId, range) => openChapterAt(chapterId, range)} onClose={() => setNotesOpen(false)} />
        )}
        {notesOpen && book && shownTab === 'collection' && (
          <CollectionPanel
            collection={collection}
            tabs={panelTabs}
            onInsert={(text) => {
              const view = editorViewRef.current
              if (!view) return
              view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' })
              view.focus()
            }}
            onAddSelection={() => {
              const view = editorViewRef.current
              if (view) collectRef.current(view)
              else setCollecting({ text: '' })
            }}
            onDelete={(id) => void attempt(() => deleteCollectionItem(id))}
            onDeleteCategory={(category) => void attempt(async () => void (await deleteCollectionCategory(category)))}
            favorites={favoriteSet}
            onToggleFavorite={(item, on) => void attempt(() => setFavorite(item.category, item.text, on))}
            onImport={async (source) => {
              const catalogue = parseCatalogue(source)
              if (!catalogue) return null
              try {
                return await importIntoCollection(catalogue)
              } catch {
                setActionError(true)
                return null
              }
            }}
            onOpenSource={(source) => {
              if (source.bookId === book.id && chapters.some((chapter) => chapter.id === source.chapterId))
                openChapterAt(source.chapterId, { from: source.offset, to: source.offset })
              else navigate(`/book/${source.bookId}/chapters/${source.chapterId}`)
            }}
            onClose={() => setNotesOpen(false)}
          />
        )}
        {notesOpen && book && shownTab === 'notes' && (
          <NotesPanel
            tabs={panelTabs}
            notes={book.notes ?? []}
            chapters={chapters}
            entries={entries}
            onAdd={(text) =>
              void attempt(async () => {
                const place = book.place
                const chapterId = activeChapter?.id
                await addNote(
                  book.id,
                  text,
                  chapterId ? { chapterId, from: place?.chapterId === chapterId ? place.offset : undefined } : undefined,
                )
              })
            }
            onDone={(id, done) => void attempt(() => updateNote(book.id, id, { done }))}
            onDelete={(id) => void attempt(() => deleteNote(book.id, id))}
            onToChapter={(id, chapterId) => void attempt(() => moveNoteToChapter(book.id, id, chapterId))}
            onToEntry={(id, entryId) => void attempt(() => moveNoteToEntry(book.id, id, entryId))}
            onOpenOrigin={(note) => {
              if (!note.chapterId) return
              if (note.from !== undefined) openChapterAt(note.chapterId, { from: note.from, to: note.from })
              else navigate(`/book/${book.id}/chapters/${note.chapterId}`)
            }}
            onClose={() => setNotesOpen(false)}
          />
        )}
        {!notesOpen && !searchOpen && panelEntry && (
          <aside className="book-panel wiki-panel" aria-label="Wiki-Eintrag">
            <header className="book-panel-header">
              <Link to={`/book/${book.id}/wiki/${panelEntry.id}`} className="book-panel-open">
                Im Wiki öffnen
              </Link>
              <span className="book-panel-actions">
                {panelStack.length > 1 && (
                  <button className="ghost" onClick={() => setPanelStack((stack) => stack.slice(0, -1))}>
                    Zurück
                  </button>
                )}
                <button className="ghost" onClick={() => setPanelStack([])}>
                  Schließen
                </button>
              </span>
            </header>
            <div className="book-panel-body">
              <WikiEntryEditor
                key={panelEntry.id}
                entryId={panelEntry.id}
                starred={book.wikiStars?.includes(panelEntry.id) ?? false}
                onStar={(starred) => void attempt(() => setEntryStar(book.id, panelEntry.id, starred))}
                folders={folders}
                entries={entries}
                chapters={chapters}
                zoomArea="panel"
                onOpenEntry={pushPanel}
                relations={<RelationsSection book={book} entryId={panelEntry.id} entries={entries} onOpenEntry={pushPanel} onChanged={() => void reload()} />}
                address={<PersonSection book={book} entry={panelEntry} entries={entries} folders={folders} chapters={chapters} chapterId={activeChapter?.id ?? null} onChanged={() => void reload()} />}
                sketches={sketchLinks(panelEntry.id)}
                onOpenChapter={openChapterAt}
                onReplaceName={replaceName}
                onChanged={reloadWiki}
                onSaveFailed={() => setActionError(true)}
                onDeleted={() => {
                  setPanelStack((stack) => stack.filter((id) => id !== panelEntry.id))
                  void reloadWiki()
                }}
              />
            </div>
          </aside>
        )}
      </div>

      {collecting && book && (
        <AddToCollectionDialog
          initialText={collecting.text}
          collection={collection}
          onCancel={() => setCollecting(null)}
          onSave={(item) => {
            const origin = collecting.source
            setCollecting(null)
            void attempt(async () => {
              await addToCollection({ ...item, ...(origin ? { source: { bookId: book.id, bookTitle: book.title, ...origin } } : {}) })
            })
            editorViewRef.current?.focus()
          }}
        />
      )}
      {helpOpen && <ShortcutsDialog onClose={() => setHelpOpen(false)} />}
      {jumpOpen && book && (
        <JumpDialog
          chapters={chapters}
          entries={entries}
          folders={folders}
          onClose={() => setJumpOpen(false)}
          onPick={(hit: JumpHit) => {
            setJumpOpen(false)
            if (hit.kind === 'chapter') navigate(`/book/${book.id}/chapters/${hit.id}`)
            // While writing, an entry opens beside the text, like a click on a name.
            else if (section === 'chapters' && activeChapter) openPanel(hit.id)
            else navigate(`/book/${book.id}/wiki/${hit.id}`)
          }}
        />
      )}
      {trashOpen && book && (
        <TrashDialog
          bookId={book.id}
          onClose={() => setTrashOpen(false)}
          onRestored={(result) => {
            setTrashOpen(false)
            void reload().then(() =>
              navigate(result.kind === 'chapter' ? `/book/${book.id}/chapters/${result.targetId}` : `/book/${book.id}/wiki/${result.targetId}`),
            )
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <ChapterDialog
          chapter={dialog.chapter}
          groups={book.chapterGroups ?? []}
          onCancel={() => setDialog(null)}
          onSave={(title, group) => handleRename(dialog.chapter, title, group)}
          next={chapters[chapters.findIndex((c) => c.id === dialog.chapter.id) + 1]}
          onMerge={() => {
            const next = chapters[chapters.findIndex((c) => c.id === dialog.chapter.id) + 1]
            if (next) setDialog({ kind: 'merge', chapter: dialog.chapter, next })
          }}
        />
      )}
      {dialog?.kind === 'merge' && (
        <ConfirmDialog
          message={`„${dialog.next.title}“ an „${dialog.chapter.title}“ anhängen?`}
          detail={`„${dialog.next.title}“ wird zur Zwischenüberschrift in „${dialog.chapter.title}“. Das Kapitel „${dialog.next.title}“ selbst kommt in den Papierkorb.`}
          confirmLabel="Zusammenführen"
          onCancel={() => setDialog(null)}
          onConfirm={() => void mergeChapter(dialog.chapter)}
        />
      )}
      {dialog?.kind === 'renameGroup' && (
        <PromptDialog
          heading="Gruppe umbenennen"
          initialValue={dialog.group.name}
          confirmLabel="Speichern"
          onCancel={() => setDialog(null)}
          onConfirm={(name) => {
            const group = dialog.group
            setDialog(null)
            void attempt(() => renameGroup(book.id, group.id, name))
          }}
        />
      )}
      {dialog?.kind === 'deleteGroup' && (
        <ConfirmDialog
          message={`Gruppe „${dialog.group.name}“ auflösen? Die Kapitel bleiben erhalten.`}
          confirmLabel="Auflösen"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            const group = dialog.group
            setDialog(null)
            void attempt(() => deleteGroup(book.id, group.id))
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          message={`Kapitel „${dialog.chapter.title}“ in den Papierkorb legen?`}
          detail="Dort kannst du es 30 Tage lang wiederherstellen."
          confirmLabel="In den Papierkorb"
          onCancel={() => setDialog(null)}
          onConfirm={() => handleDelete(dialog.chapter)}
        />
      )}
      {dialog?.kind === 'newFolder' && (
        <PromptDialog
          heading="Neuer Ordner"
          confirmLabel="Anlegen"
          onCancel={() => setDialog(null)}
          onConfirm={(name) => handleCreateFolder(dialog.parentId, name)}
        />
      )}
      {dialog?.kind === 'renameFolder' && (
        <PromptDialog
          heading="Ordner umbenennen"
          initialValue={dialog.folder.name}
          confirmLabel="Speichern"
          onCancel={() => setDialog(null)}
          onConfirm={(name) => handleRenameFolder(dialog.folder, name)}
        />
      )}
      {dialog?.kind === 'deleteFolder' && (
        <ConfirmDialog
          message={`Ordner „${dialog.folder.name}“ wirklich löschen?`}
          detail="Die Einträge darin bleiben erhalten."
          confirmLabel="Ordner löschen"
          onCancel={() => setDialog(null)}
          onConfirm={() => handleDeleteFolder(dialog.folder)}
        />
      )}
    </div>
  )
}
