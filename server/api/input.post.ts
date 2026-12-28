// Raw input: text + Enter is a message, named keys go to the terminal. Keys
// with a question identity (a "Your turn" card's keyboard) are refused once
// that question has left the screen (see coreNav).
// Keys from the key bar: the agent's screen is read again at the next polls, so a
// "Not sent" draft follows the key at once (and its Clear matches Claude's field).
import { userWroteTo } from '../utils/pmFinish'
import { pmStore } from '../utils/pmStore'
import { userWrote } from '../utils/pmTalk'
import { coreForPane } from '../utils/state'
import { resumeAtReset } from '../utils/resumeAtReset'

export default defineApi(async (_event, b) => {
  if (typeof b.identity === 'string' && !(typeof b.text === 'string' && b.text)) return coreNav(coreChooseDeps(b.pane_id), b)
  const id = typeof b.pane_id === 'string' ? b.pane_id : ''
  const base = coreInputDeps(id, heldMessages)
  if (typeof b.text === 'string' && b.text.trim()) {
    // Only text with a single Enter is a message (coreInput): a malformed ID is refused before this
    // note, as coreSend would. Other keys stay 'unsupported', and key-only input ignores the ID.
    if (Array.isArray(b.keys) && b.keys.length === 1 && b.keys[0] === 'enter') suppliedClientId(b.client_id)
    if (coreForPane(id)?.primary) {
      const address = findPane(id)?.coreAddress
      userWrote(address)
      if (address) resumeAtReset().cancel(address, 'wrote')
    }
  }
  return coreInput({ ...base, refresh: () => { if (id) coreScreens(id).keyed(id); base.refresh() } }, b, { typed: () => userWroteTo(pmStore(), findPane(id)?.coreAddress) })
})
