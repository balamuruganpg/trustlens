import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = { id: '10', created_at: '1970-01-01T00:00:00.000Z' }
const OFFSET_QUARTER = '2026-11-28T13:34:04.750Z'
const OFFSET_SECOND = '2026-11-28T13:33:19.750Z'
const OFFSET_MINUTE = '2026-11-28T13:34:05.000Z'
const OFFSET_EXACT = '2026-11-28T13:33:20.000Z'
const CLOCK_UTC = '2026-11-28T15:04:05.000Z'
const CLOCK_FRACTION = '2026-11-28T15:04:05.123456Z'

const cases = [
  ['F1', '2026-11-28T15:04:05+01:30.(x)25', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+0130.(x)25', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+01:30.2(x)5', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+0130.2(x)5', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+01:30:45.(x)25', '9,10', OFFSET_SECOND],
  ['F1', '2026-11-28T15:04:05+01:30:45.2(x)5', '9,10', OFFSET_SECOND],
  ['F1', '2026-11-28T15:04:05+013045.(x)25', '9,10', OFFSET_SECOND],
  ['F1', '2026-11-28T15:04:05+01:30,(x)25', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+01:30.(x)25 UTC', '9,10', CLOCK_UTC],
  ['F1', '2026-11-28T15:04:05+01:30.2(x)5 UTC', '9,10', CLOCK_UTC],
  ['F1', '2026-11-28T15:04:05+01:3(x)0.(y)25', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05+01:30:4(x)5.2(y)5', '9,10', OFFSET_SECOND],
  ['F1', '2026-11-28T15:04:05+(x)01:30.(y)25', '9,10', OFFSET_QUARTER],
  ['F1', '2026-11-28T15:04:05.123456+01:30.(x)25', '9,10', '2026-11-28T13:34:04.873456Z'],
  ['F1', '0001-11-28 15:04:05+01:30.(x)25', '10,9', '0001-11-28T13:34:04.750Z'],
  ['F1', '2026-11-28T15:04:05+01:30.(a(b))25', '9,10', OFFSET_QUARTER],
  ['F2', '2026-11-28T15:04:05 GMT+01:30:(x)45', '9,10', OFFSET_EXACT],
  ['F2', '2026-11-28 15:04:05 GMT+01:30:(x)45', '9,10', OFFSET_EXACT],
  ['F2', '2026-11-28T15:04:05 GMT+01:(x)30:45', '9,10', OFFSET_EXACT],
  ['F2', '2026-11-28T15:04:05 GMT+01:30(x):45', '9,10', OFFSET_EXACT],
  ['F2', '2026-11-28T15:04:05 GMT+1:2:(x)3', '9,10', '2026-11-28T14:02:02.000Z'],
  ['F2', '2026-11-28T15:04:05 GMT+23:59:(x)59', '9,10', '2026-11-27T15:04:06.000Z'],
  ['F2', '2026-11-28T15:04:05 GMT+23:59(x):59', '9,10', '2026-11-27T15:04:06.000Z'],
  ['F2', '2026-11-28T15:04:05 GMT+23:(x)59:59', '9,10', '2026-11-27T15:04:06.000Z'],
  ['F2', '2026-11-28T15:04:05 GMT+01:30:(a(b))45', '9,10', OFFSET_EXACT],
  ['F3', '2026-11-28T15:04:05+01:(x)30', '9,10', OFFSET_MINUTE],
  ['F3', '2026-11-28T15:04:05+01:(x)30.25', '9,10', OFFSET_QUARTER],
  ['F3', '2026-11-28T15:04:05+01:30:(x)45', '9,10', OFFSET_EXACT],
  ['F3', '2026-11-28T15:04:05+01:30(x):45', '9,10', OFFSET_EXACT],
  ['F4', '28 Nov 2026 15:04:05 GMT+23:5(x)9', '9,10', '2026-11-27T15:05:05.000Z'],
  ['F4', '28 Nov 2026 15:04:05 GMT+01:3(x)0', '9,10', OFFSET_MINUTE],
  ['F4', '28 Nov 2026 15:04:05 GMT+12:3(x)4', '9,10', '2026-11-28T02:30:05.000Z'],
  ['F4', '28 Nov 2026 15:04:05 GMT+23:0(x)1', '9,10', '2026-11-27T16:03:05.000Z'],
  ['F5', '202(x)6-11-28T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F5', '202(x)6-11-28 15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F5', '202(x)6-11-28T15:04:05.123456+01:30', '9,10', '2026-11-28T13:34:05.123456Z'],
  ['F5', '202(x)6-W48-6T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F5', '202(x)6W486T15:04:05.123456Z', '9,10', CLOCK_FRACTION],
  ['F5', '2(x)026.11.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F5', '20(x)26.11.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F5', '202(x)6.11.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F5', '20(x)26/11/28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F5', '20(a(b))26.11.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026.1(x)1.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026.1(x)1.2(y)8 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026.1(a(b))1.28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026/1(x)1/28 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026/11/2(x)8 15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F6', '2026/11/2(x)8/15:04:05.123456 GMT', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05 GM(x)T', '9,10', CLOCK_UTC],
  ['F7', '2026-11-28T15:04:05.123456 GM(x)T', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05.123456 G(x)MT', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05.123456 gm(x)t', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05.123456 G(x)M(y)T', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05.123456 UT(x)C', '9,10', CLOCK_FRACTION],
  ['F7', '2026-11-28T15:04:05.123456 U(x)TC', '9,10', CLOCK_FRACTION],
  ['F7', '28 Nov 2026 15:04:05 GM(x)T', '9,10', CLOCK_UTC],
  ['F7', '28 Nov 2026 15:04:05.123456 GM(x)T', '9,10', CLOCK_FRACTION],
  ['F7', '28 Nov 2026 15:04:05.123456 UT(x)C', '9,10', CLOCK_FRACTION],
  ['F7', '28 Nov 2026 15:04:05 GMT+01:30 GM(x)T', '9,10', CLOCK_UTC],
  ['F7', '28 Nov 2026 15:04:05 GMT+01:30 UT(x)C', '9,10', CLOCK_UTC],
  ['F7', '2026.11.28 15:04:05.123456 GM(x)T', '9,10', CLOCK_FRACTION],
  ['F7', '0001-11-28 15:04:05 GMT+00 GM(x)T', '9,10', '2028-01-11T15:04:05.000Z'],
  ['F7', '0001-11-28 15:04:05 GMT+00 UT(x)C', '9,10', '2028-01-11T15:04:05.000Z'],
]

for (const [finding, createdAt, expectedOrder, instant] of cases) {
  test(`round 37 ${finding} recovers ${createdAt}`, () => {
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
