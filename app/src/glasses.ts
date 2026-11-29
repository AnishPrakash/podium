// Even Hub bridge glue: one page of three text containers, flicker-free updates,
// serialized bridge calls with timeouts, and event → Gesture normalization.

import {
  AudioInputSource,
  CreateStartUpPageContainer,
  type EvenAppBridge,
  type EvenHubEvent,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk'
import { GEOM } from './layout'
import type { Gesture, Screen } from './types'

const IDS = { header: 1, body: 2, footer: 3 } as const
const NAMES = { header: 'hdr', body: 'body', footer: 'ftr' } as const
type Part = keyof typeof IDS

/** Normalize the SDK's event shapes. Protobuf drops zero values, so a click arrives as `undefined`. */
export function toGesture(ev: EvenHubEvent): Gesture | null {
  if (ev.audioEvent) return null
  if (ev.textEvent) {
    const t = ev.textEvent.eventType ?? OsEventTypeList.CLICK_EVENT
    if (t === OsEventTypeList.SCROLL_TOP_EVENT) return 'up'
    if (t === OsEventTypeList.SCROLL_BOTTOM_EVENT) return 'down'
    if (t === OsEventTypeList.CLICK_EVENT) return 'tap'
    if (t === OsEventTypeList.DOUBLE_CLICK_EVENT) return 'double'
    return null
  }
  if (ev.sysEvent) {
    if (ev.sysEvent.imuData) return null
    const t = ev.sysEvent.eventType ?? OsEventTypeList.CLICK_EVENT
    switch (t) {
      case OsEventTypeList.CLICK_EVENT:
        return 'tap'
      case OsEventTypeList.DOUBLE_CLICK_EVENT:
        return 'double'
      case OsEventTypeList.SCROLL_TOP_EVENT:
        return 'up'
      case OsEventTypeList.SCROLL_BOTTOM_EVENT:
        return 'down'
      case OsEventTypeList.FOREGROUND_ENTER_EVENT:
        return 'foreground'
      case OsEventTypeList.FOREGROUND_EXIT_EVENT:
        return 'background'
      case OsEventTypeList.ABNORMAL_EXIT_EVENT:
      case OsEventTypeList.SYSTEM_EXIT_EVENT:
        return 'exit'
      case OsEventTypeList.LONG_PRESS_EVENT: // SDK 0.0.14+, hardware only
        return 'hold'
      case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
        return 'release'
    }
  }
  return null
}

/** Drops a gesture repeated within `ms` (some hosts deliver a click on two channels). */
export function debounce(ms = 220, now = () => Date.now()) {
  let last: { g: Gesture; t: number } | null = null
  return (g: Gesture): boolean => {
    const t = now()
    if (last && last.g === g && t - last.t < ms && g !== 'up' && g !== 'down') return false
    last = { g, t }
    return true
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))])
}

export class GlassesDisplay {
  private chain: Promise<unknown> = Promise.resolve()
  private shown: Record<Part, string> = { header: '', body: '', footer: '' }
  private created = false

  constructor(private bridge: EvenAppBridge) {}

  /** Serialize every bridge call: concurrent BLE calls can drop the connection. */
  private q<T>(fn: () => Promise<T>, fallback: T, ms = 4000): Promise<T> {
    const next = this.chain.then(() => withTimeout(fn(), ms, fallback))
    this.chain = next.catch(() => {})
    return next
  }

  private container(part: Part, content: string) {
    const g = GEOM[part]
    return new TextContainerProperty({
      xPosition: g.x,
      yPosition: g.y,
      width: g.w,
      height: g.h,
      borderWidth: g.border,
      borderColor: part === 'body' ? 6 : 0,
      borderRadius: part === 'body' ? 6 : 0,
      paddingLength: g.pad,
      containerID: IDS[part],
      containerName: NAMES[part],
      content: content || ' ',
      isEventCapture: part === 'body' ? 1 : 0,
    })
  }

  async show(s: Screen) {
    if (!this.created) {
      const res = await this.q(
        () =>
          this.bridge.createStartUpPageContainer(
            new CreateStartUpPageContainer({
              containerTotalNum: 3,
              textObject: [this.container('header', s.header), this.container('body', s.body), this.container('footer', s.footer)],
            }),
          ),
        -1 as never,
        8000,
      )
      this.created = res === 0
      if (!this.created) {
        // The startup page can only be created once per app launch. After a WebView reload
        // (or Vite HMR) it already exists, so take it over with a rebuild instead.
        const ok = await this.q(
          () =>
            this.bridge.rebuildPageContainer(
              new RebuildPageContainer({
                containerTotalNum: 3,
                textObject: [this.container('header', s.header), this.container('body', s.body), this.container('footer', s.footer)],
              }),
            ),
          false,
          8000,
        )
        this.created = ok === true
        if (!this.created) console.error('[podium] could not create or rebuild the page:', res)
      }
      if (this.created) this.shown = { ...s }
      return
    }
    for (const part of ['header', 'body', 'footer'] as Part[]) {
      const text = s[part] || ' '
      if (this.shown[part] === text) continue
      this.shown[part] = text
      await this.q(
        () =>
          this.bridge.textContainerUpgrade(
            new TextContainerUpgrade({
              containerID: IDS[part],
              containerName: NAMES[part],
              contentOffset: 0,
              contentLength: 0,
              content: text,
            }),
          ),
        false,
      )
    }
  }

  get ready() {
    return this.created
  }

  mic(on: boolean) {
    return this.q(() => this.bridge.audioControl(on, AudioInputSource.Glasses), false).then(() => {})
  }

  exit() {
    return this.q(() => this.bridge.shutDownPageContainer(1), false).then(() => {})
  }
}
