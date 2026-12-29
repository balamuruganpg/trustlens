import { useRef, useState, type KeyboardEvent } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  RechartsThemeProvider,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { COMPARE_ALPHA, errorMessage, postCompare, type CompareResult } from '../api'
import { Button, EmptyState, ErrorState, GateBadge, LoadingState, Panel, TextArea } from '../components/ui'
import { chartTheme } from '../lib/chartTheme'
import { EXAMPLE_COMPARISON } from '../lib/exampleComparison'
import { formatCount, formatP, formatScore, formatSigned } from '../lib/format'
import { parseScoreList } from '../lib/scores'

type CompareView =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; title: string; message: string; fields?: ('baseline' | 'candidate')[] }
  | {
      status: 'ready'
      result: CompareResult
      baseline: number[]
      candidate: number[]
      source: 'example' | 'custom'
      baselineRaw: string
      candidateRaw: string
    }

type PairRow = {
  pair: number
  baseline: number
  candidate: number
  diff: number | null
  fill: string
}

const axisTick = { fill: 'var(--muted)', fontSize: 11 }

function diffFill(diff: number): string {
  if (diff < 0) return 'var(--chart-lower)'
  if (diff > 0) return 'var(--chart-1)'
  return 'var(--chart-2)'
}

function pairRows(baseline: number[], candidate: number[]): PairRow[] {
  return baseline.map((base, index) => {
    const next = candidate[index]
    const diff = next - base
    return {
      pair: index + 1,
      baseline: base,
      candidate: next,
      diff: Number.isFinite(diff) ? diff : null,
      fill: diffFill(diff),
    }
  })
}

function diffDomain(rows: PairRow[], mean: number): [number, number] | null {
  let min = Math.min(0, mean)
  let max = Math.max(0, mean)
  for (const { diff } of rows) {
    if (diff === null) return null
    min = Math.min(min, diff)
    max = Math.max(max, diff)
  }
  const span = max - min
  const pad = span === 0 ? 0.05 : span * 0.12
  const low = min - pad
  const high = max + pad
  return Number.isFinite(high - low) ? [low, high] : null
}

function pairDifference(row: PairRow): string {
  if (row.diff !== null) return formatSigned(row.diff)
  return row.candidate > row.baseline ? 'Above finite range' : 'Below finite range'
}

export function ComparePage() {
  const [baselineText, setBaselineText] = useState('')
  const [candidateText, setCandidateText] = useState('')
  const pending = useRef(false)
  const [view, setView] = useState<CompareView>({ status: 'idle' })

  const usingExample = baselineText === EXAMPLE_COMPARISON.baseline && candidateText === EXAMPLE_COMPARISON.candidate

  async function run(baselineRaw: string, candidateRaw: string) {
    if (pending.current) return
    const source = baselineRaw === EXAMPLE_COMPARISON.baseline && candidateRaw === EXAMPLE_COMPARISON.candidate
      ? 'example'
      : 'custom'

    const baseline = parseScoreList(baselineRaw, 'Baseline')
    if (!baseline.ok) {
      setView({ status: 'error', title: 'Check the baseline scores', message: baseline.error, fields: ['baseline'] })
      return
    }
    const candidate = parseScoreList(candidateRaw, 'Candidate')
    if (!candidate.ok) {
      setView({ status: 'error', title: 'Check the candidate scores', message: candidate.error, fields: ['candidate'] })
      return
    }
    if (baseline.values.length < 2 || candidate.values.length < 2) {
      setView({
        status: 'error',
        title: 'Need more scores',
        message: 'Each list needs at least 2 scores.',
        fields: [
          ...(baseline.values.length < 2 ? ['baseline' as const] : []),
          ...(candidate.values.length < 2 ? ['candidate' as const] : []),
        ],
      })
      return
    }
    if (baseline.values.length !== candidate.values.length) {
      setView({
        status: 'error',
        title: 'Lists do not match',
        fields: ['baseline', 'candidate'],
        message: `Baseline has ${baseline.values.length} scores and candidate has ${candidate.values.length}. The two lists need the same length.`,
      })
      return
    }

    pending.current = true
    setView({ status: 'loading' })
    try {
      const result = await postCompare(baseline.values, candidate.values)
      setView({
        status: 'ready',
        result,
        baseline: baseline.values,
        candidate: candidate.values,
        source,
        baselineRaw,
        candidateRaw,
      })
    } catch (err) {
      setView({ status: 'error', title: 'Request failed', message: errorMessage(err) })
    } finally {
      pending.current = false
    }
  }

  function loadExample() {
    if (pending.current) return
    setBaselineText(EXAMPLE_COMPARISON.baseline)
    setCandidateText(EXAMPLE_COMPARISON.candidate)
    void run(EXAMPLE_COMPARISON.baseline, EXAMPLE_COMPARISON.candidate)
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault()
      void run(baselineText, candidateText)
    }
  }

  const rows = view.status === 'ready' ? pairRows(view.baseline, view.candidate) : []
  const domain = view.status === 'ready' ? diffDomain(rows, view.result.mean_diff) : null
  const isEarlierInput = view.status === 'ready' &&
    (view.baselineRaw !== baselineText || view.candidateRaw !== candidateText)
  const invalidBaseline = view.status === 'error' && view.fields?.includes('baseline')
  const invalidCandidate = view.status === 'error' && view.fields?.includes('candidate')

  return (
    <div className="space-y-6">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault()
          void run(baselineText, candidateText)
        }}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Baseline">
            <label htmlFor="baseline-scores" className="sr-only">Baseline scores</label>
            <p id="baseline-format" className="mb-2 text-xs text-muted">Scores separated by commas or newlines</p>
            <TextArea
              id="baseline-scores"
              rows={8}
              value={baselineText}
              spellCheck={false}
              placeholder="0.80, 0.75, 0.90"
              aria-invalid={invalidBaseline || undefined}
              aria-describedby={invalidBaseline ? 'baseline-format compare-error' : 'baseline-format'}
              onChange={(event) => {
                setBaselineText(event.target.value)
                if (view.status === 'error' && view.fields) setView({ status: 'idle' })
              }}
              onKeyDown={onKeyDown}
            />
          </Panel>
          <Panel title="Candidate">
            <label htmlFor="candidate-scores" className="sr-only">Candidate scores</label>
            <p id="candidate-format" className="mb-2 text-xs text-muted">Same length as the baseline, same order</p>
            <TextArea
              id="candidate-scores"
              rows={8}
              value={candidateText}
              spellCheck={false}
              placeholder="0.60, 0.55, 0.70"
              aria-invalid={invalidCandidate || undefined}
              aria-describedby={invalidCandidate ? 'candidate-format compare-error' : 'candidate-format'}
              onChange={(event) => {
                setCandidateText(event.target.value)
                if (view.status === 'error' && view.fields) setView({ status: 'idle' })
              }}
              onKeyDown={onKeyDown}
            />
          </Panel>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={view.status === 'loading'}>
            {view.status === 'loading' ? 'Comparing…' : 'Compare'}
          </Button>
          <Button type="button" variant="ghost" onClick={loadExample} disabled={view.status === 'loading'}>
            Load example comparison
          </Button>
          <p className="text-xs text-muted">Ctrl+Enter runs the comparison. Alpha sent to the API is {COMPARE_ALPHA}.</p>
        </div>
        {usingExample ? <p className="text-sm text-muted">The editor contains example scores shipped with TrustLens.</p> : null}
      </form>

      <div aria-live="polite" className="space-y-4">
        {view.status === 'loading' ? <LoadingState label="Running comparison…" /> : null}
        {view.status === 'error' ? <ErrorState id={view.fields ? 'compare-error' : undefined} title={view.title} message={view.message} /> : null}
        {view.status === 'idle' ? (
          <EmptyState
            title="No comparison yet"
            body="Paste two score lists, or load the built-in example, then run the comparison."
          />
        ) : null}
        {view.status === 'ready' ? (
          <>
            {view.source === 'example' || isEarlierInput ? (
              <p className="text-sm text-muted">
                {view.source === 'example' ? 'Results for the shipped example scores.' : 'Results for the last submitted score lists.'}
                {isEarlierInput ? ' The editor has changed since this comparison.' : ''}
              </p>
            ) : null}
            <section className="border border-line bg-card" aria-label="Comparison result">
              <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
                <div>
                  <h2 className="mb-2 text-xs font-medium text-muted">Gate</h2>
                  <GateBadge gate={view.result.gate} />
                </div>
                <p className="max-w-md text-sm text-muted">
                  FAIL when the confidence interval upper bound is below 0. Otherwise PASS.
                </p>
              </div>
              <table className="w-full border-t border-line text-sm">
                <caption className="sr-only">Comparison statistics</caption>
                <tbody className="divide-y divide-line">
                  {[
                    ['Pairs', formatCount(view.result.n)],
                    ['Baseline mean', formatScore(view.result.baseline_mean)],
                    ['Candidate mean', formatScore(view.result.candidate_mean)],
                    ['Mean difference', formatSigned(view.result.mean_diff)],
                    ['95% paired bootstrap CI', formatSigned(view.result.ci_low) + ' to ' + formatSigned(view.result.ci_high)],
                    ['McNemar p (pass at ≥ 0.5)', formatP(view.result.mcnemar_p)],
                  ].map(([label, value]) => (
                    <tr key={label}>
                      <th scope="row" className="px-4 py-2 text-left font-medium">{label}</th>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <Panel title="Paired differences">
              {domain ? (
                <>
                  <p className="mb-3 text-xs text-muted">
                    Each bar is candidate minus baseline for one submitted pair. The dashed line is mean_diff from the
                    API. A negative bar means the candidate scored lower for that pair.
                  </p>
                  <div className="h-80 w-full min-w-0" role="group" aria-label="Paired differences">
                    <RechartsThemeProvider value={chartTheme}>
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                          <CartesianGrid stroke="var(--line)" />
                          <XAxis dataKey="pair" tick={axisTick} tickFormatter={(value) => String(value)} />
                          <YAxis
                            domain={domain}
                            width={80}
                            tick={axisTick}
                            tickFormatter={(value) => Math.abs(Number(value)) >= 10000 ? Number(value).toExponential(1) : Number(value).toFixed(2)}
                          />
                          <Tooltip
                            formatter={(value) => [formatSigned(typeof value === 'number' ? value : Number(value)), 'Difference']}
                            labelFormatter={(label) => `Pair ${label}`}
                          />
                          <ReferenceLine y={0} stroke="var(--chart-2)" />
                          <ReferenceLine
                            y={view.result.mean_diff}
                            stroke="var(--chart-3)"
                            strokeDasharray="4 4"
                            label={{ value: 'Mean difference', fill: 'var(--chart-3)', fontSize: 11 }}
                          />
                          <Bar dataKey="diff" name="Difference" radius={[3, 3, 0, 0]} maxBarSize={36} minPointSize={2} isAnimationActive={false}>
                            {rows.map((row) => (
                              <Cell key={row.pair} fill={row.fill} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </RechartsThemeProvider>
                  </div>
                  <p className="mt-3 flex flex-wrap items-center gap-4 text-xs text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-sm bg-fg" aria-hidden="true" />
                      Candidate higher
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-sm bg-[var(--chart-lower)]" aria-hidden="true" />
                      Candidate lower
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-sm" style={{ background: 'var(--chart-3)' }} aria-hidden="true" />
                      API mean difference
                    </span>
                  </p>
                </>
              ) : (
                <p className="text-sm text-muted">The differences exceed the chart’s finite plotting range. Pair values are shown below.</p>
              )}
              <details className="mt-3" open={domain ? undefined : true}>
                <summary className="cursor-pointer text-xs text-muted">View pairs</summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="text-muted">
                      <tr>
                        <th className="py-1 font-medium">Pair</th>
                        <th className="py-1 text-right font-medium">Baseline</th>
                        <th className="py-1 text-right font-medium">Candidate</th>
                        <th className="py-1 text-right font-medium">Candidate − baseline</th>
                      </tr>
                    </thead>
                    <tbody className="font-mono">
                      {rows.map((row) => (
                        <tr key={row.pair} className="border-t border-line">
                          <td className="py-1">{row.pair}</td>
                          <td className="py-1 text-right tabular-nums">{formatScore(row.baseline)}</td>
                          <td className="py-1 text-right tabular-nums">{formatScore(row.candidate)}</td>
                          <td className="py-1 text-right tabular-nums">{pairDifference(row)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </Panel>
          </>
        ) : null}
      </div>
    </div>
  )
}
