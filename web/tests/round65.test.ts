import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare, parseStoredTimestamp } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

const canonical = '2026-11-28T00:15:00.000001Z'

for (const [first, second] of [
  ['2026/11/28/001500.000001+00:00', '2026/11/28/(note)001500.000001+00:00'],
  ['11/28/2026/001500.000001+00:00', '11/28/2026/001500.000001 (note)+00:00'],
]) {
  test(`round 65 annotated slash clock preserves its instant and label: ${second}`, () => {
    const expected = [Date.parse(canonical), '001']
    assert.deepEqual(parseStoredTimestamp(first), expected)
    assert.deepEqual(parseStoredTimestamp(second), expected)
    const rows = [{ id: '1', created_at: first }, { id: '2', created_at: second }]
    assert.equal(compare(rows[0], { ...rows[1], id: '1' }), 0)
    assert.deepEqual(rows.sort(compare).map((row) => row.id), ['2', '1'])
    assert.equal(formatWhen(first), formatWhen(canonical))
    assert.equal(formatWhen(second), formatWhen(canonical))
  })
}
