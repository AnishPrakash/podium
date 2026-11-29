// Glasses-side controller: gestures → actions, polling, mic, and redraws.
// All platform pieces are injected, so test/controller.test.ts drives it with fakes.

import { AudioUploader } from './api'
import { menuItems, render } from './layout'
import type { Gesture, MenuItem, Screen, SessionView, UiState } from './types'

export interface ApiLike {
  createSession(): Promise<{ id: string; token: string; bot: string | null; view: SessionView }>
  state(): Promise<SessionView>
  answer(id: string): Promise<SessionView>
  finish(): Promise<SessionView>
  send(): Promise<SessionView>
  rerecord(): Promise<SessionView>
  discard(): Promise<SessionView>
  park(id: string): Promise<SessionView>
  end(): Promise<SessionView>
  audio(pcm: Uint8Array): Promise<unknown>
}

export interface Platform {
  show(screen: Screen): Promise<void>
  mic(on: boolean): Promise<void>
  exit(): Promise<void>
  /** Mirror for the phone-side page. */
  onChange?(ui: UiState): void
  now?(): number
}

/** Snap back to the top question if the host hasn't browsed for this long. */
export const BROWSE_STICKY_MS = 20_000

export class Controller {
  ui: UiState = { browsedAt: 0, confirmEnd: false, offline: false }
  readonly uploader: AudioUploader
  private pollTimer?: ReturnType<typeof setTimeout>
  private tickTimer?: ReturnType<typeof setInterval>
  private stopped = false
  private failures = 0
  private actionChain: Promise<void> = Promise.resolve()

  constructor(
    private api: ApiLike,
    private p: Platform,
  ) {
    this.uploader = new AudioUploader((pcm) => this.api.audio(pcm))
  }

  private now() {
    return this.p.now?.() ?? Date.now()
  }

  async start() {
    await this.redraw()
    try {
      const r = await this.api.createSession()
      this.ui.botName = r.bot
      this.apply(r.view)
    } catch {
      this.ui.offline = true
      this.ui.busy = 'Could not reach the server. Retrying…'
    }
    await this.redraw()
    this.schedulePoll(0)
    this.tickTimer = setInterval(() => {
      if (this.ui.view?.mode.kind === 'answering' || (this.ui.toast && this.ui.toast.until > this.now())) void this.redraw()
    }, 1000)
  }

  stop() {
    this.stopped = true
    if (this.pollTimer) clearTimeout(this.pollTimer)
    if (this.tickTimer) clearInterval(this.tickTimer)
  }

  private schedulePoll(ms: number) {
    if (this.stopped) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => void this.poll(), ms)
  }

  async poll() {
    try {
      if (!this.ui.view) {
        const r = await this.api.createSession()
        this.ui.botName = r.bot
        this.apply(r.view)
      } else {
        this.apply(await this.api.state())
      }
      this.failures = 0
      if (this.ui.offline) this.ui.offline = false
    } catch {
      this.failures++
      if (this.failures >= 2) this.ui.offline = true
    }
    await this.redraw()
    const kind = this.ui.view?.mode.kind
    this.schedulePoll(kind === 'processing' ? 700 : kind === 'answering' ? 3000 : this.ui.offline ? 4000 : 1500)
  }

  /** Merge a fresh server view into UI state (keeps the host's selection stable). */
  apply(v: SessionView) {
    const prev = this.ui.view
    if (prev && prev.version === v.version && prev.id === v.id) return
    this.ui.view = v
    this.ui.busy = undefined
    const q = v.queue
    const stillThere = q.some((x) => x.id === this.ui.selectedId)
    const stale = this.now() - this.ui.browsedAt > BROWSE_STICKY_MS
    if (!stillThere || stale) this.ui.selectedId = q[0]?.id
    if (v.mode.kind !== 'answering') this.ui.recordingSince = undefined
    if (v.status !== 'live') this.ui.confirmEnd = false
  }

  async redraw() {
    this.p.onChange?.(this.ui)
    await this.p.show(render(this.ui, this.now()))
  }

  private toast(text: string, ms = 2500) {
    this.ui.toast = { text, until: this.now() + ms }
  }

  /** Serialize actions so a double input can't race two API calls. */
  handle(g: Gesture): Promise<void> {
    this.actionChain = this.actionChain.then(() => this.dispatch(g)).catch((e) => {
      console.error('[podium] action failed', e)
      this.toast('Something went wrong. Try again.')
      return this.redraw()
    })
    return this.actionChain
  }

  private async run(fn: () => Promise<SessionView>) {
    this.apply(await fn())
  }

  private async dispatch(g: Gesture) {
    const ui = this.ui
    const v = ui.view

    if (g === 'exit') {
      await this.stopRecording(false)
      return
    }
    if (g === 'background' || g === 'release') return
    if (g === 'foreground') {
      await this.poll()
      return
    }

    // Menu (double tap anywhere)
    if (ui.menu) {
      if (g === 'up') ui.menu.index = (ui.menu.index - 1 + ui.menu.items.length) % ui.menu.items.length
      else if (g === 'down') ui.menu.index = (ui.menu.index + 1) % ui.menu.items.length
      else if (g === 'double') ui.menu = undefined
      else if (g === 'tap') {
        const item = ui.menu.items[ui.menu.index]!
        ui.menu = undefined
        await this.menuAction(item)
      }
      return this.redraw()
    }
    if (g === 'double') {
      ui.menu = { items: menuItems(ui), index: 0 }
      return this.redraw()
    }

    if (!v) return
    if (v.status === 'ended') {
      if (g === 'tap') {
        ui.view = undefined
        await this.redraw()
        await this.poll()
      }
      return
    }
    if (v.status !== 'live') return

    const m = v.mode
    if (m.kind === 'queue') {
      if (ui.confirmEnd) {
        if (g === 'tap') {
          ui.confirmEnd = false
          await this.run(() => this.api.end())
        } else if (g === 'down' || g === 'up') ui.confirmEnd = false
        return this.redraw()
      }
      const q = v.queue
      if (q.length === 0) {
        if (g === 'hold') ui.confirmEnd = true
        return this.redraw()
      }
      const i = Math.max(0, q.findIndex((x) => x.id === ui.selectedId))
      if (g === 'down' || g === 'up') {
        const j = g === 'down' ? Math.min(q.length - 1, i + 1) : Math.max(0, i - 1)
        ui.selectedId = q[j]!.id
        ui.browsedAt = this.now()
        return this.redraw()
      }
      if (g === 'hold') {
        await this.run(() => this.api.park(q[i]!.id))
        this.toast('Parked. It goes in the recap.')
        return this.redraw()
      }
      if (g === 'tap') return this.startRecording(q[i]!.id)
      return
    }

    if (m.kind === 'answering') {
      if (g === 'tap') return this.finishRecording()
      if (g === 'down') return this.cancel()
      return
    }
    if (m.kind === 'processing') {
      if (g === 'down') return this.cancel()
      return
    }
    if (m.kind === 'review') {
      if (g === 'tap') {
        if (m.draft) {
          await this.run(() => this.api.send())
          this.toast(`Sent to ${m.item.askers + m.item.upvotes > 1 ? 'everyone who asked' : 'the asker'}`)
          return this.redraw()
        }
        return this.rerecord()
      }
      if (g === 'down') return this.rerecord()
      if (g === 'hold') return this.cancel()
    }
  }

  private async menuAction(item: MenuItem) {
    const v = this.ui.view
    switch (item.action) {
      case 'back':
        return
      case 'exit':
        return this.p.exit()
      case 'park': {
        const id = this.ui.selectedId ?? v?.queue[0]?.id
        if (id) await this.run(() => this.api.park(id))
        this.toast('Parked. It goes in the recap.')
        return
      }
      case 'end':
        this.ui.confirmEnd = true
        return
      case 'cancel':
      case 'drop':
        return this.cancel()
      case 'send':
        await this.run(() => this.api.send())
        return
      case 'rerecord':
        return this.rerecord()
    }
  }

  /** Mic opens on the tap itself; audio is buffered until the server confirms. */
  private async startRecording(clusterId: string) {
    this.uploader.reset()
    this.ui.recordingSince = this.now()
    await this.p.mic(true)
    try {
      await this.run(() => this.api.answer(clusterId))
      this.uploader.ready = true
      void this.uploader.flush()
    } catch (e) {
      await this.p.mic(false)
      this.ui.recordingSince = undefined
      throw e
    }
    await this.redraw()
  }

  private async stopRecording(flush: boolean) {
    await this.p.mic(false)
    if (flush) await this.uploader.flush()
    this.uploader.ready = false
  }

  private async finishRecording() {
    await this.stopRecording(true)
    await this.run(() => this.api.finish())
    await this.redraw()
    this.schedulePoll(500)
  }

  private async rerecord() {
    this.uploader.reset()
    this.ui.recordingSince = this.now()
    await this.p.mic(true)
    await this.run(() => this.api.rerecord())
    this.uploader.ready = true
    void this.uploader.flush()
    await this.redraw()
  }

  private async cancel() {
    await this.stopRecording(false)
    this.uploader.reset()
    await this.run(() => this.api.discard())
    this.toast('Back to the queue.')
    await this.redraw()
  }

  /** Mic PCM from the glasses (16 kHz s16le mono, ~100 ms per event). */
  onAudio(pcm: Uint8Array) {
    if (this.ui.recordingSince === undefined) return
    this.uploader.push(pcm)
  }
}
