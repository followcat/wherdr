// Reactive registry for modal/drawer sheets opened by client plugins.
import { ref } from 'vue'

export interface PluginSheetControl {
  close: () => void
}

export interface HostSheetMountRequest {
  title: string
  wide?: boolean
  screen?: boolean
  mount: (el: HTMLElement, ctl: PluginSheetControl) => () => void
  onClose?: () => void
}

export interface ActivePluginSheet {
  readonly id: number
  readonly title: string
  readonly wide: boolean
  readonly screen: boolean
  mount: (el: HTMLElement) => void
  unmount: () => void
  close: () => void
}

export function createPluginSheetRegistry() {
  const active = ref<ActivePluginSheet | null>(null)
  let nextId = 0

  interface EntryRecord {
    readonly id: number
    closed: boolean
    mountedEl: HTMLElement | null
    unmountFn?: () => void
    onCloseFn?: () => void
    readonly sheet: ActivePluginSheet
  }

  let currentRecord: EntryRecord | null = null

  function finishRecord(rec: EntryRecord) {
    if (rec.closed) return
    rec.closed = true
    rec.mountedEl = null
    if (currentRecord?.id === rec.id) currentRecord = null
    if (active.value?.id === rec.id) active.value = null
    const unmount = rec.unmountFn
    rec.unmountFn = undefined
    const onClose = rec.onCloseFn
    rec.onCloseFn = undefined
    if (unmount) {
      try { unmount() } catch { /* a failing teardown changes nothing */ }
    }
    if (onClose) {
      try { onClose() } catch { /* a failing close callback changes nothing */ }
    }
  }

  function closeAll() {
    let steps = 0
    while (currentRecord && steps++ < 8) finishRecord(currentRecord)
  }

  function open(req: HostSheetMountRequest): () => void {
    const id = ++nextId
    closeAll()

    const rec: EntryRecord = {
      id,
      closed: false,
      mountedEl: null,
      onCloseFn: req.onClose,
      sheet: {
        id,
        title: req.title,
        wide: Boolean(req.wide),
        screen: Boolean(req.screen),
        mount(el: HTMLElement) {
          if (rec.closed || rec.mountedEl === el || currentRecord?.id !== id) return
          rec.mountedEl = el
          const fn = req.mount(el, { close: () => finishRecord(rec) })
          // Run cleanup right away if mount closed or replaced the sheet synchronously.
          if (rec.closed || currentRecord?.id !== id) {
            try { fn() } catch { /* a failing teardown changes nothing */ }
            return
          }
          rec.unmountFn = fn
        },
        unmount() {
          finishRecord(rec)
        },
        close: () => finishRecord(rec),
      },
    }

    currentRecord = rec
    active.value = rec.sheet
    return () => finishRecord(rec)
  }

  return {
    active,
    open,
    closeActive: closeAll,
  }
}

export const pluginSheets = createPluginSheetRegistry()

export function resetPluginSheets() {
  pluginSheets.closeActive()
}
