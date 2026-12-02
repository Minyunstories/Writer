import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, test } from 'vitest'
import { COVERS, HIGHLIGHTS } from '../lib/bookStyle'
import { createBook, createChapter, getBook, listBooks, resetDatabaseForTests, updateChapter } from '../storage/db'
import { Dashboard } from './Dashboard'

function renderDashboard() {
  return render(
    <MemoryRouter>
      <Dashboard />
    </MemoryRouter>,
  )
}

beforeEach(async () => {
  await resetDatabaseForTests()
})

test('empty state offers to create a book', async () => {
  renderDashboard()
  expect(await screen.findByText('Noch keine Bücher')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Neues Buch' })).toBeInTheDocument()
})

test('creating a book shows its card with 0 Wörter', async () => {
  const user = userEvent.setup()
  renderDashboard()
  await user.click(await screen.findByRole('button', { name: 'Neues Buch' }))
  await user.type(screen.getByLabelText('Titel'), 'Sturmlied')
  await user.click(screen.getByRole('button', { name: 'Anlegen' }))
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  expect(within(card).getByText('0 Wörter')).toBeInTheDocument()
  expect(within(card).getByText('0 Kapitel')).toBeInTheDocument()
  expect(within(card).getByText(/^Zuletzt heute, \d\d:\d\d$/)).toBeInTheDocument()
  const cover = within(card).getByRole('link', { name: 'Sturmlied' })
  expect(cover).toHaveAttribute('href', `/book/${(await listBooks())[0].id}`)
  expect(cover.style.getPropertyValue('--cover')).toBe(COVERS[0].color)

  // The next book gets the next colour.
  await user.click(screen.getByRole('button', { name: 'Neues Buch' }))
  await user.type(screen.getByLabelText('Titel'), 'Windlied')
  await user.click(screen.getByRole('button', { name: 'Anlegen' }))
  const second = await screen.findByRole('article', { name: 'Windlied' })
  expect(within(second).getByRole('link', { name: 'Windlied' }).style.getPropertyValue('--cover')).toBe(COVERS[1].color)
})

test('the shelf ends with a card for a new book', async () => {
  const user = userEvent.setup()
  await createBook('Sturmlied')
  renderDashboard()
  await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(screen.getByRole('button', { name: 'Neues Buch (im Regal)' }))
  expect(screen.getByLabelText('Titel')).toBeInTheDocument()
})

test('the book menu sets cover and highlight colour', async () => {
  const user = userEvent.setup()
  const book = await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  const menu = screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })
  await user.click(within(menu).getByRole('button', { name: 'Einband Nachtblau' }))
  await waitFor(async () => expect((await getBook(book.id))!.cover).toBe('#283650'))
  await waitFor(() => expect(within(card).getByRole('link', { name: 'Sturmlied' }).style.getPropertyValue('--cover')).toBe('#283650'))
  const reopened = screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })
  await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Einband Nachtblau' })).toHaveAttribute('aria-pressed', 'true'))
  await user.click(within(reopened).getByRole('button', { name: 'Markierung Salbei' }))
  await waitFor(async () => expect((await getBook(book.id))!.highlight).toBe(HIGHLIGHTS[3].color))
  await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Markierung Salbei' })).toHaveAttribute('aria-pressed', 'true'))
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Buchmenü für Sturmlied' })).not.toBeInTheDocument()
})

test('shows the word count across chapters', async () => {
  const book = await createBook('Sturmlied')
  const chapter = await createChapter(book.id, 'Eins')
  await updateChapter(chapter.id, { content: 'eins zwei drei' })
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  expect(within(card).getByText('3 Wörter')).toBeInTheDocument()
  expect(within(card).getByText('1 Kapitel')).toBeInTheDocument()
})

test('deleting asks first and then removes the card', async () => {
  const user = userEvent.setup()
  await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  await user.click(screen.getByRole('button', { name: 'Löschen' }))
  expect(screen.getByText('Buch „Sturmlied“ wirklich löschen?')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
  await waitFor(() => expect(screen.queryByRole('article', { name: 'Sturmlied' })).not.toBeInTheDocument())
  expect(await listBooks()).toEqual([])
})

test('renaming changes the card title', async () => {
  const user = userEvent.setup()
  await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  await user.click(screen.getByRole('button', { name: 'Umbenennen' }))
  const input = screen.getByLabelText('Titel')
  await user.clear(input)
  await user.type(input, 'Windlied')
  await user.click(screen.getByRole('button', { name: 'Speichern' }))
  expect(await screen.findByRole('article', { name: 'Windlied' })).toBeInTheDocument()
})

test('the book menu sets the English variant of the check', async () => {
  const user = userEvent.setup()
  const book = await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  const select = screen.getByLabelText('Englisch der Prüfung')
  expect(select).toHaveValue('american')
  await user.selectOptions(select, 'british')
  await waitFor(async () => expect((await getBook(book.id))!.spelling?.dialect).toBe('british'))
})

test('the book menu switches modules on and off', async () => {
  const user = userEvent.setup()
  const book = await createBook('Sturmlied')
  renderDashboard()
  await user.click(await screen.findByRole('button', { name: 'Buchmenü für Sturmlied' }))
  const menu = screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })
  expect(within(menu).getByText('Module')).toBeInTheDocument()
  const box = within(menu).getByRole('checkbox', { name: 'Vokabelheft' })
  expect(box).not.toBeChecked()
  await user.click(box)
  await waitFor(async () => expect((await getBook(book.id))!.modules).toEqual({ vocabulary: true }))
  await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })).getByRole('checkbox', { name: 'Vokabelheft' })).toBeChecked())
  await user.click(within(screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })).getByRole('checkbox', { name: 'Vokabelheft' }))
  await waitFor(async () => expect((await getBook(book.id))!.modules).toBeUndefined())
})

test('a star puts a book at the front; removing it puts the book back', async () => {
  const user = userEvent.setup()
  const older = await createBook('Sturmlied')
  await new Promise((resolve) => setTimeout(resolve, 5))
  await createBook('Windlied')
  renderDashboard()
  await screen.findByRole('article', { name: 'Windlied' })
  const titles = () => screen.getAllByRole('article').map((card) => card.getAttribute('aria-label'))
  expect(titles()).toEqual(['Windlied', 'Sturmlied'])

  const star = screen.getByRole('button', { name: 'Sturmlied mit Stern markieren' })
  expect(star).toHaveAttribute('aria-pressed', 'false')
  await user.click(star)
  await waitFor(() => expect(titles()).toEqual(['Sturmlied', 'Windlied']))
  expect(screen.getByRole('button', { name: 'Sturmlied mit Stern markieren' })).toHaveAttribute('aria-pressed', 'true')
  const stored = (await getBook(older.id))!
  expect(stored.shelf).toEqual({ starred: true })
  expect(stored.updatedAt).toBe(older.updatedAt)

  await user.click(screen.getByRole('button', { name: 'Sturmlied mit Stern markieren' }))
  await waitFor(() => expect(titles()).toEqual(['Windlied', 'Sturmlied']))
  expect((await getBook(older.id))!.shelf).toBeUndefined()
})

test('the book menu sets a cover pattern, drawn on the cover', async () => {
  const user = userEvent.setup()
  const book = await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  const cover = within(card).getByRole('link', { name: 'Sturmlied' })
  expect(cover).not.toHaveAttribute('data-pattern')

  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  const menu = () => screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })
  expect(within(menu()).getByText('Muster')).toBeInTheDocument()
  expect(within(menu()).getByRole('button', { name: 'Ohne Muster' })).toHaveAttribute('aria-pressed', 'true')
  await user.click(within(menu()).getByRole('button', { name: 'Muster Rauten' }))
  await waitFor(async () => expect((await getBook(book.id))!.shelf).toEqual({ pattern: 'diamonds' }))
  await waitFor(() => expect(cover).toHaveAttribute('data-pattern'))
  expect(cover.style.getPropertyValue('--pattern')).toContain('data:image/svg+xml')
  // The menu stays open so the next pattern can be tried.
  await waitFor(() => expect(within(menu()).getByRole('button', { name: 'Muster Rauten' })).toHaveAttribute('aria-pressed', 'true'))
  expect(within(menu()).getByRole('button', { name: 'Ohne Muster' })).toHaveAttribute('aria-pressed', 'false')

  await user.click(within(menu()).getByRole('button', { name: 'Ohne Muster' }))
  await waitFor(async () => expect((await getBook(book.id))!.shelf).toBeUndefined())
  await waitFor(() => expect(cover).not.toHaveAttribute('data-pattern'))
})

test('every pattern is offered, in the cover colour', async () => {
  const user = userEvent.setup()
  await createBook('Sturmlied', { cover: '#283650' })
  renderDashboard()
  await user.click(await screen.findByRole('button', { name: 'Buchmenü für Sturmlied' }))
  const menu = screen.getByRole('dialog', { name: 'Buchmenü für Sturmlied' })
  for (const name of ['Streifen', 'Rauten', 'Punkte', 'Zickzack', 'Schuppen']) {
    const swatch = within(menu).getByRole('button', { name: `Muster ${name}` })
    expect(swatch.style.backgroundColor).toBe('rgb(40, 54, 80)')
    expect(swatch.style.getPropertyValue('--pattern')).toContain('data:image/svg+xml')
  }
})

test('the pattern generator makes an own pattern for a cover', async () => {
  const user = userEvent.setup()
  const book = await createBook('Sturmlied')
  renderDashboard()
  const card = await screen.findByRole('article', { name: 'Sturmlied' })
  await user.click(within(card).getByRole('button', { name: 'Buchmenü für Sturmlied' }))
  await user.click(screen.getByRole('button', { name: 'Eigenes Muster gestalten' }))
  const dialog = screen.getByRole('dialog', { name: 'Muster für Sturmlied' })
  await user.click(within(dialog).getByRole('button', { name: 'Waben' }))
  await user.click(within(dialog).getByRole('button', { name: 'Übernehmen' }))
  await waitFor(async () => expect((await getBook(book.id))!.shelf?.pattern).toMatch(/"hexgrid"/))
  await waitFor(() => expect(within(card).getByRole('link', { name: 'Sturmlied' })).toHaveAttribute('data-pattern'))
})
