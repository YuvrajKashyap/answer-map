import { afterEach, describe, expect, test } from 'bun:test'

import { startScreenContext } from './screen-context.ts'

const originalWindow = globalThis.window

afterEach(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: originalWindow,
  })
})

describe('Screen Context', () => {
  test('uses the typed Electron bridge and keeps the capture in memory', async () => {
    const calls: string[] = []
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        answerMapDesktop: {
          async startScreenContext() {
            return { sourceId: 'screen:1' }
          },
          async captureScreen(sourceId: string) {
            calls.push(sourceId)
            return 'data:image/jpeg;base64,example'
          },
          async toggleAlwaysOnTop() {
            return true
          },
        },
      },
    })

    const controller = await startScreenContext()
    const capture = await controller.capture()

    expect(controller.source).toBe('electron')
    expect(calls).toEqual(['screen:1'])
    expect(capture.captureId).toBeString()
    expect(capture.dataUrl).toBe('data:image/jpeg;base64,example')
  })
})
