import type { Pane, Workspace } from './types'
import { cleanTitle, coordinatorTitle, maskCreds, paneTitle, stripEnvCommandTitle } from './paneTitle'
import { addressOnly } from './coreInventory'
import { CMD_GENERIC_TITLES } from './cmdAliases'

// herdr-projects marks its spaces with invisible characters (braille blank
// U+2800, zero-width spaces); some fonts draw them as dot grids.
// A label is shown verbatim, so it goes through the same credentials
// mask as titles.
export function cleanLabel(label: string | null | undefined): string {
  label = maskCreds(label)
  return (label ?? '').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').replace(/[\u2800\s]+/g, ' ').trim()
}

// Herdr's workspace label is the visible identity of a space. A pane title is
// still useful context, but only when it carries more information. A
// herdr-projects coordinator lives in the home folder's space or its repo's:
// its own name says what it is ("demo-app coordinator", not "demo-app").
export function spaceTitle(p: Pane, workspace?: Workspace | null): string {
  return (!p.label && coordinatorTitle(p)) || workspace?.label?.trim() || paneTitle(p)
}

// Explicit tab title from a layout document (herdr-app or hc-tui), never an
// auto-generated fallback like `user@host:~/dir` or a raw address.
export function explicitTabTitle(p: Pick<Pane, 'tabLabel' | 'tabDocName' | 'coreAddress'>): string {
  if (!p.tabDocName) return ''
  const name = p.tabLabel?.trim() || ''
  return addressOnly(name, p.coreAddress) ? '' : name
}

// Desktop header: a renamed pane shows its own name; otherwise a single-pane
// tab with an explicit tab title shows that title, falling back to the space.
export function desktopHeaderTitle(p: Pane, workspace: Workspace | null | undefined, ownTitle: boolean): string {
  return p.label?.trim() || (ownTitle ? paneTitle(p) : explicitTabTitle(p) || spaceTitle(p, workspace))
}

export function conversationSubtitle(p: Pane, workspace?: Workspace | null): string {
  const title = stripEnvCommandTitle(cleanTitle(p.title).replace(/\s*\|\s*\S+$/, '').trim(), p.agent)
  if (!title || /^\S+@\S+:/.test(title)) return ''
  const generic = [p.agent, p.name, 'Claude Code', 'Claude', 'Codex', 'Gemini CLI', 'OpenCode', 'Kilo CLI', 'Kimi', 'Antigravity', ...CMD_GENERIC_TITLES]
  if (generic.some(x => x && x.trim().toLocaleLowerCase() === title.toLocaleLowerCase())) return ''
  if (title.toLocaleLowerCase() === spaceTitle(p, workspace).toLocaleLowerCase()) return ''
  const tab = explicitTabTitle(p)
  if (tab && title.toLocaleLowerCase() === tab.toLocaleLowerCase()) return ''
  return title
}

// herdr-core: a terminal with its own name (renamed, or named at creation) shows it on its
// home card, single terminal or lead of a space, rather than its folder. A name that is only
// its address ("t2") is not one: the folder stays.
export function coreOwnName(p: Pick<Pane, 'coreAddress' | 'label'>): string {
  const name = (p.coreAddress && p.label?.trim()) || ''
  return addressOnly(name, p.coreAddress) ? '' : name
}

// Title of a terminal on its home card and in the search results: its own name,
// else an explicit tab title, else its space.
export function homeTitle(p: Pane, workspace?: Workspace | null): string {
  return coreOwnName(p) || explicitTabTitle(p) || spaceTitle(p, workspace)
}
