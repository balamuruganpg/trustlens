import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const noon = '2026-11-28T12:00:00Z'
const fractionalNoon = '2026-11-28T12:00:00.12Z'

function assertOrder(created_at: string, reference: string, expected: -1 | 1 = -1) {
  const row = { id: '9', created_at }
  const control = { id: '10', created_at: reference }
  const label = JSON.stringify(created_at)
  assert.equal(compare(row, control), expected, label)
  assert.equal(compare(control, row), -expected, label)
  assert.deepEqual([row, control].sort(compare), expected < 0 ? [row, control] : [control, row], label)
}

function assertTie(created_at: string, reference: string) {
  assertOrder(created_at, reference, 1)
  assert.equal(compare({ id: '9', created_at }, { id: '9', created_at: reference }), 0, JSON.stringify(created_at))
}

test('a zone-less file separator between date and clock uses UTC in every time zone', () => {
  const originalZone = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kathmandu']) {
      process.env.TZ = zone
      assertTie('2026-11-28\u001c12:00:00', noon)
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})

test('file separator, next line, and CRLF before a clock preserve zoned microseconds', () => {
  for (const separator of ['\u001c', '\u0085', '\r\n']) {
    assertOrder(`2026-11-28${separator}12:00:00.000001Z`, noon)
  }
})

test('carriage return and nonbreaking space before a zone preserve full and abbreviated clocks', () => {
  for (const [created_at, reference] of [
    ['2026-11-28 12:00:00.120001\rZ', fractionalNoon],
    ['2026-11-28 17:45:00.120001\u00a0+05:45', fractionalNoon],
    ['2026-11-28 12:00,120001\rZ', fractionalNoon],
    ['2026-11-28_17\r+05', '2026-11-28T11:59:59.999Z'],
  ]) {
    assertOrder(created_at, reference)
  }
})

test('fractional offsets can omit whole seconds', () => {
  for (const [clock, exact] of [
    ['17:00:00+05.000001', '2026-11-28T11:59:59.999999Z'],
    ['17:00:00+0500.000001', '2026-11-28T11:59:59.999999Z'],
    ['07:00:00-05:00,000001', '2026-11-28T12:00:00.000001Z'],
  ]) {
    const created_at = `2026-11-28T${clock}`
    assertOrder(created_at, '2026-11-28T11:59:59.999998Z')
    assertTie(created_at, exact)
  }
})

test('compact and extended week dates preserve the day in year 10000', () => {
  for (const created_at of ['9999-W52-7', '9999W527']) {
    assertOrder(created_at, '+010000-01-01T23:59:59.999Z')
    assertTie(created_at, '+010000-01-02T00:00:00.000Z')
  }
})

test('space-separated expanded years retain the same instant with fractional trailing zeros', () => {
  for (const fraction of ['.12', '.1200']) {
    assertTie(`+000001-11-28 12:00:00${fraction}Z`, '0001-11-28T12:00:00.12Z')
    assertTie(`+000001-11-28 17:00:00${fraction}+05`, '0001-11-28T12:00:00.12Z')
  }
})
