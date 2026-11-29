import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, test } from 'vitest'
import { SYNCED_EVENT } from '../storage/connection'
import { createBook, createChapter, updateChapter } from '../storage/db'
import { otherChaptersText, useOtherChapters } from './useOtherChapters'
import type { Chapter } from '../types'

const chapter = (id: string, content: string) => ({ id, bookId: 'b', title: id, content }) as Chapter

test('the other chapters of the book, lower-cased, without the open one', () => {
  expect(otherChaptersText([chapter('a', 'The Storm came.'), chapter('b', 'Rain fell.'), chapter('c', 'Wind rose.')], 'b')).toBe('the storm came.\n\nwind rose.')
  expect(otherChaptersText([chapter('a', 'The Storm came.')], null)).toBe('the storm came.')
})

test('the hook reads the book and follows a sync run and the open chapter', async () => {
  const book = await createBook('Testbuch')
  const one = await createChapter(book.id, 'Eins', 'The storm came.')
  const two = await createChapter(book.id, 'Zwei', 'Rain fell.')
  const { result, rerender } = renderHook(({ open }) => useOtherChapters(book.id, open), { initialProps: { open: one.id as string | null } })
  await waitFor(() => expect(result.current.current).toBe('rain fell.'))
  rerender({ open: two.id })
  await waitFor(() => expect(result.current.current).toBe('the storm came.'))
  await updateChapter(one.id, { content: 'The storm passed.' })
  act(() => void window.dispatchEvent(new Event(SYNCED_EVENT)))
  await waitFor(() => expect(result.current.current).toBe('the storm passed.'))
})
