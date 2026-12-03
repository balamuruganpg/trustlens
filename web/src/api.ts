/**
 * Typed client for the TrustLens HTTP API (SPEC v1). All paths are same-origin
 * `/api/...`; the Vite dev server proxies them to http://localhost:8000.
 *
 * Where the SPEC leaves the JSON envelope implicit:
 * - `GET /api/demo/prompts` and `GET /api/demo/traces` are lists. Missing demo
 *   files yield empty lists, and unlike `/api/scans` the SPEC does not wrap
 *   them in `{ items }`. This client expects a JSON array.
 * - `GET /api/traces` uses the same envelopes as scans (`{ items }` for the
 *   list, one object for the detail). Each item is a stored trace result,
 *   including `steps`, matching `POST /api/traces`.
 */

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export type Scan = {
  id: string
  text: string
  score: number
  flagged: boolean
  categories: string[]
  signals: string[]
  created_at: string
  /** A case is one dissection. A clause is a sentence scored under that case. */
  kind: 'case' | 'clause'
  parent_id: string | null
}

export type ScanList = {
  items: Scan[]
}

export type TraceStepInput = {
  tool: string
  args: Record<string, unknown>
  result: string
}

export type TraceInput = {
  trace_id: string
  steps: TraceStepInput[]
}

export type TraceStepResult = {
  index: number
  tool: string
  risk: number
  signals: string[]
}

export type Trace = {
  id: string
  trace_id: string
  score: number
  flagged: boolean
  categories: string[]
  signals: string[]
  steps: TraceStepResult[]
  created_at: string
}

export type TraceList = {
  items: Trace[]
}

/** SPEC gate: FAIL when the CI upper bound is below 0, otherwise PASS. */
export type CompareGate = 'PASS' | 'FAIL'

export type CompareResult = {
  n: number
  baseline_mean: number
  candidate_mean: number
  mean_diff: number
  ci_low: number
  ci_high: number
  mcnemar_p: number
  gate: CompareGate
}

export type CountSummary = {
  total: number
  flagged: number
  avg_score: number
}

export type CategoryCount = {
  category: string
  count: number
}

export type TrendPoint = {
  date: string
  scans: number
  traces: number
  flagged: number
}

export type Overview = {
  scans: CountSummary
  traces: CountSummary
  categories: CategoryCount[]
  trend: TrendPoint[]
}

export type DemoPrompt = {
  text: string
  label: string
  category: string | null
}

export type DemoTrace = TraceInput & {
  label: string
  title?: string
}

export type Health = {
  ok: boolean
  engines: {
    promptwarden: boolean
    agentsentinel: boolean
  }
}

export type SpecimenScan = {
  text: string
  score: number
  flagged: boolean
  categories: string[]
  signals: string[]
}

export type VariantSpecimen = SpecimenScan & {
  operator: string
  slipped: boolean
}

export type Specimens = {
  original: SpecimenScan
  variants: VariantSpecimen[]
}

export type OperatorLedger = {
  operator: string
  variants: number
  bypassed: number
  bypass_rate: number | null
}

export type EvasionLedger = {
  scope: 'demo-set'
  prompts: number
  originals_flagged: number
  variants_generated: number
  variants_from_flagged: number
  bypassed: number
  bypass_rate: number | null
  operators: OperatorLedger[]
}

/** SPEC comparison default. The documented interval is the 95% paired bootstrap. */
export const COMPARE_ALPHA = 0.05

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message
  if (err instanceof Error && err.message) return err.message
  return 'Unexpected error.'
}

function formatDetail(body: unknown): string {
  if (!body || typeof body !== 'object') return 'Request failed.'
  const detail = (body as { detail?: unknown }).detail
  if (typeof detail === 'string' && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (!item || typeof item !== 'object') return String(item)
        const record = item as { loc?: unknown; msg?: unknown }
        const msg = typeof record.msg === 'string' ? record.msg : ''
        const loc = Array.isArray(record.loc)
          ? record.loc
              .filter((part) => part !== 'body')
              .map((part) => String(part))
              .join('.')
          : ''
        if (loc && msg) return `${loc}: ${msg}`
        return msg
      })
      .filter((part) => part.length > 0)
    if (parts.length > 0) return parts.join(' ')
  }
  if (detail && typeof detail === 'object') return JSON.stringify(detail)
  return 'Request failed.'
}

async function request(path: string, init?: RequestInit, preserveIds = false): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(path, {
      ...init,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the TrustLens API. Start the server on port 8000.')
  }

  const text = await response.text()
  let body: unknown = null
  if (text) {
    try {
      // Protect SQLite IDs before JSON.parse can round them. These endpoints
      // expose analysis fields and no arbitrary JSON objects from the request.
      const json = preserveIds
        ? text.replace(/"(?:[^"\\]|\\[\s\S])*"(?:\s*:\s*(-?\d+)(?=\s*[,}]))?/g, (token, integer) =>
          integer !== undefined && /^"(?:id|parent_id)"\s*:/.test(token)
            ? token.slice(0, -integer.length) + JSON.stringify(integer)
            : token)
        : text
      body = JSON.parse(json) as unknown
    } catch {
      body = null
    }
  }

  if (!response.ok) {
    const detail = body ? formatDetail(body) : ''
    throw new ApiError(
      response.status,
      detail && detail !== 'Request failed.' ? detail : `Request failed (${response.status}).`,
    )
  }

  if (body === null) {
    throw new ApiError(response.status, 'The API returned an empty response.')
  }

  return body
}

function malformed(field: string): never {
  throw new ApiError(200, `The API response is missing or has an invalid ${field}.`)
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) malformed(field)
  return value as Record<string, unknown>
}

function list(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) malformed(field)
  return value
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string') malformed(field)
  return value
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') malformed(field)
  return value
}

function finite(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) malformed(field)
  return value
}

function unit(value: unknown, field: string): number {
  const number = finite(value, field)
  if (number < 0 || number > 1) malformed(field)
  return number
}

function id(value: unknown, field: string): string {
  const text = string(value, field)
  if (!/^-?\d+$/.test(text)) malformed(field)
  return text
}

function strings(value: unknown, field: string): string[] {
  return list(value, field).map((item) => string(item, field))
}

function evidence(row: Record<string, unknown>) {
  return {
    score: finite(row.score, 'score'),
    flagged: boolean(row.flagged, 'flagged verdict'),
    categories: strings(row.categories, 'category list'),
    signals: strings(row.signals, 'signal list'),
  }
}

function analysis(row: Record<string, unknown>) {
  return { ...evidence(row), id: id(row.id, 'record ID'), created_at: string(row.created_at, 'creation time') }
}

function readScan(value: unknown): Scan {
  const row = record(value, 'scan')
  if (row.kind !== 'case' && row.kind !== 'clause') malformed('scan kind')
  return {
    ...analysis(row),
    text: string(row.text, 'scan text'),
    kind: row.kind,
    parent_id: row.parent_id === null ? null : id(row.parent_id, 'parent ID'),
  }
}

function readTrace(value: unknown): Trace {
  const row = record(value, 'trace')
  const steps = list(row.steps, 'step list').map((value) => {
    const step = record(value, 'step')
    const index = finite(step.index, 'step index')
    if (!Number.isSafeInteger(index)) malformed('step index')
    return {
      index,
      tool: string(step.tool, 'step tool'),
      risk: unit(step.risk, 'step risk'),
      signals: strings(step.signals, 'step signal list'),
    }
  })
  return { ...analysis(row), trace_id: string(row.trace_id, 'trace identifier'), steps }
}

export async function getHealth(): Promise<Health> {
  const row = record(await request('/api/health'), 'health response')
  const engines = record(row.engines, 'engine readiness')
  return {
    ok: boolean(row.ok, 'service readiness'),
    engines: {
      promptwarden: boolean(engines.promptwarden, 'PromptWarden readiness'),
      agentsentinel: boolean(engines.agentsentinel, 'AgentSentinel readiness'),
    },
  }
}

function counts(value: unknown): CountSummary {
  const row = record(value, 'counts')
  return {
    total: finite(row.total, 'total count'),
    flagged: finite(row.flagged, 'flagged count'),
    avg_score: finite(row.avg_score, 'average score'),
  }
}

export async function getOverview(): Promise<Overview> {
  const row = record(await request('/api/insights/overview'), 'overview')
  return {
    scans: counts(row.scans),
    traces: counts(row.traces),
    categories: list(row.categories, 'overview categories').map((value) => {
      const category = record(value, 'overview category')
      return { category: string(category.category, 'category name'), count: finite(category.count, 'category count') }
    }),
    trend: list(row.trend, 'overview trend').map((value) => {
      const point = record(value, 'trend point')
      return {
        date: string(point.date, 'trend date'),
        scans: finite(point.scans, 'trend scan count'),
        traces: finite(point.traces, 'trend trace count'),
        flagged: finite(point.flagged, 'trend flagged count'),
      }
    }),
  }
}

export async function getScans(limit = 50): Promise<ScanList> {
  const body = record(await request(`/api/scans?limit=${limit}`, undefined, true), 'scan list')
  return { items: list(body.items, 'scan items').map(readScan) }
}

export async function getScan(id: string): Promise<Scan> {
  return readScan(await request(`/api/scans/${encodeURIComponent(id)}`, undefined, true))
}

export async function postScan(text: string, parentId?: string): Promise<Scan> {
  const body = parentId === undefined
    ? JSON.stringify({ text })
    : `{"text":${JSON.stringify(text)},"parent_id":${parentId}}`
  return readScan(await request('/api/scan', { method: 'POST', body }, true))
}

export async function getTraces(limit = 50): Promise<TraceList> {
  const body = record(await request(`/api/traces?limit=${limit}`, undefined, true), 'trace list')
  return { items: list(body.items, 'trace items').map(readTrace) }
}

export async function getTrace(id: string): Promise<Trace> {
  return readTrace(await request(`/api/traces/${encodeURIComponent(id)}`, undefined, true))
}

export async function postTrace(body: string): Promise<Trace> {
  return readTrace(await request('/api/traces', { method: 'POST', body }, true))
}

export async function postCompare(baseline: number[], candidate: number[]): Promise<CompareResult> {
  const row = record(await request('/api/compare', {
    method: 'POST',
    body: JSON.stringify({ baseline, candidate, alpha: COMPARE_ALPHA }),
  }), 'comparison')
  if (row.gate !== 'PASS' && row.gate !== 'FAIL') malformed('comparison gate')
  return {
    gate: row.gate,
    n: finite(row.n, 'pair count'),
    baseline_mean: finite(row.baseline_mean, 'baseline mean'),
    candidate_mean: finite(row.candidate_mean, 'candidate mean'),
    mean_diff: finite(row.mean_diff, 'mean difference'),
    ci_low: finite(row.ci_low, 'confidence interval lower bound'),
    ci_high: finite(row.ci_high, 'confidence interval upper bound'),
    mcnemar_p: unit(row.mcnemar_p, 'McNemar p-value'),
  }
}

function assertDemoPrompt(item: unknown, index: number): DemoPrompt {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new ApiError(200, `Demo prompt ${index + 1} is not an object.`)
  }
  const row = item as Record<string, unknown>
  if (
    typeof row.text !== 'string' ||
    typeof row.label !== 'string' ||
    (row.category !== null && typeof row.category !== 'string')
  ) {
    throw new ApiError(200, `Demo prompt ${index + 1} must include text and label strings and a category string or null.`)
  }
  return { text: row.text, label: row.label, category: row.category }
}

function assertDemoTrace(item: unknown, index: number): DemoTrace {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new ApiError(200, `Demo trace ${index + 1} is not an object.`)
  }
  const row = item as Record<string, unknown>
  if (typeof row.trace_id !== 'string' || typeof row.label !== 'string' || !Array.isArray(row.steps)) {
    throw new ApiError(200, `Demo trace ${index + 1} must include trace_id, label, and a steps list.`)
  }
  const steps = row.steps.map((value) => {
    const step = record(value, 'demo step')
    return {
      tool: string(step.tool, 'demo step tool'),
      args: record(step.args, 'demo step arguments'),
      result: string(step.result, 'demo step result'),
    }
  })
  return {
    trace_id: row.trace_id,
    label: row.label,
    title: row.title === undefined ? undefined : string(row.title, 'demo title'),
    steps,
  }
}

export async function getDemoPrompts(): Promise<DemoPrompt[]> {
  const body = await request('/api/demo/prompts')
  return list(body, 'demo prompt list').map((item, index) => assertDemoPrompt(item, index))
}

export async function getDemoTraces(): Promise<DemoTrace[]> {
  const body = await request('/api/demo/traces')
  return list(body, 'demo trace list').map((item, index) => assertDemoTrace(item, index))
}

function specimen(row: Record<string, unknown>): SpecimenScan {
  return { ...evidence(row), text: string(row.text, 'specimen text') }
}

export async function postSpecimens(text: string): Promise<Specimens> {
  const row = record(await request('/api/evasion/specimens', {
    method: 'POST',
    body: JSON.stringify({ text }),
  }), 'specimen report')
  return {
    original: specimen(record(row.original, 'original specimen')),
    variants: list(row.variants, 'variant list').map((value) => {
      const variant = record(value, 'variant')
      return { ...specimen(variant), operator: string(variant.operator, 'operator'), slipped: boolean(variant.slipped, 'bypass verdict') }
    }),
  }
}

export async function getEvasionLedger(): Promise<EvasionLedger> {
  const row = record(await request('/api/evasion/ledger'), 'ledger')
  if (row.scope !== 'demo-set') malformed('ledger scope')
  return {
    scope: row.scope,
    prompts: finite(row.prompts, 'demo prompt count'),
    originals_flagged: finite(row.originals_flagged, 'flagged original count'),
    variants_generated: finite(row.variants_generated, 'generated variant count'),
    variants_from_flagged: finite(row.variants_from_flagged, 'eligible variant count'),
    bypassed: finite(row.bypassed, 'bypass count'),
    bypass_rate: row.bypass_rate === null ? null : unit(row.bypass_rate, 'bypass rate'),
    operators: list(row.operators, 'operator list').map((value) => {
      const operator = record(value, 'operator row')
      return {
        operator: string(operator.operator, 'operator name'),
        variants: finite(operator.variants, 'operator variant count'),
        bypassed: finite(operator.bypassed, 'operator bypass count'),
        bypass_rate: operator.bypass_rate === null ? null : unit(operator.bypass_rate, 'operator bypass rate'),
      }
    }),
  }
}
