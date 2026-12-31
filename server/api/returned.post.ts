// A device takes a Pi follow-up the server gave back (coreHeld.ts `take`) into its
// field, then says so (`done`). `yours` false: another device has it, or had it.
export default defineApi(async (_event, b) => {
  if (typeof b.id !== 'string' || typeof b.by !== 'string' || !b.by) throw new HerdrError('bad_request', 'Invalid value')
  const yours = heldMessages.take(b.id, b.by, b.done === true)
  if (yours) wakeCorePoll()
  return { yours }
})
