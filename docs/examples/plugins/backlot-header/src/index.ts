// Backlot header: a read-only widget for the backlot stage's core document
// (docs/plugins.md). It shows, in the header, how many things need the person
// and opens one small block per studio. It never answers a prompt, never
// sends, and has no button that acts on a studio.
interface ReadDocResult {
  value?: unknown
  etag?: string
  notModified?: true
}
interface Wherdr {
  mountHeaderAction: (render: (el: HTMLElement) => (() => void) | void) => () => void
  readDoc?: (name: string, opts?: { etag?: string }) => Promise<ReadDocResult | null>
}

interface Role {
  role: string
  name: string
  state: string
  work: 'working' | 'waiting' | 'blocked' | null
  attention: string
  attentionClass: string
  attentionUser: boolean
  asks: string
}
interface Task {
  id: string
  title: string
  status: string
  reworkRounds: number
  reworkCap: number
}
interface Card { id: string, studio: string, action: string, why: string }
interface Studio {
  id: string
  title: string
  state: string
  error: string
  next: string
  roles: Role[]
  tasks: Task[]
}
interface Summary {
  schema: 'backlot/1'
  studios: Studio[]
  cards: Card[]
}

const DOC_NAME = 'backlot'
const POLL_MS = 2000
const MAX_TEXT = 96
const MAX_STUDIOS = 12
const MAX_ROLES = 24
const MAX_TASKS = 60
const MAX_CARDS = 10
const STYLE_ID = 'backlot-header-style'

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const bool = (v: unknown) => v === true
const list = (v: unknown) => (Array.isArray(v) ? v : [])
const work = (v: unknown): Role['work'] => (v === 'working' || v === 'waiting' || v === 'blocked' ? v : null)

function parseRole(raw: unknown): Role | null {
  if (!isObject(raw)) return null
  const role = str(raw.role)
  const name = str(raw.name)
  if (!role || !name) return null
  return {
    role,
    name,
    state: str(raw.state) || 'unknown',
    work: work(raw.work),
    attention: str(raw.attention),
    attentionClass: str(raw.attention_class),
    attentionUser: bool(raw.attention_user),
    asks: str(raw.asks),
  }
}

function parseTask(raw: unknown): Task | null {
  if (!isObject(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  return {
    id,
    title: str(raw.title),
    status: str(raw.status),
    reworkRounds: num(raw.rework_rounds),
    reworkCap: num(raw.rework_cap),
  }
}

function parseStudio(raw: unknown): Studio | null {
  if (!isObject(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  return {
    id,
    title: str(raw.title) || id,
    state: str(raw.state) || 'live',
    error: str(raw.error),
    next: str(raw.next),
    roles: list(raw.roles).map(parseRole).filter((r): r is Role => r !== null).slice(0, MAX_ROLES),
    tasks: list(raw.tasks).map(parseTask).filter((t): t is Task => t !== null).slice(0, MAX_TASKS),
  }
}

function parseCard(raw: unknown): Card | null {
  if (!isObject(raw)) return null
  const id = str(raw.id)
  if (!id) return null
  return { id, studio: str(raw.studio), action: str(raw.action), why: str(raw.why) }
}

// The document of unknown shape reduced to what the widget draws. Unknown
// fields are ignored, strings are capped, and nothing here throws.
export function parseBacklotDoc(value: unknown): Summary | null {
  try {
    if (!isObject(value) || value.schema !== 'backlot/1') return null
    const hollywood = isObject(value.hollywood) ? value.hollywood : null
    return {
      schema: 'backlot/1',
      studios: list(value.studios).map(parseStudio).filter((s): s is Studio => s !== null).slice(0, MAX_STUDIOS),
      cards: hollywood ? list(hollywood.cards).map(parseCard).filter((c): c is Card => c !== null).slice(0, MAX_CARDS) : [],
    }
  } catch { return null }
}

function roleVisual(role: Role): 'working' | 'blocked' | 'idle' | 'done' | 'inactive' | 'unknown' {
  if (role.attention) return 'blocked'
  if (role.state === 'live') {
    if (role.work === 'working') return 'working'
    if (role.work === 'blocked') return 'blocked'
    return 'idle'
  }
  if (role.state === 'finished' || role.state === 'done') return 'done'
  if (role.state === 'lost' || role.state === 'closed') return 'inactive'
  return 'unknown'
}

function studioVisual(studio: Studio): 'working' | 'blocked' | 'idle' | 'done' | 'inactive' | 'unknown' {
  if (studio.error) return 'blocked'
  const states = studio.roles.map(roleVisual)
  if (states.includes('blocked')) return 'blocked'
  if (states.includes('working')) return 'working'
  if (studio.state === 'finished') return 'done'
  if (states.length && states.every(s => s === 'inactive' || s === 'unknown')) return 'inactive'
  return 'idle'
}

// What needs the person, per the document's own words: a permission prompt,
// a stall, a task at its rework cap, and every open card (shown separately).
function roleNeed(role: Role): string | null {
  const attention = role.attention.trim()
  if (!attention) return null
  const prompt = role.attentionUser || /permission prompt|folder.trust/i.test(attention)
  const stalled = role.attentionClass === 'stuck' || /^(stalled|rate limited|connection error)/i.test(attention)
  return prompt || stalled ? `${role.name}: ${attention}` : null
}

function taskAtCap(task: Task): boolean {
  return task.reworkCap > 0 && task.reworkRounds >= task.reworkCap
}

function studioNeeds(studio: Studio, cards: Card[]): string[] {
  const needs: string[] = []
  for (const role of studio.roles) {
    const need = roleNeed(role)
    if (need) needs.push(need)
  }
  for (const task of studio.tasks) {
    if (taskAtCap(task)) needs.push(`task ${task.title || task.id}: rework cap`)
  }
  for (const card of cards) if (card.studio === studio.id) needs.push(`card ${card.action || card.id}`)
  return needs
}

function countNeeds(summary: Summary): number {
  let count = summary.cards.length
  for (const studio of summary.studios) {
    for (const role of studio.roles) if (roleNeed(role)) count++
    for (const task of studio.tasks) if (taskAtCap(task)) count++
  }
  return count
}

const CSS = `.backlot-header{display:inline-flex;align-items:center;gap:6px;height:36px;padding:0 9px;border:1px solid var(--line);border-radius:0;background:var(--bg-2,transparent);color:var(--text-2,inherit);font:500 10.5px/1 var(--mono,monospace);letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;cursor:pointer}
.backlot-header:not([hidden]):hover,.backlot-header:focus-visible{color:var(--text,inherit);border-color:var(--accent,currentColor);outline:none}
.backlot-header:active{background:var(--surface-2,var(--surface,transparent))}
.backlot-header .backlot-count{display:inline-grid;place-items:center;min-width:16px;height:16px;padding:0 3px;border:1px solid var(--line);color:var(--text);font-size:10px}
.backlot-dot{display:inline-block;width:7px;height:7px;background:var(--dim)}
.backlot-dot.idle{background:transparent;box-shadow:inset 0 0 0 1px var(--idle)}
.backlot-dot.working{background:var(--working)}
.backlot-dot.blocked{background:var(--blocked)}
.backlot-dot.done{background:var(--done)}
.backlot-dot.inactive{background:transparent;box-shadow:inset 0 0 0 1px var(--muted)}
.backlot-dot.unknown{background:var(--dim)}
.backlot-panel{position:fixed;top:44px;right:8px;z-index:60;width:min(340px,calc(100vw - 16px));max-height:70vh;overflow:auto;background:var(--surface,var(--bg));color:var(--text);border:1px solid var(--line);font:12px/1.45 var(--sans,system-ui,sans-serif)}
.backlot-panel[hidden]{display:none}
.backlot-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-bottom:1px solid var(--line);font:600 10px/1 var(--mono,monospace);letter-spacing:.08em;text-transform:uppercase;color:var(--text-2)}
.backlot-studio{padding:8px 10px;border-top:1px solid var(--line)}
.backlot-studio:first-of-type{border-top:0}
.backlot-row{display:flex;align-items:baseline;gap:6px;min-width:0}
.backlot-title{margin:0;font:600 12px/1.3 var(--sans,system-ui,sans-serif);color:var(--text);overflow-wrap:anywhere}
.backlot-sub{margin-left:auto;color:var(--text-2);font:500 9.5px/1 var(--mono,monospace);letter-spacing:.06em;text-transform:uppercase}
.backlot-roles{margin:6px 0 0;padding:0;list-style:none;border-top:1px solid var(--line-soft,var(--line))}
.backlot-roles li{display:flex;align-items:baseline;gap:6px;padding:4px 0;border-bottom:1px solid var(--line-soft,var(--line));min-width:0}
.backlot-role{color:var(--text);overflow-wrap:anywhere}
.backlot-state{margin-left:auto;color:var(--text-2);font:500 9.5px/1 var(--mono,monospace);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
.backlot-line{margin:6px 0 0;color:var(--text-2);overflow-wrap:anywhere}
.backlot-needs{margin:6px 0 0;padding:0;list-style:none}
.backlot-needs li{display:flex;gap:6px;padding:2px 0;color:var(--text);overflow-wrap:anywhere}
.backlot-needs li::before{content:"";flex:none;width:7px;height:7px;margin-top:4px;background:var(--blocked)}
.backlot-error{color:var(--blocked)}
@media (pointer:coarse){.backlot-header{min-height:44px;min-width:44px}}`

let styleEl: HTMLStyleElement | null = null
let mountSeq = 0

function useStyle(): () => void {
  if (!styleEl) {
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = CSS
    document.head.append(styleEl)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (!document.querySelector('.backlot-header')) { styleEl?.remove(); styleEl = null }
  }
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (text) el.textContent = text
  return el
}

function dot(state: string): HTMLElement {
  const span = node('span', `backlot-dot ${state}`)
  span.setAttribute('aria-hidden', 'true')
  return span
}

function buildPanel(panel: HTMLElement, summary: Summary) {
  panel.replaceChildren()
  const head = node('div', 'backlot-head')
  head.append(node('span', '', 'Backlot'))
  const total = countNeeds(summary)
  head.append(node('span', '', total === 1 ? '1 needs you' : `${total} need you`))
  panel.append(head)

  if (!summary.studios.length) {
    panel.append(node('p', 'backlot-studio backlot-line', 'No studios.'))
  }
  for (const studio of summary.studios) {
    const block = node('section', 'backlot-studio')
    const top = node('div', 'backlot-row')
    top.append(dot(studioVisual(studio)), node('h3', 'backlot-title', studio.title), node('span', 'backlot-sub', studio.state))
    block.append(top)
    if (studio.roles.length) {
      const roles = node('ul', 'backlot-roles')
      for (const role of studio.roles) {
        const row = node('li', '')
        row.append(dot(roleVisual(role)), node('span', 'backlot-role', role.name), node('span', 'backlot-state', role.work || role.state))
        roles.append(row)
      }
      block.append(roles)
    }
    if (studio.next) block.append(node('p', 'backlot-line', `Next: ${studio.next}`))
    const needs = studioNeeds(studio, summary.cards)
    if (needs.length) {
      const ul = node('ul', 'backlot-needs')
      for (const need of needs) ul.append(node('li', '', need))
      block.append(ul)
    }
    if (studio.error) block.append(node('p', 'backlot-line backlot-error', studio.error))
    panel.append(block)
  }

  const loose = summary.cards.filter(card => !summary.studios.some(s => s.id === card.studio))
  if (loose.length) {
    const block = node('section', 'backlot-studio')
    block.append(node('div', 'backlot-head', 'Open cards'))
    const ul = node('ul', 'backlot-needs')
    for (const card of loose) ul.append(node('li', '', `${card.action || card.id}${card.why ? ` — ${card.why}` : ''}`))
    block.append(ul)
    panel.append(block)
  }
}

function render(id: string, wherdr: Wherdr, el: HTMLElement): () => void {
  const releaseStyle = useStyle()
  const root = node('span', '')
  root.hidden = true
  const button = node('button', 'backlot-header')
  button.type = 'button'
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', `backlot-panel-${id}`)
  const indicator = dot('unknown')
  const label = node('span', '', 'Backlot')
  const count = node('span', 'backlot-count', '0')
  button.append(indicator, label, count)

  const panel = node('div', 'backlot-panel')
  panel.id = `backlot-panel-${id}`
  panel.hidden = true
  panel.setAttribute('role', 'region')
  panel.setAttribute('aria-label', 'Backlot studios')
  document.body.append(panel)

  let summary: Summary | null = null
  let etag = ''
  let open = false
  let stopped = false
  let inFlight = false
  let timer: number | null = null

  const sync = () => {
    root.hidden = summary === null
    if (!summary) {
      open = false
      panel.hidden = true
      button.setAttribute('aria-expanded', 'false')
      return
    }
    const total = countNeeds(summary)
    const working = summary.studios.some(s => studioVisual(s) === 'working')
    const blocked = total > 0
    indicator.className = `backlot-dot ${blocked ? 'blocked' : working ? 'working' : 'idle'}`
    count.textContent = total > 99 ? '99+' : String(total)
    button.setAttribute('aria-label', total === 0 ? 'Backlot, nothing needs you' : total === 1 ? 'Backlot, 1 needs you' : `Backlot, ${total} need you`)
    if (open && summary) buildPanel(panel, summary)
  }

  const setDoc = (value: unknown) => {
    summary = parseBacklotDoc(value)
    sync()
  }

  const tick = async () => {
    if (stopped || inFlight || document.visibilityState !== 'visible' || !wherdr.readDoc) return
    inFlight = true
    try {
      const res = await wherdr.readDoc(DOC_NAME, etag ? { etag } : {})
      if (stopped || !res) return
      if ('notModified' in res) return
      if (typeof res.etag === 'string') etag = res.etag
      setDoc(res.value)
    } finally {
      inFlight = false
    }
  }

  const stopTimer = () => {
    if (timer !== null) window.clearInterval(timer)
    timer = null
  }
  const startTimer = () => {
    stopTimer()
    if (!stopped && document.visibilityState === 'visible') timer = window.setInterval(tick, POLL_MS)
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') { void tick(); startTimer() }
    else stopTimer()
  }
  const close = () => {
    open = false
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
  }
  const onDocumentClick = (event: MouseEvent) => {
    if (!open) return
    const target = event.target as Node | null
    if (target && !panel.contains(target) && !button.contains(target)) close()
  }
  const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && open) close() }
  const toggle = () => {
    if (!summary) return
    open = !open
    if (open) buildPanel(panel, summary)
    panel.hidden = !open
    button.setAttribute('aria-expanded', open ? 'true' : 'false')
  }

  button.addEventListener('click', toggle)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKey)
  document.addEventListener('visibilitychange', onVisibility)
  el.append(root)
  root.append(button)

  void tick()
  startTimer()

  return () => {
    stopped = true
    stopTimer()
    button.removeEventListener('click', toggle)
    document.removeEventListener('click', onDocumentClick)
    document.removeEventListener('keydown', onKey)
    document.removeEventListener('visibilitychange', onVisibility)
    panel.remove()
    root.remove()
    releaseStyle()
  }
}

export default {
  activate(wherdr: Wherdr) {
    // A page without readDoc (an older wherdr) shows nothing.
    if (typeof wherdr.readDoc !== 'function') return
    wherdr.mountHeaderAction(el => render(`m${++mountSeq}`, wherdr, el))
  },
  deactivate() {
    styleEl?.remove()
    styleEl = null
  },
}
