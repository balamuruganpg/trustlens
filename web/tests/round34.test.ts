import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00.000Z'
const SECOND = '2026-11-28T15:04:05.000Z'
const PRECISE = '2026-11-28T15:04:05.123456Z'

function checkCases(cases: [createdAt: string, instant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, expected] of cases) {
        const instant = expected === 'native' ? new Date(createdAt).toISOString() : expected
        const row = { id: '9', created_at: createdAt }
        const reference = { ...row, created_at: instant }
        const expectedOrder = Date.parse(instant) > 0 ? '9,10' : '10,9'
        const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
        const exact = compare(row, reference) === 0 && compare(reference, row) === 0
        if (order !== expectedOrder || !exact) {
          failures.push(`${zone} ${createdAt} should sort ${expectedOrder} at ${instant} (order ${order}, instant match ${exact})`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.deepEqual(failures, [])
}

test('round 34 F1 reads short signed Z offsets through a sign comment', () => {
  checkCases([
    ['2026-11-28T15:04:05Z+(x)01:30', '2026-11-28T13:34:05.000Z'],
    ['2026-11-28T15:04:05Z+01:30', '2026-11-28T13:34:05.000Z'],
    ['2026-11-28 15:04:05Z+(x)01:30', '2026-11-28T13:34:05.000Z'],
    ['2026-11-28T15:04:05Z+(x)01:30:45', '2026-11-28T13:33:20.000Z'],
  ])
})

test('round 34 F2 reads named six-digit offsets as hours, minutes, and seconds', () => {
  checkCases([
    ['2026-11-28T15:04:05(x) GMT+000024.25', '2026-11-28T15:03:40.750Z'],
    ['2026-11-28T15:04:05(x) GMT-013045.125', '2026-11-28T16:34:50.125Z'],
    ['2026-11-28T15:04:05 GMT+013045 UTC', SECOND],
    ['2026-11-28T15:04:05(x) GMT+000023.25', '2026-11-28T15:03:41.750Z'],
    ['2026-11-28 15:04:05 GMT+000024', '2026-11-28T15:03:41.000Z'],
    ['2026-11-28T15:04:05 GMT-240000.125 UTC', EPOCH],
    ['2026-11-28T15:04:05 GMT+235960 UTC', EPOCH],
  ])
})

test('round 34 F3 reads one-digit hours in short unprefixed offsets', () => {
  checkCases([
    ['2026-11-28T15:04:05.123456(x)+1:2', '2026-11-28T14:02:05.123456Z'],
    ['0001-11-28T15:04:05(x)-1:2', '0001-11-28T16:06:05.000Z'],
    ['0001-11-28 15:04:05(x)-1:2', '0001-11-28T16:06:05.000Z'],
    ['2026-11-28T15:04:05(x)+1:2', '2026-11-28T14:02:05.000Z'],
    ['2026-11-28T15:04:05+1:2', '2026-11-28T14:02:05.000Z'],
    ['2026-11-28 15:04:05(x)+1:2', '2026-11-28T14:02:05.000Z'],
  ])
})

test('round 34 F4 lets trailing UTC override a valid short unprefixed offset', () => {
  checkCases([
    ['2026-11-28T15:04:05+0130 UTC', SECOND],
    ['2026-11-28T15:04:05(x)+0130 UTC', SECOND],
    ['2026-11-28T15:04:05+01:30 UTC', SECOND],
    ['2026-11-28T15:04:05+2400 UTC', EPOCH],
    ['2026-11-28T15:04:05(x)-24:00 UTC', EPOCH],
  ])
})

test('round 34 F5 reads comments between the digits of compact months and ISO weeks', () => {
  checkCases([
    ['20261(x)128T15:04:05', SECOND],
    ['2026-W4(x)8-6T15:04:05', SECOND],
  ])
})

test('round 34 F6 reads clock fractions interrupted by a comment after the dot', () => {
  checkCases([
    ['2026/11/28.15:04:05.(x)123456 GMT', PRECISE],
    ['2026.11.28/15:04:05.(x)123456 GMT', PRECISE],
    ['2026-11-28T15:04:05.(x)123456Z', PRECISE],
    ['2026/11/28.(x)15:04:05.(x)123456 GMT', PRECISE],
    ['2026.11.(x)28/15:04:05.(x)123456 GMT', PRECISE],
  ])
})

test('round 34 F7 keeps early years when a clock comment precedes a short offset or abbreviation', () => {
  checkCases([
    ['0001-11-28 15:04:05 (x) +01:30', '0001-11-28T13:34:05.000Z'],
    ['0001-11-28 15:04:05 (x) EST', '0001-11-28T20:04:05.000Z'],
    ['0099-11-28 15:04:05 (x) +01:30', '0099-11-28T13:34:05.000Z'],
  ])
})

test('round 34 F8 keeps early years through comments inside named offsets', () => {
  checkCases([
    ['0001-11-28 15:04:05 GMT+1:(x)2', '0001-11-28T14:02:05.000Z'],
    ['0001-11-28(x) 15:04:05 GMT+1:(x)2', '0001-11-28T14:02:05.000Z'],
    ['0001-11-28 15:04:05 GMT+1(x):2', '0001-11-28T14:02:05.000Z'],
    ['0001-11-28 15:04:05 GMT+1:2:(x)3', '0001-11-28T14:02:02.000Z'],
    ['0001-11-28 15:04:05 GMT-(x)1:2', '0001-11-28T16:06:05.000Z'],
  ])
})

test('round 34 preserves offset range, host-time parsing, and unsupported date forms', () => {
  checkCases([
    ['2026-11-28 15:04:05 GMT+26(a(b)GMT+00)(c)(d)', EPOCH],
    ['2026-11-28 15:04:05 GMT+26(a(b)GMT+00)(c)(d) UTC', EPOCH],
    ['2026-11-28 15:04:05 GMT+00000', EPOCH],
    ['2026-11-28 15:04:05 (x) GMT+00000', EPOCH],
    ['2026-11-28 15:04:05 (x) GMT+23:59', 'native'],
    ['2026-11-28 15:04:05 (x)(y) GMT+23:59', 'native'],
    ['2026-11-28 15:04:05 GMT+01:(x)30', 'native'],
    ['2026-11-28 15:04:05 (GMT+24:00) (UTC+30:00)', 'native'],
    ['2026-3(x)32T15:04:05', EPOCH],
    ['2026-332T15:04:05', EPOCH],
    ['2026-(x)332', EPOCH],
    ['2026-332', EPOCH],
    ['2026.11.28_15:04:05.123456 GMT', EPOCH],
    ['2026/11/28_(x)15:04:05.123456 GMT', EPOCH],
    ['2026/11/28_15:04:05.123456 GMT', EPOCH],
    ['2026.11.28_15:04:05 GMT', EPOCH],
    ['2026/11/28_15:04:05 GMT', EPOCH],
    ['2026/11/28_15:04:05.(x)123456 GMT', EPOCH],
  ])
})

test('round 34 preserves native short offsets on space-separated and month-name clocks', () => {
  const cases: [string, 'native'][] = []
  for (const date of ['2026-11-28', '28 Nov 2026']) {
    for (const prefix of ['', 'GMT', 'UTC', 'UT', 'Z']) {
      for (const offset of ['+01:30', '-01:30', '+0130', '-0130', '+1:2', '-1:2', '+23:59', '-23:59']) {
        for (const comment of ['(x)', '(x)(y)', '(x(UTC+00))']) {
          cases.push([`${date} 15:04:05 ${comment} ${prefix}${offset}`, 'native'])
        }
      }
    }
  }
  checkCases(cases)
})
