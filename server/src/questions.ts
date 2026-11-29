// Pure question logic: detection, similarity, clustering, ranking.
// No I/O here, so everything is unit-tested in test/questions.test.ts.

export interface Asker {
  userId: number
  name: string
}

export interface Question {
  msgId: number
  userId: number
  name: string
  text: string
  at: number // epoch ms
}

export type ClusterStatus = 'open' | 'answered' | 'parked'

export interface Answer {
  transcript: string
  summary: string
  replyMsgId?: number
  answeredAt: number
}

export interface Cluster {
  id: string
  headline: string
  questions: Question[]
  upvoters: number[] // user ids, deduped, excludes askers
  createdAt: number
  lastActivityAt: number
  status: ClusterStatus
  answer?: Answer
}

const QUESTION_PREFIX = /^\s*(\/ask(@\w+)?|q:|q\.|question:)\s*/i
const UPVOTE_TEXT = /^\s*(\+1|same|same q|same question|this|\^|👆|👍|☝️|\+💯|me too|following)\s*[!.]*\s*$/iu

/** Is this chat message an audience question? Returns cleaned text or null. */
export function extractQuestion(raw: string): string | null {
  if (!raw) return null
  const text = raw.trim()
  if (text.startsWith('/') && !/^\/ask(@\w+)?\b/i.test(text)) return null // other bot commands
  const prefixed = QUESTION_PREFIX.test(text)
  const cleaned = text.replace(QUESTION_PREFIX, '').replace(/\s+/g, ' ').trim()
  if (cleaned.length < 8) return null
  if (prefixed || cleaned.includes('?')) return cleaned.slice(0, 500)
  return null
}

/** A short reply like "+1" / "same" to a question counts as an upvote. */
export function isUpvoteText(raw: string): boolean {
  return UPVOTE_TEXT.test(raw ?? '')
}

const STOP = new Set(
  (
    'a an the is are was were be been being do does did doing have has had having i you he she it we they me him her us them ' +
    'my your his its our their this that these those what which who whom whose when where why how will would can could ' +
    'should shall may might must of in on at to for from by with about as into over after before up down out off than then ' +
    'so and or but if not no yes any some all just also there here please pls plz sir guys team hi hello hey thanks thank ' +
    'q question ask asking wanted want wondering know tell get going gonna'
  ).split(' '),
)

/** Light stemmer: enough to match "unlocks"/"unlocking"/"unlock". */
function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3)
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2)
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2)
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1)
  return w
}

export function tokens(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}$]+/u)) {
    if (!w || STOP.has(w)) continue
    if (w.length < 2 && !/\d/.test(w)) continue
    out.add(stem(w))
  }
  return out
}

/** Overlap coefficient blended with Jaccard: robust when one question is much longer. */
export function similarity(a: string, b: string): number {
  const A = tokens(a)
  const B = tokens(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const t of A) if (B.has(t)) inter++
  const jaccard = inter / (A.size + B.size - inter)
  const overlap = inter / Math.min(A.size, B.size)
  return 0.5 * jaccard + 0.5 * overlap
}

export const SIMILARITY_THRESHOLD = 0.55

/** Heuristic fallback when no LLM is configured: best open cluster above threshold. */
export function heuristicMatch(text: string, clusters: Cluster[]): string | null {
  let best: { id: string; s: number } | null = null
  for (const c of clusters) {
    if (c.status !== 'open') continue
    const s = Math.max(similarity(text, c.headline), ...c.questions.map((q) => similarity(text, q.text)))
    if (s >= SIMILARITY_THRESHOLD && (!best || s > best.s)) best = { id: c.id, s }
  }
  return best?.id ?? null
}

/** Headline without an LLM: first sentence containing "?", trimmed. */
export function heuristicHeadline(text: string): string {
  const sentences = text.split(/(?<=[?.!])\s+/)
  const q = sentences.find((s) => s.includes('?')) ?? sentences[0] ?? text
  const t = q.replace(/^(hi|hey|hello|gm|sir|guys)[,!\s]+/i, '').trim()
  const cap = t.charAt(0).toUpperCase() + t.slice(1)
  return cap.length > 110 ? cap.slice(0, 107).trimEnd() + '…' : cap
}

export function askers(c: Cluster): Asker[] {
  const seen = new Map<number, string>()
  for (const q of c.questions) if (!seen.has(q.userId)) seen.set(q.userId, q.name)
  return [...seen].map(([userId, name]) => ({ userId, name }))
}

/**
 * Priority score. Distinct askers dominate (3 people asking the same thing beats one
 * eloquent asker), upvotes count less, and fresh activity gets a small bump that decays
 * over ~10 minutes so the queue doesn't freeze on the first popular question.
 */
export function score(c: Cluster, now: number): number {
  const n = askers(c).length
  const ageMin = Math.max(0, (now - c.lastActivityAt) / 60_000)
  const recency = 2 * Math.exp(-ageMin / 10)
  return n * 3 + c.upvoters.length * 1.5 + recency
}

export function rankOpen(clusters: Cluster[], now: number): Cluster[] {
  return clusters
    .filter((c) => c.status === 'open')
    .sort((a, b) => score(b, now) - score(a, now) || a.createdAt - b.createdAt)
}

export function addUpvote(c: Cluster, userId: number): boolean {
  if (c.questions.some((q) => q.userId === userId)) return false
  if (c.upvoters.includes(userId)) return false
  c.upvoters.push(userId)
  return true
}

/** "Priya, Arjun +3" style label that fits a glance. */
export function askerLabel(list: Asker[], max = 2): string {
  if (list.length === 0) return ''
  const names = list.slice(0, max).map((a) => a.name.split(' ')[0] ?? a.name)
  const rest = list.length - names.length
  return rest > 0 ? `${names.join(', ')} +${rest}` : names.join(', ')
}
