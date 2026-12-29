import type { JudgeMode } from '@oswos/shared'

export interface JevSettings {
  mode: JudgeMode
  /** Null when no Decisions API key is set. */
  apiKey: string | null
  model: string
  baseUrl: string
  /** Input tokens the scanner may send in any 24 hours. */
  dailyTokenBudget: number
}

const MODES = new Set<string>(['off', 'shadow', 'on'])
const DEFAULT_MODEL = 'pplx-decider-v1.3'
const DEFAULT_OPENROUTER_MODEL = 'perplexity/pplx-decider-v1.3:free'
const DEFAULT_BASE_URL = 'https://api.perplexity.ai'
const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai'
// About $0.10 a day for pplx-decider-v1.3 at $0.02 per million input tokens (and $0 on OpenRouter :free).
const DEFAULT_DAILY_TOKEN_BUDGET = '5000000'

/** Reads the decision model settings. Judging is off unless JEV_MODE is shadow or on. */
export function loadJevSettings(source: NodeJS.ProcessEnv = process.env): JevSettings {
  const mode = source.JEV_MODE || 'off'
  if (!MODES.has(mode)) throw new Error('JEV_MODE must be off, shadow or on')

  const apiKey = source.OPENROUTER_API_KEY || source.PERPLEXITY_API_KEY || source.TYPESAFE_API_KEY || null
  const isOpenRouter = Boolean(source.OPENROUTER_API_KEY || apiKey?.startsWith('sk-or-'))

  const baseUrl =
    source.DECISIONS_BASE_URL ||
    source.TYPESAFE_BASE_URL ||
    (isOpenRouter ? DEFAULT_OPENROUTER_BASE_URL : DEFAULT_BASE_URL)
  if (!URL.canParse(baseUrl) || new URL(baseUrl).protocol !== 'https:') {
    throw new Error('DECISIONS_BASE_URL must be an https:// URL')
  }

  // An alias such as pplx-decider-latest or jev-latest can change behavior under stored answers and tuned thresholds.
  const defaultModel = new URL(baseUrl).hostname.includes('openrouter.ai')
    ? DEFAULT_OPENROUTER_MODEL
    : DEFAULT_MODEL
  const model = source.JEV_MODEL || defaultModel
  if (/-(?:latest|preview)$/i.test(model)) {
    throw new Error('JEV_MODEL must be a pinned version, such as pplx-decider-v1.3')
  }

  const rawBudget = source.JEV_DAILY_TOKEN_BUDGET || DEFAULT_DAILY_TOKEN_BUDGET
  const dailyTokenBudget = Number(rawBudget)
  if (!/^\d+$/.test(rawBudget) || !Number.isSafeInteger(dailyTokenBudget)) {
    throw new Error('JEV_DAILY_TOKEN_BUDGET must be a whole number of tokens')
  }

  return { mode: mode as JudgeMode, apiKey, model, baseUrl, dailyTokenBudget }
}

/** The settings, checked for a command that calls the Decisions API while judging is on. */
export function requireJevKey(settings: JevSettings): JevSettings {
  if (settings.mode !== 'off' && !settings.apiKey) {
    throw new Error('OPENROUTER_API_KEY or PERPLEXITY_API_KEY is required when JEV_MODE is shadow or on')
  }
  return settings
}
