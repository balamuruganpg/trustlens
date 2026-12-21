import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare, parseStoredTimestamp } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

for (const [finding, first, second, milliseconds, remainder] of [
  [2, '2026/11/28/001500.000001+00:00',
    '2026/11/28/001500.000001+00:00 UTC', 1795824900000, '001'],
  [2, '2026/11/28/001500.000001+00:00',
    '11/28/2026/001500.000001+00:00 UTC', 1795824900000, '001'],
  [2, '2026/11/28/001500.000001+00:00',
    '2026/11/28/001500.000001+00:01:00 GMT', 1795824900000, '001'],
  [3, '2026/11/28/001500.000001+00:01:00.25',
    '2026/11/28/001500.000001+00:01:00.2(note)5', 1795824839750, '001'],
  [3, '2026/11/28/001500.000001+00:01:00.25',
    '11/28/2026/001500.000001+00:01:00.(note)25', 1795824839750, '001'],
  [4, '+0100000102T000000.000001Z',
    '+(note)0100000102T000000.000001Z', 253402387200000, '001'],
  [4, '-0000011231T235959.999999Z',
    '-(note)0000011231T235959.999999Z', -62167219200001, '999'],
] as const) {
  test(`round 67 finding ${finding} preserves the instant and display label: ${second}`, () => {
    assert.deepEqual(parseStoredTimestamp(first), [milliseconds, remainder])
    assert.deepEqual(parseStoredTimestamp(second), [milliseconds, remainder])
    const rows = [{ id: '1', created_at: first }, { id: '2', created_at: second }]
    assert.equal(compare(rows[0], { ...rows[1], id: '1' }), 0)
    assert.deepEqual(rows.sort(compare).map((row) => row.id), ['2', '1'])
    const expectedLabel = new Intl.DateTimeFormat(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(milliseconds))
    assert.equal(formatWhen(first), expectedLabel)
    assert.equal(formatWhen(second), expectedLabel)
  })
}

test('round 67 trailing bare UTC still requires a valid slash-clock offset', () => {
  assert.equal(parseStoredTimestamp('2026/11/28/001500.000001+24:00 UTC'), null)
})
