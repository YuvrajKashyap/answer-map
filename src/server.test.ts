import { describe, expect, spyOn, test } from 'bun:test'
import { createHmac } from 'node:crypto'

import type { AnalyzeConversation } from './answer-map.ts'
import type { ProofPackStore } from './proof-pack.ts'
import { createApp } from './server.ts'

const ACCESS_TOKEN = 'answer-map-test-access-token-000000000000'

describe('Answer Map HTTP interface', () => {
  test('reports the typed Bun and Elysia route as healthy', async () => {
    const app = createApp()

    const response = await app.handle(new Request('http://localhost/api/health'))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      status: 'ok',
      liveReady: false,
      instanceProof: null,
    })
  })

  test('reports live readiness only when both OpenAI paths are configured', async () => {
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async analyze() {
        return { question: null, obligations: [] }
      },
      async createRealtimeClientSecret() {
        return { value: 'ek_test', expiresAt: 1_753_000_060 }
      },
    })

    const response = await app.handle(new Request('http://localhost/api/health'))

    expect(await response.json()).toEqual({
      status: 'ok',
      liveReady: true,
      instanceProof: null,
    })
  })

  test('proves the expected server instance without sending its access token', async () => {
    const nonce = '0123456789abcdef0123456789abcdef'
    const app = createApp({ accessToken: ACCESS_TOKEN })

    const response = await app.handle(
      new Request(`http://localhost/api/health?nonce=${nonce}`),
    )

    expect(await response.json()).toEqual({
      status: 'ok',
      liveReady: false,
      instanceProof: createHmac('sha256', ACCESS_TOKEN).update(nonce).digest('hex'),
    })
  })

  test('rejects unauthenticated access before a private analyzer can run', async () => {
    let calls = 0
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async analyze() {
        calls += 1
        return { question: null, obligations: [] }
      },
    })

    const response = await app.handle(
      new Request('http://localhost/api/analyze', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthorized' })
    expect(calls).toBe(0)
  })

  test('returns typed conversation analysis for a valid transcript', async () => {
    const analyze: AnalyzeConversation = async () => ({
      question: 'What did you build?',
      obligations: [
        {
          id: 'what-was-built',
          label: 'What was built',
          status: 'unanswered',
          evidence: null,
        },
      ],
      guidance: {
        fullAnswer: {
          text: 'I built Answer Map.',
          grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
        },
        points: [
          {
            obligationId: 'what-was-built',
            text: 'I built Answer Map.',
            grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
          },
        ],
        unsupportedObligationIds: [],
      },
    })
    const app = await createApp({ analyze, accessToken: ACCESS_TOKEN })

    const response = await app.handle(
      new Request('http://localhost/api/analyze', {
        method: 'POST',
        headers: authorizedJsonHeaders(),
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      question: 'What did you build?',
      obligations: [
        {
          id: 'what-was-built',
          label: 'What was built',
          status: 'unanswered',
          evidence: null,
        },
      ],
      guidance: {
        fullAnswer: {
          text: 'I built Answer Map.',
          grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
        },
        points: [
          {
            obligationId: 'what-was-built',
            text: 'I built Answer Map.',
            grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
          },
        ],
        unsupportedObligationIds: [],
      },
    })
  })

  test('rejects malformed transcript input before analysis runs', async () => {
    let analysisCalls = 0
    const analyze: AnalyzeConversation = async () => {
      analysisCalls += 1
      return { question: null, obligations: [] }
    }
    const app = createApp({ analyze, accessToken: ACCESS_TOKEN })

    const response = await app.handle(
      new Request('http://localhost/api/analyze', {
        method: 'POST',
        headers: authorizedJsonHeaders(),
        body: JSON.stringify({ transcript: [], currentMap: null }),
      }),
    )

    expect(response.status).toBe(422)
    expect(analysisCalls).toBe(0)
  })

  test('returns a stable recoverable error when live analysis is unavailable', async () => {
    const app = createApp({ accessToken: ACCESS_TOKEN })

    const response = await app.handle(
      new Request('http://localhost/api/analyze', {
        method: 'POST',
        headers: authorizedJsonHeaders(),
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'analysis_unavailable',
      message: 'Live analysis is temporarily unavailable.',
    })
  })

  test('distinguishes exhausted API credits from a transient analyzer failure', async () => {
    const quotaError = Object.assign(new Error('quota exhausted'), {
      code: 'insufficient_quota',
    })
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async analyze() {
        throw quotaError
      },
    })

    const response = await app.handle(
      new Request('http://localhost/api/analyze', {
        method: 'POST',
        headers: authorizedJsonHeaders(),
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'quota_exhausted',
      message: 'Live analysis needs available OpenAI API credits.',
    })
  })

  test('returns only a short-lived browser secret for a live transcription session', async () => {
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async createRealtimeClientSecret() {
        return { value: 'ek_test', expiresAt: 1_753_000_060 }
      },
    })

    const response = await app.handle(
      new Request('http://localhost/api/realtime-session', {
        method: 'POST',
        headers: authorizedHeaders(),
      }),
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      value: 'ek_test',
      expiresAt: 1_753_000_060,
    })
  })

  test('keeps the standard API key server-side when Realtime is unavailable', async () => {
    const app = createApp({ accessToken: ACCESS_TOKEN })

    const response = await app.handle(
      new Request('http://localhost/api/realtime-session', {
        method: 'POST',
        headers: authorizedHeaders(),
      }),
    )

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'transcription_unavailable',
      message: 'Live transcription is temporarily unavailable.',
    })
  })

  test('streams started, cue, and completed events in order', async () => {
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async analyze(_input, context) {
        context?.onCue('I built Answer Map.')
        context?.onMetrics({
          requestId: context.requestId,
          firstCueMs: 420,
          fullAnalysisMs: 900,
          promptCacheHit: true,
        })
        return {
          question: 'What did you build?',
          obligations: [
            {
              id: 'what-was-built',
              label: 'What was built',
              status: 'unanswered',
              evidence: null,
            },
          ],
          guidance: null,
        }
      },
    })
    const response = await app.handle(
      new Request('http://localhost/api/analyze/stream', {
        method: 'POST',
        headers: {
          ...authorizedJsonHeaders(),
          'x-answer-map-request-id': 'request-stream-1',
        },
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )

    const events = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { readonly type: string })
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    expect(events.map(({ type }) => type)).toEqual([
      'analysis.started',
      'cue.delta',
      'analysis.completed',
    ])
    expect(events[2]).toMatchObject({
      type: 'analysis.completed',
      metrics: {
        requestId: 'request-stream-1',
        firstCueMs: 420,
        fullAnalysisMs: 900,
        promptCacheHit: true,
      },
    })
  })

  test('ends a failed stream with a recoverable typed error', async () => {
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      async analyze() {
        throw Object.assign(new Error('no credits'), { code: 'insufficient_quota' })
      },
    })
    const response = await app.handle(
      new Request('http://localhost/api/analyze/stream', {
        method: 'POST',
        headers: authorizedJsonHeaders(),
        body: JSON.stringify({
          transcript: [
            {
              id: 'turn-question',
              speaker: 'questioner',
              text: 'What did you build?',
              atMs: 1_000,
              isFinal: true,
            },
          ],
          currentMap: null,
        }),
      }),
    )
    const events = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { readonly type: string; readonly code?: string })

    expect(events.map(({ type }) => type)).toEqual([
      'analysis.started',
      'analysis.failed',
    ])
    expect(events[1]?.code).toBe('quota_exhausted')
  })

  test('emits one completed terminal event when optional persistence fails', async () => {
    const persistenceError = new Error('disk unavailable')
    const proofPack = {
      startSession() {
        throw persistenceError
      },
    } as unknown as ProofPackStore
    const errorLog = spyOn(console, 'error').mockImplementation(() => {})
    const app = createApp({
      accessToken: ACCESS_TOKEN,
      proofPack,
      async analyze() {
        return {
          question: 'What did you build?',
          obligations: [],
          guidance: null,
        }
      },
    })

    try {
      const response = await app.handle(
        new Request('http://localhost/api/analyze/stream', {
          method: 'POST',
          headers: authorizedJsonHeaders(),
          body: JSON.stringify({
            sessionId: 'session-persistence-failure',
            transcript: [
              {
                id: 'turn-question',
                speaker: 'questioner',
                text: 'What did you build?',
                atMs: 1_000,
                isFinal: true,
              },
            ],
            currentMap: null,
          }),
        }),
      )
      const events = (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { readonly type: string })
      const terminalEvents = events.filter(({ type }) =>
        type === 'analysis.completed' || type === 'analysis.failed',
      )

      expect(terminalEvents.map(({ type }) => type)).toEqual(['analysis.completed'])
      expect(errorLog).toHaveBeenCalledWith(
        'Answer Map session persistence failed; the live analysis remains usable.',
        persistenceError,
      )
    } finally {
      errorLog.mockRestore()
    }
  })
})

function authorizedHeaders() {
  return { 'x-answer-map-token': ACCESS_TOKEN }
}

function authorizedJsonHeaders() {
  return {
    ...authorizedHeaders(),
    'content-type': 'application/json',
  }
}
