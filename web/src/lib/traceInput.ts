import type { TraceInput } from '../api'

type SubmittedStep = {
  tool: string
  args: string
  argumentKeys: string[]
  result: string
}

export type SubmittedTrace = {
  body: string
  steps: SubmittedStep[]
}

type TraceParse = { ok: true; submission: SubmittedTrace } | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// JSON.parse validates the grammar. Split only at top-level separators to
// recover the original spelling of each value without converting numbers.
function entries(source: string): string[] {
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}[\],]/g
  const items: string[] = []
  let depth = 0
  let start = 1
  for (const token of source.matchAll(tokens)) {
    if (depth === 1 && (token[0] === ',' || token[0] === '}' || token[0] === ']')) {
      const item = source.slice(start, token.index).trim()
      if (item) items.push(item)
      start = token.index + 1
    }
    if (token[0] === '{' || token[0] === '[') depth += 1
    if (token[0] === '}' || token[0] === ']') depth -= 1
  }
  return items
}

function fields(source: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const entry of entries(source)) {
    const key = /^("(?:[^"\\]|\\[\s\S])*")\s*:\s*/.exec(entry)
    if (key) result.set(JSON.parse(key[1]) as string, entry.slice(key[0].length))
  }
  return result
}

export function parseTraceJson(raw: string): TraceParse {
  const source = raw.trim()
  if (!source) return { ok: false, error: 'Paste a trace, or pick a demo trace.' }

  let parsed: unknown
  try {
    parsed = JSON.parse(source) as unknown
  } catch {
    return { ok: false, error: 'Enter valid JSON. Check commas, quotes, and brackets.' }
  }
  if (!isRecord(parsed)) return { ok: false, error: 'A trace must be a JSON object.' }

  const wrapped = isRecord(parsed.trace)
  const trace = wrapped ? parsed.trace as Record<string, unknown> : parsed
  if (typeof trace.trace_id !== 'string') {
    return { ok: false, error: 'The trace needs a string trace_id.' }
  }
  if (/[\uD800-\uDFFF]/u.test(trace.trace_id)) {
    return { ok: false, error: 'The trace_id contains an unpaired Unicode surrogate.' }
  }
  if (!Array.isArray(trace.steps)) {
    return { ok: false, error: 'The trace needs a steps array. Each step has tool, args, and result.' }
  }

  const traceFields = fields(wrapped ? fields(source).get('trace')! : source)
  const stepSources = entries(traceFields.get('steps')!)
  const steps: SubmittedStep[] = []
  for (let index = 0; index < trace.steps.length; index += 1) {
    const step: unknown = trace.steps[index]
    const label = `Step ${index + 1}`
    if (!isRecord(step)) return { ok: false, error: `${label} must be an object with tool, args, and result.` }
    if ('risk' in step && !('args' in step)) {
      return { ok: false, error: `${label} is a stored analysis. Paste the trace input with tool, args, and result.` }
    }
    if (typeof step.tool !== 'string' || !step.tool.trim()) {
      return { ok: false, error: `${label} needs a tool name.` }
    }
    if (!isRecord(step.args)) return { ok: false, error: `${label} needs an args object.` }
    if (typeof step.result !== 'string') return { ok: false, error: `${label} needs a result string.` }
    const args = fields(stepSources[index]).get('args')!
    steps.push({ tool: step.tool, args, argumentKeys: [...fields(args).keys()], result: step.result })
  }

  const bodySteps = steps.map(({ tool, args, result }) =>
    `{"tool":${JSON.stringify(tool)},"args":${args},"result":${JSON.stringify(result)}}`,
  )
  const traceId = JSON.stringify(trace.trace_id)
  const body = `{"trace":{"trace_id":${traceId},"steps":[${bodySteps.join(',')}]}}`
  return { ok: true, submission: { body, steps } }
}

export function draftFromDemo(demo: TraceInput): string {
  return JSON.stringify({ trace_id: demo.trace_id, steps: demo.steps }, null, 2)
}
