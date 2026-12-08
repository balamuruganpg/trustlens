import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00.000Z'
const DAY = '2026-11-28'
const CLOCK = '15:04:05'
const UTC_INSTANT = `${DAY}T${CLOCK}.000Z`

function checkCases(cases: [createdAt: string, expectedInstant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, expectedInstant] of cases) {
        const row = { id: '9', created_at: createdAt }
        const expected = { ...row, created_at: expectedInstant }
        const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
        const expectedOrder = expectedInstant === EPOCH ? '10,9' : '9,10'
        if (compare(row, expected) !== 0 || order !== expectedOrder) {
          failures.push(`${zone} ${createdAt}: expected ${expectedInstant} and order ${expectedOrder}, got order ${order}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.deepEqual(failures, [])
}

test('round 29 date-clock comments preserve offset seconds and microsecond clocks', () => {
  checkCases([
    [`${DAY}()${CLOCK} GMT+000002`, `${DAY}T15:04:03.000Z`],
    [`${DAY}()${CLOCK} GMT+23:59:59.999999`, '2026-11-27T15:04:05.000001Z'],
    [`${DAY}() ${CLOCK}.123456GMT+02:31`, `${DAY}T12:33:05.123456Z`],
    [`${DAY}()${CLOCK}.123456GMT+02:31`, `${DAY}T12:33:05.123456Z`],
    [`${DAY} \t(a (nested) label)() ${CLOCK}.123456GMT+02:31`, `${DAY}T12:33:05.123456Z`],
  ])
})

test('round 29 comments preserve the last signed offset and its range', () => {
  checkCases([
    [`${DAY} ${CLOCK} GMT+24()Z+00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT+1()`, `${DAY}T14:04:05.000Z`],
    [`${DAY} ${CLOCK} GMT+24()Z+00`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT+00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+01()Z+24()`, EPOCH],
    [`${DAY} ${CLOCK} GMT+24()Z+23:59()`, '2026-11-27T15:05:05.000Z'],
    [`${DAY} ${CLOCK}.123456 GMT+24()GMT+1()`, `${DAY}T14:04:05.123456Z`],
    [`${DAY} ${CLOCK}.123456 GMT+24()Z+159()`, `${DAY}T13:05:05.123456Z`],
    [`0098-11-28 ${CLOCK} GMT+24 Z+00`, `1998-11-28T${CLOCK}.000Z`],
  ])
})

test('round 29 zero offsets with seconds override earlier signed offsets', () => {
  checkCases([
    [`${DAY} ${CLOCK} GMT+24 GMT+00:00:00`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+01 GMT+00:00:00`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24 UTC+25 GMT+00:00:00`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+00:00:00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24 GMT+00:00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24 GMT+23:59:59.999999`, '2026-11-27T15:04:05.000001Z'],
    [`${DAY} ${CLOCK} GMT+00:00:00 GMT+23:59:60`, EPOCH],
  ])
})

test('round 29 a final named zero offset keeps the clock microseconds', () => {
  const preciseInstant = `${DAY}T${CLOCK}.123456Z`
  checkCases([
    [`${DAY} ${CLOCK}.123456 GMT+24 GMT+00`, preciseInstant],
    [`${DAY} ${CLOCK}.123456 GMT+24 GMT+00(GMT)`, preciseInstant],
    [`${DAY} ${CLOCK}.123 GMT+24 GMT+00`, `${DAY}T${CLOCK}.123Z`],
    [`${DAY} ${CLOCK}.123456 GMT+00`, preciseInstant],
  ])
})

test('round 29 a bare labeled zone leaves the final named zero visible', () => {
  checkCases([
    [`${DAY} ${CLOCK} GMT+24()GMT()GMT+00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT()UTC+0()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT()UT+00:00()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT()gmt+0()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT()GMT+00`, UTC_INSTANT],
  ])
})
