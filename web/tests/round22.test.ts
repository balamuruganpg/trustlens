import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

function inTimeZone(zone: string, run: () => void) {
  const original = process.env.TZ
  process.env.TZ = zone
  try {
    run()
  } finally {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  }
}

test('out-of-range GMT and UTC offsets always use the Dashboard epoch fallback', () =>
  inTimeZone('UTC', () => {
    const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
    const interveningTokens = ['UTC', 'UT', 'GMT', 'Z', 'EST', 'PST']
    const trailingZoneAndLabelPairs = [
      'PST',
      'Z',
      'EST PST',
      'PST Z',
      'PST (label)',
      '(label) PST',
      'EST (label) PST',
      'PST (label) Z',
    ]

    for (const prefix of ['GMT', 'UTC']) {
      for (let hours = 24; hours <= 99; hours += 1) {
        const offset = `+${String(hours).padStart(2, '0')}:00`
        for (const intervening of interveningTokens) {
          for (const trailing of trailingZoneAndLabelPairs) {
            const row = {
              id: '9',
              created_at: `2026-11-28 12:00:00 ${prefix}${offset} ${intervening} ${trailing}`,
            }
            const sameIdEpoch = { ...epoch, id: row.id }
            assert.equal(compare(row, sameIdEpoch), 0, row.created_at)
            assert.deepEqual([epoch, row].sort(compare).map(({ id }) => id), ['10', '9'], row.created_at)
          }
        }
      }
    }
  })
)
