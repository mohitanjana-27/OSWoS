import type pg from 'pg'
import { createJevClient, type JevClient } from './jev-client.js'
import type { JevSettings } from './jev-config.js'
import {
  judgePullRequests,
  judgeVersion,
  type JudgeablePullRequest,
  type JudgeRun,
  type StoredJudgment,
} from './judge.js'

type Db = Pick<pg.Pool | pg.PoolClient, 'query'>

/** The judge version stored with a score, e.g. "on:jev-1.16.0/q1". Null for rules-only scores. */
export function scoreJudgeVersion(settings: Pick<JevSettings, 'mode' | 'model'>): string | null {
  return settings.mode === 'off' ? null : `${settings.mode}:${judgeVersion(settings.model)}`
}

export async function loadJudgments(
  db: Db,
  userId: string,
  githubIds: readonly string[],
): Promise<Map<string, StoredJudgment>> {
  if (githubIds.length === 0) return new Map()
  const { rows } = await db.query<StoredJudgment>(
    `SELECT github_id AS "githubId", question_set AS "questionSet", model, state_hash AS "stateHash", answers,
       input_tokens AS "inputTokens"
     FROM pr_judgments WHERE user_id = $1 AND github_id = ANY($2::text[])`,
    [userId, githubIds],
  )
  return new Map(rows.map((row) => [row.githubId, row]))
}

/** Stores answers. Their PRs must already be stored, in the same transaction or before it. */
export async function saveJudgments(
  db: Db,
  userId: string,
  judgments: readonly StoredJudgment[],
): Promise<void> {
  if (judgments.length === 0) return
  await db.query(
    `INSERT INTO pr_judgments (user_id, github_id, question_set, model, state_hash, answers, input_tokens)
     SELECT $1, "githubId", "questionSet", model, "stateHash", answers, "inputTokens"
     FROM jsonb_to_recordset($2::jsonb) AS j(
       "githubId" text, "questionSet" integer, model text, "stateHash" text, answers jsonb, "inputTokens" integer
     )
     ON CONFLICT (user_id, github_id) DO UPDATE SET
       question_set = EXCLUDED.question_set, model = EXCLUDED.model, state_hash = EXCLUDED.state_hash,
       answers = EXCLUDED.answers, input_tokens = EXCLUDED.input_tokens, judged_at = statement_timestamp()`,
    [userId, JSON.stringify(judgments)],
  )
}

/** Input tokens sent to Jev in the last 24 hours, across every profile. */
export async function tokensUsedToday(db: Db): Promise<number> {
  const { rows } = await db.query<{ used: string }>(
    `SELECT COALESCE(SUM(input_tokens), 0) AS used FROM pr_judgments
     WHERE judged_at > statement_timestamp() - interval '24 hours'`,
  )
  return Number(rows[0]?.used ?? 0)
}

export interface ScanJudge {
  mode: 'shadow' | 'on'
  model: string
  /** Stored with each score, e.g. "on:jev-1.16.0/q1". */
  scoreVersion: string
  judge(
    pullRequests: readonly JudgeablePullRequest[],
    options: { userId: string; username?: string | null; signal?: AbortSignal },
  ): Promise<JudgeRun>
}

/** Wires Jev, stored answers and the daily budget together for scans. Null when judging is off. */
export function createScanJudge(
  pool: pg.Pool,
  settings: JevSettings,
  client: JevClient | null = settings.apiKey
    ? createJevClient({ apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl })
    : null,
): ScanJudge | null {
  if (settings.mode === 'off') return null
  if (!client) throw new Error('PERPLEXITY_API_KEY is required when JEV_MODE is shadow or on')
  return {
    mode: settings.mode,
    model: settings.model,
    scoreVersion: `${settings.mode}:${judgeVersion(settings.model)}`,
    async judge(pullRequests, { userId, username, signal }) {
      const cached = await loadJudgments(
        pool,
        userId,
        pullRequests.map(({ githubId }) => githubId),
      )
      const tokenBudget = settings.dailyTokenBudget - (await tokensUsedToday(pool))
      return judgePullRequests(pullRequests, {
        client,
        model: settings.model,
        username,
        cached,
        tokenBudget,
        signal,
      })
    },
  }
}
