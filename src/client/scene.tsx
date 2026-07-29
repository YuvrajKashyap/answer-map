import { motion, useTransform, type MotionValue } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

import { OBLIGATION_COVERED_EVENT } from './app-events.ts'

/**
 * The first-person interview room. Pure CSS 3D: a camera rig rotated by the
 * yaw/pitch springs, with billboard planes for the floor, walls, desk, and a
 * cartoon interviewer who talks, blinks, nods, and celebrates.
 */
export function World({
  yaw,
  pitch,
  speaking,
  nodding,
  happy,
  reduceMotion,
}: {
  readonly yaw: MotionValue<number>
  readonly pitch: MotionValue<number>
  readonly speaking: boolean
  readonly nodding: boolean
  readonly happy: boolean
  readonly reduceMotion: boolean | null
}) {
  const rotateY = useTransform(yaw, (value) => value)
  const rotateX = useTransform(pitch, (value) => value)

  return (
    <div className="scene" aria-hidden="true">
      <motion.div
        className="world"
        style={reduceMotion ? {} : { rotateY, rotateX }}
      >
        <div className="room-wall-back">
          <OfficeWindow />
          <WallClock />
        </div>
        <div className="room-wall-left" />
        <div className="room-wall-right" />
        <div className="room-floor" />
        <div className="room-glow" />
        <div className="interviewer-plane">
          <Interviewer
            yaw={yaw}
            speaking={speaking}
            nodding={nodding}
            happy={happy}
            reduceMotion={reduceMotion}
          />
        </div>
        <div className="desk-top" />
        <div className="desk-front">
          <span className="desk-drawer" />
          <span className="desk-drawer" />
        </div>
        <div className="desk-props">
          <DeskProps />
        </div>
      </motion.div>
    </div>
  )
}

function OfficeWindow() {
  return (
    <div className="office-window">
      <svg viewBox="0 0 340 240" aria-hidden="true">
        <defs>
          <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2b3757" />
            <stop offset="0.55" stopColor="#4b3f57" />
            <stop offset="1" stopColor="#7a4a45" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="340" height="240" rx="10" fill="url(#dusk)" />
        <circle cx="264" cy="58" r="22" fill="#f2e2c4" opacity="0.9" />
        <g fill="#1d2434">
          <rect x="14" y="150" width="34" height="90" />
          <rect x="56" y="122" width="26" height="118" />
          <rect x="90" y="164" width="40" height="76" />
          <rect x="138" y="138" width="24" height="102" />
          <rect x="170" y="172" width="46" height="68" />
          <rect x="224" y="150" width="28" height="90" />
          <rect x="260" y="176" width="38" height="64" />
          <rect x="304" y="146" width="24" height="94" />
        </g>
        <g fill="#f2d9a0" opacity="0.55">
          <rect x="60" y="132" width="5" height="5" />
          <rect x="70" y="146" width="5" height="5" />
          <rect x="97" y="172" width="5" height="5" />
          <rect x="143" y="150" width="5" height="5" />
          <rect x="152" y="166" width="5" height="5" />
          <rect x="230" y="160" width="5" height="5" />
          <rect x="266" y="184" width="5" height="5" />
        </g>
        <rect x="166" y="0" width="8" height="240" fill="#0c1018" />
        <rect x="0" y="116" width="340" height="8" fill="#0c1018" />
      </svg>
    </div>
  )
}

function WallClock() {
  return (
    <div className="wall-clock">
      <svg viewBox="0 0 60 60" aria-hidden="true">
        <circle cx="30" cy="30" r="27" fill="#e9e3d5" stroke="#20242e" strokeWidth="4" />
        <line x1="30" y1="30" x2="30" y2="14" stroke="#20242e" strokeWidth="3" strokeLinecap="round" />
        <line x1="30" y1="30" x2="41" y2="34" stroke="#20242e" strokeWidth="3" strokeLinecap="round" />
        <circle cx="30" cy="30" r="2.6" fill="#20242e" />
      </svg>
    </div>
  )
}

function DeskProps() {
  return (
    <svg viewBox="0 0 240 90" aria-hidden="true">
      {/* laptop lid, facing you */}
      <rect x="76" y="8" width="92" height="64" rx="7" fill="#1a2130" />
      <rect x="80" y="12" width="84" height="56" rx="5" fill="#232c40" />
      <circle cx="122" cy="40" r="7" fill="#e9e3d5" opacity="0.5" />
      {/* mug */}
      <rect x="190" y="38" width="26" height="34" rx="5" fill="#c96b4a" />
      <path d="M216 46 q14 4 0 18" fill="none" stroke="#c96b4a" strokeWidth="6" />
      <ellipse cx="203" cy="40" rx="12" ry="4" fill="#8a4630" />
      {/* notepad */}
      <rect x="18" y="52" width="46" height="26" rx="3" fill="#e9e3d5" transform="rotate(-4 41 65)" />
      <line x1="26" y1="60" x2="56" y2="58" stroke="#9b978c" strokeWidth="2" />
      <line x1="27" y1="66" x2="57" y2="64" stroke="#9b978c" strokeWidth="2" />
    </svg>
  )
}

/**
 * The cartoon interviewer. State classes drive expression:
 * is-talking (mouth animates), is-nodding (head bobs while listening),
 * is-happy (smile + raised brows), did-react (brow pop when an
 * obligation locks, wired to the covered event).
 */
export function Interviewer({
  yaw,
  speaking,
  nodding,
  happy,
  reduceMotion,
}: {
  readonly yaw: MotionValue<number>
  readonly speaking: boolean
  readonly nodding: boolean
  readonly happy: boolean
  readonly reduceMotion: boolean | null
}) {
  const [reacted, setReacted] = useState(false)
  const reactTimer = useRef<number | null>(null)
  const pupilX = useTransform(yaw, (value) => Math.max(-6, Math.min(6, value * -0.24)))

  useEffect(() => {
    function onCovered() {
      setReacted(true)
      if (reactTimer.current !== null) window.clearTimeout(reactTimer.current)
      reactTimer.current = window.setTimeout(() => setReacted(false), 900)
    }

    window.addEventListener(OBLIGATION_COVERED_EVENT, onCovered)
    return () => {
      window.removeEventListener(OBLIGATION_COVERED_EVENT, onCovered)
      if (reactTimer.current !== null) window.clearTimeout(reactTimer.current)
    }
  }, [])

  const stateClass = [
    'interviewer',
    speaking ? 'is-talking' : '',
    nodding ? 'is-nodding' : '',
    happy ? 'is-happy' : '',
    reacted ? 'did-react' : '',
    reduceMotion ? 'motion-off' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <svg className={stateClass} viewBox="0 0 460 520" aria-hidden="true">
      {/* chair */}
      <rect x="104" y="168" width="252" height="300" rx="34" fill="#1a212e" />
      <rect x="96" y="200" width="18" height="150" rx="9" fill="#141a24" />
      <rect x="346" y="200" width="18" height="150" rx="9" fill="#141a24" />

      <g className="iv-body">
        {/* torso + blazer */}
        <path
          d="M120 500 L120 340 Q120 262 190 252 L270 252 Q340 262 340 340 L340 500 Z"
          fill="#39506b"
        />
        <path d="M196 252 L230 322 L214 252 Z" fill="#2c3f56" />
        <path d="M264 252 L230 322 L246 252 Z" fill="#2c3f56" />
        {/* shirt */}
        <path d="M206 252 L230 322 L254 252 Q230 268 206 252 Z" fill="#e9e3d5" />
        {/* lanyard + badge */}
        <path d="M216 254 L226 300 M244 254 L234 300" stroke="#c96b4a" strokeWidth="4" fill="none" />
        <rect x="222" y="298" width="18" height="24" rx="3" fill="#e9e3d5" stroke="#c96b4a" strokeWidth="2" />

        {/* neck */}
        <rect x="212" y="212" width="36" height="44" rx="12" fill="#cf9a68" />

        <g className="iv-head">
          {/* ears */}
          <ellipse cx="148" cy="158" rx="12" ry="16" fill="#dfa871" />
          <ellipse cx="312" cy="158" rx="12" ry="16" fill="#dfa871" />
          {/* face */}
          <path
            d="M152 150 Q152 234 230 236 Q308 234 308 150 Q308 58 230 58 Q152 58 152 150 Z"
            fill="#e5b078"
          />
          {/* hair */}
          <path
            d="M148 152 Q146 50 230 50 Q314 50 312 152 Q312 118 286 104 Q288 88 268 84 Q244 74 208 84 Q178 90 172 112 Q150 122 148 152 Z"
            fill="#2a2119"
          />
          {/* brows */}
          <g className="iv-brows">
            <rect x="178" y="126" width="36" height="9" rx="4.5" fill="#2a2119" />
            <rect x="246" y="126" width="36" height="9" rx="4.5" fill="#2a2119" />
          </g>
          {/* eyes: pupils track the camera */}
          <g className="iv-eyes">
            <motion.g style={reduceMotion ? {} : { x: pupilX }}>
              <ellipse cx="197" cy="158" rx="8" ry="10" fill="#22190f" />
              <ellipse cx="263" cy="158" rx="8" ry="10" fill="#22190f" />
              <circle cx="200" cy="154" r="2.4" fill="#fff" opacity="0.85" />
              <circle cx="266" cy="154" r="2.4" fill="#fff" opacity="0.85" />
            </motion.g>
          </g>
          {/* happy closed eyes */}
          <g className="iv-eyes-happy">
            <path d="M186 158 Q197 148 208 158" stroke="#22190f" strokeWidth="5" strokeLinecap="round" fill="none" />
            <path d="M252 158 Q263 148 274 158" stroke="#22190f" strokeWidth="5" strokeLinecap="round" fill="none" />
          </g>
          {/* nose */}
          <path d="M228 168 Q222 184 232 188" stroke="#c08b57" strokeWidth="5" strokeLinecap="round" fill="none" />
          {/* mouths */}
          <path className="iv-mouth-idle" d="M212 206 Q230 214 248 206" stroke="#8c5434" strokeWidth="5.5" strokeLinecap="round" fill="none" />
          <g className="iv-mouth-talk">
            <ellipse cx="230" cy="208" rx="15" ry="11" fill="#5e3018" />
            <ellipse cx="230" cy="213" rx="8" ry="4.5" fill="#c96b4a" />
          </g>
          <path className="iv-mouth-happy" d="M204 200 Q230 232 256 200 Q230 214 204 200 Z" fill="#5e3018" />
          {/* cheeks */}
          <g className="iv-cheeks">
            <ellipse cx="176" cy="184" rx="10" ry="6" fill="#d98d5f" opacity="0.55" />
            <ellipse cx="284" cy="184" rx="10" ry="6" fill="#d98d5f" opacity="0.55" />
          </g>
        </g>
      </g>
    </svg>
  )
}
