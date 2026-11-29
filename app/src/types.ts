// Mirror of the server's SessionView (server/src/session.ts). Kept as a copy so the
// WebView bundle has no dependency on server code.

export interface QueueItemView {
  id: string
  headline: string
  askers: number
  upvotes: number
  label: string
  waitingSec: number
}

export interface SessionView {
  id: string
  status: 'pairing' | 'live' | 'ended'
  version: number
  code?: string
  chatTitle?: string
  hostName?: string
  liveSince?: number
  ai: { llm: boolean; stt: boolean }
  counts: { open: number; answered: number; parked: number; questions: number }
  queue: QueueItemView[]
  mode:
    | { kind: 'queue' }
    | { kind: 'answering'; item: QueueItemView; startedAt: number }
    | { kind: 'processing'; item: QueueItemView; seconds: number }
    | { kind: 'review'; item: QueueItemView; transcript: string; draft: string; error?: string }
  answered: { headline: string; summary: string }[]
}

export type Gesture = 'tap' | 'double' | 'up' | 'down' | 'hold' | 'release' | 'foreground' | 'background' | 'exit'

export interface MenuItem {
  label: string
  action: 'park' | 'end' | 'exit' | 'back' | 'cancel' | 'send' | 'rerecord' | 'drop'
}

/** Local UI state that lives only on the glasses side. */
export interface UiState {
  view?: SessionView
  botName?: string | null
  selectedId?: string
  /** Last time the host browsed the queue manually (ms). Until it goes stale, selection doesn't snap to #1. */
  browsedAt: number
  menu?: { items: MenuItem[]; index: number }
  confirmEnd: boolean
  offline: boolean
  /** Local recording start (ms), set the instant the host taps, before the server confirms. */
  recordingSince?: number
  busy?: string
  toast?: { text: string; until: number }
}

export interface Screen {
  header: string
  body: string
  footer: string
}
