// Notifications this device still shows: closed once read here (their conversation is
// on screen) or over for the server (read on another device, answered, settled).
import { ABOUT_ALERTS_MAX, isShownAlert, taggedPane, type ShownAlert } from '../../shared/alertAbout'

type Shown = Pick<ServiceWorkerRegistration, 'getNotifications'>
export type AskOver = (alerts: ShownAlert[]) => Promise<boolean[]>

const shownAlerts = async (reg: Shown) => (await reg.getNotifications()).flatMap((note) => {
  const alert = { tag: note.tag, about: note.data?.about }
  return isShownAlert(alert) ? [{ note, alert }] : []
})

// The answers for all of them, in requests the server takes.
export async function askInBatches(alerts: ShownAlert[], ask: AskOver) {
  const over: boolean[] = []
  for (let i = 0; i < alerts.length; i += ABOUT_ALERTS_MAX) over.push(...await ask(alerts.slice(i, i + ABOUT_ALERTS_MAX)))
  return over
}

// reading: the conversation on screen now, asked again after each wait. ask: which of these the server says are over.
export async function closeOpenAlerts(reg: Shown, reading: () => string | null, ask: AskOver) {
  const left: ShownAlert[] = []
  const shown = await shownAlerts(reg), pane = reading()
  for (const { note, alert } of shown) {
    if (pane !== null && !('decisions' in alert.about) && taggedPane(alert.tag) === pane) note.close()
    else left.push(alert)
  }
  if (!left.length) return
  const answer = await ask(left)
  const over = new Set(left.filter((_, i) => answer[i] === true).map(a => JSON.stringify(a)))
  if (!over.size) return
  // Listed again: a newer push may have replaced one meanwhile, and stays.
  for (const { note, alert } of await shownAlerts(reg)) if (over.has(JSON.stringify(alert))) note.close()
}
