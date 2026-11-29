// Minimal Telegram Bot API client (no SDK dependency) + the narrow interface Podium uses.

export interface TgUser {
  id: number
  is_bot: boolean
  first_name: string
  last_name?: string
  username?: string
}

export interface TgChat {
  id: number
  type: 'private' | 'group' | 'supergroup' | 'channel'
  title?: string
  username?: string
}

export interface TgMessage {
  message_id: number
  from?: TgUser
  sender_chat?: TgChat
  chat: TgChat
  date: number
  text?: string
  caption?: string
  reply_to_message?: TgMessage
}

export interface TgReactionUpdate {
  chat: TgChat
  message_id: number
  user?: TgUser
  new_reaction: { type: string; emoji?: string }[]
  old_reaction: { type: string; emoji?: string }[]
}

export interface TgUpdate {
  update_id: number
  message?: TgMessage
  message_reaction?: TgReactionUpdate
}

/** What the session layer needs from a chat platform. Faked in tests and in demo mode. */
export interface ChatPort {
  send(chatId: number, html: string, opts?: { replyTo?: number; silent?: boolean }): Promise<number | undefined>
  edit(chatId: number, msgId: number, html: string): Promise<void>
  pin(chatId: number, msgId: number): Promise<void>
  unpin(chatId: number, msgId: number): Promise<void>
  isAdmin(chatId: number, userId: number): Promise<boolean>
  /** Optional: react to a message (👀 = seen by Podium, 👌 = answered). */
  react?(chatId: number, msgId: number, emoji: string): Promise<void>
}

export function displayName(u: TgUser | undefined): string {
  if (!u) return 'Someone'
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || 'Someone'
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function mention(userId: number, name: string): string {
  return `<a href="tg://user?id=${userId}">${escapeHtml(name)}</a>`
}

/** Public link to a message, when Telegram can build one (supergroups / public groups). */
export function messageLink(chat: { id: number; username?: string }, msgId: number): string | null {
  if (chat.username) return `https://t.me/${chat.username}/${msgId}`
  const s = String(chat.id)
  if (s.startsWith('-100')) return `https://t.me/c/${s.slice(4)}/${msgId}`
  return null
}

export class TelegramBot implements ChatPort {
  private offset = 0
  private running = false
  me?: TgUser

  constructor(private token: string) {}

  private async call<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json()) as { ok: boolean; result: T; description?: string }
    if (!data.ok) throw new Error(`Telegram ${method}: ${data.description ?? res.status}`)
    return data.result
  }

  async init(): Promise<TgUser> {
    this.me = await this.call<TgUser>('getMe')
    return this.me
  }

  async send(chatId: number, html: string, opts: { replyTo?: number; silent?: boolean } = {}) {
    const msg = await this.call<TgMessage>('sendMessage', {
      chat_id: chatId,
      text: html.slice(0, 4096),
      parse_mode: 'HTML',
      disable_notification: opts.silent ?? false,
      link_preview_options: { is_disabled: true },
      ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    })
    return msg.message_id
  }

  async edit(chatId: number, msgId: number, html: string) {
    await this.call('editMessageText', {
      chat_id: chatId,
      message_id: msgId,
      text: html.slice(0, 4096),
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    }).catch((e) => console.warn('[tg] edit failed:', (e as Error).message))
  }

  async pin(chatId: number, msgId: number) {
    await this.call('pinChatMessage', { chat_id: chatId, message_id: msgId, disable_notification: true }).catch((e) =>
      console.warn('[tg] pin failed (is the bot an admin with "Pin messages"?):', (e as Error).message),
    )
  }

  async unpin(chatId: number, msgId: number) {
    await this.call('unpinChatMessage', { chat_id: chatId, message_id: msgId }).catch(() => {})
  }

  async react(chatId: number, msgId: number, emoji: string) {
    await this.call('setMessageReaction', {
      chat_id: chatId,
      message_id: msgId,
      reaction: [{ type: 'emoji', emoji }],
    }).catch(() => {}) // reactions can be disabled in a group; never fatal
  }

  async isAdmin(chatId: number, userId: number) {
    try {
      const m = await this.call<{ status: string }>('getChatMember', { chat_id: chatId, user_id: userId })
      return m.status === 'creator' || m.status === 'administrator'
    } catch {
      return false
    }
  }

  /** Long-poll loop. Each update is handed to `onUpdate`; errors back off and retry. */
  async poll(onUpdate: (u: TgUpdate) => Promise<void>) {
    this.running = true
    // Drop the backlog from before we started: the AMA starts now.
    try {
      const old = await this.call<TgUpdate[]>('getUpdates', { offset: -1, timeout: 0 })
      if (old.length) this.offset = old[old.length - 1]!.update_id + 1
    } catch {}
    while (this.running) {
      try {
        const updates = await this.call<TgUpdate[]>('getUpdates', {
          offset: this.offset,
          timeout: 25,
          allowed_updates: ['message', 'message_reaction'],
        })
        for (const u of updates) {
          this.offset = u.update_id + 1
          await onUpdate(u).catch((e) => console.error('[tg] handler error:', e))
        }
      } catch (e) {
        console.warn('[tg] poll error, retrying in 3s:', (e as Error).message)
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
  }

  stop() {
    this.running = false
  }
}

/** In-memory chat used in DEMO_MODE and tests: records what Podium would post. */
export class FakeChat implements ChatPort {
  private nextId = 10_000
  log: { op: string; chatId: number; msgId?: number; html?: string; replyTo?: number }[] = []
  admins = new Set<number>()

  async send(chatId: number, html: string, opts: { replyTo?: number } = {}) {
    const msgId = this.nextId++
    this.log.push({ op: 'send', chatId, msgId, html, replyTo: opts.replyTo })
    return msgId
  }
  async edit(chatId: number, msgId: number, html: string) {
    this.log.push({ op: 'edit', chatId, msgId, html })
  }
  async pin(chatId: number, msgId: number) {
    this.log.push({ op: 'pin', chatId, msgId })
  }
  async unpin(chatId: number, msgId: number) {
    this.log.push({ op: 'unpin', chatId, msgId })
  }
  async react(chatId: number, msgId: number, emoji: string) {
    this.log.push({ op: 'react', chatId, msgId, html: emoji })
  }
  async isAdmin(_chatId: number, userId: number) {
    return this.admins.has(userId)
  }
}
