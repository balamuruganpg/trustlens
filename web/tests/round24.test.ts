import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = [
  'UTC',
  'Europe/Berlin',
  'Asia/Kathmandu',
  'Pacific/Chatham',
  'America/St_Johns',
]

const LOOSE_DATE_FORMS = [
  '11/28/26GMT+24:00',
  '11/28/26 GMT+24:00',
  '2026-1-8GMT+24:00',
  '2026-1-8 GMT+24:00',
]

const INTERVENING_ZONE_FORMS = [
  '2026-11-28 Z GMT+24:00',
  '2026-11-28 z GMT+24:00',
  ...['MST', 'MDT', 'PDT', 'CDT', 'CST', 'PST', 'EST', 'EDT']
    .map((token) => `2026-11-28 ${token} GMT+24:00`),
  '2026-11-28 GMT GMT+24:00',
  '2026-11-28 UTC UTC+24:00',
  '2026-11-28 UT UT+24:00',
  '2026-11-28 UTC GMT+24:00',
  '2026-11-28 UTC+00:00 GMT+24:00',
  '2026-11-28 GMT+00:00 UTC+24:00',
  '2026-11-28 UT+0000 GMT+24:00',
]

const INVALID_OFFSET_SPELLINGS = [
  '+24:00',
  '+24:60',
  '+23:59:60',
  '+24.75',
  '+24.25',
  '+24.',
  '-24:00',
  '-99:00',
  '+2401',
  '+24 00 00',
  '+24',
  '+24.0',
  '+24:00:00',
  '+24:00.0',
  '+24 00',
  '+2400',
  '+240000',
  '+24.5',
  '+25:00',
  '+26:00',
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

test('round 24 date-only offset findings and held shapes in all host time zones', () => {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone

      for (const createdAt of [...LOOSE_DATE_FORMS, ...INTERVENING_ZONE_FORMS]) {
        if (!isEpochFallback(createdAt, epoch)) failures.push(`${zone}: did not tie and sort as epoch: ${createdAt}`)
      }

      for (const dateSeparator of ['', ' ']) {
        for (const zoneName of ['GMT', 'UTC', 'UT']) {
          for (const offset of INVALID_OFFSET_SPELLINGS) {
            const createdAt = `2026-11-28${dateSeparator}${zoneName}${offset}`
            if (!isEpochFallback(createdAt, epoch)) failures.push(`${zone}: did not use epoch fallback: ${createdAt}`)
          }
        }
      }

      // These date-only shapes were held by review 23 and must keep their existing fallback.
      for (const createdAt of [
        '2026-11-28T00:00:00 GMT+24:00',
        '20261128 GMT+24:00',
        '2026-W48-6 GMT+24:00',
        '2026-11-28 +01:00 GMT+24:00',
        '2026-11-28 -05:00 GMT+24:00',
        '2026-11-28 A GMT+24:00',
        '2026-11-28 GMT+24:00 PST',
        '2026-11-28 GMT+24:00 PST (label)',
        '2026-11-28 GMT+24:00 (label) PST',
      ]) {
        if (!isEpochFallback(createdAt, epoch)) failures.push(`${zone}: held fallback changed: ${createdAt}`)
      }

      // Valid date-only forms must retain the timestamp produced by native Date.parse.
      for (const createdAt of [
        '2026-11-28',
        '2026-11-28 GMT',
        '2026-11-28 GMT+23:59',
        '2026-11-28 UTC+23:59',
        '11/28/26',
        '11/28/26 GMT+23:59',
        '2026-1-8',
        '2026-1-8 GMT+23:59',
      ]) {
        const nativeMillis = Date.parse(createdAt)
        const expected = Number.isFinite(nativeMillis) ? new Date(nativeMillis).toISOString() : ''
        if (!expected || !sameInstant(createdAt, expected) || sameInstant(createdAt, epoch.created_at)) {
          failures.push(`${zone}: valid date-only timestamp did not parse normally: ${createdAt}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.equal(failures.length, 0, `${failures.length} failures:\n${failures.slice(0, 20).join('\n')}`)
})
