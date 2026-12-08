import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00.000Z'
const DAY = '2026-11-28'
const CLOCK = '15:04:05'
const UTC_INSTANT = `${DAY}T${CLOCK}.000Z`
const PRECISE_INSTANT = `${DAY}T${CLOCK}.123456Z`

function checkCases(cases: [createdAt: string, expectedInstant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, expectedInstant] of cases) {
        const row = { id: '9', created_at: createdAt }
        const expected = { ...row, created_at: expectedInstant }
        const label = `${zone} ${createdAt}`
        const expectedOrder = expectedInstant === EPOCH ? ['10', '9'] : ['9', '10']
        assert.deepEqual([epoch, row].sort(compare).map(({ id }) => id), expectedOrder, label)
        assert.equal(compare(row, expected), 0, `${label} must tie ${expectedInstant}`)
        assert.equal(compare(expected, row), 0, `${expectedInstant} must tie ${label}`)
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
}

test('round 30 month-name and dot-separated dates with comments retain microseconds', () => {
  checkCases([
    [`Nov(note) 28 2026 ${CLOCK}.123456 GMT+23:59`, '2026-11-27T15:05:05.123456Z'],
    [`2026.11.(note)28 ${CLOCK}.123456 GMT+24 UTC+00`, PRECISE_INSTANT],
    [`Nov(note 11:00:00.998765) 28 2026\t${CLOCK}.123456 GMT+23:59`, '2026-11-27T15:05:05.123456Z'],
  ])
})

test('round 30 a clock-attached Z offset retains microseconds', () => {
  checkCases([
    [`${DAY}(GMT)${CLOCK}.123456Z+00`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456Z+00( )`, PRECISE_INSTANT],
    [`${DAY}T${CLOCK}.123456Z+00`, PRECISE_INSTANT],
    [`${DAY}(GMT)${CLOCK}.123456GMT+00`, PRECISE_INSTANT],
    [`${DAY}(GMT)${CLOCK}.123456 GMT+24 Z+00`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456Z+0530( )`, `${DAY}T09:34:05.123456Z`],
    [`${DAY} ${CLOCK}.123456Z+2400( )`, EPOCH],
  ])
})

test('round 30 a group before a zone-less clock keeps its UTC default and precision', () => {
  checkCases([
    [`${DAY}(GMT)${CLOCK}.123456`, PRECISE_INSTANT],
    [`${DAY}( )${CLOCK}.123456`, PRECISE_INSTANT],
    [`${DAY} \t(a(GMT+26)) ${CLOCK}.123456`, PRECISE_INSTANT],
    [`${DAY}(a)${CLOCK}.123456 (GMT+26)`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456`, PRECISE_INSTANT],
  ])
})

test('round 30 a trailing bare GMT preserves the final signed zero offset', () => {
  checkCases([
    [`${DAY} ${CLOCK} GMT+24()GMT+0 GMT()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()Z+00 GMT(a)`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()UTC+0 GMT(a)`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()UT+00:00 GMT(a)`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()gmt+0 GMT(a)`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT+23:59 GMT(a)`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+24()GMT+00 GMT()UTC()`, UTC_INSTANT],
    [`${DAY} ${CLOCK} GMT+26(a(b)GMT+00)(c)(d)`, EPOCH],
    [`${DAY} ${CLOCK} GMT+24()GMT+00000()`, EPOCH],
    [`${DAY} ${CLOCK} GMT+24()GMT+00000 GMT()`, EPOCH],
  ])
})

test('round 30 a named zero after unprefixed offsets preserves the clock fraction', () => {
  checkCases([
    [`${DAY} ${CLOCK}.123456 +24() +25 GMT+00`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456 +24() +25 +26 GMT+00`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456 +24() +25 +26 GMT+00:00:00.000`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456 GMT+24()UTC+25 Z+26 GMT+00`, PRECISE_INSTANT],
    [`${DAY} ${CLOCK}.123456 +24() +25 GMT+23:59`, '2026-11-27T15:05:05.123456Z'],
    [`${DAY} ${CLOCK}.123456 +24() +25 GMT+24:00`, EPOCH],
  ])
})

test('round 30 a date-only value with a comment accepts a six-digit named zero', () => {
  const midnight = `${DAY}T00:00:00.000Z`
  checkCases([
    [`${DAY}(a) GMT+000000`, midnight],
    [`${DAY}( ) GMT+000000`, midnight],
    [`${DAY} GMT+000000`, midnight],
    [`${DAY} GMT+000000(a)`, midnight],
    [`${DAY}(a) GMT+23:59`, '2026-11-27T00:01:00.000Z'],
    [`${DAY}(a) GMT+00:00:00.000`, midnight],
    [`${DAY}(a) GMT+00000`, EPOCH],
  ])
})
