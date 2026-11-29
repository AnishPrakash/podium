import { measureTextWrap } from '@evenrealities/pretext'
import { describe, expect, it } from 'vitest'
import { OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { AudioUploader } from '../src/api'
import { type ApiLike, BROWSE_STICKY_MS, Controller } from '../src/controller'
import { debounce, toGesture } from '../src/glasses'
import { BODY_LINES, BODY_W, clampLines, HEADER_W, render, spread } from '../src/layout'
import type { Screen, SessionView } from '../src/types'
import { getTextWidth } from '@evenrealities/pretext'

const base = (over: Partial<SessionView> = {}): SessionView => ({
  id: 's1',
  status: 'live',
  version: 1,
  chatTitle: 'TON Builders AMA',
  ai: { llm: true, stt: true },
  counts: { open: 2, answered: 0, parked: 0, questions: 3 },
  queue: [
    { id: 'q1', headline: 'When does the token unlock start for early backers?', askers: 3, upvotes: 1, label: 'Priya, Wei +1', waitingSec: 42 },
    { id: 'q2', headline: 'Is there a testnet I can try today?', askers: 1, upvotes: 0, label: 'Arjun', waitingSec: 30 },
  ],
  mode: { kind: 'queue' },
  answered: [],
  ...over,
})

import { getAdvW } from '@evenrealities/pretext'
/** Every visible character must exist in the firmware font (missing glyphs are silently dropped). */
const glyphsOk = (s: Screen) => {
  for (const ch of s.header + s.body + s.footer) {
    if (ch === '\n' || ch === ' ') continue
    expect(getAdvW(ch.codePointAt(0)!), `missing glyph ${ch}`).toBeGreaterThan(0)
  }
}

const fits = (s: Screen) => {
  glyphsOk(s)
  expect(measureTextWrap(s.header, HEADER_W).lineCount).toBe(1)
  expect(measureTextWrap(s.footer, HEADER_W).lineCount).toBe(1)
  expect(measureTextWrap(s.body, BODY_W).lineCount).toBeLessThanOrEqual(BODY_LINES)
}

describe('layout', () => {
  it('right-aligns the header within the lens width', () => {
    const line = spread('● LIVE  TON Builders AMA', '1/2  3 done')
    expect(getTextWidth(line)).toBeLessThanOrEqual(HEADER_W)
    expect(getTextWidth(line)).toBeGreaterThan(HEADER_W - 16)
  })
  it('truncates long left text instead of wrapping', () => {
    const line = spread('● LIVE  ' + 'A very long group title '.repeat(10), '1/2')
    expect(measureTextWrap(line, HEADER_W).lineCount).toBe(1)
    expect(line.endsWith('1/2')).toBe(true)
  })
  it('clamps a paragraph to N lines with an ellipsis', () => {
    const t = 'word '.repeat(200).trim()
    const c = clampLines(t, 3)
    expect(measureTextWrap(c, BODY_W).lineCount).toBe(3)
    expect(c.endsWith('…')).toBe(true)
  })

  const long = 'x'.repeat(0) + 'Could you explain in detail how the vesting schedule works for seed, strategic and public rounds, including cliffs, and whether the team tokens follow the same schedule or a longer one? '.repeat(3)
  const views: [string, SessionView][] = [
    ['pairing', base({ status: 'pairing', code: '4821', queue: [] })],
    ['queue', base()],
    ['queue long', base({ queue: [{ id: 'q', headline: long, askers: 12, upvotes: 40, label: 'Priya, Wei +10', waitingSec: 4000 }] })],
    ['empty', base({ queue: [], counts: { open: 0, answered: 4, parked: 0, questions: 9 } })],
    ['answering', base({ mode: { kind: 'answering', item: base().queue[0]!, startedAt: 0 } })],
    ['processing', base({ mode: { kind: 'processing', item: base().queue[0]!, seconds: 31 } })],
    ['review', base({ mode: { kind: 'review', item: base().queue[0]!, transcript: 't', draft: long } })],
    ['review error', base({ mode: { kind: 'review', item: base().queue[0]!, transcript: '', draft: '', error: 'No speech picked up. Swipe down to record again.' } })],
    ['ended', base({ status: 'ended' })],
  ]
  it.each(views)('%s screen fits the 576×288 lens', (_n, view) => {
    fits(render({ view, browsedAt: 0, confirmEnd: false, offline: false }, 65_000))
  })
  it('queue screen shows demand, headline and askers', () => {
    const s = render({ view: base(), browsedAt: 0, confirmEnd: false, offline: false, selectedId: 'q1' })
    expect(s.header).toMatch(/1\/2$/)
    expect(s.body).toContain('●●●●○  3 asked · +1 · 42s')
    expect(s.body).toContain('token unlock')
    expect(s.body).toContain('— Priya, Wei +1')
    expect(s.footer).toContain('tap answer')
  })
  it('recording timer counts from the local tap', () => {
    const v = base({ mode: { kind: 'answering', item: base().queue[0]!, startedAt: 0 } })
    const s = render({ view: v, browsedAt: 0, confirmEnd: false, offline: false, recordingSince: 1000 }, 63_000)
    expect(s.header.startsWith('● REC 1:02')).toBe(true)
    expect(s.header).toMatch(/4 people waiting$/)
  })
})

describe('gestures', () => {
  it('maps protobuf-omitted click (undefined) to tap', () => {
    expect(toGesture({ sysEvent: {} } as never)).toBe('tap')
    expect(toGesture({ sysEvent: { eventType: OsEventTypeList.DOUBLE_CLICK_EVENT } } as never)).toBe('double')
    expect(toGesture({ textEvent: { eventType: OsEventTypeList.SCROLL_TOP_EVENT } } as never)).toBe('up')
    expect(toGesture({ textEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } } as never)).toBe('down')
    expect(toGesture({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT } } as never)).toBe('hold')
    expect(toGesture({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as never)).toBe('exit')
    expect(toGesture({ audioEvent: { audioPcm: new Uint8Array(2) } } as never)).toBeNull()
  })
  it('debounces duplicate taps but not scrolls', () => {
    let t = 0
    const ok = debounce(220, () => t)
    expect(ok('tap')).toBe(true)
    t = 100
    expect(ok('tap')).toBe(false)
    expect(ok('down')).toBe(true)
    expect(ok('down')).toBe(true)
    t = 500
    expect(ok('tap')).toBe(true)
  })
})

describe('AudioUploader', () => {
  it('holds audio until ready, then uploads in order', async () => {
    const sent: number[] = []
    const u = new AudioUploader(async (b) => void sent.push(b.length), 3200)
    u.push(new Uint8Array(3200))
    u.push(new Uint8Array(3200))
    await u.flush()
    expect(sent).toEqual([])
    u.ready = true
    await u.flush()
    u.push(new Uint8Array(3200)) // triggers auto flush
    await u.flush()
    expect(sent).toEqual([6400, 3200])
    expect(u.sentBytes).toBe(9600)
  })
})

class FakeApi implements ApiLike {
  calls: string[] = []
  view: SessionView = base()
  private v(over: Partial<SessionView>) {
    this.view = { ...this.view, ...over, version: this.view.version + 1 }
    return this.view
  }
  async createSession() {
    this.calls.push('create')
    return { id: 's1', token: 't', bot: 'PodiumBot', view: this.view }
  }
  async state() {
    return this.view
  }
  async answer(id: string) {
    this.calls.push(`answer:${id}`)
    const item = this.view.queue.find((q) => q.id === id)!
    return this.v({ mode: { kind: 'answering', item, startedAt: 0 } })
  }
  async finish() {
    this.calls.push('finish')
    const m = this.view.mode as { item: SessionView['queue'][0] }
    return this.v({ mode: { kind: 'review', item: m.item, transcript: 'hi', draft: 'Unlock starts March 1.' } })
  }
  async send() {
    this.calls.push('send')
    return this.v({ mode: { kind: 'queue' }, queue: this.view.queue.slice(1) })
  }
  async rerecord() {
    this.calls.push('rerecord')
    const m = this.view.mode as { item: SessionView['queue'][0] }
    return this.v({ mode: { kind: 'answering', item: m.item, startedAt: 0 } })
  }
  async discard() {
    this.calls.push('discard')
    return this.v({ mode: { kind: 'queue' } })
  }
  async park(id: string) {
    this.calls.push(`park:${id}`)
    return this.v({ queue: this.view.queue.filter((q) => q.id !== id) })
  }
  async end() {
    this.calls.push('end')
    return this.v({ status: 'ended' })
  }
  async audio(pcm: Uint8Array) {
    this.calls.push(`audio:${pcm.length}`)
    return {}
  }
}

function setup() {
  const api = new FakeApi()
  const screens: Screen[] = []
  const mic: boolean[] = []
  let t = 100_000
  let exited = false
  const ctl = new Controller(api, {
    show: async (s) => void screens.push(s),
    mic: async (on) => void mic.push(on),
    exit: async () => void (exited = true),
    now: () => t,
  })
  ctl.apply(api.view)
  return { api, ctl, screens, mic, advance: (ms: number) => (t += ms), exited: () => exited }
}

describe('Controller', () => {
  it('tap → record → tap → review → tap sends, with mic on/off and audio uploaded', async () => {
    const { api, ctl, mic, screens } = setup()
    await ctl.handle('tap')
    expect(api.calls).toContain('answer:q1')
    expect(mic).toEqual([true])
    ctl.onAudio(new Uint8Array(32000))
    await ctl.uploader.flush()
    await ctl.handle('tap')
    expect(mic).toEqual([true, false])
    expect(api.calls.filter((c) => c.startsWith('audio')).reduce((n, c) => n + Number(c.split(':')[1]), 0)).toBe(32000)
    expect(screens.at(-1)!.header).toMatch(/^REPLY → 4 people/)
    await ctl.handle('tap')
    expect(api.calls.at(-1)).toBe('send')
    expect(ctl.ui.view!.mode.kind).toBe('queue')
    ctl.stop()
  })

  it('browsing pins selection; it snaps back to #1 after the sticky window', async () => {
    const { ctl, api, advance } = setup()
    await ctl.handle('down')
    expect(ctl.ui.selectedId).toBe('q2')
    ctl.apply({ ...api.view, version: 9 })
    expect(ctl.ui.selectedId).toBe('q2')
    advance(BROWSE_STICKY_MS + 1)
    ctl.apply({ ...api.view, version: 10 })
    expect(ctl.ui.selectedId).toBe('q1')
  })

  it('double-tap opens the menu; park and end are reachable without long-press', async () => {
    const { ctl, api } = setup()
    await ctl.handle('double')
    expect(ctl.ui.menu?.items.map((i) => i.action)).toEqual(['park', 'end', 'back', 'exit'])
    await ctl.handle('tap') // park
    expect(api.calls).toContain('park:q1')
    await ctl.handle('double')
    await ctl.handle('down') // → end
    await ctl.handle('tap')
    expect(ctl.ui.confirmEnd).toBe(true)
    await ctl.handle('tap')
    expect(api.calls.at(-1)).toBe('end')
    expect(ctl.ui.view!.status).toBe('ended')
  })

  it('swipe down while recording cancels and closes the mic', async () => {
    const { ctl, api, mic } = setup()
    await ctl.handle('tap')
    await ctl.handle('down')
    expect(api.calls.at(-1)).toBe('discard')
    expect(mic.at(-1)).toBe(false)
    expect(ctl.ui.view!.mode.kind).toBe('queue')
  })

  it('menu Exit calls the system exit dialog', async () => {
    const { ctl, exited } = setup()
    await ctl.handle('double')
    await ctl.handle('up') // wraps to last item: Exit
    await ctl.handle('tap')
    expect(exited()).toBe(true)
  })
})
