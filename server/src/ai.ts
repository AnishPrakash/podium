// LLM + speech-to-text, behind one interface with deterministic fallbacks.
// Everything works without keys (heuristics), and gets better with them.

import type { Config } from './config.js'
import { type Cluster, heuristicHeadline, heuristicMatch } from './questions.js'

export interface Brain {
  /** Decide whether a new question duplicates an open cluster, and give it a short headline. */
  classify(text: string, open: Cluster[]): Promise<{ clusterId: string | null; headline: string }>
  /** Turn the host's spoken answer into a short chat reply. */
  summarize(headline: string, transcript: string, askerCount: number): Promise<string>
  /** Speech-to-text for a WAV buffer. */
  transcribe(wav: Buffer): Promise<string>
  readonly hasLlm: boolean
  readonly hasStt: boolean
}

const TIMEOUT_MS = 20_000

async function withTimeout<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  let t: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, rej) => {
        t = setTimeout(() => rej(new Error(`timeout after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (t) clearTimeout(t)
  }
}

/** Pull the first JSON object out of a model reply (tolerates ```json fences and chatter). */
export function parseJsonObject(s: string): Record<string, unknown> | null {
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(s.slice(start, end + 1))
  } catch {
    return null
  }
}

/** Fallback summary: first sentences of the transcript up to ~280 chars. */
export function heuristicSummary(transcript: string, max = 280): string {
  const t = transcript
    .replace(/\s+/g, ' ')
    .replace(/\b(um+|uh+|erm+)\b[,.]?\s*/gi, '')
    .replace(/\b(you know|i mean),?\s*/gi, '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/([.!?])\s*,\s*/g, '$1 ')
    .replace(/(^|[.!?]\s+)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase())
    .trim()
  if (t.length <= max) return t
  const sentences = t.split(/(?<=[.!?])\s+/)
  let out = ''
  for (const s of sentences) {
    if ((out + ' ' + s).trim().length > max) break
    out = (out + ' ' + s).trim()
  }
  return out || t.slice(0, max - 1).trimEnd() + '…'
}

export class OpenAiCompatBrain implements Brain {
  constructor(private cfg: Config) {}

  get hasLlm() {
    return Boolean(this.cfg.llm.apiKey)
  }
  get hasStt() {
    return Boolean(this.cfg.stt.apiKey)
  }

  private async chat(system: string, user: string, maxTokens = 200): Promise<string> {
    const res = await withTimeout(
      fetch(`${this.cfg.llm.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.cfg.llm.apiKey}`,
          'x-title': 'Podium for Even G2',
        },
        body: JSON.stringify({
          model: this.cfg.llm.model,
          temperature: 0.2,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      }),
    )
    if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    return data.choices?.[0]?.message?.content ?? ''
  }

  async classify(text: string, open: Cluster[]) {
    const fallback = () => ({ clusterId: heuristicMatch(text, open), headline: heuristicHeadline(text) })
    if (!this.hasLlm) return fallback()
    const list = open.slice(0, 25).map((c) => ({ id: c.id, q: c.headline }))
    try {
      const reply = await this.chat(
        'You triage audience questions for a live AMA host who reads them on tiny smart-glasses. ' +
          'Reply with JSON only: {"duplicate_of": "<id or null>", "headline": "<question rewritten as one short question, max 70 chars, keep key nouns/numbers, no greetings>"}. ' +
          'Mark duplicate only if answering the existing question would fully answer the new one.',
        JSON.stringify({ new_question: text, open_questions: list }),
        700, // headroom for reasoning models (e.g. gpt-oss); short-answer models stop early anyway
      )
      const j = parseJsonObject(reply)
      if (!j) return fallback()
      const dup = typeof j.duplicate_of === 'string' && open.some((c) => c.id === j.duplicate_of) ? j.duplicate_of : null
      const headline =
        typeof j.headline === 'string' && j.headline.trim().length >= 4
          ? j.headline.trim().slice(0, 90)
          : heuristicHeadline(text)
      return { clusterId: dup, headline }
    } catch (e) {
      console.warn('[ai] classify fell back:', (e as Error).message)
      return fallback()
    }
  }

  async summarize(headline: string, transcript: string, askerCount: number) {
    if (!transcript.trim()) return ''
    if (!this.hasLlm) return heuristicSummary(transcript)
    try {
      const out = await this.chat(
        'You turn a speaker\'s spoken answer into a Telegram reply posted under the audience question. ' +
          'Write in the speaker\'s first person, plain text, max 280 characters, keep every concrete fact, date and number, ' +
          'drop filler and hedging, no greetings, no hashtags, no emojis. Output only the reply text.',
        `Question (asked by ${askerCount} people): ${headline}\n\nSpoken answer transcript:\n${transcript}`,
        900,
      )
      const s = out.trim().replace(/^["']|["']$/g, '')
      return s ? s.slice(0, 400) : heuristicSummary(transcript)
    } catch (e) {
      console.warn('[ai] summarize fell back:', (e as Error).message)
      return heuristicSummary(transcript)
    }
  }

  async transcribe(wav: Buffer) {
    if (!this.hasStt) return ''
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'answer.wav')
    form.append('model', this.cfg.stt.model)
    form.append('response_format', 'json')
    const res = await withTimeout(
      fetch(`${this.cfg.stt.baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.stt.apiKey}` },
        body: form,
      }),
      60_000,
    )
    if (!res.ok) throw new Error(`STT ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const data = (await res.json()) as { text?: string }
    return (data.text ?? '').trim()
  }
}
