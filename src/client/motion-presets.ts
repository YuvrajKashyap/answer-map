// Shared motion vocabulary for Answer Map. Keep every animated component in the
// app drawing from these constants so motion reads as one intentional system
// rather than ad hoc tweens.

export const gravitationalEase = [0.16, 1, 0.3, 1] as const
export const orbitalEase = [0.22, 0.8, 0.28, 1] as const
export const signalEase = [0.4, 0, 0.2, 1] as const

export const magneticSpring = { stiffness: 260, damping: 22, mass: 0.5 }
export const tiltSpring = { stiffness: 240, damping: 20, mass: 0.55 }
export const popSpring = { stiffness: 360, damping: 20, mass: 0.65 }
export const dialSpring = { stiffness: 120, damping: 24, mass: 1 }

export const dealIn = {
  hidden: { opacity: 0, y: 46, rotateX: -34, scale: 0.94 },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    rotateX: 0,
    scale: 1,
    transition: {
      duration: 0.78,
      ease: gravitationalEase,
      delay: index * 0.11,
      opacity: { duration: 0.45, delay: index * 0.11 },
    },
  }),
} as const

export const letterRise = {
  hidden: { opacity: 0, y: '0.85em', filter: 'blur(8px)' },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    filter: 'blur(0px)',
    transition: {
      type: 'spring' as const,
      stiffness: 340,
      damping: 26,
      mass: 0.8,
      delay: index * 0.032,
    },
  }),
}

export const wordRise = {
  hidden: { opacity: 0, y: '0.55em', rotateX: -55, transformPerspective: 640 },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    rotateX: 0,
    transformPerspective: 640,
    transition: {
      duration: 0.62,
      ease: gravitationalEase,
      delay: 0.12 + index * 0.042,
    },
  }),
} as const

export const ledgerDeal = {
  hidden: { opacity: 0, y: 34, rotateX: -16, transformPerspective: 900 },
  visible: (index: number) => ({
    opacity: 1,
    y: 0,
    rotateX: 0,
    transformPerspective: 900,
    transition: {
      duration: 0.72,
      ease: gravitationalEase,
      delay: index * 0.1,
      opacity: { duration: 0.42, delay: index * 0.1 },
    },
  }),
} as const

export const railUnseal = {
  hidden: { clipPath: 'inset(0 100% 0 0)', opacity: 0.35 },
  visible: {
    clipPath: 'inset(0 0% 0 0)',
    opacity: 1,
    transition: { duration: 0.95, ease: gravitationalEase, delay: 0.05 },
  },
} as const

export const frameUnseal = {
  hidden: { clipPath: 'inset(0 100% 0 0 round 20px)', opacity: 0.4 },
  visible: {
    clipPath: 'inset(0 0% 0 0 round 20px)',
    opacity: 1,
    transition: { duration: 1.05, ease: gravitationalEase },
  },
} as const
