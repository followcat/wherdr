import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { BacklotCatalog, BacklotReqDoc, BacklotResDoc, BacklotSummary } from '../../shared/backlot'
import { fixture, startCore } from './core'

const SHOTS_DIR = process.env.WHERDR_SHOTS_DIR || ''

async function maybeShot(page: Page, name: string) {
  if (!SHOTS_DIR) return
  await mkdir(SHOTS_DIR, { recursive: true })
  await page.screenshot({ path: join(SHOTS_DIR, name) })
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement
    const sheet = document.querySelector('.hw-sheet')
    const sheetBody = sheet?.querySelector('[data-slot="body"]')
    return {
      doc: doc.scrollWidth - doc.clientWidth,
      sheet: sheet ? sheet.scrollWidth - sheet.clientWidth : 0,
      sheetBody: sheetBody ? sheetBody.scrollWidth - sheetBody.clientWidth : 0,
    }
  })
  expect(overflow.doc, `${label}: document overflow`).toBeLessThanOrEqual(0)
  expect(overflow.sheet, `${label}: sheet overflow`).toBeLessThanOrEqual(0)
  expect(overflow.sheetBody, `${label}: sheet body overflow`).toBeLessThanOrEqual(0)
}

const sampleCatalog: BacklotCatalog = {
  schema: 'backlot-catalog/1',
  updated_ms: 1_700_000_000_000,
  backlot_version: '0.6.28',
  runners: [
    { runner: 'claude', status: 'available', models: ['sonnet', 'opus'], efforts: ['high', 'medium'] },
    { runner: 'codex', status: 'available', models: ['gpt-5', 'gpt-5-mini'], efforts: ['high', 'medium', 'low'] },
  ],
  hollywood_cfg: { configured: true, runner: 'claude', model: 'sonnet', effort: 'high' },
}

const blockingSummary: BacklotSummary = {
  schema: 'backlot/1',
  updated_ms: 1_700_000_000_000,
  backlot_version: '0.6.28',
  hollywood: {
    state: 'blocked',
    work: 'blocked',
    attention_user: true,
    runner: 'claude',
    model: 'sonnet',
    effort: 'high',
    headline: 'Approve acme-shop delivery card',
    doing: 'Waiting for sign-off on acme-shop',
    cards: [{ id: 'c1', studio: 'acme-shop', action: 'deliver', why: 'All checks passed on host-a' }],
    exchange: [
      ...Array.from({ length: 9 }, (_, i) => ({
        seq: i + 1,
        kind: 'report' as const,
        from: 'hollywood',
        text: `Studio status note ${i + 1}`,
      })),
      { seq: 10, kind: 'ask' as const, from: 'hollywood', text: 'Deliver acme-shop now?' },
    ],
  },
  studios: [
    {
      id: 'acme-shop',
      title: 'Acme Shop',
      state: 'ready',
      attention: null,
      ready_to_finish: true,
      tasks_done: 3,
      tasks_total: 3,
      next: 'Deliver branch',
      error: null,
      roles: [
        {
          role: 'actor',
          name: 'alice',
          status: 'blocked',
          working: false,
          attention: 'Confirm overwrite of config?',
          attention_user: true,
          attention_seq: 1,
          asks: 'Should we expose health on port 4000?',
          failed: null,
          terminal: 'host-a/t1',
        },
      ],
    },
  ],
}

const workingSummary: BacklotSummary = {
  schema: 'backlot/1',
  updated_ms: 1_700_000_000_000,
  backlot_version: '0.6.28',
  hollywood: {
    state: 'working',
    work: 'working',
    runner: 'claude',
    model: 'sonnet',
    effort: 'high',
    headline: 'Monitoring acme-api build',
    doing: 'Running verification checks',
    cards: [{ id: 'c2', studio: 'acme-api', action: 'finish', why: 'Ready to deliver' }],
    exchange: [
      { seq: 1, kind: 'report', from: 'hollywood', text: 'Started integration checks for acme-api' },
    ],
  },
  studios: [
    {
      id: 'acme-api',
      title: 'Acme API',
      state: 'working',
      attention: null,
      ready_to_finish: true,
      tasks_done: 2,
      tasks_total: 3,
      next: 'Finish API tests',
      error: null,
      roles: [
        {
          role: 'actor',
          name: 'alice',
          status: 'working',
          working: true,
          attention: null,
          asks: 'Keep default timeout?',
          failed: null,
          terminal: 'host-a/t1',
        },
      ],
    },
  ],
}

test('backlot E2E: Header LOT pill (blocked), Call Sheet workflow, Tell Hollywood & responsive layouts', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('pageerror', err => consoleErrors.push(err.message))

  const baseTerminal = fixture.inventory.terminals[0]!
  const terminals = [
    { ...baseTerminal, address: 'host-a/t1', name: 'alice', template: 'claude', labels: { 'backlot.studio': 'acme-shop', 'backlot.role': 'actor' }, status: { state: 'blocked', app: 'claude' } },
    { ...baseTerminal, address: 'host-a/t2', name: 'hollywood', template: 'claude', labels: { 'backlot.role': 'hollywood' }, status: { state: 'idle', app: 'claude' } },
    { ...baseTerminal, address: 'host-a/t3', name: 'backlot-server', template: 'shell', labels: { 'backlot.role': 'server' }, status: { state: 'idle', app: 'shell' } },
  ]

  let reqVersion = 0
  let currentReq: BacklotReqDoc | null = null
  let resVersion = 0
  let currentRes: BacklotResDoc | null = null

  const core = await startCore((call) => {
    if (call.method === 'terminal.list') {
      return { ...fixture.inventory, terminals }
    }
    if (call.method === 'doc.get') {
      const name = String(call.params?.name ?? '')
      if (name === 'backlot') return { value: blockingSummary, version: 1 }
      if (name === 'backlot-cat') return { value: sampleCatalog, version: 1 }
      if (name === 'plugin.backlot.req') return { value: currentReq, version: reqVersion }
      if (name === 'plugin.backlot.res') return { value: currentRes, version: resVersion }
      return { value: null, version: 1 }
    }
    if (call.method === 'doc.set') {
      const name = String(call.params?.name ?? '')
      if (name === 'plugin.backlot.req') {
        const value = call.params?.value as BacklotReqDoc
        reqVersion += 1
        currentReq = value
        resVersion += 1
        currentRes = {
          schema: 'backlot-res/1',
          acks: (value?.queue ?? []).map(item => ({
            req_id: item.req_id,
            ts_ms: Date.now(),
            ok: true,
            result: {},
          })),
        }
        return { version: reqVersion }
      }
      return { version: 1 }
    }
    return undefined
  })

  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await core.open(page, '/')

    const pill = page.getByTestId('backlot-header-pill')
    await expect(pill).toBeVisible()
    await expect(pill).toHaveClass(/\bblocked\b/)

    const headerGeometry = await page.evaluate(() => {
      const pillEl = document.querySelector('[data-testid="backlot-header-pill"]')!
      const headerEl = pillEl.closest('.home-title-row, .agent-top, .head, .home-head')
      const pr = pillEl.getBoundingClientRect()
      const hr = headerEl?.getBoundingClientRect() ?? null
      const actions = headerEl?.closest('header')?.getBoundingClientRect() ?? hr
      return {
        pillHeight: pr.height,
        pillRight: pr.right,
        headerHeight: hr?.height ?? 0,
        headerRight: actions?.right ?? 0,
      }
    })
    expect(headerGeometry.headerHeight).toBeLessThanOrEqual(48)
    expect(headerGeometry.pillHeight).toBeGreaterThanOrEqual(24)
    expect(headerGeometry.pillRight).toBeLessThanOrEqual(headerGeometry.headerRight + 1)
    await assertNoHorizontalOverflow(page, 'phone home blocked')
    await maybeShot(page, 'lot-pill-blocked-390.png')

    // Open BacklotCallSheet on phone (390x844).
    await pill.getByTestId('backlot-lot-pill').click()
    const sheet = page.getByTestId('backlot-call-sheet')
    await expect(sheet).toBeVisible()

    const kinds = await page.locator('[data-waiting-kind]').evaluateAll(els => els.map(el => el.getAttribute('data-waiting-kind')))
    expect(kinds).toEqual(['role-prompt', 'hollywood-blocked', 'role-ask', 'card', 'studio-ready'])

    const btnLabels = await sheet.locator('button').evaluateAll(btns => btns.map(b => b.textContent?.trim().toLowerCase() ?? ''))
    expect(btnLabels).not.toContain('allow')
    expect(btnLabels).not.toContain('deny')
    expect(btnLabels).not.toContain('approve')

    await assertNoHorizontalOverflow(page, 'phone call sheet')
    await maybeShot(page, 'call-sheet-390.png')

    // Desktop layout (1440x900) for BacklotCallSheet.
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(sheet).toBeVisible()
    await assertNoHorizontalOverflow(page, 'desktop call sheet')
    await maybeShot(page, 'call-sheet-1440.png')

    // Tell Hollywood + Card Apply roundtrip through plugin.backlot.req.
    const tellInput = page.locator('[data-testid="backlot-tell-hollywood-input"] input, input[data-testid="backlot-tell-hollywood-input"]').first()
    await tellInput.fill('Ship acme-shop today')
    await page.getByTestId('backlot-tell-hollywood-send').click()
    await expect.poll(() => currentReq?.queue.some(item => item.action.kind === 'tell-hollywood')).toBe(true)

    await sheet.getByTestId('backlot-card-apply').first().click()
    await expect.poll(() => currentReq?.queue.some(item => item.action.kind === 'card-apply' && item.action.id === 'c1')).toBe(true)

    // Close Call Sheet and inspect desktop header pill in the #home sidebar.
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    const desktopHeader = await page.evaluate(() => {
      const pillEl = document.querySelector('[data-testid="backlot-header-pill"]')!
      const row = pillEl.closest('.home-title-row')!
      const home = pillEl.closest('#home')!
      const pr = pillEl.getBoundingClientRect()
      const rr = row.getBoundingClientRect()
      const hr = home.getBoundingClientRect()
      const actionRights = Array.from(row.querySelectorAll('.home-actions button, .home-actions a')).map(el => el.getBoundingClientRect().right)
      return {
        rowHeight: rr.height,
        pillRight: pr.right,
        homeRight: hr.right,
        maxActionRight: Math.max(...actionRights, pr.right),
        bucketVisible: Array.from(pillEl.querySelectorAll('.bl-pill-bucket')).some(el => getComputedStyle(el).display !== 'none'),
      }
    })
    expect(desktopHeader.rowHeight).toBeLessThanOrEqual(48)
    expect(desktopHeader.maxActionRight).toBeLessThanOrEqual(desktopHeader.homeRight + 1)
    expect(desktopHeader.bucketVisible).toBe(false)
    await assertNoHorizontalOverflow(page, 'desktop home blocked')
    await maybeShot(page, 'lot-pill-blocked-1440.png')
    expect(consoleErrors).toEqual([])
  }
  finally {
    await core.stop()
  }
})

test('backlot E2E: non-blocking Header LOT pill, stopped-server state, and Settings Backlot toggle', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('pageerror', err => consoleErrors.push(err.message))

  const baseTerminal = fixture.inventory.terminals[0]!
  const terminals = [
    { ...baseTerminal, address: 'host-a/t1', name: 'alice', template: 'claude', labels: { 'backlot.studio': 'acme-api', 'backlot.role': 'actor' }, status: { state: 'working', app: 'claude' } },
  ]

  const core = await startCore((call) => {
    if (call.method === 'terminal.list') {
      return { ...fixture.inventory, terminals }
    }
    if (call.method === 'doc.get') {
      const name = String(call.params?.name ?? '')
      if (name === 'backlot') return { value: workingSummary, version: 1 }
      if (name === 'backlot-cat') return { value: sampleCatalog, version: 1 }
      return { value: null, version: 1 }
    }
    return undefined
  })

  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await core.open(page, '/')

    const pill = page.getByTestId('backlot-header-pill')
    await expect(pill).toBeVisible()
    await expect(pill).not.toHaveClass(/\bblocked\b/)
    await assertNoHorizontalOverflow(page, 'phone home working')
    await maybeShot(page, 'lot-pill-working-390.png')

    // Stopped-server banner shows inside Call Sheet when no daemon pane is live.
    await pill.getByTestId('backlot-lot-pill').click()
    await expect(page.getByTestId('backlot-stopped-banner')).toBeVisible()
    await maybeShot(page, 'call-sheet-stopped-390.png')
    await page.keyboard.press('Escape')

    // Settings > Backlot on phone and desktop.
    await core.open(page, '/#/settings?section=backlot')
    const settingsRoot = page.locator('[data-wherdr="settings-backlot"]')
    await expect(settingsRoot).toBeVisible()
    await expect(page.getByTestId('backlot-settings-session')).toBeVisible()
    await assertNoHorizontalOverflow(page, 'phone settings backlot')
    await maybeShot(page, 'settings-backlot-390.png')

    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(settingsRoot).toBeVisible()
    await assertNoHorizontalOverflow(page, 'desktop settings backlot')
    await maybeShot(page, 'settings-backlot-1440.png')

    // Toggling off disables Backlot and unmounts the header LOT pill.
    await page.getByTestId('backlot-settings-switch').click()
    await expect(page.getByTestId('backlot-settings-session')).toHaveCount(0)
    await core.open(page, '/')
    await expect(page.getByTestId('backlot-header-pill')).toHaveCount(0)
    expect(consoleErrors).toEqual([])
  }
  finally {
    await core.stop()
  }
})
