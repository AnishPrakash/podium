import cors from 'cors'
import express, { type NextFunction, type Request, type Response } from 'express'
import { OpenAiCompatBrain } from './ai.js'
import { config } from './config.js'
import { Podium, PodiumError, type Session } from './session.js'
import { type ChatPort, FakeChat, TelegramBot, type TgMessage } from './telegram.js'

/** Chat id used for the built-in fake audience (DEMO_MODE). Real Telegram chats never use it. */
export const DEMO_CHAT_ID = -42

/** Routes the demo chat to an in-memory log and everything else to Telegram. */
class ChatRouter implements ChatPort {
  constructor(
    private real: ChatPort | null,
    public fake: FakeChat,
  ) {}
  private pick(chatId: number): ChatPort {
    if (chatId === DEMO_CHAT_ID || !this.real) return this.fake
    return this.real
  }
  send(c: number, h: string, o?: { replyTo?: number; silent?: boolean }) {
    return this.pick(c).send(c, h, o)
  }
  edit(c: number, m: number, h: string) {
    return this.pick(c).edit(c, m, h)
  }
  pin(c: number, m: number) {
    return this.pick(c).pin(c, m)
  }
  unpin(c: number, m: number) {
    return this.pick(c).unpin(c, m)
  }
  isAdmin(c: number, u: number) {
    return this.pick(c).isAdmin(c, u)
  }
  async react(c: number, m: number, e: string) {
    await this.pick(c).react?.(c, m, e)
  }
}

const bot = config.telegramToken ? new TelegramBot(config.telegramToken) : null
const fake = new FakeChat()
const brain = new OpenAiCompatBrain(config)
const podium = new Podium(new ChatRouter(bot, fake), brain, { maxAnswerBytes: config.maxAnswerBytes })

const app = express()
app.use(cors({ origin: true, allowedHeaders: ['content-type', 'x-podium-token'] }))
app.use(express.json({ limit: '64kb' }))

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown> | unknown) => (req: Request, res: Response, next: NextFunction) =>
    Promise.resolve(fn(req, res)).catch(next)

function session(req: Request): Session {
  const token = String(req.header('x-podium-token') ?? req.query.token ?? '')
  return podium.get(String(req.params.id), token)
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    telegram: Boolean(bot?.me),
    bot: bot?.me?.username ?? null,
    llm: brain.hasLlm,
    stt: brain.hasStt,
    demo: config.demoMode,
  })
})

app.post('/api/sessions', (_req, res) => {
  const s = podium.create()
  res.json({ id: s.id, token: s.token, bot: bot?.me?.username ?? null, view: podium.view(s) })
})

app.get('/api/sessions/:id', (req, res) => {
  res.json(podium.view(session(req)))
})

app.post(
  '/api/sessions/:id/answer',
  wrap(async (req, res) => {
    const s = session(req)
    await podium.startAnswer(s, String(req.body?.clusterId ?? ''))
    res.json(podium.view(s))
  }),
)

app.post('/api/sessions/:id/audio', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
  const s = session(req)
  if (!Buffer.isBuffer(req.body)) throw new PodiumError(400, 'expected raw PCM body')
  podium.appendAudio(s, req.body)
  res.json({ ok: true, bytes: s.pcmBytes })
})

app.post('/api/sessions/:id/finish', (req, res) => {
  const s = session(req)
  void podium.finishAnswer(s) // runs in background; the view shows "processing"
  res.json(podium.view(s))
})

app.post('/api/sessions/:id/draft', (req, res) => {
  const s = session(req)
  podium.setDraft(s, String(req.body?.text ?? ''))
  res.json(podium.view(s))
})

for (const action of ['send', 'rerecord', 'discard', 'end'] as const) {
  app.post(
    `/api/sessions/:id/${action}`,
    wrap(async (req, res) => {
      const s = session(req)
      await podium[action](s)
      res.json(podium.view(s))
    }),
  )
}

app.post('/api/sessions/:id/park', (req, res) => {
  const s = session(req)
  podium.park(s, String(req.body?.clusterId ?? ''))
  res.json(podium.view(s))
})

// ───────────── demo mode: a scripted audience without Telegram (for the simulator) ─────────────
if (config.demoMode) {
  let demoMsgId = 1
  const demoUsers = new Map<string, number>()
  const userId = (name: string) => {
    if (!demoUsers.has(name)) demoUsers.set(name, 900_000 + demoUsers.size)
    return demoUsers.get(name)!
  }
  const demoChat = { id: DEMO_CHAT_ID, type: 'supergroup' as const, title: 'TON Builders AMA (demo)' }

  app.post(
    '/api/dev/sessions/:id/bind',
    wrap(async (req, res) => {
      const s = session(req)
      const host = String(req.body?.host ?? 'Anish')
      await podium.bind(s.code, { id: DEMO_CHAT_ID, title: demoChat.title }, { id: 1, name: host })
      res.json(podium.view(s))
    }),
  )

  app.post(
    '/api/dev/sessions/:id/ask',
    wrap(async (req, res) => {
      const s = session(req)
      const name = String(req.body?.name ?? 'Guest')
      const text = String(req.body?.text ?? '')
      const replyTo = req.body?.replyTo ? Number(req.body.replyTo) : undefined
      const msg: TgMessage = {
        message_id: demoMsgId++,
        from: { id: userId(name), is_bot: false, first_name: name },
        chat: demoChat,
        date: Math.floor(Date.now() / 1000),
        text,
        ...(replyTo ? { reply_to_message: { message_id: replyTo, chat: demoChat, date: 0 } } : {}),
      }
      await podium.ingestMessage(s, msg)
      res.json({ msgId: msg.message_id, version: s.version })
    }),
  )

  app.post(
    '/api/dev/sessions/:id/transcript',
    wrap(async (req, res) => {
      const s = session(req)
      await podium.finishWithTranscript(s, String(req.body?.text ?? ''))
      res.json(podium.view(s))
    }),
  )

  app.get('/api/dev/chatlog', (_req, res) => {
    res.json(fake.log.slice(-50))
  })

  /** Newest session id, so the audience script can find the session the simulator just made. */
  app.get('/api/dev/latest', (_req, res) => {
    const s = podium.latest()
    res.json(s ? { id: s.id, token: s.token, status: s.status } : null)
  })
}

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof PodiumError) return res.status(err.status).json({ error: err.message })
  console.error(err)
  res.status(500).json({ error: 'internal error' })
})

async function main() {
  if (bot) {
    const me = await bot.init()
    podium.botUsername = me.username ?? podium.botUsername
    console.log(`[tg] bot @${me.username} polling`)
    void bot.poll((u) => podium.onUpdate(u))
  } else {
    console.log('[tg] TELEGRAM_BOT_TOKEN not set: Telegram disabled', config.demoMode ? '(demo audience enabled)' : '')
  }
  app.listen(config.port, () => {
    console.log(
      `[podium] http://localhost:${config.port}  llm=${brain.hasLlm ? config.llm.model : 'heuristic'}  stt=${
        brain.hasStt ? config.stt.model : 'off'
      }  demo=${config.demoMode}`,
    )
  })
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
