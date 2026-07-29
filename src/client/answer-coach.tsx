import { AnimatePresence, motion } from 'motion/react'

import {
  nextAnswerSuggestion,
  type AnswerMapSnapshot,
  type GroundingRef,
} from '../answer-map.ts'
import { candidateFact } from '../candidate-profile.ts'
import { gravitationalEase } from './motion-presets.ts'

export function AnswerCoach({
  snapshot,
  mapping,
  reduceMotion,
}: {
  readonly snapshot: AnswerMapSnapshot
  readonly mapping: boolean
  readonly reduceMotion: boolean | null
}) {
  const next = nextAnswerSuggestion(snapshot)
  const streamedCue =
    snapshot.cue.state === 'streaming' && snapshot.cue.text.trim().length > 0
      ? snapshot.cue.text
      : null
  const guidance = snapshot.guidance
  const sourceCount = new Set(
    [
      ...(guidance?.fullAnswer?.grounding ?? []),
      ...(guidance?.points.flatMap((point) => [...point.grounding]) ?? []),
    ].map(groundingKey),
  ).size

  return (
    <motion.section
      className="hud-panel hud-coach"
      aria-labelledby="coach-title"
      initial={reduceMotion ? false : { opacity: 0, y: 22 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, ease: gravitationalEase, delay: 0.4 }}
    >
      <div className="panel-heading">
        <h2 id="coach-title">Answer assist</h2>
        <span className={`coach-state${mapping ? ' is-mapping' : ''}`} role="status">
          <i />
          {mapping ? 'Adapting' : sourceCount > 0 ? `${sourceCount} sources` : 'Grounded'}
        </span>
      </div>

      <div className="coach-body" aria-live="polite">
        {snapshot.question === null ? (
          <CoachEmpty
            eyebrow="Waiting"
            text="The personalized answer plan appears as soon as the question lands."
          />
        ) : guidance === null ? (
          <CoachEmpty
            eyebrow={snapshot.analysisError === null ? 'No safe answer' : 'Plan preserved'}
            text={
              snapshot.analysisError ??
              'The candidate profile does not contain enough evidence to answer this honestly.'
            }
          />
        ) : (
          <>
            {(streamedCue !== null || next !== null) && snapshot.phase !== 'complete' && (
              <div className="coach-next">
                <span>
                  Say this next
                  {streamedCue !== null ? ' · Drafting' : ''}
                </span>
                <p>{streamedCue ?? next?.text}</p>
                {streamedCue === null && next !== null && (
                  <SourceLine grounding={next.grounding} />
                )}
              </div>
            )}

            {snapshot.phase === 'complete' && (
              <div className="coach-complete" role="status">
                <span aria-hidden="true">✓</span>
                Every ask is covered.
              </div>
            )}

            <details className="coach-full">
              <summary>
                <span>Combined answer</span>
                <span aria-hidden="true">+</span>
              </summary>
              <AnimatePresence mode="wait" initial={false}>
                <motion.p
                  key={guidance.fullAnswer?.text ?? 'unsupported-full-answer'}
                  initial={reduceMotion ? false : { opacity: 0, y: 9 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -7 }}
                  transition={{ duration: 0.24, ease: gravitationalEase }}
                >
                  {guidance.fullAnswer?.text ??
                    'A complete answer is unavailable until every sub-question has truthful support.'}
                </motion.p>
              </AnimatePresence>
              {guidance.fullAnswer !== null && (
                <SourceLine grounding={guidance.fullAnswer.grounding} />
              )}
            </details>

            {guidance.unsupportedObligationIds.length > 0 && (
              <p className="coach-unsupported">
                Missing truthful support for{' '}
                {guidance.unsupportedObligationIds
                  .map((id) => obligationLabel(snapshot, id).toLowerCase())
                  .join(', ')}
                .
              </p>
            )}
          </>
        )}
      </div>

      <details className="coach-diagnostics">
        <summary>Diagnostics</summary>
        <dl>
          <div>
            <dt>Request</dt>
            <dd>{snapshot.latestMetrics?.requestId.slice(0, 8) ?? '—'}</dd>
          </div>
          <div>
            <dt>First cue</dt>
            <dd>
              {snapshot.latestMetrics?.firstCueMs === null ||
              snapshot.latestMetrics === null
                ? '—'
                : `${Math.round(snapshot.latestMetrics.firstCueMs)} ms`}
            </dd>
          </div>
          <div>
            <dt>Full map</dt>
            <dd>
              {snapshot.latestMetrics === null
                ? '—'
                : `${Math.round(snapshot.latestMetrics.fullAnalysisMs)} ms`}
            </dd>
          </div>
          <div>
            <dt>Cache</dt>
            <dd>
              {snapshot.latestMetrics?.promptCacheHit === null ||
              snapshot.latestMetrics === null
                ? 'unknown'
                : snapshot.latestMetrics.promptCacheHit
                  ? 'hit'
                  : 'miss'}
            </dd>
          </div>
        </dl>
        {snapshot.analysisError !== null && <p>{snapshot.analysisError}</p>}
      </details>
      <p className="coach-contract">Generated only from candidate-approved facts.</p>
    </motion.section>
  )
}

function CoachEmpty({
  eyebrow,
  text,
}: {
  readonly eyebrow: string
  readonly text: string
}) {
  return (
    <div className="coach-empty">
      <span>{eyebrow}</span>
      <p>{text}</p>
    </div>
  )
}

function SourceLine({ grounding }: { readonly grounding: readonly GroundingRef[] }) {
  const labels = grounding.map((ref) =>
    ref.kind === 'fact'
      ? (candidateFact(ref.factId)?.label ?? 'Approved Proof Pack fact')
      : 'Screen context',
  )

  return (
    <p className="coach-sources">
      <span aria-hidden="true">✓</span>
      Supported by {labels.join(' + ')}
    </p>
  )
}

function groundingKey(ref: GroundingRef) {
  return ref.kind === 'fact' ? `fact:${ref.factId}` : `screen:${ref.captureId}`
}

function obligationLabel(snapshot: AnswerMapSnapshot, obligationId: string) {
  return (
    snapshot.obligations.find((obligation) => obligation.id === obligationId)?.label ??
    obligationId
  )
}
