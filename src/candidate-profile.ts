export interface CandidateFact {
  readonly id: string
  readonly label: string
  readonly statement: string
}

export interface CandidateProfile {
  readonly name: string
  readonly answerStyle: string
  readonly facts: readonly CandidateFact[]
}

// This is intentionally a small, public-proof knowledge pack rather than a
// resume dump. Suggestions may use only these facts, and every surfaced point
// must retain the IDs that support it.
export const candidateProfile = {
  name: 'Yuvraj Kashyap',
  answerStyle:
    'Direct, conversational, ambitious, and technically specific. Use first person. Avoid corporate filler, fake hype, and claims that are not supported by a fact.',
  facts: [
    {
      id: 'answer-map-product',
      label: 'Answer Map product',
      statement:
        'Yuvraj built Answer Map, a realtime interview copilot that decomposes compound questions, proposes a grounded answer plan, and tracks what the candidate actually says against every ask.',
    },
    {
      id: 'answer-map-correctness',
      label: 'Answer Map correctness',
      statement:
        'Answer Map publishes live transcript updates immediately, serializes finalized analyses so out-of-order model calls cannot overwrite newer state, and requires an exact transcript quote before marking an obligation partial or covered.',
    },
    {
      id: 'answer-map-stack',
      label: 'Answer Map stack',
      statement:
        'Answer Map is a strict TypeScript application built with Bun, Elysia, React, OpenAI Realtime transcription, the Responses API, Zod Structured Outputs, and a typed Eden client.',
    },
    {
      id: 'aletheia-search',
      label: 'Aletheia',
      statement:
        'Yuvraj built Aletheia, a hybrid search platform combining keyword and vector retrieval, reranking, evaluation pipelines, and ranking observability with FastAPI, PostgreSQL, OpenSearch, Qdrant, and Redis-backed jobs.',
    },
    {
      id: 'atlas-pipeline',
      label: 'Atlas',
      statement:
        'Yuvraj built Atlas, a distributed crawl-to-search platform covering durable crawling, extraction, content versioning, indexing, and retrieval on an on-demand AWS runtime.',
    },
    {
      id: 'sticky-realtime',
      label: 'Sticky',
      statement:
        'Yuvraj built Sticky, a daily-use task command center with recurring work, reminders, realtime synchronization, PostgreSQL state, and an agent-ready API.',
    },
    {
      id: 'frontend-craft',
      label: 'Frontend craft',
      statement:
        'Yuvraj built his portfolio as a custom Next.js and TypeScript product with two complete visual themes, a hand-rolled motion system, and canvas-rendered interactive visuals.',
    },
    {
      id: 'research-background',
      label: 'Research background',
      statement:
        'Yuvraj is a University of Texas at Dallas computer science student with UAV and smart-city research experience and prior electrical engineering work in an autonomous-driving research program.',
    },
  ],
} as const satisfies CandidateProfile

const factsById = new Map<string, CandidateFact>(
  candidateProfile.facts.map((fact) => [fact.id, fact]),
)

export function candidateFact(id: string): CandidateFact | null {
  return factsById.get(id) ?? null
}

export function hasCandidateFact(id: string): boolean {
  return factsById.has(id)
}
