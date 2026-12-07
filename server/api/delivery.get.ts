// Read a receipt or current queue state under the normal API guard.
export default defineApi((event) => {
  const { pane_id, client_id } = getQuery(event)
  return deliveryOutcome(coreInputDeps(heldMessages), pane_id, client_id)
})
