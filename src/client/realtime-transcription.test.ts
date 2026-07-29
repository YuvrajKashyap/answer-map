import { describe, expect, test } from 'bun:test'

import {
  createSilenceCommitDetector,
  createSpeakerAttribution,
  decodeRealtimeEvent,
} from './realtime-transcription.ts'

describe('Realtime transcription event decoder', () => {
  test('decodes transcript deltas without trusting arbitrary data-channel JSON', () => {
    expect(
      decodeRealtimeEvent(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.delta',
          item_id: 'item-1',
          delta: 'I built',
        }),
      ),
    ).toEqual({ type: 'transcript.delta', itemId: 'item-1', text: 'I built' })
  })

  test('decodes finalized transcripts by item id', () => {
    expect(
      decodeRealtimeEvent(
        JSON.stringify({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'item-1',
          transcript: 'I built Answer Map.',
        }),
      ),
    ).toEqual({
      type: 'transcript.completed',
      itemId: 'item-1',
      text: 'I built Answer Map.',
    })
  })

  test('surfaces API errors and ignores malformed events', () => {
    expect(
      decodeRealtimeEvent(
        JSON.stringify({ type: 'error', error: { message: 'Audio buffer is empty' } }),
      ),
    ).toEqual({ type: 'error', message: 'Audio buffer is empty' })
    expect(decodeRealtimeEvent('{not json')).toBeNull()
    expect(decodeRealtimeEvent(JSON.stringify({ type: 'session.created' }))).toBeNull()
  })
})

describe('Realtime speaker attribution', () => {
  test('advances to the answerer as soon as the interviewer turn is committed', () => {
    const attribution = createSpeakerAttribution('questioner')

    expect(attribution.observeDelta('question-item')).toBe('questioner')
    expect(attribution.commitTurn()).toEqual({
      committedRole: 'questioner',
      nextRole: 'speaker',
    })
    expect(attribution.observeCompleted('question-item')).toBe('questioner')
    expect(attribution.observeDelta('answer-item')).toBe('speaker')
  })

  test('preserves the committed role when completion arrives after the next item starts', () => {
    const attribution = createSpeakerAttribution('questioner')

    expect(attribution.commitTurn()).toEqual({
      committedRole: 'questioner',
      nextRole: 'speaker',
    })
    expect(attribution.observeDelta('answer-item')).toBe('speaker')
    expect(attribution.observeCompleted('late-question-item')).toBe('questioner')
    expect(attribution.observeCompleted('answer-item')).toBe('speaker')
  })
})

describe('Realtime answer segmentation', () => {
  test('commits only after voiced audio is followed by a meaningful pause', () => {
    const detector = createSilenceCommitDetector()

    expect(detector.observe(0, 0)).toBe(false)
    expect(detector.observe(0.04, 100)).toBe(false)
    expect(detector.observe(0.05, 500)).toBe(false)
    expect(detector.observe(0.002, 1_000)).toBe(false)
    expect(detector.observe(0.002, 1_450)).toBe(true)
    expect(detector.observe(0.002, 1_500)).toBe(false)
  })

  test('commits long uninterrupted answers before the transcript buffer grows stale', () => {
    const detector = createSilenceCommitDetector()

    expect(detector.observe(0.04, 0)).toBe(false)
    expect(detector.observe(0.04, 7_999)).toBe(false)
    expect(detector.observe(0.04, 8_001)).toBe(true)
  })
})
