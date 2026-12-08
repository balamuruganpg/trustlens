import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00Z'
const ZERO_OFFSET_INSTANT = '2026-11-28T15:04:05.000Z'

function checkOffsets(cases: [suffix: string, expectedInstant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [suffix, expectedInstant] of cases) {
        const row = { id: '9', created_at: `2026-11-28 15:04:05 ${suffix}` }
        const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
        const expectedOrder = expectedInstant === EPOCH ? '10,9' : '9,10'
        const sameInstant = compare(row, { ...row, created_at: expectedInstant }) === 0

        if (!sameInstant || order !== expectedOrder) {
          failures.push(`${zone} ${suffix}: expected ${expectedInstant} and order ${expectedOrder}, got order ${order}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.deepEqual(failures, [])
}

test('round 28 parenthetical groups preserve the boundary before the final offset', () => {
  checkOffsets([
    ['GMT()Z+24', EPOCH],
    ['GMT()Z+23', '2026-11-27T16:04:05.000Z'],
    ['GMT() Z+24', EPOCH],
    ['GMT+24:00 UTC()Z+01:00', '2026-11-28T14:04:05.000Z'],
    ['GMT+24:00 UTC() Z+01:00', '2026-11-28T14:04:05.000Z'],
    ['GMT(GMT+01:00)(UT+02:00)Z+24:00', EPOCH],
    ['GMT(GMT+24:00)(UT+30:00)Z+23:59', '2026-11-27T15:05:05.000Z'],
    ['GMT((PST) GMT+01:00)Z+24', EPOCH],
    ['Nov()Z+24', EPOCH],
    ['Nov()Z+23', '2026-11-10T16:04:05.000Z'],
    ['NovemberZ+24:00', '2026-11-10T15:04:05.000Z'],
    ['GMT+01:00 (GMT+24:00)(UT+31:00)', '2026-11-28T14:04:05.000Z'],
    ['GMT+24:00 (GMT+01:00)(UT+02:00)', EPOCH],
  ])
})

test('round 28 a final explicit named zero offset takes precedence over an earlier offset', () => {
  checkOffsets([
    ['GMT+24 GMT+0', ZERO_OFFSET_INSTANT],
    ['GMT+2400 Utc+000', ZERO_OFFSET_INSTANT],
    ['GMT+24 uT+0000', ZERO_OFFSET_INSTANT],
    ['GMT+24:00 Utc+000 (GMT+30:00)', ZERO_OFFSET_INSTANT],
    ['GMT+24:000 Utc+000', ZERO_OFFSET_INSTANT],
    ['GMT+23 GMT+0', ZERO_OFFSET_INSTANT],
    ['GMT+24 GMT+1', '2026-11-28T14:04:05.000Z'],
    ['GMT+24 Z+0', ZERO_OFFSET_INSTANT],
    ['GMT+0 GMT+24', EPOCH],
    ['GMT+24 GMT', EPOCH],
    ['GMT+24:00 (GMT+0)', EPOCH],
    ['GMT+00:00:00', ZERO_OFFSET_INSTANT],
  ])
})
