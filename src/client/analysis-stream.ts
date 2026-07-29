import type {
  AnalysisContext,
  AnalysisStreamEvent,
  AnalyzeConversation,
  AnalyzeConversationInput,
  ConversationAnalysis,
} from '../answer-map.ts'
import { authorizedFetch } from './local-access.ts'

export const analyzeConversationStream: AnalyzeConversation = async (input, context) => {
  if (context === undefined) {
    throw new Error('Streaming analysis requires an analysis context')
  }

  const response = await authorizedFetch('/api/analyze/stream', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-answer-map-request-id': context.requestId,
    },
    body: JSON.stringify(toRequestBody(input)),
    signal: context.signal,
  })

  if (!response.ok || response.body === null) {
    throw new Error(`Streaming analysis failed with HTTP ${response.status}`)
  }

  let completed: ConversationAnalysis | null = null
  await readNdjson(response.body, (event) => {
    if (event.requestId !== context.requestId) return

    if (event.type === 'cue.delta') {
      context.onCue(event.text)
      return
    }
    if (event.type === 'analysis.completed') {
      completed = event.analysis
      context.onMetrics(event.metrics)
      return
    }
    if (event.type === 'analysis.failed') {
      throw Object.assign(new Error(event.code), { code: event.code })
    }
  })

  if (completed === null) {
    throw new Error('Streaming analysis ended before a completed event')
  }
  return completed
}

function toRequestBody(input: AnalyzeConversationInput) {
  return {
    transcript: input.transcript.map((turn) => ({ ...turn })),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.screenCapture === undefined
      ? {}
      : { screenCapture: { ...input.screenCapture } }),
    currentMap:
      input.currentMap === null
        ? null
        : {
            question: input.currentMap.question,
            obligations: input.currentMap.obligations.map((obligation) => ({
              ...obligation,
              evidence: obligation.evidence === null ? null : { ...obligation.evidence },
            })),
            guidance:
              input.currentMap.guidance === null
                ? null
                : {
                    fullAnswer:
                      input.currentMap.guidance.fullAnswer === null
                        ? null
                        : {
                            text: input.currentMap.guidance.fullAnswer.text,
                            grounding: input.currentMap.guidance.fullAnswer.grounding.map(
                              (ref) => ({ ...ref }),
                            ),
                          },
                    points: input.currentMap.guidance.points.map((point) => ({
                      ...point,
                      grounding: point.grounding.map((ref) => ({ ...ref })),
                    })),
                    unsupportedObligationIds: [
                      ...input.currentMap.guidance.unsupportedObligationIds,
                    ],
                  },
          },
  }
}

async function readNdjson(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: AnalysisStreamEvent) => void,
) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''

    for (const line of lines) {
      if (line.trim().length === 0) continue
      onEvent(parseStreamEvent(line))
    }

    if (done) break
  }

  if (buffer.trim().length > 0) {
    onEvent(parseStreamEvent(buffer))
  }
}

function parseStreamEvent(line: string): AnalysisStreamEvent {
  const parsed: unknown = JSON.parse(line)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('type' in parsed) ||
    !('requestId' in parsed)
  ) {
    throw new Error('Malformed analysis stream event')
  }
  return parsed as AnalysisStreamEvent
}

export function createStreamingAnalyzer(
  onUnavailable: (message: string) => void,
): AnalyzeConversation {
  return async (input, context?: AnalysisContext) => {
    try {
      return await analyzeConversationStream(input, context)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        onUnavailable(readableStreamError(error))
      }
      throw error
    }
  }
}

function readableStreamError(error: unknown) {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'quota_exhausted'
  ) {
    return 'Live analysis needs available OpenAI API credits.'
  }
  return 'Live answer assistance is temporarily unavailable.'
}
