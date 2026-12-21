import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { installViewport, kbOpen } from '~/composables/useViewport'

// iOS can bring a web app back from the background, or close its keyboard,
// without firing a visualViewport resize: the page kept the keyboard's size
// (kbOpen, body.kb) and the composer's own resume handler skips while kbOpen.
// A return to the page and a field losing the focus re-read the viewport, at
// once and again once iOS has caught up.
describe('viewport resync on resume', () => {
  const vp = Object.assign(new EventTarget(), { height: 1000, offsetTop: 0 })

  beforeAll(() => {
    vi.stubGlobal('visualViewport', vp)
    vi.stubGlobal('screen', { width: 820, height: 1180 })
    vi.stubGlobal('innerWidth', 744)
    vi.stubGlobal('innerHeight', 1000)
    installViewport()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  const openKeyboard = () => {
    vp.height = 600
    vp.dispatchEvent(new Event('resize'))
    expect(kbOpen.value).toBe(true)
    expect(document.body.classList.contains('kb')).toBe(true)
  }

  it('a return to the page drops a keyboard that closed without a resize', () => {
    openKeyboard()
    vp.height = 1000 // iOS restored the height, no resize event
    document.dispatchEvent(new Event('visibilitychange'))
    expect(kbOpen.value).toBe(false)
    expect(document.body.classList.contains('kb')).toBe(false)
  })

  it('pageshow re-reads the viewport again after iOS caught up', () => {
    vi.useFakeTimers()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    openKeyboard()
    window.dispatchEvent(new Event('pageshow'))
    expect(kbOpen.value).toBe(true) // the viewport has not caught up yet
    vp.height = 1000 // updated late
    vi.advanceTimersByTime(400)
    expect(kbOpen.value).toBe(false)
  })

  it('a field losing the focus closes a keyboard whose viewport is stale', () => {
    vi.useFakeTimers()
    const input = document.createElement('textarea')
    document.body.append(input)
    input.focus()
    openKeyboard()
    // The keyboard went away but the viewport still reports its old height.
    input.blur()
    vi.advanceTimersByTime(20) // the next frame
    expect(kbOpen.value).toBe(false)
    expect(document.body.classList.contains('kb')).toBe(false)
  })

  it('a resume keeps the keyboard open while a field holds the focus', () => {
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    openKeyboard()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(kbOpen.value).toBe(true)
  })
})
