# Answer Map

Answer Map is a realtime interview copilot built as a focused Cluely hiring artifact. It listens to the interview, decomposes compound questions into explicit asks, streams a personalized “say this next” cue, and tracks the candidate’s actual answer against every ask in any order.

The proof is not a checklist. Every extracted ask receives its own generated answer, one combined answer covers the full question, and coverage advances only when an exact quote exists in a finalized candidate turn.

[Open the public Guided demo](https://answer-map.vercel.app)

## Product preview

![Answer Map completing every ask in the deterministic public Guided demo](docs/assets/screenshots/guided-demo.webp)

The preview shows the deterministic Guided replay. It does not use a live
microphone or expose private Proof Pack data or API credentials.

## Product contract

- Transcript text paints immediately; it never waits for answer analysis.
- A new interviewer question starts one cancellable streamed analysis.
- The first useful cue appears while the complete Structured Output is still being generated.
- Candidate turns run a compact coverage-only analysis and never regenerate the answer plan.
- Finalized coverage calls remain serialized, so a late response cannot overwrite newer state.
- Questions may be answered in any order.
- Partial and covered asks require an exact quote from a finalized candidate turn.
- Individual and combined answers survive every coverage update.
- Only candidate-approved Proof Pack facts may reach the answer model.
- Every answer carries typed fact and/or screen grounding.
- Unsupported asks remain explicit instead of producing invented experience.
- Guided mode is deterministic, credential-free, and free to run.

## Protected HUD

The interface is arranged around the interviewer rather than on top of them:

- At 1280px and wider, Answer Map is a 320–356px left rail and Answer/Transcript share a 360px right rail.
- From 861–1279px, Map collapses to a compact coverage strip; expanding it temporarily dismisses the competing right rail.
- Mobile uses mutually exclusive bottom sheets plus a one-line “Say this next” peek.
- Automated tests measure the clear center at 390, 861, 1024, 1280, and 1440px.

## Execution path

```text
Microphone
  -> OpenAI Realtime transcription
  -> app orchestrator
  -> Answer Map engine
  -> POST /api/analyze/stream
  -> Elysia
  -> Responses API Structured Output
  -> typed NDJSON events
  -> drafting cue + verified map
```

The stream contract is:

```ts
type AnalysisStreamEvent =
  | { type: 'analysis.started'; requestId: string; throughTurnId: string }
  | { type: 'cue.delta'; requestId: string; text: string }
  | {
      type: 'analysis.completed'
      requestId: string
      analysis: ConversationAnalysis
      metrics: AnalysisMetrics
    }
  | {
      type: 'analysis.failed'
      requestId: string
      code: string
      recoverable: boolean
    }
```

Responses use `gpt-5.6-luna`, Zod Structured Outputs, prompt-cache keys derived from the approved Proof Pack, and `store: false`. Transcription uses `gpt-realtime-whisper` through a 60-second transcription-only browser secret; the standard project key stays on the Bun server.

## Proof Pack

The locally persisted Proof Pack replaces a permanent hard-coded profile while retaining a small candidate-curated fallback. “Approved” is a model-access control: it means the candidate accepted the claim for answer generation, not that an independent third party verified it.

Allowed imports are deliberately narrow:

- `https://yuvrajkashyap.com`
- `https://github.com/YuvrajKashyap`
- One local resume PDF, maximum 5 MB

Each candidate fact stores a stable ID, concise claim, exact evidence excerpt, URL or resume page, confidence, tags, and review state. Only approved facts are retrieved. Website imports use content hashes plus ETag/Last-Modified validators, and unchanged content skips extraction. Retrieval is deterministic lexical/tag ranking over the small approved set—there is no vector database.

The Bun SQLite schema contains:

- `proof_sources`
- `candidate_facts`
- `fact_evidence`
- `sessions`
- `turns`
- `map_snapshots`

The raw resume is discarded after extraction. Audio and screenshots are never persisted.

## Screen Context and Electron

Screen Context is opt-in:

- Web uses `getDisplayMedia`.
- Electron uses `desktopCapturer` through a typed `contextBridge`.
- One downscaled JPEG is captured when the interviewer turn is committed.
- The image stays in memory and is cleared when the session ends.
- Model output may reference only the capture attached to the current request.

The development Electron shell is frameless and movable, supports a verified always-on-top toggle, and registers `CommandOrControl+Alt+Shift+A` to show/hide. The renderer has context isolation, sandboxing, and no Node access. The Bun server binds only to `127.0.0.1`; private APIs require an ephemeral access token. Electron verifies the expected server with an HMAC challenge before loading it, blocks off-origin navigation, and accepts screen-capture IPC only from the trusted Answer Map window and origin.

This project intentionally does not implement stealth, capture exclusion, screen-share invisibility, automatic speaker identification, authentication, CRM integration, a vector database, or installer packaging.

## Local development

```bash
bun install
bun run dev
```

Open `http://localhost:3000`.

Guided mode works without local secrets. To enable Live mode in a normal browser, add both:

```dotenv
OPENAI_API_KEY=sk-your-project-key
ANSWER_MAP_ACCESS_TOKEN=replace-with-at-least-32-random-characters
```

Then open `http://127.0.0.1:3000/#answer-map-access-token=<the same token>`. The token is removed from the address bar and retained only for that tab. Without a valid token, private, persisted, and cost-bearing routes return `401`.

Optional:

```dotenv
ANSWER_MAP_DB=.data/answer-map.sqlite
```

Start the Bun server and Electron shell together:

```bash
bun run dev:desktop
```

Electron generates and passes its own ephemeral access token, so no `ANSWER_MAP_ACCESS_TOKEN` setup is needed for this path.

## Verification

```bash
bun run check
bun run test:browser
bun run eval:openai
bun run eval:live-suite
```

`bun run check` runs strict TypeScript, unit/API/domain tests, and the production Bun bundle. `test:browser` builds the Electron shell and production static site, verifies the responsive UI and Electron isolation, and runs the complete public Guided flow while failing on local request failures, API calls, or browser errors. The same commands are defined in `.github/workflows/ci.yml`.

The capped 10-call live suite covers eight compound-question fixtures, two warm repeats, unsupported claims, and one screen-dependent debugging question. A local run recorded on July 24, 2026 produced:

- First useful cue: p50 733ms, p95 1.485s
- Complete answer map: p50 3.229s
- Screen grounding: passed
- Unsupported-claim handling: passed
- Live calls: 10/10 within the hard cap

## Public Guided build

Production: [answer-map.vercel.app](https://answer-map.vercel.app)

```bash
bun run build:public
```

This emits a static `dist-public` site with Guided mode only. Live controls and Proof Pack imports are unavailable in the public UI, and the output contains no API routes or credentials, so visitors cannot spend the OpenAI budget. `vercel.json` points Vercel at this cost-free output.

The public build proves the obligation model, evidence-gated coverage, out-of-order updates, and responsive HUD through deterministic replay. It does not claim to exercise WebRTC, OpenAI streaming, screen capture, or local persistence; those remain Live-only paths covered by the local test and evaluation commands above.

## Code map

The main path is intentionally linear:

- `src/client/realtime-transcription.ts` — audio boundary
- `src/client/answer-map-app.tsx` — app orchestrator and cohesive HUD
- `src/answer-map.ts` — domain engine, cancellation, serialization, and evidence rules
- `src/client/analysis-stream.ts` — typed NDJSON browser adapter
- `src/client/local-access.ts` — ephemeral local API credential boundary
- `src/server.ts` — Elysia routes and persistence handoff
- `src/openai.ts` — Realtime and Responses API boundary
- `src/proof-pack.ts` — SQLite schema, imports, review, retrieval, and reports
- `src/client/screen-context.ts` — in-memory web/Electron capture boundary
- `desktop/main.ts` and `desktop/preload.ts` — thin Electron development shell

There are no generic `utils` or `services` directories and no one-file-per-panel component tree.
