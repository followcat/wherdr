import { describe, expect, it, vi } from 'vitest'
import type { HerdrState, Pane, Tab } from '../shared/types'
import { createCoreAgyTitles } from '../server/utils/coreAgyTitles'
import { createAgyTranscripts, parseAgyMetadataTitles } from '../server/utils/agyTranscripts'
import type { FsStat, MachineFs } from '../server/utils/fsx'

const agyPane = (overrides: Partial<Pane> = {}): Pane => ({
  id: 'w1:p1',
  coreAddress: 't1',
  workspace: 'w1',
  tab: 'w1:t1',
  tabLabel: 'demo-repo',
  agent: 'agy',
  name: null,
  label: null,
  title: 'NODE_USE_ENV_PROXY=1 HTTP_PROXY=http://…@10.0.0.1:312',
  cwd: '/home/user/demo-repo',
  agentSession: null,
  status: 'working',
  stateSeq: 100,
  ...overrides,
})

const makeState = (panes: Pane[], tabs: Tab[] = [{ id: 'w1:t1', workspace: 'w1', label: 'demo-repo', number: 1, layout: null }]): HerdrState => ({
  ok: true,
  ready: true,
  workspaces: [{ id: 'w1', label: 'demo-repo', number: 1, status: null, worktree: false }],
  tabs,
  panes,
})

describe('parseAgyMetadataTitles', () => {
  it('extracts trimmed conversation titles indexed by lowercase id', () => {
    const map = parseAgyMetadataTitles(JSON.stringify({
      conversations: {
        'D0D58847-D2A5-406D-A1C8-B80486B1D06F': { summary: { Title: '  Review Upstream PR and PI  ' } },
        '6b3f7d99-7e80-4610-906d-77db5c76ab04': { summary: { Title: 'Docker 部署与游戏体验咨询' } },
        '00000000-0000-0000-0000-000000000000': { summary: { Title: '   ' } },
      },
    }))
    expect(map.get('d0d58847-d2a5-406d-a1c8-b80486b1d06f')).toBe('Review Upstream PR and PI')
    expect(map.get('6b3f7d99-7e80-4610-906d-77db5c76ab04')).toBe('Docker 部署与游戏体验咨询')
    expect(map.has('00000000-0000-0000-0000-000000000000')).toBe(false)
  })

  it('returns an empty map for invalid json', () => {
    expect(parseAgyMetadataTitles('not json').size).toBe(0)
  })
})

describe('createAgyTranscripts.title', () => {
  it('reads and caches conversation titles from cache/conversation_metadata.json via MachineFs', async () => {
    let clock = 100_000
    let mtimeMs = 1000
    let body = JSON.stringify({
      conversations: {
        'd0d58847-d2a5-406d-a1c8-b80486b1d06f': { summary: { Title: 'Review Upstream PR and PI' } },
      },
    })
    const stat = vi.fn(async (): Promise<FsStat> => ({ isFile: true, isDir: false, size: body.length, mtimeMs, ino: 42 }))
    const readFile = vi.fn(async () => body)
    const fs = { stat, readFile } as unknown as MachineFs
    const agy = createAgyTranscripts({ home: '/home/remote', fs, now: () => clock, sqlite: null })

    expect(await agy.title('d0d58847-d2a5-406d-a1c8-b80486b1d06f')).toBe('Review Upstream PR and PI')
    expect(stat).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledTimes(1)

    // Within TTL, cached hit avoids stat and readFile.
    clock += 2000
    expect(await agy.title('d0d58847-d2a5-406d-a1c8-b80486b1d06f')).toBe('Review Upstream PR and PI')
    expect(stat).toHaveBeenCalledTimes(1)
    expect(readFile).toHaveBeenCalledTimes(1)

    // Past TTL with unchanged stat: stat runs once, file is not re-read.
    clock += 15_000
    expect(await agy.title('d0d58847-d2a5-406d-a1c8-b80486b1d06f')).toBe('Review Upstream PR and PI')
    expect(stat).toHaveBeenCalledTimes(2)
    expect(readFile).toHaveBeenCalledTimes(1)

    // File changed on disk: re-read picks up updated title.
    clock += 15_000
    mtimeMs = 2000
    body = JSON.stringify({
      conversations: {
        'd0d58847-d2a5-406d-a1c8-b80486b1d06f': { summary: { Title: 'Updated Title' } },
      },
    })
    expect(await agy.title('d0d58847-d2a5-406d-a1c8-b80486b1d06f')).toBe('Updated Title')
    expect(readFile).toHaveBeenCalledTimes(2)
  })
})

describe('createCoreAgyTitles', () => {
  it('replaces env-var titles and unnamed single-pane tab labels once resolved', async () => {
    const wake = vi.fn()
    const resolve = vi.fn(async () => 'Review Upstream PR and PI')
    const titles = createCoreAgyTitles({ resolve, wake })

    const s1 = makeState([agyPane()])
    titles.apply(s1)
    expect(resolve).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1))

    const s2 = makeState([agyPane()])
    titles.apply(s2)
    expect(s2.panes[0]!.title).toBe('Review Upstream PR and PI')
    expect(s2.panes[0]!.tabLabel).toBe('Review Upstream PR and PI')
    expect(s2.tabs![0]!.label).toBe('Review Upstream PR and PI')
  })

  it('preserves explicit pane labels, docName tabs, multi-pane tab labels, and real terminal titles', async () => {
    const wake = vi.fn()
    const titles = createCoreAgyTitles({ resolve: async () => 'Resolved Subject', wake })

    // 1. Renamed pane (label set): label & tabLabel stay untouched.
    const renamed = makeState([agyPane({ id: 'p:renamed', label: 'bl-pi-runner-producer', tabLabel: 'bl-pi-runner-producer' })])
    titles.apply(renamed)
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1))
    const renamed2 = makeState([agyPane({ id: 'p:renamed', label: 'bl-pi-runner-producer', tabLabel: 'bl-pi-runner-producer' })])
    titles.apply(renamed2)
    expect(renamed2.panes[0]!.label).toBe('bl-pi-runner-producer')
    expect(renamed2.panes[0]!.tabLabel).toBe('bl-pi-runner-producer')
    expect(renamed2.panes[0]!.title).toBe('Resolved Subject')

    // 2. Explicit herdr-app docName tab: tab.label & tabLabel stay untouched.
    const docTab = makeState(
      [agyPane({ id: 'p:doc', tab: 'w1:doc', tabLabel: 'Custom Tab' })],
      [{ id: 'w1:doc', workspace: 'w1', label: 'Custom Tab', docName: true, number: 1, layout: null }],
    )
    titles.apply(docTab)
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2))
    const docTab2 = makeState(
      [agyPane({ id: 'p:doc', tab: 'w1:doc', tabLabel: 'Custom Tab' })],
      [{ id: 'w1:doc', workspace: 'w1', label: 'Custom Tab', docName: true, number: 1, layout: null }],
    )
    titles.apply(docTab2)
    expect(docTab2.panes[0]!.tabLabel).toBe('Custom Tab')
    expect(docTab2.tabs![0]!.label).toBe('Custom Tab')
    expect(docTab2.panes[0]!.title).toBe('Resolved Subject')

    // 3. Multi-pane split tab & meaningful OSC title: neither tab.label nor real p.title is clobbered.
    const split = makeState([
      agyPane({ id: 'p:split', tab: 'w1:split', tabLabel: 'Split Tab', title: 'Custom OSC Title' }),
      agyPane({ id: 'p:sibling', tab: 'w1:split', agent: null, coreAddress: 't2', title: 'shell' }),
    ], [{ id: 'w1:split', workspace: 'w1', label: 'Split Tab', number: 1, layout: null }])
    titles.apply(split)
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(3))
    const split2 = makeState([
      agyPane({ id: 'p:split', tab: 'w1:split', tabLabel: 'Split Tab', title: 'Custom OSC Title' }),
      agyPane({ id: 'p:sibling', tab: 'w1:split', agent: null, coreAddress: 't2', title: 'shell' }),
    ], [{ id: 'w1:split', workspace: 'w1', label: 'Split Tab', number: 1, layout: null }])
    titles.apply(split2)
    expect(split2.panes[0]!.title).toBe('Custom OSC Title')
    expect(split2.panes[0]!.tabLabel).toBe('Split Tab')
    expect(split2.tabs![0]!.label).toBe('Split Tab')
  })

  it('refreshes when stateSeq changes after the throttle window', async () => {
    let clock = 100_000
    let current = 'First Conversation'
    const wake = vi.fn()
    const resolve = vi.fn(async () => current)
    const titles = createCoreAgyTitles({ resolve, wake, now: () => clock })

    titles.apply(makeState([agyPane({ stateSeq: 1 })]))
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(1))

    // Same stateSeq: no refresh.
    clock += 20_000
    titles.apply(makeState([agyPane({ stateSeq: 1 })]))
    expect(resolve).toHaveBeenCalledTimes(1)

    // New stateSeq after throttle: refreshes and wakes with new title.
    current = 'Second Conversation'
    titles.apply(makeState([agyPane({ stateSeq: 2 })]))
    await vi.waitFor(() => expect(wake).toHaveBeenCalledTimes(2))
    const latest = makeState([agyPane({ stateSeq: 2 })])
    titles.apply(latest)
    expect(latest.panes[0]!.tabLabel).toBe('Second Conversation')
  })
})
