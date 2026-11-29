import { describe, expect, it } from 'vitest'
import {
  addUpvote,
  askerLabel,
  type Cluster,
  extractQuestion,
  heuristicHeadline,
  heuristicMatch,
  isUpvoteText,
  rankOpen,
  similarity,
} from '../src/questions.js'

const mk = (id: string, headline: string, users: number[], extra: Partial<Cluster> = {}): Cluster => ({
  id,
  headline,
  questions: users.map((u, i) => ({ msgId: i + 1, userId: u, name: `User${u}`, text: headline, at: 0 })),
  upvoters: [],
  createdAt: 0,
  lastActivityAt: 0,
  status: 'open',
  ...extra,
})

describe('extractQuestion', () => {
  it('accepts messages with a question mark', () => {
    expect(extractQuestion('When is the token unlock?')).toBe('When is the token unlock?')
  })
  it('accepts /ask and Q: prefixes without a question mark', () => {
    expect(extractQuestion('/ask roadmap for mainnet launch')).toBe('roadmap for mainnet launch')
    expect(extractQuestion('Q: plans for staking rewards')).toBe('plans for staking rewards')
    expect(extractQuestion('/ask@PodiumBot what about fees')).toBe('what about fees')
  })
  it('rejects chatter, short messages and other commands', () => {
    expect(extractQuestion('gm gm')).toBeNull()
    expect(extractQuestion('great talk!')).toBeNull()
    expect(extractQuestion('why?')).toBeNull()
    expect(extractQuestion('/start')).toBeNull()
  })
})

describe('isUpvoteText', () => {
  it.each(['+1', 'same', 'Same question!', '👍', 'me too'])('%s is an upvote', (t) => expect(isUpvoteText(t)).toBe(true))
  it.each(['+1 but also what about fees?', 'no', 'same here, but different'])('%s is not', (t) =>
    expect(isUpvoteText(t)).toBe(false),
  )
})

describe('similarity + heuristicMatch', () => {
  it('scores paraphrases high and unrelated questions low', () => {
    expect(similarity('When does the token unlock happen?', 'when will tokens unlock??')).toBeGreaterThan(0.55)
    expect(similarity('When does the token unlock happen?', 'Will you support Ledger wallets?')).toBeLessThan(0.2)
  })
  it('matches only open clusters', () => {
    const open = mk('q1', 'When does the token unlock happen?', [1])
    const done = mk('q2', 'Is there an airdrop for early testers?', [2], { status: 'answered' })
    expect(heuristicMatch('token unlock date?', [open, done])).toBe('q1')
    expect(heuristicMatch('airdrop for early testers?', [open, done])).toBeNull()
  })
})

describe('heuristicHeadline', () => {
  it('drops greetings and keeps the question sentence', () => {
    expect(heuristicHeadline('hi guys, love the project. when is mainnet? thanks')).toBe('When is mainnet?')
  })
  it('truncates long text', () => {
    const h = heuristicHeadline('why ' + 'very '.repeat(40) + 'long?')
    expect(h.length).toBeLessThanOrEqual(108)
    expect(h.endsWith('…')).toBe(true)
  })
})

describe('ranking', () => {
  it('ranks by distinct askers, then upvotes, then age', () => {
    const a = mk('a', 'A?', [1])
    const b = mk('b', 'B?', [2, 3, 3]) // user 3 asked twice → 2 distinct askers
    const c = mk('c', 'C?', [4], { upvoters: [5, 6, 7] })
    const parked = mk('p', 'P?', [8, 9, 10, 11], { status: 'parked' })
    expect(rankOpen([a, b, c, parked], 0).map((x) => x.id)).toEqual(['c', 'b', 'a'])
  })
  it('askers cannot upvote their own cluster, and upvotes dedupe', () => {
    const a = mk('a', 'A?', [1])
    expect(addUpvote(a, 1)).toBe(false)
    expect(addUpvote(a, 2)).toBe(true)
    expect(addUpvote(a, 2)).toBe(false)
    expect(a.upvoters).toEqual([2])
  })
})

describe('askerLabel', () => {
  it('shows first names and a remainder', () => {
    expect(
      askerLabel([
        { userId: 1, name: 'Priya Nair' },
        { userId: 2, name: 'Arjun' },
        { userId: 3, name: 'Meera' },
      ]),
    ).toBe('Priya, Arjun +1')
    expect(askerLabel([{ userId: 1, name: 'Priya' }])).toBe('Priya')
  })
})
