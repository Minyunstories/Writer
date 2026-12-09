/**
 * Where the cursor was in each book during this visit (not stored, not synced): the Kapitel tab
 * returns there after a look into the wiki or the outline.
 */
const spots = new Map<string, { chapterId: string; offset: number }>()

export function rememberSpot(bookId: string, chapterId: string, offset: number): void {
  spots.set(bookId, { chapterId, offset })
}

export function spotIn(bookId: string): { chapterId: string; offset: number } | undefined {
  return spots.get(bookId)
}

/** When this device last stored a place per book: such a place is never offered as "from the other device". */
const ownPlaces = new Map<string, number>()

export function noteOwnPlace(bookId: string, at: number): void {
  ownPlaces.set(bookId, Math.max(at, ownPlaces.get(bookId) ?? -Infinity))
}

export function ownPlaceAt(bookId: string): number {
  return ownPlaces.get(bookId) ?? -Infinity
}

export function forgetSpotsForTests(): void {
  spots.clear()
  ownPlaces.clear()
}
