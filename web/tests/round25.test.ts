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

const NEW_DATE_ONLY_FORMS = [
  '11/28/6 GMT+24:00',
  '2026.11.28 GMT+24:00',
  '2026- 1-8 GMT+24:00',
  '28 Nov 2026 GMT+24:00',
  'Nov 28, 2026 GMT+24:00',
  // These one-digit-field neighbors were held by review 24.
  '2026-11-8 GMT+24:00',
  '2026-1-28 GMT+24:00',
]

const NEW_INTERVENING_OFFSET_FORMS = [
  '2026-11-28 UTC+05:00 GMT+24:00',
  '2026-11-28 UTC+05 GMT+24:00',
  '2026-11-28 UTC-04:00 GMT+24:00',
  '2026-11-28 GMT+05:00 UTC+24:00',
  '2026-11-28 UT-04:00 GMT+24:00',
  '2026-11-28 UTC+05:00 GMT+24:00 PST',
]

const HELD_INVALID_FORMS = [
  // Round 23/24 guarded forms.
  '11/28/26 GMT+24:00',
  '2026-1-8 GMT+24:00',
  '2026-11-28T00:00:00 GMT+24:00',
  '20261128 GMT+24:00',
  '2026-W48-6 GMT+24:00',
  '2026-11-28 +01:00 GMT+24:00',
  '2026-11-28 -05:00 GMT+24:00',
  '2026-11-28 A GMT+24:00',
  '2026-11-28 GMT+24:00 PST',
  '2026-11-28 GMT+24:00 PST (label)',
  '2026-11-28 GMT+24:00 (label) PST',
  // Lowercase, repeated, and mixed intervening names and abbreviations.
  '2026-11-28 z GMT+24:00',
  '2026-11-28 pst GMT+24:00',
  '2026-11-28 GMT GMT+24:00',
  '2026-11-28 UTC UTC+00:00 GMT+24:00',
  '2026-11-28 PST UTC GMT+24:00',
  '2026-11-28 UTC+00:00 GMT+24:00',
  '2026-11-28 GMT+00:00 UTC+24:00',
  '2026-11-28 UT+0000 GMT+24:00',
  // Exact boundary and trailing-label variants.
  '2026-11-28 GMT+24 GMT',
  '2026-11-28 UTC+24:00:00 (label)',
  '2026-11-28 UT+2400 PST',
]

const VALID_BELOW_BOUNDARY_FORMS = [
  '2026-11-28 GMT+23:59',
  '2026-11-28 UTC+23:59',
  '2026-11-28 GMT-23:59',
  '11/28/6 GMT+23:59',
  '2026.11.28 GMT+23:59',
  '28 Nov 2026 GMT+23:59',
  'Nov 28, 2026 GMT+23:59',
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

test('round 25 date-only offset findings and held shapes in all host time zones', () => {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone

      for (const createdAt of [...NEW_DATE_ONLY_FORMS, ...NEW_INTERVENING_OFFSET_FORMS, ...HELD_INVALID_FORMS]) {
        if (!isEpochFallback(createdAt, epoch)) failures.push(`${zone}: did not tie and sort as epoch: ${createdAt}`)
      }

      // Different guarded spellings of the same invalid date all tie at the fallback instant.
      const tieForms = [
        '11/28/6 GMT+24:00',
        '2026.11.28 GMT+24:00',
        '2026-11-28 UTC+05:00 GMT+24:00',
      ]
      for (const createdAt of tieForms) {
        if (!sameInstant(createdAt, epoch.created_at)) failures.push(`${zone}: did not tie with epoch: ${createdAt}`)
      }

      for (const createdAt of VALID_BELOW_BOUNDARY_FORMS) {
        const nativeMillis = Date.parse(createdAt)
        const expected = Number.isFinite(nativeMillis) ? new Date(nativeMillis).toISOString() : ''
        if (!expected || !sameInstant(createdAt, expected) || sameInstant(createdAt, epoch.created_at)) {
          failures.push(`${zone}: valid below-boundary date did not parse normally: ${createdAt}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.equal(failures.length, 0, `${failures.length} failures:\n${failures.slice(0, 30).join('\n')}`)
})
