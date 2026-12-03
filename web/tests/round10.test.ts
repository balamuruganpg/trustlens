import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const fractionalUtc = '2026-11-28T12:00:00.12Z'
const beforeNoon = '2026-11-28T11:59:59.999Z'

function assertNewer(created_at: string, olderTimestamp: string) {
  const newer = { id: '9', created_at }
  const older = { id: '10', created_at: olderTimestamp }
  assert.ok(compare(newer, older) < 0, JSON.stringify(created_at))
  assert.ok(compare(older, newer) > 0, JSON.stringify(created_at))
  assert.deepEqual([older, newer].sort(compare), [newer, older])
}

test('zone-less tab and nonbreaking-space timestamps use UTC in every time zone', () => {
  const utc = { id: '10', created_at: fractionalUtc }
  const originalZone = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kathmandu']) {
      process.env.TZ = zone
      for (const separator of ['\t', '\u00a0']) {
        const legacy = { id: '9', created_at: `2026-11-28${separator}12:00:00.12` }
        const label = `${zone} ${JSON.stringify(legacy.created_at)}`
        assert.equal(compare(legacy, utc), 1, label)
        assert.equal(compare(utc, legacy), -1, label)
        assert.deepEqual([legacy, utc].sort(compare), [utc, legacy], label)
      }
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})

test('explicitly zoned tab and nonbreaking-space timestamps retain microseconds', () => {
  for (const separator of ['\t', '\u00a0']) {
    assertNewer(`2026-11-28${separator}12:00:00.120001Z`, fractionalUtc)
  }
})

test('short and second-bearing offsets retain microseconds', () => {
  const utc = { id: '9', created_at: '2026-11-28T12:00:00.120001Z' }
  for (const timestamp of [
    '2026-11-28T17:00:00.120001+05',
    '2026-11-28 17:00:00.120001+05',
    '2026-11-28T17:00:15.120001+05:00:15',
    '2026-11-28T06:59:45.120001-05:00:15',
    '2026-11-28T17:00:00.120001+0500',
  ]) {
    assertNewer(timestamp, fractionalUtc)
    assert.equal(compare({ id: '9', created_at: timestamp }, utc), 0, timestamp)
  }
})

test('decimal commas retain fractional seconds', () => {
  assertNewer('2026-11-28T12:00:00,120001Z', fractionalUtc)
  assertNewer('2026-11-28T12:00:00,12Z', beforeNoon)
})

test('zone-less hour precision defaults to UTC', () => {
  assertNewer('2026-11-28T12', beforeNoon)
})

test('a space before the zone preserves timestamp precision', () => {
  for (const zone of ['Z', '+00:00']) {
    const timestamp = `2026-11-28 12:00:00.120001 ${zone}`
    assertNewer(timestamp, beforeNoon)
    assertNewer(timestamp, fractionalUtc)
  }
})

test('compact and ISO week timestamps default to UTC', () => {
  const utc = { id: '9', created_at: '2026-11-28T12:00:00Z' }
  for (const timestamp of ['20261128T120000', '2026-11-28T120000', '2026-W48-6T12:00:00']) {
    assertNewer(timestamp, beforeNoon)
    assert.equal(compare({ id: '9', created_at: timestamp }, utc), 0, timestamp)
  }
  const weekDate = { id: '9', created_at: '2020-W53-7T12:00:00' }
  const calendarDate = { id: '9', created_at: '2021-01-03T12:00:00Z' }
  assert.equal(compare(weekDate, calendarDate), 0)
})

test('underscore date separators work with and without an explicit zone', () => {
  assertNewer('2026-11-28_12:00:00Z', beforeNoon)
  assertNewer('2026-11-28_12:00:00', beforeNoon)
})

test('numerically equal ID spellings compare as stable ties', () => {
  for (const [firstId, secondId] of [['09', '9'], ['-0', '0']]) {
    const first = { id: firstId, created_at: '2026-11-28T12:00:00.120000Z' }
    const second = { id: secondId, created_at: '2026-11-28t12:00:00.12' }
    assert.equal(compare(first, second), 0)
    assert.equal(compare(second, first), 0)
    assert.deepEqual([first, second].sort(compare), [first, second])
    assert.deepEqual([second, first].sort(compare), [second, first])
  }
})
