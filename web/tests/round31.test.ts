import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00.000Z'
const MIDNIGHT = '2026-11-28T00:00:00.000Z'
const MINUTE = '2026-11-28T15:04:00.000Z'
const SECOND = '2026-11-28T15:04:05.000Z'
const PRECISE = '2026-11-28T15:04:05.123456Z'
const EARLY_MIDNIGHT = '0098-11-28T00:00:00.000Z'

function checkCases(cases: [createdAt: string, instant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, instant] of cases) {
        const row = { id: '9', created_at: createdAt }
        const reference = { ...row, created_at: instant }
        const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
        const expectedOrder = Date.parse(instant) > 0 ? '9,10' : '10,9'
        if (order !== expectedOrder || compare(row, reference) !== 0 || compare(reference, row) !== 0) {
          failures.push(`${zone} ${createdAt}: got order ${order}, expected ${expectedOrder} at ${instant}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.deepEqual(failures, [])
}

test('round 31 a comment between the clock and offset preserves offset seconds', () => {
  checkCases([
    ['2026-11-28 15:04:05 (a) GMT+000001', '2026-11-28T15:04:04.000Z'],
    ['2026-11-28 15:04:05.123456 (a) GMT+00:00:00.000', PRECISE],
    ['2026-11-28 15:04:05.123456 (a) GMT+23:59:59.999999', '2026-11-27T15:04:05.123457Z'],
    ['2026-11-28 15:04:05 (x(y) GMT+00)( )(Z) GMT+23:59', '2026-11-27T15:05:05.000Z'],
  ])
})

test('round 31 a trailing comment keeps a zone-less clock in UTC', () => {
  checkCases([
    ['2026-11-28 15:04 (GMT)', MINUTE],
    ['2026-11-28 15:04:05 (a)', SECOND],
    ['2026-11-28 15:04:05.123456(a(b)GMT+26)(c)', PRECISE],
  ])
})

test('round 31 a clock-attached signed Z preserves offset seconds on a whole-second clock', () => {
  checkCases([
    ['2026-11-28(x)15:04:05Z+00:00:00', SECOND],
    ['2026-11-28 15:04:05Z+000000(x)', SECOND],
    ['2026-11-28(x)15:04:05Z+00:00:01.123456', '2026-11-28T15:04:03.876544Z'],
    ['2026-11-28(x)15:04:05Z+00', SECOND],
    ['2026-11-28(x)15:04:05Z+0000', SECOND],
  ])
})

test('round 31 a comment before a named zero preserves an early ISO year', () => {
  checkCases([
    ['0098-11-28(x) GMT+00', EARLY_MIDNIGHT],
    ['0098-11-28(x) GMT+00:00:00', EARLY_MIDNIGHT],
    ['0098-11-28(x) GMT+000000', EARLY_MIDNIGHT],
  ])
})

test('round 31 a trailing comment keeps a date-only value at UTC midnight', () => {
  checkCases([
    ['2026-11-28(x)', MIDNIGHT],
    ['2026-11-28(x)(Z)', MIDNIGHT],
  ])
})

test('round 31 a comment inside an ISO date keeps its six-digit named zero', () => {
  checkCases([
    ['2026-(x)11-28 GMT+000000', MIDNIGHT],
    ['2026-(x)11-28 GMT+00:00:00.000', MIDNIGHT],
    ['2026-(x)11-28 GMT+00000', EPOCH],
  ])
})

test('round 31 comments beside an explicit separator preserve the stored clock', () => {
  checkCases([
    ['2026-11-28(x)T15:04', MINUTE],
    ['2026-11-28T(x)15:04:05', SECOND],
    ['2026-11-28/(x)15:04:05', SECOND],
    ['2026-11-28(a)T(b)15:04:05.123456Z', PRECISE],
    ['2026-11-28(x)15:04:05', SECOND],
  ])
})

test('round 31 a trailing bare UTC zone wins after a valid nonzero seconds offset', () => {
  checkCases([
    ['2026-11-28 15:04:05 GMT+24(x)GMT+00:00:01 GMT(x)', SECOND],
    ['2026-11-28 15:04:05.123456 GMT+24(x) GMT+23:59:59.999999 GMT(x)', PRECISE],
    ['2026-11-28 15:04:05 GMT+24(x)GMT+23:59 GMT(x)', SECOND],
    ['2026-11-28 15:04:05 GMT+24(x)GMT+23:59:60 GMT(x)', EPOCH],
    ['2026-11-28 15:04:05 GMT+26(a(b)GMT+00)(c)(d)', EPOCH],
  ])
})

test('round 31 a trailing bare UTC zone wins after a lone seconds offset', () => {
  checkCases([
    ['2026-11-28 15:04:05 GMT+00:00:00(x) GMT(y)', SECOND],
    ['2026-11-28 15:04:05.123456 GMT+00:00:00.000(x) GMT(y)', PRECISE],
    ['2026-11-28 15:04:05 GMT+000000(x) GMT(y)', SECOND],
    ['2026-11-28 15:04:05 GMT+0000(x) GMT(y)', SECOND],
    ['2026-11-28 15:04:05 GMT+00000(x) GMT(y)', EPOCH],
  ])
})
