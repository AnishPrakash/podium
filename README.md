# Podium

**The audience's best question, on your lens. Answer out loud; everyone who asked gets the reply.**

Podium is an AMA and live-talk copilot for [Even Realities G2](https://www.evenrealities.com). During a Telegram AMA, a community call, a class or a meetup talk, audience questions pour into the group chat faster than any host can read them. Podium clusters duplicates, ranks them by how many people asked, and puts the top one on the G2 display. You tap, answer by voice, tap again, and Podium posts a short written reply under the question that @-mentions **every person who asked it**. At the end it posts a recap of the whole AMA.

Every other G2 app helps you *read* your messages. Podium is for the person **holding the mic**, when looking down at a phone is not an option.

Built for **Heads Up: Even Realities Hackathon** (TVM Ventures × Daos Hub), track **01 · Messaging & News** and the **Best Telegram integration** prize.

| Queue | Recording | Reply draft |
|---|---|---|
| ![queue](docs/screens/02-queue.png) | ![recording](docs/screens/04-recording.png) | ![review](docs/screens/06-review.png) |
| **Pairing** | **Menu (double-tap)** | **Ended** |
| ![pairing](docs/screens/01-pairing.png) | ![menu](docs/screens/08-menu.png) | ![ended](docs/screens/10-ended.png) |

*Screenshots are from the official Even Hub simulator, which renders with the firmware's LVGL font.*

---

## What happens

1. **Pair without a login.** Open Podium on the glasses and it shows a 4-digit code. A group admin sends `/podium 4821` in the Telegram group. Podium checks admin rights and the session is live.
2. **The audience asks** in the group as they normally would: anything ending in `?`, or starting with `/ask` / `Q:`. Podium reacts 👀 so people know they were heard.
3. **Duplicates merge.** “When do tokens unlock?” and “token unlock date for backers??” become one card: `●●●●○ 3 asked · +1`. A `+1` / `same` reply, or any reaction on a question, counts as a vote.
4. **The ranked queue is on your lens.** Ranking is distinct askers ×3, plus votes ×1.5, plus a small freshness bonus. Swipe to browse. If you haven't browsed for 20 s, the selection snaps back to #1.
5. **Tap to answer.** The mic opens on the tap itself, and the group sees a pinned `🎙 Now answering: …`.
6. **Tap when done.** Whisper transcribes and an LLM turns your rambling into a ≤280-character reply in your voice, keeping every number and date.
7. **Tap to send.** The reply is posted under the original question, mentioning all askers and voters. The pin becomes `✅ Answered`, and each question gets 👌.
8. **End the AMA** (menu or `/podium_end`). Podium posts a recap: every answer with a link, plus the questions it didn't reach.

### Controls

| | Queue | Recording | Reply draft |
|---|---|---|---|
| **tap** | answer this question | stop & draft reply | send to all askers |
| **swipe ▲▼** | browse questions | ▼ cancel | ▼ record again |
| **double-tap** | menu: park · end AMA · exit | menu: cancel · exit | menu: send · redo · drop |
| **long-press** (G2/R1 hardware) | park question | — | drop reply |

Every action is reachable with tap, swipe and double-tap, so the whole flow works in the simulator, which has no long-press. Long-press is a shortcut on hardware.

---

## Architecture

```
 Telegram group ──Bot API (long poll)──▶  Podium server (Node/TS)            ◀── HTTPS ──  G2 app (WebView in Even app)
  questions, +1s, reactions               • question detection + clustering                 • 3 text containers, flicker-free
  ◀── pin, reply w/ mentions, recap       • ranking, session state machine                  • gestures → actions
                                           • Whisper STT + LLM reply drafting                • glasses mic → 1 s PCM chunks
                                           • pairing codes, per-session tokens              • phone page: lens mirror, draft edit
```

- **`server/`**: Express + a dependency-free Telegram Bot API client. `questions.ts` (detection, similarity, ranking) and `session.ts` (state machine) are pure and unit-tested. The LLM and speech-to-text sit behind one `Brain` interface with deterministic fallbacks, so the app **works without any AI keys** (heuristic clustering, extractive summaries).
- **`app/`**: Vite + TypeScript + `@evenrealities/even_hub_sdk`. Layout is measured with **`@evenrealities/pretext`**, the firmware's own font metrics, so text is clamped to exactly 7 body lines and the right-aligned header never wraps. A test asserts that every glyph on every screen exists in the firmware font. Bridge calls are serialized with timeouts. Clicks are read from `sysEvent` with protobuf zero-value handling. After a WebView reload the app takes over the existing page with `rebuildPageContainer`.

```
podium/
├─ server/src/   index.ts (HTTP API) · session.ts · questions.ts · ai.ts · telegram.ts · wav.ts
├─ server/test/  30 tests: clustering, ranking, full answer flow, silence detection, recap, auth
├─ app/src/      main.ts · controller.ts · layout.ts · glasses.ts · api.ts · demo-script.ts
├─ app/test/     22 tests: every screen fits 576×288, glyph coverage, gestures, controller flows
└─ scripts/      demo-audience.mts: scripted AMA audience for the demo
```

---

## Run it

Requires Node 20+.

### 1. Simulator demo: no Telegram, no keys (2 minutes)

```bash
npm install
cp .env.example server/.env            # DEMO_MODE=1 is already set
npm run dev:server                     # terminal 1  → http://localhost:8787
npm run dev:app                        # terminal 2  → http://localhost:5173
npm run sim                            # terminal 3  → Even Hub simulator
npm run demo:audience                  # terminal 4  → 12 scripted messages: duplicates, +1s, chatter
```

Use the simulator: **click** = tap, **↑/↓** = swipe, **double-click** = menu. The phone page (also at http://localhost:5173 in a normal browser) mirrors the lens and has *Link demo group* / *Run audience* buttons.

The simulator records from your computer's microphone (`--aid` picks the device). Add an `STT_API_KEY` to hear your own answer drafted; without one, type the answer on the phone page.

### 2. Real Telegram group

1. In [@BotFather](https://t.me/BotFather): `/newbot`, then put the token in `server/.env` as `TELEGRAM_BOT_TOKEN`.
2. Add the bot to your group as an **admin** with *Pin messages*. Admin bots receive every message, so privacy mode doesn't matter, and admin is also required for reaction votes.
3. Optional but recommended: `LLM_API_KEY` (OpenRouter or any OpenAI-compatible API) for semantic duplicate merging and better drafts, and `STT_API_KEY` (Groq Whisper) for voice.
4. Set `DEMO_MODE=0`, start the server, open Podium, and send `/podium <code>` in the group.

### 3. On G2 hardware

The glasses app runs in the Even app's WebView on your phone, so the server must be reachable from the phone over HTTPS. Use `cloudflared tunnel --url http://localhost:8787`, or deploy `server/` to Fly/Render/Railway.

```bash
cd app
npx evenhub qr --url "http://<your-lan-ip>:5173/?api=https://<your-server>"   # sideload the dev build
# for a package: set the server URL in app.json → permissions.network.whitelist, then
npm run pack                                                                  # → podium.ehpk
```

### Tests

```bash
npm test          # 52 tests (server + app)
npm run typecheck
```

---

## Why it's built this way (judging criteria)

- **Usefulness on G2.** The host's hands hold a mic and their eyes are on the audience. A phone in hand reads as distracted; a glance at the lens doesn't. AMAs, community calls, classes, meetups and conference Q&A all share this moment.
- **Read and write.** One tap to start, one to stop, one to send. The LLM drafts from what you *said*, so there's no dictation and no typing. One spoken answer reaches every asker, and duplicates mean the same answer isn't given five times.
- **Technical execution.** Two-sided state machine with job tokens: discarding mid-transcription drops the late result. Silence detection by RMS, so an empty mic never posts an empty reply. Answer size caps. Per-session bearer tokens. Admin-checked pairing. Works with zero AI keys. 52 tests.
- **UX for display and voice.** One question per screen, a demand meter readable at a glance, firmware-accurate text fitting, a live recording timer, and footer hints on every screen. No long dictation: the answer is natural speech to the room, which Podium reuses.
- **Business and safety.** Telegram AMAs are a weekly ritual for every crypto project, DAO and community. Podium's pull is in the group itself: every reply and recap carries “via Podium”. Data handling is minimal: messages stay in memory for the session only, audio is never stored (transcribed, then discarded), only group admins can bind a session, and the bot only reads groups it was explicitly added to.

## What existed before Nov 23

Nothing from this repo. Everything was written during the build week. Third-party pieces are open-source libraries and public APIs only: Even Hub SDK / CLI / simulator / pretext, Express, Telegram Bot API, an OpenAI-compatible LLM API (OpenRouter by default), and Whisper via Groq.

## Limitations / next

- Sessions are in memory: restarting the server ends live AMAs. Redis would be next.
- One group per session. Discord stage channels and Slack huddles are natural second sources (track 01 lists both).
- A **co-host mode** where a moderator stars questions from their phone, and **live captions** of the answer for the deaf and hard-of-hearing in the group.

MIT licensed.
