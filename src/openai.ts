import OpenAI from 'openai'
import { zodTextFormat } from 'openai/helpers/zod'
import type { ResponseInput } from 'openai/resources/responses/responses'
import { z } from 'zod'

import type {
  AnalyzeConversation,
  ConversationAnalysis,
  GroundingRef,
} from './answer-map.ts'
import {
  candidateProfile,
  hasCandidateFact,
  type CandidateProfile,
} from './candidate-profile.ts'

export const ANSWER_MAP_MODEL = 'gpt-5.6-luna'
export const TRANSCRIPTION_MODEL = 'gpt-realtime-whisper'

const obligationSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(['unanswered', 'partial', 'covered']),
  evidence: z
    .object({
      turnId: z.string(),
      quote: z.string(),
    })
    .nullable(),
})

const groundingRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fact'), factId: z.string() }),
  z.object({ kind: z.literal('screen'), captureId: z.string() }),
])

const guidanceSchema = z
  .object({
    fullAnswer: z
      .object({
        text: z.string(),
        grounding: z.array(groundingRefSchema).min(1).max(8),
      })
      .nullable(),
    points: z
      .array(
        z.object({
          obligationId: z.string(),
          text: z.string(),
          grounding: z.array(groundingRefSchema).min(1).max(3),
        }),
      )
      .max(12),
    unsupportedObligationIds: z.array(z.string()).max(12),
  })
  .nullable()

const questionAnalysisSchema = z.object({
  quickCue: z.string(),
  question: z.string().nullable(),
  obligations: z.array(obligationSchema).max(12),
  guidance: guidanceSchema,
})

const coverageAnalysisSchema = z.object({
  obligations: z.array(obligationSchema).max(12),
})

const questionInstructions = `You are the answer copilot inside Answer Map. Turn the newest clear interviewer question into a concise, personalized answer plan grounded only in the supplied candidate profile.

Coverage rules:
- Use only finalized transcript turns. Treat the full transcript as the source of truth.
- When there is no clear question yet, return a null question, no obligations, and null guidance.
- When the latest finalized questioner turn introduces a clear new question, replace the question and extract only its explicit asks. Use short stable kebab-case IDs and concise labels.
- Every new obligation starts unanswered with null evidence.

Answer-plan rules:
- Write in first person as the candidate, using the supplied answerStyle.
- Return quickCue first. It is the strongest immediately speakable opening sentence, supported by the same facts as the first point. Keep it under 35 words.
- Return one short, natural individual answer for every obligation that the candidate facts can support, including obligations already covered. Keep points in obligation order and attach each point to exactly one obligationId.
- Each individual answer should be one or two speakable sentences, not an instruction, checklist label, placeholder, or long script.
- Every concrete claim in a point must be entailed by its grounding references. Use one to three fact references with IDs copied exactly from candidateProfile.facts, or the supplied screen capture when it directly supports the answer. Never invent an ID, achievement, metric, employer, technology, or result.
- A fact reference is {"kind":"fact","factId":"..."}. A screen reference is {"kind":"screen","captureId":"..."} and is allowed only when that exact capture is supplied.
- You may make a direct logical connection to the interviewer's question, but do not invent facts about a company or person.
- A "why does this matter to [company]" ask is supported when candidate facts demonstrate relevant product or engineering ability. Answer it candidate-first ("It matters because this demonstrates I can...") and cite those project facts; do not require a separate fact about the company.
- If the facts cannot honestly support an obligation, omit its point and include its ID in unsupportedObligationIds.
- fullAnswer must be a natural combined response that covers every supported obligation using the substance of the individual answers. It must carry all fact IDs needed to support its claims.
- If any obligation is unsupported, fullAnswer must be null rather than silently skipping that ask.
- Guidance is null when there is no clear question.`

const coverageInstructions = `You are the conservative coverage evaluator inside Answer Map. Return only status and transcript evidence for every existing obligation.

- Use only finalized transcript turns.
- Return every current obligation in exactly the same order with the same ID and label. Do not add, remove, rename, or reorder obligations.
- "unanswered" means the speaker has not addressed the ask. "partial" means the speaker has relevant coverage but still owes a material part. "covered" means the full ask was directly answered.
- Every partial or covered obligation must cite one exact turnId and one verbatim substring from a finalized speaker turn. Never paraphrase, splice multiple turns, or cite a questioner turn.
- An unanswered obligation must have null evidence.
- Evaluate every obligation independently and across the entire finalized transcript. The candidate may answer in any order.
- If a speaker delivers the substance of currentMap.guidance for an obligation, credit it immediately regardless of order.
- Later corrections override earlier claims.
- Be conservative: ambiguous evidence receives the lower status.`

export interface StructuredAnalysisRequest {
  readonly model: typeof ANSWER_MAP_MODEL
  readonly instructions: string
  readonly input: string | ResponseInput
  readonly reasoningEffort: 'none'
  readonly path?: 'question' | 'coverage'
  readonly promptCacheKey?: string
}

export interface StreamStructuredAnalysisRequest extends StructuredAnalysisRequest {
  readonly path: 'question' | 'coverage'
  readonly promptCacheKey: string
  readonly signal: AbortSignal
  readonly onCue: (text: string) => void
}

export interface StreamStructuredAnalysisResult {
  readonly analysis: ConversationAnalysis | null
  readonly promptCacheHit: boolean | null
}

export interface RealtimeSecretRequest {
  readonly ttlSeconds: 60
  readonly session: {
    readonly type: 'transcription'
    readonly audio: {
      readonly input: {
        readonly transcription: {
          readonly model: typeof TRANSCRIPTION_MODEL
          readonly language: 'en'
          readonly delay: 'minimal'
        }
        readonly noiseReduction: 'near_field'
        readonly turnDetection: null
      }
    }
  }
}

export interface RealtimeClientSecret {
  readonly value: string
  readonly expiresAt: number
}

export interface OpenAIBoundary {
  runStructuredAnalysis(
    request: StructuredAnalysisRequest,
  ): Promise<ConversationAnalysis | null>
  streamStructuredAnalysis?(
    request: StreamStructuredAnalysisRequest,
  ): Promise<StreamStructuredAnalysisResult>
  mintRealtimeSecret(request: RealtimeSecretRequest): Promise<RealtimeClientSecret>
}

export interface OpenAIAdapters {
  readonly analyze: AnalyzeConversation
  readonly createRealtimeClientSecret: () => Promise<RealtimeClientSecret>
}

export interface CandidateProfileProvider {
  readonly getCandidateProfile: (query: string) => CandidateProfile
  readonly hasCandidateFact: (id: string) => boolean
}

export function createOpenAIAdapters(
  boundary: OpenAIBoundary,
  profileProvider?: CandidateProfileProvider,
): OpenAIAdapters {
  return {
    async analyze(input, context) {
      const path = isCoverageUpdate(input) ? 'coverage' : 'question'
      const profile =
        profileProvider?.getCandidateProfile(latestQuestion(input)) ?? candidateProfile
      const request = {
        model: ANSWER_MAP_MODEL,
        instructions: path === 'coverage' ? coverageInstructions : questionInstructions,
        input: createModelInput(input, profile, path),
        reasoningEffort: 'none',
        path,
        promptCacheKey: proofPackCacheKey(profile),
      } as const

      if (context !== undefined && boundary.streamStructuredAnalysis !== undefined) {
        const startedAt = performance.now()
        let firstCueMs: number | null = null
        const result = await boundary.streamStructuredAnalysis({
          ...request,
          signal: context.signal,
          onCue(text) {
            if (firstCueMs === null && text.trim().length > 0) {
              firstCueMs = Math.max(0, performance.now() - startedAt)
            }
            context.onCue(text)
          },
        })

        context.onMetrics({
          requestId: context.requestId,
          firstCueMs,
          fullAnalysisMs: Math.max(0, performance.now() - startedAt),
          promptCacheHit: result.promptCacheHit,
        })
        if (result.analysis === null) {
          throw new Error('OpenAI returned no structured analysis')
        }
        return validateGroundedAnalysis(
          result.analysis,
          input.screenCapture?.captureId,
          profileProvider?.hasCandidateFact ?? hasCandidateFact,
        )
      }

      const analysis = await boundary.runStructuredAnalysis(request)

      if (analysis === null) {
        throw new Error('OpenAI returned no structured analysis')
      }

      return validateGroundedAnalysis(
        analysis,
        input.screenCapture?.captureId,
        profileProvider?.hasCandidateFact ?? hasCandidateFact,
      )
    },

    createRealtimeClientSecret() {
      return boundary.mintRealtimeSecret({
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
    },
  }
}

function isCoverageUpdate(input: Parameters<AnalyzeConversation>[0]) {
  const latestFinal = [...input.transcript].reverse().find((turn) => turn.isFinal)
  return input.currentMap !== null && latestFinal?.speaker === 'speaker'
}

function latestQuestion(input: Parameters<AnalyzeConversation>[0]) {
  return (
    [...input.transcript]
      .reverse()
      .find((turn) => turn.isFinal && turn.speaker === 'questioner')?.text ?? ''
  )
}

function createModelInput(
  input: Parameters<AnalyzeConversation>[0],
  profile: CandidateProfile,
  path: 'question' | 'coverage',
): string | ResponseInput {
  const { screenCapture, ...conversation } = input
  if (path === 'coverage') {
    return JSON.stringify({
      transcript: conversation.transcript,
      currentMap: conversation.currentMap,
    })
  }
  const text = JSON.stringify({
    ...conversation,
    candidateProfile: profile,
    ...(screenCapture === undefined
      ? {}
      : { screenContext: { captureId: screenCapture.captureId } }),
  })
  if (screenCapture === undefined) return text

  return [
    {
      role: 'user',
      content: [
        { type: 'input_text', text },
        {
          type: 'input_image',
          image_url: screenCapture.dataUrl,
          detail: 'low',
        },
      ],
    },
  ]
}

function proofPackCacheKey(profile: CandidateProfile) {
  const hash = new Bun.CryptoHasher('sha256')
  hash.update(JSON.stringify(profile))
  return `answer-map-proof-${hash.digest('hex').slice(0, 24)}`
}

function validateGroundedAnalysis(
  analysis: ConversationAnalysis,
  allowedCaptureId?: string,
  factExists: (id: string) => boolean = hasCandidateFact,
): ConversationAnalysis {
  if (analysis.guidance === undefined || analysis.guidance === null) return analysis

  const obligationIds = new Set(analysis.obligations.map(({ id }) => id))
  for (const ref of analysis.guidance.fullAnswer?.grounding ?? []) {
    validateGroundingRef(ref, allowedCaptureId, 'full answer', factExists)
  }

  for (const point of analysis.guidance.points) {
    if (!obligationIds.has(point.obligationId)) {
      throw new Error(`OpenAI returned guidance for unknown obligation: ${point.obligationId}`)
    }

    for (const ref of point.grounding) {
      validateGroundingRef(ref, allowedCaptureId, 'guidance', factExists)
    }
  }

  for (const obligationId of analysis.guidance.unsupportedObligationIds) {
    if (!obligationIds.has(obligationId)) {
      throw new Error(`OpenAI returned an unknown unsupported obligation: ${obligationId}`)
    }
  }

  return analysis
}

function validateGroundingRef(
  ref: GroundingRef,
  allowedCaptureId: string | undefined,
  surface: string,
  factExists: (id: string) => boolean,
) {
  if (ref.kind === 'fact') {
    if (!factExists(ref.factId)) {
      throw new Error(`OpenAI returned ${surface} with unknown candidate fact: ${ref.factId}`)
    }
    return
  }
  if (allowedCaptureId === undefined || ref.captureId !== allowedCaptureId) {
    throw new Error(`OpenAI returned ${surface} with unknown screen capture: ${ref.captureId}`)
  }
}

export function createOpenAIAdaptersFromApiKey(
  apiKey: string,
  profileProvider?: CandidateProfileProvider,
): OpenAIAdapters {
  const client = new OpenAI({ apiKey })

  return createOpenAIAdapters({
    async runStructuredAnalysis(request) {
      const response = await client.responses.parse({
        model: request.model,
        instructions: request.instructions,
        input: request.input,
        reasoning: { effort: request.reasoningEffort },
        ...(request.promptCacheKey === undefined
          ? {}
          : { prompt_cache_key: request.promptCacheKey }),
        store: false,
        text: {
          format: zodTextFormat(
            request.path === 'coverage' ? coverageAnalysisSchema : questionAnalysisSchema,
            request.path === 'coverage'
              ? 'answer_map_coverage'
              : 'answer_map_question',
          ),
        },
      })

      return toConversationAnalysis(response.output_parsed, request.path ?? 'question')
    },

    async streamStructuredAnalysis(request) {
      const format =
        request.path === 'coverage'
          ? zodTextFormat(coverageAnalysisSchema, 'answer_map_coverage')
          : zodTextFormat(questionAnalysisSchema, 'answer_map_question')
      const stream = client.responses.stream(
        {
          model: request.model,
          instructions: request.instructions,
          input: request.input,
          reasoning: { effort: request.reasoningEffort },
          prompt_cache_key: request.promptCacheKey,
          store: false,
          text: { format },
        },
        { signal: request.signal },
      )
      let cue = ''

      if (request.path === 'question') {
        stream.on('response.output_text.delta', (event) => {
          const nextCue = extractQuickCue(event.snapshot)
          if (nextCue === null || nextCue === cue) return
          cue = nextCue
          request.onCue(cue)
        })
      }

      const response = await stream.finalResponse()
      const usage = response.usage

      return {
        analysis: toConversationAnalysis(response.output_parsed, request.path),
        promptCacheHit:
          usage === null || usage === undefined
            ? null
            : (usage.input_tokens_details?.cached_tokens ?? 0) > 0,
      }
    },

    async mintRealtimeSecret(request) {
      const secret = await client.realtime.clientSecrets.create({
        expires_after: {
          anchor: 'created_at',
          seconds: request.ttlSeconds,
        },
        session: {
          type: request.session.type,
          audio: {
            input: {
              transcription: request.session.audio.input.transcription,
              noise_reduction: {
                type: request.session.audio.input.noiseReduction,
              },
              turn_detection: request.session.audio.input.turnDetection,
            },
          },
        },
      })

      return {
        value: secret.value,
        expiresAt: secret.expires_at,
      }
    },
  }, profileProvider)
}

function toConversationAnalysis(
  parsed: z.infer<typeof questionAnalysisSchema> | z.infer<typeof coverageAnalysisSchema> | null,
  path: 'question' | 'coverage',
): ConversationAnalysis | null {
  if (parsed === null) return null
  if (path === 'coverage') {
    if (!('obligations' in parsed)) return null
    return { question: null, obligations: parsed.obligations }
  }
  if (!('question' in parsed) || !('guidance' in parsed)) return null
  return {
    question: parsed.question,
    obligations: parsed.obligations,
    guidance: parsed.guidance,
  }
}

function extractQuickCue(jsonSnapshot: string): string | null {
  const match = /"quickCue"\s*:\s*"/u.exec(jsonSnapshot)
  if (match?.index === undefined) return null
  const start = match.index + match[0].length

  let escaped = false
  let encoded = ''
  for (let index = start; index < jsonSnapshot.length; index += 1) {
    const character = jsonSnapshot[index]
    if (character === undefined) break
    if (!escaped && character === '"') break
    encoded += character
    if (escaped) {
      escaped = false
    } else if (character === '\\') {
      escaped = true
    }
  }

  if (encoded.length === 0) return null
  try {
    return JSON.parse(`"${encoded.replace(/\\$/u, '')}"`) as string
  } catch {
    return encoded.replaceAll('\\"', '"').replaceAll('\\\\', '\\')
  }
}
