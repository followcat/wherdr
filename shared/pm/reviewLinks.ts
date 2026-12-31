// A task's addresses to review, as one-click links: the URLs its step (badge,
// instructions), its latest report and its links name. Pure text work.
import { linkLabel } from './board'
import type { TaskLink } from './run'

export interface ReviewItem { url: string, label: string, source: 'step' | 'report' | 'task', origin?: true }

// A destination keeps its balanced brackets (…/Foo_(bar)), one level deep.
const MD_LINK = /!?\[([^\]\n]*)\]\(\s*<?((?:[^()\s<>]|\([^()\s<>]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/g
const BARE_URL = /https?:\/\/[^\s<>`"']+/gi
const LABEL_MAX = 40

const count = (s: string, c: string) => s.split(c).length - 1
const OPENERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

// A URL found in prose, without the punctuation of the sentence around it; a
// closing bracket stays when the URL opened it (…/Foo_(bar)).
const trimUrl = (raw: string) => {
  let u = raw
  for (;;) {
    const last = u.at(-1) ?? ''
    if (last && '.,;:!?\'"*'.includes(last)) u = u.slice(0, -1)
    else if (OPENERS[last] && count(u, last) > count(u, OPENERS[last]!)) u = u.slice(0, -1)
    else return u
  }
}

const parsed = (url: string) => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && u.hostname ? u : undefined } catch { return undefined } }
// One address however it was written: no fragment, no trailing slash.
export const urlKey = (url: string) => { const u = parsed(url); return u ? `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}` : undefined }

const urlLabel = (url: string) => {
  const u = parsed(url)
  if (!u) return url
  let page = u.pathname.split('/').filter(Boolean).at(-1) ?? ''
  try { page = decodeURIComponent(page) } catch { /* keep as written */ }
  const label = `${u.host.replace(/^www\./i, '')}${page ? `/${page}` : ''}`
  return label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label
}

// Every URL a text names, in order of appearance: Markdown links, then bare addresses.
const scan = (text: string): { at: number, url: string, label?: string }[] => {
  const out: { at: number, url: string, label?: string }[] = []
  let rest = text
  for (const m of text.matchAll(MD_LINK)) {
    rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length)
    if (/^https?:\/\//i.test(m[2]!)) out.push({ at: m.index, url: trimUrl(m[2]!), label: m[1]!.trim() })
  }
  for (const m of rest.matchAll(BARE_URL)) out.push({ at: m.index, url: trimUrl(m[0]) })
  return out.filter(f => parsed(f.url)).sort((a, b) => a.at - b.at)
}

// The step's addresses first, then the report's, then the task's links, each once.
export function reviewItems(i: { step?: string[], report?: string, links?: TaskLink[] }): ReviewItem[] {
  const items: ReviewItem[] = []
  const seen = new Set<string>()
  const add = (url: string, label: string, source: ReviewItem['source'], origin?: true) => {
    const key = urlKey(url)
    if (!key || seen.has(key)) return
    seen.add(key)
    items.push({ url, label, source, ...(origin ? { origin } : {}) })
  }
  const addText = (text: string, source: 'step' | 'report') => {
    for (const f of scan(text)) add(f.url, f.label && !/^https?:\/\//i.test(f.label) ? f.label : urlLabel(f.url), source)
  }
  for (const text of i.step ?? []) addText(text, 'step')
  if (i.report) addText(i.report, 'report')
  for (const l of i.links ?? []) {
    const url = trimUrl(l.url.trim())
    add(url, linkLabel({ ...l, url }).trim() || urlLabel(url), 'task', l.origin)
  }
  return items
}
