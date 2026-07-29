import { afterEach, describe, expect, test } from 'bun:test'

import { ProofPackStore } from './proof-pack.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Proof Pack', () => {
  test('starts with the curated approved fallback and retrieves approved facts only', () => {
    const store = new ProofPackStore(':memory:')
    const snapshot = store.snapshot()

    expect(snapshot.facts.length).toBeGreaterThanOrEqual(8)
    expect(snapshot.facts.every((fact) => fact.state === 'approved')).toBe(true)
    expect(store.retrieveApproved('realtime TypeScript', 3).length).toBe(3)

    const fact = snapshot.facts[0]
    if (fact === undefined) throw new Error('Missing curated fact')
    store.setFactState(fact.id, 'rejected')
    expect(store.retrieveApproved('').some((item) => item.id === fact.id)).toBe(false)
    store.close()
  })

  test('imports allowlisted public pages idempotently with exact evidence', async () => {
    globalThis.fetch = (async (input) => {
      const url = String(input)
      return new Response(
        `<html><body><p>Yuvraj built a realtime TypeScript interview system with React and OpenAI.</p><p>He engineered a distributed search platform on AWS with PostgreSQL and Redis.</p></body></html>`,
        {
          headers: {
            'content-type': 'text/html',
            etag: `"${url.length}"`,
          },
        },
      )
    }) as typeof fetch
    const store = new ProofPackStore(':memory:')

    const first = await store.importApprovedWebSources()
    const second = await store.importApprovedWebSources()
    const pending = store.snapshot().facts.filter((fact) => fact.state === 'pending')

    expect(first).toHaveLength(2)
    expect(first.every((result) => result.createdFactCount > 0)).toBe(true)
    expect(second.every((result) => result.unchanged)).toBe(true)
    expect(pending.every((fact) => fact.exactExcerpt.length >= 35)).toBe(true)
    expect(
      pending.every(
        (fact) =>
          fact.sourceUrl === 'https://yuvrajkashyap.com' ||
          fact.sourceUrl === 'https://github.com/YuvrajKashyap',
      ),
    ).toBe(true)

    const candidate = pending[0]
    if (candidate === undefined) throw new Error('Missing imported candidate')
    store.setFactState(candidate.id, 'approved')
    expect(store.approvedProfile(candidate.conciseClaim).facts.some(({ id }) => id === candidate.id)).toBe(
      true,
    )
    store.close()
  })

  test('rejects oversized, malformed resume input without storing the raw file', async () => {
    const store = new ProofPackStore(':memory:')

    await expect(store.importResume(new Uint8Array())).rejects.toThrow('empty')
    await expect(store.importResume(new TextEncoder().encode('not a pdf'))).rejects.toThrow(
      'not a PDF',
    )
    await expect(store.importResume(new Uint8Array(5_000_001))).rejects.toThrow('5 MB')
    expect(store.snapshot().sources.some((source) => source.kind === 'resume')).toBe(false)
    store.close()
  })

  test('persists finalized turns, map snapshots, and metrics but no media', () => {
    const store = new ProofPackStore(':memory:')
    store.startSession('session-1', 'live')
    store.persistTurn('session-1', {
      id: 'turn-1',
      speaker: 'questioner',
      text: 'What did you build?',
      atMs: 120,
      isFinal: true,
    })
    store.persistSnapshot(
      'session-1',
      'turn-1',
      {
        question: 'What did you build?',
        obligations: [],
        guidance: null,
      },
      {
        requestId: 'request-1',
        firstCueMs: 900,
        fullAnalysisMs: 1_800,
        promptCacheHit: true,
      },
    )
    store.finishSession('session-1')

    const report = store.sessionReport('session-1')
    expect(report?.turns).toEqual([
      {
        id: 'turn-1',
        speaker: 'questioner',
        text: 'What did you build?',
        atMs: 120,
      },
    ])
    expect(JSON.stringify(report)).not.toContain('data:image')
    expect(JSON.stringify(report)).not.toContain('audio')
    store.close()
  })
})
