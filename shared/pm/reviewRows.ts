// The rows of a task's To review block: its addresses (reviewItems), its
// step's screenshots and the files of its folder (taskFiles), most relevant first. hide: what the page already shows
// beside the block (a gallery of the screenshots, the task's PR), never repeated.
import { isPrUrl, linkLabel } from './board'
import { urlKey, type ReviewItem } from './reviewLinks'
import { shotSet, type Shot } from './shots'
import type { ShotMode } from './workflow'

export type ReviewRow =
  | { kind: 'url', key: string, url: string, label: string, host: string, icon: string }
  | { kind: 'shots', key: string, count: number, srcs: string[], icon: string }
  | { kind: 'file', key: string, path: string, label: string, dir: string, icon: string }

export interface ReviewShots { task: string, shots: Shot[], mode: ShotMode }
export interface ReviewHide { shots?: boolean, url?: string }

// What the step names comes first, then its screenshots, then what the report
// and the task's links add (the worker's own pointers), then the folder's files.
const RANK = { step: 0, report: 2, task: 3 } as const
const SHOTS_RANK = 1
const FILE_RANK = 4
const FILE_ICONS: [RegExp, string][] = [
  [/\.(png|jpe?g|gif|webp|avif|svg)$/i, 'i-lucide-file-image'],
  [/\.html?$/i, 'i-lucide-file-code'],
  [/\.(mp4|mov|webm|m4v)$/i, 'i-lucide-file-video'],
]

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./i, '') } catch { return '' } }

export function reviewRows(i: { items: ReviewItem[], shots?: ReviewShots, files?: string[], hide?: ReviewHide }): ReviewRow[] {
  const ranked: { rank: number, row: ReviewRow }[] = []
  const hidden = i.hide?.url ? urlKey(i.hide.url) : undefined
  for (const it of i.items) {
    if (hidden && urlKey(it.url) === hidden) continue
    // A pull request reads PR #12 whichever way the text wrote its address.
    const label = linkLabel(it)
    const host = hostOf(it.url)
    ranked.push({ rank: RANK[it.source], row: { kind: 'url', key: `url:${it.url}`, url: it.url, label, host: label.includes(host) ? '' : host, icon: isPrUrl(it.url) ? 'i-lucide-git-pull-request' : 'i-lucide-link' } })
  }
  const srcs = i.shots && !i.hide?.shots ? shotSet(i.shots.task, i.shots.shots, i.shots.mode) : []
  if (srcs.length) ranked.push({ rank: SHOTS_RANK, row: { kind: 'shots', key: 'shots', count: srcs.length, srcs, icon: 'i-lucide-images' } })
  for (const path of i.files ?? []) {
    const cut = path.lastIndexOf('/')
    const icon = FILE_ICONS.find(([re]) => re.test(path))?.[1] ?? 'i-lucide-file-text'
    ranked.push({ rank: FILE_RANK, row: { kind: 'file', key: `file:${path}`, path, label: path.slice(cut + 1), dir: path.slice(0, Math.max(cut, 0)), icon } })
  }
  return ranked.sort((a, b) => a.rank - b.rank).map(r => r.row)
}
