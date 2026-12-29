import { setTimeout as sleep } from 'node:timers/promises'

/**
 * A small client for the Decisions API (Perplexity, OpenRouter, or TypeSafe System One).
 * All three answer typed questions about a state with probabilities instead of generated text.
 * See https://openrouter.ai/perplexity/pplx-decider-v1.3:free and https://docs.perplexity.ai/docs/decisions/overview
 */

const DEFAULT_BASE_URL = 'https://api.perplexity.ai'
const REQUEST_TIMEOUT_MS = 5_000
const RETRY_DELAY_MS = 500
// Rate limited (429), overloaded (529), or a passing server error.
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504, 529])

export interface JevQuestion {
  type: 'noul' | 'choice' | 'score'
  instructions?: unknown
  criteria?: unknown
}

export interface JevResponse {
  /** The model that answered. */
  model: string
  /** Answers keyed by question name. Each still needs validating. */
  answers: Record<string, unknown>
  inputTokens: number
}

export interface JevClient {
  ask(state: unknown, questions: Record<string, JevQuestion>, signal?: AbortSignal): Promise<JevResponse>
}

export interface JevClientOptions {
  apiKey: string
  model: string
  baseUrl?: string
  request?: typeof fetch
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  timeoutMs?: number
}

export class JevError extends Error {
  /** The HTTP status, or null when no response arrived. */
  readonly status: number | null

  constructor(message: string, status: number | null = null) {
    super(message)
    this.status = status
  }
}

export function createJevClient({
  apiKey,
  model,
  baseUrl = DEFAULT_BASE_URL,
  request = fetch,
  wait = (ms, signal) => sleep(ms, undefined, { signal }),
  timeoutMs = REQUEST_TIMEOUT_MS,
}: JevClientOptions): JevClient {
  const host = new URL(baseUrl).hostname
  const endpoint = host.includes('typesafe.ai')
    ? '/v1/systemone'
    : host.includes('openrouter.ai')
      ? '/api/v1/decisions'
      : '/v1/decisions'
  const url = new URL(endpoint, baseUrl).toString()

  async function attempt(body: string, signal?: AbortSignal): Promise<JevResponse> {
    const timeout = AbortSignal.timeout(timeoutMs)
    let response: Response
    try {
      response = await request(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch {
      throw new JevError('Could not reach Jev')
    }
    // Error bodies are not read or passed on, so they cannot leak into logs.
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new JevError(`Jev returned HTTP ${response.status}`, response.status)
    }

    let payload: { model?: unknown; answers?: unknown; usage?: { input_tokens?: unknown } } | null
    try {
      payload = (await response.json()) as typeof payload
    } catch {
      throw new JevError('Jev returned invalid JSON', response.status)
    }
    const answers = payload?.answers
    const inputTokens = payload?.usage?.input_tokens
    if (
      !answers ||
      typeof answers !== 'object' ||
      Array.isArray(answers) ||
      typeof inputTokens !== 'number'
    ) {
      throw new JevError('Jev response is missing answers or usage', response.status)
    }
    return {
      model: typeof payload?.model === 'string' ? payload.model : model,
      answers: answers as Record<string, unknown>,
      inputTokens,
    }
  }

  return {
    async ask(state, questions, signal) {
      const body = JSON.stringify({ model, state, questions })
      try {
        return await attempt(body, signal)
      } catch (error) {
        signal?.throwIfAborted()
        const retryable =
          error instanceof JevError && (error.status === null || RETRYABLE_STATUSES.has(error.status))
        if (!retryable) throw error
        await wait(RETRY_DELAY_MS, signal)
        return attempt(body, signal)
      }
    },
  }
}
