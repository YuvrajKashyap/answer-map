import { describe, expect, test } from 'bun:test'

import {
  createAnswerMapEngine,
  nextAnswerSuggestion,
  type AnalyzeConversation,
  type AnswerMapSnapshot,
  type TranscriptEvent,
} from './answer-map.ts'
import { createGuidedDemoAnalyzer, guidedDemo } from './guided-demo.ts'

describe('Answer Map engine', () => {
  test('turns a finalized compound question into unanswered obligations', async () => {
    const analyze: AnalyzeConversation = async () => ({
      question: 'What did you build, what was technically difficult, and why does it matter to candidates?',
      obligations: [
        {
          id: 'what-was-built',
          label: 'What was built',
          status: 'unanswered',
          evidence: null,
        },
        {
          id: 'technical-difficulty',
          label: 'What was technically difficult',
          status: 'unanswered',
          evidence: null,
        },
        {
          id: 'candidate-relevance',
          label: 'Why it matters to candidates',
          status: 'unanswered',
          evidence: null,
        },
      ],
    })
    const engine = createAnswerMapEngine({ analyze })

    const snapshot = await engine.ingest(
      transcriptEvent({
        id: 'turn-question',
        speaker: 'questioner',
        text: 'What did you build, what was technically difficult, and why does it matter to candidates?',
      }),
    )

    expect(snapshot.phase).toBe('answering')
    expect(snapshot.question).toBe(
      'What did you build, what was technically difficult, and why does it matter to candidates?',
    )
    expect(snapshot.obligations).toEqual([
      {
        id: 'what-was-built',
        label: 'What was built',
        status: 'unanswered',
        evidence: null,
      },
      {
        id: 'technical-difficulty',
        label: 'What was technically difficult',
        status: 'unanswered',
        evidence: null,
      },
      {
        id: 'candidate-relevance',
        label: 'Why it matters to candidates',
        status: 'unanswered',
        evidence: null,
      },
    ])
  })

  test('tracks covered, partial, and unanswered obligations with transcript evidence', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      const latest = transcript.at(-1)

      if (latest?.speaker === 'questioner') {
        return outreachQuestionAnalysis()
      }

      return {
        question: outreachQuestion,
        obligations: [
          {
            id: 'what-was-built',
            label: 'What was built',
            status: 'covered',
            evidence: {
              turnId: 'turn-answer',
              quote: 'I built Answer Map, a realtime obligation tracker for conversations.',
            },
          },
          {
            id: 'technical-difficulty',
            label: 'What was technically difficult',
            status: 'partial',
            evidence: {
              turnId: 'turn-answer',
              quote: 'The hard part was grounding every status change in exact transcript evidence.',
            },
          },
          {
            id: 'candidate-relevance',
            label: 'Why it matters to candidates',
            status: 'covered',
            evidence: {
              turnId: 'turn-answer',
              quote: 'This sentence was never spoken.',
            },
          },
        ],
      }
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({
        id: 'turn-question',
        speaker: 'questioner',
        text: outreachQuestion,
      }),
    )
    const snapshot = await engine.ingest(
      transcriptEvent({
        id: 'turn-answer',
        speaker: 'speaker',
        text: [
          'I built Answer Map, a realtime obligation tracker for conversations.',
          'The hard part was grounding every status change in exact transcript evidence.',
        ].join(' '),
      }),
    )

    expect(snapshot.phase).toBe('answering')
    expect(snapshot.obligations.map(({ status }) => status)).toEqual([
      'covered',
      'partial',
      'unanswered',
    ])
    expect(snapshot.obligations[0]?.evidence).toEqual({
      turnId: 'turn-answer',
      quote: 'I built Answer Map, a realtime obligation tracker for conversations.',
    })
    expect(snapshot.obligations[2]?.evidence).toBeNull()
  })

  test('replaces an interim transcript draft with its finalized turn', async () => {
    const analyze: AnalyzeConversation = async () => outreachQuestionAnalysis()
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest({
      id: 'turn-question',
      speaker: 'questioner',
      text: 'What did you build',
      atMs: 500,
      isFinal: false,
    })
    const snapshot = await engine.ingest(
      transcriptEvent({
        id: 'turn-question',
        speaker: 'questioner',
        text: outreachQuestion,
      }),
    )

    expect(snapshot.transcript).toEqual([
      {
        id: 'turn-question',
        speaker: 'questioner',
        text: outreachQuestion,
        atMs: 1_000,
        isFinal: true,
      },
    ])
  })

  test('preserves the original obligations when a coverage update omits or invents items', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (transcript.at(-1)?.speaker === 'questioner') {
        return outreachQuestionAnalysis()
      }

      return {
        question: 'A rewritten question that should not replace the original',
        obligations: [
          {
            id: 'what-was-built',
            label: 'A rewritten label that should not replace the original',
            status: 'covered',
            evidence: {
              turnId: 'turn-answer',
              quote: 'I built Answer Map.',
            },
          },
          {
            id: 'invented-obligation',
            label: 'An obligation the question never asked for',
            status: 'unanswered',
            evidence: null,
          },
        ],
        guidance: {
          fullAnswer: {
            text: 'A replacement answer must not overwrite what the candidate already saw.',
            grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
          },
          points: [
            {
              obligationId: 'what-was-built',
              text: 'This replacement must be ignored.',
              grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
            },
          ],
          unsupportedObligationIds: ['technical-difficulty'],
        },
      }
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const snapshot = await engine.ingest(
      transcriptEvent({ id: 'turn-answer', speaker: 'speaker', text: 'I built Answer Map.' }),
    )

    expect(snapshot.question).toBe(outreachQuestion)
    expect(snapshot.obligations).toHaveLength(3)
    expect(snapshot.obligations.map(({ id }) => id)).toEqual([
      'what-was-built',
      'technical-difficulty',
      'candidate-relevance',
    ])
    expect(snapshot.obligations[0]?.label).toBe('What was built')
    expect(snapshot.obligations[0]?.status).toBe('covered')
  })

  test('serializes finalized transcript analysis so concurrent events cannot overwrite each other', async () => {
    let analysisInFlight = false
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (transcript.at(-1)?.speaker === 'questioner') {
        return outreachQuestionAnalysis()
      }

      if (analysisInFlight) {
        throw new Error('Analyzer calls overlapped')
      }

      analysisInFlight = true
      await Bun.sleep(10)
      analysisInFlight = false
      return outreachQuestionAnalysis()
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    await Promise.all([
      engine.ingest(
        transcriptEvent({ id: 'turn-answer-1', speaker: 'speaker', text: 'I built Answer Map.' }),
      ),
      engine.ingest(
        transcriptEvent({
          id: 'turn-answer-2',
          speaker: 'speaker',
          text: 'It tracks obligations in realtime.',
        }),
      ),
    ])

    expect(engine.snapshot().transcript.map(({ id }) => id)).toEqual([
      'turn-question',
      'turn-answer-1',
      'turn-answer-2',
    ])
  })

  test('publishes live transcript updates while finalized coverage analysis is still running', async () => {
    const analysisStarted = Promise.withResolvers<void>()
    const releaseAnalysis = Promise.withResolvers<void>()
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (transcript.at(-1)?.speaker === 'questioner') return outreachQuestionAnalysis()

      analysisStarted.resolve()
      await releaseAnalysis.promise
      return outreachQuestionAnalysis()
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const finalizedAnalysis = engine.ingest(
      transcriptEvent({ id: 'turn-answer-1', speaker: 'speaker', text: 'I built Answer Map.' }),
    )
    await analysisStarted.promise

    const liveUpdate = engine.ingest({
      id: 'turn-answer-2',
      speaker: 'speaker',
      text: 'The hard part was',
      atMs: 2_000,
      isFinal: false,
    })
    const publication = await Promise.race([
      liveUpdate.then(() => 'published' as const),
      Bun.sleep(10).then(() => 'blocked' as const),
    ])

    expect(publication).toBe('published')
    expect(engine.snapshot().transcript.at(-1)).toMatchObject({
      id: 'turn-answer-2',
      text: 'The hard part was',
      isFinal: false,
    })

    releaseAnalysis.resolve()
    const analyzed = await finalizedAnalysis
    expect(analyzed.transcript.at(-1)?.id).toBe('turn-answer-2')
  })

  test('preserves the transcript and current map when analysis fails', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (transcript.at(-1)?.speaker === 'questioner') {
        return outreachQuestionAnalysis()
      }

      throw new Error('Malformed model output')
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const snapshot = await engine.ingest(
      transcriptEvent({ id: 'turn-answer', speaker: 'speaker', text: 'I built Answer Map.' }),
    )

    expect(snapshot.phase).toBe('answering')
    expect(snapshot.question).toBe(outreachQuestion)
    expect(snapshot.obligations).toHaveLength(3)
    expect(snapshot.transcript.at(-1)?.id).toBe('turn-answer')
    expect(snapshot.analysisError).toBe(
      'Answer guidance paused. Your transcript and current map are preserved.',
    )
  })

  test('allows a spoken correction to revise previously covered evidence', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      const latest = transcript.at(-1)

      if (latest?.speaker === 'questioner') {
        return {
          question: 'Why does it matter to candidates?',
          obligations: [
            {
              id: 'candidate-relevance',
              label: 'Why it matters to candidates',
              status: 'unanswered',
              evidence: null,
            },
          ],
        }
      }

      if (latest?.text.startsWith('Correction:')) {
        return {
          question: 'Why does it matter to candidates?',
          obligations: [
            {
              id: 'candidate-relevance',
              label: 'Why it matters to candidates',
              status: 'partial',
              evidence: {
                turnId: latest.id,
                quote: 'Correction: the relevance is the realtime architecture',
              },
            },
          ],
        }
      }

      return {
        question: 'Why does it matter to candidates?',
        obligations: [
          {
            id: 'candidate-relevance',
            label: 'Why it matters to candidates',
            status: 'covered',
            evidence: {
              turnId: latest?.id ?? '',
              quote: 'It matters because it uses React.',
            },
          },
        ],
      }
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({
        id: 'turn-question',
        speaker: 'questioner',
        text: 'Why does it matter to candidates?',
      }),
    )
    const covered = await engine.ingest(
      transcriptEvent({
        id: 'turn-answer',
        speaker: 'speaker',
        text: 'It matters because it uses React.',
      }),
    )
    const corrected = await engine.ingest(
      transcriptEvent({
        id: 'turn-correction',
        speaker: 'speaker',
        text: 'Correction: the relevance is the realtime architecture, not React itself.',
      }),
    )

    expect(covered.obligations[0]?.status).toBe('covered')
    expect(corrected.phase).toBe('answering')
    expect(corrected.obligations[0]).toEqual({
      id: 'candidate-relevance',
      label: 'Why it matters to candidates',
      status: 'partial',
      evidence: {
        turnId: 'turn-correction',
        quote: 'Correction: the relevance is the realtime architecture',
      },
    })
  })

  test('recovers from a failed analysis on the next finalized turn', async () => {
    let shouldFail = false
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (shouldFail) {
        shouldFail = false
        throw new Error('Transient model failure')
      }

      const latest = transcript.at(-1)
      if (latest?.speaker === 'questioner') return outreachQuestionAnalysis()

      return {
        question: outreachQuestion,
        obligations: [
          {
            id: 'what-was-built',
            label: 'What was built',
            status: 'covered',
            evidence: {
              turnId: latest?.id ?? '',
              quote: 'I built Answer Map.',
            },
          },
        ],
      }
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    shouldFail = true
    const failed = await engine.ingest(
      transcriptEvent({ id: 'turn-failed', speaker: 'speaker', text: 'Let me think.' }),
    )
    const recovered = await engine.ingest(
      transcriptEvent({ id: 'turn-retry', speaker: 'speaker', text: 'I built Answer Map.' }),
    )

    expect(failed.analysisError).not.toBeNull()
    expect(recovered.analysisError).toBeNull()
    expect(recovered.obligations[0]?.status).toBe('covered')
    expect(recovered.transcript.map(({ id }) => id)).toEqual([
      'turn-question',
      'turn-failed',
      'turn-retry',
    ])
  })

  test('replaces the map when the interviewer asks a new compound question', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      const latest = transcript.at(-1)

      if (latest?.id === 'turn-question-2') {
        return {
          question: 'How would you ship it and measure whether it works?',
          obligations: [
            {
              id: 'shipping-plan',
              label: 'How it would ship',
              status: 'unanswered',
              evidence: null,
            },
            {
              id: 'success-metric',
              label: 'How success is measured',
              status: 'unanswered',
              evidence: null,
            },
          ],
        }
      }

      return outreachQuestionAnalysis()
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question-1', speaker: 'questioner', text: outreachQuestion }),
    )
    const nextQuestion = await engine.ingest(
      transcriptEvent({
        id: 'turn-question-2',
        speaker: 'questioner',
        text: 'How would you ship it and measure whether it works?',
      }),
    )

    expect(nextQuestion.question).toBe('How would you ship it and measure whether it works?')
    expect(nextQuestion.obligations.map(({ id }) => id)).toEqual([
      'shipping-plan',
      'success-metric',
    ])
  })

  test('preserves the active map when an interviewer acknowledgement is not a new question', async () => {
    const analyze: AnalyzeConversation = async ({ transcript }) =>
      transcript.at(-1)?.id === 'turn-acknowledgement'
        ? { question: null, obligations: [], guidance: null }
        : outreachQuestionAnalysis()
    const engine = createAnswerMapEngine({ analyze })

    const active = await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const acknowledged = await engine.ingest(
      transcriptEvent({
        id: 'turn-acknowledgement',
        speaker: 'questioner',
        text: 'Okay, mm-hmm.',
      }),
    )

    expect(acknowledged.phase).toBe(active.phase)
    expect(acknowledged.question).toBe(active.question)
    expect(acknowledged.obligations).toEqual(active.obligations)
    expect(acknowledged.guidance).toEqual(active.guidance)
    expect(acknowledged.cue).toEqual(active.cue)
    expect(acknowledged.analysisError).toBeNull()
    expect(acknowledged.analyzedThroughTurnId).toBe('turn-acknowledgement')
    expect(acknowledged.transcript.map(({ id }) => id)).toEqual([
      'turn-question',
      'turn-acknowledgement',
    ])
  })

  test('preserves in-flight candidate coverage when an acknowledgement finishes first', async () => {
    const coverageStarted = Promise.withResolvers<void>()
    const releaseCoverage = Promise.withResolvers<void>()
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      const latest = transcript.at(-1)
      if (latest?.id === 'turn-answer') {
        coverageStarted.resolve()
        await releaseCoverage.promise
        return {
          question: outreachQuestion,
          obligations: [
            {
              id: 'what-was-built',
              label: 'What was built',
              status: 'covered',
              evidence: {
                turnId: 'turn-answer',
                quote: 'I built Answer Map.',
              },
            },
          ],
        }
      }
      if (latest?.id === 'turn-acknowledgement') {
        return { question: null, obligations: [], guidance: null }
      }
      return outreachQuestionAnalysis()
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const coverage = engine.ingest(
      transcriptEvent({
        id: 'turn-answer',
        speaker: 'speaker',
        text: 'I built Answer Map.',
      }),
    )
    await coverageStarted.promise

    const acknowledged = await engine.ingest(
      transcriptEvent({
        id: 'turn-acknowledgement',
        speaker: 'questioner',
        text: 'Okay, mm-hmm.',
      }),
    )
    expect(acknowledged.obligations[0]?.status).toBe('unanswered')

    releaseCoverage.resolve()
    await coverage

    expect(engine.snapshot().question).toBe(outreachQuestion)
    expect(engine.snapshot().obligations[0]).toMatchObject({
      id: 'what-was-built',
      status: 'covered',
      evidence: {
        turnId: 'turn-answer',
        quote: 'I built Answer Map.',
      },
    })
  })

  test('still discards in-flight coverage after a real replacement question is confirmed', async () => {
    const coverageStarted = Promise.withResolvers<void>()
    const releaseCoverage = Promise.withResolvers<void>()
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      const latest = transcript.at(-1)
      if (latest?.id === 'turn-answer') {
        coverageStarted.resolve()
        await releaseCoverage.promise
        return {
          question: outreachQuestion,
          obligations: [
            {
              id: 'what-was-built',
              label: 'What was built',
              status: 'covered',
              evidence: {
                turnId: 'turn-answer',
                quote: 'I built Answer Map.',
              },
            },
          ],
        }
      }
      if (latest?.id === 'turn-replacement-question') {
        return {
          question: 'How would you ship it?',
          obligations: [
            {
              id: 'shipping-plan',
              label: 'How it would ship',
              status: 'unanswered',
              evidence: null,
            },
          ],
        }
      }
      return outreachQuestionAnalysis()
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const staleCoverage = engine.ingest(
      transcriptEvent({
        id: 'turn-answer',
        speaker: 'speaker',
        text: 'I built Answer Map.',
      }),
    )
    await coverageStarted.promise

    await engine.ingest(
      transcriptEvent({
        id: 'turn-replacement-question',
        speaker: 'questioner',
        text: 'How would you ship it?',
      }),
    )
    releaseCoverage.resolve()
    await staleCoverage

    expect(engine.snapshot().question).toBe('How would you ship it?')
    expect(engine.snapshot().obligations).toEqual([
      {
        id: 'shipping-plan',
        label: 'How it would ship',
        status: 'unanswered',
        evidence: null,
      },
    ])
  })

  test('reports analysis latency and the finalized turn represented by the map', async () => {
    const timestamps = [100, 137]
    const engine = createAnswerMapEngine({
      analyze: async () => outreachQuestionAnalysis(),
      now: () => timestamps.shift() ?? 137,
    })

    const snapshot = await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )

    expect(snapshot.analysisDurationMs).toBe(37)
    expect(snapshot.analyzedThroughTurnId).toBe('turn-question')
  })

  test('drives the outreach story from open obligations to a complete answer', async () => {
    const engine = createAnswerMapEngine({ analyze: createGuidedDemoAnalyzer() })

    const questionSnapshot = await engine.ingest(guidedDemo.question)
    expect(questionSnapshot.obligations.map(({ status }) => status)).toEqual([
      'unanswered',
      'unanswered',
      'unanswered',
    ])
    expect(nextAnswerSuggestion(questionSnapshot)?.obligationId).toBe('what-was-built')

    const firstAnswerSnapshot = await engine.ingest(guidedDemo.answers[0])
    expect(firstAnswerSnapshot.obligations.map(({ status }) => status)).toEqual([
      'covered',
      'partial',
      'unanswered',
    ])
    expect(firstAnswerSnapshot.guidance?.points.map(({ obligationId }) => obligationId)).toEqual([
      'what-was-built',
      'technical-difficulty',
      'candidate-relevance',
    ])
    expect(nextAnswerSuggestion(firstAnswerSnapshot)?.obligationId).toBe(
      'technical-difficulty',
    )

    const technicalSnapshot = await engine.ingest(guidedDemo.answers[1])
    expect(technicalSnapshot.obligations.map(({ status }) => status)).toEqual([
      'covered',
      'covered',
      'unanswered',
    ])

    const completedSnapshot = await engine.ingest(guidedDemo.answers[2]!)
    expect(completedSnapshot.phase).toBe('complete')
    expect(completedSnapshot.obligations.map(({ status }) => status)).toEqual([
      'covered',
      'covered',
      'covered',
    ])
    expect(completedSnapshot.obligations[2]?.evidence?.quote).toBe(
      guidedDemo.answers[2]?.text,
    )
    expect(completedSnapshot.guidance?.fullAnswer?.text).toContain('Candidates can see')
    expect(completedSnapshot.guidance?.points).toHaveLength(3)
    expect(nextAnswerSuggestion(completedSnapshot)).toBeNull()
  })

  test('preserves every individual answer across coverage updates regardless of answer order', async () => {
    const initialGuidance = {
      fullAnswer: {
        text: 'I built Answer Map. The hard part was keeping the state trustworthy.',
        grounding: [
          { kind: 'fact', factId: 'answer-map-product' },
          { kind: 'fact', factId: 'answer-map-correctness' },
        ],
      },
      points: [
        {
          obligationId: 'what-was-built',
          text: 'I built Answer Map.',
          grounding: [{ kind: 'fact', factId: 'answer-map-product' }],
        },
        {
          obligationId: 'technical-difficulty',
          text: 'The hard part was keeping the state trustworthy.',
          grounding: [{ kind: 'fact', factId: 'answer-map-correctness' }],
        },
      ],
      unsupportedObligationIds: [],
    } as const
    const analyze: AnalyzeConversation = async ({ transcript }) => {
      if (transcript.at(-1)?.speaker === 'questioner') {
        return {
          question: outreachQuestion,
          obligations: outreachQuestionAnalysis().obligations.slice(0, 2),
          guidance: initialGuidance,
        }
      }

      return {
        question: outreachQuestion,
        obligations: [
          {
            id: 'what-was-built',
            label: 'What was built',
            status: 'covered',
            evidence: {
              turnId: 'turn-answer',
              quote: 'I built Answer Map.',
            },
          },
          {
            id: 'technical-difficulty',
            label: 'What was technically difficult',
            status: 'unanswered',
            evidence: null,
          },
        ],
      }
    }
    const engine = createAnswerMapEngine({ analyze })

    await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )
    const updated = await engine.ingest(
      transcriptEvent({
        id: 'turn-answer',
        speaker: 'speaker',
        text: 'I built Answer Map.',
      }),
    )

    expect(updated.guidance?.fullAnswer).toEqual(initialGuidance.fullAnswer)
    expect(updated.guidance?.points).toEqual(initialGuidance.points)
    expect(updated.guidance?.unsupportedObligationIds).toEqual([])
    expect(nextAnswerSuggestion(updated)?.obligationId).toBe('technical-difficulty')
  })

  test('covers sub-questions independently when the candidate answers out of order', async () => {
    const engine = createAnswerMapEngine({ analyze: createGuidedDemoAnalyzer() })

    await engine.ingest(guidedDemo.question)
    const outOfOrder = await engine.ingest(guidedDemo.answers[2]!)

    expect(outOfOrder.obligations.map(({ status }) => status)).toEqual([
      'unanswered',
      'unanswered',
      'covered',
    ])
    expect(outOfOrder.guidance?.points.map(({ obligationId }) => obligationId)).toEqual([
      'what-was-built',
      'technical-difficulty',
      'candidate-relevance',
    ])
    expect(nextAnswerSuggestion(outOfOrder)?.obligationId).toBe('what-was-built')
  })

  test('publishes a drafting cue before the verified map', async () => {
    const published: AnswerMapSnapshot[] = []
    const engine = createAnswerMapEngine({
      onSnapshot(snapshot) {
        published.push(snapshot)
      },
      async analyze(_input, context) {
        context?.onCue('I built Answer Map to make compound questions actionable.')
        return outreachQuestionAnalysis()
      },
    })

    const final = await engine.ingest(
      transcriptEvent({ id: 'turn-question', speaker: 'questioner', text: outreachQuestion }),
    )

    expect(
      published.some(
        (snapshot) =>
          snapshot.cue.state === 'streaming' &&
          snapshot.cue.text === 'I built Answer Map to make compound questions actionable.',
      ),
    ).toBe(true)
    expect(final.cue.state).toBe('verified')
    expect(final.cue.text).toContain('I built Answer Map')
  })

  test('aborts a stale question request when a newer question arrives', async () => {
    let firstAborted = false
    const engine = createAnswerMapEngine({
      async analyze(input, context) {
        if (input.transcript.at(-1)?.id === 'question-old') {
          await new Promise<void>((resolve, reject) => {
            context?.signal.addEventListener(
              'abort',
              () => {
                firstAborted = true
                reject(new DOMException('Aborted', 'AbortError'))
              },
              { once: true },
            )
            setTimeout(resolve, 100)
          })
        }
        const question = input.transcript.at(-1)?.text ?? null
        return {
          question,
          obligations: [
            {
              id: 'new-ask',
              label: 'New ask',
              status: 'unanswered',
              evidence: null,
            },
          ],
        }
      },
    })

    const oldRequest = engine.ingest(
      transcriptEvent({
        id: 'question-old',
        speaker: 'questioner',
        text: 'Old question?',
      }),
    )
    await Promise.resolve()
    const latest = await engine.ingest(
      transcriptEvent({
        id: 'question-new',
        speaker: 'questioner',
        text: 'New question?',
      }),
    )
    await oldRequest

    expect(firstAborted).toBe(true)
    expect(latest.question).toBe('New question?')
    expect(engine.snapshot().analyzedThroughTurnId).toBe('question-new')
  })

  test('does not let a failed partial cue replace the last verified cue', async () => {
    const engine = createAnswerMapEngine({
      async analyze(input, context) {
        const latest = input.transcript.at(-1)
        if (latest?.id === 'question-failing') {
          context?.onCue('This partial draft must not survive.')
          throw new Error('model failed')
        }
        context?.onCue('This is the verified cue.')
        return outreachQuestionAnalysis()
      },
    })

    await engine.ingest(
      transcriptEvent({ id: 'question-good', speaker: 'questioner', text: outreachQuestion }),
    )
    const failed = await engine.ingest(
      transcriptEvent({
        id: 'question-failing',
        speaker: 'questioner',
        text: 'A follow-up question?',
      }),
    )

    expect(failed.cue.state).toBe('stale')
    expect(failed.cue.text).toBe('This is the verified cue.')
    expect(failed.analysisError).not.toBeNull()
  })
})

const outreachQuestion =
  'What did you build, what was technically difficult, and why does it matter to candidates?'

function outreachQuestionAnalysis() {
  return {
    question: outreachQuestion,
    obligations: [
      {
        id: 'what-was-built',
        label: 'What was built',
        status: 'unanswered' as const,
        evidence: null,
      },
      {
        id: 'technical-difficulty',
        label: 'What was technically difficult',
        status: 'unanswered' as const,
        evidence: null,
      },
      {
        id: 'candidate-relevance',
        label: 'Why it matters to candidates',
        status: 'unanswered' as const,
        evidence: null,
      },
    ],
  }
}

function transcriptEvent(
  input: Pick<TranscriptEvent, 'id' | 'speaker' | 'text'>,
): TranscriptEvent {
  return {
    ...input,
    atMs: 1_000,
    isFinal: true,
  }
}
