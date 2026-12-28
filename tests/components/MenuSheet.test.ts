// WHR-862: the phone's action sheet reads as a list of full-width rows: a
// block per separator, a group's label above its block, notes between blocks,
// a chevron on an item that opens another place. WHR-865: no Cancel row, the
// header's close cross closes it, even on a menu without a title.
import { expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MenuSheet from '~/components/MenuSheet.vue'
import { menuState, openMenu } from '~/composables/useUi'

it('renders each item kind as rows in blocks, and the cross closes', async () => {
  const rename = vi.fn()
  const w = await mountSuspended(MenuSheet, { attachTo: document.body })
  openMenu([
    { label: 'Open the board', icon: 'i-lucide-kanban', nav: true, run: () => {} },
    { label: 'Rename…', icon: 'i-lucide-pencil', desc: 'its name in place', run: rename },
    { kind: 'separator' },
    { kind: 'group', label: 'Commands' },
    { kind: 'command', cmd: '/compact', desc: 'Compact the conversation' },
    { kind: 'note', label: 'Only while it runs.' },
    { label: 'Stop', icon: 'i-lucide-square', danger: true },
    { label: 'Off', disabled: true },
  ], 'Agent', { text: 'ABC', color: 'blue' })
  await vi.waitFor(() => expect(document.querySelector('.menu.rows')).toBeTruthy())
  const menu = document.querySelector('.menu.rows')!

  const blocks = [...menu.querySelectorAll('.menu-block')]
  expect(blocks.map(b => b.querySelectorAll('.menu-list > button').length)).toEqual([2, 1, 2])
  expect(blocks[1]!.querySelector('.menu-group')?.textContent).toBe('Commands')
  expect(blocks[1]!.querySelector('.cmd')?.textContent).toBe('/compact')
  expect(menu.querySelector('.menu-note')?.textContent).toBe('Only while it runs.')
  const [board, renameRow] = [...blocks[0]!.querySelectorAll('button')]
  expect(board!.querySelector('.menu-chev')).toBeTruthy()
  expect(renameRow!.querySelector('.menu-chev')).toBeFalsy()
  expect(renameRow!.querySelector('.menu-sub')?.textContent).toBe('its name in place')
  expect(blocks[2]!.querySelector('button.danger')?.textContent).toContain('Stop')
  expect((blocks[2]!.querySelectorAll('button')[1] as HTMLButtonElement).disabled).toBe(true)
  expect(document.querySelector('.hw-sheet-lead [data-testid="project-badge"]')?.textContent).toBe('ABC')

  ;(renameRow as HTMLElement).click()
  expect(rename).toHaveBeenCalled()
  expect(menuState.open).toBe(false)

  openMenu([{ label: 'Rename…', run: rename }])
  await vi.waitFor(() => expect(document.querySelector('.menu.rows')).toBeTruthy())
  expect(document.querySelector('.hw-sheet-lead')).toBeFalsy()
  expect(document.querySelector('[data-testid="sheet-title"]')).toBeFalsy()
  expect([...document.querySelectorAll('.hw-sheet button')].some(b => b.textContent?.trim() === 'Cancel')).toBe(false)
  ;(document.querySelector('.hw-sheet-head [data-slot="close"]') as HTMLElement).click()
  expect(menuState.open).toBe(false)
  expect(rename).toHaveBeenCalledTimes(1)
  w.unmount()
})
