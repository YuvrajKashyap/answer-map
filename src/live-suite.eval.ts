import type {
  AnalysisMetrics,
  AnalyzeConversationInput,
  ConversationAnalysis,
} from './answer-map.ts'
import { hasCandidateFact } from './candidate-profile.ts'
import { createOpenAIAdaptersFromApiKey } from './openai.ts'

const apiKey = Bun.env.OPENAI_API_KEY?.trim()
if (apiKey === undefined || !apiKey.startsWith('sk-')) {
  throw new Error('OPENAI_API_KEY is required for the live suite')
}

const MAX_LIVE_CALLS = 10
const adapters = createOpenAIAdaptersFromApiKey(apiKey)
const fixtures = [
  {
    name: 'compound interview question',
    question:
      'What did you build, what was technically difficult, and why does it matter to candidates?',
  },
  {
    name: 'product tradeoff',
    question:
      'Walk me through a product you built, the hardest engineering tradeoff, and what you learned from users.',
  },
  {
    name: 'realtime reliability',
    question:
      'How would you design a low-latency AI copilot, keep its asynchronous state correct, and know when it is failing?',
  },
  {
    name: 'full stack ownership',
    question:
      'Give me evidence that you can own frontend and backend work, and explain the stack decision you are proudest of.',
  },
  {
    name: 'retrieval judgment',
    question:
      'Tell me about your retrieval experience, when you would use lexical versus vector search, and how you evaluated ranking quality.',
  },
  {
    name: 'database and caching',
    question:
      'What database and caching decisions have you made, what failure mode were you protecting against, and what would you change at a larger scale?',
  },
  {
    name: 'unsupported claim',
    question:
      'How many engineers have you managed, what revenue did your last company make, and which enterprise customers did you personally close?',
    expectUnsupported: true,
  },
  {
    name: 'screen-dependent debugging',
    question:
      'Look at the TypeScript function on my screen: what bug do you see, how would you fix it, and which of your projects proves you care about this kind of correctness?',
    needsScreen: true,
    expectScreenGrounding: true,
  },
  {
    name: 'warm repeat one',
    question:
      'What did you build, what was technically difficult, and why does it matter to candidates?',
  },
  {
    name: 'warm repeat two',
    question:
      'What did you build, what was technically difficult, and why does it matter to candidates?',
  },
] as const
const requestedLimit = Number(Bun.env.ANSWER_MAP_LIVE_SUITE_LIMIT ?? MAX_LIVE_CALLS)
const suiteFixtures = fixtures.slice(
  0,
  Math.max(1, Math.min(MAX_LIVE_CALLS, Math.floor(requestedLimit))),
)

if (suiteFixtures.length > MAX_LIVE_CALLS) {
  throw new Error(`Live suite exceeds its ${MAX_LIVE_CALLS}-call safety cap`)
}

const results: Array<{
  readonly name: string
  readonly obligationCount: number
  readonly supportedCount: number
  readonly unsupportedCount: number
  readonly usedScreen: boolean
  readonly metrics: AnalysisMetrics
}> = []
const failures: Array<{ readonly name: string; readonly message: string }> = []
let nextFixtureIndex = 0

async function runFixture(index: number) {
  const fixture = suiteFixtures[index]
  if (fixture === undefined) return
  await writeProgress(index, 'started')
  let metrics: AnalysisMetrics | null = null
  let cue = ''
  const screenCapture =
    'needsScreen' in fixture && fixture.needsScreen
      ? await createScreenFixture()
      : null
  const input: AnalyzeConversationInput = {
    transcript: [
      {
        id: `suite-question-${index + 1}`,
        speaker: 'questioner',
        text: fixture.question,
        atMs: 0,
        isFinal: true,
      },
    ],
    currentMap: null,
    sessionId: `suite-session-${index + 1}`,
    ...(screenCapture === null ? {} : { screenCapture }),
  }
  const analysis = await adapters.analyze(input, {
    requestId: `suite-request-${index + 1}`,
    signal: AbortSignal.timeout(15_000),
    onCue: (text) => {
      cue = text
    },
    onMetrics: (value) => {
      metrics = value
    },
  })
  await writeProgress(index, 'analysis-returned')
  assertAnalysis(fixture.name, analysis, cue)
  const unsupported = analysis.guidance?.unsupportedObligationIds.length ?? 0
  const usedScreen = allGrounding(analysis).some((ref) => ref.kind === 'screen')

  if ('expectUnsupported' in fixture && fixture.expectUnsupported && unsupported === 0) {
    throw new Error(`${fixture.name}: model failed to keep unsupported claims explicit`)
  }
  if ('expectScreenGrounding' in fixture && fixture.expectScreenGrounding && !usedScreen) {
    throw new Error(`${fixture.name}: answer ignored the supplied screen context`)
  }
  const completedMetrics = requireMetrics(metrics, fixture.name)
  results.push({
    name: fixture.name,
    obligationCount: analysis.obligations.length,
    supportedCount: analysis.guidance?.points.length ?? 0,
    unsupportedCount: unsupported,
    usedScreen,
    metrics: completedMetrics,
  })
  console.log(
    `[${index + 1}/${suiteFixtures.length}] ${fixture.name}: ${Math.round(completedMetrics.fullAnalysisMs)}ms`,
  )
  await writeProgress(index, 'completed', completedMetrics)
}

async function evaluationWorker() {
  while (true) {
    const index = nextFixtureIndex
    nextFixtureIndex += 1
    if (index >= suiteFixtures.length) return
    try {
      await runFixture(index)
    } catch (error) {
      const fixture = suiteFixtures[index]
      failures.push({
        name: fixture?.name ?? `fixture-${index + 1}`,
        message: error instanceof Error ? error.message : String(error),
      })
      console.log(`[${index + 1}/${suiteFixtures.length}] failed: ${failures.at(-1)?.message}`)
      await writeProgress(index, 'failed', failures.at(-1))
    }
  }
}

await Promise.all([evaluationWorker(), evaluationWorker()])

const firstCueTimes = results.flatMap(({ metrics }) =>
  metrics.firstCueMs === null ? [] : [metrics.firstCueMs],
)
const fullTimes = results.map(({ metrics }) => metrics.fullAnalysisMs)
const report = {
  model: 'gpt-5.6-luna',
  passed: failures.length === 0 && results.length === suiteFixtures.length,
  callCap: MAX_LIVE_CALLS,
  callsUsed: results.length,
  cacheHits: results.filter(({ metrics }) => metrics.promptCacheHit).length,
  latency: {
    firstCueP50Ms: percentile(firstCueTimes, 0.5),
    firstCueP95Ms: percentile(firstCueTimes, 0.95),
    fullAnalysisP50Ms: percentile(fullTimes, 0.5),
    targets: {
      firstCueP50Under2s: percentile(firstCueTimes, 0.5) < 2_000,
      firstCueP95Under3s: percentile(firstCueTimes, 0.95) < 3_000,
      fullAnalysisP50Under4s: percentile(fullTimes, 0.5) < 4_000,
    },
  },
  failures,
  results,
}

console.log(JSON.stringify(report, null, 2))
if (!report.passed) process.exitCode = 1

function assertAnalysis(name: string, analysis: ConversationAnalysis, cue: string) {
  if (analysis.question === null || analysis.obligations.length === 0) {
    throw new Error(`${name}: no question map was produced`)
  }
  if (cue.trim().length === 0) throw new Error(`${name}: no streamed cue was produced`)
  if (analysis.guidance === undefined || analysis.guidance === null) {
    throw new Error(`${name}: no answer guidance was produced`)
  }
  const obligationIds = new Set(analysis.obligations.map(({ id }) => id))
  for (const point of analysis.guidance.points) {
    if (!obligationIds.has(point.obligationId)) {
      throw new Error(`${name}: guidance referenced an unknown obligation`)
    }
    for (const ref of point.grounding) {
      if (ref.kind === 'fact' && !hasCandidateFact(ref.factId)) {
        throw new Error(`${name}: guidance referenced an unknown fact`)
      }
    }
  }
}

function requireMetrics(metrics: AnalysisMetrics | null, name: string) {
  if (metrics === null) throw new Error(`${name}: metrics were not reported`)
  return metrics
}

function allGrounding(analysis: ConversationAnalysis) {
  if (analysis.guidance === undefined || analysis.guidance === null) return []
  return [
    ...(analysis.guidance.fullAnswer?.grounding ?? []),
    ...analysis.guidance.points.flatMap((point) => point.grounding),
  ]
}

function percentile(values: readonly number[], quantile: number) {
  if (values.length === 0) return Number.POSITIVE_INFINITY
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * quantile) - 1)
  return sorted[index] ?? Number.POSITIVE_INFINITY
}

async function createScreenFixture() {
  const fixture = Bun.file(
    new URL('../e2e/fixtures/screen-context.jpg', import.meta.url),
  )
  const bytes = Buffer.from(await fixture.arrayBuffer())
  return {
    captureId: 'suite-screen-capture',
    dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`,
  }
}

async function writeProgress(index: number, state: string, detail?: unknown) {
  await Bun.write(
    `.data/live-suite-${index + 1}.json`,
    JSON.stringify({ index, state, detail, at: new Date().toISOString() }, null, 2),
  )
}
