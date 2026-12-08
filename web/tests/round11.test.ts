import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const fractionalNoon = '2026-11-28T12:00:00.12Z'
const beforeNoon = '2026-11-28T11:59:59.999Z'

function assertOrder(created_at: string, reference: string, expected: -1 | 1 = -1) {
  const row = { id: '9', created_at }
  const control = { id: '10', created_at: reference }
  const label = JSON.stringify(created_at)
  assert.equal(compare(row, control), expected, label)
  assert.equal(compare(control, row), -expected, label)
  assert.deepEqual([row, control].sort(compare), expected < 0 ? [row, control] : [control, row], label)
}

test('zone-less carriage return, newline, and em space use UTC', () => {
  const originalZone = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kathmandu']) {
      process.env.TZ = zone
      for (const separator of ['\r', '\n', '\u2003']) {
        assertOrder(`2026-11-28${separator}12:00:00`, '2026-11-28T12:00:00Z', 1)
      }
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})

test('zoned carriage return and em space retain microseconds', () => {
  for (const separator of ['\r', '\u2003']) {
    assertOrder(`2026-11-28${separator}12:00:00.120001Z`, fractionalNoon)
  }
})

test('fractional offset seconds resolve to the exact UTC instant', () => {
  for (const [created_at, utcTimestamp] of [
    ['2026-11-28T17:00:15+05:00:15.000001', '2026-11-28T11:59:59.999999Z'],
    ['2026-11-28T06:59:45-050015,000001', '2026-11-28T12:00:00.000001Z'],
    ['2026-11-28T06:59:45.999999-05:00:15.000002', '2026-11-28T12:00:01.000001Z'],
  ]) {
    const row = { id: '9', created_at }
    const older = { id: '10', created_at: '2026-11-28T11:59:58.999Z' }
    assert.ok(compare(row, older) < 0, created_at)
    assert.deepEqual([row, older].sort(compare), [row, older], created_at)
    assertOrder(created_at, utcTimestamp, 1)
  }
})

test('minute-precision clocks keep fractional seconds with either decimal mark', () => {
  for (const mark of [',', '.']) {
    for (const zone of ['', 'Z']) {
      assertOrder(`2026-11-28T12:00${mark}120001${zone}`, fractionalNoon)
    }
  }
})

test('hour-only clocks support explicit zones and legacy separators', () => {
  for (const timestamp of ['2026-11-28T12Z', '2026-11-28T17+05', '2026-11-28_12Z', '2026-11-28\t12Z']) {
    assertOrder(timestamp, beforeNoon)
  }
})

test('tabs before a zone suffix preserve microseconds', () => {
  for (const [clock, suffix] of [['12:00:00', '\tZ'], ['17:45:00', '\t+05:45']]) {
    assertOrder(`2026-11-28 ${clock}.120001${suffix}`, fractionalNoon)
  }
})

test('compact dates and ISO week dates support omitted clocks and weekdays', () => {
  for (const [created_at, reference] of [
    ['2026W486T120000', beforeNoon],
    ['2026-W48T12:00:00', '2026-11-23T11:59:59.999Z'],
    ['20261128', '2026-11-27T23:59:59.999Z'],
    ['2026-W48-6', '2026-11-27T23:59:59.999Z'],
    ['2026W48', '2026-11-22T23:59:59.999Z'],
  ]) {
    assertOrder(created_at, reference)
  }
})

test('space-separated early years tie with their equivalent UTC spellings', () => {
  for (const [created_at, reference] of [
    ['0001-11-28 12:00:00.12 Z', '0001-11-28T12:00:00.12Z'],
    ['0001-11-28 12:00:00.1200 Z', '0001-11-28T12:00:00.12Z'],
    ['0099-11-28 12:00:00.120 -00:00:15', '0099-11-28T12:00:15.120Z'],
  ]) {
    assertOrder(created_at, reference, 1)
  }
})
