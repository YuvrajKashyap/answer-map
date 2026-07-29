export type Speaker = 'questioner' | 'speaker'
export type CoverageStatus = 'unanswered' | 'partial' | 'covered'
export type AnswerMapPhase = 'listening' | 'answering' | 'complete'
export type CueState = 'idle' | 'streaming' | 'verified' | 'stale'

export interface AnalysisMetrics {
  readonly requestId: string
  readonly firstCueMs: number | null
  readonly fullAnalysisMs: number
  readonly promptCacheHit: boolean | null
}

export type AnalysisStreamEvent =
  | {
      readonly type: 'analysis.started'
      readonly requestId: string
      readonly throughTurnId: string
    }
  | {
      readonly type: 'cue.delta'
      readonly requestId: string
      readonly text: string
    }
  | {
      readonly type: 'analysis.completed'
      readonly requestId: string
      readonly analysis: ConversationAnalysis
      readonly metrics: AnalysisMetrics
    }
  | {
      readonly type: 'analysis.failed'
      readonly requestId: string
      readonly code: string
      readonly recoverable: boolean
    }

export interface StreamedCue {
  readonly requestId: string | null
  readonly throughTurnId: string | null
  readonly state: CueState
  readonly text: string
}

export interface TranscriptEvent {
  readonly id: string
  readonly speaker: Speaker
  readonly text: string
  readonly atMs: number
  readonly isFinal: boolean
}

export interface TranscriptEvidence {
  readonly turnId: string
  readonly quote: string
}

export interface AnswerObligation {
  readonly id: string
  readonly label: string
  readonly status: CoverageStatus
  readonly evidence: TranscriptEvidence | null
}

export type GroundingRef =
  | { readonly kind: 'fact'; readonly factId: string }
  | { readonly kind: 'screen'; readonly captureId: string }

export interface AnswerSuggestion {
  readonly obligationId: string
  readonly text: string
  readonly grounding: readonly GroundingRef[]
}

export interface GroundedAnswer {
  readonly text: string
  readonly grounding: readonly GroundingRef[]
}

export interface AnswerGuidance {
  readonly fullAnswer: GroundedAnswer | null
  readonly points: readonly AnswerSuggestion[]
  readonly unsupportedObligationIds: readonly string[]
}

export interface AnswerMapSnapshot {
  readonly phase: AnswerMapPhase
  readonly question: string | null
  readonly obligations: readonly AnswerObligation[]
  readonly guidance: AnswerGuidance | null
  readonly transcript: readonly TranscriptEvent[]
  readonly analysisError: string | null
  readonly analysisDurationMs: number | null
  readonly analyzedThroughTurnId: string | null
  readonly cue: StreamedCue
  readonly latestMetrics: AnalysisMetrics | null
}

export interface ConversationAnalysis {
  readonly question: string | null
  readonly obligations: readonly AnswerObligation[]
  readonly guidance?: AnswerGuidance | null
}

export interface AnalyzeConversationInput {
  readonly transcript: readonly TranscriptEvent[]
  readonly currentMap: Pick<AnswerMapSnapshot, 'question' | 'obligations' | 'guidance'> | null
  readonly sessionId?: string
  readonly screenCapture?: {
    readonly captureId: string
    readonly dataUrl: string
  }
}

export interface AnalysisContext {
  readonly requestId: string
  readonly signal: AbortSignal
  readonly onCue: (text: string) => void
  readonly onMetrics: (metrics: AnalysisMetrics) => void
}

export type AnalyzeConversation = (
  input: AnalyzeConversationInput,
  context?: AnalysisContext,
) => Promise<ConversationAnalysis>

export interface AnswerMapEngine {
  ingest(event: TranscriptEvent): Promise<AnswerMapSnapshot>
  snapshot(): AnswerMapSnapshot
}

export function createAnswerMapEngine(input: {
  readonly analyze: AnalyzeConversation
  readonly now?: () => number
  readonly onSnapshot?: (snapshot: AnswerMapSnapshot) => void
}): AnswerMapEngine {
  let current = emptySnapshot()
  let coverageQueue: Promise<void> = Promise.resolve()
  let activeQuestion: AbortController | null = null
  // Coverage becomes stale only after analysis confirms a replacement question.
  let questionGeneration = 0
  // Interviewer requests still supersede older interviewer requests immediately.
  let interviewerRequestGeneration = 0
  const now = input.now ?? (() => performance.now())

  async function processFinalEvent(
    event: TranscriptEvent,
    transcriptAtIngest: readonly TranscriptEvent[],
    context: AnalysisContext,
    generation: number,
    priorQuestionCue: StreamedCue | null = null,
    interviewerGeneration: number | null = null,
  ): Promise<AnswerMapSnapshot> {
    let analysis: ConversationAnalysis
    const analysisStartedAt = now()
    const isStale = () =>
      context.signal.aborted ||
      (interviewerGeneration === null
        ? generation !== questionGeneration
        : interviewerGeneration !== interviewerRequestGeneration)
    const priorVerifiedCue =
      current.cue.state === 'verified' || current.cue.state === 'stale'
        ? current.cue
        : null

    try {
      analysis = await input.analyze({
        transcript: transcriptAtIngest,
        currentMap:
          current.question === null
            ? null
            : {
                question: current.question,
                obligations: current.obligations,
                guidance: current.guidance,
              },
      }, context)
    } catch {
      if (isStale()) return current
      current = {
        ...current,
        cue:
          priorVerifiedCue === null
            ? emptyCue()
            : { ...priorVerifiedCue, state: 'stale' },
        analysisError: 'Answer guidance paused. Your transcript and current map are preserved.',
      }
      input.onSnapshot?.(current)
      return current
    }
    if (isStale()) return current

    if (event.speaker === 'questioner' && analysis.question !== null) {
      questionGeneration += 1
    }

    const latestTranscript = current.transcript
    const isCoverageUpdate = current.question !== null && event.speaker === 'speaker'
    const preservesExistingMap =
      event.speaker === 'questioner' &&
      analysis.question === null &&
      current.question !== null
    const question =
      isCoverageUpdate || preservesExistingMap ? current.question : analysis.question
    const obligations =
      isCoverageUpdate
        ? mergeCoverageUpdate(current.obligations, analysis.obligations, latestTranscript)
        : preservesExistingMap
          ? current.obligations
          : analysis.obligations.map((obligation) =>
              normalizeObligation(obligation, latestTranscript),
            )
    const guidance = normalizeGuidance(
      isCoverageUpdate || preservesExistingMap
        ? current.guidance
        : (analysis.guidance ?? null),
      obligations,
    )

    current = {
      phase:
        obligations.length > 0 && obligations.every((item) => item.status === 'covered')
          ? 'complete'
          : question === null
            ? 'listening'
            : 'answering',
      question,
      obligations,
      guidance,
      transcript: latestTranscript,
      analysisError: null,
      analysisDurationMs: Math.max(0, now() - analysisStartedAt),
      analyzedThroughTurnId: event.id,
      latestMetrics: current.latestMetrics,
      cue: isCoverageUpdate
        ? current.cue
        : preservesExistingMap && priorQuestionCue !== null
          ? priorQuestionCue
          : {
              requestId: context.requestId,
              throughTurnId: event.id,
              state: 'verified',
              text:
                current.cue.requestId === context.requestId && current.cue.text.length > 0
                  ? current.cue.text
                  : (guidance?.points[0]?.text ?? ''),
            },
    }
    input.onSnapshot?.(current)

    return current
  }

  return {
    ingest(event) {
      const transcriptAtIngest = upsertTranscriptEvent(current.transcript, event)
      current = { ...current, transcript: transcriptAtIngest }

      if (!event.isFinal) return Promise.resolve(current)

      if (event.speaker === 'questioner') {
        activeQuestion?.abort()
        const questionController = new AbortController()
        activeQuestion = questionController
        interviewerRequestGeneration += 1
        const interviewerGeneration = interviewerRequestGeneration
        const generation = questionGeneration
        const requestId = crypto.randomUUID()
        const priorQuestionCue =
          current.cue.state === 'verified' || current.cue.state === 'stale'
            ? current.cue
            : emptyCue()
        const pendingCue =
          priorQuestionCue.state === 'verified' || priorQuestionCue.state === 'stale'
            ? { ...priorQuestionCue, state: 'stale' as const }
            : priorQuestionCue
        current = { ...current, cue: pendingCue }
        input.onSnapshot?.(current)

        const context = createAnalysisContext({
          requestId,
          signal: questionController.signal,
          turnId: event.id,
          onCue(text) {
            if (
              interviewerGeneration !== interviewerRequestGeneration ||
              questionController.signal.aborted
            ) {
              return
            }
            current = {
              ...current,
              cue: {
                requestId,
                throughTurnId: event.id,
                state: 'streaming',
                text,
              },
            }
            input.onSnapshot?.(current)
          },
          onMetrics(metrics) {
            if (
              interviewerGeneration !== interviewerRequestGeneration ||
              questionController.signal.aborted
            ) {
              return
            }
            current = { ...current, latestMetrics: metrics }
            input.onSnapshot?.(current)
          },
        })
        const result = processFinalEvent(
          event,
          transcriptAtIngest,
          context,
          generation,
          priorQuestionCue,
          interviewerGeneration,
        )
        coverageQueue = result.then(
          () => undefined,
          () => undefined,
        )
        return result
      }

      const generation = questionGeneration
      const controller = new AbortController()
      const requestId = crypto.randomUUID()
      const context = createAnalysisContext({
        requestId,
        signal: controller.signal,
        turnId: event.id,
        onCue() {},
        onMetrics(metrics) {
          if (generation !== questionGeneration) return
          current = { ...current, latestMetrics: metrics }
          input.onSnapshot?.(current)
        },
      })
      const result = coverageQueue.then(() =>
        processFinalEvent(event, transcriptAtIngest, context, generation),
      )
      coverageQueue = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    },

    snapshot() {
      return current
    },
  }
}

function normalizeGuidance(
  guidance: AnswerGuidance | null,
  obligations: readonly AnswerObligation[],
): AnswerGuidance | null {
  if (guidance === null) return null

  const obligationsById = new Map(obligations.map((obligation) => [obligation.id, obligation]))
  const seen = new Set<string>()
  const fullAnswerText = guidance.fullAnswer?.text.trim() ?? ''
  const fullAnswerGrounding = dedupeGrounding(guidance.fullAnswer?.grounding ?? [])
  const fullAnswer =
    fullAnswerText.length === 0 || fullAnswerGrounding.length === 0
      ? null
      : { text: fullAnswerText, grounding: fullAnswerGrounding }
  const points = guidance.points.flatMap((point) => {
    const obligation = obligationsById.get(point.obligationId)
    const text = point.text.trim()
    const grounding = dedupeGrounding(point.grounding)

    if (
      obligation === undefined ||
      seen.has(point.obligationId) ||
      text.length === 0 ||
      grounding.length === 0
    ) {
      return []
    }

    seen.add(point.obligationId)
    return [{ obligationId: point.obligationId, text, grounding }]
  })
  const unsupportedObligationIds = [
    ...new Set(
      guidance.unsupportedObligationIds.filter((id) => {
        const obligation = obligationsById.get(id)
        return obligation !== undefined && obligation.status !== 'covered' && !seen.has(id)
      }),
    ),
  ]

  return fullAnswer === null && points.length === 0 && unsupportedObligationIds.length === 0
    ? null
    : { fullAnswer, points, unsupportedObligationIds }
}

function dedupeGrounding(refs: readonly GroundingRef[]): readonly GroundingRef[] {
  const seen = new Set<string>()
  return refs.flatMap((ref) => {
    const normalized =
      ref.kind === 'fact'
        ? { kind: 'fact' as const, factId: ref.factId.trim() }
        : { kind: 'screen' as const, captureId: ref.captureId.trim() }
    const id =
      normalized.kind === 'fact'
        ? `fact:${normalized.factId}`
        : `screen:${normalized.captureId}`
    if (
      seen.has(id) ||
      (normalized.kind === 'fact'
        ? normalized.factId.length === 0
        : normalized.captureId.length === 0)
    ) {
      return []
    }
    seen.add(id)
    return [normalized]
  })
}

export function nextAnswerSuggestion(
  snapshot: Pick<AnswerMapSnapshot, 'obligations' | 'guidance'>,
): AnswerSuggestion | null {
  if (snapshot.guidance === null) return null

  const statuses = new Map(
    snapshot.obligations.map((obligation) => [obligation.id, obligation.status]),
  )

  return (
    snapshot.guidance.points.find(
      (point) => statuses.get(point.obligationId) === 'partial',
    ) ??
    snapshot.guidance.points.find(
      (point) => statuses.get(point.obligationId) === 'unanswered',
    ) ??
    null
  )
}

function mergeCoverageUpdate(
  current: readonly AnswerObligation[],
  updates: readonly AnswerObligation[],
  transcript: readonly TranscriptEvent[],
): readonly AnswerObligation[] {
  const updatesById = new Map(updates.map((obligation) => [obligation.id, obligation]))

  return current.map((obligation) => {
    const update = updatesById.get(obligation.id)

    if (update === undefined) {
      return obligation
    }

    return normalizeObligation(
      {
        ...obligation,
        status: update.status,
        evidence: update.evidence,
      },
      transcript,
    )
  })
}

function upsertTranscriptEvent(
  transcript: readonly TranscriptEvent[],
  event: TranscriptEvent,
): readonly TranscriptEvent[] {
  const existingIndex = transcript.findIndex((turn) => turn.id === event.id)

  if (existingIndex === -1) {
    return [...transcript, event]
  }

  return transcript.map((turn, index) => (index === existingIndex ? event : turn))
}

function normalizeObligation(
  obligation: AnswerObligation,
  transcript: readonly TranscriptEvent[],
): AnswerObligation {
  if (obligation.status === 'unanswered') {
    return { ...obligation, evidence: null }
  }

  const quote = obligation.evidence?.quote.trim() ?? ''
  const evidenceTurn = transcript.find(
    (turn) =>
      turn.id === obligation.evidence?.turnId &&
      turn.speaker === 'speaker' &&
      turn.isFinal,
  )

  if (quote.length === 0 || evidenceTurn === undefined || !evidenceTurn.text.includes(quote)) {
    return {
      ...obligation,
      status: 'unanswered',
      evidence: null,
    }
  }

  return {
    ...obligation,
    evidence: {
      turnId: evidenceTurn.id,
      quote,
    },
  }
}

function emptySnapshot(): AnswerMapSnapshot {
  return {
    phase: 'listening',
    question: null,
    obligations: [],
    guidance: null,
    transcript: [],
    analysisError: null,
    analysisDurationMs: null,
    analyzedThroughTurnId: null,
    cue: emptyCue(),
    latestMetrics: null,
  }
}

function emptyCue(): StreamedCue {
  return {
    requestId: null,
    throughTurnId: null,
    state: 'idle',
    text: '',
  }
}

function createAnalysisContext(input: {
  readonly requestId: string
  readonly signal: AbortSignal
  readonly turnId: string
  readonly onCue: (text: string) => void
  readonly onMetrics: (metrics: AnalysisMetrics) => void
}): AnalysisContext {
  return {
    requestId: input.requestId,
    signal: input.signal,
    onCue: input.onCue,
    onMetrics: input.onMetrics,
  }
}
