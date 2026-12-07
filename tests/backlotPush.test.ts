import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, type Socket } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BacklotMachineView, BacklotRole, BacklotStudio } from '../shared/backlot'
import type { BacklotPoolEntry } from '../server/utils/backlotDocs'

const sendNotification = vi.fn()
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    setVapidDetails: () => {},
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-backlot-push-'))
let push: typeof import('../server/utils/push')
let backlotPush: typeof import('../server/utils/backlotPush')

beforeAll(async () => {
  process.env.DATA_DIR = dir
  process.env.APP_URL = 'https://wherdr.example/'
  vi.resetModules()
  push = await import('../server/utils/push')
  backlotPush = await import('../server/utils/backlotPush')
  push.initVapid()
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const sub = {
  endpoint: 'https://push.example/phone',
  keys: { p256dh: 'k', auth: 'a' },
  lang: 'en' as const,
  addedAt: '2026-01-01T00:00:00.000Z',
}

beforeEach(async () => {
  fs.rmSync(path.join(dir, 'backlot-push.json'), { force: true })
  for (const file of fs.readdirSync(dir)) {
    if (file.startsWith('backlot-push.json.corrupt-')) fs.rmSync(path.join(dir, file), { force: true })
  }
  await push.writeSubs([sub])
  await push.writeGlobalQuiet(null)
  sendNotification.mockReset()
  sendNotification.mockResolvedValue(undefined)
})

const role = (more: Partial<BacklotRole> = {}): BacklotRole => ({ role: 'dev', name: 'alice', state: 'live', ...more })
const studio = (more: Partial<BacklotStudio> = {}): BacklotStudio => ({
  id: 'shop', title: 'Acme shop', state: 'live', requirement_version: 1, open_reviews: 0, waiting: 0, roles: [role()], ...more,
})
const view = (more: Partial<BacklotMachineView> = {}): BacklotMachineView => ({
  machine: 'host-a',
  label: 'host-a',
  stageRunning: true,
  backlotVersion: '1.0.0',
  summary: { schema: 'backlot/1', updated_ms: 1, studios: [studio()], hollywood: null },
  ...more,
})
const askingStudio = (more: Partial<BacklotRole> = {}) => studio({
  roles: [role({ attention_user: true, attention_seq: 7, attention_detail: 'Ship v2 today?\nDetails on the next line', asks: 'Ignored fallback', ...more })],
})
const askingView = (more: Partial<BacklotRole> = {}) => view({
  summary: { schema: 'backlot/1', updated_ms: 1, studios: [askingStudio(more)], hollywood: null },
})
const cardView = (why = 'All checks are green\nDetails on the next line') => view({
  summary: {
    schema: 'backlot/1',
    updated_ms: 1,
    studios: [studio()],
    hollywood: { state: 'live', cards: [{ id: 'c9', studio: 'shop', action: 'merge', why }] },
  },
})

const bodies = () => sendNotification.mock.calls.map(c => JSON.parse(c[1] as string) as { title: string, body: string, tag: string, url: string })
const prime = async (watcher = backlotPush.createBacklotPushWatcher()) => {
  await watcher.scan([view()])
  sendNotification.mockClear()
  return watcher
}

describe('backlot ask pushes', () => {
  it('pushes a new ask once, with the first detail line and the studio deep link', async () => {
    const watcher = await prime()
    await watcher.scan([askingView()])
    expect(bodies()).toEqual([
      expect.objectContaining({
        title: 'Acme shop asks',
        body: 'Ship v2 today?',
        url: '/#/?studio=shop&studioMachine=host-a',
      }),
    ])
    await watcher.scan([askingView()])
    expect(bodies()).toHaveLength(1)
  })

  it('truncates the first line like the other long push bodies', async () => {
    const watcher = await prime()
    await watcher.scan([askingView({ attention_detail: `${'x'.repeat(240)}\nsecond line` })])
    expect(bodies()[0]!.body).toBe('x'.repeat(200))
  })

  it('does not push the same seq again, including after a simulated restart', async () => {
    const watcher = await prime()
    await watcher.scan([askingView()])
    expect(bodies()).toHaveLength(1)
    await watcher.scan([askingView()])
    const restarted = backlotPush.createBacklotPushWatcher()
    await restarted.scan([askingView()])
    expect(bodies()).toHaveLength(1)
  })

  it('records items already open on the first run without pushing them', async () => {
    const watcher = backlotPush.createBacklotPushWatcher()
    await watcher.scan([view({
      summary: {
        schema: 'backlot/1',
        updated_ms: 1,
        studios: [askingStudio()],
        hollywood: { state: 'live', cards: [{ id: 'c1', studio: 'shop', action: 'merge', why: 'ready' }] },
      },
    })])
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('pushes a new card with its summary and the studio deep link', async () => {
    const watcher = await prime()
    await watcher.scan([cardView()])
    expect(bodies()).toEqual([
      expect.objectContaining({
        title: 'Acme shop · card',
        body: 'All checks are green',
        url: '/#/?studio=shop&studioMachine=host-a',
      }),
    ])
  })

  it('quiet hours suppress the push without making it repeat later', async () => {
    const watcher = await prime()
    await push.writeGlobalQuiet({ until: null })
    await watcher.scan([askingView()])
    expect(sendNotification).not.toHaveBeenCalled()
    await push.writeGlobalQuiet(null)
    await watcher.scan([askingView()])
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('an acknowledged item (attention_user false) never pushes', async () => {
    const watcher = await prime()
    await watcher.scan([askingView({ attention_user: false, attention_seq: 8, attention_detail: null, asks: 'Already answered' })])
    expect(sendNotification).not.toHaveBeenCalled()
  })
})

describe('backlot push store maintenance', () => {
  const DAY = 24 * 60 * 60 * 1000
  const NOW = Date.parse('2026-02-01T00:00:00.000Z')
  const storeFile = path.join(dir, 'backlot-push.json')
  const askKey = JSON.stringify(['ask', 'host-a', '', 'shop', 7])
  const stored = () => JSON.parse(fs.readFileSync(storeFile, 'utf8')) as { version: number, keys: Record<string, number> }

  async function atNow(run: () => Promise<unknown>) {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    try { await run() } finally { vi.useRealTimers() }
  }

  it('keeps a 31-day-old key that is still open', async () => {
    const firstSeen = NOW - 31 * DAY
    fs.writeFileSync(storeFile, JSON.stringify({ version: 2, keys: { [askKey]: firstSeen } }))
    const watcher = backlotPush.createBacklotPushWatcher()
    await atNow(() => watcher.scan([askingView()]))
    expect(sendNotification).not.toHaveBeenCalled()
    expect(stored().keys[askKey]).toBe(firstSeen)
  })

  it('drops a 31-day-old key that is no longer open', async () => {
    fs.writeFileSync(storeFile, JSON.stringify({ version: 2, keys: { [askKey]: NOW - 31 * DAY } }))
    const watcher = backlotPush.createBacklotPushWatcher()
    await atNow(() => watcher.scan([view()]))
    expect(stored()).toEqual({ version: 2, keys: {} })
    expect(sendNotification).not.toHaveBeenCalled()
  })

  it('migrates a version 1 file without treating it as a first run', async () => {
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, keys: [askKey] }))
    const watcher = backlotPush.createBacklotPushWatcher()
    await atNow(() => watcher.scan([askingView()]))
    expect(sendNotification).not.toHaveBeenCalled()
    expect(stored()).toEqual({ version: 2, keys: { [askKey]: NOW } })
  })

  it('renames a corrupt store once, starts over, and only records what is open', async () => {
    fs.writeFileSync(storeFile, '{not json')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const watcher = backlotPush.createBacklotPushWatcher()
      await atNow(() => watcher.scan([askingView()]))
      expect(sendNotification).not.toHaveBeenCalled()
      expect(fs.existsSync(`${storeFile}.corrupt-${NOW}`)).toBe(true)
      expect(stored().keys[askKey]).toBe(NOW)
      const messages = logSpy.mock.calls.flat().filter(x => typeof x === 'string')
      expect(messages.filter(m => m === 'backlot notification: store unreadable, starting over')).toHaveLength(1)
    } finally {
      logSpy.mockRestore()
    }
  })
})

describe('scanBacklotPush scheduling', () => {
  const emptySummary = () => ({ schema: 'backlot/1' as const, updated_ms: 1, studios: [], hollywood: null })
  const clearDocs = async () => (await import('../server/utils/backlotDocs')).clearBacklotDocs()

  function scanEntry(id: string, readDoc?: (count: number) => Promise<unknown> | unknown) {
    let docGets = 0
    const entry: BacklotPoolEntry = {
      localKey: id,
      endpoint: id,
      primary: true,
      sessionKey: '',
      call: async <T>(method: string, params: object): Promise<T> => {
        if (method === 'hello') return { core: { id } } as T
        if (method === 'machine.list') return { machines: [] } as T
        if (method === 'terminal.list') return { terminals: [] } as T
        if (method === 'doc.get') {
          docGets += 1
          const value = await readDoc?.(docGets)
          return { value: value ?? emptySummary(), version: docGets } as T
        }
        return {} as T
      },
    }
    return { entry, docGets: () => docGets }
  }

  it('throttles an unforced scan but lets a forced resync scan through', async () => {
    const { entry, docGets } = scanEntry('scan-throttle')
    await clearDocs()
    const start = Date.now()
    await backlotPush.scanBacklotPush([entry], start, true)
    expect(docGets()).toBe(1)

    await clearDocs()
    expect(await backlotPush.scanBacklotPush([entry], start + 1000)).toBe(0)
    expect(docGets()).toBe(1)

    await clearDocs()
    expect(await backlotPush.scanBacklotPush([entry], start + 1100, true)).toBe(0)
    expect(docGets()).toBe(2)
  })

  it('coalesces a forced scan during an in-flight scan into one trailing rescan', async () => {
    let releaseFirst!: () => void
    let markStarted!: () => void
    const firstStarted = new Promise<void>(resolve => { markStarted = resolve })
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const { entry, docGets } = scanEntry('scan-overlap', async (count) => {
      if (count === 1) {
        markStarted()
        await firstGate
      }
      return emptySummary()
    })

    await clearDocs()
    const start = Date.now()
    const first = backlotPush.scanBacklotPush([entry], start, true)
    await firstStarted
    await clearDocs()
    const second = backlotPush.scanBacklotPush([entry], start + 5000, true)
    const third = backlotPush.scanBacklotPush([entry], start + 5100, true)
    try {
      expect(second).not.toBe(first)
      expect(third).toBe(second)
    } finally {
      releaseFirst()
    }
    await expect(first).resolves.toBe(0)
    await expect(second).resolves.toBe(0)
    expect(docGets()).toBe(2)
  })
})

describe('state core document events', () => {
  it('broadcasts document metadata and wakes scanBacklotPush only when enabled', async () => {
    const sock = path.join(dir, 'state-core.sock')
    const sockets = new Set<Socket>()
    const subscribers = new Set<Socket>()
    const server = createServer((socket) => {
      sockets.add(socket)
      socket.on('error', () => {})
      socket.once('close', () => { sockets.delete(socket); subscribers.delete(socket) })
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        let nl: number
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim()
          buffer = buffer.slice(nl + 1)
          if (!line) continue
          const request = JSON.parse(line)
          if (request.method === 'events.subscribe') {
            subscribers.add(socket)
            socket.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { seq: 1, terminals: [] } }) + '\n')
            continue
          }
          const result = request.method === 'terminal.list' ? { terminals: [], machines: [], hidden_finished: 0 }
            : request.method === 'machine.list' ? { machines: [] }
              : {}
          socket.end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
        }
      })
    })
    await new Promise<void>(resolve => server.listen(sock, resolve))
    const emit = (event: object, method = 'event') => {
      const line = JSON.stringify({ jsonrpc: '2.0', method, params: event }) + '\n'
      for (const socket of subscribers) socket.write(line)
    }

    const scan = vi.fn(() => Promise.resolve(0))
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ v: 1, settings: { backlotEnabled: '0' } }))
    vi.resetModules()
    vi.doMock('../server/utils/hcSessions', () => ({ scanHcSessionSockets: () => [] }))
    vi.doMock('../server/utils/backlotPush', async () => ({
      ...(await vi.importActual<typeof import('../server/utils/backlotPush')>('../server/utils/backlotPush')),
      scanBacklotPush: scan,
    }))
    vi.stubEnv('HC_SOCKET', sock)
    vi.stubEnv('HC_SOCKETS', '')

    let state: typeof import('../server/utils/state') | undefined
    try {
      state = await import('../server/utils/state')
      const sent: string[] = []
      const docMessages = () => sent.map(msg => JSON.parse(msg) as { type?: string }).filter(msg => msg.type === 'doc')
      state.eventClients.set('doc-test', { send: (msg: string) => sent.push(msg) } as never)
      state.startPolling()
      await vi.waitFor(() => expect(subscribers.size).toBe(1))

      emit({ seq: 2, type: 'doc', machine: 'host-a', data: { name: 'backlot', version: 7 } })
      await vi.waitFor(() => expect(docMessages()).toHaveLength(1))
      expect(docMessages()[0]).toEqual({ type: 'doc', session: '', machine: 'host-a', name: 'backlot', version: 7 })
      await new Promise(resolve => setTimeout(resolve, 120))
      expect(scan).not.toHaveBeenCalled()

      const settings = await import('../server/utils/settings')
      await settings.patchSettings({ backlotEnabled: '1' })
      await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(1))

      emit({ seq: 3, type: 'doc', machine: 'host-a', data: { name: 'herdr-app', version: 1 } })
      await vi.waitFor(() => expect(docMessages()).toHaveLength(2))
      await new Promise(resolve => setTimeout(resolve, 80))
      expect(scan).toHaveBeenCalledTimes(1)

      emit({ seq: 4, type: 'doc', machine: 'host-a', data: { name: 'backlot', version: 8 } })
      await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(2))
      expect(scan.mock.calls.at(-1)?.[2]).toBe(true)

      emit({ seq: 5, terminals: [] }, 'missed')
      await vi.waitFor(() => expect(scan).toHaveBeenCalledTimes(3))
      expect(scan.mock.calls.at(-1)?.[2]).toBe(true)

      state.stopPolling()
      scan.mockClear()
      fs.writeFileSync(path.join(dir, 'settings.json'), '{not json')
      state.startPolling()
      await new Promise(resolve => setTimeout(resolve, 120))
      emit({ seq: 6, type: 'doc', machine: 'host-a', data: { name: 'backlot', version: 9 } })
      await new Promise(resolve => setTimeout(resolve, 80))
      expect(scan).not.toHaveBeenCalled()
    } finally {
      state?.stopPolling()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      vi.doUnmock('../server/utils/hcSessions')
      vi.doUnmock('../server/utils/backlotPush')
      vi.unstubAllEnvs()
    }
  }, 10_000)
})
