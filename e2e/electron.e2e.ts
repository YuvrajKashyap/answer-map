import { _electron as electron, expect, test } from '@playwright/test'
import { join } from 'node:path'

test('Electron keeps a typed isolated bridge and controllable window state', async () => {
  const electronPort = 31_173
  const environment = Object.fromEntries(
    Object.entries(process.env).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, value]],
    ),
  )
  const application = await electron.launch({
    args: [join(process.cwd(), 'dist/desktop/main.js')],
    env: {
      ...environment,
      ANSWER_MAP_ELECTRON_TEST: 'true',
      ANSWER_MAP_PORT: String(electronPort),
    },
  })

  try {
    const page = await application.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const bridge = await page.evaluate(() => ({
      startScreenContext: typeof window.answerMapDesktop?.startScreenContext,
      captureScreen: typeof window.answerMapDesktop?.captureScreen,
      toggleAlwaysOnTop: typeof window.answerMapDesktop?.toggleAlwaysOnTop,
      nodeRequire: typeof (window as Window & { require?: unknown }).require,
    }))
    expect(bridge).toEqual({
      startScreenContext: 'function',
      captureScreen: 'function',
      toggleAlwaysOnTop: 'function',
      nodeRequire: 'undefined',
    })
    expect(new URL(page.url()).origin).toBe(`http://127.0.0.1:${electronPort}`)
    expect(new URL(page.url()).hash).toBe('')

    const unauthorizedStatus = await page.evaluate(async () => {
      const response = await fetch('/api/proof-pack', {
        headers: { 'x-answer-map-token': 'not-the-desktop-token' },
      })
      return response.status
    })
    expect(unauthorizedStatus).toBe(401)

    const browserWindow = await application.browserWindow(page)
    const initialPinned = await browserWindow.evaluate((window) => window.isAlwaysOnTop())
    const nextPinned = await page.evaluate(() =>
      window.answerMapDesktop!.toggleAlwaysOnTop(),
    )
    expect(typeof nextPinned).toBe('boolean')
    expect(
      await browserWindow.evaluate((window) => window.isAlwaysOnTop()),
    ).toBe(nextPinned)
    expect(typeof initialPinned).toBe('boolean')

    const shortcutRegistered = await application.evaluate(({ globalShortcut }) =>
      globalShortcut.isRegistered('CommandOrControl+Alt+Shift+A'),
    )
    expect(shortcutRegistered).toBe(true)

    await page.evaluate(() => {
      window.location.href = 'https://example.com/'
    })
    await page.waitForTimeout(100)
    expect(new URL(page.url()).origin).toBe(`http://127.0.0.1:${electronPort}`)
  } finally {
    await application.close()
  }
})
