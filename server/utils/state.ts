// Agent state on herdr-core: core's documents read into a HerdrState, enriched
// (on-screen questions, previews) and broadcast on every change. One
// events.subscribe connection drives the polls (see startCoreEvents).
import fs from 'node:fs'
import path from 'node:path'
import type { ChatItem, ChatResponse, HerdrState, ModelInfo, Pane } from '../../shared/types'
import { coordinatorTarget, type NotificationEvent } from '../../shared/notificationRules'
import { hasTranscript } from '../../shared/agentKind'
import { isBacklotDaemonTerminal } from '../../shared/backlotDaemon'
import { type CoreAlertKind } from './coreAlerts'
import { createCorePool, registerPoolRuntime, resolveConfiguredSockets, type CoreEntry } from './corePool'
import { scanHcSessionSockets } from './hcSessions'
import { notificationAllowed } from './notificationRules'
import { DATA_DIR, HOME, NOTIFY_SETTLE_MS, POLL_MS, log } from './env'
import { HerdrError, sleep } from './herdr'
import { deliveredMemory } from './delivered'
import { ownSends } from './agentMessages'
import { takeBackInterrupted } from './interruptRestore'
import { uploadNames } from '../../shared/queuedMatch'
import { startingState } from '../../shared/stateReady'
import { createStateFrames } from '../../shared/stateFrames'
import { type TranscriptPane } from './transcripts'
import { type CoreTranscripts, createCoreTranscripts } from './coreTranscripts'
import { createMultiCodexDaemonHistory } from './codexDaemon'
import { createCodexDaemonRpc } from './codexDaemonRpc'
import { createCorePreviews } from './corePreview'
import { createCoreAgyTitles } from './coreAgyTitles'
import { stripEnvCommandTitle } from '../../shared/paneTitle'
import { coreScreens } from './coreScreenDeps'
import { paneTag } from '../../shared/alertAbout'
import { agentNotificationTitle, pushSend } from './push'
import { scanBacklotPush } from './backlotPush'
import { localMachine, localMachineLabel, machineOfPane } from './machines'
import { createCodexStatus, dirWritable } from './codexStatus'
import { runLocal, setCodexKnownWeek } from './quotas'
import { pmStore } from './pmStore'
import { asksNotTold, finishOf, holdFinish, userWroteTo, type Finish } from './pmFinish'
import { projectCoordinatorName } from '../../shared/pm/project'
import { HeldCancelledError, createHeld, heldFile, readyForHeld } from './coreHeld'
import { writeFileAtomic } from './atomicWrite'
import { resumeAtReset } from './resumeAtReset'
import { coreInputDeps, coreSend, isSending } from './coreInput'
import { devinCards } from './devinCards'
import { createModelCtl, createModelRefresh, type ModelRefreshOpts } from './modelctl'
import { createCoreModelCtl } from './coreModelctl'
import { chatOut } from './chatOut'
import { coreFilesMachine } from './coreFilesMachine'
import { createShellFs } from './fsx'
import { onSubmittingChange } from './submitting'
import { createPaneModels } from './paneModels'
import { loadSettings, onSettingsChange } from './settings'
import type { CoreEvent } from '../../shared/coreEvents'

const fsp = fs.promises
let discoveredSockets: string[] = []
const configuredSockets = () => resolveConfiguredSockets({
  primary: process.env.HC_SOCKET,
  envSockets: process.env.HC_SOCKETS,
  settingsSockets: discoveredSockets,
})
const hcCall = <T>(method: string, params: object, timeout: number) => coreCall<T>(process.env.HC_SOCKET || '', method, params, timeout)

const coreTranscriptsMap = new Map<string, CoreTranscripts>()
const corePreviewsMap = new Map<string, ReturnType<typeof createCorePreviews>>()
const coreAgyTitlesMap = new Map<string, ReturnType<typeof createCoreAgyTitles>>()
const coreModelCtlMap = new Map<string, ReturnType<typeof createCoreModelCtl>>()
const entryPollTimers = new Map<string, { last: number; timer: ReturnType<typeof setTimeout> | null }>()
const entryPollGates = new Map<string, ReturnType<typeof corePollGate>>()
const enrichingStates = new Map<string, HerdrState>()
const lastCoreStatuses = new Map<string, string | null | undefined>()

function transcriptsForEntry(entry: CoreEntry): CoreTranscripts {
  let tr = coreTranscriptsMap.get(entry.endpoint)
  if (!tr) {
    tr = createCoreTranscripts({
      call: (method, params, timeout) => entry.call(method, params, timeout),
      pane: id => enrichingStates.get(entry.endpoint)?.panes.find(p => p.id === id) ?? findPane(id),
      localHome: HOME,
      codexHistory: createMultiCodexDaemonHistory({
        defaultHome: process.env.CODEX_HOME || path.join(HOME, '.codex'),
        createRpc: createCodexDaemonRpc,
      }),
    })
    coreTranscriptsMap.set(entry.endpoint, tr)
  }
  return tr
}

function coreTranscriptsOf(paneOrId?: string | { id: string }): CoreTranscripts {
  const entry = paneOrId ? coreForPane(typeof paneOrId === 'string' ? paneOrId : paneOrId.id) : corePool.primary()
  if (!entry) throw new HerdrError('bad_pane', 'Pane not found')
  return transcriptsForEntry(entry)
}

const corePreviewsFor = (entry: CoreEntry) => {
  let previews = corePreviewsMap.get(entry.endpoint)
  if (!previews) {
    previews = createCorePreviews({
      reply: p => transcriptsForEntry(entry).latestReply(p),
      read: async address => (await entry.call<{ text?: string }>('terminal.read', { terminal: address }, 4000)).text || '',
      viewed: isViewed,
      wake: () => gateForEntry(entry).schedule(),
    })
    corePreviewsMap.set(entry.endpoint, previews)
  }
  return previews
}

const coreAgyTitlesFor = (entry: CoreEntry) => {
  let titles = coreAgyTitlesMap.get(entry.endpoint)
  if (!titles) {
    titles = createCoreAgyTitles({
      resolve: p => transcriptsForEntry(entry).title(p),
      wake: () => gateForEntry(entry).schedule(),
    })
    coreAgyTitlesMap.set(entry.endpoint, titles)
  }
  return titles
}

// Backlot push is event-driven: one priming scan when enabled, then only core
// `doc` events for the `backlot` document. Explicit off reads nothing.
let backlotPushEnabled = false
let backlotSettingsSeq = 0
async function refreshBacklotPushGate() {
  const seq = ++backlotSettingsSeq
  if (stopped) return
  const settings = await loadSettings().catch(() => null)
  if (stopped || seq !== backlotSettingsSeq) return
  backlotPushEnabled = settings ? settings.backlotEnabled !== '0' : false
  if (backlotPushEnabled) void scanBacklotPush(corePool.entries(), Date.now(), true).catch(e => log('backlot notification:', e instanceof Error ? e.message : e))
}

function watchBacklotSettings() {
  void refreshBacklotPushGate()
  return onSettingsChange((changed) => {
    if ('backlotEnabled' in changed) void refreshBacklotPushGate()
  })
}
function handleCoreEvent(entry: CoreEntry, event: CoreEvent) {
  if (event.type !== 'doc') return
  const data: Record<string, unknown> = event.data && typeof event.data === 'object' ? event.data as Record<string, unknown> : {}
  const name = typeof data.name === 'string' ? data.name : ''
  const version = typeof data.version === 'number' && Number.isSafeInteger(data.version) && data.version >= 0 ? data.version : null
  if (!name || version === null) return
  const machine = typeof (event as CoreEvent & { machine?: unknown }).machine === 'string' ? (event as CoreEvent & { machine?: string }).machine! : ''
  const msg = JSON.stringify({ type: 'doc', session: entry.sessionKey, machine, name, version })
  for (const c of eventClients.values()) {
    try { c.send(msg) }
    catch { /* client gone */ }
  }
  if (name === 'backlot' && backlotPushEnabled) {
    queueMicrotask(() => {
      if (backlotPushEnabled) void scanBacklotPush(corePool.entries(), Date.now(), true).catch(e => log('backlot notification:', e instanceof Error ? e.message : e))
    })
  }
}

export const corePool = createCorePool({
  ...configuredSockets(),
  hostLabel: localMachineLabel,
  settleMs: NOTIFY_SETTLE_MS,
  enrich: enrichEntryState,
  onAlert: (entry, machineKey, address, kind, since) => { notifyCorePane(entry, machineKey, address, kind, since).catch(e => log('notification:', e.message)) },
  onEvent: (entry, event) => { handleCoreEvent(entry, event) },
  onChange: (entry, what) => {
    if (what === 'snapshot' && backlotPushEnabled) {
      queueMicrotask(() => {
        if (backlotPushEnabled) void scanBacklotPush(corePool.entries(), Date.now(), true).catch(e => log('backlot notification:', e instanceof Error ? e.message : e))
      })
    }
    gateForEntry(entry).schedule()
  },
  onStatus: (entry) => { gateForEntry(entry).schedule() },
})

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])

const ensurePoolSynced = () => {
  const cfg = configuredSockets()
  const entries = corePool.entries()
  const currentPrimary = corePool.primary()?.endpoint || ''
  const currentExtra = entries.filter(e => !e.primary).map(e => e.endpoint)
  if (currentPrimary !== cfg.primary || !sameList(currentExtra, cfg.extra)) syncPoolConfig(cfg)
}

function syncPoolConfig(cfg = configuredSockets()) {
  corePool.reconfigure(cfg)
  const active = new Set(corePool.entries().map(e => e.endpoint))
  for (const ep of coreTranscriptsMap.keys()) if (!active.has(ep)) coreTranscriptsMap.delete(ep)
  for (const ep of corePreviewsMap.keys()) if (!active.has(ep)) corePreviewsMap.delete(ep)
  for (const ep of coreAgyTitlesMap.keys()) if (!active.has(ep)) coreAgyTitlesMap.delete(ep)
  for (const ep of coreModelCtlMap.keys()) if (!active.has(ep)) coreModelCtlMap.delete(ep)
  for (const [ep, gate] of entryPollGates) if (!active.has(ep)) { gate.cancel(); entryPollGates.delete(ep) }
  for (const [ep, t] of entryPollTimers) if (!active.has(ep)) { if (t.timer) clearTimeout(t.timer); entryPollTimers.delete(ep) }
  if (!stopped) {
    for (const e of corePool.entries()) startEntryLoop(e)
  }
}

export const corePrimary = () => { ensurePoolSynced(); return corePool.primary() }
export const coreForPane = (paneId: unknown) => { ensurePoolSynced(); return corePool.forPane(paneId) }
export const coreForMachine = (machineKey: unknown) => { ensurePoolSynced(); return corePool.forMachine(machineKey) }

export const transcripts = {
  chat: (p: TranscriptPane, o: Parameters<CoreTranscripts['chat']>[1] = {}) => coreTranscriptsOf(p).chat(p, o),
  preview: (p: TranscriptPane) => coreTranscriptsOf(p).preview(p),
  image: (p: TranscriptPane, file: string | null, ref: string | null, i: number) => coreTranscriptsOf(p).image(p, file, ref, i),
  model: (p: TranscriptPane, o?: Parameters<CoreTranscripts['model']>[1]) => coreTranscriptsOf(p).model(p, o),
  jobs: (p: TranscriptPane) => coreTranscriptsOf(p).jobs(p),
  openJobs: (p: TranscriptPane, since: number) => coreTranscriptsOf(p).openJobs(p, since),
  ompSession: (p: TranscriptPane) => coreTranscriptsOf(p).ompSession(p),
  opencodeModels: (p: TranscriptPane) => coreTranscriptsOf(p).opencodeModels(p),
  opencodePatchModel: (p: TranscriptPane, model: { id: string, providerID: string, variant?: string }) => coreTranscriptsOf(p).opencodePatchModel(p, model),
  locate: (p: TranscriptPane) => coreTranscriptsOf(p).locate(p),
  pendingTool: (p: TranscriptPane) => coreTranscriptsOf(p).pendingTool(p),
  pendingAsk: (p: TranscriptPane) => coreTranscriptsOf(p).pendingAsk(p),
  pendingClaudeQuestions: (p: TranscriptPane) => coreTranscriptsOf(p).pendingClaudeQuestions(p),
  search: (p: TranscriptPane, query: string, deadline: number) => coreTranscriptsOf(p).search(p, query, deadline),
  current: (p: TranscriptPane, r: ChatResponse) => coreTranscriptsOf(p).current(p, r),
  live: (p: TranscriptPane, r: ChatResponse) => coreTranscriptsOf(p).live(p, r),
  forget: (id: string) => { for (const tr of coreTranscriptsMap.values()) tr.forget(id) },
}

// ---------------------------------------------------------------- model pill
// The model shown next to the status (StatusPill): the transcript's, or the
// screen's when it is newer — merge in modelctl.ts, screen reads fed by
// coreScreen's `noted`. The poll below refreshes it; a change re-broadcasts.
let modelCtlInstance: ReturnType<typeof createModelCtl> | null = null
export function modelCtl() {
  return modelCtlInstance ||= createModelCtl({
    transcript: (p, o) => transcripts.model(p, o),
    // ~/.codex/config.toml on the agent's machine (remote: machine.exec fs).
    codexConfig: async (p) => {
      try {
        const m = await coreFilesMachine(p.machine || '')
        const f = m.local || !m.exec ? m.fs : createShellFs(m.exec)
        return await f.readFile(path.posix.join(m.home, '.codex/config.toml'))
      } catch { return null }
    },
    machineKey: p => state.machines?.find(m => m.key === (p.machine || ''))?.baseKey ?? p.machine ?? '',
  })
}
export const currentModel = (p: Pane, historyModel?: ModelInfo | null, opts?: ModelRefreshOpts) => modelCtl().currentModel(p, historyModel, opts)

// The drive side of the picker (coreModelctl): terminal.* through the pane's session call,
// lists cached through modelCtl().noteList (`${machine}|${agent}`).
export function coreModelCtlFor(paneId?: unknown): ReturnType<typeof createCoreModelCtl> | null {
  const entry = paneId ? coreForPane(paneId) : corePrimary()
  if (!entry) return null
  let ctl = coreModelCtlMap.get(entry.endpoint)
  if (!ctl) {
    ctl = createCoreModelCtl({
      call: (method, params, timeout) => entry.call(method, params, timeout),
      pane: id => findPane(id),
      machine: p => coreFilesMachine(p.machine || ''),
      execLocal: (script, home, timeoutMs) => runLocal(script, home, timeoutMs),
      transcript: p => transcripts.model(p),
      currentModel: p => modelCtl().currentModel(p),
      opencodeModels: p => transcripts.opencodeModels(p),
      opencodePatchModel: (p, model) => transcripts.opencodePatchModel(p, model),
      noteList: (p, agent, list) => modelCtl().noteList(p, agent, list),
      noteOverride: (id, info) => modelCtl().noteOverride(id, info),
      noteObservedEffort: (id, label, effort) => modelCtl().noteObservedEffort(id, label, effort),
      noteScreenEffort: (id, effort) => modelCtl().noteScreenEffort(id, effort),
      refresh: () => { setTimeout(() => { void pollEntry(entry) }, 100) },
    })
    coreModelCtlMap.set(entry.endpoint, ctl)
  }
  return ctl
}
export function coreModelCtl(paneId?: unknown) {
  const ctl = coreModelCtlFor(paneId)
  if (!ctl) throw new HerdrError('bad_pane', 'Pane not found')
  return ctl
}
export const modelControlBusy = (paneId: string) => coreModelCtlFor(paneId)?.modelControlBusy(paneId) ?? false
export const noteModelScreen = (p: Pane, text: string) => {
  modelCtl().noteScreen(p.id, p.agent, text)
  coreModelCtlFor(p.id)?.noteRead(p, text)
}

// The poll-side cache of currentModel's answers (dedup, staleness, p.model
// assignment): createModelRefresh in modelctl.ts.
let modelRefreshInstance: ReturnType<typeof createModelRefresh> | null = null
const modelRefresh = () => modelRefreshInstance ||= createModelRefresh({
  currentModel: (p, o) => currentModel(p, undefined, o),
  viewed: isViewed,
  // Change seen outside a poll (choice from the phone): broadcast again.
  changed: () => wakeCorePoll(),
})
export function refreshModel(p: Pane) { modelRefresh().refresh(p) }

// ---------------------------------------------------------------- clients
// What each device is looking at (no notification for the agent shown on screen),
// its kind and when the user last used it (`ui open` goes to that one).
// `visible`: on screen, focused and recently used (the notification lease).
// `shown`: only on screen, which is what the screen poll's pace follows.
export interface EventClient { send: (data: string) => void, pane: string | null, visible: boolean, shown?: boolean, device?: 'phone' | 'computer', activeAt?: number }
export const eventClients = new Map<string, EventClient>()

let state: HerdrState = startingState()
// The whole state for a client that connects, then only what changed (shared/stateFrames.ts).
const frames = createStateFrames(state)
export const getStateJson = () => frames.full()
export const getState = () => state
export const findPane = (id: string | null | undefined) => {
  if (!id) return undefined
  return state.panes.find(p => p.id === id) ?? corePool.findPane(id)
}

function broadcastState(frame: string) {
  for (const c of eventClients.values()) {
    try { c.send(frame) }
    catch { /* client gone */ }
  }
}

// The server is stopping (a restart for an update): open pages keep what they
// show until it is back, instead of switching to their offline look.
export function announceRestart() {
  const msg = JSON.stringify({ type: 'restarting' })
  for (const c of eventClients.values()) {
    try { c.send(msg) }
    catch { /* client gone */ }
  }
}

export function isViewed(paneId: string) {
  for (const v of eventClients.values()) if (v.pane === paneId && v.visible) return true
  return false
}
// On someone's screen, used or not: a conversation (or its terminal window)
// watched without touching it is still read at the viewed pace.
export function isShown(paneId: string) {
  for (const v of eventClients.values()) if (v.pane === paneId && (v.visible || v.shown)) return true
  return false
}

// ---------------------------------------------------------------- Codex weekly window
// Latest Codex weekly window per machine, kept across restarts (quotas.ts).
const CODEX_WEEK_FILE = path.join(DATA_DIR, 'codex-week.json')
let codexWeekWrite: Promise<unknown> = Promise.resolve()
const codexStatus = createCodexStatus({
  machineOf: (id) => {
    const p = findPane(id)
    const info = p ? state.machines?.find(x => x.key === (p.machine ?? '')) : undefined
    if (info?.local) {
      return {
        key: info.baseKey ?? info.key, label: info.label, local: true, home: localMachine.home, fs: localMachine.fs,
        online: info.status === 'online', exec: null,
      }
    }
    const m = machineOfPane(id)
    if (!m || !m.home) return null
    const exec = m.exec
    return {
      key: m.info().baseKey || m.key, label: m.label, local: m.local, home: m.home, fs: m.fs,
      online: m.local || m.status === 'online',
      exec: exec ? (script, input, timeoutMs) => exec(script, [], { input, timeoutMs }) : null,
    }
  },
  // Codex screens are not read on core: the weekly window comes from its conversation.
  readScreen: () => Promise.reject(new Error('no screen on core')),
  rolloutOf: async p => (await transcripts.locate(p))?.file || null,
  agentPid: async () => null,
  runLocal,
  writable: dirWritable,
  onChange: () => { void poll() },
  log,
  loadWeeks: () => {
    try { return JSON.parse(fs.readFileSync(CODEX_WEEK_FILE, 'utf8')) } catch { return null }
  },
  saveWeeks: (weeks) => {
    const text = JSON.stringify(weeks) + '\n'
    // One write at a time, in order: the last one wins.
    codexWeekWrite = codexWeekWrite
      .then(() => writeFileAtomic(CODEX_WEEK_FILE, text))
      .catch(() => {})
  },
})
setCodexKnownWeek((key, rolled) => codexStatus.knownWeek(key, state.panes, rolled))

// ---------------------------------------------------------------- taken back
// Messages taken back after a Stop (see interruptRestore.ts): hidden from the
// conversation, by text and time, until Claude's transcript drops them itself
// (next message written as their sibling).
const takenBack = new Map<string, { text: string, ts: string | null }[]>()
let takenBackSeq = 0
export const takenBackOf = (paneId: string) => ({ hidden: takenBack.get(paneId) || [], seq: takenBackSeq })
export function takeBack(paneId: string, item: { text: string, ts?: string | null, images?: number }): { text: string, lost: number } {
  takenBackSeq++
  takenBack.set(paneId, [...takenBackOf(paneId).hidden, { text: item.text, ts: item.ts || null }].slice(-20))
  setTimeout(poll, 50)
  // Photos Claude does not give back with the text are lost (it keeps no copy of them).
  return { text: item.text, lost: Math.max(0, (item.images || 0) - uploadNames(item.text).length) }
}

// After an interrupt: the prompt Claude put back into its field, taken out of
// it (see interruptRestore.ts). The transcript is looked for again: a brand new
// Claude's first message may be the only thing in it, and only just written.
export function takeBackFromClaude(p: Pane, io: { screen: () => Promise<string>, keys: (keys: string[]) => Promise<void> }): Promise<ChatItem | null> {
  return takeBackInterrupted({
    screen: io.screen,
    keys: io.keys,
    chat: async () => ownSends((await transcripts.chat(p, { fresh: true })).items || [], p.coreAddress ? deliveredMemory().to([p.coreAddress]) : []),
    sleep,
    pending: () => [],
  }).catch(() => null)
}

// ---------------------------------------------------------------- held messages
// Sent while Codex installs or updates itself, or queued as a Pi follow-up while
// Pi is working: typed once ready (coreHeld.ts), kept on disk across restarts.
// With the app's id (delivered.ts): typed once, listed as delivered. Checked
// as a repeat when held (prompt.post.ts), never again when typed: the user chose.
export const heldMessages: ReturnType<typeof createHeld> = createHeld((p, q, hooks) => coreSend(
  coreInputDeps(p.id, heldMessages),
  { pane_id: p.id, text: q.text, client_id: q.id, force: true },
  {
    held: q,
    typed: () => userWroteTo(pmStore(), p.coreAddress),
    beforeType: async () => {
      await hooks?.beforeType()
      const latest = findPane(p.id)
      if (!latest || latest.coreAddress !== p.coreAddress || latest.agent !== p.agent || !readyForHeld(latest)) {
        throw new HeldCancelledError()
      }
    },
    onPaste: hooks?.onPaste,
  },
), Date.now, heldFile(path.join(DATA_DIR, 'held.json')), async p => (await (coreForPane(p.id)?.call ?? hcCall)<{ foreground?: { pid?: number } | null }>('terminal.get', { terminal: p.coreAddress }, 3000))?.foreground?.pid)

// OpenCode panes' model (paneModels.ts); modelctl imports this file, so it is loaded on use.
const paneModels = createPaneModels({ read: p => import('./modelctl').then(m => m.currentModel(p)), changed: () => wakeCorePoll() })

// ---------------------------------------------------------------- poll
async function enrichEntryState(entry: CoreEntry, es: HerdrState) {
  enrichingStates.set(entry.endpoint, es)
  try {
    for (const p of es.panes) lastCoreStatuses.set(p.id, p.status)
    await coreScreens(entry).enrich(es.panes).catch(() => {})
    void transcriptsForEntry(entry).observe(es.panes)
    corePreviewsFor(entry).apply(es.panes)
    coreAgyTitlesFor(entry).apply(es)
    const ctl = coreModelCtlMap.get(entry.endpoint)
    for (const p of es.panes) {
      // The model picker's own menu may still be the screen: that mark is not
      // a foreign prompt (ModelPicker's why reads it).
      p.menuLeftOpen = ctl?.menuLeftOpen(p.id) || undefined
      if (!hasTranscript(p.agent)) continue
      modelRefresh().apply(p)
    }
  } finally {
    enrichingStates.delete(entry.endpoint)
  }
}

async function pollEntry(entry: CoreEntry, publish = true) {
  const tracker = entryPollTimers.get(entry.endpoint)
  if (tracker) tracker.last = Date.now()
  await entry.poll()
  if (publish) publishMergedState()
}

function publishMergedState() {
  const next = corePool.state()
  // enrichEntryState already enriched screens per entry before publishMergedState runs.
  if (next.ok !== false) {
    heldMessages.apply(next.panes)
    const returned = heldMessages.returned(next.panes)
    if (returned.length) next.returned = returned
  }
  // The app's messages typed there lately: their "Not sent" records go (delivered.ts).
  for (const p of next.panes) {
    const ids = p.coreAddress ? deliveredMemory().ids(p.coreAddress) : []
    if (ids.length) p.delivered = ids
    const pasted = p.coreAddress ? deliveredMemory().pasted(p.coreAddress, isSending) : []
    if (pasted.length) p.unconfirmed = pasted
  }
  resumeAtReset().apply(next.panes)
  paneModels.apply(next.panes)
  // A task's question or permission gone from its agent leaves Tasks to review without the engine's pass (pmMechanic.ts).
  if (next.ok !== false) { const panes = next.panes.filter(reachable); void import('./pmMechanic').then(m => m.clearGoneWaits(pmStore(), panes)).catch(() => {}) }
  const alive = new Set(next.panes.map(p => p.id))
  for (const id of modelRefresh().ids()) if (!alive.has(id)) { modelRefresh().forget(id); modelCtl().forgetModel(id) }
  for (const ctl of coreModelCtlMap.values()) ctl.prunePanes(alive)
  devinCards.prune(alive)
  // A closed pane's cut outputs leave with it (server/utils/chatOut.ts).
  for (const pane of chatOut.panes()) if (!alive.has(pane)) chatOut.forget(pane)
  state = next
  for (const id of lastCoreStatuses.keys()) if (!alive.has(id)) lastCoreStatuses.delete(id)
  notifyScreenQuestions(new Map(next.panes.map(p => [p.id, lastCoreStatuses.get(p.id)])))
  const changed = frames.next(state)
  if (changed) broadcastState(changed.frame)
}

export async function poll() {
  ensurePoolSynced()
  await Promise.allSettled(corePool.entries().map(e => pollEntry(e, true)))
}

// ---------------------------------------------------------------- core events
// One events.subscribe connection per core entry instead of a poll every second.
// State is rebuilt (debounced) per entry on each change; a secondary entry never
// blocks primary or other entries.
let stopped = false
let stopSettingsWatch: (() => void) | null = null
// Core events come in bursts (a streaming agent, a resize): each poll is still
// debounced by `debounceMs`, and two event polls start at least `gapMs` apart,
// so a burst does not broadcast the whole state many times a second. One poll
// at a time; an event during a poll asks for another one after it.
export function corePollGate(run: () => Promise<void>, { debounceMs = 50, gapMs = 400, now = Date.now, active = (): boolean => true }: { debounceMs?: number, gapMs?: number, now?: () => number, active?: () => boolean } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let busy = false
  let again = false
  let last = -Infinity
  function schedule() {
    if (timer || !active()) return
    if (busy) { again = true; return }
    timer = setTimeout(async () => {
      timer = null
      if (busy) { again = true; return }
      busy = true
      last = now()
      try { await run() } finally {
        busy = false
        if (again) { again = false; schedule() }
      }
    }, Math.max(debounceMs, last + gapMs - now()))
  }
  function cancel() {
    if (timer) clearTimeout(timer)
    timer = null
    again = false
  }
  return { schedule, cancel }
}

function gateForEntry(entry: CoreEntry) {
  let gate = entryPollGates.get(entry.endpoint)
  if (!gate) {
    gate = corePollGate(() => pollEntry(entry), { active: () => !stopped })
    entryPollGates.set(entry.endpoint, gate)
  }
  return gate
}

function startEntryLoop(entry: CoreEntry) {
  if (entryPollTimers.has(entry.endpoint)) return
  const tracker = { last: 0, timer: null as ReturnType<typeof setTimeout> | null }
  entryPollTimers.set(entry.endpoint, tracker)
  const loop = async () => {
    if (!entry.session.connected || Date.now() - tracker.last > 5000) await pollEntry(entry)
    if (!stopped && entryPollTimers.get(entry.endpoint) === tracker) {
      tracker.timer = setTimeout(loop, entry.session.connected ? 5000 : POLL_MS)
    }
  }
  void loop()
}

/** Another poll soon, through the same debounce and gap as core's events. */
export const wakeCorePoll = (paneOrMachine?: string) => {
  ensurePoolSynced()
  if (paneOrMachine) {
    const entry = coreForPane(paneOrMachine) ?? coreForMachine(paneOrMachine)
    if (entry) { gateForEntry(entry).schedule(); return }
  }
  for (const e of corePool.entries()) gateForEntry(e).schedule()
}

let scanTimer: ReturnType<typeof setInterval> | null = null
let scanRunning = false
async function scanLocalSessions() {
  if (scanRunning || stopped) return
  scanRunning = true
  try {
    const found = await scanHcSessionSockets()
    if (stopped) return
    if (!sameList(found, discoveredSockets)) {
      discoveredSockets = found
      syncPoolConfig()
      void poll()
    }
  } catch {
    // A scan failure keeps the sessions already joined; the next timer retries.
  } finally {
    scanRunning = false
  }
}

export function startPolling() {
  stopped = false
  ensurePoolSynced()
  // A send to Claude starts or ends: its "Sending…" changes on every open page now.
  onSubmittingChange(() => wakeCorePoll())
  stopSettingsWatch?.()
  stopSettingsWatch = watchBacklotSettings()
  corePool.start()
  for (const e of corePool.entries()) startEntryLoop(e)
  void scanLocalSessions()
  scanTimer?.unref?.()
  scanTimer = setInterval(() => { void scanLocalSessions() }, 10_000)
  scanTimer.unref?.()
}

export function stopPolling() {
  stopped = true
  backlotSettingsSeq += 1
  backlotPushEnabled = false
  stopSettingsWatch?.()
  stopSettingsWatch = null
  corePool.stop()
  if (scanTimer) clearInterval(scanTimer)
  scanTimer = null
  for (const gate of entryPollGates.values()) gate.cancel()
  entryPollGates.clear()
  for (const t of entryPollTimers.values()) if (t.timer) clearTimeout(t.timer)
  entryPollTimers.clear()
}

// ---------------------------------------------------------------- notifications
const AGENT_LABEL: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode', cursor: 'Cursor', omp: 'OMP', pi: 'Pi', agy: 'Antigravity' }
const agentLabel = (k: string | null) => (k && AGENT_LABEL[k]) || (k ? k[0]!.toUpperCase() + k.slice(1) : 'Agent')
const notificationTitle = (title: string | null) => stripEnvCommandTitle((title || '').replace(/^[^\p{L}\p{N}]+/u, '').trim())

const isTaskAgent = async (address: string) => {
  try { const pm = pmStore(); return (await pm.enabled()) && (await pm.runs()).some(r => r.terminal === address && r.state !== 'ended') }
  catch { return false }
}

// Alfred's or a project coordinator's terminal: its coordinator exception
// decides, and its push names it (Alfred's name, else the coordinator's: projectCoordinatorName).
const coordinatorAt = async (address: string) => {
  try {
    const store = pmStore(), c = (await store.coordinators()).find(x => x.terminal === address)
    if (!c) return undefined
    const p = (await store.projects()).find(x => x.key === c.project)
    const name = p ? projectCoordinatorName(p) : (await (await import('./pmCoordinator')).alfredView({ store })).name
    return { target: coordinatorTarget(c.project), name }
  } catch { return undefined }
}

// A trust question only the screen shows, core reporting no status (Claude's box for a
// folder added with --add-dir, at its start: WHR-648): core's alerts never see it, so its
// push goes from here, once per question. Only once it stayed up SCREEN_ASK_MS: the box of
// a folder wherdr made is answered by wherdr within that time (answerOwnTrust, syncWaits).
// Also a Codex question queued mid-turn (codexAsk): core still reports the turn as working.
const SCREEN_ASK_MS = 10_000
const screenAsked = new Map<string, { asked: string, at: number, sent?: true }>()
function notifyScreenQuestions(coreStatus: Map<string, string | null | undefined>, now = Date.now()) {
  for (const p of state.panes) {
    const core = coreStatus.get(p.id)
    const trust = (!core || core === 'unknown') && /\bone\s+you\s+trust\?/.test(p.prompt?.question || '')
    const asked = (trust || (p.agent === 'codex' && core === 'working')) && p.status === 'blocked' && p.coreAddress && p.prompt ? p.prompt.identity || p.prompt.question || '' : null
    let seen = screenAsked.get(p.id)
    if (asked === null) { screenAsked.delete(p.id); continue }
    if (seen?.asked !== asked) screenAsked.set(p.id, seen = { asked, at: now })
    if (seen.sent || now - seen.at < SCREEN_ASK_MS) continue
    seen.sent = true
    const entry = coreForPane(p.id)
    if (entry) notifyCorePane(entry, p.machine ?? '', p.coreAddress!, 'needs-you').catch(e => log('notification:', e.message))
    else notifyCorePane(p.machine ?? '', p.coreAddress!, 'needs-you').catch(e => log('notification:', e.message))
  }
  for (const id of screenAsked.keys()) if (!state.panes.some(p => p.id === id)) screenAsked.delete(id)
}

// The agent's last message, whole.
const lastSaid = async (p: Pane) => (await transcripts.chat(p)).items?.findLast(i => i.role === 'assistant' && i.text.trim())?.text ?? ''

// Its machine answers: what is held of its agent is its state now, not the last one known.
function reachable(p: Pane) {
  return state.ok !== false && (state.machines?.find(m => m.key === p.machine)?.status ?? 'online') === 'online'
}

// An agent a notification tells about (alertsOver.ts); undefined while its state is not sure:
// its machine offline or reconnecting, or its wait ended a moment ago (a flicker).
export function alertAgent(pane: string) {
  const p = state.panes.find(x => x.id === pane), address = p?.coreAddress
  const entry = p ? (coreForPane(p.id) ?? corePool.primary()) : undefined
  return p && address && reachable(p) && !entry?.alerts?.justLeft(address) ? entry?.session?.get(address) : undefined
}

async function notifyCorePane(entryOrMachine: CoreEntry | string, machineKeyOrAddress: string, addressOrKind?: string | number, kindArg?: CoreAlertKind | number, sinceArg?: number) {
  let entry: CoreEntry | undefined
  let machineKey: string | undefined
  let address: string
  let kind: CoreAlertKind
  let since: number | undefined
  if (typeof entryOrMachine === 'string') {
    if (machineKeyOrAddress === 'finished' || machineKeyOrAddress === 'needs-you') {
      // Upstream 2/3-arg form: (address, kind, since?)
      address = entryOrMachine
      kind = machineKeyOrAddress
      since = typeof addressOrKind === 'number' ? addressOrKind : undefined
    } else {
      // Legacy 3-arg form: (machineKey, address, kind)
      machineKey = entryOrMachine
      address = machineKeyOrAddress
      kind = addressOrKind as CoreAlertKind
      since = typeof kindArg === 'number' ? kindArg : undefined
    }
  } else {
    entry = entryOrMachine
    machineKey = machineKeyOrAddress
    address = String(addressOrKind || '')
    kind = kindArg as CoreAlertKind
    since = sinceArg
  }
  const p = (entry ? state.panes.find(x => x.session === entry!.sessionName && x.coreAddress === address) : undefined)
    ?? (machineKey !== undefined ? state.panes.find(x => (x.machine ?? '') === machineKey && x.coreAddress === address) : undefined)
    ?? state.panes.find(x => x.coreAddress === address)
  if (!p) return
  if (isBacklotDaemonTerminal(p)) return
  const m = state.machines?.find(x => x.key === (machineKey ?? p.machine ?? ''))
  const primary = !m || m.baseKey === undefined
  const terminal = entry?.session?.get?.(address) ?? corePool.primary()?.session?.get?.(address)
  const labels = terminal?.labels
  const core = terminal?.status?.state
  // A question core does not report (notifyScreenQuestions): its status never says that it ended.
  const tells = kind === 'finished' ? { kind, turn: terminal?.turn ?? 0 } : { kind: core === 'blocked' || core === 'error' ? kind : 'screen' as const }
  // Before anything is left out: a turn seen on screen is told too.
  const about: Finish | null = kind === 'finished'
    ? (primary ? await finishOf(pmStore(), address, labels, () => lastSaid(p)) : { event: 'finished' })
    : { event: 'ask' }
  if (!about || isViewed(p.id)) return
  // A project task's agent waiting for the user goes into the grouped push of what waits for the user (pmDecisions.ts).
  if (kind === 'needs-you' && primary && await isTaskAgent(address)) return
  const { event, or, task, asks } = about
  const coordinator = primary ? await coordinatorAt(address) : undefined
  const allowed = (e: NotificationEvent) => notificationAllowed(e, state, p, { machine: p.machine ?? '', ...(coordinator ? { coordinator: coordinator.target } : {}) })
  const ws = state.workspaces.find(w => w.id === p.workspace)
  const where = [ws && ws.label, notificationTitle(p.title)].filter(Boolean).join(' · ')
  const label = m?.label ?? p.machine
  const on = state.machines && state.machines.length > 1 && p.machine ? `${label} · ` : ''
  const send = async () => {
    // What it counts as says what it is told as: a question switched off is a plain finish.
    const as = await allowed(event) ? event : or && await allowed(or) ? or : null
    if (!as) return
    const { title, titleFr } = agentNotificationTitle(as === 'ask' ? 'blocked' : 'done', `${on}${coordinator?.name || agentLabel(p.agent)}`)
    const badge = state.panes.filter(x => x.status === 'blocked' || x.status === 'done').length
    const sent = await pushSend({ title, titleFr, body: where || p.id, tag: paneTag(p.id), url: `/#/a/${encodeURIComponent(p.id)}`, badge, about: { at: Date.now(), ...tells } })
    log(`notification ${p.id} ${kind} "${title}" -> ${sent} device(s)`)
    return sent ? as : undefined
  }
  // Held: the switches and exceptions as they are when it goes.
  if (task) holdFinish(task, async () => { if (!isViewed(p.id)) await send() }, undefined, since)
  else if (await send() !== 'ask' && asks) await asksNotTold(pmStore(), address, asks)
}

registerPoolRuntime({
  primary: corePrimary,
  forPane: coreForPane,
  forMachine: coreForMachine,
  findPane,
  getState,
  poll,
  wakeCorePoll,
  isViewed,
  noteModelScreen,
  pendingClaudeQuestions: p => transcripts.pendingClaudeQuestions(p),
  pendingTool: p => transcripts.pendingTool(p),
  takeBack,
  takeBackFromClaude,
})
