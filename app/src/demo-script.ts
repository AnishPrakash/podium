// A scripted AMA audience for the demo (used by the phone page and scripts/demo-audience.ts).
// `replyTo` is the index of an earlier line: "+1"/"same" replies become upvotes.

export interface DemoLine {
  name: string
  text: string
  replyTo?: number
  delayMs: number
}

export const DEMO_AUDIENCE: DemoLine[] = [
  { name: 'Priya', text: 'When does the token unlock start for early backers?', delayMs: 800 },
  { name: 'Arjun', text: 'Is there a testnet I can try today?', delayMs: 1500 },
  { name: 'Wei', text: 'token unlock date for early backers??', delayMs: 1500 },
  { name: 'Meera', text: '+1', replyTo: 0, delayMs: 1200 },
  { name: 'Omar', text: 'How do you handle wallet recovery if someone loses their phone?', delayMs: 1800 },
  { name: 'Lena', text: 'gm gm, great talk so far', delayMs: 1000 },
  { name: 'Kenji', text: 'Will you support Gram Wallet payments inside Mini Apps?', delayMs: 1600 },
  { name: 'Sofia', text: 'when do tokens unlock for backers?', delayMs: 1400 },
  { name: 'Ravi', text: 'same', replyTo: 4, delayMs: 1000 },
  { name: 'Dan', text: 'Q: plans for a grants program for builders', delayMs: 1500 },
  { name: 'Aisha', text: 'any testnet I can try yet?', delayMs: 1300 },
  { name: 'Tom', text: "What's the fee for a cross-border transfer?", delayMs: 1500 },
]

/** Runs the script against any "ask" function; returns when done. */
export async function runDemoAudience(
  ask: (name: string, text: string, replyTo?: number) => Promise<{ msgId: number }>,
  onLine?: (l: DemoLine) => void,
) {
  const ids: number[] = []
  for (const line of DEMO_AUDIENCE) {
    await new Promise((r) => setTimeout(r, line.delayMs))
    const replyTo = line.replyTo !== undefined ? ids[line.replyTo] : undefined
    const r = await ask(line.name, line.text, replyTo)
    ids.push(r.msgId)
    onLine?.(line)
  }
}
