import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu']

// Each pair is one shape. The invalid spelling's final GMT/UTC/UT/Z offset lasts
// at least 24 hours and must tie the epoch. The valid spelling is the same family
// at the instant native parsing keeps, and must sort ahead of the epoch.
const OFFSET_FAMILIES = [
  // Finding 1: a ≥24h offset that is not last still has to keep the last offset.
  ['2026-11-28 15:04:05 UTC+05:00 GMT+24:00', '2026-11-28 15:04:05 GMT+24:00 UTC+05:00'],
  ['2026-11-28 15:04:05 UTC+0530 GMT+2400', '2026-11-28 15:04:05 GMT+2400 UTC+0530'],
  ['2026-11-28 15:04:05 GMT+05:00 Z+24:00', '2026-11-28 15:04:05 Z+24:00 GMT+05:00'],
  // The same pair already followed the last-offset rule when it did not start
  // with a numeric day and a clock.
  ['2026 Nov 28 UTC+05:00 GMT+24:00', '2026 Nov 28 GMT+24:00 UTC+05:00'],
  ['2026 Nov 28 UT+01:00 GMT+2400', '2026 Nov 28 GMT+2400 UT+01:00'],
  ['Sat, 28 Nov 2026 15:04:05 UT+00:00 GMT+24:00', 'Sat, 28 Nov 2026 15:04:05 GMT+24:00 UT+00:00'],
  // Finding 2: colonless 3- and 4-digit offsets are HMM/HHMM, not hour counts.
  ['2026-11-28 15:04:05 GMT+2400', '2026-11-28 15:04:05 GMT+0530'],
  ['2026-11-28 15:04:05 GMT+24:00', '2026-11-28 15:04:05 GMT+05:30'],
  ['2026-11-28 15:04:05 Z+2400', '2026-11-28 15:04:05 Z+0530'],
  ['November 28, 2026 15:04:05 GMT+2400', 'November 28, 2026 15:04:05 GMT+0530'],
  ['2026-11-28 15:04:05 GMT+24', '2026-11-28 15:04:05 GMT+100'],
  ['2026-11-28 15:04:05 GMT+24', '2026-11-28 15:04:05 GMT+025'],
  ['2026-11-28 15:04:05 GMT+24', '2026-11-28 15:04:05 GMT+545'],
  ['2026-11-28 15:04:05 GMT+2400', '2026-11-28 15:04:05 GMT+2000'],
  ['2026-11-28 15:04:05 GMT+2400', '2026-11-28 15:04:05 GMT+2359'],
  ['2026-11-28 15:04:05 GMT-2400', '2026-11-28 15:04:05 GMT-0500'],
  ['2026-11-28 15:04:05 utc+2400', '2026-11-28 15:04:05 utc+0530'],
  ['2026-11-28 15:04:05 GMT +2400', '2026-11-28 15:04:05 GMT +2359'],
  ['2026-11-28 15:04:05 UTC+05:00 GMT+2400', '2026-11-28 15:04:05 GMT+2359 UTC+05:00'],
  // Colon, weekday, and hour-count controls that already followed the rebuilt rule.
  ['2026-11-28 15:04:05 GMT+24:00', '2026-11-28 15:04:05 GMT+23:59'],
  ['2026-11-28 15:04:05 UT +24:00', '2026-11-28 15:04:05 GMT +05:30'],
  ['2026-11-28 15:04:05 GMT+24:00', '2026-11-28 15:04:05 GMT+05: 30'],
  ['2026-11-28 15:04:05 GMT+24', '2026-11-28 15:04:05 GMT+5'],
  ['2026-11-28 15:04:05 GMT+24', '2026-11-28 15:04:05 GMT+23'],
  ['2026-11-28 15:04:05 GMT-24', '2026-11-28 15:04:05 GMT-5'],
  ['Sat, 28 Nov 2026 15:04:05 GMT+2400', 'Sat, 28 Nov 2026 15:04:05 GMT+2359'],
  ['2026-11-28 15:04:05 GMT+9:900', '2026-11-28 15:04:05 GMT+9:59'],
  ['2026-11-28 15:04:05 GMT+2360', '2026-11-28 15:04:05 GMT+2359'],
]

// Date.parse rejects these. Under 24 hours the stored parser still reads HHMMSS;
// 24 hours ties the epoch.
const COMPACT_CLOCK_OFFSETS = [
  ['2026-11-28 15:04:05 GMT+240000', '2026-11-28 15:04:05 GMT+000001', '2026-11-28T15:04:04.000Z'],
  ['2026-11-28 15:04:05 GMT+235960', '2026-11-28 15:04:05 GMT+000023', '2026-11-28T15:03:42.000Z'],
  ['2026-11-28 15:04:05 GMT+23:59:60', '2026-11-28 15:04:05 GMT+23:59:59', '2026-11-27T15:04:06.000Z'],
]

function sameInstant(a: string, b: string): boolean {
  const first = { id: '9', created_at: a }
  return compare(first, { ...first, created_at: b }) === 0
}

function isEpochFallback(createdAt: string, epoch: { id: string; created_at: string }): boolean {
  const row = { id: '9', created_at: createdAt }
  return sameInstant(createdAt, epoch.created_at) &&
    [epoch, row].sort(compare).map(({ id }) => id).join(',') === '10,9'
}

function sortsAheadOfEpoch(createdAt: string, epoch: { id: string; created_at: string }): boolean {
  const row = { id: '9', created_at: createdAt }
  return [epoch, row].sort(compare).map(({ id }) => id).join(',') === '9,10'
}

test('round 27 numeric datetimes keep the last offset and read colonless HMM/HHMM', () => {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone

      for (const [invalid, valid] of OFFSET_FAMILIES) {
        if (!isEpochFallback(invalid, epoch)) {
          failures.push(`${zone}: invalid offset was not an epoch tie sorting 10,9: ${invalid}`)
        }
        const nativeMillis = Date.parse(valid)
        const expected = Number.isFinite(nativeMillis) ? new Date(nativeMillis).toISOString() : ''
        if (!expected || !sameInstant(valid, expected) || !sortsAheadOfEpoch(valid, epoch)) {
          failures.push(`${zone}: valid control did not keep its native instant and sort 9,10: ${valid}`)
        }
      }

      for (const [invalid, valid, expected] of COMPACT_CLOCK_OFFSETS) {
        if (!isEpochFallback(invalid, epoch)) {
          failures.push(`${zone}: compact invalid offset was not an epoch tie: ${invalid}`)
        }
        if (!sameInstant(valid, expected) || !sortsAheadOfEpoch(valid, epoch)) {
          failures.push(`${zone}: compact clock offset did not keep ${expected}: ${valid}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.equal(failures.length, 0, `${failures.length} failures:\n${failures.slice(0, 30).join('\n')}`)
})
