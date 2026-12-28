import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearKeptChats } from '~/utils/chatKeep'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import ChatView from '~/components/ChatView.vue'
import { lightboxSet, lightboxSrc } from '~/composables/useUi'
import { conversationNotices, herdrState } from '~/composables/useHerdr'
import type { ChatItem, Pane } from '#shared/types'
import { parseLines } from '../../server/utils/transcripts'
import ompErrors from '../fixtures/omp-errors.jsonl?raw'
import devinAtif from '../fixtures/devin-atif-v1.7-real.json'
import { parseDevin } from '../../server/utils/devinTranscripts'
import { fmtDateTime, fmtTime } from '~/utils/format'
import { messageId } from '#shared/reference'

// Each test opens as a fresh page: nothing kept from a previous mount (utils/chatKeep.ts).
afterEach(() => clearKeptChats())

const pane: Pane = { id: 'w1:p1', workspace: 'w1', tab: 'w1:t1', tabLabel: null, agent: 'omp', name: null, label: null, status: 'blocked', title: null, cwd: '/tmp/demo', agentSession: null }
let items: ChatItem[] = []
registerEndpoint('/api/chat', () => ({ available: true, token: 'rendering', file: '/tmp/demo/transcript.jsonl', items }))

describe('conversation rendering', () => {
  afterEach(() => { conversationNotices.value = 'compact'; lightboxSrc.value = null; lightboxSet.value = []; herdrState.value = { ok: false, workspaces: [], panes: [] } })

  it('renders the saved Devin checkpoint while the process works on its next turn', async () => {
    const working = { ...pane, agent: 'devin', status: 'working' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [working] }
    items = parseDevin(devinAtif.steps)
    const w = await mountSuspended(ChatView, {
      props: { pane: working, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('all 12 tests pass')
      expect(w.findAll('.msg-user')).toHaveLength(2)
      expect(w.find('.chat').text()).not.toContain('System instructions')
      expect(w.find('.chat').text()).toContain('npm test')
      // The first historical turn is finished; the tail is still working.
      const order = [...w.find('.chat').element.querySelectorAll('.msg-user, .turn-end')]
        .map(el => el.classList.contains('turn-end') ? 'finished' : 'user')
      expect(order).toEqual(['user', 'finished', 'user'])
    } finally { w.unmount() }
  })

  it('folds a PR monitor notice to one line in Compacted, whole in Expanded', async () => {
    const idle: Pane = { ...pane, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const url = 'https://github.com/acme/shop/pull/12'
    items = [...parseLines([
      { customType: 'pr-monitor', content: `[PR Monitor] [acme/shop#12](${url}) — "Save orders — faster" — MERGED\n- CI: passing (3/3)\n- Monitor stopped: PR merged` },
      { customType: 'irc:incoming', content: '<irc>\nIncoming IRC message from agent `Main` (progress; its reply follows later):\n\nPlease rebase.\nThen run the tests.\n</irc>' },
      { customType: 'advisor', content: '', details: { notes: [{ severity: 'concern', note: 'First finding.' }, { note: 'Second finding.' }] } },
      // DOMPurify on happy-dom drops the first inline node: the link is checked mid-line.
      { customType: 'launch-completion', content: `Preview of [acme/shop#12](${url}) exited.` },
      { customType: 'async-notify', content: '<system-notice>\nBackground job bg_2 (npm run dev) is still running. Its output matched /ready/:\nready on port 3000\n</system-notice>' },
    ].map((d, i) => JSON.stringify({ type: 'custom_message', display: true, timestamp: `2026-01-01T00:00:0${i}Z`, ...d })).join('\n'), 'omp'),
    { role: 'notice', name: 'compaction', text: 'The goal so far.\n\nTests are next.', ts: '2026-01-01T00:00:09Z' }]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(6)
      const notice = (i: number) => w.findAll('.msg-notice')[i]!
      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice(0).get('.msg-notice-head').text()).toBe('PR monitor')
      expect(notice(0).get('.msg-notice-body').text()).toContain('CI: passing (3/3)')
      expect(w.find('.msg-notice-line').exists()).toBe(false)

      conversationNotices.value = 'compact'
      await nextTick()
      expect(notice(0).get('.msg-notice-line').text()).toBe('PR monitoracme/shop#12— "Save orders — faster"— MERGED')
      expect(notice(0).get('.msg-notice-state').text()).toBe('— MERGED')
      // The number is outside the part a narrow line shortens.
      expect(notice(0).get('.msg-notice-repo').text()).toBe('acme/shop')
      expect(notice(0).get('.msg-notice-pr').attributes('href')).toBe(url)
      expect(notice(3).get('.msg-notice-first a').attributes('href')).toBe(url)
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
      // An agent message shows who wrote and what, not omp's header.
      expect(notice(1).text()).toBe('Agent messageMain: Please rebase.')
      expect(notice(4).text()).toBe('Job outputBackground job bg_2 (npm run dev) is still running. Its output matched /ready/:')
      // Advisor findings and compaction summaries are never folded.
      expect(notice(5).text()).toContain('Tests are next.')
      expect(notice(2).text()).toContain('First finding.')
      expect(notice(2).text()).toContain('Second finding.')

      // A link opens its page, it does not unfold the notice.
      await notice(3).get('a').trigger('click')
      expect(notice(3).find('.msg-notice-body').exists()).toBe(false)
      // Selecting the line's text does not open it; a plain click does.
      document.body.append(w.element)
      window.getSelection()!.selectAllChildren(notice(0).get('.msg-notice-first').element)
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
      window.getSelection()!.removeAllRanges()
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).get('.msg-notice-toggle').attributes('aria-expanded')).toBe('true')
      expect(notice(0).get('.msg-notice-body').text()).toContain('Monitor stopped: PR merged')
      await notice(0).get('.msg-notice-toggle').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)

      // Search reaches the text of a folded notice.
      await w.setProps({ search: true })
      await w.get('.search-bar input').setValue('then run the tests')
      await expect.poll(() => w.get('.search-count').text()).toBe('1/1')
      expect(notice(1).get('.msg-notice-toggle').attributes()).toMatchObject({ 'aria-expanded': 'true', 'aria-label': 'Agent message: Show less' })
      expect(notice(1).get('.msg-notice-toggle').html()).toContain('chevron-up')
      // Show less during a search leaves it folded after.
      await notice(1).get('.msg-notice-toggle').trigger('click')
      await w.get('.search-bar input').setValue('')
      await expect.poll(() => notice(1).get('.msg-notice-toggle').attributes('aria-expanded')).toBe('false')
      expect(notice(1).find('.msg-notice-body').exists()).toBe(false)
    } finally { w.unmount() }
  })

  it('never folds another agent\'s notice: a Gemini warning or error shows whole in Compacted', async () => {
    const idle: Pane = { ...pane, agent: 'gemini', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'notice', name: 'warning', text: 'Quota almost used.\nSwitching to a smaller model.', ts: '2026-01-01T00:00:00Z' },
      { role: 'notice', name: 'error', error: true, text: 'Request failed.\nThe API key is invalid.', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('The API key is invalid.')
      expect(w.find('.chat').text()).toContain('Switching to a smaller model.')
      expect(w.find('.msg-notice-line').exists()).toBe(false)
    } finally { w.unmount() }
  })

  it.each(['omp', 'claude'] as const)('%s: shows a message sent with hc send as a notice, the user\'s quote of one as theirs', async (kind) => {
    const idle: Pane = { ...pane, agent: kind, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const say = (text: string, i: number) => JSON.stringify({ type: kind === 'omp' ? 'message' : 'user', timestamp: `2026-01-01T00:00:0${i}Z`, message: { role: 'user', content: [{ type: 'text', text }] } })
    const photo = '/home/user/.cache/herdr-web/uploads/1700000000000-abcdef.png'
    items = parseLines([
      '<hc from="t7">## Rebase first\n\nThen **run** the tests.</hc>',
      'What is <hc from="t7">this</hc>?',
      `<hc from="host-b/t9">${photo}</hc>`,
    ].map(say).join('\n'), kind)
    items[0]!.sender = { name: 'SHOP-12', role: 'worker' }
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(2)
      const notice = (i: number) => w.findAll('.msg-notice')[i]!
      expect(w.findAll('.msg-user').map(b => b.text())).toEqual(['What is <hc from="t7">this</hc>?'])
      expect(notice(0).get('.msg-notice-from').text()).toBe('SHOP-12 worker:')
      expect(notice(0).get('.msg-notice-first').text()).toBe('Rebase first')
      expect(notice(0).get('.msg-stamp').attributes('title')).toBe(fmtDateTime(items[0]!.ts!))
      expect(notice(0).text()).not.toContain('Then run')
      expect(notice(1).get('.msg-notice-from').text()).toBe('host-b/t9:')
      expect(notice(1).get('.msg-notice-first').text()).toBe('Photo')
      // Its time shows the full date, it does not open the message.
      await notice(0).get('.msg-stamp').trigger('click')
      expect(notice(0).find('.msg-notice-body').exists()).toBe(false)
      await notice(0).get('.msg-notice-line').trigger('click')
      expect(notice(0).get('.msg-notice-body').text()).toContain('Then run the tests.')
      expect(notice(0).get('.msg-notice-from').text()).toBe('SHOP-12 worker')

      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice(0).get('.msg-notice-head').text()).toContain('SHOP-12 worker')
      expect(notice(0).find('.msg-notice-body strong').exists()).toBe(true)
      expect(notice(1).findAll('.msg-atts img')).toHaveLength(1)
    } finally { w.unmount() }
  })

  it('an agent message: its long sender readable in full, leftover hc tags shown alike folded and open', async () => {
    const idle: Pane = { ...pane, id: 'w1:p8', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const from = 'build-server/t42 a very long terminal name for the nightly export job'
    items = [{ role: 'notice', name: 'hc', from, text: 'first</hc>\n<hc from="t2">second `<hc from="t3">`', ts: '2026-01-01T00:00:00Z' }]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(1)
      const notice = () => w.get('.msg-notice')
      expect(notice().get('.msg-notice-from').attributes('title')).toBe(from)
      // The tag as code, as in the open notice (happy-dom's DOMPurify drops the text before it).
      expect(notice().get('.msg-notice-first code').text()).toBe('</hc>')
      await notice().get('.msg-notice-line').trigger('click')
      expect(notice().get('.msg-notice-body').text()).toMatch(/^first<\/hc>\s*<hc from="t2">second <hc from="t3">$/)
      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice().get('.msg-notice-head .msg-notice-from').attributes('title')).toBe(from)
    } finally { w.unmount() }
  })

  it('shows a long agent message whole in Expanded, with Copy and Reply once open', async () => {
    const idle: Pane = { ...pane, id: 'w1:p7', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const text = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n')
    items = [{ role: 'notice', name: 'hc', from: 't7', text, ts: '2026-01-01T00:00:00Z' }]
    const draft = useDraft(idle.id)
    draft.text = ''
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, attachTo: document.body, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(1)
      const notice = () => w.get('.msg-notice')
      expect(notice().find('.msg-reply').exists()).toBe(false)
      await notice().get('.msg-notice-line').trigger('click')
      expect(notice().find('[aria-label="Copy message"]').exists()).toBe(true)
      await notice().get('.msg-reply').trigger('click')
      expect(draft.text).toContain('Line 1')
      // The quote names it, so a tap on it leads back.
      expect(draft.text).toContain(messageId(items[0]!))

      conversationNotices.value = 'expanded'
      await nextTick()
      expect(notice().classes()).not.toContain('long')
      expect(notice().find('.msg-shell-more').exists()).toBe(false)
      expect(notice().find('.msg-reply').exists()).toBe(true)
    } finally { w.unmount(); draft.text = '' }
  })

  it('keeps an agent message\'s full date inside a phone, its time a full touch target', () => {
    // The styles that make it so (the test DOM does no layout).
    const css = readFileSync(resolve(__dirname, '../../app/assets/css/main.css'), 'utf8')
    expect(/^\.msg-notice \.msg-stamp \{([^}]*)\}/m.exec(css)?.[1]).toMatch(/white-space: normal/)
    expect(/^ {2}\.msg-notice \.msg-stamp \{([^}]*)\}/m.exec(css)?.[1]).toMatch(/min-width: 44px; max-width: \d+%; min-height: 44px/)
  })

  it('ends the turn before the new day when another agent\'s message starts it', async () => {
    const idle: Pane = { ...pane, status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'user', text: 'Go', ts: new Date(2026, 0, 1, 23, 50).toISOString() },
      { role: 'assistant', text: 'Done.', ts: new Date(2026, 0, 1, 23, 55).toISOString() },
      { role: 'notice', name: 'hc', from: 't7', text: 'Next', ts: new Date(2026, 0, 2, 0, 5).toISOString() },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] }, global: { stubs: { UTooltip: { template: '<slot />' } } } })
    try {
      await expect.poll(() => w.findAll('.msg-notice')).toHaveLength(1)
      const order = [...w.element.querySelectorAll('.turn-end, .day-sep, .msg-notice')].map(e => e.classList[0])
      expect(order).toEqual(['turn-end', 'day-sep', 'msg-notice'])
    } finally { w.unmount() }
  })

  // Alfred's start: its card notes are joined after the start prompt (pmCoordinator.ts), shown on their own row.
  it('shows the card notes given with the start prompt as a From the card row, outside the collapsed start', async () => {
    herdrState.value = { ok: true, workspaces: [], panes: [pane] }
    items = [{ role: 'user', text: 'Follow "At start" in AGENTS.md.\n\nFrom the card: since your last conversation, on your cards: Applied: Theme', ts: '2026-01-01T00:00:00Z' }]
    const w = await mountSuspended(ChatView, { props: { pane, localQueued: [] } })
    try {
      await expect.poll(() => w.find('[data-testid="card-note"]').exists()).toBe(true)
      expect(w.find('[data-testid="card-note"]').text()).toContain('since your last conversation, on your cards: Applied: Theme')
      expect(w.find('.chat').text()).toContain('Start instructions sent by wherdr')
    } finally { w.unmount() }
  })

  it('keeps an action awaiting approval live without a finished-turn line', async () => {
    herdrState.value = { ok: true, workspaces: [], panes: [pane] }
    items = [
      { role: 'user', text: 'Clean the build folder.', ts: '2026-01-01T00:00:00Z' },
      // Pending omp calls already carry their console view before any tool result.
      { role: 'tool', text: 'rm -rf build', name: 'Bash', ts: '2026-01-01T00:00:01Z', omp: { title: 'Bash', target: 'rm -rf build', intent: 'Removing the build folder' } },
    ]
    const w = await mountSuspended(ChatView, { props: { pane, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Clean the build folder.')
      const message = w.find('.msg-user .msg-fold')
      expect(message.element.textContent).toBe('Clean the build folder.')
      expect(message.isVisible()).toBe(true)
      expect(w.find('.tools.omp-console.live').isVisible()).toBe(true)
      expect(w.find('.tools.omp-console').attributes('data-agent')).toBe('omp')
      expect(w.find('.tools.omp-console .omp-console-title').text()).toBe('omp')
      expect(w.find('.omp-console .omp-tool-cmd').text()).toBe('rm -rf build')
      expect(w.findAll('.turn-end')).toHaveLength(0)
    } finally { w.unmount() }
  })

  it('keeps a folded omp tool image outside the hidden calls and opens its viewer', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'tool', text: '', ts: '2026-01-01T00:00:00Z', ref: 'image-line', images: 1, omp: { title: 'Read', target: 'login.png' } },
      ...['ls', 'git status', 'npm test'].map((target, i): ChatItem => ({ role: 'tool', text: '', ts: `2026-01-01T00:00:0${i + 1}Z`, omp: { title: 'Bash', target, out: 'ok' } })),
      { role: 'assistant', text: 'The login button is clipped.', ts: '2026-01-01T00:00:04Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('The login button is clipped.')
      const consoleBlock = w.find('.omp-console')
      expect(consoleBlock.find('.omp-console-more').isVisible()).toBe(true)
      expect(consoleBlock.findAll('.omp-tool')).toHaveLength(3)
      expect(consoleBlock.text()).not.toContain('read login.png')
      const thumbs = consoleBlock.findAll('.tool-thumbs .msg-img')
      expect(thumbs).toHaveLength(1)
      const src = thumbs[0]!.attributes('src')!
      expect(src).toMatch(/^\/api\/chat\/image\?pane=/)
      await thumbs[0]!.trigger('click')
      expect(lightboxSrc.value).toBe(src)
      expect(lightboxSet.value).toEqual([src])
    } finally { w.unmount() }
  })
  it('opens the full output of a local "/" command from its one-line summary', async () => {
    const idle = { ...pane, agent: 'claude' as const, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'cmd', text: '/context → claude-opus · 45k/200k tokens (22%)', ts: '2026-01-01T00:00:00Z', out: 'Context Usage\nclaude-opus · 45k/200k tokens (22%)\nSystem prompt: 3k tokens\nMessages: 40k tokens' },
      { role: 'cmd', text: '/cost → Total cost: $0.12', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: idle, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('/cost → Total cost: $0.12')
      // Nothing more to say: a plain line, not a button.
      expect(w.findAll('div.msg-system').map(x => x.text())).toContain('/cost → Total cost: $0.12')
      const line = w.find('.msg-cmd button.msg-system')
      expect(line.text()).toContain('/context')
      expect(line.attributes('aria-expanded')).toBe('false')
      expect(w.find('.msg-cmd pre').exists()).toBe(false)
      await line.trigger('click')
      expect(line.attributes('aria-expanded')).toBe('true')
      expect(w.find('.msg-cmd pre').text()).toBe('Context Usage\nclaude-opus · 45k/200k tokens (22%)\nSystem prompt: 3k tokens\nMessages: 40k tokens')
      await line.trigger('click')
      expect(w.find('.msg-cmd pre').exists()).toBe(false)
    } finally { w.unmount() }
  })
  it('keeps a scheduled prompt folded while rendering its Markdown on demand', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    items = [
      { role: 'notice', name: 'scheduled', text: '**Check deployment**', ts: '2026-01-01T00:00:00Z' },
      { role: 'assistant', text: 'Deployment is green.', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Deployment is green.')
      const notice = w.find('.msg-notice.scheduled')
      expect(notice.classes()).toContain('long')
      expect(notice.classes()).not.toContain('open')
      expect(notice.find('.msg-notice-body strong').text()).toBe('Check deployment')
      expect(w.findAll('.msg-user-wrap')).toHaveLength(0)
      const toggle = notice.find('button.msg-shell-more')
      expect(toggle.attributes('aria-expanded')).toBe('false')
      await toggle.trigger('click')
      expect(toggle.attributes('aria-expanded')).toBe('true')
      expect(notice.classes()).toContain('open')
    } finally { w.unmount() }
  })

  it('shows omp errors between the check-ins and actions, each once, in plain text', async () => {
    const idle = { ...pane, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    // The conversation as the server reads it from omp's session file.
    items = parseLines(ompErrors, 'omp', 0, '/home/user')
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.findAll('.msg-error').length).toBe(4)
      const errors = w.findAll('.msg-error')
      expect(errors.map(e => e.find('.msg-notice-head').text())).toEqual(['Error', 'Error', 'Error', 'Error'])
      const texts = errors.map(e => e.find('.msg-error-text').text())
      expect(texts[0]).toContain('You have reached your specified API usage limits.')
      expect(texts[1]).toContain('rate_limit_error')
      expect(texts[2]).toBe('Retry budget exhausted after 2 retries: Anthropic stream stalled while waiting for the next event')
      expect(texts[3]).toContain('Your credit balance is too low to access the Anthropic API.')
      // Raw provider JSON stays as written (no Markdown).
      expect(errors[0]!.find('.msg-error-text').element.textContent).toMatch(/^400 \{"type":"error"/)
      // Check-ins and actions are still there, around the errors.
      expect(w.findAll('.msg-user')).toHaveLength(5)
      expect(w.find('.omp-console .omp-tool-cmd').text()).toBe('tools/tasks.sh list')
      expect(w.find('.msg-ai').text()).toContain('Checking the board.')
      expect(w.findAll('.msg-system').map(s => s.text())).toEqual(expect.arrayContaining(['Retried after an error', 'Interrupted']))
      // Order: each error right after the check-in that hit it.
      const order = [...w.find('.chat').element.querySelectorAll('.msg-user, .msg-error')].map(el => el.classList.contains('msg-error') ? 'E' : 'A')
      expect(order.join('')).toBe('AEAEAEAAE')
    } finally { w.unmount() }
  })

  it('shows the time under agent replies, with the day for an earlier one', async () => {
    const idle = { ...pane, agent: 'claude' as const, status: 'idle' as const }
    herdrState.value = { ok: true, workspaces: [], panes: [idle] }
    const y = new Date()
    y.setDate(y.getDate() - 1)
    y.setHours(21, 39, 0, 0)
    const now = new Date().toISOString()
    items = [
      { role: 'user', text: 'Is the build green?', ts: y.toISOString() },
      { role: 'assistant', text: 'Checking.', ts: y.toISOString() },
      { role: 'assistant', text: 'Yes, all green.', ts: y.toISOString() },
      { role: 'user', text: 'Ship it.', ts: now },
      { role: 'assistant', text: 'Shipped.', ts: now },
    ]
    const w = await mountSuspended(ChatView, {
      props: { pane: idle, localQueued: [] },
      global: { stubs: { UTooltip: { template: '<slot />' } } },
    })
    try {
      await expect.poll(() => w.find('.chat').text()).toContain('Shipped.')
      // A reply mid-turn: its time in its action row, with the day.
      const mid = w.find('.msg-actions .msg-stamp')
      expect(mid.text()).toBe(`Yesterday ${fmtTime(y.toISOString())}`)
      expect(mid.attributes('title')).toBe(fmtDateTime(y.toISOString()))
      // The last reply: its time on the end-of-turn line; tapped, the full date.
      const last = w.findAll('.turn-end .msg-stamp').at(-1)!
      expect(last.text()).toBe(fmtTime(now))
      await last.trigger('click')
      expect(last.text()).toBe(fmtDateTime(now))
    } finally { w.unmount() }
  })

  it('labels pi action consoles pi with data-agent="pi" while keeping omp', async () => {
    const piPane: Pane = { ...pane, id: 'w1:pi1', agent: 'pi', status: 'idle' }
    herdrState.value = { ok: true, workspaces: [], panes: [piPane] }
    items = [
      { role: 'tool', text: '', ts: '2026-01-01T00:00:00Z', omp: { title: 'read', target: 'hello.txt', out: 'ok' } },
      { role: 'assistant', text: 'Read hello.txt.', ts: '2026-01-01T00:00:01Z' },
    ]
    const w = await mountSuspended(ChatView, { props: { pane: piPane, localQueued: [] } })
    try {
      await expect.poll(() => w.find('.tools.omp-console .omp-console-title').text()).toBe('pi')
      expect(w.find('.tools.omp-console').attributes('data-agent')).toBe('pi')
      expect(w.find('.omp-console .omp-tool-cmd').text()).toContain('hello.txt')
    } finally { w.unmount() }
  })
})
