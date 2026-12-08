import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst } from '../src/lib/caseOrder.ts'
import { parseTraceJson } from '../src/lib/traceInput.ts'

test('the trace editor submits padded and empty identifiers unchanged', () => {
  for (const traceId of [' \ttrace-id  ', '', '  ']) {
    const trace = { trace_id: traceId, steps: [] }
    for (const input of [trace, { trace }]) {
      const parsed = parseTraceJson(JSON.stringify(input))
      assert.equal(parsed.ok, true)
      if (parsed.ok) assert.deepEqual(JSON.parse(parsed.submission.body), { trace })
    }
  }
})

test('a newer trace sorts ahead of a higher-ID scan within the same millisecond', () => {
  const scan = { kind: 'scan', id: '9007199254740993', created_at: '2026-12-01T12:00:00.123456+00:00' }
  const trace = { kind: 'trace', id: '9007199254740992', created_at: '2026-12-01T12:00:00.123457+00:00' }
  assert.deepEqual([scan, trace].sort(compareCasesNewestFirst), [trace, scan])

  const simultaneous = { ...trace, created_at: '2026-12-01T13:00:00.123456+01:00' }
  assert.deepEqual([simultaneous, scan].sort(compareCasesNewestFirst), [scan, simultaneous])
})
