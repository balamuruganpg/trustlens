import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst } from '../src/lib/caseOrder.ts'

test('lowercase timestamp separators preserve ordering beyond milliseconds', () => {
  const newer = { id: '9007199254740992', created_at: '2026-11-28t12:00:00.1200000000001z' }
  const older = { id: '9007199254740993', created_at: '2026-11-28T12:00:00.12Z' }
  assert.ok(compareCasesNewestFirst(newer, older) < 0)
  assert.ok(compareCasesNewestFirst(older, newer) > 0)
  assert.deepEqual([older, newer].sort(compareCasesNewestFirst), [newer, older])
})

test('zone-less timestamps use UTC across browser time zones', () => {
  const zoneLess = { id: '9007199254740992', created_at: '2026-11-28 12:00:00.1200000000000' }
  const utc = { id: '9007199254740993', created_at: '2026-11-28T12:00:00.12Z' }
  const originalZone = process.env.TZ
  try {
    for (const zone of ['UTC', 'America/Los_Angeles']) {
      process.env.TZ = zone
      assert.deepEqual([zoneLess, utc].sort(compareCasesNewestFirst), [utc, zoneLess], zone)
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})
