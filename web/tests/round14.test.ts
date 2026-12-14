import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

function inTimeZone(zone: string, run: () => void) {
  const originalZone = process.env.TZ
  process.env.TZ = zone
  try {
    run()
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
}

function assertTie(created_at: string, utc: string, id = '9', utcId = '10') {
  const row = { id, created_at }
  const reference = { id: utcId, created_at: utc }
  const expected = id === '9' ? 1 : -1
  assert.equal(compare(row, reference), expected, created_at)
  assert.equal(compare(reference, row), -expected, created_at)
  assert.equal(compare(row, { ...reference, id }), 0, created_at)
  assert.deepEqual([row, reference].sort(compare).map((entry) => entry.id), ['10', '9'], created_at)
}

test('timestamps outside either Date limit after applying the offset fall back to epoch zero', () => {
  inTimeZone('UTC', () => {
    for (const created_at of [
      '+275760-09-13T00:00:00-00:00:01',
      '-271821-04-20T00:00:00+00:00:01',
      '+275760-09-13T00:00:01.000001+00:00:01',
      '+275760-09-13T00:00:00.000001Z',
    ]) {
      assertTie(created_at, '1970-01-01T00:00:00Z')
    }
    assertTie('+275760-09-13T00:00:01+00:00:01', '+275760-09-13T00:00:00Z')
    assertTie('-271821-04-19T23:59:59.000001-00:00:01', '-271821-04-20T00:00:00.000001Z')
  })
})

test('expanded compact calendar and ISO week dates preserve the UTC instant', () => {
  inTimeZone('America/Los_Angeles', () => {
    assertTie('+0100000102T000000.000001', '+010000-01-02T00:00:00.000001Z', '10', '9')
    assertTie('+010000-W01-1T00:00:00.000001', '+010000-01-03T00:00:00.000001Z', '10', '9')
    assertTie('+0000011128T120000.1200Z', '0001-11-28T12:00:00.12Z')
    assertTie('-000001W521T12:00:00Z', '-000001-12-27T12:00:00Z')
    assertTie('-271821-W16-2T00:00:00Z', '-271821-04-20T00:00:00Z')
  })
})

test('fractional offsets keep digits beyond microseconds', () => {
  inTimeZone('UTC', () => {
    const utc = '2026-11-28T12:00:00Z'
    for (const created_at of [
      '2026-11-28T12:00:00-00:00:00.0000001',
      '2026-11-28T11:59:59-00:00:01.000000',
    ]) {
      assertTie(created_at, utc)
    }
    assertTie('2026-11-28T11:59:59-00:00:01.0000001', '2026-11-28T12:00:00.0000001Z')
    assertTie('2026-11-28T11:59:59.0000001-00:00:01.0000019', '2026-11-28T12:00:00.000002Z')
  })
})

test('named UTC suffixes preserve early expanded years', () => {
  inTimeZone('UTC', () => {
    for (const suffix of [' Z', ' GMT', ' UTC']) {
      assertTie(`+000001-11-28 12:00:00${suffix}`, '0001-11-28T12:00:00Z')
    }
  })
})
