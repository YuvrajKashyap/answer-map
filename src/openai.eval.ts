import {
  createAnswerMapEngine,
  nextAnswerSuggestion,
  type TranscriptEvent,
} from './answer-map.ts'
import { hasCandidateFact } from './candidate-profile.ts'
import { createOpenAIAdaptersFromApiKey } from './openai.ts'

const apiKey = Bun.env.OPENAI_API_KEY?.trim()

if (apiKey === undefined || !apiKey.startsWith('sk-')) {
  throw new Error('OPENAI_API_KEY is required for the live model evaluation')
}

const adapters = createOpenAIAdaptersFromApiKey(apiKey)
const engine = createAnswerMapEngine({ analyze: adapters.analyze })
const question: TranscriptEvent = {
  id: 'eval-question',
  speaker: 'questioner',
  text: 'What did you build, what was technically difficult, and why does it matter to candidates?',
  atMs: 0,
  isFinal: true,
}

const trace: Array<{
  readonly turnId: string
  readonly durationMs: number | null
  readonly statuses: readonly string[]
  readonly nextSuggestion: string | null
  readonly sourceFactIds: readonly string[]
  readonly phase: string
  readonly firstCueMs: number | null
  readonly fullAnalysisMs: number | null
  readonly promptCacheHit: boolean | null
}> = []
const answeredOutOfOrder: string[] = []

async function ingestAndTrace(turn: TranscriptEvent) {
  const snapshot = await engine.ingest(turn)
  const next = nextAnswerSuggestion(snapshot)
  trace.push({
    turnId: turn.id,
    durationMs: snapshot.analysisDurationMs,
    statuses: snapshot.obligations.map(({ id, status }) => `${id}:${status}`),
    nextSuggestion: next?.text ?? null,
    sourceFactIds:
      next?.grounding.flatMap((ref) => (ref.kind === 'fact' ? [ref.factId] : [])) ?? [],
    phase: snapshot.phase,
    firstCueMs: snapshot.latestMetrics?.firstCueMs ?? null,
    fullAnalysisMs: snapshot.latestMetrics?.fullAnalysisMs ?? null,
    promptCacheHit: snapshot.latestMetrics?.promptCacheHit ?? null,
  })
  return snapshot
}

const questionSnapshot = await ingestAndTrace(question)
const initialPoints = questionSnapshot.guidance?.points ?? []
const fullAnswer = questionSnapshot.guidance?.fullAnswer ?? null
const pointFactIds = new Set(
  initialPoints.flatMap((point) =>
    point.grounding.flatMap((ref) => (ref.kind === 'fact' ? [ref.factId] : [])),
  ),
)
const suggestionsGrounded =
  initialPoints.length === questionSnapshot.obligations.length &&
  initialPoints.every(
    (point) => {
      const factIds = point.grounding.flatMap((ref) =>
        ref.kind === 'fact' ? [ref.factId] : [],
      )
      return factIds.length > 0 && factIds.every(hasCandidateFact)
    },
  ) &&
  fullAnswer !== null &&
  [...pointFactIds].every((factId) =>
    fullAnswer.grounding.some((ref) => ref.kind === 'fact' && ref.factId === factId),
  )

// Speak the generated individual answers in reverse to prove coverage is
// obligation-based rather than transcript-order-based.
for (const [index, point] of [...initialPoints].reverse().entries()) {
  const snapshot = await ingestAndTrace({
    id: `eval-answer-${index + 1}`,
    speaker: 'speaker',
    text: point.text,
    atMs: (index + 1) * 4_000,
    isFinal: true,
  })
  if (
    snapshot.obligations.find(({ id }) => id === point.obligationId)?.status !==
    'covered'
  ) {
    throw new Error(
      `Live evaluation failed to credit out-of-order answer immediately: ${point.obligationId}`,
    )
  }
  answeredOutOfOrder.push(point.obligationId)
}

const finalSnapshot = engine.snapshot()
const grounded = finalSnapshot.obligations.every(
  (obligation) => obligation.status === 'covered' && obligation.evidence !== null,
)
const adaptiveCueStayedAvailable = trace
  .slice(0, -1)
  .every((step) => step.phase === 'complete' || step.nextSuggestion !== null)

if (
  finalSnapshot.obligations.length !== 3 ||
  finalSnapshot.phase !== 'complete' ||
  !grounded ||
  !suggestionsGrounded ||
  !adaptiveCueStayedAvailable ||
  finalSnapshot.guidance === null ||
  finalSnapshot.guidance.fullAnswer === null ||
  nextAnswerSuggestion(finalSnapshot) !== null
) {
  throw new Error(
    `Live evaluation failed: ${JSON.stringify({
      phase: finalSnapshot.phase,
      obligations: finalSnapshot.obligations,
      suggestionsGrounded,
      adaptiveCueStayedAvailable,
      generatedFullAnswer: fullAnswer,
      initialObligations: questionSnapshot.obligations,
      initialGuidance: questionSnapshot.guidance,
      finalGuidance: finalSnapshot.guidance,
    })}`,
  )
}

console.log(
  JSON.stringify(
    {
      model: 'gpt-5.6-luna',
      passed: true,
      generatedFullAnswer: fullAnswer,
      answeredOutOfOrder,
      obligations: finalSnapshot.obligations,
      trace,
    },
    null,
    2,
  ),
)
