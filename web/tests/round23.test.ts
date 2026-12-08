import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = [
  'UTC',
  'America/New_York',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Kiritimati',
]

function caseVariants(value: string): string[] {
  const variants = new Set<string>([''])
  for (const character of value) {
    const next = [...variants].flatMap((prefix) => [
      `${prefix}${character.toLowerCase()}`,
      `${prefix}${character.toUpperCase()}`,
    ])
    variants.clear()
    for (const variant of next) variants.add(variant)
  }
  return [...variants]
}

test('date-only calendar timestamps with out-of-range GMT, UTC, and UT offsets use the Dashboard epoch fallback', () => {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
  const names = ['GMT', 'UTC', 'UT'].flatMap(caseVariants)
  const offsets = [
    '+24',
    '+24.0',
    '+24:00',
    '+24:00:00',
    '+24:00.0',
    '+24 00',
    '+2400',
    '+240000',
    '+24.5',
    '+25:00',
    '+26:00',
    '-24:00',
  ]
  const trailingForms = [
    '',
    ' UTC PST',
    ' EST',
    ' PST',
    ' Z',
    ' PST Z',
    ' PST (label)',
    ' (label) PST',
    ' EST PST',
    ' EST (label) PST',
    ' PST (label) Z',
  ]
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const separator of ['', ' ']) {
        for (const name of names) {
          for (const offset of offsets) {
            for (const trailing of trailingForms) {
              const createdAt = `2026-11-28${separator}${name}${offset}${trailing}`
              const row = { id: '9', created_at: createdAt }
              const sameIdEpoch = { ...epoch, id: row.id }
              const equal = compare(row, sameIdEpoch) === 0
              const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
              if (!equal || order !== '10,9') {
                failures.push(`${zone}: ${createdAt} (equal=${equal}, order=${order})`)
              }
            }
          }
        }
      }
      for (const created_at of [
        '2026-11-28',
        '2026-11-28 GMT',
        '2026-11-28GMT+23:59',
        '2026-11-28 GMT+23:59',
      ]) {
        const row = { id: '9', created_at }
        if (!Number.isFinite(Date.parse(created_at)) || compare(row, epoch) >= 0) {
          failures.push(`${zone}: valid date-only timestamp fell back to epoch: ${created_at}`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.equal(failures.length, 0, `${failures.length} failures:\n${failures.slice(0, 12).join('\n')}`)
})
