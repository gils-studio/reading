import type { LineReader } from './reread'

/**
 * Gemini Nano through Chrome's built-in Prompt API (`LanguageModel`), as the second reader of
 * unsure lines (reread.ts, fundus#115). The model runs on the device: the crop never leaves it, so
 * this is no network call in the sense of ADR 0006. Only used when Chrome reports the model as
 * already available with image input; this package never starts its download. Elsewhere (other browsers,
 * Chrome without the model, a future native Android app with ML Kit's GenAI APIs) this returns null
 * and reading goes on without the second look.
 */

interface PromptSession {
  prompt(input: unknown, options?: { signal?: AbortSignal }): Promise<string>
  clone(): Promise<PromptSession>
  destroy(): void
}
interface PromptApi {
  availability(options: object): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>
  create(options: object): Promise<PromptSession>
}

const OPTIONS = {
  expectedInputs: [{ type: 'image' }, { type: 'text', languages: ['de', 'en'] }],
  expectedOutputs: [{ type: 'text', languages: ['de', 'en'] }],
  temperature: 0,
  topK: 1,
}
const INSTRUCTION = 'The image shows one line of a printed document. Another program read it as the text below, possibly with missing spaces between words or a wrong letter. Write the line exactly as printed, with its spaces, on one line, nothing else.'
/** One line should take well under this; a slow model must not hold up reading. */
const LINE_TIMEOUT_MS = 8000

let reader: Promise<LineReader | null> | null = null

/** The on-device line reader, or null when this browser has none ready. */
export function deviceReader(): Promise<LineReader | null> {
  reader ??= (async () => {
    const api = (globalThis as { LanguageModel?: PromptApi }).LanguageModel
    if (!api) return null
    if (await api.availability(OPTIONS).catch(() => 'unavailable') !== 'available') return null
    const base = await api.create(OPTIONS)
    return {
      async read(crop: Blob, guess: string) {
        // A fresh copy per line: no earlier line steers the reading of the next.
        const session = await base.clone()
        try {
          return await session.prompt([{ role: 'user', content: [{ type: 'text', value: `${INSTRUCTION}\n\n${guess}` }, { type: 'image', value: crop }] }], { signal: AbortSignal.timeout(LINE_TIMEOUT_MS) })
        } catch {
          return null
        } finally {
          session.destroy()
        }
      },
    }
  })().catch(() => null)
  return reader
}
