import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fixture, startCore } from './core'

// Ask in a new agent (docs/conversation.md): a passage selected in a reply offers
// Reply | New agent; New agent opens the New agent sheet in quote mode (title, the
// quote drawn by the mirror, the caret under it) and Launch starts the source's
// program beside it with the quote typed as its first message. The phone then
// shows the new conversation (browser Back returns to the source), a computer the
// tab with both panes. The selection, the overlay's focus and caret, the real
// /api/agents → terminal.run → terminal.send chain and the routing only exist in a
// browser; the sheet's program, folder and prompt variants are in
// tests/components/NewAgentSheet.test.ts.
const PASSAGE = 'Rate limiting is per IP, but it should be per project instead.'
const HOME = '/home/user'
const CWD = `${HOME}/demo`
const FILE = `${HOME}/.local/share/devin/cli/transcripts/devin-quote.json`
const transcript = Buffer.from(JSON.stringify({ schema_version: 'ATIF-v1.7', session_id: 'devin-quote', steps: [{ step_id: 1, source: 'agent', message: PASSAGE }] }))
const idle = readFileSync(new URL('../fixtures/devin-idle-edits.txt', import.meta.url), 'utf8')
const labels = { 'herdr.space': 'sp1', 'herdr.tab': 'tbA' }
const source = { ...fixture.inventory.terminals[0]!, address: 'host-a/t8', name: 'api-review', template: 'devin', cwd: CWD, argv: ['devin', '-r', 'devin-quote'], status: { state: 'idle', app: 'devin' }, labels }

// A fake core where terminal.run adds a Devin that is idle at once.
async function fakeCore() {
  const created: (typeof source)[] = []
  const sent: string[] = []
  const core = await startCore((call) => {
    const p = call.params || {}
    const term = [source, ...created].find(t => t.address === p.terminal)
    switch (call.method) {
      case 'terminal.list': return { ...fixture.inventory, terminals: [source, ...created] }
      case 'terminal.run': {
        const t = { ...source, address: 'host-a/t9', name: 'quote-agent', argv: ['devin'], labels: { ...labels, ...p.labels } }
        created.push(t)
        return { address: t.address }
      }
      case 'terminal.get': return term ? { state: 'live', pid: 42424242, argv: term.argv, status: term.status } : undefined
      // Both show a real idle Devin's screen (its field ready, no picker).
      case 'terminal.read': return term ? { text: idle } : undefined
      case 'terminal.send': sent.push(String(p.text)); return {}
      case 'terminal.label': return {}
      case 'terminal.keys': return { status: null, turn: 0 }
      case 'doc.get': return { value: p.on ? null : { spaces: [{ id: 'sp1', name: 'Demo', folder: CWD, tabs: [{ id: 'tbA', name: 'Main' }] }] }, version: 1 }
      case 'machine.exec': {
        const argv = p.argv as string[]
        const script = argv[2] || ''
        const out = script === 'printf %s "$HOME"' ? HOME
          : script.includes('command -v') ? 'devin\n'
          : argv.includes(FILE) ? (script.includes('tail -c')
            ? transcript.subarray(Number(argv[5]) - 1, Number(argv[5]) - 1 + Number(argv[6])).toString()
            : `${transcript.length} 1767225601.000000000 1 regular file\n`)
          : ''
        return { code: 0, stdout: Buffer.from(out).toString('base64'), stderr: '' }
      }
    }
    return undefined
  })
  return { core, created, sent }
}

// The source conversation, then the passage selected as a finger or a mouse leaves it.
async function selectPassage(page: Page, core: Awaited<ReturnType<typeof startCore>>, mouse: boolean) {
  await core.open(page)
  await page.getByRole('button', { name: /api-review/ }).first().click()
  const toChat = page.getByRole('button', { name: 'Conversation', exact: true })
  if (await toChat.count() && await toChat.getAttribute('aria-pressed') === 'false') await toChat.click()
  const text = page.locator('.msg-ai .md p', { hasText: PASSAGE })
  await expect(text).toBeVisible()
  if (mouse) {
    const box = (await text.boundingBox())!
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
  } else {
    await text.evaluate((p) => {
      const r = document.createRange()
      r.setStart(p.firstChild!, 0)
      r.setEnd(p.firstChild!, 30)
      getSelection()!.removeAllRanges()
      getSelection()!.addRange(r)
    })
  }
  await expect(page.locator('.sel-reply button')).toHaveText([/reply/i, /new agent/i])
  return page.url()
}

// The sheet in quote mode, then Launch: the first message typed into the new Devin.
async function askAndLaunch(page: Page, tap: boolean, sent: string[]) {
  const pick = page.getByTestId('sel-new-agent')
  if (tap) await pick.tap()
  else await pick.click()
  await expect(page.getByRole('dialog')).toContainText('Ask in a new agent')
  await expect(page.locator('.sel-reply')).toHaveCount(0)
  expect(await page.evaluate(() => getSelection()?.isCollapsed ?? true)).toBe(true)
  const field = page.locator('#newPrompt')
  const quote = await field.inputValue()
  // The reference, the selected words whole as a "> " line, an empty line for the question.
  expect(quote).toMatch(/^↳ Quote point (\S+ )?~[0-9a-z]{3} : (Rate limiting is per IP[^\n]*) —\n> \2\n\n$/)
  await expect(page.locator('.qm-q')).toHaveCount(1)
  await expect(page.locator('[data-kind="devin"]')).toHaveClass(/\bon\b/)
  // The caret under the quote, in the field.
  expect(await field.evaluate((ta: HTMLTextAreaElement) => document.activeElement === ta && ta.selectionStart === ta.value.length)).toBe(true)
  await page.locator('.launch-btn').click()
  await expect.poll(() => sent).toEqual([quote.trim()])
}

test('ask in a new agent on the phone: its conversation opens, Back returns', async ({ page }) => {
  const { core, created, sent } = await fakeCore()
  try {
    const from = await selectPassage(page, core, false)
    await askAndLaunch(page, true, sent)
    expect(created[0]!.labels['herdr.tab']).toBe('tbA')
    await expect(page).toHaveURL(/#\/a\/[^?]+$/)
    expect(page.url()).not.toBe(from)
    await expect(page.locator('.agent-top')).toContainText('quote-agent')
    await expect(page.locator('.interactive-terminal')).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(from)
    await expect(page.locator('.agent-top')).toContainText('api-review')
  } finally {
    await core.stop()
  }
})

test('ask in a new agent on a computer: split to the right in the source\'s tab', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block' })
  const page = await context.newPage()
  const { core, created, sent } = await fakeCore()
  try {
    await selectPassage(page, core, true)
    await askAndLaunch(page, false, sent)
    expect(created[0]!.labels['herdr.tab']).toBe('tbA')
    await expect(page).toHaveURL(/#\/t\/[^?]+\?pane=/)
    await expect(page.locator('.agent-top')).toHaveCount(2)
    const x = async (name: string) => (await page.locator('.agent-top', { hasText: name }).boundingBox())!.x
    expect(await x('quote-agent')).toBeGreaterThan(await x('api-review'))
  } finally {
    await core.stop()
    await context.close()
  }
})
