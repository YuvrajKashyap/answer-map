export interface ScreenCapture {
  readonly captureId: string
  readonly dataUrl: string
}

export interface ScreenContextController {
  readonly source: 'web' | 'electron'
  capture(): Promise<ScreenCapture>
  stop(): void
}

declare global {
  interface Window {
    answerMapDesktop?: {
      startScreenContext(): Promise<{ sourceId: string }>
      captureScreen(sourceId: string): Promise<string>
      toggleAlwaysOnTop(): Promise<boolean>
    }
  }
}

export async function startScreenContext(): Promise<ScreenContextController> {
  if (window.answerMapDesktop !== undefined) {
    const { sourceId } = await window.answerMapDesktop.startScreenContext()
    return {
      source: 'electron',
      async capture() {
        return {
          captureId: crypto.randomUUID(),
          dataUrl: await window.answerMapDesktop!.captureScreen(sourceId),
        }
      },
      stop() {},
    }
  }

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: 1, max: 3 },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  })
  const video = document.createElement('video')
  video.muted = true
  video.srcObject = stream
  video.playsInline = true
  await video.play()

  return {
    source: 'web',
    capture() {
      return captureVideoFrame(video)
    },
    stop() {
      stream.getTracks().forEach((track) => track.stop())
      video.pause()
      video.srcObject = null
    },
  }
}

async function captureVideoFrame(video: HTMLVideoElement): Promise<ScreenCapture> {
  if (video.videoWidth === 0 || video.videoHeight === 0) {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error('Screen context did not produce a frame in time')),
        2_000,
      )
      video.addEventListener(
        'loadeddata',
        () => {
          window.clearTimeout(timeout)
          resolve()
        },
        { once: true },
      )
    })
  }

  const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight)
  const width = Math.max(1, Math.round(video.videoWidth * scale))
  const height = Math.max(1, Math.round(video.videoHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { alpha: false })
  if (context === null) throw new Error('Screen capture canvas is unavailable')
  context.drawImage(video, 0, 0, width, height)

  return {
    captureId: crypto.randomUUID(),
    dataUrl: canvas.toDataURL('image/jpeg', 0.62),
  }
}
