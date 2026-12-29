import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createJevClient, JevError } from './jev-client.js'
import { loadJevSettings, requireJevKey } from './jev-config.js'

const okBody = {
  model: 'pplx-decider-v1.3',
  answers: { billing: { type: 'noul', noul: 0.98 } },
  usage: { input_tokens: 120, output_tokens: 12 },
}

function client(responses: (() => Response | Promise<Response>)[], waits: number[] = [], baseUrl?: string) {
  const calls: { url: string; init: RequestInit }[] = []
  const jev = createJevClient({
    apiKey: 'test-key',
    model: 'pplx-decider-v1.3',
    baseUrl,
    request: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} })
      const next = responses.shift()
      if (!next) assert.fail('Unexpected Jev request')
      return next()
    },
    wait: async (ms) => {
      waits.push(ms)
    },
  })
  return { jev, calls, waits }
}

describe('createJevClient', () => {
  it('posts the model, state and questions to Perplexity Decisions API by default', async () => {
    const { jev, calls } = client([() => Response.json(okBody)])
    const result = await jev.ask(
      { message: 'Charged twice' },
      { billing: { type: 'noul', instructions: 'Billing?' } },
    )
    assert.deepEqual(result, { model: 'pplx-decider-v1.3', answers: okBody.answers, inputTokens: 120 })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://api.perplexity.ai/v1/decisions')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.redirect, 'error')
    assert.equal(new Headers(calls[0].init.headers).get('Authorization'), 'Bearer test-key')
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      model: 'pplx-decider-v1.3',
      state: { message: 'Charged twice' },
      questions: { billing: { type: 'noul', instructions: 'Billing?' } },
    })
  })

  it('uses /v1/systemone for typesafe.ai and /api/v1/decisions for openrouter.ai', async () => {
    const ts = client([() => Response.json(okBody)], [], 'https://api.us.typesafe.ai')
    await ts.jev.ask({ message: 'hi' }, { billing: { type: 'noul', instructions: 'Billing?' } })
    assert.equal(ts.calls[0].url, 'https://api.us.typesafe.ai/v1/systemone')

    const or = client([() => Response.json(okBody)], [], 'https://openrouter.ai')
    await or.jev.ask({ message: 'hi' }, { billing: { type: 'noul', instructions: 'Billing?' } })
    assert.equal(or.calls[0].url, 'https://openrouter.ai/api/v1/decisions')
  })

  it('retries once when the endpoint is rate limited, overloaded or unreachable', async () => {
    for (const failure of [
      () => new Response(null, { status: 429 }),
      () => new Response(null, { status: 529 }),
      () => Promise.reject(new Error('socket hang up')),
    ]) {
      const { jev, calls, waits } = client([failure, () => Response.json(okBody)])
      assert.equal((await jev.ask('state', {})).inputTokens, 120)
      assert.equal(calls.length, 2)
      assert.deepEqual(waits, [500])
    }

    const { jev } = client([
      () => new Response(null, { status: 503 }),
      () => new Response(null, { status: 503 }),
    ])
    await assert.rejects(jev.ask('state', {}), { message: 'Jev returned HTTP 503' })
  })

  it('does not retry a bad request or a bad key, and does not expose the response body', async () => {
    for (const status of [400, 401, 422]) {
      const { jev, calls } = client([() => new Response('secret detail', { status })])
      await assert.rejects(jev.ask('state', {}), (error: unknown) => {
        assert.ok(error instanceof JevError)
        assert.equal(error.status, status)
        assert.equal(error.message.includes('secret detail'), false)
        return true
      })
      assert.equal(calls.length, 1)
    }
  })

  it('rejects responses without answers or usage', async () => {
    for (const body of [
      { model: 'pplx-decider-v1.3' },
      { answers: {}, usage: {} },
      { answers: [], usage: { input_tokens: 1 } },
    ]) {
      const { jev } = client([() => Response.json(body)])
      await assert.rejects(jev.ask('state', {}), { message: 'Jev response is missing answers or usage' })
    }
    const { jev } = client([() => new Response('not json')])
    await assert.rejects(jev.ask('state', {}), { message: 'Jev returned invalid JSON' })
  })

  it('stops without retrying when the caller aborts', async () => {
    const controller = new AbortController()
    const { jev, calls } = client([
      () => {
        controller.abort()
        return Promise.reject(new Error('aborted'))
      },
    ])
    await assert.rejects(jev.ask('state', {}, controller.signal), { name: 'AbortError' })
    assert.equal(calls.length, 1)
  })
})

describe('loadJevSettings', () => {
  it('is off by default with pplx-decider-v1.3 and a daily budget', () => {
    assert.deepEqual(loadJevSettings({}), {
      mode: 'off',
      apiKey: null,
      model: 'pplx-decider-v1.3',
      baseUrl: 'https://api.perplexity.ai',
      dailyTokenBudget: 5_000_000,
    })
  })

  it('reads shadow and on modes, custom endpoints and a custom budget', () => {
    const settings = loadJevSettings({
      JEV_MODE: 'shadow',
      PERPLEXITY_API_KEY: 'pplx-key',
      DECISIONS_BASE_URL: 'https://api.perplexity.ai',
      JEV_DAILY_TOKEN_BUDGET: '100',
    })
    assert.deepEqual(settings, {
      mode: 'shadow',
      apiKey: 'pplx-key',
      model: 'pplx-decider-v1.3',
      baseUrl: 'https://api.perplexity.ai',
      dailyTokenBudget: 100,
    })
    assert.equal(requireJevKey(settings).apiKey, 'pplx-key')

    const openRouter = loadJevSettings({
      JEV_MODE: 'on',
      OPENROUTER_API_KEY: 'sk-or-v1-test',
    })
    assert.deepEqual(openRouter, {
      mode: 'on',
      apiKey: 'sk-or-v1-test',
      model: 'perplexity/pplx-decider-v1.3:free',
      baseUrl: 'https://openrouter.ai',
      dailyTokenBudget: 5_000_000,
    })
  })

  it('rejects unknown modes, unpinned models, non-https endpoints and bad budgets', () => {
    assert.throws(() => loadJevSettings({ JEV_MODE: 'maybe' }), /JEV_MODE/)
    assert.throws(() => loadJevSettings({ JEV_MODEL: 'pplx-decider-latest' }), /pinned version/)
    assert.throws(() => loadJevSettings({ DECISIONS_BASE_URL: 'http://api.perplexity.ai' }), /https/)
    assert.throws(() => loadJevSettings({ JEV_DAILY_TOKEN_BUDGET: '-5' }), /JEV_DAILY_TOKEN_BUDGET/)
  })

  it('needs a key only for commands that call the Decisions API while judging is on', () => {
    const settings = loadJevSettings({ JEV_MODE: 'on' })
    assert.equal(settings.apiKey, null)
    assert.throws(() => requireJevKey(settings), /PERPLEXITY_API_KEY is required/)
    assert.doesNotThrow(() => requireJevKey(loadJevSettings({})))
  })
})
