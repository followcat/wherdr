// The board's last summary, kept for the whole app session: going back to the board
// paints its last cards at once, then reads again. Also stored offline beside the home
// state (offlineCache.ts), under the offline-lease rule (mayReadOffline), so a cold
// start paints the cards of its last visit as soon as the app has hydrated.
import { ref } from 'vue'
import type { BoardSummary, SummaryCard } from '../../shared/pm/boardSummary'
import { readBoardSummary, saveBoardSummary, type SavedBoard } from '../utils/offlineCache'
import { mayReadOffline, readOfflineAccess } from '../utils/offlineAccess'

// The active cards (every lane but Done) and the done ones, read apart (BoardView.vue).
const active = ref<BoardSummary | null>(null)
const done = ref<SummaryCard[]>([])
let asked = false // the stored summary is read once per app session
let session = 0 // bumped by forgetBoard: a stored read begun before it is dropped

// Stored only while this device may read offline, and read back only then.
export function storeBoard(b: SavedBoard) {
  if (mayReadOffline(readOfflineAccess())) saveBoardSummary(b)
}
// The lease is checked again once read: it may have ended, or been revoked, meanwhile.
export async function storedBoard(): Promise<SavedBoard | null> {
  if (!mayReadOffline(readOfflineAccess())) return null
  const b = await readBoardSummary()
  return mayReadOffline(readOfflineAccess()) ? b : null
}

export function useBoard() {
  if (!asked && !active.value) {
    asked = true
    const from = session
    // A live read that answered first wins.
    storedBoard().then((b) => { if (b && from === session && !active.value) { active.value = b.active; done.value = b.done } })
  }
  return { active, done }
}

// The session locked: nothing of the board stays in memory.
export function forgetBoard() {
  active.value = null
  done.value = []
  asked = false
  session++
}
