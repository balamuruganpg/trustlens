import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = { id: '10', created_at: '1970-01-01T00:00:00.000Z' }

const cases = [
  ['F1', '2026-11-28T15:04:05+01:3(x)0.25', '9,10', '2026-11-28T13:34:04.750Z'],
  ['F1', '2026-11-28T15:04:05+01(x)30.25', '9,10', '2026-11-28T13:34:04.750Z'],
  ['F1', '2026-11-28T15:04:05+01:3(x)0.25 UTC', '9,10', '2026-11-28T15:04:05.000Z'],
  ['F2', '28 Nov 2026 15:04:05 GMT+01(x)3045', '9,10', '2026-11-28T13:33:20.000Z'],
  ['F2', '28 Nov 2026 15:04:05 GMT+01304(x)5', '9,10', '2026-11-28T13:33:20.000Z'],
  ['F2', '28 Nov 2026 15:04:05 GMT+0(x)1:30', '9,10', '2026-11-28T13:34:05.000Z'],
  ['F3', '2026-11-28T15:04:05 GMT+(x)01:30', '9,10', '2026-11-28T13:34:05.000Z'],
  ['F3', '2026-11-28 15:04:05 GMT+(x)01:30', '9,10', '2026-11-28T13:34:05.000Z'],
  ['F3', '2026-11-28T15:04:05 GMT-(x)013045', '9,10', '2026-11-28T16:34:50.000Z'],
  ['F4', '2026-11-28T15:04:05 GMT+013045.2(x)5', '9,10', '2026-11-28T13:33:19.750Z'],
  ['F4', '2026-11-28T15:04:05 GMT+01:30:45.2(x)5', '9,10', '2026-11-28T13:33:19.750Z'],
  ['F4', '2026-11-28T15:04:05 GMT+013045.(x)25', '9,10', '2026-11-28T13:33:19.750Z'],
  ['F5', '0001-11-28 15:04:05 GMT+00(x) GMT', '10,9', '0001-11-28T15:04:05.000Z'],
  ['F6', '202(x)61128T15:04:05.123456Z', '9,10', '2026-11-28T15:04:05.123456Z'],
  ['F7', '2026.11.2(x)8 15:04:05.123456 GMT', '9,10', '2026-11-28T15:04:05.123456Z'],
  ['F8', '28 Nov 2026 15:04:05.1(x)25 GMT', '9,10', '2026-11-28T15:04:05.125Z'],
  ['F8', '28 Nov 2026 15:04:05.123(x)456 GMT', '9,10', '2026-11-28T15:04:05.123456Z'],
  ['F8', '28 Nov 2026 15:04:05.123(x)456-1:2', '9,10', '2026-11-28T16:06:05.123456Z'],
  ['F8', '28 Nov 2026 15:04:05.(x)123456 GMT', '9,10', '2026-11-28T15:04:05.123456Z'],
]

for (const [finding, createdAt, expectedOrder, instant] of cases) {
  test(`round 36 ${finding} recovers ${createdAt}`, () => {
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
