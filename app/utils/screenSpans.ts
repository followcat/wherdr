// Live xterm viewport -> styled span descriptors, so the copy surface can
// render the screen as selectable text faithful to what the renderer paints.
// Pure data, never HTML: the component interpolates every string as text.
import type { IBufferCell, Terminal } from '@xterm/xterm'

export interface ScreenSpan {
  text: string
  color?: string
  background?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
}

// xterm's stock 256-color palette, for indexes 16-255 (38;5;n / 48;5;n).
// Indexes 0-15 follow the active terminal theme instead of this table.
const PALETTE = (() => {
  const base = [
    '000000', '800000', '008000', '808000', '000080', '800080', '008080', 'c0c0c0',
    '808080', 'ff0000', '00ff00', 'ffff00', '0000ff', 'ff00ff', '00ffff', 'ffffff',
  ]
  const p = [...base]
  const steps = [0, 95, 135, 175, 215, 255]
  for (let r = 0; r < 6; r++)
    for (let g = 0; g < 6; g++)
      for (let b = 0; b < 6; b++)
        p.push([steps[r]!, steps[g]!, steps[b]!].map(v => v.toString(16).padStart(2, '0')).join(''))
  for (let i = 0; i < 24; i++) {
    const v = (8 + i * 10).toString(16).padStart(2, '0')
    p.push(v + v + v)
  }
  return p
})()

// The 16 theme color names, in palette-index order.
const THEME_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const

const hex = (packed: number) => '#' + packed.toString(16).padStart(6, '0')

// The CSS color of a cell's foreground (`fg`) or background, or undefined for
// the terminal default (the copy surface draws it with the theme's own colors).
// `brighten`: like xterm's drawBoldTextInBrightColors, a bold foreground's
// palette index 0-7 renders as its bright variant 8-15.
function cellColor(cell: IBufferCell, fg: boolean, theme: Record<string, string | undefined>, brighten = false): string | undefined {
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return hex(fg ? cell.getFgColor() : cell.getBgColor())
  if (!(fg ? cell.isFgPalette() : cell.isBgPalette())) return undefined
  let i = fg ? cell.getFgColor() : cell.getBgColor()
  if (brighten && i < 8) i += 8
  if (i < 16) return theme[THEME_KEYS[i]!]
  return '#' + (PALETTE[i] ?? 'ffffff')
}

export interface ScreenSpansRange {
  startY?: number
  endY?: number
}

export interface BufferCopySpans {
  lines: ScreenSpan[][]
  viewportLine: number
  viewportRowOffset: number
}

// Default bounded scrollback window captured around the live viewport for
// phone Copy Mode: generous enough to scroll and select multi-screen history
// while keeping the frozen DOM fast on mobile devices.
export const COPY_SCROLLBACK_BEFORE = 600
export const COPY_SCROLLBACK_AFTER = 400
const MAX_WRAP_EXTENSION = 32

function readBufferRows(term: Terminal, startY: number, endY: number, anchorY: number): BufferCopySpans {
  const buf = term.buffer.active
  const theme = (term.options.theme ?? {}) as Record<string, string | undefined>
  const lines: ScreenSpan[][] = []
  let viewportLine = 0
  let viewportRowOffset = 0
  let curWrappedRows = 0
  const from = Math.max(0, Math.min(startY, buf.length))
  const to = Math.max(from, Math.min(endY, buf.length))
  for (let y = from; y < to; y++) {
    const line = buf.getLine(y)
    const joinsPrev = Boolean(line?.isWrapped && lines.length)
    if (y === anchorY) {
      if (joinsPrev) {
        viewportLine = lines.length - 1
        viewportRowOffset = curWrappedRows + 1
      } else {
        viewportLine = lines.length
        viewportRowOffset = 0
      }
    }
    const spans: ScreenSpan[] = joinsPrev ? lines.pop()! : []
    curWrappedRows = joinsPrev ? curWrappedRows + 1 : 0
    let cur: ScreenSpan | null = spans[spans.length - 1] ?? null
    for (let x = 0; x < term.cols; x++) {
      const cell = line?.getCell(x)
      if (!cell || cell.getWidth() === 0) continue
      // An empty last-column cell can be wrap padding for a wide glyph that
      // could not start there, but it can equally be an erased blank. Public
      // cell data cannot tell them apart, so it stays a space: a stray space
      // beats losing a real one.
      // Concealed (SGR 8) cells paint as blanks on screen but still occupy
      // their columns; conceal them the same way, styles included.
      const ch = cell.isInvisible() ? ' '.repeat(cell.getWidth()) : cell.getChars() || ' '
      // An inverse cell paints its glyph in the background color on the
      // foreground color; resolve the terminal defaults from the theme so the
      // swap is real, not only when both ends are explicit. Bold brightens
      // only the displayed foreground (drawBoldTextInBrightColors, on unless
      // explicitly off), so the swapped background source is what brightens.
      const inverse = cell.isInverse()
      const bold = Boolean(cell.isBold())
      const brighten = bold && term.options.drawBoldTextInBrightColors !== false
      const fg = inverse ? (cellColor(cell, false, theme, brighten) ?? theme.background) : cellColor(cell, true, theme, brighten)
      const bg = inverse ? (cellColor(cell, true, theme) ?? theme.foreground) : cellColor(cell, false, theme)
      const style = {
        color: fg, background: bg,
        bold: bold || undefined, dim: Boolean(cell.isDim()) || undefined,
        italic: Boolean(cell.isItalic()) || undefined, underline: Boolean(cell.isUnderline()) || undefined,
        strike: Boolean(cell.isStrikethrough()) || undefined,
      }
      const same = cur && cur.color === style.color && cur.background === style.background
        && cur.bold === style.bold && cur.dim === style.dim && cur.italic === style.italic
        && cur.underline === style.underline && cur.strike === style.strike
      if (same) cur!.text += ch
      else { cur = { text: ch, ...style }; spans.push(cur) }
    }
    lines.push(spans.length ? spans : [{ text: '' }])
  }
  // Keep indentation and blank rows, not the renderer's padding on the right.
  for (const spans of lines) {
    for (let i = spans.length - 1; i >= 0; i--) {
      spans[i]!.text = spans[i]!.text.replace(/[ \t]+$/, '')
      if (spans[i]!.text) break
      if (i > 0) spans.pop()
    }
  }
  return { lines, viewportLine, viewportRowOffset }
}

// The visible rows only, at the current history position (or an explicit row
// range). A wrapped row continues the previous logical line: join it so a
// copied long line stays in one piece, like desktop selection copy.
export function screenSpans(term: Terminal, range?: ScreenSpansRange): ScreenSpan[][] {
  const buf = term.buffer.active
  const startY = range?.startY ?? buf.viewportY
  const endY = range?.endY ?? Math.min(buf.length, buf.viewportY + term.rows)
  return readBufferRows(term, startY, endY, buf.viewportY).lines
}

// Bounded scrollback window around the current viewport on the normal buffer,
// plus the logical-line anchor so the copy surface opens at the exact reading
// position without jumping. Alternate screens stay strictly to the visible
// grid (they have no scrollback).
export function copyBufferSpans(
  term: Terminal,
  opts: { before?: number, after?: number } = {},
): BufferCopySpans {
  const buf = term.buffer.active
  const vpStart = Math.max(0, Math.min(buf.viewportY, buf.length))
  const vpEnd = Math.min(buf.length, vpStart + term.rows)
  if (buf.type === 'alternate') {
    return readBufferRows(term, vpStart, vpEnd, vpStart)
  }
  const wantBefore = Math.max(0, opts.before ?? COPY_SCROLLBACK_BEFORE)
  const wantAfter = Math.max(0, opts.after ?? COPY_SCROLLBACK_AFTER)
  const availBefore = vpStart
  const availAfter = Math.max(0, buf.length - vpEnd)
  const takeBefore = Math.min(availBefore, wantBefore + Math.max(0, wantAfter - availAfter))
  const takeAfter = Math.min(availAfter, wantAfter + Math.max(0, wantBefore - availBefore))
  let startY = vpStart - takeBefore
  let endY = vpEnd + takeAfter
  // Avoid splitting a wrapped logical line at the top or bottom boundary.
  let back = 0
  while (startY > 0 && back < MAX_WRAP_EXTENSION && buf.getLine(startY)?.isWrapped) {
    startY--
    back++
  }
  let fwd = 0
  while (endY < buf.length && fwd < MAX_WRAP_EXTENSION && buf.getLine(endY)?.isWrapped) {
    endY++
    fwd++
  }
  return readBufferRows(term, startY, endY, vpStart)
}
