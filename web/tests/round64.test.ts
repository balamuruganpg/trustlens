import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

test('equivalent UTC timestamp representations share ordering and display labels', () => {
  for (const [stamp, canonical] of [
    ['2026/11/28/001500Z', '2026/11/28/001500+00:00'],
    ['11/28/2026/001500.000001z', '2026-11-28T00:15:00.000001Z'],
    ['2026-11-28 \t00:15:00Z', '2026-11-28T00:15:00Z'],
    ['00001231T231000Z', '0000-12-31T23:10:00Z'],
    ['9999-W52-7T00:00:00.000001Z', '+010000-01-02T00:00:00.000001Z'],
    ['9999W527T000000.000001Z', '+010000-01-02T00:00:00.000001Z'],
  ]) {
    assert.equal(compare({ id: '1', created_at: stamp }, { id: '1', created_at: canonical }), 0, stamp)
    const rows = [{ id: '1', created_at: stamp }, { id: '2', created_at: canonical }]
    assert.deepEqual(rows.sort(compare).map((row) => row.id), ['2', '1'], stamp)
    assert.equal(formatWhen(stamp), formatWhen(canonical), stamp)
  }
})
