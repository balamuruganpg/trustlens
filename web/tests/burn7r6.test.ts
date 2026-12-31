import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseStoredTimestamp } from '../src/lib/caseOrder.ts'

// Grok round 2 #2: the server now reads an ISO `T` clock plus a bare zone word at the
// same UTC instant as Case Files. server/tests/test_zone_word_clock.py pins the same corpus.
const PARSED: [string, string, string][] = [
  ['2026-11-28T22:00:00 PST', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28T22:00:00 EST', '2026-11-29T03:00:00.000Z', ''],
  ['2026-11-28T22:00:00 EDT', '2026-11-29T02:00:00.000Z', ''],
  ['2026-11-28T22:00:00 MST', '2026-11-29T05:00:00.000Z', ''],
  ['2026-11-28T22:00:00PST', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28t22:00:00 pst', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28T22 PST', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28T2200 PST', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28T22:00:00,5 PST', '2026-11-29T06:00:00.500Z', ''],
  ['2026-11-28T22:00:00.123456789 PST', '2026-11-29T06:00:00.123Z', '456789'],
  ['2026-11-28T22:00:00 PST', '2026-11-29T06:00:00.000Z', ''],
  ['2026-11-28T22:00:00 GMT', '2026-11-28T22:00:00.000Z', ''],
  ['2026-11-28T22:00:00.25 utc', '2026-11-28T22:00:00.250Z', ''],
  ['2026-11-28T24:00:00 PST', '2026-11-29T08:00:00.000Z', ''],
  ['0000-01-01T00:00:00 EST', '0000-01-01T05:00:00.000Z', ''],
]
const UNPARSED = [
  '2026-02-30T22:00:00 PST', '2026-11-28T25:00:00 PST', '2026-11-28T22:60:00 PST',
  '2026-11-28T22:00:00 XST', '2026-11-28T22:00:00 PST PST', '2026-11-28T22:00:00 ESTX',
]

test('R2 #2: ISO T clock with a bare zone word parses to the instant the server sorts by', () => {
  for (const [stamp, instant, remainder] of PARSED) {
    const parsed = parseStoredTimestamp(stamp)
    assert.ok(parsed, stamp)
    assert.deepEqual([new Date(parsed[0]).toISOString(), parsed[1]], [instant, remainder], stamp)
  }
  for (const stamp of UNPARSED) assert.equal(parseStoredTimestamp(stamp), null, stamp)
})
