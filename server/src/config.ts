import 'dotenv/config'

function env(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim()
}

export const config = {
  port: Number(env('PORT', '8787')),
  /** Telegram bot token from @BotFather. Optional in DEMO_MODE. */
  telegramToken: env('TELEGRAM_BOT_TOKEN'),
  /** Enables /api/dev/* endpoints that inject a fake audience (for the simulator demo). */
  demoMode: env('DEMO_MODE') === '1',

  /** Any OpenAI-compatible chat endpoint. Default: OpenRouter. */
  llm: {
    baseUrl: env('LLM_BASE_URL', 'https://openrouter.ai/api/v1'),
    apiKey: env('LLM_API_KEY'),
    model: env('LLM_MODEL', 'openai/gpt-4o-mini'),
  },
  /** Any OpenAI-compatible /audio/transcriptions endpoint. Default: Groq Whisper. */
  stt: {
    baseUrl: env('STT_BASE_URL', 'https://api.groq.com/openai/v1'),
    apiKey: env('STT_API_KEY'),
    model: env('STT_MODEL', 'whisper-large-v3-turbo'),
  },
  /** Max recorded answer, bytes of 16 kHz s16le mono PCM (default 10 min). */
  maxAnswerBytes: Number(env('MAX_ANSWER_BYTES', String(16000 * 2 * 600))),
}

export type Config = typeof config
