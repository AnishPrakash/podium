// Plays a scripted AMA audience into the newest Podium session (server must run with DEMO_MODE=1).
//   npm run demo:audience                 # against http://localhost:8787
//   PODIUM_API=https://… npm run demo:audience
import { runDemoAudience } from '../app/src/demo-script.js'

const base = (process.env.PODIUM_API ?? 'http://localhost:8787').replace(/\/$/, '')

async function j<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const res = await fetch(base + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.token ? { 'x-podium-token': init.token } : {}) },
  })
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

const latest = await j<{ id: string; token: string; status: string } | null>('/api/dev/latest')
if (!latest) {
  console.error('No session yet: open Podium in the simulator first (npm run sim).')
  process.exit(1)
}
if (latest.status === 'pairing') {
  await j(`/api/dev/sessions/${latest.id}/bind`, { method: 'POST', body: '{}', token: latest.token })
  console.log('Linked the demo group.')
}
await runDemoAudience(
  (name, text, replyTo) =>
    j<{ msgId: number }>(`/api/dev/sessions/${latest.id}/ask`, {
      method: 'POST',
      body: JSON.stringify({ name, text, replyTo }),
      token: latest.token,
    }),
  (l) => console.log(`${l.name.padEnd(6)} ${l.text}`),
)
console.log('Audience done.')
