import { useEffect, useRef, useState } from 'react'

import { authorizedFetch } from './local-access.ts'

type ReviewState = 'pending' | 'approved' | 'rejected'

interface ProofFact {
  readonly id: string
  readonly conciseClaim: string
  readonly exactExcerpt: string
  readonly sourceUrl: string | null
  readonly resumePage: number | null
  readonly confidence: number
  readonly state: ReviewState
  readonly tags: readonly string[]
}

interface ProofPack {
  readonly sources: readonly {
    readonly id: string
    readonly kind: string
    readonly locator: string
    readonly importedAt: number
  }[]
  readonly facts: readonly ProofFact[]
}

export function ProofPackPanel({
  open,
  onClose,
}: {
  readonly open: boolean
  readonly onClose: () => void
}) {
  const [pack, setPack] = useState<ProofPack | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const resumeInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    void loadProofPack()
      .then((next) => {
        if (active) setPack(next)
      })
      .catch(() => {
        if (active) setMessage('Proof Pack is unavailable in this build.')
      })
    return () => {
      active = false
    }
  }, [open])

  async function refresh() {
    try {
      setPack(await loadProofPack())
    } catch {
      setMessage('Proof Pack is unavailable in this build.')
    }
  }

  async function importWeb() {
    setBusy('web')
    setMessage(null)
    try {
      const response = await authorizedFetch('/api/proof-pack/import/web', {
        method: 'POST',
      })
      if (!response.ok) throw new Error('Import failed')
      await refresh()
      setMessage('Portfolio and GitHub checked. Review the pending facts below.')
    } catch {
      setMessage('Web import failed safely; curated facts remain active.')
    } finally {
      setBusy(null)
    }
  }

  async function importResume(file: File) {
    setBusy('resume')
    setMessage(null)
    const form = new FormData()
    form.set('resume', file)
    try {
      const response = await authorizedFetch('/api/proof-pack/import/resume', {
        method: 'POST',
        body: form,
      })
      if (!response.ok) throw new Error('Import failed')
      await refresh()
      setMessage('Resume extracted. The raw PDF was not retained.')
    } catch {
      setMessage('Resume rejected or unreadable. No raw file was stored.')
    } finally {
      setBusy(null)
      if (resumeInput.current !== null) resumeInput.current.value = ''
    }
  }

  async function review(id: string, state: ReviewState) {
    setBusy(id)
    const response = await authorizedFetch(
      `/api/proof-pack/facts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state }),
      },
    )
    if (response.ok) await refresh()
    setBusy(null)
  }

  const pending = pack?.facts.filter((fact) => fact.state === 'pending') ?? []
  const approved = pack?.facts.filter((fact) => fact.state === 'approved') ?? []

  return (
    <aside
      className={`proof-pack-panel${open ? ' is-open' : ''}`}
      aria-hidden={!open}
      aria-labelledby="proof-pack-title"
    >
      <header>
        <div>
          <span>Personal grounding</span>
          <h2 id="proof-pack-title">Proof Pack</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Close Proof Pack">
          Close
        </button>
      </header>

      <div className="proof-pack-actions">
        <button type="button" disabled={busy !== null} onClick={() => void importWeb()}>
          {busy === 'web' ? 'Checking…' : 'Check site + GitHub'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => resumeInput.current?.click()}
        >
          {busy === 'resume' ? 'Extracting…' : 'Add resume PDF'}
        </button>
        <input
          ref={resumeInput}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file !== undefined) void importResume(file)
          }}
        />
      </div>

      <p className="proof-pack-contract">
        Only candidate-approved facts reach the answer model. Built-in facts are
        candidate-curated; imported facts require review and retain source excerpts.
      </p>
      {message !== null && <p className="proof-pack-message">{message}</p>}

      <div className="proof-pack-list">
        <div className="proof-pack-section-heading">
          <h3>Needs review</h3>
          <span>{pending.length}</span>
        </div>
        {pending.length === 0 && (
          <p className="proof-pack-empty">No pending facts. Import a source or keep the curated pack.</p>
        )}
        {pending.map((fact) => (
          <FactReview
            key={fact.id}
            fact={fact}
            busy={busy === fact.id}
            onReview={review}
          />
        ))}

        <div className="proof-pack-section-heading approved">
          <h3>Approved</h3>
          <span>{approved.length}</span>
        </div>
        {approved.map((fact) => (
          <details className="approved-fact" key={fact.id}>
            <summary>{fact.conciseClaim}</summary>
            <p>{fact.exactExcerpt}</p>
            <button
              type="button"
              disabled={busy === fact.id}
              onClick={() => void review(fact.id, 'rejected')}
            >
              Remove from answers
            </button>
          </details>
        ))}
      </div>
    </aside>
  )
}

async function loadProofPack(): Promise<ProofPack> {
  const response = await authorizedFetch('/api/proof-pack', { cache: 'no-store' })
  if (!response.ok) throw new Error('Proof Pack unavailable')
  return (await response.json()) as ProofPack
}

function FactReview({
  fact,
  busy,
  onReview,
}: {
  readonly fact: ProofFact
  readonly busy: boolean
  readonly onReview: (id: string, state: ReviewState) => Promise<void>
}) {
  return (
    <article className="fact-review">
      <div className="fact-review-meta">
        <span>{Math.round(fact.confidence * 100)}% candidate</span>
        <span>
          {fact.sourceUrl === null
            ? `Resume · page ${fact.resumePage ?? '?'}`
            : new URL(fact.sourceUrl).hostname}
        </span>
      </div>
      <h4>{fact.conciseClaim}</h4>
      <details>
        <summary>Exact evidence</summary>
        <p>{fact.exactExcerpt}</p>
      </details>
      <div className="fact-review-actions">
        <button
          type="button"
          disabled={busy}
          onClick={() => void onReview(fact.id, 'approved')}
        >
          Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onReview(fact.id, 'rejected')}
        >
          Reject
        </button>
      </div>
    </article>
  )
}
