import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Push from '../server/utils/push'

// What the server really sends, handed to the service worker's push handler.
const sendNotification = vi.fn()
vi.mock('web-push', () => ({
  default: {
    generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
    setVapidDetails: () => {},
    sendNotification: (...args: unknown[]) => sendNotification(...args),
  },
}))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherdr-sw-push-'))
const handlers: Record<string, (event: unknown) => void> = {}
const showNotification = vi.fn(async (_title: string, _options: Record<string, unknown>) => {})
const setAppBadge = vi.fn(async (_n: number) => {})
let push: typeof Push

beforeAll(async () => {
  process.env.DATA_DIR = dir
  process.env.APP_URL = 'https://wherdr.example/'
  vi.resetModules()
  // Imported here: these modules read the environment and globals set above when they load.
  push = await import('../server/utils/push')
  push.initVapid()
  vi.stubGlobal('self', {
    __WB_MANIFEST: [], location: new URL('https://wherdr.example'),
    registration: { showNotification }, navigator: { setAppBadge },
    addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn },
  })
  await import('../app/service-worker/sw')
  sendNotification.mockImplementation(async (_sub: unknown, body: string) => {
    let shown: Promise<unknown> | undefined
    handlers.push!({ data: { json: () => JSON.parse(body), text: () => body }, waitUntil: (work: Promise<unknown>) => { shown = work } })
    await shown
  })
  await push.writeSubs([{ endpoint: 'https://push.example/phone', keys: { p256dh: 'k', auth: 'a' }, lang: 'en', addedAt: '2026-01-01T00:00:00.000Z' }])
})
beforeEach(() => { showNotification.mockClear(); setAppBadge.mockClear() })
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }) })

const images = { icon: '/icons/icon-192.png?v=5', badge: '/icons/badge-96.png' }
const agentPush = { title: 'Claude needs your input', body: 'Run it?', tag: 'pane-1', url: '/?open=t1', badge: 3 }

describe('the notification a push shows', () => {
  it('normal: the app icon, and the one-colour mark for Android\'s status bar', async () => {
    expect(await push.pushSend(agentPush)).toBe(1)
    expect(showNotification.mock.calls).toEqual([['Claude needs your input',
      { body: 'Run it?', tag: 'pane-1', renotify: true, ...images, data: { url: '/?open=t1' } }]])
    // The payload's badge is the app icon's count, not an image.
    expect(setAppBadge).toHaveBeenCalledWith(3)
  })
  it('keeps what it tells about, also in a private one', async () => {
    const about = { at: 1, kind: 'needs-you' as const }
    expect(push.privatePayload({ ...agentPush, about })).toEqual({ ...push.PRIVATE_PUSH, tag: 'pane-1', url: '/', badge: 3, about })
    await push.pushSend({ ...agentPush, about })
    expect(showNotification.mock.calls[0]![1]).toMatchObject({ data: { url: '/?open=t1', about } })
  })
})

// Decodes an 8-bit RGBA, non-interlaced PNG: every IDAT chunk, inflated, row filters undone.
function decodeRgba(png: Buffer) {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  let width = 0, height = 0
  const idat: Buffer[] = []
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    const data = png.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      expect([...data.subarray(8, 13)]).toEqual([8, 6, 0, 0, 0]) // 8-bit RGBA, not interlaced
    }
    if (type === 'IDAT') idat.push(data)
    if (type === 'IEND') break
    at += 12 + length
  }
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * 4
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? pixels[y * stride + i - 4]! : 0
      const b = y > 0 ? pixels[(y - 1) * stride + i]! : 0
      const c = i >= 4 && y > 0 ? pixels[(y - 1) * stride + i - 4]! : 0
      const p = a + b - c
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]
      expect(predictor).toBeDefined()
      pixels[y * stride + i] = (line[i]! + predictor!) & 0xff
    }
  }
  return { width, height, pixels }
}

// Re-encodes pixels with filter 1 (Sub) on every row, as an optimizer may save them.
function encodeSub(width: number, height: number, pixels: Buffer) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 1
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? pixels[y * stride + i - 4]! : 0
      raw[y * (stride + 1) + 1 + i] = (pixels[y * stride + i]! - left) & 0xff
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]) // CRC unchecked by the decoder
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  const deflated = zlib.deflateSync(raw)
  const half = deflated.length >> 1
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflated.subarray(0, half)), chunk('IDAT', deflated.subarray(half)), chunk('IEND', Buffer.alloc(0))])
}

function expectWhiteMark({ width, height, pixels }: ReturnType<typeof decodeRgba>) {
  expect([width, height]).toEqual([96, 96])
  let opaque = 0
  for (let i = 0; i < pixels.length; i += 4) {
    expect([pixels[i], pixels[i + 1], pixels[i + 2]]).toEqual([255, 255, 255])
    expect([0, 255]).toContain(pixels[i + 3])
    if (pixels[i + 3]) opaque++
  }
  // A shape, neither empty nor a filled square.
  expect(opaque / (width * height)).toBeGreaterThan(0.1)
  expect(opaque / (width * height)).toBeLessThan(0.5)
}

it('the status bar image is white on transparent: Android draws its alpha channel only', () => {
  const image = decodeRgba(fs.readFileSync(`server/assets/branding${images.badge}`))
  expectWhiteMark(image)
  // The same pixels saved with row filters and split IDAT chunks still pass.
  const resaved = decodeRgba(encodeSub(image.width, image.height, image.pixels))
  expect(resaved.pixels.equals(image.pixels)).toBe(true)
  expectWhiteMark(resaved)
})
