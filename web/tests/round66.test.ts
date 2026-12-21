import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare, parseStoredTimestamp } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

for (const [finding, first, second, milliseconds] of [
  [1, '2026/11/28/(note)001500.000001+00:00',
    '2026/11/28/(note)001500.000001+00:00 (UTC)', 1795824900000],
  [1, '11/28/2026/001500.000001 (note)+00:00',
    '11/28/2026/001500.000001 (note)+00:00 (UTC)', 1795824900000],
  [2, '2026/11/28/001500.000001+00:00',
    '2026/11/28/001500.000001+00:(note)00', 1795824900000],
  [2, '11/28/2026/001500.000001+00:00',
    '11/28/2026/001500.000001+00:0(note)0', 1795824900000],
  [3, '2026/11/28/001500.000(note)001+00:00',
    '2026/11/28T001500.000(note)001+00:00', 1795824900000],
  [4, '+0100000102T000000.000001Z',
    '+0100000102(note)T000000.000001Z', 253402387200000],
  [4, '+0100000102T000000.000001Z',
    '+01000001(note)02T000000.000001Z', 253402387200000],
] as const) {
  test(`round 66 finding ${finding} preserves the instant and display label: ${second}`, () => {
    assert.deepEqual(parseStoredTimestamp(first), [milliseconds, '001'])
    assert.deepEqual(parseStoredTimestamp(second), [milliseconds, '001'])
    const rows = [{ id: '1', created_at: first }, { id: '2', created_at: second }]
    assert.equal(compare({ ...rows[1], id: '1' }, rows[0]), 0)
    assert.deepEqual(rows.sort(compare).map((row) => row.id), ['2', '1'])
    const expectedLabel = new Intl.DateTimeFormat(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(milliseconds))
    assert.equal(formatWhen(first), expectedLabel)
    assert.equal(formatWhen(second), expectedLabel)
  })
}
