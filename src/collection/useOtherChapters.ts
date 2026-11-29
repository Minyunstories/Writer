import { useEffect, useRef } from 'react'
import { CHANGED_EVENT, SYNCED_EVENT } from '../storage/connection'
import { listChapters } from '../storage/db'
import type { Chapter } from '../types'

/** The text of the book's chapters without the open one, lower-cased, for counting collection entries. */
export function otherChaptersText(chapters: Chapter[], openId: string | null): string {
  return chapters
    .filter((chapter) => chapter.id !== openId)
    .map((chapter) => chapter.content)
    .join('\n\n')
    .toLowerCase()
}

/**
 * The other chapters of a book as one lower-cased text, read from storage (the book view's list can be
 * older): again when another chapter is opened, after a sync run, and shortly after saving.
 */
export function useOtherChapters(bookId: string, openId: string | null) {
  const text = useRef('')
  useEffect(() => {
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () =>
      void listChapters(bookId)
        .then((chapters) => {
          if (current) text.current = otherChaptersText(chapters, openId)
        })
        .catch(() => {})
    // A chapter left a moment ago is saved just after; read again once that has happened.
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(load, 1500)
    }
    load()
    window.addEventListener(SYNCED_EVENT, load)
    window.addEventListener(CHANGED_EVENT, later)
    return () => {
      current = false
      clearTimeout(timer)
      window.removeEventListener(SYNCED_EVENT, load)
      window.removeEventListener(CHANGED_EVENT, later)
    }
  }, [bookId, openId])
  return text
}
