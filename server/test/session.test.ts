import { beforeEach, describe, expect, it } from 'vitest'
import { type Brain, heuristicSummary, parseJsonObject } from '../src/ai.js'
import { heuristicHeadline, heuristicMatch } from '../src/questions.js'
import { Podium, PodiumError, type Session } from '../src/session.js'
import { FakeChat, type TgMessage } from '../src/telegram.js'
import { pcmRms, pcmToWav } from '../src/wav.js'

const CHAT = { id: -100123, type: 'supergroup' as const, title: 'TON AMA' }
const HOST = { id: 1, is_bot: false, first_name: 'Anish' }

class StubBrain implements Brain {
  hasLlm = false
  hasStt = true
  transcripts: string[] = []
  async classify(text: string, open: Parameters<Brain['classify']>[1]) {
    return { clusterId: heuristicMatch(text, open), headline: heuristicHeadline(text) }
  }
  async summarize(_h: string, t: string) {
    return `SUMMARY: ${t}`
  }
  async transcribe() {
    return this.transcripts.shift() ?? ''
  }
}

let msgId = 1
const msg = (from: number, name: string, text: string, replyTo?: number): TgMessage => ({
  message_id: msgId++,
  from: { id: from, is_bot: false, first_name: name },
  chat: CHAT,
  date: 0,
  text,
  ...(replyTo ? { reply_to_message: { message_id: replyTo, chat: CHAT, date: 0 } } : {}),
})

/** 1 s of a loud 440 Hz tone: passes the silence check. */
const tone = (sec = 1) => {
  const n = 16000 * sec
  const b = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 16000)), i * 2)
  return b
}

describe('Podium session', () => {
  let chat: FakeChat
  let brain: StubBrain
  let podium: Podium
  let s: Session

  beforeEach(async () => {
    chat = new FakeChat()
    chat.admins.add(HOST.id)
    brain = new StubBrain()
    podium = new Podium(chat, brain, { maxAnswerBytes: 16000 * 2 * 30 })
    s = podium.create()
    await podium.onUpdate({ update_id: 1, message: { ...msg(HOST.id, 'Anish', `/podium ${s.code}`), from: HOST } })
  })

  it('binds only for an admin with the right code', async () => {
    expect(s.status).toBe('live')
    expect(s.hostName).toBe('Anish')
    const s2 = podium.create()
    await podium.onUpdate({ update_id: 2, message: msg(77, 'Mallory', `/podium ${s2.code}`) })
    expect(s2.status).toBe('pairing')
    expect(chat.log.at(-1)?.html).toMatch(/Only group admins/)
  })

  it('merges duplicate questions, counts upvotes, ignores the host and chatter', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'When does the token unlock happen?'))
    const first = s.clusters[0]!.questions[0]!.msgId
    await podium.ingestMessage(s, msg(3, 'Arjun', 'when will tokens unlock??'))
    await podium.ingestMessage(s, msg(4, 'Meera', 'Will you support Ledger wallets?'))
    await podium.ingestMessage(s, msg(5, 'Ravi', '+1', first))
    await podium.ingestMessage(s, msg(6, 'Sam', 'gm everyone'))
    await podium.ingestMessage(s, { ...msg(HOST.id, 'Anish', 'Any more questions?'), from: HOST })

    const v = podium.view(s)
    expect(v.counts).toMatchObject({ open: 2, questions: 3 })
    expect(v.queue[0]).toMatchObject({ askers: 2, upvotes: 1, label: 'Priya, Arjun' })
    expect(v.queue[1]?.headline).toBe('Will you support Ledger wallets?')
    expect(chat.log.filter((l) => l.op === 'react' && l.html === '👀')).toHaveLength(3)
  })

  it('runs the full answer flow: pin → record → transcribe → reply to every asker → unpin', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'When does the token unlock happen?'))
    await podium.ingestMessage(s, msg(3, 'Arjun', 'when will tokens unlock??'))
    const id = podium.view(s).queue[0]!.id

    await podium.startAnswer(s, id)
    expect(podium.view(s).mode.kind).toBe('answering')
    const pinned = chat.log.find((l) => l.op === 'pin')
    expect(pinned).toBeDefined()

    podium.appendAudio(s, tone(1))
    podium.appendAudio(s, tone(1))
    brain.transcripts.push('The unlock starts on March 1st with a 12 month linear vest.')
    await podium.finishAnswer(s)

    const v = podium.view(s)
    expect(v.mode).toMatchObject({ kind: 'review', draft: 'SUMMARY: The unlock starts on March 1st with a 12 month linear vest.' })

    await podium.send(s)
    const reply = chat.log.filter((l) => l.op === 'send').at(-1)!
    expect(reply.replyTo).toBe(s.clusters[0]!.questions[0]!.msgId)
    expect(reply.html).toContain('tg://user?id=2')
    expect(reply.html).toContain('tg://user?id=3')
    expect(reply.html).toContain('March 1st')
    expect(chat.log.some((l) => l.op === 'unpin' && l.msgId === pinned!.msgId)).toBe(true)
    expect(chat.log.some((l) => l.op === 'edit' && l.html?.startsWith('✅'))).toBe(true)
    expect(podium.view(s)).toMatchObject({ mode: { kind: 'queue' }, counts: { open: 0, answered: 1 } })
  })

  it('flags silence instead of sending an empty reply, and lets the host re-record', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'Is there an airdrop for testers?'))
    await podium.startAnswer(s, podium.view(s).queue[0]!.id)
    podium.appendAudio(s, Buffer.alloc(32000)) // 1 s of silence
    await podium.finishAnswer(s)
    const v = podium.view(s)
    expect(v.mode.kind).toBe('review')
    if (v.mode.kind === 'review') expect(v.mode.error).toMatch(/No speech/)
    await expect(podium.send(s)).rejects.toBeInstanceOf(PodiumError)
    podium.rerecord(s)
    expect(podium.view(s).mode.kind).toBe('answering')
  })

  it('discard while processing drops the late result', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'Is there an airdrop for testers?'))
    await podium.startAnswer(s, podium.view(s).queue[0]!.id)
    podium.appendAudio(s, tone(1))
    brain.transcripts.push('late')
    const p = podium.finishAnswer(s)
    await podium.discard(s)
    await p
    expect(podium.view(s).mode.kind).toBe('queue')
    expect(s.clusters[0]!.status).toBe('open')
  })

  it('caps answer length', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'Is there an airdrop for testers?'))
    await podium.startAnswer(s, podium.view(s).queue[0]!.id)
    expect(() => podium.appendAudio(s, Buffer.alloc(16000 * 2 * 31))).toThrow(/too long/)
  })

  it('parks questions and posts a recap on /podium_end', async () => {
    await podium.ingestMessage(s, msg(2, 'Priya', 'When does the token unlock happen?'))
    await podium.ingestMessage(s, msg(4, 'Meera', 'Will you support Ledger wallets?'))
    const [top, second] = podium.view(s).queue
    await podium.startAnswer(s, top!.id)
    await podium.finishWithTranscript(s, 'March 1st.')
    await podium.send(s)
    podium.park(s, second!.id)
    await podium.onUpdate({ update_id: 9, message: { ...msg(HOST.id, 'Anish', '/podium_end'), from: HOST } })
    expect(s.status).toBe('ended')
    const recap = chat.log.at(-1)!.html!
    expect(recap).toMatch(/AMA recap/)
    expect(recap).toContain('SUMMARY: March 1st.')
    expect(recap).toMatch(/Not reached \(1\)/)
  })

  it('rejects a bad token', () => {
    expect(() => podium.get(s.id, 'nope')).toThrow(PodiumError)
  })
})

describe('ai helpers', () => {
  it('parses JSON out of chatty model output', () => {
    expect(parseJsonObject('Sure!\n```json\n{"duplicate_of": null, "headline": "When is mainnet?"}\n```')).toEqual({
      duplicate_of: null,
      headline: 'When is mainnet?',
    })
    expect(parseJsonObject('no json')).toBeNull()
  })
  it('heuristic summary trims at a sentence boundary', () => {
    const t = 'Um so the unlock is March 1st. '.repeat(20)
    const s = heuristicSummary(t)
    expect(s.length).toBeLessThanOrEqual(280)
    expect(s).not.toMatch(/\bum\b/i)
    expect(s.endsWith('.')).toBe(true)
  })
})

describe('wav', () => {
  it('writes a valid 44-byte header', () => {
    const w = pcmToWav(Buffer.alloc(3200))
    expect(w.subarray(0, 4).toString()).toBe('RIFF')
    expect(w.readUInt32LE(24)).toBe(16000)
    expect(w.readUInt32LE(40)).toBe(3200)
    expect(w.length).toBe(3244)
  })
  it('measures loudness', () => {
    expect(pcmRms(Buffer.alloc(3200))).toBe(0)
    expect(pcmRms(tone())).toBeGreaterThan(0.1)
  })
})
