// A swipe slides only the region of the tabs row above where it starts: under
// the machine row, everything (.home-content); under the project row, only what
// is under it (.project-panes), the counters above it stay still.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, ref } from 'vue'
import { useHomeSwipe } from '~/composables/useHomeSwipe'

// Laid-out rows: the machine row ends at y 50, the project row at y 200.
const bottoms: Record<string, number> = { 'machine-bar': 50, 'project-bar': 200 }
const row = (testid: string) => h('div', { 'data-testid': testid }, [h('div', { class: 'machine-bar' }, [
  h('button', { class: 'machine-bar-item' }), h('button', { class: 'machine-bar-item' }), h('i', { class: 'machine-bar-indicator' }),
])])
let pickMachine = (_id: string) => {}

const Harness = defineComponent({
  setup() {
    const root = ref<HTMLElement | null>(null)
    const pick = { machine: ref('a'), project: ref('x') }
    pickMachine = (id) => { pick.machine.value = id }
    useHomeSwipe(root, [
      { testid: 'machine-bar', region: '.home-content', ids: () => ['a', 'b'], current: () => pick.machine.value, commit: id => { pick.machine.value = id } },
      { testid: 'project-bar', region: '.project-panes', ids: () => ['x', 'y'], current: () => pick.project.value, commit: id => { pick.project.value = id } },
    ])
    return () => h('section', { ref: root, id: 'home' }, [
      row('machine-bar'),
      // A new machine tab mounts a new panel, as HomeView's keyed Transition does.
      h('div', { class: 'home-content' }, [h('div', { key: pick.machine.value, class: 'scroll home-pane' }, [
        h('div', { class: 'stats' }),
        row('project-bar'),
        h('div', { class: 'project-panes' }, [h('div', { class: 'home-pane' })]),
      ])]),
    ])
  },
})

function touch(el: Element, type: string, x: number, y: number) {
  el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [{ clientX: x, clientY: y } as Touch] }))
}

afterEach(() => vi.restoreAllMocks())

describe('home swipe region', () => {
  it('slides what is under the row the swipe starts below, nothing above it', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { bottom: bottoms[this.dataset.testid ?? ''] ?? 0 } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.isConnected ? 390 : 0 })
    const w = await mountSuspended(Harness, { attachTo: document.body })
    const content = w.get('.home-content').element, projects = w.get('.project-panes').element
    const swipe = (y: number) => { touch(content, 'touchstart', 200, y); touch(content, 'touchmove', 120, y + 2) }

    swipe(300)
    expect(projects.classList.contains('home-dragging')).toBe(true)
    expect(content.classList.contains('home-dragging')).toBe(false)
    touch(content, 'touchend', 120, 302)
    expect(projects.classList.contains('home-dragging')).toBe(false)

    swipe(120)
    expect(content.classList.contains('home-dragging')).toBe(true)
    expect(projects.classList.contains('home-dragging')).toBe(false)
    touch(content, 'touchend', 120, 122)
    w.unmount()
  })

  it('keeps placing the tab indicators after a project swipe and a new machine panel', async () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { bottom: bottoms[this.dataset.testid ?? ''] ?? 0 } as DOMRect
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.isConnected ? 390 : 0 })
    const w = await mountSuspended(Harness, { attachTo: document.body })
    const content = w.get('.home-content').element
    // A project swipe that does not commit, then a tap on another machine tab.
    touch(content, 'touchstart', 200, 300); touch(content, 'touchmove', 180, 302); touch(content, 'touchend', 180, 302)
    pickMachine('b')
    await nextTick(); await nextTick()
    const indicators = w.findAll('.machine-bar-indicator').map(i => (i.element as HTMLElement).style)
    expect(indicators.map(s => s.transform)).toEqual(['translateX(0px)', 'translateX(0px)'])
    expect(indicators.map(s => s.width)).toEqual(['0px', '0px'])
    w.unmount()
  })
})
