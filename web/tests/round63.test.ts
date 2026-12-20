import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

test('round 63 equivalent timestamps have the same local display label', () => {
  const canonical = '2026-11-28T12:00:00Z'
  const expected = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(canonical))
  assert.equal(formatWhen(canonical), expected)
  for (const stamp of [
    '2026-11-28T12:00:00',
    '20261128T120000',
    '2026-W48-6T12:00:00',
    '2026-11-28 12:00:00',
    '2026/11/28/174500+05:45',
    '2026-11-28T17:45:30+05:45:30',
  ]) {
    assert.equal(compare({ id: '1', created_at: stamp }, { id: '1', created_at: canonical }), 0, stamp)
    assert.equal(formatWhen(stamp), expected, stamp)
  }
})

test('round 63 invalid timestamp labels retain their text and epoch ordering', () => {
  const epoch = '1970-01-01T00:00:00Z'
  for (const stamp of ['not-a-timestamp', '28 Nov 2026 15:04:05 GMT+013045']) {
    assert.equal(compare({ id: '1', created_at: stamp }, { id: '1', created_at: epoch }), 0, stamp)
    assert.equal(formatWhen(stamp), stamp)
  }
  assert.equal(formatWhen('19700101T000000'), formatWhen(epoch))
})
