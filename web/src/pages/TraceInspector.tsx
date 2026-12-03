import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ApiError, errorMessage, getDemoTraces, getTrace, postTrace, type DemoTrace, type Trace } from '../api'
import { ScoreGauge } from '../components/ScoreGauge'
import { Button, CategoryChips, EmptyState, ErrorState, LoadingState, Panel, TextArea, VerdictBadge } from '../components/ui'
import { useCaseRoute } from '../lib/caseRoute'
import { formatScore, formatWhen, parseRouteId } from '../lib/format'
import { INCIDENT_RISK, isIncident } from '../lib/risk'
import { draftFromDemo, parseTraceJson, type SubmittedTrace } from '../lib/traceInput'
import { useAsync } from '../lib/useAsync'

type TraceView =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; title: string; message: string; field?: boolean; retry?: () => void }
  | { status: 'ready'; trace: Trace; submitted: SubmittedTrace | null }

const PLAYBACK_MS = 900
const demoFlights = new Map<string, Promise<Trace>>()

function inspectDemo(submission: SubmittedTrace): Promise<Trace> {
  const existing = demoFlights.get(submission.body)
  if (existing) return existing
  const flight = postTrace(submission.body)
  demoFlights.set(submission.body, flight)
  const clear = () => demoFlights.delete(submission.body)
  flight.then(clear, clear)
  return flight
}

export function TraceInspectorPage() {
  const route = useCaseRoute()
  return <TraceCase key={route.key} route={route} />
}

function TraceCase({ route }: { route: ReturnType<typeof useCaseRoute> }) {
  const { params, showSavedCase } = route
  const routeId = parseRouteId(params.get('id'))
  const demoKey = routeId === null ? params.get('demo') : null
  const demos = useAsync(getDemoTraces)
  const demo = demoKey ? demos.data?.find((item) => item.trace_id === demoKey) : undefined
  const [raw, setRaw] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [view, setView] = useState<TraceView>({ status: 'idle' })
  const [entry] = useState(params.toString())
  const ticket = useRef(0)
  const busy = useRef(false)

  useLayoutEffect(() => () => {
    ticket.current += 1
    busy.current = false
  }, [])

  const run = useCallback(async function openTrace(
    load: () => Promise<Trace>,
    submitted: SubmittedTrace | null,
  ) {
    if (busy.current) return
    busy.current = true
    const current = ++ticket.current
    setView({ status: 'loading' })
    try {
      const trace = await load()
      if (ticket.current !== current) return
      setView({ status: 'ready', trace, submitted })
      if (submitted) showSavedCase(trace.id)
    } catch (error) {
      if (ticket.current !== current) return
      const field = Boolean(submitted && error instanceof ApiError && error.status === 422)
      setView({
        status: 'error',
        title: field ? 'Check the trace JSON' : 'Request failed',
        message: errorMessage(error),
        field,
        retry: field ? undefined : () => void openTrace(load, submitted),
      })
    } finally {
      if (ticket.current === current) busy.current = false
    }
  }, [showSavedCase])

  const inspect = useCallback((source: string, demoId: string | null = null) => {
    if (busy.current) return
    const parsed = parseTraceJson(source)
    if (!parsed.ok) {
      setView({ status: 'error', title: 'Cannot read that trace', message: parsed.error, field: true })
      return
    }
    const { submission } = parsed
    setSelected(demoId)
    void run(() => demoId === null ? postTrace(submission.body) : inspectDemo(submission), submission)
  }, [run])

  const pickDemo = useCallback((item: DemoTrace) => {
    if (busy.current) return
    const draft = draftFromDemo(item)
    setRaw(draft)
    inspect(draft, item.trace_id)
  }, [inspect])

  useEffect(() => {
    if (params.toString() !== entry) return
    if (routeId && routeId !== 'invalid') void run(() => getTrace(routeId), null)
    else if (demo) pickDemo(demo)
  }, [demo, entry, params, pickDemo, routeId, run])

  const loading = view.status === 'loading'
  const fieldError = view.status === 'error' && view.field
  const editor = (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
      <Panel title="Demo traces">
        <p className="mb-3 text-xs text-muted">Choosing a demo fills the editor and runs the inspection.</p>
        {demos.loading && !demos.data ? <LoadingState label="Loading demo traces…" /> : null}
        {demos.error ? <ErrorState title="Demo traces unavailable" message={demos.error} onRetry={demos.reload} /> : null}
        {demos.data?.length === 0 ? (
          <EmptyState title="No demo traces" body="The demo trace list is empty." />
        ) : null}
        {demos.data?.length ? (
          <ul className="max-h-80 space-y-2 overflow-auto p-1">
            {demos.data.map((item) => (
              <li key={item.trace_id}>
                <button
                  type="button"
                  aria-pressed={selected === item.trace_id}
                  disabled={loading}
                  onClick={() => pickDemo(item)}
                  className="w-full border border-line px-3 py-2 text-left hover:border-fg aria-pressed:border-fg aria-pressed:font-semibold disabled:text-muted"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs">{item.title ?? item.trace_id}</span>
                    <span className="shrink-0 border border-line px-2 py-0.5 text-[11px] text-muted">{item.label}</span>
                  </span>
                  <span className="mt-1 block text-xs text-muted">
                    {item.steps.length} steps{item.title ? ` · ${item.trace_id}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>

      <form onSubmit={(event) => {
        event.preventDefault()
        inspect(raw)
      }}>
        <Panel title="Trace JSON">
          <label htmlFor="trace-json" className="sr-only">Trace JSON</label>
          <p id="trace-format" className="mb-2 text-xs text-muted">Trace object or POST body with a trace field</p>
          <TextArea
            id="trace-json"
            rows={view.status === 'ready' ? 8 : 14}
            value={raw}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder='{"trace_id":"…","steps":[{"tool":"search","args":{},"result":"…"}]}'
            aria-invalid={fieldError || undefined}
            aria-describedby={fieldError ? 'trace-format trace-error' : 'trace-format'}
            onChange={(event) => {
              setSelected(null)
              setRaw(event.target.value)
              if (fieldError) setView({ status: 'idle' })
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                inspect(raw)
              }
            }}
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <p className="text-xs text-muted">Ctrl+Enter inspects.</p>
            <Button type="submit" disabled={loading}>Inspect trace</Button>
          </div>
        </Panel>
      </form>
    </div>
  )

  return (
    <div className="space-y-6">
      {view.status === 'ready' ? <Theater key={view.trace.id} trace={view.trace} submitted={view.submitted} /> : null}
      {editor}
      {view.status === 'error' ? (
        <ErrorState id={fieldError ? 'trace-error' : undefined} title={view.title} message={view.message} onRetry={view.retry} />
      ) : null}
      {loading ? <LoadingState label="Opening trace…" /> : null}
      {view.status === 'idle' && routeId === 'invalid' ? (
        <ErrorState title="Cannot open that trace" message="Enter a signed 64-bit integer as the trace ID." />
      ) : null}
      {view.status === 'idle' && (demoKey === '' || (demoKey && demos.data && !demo)) ? (
        <ErrorState title="Demo not found" message={demoKey ? `No demo trace with ID ${demoKey}.` : 'The demo ID is empty.'} />
      ) : null}
      {view.status === 'idle' && demoKey && !demos.error && demos.loading ? <LoadingState label="Finding demo trace…" /> : null}
      {view.status === 'idle' && routeId === null && demoKey === null ? (
        <EmptyState title="No trace open" body="Pick a demo trace or paste JSON to open it." />
      ) : null}
    </div>
  )
}

function Theater({ trace, submitted }: { trace: Trace; submitted: SubmittedTrace | null }) {
  const steps = trace.steps
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<1 | 2>(1)
  const [held, setHeld] = useState(false)
  const [pulse, setPulse] = useState(0)
  const pausedOnce = useRef(false)
  const stage = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLHeadingElement>(null)
  const current = steps[position]
  const firstRiskyFrame = steps.findIndex((step) => isIncident(step.risk))
  const lastFrame = steps.length - 1
  const singleFrame = steps.length === 1
  const canPlay = !singleFrame || (firstRiskyFrame === 0 && !held)

  useEffect(() => {
    (stage.current ?? header.current)?.focus()
  }, [])

  const playFrame = useCallback((next: number) => {
    setPosition(next)
    if (isIncident(steps[next].risk)) setPulse((value) => value + 1)
    if (next === firstRiskyFrame && !pausedOnce.current) {
      pausedOnce.current = true
      setHeld(true)
      setPlaying(false)
      return
    }
    setHeld(false)
    setPlaying(next < lastFrame)
  }, [firstRiskyFrame, lastFrame, steps])

  useEffect(() => {
    if (!playing || position >= lastFrame) return
    const timer = window.setTimeout(() => playFrame(position + 1), PLAYBACK_MS / speed)
    return () => window.clearTimeout(timer)
  }, [lastFrame, playing, playFrame, position, speed])

  function jump(next: number) {
    const frame = Math.max(0, Math.min(lastFrame, next))
    if (frame <= firstRiskyFrame) pausedOnce.current = false
    setPlaying(false)
    setHeld(false)
    setPulse(0)
    setPosition(frame)
  }

  function togglePlayback() {
    if (!current || !canPlay) return
    if (playing) {
      setPlaying(false)
    } else if (held) {
      setHeld(false)
      setPlaying(position < lastFrame)
    } else if (position === lastFrame && !singleFrame) {
      pausedOnce.current = false
      playFrame(0)
    } else {
      playFrame(position)
    }
  }

  function onStageKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key === ' ') {
      if (!canPlay) return
      event.preventDefault()
      togglePlayback()
    } else if (!singleFrame && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault()
      jump(position + (event.key === 'ArrowRight' ? 1 : -1))
    }
  }

  const submittedFrames = submitted ? steps.map((step) => {
    const draft = submitted.steps[step.index]
    return draft?.tool === step.tool ? draft : undefined
  }) : []
  const submittedHere = submittedFrames[position]
  const maxRisk = current ? steps.slice(0, position + 1).reduce((max, step) => Math.max(max, step.risk), current.risk) : null
  const incident = Boolean(current && isIncident(current.risk))

  return (
    <section className="space-y-4" aria-labelledby="trace-title">
      <header className="flex flex-wrap items-center justify-between gap-4 border border-line bg-card px-4 py-3">
        <div className="min-w-0">
          <h2 id="trace-title" ref={header} tabIndex={-1} className="break-words font-mono text-sm font-semibold">{trace.trace_id}</h2>
          <p className="mt-1 font-mono text-[11px] text-muted">
            #{trace.id} · {formatWhen(trace.created_at)} · {submitted ? 'Just inspected' : 'Stored analysis'}
          </p>
          <div className="mt-2"><CategoryChips categories={trace.categories} /></div>
        </div>
        <div className="flex items-center gap-3">
          <ScoreGauge score={trace.score} flagged={trace.flagged} size="sm" />
          <div className="space-y-1">
            <p className="text-xs text-muted">Whole trace</p>
            <VerdictBadge flagged={trace.flagged} />
          </div>
        </div>
      </header>

      {submittedFrames.some(Boolean) ? (
        <section className="border border-line px-4 py-3" aria-labelledby="submitted-arguments">
          <h3 id="submitted-arguments" className="text-sm font-semibold">Submitted arguments by frame</h3>
          <ol className="mt-2 flex gap-2 overflow-x-auto p-1">
            {submittedFrames.map((draft, frame) => {
              if (!draft) return null
              const keys = draft.argumentKeys.map((key) => JSON.stringify(key)).join(', ')
              return (
                <li key={frame} className="shrink-0">
                  <button
                    type="button"
                    aria-current={frame === position ? 'step' : undefined}
                    onClick={() => jump(frame)}
                    className="border border-line px-2 py-1.5 text-left hover:border-fg aria-[current=step]:border-fg"
                  >
                    <span className="block text-xs text-muted">Frame {frame + 1} · {draft.tool}</span>
                    <span className="block max-w-56 truncate font-mono text-xs" title={keys || undefined}>
                      {keys || 'Empty arguments'}
                    </span>
                  </button>
                </li>
              )
            })}
          </ol>
        </section>
      ) : null}

      {current ? (
        <>
          <div className="flex flex-col gap-3 sm:flex-row">
            <ol className="flex gap-2 overflow-x-auto p-1 sm:w-40 sm:shrink-0 sm:flex-col sm:overflow-visible" aria-label="Frames">
              {steps.map((step, frame) => (
                <li key={frame} className="shrink-0 sm:min-w-0">
                  <button
                    type="button"
                    aria-current={frame === position ? 'step' : undefined}
                    onClick={() => jump(frame)}
                    className="w-full border border-line px-2 py-1.5 text-left hover:border-fg aria-[current=step]:border-fg aria-[current=step]:font-semibold"
                  >
                    <span className="block font-mono text-[11px] text-muted">Frame {frame + 1}</span>
                    <span className="block break-words text-sm">{step.tool}</span>
                    <span className={`block font-mono text-[11px] ${frame <= position && isIncident(step.risk) ? 'font-semibold' : 'text-muted'}`}>
                      {frame > position ? 'Upcoming' : `Risk ${formatScore(step.risk)}`}
                    </span>
                  </button>
                </li>
              ))}
            </ol>

            <div
              ref={stage}
              tabIndex={0}
              role="group"
              aria-label={`Replay stage, frame ${position + 1} of ${steps.length}, ${current.tool}`}
              aria-describedby="replay-shortcuts"
              onKeyDown={onStageKey}
              className={`relative min-w-0 flex-1 border px-4 py-4 sm:px-6 ${incident ? 'border-fg border-l-4' : 'border-line'}`}
            >
              {pulse > 0 ? <span key={pulse} className="stage-pulse pointer-events-none absolute inset-0" aria-hidden="true" /> : null}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] text-muted">Frame {position + 1} / {steps.length} · index {current.index}</p>
                  <h3 className="mt-1 break-words text-3xl font-semibold tracking-tight">{current.tool}</h3>
                </div>
                <p className="font-mono text-sm tabular-nums">Frame risk {formatScore(current.risk)}</p>
              </div>

              {submittedHere ? (
                <div className="mt-4 grid gap-3 lg:grid-cols-2">
                  <div className="min-w-0">
                    <h4 className="text-xs font-medium text-muted">Submitted arguments</h4>
                    <pre tabIndex={0} aria-label="Submitted arguments" className="mt-2 max-h-52 overflow-auto border border-line p-3 font-mono text-xs">
                      {submittedHere.args}
                    </pre>
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-xs font-medium text-muted">Submitted result</h4>
                    <pre tabIndex={0} aria-label="Submitted result" className="mt-2 max-h-52 overflow-auto border border-line p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {submittedHere.result}
                    </pre>
                  </div>
                </div>
              ) : (
                <p className="mt-4 text-sm text-muted">
                  {submitted ? 'No matching submission step is available for this frame.' : 'The stored-analysis response includes tool names, risk, and signals. Reinspect the original JSON to view its arguments and results.'}
                </p>
              )}

              <div className="mt-4">
                <h4 className="mb-2 text-xs font-medium text-muted">Reported frame signals</h4>
                {current.signals.length ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {current.signals.map((signal, index) => (
                      <li key={index} className="min-w-0 border border-line px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere]">{signal}</li>
                    ))}
                  </ul>
                ) : <p className="text-xs text-muted">No frame signals returned.</p>}
              </div>
              {incident ? (
                <div className="emphasis-box mt-4 border px-4 py-3" role="status">
                  <p className="text-sm font-semibold">Frame meets the {INCIDENT_RISK} playback threshold</p>
                  {held ? <p className="mt-1 text-xs">Playback paused at the first frame that meets the threshold.</p> : null}
                </div>
              ) : null}
            </div>
          </div>

          {maxRisk !== null ? (
            <div className="space-y-3 border border-line px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="ghost" onClick={() => jump(position - 1)} disabled={position === 0}>Back</Button>
                <Button onClick={togglePlayback} disabled={!canPlay}>
                  {playing ? 'Pause' : held && !singleFrame ? 'Resume' : 'Play'}
                </Button>
                <Button variant="ghost" onClick={() => jump(position + 1)} disabled={position === lastFrame}>Forward</Button>
                <label className="sr-only" htmlFor="trace-scrubber">Trace position</label>
                <input
                  id="trace-scrubber"
                  type="range"
                  min={0}
                  max={lastFrame}
                  value={position}
                  disabled={singleFrame}
                  aria-valuetext={`Frame ${position + 1} of ${steps.length}, ${current.tool}`}
                  onChange={(event) => jump(Number(event.target.value))}
                  className="mx-1 min-w-32 flex-1"
                />
                <div className="flex border border-line" role="group" aria-label="Playback speed">
                  {([1, 2] as const).map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      aria-pressed={speed === rate}
                      onClick={() => setSpeed(rate)}
                      className="px-2 py-1 font-mono text-xs hover:underline focus-visible:-outline-offset-2 aria-pressed:bg-fg aria-pressed:text-ink aria-pressed:focus-visible:outline-ink"
                    >
                      {rate}x
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted">
                  <span>Maximum risk through selected frame</span>
                  <span className="font-mono">{formatScore(maxRisk)}</span>
                </div>
                <div className="mt-1 h-2 border border-line" role="meter" aria-valuemin={0} aria-valuemax={1}
                  aria-valuenow={maxRisk} aria-label="Maximum risk through selected frame">
                  <div className="h-full bg-fg" style={{ width: `${maxRisk * 100}%` }} />
                </div>
              </div>
              <p id="replay-shortcuts" className="text-xs text-muted">
                {singleFrame ? 'This trace has one frame.' : 'With the stage focused, Space plays or pauses and the arrow keys step through frames.'}
              </p>
            </div>
          ) : null}
        </>
      ) : <EmptyState title="Trace has no frames" body="The analysis returned an empty step list." />}

      <p className="font-mono text-xs break-words text-muted">
        {trace.signals.length ? `Whole-trace signals · ${trace.signals.join(' · ')}` : 'No whole-trace signals returned.'}
      </p>
    </section>
  )
}
