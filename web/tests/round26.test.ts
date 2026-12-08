import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = [
  'UTC',
  'Europe/Berlin',
  'Asia/Kathmandu',
  'Pacific/Chatham',
  'America/St_Johns',
  'America/New_York',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Kiritimati',
]

// Each pair is a native-parseable date. The invalid spelling's final offset lasts
// at least 24 hours; the valid spelling is the same family at a real instant.
const OFFSET_FAMILIES = [
  // Calendar spellings the date-only matcher still skipped.
  ['2026/11/8 GMT+24:00', '2026/11/8 GMT+23:59'],
  ['2026/1/28 GMT+24:00', '2026/1/28 GMT+23:59'],
  ['11.28.26 GMT+24:00', '11.28.26 GMT+23:59'],
  ['11.8.26 GMT+24:00', '11.8.26 GMT+23:59'],
  ['1.8.26 GMT+24:00', '1.8.26 GMT+23:59'],
  ['11.28.6 GMT+24:00', '11.28.6 GMT+23:59'],
  ['11-28-2026 GMT+24:00', '11-28-2026 GMT+23:59'],
  ['1-8-26 GMT+24:00', '1-8-26 GMT+23:59'],
  ['2026 11 28 GMT+24:00', '2026 11 28 GMT+23:59'],
  ['11 28 2026 GMT+24:00', '11 28 2026 GMT+23:59'],
  ['2026/11-28 GMT+24:00', '2026/11-28 GMT+23:59'],
  ['2026-11/28 GMT+24:00', '2026-11/28 GMT+23:59'],
  ['11/28-2026 GMT+24:00', '11/28-2026 GMT+23:59'],
  ['2026,11,28 GMT+24:00', '2026,11,28 GMT+23:59'],
  ['2026:11:28 GMT+24:00', '2026:11:28 GMT+23:59'],
  ['11 28,2026 GMT+24:00', '11 28,2026 GMT+23:59'],
  ['2026 Nov 28 GMT+24:00', '2026 Nov 28 GMT+23:59'],
  ['2026 November 8 GMT+24:00', '2026 November 8 GMT+23:59'],
  ['Nov. 28, 2026 GMT+24:00', 'Nov. 28, 2026 GMT+23:59'],
  ['28 Nov. 2026 GMT+24:00', '28 Nov. 2026 GMT+23:59'],
  ['2026 Nov. 28 GMT+24:00', '2026 Nov. 28 GMT+23:59'],
  ['Nov 28,2026 GMT+24:00', 'Nov 28,2026 GMT+23:59'],
  ['28 Nov,2026 GMT+24:00', '28 Nov,2026 GMT+23:59'],
  ['Nov.28,2026 GMT+24:00', 'Nov.28,2026 GMT+23:59'],
  ['Sat Nov 28 2026 GMT+24:00', 'Sat Nov 28 2026 GMT+23:59'],
  ['Saturday, Nov 28, 2026 GMT+24:00', 'Saturday, Nov 28, 2026 GMT+23:59'],
  ['Saturday, 28 November 2026 GMT+24:00', 'Saturday, 28 November 2026 GMT+23:59'],
  ['Sat, 28 Nov. 2026 GMT+24:00', 'Sat, 28 Nov. 2026 GMT+23:59'],
  ['Sept. 28, 2026 GMT+24:00', 'Sept. 28, 2026 GMT+23:59'],
  ['2026-Nov-28 GMT+24:00', '2026-Nov-28 GMT+23:59'],
  // Numeric prefixes that hid the final offset.
  ['2026-11-28 Z+05:00 GMT+24:00', '2026-11-28 Z+05:00 GMT+23:59'],
  ['2026 Nov 28 Z+05:00 GMT+24:00', '2026 Nov 28 Z+05:00 GMT+23:59'],
  ['2026-11-28 z+05:00 GMT+24:00', '2026-11-28 z+05:00 GMT+23:59'],
  ['2026-11-28 UT +05:00 GMT+24:00', '2026-11-28 UT +05:00 GMT+23:59'],
  ['2026-11-28 UTC+05: 00 GMT+24:00', '2026-11-28 UTC+05: 00 GMT+23:59'],
  ['28 November 26 UTC+05:00.5 GMT+24:00', '28 November 26 UTC+05:00.5 GMT+23:59'],
  ['28 November 26 UTC+05:00:00.0 GMT+24:00', '28 November 26 UTC+05:00:00.0 GMT+23:59'],
  ['28 November 26 UTC+05:00:000 GMT+24:00', '28 November 26 UTC+05:00:000 GMT+23:59'],
  ['2026-11-28 UTC+5GMT+24:00', '2026-11-28 UTC+5GMT+23:59'],
  ['2026.11.8UTC+5 GMT+24:00', '2026.11.8UTC+5 GMT+23:59'],
  ['2026.11.8UTC+5GMT+24:00', '2026.11.8UTC+5GMT+23:59'],
  ['2026-11-28 (label) UTC+5 GMT+24:00', '2026-11-28 (label) UTC+5 GMT+23:59'],
  ['2026-11-28 UT (note) +05:00 GMT+24:00', '2026-11-28 UT (note) +05:00 GMT+23:59'],
  ['28 November 26 UTC+5 UT-4 GMT+24:00', '28 November 26 UTC+5 UT-4 GMT+23:59'],
  // Compact final offsets. +2359 and +025 are real instants; +2400 and +2360 are not.
  ['2026.11.8 GMT+2400', '2026.11.8 GMT+2359'],
  ['2026.11.8 GMT+2360', '2026.11.8 GMT+23:59'],
  ['2026.11.8 GMT-2400', '2026.11.8 GMT-2359'],
  ['8 January 26 GMT+2400', '8 January 26 GMT+2359'],
  ['8 January 26 GMT+2360', '8 January 26 GMT+025'],
  ['2026 Nov 28 GMT+2400', '2026 Nov 28 GMT+2359'],
  ['2026/11/28 GMT+2360', '2026/11/28 GMT+2359'],
  ['11/28/7 GMT+2400', '11/28/7 GMT+2359'],
  ['2026-11- 8 GMT+2400', '2026-11- 8 GMT+2359'],
  ['Jan 8 2026 GMT+2360', 'Jan 8 2026 GMT+2359'],
  ['2026-11-28 GMT+2400', '2026-11-28 GMT+2359'],
  ['2026-11-28 GMT+2360', '2026-11-28 GMT+025'],
  ['8 January 26 UTC+0500.5 GMT+24:00', '8 January 26 UTC+0500.5 GMT+23:59'],
  // One-digit hours. +9:900 is 24 hours; +9:59 is a real offset.
  ['8 January 26 GMT+9:900', '8 January 26 GMT+9:59'],
  ['8 January 26 GMT+09:900', '8 January 26 GMT+09:59'],
  ['8 January 26 GMT-9:900', '8 January 26 GMT-9:59'],
  ['8 January 26 GMT-09:900', '8 January 26 GMT-09:59'],
  ['2026 Nov 28 GMT+9:901', '2026 Nov 28 GMT+9:59'],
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

test('round 26 date-only offset families keep valid instants and reject 24-hour finals', () => {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone

      for (const [invalid, valid] of OFFSET_FAMILIES) {
        if (!isEpochFallback(invalid, epoch)) failures.push(`${zone}: invalid offset was not an epoch tie: ${invalid}`)
        const nativeMillis = Date.parse(valid)
        const expected = Number.isFinite(nativeMillis) ? new Date(nativeMillis).toISOString() : ''
        if (!expected || !sameInstant(valid, expected) || sameInstant(valid, epoch.created_at)) {
          failures.push(`${zone}: valid control did not keep its native instant: ${valid}`)
        }
      }

      // Guarded rows tie at the epoch even when the calendar and prefix differ.
      const invalidTies = [
        '2026 Nov 28 GMT+24:00',
        '2026/11/8 Z+05:00 GMT+24:00',
        '2026.11.8 GMT+2400',
        '8 January 26 GMT+9:900',
      ]
      for (const createdAt of invalidTies) {
        if (!sameInstant(createdAt, epoch.created_at)) failures.push(`${zone}: invalid row did not tie with epoch: ${createdAt}`)
        if (!sameInstant(createdAt, invalidTies[0])) failures.push(`${zone}: invalid rows did not tie: ${createdAt}`)
      }

      // Compact and colon spellings of the same instant tie, and sort ahead of the epoch.
      const compact = '2026.11.8 GMT+2359'
      const colon = '2026.11.8 GMT+23:59'
      if (!sameInstant(compact, colon)) failures.push(`${zone}: compact and colon offsets did not tie`)
      const newer = { id: '9', created_at: compact }
      if ([epoch, newer].sort(compare).map(({ id }) => id).join(',') !== '9,10') {
        failures.push(`${zone}: valid compact offset did not sort ahead of the epoch`)
      }

      // A parenthetical out-of-range offset is ignored by native parsing and must stay a real date.
      const noted = 'Nov 28, 2026 (GMT+24:00)'
      const notedMillis = Date.parse(noted)
      const notedInstant = Number.isFinite(notedMillis) ? new Date(notedMillis).toISOString() : ''
      if (!notedInstant || !sameInstant(noted, notedInstant) || sameInstant(noted, epoch.created_at)) {
        failures.push(`${zone}: parenthetical offset swallowed a valid date`)
      }

      const low = { id: '9007199254740992', created_at: 'Saturday, Nov 28, 2026 GMT+24:00' }
      const high = { id: '9007199254740993', created_at: '1970-01-01T00:00:00Z' }
      if (compare(low, { ...low, created_at: high.created_at }) !== 0 || [low, high].sort(compare)[0] !== high) {
        failures.push(`${zone}: epoch tie did not break by descending numeric id`)
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.equal(failures.length, 0, `${failures.length} failures:\n${failures.slice(0, 30).join('\n')}`)
})
