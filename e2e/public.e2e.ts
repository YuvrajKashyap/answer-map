import { expect, test } from '@playwright/test'

test('public Guided build completes without API calls or browser errors', async ({
  browser,
}) => {
  test.setTimeout(45_000)
  const page = await browser.newPage({
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    viewport: { width: 1280, height: 800 },
  })
  const errors: string[] = []
  const failedLocalRequests: string[] = []
  const failedLocalResponses: string[] = []
  const apiRequests: string[] = []

  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) {
      apiRequests.push(request.url())
    }
  })
  page.on('requestfailed', (request) => {
    if (new URL(request.url()).origin === 'http://127.0.0.1:4173') {
      failedLocalRequests.push(request.url())
    }
  })
  page.on('response', (response) => {
    if (
      new URL(response.url()).origin === 'http://127.0.0.1:4173' &&
      response.status() >= 400
    ) {
      failedLocalResponses.push(`${response.status()} ${response.url()}`)
    }
  })

  try {
    await page.goto('http://127.0.0.1:4173')
    await page.waitForTimeout(2_600)

    await expect(page.getByLabel('Server status')).toContainText('Guided ready')
    await expect(page.getByText('Connecting', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Syncing', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /run the answer/i }).click()
    await expect(page.getByText('Answer complete', { exact: true })).toBeVisible({
      timeout: 30_000,
    })

    expect(apiRequests).toEqual([])
    expect(failedLocalRequests).toEqual([])
    expect(failedLocalResponses).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await page.close()
  }
})
