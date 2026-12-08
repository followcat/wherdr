// A message shows in the conversation from the tap on Send: one bubble, from
// "sending" to the server's record to the transcript, never two, never lost.
import { describe, expect, it } from 'vitest'
import { GONE_MAX_MS, LOCAL_MAX_MS, type OutboxItem, REPEAT_MS, SETTLED_MS, SendTimeout, addSending, adoptHeld, chainSend, dropLanded, failLocal, fromSaved, isRepeat, mergeSaved, newOutboxId, prune, recentSends, removedElsewhere, resend, returnHeld, settle, toSave, withOutbox } from '../app/utils/outbox'
import { landedIn, pendingQueue } from '../app/utils/pendingQueue'
import type { ChatItem, QueuedMessage } from '../shared/types'

const T0 = Date.parse('2026-01-01T10:00:00Z')
const shown = (server: QueuedMessage[], local: OutboxItem[], items: ChatItem[] = []) =>
  pendingQueue({ mine: withOutbox(server, local), claude: [], items, screen: null })

describe('outbox: one bubble from the tap to the transcript', () => {
  it('shows the message at once, as queued and sending', () => {
    const box = addSending([], 'w-a', 'hello there', T0)
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', raw: 'hello there', phase: 'queued', state: 'sending', mine: true })])
  })

  it('keeps a single bubble while the server lists the same message', () => {
    let box = addSending([], 'w-a', 'hello there', T0)
    const server: QueuedMessage = { id: 'w-a', text: 'hello there', at: T0 + 2500 }
    // The server state arrives before its answer to the request.
    expect(shown([server], box)).toHaveLength(1)
    expect(shown([server], box)[0]!.state).toBe(null)
    box = settle(box, 'w-a', server, T0 + 2600)
    expect(shown([server], box)).toHaveLength(1)
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', state: null })])
  })

  it('takes the held state of the server, under the same id', () => {
    const box = settle(addSending([], 'w-a', 'hi', T0), 'w-a', { id: 'w-a', text: 'hi', at: T0 + 900, state: 'held', reason: 'busy' }, T0 + 900)
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', state: 'held' })])
  })

  it('drops the bubble once the transcript has the message', () => {
    const box = settle(addSending([], 'w-a', 'Fix the build', T0), 'w-a', { id: 'w-a', text: 'Fix the build', at: T0 + 1000 }, T0 + 1000)
    const items: ChatItem[] = [{ role: 'user', text: 'Fix the build', ts: new Date(T0 + 1500).toISOString() } as ChatItem]
    expect(shown([], box, items)).toEqual([])
  })

  // herdr-core answers {ok, started}, never a record: the message was typed
  // into the agent. The bubble stayed "sending" a moment, then vanished.
  it('keeps the bubble as a sent message when the server keeps no record', () => {
    const box = settle(addSending([], 'w-a', 'Fix the build', T0), 'w-a', null, T0 + 300)
    expect(box).toEqual([{ id: 'w-a', text: 'Fix the build', at: T0, settledAt: T0 + 300 }])
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', state: null })])
    // Typed into an idle agent: shown as sent, not as still sending.
    expect(pendingQueue({ mine: box, claude: [], items: [], screen: null, idle: true })).toEqual([expect.objectContaining({ id: 'w-a', phase: 'sent' })])
    // Until a read made long enough after the send (see prune).
    const gone = prune(box, [], T0 + 1000, T0 + 900)
    expect(gone).toHaveLength(1)
    expect(prune(gone, [], T0 + 12_000, T0 + 11_000)).toEqual([])
  })

  it('keeps messages typed in a row in the order of the taps', () => {
    let box = addSending([], 'w-a', 'first', T0)
    box = addSending(box, 'w-b', 'second', T0 + 200)
    // The first one's server record is later than the second tap.
    box = settle(box, 'w-a', { id: 'w-a', text: 'first', at: T0 + 3000 }, T0 + 3000)
    expect(shown([], box).map(q => q.raw)).toEqual(['first', 'second'])
  })
})

describe('outbox: a send that fails', () => {
  it('turns the bubble into "Not sent" with the text and photos kept', () => {
    const text = 'look\n/home/user/.cache/herdr-web/uploads/2026-01-01T10-00-00-000Z-a.jpg'
    const box = failLocal(addSending([], 'w-a', text, T0), 'w-a')
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', raw: text, state: 'failed', local: true, photos: ['2026-01-01T10-00-00-000Z-a.jpg'] })])
  })

  it('sends again under the same bubble on Retry, its photo still a photo', () => {
    const text = 'hi\n/srv/core/files/t1/2026-01-01T10-00-00-000Z-a1b2c3.png'
    const box = resend(failLocal(addSending([], 'w-a', text, T0), 'w-a'), 'w-a')
    expect(box).toEqual([{ id: 'w-a', text, at: T0, state: 'sending' }])
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', state: 'sending', photos: ['2026-01-01T10-00-00-000Z-a1b2c3.png'] })])
  })
})

describe('outbox: prune on a new server state', () => {
  const settled = settle(addSending([], 'w-a', 'hi', T0), 'w-a', { id: 'w-a', text: 'hi', at: T0 + 8000 }, T0 + 8000)

  it('lets the server record win once listed', () => {
    expect(prune(settled, [{ id: 'w-a', text: 'hi' }], T0 + 8100)).toEqual([])
  })

  it('keeps a taken record until a read made well after it left, then forgets it', () => {
    const gone = prune(settled, [], T0 + 9000)
    expect(gone).toEqual([expect.objectContaining({ id: 'w-a', goneAt: T0 + 9000 })])
    // A read that started too soon may predate the message in the transcript.
    expect(prune(gone, [], T0 + 9000 + SETTLED_MS, T0 + 9500)).toHaveLength(1)
    expect(prune(gone, [], T0 + 9000 + SETTLED_MS, T0 + 9000 + SETTLED_MS)).toEqual([])
  })

  // The agent took the message, then every read of the transcript failed
  // (reconnecting): the bubble stayed 10 s, then vanished.
  it('keeps a sent message shown while the transcript cannot be read', () => {
    expect(GONE_MAX_MS).toBe(5 * 60_000)
    let box = prune(settled, [], T0 + 9000, T0 + 7000)
    for (let t = T0 + 10_000; t < T0 + 9000 + GONE_MAX_MS; t += 1500) box = prune(box, [], t, T0 + 7000)
    expect(shown([], box)).toEqual([expect.objectContaining({ id: 'w-a', raw: 'hi' })])
    // Never read again for that long: it goes anyway.
    expect(prune(box, [], T0 + 9000 + GONE_MAX_MS, T0 + 7000)).toEqual([])
  })

  it('counts the wait from when the agent took a message held for a long time', () => {
    // Listed (held) for minutes after the send's answer, then taken just now.
    const taken = T0 + 300_000
    expect(prune(settled, [], taken, taken - 500)).toHaveLength(1)
  })

  it('never forgets a bubble still sending or never delivered', () => {
    const box = failLocal(addSending(addSending([], 'w-a', 'a', T0), 'w-b', 'b', T0), 'w-b')
    expect(prune(box, [], T0 + 10 * SETTLED_MS)).toHaveLength(2)
  })
})

it('makes ids the server accepts, all different', () => {
  const ids = Array.from({ length: 500 }, newOutboxId)
  expect(new Set(ids).size).toBe(500)
  for (const id of ids) expect(id).toMatch(/^w-[a-z0-9]{1,32}$/)
})

// A dictation app can press Enter again while the page lags: the same text,
// sent again a moment later, is that echo and not a new message.
describe('outbox: an echo of the message just sent', () => {
  const sent = [{ text: 'Fix the cache', at: T0 }]

  it('is the exact same text within REPEAT_MS', () => {
    expect(isRepeat(sent, 'Fix the cache', T0)).toBe(true)
    expect(isRepeat(sent, 'Fix the cache', T0 + REPEAT_MS - 1)).toBe(true)
  })

  it('any change in the text is a new message', () => {
    expect(isRepeat(sent, 'Fix the cache.', T0 + 10)).toBe(false)
    expect(isRepeat(sent, 'fix the cache', T0 + 10)).toBe(false)
    expect(isRepeat(sent, 'Fix the cache ', T0 + 10)).toBe(false)
  })

  it('a deliberate resend later goes', () => {
    expect(isRepeat(sent, 'Fix the cache', T0 + REPEAT_MS)).toBe(false)
  })

  it('forgets old sends and keeps recent ones', () => {
    const list = [{ text: 'old', at: T0 - REPEAT_MS }, { text: 'new', at: T0 - 1 }]
    expect(recentSends(list, T0)).toEqual([{ text: 'new', at: T0 - 1 }])
    expect(isRepeat(list, 'old', T0)).toBe(false)
  })
})

describe('outbox: sends of a conversation, one after the other', () => {
  it('a message queued behind a failed one is still sent', async () => {
    const sent: string[] = []
    const first = chainSend(undefined, async () => { sent.push('! cd /x\nls'); throw new Error('refused') })
    const second = chainSend(first, async () => { sent.push('!'); return 'ok' })
    await expect(first).rejects.toThrow('refused')
    await expect(second).resolves.toBe('ok')
    expect(sent).toEqual(['! cd /x\nls', '!'])
  })

  it('a send with no answer fails at its deadline and frees the ones behind it', async () => {
    let aborted = false
    // Never answers, and ignores the signal (the deadline still fires).
    const hung = chainSend(undefined, (signal) => { signal.addEventListener('abort', () => { aborted = true }); return new Promise<string>(() => {}) }, 20)
    const next = chainSend(hung, async () => 'sent', 20)
    await expect(hung).rejects.toBeInstanceOf(SendTimeout)
    expect(aborted).toBe(true)
    await expect(next).resolves.toBe('sent')
  })

  it('waits for the earlier send before starting the next', async () => {
    const order: string[] = []
    let release!: () => void
    const first = chainSend(undefined, () => new Promise<void>((r) => { release = () => { order.push('first'); r() } }))
    const second = chainSend(first, async () => { order.push('second') })
    await new Promise(r => setTimeout(r, 5))
    expect(order).toEqual([])
    release()
    await second
    expect(order).toEqual(['first', 'second'])
  })
})

describe('outbox: across a page reload', () => {
  it('keeps "Not sent" for Retry, sends back to the field what was sending, forgets what the server confirmed', () => {
    let box = addSending([], 'w-a', 'not sent', T0)
    box = failLocal(box, 'w-a')
    box = addSending(box, 'w-b', 'was sending', T0 + 1)
    box = settle(addSending(box, 'w-c', 'confirmed', T0 + 2), 'w-c', null, T0 + 3)
    const back = fromSaved(JSON.parse(JSON.stringify({ p1: toSave(box) })))
    expect(back.boxes).toEqual({ p1: [{ id: 'w-a', text: 'not sent', at: T0, state: 'failed', local: true }] })
    expect(back.back).toEqual({ p1: [{ id: 'w-b', text: 'was sending', at: T0 + 1, unsure: true }] })
    expect(fromSaved('garbage')).toEqual({ boxes: {}, back: {} })
  })

  it('shows the messages held for Codex after a reload and from any device, and gives them back once Codex is gone', () => {
    const held = { id: 'w-h', text: 'Hi', at: T0, state: 'held' as const }
    const mine = settle(addSending([], 'w-h', 'Hi', T0), 'w-h', held, T0 + 1)
    const reloaded = fromSaved(JSON.parse(JSON.stringify({ p1: toSave(mine) }))).boxes.p1!
    expect(reloaded).toEqual([held])
    // Another device: the server's list, the oldest first; one that timed out is not taken.
    const other = { id: 'w-o', text: 'Earlier', at: T0 - 5, state: 'held' as const }
    const unseen = { id: 'w-u', text: 'Maybe typed', at: T0 - 9, state: 'failed' as const, reason: 'unseen' as const }
    const box = adoptHeld(reloaded, [unseen, other, held])
    expect(box.map(q => q.id)).toEqual(['w-o', 'w-h'])
    expect(adoptHeld(box, [other, held])).toBe(box)
    expect(prune(box, [other, held], T0 + 2)).toEqual(box)
    // Codex exited while the page was away: both come back into the field.
    expect(returnHeld(box, [], true)).toEqual({ kept: [], back: ['Earlier', 'Hi'] })
  })

  it('a tab saving a conversation keeps the records another tab saved there', () => {
    const other = toSave(failLocal(addSending([], 'w-a', 'from tab A', T0), 'w-a'))
    // Tab B confirmed its own message: nothing of its own left, tab A's stays.
    expect(mergeSaved(other, new Set(['w-b']), [])).toEqual(other)
    // A record the tab owns is replaced by what it holds now (gone once confirmed).
    expect(mergeSaved(other, new Set(['w-a']), [])).toEqual([])
  })
})

describe('outbox: a delivered message loses its "Not sent" record', () => {
  const user = (text: string, at: number): ChatItem => ({ role: 'user', text, ts: new Date(at).toISOString() })
  const photo = (name: string) => `/x/.cache/herdr-web/uploads/${name}`
  const failed = (text: string) => failLocal(addSending([], 'w-a', text, T0), 'w-a')

  it('drops a failed or sending record found in the conversation, keeps the rest', () => {
    const items = [user('fix the build please', T0 + 2000)]
    const box = [...failed('fix the build please'), ...addSending([], 'w-b', 'fix the build please', T0 + 1), ...failed('something else').map(q => ({ ...q, id: 'w-c' }))]
    expect(dropLanded(box, q => landedIn(q, items)).map(q => q.id)).toEqual(['w-c'])
  })

  it('only a user message at or after the record matches', () => {
    const q = failed('fix the build please')[0]!
    expect(landedIn(q, [user('fix the build please', T0 - 60_000)])).toBe(false)
    expect(landedIn(q, [{ role: 'assistant', text: 'fix the build please', ts: new Date(T0 + 1000).toISOString() }])).toBe(false)
    expect(landedIn(q, [user('another message', T0 + 1000)])).toBe(false)
    expect(landedIn({ ...q, at: undefined }, [user('fix the build please', T0 + 1000)])).toBe(false)
    // The whole message, never a part of it.
    const yes = failed('yes')[0]!
    expect(landedIn(yes, [user('Yesterday the build failed', T0 + 1000)])).toBe(false)
    expect(landedIn(q, [user('fix the build please, and the tests too', T0 + 1000)])).toBe(false)
    expect(landedIn(yes, [user('Yes', T0 + 1000)])).toBe(true)
  })

  it('a message with photos needs the same photos', () => {
    const text = `look at these\n${photo('a.jpg')}\n${photo('b.jpg')}`
    const q = failed(text)[0]!
    expect(landedIn(q, [user(`look at these\n${photo('a.jpg')}`, T0 + 1000)])).toBe(false)
    expect(landedIn(q, [user(`look at these\n${photo('a.jpg')}\n${photo('b.jpg')}`, T0 + 1000)])).toBe(true)
    const alone = failed(photo('c.jpg'))[0]!
    expect(landedIn(alone, [{ ...user('[Image #1]', T0 + 1000), images: 1 }])).toBe(false)
    expect(landedIn(alone, [user('Do not use c.jpg', T0 + 1000)])).toBe(false)
    expect(landedIn(alone, [user(`${photo('c.jpg')}\n${photo('d.jpg')}`, T0 + 1000)])).toBe(false)
    expect(landedIn(alone, [user(`${photo('c.jpg')}\n[Image #1]`, T0 + 1000)])).toBe(true)
  })

  // WHR-660: Claude reads each photo line as an image, so its transcript has
  // the text alone with `images`, no path line.
  it('a photo message Claude received as images lands only with a receipt for that send', () => {
    const text = `look at these\n${photo('a.jpg')}\n${photo('b.jpg')}\n${photo('c.jpg')}`
    const restored = fromSaved({ p1: toSave(failLocal(addSending([], 'w-a', text, T0), 'w-a', { lost: true })) }).boxes.p1!
    const q = restored[0]!
    const asImages = (n: number, at = T0 + 1000): ChatItem => ({ ...user('look at these', at), images: n })
    // No receipt: the same caption and count may be other photos (sent later).
    expect(dropLanded(restored, x => landedIn(x, [asImages(3, T0 + 3600_000)]))).toEqual(restored)
    expect(landedIn(q, [asImages(3)])).toBe(false)
    // Confirmed typed by the server (Pane.delivered): far back in a long conversation, not on the loaded page, kept.
    const page = [user('later', T0 + 3600_000)]
    expect(dropLanded(restored, x => landedIn(x, page, true))).toHaveLength(1)
    // On a page read (older pages loaded): gone.
    expect(dropLanded(restored, x => landedIn(x, [asImages(3), ...page], true))).toEqual([])
    // Transcript time 5 s before the tap's (clocks apart): still it; a minute before: not.
    expect(landedIn(q, [asImages(3, T0 - 5000)], true)).toBe(true)
    expect(landedIn(q, [asImages(3, T0 - 60_000)], true)).toBe(false)
    // Some as paths, the rest as images.
    expect(landedIn(q, [{ ...user(`look at these\n${photo('a.jpg')}`, T0 + 1000), images: 2 }], true)).toBe(true)
    // Not the same photos.
    expect(landedIn(q, [asImages(2)], true)).toBe(false)
    expect(landedIn(q, [asImages(4)], true)).toBe(false)
    expect(landedIn(q, [{ ...user(`look at these\n${photo('z.jpg')}`, T0 + 1000), images: 2 }], true)).toBe(false)
    // Photos alone: their paths only, receipt or not.
    expect(landedIn(failed(photo('c.jpg'))[0]!, [{ ...user('', T0 + 1000), images: 1 }], true)).toBe(false)
  })

  it('a "Not sent" record that cannot be checked goes a day after its send', () => {
    const box = failed('fix the build please')
    expect(prune(box, [], T0 + LOCAL_MAX_MS - 1)).toEqual(box)
    expect(prune(box, [], T0 + LOCAL_MAX_MS)).toEqual([])
  })

  it('a record another tab removed from storage is not written back', () => {
    const mine = toSave(failed('fix the build please'))
    expect([...removedElsewhere([], new Set(['w-a']), mine)]).toEqual(['w-a'])
    // Not yet written by this tab: kept.
    expect(removedElsewhere([], new Set(), mine).size).toBe(0)
    expect(removedElsewhere(mine, new Set(['w-a']), mine).size).toBe(0)
  })
})

describe('outbox: Not confirmed, Already sent, delivered ids', () => {
  const failed = (why = {}) => failLocal(addSending([], 'w-a', 'fix it', T0), 'w-a', why)

  it('labels a lost answer and a repeat, and keeps them across a reload', () => {
    expect(shown([], failed({ lost: true }))).toEqual([expect.objectContaining({ state: 'failed', lost: true })])
    expect(shown([], failed({ repeatAt: T0 - 5000 }))).toEqual([expect.objectContaining({ state: 'failed', repeatAt: T0 - 5000 })])
    const back = fromSaved(JSON.parse(JSON.stringify({ p1: toSave([...failed({ lost: true }), ...failed({ repeatAt: T0 }).map(q => ({ ...q, id: 'w-b' }))]) })))
    expect(back.boxes.p1).toEqual([expect.objectContaining({ id: 'w-a', lost: true }), expect.objectContaining({ id: 'w-b', repeatAt: T0 })])
  })

  it('a record the server lists as delivered becomes a sent message, gone after the next read', () => {
    const box = prune(failed({ lost: true }), [], T0 + 1000, 0, ['w-a'])
    expect(box).toEqual([{ id: 'w-a', text: 'fix it', at: T0, settledAt: T0 + 1000, goneAt: T0 + 1000 }])
    expect(toSave(box)).toEqual([])
    expect(prune(box, [], T0 + 1000 + SETTLED_MS, T0 + 1000 + SETTLED_MS)).toEqual([])
    expect(prune(failed(), [], T0 + 1000, 0, ['w-b'])).toEqual(failed())
  })

  it('preserves followUp across local failures, retries, and reloads without adding it to plain sends', () => {
    const plain = addSending([], 'w-p', 'plain', T0)
    expect('followUp' in plain[0]!).toBe(false)
    expect('followUp' in failLocal(plain, 'w-p')[0]!).toBe(false)

    const sending = addSending([], 'w-f', 'follow-up', T0, true)
    expect(sending).toEqual([{ id: 'w-f', text: 'follow-up', at: T0, state: 'sending', followUp: true }])
    const failedOnce = failLocal(sending, 'w-f')
    expect(failedOnce).toEqual([expect.objectContaining({ id: 'w-f', state: 'failed', local: true, followUp: true })])
    const retried = resend(failedOnce, 'w-f')
    expect(retried).toEqual([{ id: 'w-f', text: 'follow-up', at: T0, state: 'sending', followUp: true }])
    const restored = fromSaved(JSON.parse(JSON.stringify({ p1: toSave(failedOnce) })))
    expect(restored.boxes.p1).toEqual([expect.objectContaining({ id: 'w-f', state: 'failed', local: true, followUp: true })])
    const settled = settle(retried, 'w-f', { id: 'w-f', text: 'follow-up', at: T0 + 500, state: 'held', reason: 'busy' }, T0 + 500)
    expect('followUp' in settled[0]!).toBe(false)
  })
})
