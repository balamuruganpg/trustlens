import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York'] as const
const EPOCH = '1970-01-01T00:00:00.000Z'
const MIDNIGHT = '2026-11-28T00:00:00.000Z'
const SECOND = '2026-11-28T15:04:05.000Z'
const PRECISE = '2026-11-28T15:04:05.123456789Z'
const HOST_CLOCK = {
  UTC: SECOND,
  'Asia/Kathmandu': '2026-11-28T09:19:05.000Z',
  'America/New_York': '2026-11-28T20:04:05.000Z',
}

function checkCases(cases: [createdAt: string, expected: string | typeof HOST_CLOCK][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, expected] of cases) {
        const instant = typeof expected === 'string' ? expected : expected[zone]
        const row = { id: '9', created_at: createdAt }
        const reference = { ...row, created_at: instant }
        const message = `${zone} ${createdAt} should equal ${instant}`
        const expectedOrder = Date.parse(instant) > 0 ? ['9', '10'] : ['10', '9']
        assert.deepEqual([epoch, row].sort(compare).map(({ id }) => id), expectedOrder, message)
        assert.equal(compare(row, reference), 0, message)
        assert.equal(compare(reference, row), 0, message)
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
}

test('round 32 a clock comment preserves unprefixed offset seconds', () => {
  checkCases([
    ['2026-11-28 15:04:05 (x) -00:00:01', '2026-11-28T15:04:06.000Z'],
    ['2026-11-28 15:04:05 (x) +00:00:01', '2026-11-28T15:04:04.000Z'],
    ['2026-11-28 15:04:05 (x) GMT-00:00:01', '2026-11-28T15:04:06.000Z'],
    ['2026-11-28 15:04:05 (x) -01:30', '2026-11-28T16:34:05.000Z'],
  ])
})

test('round 32 a trailing bare UTC zone wins after a supported short offset', () => {
  checkCases([
    ['2026-11-28T15:04:05.123456789 gmt+00 GMT', PRECISE],
    ['2026-11-28T15:04:05.123456789 GMT+01 UTC', PRECISE],
    ['2026-11-28 15:04:05.123456789 GMT+01 UTC', PRECISE],
    ['2026-11-28T15:04:05.123456789 GMT+23:59 UTC', PRECISE],
    ['2026-11-28T15:04:05.123456789Z+00:00:01.5 UTC', PRECISE],
    ['2026-11-28T15:04:05.123456789 GMT+24:00 UTC', EPOCH],
  ])
})

test('round 32 a comment before a lone bare UTC zone keeps the clock', () => {
  checkCases([
    ['2026-11-28 15:04:05(GMT+00) GMT', SECOND],
    ['2026-11-28T15:04:05.123456789(GMT+00) GMT', PRECISE],
    ['2026-11-28 15:04:05 (GMT+00) GMT', SECOND],
    ['2026-11-28T15:04:05.123456789 GMT', PRECISE],
  ])
})

test('round 32 a comment after the sign preserves a Z offset with seconds', () => {
  checkCases([
    ['2026-11-28T15:04:05Z+(x)00:00:01', '2026-11-28T15:04:04.000Z'],
    ['2026-11-28T15:04:05.123456789Z+(x)00:00:01', '2026-11-28T15:04:04.123456789Z'],
    ['2026-11-28T15:04:05Z+(x)00:00:01 UTC', SECOND],
    ['2026-11-28T15:04:05Z(x)+00:00:01', '2026-11-28T15:04:04.000Z'],
  ])
})

test('round 32 a separator comment preserves a zoned clock in an early ISO year', () => {
  checkCases([
    ['0001-11-28(x) 15:04:05 GMT+00', '0001-11-28T15:04:05.000Z'],
    ['0098-11-28 (x) 15:04:05 GMT+00', '0098-11-28T15:04:05.000Z'],
    ['0001-11-28(x) 15:04:05', '0001-11-28T15:04:05.000Z'],
    ['0001-11-28(x)T15:04:05Z', '0001-11-28T15:04:05.000Z'],
  ])
})

test('round 32 an internal calendar comment keeps the date, clock, and zone', () => {
  checkCases([
    ['2026-11-(x)28 15:04:05', SECOND],
    ['0098-11-(x)28 15:04:05 GMT+00', '0098-11-28T15:04:05.000Z'],
    ['2026-11-(x)28 15:04:05 GMT+000001', '2026-11-28T15:04:04.000Z'],
    ['2026(x)-11-28T15:04:05.123456789Z', PRECISE],
    ['2026-11-(x)28 GMT+000000', MIDNIGHT],
  ])
})

test('round 32 a bare GMT suffix preserves an early date with an internal comment', () => {
  checkCases([
    ['0001-(x)11-28 GMT', '0001-11-28T00:00:00.000Z'],
    ['0001-(x)11-28', '0001-11-28T00:00:00.000Z'],
  ])
})

test('round 32 comments beside dot and underscore separators preserve the clock', () => {
  checkCases([
    ['2026-11-28.(x)15:04:05', SECOND],
    ['2026-11-28_(x)15:04:05', SECOND],
    ['2026-11-28(x).15:04:05', SECOND],
    ['2026-11-28(x)_(y)15:04:05.123456789', PRECISE],
  ])
})

test('round 32 trailing comments preserve compact and ISO week dates', () => {
  checkCases([
    ['20261128(x)', MIDNIGHT],
    ['2026-W48-6(x)', MIDNIGHT],
  ])
})

test('round 32 a slash before a legacy clock preserves sub-millisecond digits', () => {
  checkCases([
    ['2026.11.28(x)/15:04:05.123456 GMT+23:59', '2026-11-27T15:05:05.123456Z'],
    ['Nov 28 2026(x)/15:04:05.123456 GMT+00', '2026-11-28T15:04:05.123456Z'],
    ['2026.11.28/15:04:05.123456 GMT+23:59', '2026-11-27T15:05:05.123456Z'],
    ['2026.11.28/(x)15:04:05.123456 GMT+23:59', '2026-11-27T15:05:05.123456Z'],
    ['Nov 28 2026(x) 15:04:05.123456 GMT+00', '2026-11-28T15:04:05.123456Z'],
    ['2026.11.28/(x)15:04:05', HOST_CLOCK],
  ])
})

test('round 32 retains offset range rejection, supported offsets, and the two-comment native clock', () => {
  checkCases([
    ['2026-11-28 15:04:05 GMT+26(a(b)GMT+00)(c)(d)', EPOCH],
    ['2026-11-28 15:04:05 GMT+26(a(b)GMT+00)(c)(d) UTC', EPOCH],
    ['2026-11-28 15:04:05 GMT+00000', EPOCH],
    ['2026-11-28 15:04:05 GMT+00000 GMT', EPOCH],
    ['2026-11-28 15:04:05 (x) GMT+00001', EPOCH],
    ['2026-11-28 15:04:05 GMT+00001 UTC', EPOCH],
    ['2026-11-28 15:04:05 (x) GMT+23:59', '2026-11-27T15:05:05.000Z'],
    ['2026-11-28 15:04:05 (GMT+24:00) (UTC+30:00)', HOST_CLOCK],
  ])
})
