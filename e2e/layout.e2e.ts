import { expect, test, type Page } from '@playwright/test'

const viewports = [
  { width: 390, height: 844 },
  { width: 861, height: 800 },
  { width: 1024, height: 800 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
] as const

for (const viewport of viewports) {
  test(`protects the interviewer sightline at ${viewport.width}px`, async ({ page }) => {
    const errors = collectPageErrors(page)
    await page.setViewportSize(viewport)
    await page.goto('/')
    await page.waitForTimeout(2_600)

    await expect(page.getByRole('button', { name: /run the answer/i })).toBeVisible()
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)

    if (viewport.width <= 860) {
      const peek = page.locator('.mobile-next-peek')
      await expect(peek).toBeVisible()
      const peekBox = await peek.boundingBox()
      expect(peekBox).not.toBeNull()
      expect(peekBox?.y ?? 0).toBeGreaterThanOrEqual(viewport.height * 0.55)
      expect(await visiblePanelBoxes(page)).toHaveLength(0)
    } else {
      const boxes = await visiblePersistentBoxes(page)
      const center = viewport.width / 2
      const leftEdge = Math.max(
        0,
        ...boxes.filter((box) => box.x + box.width <= center).map((box) => box.x + box.width),
      )
      const rightEdge = Math.min(
        viewport.width,
        ...boxes.filter((box) => box.x >= center).map((box) => box.x),
      )
      const required =
        viewport.width >= 1280
          ? Math.min(640, Math.max(520, viewport.width * 0.4))
          : viewport.width * 0.42
      expect(rightEdge - leftEdge).toBeGreaterThanOrEqual(required - 1)
    }

    expect(errors).toEqual([])
  })
}

test('right rail tabs work from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.waitForTimeout(2_600)

  const answerTab = page.getByRole('tab', { name: 'Answer' })
  const transcriptTab = page.getByRole('tab', { name: 'Transcript' })
  await answerTab.focus()
  await answerTab.press('ArrowRight')

  await expect(transcriptTab).toBeFocused()
  await expect(transcriptTab).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#right-rail-feed')).toBeVisible()
})

test('narrow desktop expands the map without keeping a competing rail open', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto('/')
  await page.waitForTimeout(2_600)

  await page.getByRole('button', { name: /^map/i }).first().click()
  await expect(page.locator('#obligations-panel')).toBeVisible()
  await expect(page.locator('.hud-sheet-right')).toBeHidden()
})

test('mobile bottom sheets remain mutually exclusive', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.waitForTimeout(2_600)

  for (const label of ['Map', 'Answer', 'Captions']) {
    await page.locator('.hud-chips').getByRole('button', { name: label }).click()
    await expect(page.locator('.hud-sheet.is-open')).toHaveCount(1)
  }
})

async function visiblePersistentBoxes(page: Page) {
  return page.locator('.hud-map-compact, .hud-panel').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        box.width === 0 ||
        box.height === 0
      ) {
        return []
      }
      return [{ x: box.x, width: box.width }]
    }),
  )
}

async function visiblePanelBoxes(page: Page) {
  return page.locator('.hud-panel').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      return style.visibility === 'visible' && Number(style.opacity) > 0 && box.width > 0
        ? [{ x: box.x, y: box.y, width: box.width, height: box.height }]
        : []
    }),
  )
}

function collectPageErrors(page: Page) {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}
