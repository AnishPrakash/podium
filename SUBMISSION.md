# Podium: DoraHacks submission copy

## Name
Podium: AMA host copilot for Even G2

## One-liner (tagline field)
The audience's best question on your lens. Answer out loud; everyone who asked gets the reply in Telegram.

## Track
01 · Messaging & News (Telegram). Also entering: Special prize · Best Telegram integration.

## Short description

**Problem.** In a Telegram AMA, community call or live Q&A, questions arrive faster than a host can read them. Half are duplicates, and the good ones scroll away. The host is speaking, holding a mic, looking at people. Looking down at a phone to scroll a chat breaks the room, and afterwards most askers never learn their question was answered.

**Who it's for.** Founders and community leads running weekly Telegram AMAs (every crypto project, DAO and TON community does this), teachers taking class questions, meetup and conference speakers.

**How it works.** A group admin links the group by sending `/podium 4821`, the code shown on the glasses, so there's no login inside the WebView. Podium's bot reads the group and detects questions (`?`, `/ask`, `Q:`). An LLM merges duplicates, with a heuristic fallback when no key is set. Questions are ranked by distinct askers plus `+1` / reaction votes, and the top one appears on the G2: `●●●●○ 3 asked · +1`.
- **Tap** opens the mic and pins “🎙 Now answering” in the group.
- **Tap** again: Whisper transcribes and an LLM turns the spoken answer into a ≤280-character reply in the host's voice.
- **Tap** to send: the reply is posted under the question and @-mentions every asker and voter.

Swipe browses the queue, double-tap opens a menu (park, end AMA, exit), and ending posts a recap of every answer. Read and write are one tap each, with the AI draft as the smart default instead of dictation.

**What's technically interesting.** Text is fitted with Even's own `pretext` font metrics, and a test checks every glyph against the firmware font, so nothing overflows or silently disappears on the 576×288 display. Bridge calls are serialized with timeouts. The app recovers its page after a WebView reload. Audio is buffered from the moment of the tap and uploaded in 1 s chunks. RMS silence detection stops empty replies. Discarding mid-transcription drops the late result. 52 tests. Works end-to-end in the official simulator with zero API keys (`DEMO_MODE` scripted audience).

**Safety & privacy.** Only group admins can bind a session. Messages live in memory for the session only, and answer audio is discarded after transcription. Per-session bearer tokens. No funds, no financial advice, no API keys in the app bundle: everything goes through the backend.

## Demo video script (≤ 3:00)

| t | Shot | Say / show |
|---|---|---|
| 0:00 | Title card → simulator + Telegram side by side | “Every G2 app helps you read messages. Podium is for the person holding the mic.” |
| 0:12 | Lens: pairing code. Telegram: admin sends `/podium 4821` | “No login. An admin sends the code from the glasses and the group is live.” |
| 0:25 | Run the audience (real group, or `npm run demo:audience`). Messages land, 👀 reactions | “People ask like they always do. Podium reacts so they know they were heard.” |
| 0:45 | Lens: `●●●●○ 3 asked · +1` on the unlock question. Swipe ▼ to the testnet card (2 asked), ▲ back | “Three people asked about the token unlock in three different ways. One card. Plus votes.” |
| 1:05 | **Tap.** Telegram shows pinned “🎙 Now answering”. Lens: `● REC 0:07` | “One tap. The room can see what I'm answering.” |
| 1:10 | Speak a real answer, ~15 s, with an “um” and a number in it | (actual spoken answer) |
| 1:30 | **Tap.** Lens: drafting → `REPLY → 4 people`, clean draft | “Whisper plus an LLM: my words, tightened, every number kept.” |
| 1:45 | **Tap.** Telegram: reply under Priya's question mentioning Priya, Wei, Sofia, Meera. Pin → ✅ Answered, 👌 on each | “One answer, four notifications. Nobody's question gets lost in the scroll.” |
| 2:05 | Double-tap → menu → Park a question → End AMA → confirm | “Double-tap for the menu. Park the off-topic one, end the AMA…” |
| 2:20 | Telegram: 📋 AMA recap message | “…and the group gets a recap with every answer and what we didn't reach.” |
| 2:35 | Architecture slide + test count | “Firmware-accurate layout, 52 tests, works with zero keys. Podium: answer the room, not your phone.” |

## Feature requests for the API teams (optional field)

1. **Even Hub:** a long-press event in the simulator (`/api/input` `long_press`), so hardware-only gestures can be tested and recorded for demos.
2. **Even Hub:** a supported way for a plugin to show a short **heads-up toast while it is in the background** (e.g. “3 new questions”). Today the app can't surface anything once the user switches away.
3. **Even Hub:** a **text emphasis / inverse style** (or a second font weight) for one line of a text container. Today the only way to highlight is borders or a full page rebuild.
4. **Telegram Bot API:** a way for bots to read **message_reaction counts in groups without admin rights**, so reaction-voting works for community bots that aren't admins.
5. **Telegram Bot API:** **native Q&A / question messages** (like polls), with upvotes the bot can read and mark answered. AMAs are one of Telegram's most common group formats.

## How did you hear about this hackathon?
(fill in: name the community that sent you, for the Community Partner Award)
