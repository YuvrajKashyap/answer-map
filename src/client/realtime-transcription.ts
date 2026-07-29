import type { Speaker } from '../answer-map.ts'

export type RealtimeTranscriptEvent =
  | { readonly type: 'transcript.delta'; readonly itemId: string; readonly text: string }
  | { readonly type: 'transcript.completed'; readonly itemId: string; readonly text: string }
  | { readonly type: 'error'; readonly message: string }

export interface RealtimeTranscriptionSession {
  commitTurn(): void
  setAutoCommit(enabled: boolean): void
  close(): void
}

export interface SilenceCommitDetector {
  observe(level: number, atMs: number): boolean
  reset(): void
}

export function createSilenceCommitDetector(input: {
  readonly voiceThreshold?: number
  readonly silenceMs?: number
  readonly minimumSpeechMs?: number
  readonly maximumSegmentMs?: number
} = {}): SilenceCommitDetector {
  const voiceThreshold = input.voiceThreshold ?? 0.015
  const silenceMs = input.silenceMs ?? 900
  const minimumSpeechMs = input.minimumSpeechMs ?? 300
  const maximumSegmentMs = input.maximumSegmentMs ?? 8_000
  let speechStartedAt: number | null = null
  let lastVoiceAt: number | null = null

  function reset() {
    speechStartedAt = null
    lastVoiceAt = null
  }

  return {
    observe(level, atMs) {
      if (level >= voiceThreshold) {
        speechStartedAt ??= atMs
        lastVoiceAt = atMs
      }

      if (speechStartedAt === null || lastVoiceAt === null) return false

      const hasMinimumSpeech = lastVoiceAt - speechStartedAt >= minimumSpeechMs
      const reachedMaximum = atMs - speechStartedAt >= maximumSegmentMs
      const reachedSilence = hasMinimumSpeech && atMs - lastVoiceAt >= silenceMs

      if (!reachedMaximum && !reachedSilence) return false

      reset()
      return true
    },

    reset,
  }
}

export interface SpeakerAttribution {
  observeDelta(itemId: string): Speaker
  observeCompleted(itemId: string): Speaker
  commitTurn(): { readonly committedRole: Speaker; readonly nextRole: Speaker }
  setActiveRole(role: Speaker): void
}

export function createSpeakerAttribution(initialRole: Speaker): SpeakerAttribution {
  let activeRole = initialRole
  let streamingItemId: string | null = null
  const rolesByItem = new Map<string, Speaker>()
  const pendingCommits: Array<{ itemId: string | null; role: Speaker }> = []

  return {
    observeDelta(itemId) {
      const pending = pendingCommits.find((commit) => commit.itemId === itemId)
      const role = rolesByItem.get(itemId) ?? pending?.role ?? activeRole
      rolesByItem.set(itemId, role)

      if (pending === undefined) streamingItemId = itemId
      return role
    },

    observeCompleted(itemId) {
      const exactPendingIndex = pendingCommits.findIndex(
        (commit) => commit.itemId === itemId,
      )
      const pendingIndex =
        exactPendingIndex === -1
          ? pendingCommits.findIndex((commit) => commit.itemId === null)
          : exactPendingIndex
      const pending = pendingIndex === -1 ? undefined : pendingCommits[pendingIndex]
      const role = rolesByItem.get(itemId) ?? pending?.role ?? activeRole

      if (pendingIndex !== -1) pendingCommits.splice(pendingIndex, 1)
      rolesByItem.delete(itemId)
      if (streamingItemId === itemId) streamingItemId = null
      return role
    },

    commitTurn() {
      const committedRole = activeRole

      if (streamingItemId !== null) rolesByItem.set(streamingItemId, committedRole)
      pendingCommits.push({ itemId: streamingItemId, role: committedRole })
      streamingItemId = null
      if (committedRole === 'questioner') activeRole = 'speaker'

      return { committedRole, nextRole: activeRole }
    },

    setActiveRole(role) {
      activeRole = role
    },
  }
}

export async function startRealtimeTranscription(input: {
  readonly clientSecret: string
  readonly onEvent: (event: RealtimeTranscriptEvent) => void
  readonly onAutoCommit?: () => void
  /** Optional mic level tap (RMS, ~20Hz) for UI meters. Does not affect commits. */
  readonly onLevel?: (level: number) => void
}): Promise<RealtimeTranscriptionSession> {
  const peerConnection = new RTCPeerConnection()
  const mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
  const dataChannel = peerConnection.createDataChannel('oai-events')
  const silenceDetector = createSilenceCommitDetector()
  let autoCommitEnabled = false
  let audioContext: AudioContext | null = null
  let audioMonitor: ReturnType<typeof setInterval> | null = null

  try {
    for (const track of mediaStream.getTracks()) {
      peerConnection.addTrack(track, mediaStream)
    }

    dataChannel.addEventListener('message', (message) => {
      if (typeof message.data !== 'string') return
      const event = decodeRealtimeEvent(message.data)
      if (event !== null) input.onEvent(event)
    })

    const offer = await peerConnection.createOffer()
    await peerConnection.setLocalDescription(offer)
    if (offer.sdp === undefined) throw new Error('Browser created an empty WebRTC offer')

    const response = await fetch('https://api.openai.com/v1/realtime/calls', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.clientSecret}`,
        'Content-Type': 'application/sdp',
      },
      body: offer.sdp,
    })

    if (!response.ok) {
      throw new Error(
        response.status === 429
          ? 'OpenAI Realtime rejected the session (429). Check project credits or rate limits.'
          : `Realtime connection failed with status ${response.status}`,
      )
    }

    await peerConnection.setRemoteDescription({
      type: 'answer',
      sdp: await response.text(),
    })
    await waitForDataChannel(dataChannel)

    audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(mediaStream)
    const analyser = audioContext.createAnalyser()
    const samples = new Float32Array(analyser.fftSize)
    source.connect(analyser)
    await audioContext.resume()
    audioMonitor = setInterval(() => {
      if (dataChannel.readyState !== 'open') return

      analyser.getFloatTimeDomainData(samples)
      const level = rootMeanSquare(samples)
      input.onLevel?.(level)

      if (!autoCommitEnabled) return

      if (silenceDetector.observe(level, performance.now())) {
        input.onAutoCommit?.()
        dataChannel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      }
    }, 50)

    return {
      commitTurn() {
        if (dataChannel.readyState !== 'open') {
          throw new Error('Realtime transcription is not connected')
        }

        silenceDetector.reset()
        dataChannel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      },

      setAutoCommit(enabled) {
        autoCommitEnabled = enabled
        silenceDetector.reset()
      },

      close() {
        if (audioMonitor !== null) clearInterval(audioMonitor)
        void audioContext?.close()
        stopSession(peerConnection, mediaStream, dataChannel)
      },
    }
  } catch (error) {
    if (audioMonitor !== null) clearInterval(audioMonitor)
    void audioContext?.close()
    stopSession(peerConnection, mediaStream, dataChannel)
    throw error
  }
}

export function decodeRealtimeEvent(raw: string): RealtimeTranscriptEvent | null {
  let parsed: unknown

  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (!isRecord(parsed) || typeof parsed.type !== 'string') return null

  if (
    parsed.type === 'conversation.item.input_audio_transcription.delta' &&
    typeof parsed.item_id === 'string' &&
    typeof parsed.delta === 'string'
  ) {
    return { type: 'transcript.delta', itemId: parsed.item_id, text: parsed.delta }
  }

  if (
    parsed.type === 'conversation.item.input_audio_transcription.completed' &&
    typeof parsed.item_id === 'string' &&
    typeof parsed.transcript === 'string'
  ) {
    return {
      type: 'transcript.completed',
      itemId: parsed.item_id,
      text: parsed.transcript,
    }
  }

  if (parsed.type === 'error' && isRecord(parsed.error)) {
    return {
      type: 'error',
      message:
        typeof parsed.error.message === 'string'
          ? parsed.error.message
          : 'Realtime transcription failed.',
    }
  }

  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rootMeanSquare(samples: Float32Array) {
  let sum = 0

  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

async function waitForDataChannel(dataChannel: RTCDataChannel) {
  if (dataChannel.readyState === 'open') return

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Realtime data channel did not open'))
    }, 10_000)

    function cleanup() {
      clearTimeout(timeout)
      dataChannel.removeEventListener('open', handleOpen)
      dataChannel.removeEventListener('error', handleError)
    }

    function handleOpen() {
      cleanup()
      resolve()
    }

    function handleError() {
      cleanup()
      reject(new Error('Realtime data channel failed'))
    }

    dataChannel.addEventListener('open', handleOpen)
    dataChannel.addEventListener('error', handleError)
  })
}

function stopSession(
  peerConnection: RTCPeerConnection,
  mediaStream: MediaStream,
  dataChannel: RTCDataChannel,
) {
  for (const track of mediaStream.getTracks()) track.stop()
  dataChannel.close()
  peerConnection.close()
}
