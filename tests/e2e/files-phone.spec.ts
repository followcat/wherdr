import { test, expect } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fixture, startCore } from './core'

// Files view on the phone (390 px): a 77-character file name with no break
// never widens the tree, so every size stays on screen. Only a browser lays out
// the grid, so this cannot be a component test.
const LONG = `${'a-long-file-name-without-any-break-'.repeat(3).slice(0, 74)}.md`

test('files view: a long file name keeps the sizes on a phone screen', async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), 'files-e2e-'))
  await mkdir(join(folder, 'docs'))
  await writeFile(join(folder, 'docs', LONG), '# Long\n')
  await writeFile(join(folder, 'README.md'), '# Demo\n')
  // A terminal of the local core: its folder is read on this computer.
  // Its own root, even when the temporary folder lies in a Git checkout.
  process.env.GIT_CEILING_DIRECTORIES = dirname(folder)
  const terminal = { ...fixture.inventory.terminals[0]!, address: 't7', cwd: folder }
  const core = await startCore(call => call.method === 'terminal.list' ? { ...fixture.inventory, terminals: [terminal] } : undefined)
  try {
    await core.open(page)
    await page.getByRole('button', { name: /review-agent/ }).first().click()
    await page.getByRole('button', { name: 'Options', exact: true }).click()
    await page.getByText('Browse files', { exact: true }).click()
    await page.locator('.tree-row', { hasText: 'docs' }).click()
    await expect(page.locator('.tree-row', { hasText: LONG })).toBeVisible()
    const width = page.viewportSize()!.width
    const edges = await page.evaluate(() => ({
      tree: document.querySelector('.files-tree')!.getBoundingClientRect().right,
      sizes: [...document.querySelectorAll('.files-tree .change-status')].map(e => e.getBoundingClientRect().right),
    }))
    expect(edges.tree).toBeLessThanOrEqual(width)
    expect(edges.sizes).toHaveLength(2)
    for (const right of edges.sizes) expect(right).toBeLessThanOrEqual(width)
  } finally {
    await core.stop()
    await rm(folder, { recursive: true, force: true })
  }
})
