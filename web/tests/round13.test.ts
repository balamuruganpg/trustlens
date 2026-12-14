import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const earlyNoon = '0001-11-28T12:00:00.12Z'

function assertOrder(created_at: string, utc: string, expected: -1 | 1) {
  const row = { id: '9', created_at }
  const reference = { id: '10', created_at: utc }
  const label = `${process.env.TZ}: ${JSON.stringify(created_at)}`
  assert.equal(compare(row, reference), expected, label)
  assert.equal(compare(reference, row), -expected, label)
  assert.deepEqual([row, reference].sort(compare), expected === 1 ? [reference, row] : [row, reference], label)
  if (expected === 1) assert.equal(compare(row, { ...reference, id: row.id }), 0, label)
}

test('zone-less expanded dates use UTC in every time zone', () => {
  const originalZone = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kathmandu']) {
      process.env.TZ = zone
      assertOrder('9999-W52-7T00:00:00.000001', '+010000-01-02T00:00:00.000001Z', 1)
      assertOrder('9999W527T00:00:00.000001', '+010000-01-02T00:00:00.000001Z', 1)
      assertOrder('+000001-11-28 12:00:00.1200', earlyNoon, 1)
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})

test('Python whitespace at the edges preserves microseconds', () => {
  for (const created_at of [
    '2026-11-28\u001d12:00:00.120001z',
    '\u00852026-11-28\u001d12:00:00.120001z',
    '2026-11-28T17:45:00.120001\u001e+05:45',
    '2026-11-28T17:45:00.120001\u001e+05:45\u001f',
    '2026-11-28 12:00:00.120001Z\u0085',
  ]) {
    assertOrder(created_at, '2026-11-28T12:00:00.12Z', -1)
  }
})

test('expanded years accept tabs, T and t, short offsets, and whitespace before the zone', () => {
  for (const created_at of [
    '+000001-11-28 12:00:00.12Z',
    '+000001-11-28\t12:00:00.12Z',
    '+000001-11-28\t12:00:00.1200Z',
    '+000001-11-28 12:00:00.12\u00a0Z',
    '+000001-11-28T12:00:00.12\u00a0Z',
    '+000001-11-28T17:00:00.12+05',
  ]) {
    assertOrder(created_at, earlyNoon, 1)
  }
  for (const separator of ['T', 't']) {
    assertOrder(`+000001-11-28${separator}12:00:00.120001Z`, earlyNoon, -1)
  }
})

test('offsets with zero whole seconds and no seconds field tie with UTC', () => {
  for (const suffix of ['+00.1', '-0000,000001', '+00:00.000001']) {
    assertOrder(`2026-11-28T12:00:00${suffix}`, '2026-11-28T12:00:00Z', 1)
  }
})

test('an explicit zero seconds field keeps its offset fraction', () => {
  assertOrder('2026-11-28T12:00:00-00:00:00.001', '2026-11-28T12:00:00.001Z', 1)
})

test('offset seconds and fractions can bring a timestamp back within either Date limit', () => {
  const latest = '+275760-09-13T00:00:00Z'
  const earliest = '-271821-04-20T00:00:00Z'
  for (const [created_at, utc] of [
    ['+275760-09-13 05:00:00+05', latest],
    ['+275760-09-13 05:00:00.001+05.001', latest],
    ['-271821-04-19 19:00:00-05', earliest],
    ['-271821-04-19 18:59:59.999-05.001', earliest],
    ['+275760-09-13T23:59:59+23:59:59', latest],
    ['-271821-04-19T00:00:01-23:59:59', earliest],
    ['+275760-09-13T05:00:00.002+05.001', '1970-01-01T00:00:00Z'],
    ['-271821-04-19T18:59:59.998-05.001', '1970-01-01T00:00:00Z'],
  ]) {
    assertOrder(created_at, utc, 1)
  }
})
