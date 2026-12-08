import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = { id: '10', created_at: '1970-01-01T00:00:00.000Z' }
const CLOCK_UTC = '2026-11-28T15:04:05.000Z'
const CLOCK_FRACTION = '2026-11-28T15:04:05.123456Z'
const OFFSET_QUARTER = '2026-11-28T13:34:04.750Z'
const OFFSET_SECOND = '2026-11-28T13:33:19.750Z'
const OFFSET_FRACTION_CLOCK = '2026-11-28T13:34:05.123456Z'
const DATE_ONLY = '2026-11-28T00:00:00.000Z'
const EST = '2026-11-28T20:04:05.000Z'
const EST_FRACTION = '2026-11-28T20:04:05.123456Z'
const EDT_FRACTION = '2026-11-28T19:04:05.1234Z'
const CST = '2026-11-28T21:04:05.000Z'
const CDT = '2026-11-28T20:04:05.000Z'
const MST = '2026-11-28T22:04:05.000Z'
const MDT = '2026-11-28T21:04:05.000Z'
const PDT = '2026-11-28T22:04:05.000Z'
const PST = '2026-11-28T23:04:05.123456Z'

const cases = [
  ['F1', '2026-1(x)1-28T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F1', '2026-11-2(x)8T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F1', '2026-11-2(x)8 15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F1', '2026-1(a(b))1-2(c(d))8T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F1', '2026-1(x)1-28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F1', '2026-0(x)1-28T15:04:05Z', '9,10', '2026-01-28T15:04:05.000Z'],
  ['F1', '2026-11-2(x)8T15:04:05+01:30', '9,10', '2026-11-28T13:34:05.000Z'],
  ['F1', '2026-11-2(x)8T15:04:05.123456+01:30', '9,10', OFFSET_FRACTION_CLOCK],
  ['F1', '2026-11-2(x)8', '9,10', DATE_ONLY],
  ['F1', '0001-11-2(x)8 15:04:05 GMT+00', '10,9', '0001-11-28T15:04:05.000Z'],
  ['F1', '0099-1(x)1-28T15:04:05Z', '10,9', '0099-11-28T15:04:05.000Z'],
  ['F1', '+002026-11-2(x)8T15:04:05Z', '9,10', CLOCK_UTC],
  ['F2', '+0020(x)26-W48-6T15:04:05Z', '9,10', CLOCK_UTC],
  ['F2', '+0020(x)26-11-28T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F2', '+0020(x)26-11-28 15:04:05Z', '9,10', CLOCK_UTC],
  ['F3', '2026-11-28T15:04:05 E(x)ST', '9,10', EST],
  ['F3', '2026-11-28 15:04:05 E(x)ST', '9,10', EST],
  ['F3', '2026-11-28T15:04:05.123456 P(x)ST', '9,10', PST],
  ['F3', '2026-11-28 15:04:05 ES(x)T', '9,10', EST],
  ['F3', '28 Nov 2026 15:04:05 E(x)ST', '9,10', EST],
  ['F3', '2026-11-28 15:04:05.1234 E(x)DT', '9,10', EDT_FRACTION],
  ['F3', '2026-11-28 15:04:05 C(x)ST', '9,10', CST],
  ['F3', '2026-11-28 15:04:05 CD(x)T', '9,10', CDT],
  ['F3', '2026-11-28 15:04:05 M(x)ST', '9,10', MST],
  ['F3', '2026-11-28 15:04:05 MD(x)T', '9,10', MDT],
  ['F3', '2026-11-28 15:04:05 P(x)DT', '9,10', PDT],
  ['F3', '2026-11-28T15:04:05 C(x)ST', '9,10', CST],
  ['F3', '2026-11-28 15:04:05 e(x)st', '9,10', EST],
  ['F3', '2026-11-28 15:04:05.123456 E(x)ST', '9,10', EST_FRACTION],
  ['F3', '28 Nov 2026 15:04:05.123456 P(x)ST', '9,10', PST],
  ['F4', '2026-11-28T15:04:05(x),123456Z', '9,10', CLOCK_FRACTION],
  ['F4', '2026-11-28T15:04:05+01:30(x),25', '9,10', OFFSET_QUARTER],
  ['F4', '2026-11-28 15:04:05(x),123456Z', '9,10', CLOCK_FRACTION],
  ['F4', '2026-11-28T15:04:05 GMT+01:30(x),25', '9,10', OFFSET_QUARTER],
  ['F4', '2026-11-28T15:04:05+01:30:45(x),25', '9,10', OFFSET_SECOND],
  ['F4', '2026-W48-6T15:04:05(x),123456Z', '9,10', CLOCK_FRACTION],
  ['F4', '2026-11-28T15:04:05(x),123456+01:30', '9,10', OFFSET_FRACTION_CLOCK],
]

for (const [finding, createdAt, expectedOrder, instant] of cases) {
  test(`round 38 ${finding} recovers ${createdAt}`, () => {
    const originalTimeZone = process.env.TZ
    const row = { id: '9', created_at: createdAt }
    const reference = { ...row, created_at: instant }
    const failures: string[] = []

    try {
      for (const zone of HOST_TIME_ZONES) {
        process.env.TZ = zone
        const order = [EPOCH, row].sort(compare).map(({ id }) => id).join(',')
        const exact = compare(row, reference) === 0 && compare(reference, row) === 0
        if (order !== expectedOrder || !exact) {
          failures.push(`${zone} expected ${expectedOrder} at ${instant} (order ${order}, instant match ${exact})`)
        }
      }
    } finally {
      if (originalTimeZone === undefined) delete process.env.TZ
      else process.env.TZ = originalTimeZone
    }

    assert.deepEqual(failures, [])
  })
}
