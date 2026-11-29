// Podium session state machine. One session = one host + one bound Telegram group.
//
//   pairing ──/podium <code> by a group admin──▶ live
//   live.mode: queue ─tap─▶ answering ─tap─▶ processing ─(STT+LLM)─▶ review ─tap─▶ queue (+reply sent)
//                              ▲                                   │
//                              └────────────── re-record ◀─────────┘
//   any answering/processing/review ─discard─▶ queue          live ─end─▶ ended (+recap posted)

import { randomBytes, randomInt } from 'node:crypto'
import type { Brain } from './ai.js'
import {
  addUpvote,
  askerLabel,
  askers,
  type Cluster,
  extractQuestion,
  isUpvoteText,
  rankOpen,
} from './questions.js'
import {
  type ChatPort,
  displayName,
  escapeHtml,
  mention,
  messageLink,
  type TgMessage,
  type TgUpdate,
} from './telegram.js'
import { pcmRms, pcmSeconds, pcmToWav } from './wav.js'

export type Mode =
  | { kind: 'queue' }
  | { kind: 'answering'; clusterId: string; startedAt: number; pinnedMsgId?: number }
  | { kind: 'processing'; clusterId: string; pinnedMsgId?: number; seconds: number; job: number }
  | {
      kind: 'review'
      clusterId: string
      pinnedMsgId?: number
      transcript: string
      draft: string
      error?: string
    }

export interface BoundChat {
  id: number
  title: string
  username?: string
}

export interface Session {
  id: string
  token: string
  code: string
  codeExpiresAt: number
  createdAt: number
  status: 'pairing' | 'live' | 'ended'
  chat?: BoundChat
  hostUserId?: number
  hostName?: string
  liveSince?: number
  clusters: Cluster[]
  names: Map<number, string>
  mode: Mode
  pcm: Buffer[]
  pcmBytes: number
  version: number
  seq: number
  job: number
  chain: Promise<void>
  recapMsgId?: number
}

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
  status: Session['status']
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

const CODE_TTL_MS = 15 * 60_000
const MAX_MENTIONS = 12
const ACK_EMOJI = '👀'

export class PodiumError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

export class Podium {
  private sessions = new Map<string, Session>()
  private byChat = new Map<number, string>()
  botUsername = 'PodiumBot'

  constructor(
    private chat: ChatPort,
    private brain: Brain,
    private opts: { maxAnswerBytes: number; now?: () => number } = { maxAnswerBytes: 16000 * 2 * 600 },
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now()
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  create(): Session {
    const s: Session = {
      id: randomBytes(6).toString('hex'),
      token: randomBytes(18).toString('base64url'),
      code: this.freshCode(),
      codeExpiresAt: this.now() + CODE_TTL_MS,
      createdAt: this.now(),
      status: 'pairing',
      clusters: [],
      names: new Map(),
      mode: { kind: 'queue' },
      pcm: [],
      pcmBytes: 0,
      version: 1,
      seq: 0,
      job: 0,
      chain: Promise.resolve(),
    }
    this.sessions.set(s.id, s)
    return s
  }

  get(id: string, token: string): Session {
    const s = this.sessions.get(id)
    if (!s || s.token !== token) throw new PodiumError(404, 'session not found')
    return s
  }

  /** Test/demo helper: look up without a token. */
  peek(id: string): Session | undefined {
    return this.sessions.get(id)
  }

  /** Demo helper: most recently created session that hasn't ended. */
  latest(): Session | undefined {
    return [...this.sessions.values()].filter((s) => s.status !== 'ended').sort((a, b) => b.createdAt - a.createdAt)[0]
  }

  private freshCode(): string {
    const live = new Set([...this.sessions.values()].filter((s) => s.status === 'pairing').map((s) => s.code))
    for (;;) {
      const c = String(randomInt(1000, 10000))
      if (!live.has(c)) return c
    }
  }

  private bump(s: Session) {
    s.version++
  }

  /** Bind a pairing session to a group. Called for `/podium <code>` from a group admin. */
  async bind(code: string, chat: BoundChat, host: { id: number; name: string }): Promise<Session | null> {
    const s = [...this.sessions.values()].find(
      (x) => x.status === 'pairing' && x.code === code && x.codeExpiresAt > this.now(),
    )
    if (!s) return null
    const prev = this.byChat.get(chat.id)
    if (prev && prev !== s.id) {
      const old = this.sessions.get(prev)
      if (old && old.status === 'live') old.status = 'ended'
    }
    s.status = 'live'
    s.chat = chat
    s.hostUserId = host.id
    s.hostName = host.name
    s.liveSince = this.now()
    this.byChat.set(chat.id, s.id)
    this.bump(s)
    await this.chat.send(
      chat.id,
      `🎤 <b>Podium is live</b> — ${escapeHtml(host.name)} is taking questions.\n\n` +
        `Ask here and end with <b>?</b> (or start with /ask). Reply <b>+1</b> to a question you also want answered.\n` +
        `Duplicate questions are merged; everyone who asked gets the answer.`,
    )
    return s
  }

  // ───────────────────────────── Telegram ingest ─────────────────────────────

  async onUpdate(u: TgUpdate): Promise<void> {
    if (u.message_reaction) return this.onReaction(u)
    const m = u.message
    if (!m || !m.text) return
    const text = m.text.trim()
    const isGroup = m.chat.type === 'group' || m.chat.type === 'supergroup'

    if (!isGroup) {
      if (/^\/(start|help)/.test(text)) {
        await this.chat.send(
          m.chat.id,
          `👋 I'm Podium. Add me to your group as an <b>admin</b> (with “Pin messages”), open Podium on your Even G2, ` +
            `then send the code shown on your glasses in the group: <code>/podium 1234</code>.`,
        )
      }
      return
    }

    const cmd = text.match(/^\/(\w+)(?:@(\w+))?\s*(.*)$/s)
    if (cmd && cmd[2] && cmd[2].toLowerCase() !== this.botUsername.toLowerCase()) return // for another bot
    if (cmd && cmd[1] === 'podium') return this.onPodiumCommand(m, (cmd[3] ?? '').trim())
    if (cmd && (cmd[1] === 'podium_end' || cmd[1] === 'podiumend')) return this.onEndCommand(m)

    const sid = this.byChat.get(m.chat.id)
    const s = sid ? this.sessions.get(sid) : undefined
    if (!s || s.status !== 'live') return
    await this.ingestMessage(s, m)
  }

  private async onPodiumCommand(m: TgMessage, arg: string) {
    const from = m.from
    if (!from) return
    const code = arg.match(/\d{4}/)?.[0]
    if (!code) {
      await this.chat.send(m.chat.id, 'Open Podium on your G2 glasses and send the 4-digit code shown there: <code>/podium 1234</code>', {
        replyTo: m.message_id,
      })
      return
    }
    if (!(await this.chat.isAdmin(m.chat.id, from.id))) {
      await this.chat.send(m.chat.id, 'Only group admins can start Podium.', { replyTo: m.message_id })
      return
    }
    const s = await this.bind(
      code,
      { id: m.chat.id, title: m.chat.title ?? 'this group', username: m.chat.username },
      { id: from.id, name: displayName(from) },
    )
    if (!s) await this.chat.send(m.chat.id, 'That code is not valid or has expired. Check your glasses.', { replyTo: m.message_id })
  }

  private async onEndCommand(m: TgMessage) {
    const sid = this.byChat.get(m.chat.id)
    const s = sid ? this.sessions.get(sid) : undefined
    if (!s || s.status !== 'live' || !m.from) return
    if (!(await this.chat.isAdmin(m.chat.id, m.from.id))) return
    await this.end(s)
  }

  /** Public for demo mode: same path as a real Telegram message. */
  async ingestMessage(s: Session, m: TgMessage): Promise<void> {
    const from = m.from
    if (!from || from.is_bot || m.sender_chat) return
    if (from.id === s.hostUserId) return // the host saying "any questions?" is not a question
    const name = displayName(from)
    s.names.set(from.id, name)

    // "+1" as a reply to a question → upvote its cluster
    if (m.reply_to_message && isUpvoteText(m.text ?? '')) {
      const c = this.clusterOfMessage(s, m.reply_to_message.message_id)
      if (c && c.status === 'open' && addUpvote(c, from.id)) {
        c.lastActivityAt = this.now()
        this.bump(s)
      }
      return
    }

    const q = extractQuestion(m.text ?? '')
    if (!q) return

    // Serialize classification per session so two near-simultaneous duplicates merge.
    s.chain = s.chain.then(() => this.classifyAndAdd(s, m.message_id, from.id, name, q)).catch((e) =>
      console.error('[podium] ingest failed:', e),
    )
    await s.chain
  }

  private async classifyAndAdd(s: Session, msgId: number, userId: number, name: string, text: string) {
    const open = s.clusters.filter((c) => c.status === 'open')
    const { clusterId, headline } = await this.brain.classify(text, open)
    const now = this.now()
    const question = { msgId, userId, name, text, at: now }
    const target = clusterId ? s.clusters.find((c) => c.id === clusterId && c.status === 'open') : undefined
    if (target) {
      target.questions.push(question)
      target.upvoters = target.upvoters.filter((u) => u !== userId)
      target.lastActivityAt = now
    } else {
      s.clusters.push({
        id: `q${++s.seq}`,
        headline,
        questions: [question],
        upvoters: [],
        createdAt: now,
        lastActivityAt: now,
        status: 'open',
      })
    }
    this.bump(s)
    if (s.chat) await this.chat.react?.(s.chat.id, msgId, ACK_EMOJI)
  }

  private async onReaction(u: TgUpdate) {
    const r = u.message_reaction!
    const sid = this.byChat.get(r.chat.id)
    const s = sid ? this.sessions.get(sid) : undefined
    if (!s || s.status !== 'live' || !r.user || r.user.is_bot) return
    if (r.new_reaction.length === 0 || r.old_reaction.length > 0) return // only count the first reaction
    const c = this.clusterOfMessage(s, r.message_id)
    if (c && c.status === 'open' && addUpvote(c, r.user.id)) {
      s.names.set(r.user.id, displayName(r.user))
      c.lastActivityAt = this.now()
      this.bump(s)
    }
  }

  private clusterOfMessage(s: Session, msgId: number): Cluster | undefined {
    return s.clusters.find((c) => c.questions.some((q) => q.msgId === msgId))
  }

  private cluster(s: Session, id: string): Cluster {
    const c = s.clusters.find((x) => x.id === id)
    if (!c) throw new PodiumError(404, 'question not found')
    return c
  }

  private requireLive(s: Session) {
    if (s.status !== 'live') throw new PodiumError(409, `session is ${s.status}`)
  }

  // ───────────────────────────── host actions (from the glasses) ─────────────────────────────

  async startAnswer(s: Session, clusterId: string) {
    this.requireLive(s)
    if (s.mode.kind !== 'queue') throw new PodiumError(409, `already ${s.mode.kind}`)
    const c = this.cluster(s, clusterId)
    if (c.status !== 'open') throw new PodiumError(409, 'question is not open')
    s.pcm = []
    s.pcmBytes = 0
    s.mode = { kind: 'answering', clusterId, startedAt: this.now() }
    this.bump(s)
    const n = askers(c).length + c.upvoters.length
    const msgId = await this.chat.send(
      s.chat!.id,
      `🎙 <b>Now answering</b>${n > 1 ? ` · asked by ${n}` : ''}\n${escapeHtml(c.headline)}`,
      { silent: true },
    )
    if (msgId) {
      await this.chat.pin(s.chat!.id, msgId)
      if (s.mode.kind === 'answering' && s.mode.clusterId === clusterId) s.mode.pinnedMsgId = msgId
    }
  }

  appendAudio(s: Session, chunk: Buffer) {
    if (s.mode.kind !== 'answering') throw new PodiumError(409, 'not recording')
    if (s.pcmBytes + chunk.length > this.opts.maxAnswerBytes) throw new PodiumError(413, 'answer too long')
    s.pcm.push(chunk)
    s.pcmBytes += chunk.length
  }

  /** Stop recording; transcription + summary run in the background, the view shows "processing". */
  finishAnswer(s: Session): Promise<void> {
    if (s.mode.kind !== 'answering') throw new PodiumError(409, 'not recording')
    const { clusterId, pinnedMsgId } = s.mode
    const pcm = Buffer.concat(s.pcm)
    s.pcm = []
    const seconds = pcmSeconds(pcm.length)
    const job = ++s.job
    s.mode = { kind: 'processing', clusterId, pinnedMsgId, seconds, job }
    this.bump(s)
    return this.process(s, job, clusterId, pinnedMsgId, pcm)
  }

  private async process(s: Session, job: number, clusterId: string, pinnedMsgId: number | undefined, pcm: Buffer) {
    const c = this.cluster(s, clusterId)
    let transcript = ''
    let draft = ''
    let error: string | undefined
    try {
      if (pcmSeconds(pcm.length) < 0.7 || pcmRms(pcm) < 0.002) {
        error = 'No speech picked up. Swipe down to record again.'
      } else if (!this.brain.hasStt) {
        error = 'Speech-to-text is not configured. Type the reply on your phone.'
      } else {
        transcript = await this.brain.transcribe(pcmToWav(pcm))
        if (!transcript) error = 'Could not hear an answer. Swipe down to record again.'
        else draft = await this.brain.summarize(c.headline, transcript, askers(c).length)
      }
    } catch (e) {
      error = 'Transcription failed. Swipe down to retry.'
      console.error('[podium] process failed:', e)
    }
    // The host may have discarded while we were working.
    if (s.mode.kind !== 'processing' || s.mode.job !== job) return
    s.mode = { kind: 'review', clusterId, pinnedMsgId, transcript, draft, error }
    this.bump(s)
  }

  /** Demo/testing: finish an answer from a typed transcript instead of audio. */
  async finishWithTranscript(s: Session, transcript: string) {
    if (s.mode.kind !== 'answering') throw new PodiumError(409, 'not recording')
    const { clusterId, pinnedMsgId } = s.mode
    const job = ++s.job
    s.mode = { kind: 'processing', clusterId, pinnedMsgId, seconds: 0, job }
    this.bump(s)
    const c = this.cluster(s, clusterId)
    const draft = await this.brain.summarize(c.headline, transcript, askers(c).length)
    if (s.mode.kind !== 'processing' || s.mode.job !== job) return
    s.mode = { kind: 'review', clusterId, pinnedMsgId, transcript, draft }
    this.bump(s)
  }

  /** Replace the AI draft (typed on the phone, or a dev-mode transcript). */
  setDraft(s: Session, text: string) {
    if (s.mode.kind !== 'review') throw new PodiumError(409, 'nothing to edit')
    s.mode.draft = text.trim().slice(0, 1000)
    s.mode.error = undefined
    this.bump(s)
  }

  async send(s: Session) {
    this.requireLive(s)
    if (s.mode.kind !== 'review') throw new PodiumError(409, 'nothing to send')
    const { clusterId, draft, transcript, pinnedMsgId } = s.mode
    if (!draft.trim()) throw new PodiumError(422, 'empty reply')
    const c = this.cluster(s, clusterId)
    const chatId = s.chat!.id

    const people = [...askers(c), ...c.upvoters.map((id) => ({ userId: id, name: s.names.get(id) ?? 'someone' }))]
    const tagged = people.slice(0, MAX_MENTIONS).map((p) => mention(p.userId, p.name))
    const extra = people.length - tagged.length
    const html =
      `🎙 <b>${escapeHtml(c.headline)}</b>\n\n${escapeHtml(draft)}\n\n` +
      `<i>— ${escapeHtml(s.hostName ?? 'host')}, via Podium.</i> Asked by ${tagged.join(', ')}${extra > 0 ? ` +${extra}` : ''}`
    const replyMsgId = await this.chat.send(chatId, html, { replyTo: c.questions[0]?.msgId })

    c.status = 'answered'
    c.answer = { transcript, summary: draft, replyMsgId, answeredAt: this.now() }
    s.mode = { kind: 'queue' }
    this.bump(s)

    if (pinnedMsgId) {
      const link = replyMsgId && s.chat ? messageLink(s.chat, replyMsgId) : null
      await this.chat.unpin(chatId, pinnedMsgId)
      await this.chat.edit(
        chatId,
        pinnedMsgId,
        `✅ <b>Answered</b>: ${escapeHtml(c.headline)}${link ? ` — <a href="${link}">read</a>` : ''}`,
      )
    }
    for (const q of c.questions.slice(0, 10)) await this.chat.react?.(chatId, q.msgId, '👌')
  }

  rerecord(s: Session) {
    if (s.mode.kind !== 'review') throw new PodiumError(409, 'nothing to re-record')
    const { clusterId, pinnedMsgId } = s.mode
    s.pcm = []
    s.pcmBytes = 0
    s.mode = { kind: 'answering', clusterId, startedAt: this.now(), pinnedMsgId }
    this.bump(s)
  }

  async discard(s: Session) {
    if (s.mode.kind === 'queue') return
    const pinned = s.mode.pinnedMsgId
    s.mode = { kind: 'queue' }
    s.pcm = []
    s.pcmBytes = 0
    this.bump(s)
    if (pinned && s.chat) {
      await this.chat.unpin(s.chat.id, pinned)
      await this.chat.edit(s.chat.id, pinned, '⏸ Back in the queue for now.')
    }
  }

  /** Park a question: hidden from the queue, listed as unanswered in the recap. */
  park(s: Session, clusterId: string) {
    this.requireLive(s)
    const c = this.cluster(s, clusterId)
    if (c.status === 'open') {
      c.status = 'parked'
      this.bump(s)
    }
  }

  async end(s: Session) {
    if (s.status !== 'live') return
    await this.discard(s)
    s.status = 'ended'
    this.bump(s)
    if (s.chat) {
      this.byChat.delete(s.chat.id)
      s.recapMsgId = await this.chat.send(s.chat.id, this.recapHtml(s))
    }
  }

  recapHtml(s: Session): string {
    const answered = s.clusters.filter((c) => c.status === 'answered')
    const left = s.clusters.filter((c) => c.status !== 'answered')
    const total = s.clusters.reduce((n, c) => n + c.questions.length, 0)
    let html = `📋 <b>AMA recap</b> — ${answered.length} answered · ${total} questions from ${new Set(
      s.clusters.flatMap((c) => c.questions.map((q) => q.userId)),
    ).size} people\n`
    answered.forEach((c, i) => {
      const link = c.answer?.replyMsgId && s.chat ? messageLink(s.chat, c.answer.replyMsgId) : null
      html += `\n<b>${i + 1}. ${escapeHtml(c.headline)}</b>\n${escapeHtml(c.answer?.summary ?? '')}${link ? ` <a href="${link}">↗</a>` : ''}\n`
    })
    if (left.length) {
      html += `\n<i>Not reached (${left.length}):</i> ` + left.slice(0, 8).map((c) => escapeHtml(c.headline)).join(' · ')
    }
    return html.length > 4000 ? html.slice(0, 3990) + '…' : html
  }

  // ───────────────────────────── view for the glasses ─────────────────────────────

  view(s: Session): SessionView {
    const now = this.now()
    if (s.status === 'pairing' && s.codeExpiresAt <= now) {
      s.code = this.freshCode()
      s.codeExpiresAt = now + CODE_TTL_MS
      this.bump(s)
    }
    const item = (c: Cluster): QueueItemView => {
      const a = askers(c)
      return {
        id: c.id,
        headline: c.headline,
        askers: a.length,
        upvotes: c.upvoters.length,
        label: askerLabel(a),
        waitingSec: Math.round((now - c.createdAt) / 1000),
      }
    }
    let mode: SessionView['mode'] = { kind: 'queue' }
    if (s.mode.kind !== 'queue') {
      const it = item(this.cluster(s, s.mode.clusterId))
      if (s.mode.kind === 'answering') mode = { kind: 'answering', item: it, startedAt: s.mode.startedAt }
      else if (s.mode.kind === 'processing') mode = { kind: 'processing', item: it, seconds: s.mode.seconds }
      else mode = { kind: 'review', item: it, transcript: s.mode.transcript, draft: s.mode.draft, error: s.mode.error }
    }
    return {
      id: s.id,
      status: s.status,
      version: s.version,
      code: s.status === 'pairing' ? s.code : undefined,
      chatTitle: s.chat?.title,
      hostName: s.hostName,
      liveSince: s.liveSince,
      ai: { llm: this.brain.hasLlm, stt: this.brain.hasStt },
      counts: {
        open: s.clusters.filter((c) => c.status === 'open').length,
        answered: s.clusters.filter((c) => c.status === 'answered').length,
        parked: s.clusters.filter((c) => c.status === 'parked').length,
        questions: s.clusters.reduce((n, c) => n + c.questions.length, 0),
      },
      queue: rankOpen(s.clusters, now).slice(0, 20).map(item),
      mode,
      answered: s.clusters
        .filter((c) => c.status === 'answered')
        .map((c) => ({ headline: c.headline, summary: c.answer?.summary ?? '' })),
    }
  }
}
