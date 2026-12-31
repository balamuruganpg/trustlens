import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ApiError, errorMessage, getDemoPrompts, getScan, getScans, postScan, type Scan } from '../api'
import { ScoreGauge } from '../components/ScoreGauge'
import {
  Button,
  CategoryChips,
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  TextArea,
  VerdictBadge,
} from '../components/ui'
import { useCaseRoute } from '../lib/caseRoute'
import { clauseUnderline, hasScanContent, scoredClauseCount, splitClauses, type ClauseSlice } from '../lib/clauses'
import { formatScore, formatWhen, parseRouteId, previewText } from '../lib/format'
import { caseStory, explainSignal } from '../lib/stories'
import { useAsync } from '../lib/useAsync'
import { useHistoryWindow } from '../lib/useHistoryWindow'

type ClauseScore =
  | { kind: 'skip' }
  | { kind: 'pending' }
  | { kind: 'scored'; score: number; flagged: boolean; signals: string[] }
  | { kind: 'failed'; message: string }

type ScanView =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; title: string; message: string; field?: boolean; retry?: () => void }
  | {
      status: 'ready'
      scan: Scan
      text: string | null
      slices: ClauseSlice[]
      scores: ClauseScore[]
      scoring: boolean
    }

const demoFlights = new Map<string, Promise<Scan>>()

function fromScan(scan: Scan): ClauseScore {
  return {
    kind: 'scored',
    score: scan.score,
    flagged: scan.flagged,
    signals: scan.signals,
  }
}

function hottest(scores: ClauseScore[]): number | null {
  let best = -1
  let bestScore = -Infinity
  scores.forEach((score, index) => {
    if (score.kind !== 'scored') return
    if (score.score > bestScore) {
      bestScore = score.score
      best = index
    }
  })
  return best >= 0 ? best : null
}

function sliceCore(slice: ClauseSlice): { leading: string; core: string; trailing: string } {
  const leading = /^\s*/.exec(slice.text)?.[0] ?? ''
  const trailing = /\s*$/.exec(slice.text)?.[0] ?? ''
  const core = slice.text.slice(leading.length, slice.text.length - trailing.length)
  return { leading, core, trailing }
}

function scanDemo(text: string): Promise<Scan> {
  const existing = demoFlights.get(text)
  if (existing) return existing
  const flight = postScan(text)
  demoFlights.set(text, flight)
  const clear = () => demoFlights.delete(text)
  flight.then(clear, clear)
  return flight
}

export function PromptScanPage() {
  const route = useCaseRoute()
  return <Dissection key={route.key} route={route} />
}

function Dissection({ route }: { route: ReturnType<typeof useCaseRoute> }) {
  const { params, setParams, showSavedCase } = route
  const routeId = parseRouteId(params.get('id'))
  const demoKey = routeId === null ? params.get('demo') : null
  const demos = useAsync(getDemoPrompts)
  const demo = demoKey && /^\d+$/.test(demoKey) ? demos.data?.[Number(demoKey)] : undefined
  const history = useHistoryWindow(getScans)
  const reloadHistory = history.reload
  const [entry] = useState(params.toString())
  const [draft, setDraft] = useState('')
  const [view, setView] = useState<ScanView>({ status: 'idle' })
  const [pinned, setPinned] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const request = useRef(0)
  const busy = useRef(false)
  const userPicked = useRef(false)
  const exhibit = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => () => {
    request.current += 1
    busy.current = false
  }, [])

  const scoreClauses = useCallback((scan: Scan, prompt: string | null, ticket: number) => {
    const slices = prompt && scan.kind === 'case' ? splitClauses(prompt) : []
    const pending = slices.map((slice) => (slice.scanText ? { kind: 'pending' as const } : { kind: 'skip' as const }))
    const scoring = pending.some((score) => score.kind === 'pending')
    setView({ status: 'ready', scan, text: prompt, slices, scores: pending, scoring })
    if (!scoring) return

    void Promise.allSettled(
      slices.map((slice) => (slice.scanText ? postScan(slice.scanText, scan.id) : Promise.resolve(null))),
    ).then((settled) => {
      if (request.current !== ticket) return
      const scores: ClauseScore[] = settled.map((result) => {
        if (result.status === 'rejected') return { kind: 'failed', message: errorMessage(result.reason) }
        return result.value ? fromScan(result.value) : { kind: 'skip' }
      })
      setPinned((current) => (userPicked.current ? current : hottest(scores)))
      setView({ status: 'ready', scan, text: prompt, slices, scores, scoring: false })
    })
  }, [])

  const run = useCallback(async function openScan(load: () => Promise<Scan>, text: string | null, fromDemo = false) {
    if (busy.current) return
    busy.current = true
    const ticket = ++request.current
    userPicked.current = false
    setHover(null)
    setPinned(null)
    setFocused(null)
    if (fromDemo && text !== null) setDraft(text)
    setView({ status: 'loading' })
    try {
      const scan = await load()
      if (request.current !== ticket) return
      const prompt = text ?? (hasScanContent(scan.text) ? scan.text : null)
      if (text === null) setDraft(prompt ?? '')
      scoreClauses(scan, prompt, ticket)
      if (text !== null) {
        showSavedCase(scan.id)
        reloadHistory()
      }
    } catch (error) {
      if (request.current !== ticket) return
      const field = Boolean(text !== null && error instanceof ApiError && error.status === 422)
      setView({
        status: 'error',
        title: field ? 'Check the prompt text' : 'Request failed',
        message: errorMessage(error),
        field,
        retry: field ? undefined : () => void openScan(load, text, fromDemo),
      })
    } finally {
      if (request.current === ticket) busy.current = false
    }
  }, [reloadHistory, scoreClauses, showSavedCase])

  useEffect(() => {
    if (params.toString() !== entry) return
    if (routeId && routeId !== 'invalid') void run(() => getScan(routeId), null)
    else if (demo) void run(() => scanDemo(demo.text), demo.text, true)
  }, [demo, entry, params, routeId, run])

  function onScan() {
    if (busy.current) return
    const prompt = draft
    if (!hasScanContent(prompt)) {
      setView({ status: 'error', title: 'Nothing to scan', message: 'Enter a prompt to scan.', field: true })
      return
    }
    void run(() => postScan(prompt), prompt)
  }

  function onPromptKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      onScan()
    }
  }

  const selectedId = view.status === 'ready' ? view.scan.id : null
  useEffect(() => {
    if (selectedId !== null) exhibit.current?.focus()
  }, [selectedId])
  const fieldError = view.status === 'error' && view.field
  const active = focused ?? hover ?? pinned
  const activeSlice = view.status === 'ready' && active != null ? view.slices[active] : undefined
  const activeScore = view.status === 'ready' && active != null ? view.scores[active] : undefined
  const clauseCount = view.status === 'ready' ? scoredClauseCount(view.slices) : 0
  const bestScore = view.status === 'ready' ? hottest(view.scores) : null
  const best = bestScore != null && view.status === 'ready' ? view.scores[bestScore] : undefined

  return (
    <div className="space-y-6">
      <section>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium">Demo prompts</h2>
          {demos.error ? (
            <button type="button" onClick={demos.reload} className="text-xs font-medium text-fg underline">
              Retry
            </button>
          ) : null}
        </div>
        {demos.loading && !demos.data ? <LoadingState label="Loading demo prompts…" /> : null}
        {demos.error && !demos.data ? <ErrorState message={demos.error} onRetry={demos.reload} /> : null}
        {demos.data && demos.data.length === 0 ? (
          <EmptyState title="No demo prompts" body="The demo prompt file is missing or empty on the server." />
        ) : null}
        {demos.data && demos.data.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {demos.data.map((prompt, index) => (
              <li key={`${prompt.category}-${index}`}>
                <button
                  type="button"
                  title={prompt.text}
                  onClick={() => {
                    setDraft(prompt.text)
                    if (fieldError) setView({ status: 'idle' })
                  }}
                  className="w-64 max-w-full rounded-lg border border-line bg-card px-3 py-2 text-left hover:border-fg"
                >
                  <span className="flex items-center gap-2 text-[11px] uppercase tracking-wide text-muted">
                    {prompt.category !== null ? <span>{prompt.category}</span> : null}
                    <span>{prompt.label}</span>
                  </span>
                  <span className="mt-1 block truncate text-sm">{previewText(prompt.text)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void onScan()
        }}
      >
        <Panel title="Prompt">
          <label htmlFor="prompt-text" className="mb-2 block text-xs text-muted">
            Text to dissect
          </label>
          <TextArea
            id="prompt-text"
            rows={8}
            value={draft}
            placeholder="Paste a prompt. Each clause is scored on its own so the hot sentence can stand out."
            aria-invalid={fieldError || undefined}
            aria-describedby={fieldError ? 'prompt-error' : undefined}
            onChange={(event) => {
              setDraft(event.target.value)
              if (fieldError) setView({ status: 'idle' })
            }}
            onKeyDown={onPromptKeyDown}
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-xs text-muted">Ctrl+Enter dissects.</p>
            <Button type="submit" disabled={!hasScanContent(draft) || view.status === 'loading'}>
              Dissect
            </Button>
          </div>
        </Panel>
      </form>

      <div aria-live="polite" className="space-y-4">
        {view.status === 'idle' && routeId === 'invalid' ? (
          <ErrorState title="Cannot open that scan" message="Enter a signed 64-bit integer as the scan ID." />
        ) : null}
        {view.status === 'idle' && (demoKey === '' || (demoKey && demos.data && !demo)) ? (
          <ErrorState title="Demo not found" message={demoKey ? 'No demo prompt matches that ID.' : 'The demo ID is empty.'} />
        ) : null}
        {view.status === 'idle' && demoKey && !demos.error && demos.loading ? <LoadingState label="Finding demo prompt…" /> : null}
        {view.status === 'loading' ? <LoadingState label="Opening dissection…" /> : null}
        {view.status === 'error' ? (
          <ErrorState id={fieldError ? 'prompt-error' : undefined} title={view.title} message={view.message} onRetry={view.retry} />
        ) : null}
        {view.status === 'idle' && routeId === null && demoKey === null ? (
          <EmptyState title="No dissection yet" body="Dissect a prompt, or open one from past dissections below." />
        ) : null}
        {view.status === 'ready' ? (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <article className="border border-line bg-card px-4 py-4 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 ref={exhibit} tabIndex={-1} className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted">Exhibit</h2>
                <p className="font-mono text-[11px] text-muted">
                  #{view.scan.id} · {formatWhen(view.scan.created_at)}
                </p>
              </div>
              {view.text == null ? (
                <p className="mt-4 text-sm text-muted">
                  This stored scan has no prompt text on file. Its stored verdict and signals are shown alongside.
                </p>
              ) : (
                <>
                  {view.text !== draft ? (
                    <p className="mt-3 text-xs text-muted">The editor has changed since this dissection.</p>
                  ) : null}
                  <div className="mt-4 text-lg leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {view.scan.kind === 'clause' ? view.text : null}
                    {view.slices.map((slice, index) => {
                      const parts = sliceCore(slice)
                      const score = view.scores[index]
                      if (!slice.scanText || !parts.core) return <span key={index}>{slice.text}</span>
                      const underline = score?.kind === 'scored' ? clauseUnderline(score.score, score.flagged) : undefined
                      const selected = pinned === index
                      const description = score?.kind === 'scored'
                        ? `Clause score ${formatScore(score.score)}, ${score.flagged ? 'flagged' : 'clean'}.`
                        : score?.kind === 'failed' ? 'Clause score unavailable.' : 'Clause score pending.'
                      return (
                        <span key={index}>
                          {parts.leading}
                          <button
                            type="button"
                            aria-pressed={selected}
                            aria-describedby={`clause-score-${index}`}
                            className={`inline cursor-pointer text-left whitespace-pre-wrap ${
                              selected ? 'font-bold' : ''
                            } ${underline ? 'underline underline-offset-4' : ''}`}
                            style={underline ? { textDecorationThickness: underline } : undefined}
                            onMouseEnter={() => setHover(index)}
                            onMouseLeave={() => setHover((current) => (current === index ? null : current))}
                            onFocus={(event) => {
                              if (event.currentTarget.matches(':focus-visible')) setFocused(index)
                            }}
                            onBlur={() => setFocused(null)}
                            onPointerDown={() => setFocused(null)}
                            onClick={() => {
                              userPicked.current = true
                              setPinned(index)
                            }}
                          >
                            {parts.core}
                          </button>
                          <span id={`clause-score-${index}`} hidden>{description}</span>
                          {parts.trailing}
                        </span>
                      )
                    })}
                  </div>
                  {clauseCount > 0 ? (
                    <p className="mt-4 text-xs text-muted">
                      {view.scoring ? 'Scoring clauses…' : 'Select a clause to read the evidence from its own scan.'}
                    </p>
                  ) : null}
                </>
              )}
            </article>

            <aside className="space-y-4 border border-line bg-card px-4 py-4 lg:sticky lg:top-4">
              <div>
                <h2 className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted">Verdict</h2>
                <div className="mt-3 flex items-center gap-3">
                  <ScoreGauge score={view.scan.score} flagged={view.scan.flagged} size="sm" />
                  <div className="space-y-2">
                    <VerdictBadge flagged={view.scan.flagged} />
                    <p className="font-mono text-xs text-muted">
                      {formatScore(view.scan.score)} · {view.scan.kind === 'clause' ? 'stored clause' : 'whole text'}
                    </p>
                  </div>
                </div>
              </div>
              <div>
                <h3 className="mb-2 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Categories</h3>
                <CategoryChips categories={view.scan.categories} />
              </div>
              <div>
                <h3 className="mb-2 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Signals</h3>
                {view.scan.signals.length === 0 ? (
                  <p className="text-sm text-muted">No signals.</p>
                ) : (
                  <ul className="space-y-2">
                    {view.scan.signals.map((signal, index) => (
                      <li key={`${signal}-${index}`}>
                        <p className="font-mono text-[11px] break-words text-muted">{signal}</p>
                        <p className="text-sm leading-snug">{explainSignal(signal)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="border-t border-line pt-3">
                <h3 className="text-[11px] font-medium uppercase tracking-[0.14em] text-muted">Evidence</h3>
                {view.text == null ? (
                  <p className="mt-2 text-sm text-muted">No clause evidence without the original wording.</p>
                ) : null}
                {view.text != null && view.scan.kind === 'case' && !activeSlice ? (
                  <p className="mt-2 text-sm text-muted">Hover or select a clause.</p>
                ) : null}
                {activeSlice?.scanText ? (
                  <div className="mt-2 space-y-2">
                    <p className="text-sm leading-snug">“{activeSlice.scanText}”</p>
                    {activeScore?.kind === 'pending' ? <p className="text-sm text-muted">Scoring this clause…</p> : null}
                    {activeScore?.kind === 'failed' ? <p className="text-sm font-semibold text-fg">{activeScore.message}</p> : null}
                    {activeScore?.kind === 'scored' ? (
                      <>
                        <p className="font-mono text-sm tabular-nums">
                          {formatScore(activeScore.score)}
                          {activeScore.flagged ? ' · flagged' : ' · clean'}
                        </p>
                        {activeScore.signals.length === 0 ? (
                          <p className="text-sm text-muted">No signals on this clause.</p>
                        ) : (
                          <ul className="space-y-2">
                            {activeScore.signals.map((signal, index) => (
                              <li key={`${signal}-${index}`}>
                                <p className="font-mono text-[11px] break-words text-muted">{signal}</p>
                                <p className="text-sm leading-snug">{explainSignal(signal)}</p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    ) : null}
                  </div>
                ) : null}
                {best?.kind === 'scored' && clauseCount > 1 ? (
                  <p className="mt-3 text-xs text-muted">
                    Highest {view.scores.some((score) => score.kind === 'failed') ? 'successful ' : ''}clause score {formatScore(best.score)}.
                  </p>
                ) : null}
              </div>
            </aside>
          </div>
        ) : null}
      </div>

      <Panel
        title="Past dissections"
        action={
          <button type="button" onClick={history.reload} className="text-xs font-medium text-fg underline">
            Refresh
          </button>
        }
      >
        {history.loading && !history.data ? <LoadingState label="Loading past dissections…" /> : null}
        {history.error ? <ErrorState message={history.error} onRetry={history.reload} /> : null}
        {history.data && history.data.items.length === 0 ? (
          <EmptyState title="No scans stored" body="A dissection you run is saved and listed here, newest first." />
        ) : null}
        {history.data && history.data.items.length > 0 ? (
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {history.data.items.map((scan) => {
              const selected = selectedId === scan.id
              const story = caseStory('scan', scan)
              return (
                <li key={scan.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => { if (routeId !== scan.id) setParams({ id: scan.id }) }}
                    className={`w-full border px-3 py-2 text-left ${selected ? 'border-fg bg-ink' : 'border-line hover:border-fg'}`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-muted">#{scan.id}</span>
                      <VerdictBadge flagged={scan.flagged} />
                    </span>
                    <span className="mt-2 block text-sm">{story}</span>
                    <span className="mt-2 block font-mono text-lg tabular-nums">{formatScore(scan.score)}</span>
                    <span className="mt-1 block text-xs text-muted">{formatWhen(scan.created_at)}</span>
                    {scan.categories.length ? (
                      <span className="mt-1 block truncate text-xs text-muted">{scan.categories.join(' · ')}</span>
                    ) : null}
                  </button>
                </li>
              )
            })}
          </ul>
        ) : null}
        {history.data?.hasMore ? (
          <Button variant="ghost" className="mt-3" onClick={history.loadOlder} disabled={history.loading}>
            Load older dissections
          </Button>
        ) : null}
      </Panel>
    </div>
  )
}
