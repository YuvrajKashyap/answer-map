import { Elysia, t } from 'elysia'
import { createHmac, timingSafeEqual } from 'node:crypto'

import appShell from './client/index.html'
import type {
  AnalysisMetrics,
  AnalysisStreamEvent,
  AnalyzeConversation,
} from './answer-map.ts'
import {
  createOpenAIAdaptersFromApiKey,
  type RealtimeClientSecret,
} from './openai.ts'
import { ProofPackStore } from './proof-pack.ts'

const evidenceSchema = t.Nullable(
  t.Object({
    turnId: t.String({ minLength: 1, maxLength: 120 }),
    quote: t.String({ minLength: 1, maxLength: 2_000 }),
  }),
)

const obligationSchema = t.Object({
  id: t.String({ minLength: 1, maxLength: 120 }),
  label: t.String({ minLength: 1, maxLength: 240 }),
  status: t.Union([
    t.Literal('unanswered'),
    t.Literal('partial'),
    t.Literal('covered'),
  ]),
  evidence: evidenceSchema,
})

const groundingRefSchema = t.Union([
  t.Object({
    kind: t.Literal('fact'),
    factId: t.String({ minLength: 1, maxLength: 120 }),
  }),
  t.Object({
    kind: t.Literal('screen'),
    captureId: t.String({ minLength: 1, maxLength: 120 }),
  }),
])

const suggestionSchema = t.Object({
  obligationId: t.String({ minLength: 1, maxLength: 120 }),
  text: t.String({ minLength: 1, maxLength: 1_200 }),
  grounding: t.Array(groundingRefSchema, {
    minItems: 1,
    maxItems: 3,
  }),
})

const guidanceSchema = t.Nullable(
  t.Object({
    fullAnswer: t.Nullable(
      t.Object({
        text: t.String({ minLength: 1, maxLength: 4_000 }),
        grounding: t.Array(groundingRefSchema, {
          minItems: 1,
          maxItems: 8,
        }),
      }),
    ),
    points: t.Array(suggestionSchema, { maxItems: 12 }),
    unsupportedObligationIds: t.Array(t.String({ minLength: 1, maxLength: 120 }), {
      maxItems: 12,
    }),
  }),
)

const analysisSchema = t.Object({
  question: t.Nullable(t.String({ minLength: 1, maxLength: 2_000 })),
  obligations: t.Array(obligationSchema, { maxItems: 12 }),
  guidance: guidanceSchema,
})

const transcriptEventSchema = t.Object({
  id: t.String({ minLength: 1, maxLength: 120 }),
  speaker: t.Union([t.Literal('questioner'), t.Literal('speaker')]),
  text: t.String({ minLength: 1, maxLength: 8_000 }),
  atMs: t.Number({ minimum: 0 }),
  isFinal: t.Boolean(),
})

const analyzeBodySchema = t.Object({
  transcript: t.Array(transcriptEventSchema, { minItems: 1, maxItems: 120 }),
  currentMap: t.Nullable(
    t.Object({
      question: t.Nullable(t.String({ minLength: 1, maxLength: 2_000 })),
      obligations: t.Array(obligationSchema, { maxItems: 12 }),
      guidance: guidanceSchema,
    }),
  ),
  sessionId: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
  screenCapture: t.Optional(
    t.Object({
      captureId: t.String({ minLength: 1, maxLength: 120 }),
      dataUrl: t.String({ minLength: 32, maxLength: 1_500_000 }),
    }),
  ),
})

const unavailableAnalyze: AnalyzeConversation = async () => {
  throw new Error('Live analysis is not configured')
}

const unavailableRealtimeClientSecret = async (): Promise<RealtimeClientSecret> => {
  throw new Error('Live transcription is not configured')
}

interface ServerDependencies {
  readonly analyze?: AnalyzeConversation
  readonly createRealtimeClientSecret?: () => Promise<RealtimeClientSecret>
  readonly proofPack?: ProofPackStore
  readonly accessToken?: string
}

export function createApp(dependencies: ServerDependencies = {}) {
  const analyze = dependencies.analyze ?? unavailableAnalyze
  const createRealtimeClientSecret =
    dependencies.createRealtimeClientSecret ?? unavailableRealtimeClientSecret
  const proofPack = dependencies.proofPack
  const accessToken = normalizeAccessToken(dependencies.accessToken)
  const liveReady =
    accessToken !== null &&
    dependencies.analyze !== undefined &&
    dependencies.createRealtimeClientSecret !== undefined

  return new Elysia()
    .onBeforeHandle(({ request }) => {
      const path = new URL(request.url).pathname
      if (!path.startsWith('/api/') || path === '/api/health') return
      if (isAuthorized(request, accessToken)) return

      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: {
          'cache-control': 'no-store',
          'content-type': 'application/json; charset=utf-8',
          'x-content-type-options': 'nosniff',
        },
      })
    })
    .get(
      '/api/health',
      ({ query }) => ({
        status: 'ok' as const,
        liveReady,
        instanceProof:
          accessToken === null || query.nonce === undefined
            ? null
            : createInstanceProof(accessToken, query.nonce),
      }),
      {
        query: t.Object({
          nonce: t.Optional(
            t.String({
              minLength: 16,
              maxLength: 128,
              pattern: '^[a-fA-F0-9]+$',
            }),
          ),
        }),
        response: t.Object({
          status: t.Literal('ok'),
          liveReady: t.Boolean(),
          instanceProof: t.Nullable(t.String()),
        }),
      },
    )
    .post(
      '/api/analyze',
      async ({ body, status }) => {
        try {
          const analysis = await analyze(body)

          return {
            question: analysis.question,
            obligations: analysis.obligations.map((obligation) => ({
              id: obligation.id,
              label: obligation.label,
              status: obligation.status,
              evidence:
                obligation.evidence === null
                  ? null
                  : {
                      turnId: obligation.evidence.turnId,
                      quote: obligation.evidence.quote,
                    },
            })),
            guidance:
              analysis.guidance === undefined || analysis.guidance === null
                ? null
                : {
                    fullAnswer:
                      analysis.guidance.fullAnswer === null
                        ? null
                        : {
                            text: analysis.guidance.fullAnswer.text,
                            grounding: analysis.guidance.fullAnswer.grounding.map(
                              (ref) => ({ ...ref }),
                            ),
                          },
                    points: analysis.guidance.points.map((point) => ({
                      obligationId: point.obligationId,
                      text: point.text,
                      grounding: point.grounding.map((ref) => ({ ...ref })),
                    })),
                    unsupportedObligationIds: [
                      ...analysis.guidance.unsupportedObligationIds,
                    ],
                  },
          }
        } catch (error) {
          if (hasErrorCode(error, 'insufficient_quota')) {
            return status(503, {
              error: 'quota_exhausted' as const,
              message: 'Live analysis needs available OpenAI API credits.',
            })
          }

          return status(503, {
            error: 'analysis_unavailable' as const,
            message: 'Live analysis is temporarily unavailable.',
          })
        }
      },
      {
        body: analyzeBodySchema,
        response: {
          200: analysisSchema,
          503: t.Object({
            error: t.Union([
              t.Literal('analysis_unavailable'),
              t.Literal('quota_exhausted'),
            ]),
            message: t.String(),
          }),
        },
      },
    )
    .post(
      '/api/analyze/stream',
      ({ body, request }) => {
        const requestId =
          request.headers.get('x-answer-map-request-id')?.trim() || crypto.randomUUID()
        const throughTurnId = body.transcript.at(-1)?.id ?? 'unknown'
        const encoder = new TextEncoder()
        const abortController = new AbortController()
        let latestMetrics: AnalysisMetrics = {
          requestId,
          firstCueMs: null,
          fullAnalysisMs: 0,
          promptCacheHit: null,
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const write = (event: AnalysisStreamEvent) => {
              if (abortController.signal.aborted) return
              controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
            }
            const startedAt = performance.now()
            write({ type: 'analysis.started', requestId, throughTurnId })

            const onRequestAbort = () => abortController.abort()
            request.signal.addEventListener('abort', onRequestAbort, { once: true })

            void analyze(body, {
              requestId,
              signal: abortController.signal,
              onCue(text) {
                write({ type: 'cue.delta', requestId, text })
              },
              onMetrics(metrics) {
                latestMetrics = metrics
              },
            })
              .then((analysis) => {
                if (abortController.signal.aborted) return
                const metrics = {
                  ...latestMetrics,
                  fullAnalysisMs:
                    latestMetrics.fullAnalysisMs > 0
                      ? latestMetrics.fullAnalysisMs
                      : Math.max(0, performance.now() - startedAt),
                }
                if (proofPack !== undefined && body.sessionId !== undefined) {
                  try {
                    proofPack.startSession(body.sessionId, 'live')
                    for (const turn of body.transcript) {
                      proofPack.persistTurn(body.sessionId, turn)
                    }
                    proofPack.persistSnapshot(
                      body.sessionId,
                      throughTurnId,
                      {
                        question:
                          body.currentMap !== null &&
                          body.transcript.at(-1)?.speaker === 'speaker'
                            ? body.currentMap.question
                            : analysis.question,
                        obligations: analysis.obligations,
                        guidance:
                          body.currentMap !== null &&
                          body.transcript.at(-1)?.speaker === 'speaker'
                            ? body.currentMap.guidance
                            : (analysis.guidance ?? null),
                      },
                      metrics,
                    )
                  } catch (error) {
                    console.error(
                      'Answer Map session persistence failed; the live analysis remains usable.',
                      error,
                    )
                  }
                }
                write({
                  type: 'analysis.completed',
                  requestId,
                  analysis,
                  metrics,
                })
                controller.close()
              })
              .catch((error: unknown) => {
                if (abortController.signal.aborted) return
                write({
                  type: 'analysis.failed',
                  requestId,
                  code: hasErrorCode(error, 'insufficient_quota')
                    ? 'quota_exhausted'
                    : 'analysis_unavailable',
                  recoverable: true,
                })
                controller.close()
              })
              .finally(() => {
                request.signal.removeEventListener('abort', onRequestAbort)
              })
          },
          cancel() {
            abortController.abort()
          },
        })

        return new Response(stream, {
          headers: {
            'cache-control': 'no-store',
            'content-type': 'application/x-ndjson; charset=utf-8',
            'x-content-type-options': 'nosniff',
          },
        })
      },
      {
        body: analyzeBodySchema,
      },
    )
    .get(
      '/api/proof-pack',
      ({ status }) =>
        proofPack === undefined
          ? status(503, { error: 'proof_pack_unavailable' as const })
          : proofPack.snapshot(),
    )
    .post(
      '/api/proof-pack/import/web',
      async ({ request, status }) => {
        if (proofPack === undefined) {
          return status(503, { error: 'proof_pack_unavailable' as const })
        }
        if (!isSameOrigin(request)) {
          return status(403, { error: 'origin_rejected' as const })
        }
        try {
          return { results: await proofPack.importApprovedWebSources() }
        } catch {
          return status(422, { error: 'proof_import_failed' as const })
        }
      },
    )
    .post(
      '/api/proof-pack/import/resume',
      async ({ body, request, status }) => {
        if (proofPack === undefined) {
          return status(503, { error: 'proof_pack_unavailable' as const })
        }
        if (!isSameOrigin(request)) {
          return status(403, { error: 'origin_rejected' as const })
        }
        try {
          return {
            result: await proofPack.importResume(
              new Uint8Array(await body.resume.arrayBuffer()),
            ),
          }
        } catch {
          return status(422, { error: 'resume_import_failed' as const })
        }
      },
      {
        body: t.Object({
          resume: t.File({
            type: 'application/pdf',
            maxSize: '5m',
          }),
        }),
      },
    )
    .patch(
      '/api/proof-pack/facts/:id',
      ({ body, params, request, status }) => {
        if (proofPack === undefined) {
          return status(503, { error: 'proof_pack_unavailable' as const })
        }
        if (!isSameOrigin(request)) {
          return status(403, { error: 'origin_rejected' as const })
        }
        try {
          proofPack.setFactState(params.id, body.state)
          return { fact: proofPack.snapshot().facts.find((fact) => fact.id === params.id) }
        } catch {
          return status(404, { error: 'fact_not_found' as const })
        }
      },
      {
        body: t.Object({
          state: t.Union([
            t.Literal('pending'),
            t.Literal('approved'),
            t.Literal('rejected'),
          ]),
        }),
      },
    )
    .post(
      '/api/sessions/:id/finish',
      ({ params, status }) => {
        if (proofPack === undefined) {
          return status(503, { error: 'session_store_unavailable' as const })
        }
        proofPack.finishSession(params.id)
        return { status: 'finished' as const }
      },
    )
    .get(
      '/api/sessions/:id/report',
      ({ params, status }) => {
        if (proofPack === undefined) {
          return status(503, { error: 'session_store_unavailable' as const })
        }
        const report = proofPack.sessionReport(params.id)
        return report ?? status(404, { error: 'session_not_found' as const })
      },
    )
    .post(
      '/api/realtime-session',
      async ({ set, status }) => {
        set.headers['cache-control'] = 'no-store'

        try {
          return await createRealtimeClientSecret()
        } catch {
          return status(503, {
            error: 'transcription_unavailable' as const,
            message: 'Live transcription is temporarily unavailable.',
          })
        }
      },
      {
        response: {
          200: t.Object({
            value: t.String({ minLength: 1 }),
            expiresAt: t.Number(),
          }),
          503: t.Object({
            error: t.Literal('transcription_unavailable'),
            message: t.String(),
          }),
        },
      },
    )
}

const apiKey = Bun.env.OPENAI_API_KEY?.trim()
const publicDemo = Bun.env.ANSWER_MAP_PUBLIC_DEMO === 'true'
const accessToken = configuredAccessToken(Bun.env.ANSWER_MAP_ACCESS_TOKEN)
const proofPack = publicDemo || accessToken === undefined
  ? undefined
  : new ProofPackStore(Bun.env.ANSWER_MAP_DB?.trim() || '.data/answer-map.sqlite')
const adapters =
  publicDemo ||
  accessToken === undefined ||
  apiKey === undefined ||
  !apiKey.startsWith('sk-') ||
  apiKey.length < 20 ||
  proofPack === undefined
    ? {}
    : createOpenAIAdaptersFromApiKey(apiKey, {
        getCandidateProfile: (query) => proofPack.approvedProfile(query),
        hasCandidateFact: (id) => proofPack.hasApprovedFact(id),
      })
export const app = createApp({
  ...adapters,
  ...(proofPack === undefined ? {} : { proofPack }),
  ...(accessToken === undefined ? {} : { accessToken }),
})

if (import.meta.main) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: Number(Bun.env.PORT ?? 3000),
    routes: {
      '/': appShell,
    },
    fetch: app.fetch,
    development:
      Bun.env.NODE_ENV === 'production'
        ? false
        : {
            hmr: true,
            console: true,
          },
  })

  console.log(`Answer Map is listening on ${server.url}`)
}

export type App = typeof app

function hasErrorCode(error: unknown, expectedCode: string) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === expectedCode
  )
}

function isSameOrigin(request: Request) {
  const origin = request.headers.get('origin')
  if (origin === null) return true
  return origin === new URL(request.url).origin
}

function configuredAccessToken(value: string | undefined) {
  const token = value?.trim()
  if (token === undefined || token.length === 0) return undefined
  if (token.length < 32 || token.length > 256) {
    throw new Error('ANSWER_MAP_ACCESS_TOKEN must contain between 32 and 256 characters')
  }
  return token
}

function normalizeAccessToken(value: string | undefined) {
  return configuredAccessToken(value) ?? null
}

function isAuthorized(request: Request, accessToken: string | null) {
  if (accessToken === null) return false
  const provided = request.headers.get('x-answer-map-token')?.trim()
  if (provided === undefined || provided.length !== accessToken.length) return false
  const providedBytes = Buffer.from(provided)
  const expectedBytes = Buffer.from(accessToken)
  return (
    providedBytes.byteLength === expectedBytes.byteLength &&
    timingSafeEqual(providedBytes, expectedBytes)
  )
}

function createInstanceProof(accessToken: string, nonce: string) {
  return createHmac('sha256', accessToken).update(nonce).digest('hex')
}
