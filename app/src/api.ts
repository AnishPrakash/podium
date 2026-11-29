import type { SessionView } from './types'

export interface Creds {
  id: string
  token: string
}

export class Api {
  constructor(
    public base: string,
    public creds?: Creds,
  ) {}

  private async req<T>(path: string, init: RequestInit = {}, timeoutMs = 8000): Promise<T> {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      const res = await fetch(this.base.replace(/\/$/, '') + path, {
        ...init,
        signal: ctl.signal,
        headers: {
          ...(init.body && !(init.body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}),
          ...(this.creds ? { 'x-podium-token': this.creds.token } : {}),
          ...(init.headers ?? {}),
        },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText)
      return data as T
    } finally {
      clearTimeout(t)
    }
  }

  health() {
    return this.req<{ ok: boolean; telegram: boolean; bot: string | null; llm: boolean; stt: boolean; demo: boolean }>(
      '/api/health',
    )
  }

  async createSession() {
    const r = await this.req<{ id: string; token: string; bot: string | null; view: SessionView }>('/api/sessions', {
      method: 'POST',
    })
    this.creds = { id: r.id, token: r.token }
    return r
  }

  private path(p = '') {
    if (!this.creds) throw new ApiError(401, 'no session')
    return `/api/sessions/${this.creds.id}${p}`
  }

  state() {
    return this.req<SessionView>(this.path())
  }
  private post(action: string, body?: unknown) {
    return this.req<SessionView>(this.path('/' + action), { method: 'POST', body: JSON.stringify(body ?? {}) })
  }
  answer(clusterId: string) {
    return this.post('answer', { clusterId })
  }
  finish() {
    return this.post('finish')
  }
  send() {
    return this.post('send')
  }
  rerecord() {
    return this.post('rerecord')
  }
  discard() {
    return this.post('discard')
  }
  park(clusterId: string) {
    return this.post('park', { clusterId })
  }
  end() {
    return this.post('end')
  }
  draft(text: string) {
    return this.post('draft', { text })
  }
  audio(pcm: Uint8Array) {
    return this.req<{ ok: boolean; bytes: number }>(
      this.path('/audio'),
      { method: 'POST', body: pcm as BodyInit, headers: { 'content-type': 'application/octet-stream' } },
      15000,
    )
  }

  // demo-mode helpers (server must run with DEMO_MODE=1)
  demoBind() {
    return this.req<SessionView>(`/api/dev/sessions/${this.creds!.id}/bind`, { method: 'POST', body: '{}' })
  }
  demoAsk(name: string, text: string, replyTo?: number) {
    return this.req<{ msgId: number }>(`/api/dev/sessions/${this.creds!.id}/ask`, {
      method: 'POST',
      body: JSON.stringify({ name, text, replyTo }),
    })
  }
  demoChatlog() {
    return this.req<{ op: string; html?: string }[]>('/api/dev/chatlog')
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

/** Buffers mic PCM and uploads ~1 s chunks in order. Holds audio until `ready` (server confirmed). */
export class AudioUploader {
  private chunks: Uint8Array[] = []
  private size = 0
  private sending: Promise<void> = Promise.resolve()
  ready = false
  sentBytes = 0
  failed = 0

  constructor(
    private upload: (pcm: Uint8Array) => Promise<unknown>,
    private chunkBytes = 32000,
  ) {}

  push(pcm: Uint8Array) {
    this.chunks.push(pcm)
    this.size += pcm.length
    if (this.ready && this.size >= this.chunkBytes) void this.flush()
  }

  /** Upload everything buffered; resolves after all queued uploads finish. */
  flush(): Promise<void> {
    if (!this.ready || this.size === 0) return this.sending
    const buf = new Uint8Array(this.size)
    let o = 0
    for (const c of this.chunks) {
      buf.set(c, o)
      o += c.length
    }
    this.chunks = []
    this.size = 0
    this.sending = this.sending.then(async () => {
      try {
        await this.upload(buf)
        this.sentBytes += buf.length
      } catch {
        this.failed++
      }
    })
    return this.sending
  }

  reset() {
    this.chunks = []
    this.size = 0
    this.ready = false
    this.sentBytes = 0
    this.failed = 0
  }
}
