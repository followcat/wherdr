// Event-driven reactive store for backlot/1 and backlot-catalog/1 documents.
// Performs zero reads when disabled, caches ETags cleanly on 304, and uses
// zero polling timers.
import { computed, ref, shallowRef, watch, type Ref, type WatchStopHandle } from 'vue'
import {
  parseBacklotCatDoc,
  parseBacklotDoc,
  type BacklotCatalog,
  type BacklotSummary,
} from '../../shared/backlot'
import type { BacklotDocEvent, BacklotHostAdapter } from './adapter'

export interface BacklotStoreTarget {
  machine?: string
  session?: string
}

export interface BacklotTargetDocEntry {
  machine: string
  session?: string
  summary: BacklotSummary | null
  summaryEtag: string | null
  catalog: BacklotCatalog | null
  catalogEtag: string | null
  unavailable: boolean
  updatedAt: number | null
}

export interface BacklotStudioSheetTarget {
  machine: string
  session?: string
  studioId: string
  design?: boolean
}

export interface BacklotStoreOptions {
  enabled?: Ref<boolean>
  session?: Ref<string | undefined>
  machine?: Ref<string>
  includeCatalog?: boolean
}

function targetKey(target?: BacklotStoreTarget): string {
  const m = target?.machine ?? ''
  const s = target?.session
  return `${m}\0${s === undefined ? '__default__' : s}`
}

function emptyEntry(machine: string, session: string | undefined): BacklotTargetDocEntry {
  return {
    machine,
    ...(session !== undefined ? { session } : {}),
    summary: null,
    summaryEtag: null,
    catalog: null,
    catalogEtag: null,
    unavailable: false,
    updatedAt: null,
  }
}

export function createBacklotStore(adapter: BacklotHostAdapter, options: BacklotStoreOptions = {}) {
  const enabled = options.enabled ?? ref(true)
  const session = options.session ?? ref<string | undefined>(undefined)
  const machine = options.machine ?? ref('')
  const includeCatalogDefault = options.includeCatalog ?? false

  const docsByTarget = shallowRef<Record<string, BacklotTargetDocEntry>>({})
  const loading = ref(false)
  const lastError = ref<string | null>(null)

  // Disjoint UI sheet signals shared across T7 (pill/Call Sheet) and T8 (Studio Sheet).
  const callSheetOpen = ref(false)
  const callSheetBucket = ref<string | null>(null)
  const studioSheetTarget = shallowRef<BacklotStudioSheetTarget | null>(null)

  const started = ref(false)
  let offDoc: (() => void) | null = null
  const watchStops: WatchStopHandle[] = []
  const inFlight = new Map<string, Promise<void>>()
  const pendingRefresh = new Set<string>()

  const defaultTarget = (): BacklotStoreTarget => ({
    machine: machine.value,
    ...(session.value !== undefined ? { session: session.value } : {}),
  })

  const currentEntry = computed(() => docsByTarget.value[targetKey(defaultTarget())] ?? null)
  const summary = computed<BacklotSummary | null>(() => currentEntry.value?.summary ?? null)
  const catalog = computed<BacklotCatalog | null>(() => currentEntry.value?.catalog ?? null)
  const active = computed(() => started.value && enabled.value)

  function patchEntry(key: string, next: BacklotTargetDocEntry) {
    docsByTarget.value = { ...docsByTarget.value, [key]: next }
  }

  async function refreshDoc(
    name: 'backlot' | 'backlot-cat',
    target: BacklotStoreTarget,
  ): Promise<void> {
    if (!enabled.value) return
    const key = targetKey(target)
    const flightKey = `${name}\0${key}`
    const running = inFlight.get(flightKey)
    if (running) {
      pendingRefresh.add(flightKey)
      return running
    }

    const task = (async () => {
      do {
        pendingRefresh.delete(flightKey)
        if (!enabled.value) return
        const prev = docsByTarget.value[key] ?? emptyEntry(target.machine ?? '', target.session)
        const prevEtag = name === 'backlot' ? prev.summaryEtag : prev.catalogEtag
        const res = await adapter.readDoc(name, {
          ...(target.machine ? { machine: target.machine } : {}),
          ...(target.session !== undefined ? { session: target.session } : {}),
          ...(prevEtag ? { etag: prevEtag } : {}),
        })
        if (!enabled.value) return
        if (res.status === 304) continue

        const latest = docsByTarget.value[key] ?? prev
        if (res.status === 404) {
          patchEntry(key, {
            ...latest,
            ...(name === 'backlot'
              ? { summary: null, summaryEtag: null, unavailable: true }
              : { catalog: null, catalogEtag: null }),
          })
          continue
        }

        if (name === 'backlot') {
          const parsed = parseBacklotDoc(res.value)
          patchEntry(key, {
            ...latest,
            summary: parsed,
            summaryEtag: res.etag,
            unavailable: parsed === null,
            updatedAt: Date.now(),
          })
        }
        else {
          const parsed = parseBacklotCatDoc(res.value)
          patchEntry(key, {
            ...latest,
            catalog: parsed,
            catalogEtag: res.etag,
            updatedAt: Date.now(),
          })
        }
      } while (pendingRefresh.has(flightKey) && enabled.value)
    })()

    inFlight.set(flightKey, task)
    try { await task }
    finally {
      pendingRefresh.delete(flightKey)
      inFlight.delete(flightKey)
    }
  }

  async function refresh(
    target: BacklotStoreTarget = defaultTarget(),
    opts: { includeCatalog?: boolean } = {},
  ): Promise<void> {
    if (!enabled.value) return
    loading.value = true
    lastError.value = null
    try {
      await refreshDoc('backlot', target)
      if (opts.includeCatalog ?? includeCatalogDefault) {
        await refreshDoc('backlot-cat', target)
      }
    }
    catch (err) {
      lastError.value = err instanceof Error ? err.message : String(err)
    }
    finally {
      loading.value = false
    }
  }

  async function wake(): Promise<void> {
    if (!enabled.value) return
    await refresh(defaultTarget())
  }

  function handleDocEvent(ev: BacklotDocEvent): void {
    if (!enabled.value) return
    if (ev.name !== 'backlot' && ev.name !== 'backlot-cat') return
    if (session.value !== undefined && ev.session !== undefined && ev.session !== session.value) return
    const target: BacklotStoreTarget = {
      machine: ev.machine ?? machine.value,
      ...(session.value !== undefined ? { session: session.value } : {}),
    }
    void refreshDoc(ev.name, target).catch((err) => {
      lastError.value = err instanceof Error ? err.message : String(err)
    })
  }

  function attachDocListener(): void {
    if (offDoc || !enabled.value || !started.value) return
    offDoc = adapter.onDoc(handleDocEvent)
  }

  function detachDocListener(): void {
    if (!offDoc) return
    offDoc()
    offDoc = null
  }

  async function start(): Promise<void> {
    if (started.value) return
    started.value = true

    watchStops.push(watch(enabled, (isOn) => {
      if (!started.value) return
      if (isOn) {
        attachDocListener()
        void refresh()
      }
      else {
        detachDocListener()
        pendingRefresh.clear()
      }
    }))

    watchStops.push(watch([session, machine], () => {
      if (started.value && enabled.value) void refresh()
    }))

    if (enabled.value) {
      attachDocListener()
      await refresh()
    }
  }

  function stop(): void {
    started.value = false
    detachDocListener()
    pendingRefresh.clear()
    while (watchStops.length) watchStops.pop()?.()
  }

  function openCallSheet(bucket: string | null = null): void {
    callSheetBucket.value = bucket
    callSheetOpen.value = true
  }

  function closeCallSheet(): void {
    callSheetOpen.value = false
  }

  function openStudioSheet(target: BacklotStudioSheetTarget): void {
    studioSheetTarget.value = target
  }

  function closeStudioSheet(): void {
    studioSheetTarget.value = null
  }

  return {
    enabled,
    session,
    machine,
    active,
    loading,
    lastError,
    docsByTarget,
    summary,
    catalog,
    callSheetOpen,
    callSheetBucket,
    studioSheetTarget,
    start,
    stop,
    refresh,
    wake,
    openCallSheet,
    closeCallSheet,
    openStudioSheet,
    closeStudioSheet,
  }
}
