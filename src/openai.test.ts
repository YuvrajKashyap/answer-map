import { describe, expect, test } from 'bun:test'

import type { ConversationAnalysis } from './answer-map.ts'
import { candidateProfile } from './candidate-profile.ts'
import {
  ANSWER_MAP_MODEL,
  TRANSCRIPTION_MODEL,
  createOpenAIAdapters,
  type OpenAIBoundary,
} from './openai.ts'

describe('OpenAI boundary', () => {
  test('asks Luna for a grounded update with the full conversation state', async () => {
    const expected: ConversationAnalysis = {
      question: 'What did you build, what was hard, and why does it matter?',
      obligations: [
        {
          id: 'what-was-built',
          label: 'What was built',
          status: 'unanswered',
          evidence: null,
        },
      ],
    }
    const capturedRequests: Parameters<OpenAIBoundary['runStructuredAnalysis']>[0][] = []
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis(request) {
        capturedRequests.push(request)
        return expected
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })

    const result = await adapters.analyze({
      transcript: [
        {
          id: 'question-1',
          speaker: 'questioner',
          text: expected.question ?? '',
          atMs: 1_000,
          isFinal: true,
        },
      ],
      currentMap: null,
    })

    const capturedRequest = capturedRequests[0]
    expect(capturedRequest).toBeDefined()
    if (capturedRequest === undefined) throw new Error('Analysis request was not captured')
    expect(result).toEqual(expected)
    expect(capturedRequest.model).toBe(ANSWER_MAP_MODEL)
    expect(capturedRequest.reasoningEffort).toBe('none')
    expect(capturedRequest.instructions).toContain('quickCue')
    expect(capturedRequest.instructions).toContain('grounding references')
    if (typeof capturedRequest.input !== 'string') {
      throw new Error('Text-only analysis unexpectedly included multimodal input')
    }
    expect(JSON.parse(capturedRequest.input)).toEqual({
      transcript: [
        {
          id: 'question-1',
          speaker: 'questioner',
          text: expected.question,
          atMs: 1_000,
          isFinal: true,
        },
      ],
      currentMap: null,
      candidateProfile,
    })
  })

  test('rejects an absent structured response instead of guessing', async () => {
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis() {
        return null
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })

    expect(
      adapters.analyze({
        transcript: [
          {
            id: 'question-1',
            speaker: 'questioner',
            text: 'What did you build?',
            atMs: 0,
            isFinal: true,
          },
        ],
        currentMap: null,
      }),
    ).rejects.toThrow('OpenAI returned no structured analysis')
  })

  test('rejects a suggested answer that cites an unknown candidate fact', async () => {
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis() {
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
          guidance: {
            fullAnswer: {
              text: 'I built a system used by millions of people.',
              grounding: [{ kind: 'fact', factId: 'made-up-production-metric' }],
            },
            points: [
              {
                obligationId: 'what-was-built',
                text: 'I built a system used by millions of people.',
                grounding: [{ kind: 'fact', factId: 'made-up-production-metric' }],
              },
            ],
            unsupportedObligationIds: [],
          },
        }
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })

    expect(
      adapters.analyze({
        transcript: [
          {
            id: 'question-1',
            speaker: 'questioner',
            text: 'What did you build?',
            atMs: 0,
            isFinal: true,
          },
        ],
        currentMap: null,
      }),
    ).rejects.toThrow('unknown candidate fact')
  })

  test('mints a short-lived transcription-only Realtime secret', async () => {
    const capturedRequests: Parameters<OpenAIBoundary['mintRealtimeSecret']>[0][] = []
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis() {
        throw new Error('not used')
      },
      async mintRealtimeSecret(request) {
        capturedRequests.push(request)
        return {
          value: 'ek_test',
          expiresAt: 1_753_000_060,
        }
      },
    })

    await expect(adapters.createRealtimeClientSecret()).resolves.toEqual({
      value: 'ek_test',
      expiresAt: 1_753_000_060,
    })
    const capturedRequest = capturedRequests[0]
    expect(capturedRequest).toBeDefined()
    expect(capturedRequest).toEqual({
      ttlSeconds: 60,
      session: {
        type: 'transcription',
        audio: {
          input: {
            transcription: {
              model: TRANSCRIPTION_MODEL,
              language: 'en',
              delay: 'minimal',
            },
            noiseReduction: 'near_field',
            turnDetection: null,
          },
        },
      },
    })
  })

  test('streams the first cue and reports latency metadata through the typed context', async () => {
    const metrics: unknown[] = []
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis() {
        throw new Error('non-streaming path should not run')
      },
      async streamStructuredAnalysis(request) {
        expect(request.path).toBe('question')
        expect(request.promptCacheKey).toStartWith('answer-map-proof-')
        request.onCue('I built Answer Map.')
        return {
          analysis: {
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
          },
          promptCacheHit: true,
        }
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })
    const cues: string[] = []
    const result = await adapters.analyze(
      {
        transcript: [
          {
            id: 'question-1',
            speaker: 'questioner',
            text: 'What did you build?',
            atMs: 0,
            isFinal: true,
          },
        ],
        currentMap: null,
      },
      {
        requestId: 'request-1',
        signal: new AbortController().signal,
        onCue: (cue) => cues.push(cue),
        onMetrics: (value) => metrics.push(value),
      },
    )

    expect(result.question).toBe('What did you build?')
    expect(cues).toEqual(['I built Answer Map.'])
    expect(metrics).toHaveLength(1)
    expect(metrics[0]).toMatchObject({
      requestId: 'request-1',
      promptCacheHit: true,
    })
  })

  test('uses the compact coverage-only schema after a candidate turn', async () => {
    const requests: Parameters<OpenAIBoundary['runStructuredAnalysis']>[0][] = []
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis(request) {
        requests.push(request)
        return {
          question: null,
          obligations: [
            {
              id: 'what-was-built',
              label: 'What was built',
              status: 'covered',
              evidence: { turnId: 'answer-1', quote: 'I built Answer Map.' },
            },
          ],
        }
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })
    await adapters.analyze({
      transcript: [
        {
          id: 'question-1',
          speaker: 'questioner',
          text: 'What did you build?',
          atMs: 0,
          isFinal: true,
        },
        {
          id: 'answer-1',
          speaker: 'speaker',
          text: 'I built Answer Map.',
          atMs: 1_000,
          isFinal: true,
        },
      ],
      currentMap: {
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
      },
    })

    expect(requests[0]?.path).toBe('coverage')
    expect(requests[0]?.instructions).toContain('Return only status')
    expect(typeof requests[0]?.input).toBe('string')
    expect(String(requests[0]?.input)).not.toContain('candidateProfile')
  })

  test('accepts only the screen capture attached to the current analysis', async () => {
    const adapters = createOpenAIAdapters({
      async runStructuredAnalysis() {
        return {
          question: 'What is on the screen?',
          obligations: [
            {
              id: 'screen',
              label: 'Screen context',
              status: 'unanswered',
              evidence: null,
            },
          ],
          guidance: {
            fullAnswer: {
              text: 'The screen shows Answer Map.',
              grounding: [{ kind: 'screen', captureId: 'capture-1' }],
            },
            points: [
              {
                obligationId: 'screen',
                text: 'The screen shows Answer Map.',
                grounding: [{ kind: 'screen', captureId: 'capture-1' }],
              },
            ],
            unsupportedObligationIds: [],
          },
        }
      },
      async mintRealtimeSecret() {
        throw new Error('not used')
      },
    })
    const input = {
      transcript: [
        {
          id: 'question-1',
          speaker: 'questioner' as const,
          text: 'What is on the screen?',
          atMs: 0,
          isFinal: true,
        },
      ],
      currentMap: null,
    }

    await expect(adapters.analyze(input)).rejects.toThrow('unknown screen capture')
    await expect(
      adapters.analyze({
        ...input,
        sessionId: 'session-1',
        screenCapture: {
          captureId: 'capture-1',
          dataUrl: 'data:image/jpeg;base64,example',
        },
      }),
    ).resolves.toMatchObject({ question: 'What is on the screen?' })
  })
})
