import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst, parseStoredTimestamp } from '../src/lib/caseOrder.ts'

const SAME_INSTANT = Date.UTC(2026, 10, 28, 0, 15)

test('an empty fraction before Z or a whole offset is the same instant the API reads (R1 #5)', () => {
  for (const stamp of [
    '2026-11-28T00:15:00.Z',
    '2026-11-28T00:15:00,Z',
    '2026-11-28t00:15:00.z',
    '2026-11-28 00:15:00.Z',
    '2026-11-28T00:15.Z',
    '20261128T001500.Z',
    '2026-W48-6T00:15:00.Z',
    '2026-11-28T05:45:00.+05:30',
    '2026-11-27T19:15:00.-0500',
  ]) {
    assert.deepEqual(parseStoredTimestamp(stamp), [SAME_INSTANT, ''], stamp)
  }
  const rows = [
    { id: 5, created_at: '2020-01-01T00:00:00Z' },
    { id: 4, created_at: '2026-11-28T00:15:00.Z' },
    { id: 2, created_at: '2026-03-01T00:00:00Z' },
  ]
  assert.deepEqual(rows.sort(compareCasesNewestFirst).map((row) => row.id), [4, 2, 5])
})

test('empty fractions the API rejects stay unparsed', () => {
  for (const stamp of [
    '2026-11-28T00:15:00.',
    '2026-11-28T00:15:00. Z',
    '2026-11-28T00:15:00..Z',
    '2026-11-28T00:15:00.,Z',
    '2026-11-28  00:15:00.Z',
    '2026-11-28T24:00:00.Z',
    '2026-11-28T00:15:00.+5',
    '2026-11-28T00:15:00.+05:3',
    '2026-11-28T00:15:00.+24:00',
    '2026-02-29T00:15:00.Z',
  ]) {
    assert.equal(parseStoredTimestamp(stamp), null, stamp)
  }
  assert.deepEqual(parseStoredTimestamp('2026-11-28T00:15:00.5Z'), [SAME_INSTANT + 500, ''])
})

test('previews cut on grapheme boundaries (R2 #3)', async () => {
  const { previewText } = await import('../src/lib/format.ts')
  const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
  const emoji = previewText('ab' + '😀'.repeat(40), 10)
  assert.equal(emoji, 'ab😀😀😀…')
  assert.ok(!loneSurrogate.test(previewText('😀'.repeat(50))))
  assert.ok(!previewText('👨‍👩‍👧‍👦'.repeat(2), 4).includes('‍'))
  assert.equal(previewText('é'.repeat(40), 10), 'é'.repeat(4) + '…')
  assert.equal(previewText('abcdefghijkl', 10), 'abcdefghi…')
  assert.equal(previewText('  short\n text ', 10), 'short text')
})
