import { treaty } from '@elysia/eden'
import { AnimatePresence, motion, useReducedMotion, useSpring, useTransform } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

import {
  createAnswerMapEngine,
  nextAnswerSuggestion,
  type AnswerMapEngine,
  type AnswerMapSnapshot,
  type AnswerObligation,
  type AnswerSuggestion,
  type CoverageStatus,
  type Speaker,
  type TranscriptEvent,
} from '../answer-map.ts'
import { createGuidedDemoAnalyzer, guidedDemo } from '../guided-demo.ts'
import { createStreamingAnalyzer } from './analysis-stream.ts'
import { AnswerCoach } from './answer-coach.tsx'
import { OBLIGATION_COVERED_EVENT } from './app-events.ts'
import { authorizedFetch, localApiHeaders } from './local-access.ts'
import { gravitationalEase, ledgerDeal, magneticSpring, popSpring, wordRise } from './motion-presets.ts'
import { ProofPackPanel } from './proof-pack-panel.tsx'
import { World } from './scene.tsx'
import type { App } from '../server.ts'
import {
  createSpeakerAttribution,
  startRealtimeTranscription,
  type RealtimeTranscriptEvent,
  type RealtimeTranscriptionSession,
} from './realtime-transcription.ts'
import {
  startScreenContext,
  type ScreenCapture,
  type ScreenContextController,
} from './screen-context.ts'

const api = treaty<App>(window.location.origin, { headers: localApiHeaders() })
const PUBLIC_DEMO =
  typeof ANSWER_MAP_PUBLIC_DEMO !== 'undefined' && ANSWER_MAP_PUBLIC_DEMO

declare const ANSWER_MAP_PUBLIC_DEMO: boolean

const statusCopy: Record<CoverageStatus, string> = {
  unanswered: 'Open',
  partial: 'In progress',
  covered: 'Covered',
}

type ProductMode = 'guided' | 'live'
type LiveStatus = 'idle' | 'connecting' | 'recording' | 'error'
type HudPanel = 'map' | 'coach' | 'feed'
type RightRailPanel = 'coach' | 'feed'

type FocusedEvidence = {
  readonly obligationId: string
  readonly turnId: string
  readonly quote: string
}

export { OBLIGATION_COVERED_EVENT }

const YAW_LIMIT = 34
const PITCH_DOWN_LIMIT = -13
const PITCH_UP_LIMIT = 15

export function AnswerMapApp() {
  const engine = useRef<AnswerMapEngine>(createDemoEngine())
  const runVersion = useRef(0)
  const liveSession = useRef<RealtimeTranscriptionSession | null>(null)
  const liveSessionId = useRef(crypto.randomUUID())
  const screenController = useRef<ScreenContextController | null>(null)
  const latestScreenCapture = useRef<ScreenCapture | null>(null)
  const liveStartedAt = useRef(0)
  const analysesInFlight = useRef(0)
  const speakerAttribution = useRef(createSpeakerAttribution('questioner'))
  const [snapshot, setSnapshot] = useState<AnswerMapSnapshot>(() => engine.current.snapshot())
  const [mode, setMode] = useState<ProductMode>('guided')
  const [isPlaying, setIsPlaying] = useState(false)
  const [liveStatus, setLiveStatus] = useState<LiveStatus>('idle')
  const [liveRole, setLiveRole] = useState<Speaker>('questioner')
  const [isMapping, setIsMapping] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [screenContextState, setScreenContextState] = useState<
    'off' | 'starting' | 'ready'
  >('off')
  const [reportSessionId, setReportSessionId] = useState<string | null>(null)
  const [desktopAlwaysOnTop, setDesktopAlwaysOnTop] = useState(true)
  const [serverStatus, setServerStatus] = useState(() =>
    PUBLIC_DEMO
      ? { online: true, liveReady: false }
      : { online: false, liveReady: false },
  )
  const [celebration, setCelebration] = useState(0)
  const [focusedEvidence, setFocusedEvidence] = useState<FocusedEvidence | null>(null)
  const [openPanel, setOpenPanel] = useState<HudPanel | null>(null)
  const [rightRailPanel, setRightRailPanel] = useState<RightRailPanel>('coach')
  const [mapExpanded, setMapExpanded] = useState(false)
  const [proofPackOpen, setProofPackOpen] = useState(false)
  const [askTheater, setAskTheater] = useState(false)
  const [hasLooked, setHasLooked] = useState(false)
  const [booting, setBooting] = useState(true)
  const [lensClock, setLensClock] = useState(() => formatClock(new Date()))
  const [battery, setBattery] = useState<number | null>(null)
  const previousPhase = useRef(snapshot.phase)
  const previousCovered = useRef(0)
  const prefersReducedMotion = useReducedMotion()

  // First-person camera. Click and drag (or arrow keys) to look around.
  const yaw = useSpring(0, { stiffness: 60, damping: 15, mass: 0.9 })
  const pitch = useSpring(0, { stiffness: 60, damping: 15, mass: 0.9 })
  const lookTarget = useRef({ yaw: 0, pitch: 0 })
  const lookDrag = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null)
  // Lens reflections drift against the camera so the glass reads as glass.
  const glintX = useTransform(yaw, (value) => value * -1.5)
  const glintY = useTransform(pitch, (value) => value * 1.1)
  // Mic energy, written by the realtime session (live) or synthesized from
  // streaming text (guided). The voice HUD canvas reads it every frame.
  const voiceLevel = useRef(0)
  const lastCaptionLength = useRef(0)

  useEffect(() => {
    const bootTimer = window.setTimeout(() => setBooting(false), 2400)
    const clockTimer = window.setInterval(() => setLensClock(formatClock(new Date())), 20_000)
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ readonly level: number }>
    }
    let cancelled = false
    nav
      .getBattery?.()
      .then((manager) => {
        if (!cancelled) setBattery(Math.round(manager.level * 100))
      })
      .catch(() => {})

    return () => {
      cancelled = true
      window.clearTimeout(bootTimer)
      window.clearInterval(clockTimer)
    }
  }, [])

  useEffect(() => {
    let isCurrent = true

    void engine.current.ingest(guidedDemo.question).then((next) => {
      if (isCurrent) setSnapshot(next)
    })
    if (!PUBLIC_DEMO) {
      void api.api.health.get().then(({ data, error }) => {
        if (!isCurrent) return
        setServerStatus({
          online: error === null && data?.status === 'ok',
          liveReady: error === null && data?.liveReady === true,
        })
      })
    }

    return () => {
      isCurrent = false
      runVersion.current += 1
      liveSession.current?.close()
      screenController.current?.stop()
    }
  }, [])

  const coveredCount = snapshot.obligations.filter(
    (obligation) => obligation.status === 'covered',
  ).length
  const progress = calculateProgress(snapshot)
  const speakerTurns = snapshot.transcript.filter((turn) => turn.speaker === 'speaker')
  const isLiveBusy =
    liveStatus === 'connecting' || (liveStatus === 'recording' && liveRole === 'speaker')
  const isReceiving = isPlaying || liveStatus === 'recording'

  useEffect(() => {
    if (previousPhase.current !== 'complete' && snapshot.phase === 'complete') {
      setCelebration((value) => value + 1)
    }
    previousPhase.current = snapshot.phase
  }, [snapshot.phase])

  useEffect(() => {
    if (coveredCount > previousCovered.current) {
      window.dispatchEvent(new CustomEvent(OBLIGATION_COVERED_EVENT))
    }
    previousCovered.current = coveredCount
  }, [coveredCount])

  // Guided mode has no microphone, so the interviewer beat and the streaming
  // demo words drive the voice meter instead.
  useEffect(() => {
    if (!askTheater) return
    const pulse = window.setInterval(() => {
      voiceLevel.current = 0.045 + Math.random() * 0.1
    }, 110)
    return () => window.clearInterval(pulse)
  }, [askTheater])

  useEffect(() => {
    if (mode !== 'guided' || !isPlaying) {
      lastCaptionLength.current = 0
      return
    }
    const last = snapshot.transcript[snapshot.transcript.length - 1]
    if (last === undefined) return
    if (last.text.length > lastCaptionLength.current) {
      voiceLevel.current = Math.min(
        0.17,
        0.05 + (last.text.length - lastCaptionLength.current) * 0.005,
      )
    }
    lastCaptionLength.current = last.text.length
  }, [snapshot, mode, isPlaying])

  async function selectMode(nextMode: ProductMode) {
    if (nextMode === mode) return

    runVersion.current += 1
    closeLiveSession()
    stopScreenContext()
    setIsPlaying(false)
    setAskTheater(false)
    setLiveStatus('idle')
    resetMappingState()
    setLiveError(null)
    setFocusedEvidence(null)
    speakerAttribution.current = createSpeakerAttribution('questioner')
    setMode(nextMode)

    if (nextMode === 'guided') {
      engine.current = createDemoEngine()
      setSnapshot(await engine.current.ingest(guidedDemo.question))
      return
    }

    setLiveSpeaker('questioner')
    engine.current = createLiveEngine(setLiveError, setSnapshot, liveAnalysisContext)
    setSnapshot(engine.current.snapshot())
  }

  async function resetCurrentSession() {
    runVersion.current += 1
    setIsPlaying(false)
    setAskTheater(false)
    setLiveError(null)
    resetMappingState()
    setFocusedEvidence(null)
    speakerAttribution.current = createSpeakerAttribution('questioner')
    stopScreenContext()

    if (mode === 'guided') {
      engine.current = createDemoEngine()
      setSnapshot(await engine.current.ingest(guidedDemo.question))
      return
    }

    closeLiveSession()
    setLiveStatus('idle')
    setLiveSpeaker('questioner')
    engine.current = createLiveEngine(setLiveError, setSnapshot, liveAnalysisContext)
    setSnapshot(engine.current.snapshot())
  }

  async function playDemo() {
    if (isPlaying) return

    if (snapshot.phase === 'complete' || speakerTurns.length > 0) {
      await resetCurrentSession()
    }

    const version = runVersion.current + 1
    runVersion.current = version
    setIsPlaying(true)

    // A short beat where the interviewer visibly asks the question that is
    // already on the record, then the scripted answers stream in.
    setAskTheater(true)
    await wait(1400)
    if (runVersion.current !== version) return
    setAskTheater(false)

    for (const answer of guidedDemo.answers) {
      const finished = await animateTranscriptTurn({
        answer,
        engine: engine.current,
        isCancelled: () => runVersion.current !== version,
        onSnapshot: setSnapshot,
      })

      if (!finished) return
      await wait(600)
    }

    if (runVersion.current === version) setIsPlaying(false)
  }

  async function startLive() {
    if (liveStatus === 'connecting' || liveStatus === 'recording') return

    if (!serverStatus.liveReady) {
      setLiveStatus('error')
      setLiveError(
        'Live mode is not configured on this server. Restart Bun after adding OPENAI_API_KEY.',
      )
      return
    }

    const version = runVersion.current + 1
    runVersion.current = version
    closeLiveSession()
    resetMappingState()
    setLiveStatus('connecting')
    setLiveError(null)
    speakerAttribution.current = createSpeakerAttribution('questioner')
    setLiveSpeaker('questioner')
    liveSessionId.current = crypto.randomUUID()
    setReportSessionId(null)
    latestScreenCapture.current = null
    engine.current = createLiveEngine(setLiveError, setSnapshot, liveAnalysisContext)
    setSnapshot(engine.current.snapshot())

    try {
      const { data, error } = await api.api['realtime-session'].post()
      if (runVersion.current !== version) return
      if (error !== null || data === null) {
        throw new Error('The server could not create a transcription session.')
      }

      liveStartedAt.current = Date.now()
      const session = await startRealtimeTranscription({
        clientSecret: data.value,
        onEvent(event) {
          if (runVersion.current === version) void handleRealtimeEvent(event, version)
        },
        onAutoCommit() {
          if (runVersion.current === version) speakerAttribution.current.commitTurn()
        },
        onLevel(level) {
          if (runVersion.current === version) voiceLevel.current = level
        },
      })

      if (runVersion.current !== version) {
        session.close()
        return
      }

      liveSession.current = session
      setLiveStatus('recording')
    } catch (error) {
      if (runVersion.current !== version) return
      setLiveStatus('error')
      setLiveError(readableError(error))
    }
  }

  async function handleRealtimeEvent(event: RealtimeTranscriptEvent, version: number) {
    if (event.type === 'error') {
      setLiveStatus('recording')
      setLiveError(event.message)
      return
    }

    const turnId = `realtime-${event.itemId}`
    const role =
      event.type === 'transcript.delta'
        ? speakerAttribution.current.observeDelta(event.itemId)
        : speakerAttribution.current.observeCompleted(event.itemId)
    const existing = engine.current
      .snapshot()
      .transcript.find((turn) => turn.id === turnId)
    const text =
      event.type === 'transcript.delta'
        ? `${existing?.text ?? ''}${event.text}`.trimStart()
        : event.text.trim()

    if (text.length === 0) return

    const transcriptEvent = {
      id: turnId,
      speaker: role,
      text,
      atMs: Math.max(0, Date.now() - liveStartedAt.current),
      isFinal: event.type === 'transcript.completed',
    } satisfies TranscriptEvent
    if (
      transcriptEvent.isFinal &&
      transcriptEvent.speaker === 'questioner' &&
      screenController.current !== null
    ) {
      try {
        latestScreenCapture.current = await screenController.current.capture()
      } catch (error) {
        setLiveError(`Screen context skipped: ${readableError(error)}`)
      }
    }

    const analysis = engine.current.ingest(transcriptEvent)

    // Ingest publishes transcript state synchronously. Paint it before the model
    // finishes so live words never wait behind coverage analysis.
    setSnapshot(engine.current.snapshot())

    if (!transcriptEvent.isFinal) return

    analysesInFlight.current += 1
    setIsMapping(true)

    const next = await analysis
    if (runVersion.current !== version) return
    setSnapshot(next)
    if (next.analysisError === null) setLiveError(null)

    analysesInFlight.current = Math.max(0, analysesInFlight.current - 1)
    setIsMapping(analysesInFlight.current > 0)

    if (next.phase === 'complete') {
      finishLiveSession()
      closeLiveSession()
      setLiveStatus('idle')
    }
  }

  function handOffToAnswer() {
    if (
      liveStatus !== 'recording' ||
      liveRole !== 'questioner' ||
      liveSession.current === null
    ) {
      return
    }

    try {
      liveSession.current.commitTurn()
      const { nextRole } = speakerAttribution.current.commitTurn()
      if (nextRole !== liveRole) setLiveSpeaker(nextRole)
      setLiveError(null)
    } catch (error) {
      setLiveStatus('error')
      setLiveError(readableError(error))
    }
  }

  function stopLive() {
    runVersion.current += 1
    finishLiveSession()
    closeLiveSession()
    setLiveStatus('idle')
    resetMappingState()
    setLiveError(null)
    stopScreenContext()
  }

  function finishLiveSession() {
    const sessionId = liveSessionId.current
    setReportSessionId(sessionId)
    void authorizedFetch(`/api/sessions/${encodeURIComponent(sessionId)}/finish`, {
      method: 'POST',
    })
    stopScreenContext()
  }

  async function downloadSessionReport() {
    if (reportSessionId === null) return
    const response = await authorizedFetch(
      `/api/sessions/${encodeURIComponent(reportSessionId)}/report`,
      { cache: 'no-store' },
    )
    if (!response.ok) {
      setLiveError('Session report is not available yet.')
      return
    }
    const report = await response.text()
    const url = URL.createObjectURL(
      new Blob([report], { type: 'application/json;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `answer-map-${reportSessionId.slice(0, 8)}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  function closeLiveSession() {
    liveSession.current?.close()
    liveSession.current = null
  }

  function liveAnalysisContext() {
    return {
      sessionId: liveSessionId.current,
      screenCapture: latestScreenCapture.current,
    }
  }

  async function toggleScreenContext() {
    if (screenController.current !== null) {
      stopScreenContext()
      return
    }

    setScreenContextState('starting')
    setLiveError(null)
    try {
      screenController.current = await startScreenContext()
      setScreenContextState('ready')
    } catch (error) {
      setScreenContextState('off')
      setLiveError(`Screen context could not start: ${readableError(error)}`)
    }
  }

  function stopScreenContext() {
    screenController.current?.stop()
    screenController.current = null
    latestScreenCapture.current = null
    setScreenContextState('off')
  }

  function setLiveSpeaker(speaker: Speaker) {
    speakerAttribution.current.setActiveRole(speaker)
    liveSession.current?.setAutoCommit(speaker === 'speaker')
    setLiveRole(speaker)
  }

  function resetMappingState() {
    analysesInFlight.current = 0
    setIsMapping(false)
  }

  function applyLook(deltaYaw: number, deltaPitch: number) {
    lookTarget.current.yaw = clamp(lookTarget.current.yaw + deltaYaw, -YAW_LIMIT, YAW_LIMIT)
    lookTarget.current.pitch = clamp(
      lookTarget.current.pitch + deltaPitch,
      PITCH_DOWN_LIMIT,
      PITCH_UP_LIMIT,
    )
    yaw.set(lookTarget.current.yaw)
    pitch.set(lookTarget.current.pitch)
  }

  function handleLookDown(event: React.PointerEvent<HTMLDivElement>) {
    if (prefersReducedMotion) return
    lookDrag.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (!hasLooked) setHasLooked(true)
  }

  function handleLookMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = lookDrag.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    const deltaX = event.clientX - drag.lastX
    const deltaY = event.clientY - drag.lastY
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    applyLook(deltaX * 0.11, deltaY * -0.085)
  }

  function handleLookUp() {
    lookDrag.current = null
  }

  function handleLookKey(event: React.KeyboardEvent<HTMLDivElement>) {
    if (prefersReducedMotion) return
    const step = 3.2
    if (event.key === 'ArrowLeft') applyLook(-step, 0)
    else if (event.key === 'ArrowRight') applyLook(step, 0)
    else if (event.key === 'ArrowUp') applyLook(0, step)
    else if (event.key === 'ArrowDown') applyLook(0, -step)
    else return
    event.preventDefault()
    if (!hasLooked) setHasLooked(true)
  }

  const guidedButtonLabel = isPlaying
    ? 'Listening to answer...'
    : snapshot.phase === 'complete'
      ? 'Replay the answer'
      : 'Run the answer'
  const liveButtonLabel =
    liveStatus === 'connecting'
      ? 'Opening secure mic...'
      : liveStatus === 'recording'
        ? liveRole === 'questioner'
          ? 'My turn now'
          : 'Listening until answer complete...'
        : snapshot.phase === 'complete'
          ? 'Start another conversation'
          : 'Start conversation'
  const displayedQuestion =
    snapshot.question ?? (mode === 'guided' ? guidedDemo.question.text : null)
  const displayedAskCount = snapshot.obligations.length || (mode === 'guided' ? 3 : 0)
  const nextCueText =
    snapshot.cue.state === 'streaming' && snapshot.cue.text.trim().length > 0
      ? snapshot.cue.text
      : nextCue(snapshot)
  const deckHint =
    mode === 'guided'
      ? snapshot.phase === 'complete'
        ? 'All three asks covered. Replay it or switch to the live mic.'
        : 'A scripted interview plays so you can watch the map build. No mic needed.'
      : liveStatus === 'connecting'
        ? 'Opening a secure mic session.'
        : liveStatus === 'recording'
          ? liveRole === 'questioner'
            ? 'Capturing the interviewer. Press the button once when it is your turn.'
            : 'Answering. Pauses finalize chunks and mapping runs behind the captions.'
          : snapshot.phase === 'complete'
            ? 'Every ask covered. The mic stopped on its own.'
            : 'Uses your microphone. The interviewer speaks first.'
  const feedState = isPlaying
    ? 'Receiving demo audio'
    : liveStatus === 'recording'
      ? `${liveRole === 'questioner' ? 'Interviewer' : 'You'} · ${isMapping ? 'listening + mapping' : 'listening'}`
      : snapshot.phase === 'complete' && mode === 'live'
        ? 'Complete · mic stopped'
        : isMapping
          ? 'Finishing answer map'
          : 'Ready'
  const interviewerSpeaking =
    askTheater || (liveStatus === 'recording' && liveRole === 'questioner')
  const interviewerNodding =
    (isPlaying && !askTheater) || (liveStatus === 'recording' && liveRole === 'speaker')

  return (
    <main className="visor">
      {window.answerMapDesktop !== undefined && (
        <div className="desktop-titlebar">
          <span>Answer Map</span>
          <button
            type="button"
            aria-pressed={desktopAlwaysOnTop}
            onClick={() => {
              void window.answerMapDesktop
                ?.toggleAlwaysOnTop()
                .then(setDesktopAlwaysOnTop)
            }}
          >
            {desktopAlwaysOnTop ? 'Pinned' : 'Pin'}
          </button>
        </div>
      )}
      <World
        yaw={yaw}
        pitch={pitch}
        speaking={interviewerSpeaking}
        nodding={interviewerNodding}
        happy={snapshot.phase === 'complete'}
        reduceMotion={prefersReducedMotion}
      />

      <div
        className="look-layer"
        role="application"
        tabIndex={0}
        aria-label="Interview room. Click and drag, or use the arrow keys, to look around."
        onPointerDown={handleLookDown}
        onPointerMove={handleLookMove}
        onPointerUp={handleLookUp}
        onPointerCancel={handleLookUp}
        onKeyDown={handleLookKey}
      />

      <div className="visor-frame" aria-hidden="true">
        <motion.div
          className="lens-optics"
          style={prefersReducedMotion ? {} : { x: glintX, y: glintY }}
        >
          <span className="lens-glint glint-a" />
          <span className="lens-glint glint-b" />
        </motion.div>
        <span className="lens-shade" />
        <span className="frame-shell" />
        <span className="frame-plastic" />
        <span className="frame-highlight" />
        <span className="frame-bevel" />
        <span className="temple temple-left" />
        <span className="temple temple-right" />
        <span className="nose-bridge" />
      </div>

      <div className="glasses-status" aria-hidden="true">
        <span className="gs-item">{lensClock}</span>
        <i className="gs-sep" />
        <span className={`gs-item gs-rec${isReceiving ? ' on' : ''}`}>
          <b />
          {isReceiving ? 'Rec' : 'Standby'}
        </span>
        <i className="gs-sep" />
        <span className="gs-item">
          {serverStatus.liveReady ? 'Lens linked' : serverStatus.online ? 'Guided' : 'Syncing'}
        </span>
        {battery !== null && (
          <>
            <i className="gs-sep" />
            <span className="gs-item">{battery}%</span>
          </>
        )}
      </div>

      {booting && !prefersReducedMotion && (
        <div className="lens-boot" aria-hidden="true">
          <span className="boot-lid boot-lid-top" />
          <span className="boot-lid boot-lid-bottom" />
          <span className="boot-label">Answer Map · lens linked</span>
          <span className="boot-sweep" />
        </div>
      )}

      <AnimatePresence>
        {celebration > 0 && !prefersReducedMotion && (
          <motion.div
            className="celebration-flash"
            key={`flash-${celebration}`}
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 0] }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.15, ease: 'easeOut', times: [0, 0.22, 1] }}
          />
        )}
      </AnimatePresence>

      <motion.header
        className="hud-top"
        initial={prefersReducedMotion ? false : { opacity: 0, y: -18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.7, ease: gravitationalEase, delay: 0.15 }}
      >
        <a className="hud-brand" href="#top" aria-label="Answer Map home" id="top">
          <span className={`wordmark-mark${isReceiving ? ' is-live' : ''}`} aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="hud-brand-name">Answer Map</span>
        </a>

        <div className="hud-question">
          <div className="hud-question-meta">
            <span className="hud-question-speaker">
              <i aria-hidden="true" />
              Interviewer asked
            </span>
            <span className="hud-question-count" role="status">
              {displayedAskCount === 0
                ? liveStatus === 'recording'
                  ? 'Listening for asks'
                  : 'No asks yet'
                : `${displayedAskCount} ${displayedAskCount === 1 ? 'ask' : 'asks'}`}
            </span>
          </div>
          {displayedQuestion === null ? (
            <p className="hud-question-waiting">
              Waiting for the interviewer&rsquo;s question
              <span className="waiting-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </p>
          ) : (
            <QuestionWords
              key={displayedQuestion}
              text={displayedQuestion}
              reduceMotion={prefersReducedMotion}
            />
          )}
          <CoverageBar
            obligations={snapshot.obligations}
            focusedId={focusedEvidence?.obligationId ?? null}
            celebrate={celebration}
            listening={liveStatus === 'recording' && snapshot.obligations.length === 0}
            reduceMotion={prefersReducedMotion}
          />
        </div>

        <div className="hud-tools">
          {!PUBLIC_DEMO && (
            <button
              className="proof-pack-trigger"
              type="button"
              aria-expanded={proofPackOpen}
              onClick={() => setProofPackOpen(true)}
            >
              Proof Pack
            </button>
          )}
          {PUBLIC_DEMO ? (
            <span className="guided-only-label">Guided demo</span>
          ) : (
            <ModeSwitch mode={mode} onSelect={(next) => void selectMode(next)} />
          )}
          <div className="server-readout" aria-label="Server status">
            <span className={serverStatus.online ? 'signal-dot' : 'signal-dot connecting'} />
            {serverStatus.liveReady
              ? 'OpenAI configured'
              : serverStatus.online
                ? 'Guided ready'
                : 'Connecting'}
          </div>
        </div>
      </motion.header>

      <button
        className={`hud-map-compact${mapExpanded ? ' is-expanded' : ''}`}
        type="button"
        aria-expanded={mapExpanded}
        aria-controls="obligations-panel"
        onClick={() => setMapExpanded((current) => !current)}
      >
        <span>Map</span>
        <b>{coveredCount}/{displayedAskCount}</b>
        <span className="compact-map-dots" aria-hidden="true">
          {snapshot.obligations.map((obligation) => (
            <i className={`status-${obligation.status}`} key={obligation.id} />
          ))}
        </span>
      </button>

      <div
        className={`hud-sheet hud-sheet-map${openPanel === 'map' ? ' is-open' : ''}${
          mapExpanded ? ' is-expanded' : ''
        }`}
      >
      <motion.section
        className="hud-panel hud-map"
        aria-labelledby="obligations-title"
        id="obligations-panel"
        initial={prefersReducedMotion ? false : { opacity: 0, x: -34 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.8, ease: gravitationalEase, delay: 0.35 }}
      >
        <div className="panel-heading">
          <h2 id="obligations-title">Answer obligations</h2>
          <span className="panel-readout">
            <b>{coveredCount}</b>/{displayedAskCount} covered · {progress}%
          </span>
        </div>

        <div className="obligation-list" aria-live="polite">
          {snapshot.obligations.length === 0 && (
            <div className="panel-empty">
              <p>
                {mode === 'live'
                  ? 'Ask a compound question and the map builds here.'
                  : 'Run the answer to split the question into obligations.'}
              </p>
            </div>
          )}
          <AnimatePresence initial={false}>
            {snapshot.obligations.map((obligation, index) => (
              <ObligationRow
                key={obligation.id}
                obligation={obligation}
                suggestion={
                  snapshot.guidance?.points.find(
                    (point) => point.obligationId === obligation.id,
                  ) ?? null
                }
                index={index}
                sourceTurn={
                  obligation.evidence === null
                    ? null
                    : (snapshot.transcript.find(
                        (turn) => turn.id === obligation.evidence?.turnId,
                      ) ?? null)
                }
                isFocused={focusedEvidence?.obligationId === obligation.id}
                onFocusEvidence={setFocusedEvidence}
                reduceMotion={prefersReducedMotion}
              />
            ))}
          </AnimatePresence>
        </div>

        <div className="next-cue" role="status">
          <span>Next</span>
          {snapshot.phase === 'complete'
            ? 'Nothing. You covered it all.'
            : (snapshot.analysisError ?? nextCueText)}
        </div>
      </motion.section>
      </div>

      <div
        className={`hud-sheet hud-sheet-right${
          openPanel === 'coach' || openPanel === 'feed' ? ' is-open' : ''
        }`}
      >
        <div className="right-rail-tabs" role="tablist" aria-label="Answer rail">
          {(
            [
              ['coach', 'Answer'],
              ['feed', 'Transcript'],
            ] as const
          ).map(([panel, label]) => (
            <button
              key={panel}
              type="button"
              role="tab"
              aria-selected={rightRailPanel === panel}
              aria-controls={`right-rail-${panel}`}
              className={rightRailPanel === panel ? 'active' : ''}
              onClick={() => setRightRailPanel(panel)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const nextPanel = panel === 'coach' ? 'feed' : 'coach'
                setRightRailPanel(nextPanel)
                const tabs = event.currentTarget.parentElement?.querySelectorAll('button')
                const target = panel === 'coach' ? tabs?.[1] : tabs?.[0]
                target?.focus()
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div
          className={rightRailPanel === 'coach' ? 'right-rail-view active' : 'right-rail-view'}
          id="right-rail-coach"
          role="tabpanel"
          aria-hidden={rightRailPanel !== 'coach'}
        >
          <AnswerCoach
            snapshot={snapshot}
            mapping={isMapping}
            reduceMotion={prefersReducedMotion}
          />
        </div>

        <div
          className={rightRailPanel === 'feed' ? 'right-rail-view active' : 'right-rail-view'}
          id="right-rail-feed"
          role="tabpanel"
          aria-hidden={rightRailPanel !== 'feed'}
        >
          <motion.section
            className="hud-panel hud-feed"
            aria-labelledby="feed-title"
            initial={prefersReducedMotion ? false : { opacity: 0, x: 34 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.8, ease: gravitationalEase, delay: 0.45 }}
          >
            <div className="panel-heading">
              <h2 id="feed-title">Captions</h2>
              <div className="feed-state" role="status">
                <span className={isReceiving ? 'pulse' : ''} />
                {feedState}
              </div>
            </div>

            <FeedStream
              transcript={snapshot.transcript}
              focused={focusedEvidence}
              mode={mode}
              isMapping={isMapping}
              isReceiving={isReceiving}
              reduceMotion={prefersReducedMotion}
            />

            <p className="grounding-note">
              <ShieldIcon />
              Coverage moves only when the quoted words exist in a finalized turn.
            </p>
          </motion.section>
        </div>
      </div>

      <div
        className={`mobile-next-peek${openPanel === null ? '' : ' is-hidden'}`}
        role="status"
      >
        <span>Next</span>
        <button
          type="button"
          onClick={() => {
            setRightRailPanel('coach')
            setOpenPanel('coach')
          }}
        >
          {snapshot.phase === 'complete'
            ? 'Nothing. You covered it all.'
            : (snapshot.analysisError ?? nextCueText)}
        </button>
      </div>

      <AnimatePresence>
        {snapshot.phase === 'complete' && (
          <motion.div
            className="complete-overlay"
            role="status"
            key="complete"
            initial={
              prefersReducedMotion
                ? { opacity: 0 }
                : { opacity: 0, scale: 1.5, rotate: -6 }
            }
            animate={{ opacity: 1, scale: 1, rotate: -2 }}
            exit={{ opacity: 0, scale: 0.9 }}
            transition={
              prefersReducedMotion ? { duration: 0.2 } : { type: 'spring', ...popSpring }
            }
          >
            <b>Answer complete</b>
            <span>
              Every ask covered and grounded
              {mode === 'live' ? '. Mic stopped.' : '.'}
            </span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isReceiving && (
          <motion.div
            className="voice-hud"
            aria-hidden="true"
            initial={prefersReducedMotion ? false : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.45, ease: gravitationalEase }}
          >
            <VoiceHud
              level={voiceLevel}
              turn={
                [...snapshot.transcript].reverse().find((item) => !item.isFinal) ??
                snapshot.transcript[snapshot.transcript.length - 1] ??
                null
              }
              mapping={isMapping}
              reduceMotion={prefersReducedMotion}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <nav className="hud-chips" aria-label="Panels">
        {(
          [
            ['map', 'Map'],
            ['coach', 'Answer'],
            ['feed', 'Captions'],
          ] as const
        ).map(([panel, label]) => (
          <button
            key={panel}
            type="button"
            className={openPanel === panel ? 'active' : ''}
            aria-pressed={openPanel === panel}
            onClick={() => {
              if (panel === 'coach' || panel === 'feed') setRightRailPanel(panel)
              setOpenPanel((current) => (current === panel ? null : panel))
            }}
          >
            <i aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>

      <motion.footer
        className="hud-deck"
        initial={prefersReducedMotion ? false : { opacity: 0, y: 26 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.75, ease: gravitationalEase, delay: 0.55 }}
      >
        <AnimatePresence>
          {liveError !== null && (
            <motion.p
              className="live-error"
              role="alert"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.25 }}
            >
              {liveError}
            </motion.p>
          )}
        </AnimatePresence>

        <div className="deck-primary">
          <TransportButton
            reduceMotion={prefersReducedMotion}
            disabled={mode === 'guided' ? isPlaying : isLiveBusy}
            busy={mode === 'live' && liveStatus === 'connecting'}
            recording={liveStatus === 'recording'}
            onClick={() =>
              mode === 'guided'
                ? void playDemo()
                : liveStatus === 'recording' && liveRole === 'questioner'
                  ? handOffToAnswer()
                  : void startLive()
            }
          >
            {mode === 'guided' ? <PlayIcon /> : <MicIcon />}
            <AnimatePresence mode="wait">
              <motion.span
                key={mode === 'guided' ? guidedButtonLabel : liveButtonLabel}
                className="transport-label"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 9 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -9 }}
                transition={{ duration: 0.18 }}
              >
                {mode === 'guided' ? guidedButtonLabel : liveButtonLabel}
              </motion.span>
            </AnimatePresence>
            <kbd>
              {mode === 'guided'
                ? 'demo'
                : liveStatus === 'recording'
                  ? liveRole === 'questioner'
                    ? 'handoff'
                    : 'auto'
                  : 'live'}
            </kbd>
          </TransportButton>

          <AnimatePresence>
            {mode === 'live' && liveStatus !== 'idle' && liveStatus !== 'error' && (
              <motion.div
                className="role-picker"
                aria-label="Current speaker"
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -10 }}
                transition={{ duration: 0.32, ease: gravitationalEase }}
              >
                <span>Listening to</span>
                {(
                  [
                    ['questioner', 'Interviewer'],
                    ['speaker', 'You'],
                  ] as const
                ).map(([role, label]) => (
                  <button
                    key={role}
                    className={liveRole === role ? 'active' : ''}
                    type="button"
                    disabled={liveStatus === 'connecting'}
                    onClick={() => setLiveSpeaker(role)}
                  >
                    {liveRole === role && (
                      <motion.i
                        className="role-lava"
                        layoutId="role-lava"
                        aria-hidden="true"
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      />
                    )}
                    <span>{label}</span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          <p className="deck-hint">{deckHint}</p>

          <div className="deck-secondary">
            {reportSessionId !== null && (
              <button
                className="ghost-action"
                type="button"
                onClick={() => void downloadSessionReport()}
              >
                Report
              </button>
            )}
            {mode === 'live' && (
              <button
                className={`ghost-action screen-context${
                  screenContextState === 'ready' ? ' active' : ''
                }`}
                type="button"
                aria-pressed={screenContextState === 'ready'}
                disabled={screenContextState === 'starting'}
                onClick={() => void toggleScreenContext()}
              >
                {screenContextState === 'starting'
                  ? 'Sharing…'
                  : screenContextState === 'ready'
                    ? 'Screen on'
                    : 'Add screen'}
              </button>
            )}
            <AnimatePresence>
              {mode === 'live' && liveStatus === 'recording' && (
                <motion.button
                  className="ghost-action stop-live"
                  type="button"
                  onClick={stopLive}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                >
                  End
                </motion.button>
              )}
            </AnimatePresence>
            <button
              className="ghost-action"
              type="button"
              onClick={() => void resetCurrentSession()}
              aria-label="Reset session"
            >
              Reset
            </button>
          </div>
        </div>
      </motion.footer>

      <AnimatePresence>
        {!hasLooked && !prefersReducedMotion && (
          <motion.p
            className="look-hint"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.6, delay: 1.4 }}
          >
            <DragIcon />
            Drag to look around
          </motion.p>
        )}
      </AnimatePresence>

      <p className="hud-stack" aria-label="Stack">
        Bun · Elysia · OpenAI Realtime · Luna · Strict TypeScript
      </p>

      {!PUBLIC_DEMO && (
        <ProofPackPanel
          open={proofPackOpen}
          onClose={() => setProofPackOpen(false)}
        />
      )}
    </main>
  )
}

function clamp(value: number, low: number, high: number) {
  return Math.min(high, Math.max(low, value))
}

function createDemoEngine() {
  return createAnswerMapEngine({ analyze: createGuidedDemoAnalyzer() })
}

function createLiveEngine(
  onUnavailable: (message: string) => void,
  onSnapshot: (snapshot: AnswerMapSnapshot) => void,
  context: () => {
    readonly sessionId: string
    readonly screenCapture: ScreenCapture | null
  },
) {
  const analyze = createStreamingAnalyzer(onUnavailable)
  return createAnswerMapEngine({
    analyze(input, analysisContext) {
      const liveContext = context()
      return analyze(
        {
          ...input,
          sessionId: liveContext.sessionId,
          ...(liveContext.screenCapture === null
            ? {}
            : { screenCapture: liveContext.screenCapture }),
        },
        analysisContext,
      )
    },
    onSnapshot,
  })
}

function calculateProgress(snapshot: AnswerMapSnapshot) {
  if (snapshot.obligations.length === 0) return 0

  const earned = snapshot.obligations.reduce((total, obligation) => {
    if (obligation.status === 'covered') return total + 1
    if (obligation.status === 'partial') return total + 0.5
    return total
  }, 0)

  return Math.round((earned / snapshot.obligations.length) * 100)
}

async function animateTranscriptTurn(input: {
  readonly answer: TranscriptEvent
  readonly engine: AnswerMapEngine
  readonly isCancelled: () => boolean
  readonly onSnapshot: (snapshot: AnswerMapSnapshot) => void
}) {
  const words = input.answer.text.split(' ')
  const chunkSize = 2

  for (let wordCount = chunkSize; wordCount < words.length; wordCount += chunkSize) {
    if (input.isCancelled()) return false
    const partial = await input.engine.ingest({
      ...input.answer,
      text: words.slice(0, wordCount).join(' '),
      isFinal: false,
    })
    input.onSnapshot(partial)
    await wait(90)
  }

  if (input.isCancelled()) return false
  input.onSnapshot(await input.engine.ingest(input.answer))
  return true
}

function nextCue(snapshot: AnswerMapSnapshot) {
  const suggestion = nextAnswerSuggestion(snapshot)
  if (suggestion !== null) return suggestion.text

  const partial = snapshot.obligations.find((item) => item.status === 'partial')
  if (partial) return `Finish: ${partial.label.toLowerCase()}`

  const unanswered = snapshot.obligations.find((item) => item.status === 'unanswered')
  return unanswered
    ? `Cover: ${unanswered.label.toLowerCase()}`
    : 'Waiting for the question…'
}

function readableError(error: unknown) {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return 'Microphone access was blocked. Allow microphone permission and try again.'
  }

  return error instanceof Error ? error.message : 'Live mode could not start.'
}

function formatClock(date: Date) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function formatTime(atMs: number) {
  const totalSeconds = Math.floor(atMs / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function wait(durationMs: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, durationMs))
}

function ModeSwitch({
  mode,
  onSelect,
}: {
  readonly mode: ProductMode
  readonly onSelect: (mode: ProductMode) => void
}) {
  return (
    <div className="mode-switch" aria-label="Answer Map mode">
      {(['guided', 'live'] as const).map((option) => (
        <button
          key={option}
          className={mode === option ? 'active' : ''}
          type="button"
          onClick={() => onSelect(option)}
        >
          {mode === option && (
            <motion.span
              className="mode-lava"
              layoutId="mode-lava"
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            />
          )}
          <span className="mode-label">{option === 'guided' ? 'Guided' : 'Live mic'}</span>
        </button>
      ))}
    </div>
  )
}

function TransportButton({
  children,
  onClick,
  disabled,
  busy,
  recording,
  reduceMotion,
}: {
  readonly children: React.ReactNode
  readonly onClick: () => void
  readonly disabled: boolean
  readonly busy: boolean
  readonly recording: boolean
  readonly reduceMotion: boolean | null
}) {
  const ref = useRef<HTMLButtonElement>(null)
  const x = useSpring(0, magneticSpring)
  const y = useSpring(0, magneticSpring)

  function handlePointerMove(pointerEvent: React.PointerEvent<HTMLButtonElement>) {
    if (reduceMotion || ref.current === null) return
    const rect = ref.current.getBoundingClientRect()
    const offsetX = pointerEvent.clientX - (rect.left + rect.width / 2)
    const offsetY = pointerEvent.clientY - (rect.top + rect.height / 2)
    x.set(offsetX * 0.14)
    y.set(offsetY * 0.22)
  }

  function reset() {
    x.set(0)
    y.set(0)
  }

  return (
    <motion.button
      ref={ref}
      className={`transport-action${busy ? ' is-busy' : ''}${recording ? ' is-recording' : ''}`}
      type="button"
      onClick={onClick}
      disabled={disabled}
      onPointerMove={handlePointerMove}
      onPointerLeave={reset}
      style={{ x, y }}
      whileTap={reduceMotion ? {} : { scale: 0.965 }}
    >
      <span className="rec-dot" aria-hidden="true" />
      {children}
    </motion.button>
  )
}

function QuestionWords({
  text,
  reduceMotion,
}: {
  readonly text: string
  readonly reduceMotion: boolean | null
}) {
  const words = text.split(' ')

  return (
    <h1 className="question-words" aria-label={text}>
      {words.map((word, index) => (
        <motion.span
          key={`${index}-${word}`}
          aria-hidden="true"
          className="question-word"
          custom={index}
          initial={reduceMotion ? false : 'hidden'}
          animate="visible"
          variants={wordRise}
        >
          {word}
        </motion.span>
      ))}
    </h1>
  )
}

function CoverageBar({
  obligations,
  focusedId,
  celebrate,
  listening,
  reduceMotion,
}: {
  readonly obligations: readonly AnswerObligation[]
  readonly focusedId: string | null
  readonly celebrate: number
  readonly listening: boolean
  readonly reduceMotion: boolean | null
}) {
  const coveredCount = obligations.filter((item) => item.status === 'covered').length

  return (
    <div
      className={`coverage-bar${listening ? ' is-listening' : ''}`}
      role="img"
      aria-label={
        obligations.length === 0
          ? 'No asks mapped yet'
          : `${coveredCount} of ${obligations.length} asks covered`
      }
    >
      {obligations.length === 0 ? (
        <span className="coverage-segment placeholder">
          <span className="segment-fill" />
        </span>
      ) : (
        obligations.map((obligation, index) => (
          <motion.span
            key={obligation.id}
            className={`coverage-segment status-${obligation.status}${
              focusedId === obligation.id ? ' is-focused' : ''
            }`}
            initial={reduceMotion ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{
              duration: 0.7,
              ease: gravitationalEase,
              delay: reduceMotion ? 0 : 0.25 + index * 0.13,
            }}
            style={{ originX: 0 }}
          >
            <span className="segment-fill" />
          </motion.span>
        ))
      )}
      <AnimatePresence>
        {celebrate > 0 && !reduceMotion && (
          <motion.span
            key={`coverage-shock-${celebrate}`}
            className="coverage-shockwave"
            aria-hidden="true"
            initial={{ opacity: 0.65, scaleY: 1 }}
            animate={{ opacity: 0, scaleY: 16 }}
            transition={{ duration: 1.05, ease: 'easeOut' }}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

function ObligationRow({
  obligation,
  suggestion,
  index,
  sourceTurn,
  isFocused,
  onFocusEvidence,
  reduceMotion,
}: {
  readonly obligation: AnswerObligation
  readonly suggestion: AnswerSuggestion | null
  readonly index: number
  readonly sourceTurn: TranscriptEvent | null
  readonly isFocused: boolean
  readonly onFocusEvidence: (focus: FocusedEvidence | null) => void
  readonly reduceMotion: boolean | null
}) {
  const previousStatus = useRef(obligation.status)
  const [justLocked, setJustLocked] = useState(false)

  useEffect(() => {
    if (previousStatus.current !== obligation.status && obligation.status !== 'unanswered') {
      setJustLocked(true)
      const timeout = setTimeout(() => setJustLocked(false), 950)
      previousStatus.current = obligation.status
      return () => clearTimeout(timeout)
    }
    previousStatus.current = obligation.status
    return undefined
  }, [obligation.status])

  function focusEvidence() {
    if (obligation.evidence === null) return
    onFocusEvidence({
      obligationId: obligation.id,
      turnId: obligation.evidence.turnId,
      quote: obligation.evidence.quote,
    })
  }

  return (
    <motion.article
      className={`obligation-row status-${obligation.status}${
        justLocked ? ' just-locked' : ''
      }${isFocused ? ' is-focused' : ''}`}
      custom={index}
      initial={reduceMotion ? false : 'hidden'}
      animate="visible"
      exit={{ opacity: 0, y: -10 }}
      variants={ledgerDeal}
      layout
      onPointerEnter={focusEvidence}
      onPointerLeave={() => onFocusEvidence(null)}
    >
      <span className="row-index" aria-hidden="true">
        {String(index + 1).padStart(2, '0')}
      </span>
      <div className="row-body">
        <div className="row-title">
          <h3>{obligation.label}</h3>
          <StatusMark status={obligation.status} />
        </div>
        {suggestion !== null && (
          <div className="row-suggestion">
            <span>Individual answer</span>
            <p>{suggestion.text}</p>
          </div>
        )}
        <AnimatePresence mode="wait" initial={false}>
          {obligation.evidence === null ? (
            <motion.p
              className="row-hint"
              key="hint"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              {obligation.status === 'partial'
                ? 'Started, not finished.'
                : 'Not covered yet.'}
            </motion.p>
          ) : (
            <motion.blockquote
              className="row-evidence"
              key={`${obligation.evidence.turnId}-${obligation.evidence.quote}`}
              initial={
                reduceMotion
                  ? { opacity: 0 }
                  : { clipPath: 'inset(0 100% 0 0)', opacity: 0.4 }
              }
              animate={
                reduceMotion
                  ? { opacity: 1 }
                  : { clipPath: 'inset(0 0% 0 0)', opacity: 1 }
              }
              exit={{ opacity: 0 }}
              transition={{ duration: 0.55, ease: gravitationalEase }}
            >
              <p>“{obligation.evidence.quote}”</p>
              <footer>
                <i className="stamp-dot" aria-hidden="true" />
                {obligation.status === 'covered' ? 'Grounded' : 'Partial'}
                {sourceTurn === null ? '' : ` · ${formatTime(sourceTurn.atMs)}`}
              </footer>
              {justLocked && !reduceMotion && (
                <i className="lock-spark" aria-hidden="true" />
              )}
            </motion.blockquote>
          )}
        </AnimatePresence>
      </div>
    </motion.article>
  )
}

function StatusMark({ status }: { readonly status: CoverageStatus }) {
  return (
    <span className={`status-mark status-${status}`}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={status}
          className="status-mark-inner"
          initial={{ opacity: 0, y: 7 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -7 }}
          transition={{ type: 'spring', ...popSpring }}
        >
          <i className="mark-dot" aria-hidden="true" />
          {statusCopy[status]}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

function FeedStream({
  transcript,
  focused,
  mode,
  isMapping,
  isReceiving,
  reduceMotion,
}: {
  readonly transcript: readonly TranscriptEvent[]
  readonly focused: FocusedEvidence | null
  readonly mode: ProductMode
  readonly isMapping: boolean
  readonly isReceiving: boolean
  readonly reduceMotion: boolean | null
}) {
  const streamRef = useRef<HTMLDivElement>(null)
  const lastTurn = transcript[transcript.length - 1]
  const followKey = lastTurn === undefined ? '' : `${lastTurn.id}:${lastTurn.text.length}`

  useEffect(() => {
    const stream = streamRef.current
    if (stream === null || followKey === '') return
    stream.scrollTo({
      top: stream.scrollHeight,
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }, [followKey, reduceMotion])

  return (
    <div className="feed-stream" aria-live="polite" ref={streamRef}>
      <AnimatePresence initial={false}>
        {transcript.map((turn) => (
          <motion.article
            className={`feed-turn turn-${turn.speaker}${
              focused?.turnId === turn.id ? ' is-evidence-source' : ''
            }`}
            key={turn.id}
            layout="position"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.32, ease: gravitationalEase }}
          >
            <div className="turn-meta">
              <b>{turn.speaker === 'questioner' ? 'Interviewer' : 'You'}</b>
              <time>{formatTime(turn.atMs)}</time>
              {!turn.isFinal && <em>live</em>}
            </div>
            <TurnText
              text={turn.text}
              quote={focused?.turnId === turn.id ? focused.quote : null}
              isFinal={turn.isFinal}
            />
          </motion.article>
        ))}
      </AnimatePresence>
      {transcript.length === 0 && (
        <div className="waiting-message">
          <div
            className={`waiting-wave${isMapping ? ' mapping' : ''}${
              isReceiving ? ' active' : ''
            }`}
            aria-hidden="true"
          >
            {Array.from({ length: 18 }, (_, index) => (
              <span key={index} style={{ '--bar': index } as React.CSSProperties} />
            ))}
          </div>
          <p>
            {mode === 'guided'
              ? 'Press Run the answer to watch the scripted interview.'
              : 'Start the conversation and let the interviewer speak first.'}
          </p>
        </div>
      )}
    </div>
  )
}

function TurnText({
  text,
  quote,
  isFinal,
}: {
  readonly text: string
  readonly quote: string | null
  readonly isFinal: boolean
}) {
  const caret = isFinal ? null : <span className="turn-caret" aria-hidden="true" />

  if (quote === null) {
    return (
      <p>
        {text}
        {caret}
      </p>
    )
  }

  const at = text.indexOf(quote)
  if (at === -1) {
    return (
      <p>
        {text}
        {caret}
      </p>
    )
  }

  return (
    <p>
      {text.slice(0, at)}
      <mark>{quote}</mark>
      {text.slice(at + quote.length)}
      {caret}
    </p>
  )
}

const CAPTION_WORDS = 16

function captionTail(text: string) {
  const words = text.split(' ')
  if (words.length <= CAPTION_WORDS) return text
  return `… ${words.slice(-CAPTION_WORDS).join(' ')}`
}

/**
 * The center-lens voice readout: a scrolling waveform of real mic energy
 * (or synthesized energy in guided mode) under a live subtitle of the words
 * being spoken right now.
 */
function VoiceHud({
  level,
  turn,
  mapping,
  reduceMotion,
}: {
  readonly level: React.MutableRefObject<number>
  readonly turn: TranscriptEvent | null
  readonly mapping: boolean
  readonly reduceMotion: boolean | null
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const historyRef = useRef<number[]>([])

  useEffect(() => {
    if (reduceMotion) return
    const canvas = canvasRef.current
    if (canvas === null) return
    const context = canvas.getContext('2d')
    if (context === null) return

    const devicePixels = Math.min(2, window.devicePixelRatio || 1)
    const bars = 58
    let display = 0
    let frameId = 0
    let running = true

    function frame() {
      if (!running || canvas === null || context === null) return

      const rect = canvas.getBoundingClientRect()
      const width = Math.max(1, Math.round(rect.width * devicePixels))
      const height = Math.max(1, Math.round(rect.height * devicePixels))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      }

      // Envelope: attack fast, release slow, decay the source so guided
      // pulses fade naturally between words.
      const raw = Math.min(1, level.current * 6.5)
      display = raw > display ? raw * 0.65 + display * 0.35 : display * 0.9
      level.current *= 0.94

      const history = historyRef.current
      history.push(display > 0.015 ? display * (0.82 + Math.random() * 0.36) : 0.015)
      if (history.length > bars) history.splice(0, history.length - bars)

      context.clearRect(0, 0, width, height)
      const slot = width / bars
      const barWidth = Math.max(2 * devicePixels, slot * 0.44)
      const middle = height / 2

      for (let index = 0; index < history.length; index += 1) {
        const value = history[index] ?? 0
        const x = width - (history.length - index) * slot
        const barHeight = Math.max(2 * devicePixels, value * height * 0.92)
        const age = index / bars
        context.fillStyle = mapping
          ? `rgba(255, 178, 36, ${0.16 + age * 0.66})`
          : `rgba(233, 227, 213, ${0.14 + age * 0.68})`
        context.beginPath()
        context.roundRect(
          x,
          middle - barHeight / 2,
          barWidth,
          barHeight,
          barWidth / 2,
        )
        context.fill()
      }

      frameId = requestAnimationFrame(frame)
    }

    frameId = requestAnimationFrame(frame)
    return () => {
      running = false
      cancelAnimationFrame(frameId)
    }
  }, [level, mapping, reduceMotion])

  return (
    <>
      <div className="voice-caption">
        {turn === null ? (
          <p className="voice-listening">Listening…</p>
        ) : (
          <>
            <span
              className={`voice-speaker ${turn.speaker === 'questioner' ? 'is-questioner' : 'is-you'}`}
            >
              {turn.speaker === 'questioner' ? 'Interviewer' : 'You'}
            </span>
            <p>
              {captionTail(turn.text)}
              {!turn.isFinal && <span className="turn-caret" />}
            </p>
          </>
        )}
      </div>
      {!reduceMotion && <canvas className="voice-wave" ref={canvasRef} />}
    </>
  )
}

function PlayIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="m8.5 6.2 9.3 5.8-9.3 5.8V6.2Z" fill="currentColor" />
    </svg>
  )
}

function MicIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <rect x="8" y="3" width="8" height="13" rx="4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  )
}

function ShieldIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="M12 3.3 19 6v5.2c0 4.5-2.9 8-7 9.5-4.1-1.5-7-5-7-9.5V6l7-2.7Z" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="m8.8 12 2.1 2.1 4.5-4.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

function DragIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11m0-3.5a1.5 1.5 0 0 1 3 0V11m0-1.5a1.5 1.5 0 0 1 3 0v4.2c0 3.5-2.4 6.3-6 6.3-2.6 0-4.2-1.1-5.6-3.2L4.3 13c-.6-.9-.2-2 .8-2.3.7-.2 1.4 0 1.9.6L9 13.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
