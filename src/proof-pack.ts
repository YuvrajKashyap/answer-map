import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { extractText } from 'unpdf'

import { candidateProfile, type CandidateFact, type CandidateProfile } from './candidate-profile.ts'
import type {
  AnalysisMetrics,
  AnswerGuidance,
  AnswerMapSnapshot,
  AnswerObligation,
  GroundingRef,
  TranscriptEvent,
} from './answer-map.ts'

export const APPROVED_WEB_SOURCES = [
  'https://yuvrajkashyap.com',
  'https://github.com/YuvrajKashyap',
] as const

type ProofSourceKind = 'curated' | 'website' | 'github' | 'resume'
export type FactReviewState = 'pending' | 'approved' | 'rejected'

export interface ProofSource {
  readonly id: string
  readonly kind: ProofSourceKind
  readonly locator: string
  readonly contentHash: string
  readonly etag: string | null
  readonly lastModified: string | null
  readonly importedAt: number
}

export interface CandidateFactRecord {
  readonly id: string
  readonly conciseClaim: string
  readonly exactExcerpt: string
  readonly sourceId: string
  readonly sourceUrl: string | null
  readonly resumePage: number | null
  readonly confidence: number
  readonly state: FactReviewState
  readonly tags: readonly string[]
}

export interface ProofPackSnapshot {
  readonly sources: readonly ProofSource[]
  readonly facts: readonly CandidateFactRecord[]
}

export interface ImportResult {
  readonly source: ProofSource
  readonly createdFactCount: number
  readonly unchanged: boolean
}

interface SourceRow {
  readonly id: string
  readonly kind: ProofSourceKind
  readonly locator: string
  readonly content_hash: string
  readonly etag: string | null
  readonly last_modified: string | null
  readonly imported_at: number
}

interface FactRow {
  readonly id: string
  readonly concise_claim: string
  readonly excerpt: string
  readonly source_id: string
  readonly source_url: string | null
  readonly resume_page: number | null
  readonly confidence: number
  readonly review_state: FactReviewState
  readonly tags_json: string
}

interface StoredMapSnapshot {
  readonly question: string | null
  readonly obligations: readonly AnswerObligation[]
  readonly guidance: AnswerGuidance | null
}

export class ProofPackStore {
  readonly #db: Database

  constructor(path = '.data/answer-map.sqlite') {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.#db = new Database(path, { create: true, strict: true })
    this.#db.run('PRAGMA journal_mode = WAL')
    this.#db.run('PRAGMA foreign_keys = ON')
    this.#migrate()
    this.#seedCuratedFacts()
  }

  close() {
    this.#db.close()
  }

  snapshot(): ProofPackSnapshot {
    const sources = this.#db
      .query<SourceRow, []>(
        `SELECT id, kind, locator, content_hash, etag, last_modified, imported_at
         FROM proof_sources ORDER BY imported_at DESC, locator ASC`,
      )
      .all()
      .map(toProofSource)
    const facts = this.#db
      .query<FactRow, []>(
        `SELECT f.id, f.concise_claim, e.excerpt, f.source_id, e.source_url,
                e.resume_page, f.confidence, f.review_state, f.tags_json
         FROM candidate_facts f
         JOIN fact_evidence e ON e.fact_id = f.id
         ORDER BY
           CASE f.review_state WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
           f.confidence DESC,
           f.id ASC`,
      )
      .all()
      .map(toFactRecord)
    return { sources, facts }
  }

  approvedProfile(query = ''): CandidateProfile {
    const approved = this.retrieveApproved(query, 32)
    if (approved.length === 0) return candidateProfile
    const facts = approved.map(
      (fact): CandidateFact => ({
        id: fact.id,
        label: fact.conciseClaim,
        statement: fact.conciseClaim,
      }),
    )
    return { ...candidateProfile, facts }
  }

  hasApprovedFact(id: string) {
    const row = this.#db
      .query<{ readonly found: number }, [string]>(
        `SELECT 1 AS found FROM candidate_facts
         WHERE id = ?1 AND review_state = 'approved' LIMIT 1`,
      )
      .get(id)
    return row !== null
  }

  retrieveApproved(query: string, limit = 12): readonly CandidateFactRecord[] {
    const facts = this.snapshot().facts.filter((fact) => fact.state === 'approved')
    const terms = tokenize(query)
    if (terms.length === 0) return facts.slice(0, limit)

    return facts
      .map((fact) => {
        const searchable = tokenize(`${fact.conciseClaim} ${fact.tags.join(' ')}`)
        const overlap = terms.filter((term) => searchable.includes(term)).length
        const tagOverlap = terms.filter((term) => fact.tags.includes(term)).length
        return { fact, score: overlap + tagOverlap * 2 + fact.confidence }
      })
      .sort((left, right) => right.score - left.score || left.fact.id.localeCompare(right.fact.id))
      .slice(0, limit)
      .map(({ fact }) => fact)
  }

  setFactState(id: string, state: FactReviewState) {
    const result = this.#db
      .query<never, [FactReviewState, number, string]>(
        `UPDATE candidate_facts
         SET review_state = ?1, updated_at = ?2
         WHERE id = ?3`,
      )
      .run(state, Date.now(), id)
    if (result.changes !== 1) throw new Error('Unknown proof fact')
  }

  async importApprovedWebSources(): Promise<readonly ImportResult[]> {
    const results: ImportResult[] = []
    for (const locator of APPROVED_WEB_SOURCES) {
      results.push(await this.#importWeb(locator))
    }
    return results
  }

  async importResume(bytes: Uint8Array): Promise<ImportResult> {
    if (bytes.byteLength === 0) throw new Error('Resume PDF is empty')
    if (bytes.byteLength > 5_000_000) throw new Error('Resume PDF exceeds the 5 MB limit')
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') {
      throw new Error('Resume upload is not a PDF')
    }

    let extracted: Awaited<ReturnType<typeof extractText>>
    try {
      extracted = await Promise.race([
        extractText(bytes, { mergePages: false }),
        rejectAfter<Awaited<ReturnType<typeof extractText>>>(
          8_000,
          'Resume extraction timed out',
        ),
      ])
    } catch (error) {
      throw new Error(`Resume PDF could not be parsed: ${errorMessage(error)}`)
    }

    const pages = Array.isArray(extracted.text) ? extracted.text : [extracted.text]
    const contentHash = sha256(bytes)
    const source = this.#upsertSource({
      kind: 'resume',
      locator: `resume:${contentHash.slice(0, 16)}`,
      contentHash,
      etag: null,
      lastModified: null,
    })
    const candidates = pages.flatMap((text, pageIndex) =>
      extractFactCandidates(text).map((excerpt) => ({
        excerpt,
        resumePage: pageIndex + 1,
      })),
    )
    const createdFactCount = this.#replacePendingFacts(
      source,
      candidates.map(({ excerpt, resumePage }) => ({
        excerpt,
        sourceUrl: null,
        resumePage,
      })),
    )
    return { source, createdFactCount, unchanged: false }
  }

  startSession(sessionId: string, mode: 'guided' | 'live') {
    this.#db
      .query<never, [string, 'guided' | 'live', number]>(
        `INSERT INTO sessions (id, mode, started_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(sessionId, mode, Date.now())
  }

  finishSession(sessionId: string) {
    this.#db
      .query<never, [number, string]>(
        'UPDATE sessions SET ended_at = ?1 WHERE id = ?2',
      )
      .run(Date.now(), sessionId)
  }

  persistTurn(sessionId: string, turn: TranscriptEvent) {
    if (!turn.isFinal) return
    this.#db
      .query<never, [string, string, string, string, number]>(
        `INSERT INTO turns (id, session_id, speaker, text, at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           speaker = excluded.speaker,
           text = excluded.text,
           at_ms = excluded.at_ms`,
      )
      .run(turn.id, sessionId, turn.speaker, turn.text, turn.atMs)
  }

  persistSnapshot(
    sessionId: string,
    throughTurnId: string,
    snapshot: Pick<AnswerMapSnapshot, 'question' | 'obligations' | 'guidance'>,
    metrics: AnalysisMetrics,
  ) {
    this.#db
      .query<never, [string, string, string, string, string, number]>(
        `INSERT INTO map_snapshots
           (id, session_id, through_turn_id, snapshot_json, metrics_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      )
      .run(
        crypto.randomUUID(),
        sessionId,
        throughTurnId,
        JSON.stringify(snapshot),
        JSON.stringify(metrics),
        Date.now(),
      )
  }

  sessionReport(sessionId: string) {
    const session = this.#db
      .query<
        {
          readonly id: string
          readonly mode: string
          readonly started_at: number
          readonly ended_at: number | null
        },
        [string]
      >('SELECT id, mode, started_at, ended_at FROM sessions WHERE id = ?1')
      .get(sessionId)
    if (session === null) return null

    const turns = this.#db
      .query<
        {
          readonly id: string
          readonly speaker: string
          readonly text: string
          readonly at_ms: number
        },
        [string]
      >(
        `SELECT id, speaker, text, at_ms FROM turns
         WHERE session_id = ?1 ORDER BY at_ms ASC, id ASC`,
      )
      .all(sessionId)
    const snapshots = this.#db
      .query<
        {
          readonly through_turn_id: string
          readonly snapshot_json: string
          readonly metrics_json: string
          readonly created_at: number
        },
        [string]
      >(
        `SELECT through_turn_id, snapshot_json, metrics_json, created_at
         FROM map_snapshots WHERE session_id = ?1
         ORDER BY created_at ASC`,
      )
      .all(sessionId)

    const analyses = snapshots.map((snapshot) => ({
      throughTurnId: snapshot.through_turn_id,
      snapshot: JSON.parse(snapshot.snapshot_json) as StoredMapSnapshot,
      metrics: JSON.parse(snapshot.metrics_json) as AnalysisMetrics,
      createdAt: snapshot.created_at,
    }))
    const latestByQuestion = new Map<string, (typeof analyses)[number]>()
    for (const analysis of analyses) {
      if (analysis.snapshot.question !== null) {
        latestByQuestion.set(analysis.snapshot.question, analysis)
      }
    }

    return {
      session: {
        id: session.id,
        mode: session.mode,
        startedAt: session.started_at,
        endedAt: session.ended_at,
      },
      turns: turns.map((turn) => ({
        id: turn.id,
        speaker: turn.speaker,
        text: turn.text,
        atMs: turn.at_ms,
      })),
      questions: [...latestByQuestion.values()].map((analysis) => {
        const grounding = analysis.snapshot.guidance === null
          ? []
          : [
              ...(analysis.snapshot.guidance.fullAnswer?.grounding ?? []),
              ...analysis.snapshot.guidance.points.flatMap((point) => point.grounding),
            ]
        return {
          question: analysis.snapshot.question,
          asks: analysis.snapshot.obligations.map((obligation) => ({
            id: obligation.id,
            label: obligation.label,
            status: obligation.status,
            transcriptEvidence: obligation.evidence,
          })),
          factsUsed: uniqueGroundingIds(grounding, 'fact'),
          screenCapturesUsed: uniqueGroundingIds(grounding, 'screen'),
        }
      }),
      timings: analyses.map((analysis) => ({
        throughTurnId: analysis.throughTurnId,
        requestId: analysis.metrics.requestId,
        firstCueMs: analysis.metrics.firstCueMs,
        fullAnalysisMs: analysis.metrics.fullAnalysisMs,
        promptCacheHit: analysis.metrics.promptCacheHit,
      })),
    }
  }

  async #importWeb(locator: (typeof APPROVED_WEB_SOURCES)[number]): Promise<ImportResult> {
    assertApprovedWebLocator(locator)
    const prior = this.#sourceByLocator(locator)
    const headers = new Headers({
      accept: 'text/html,application/xhtml+xml',
      'user-agent': 'AnswerMapProofPack/1.0',
    })
    if (prior?.etag !== null && prior?.etag !== undefined) {
      headers.set('if-none-match', prior.etag)
    }
    if (prior?.lastModified !== null && prior?.lastModified !== undefined) {
      headers.set('if-modified-since', prior.lastModified)
    }

    const response = await fetchWithTimeout(locator, {
      headers,
      redirect: 'manual',
    })
    if (response.status === 304 && prior !== null) {
      return { source: prior, createdFactCount: 0, unchanged: true }
    }
    if (!response.ok) throw new Error(`Proof source returned HTTP ${response.status}`)
    if (response.status >= 300 && response.status < 400) {
      throw new Error('Proof source redirects are not allowed')
    }
    const declaredLength = Number(response.headers.get('content-length') ?? '0')
    if (declaredLength > 1_000_000) throw new Error('Proof source exceeds the 1 MB limit')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > 1_000_000) throw new Error('Proof source exceeds the 1 MB limit')

    const contentHash = sha256(bytes)
    if (prior?.contentHash === contentHash) {
      return { source: prior, createdFactCount: 0, unchanged: true }
    }
    const html = new TextDecoder().decode(bytes)
    const source = this.#upsertSource({
      kind: locator.includes('github.com') ? 'github' : 'website',
      locator,
      contentHash,
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
    })
    const createdFactCount = this.#replacePendingFacts(
      source,
      extractFactCandidates(htmlToText(html)).map((excerpt) => ({
        excerpt,
        sourceUrl: locator,
        resumePage: null,
      })),
    )
    return { source, createdFactCount, unchanged: false }
  }

  #replacePendingFacts(
    source: ProofSource,
    candidates: readonly {
      readonly excerpt: string
      readonly sourceUrl: string | null
      readonly resumePage: number | null
    }[],
  ) {
    const transaction = this.#db.transaction(() => {
      this.#db
        .query<never, [string]>(
          `DELETE FROM candidate_facts
           WHERE source_id = ?1 AND review_state = 'pending'`,
        )
        .run(source.id)

      let created = 0
      for (const candidate of candidates.slice(0, 30)) {
        const excerpt = normalizeSpace(candidate.excerpt)
        if (excerpt.length < 35) continue
        const id = `fact-${sha256(`${source.locator}\n${excerpt}`).slice(0, 18)}`
        const claim = conciseClaim(excerpt)
        const tags = extractTags(excerpt)
        const confidence = Math.min(0.94, 0.58 + tags.length * 0.035)
        const factResult = this.#db
          .query<
            never,
            [string, string, string, number, FactReviewState, string, number, number]
          >(
            `INSERT OR IGNORE INTO candidate_facts
               (id, source_id, concise_claim, confidence, review_state, tags_json,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
          )
          .run(
            id,
            source.id,
            claim,
            confidence,
            'pending',
            JSON.stringify(tags),
            Date.now(),
            Date.now(),
          )
        if (factResult.changes !== 1) continue
        this.#db
          .query<never, [string, string, string, string | null, number | null]>(
            `INSERT INTO fact_evidence
               (id, fact_id, excerpt, source_url, resume_page)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .run(
            crypto.randomUUID(),
            id,
            excerpt,
            candidate.sourceUrl,
            candidate.resumePage,
          )
        created += 1
      }
      return created
    })
    return transaction()
  }

  #sourceByLocator(locator: string) {
    const row = this.#db
      .query<SourceRow, [string]>(
        `SELECT id, kind, locator, content_hash, etag, last_modified, imported_at
         FROM proof_sources WHERE locator = ?1`,
      )
      .get(locator)
    return row === null ? null : toProofSource(row)
  }

  #upsertSource(input: {
    readonly kind: ProofSourceKind
    readonly locator: string
    readonly contentHash: string
    readonly etag: string | null
    readonly lastModified: string | null
  }) {
    const existing = this.#sourceByLocator(input.locator)
    const id = existing?.id ?? crypto.randomUUID()
    const importedAt = Date.now()
    this.#db
      .query<
        never,
        [string, ProofSourceKind, string, string, string | null, string | null, number]
      >(
        `INSERT INTO proof_sources
           (id, kind, locator, content_hash, etag, last_modified, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(locator) DO UPDATE SET
           kind = excluded.kind,
           content_hash = excluded.content_hash,
           etag = excluded.etag,
           last_modified = excluded.last_modified,
           imported_at = excluded.imported_at`,
      )
      .run(
        id,
        input.kind,
        input.locator,
        input.contentHash,
        input.etag,
        input.lastModified,
        importedAt,
      )
    return {
      id,
      kind: input.kind,
      locator: input.locator,
      contentHash: input.contentHash,
      etag: input.etag,
      lastModified: input.lastModified,
      importedAt,
    } satisfies ProofSource
  }

  #seedCuratedFacts() {
    const source = this.#upsertSource({
      kind: 'curated',
      locator: 'builtin:answer-map-curated-fallback',
      contentHash: sha256(JSON.stringify(candidateProfile.facts)),
      etag: null,
      lastModified: null,
    })
    const now = Date.now()
    const transaction = this.#db.transaction(() => {
      for (const fact of candidateProfile.facts) {
        this.#db
          .query<
            never,
            [string, string, string, number, FactReviewState, string, number, number]
          >(
            `INSERT OR IGNORE INTO candidate_facts
               (id, source_id, concise_claim, confidence, review_state, tags_json,
                created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
          )
          .run(
            fact.id,
            source.id,
            fact.statement,
            1,
            'approved',
            JSON.stringify(extractTags(fact.statement)),
            now,
            now,
          )
        this.#db
          .query<never, [string, string, string, string, null]>(
            `INSERT OR IGNORE INTO fact_evidence
               (id, fact_id, excerpt, source_url, resume_page)
             VALUES (?1, ?2, ?3, ?4, ?5)`,
          )
          .run(
            `evidence-${fact.id}`,
            fact.id,
            fact.statement,
            'builtin:curated',
            null,
          )
      }
    })
    transaction()
  }

  #migrate() {
    const migration = this.#db.transaction(() => {
      this.#db.run(`
        CREATE TABLE IF NOT EXISTS schema_versions (
          version INTEGER PRIMARY KEY,
          applied_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS proof_sources (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK (kind IN ('curated', 'website', 'github', 'resume')),
          locator TEXT NOT NULL UNIQUE,
          content_hash TEXT NOT NULL,
          etag TEXT,
          last_modified TEXT,
          imported_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS candidate_facts (
          id TEXT PRIMARY KEY,
          source_id TEXT NOT NULL REFERENCES proof_sources(id) ON DELETE CASCADE,
          concise_claim TEXT NOT NULL,
          confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
          review_state TEXT NOT NULL CHECK (review_state IN ('pending', 'approved', 'rejected')),
          tags_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS fact_evidence (
          id TEXT PRIMARY KEY,
          fact_id TEXT NOT NULL UNIQUE REFERENCES candidate_facts(id) ON DELETE CASCADE,
          excerpt TEXT NOT NULL,
          source_url TEXT,
          resume_page INTEGER
        );
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          mode TEXT NOT NULL CHECK (mode IN ('guided', 'live')),
          started_at INTEGER NOT NULL,
          ended_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS turns (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          speaker TEXT NOT NULL CHECK (speaker IN ('questioner', 'speaker')),
          text TEXT NOT NULL,
          at_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS map_snapshots (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          through_turn_id TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          metrics_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_candidate_facts_review
          ON candidate_facts(review_state, confidence DESC);
        CREATE INDEX IF NOT EXISTS idx_turns_session
          ON turns(session_id, at_ms);
        CREATE INDEX IF NOT EXISTS idx_snapshots_session
          ON map_snapshots(session_id, created_at);
      `)
      this.#db
        .query<never, [number, number]>(
          'INSERT OR IGNORE INTO schema_versions (version, applied_at) VALUES (?1, ?2)',
        )
        .run(1, Date.now())
    })
    migration()
  }
}

function assertApprovedWebLocator(locator: string): asserts locator is (typeof APPROVED_WEB_SOURCES)[number] {
  if (!(APPROVED_WEB_SOURCES as readonly string[]).includes(locator)) {
    throw new Error('Proof source is not allowlisted')
  }
  const url = new URL(locator)
  if (
    url.protocol !== 'https:' ||
    !['yuvrajkashyap.com', 'github.com'].includes(url.hostname) ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.port.length > 0
  ) {
    throw new Error('Proof source URL is not allowed')
  }
}

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 6_000)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

function htmlToText(html: string) {
  return normalizeSpace(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, ' ')
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/giu, ' ')
      .replace(/<[^>]+>/gu, ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>'),
  )
}

function extractFactCandidates(text: string) {
  const segments = normalizeSpace(text)
    .split(/(?<=[.!?])\s+|\s{2,}/u)
    .map(normalizeSpace)
    .filter((segment) => segment.length >= 35 && segment.length <= 520)
    .filter((segment) =>
      /\b(built|created|developed|engineered|implemented|designed|research|worked|led|deployed|typescript|react|python|aws|postgres|realtime|search|system|platform|project)\b/iu.test(
        segment,
      ),
    )

  return [...new Set(segments)].slice(0, 30)
}

function conciseClaim(excerpt: string) {
  const normalized = normalizeSpace(excerpt)
  if (normalized.length <= 220) return normalized
  return `${normalized.slice(0, 217).trimEnd()}…`
}

const TAGS = [
  'typescript',
  'react',
  'bun',
  'elysia',
  'electron',
  'openai',
  'realtime',
  'python',
  'postgres',
  'redis',
  'aws',
  'search',
  'retrieval',
  'database',
  'frontend',
  'backend',
  'research',
  'distributed',
  'ai',
] as const

function extractTags(text: string) {
  const lower = text.toLowerCase()
  return TAGS.filter((tag) => lower.includes(tag))
}

function tokenize(text: string) {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9+#.]+/u)
        .filter((term) => term.length > 2),
    ),
  ]
}

function normalizeSpace(text: string) {
  return text.replace(/\s+/gu, ' ').trim()
}

function sha256(value: string | Uint8Array) {
  const hash = new Bun.CryptoHasher('sha256')
  hash.update(value)
  return hash.digest('hex')
}

function toProofSource(row: SourceRow): ProofSource {
  return {
    id: row.id,
    kind: row.kind,
    locator: row.locator,
    contentHash: row.content_hash,
    etag: row.etag,
    lastModified: row.last_modified,
    importedAt: row.imported_at,
  }
}

function toFactRecord(row: FactRow): CandidateFactRecord {
  const tags: unknown = JSON.parse(row.tags_json)
  return {
    id: row.id,
    conciseClaim: row.concise_claim,
    exactExcerpt: row.excerpt,
    sourceId: row.source_id,
    sourceUrl: row.source_url,
    resumePage: row.resume_page,
    confidence: row.confidence,
    state: row.review_state,
    tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : [],
  }
}

function rejectAfter<T>(ms: number, message: string): Promise<T> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(message)), ms)
  })
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function uniqueGroundingIds(
  grounding: readonly GroundingRef[],
  kind: GroundingRef['kind'],
) {
  return [
    ...new Set(
      grounding.flatMap((ref) => {
        if (kind === 'fact' && ref.kind === 'fact') return [ref.factId]
        if (kind === 'screen' && ref.kind === 'screen') return [ref.captureId]
        return []
      }),
    ),
  ]
}
