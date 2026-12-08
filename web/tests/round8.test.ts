import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst } from '../src/lib/caseOrder.ts'
import { parseTraceJson } from '../src/lib/traceInput.ts'

test('the trace editor rejects unpaired label surrogates and accepts a pair', () => {
  const parseLabel = (trace_id: string) => parseTraceJson(JSON.stringify({
    trace_id, steps: [{ tool: 'noop', args: {}, result: '' }],
  }))
  assert.equal(parseLabel('\ud800').ok, false)
  assert.equal(parseLabel('\udfff').ok, false)
  assert.equal(parseLabel('\u{1f512}').ok, true)
})

test('legacy timestamps preserve ordering with trailing whitespace and extra precision', () => {
  for (const [older, newer] of [
    ['2026-12-01 12:00:00.123455 ', '2026-12-01 12:00:00.123456 '],
    ['2026-12-01 12:00:00.12345600000000000001Z', '2026-12-01 12:00:00.12345600000000000002Z'],
    ['2026-12-01T12:00:00.1234561Z', '2026-12-01T12:00:00.1234562Z'],
  ]) {
    const scan = { id: '10', created_at: older }
    const trace = { id: '9', created_at: newer }
    assert.ok(compareCasesNewestFirst(trace, scan) < 0)
    assert.ok(compareCasesNewestFirst(scan, trace) > 0)
  }
})
