import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare, parseStoredTimestamp } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

const INSTANT = 1795824900000
const OFFSET_INSTANT = 1795824839750
const LABELS: Record<string, string> = {
  UTC: 'Nov 28, 12:15 AM',
  'Asia/Kathmandu': 'Nov 28, 06:00 AM',
}

for (const [stamp, canonical, milliseconds, remainder] of [
  ['2026/11/28/001500.000001 UTC', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/001500.000001 GMT', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/001500.000001 UT', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/001500.000001 utc', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/001500.000001UTC', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/001500 UTC', '2026/11/28/001500Z', INSTANT, ''],
  ['2026/11/28 001500.000001 UTC', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['11/28/2026/001500.000001 UTC', '2026/11/28/001500.000001Z', INSTANT, '001'],
  ['2026/11/28/0015 UTC', '2026/11/28/0015Z', INSTANT, ''],
  ['2026/11/28/00 UTC', '2026/11/28/00Z', INSTANT - 900_000, ''],
  ['2026/11/28/001500.000001+00:01:00.2(note)5 GMT', '2026/11/28/001500.000001+00:01:00.25 GMT', INSTANT, '001'],
  ['2026/11/28/001500.000001+00:01:00.2(note)5 UTC', '2026/11/28/001500.000001+00:01:00.25 GMT', INSTANT, '001'],
  ['2026/11/28/001500.000001+00:01:00.(note)25 UTC', '2026/11/28/001500.000001+00:01:00.25 GMT', INSTANT, '001'],
  ['11/28/2026/001500.000001+00:01:00.(note)25 GMT', '2026/11/28/001500.000001+00:01:00.25 GMT', INSTANT, '001'],
  ['2026/11/28/001500.000001+00:01:00,2(note)5 GMT', '2026/11/28/001500.000001+00:01:00,25 GMT', INSTANT, '001'],
  ['2026/11/28/001500.000001+00:01:00.2(note)5UTC', '2026/11/28/001500.000001+00:01:00.25UTC', INSTANT, '001'],
  ['2026/11/28/001500.000001+00:01:00.2(note)5', '2026/11/28/001500.000001+00:01:00.25', OFFSET_INSTANT, '001'],
] as const) {
  test(`round 68 slash zone word keeps one instant: ${stamp}`, () => {
    assert.deepEqual(parseStoredTimestamp(canonical), [milliseconds, remainder])
    assert.deepEqual(parseStoredTimestamp(stamp), [milliseconds, remainder])
    assert.equal(compare({ id: '1', created_at: stamp }, { id: '1', created_at: canonical }), 0)
    const rows = [{ id: '1', created_at: canonical }, { id: '2', created_at: stamp }]
    assert.deepEqual(rows.sort(compare).map((row) => row.id), ['2', '1'])
    assert.equal(formatWhen(stamp), formatWhen(canonical))
    const label = LABELS[process.env.TZ ?? '']
    if (label && milliseconds === INSTANT) assert.equal(formatWhen(stamp), label)
    const epoch = '1970-01-01T00:00:00Z'
    assert.deepEqual(
      [{ id: '10', created_at: epoch }, { id: '9', created_at: stamp }].sort(compare).map((row) => row.id),
      ['9', '10'],
    )
  })
}

test('round 68 trailing bare UTC still rejects an out-of-range slash offset', () => {
  for (const stamp of [
    '2026/11/28/001500.000001+24:00 UTC',
    '2026/11/28/001500.000001+23:59:60 UTC',
    '2026/11/28/001500.000001-24:00 GMT',
  ]) {
    assert.equal(parseStoredTimestamp(stamp), null, stamp)
    assert.equal(formatWhen(stamp), stamp, stamp)
  }
})
