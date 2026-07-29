import type {
  AnalyzeConversation,
  AnswerGuidance,
  AnswerObligation,
  AnswerSuggestion,
  TranscriptEvent,
} from './answer-map.ts'

const questionText =
  'What did you build, what was technically difficult, and why does it matter to Cluely?'
const builtEvidence =
  'I built Answer Map, a realtime interview copilot that turns compound questions into a grounded answer plan and tracks what you actually say against every ask.'
const technicalPartialEvidence =
  'The hard part started with making the transcript feel immediate while model analysis was still running.'
const technicalEvidence =
  'The real constraint was serializing finalized analyses so out-of-order model calls could not overwrite newer state, while requiring an exact quote before any ask becomes covered.'
const relevanceEvidence =
  'For Cluely, it is direct proof that I like building low-latency conversation intelligence where the AI is useful in the moment and still has to earn the user’s trust.'

export const guidedDemo = {
  question: {
    id: 'demo-question',
    speaker: 'questioner',
    text: questionText,
    atMs: 0,
    isFinal: true,
  },
  answers: [
    {
      id: 'demo-answer-foundation',
      speaker: 'speaker',
      text: `${builtEvidence} ${technicalPartialEvidence}`,
      atMs: 5_000,
      isFinal: true,
    },
    {
      id: 'demo-answer-technical',
      speaker: 'speaker',
      text: technicalEvidence,
      atMs: 9_000,
      isFinal: true,
    },
    {
      id: 'demo-answer-relevance',
      speaker: 'speaker',
      text: relevanceEvidence,
      atMs: 13_000,
      isFinal: true,
    },
  ],
} as const satisfies {
  readonly question: TranscriptEvent
  readonly answers: readonly [TranscriptEvent, TranscriptEvent, TranscriptEvent]
}

export function createGuidedDemoAnalyzer(): AnalyzeConversation {
  return async ({ transcript }) => {
    const detectedQuestion = transcript.find(
      (turn) => turn.speaker === 'questioner' && turn.isFinal && turn.text.includes(questionText),
    )

    if (detectedQuestion === undefined) {
      return { question: null, obligations: [] }
    }

    const obligations = [
      obligationFromEvidence(
        transcript,
        'what-was-built',
        'What was built',
        builtEvidence,
      ),
      technicalObligation(transcript),
      obligationFromEvidence(
        transcript,
        'cluely-relevance',
        'Why it matters to Cluely',
        relevanceEvidence,
      ),
    ]

    return {
      question: questionText,
      obligations,
      guidance: guidedGuidance(obligations),
    }
  }
}

function guidedGuidance(
  _obligations: readonly AnswerObligation[],
): AnswerGuidance | null {
  const points: AnswerSuggestion[] = [
    {
      obligationId: 'what-was-built',
      text: builtEvidence,
      grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
    },
    {
      obligationId: 'technical-difficulty',
      text: `${technicalPartialEvidence} ${technicalEvidence}`,
      grounding: [{ kind: 'fact', factId: 'answer-map-correctness' }],
    },
    {
      obligationId: 'cluely-relevance',
      text: relevanceEvidence,
      grounding: [
        { kind: 'fact', factId: 'answer-map-product' },
        { kind: 'fact', factId: 'answer-map-stack' },
      ],
    },
  ]

  return {
    fullAnswer: {
      text: `${builtEvidence} ${technicalPartialEvidence} ${technicalEvidence} ${relevanceEvidence}`,
      grounding: [
        { kind: 'fact', factId: 'answer-map-product' },
        { kind: 'fact', factId: 'answer-map-correctness' },
        { kind: 'fact', factId: 'answer-map-stack' },
      ],
    },
    points,
    unsupportedObligationIds: [],
  }
}

function technicalObligation(
  transcript: readonly TranscriptEvent[],
): AnswerObligation {
  const covered = obligationFromEvidence(
    transcript,
    'technical-difficulty',
    'What was technically difficult',
    technicalEvidence,
  )

  if (covered.status === 'covered') {
    return covered
  }

  const partialTurn = transcript.find(
    (turn) =>
      turn.speaker === 'speaker' &&
      turn.isFinal &&
      turn.text.includes(technicalPartialEvidence),
  )

  return partialTurn === undefined
    ? covered
    : {
        id: 'technical-difficulty',
        label: 'What was technically difficult',
        status: 'partial',
        evidence: {
          turnId: partialTurn.id,
          quote: technicalPartialEvidence,
        },
      }
}

function obligationFromEvidence(
  transcript: readonly TranscriptEvent[],
  id: string,
  label: string,
  quote: string,
): AnswerObligation {
  const evidenceTurn = transcript.find(
    (turn) => turn.speaker === 'speaker' && turn.isFinal && turn.text.includes(quote),
  )

  if (evidenceTurn === undefined) {
    return { id, label, status: 'unanswered', evidence: null }
  }

  return {
    id,
    label,
    status: 'covered',
    evidence: { turnId: evidenceTurn.id, quote },
  }
}
