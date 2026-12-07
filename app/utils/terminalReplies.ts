// xterm answers a program's queries (device attributes, cursor position, colors,
// DECRQSS…) through the same onData as typing. Only typing (keys, paste, mouse,
// IME) fires its internal onUserInput just before, so a data event without it is
// the terminal's own reply: tagged at its source, never guessed from its bytes.
// An xterm without that hook (another version): everything counts as typing, as before.
interface UserInputSource { _core?: { coreService?: { onUserInput?: (fn: () => void) => unknown } } }

export function terminalReplies(term: object): () => boolean {
  const service = (term as UserInputSource)._core?.coreService
  if (typeof service?.onUserInput !== 'function') return () => false
  let typed = false
  service.onUserInput(() => { typed = true })
  // Called from onData: whether this data is a reply (and resets for the next one).
  return () => { const reply = !typed; typed = false; return reply }
}
