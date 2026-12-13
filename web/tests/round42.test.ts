import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const cases = [
  ['year-first slash date with a compact clock',
    '2026/11/28/1504+05:45', '2026-11-28T09:19:00Z', '2026-11-28T09:18:59Z', ['1', '2']],
  ['year-first slash date with an early year',
    '0001/11/28/15:04:05+05:45', '0001-11-28T09:19:05Z', '2000-01-01T00:00:00Z', ['2', '1']],
  ['month-first date with a comment before the clock fraction',
    '11/28/2026 15:04:05(x).123456 +05:45', '2026-11-28T09:19:05.123456Z',
    '2026-11-28T09:19:05.123455Z', ['1', '2']],
  ['month-name date with a comment before EST',
    '28 Nov 2026 15:04:05(x) EST', '2026-11-28T20:04:05Z', '2026-11-28T20:04:04Z', ['1', '2']],
] as const

for (const [name, created_at, instant, other, order] of cases) {
  test(`round 42 ${name}`, () => {
    const row = { id: '1', created_at }
    assert.deepEqual([row, { id: '2', created_at: other }].sort(compare).map(({ id }) => id), order)
    assert.equal(compare(row, { ...row, created_at: instant }), 0)
  })
}
