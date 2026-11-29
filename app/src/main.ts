import { type EvenAppBridge, waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import { Api } from './api'
import { Controller, type Platform } from './controller'
import { DEMO_AUDIENCE, runDemoAudience } from './demo-script'
import { debounce, GlassesDisplay, toGesture } from './glasses'
import { render } from './layout'
import type { Gesture, Screen, UiState } from './types'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

function backendUrl(): string {
  const q = new URLSearchParams(location.search).get('api')
  if (q) {
    try {
      localStorage.setItem('podium.api', q)
    } catch {}
    return q
  }
  try {
    const saved = localStorage.getItem('podium.api')
    if (saved) return saved
  } catch {}
  return (import.meta.env.VITE_PODIUM_API as string | undefined) || `${location.protocol}//${location.hostname}:8787`
}

/** Bridge if we're inside the Even app / simulator; null in a plain browser (preview mode). */
async function findBridge(ms = 2500): Promise<EvenAppBridge | null> {
  return Promise.race([waitForEvenAppBridge().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))])
}

function paintLens(s: Screen) {
  $('lens-h').textContent = s.header
  $('lens-b').textContent = s.body
  $('lens-f').textContent = s.footer
}

function escape(s: string) {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
}

async function main() {
  const api = new Api(backendUrl())
  $<HTMLInputElement>('api-url').value = api.base

  const bridge = await findBridge()
  const display = bridge ? new GlassesDisplay(bridge) : null
  $('mode').textContent = bridge ? 'connected to G2' : 'browser preview · keys: ↑ ↓ Enter, D = double-tap'

  const platform: Platform = {
    async show(s) {
      paintLens(s)
      if (display) await display.show(s)
    },
    async mic(on) {
      if (display) await display.mic(on)
      else if (on) toastPhone('Preview mode has no glasses mic. Use “Type answer” below.')
    },
    async exit() {
      if (display) await display.exit()
    },
    onChange: (ui) => phoneUpdate(ui),
  }

  const ctl = new Controller(api, platform)
  const accept = debounce()
  const fire = (g: Gesture) => {
    if (accept(g)) void ctl.handle(g)
  }

  if (bridge) {
    bridge.onEvenHubEvent((ev) => {
      if (ev.audioEvent?.audioPcm) {
        ctl.onAudio(ev.audioEvent.audioPcm)
        return
      }
      const g = toGesture(ev)
      if (g) fire(g)
    })
  }

  // Keyboard + on-page buttons drive the same controller (browser preview / demo video).
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'TEXTAREA' || (e.target as HTMLElement).tagName === 'INPUT') return
    const map: Record<string, Gesture> = { ArrowUp: 'up', ArrowDown: 'down', Enter: 'tap', ' ': 'tap', d: 'double', h: 'hold' }
    const g = map[e.key]
    if (g) {
      e.preventDefault()
      fire(g)
    }
  })
  document.querySelectorAll<HTMLButtonElement>('[data-g]').forEach((b) =>
    b.addEventListener('click', () => fire(b.dataset.g as Gesture)),
  )

  // ── phone-side page ──
  api
    .health()
    .then((h) => {
      $('ai').textContent = `${h.telegram ? `@${h.bot}` : 'Telegram off'} · ${h.llm ? 'AI triage' : 'heuristic triage'} · ${
        h.stt ? 'voice on' : 'voice off'
      }`
      $('demo').hidden = !h.demo
    })
    .catch(() => ($('ai').textContent = 'server unreachable'))

  function toastPhone(t: string) {
    const el = $('toast')
    el.textContent = t
    el.hidden = false
    setTimeout(() => (el.hidden = true), 3500)
  }

  function phoneUpdate(ui: UiState) {
    paintLens(render(ui))
    const v = ui.view
    $('status').textContent = !v ? 'connecting…' : v.status === 'live' ? `live in ${v.chatTitle}` : v.status
    $('pair').hidden = v?.status !== 'pairing'
    if (v?.code) $('code').textContent = `/podium ${v.code}`
    $('bot').textContent = ui.botName ? `@${ui.botName}` : 'your Podium bot'

    const review = v?.mode.kind === 'review' ? v.mode : null
    $('review').hidden = !review && v?.mode.kind !== 'answering'
    const ta = $<HTMLTextAreaElement>('draft')
    if (review && document.activeElement !== ta) ta.value = review.draft
    $('transcript').textContent = review?.transcript ? `Heard: “${review.transcript}”` : ''
    $<HTMLButtonElement>('type-answer').hidden = v?.mode.kind !== 'answering'
    $<HTMLButtonElement>('save-draft').hidden = !review

    const counts = v?.counts
    $('counts').textContent = counts ? `${counts.open} open · ${counts.answered} answered · ${counts.questions} ${counts.questions === 1 ? "question" : "questions"}` : ''
    $('answered').innerHTML = (v?.answered ?? [])
      .map((a) => `<li><b>${escape(a.headline)}</b><br>${escape(a.summary)}</li>`)
      .join('')
  }

  $('save-draft').addEventListener('click', async () => {
    await api.draft($<HTMLTextAreaElement>('draft').value)
    await ctl.poll()
    toastPhone('Draft updated. Tap on the glasses to send.')
  })

  $('type-answer').addEventListener('click', async () => {
    const text = prompt('Type what you would have said:')
    if (!text || !api.creds) return
    await fetch(`${api.base}/api/dev/sessions/${api.creds.id}/transcript`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-podium-token': api.creds.token },
      body: JSON.stringify({ text }),
    })
    await platform.mic(false)
    await ctl.poll()
  })

  $('api-save').addEventListener('click', () => {
    try {
      localStorage.setItem('podium.api', $<HTMLInputElement>('api-url').value.trim())
    } catch {}
    location.reload()
  })

  $('demo-bind').addEventListener('click', async () => {
    await api.demoBind()
    await ctl.poll()
  })
  $('demo-run').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement
    btn.disabled = true
    if (ctl.ui.view?.status === 'pairing') await api.demoBind()
    const log = $('chatlog')
    log.innerHTML = ''
    await runDemoAudience(
      (n, t, r) => api.demoAsk(n, t, r),
      (l) => {
        log.insertAdjacentHTML('beforeend', `<li><b>${escape(l.name)}</b> ${escape(l.text)}</li>`)
        void ctl.poll()
      },
    ).finally(() => (btn.disabled = false))
  })
  $('demo-count').textContent = String(DEMO_AUDIENCE.length)

  await ctl.start()
}

void main()
