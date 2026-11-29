// Pure rendering: UiState → three strings (header / body / footer), measured with
// @evenrealities/pretext so text never overflows the 576×288 lens.

import { getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext'
import type { MenuItem, QueueItemView, Screen, UiState } from './types'

/** Container geometry. Line height on G2 is a fixed 27 px. */
export const LINE_H = 27
export const GEOM = {
  header: { x: 0, y: 0, w: 576, h: 35, pad: 4, border: 0 },
  body: { x: 0, y: 38, w: 576, h: 214, pad: 8, border: 1 },
  footer: { x: 0, y: 253, w: 576, h: 35, pad: 4, border: 0 },
} as const

const inner = (g: { w: number; pad: number; border: number }) => g.w - 2 * (g.pad + g.border)
export const HEADER_W = inner(GEOM.header)
export const BODY_W = inner(GEOM.body)
export const BODY_LINES = Math.floor((GEOM.body.h - 2 * (GEOM.body.pad + GEOM.body.border)) / LINE_H) // 7
const SPACE_W = getTextWidth(' ') || 5
/** Margin kept free at the right edge: the firmware wraps text that touches it. */
export const SAFETY_PX = 4

/** Left and right text on one line, right part flush right (G2 has no text alignment). */
export function spread(left: string, right: string, width = HEADER_W): string {
  const rw = right ? getTextWidth(right) : 0
  const minGap = right ? SPACE_W * 2 : 0
  const l = pxTruncate(left, Math.max(0, width - SAFETY_PX - rw - minGap))
  if (!right) return l
  // Kerning makes piecewise sums drift, so measure the assembled line and back off.
  // Keep a few px of margin: the firmware wraps a line that touches the edge.
  const limit = width - SAFETY_PX
  let n = Math.max(2, Math.floor((limit - getTextWidth(l) - rw) / SPACE_W))
  let line = l + ' '.repeat(n) + right
  while (n > 2 && (getTextWidth(line) > limit || measureTextWrap(line, width).lineCount > 1)) {
    n--
    line = l + ' '.repeat(n) + right
  }
  return line
}


export function lineCount(text: string, width = BODY_W - SAFETY_PX): number {
  if (text === '') return 1
  return measureTextWrap(text, width).lineCount
}

/** Truncate one paragraph to at most `maxLines` wrapped lines, ending with "…". */
export function clampLines(text: string, maxLines: number, width = BODY_W - SAFETY_PX): string {
  if (maxLines <= 0) return ''
  if (lineCount(text, width) <= maxLines) return text
  const words = text.split(' ')
  let lo = 0
  let hi = words.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (lineCount(words.slice(0, mid).join(' ') + '…', width) <= maxLines) lo = mid
    else hi = mid - 1
  }
  if (lo === 0) return pxTruncate(text, width)
  return words.slice(0, lo).join(' ').replace(/[,;:.\s]+$/, '') + '…'
}

/**
 * Lay out paragraphs top-down within the body's line budget. Each block has a max line
 * count; `flex` blocks take whatever is left after fixed blocks are placed.
 */
export function stack(blocks: { text: string; max?: number; flex?: boolean }[], budget = BODY_LINES): string {
  const fixed = blocks.filter((b) => !b.flex).reduce((n, b) => n + Math.min(lineCount(b.text), b.max ?? 99), 0)
  let left = budget
  const out: string[] = []
  for (const b of blocks) {
    const cap = b.flex ? Math.max(1, budget - fixed) : (b.max ?? 99)
    const t = clampLines(b.text, Math.min(cap, left))
    if (!t && b.text) break
    out.push(t)
    left -= lineCount(t)
    if (left <= 0) break
  }
  return out.join('\n')
}

export function mmss(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function ago(sec: number): string {
  if (sec < 60) return `${Math.max(1, Math.floor(sec))}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  return `${Math.floor(sec / 3600)}h`
}

/** ●●●○○ demand meter: distinct askers + upvotes, capped at 5. */
export function meter(item: QueueItemView): string {
  const n = Math.min(5, item.askers + item.upvotes)
  return '●'.repeat(n) + '○'.repeat(5 - n)
}

export function demandText(item: QueueItemView): string {
  const parts = [`${item.askers} asked`]
  if (item.upvotes) parts.push(`+${item.upvotes}`)
  parts.push(ago(item.waitingSec))
  return `${meter(item)}  ${parts.join(' · ')}`
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

export function menuItems(ui: UiState): MenuItem[] {
  const mode = ui.view?.mode.kind
  if (mode === 'answering' || mode === 'processing')
    return [
      { label: 'Cancel this answer', action: 'cancel' },
      { label: 'Back', action: 'back' },
      { label: 'Exit Podium', action: 'exit' },
    ]
  if (mode === 'review') {
    const r = ui.view!.mode as Extract<NonNullable<UiState['view']>['mode'], { kind: 'review' }>
    return [
      ...(r.draft ? [{ label: 'Send reply', action: 'send' as const }] : []),
      { label: 'Record again', action: 'rerecord' },
      { label: 'Drop reply, keep question open', action: 'drop' },
      { label: 'Back', action: 'back' },
    ]
  }
  if (ui.view?.status === 'live')
    return [
      ...(ui.view.queue.length ? [{ label: 'Park this question', action: 'park' as const }] : []),
      { label: 'End AMA & post recap', action: 'end' },
      { label: 'Back', action: 'back' },
      { label: 'Exit Podium', action: 'exit' },
    ]
  return [
    { label: 'Back', action: 'back' },
    { label: 'Exit Podium', action: 'exit' },
  ]
}

export function selectedIndex(ui: UiState): number {
  const q = ui.view?.queue ?? []
  const i = q.findIndex((x) => x.id === ui.selectedId)
  return i < 0 ? 0 : i
}

export function render(ui: UiState, now = Date.now()): Screen {
  const v = ui.view
  const title = v?.chatTitle ?? ''
  const offline = ui.offline ? 'offline' : ''
  const toast = ui.toast && ui.toast.until > now ? ui.toast.text : ''

  if (ui.menu) {
    const lines = ui.menu.items.map((m, i) => `${i === ui.menu!.index ? '›' : ' '} ${m.label}`)
    return { header: spread('PODIUM · MENU', offline), body: lines.join('\n'), footer: 'tap choose   ▲▼ move' }
  }

  if (!v) {
    return {
      header: spread('PODIUM', offline || 'connecting'),
      body: stack([{ text: 'Connecting to the Podium server…' }, { text: '' }, { text: ui.busy ?? 'Check the server URL in the phone app if this stays here.' }]),
      footer: '●● menu',
    }
  }

  if (v.status === 'pairing') {
    const bot = ui.botName ? `@${ui.botName}` : 'the Podium bot'
    return {
      header: spread('PODIUM', offline || 'not paired'),
      body: stack([
        { text: 'Link your Telegram group:', max: 1 },
        { text: `1. Add ${bot} to it as admin`, max: 1 },
        { text: '2. Send this message in the group:', max: 1 },
        { text: '' },
        { text: `          /podium ${v.code ?? '····'}`, max: 1 },
        { text: '' },
        { text: 'This screen updates by itself.', max: 1 },
      ]),
      footer: 'code refreshes every 15 min   ●● menu',
    }
  }

  if (v.status === 'ended') {
    return {
      header: spread('PODIUM · ENDED', offline),
      body: stack([
        { text: `Recap posted to ${title}.`, max: 2 },
        { text: '' },
        { text: `${v.counts.answered} answered · ${v.counts.questions} questions`, max: 1 },
        { text: v.counts.open + v.counts.parked ? `${v.counts.open + v.counts.parked} listed as not reached` : '', max: 1 },
      ]),
      footer: 'tap new session   ●● menu',
    }
  }

  const m = v.mode
  if (m.kind === 'answering') {
    const since = ui.recordingSince ?? m.startedAt
    const waiting = m.item.askers + m.item.upvotes
    return {
      header: spread(`● REC ${mmss((now - since) / 1000)}`, offline || `${people(waiting)} waiting`),
      body: stack([{ text: m.item.headline, max: 5 }, { text: '' }, { text: toast || 'Speak your answer.', max: 1 }]),
      footer: 'tap done   ▼ cancel   ●● menu',
    }
  }
  if (m.kind === 'processing') {
    return {
      header: spread('◌ DRAFTING REPLY', offline || (m.seconds ? `${Math.round(m.seconds)}s audio` : '')),
      body: stack([{ text: m.item.headline, max: 4 }, { text: '' }, { text: 'Transcribing and writing the reply…', max: 2 }]),
      footer: '▼ cancel   ●● menu',
    }
  }
  if (m.kind === 'review') {
    const n = m.item.askers + m.item.upvotes
    if (!m.draft) {
      return {
        header: spread('REPLY', offline || `to ${people(n)}`),
        body: stack([{ text: m.error ?? 'No reply drafted.', max: 3 }, { text: '' }, { text: m.item.headline, max: 3 }]),
        footer: 'tap record again   ●● menu',
      }
    }
    return {
      header: spread(`REPLY → ${people(n)}`, offline || `${m.draft.length} chars`),
      body: stack([{ text: m.draft, flex: true }]),
      footer: 'tap send   ▼ redo   ●● menu',
    }
  }

  // queue
  const answered = v.counts.answered ? `${v.counts.answered} done` : ''
  if (ui.confirmEnd) {
    return {
      header: spread(`● LIVE  ${title}`, offline || answered),
      body: stack([
        { text: 'End the AMA?', max: 1 },
        { text: '' },
        { text: `Podium posts a recap of ${v.counts.answered} ${v.counts.answered === 1 ? "answer" : "answers"} to ${title}. ${v.counts.open} still open will be listed as not reached.`, max: 4 },
      ]),
      footer: 'tap end   ▼ cancel',
    }
  }
  if (v.queue.length === 0) {
    return {
      header: spread(`● LIVE  ${title}`, offline || answered),
      body: stack([
        { text: 'Waiting for questions…', max: 1 },
        { text: '' },
        { text: 'The audience asks in the group, ending with “?”. Duplicates merge and +1 replies count as votes.', max: 3 },
        { text: '' },
        { text: toast || (v.counts.answered ? `${v.counts.answered} answered so far.` : ''), max: 1 },
      ]),
      footer: '●● menu   (end AMA there)',
    }
  }
  const i = selectedIndex(ui)
  const item = v.queue[i]!
  return {
    header: spread(`● LIVE  ${title}`, offline || `${i + 1}/${v.queue.length}${answered ? '  ' + answered : ''}`),
    body: stack([
      { text: demandText(item), max: 1 },
      { text: '' },
      { text: item.headline, flex: true },
      { text: '' },
      { text: toast || (item.label ? `— ${item.label}` : ''), max: 1 },
    ]),
    footer: `tap answer   ▲▼ ${v.queue.length > 1 ? 'next' : '   '}   ●● menu`,
  }
}
