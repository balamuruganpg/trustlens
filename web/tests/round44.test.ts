import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const EPOCH = '1970-01-01T00:00:00Z'
const ONE_DIGIT = '2026-11-27T23:19:04.8765433Z'
const TWO_DIGIT = '2026-11-28T09:19:04.8765433Z'
const ONE_DIGIT_WHOLE = '2026-11-27T23:19:05Z'
const TWO_DIGIT_WHOLE = '2026-11-28T09:19:05Z'

function assertInstant(stamp: string, instant: string, other: string, order: readonly string[]) {
  const row = { id: '1', created_at: stamp }
  assert.equal(compare(row, { ...row, created_at: instant }), 0, stamp)
  assert.deepEqual(
    [row, { id: '2', created_at: other }].sort(compare).map(({ id }) => id),
    [...order],
    stamp,
  )
}

for (const [name, stamp, instant, other, order] of [
  ['month-name one-digit hour, comment before the offset fraction',
    '28 Nov 2026 5:04:05+05:45(x).1234567', ONE_DIGIT, '2026-11-27T23:19:04.8765439Z', ['2', '1']],
  ['month-name two-digit hour, comment before the offset fraction',
    '28 Nov 2026 15:04:05+05:45(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['month-name one-digit hour, GMT offset fraction after a comment',
    '28 Nov 2026 5:04:05 GMT+05:45(x).1234567', ONE_DIGIT, '2026-11-27T23:19:04.8765439Z', ['2', '1']],
  ['month-name one-digit hour, GMT offset seconds fraction after a comment',
    '28 Nov 2026 5:04:05 GMT+05:45:00(x).1234567', ONE_DIGIT, '2026-11-27T23:19:04.8765439Z', ['2', '1']],
  ['month-name one-digit hour, comment before an offset-seconds fraction',
    '28 Nov 2026 5:04:05+05:45:00(x).1234567', ONE_DIGIT, '2026-11-27T23:19:04.8765439Z', ['2', '1']],
  ['month-name two-digit hour, comment before an offset-seconds fraction',
    '28 Nov 2026 15:04:05+05:45:00(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['year-first compact slash date, comment before the offset fraction',
    '2026/11/28/150405+05:45(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['month-first slash date, comment before the offset fraction',
    '11/28/2026 15:04:05+05:45(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['year-first slash date, comment before the offset fraction',
    '2026/11/28 15:04:05+05:45(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['month-first compact slash date, comment before an offset-seconds fraction',
    '11/28/2026/150405+05:45:00(x).1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['comment-free month-name one-digit offset',
    '28 Nov 2026 5:04:05+05:45', ONE_DIGIT_WHOLE, '2026-11-27T23:19:04Z', ['1', '2']],
  ['comment-free month-name two-digit offset',
    '28 Nov 2026 15:04:05+05:45', TWO_DIGIT_WHOLE, '2026-11-28T09:19:04Z', ['1', '2']],
  ['comment-free month-name offset fraction stays at the whole second',
    '28 Nov 2026 5:04:05+05:45.1234567', ONE_DIGIT_WHOLE, ONE_DIGIT, ['1', '2']],
  ['comment-free month-name two-digit offset fraction stays at the whole second',
    '28 Nov 2026 15:04:05+05:45.1234567', TWO_DIGIT_WHOLE, TWO_DIGIT, ['1', '2']],
  ['comment-free year-first compact slash offset fraction',
    '2026/11/28/150405+05:45.1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['comment-free month-first compact slash offset seconds fraction',
    '11/28/2026/150405+05:45:00.1234567', TWO_DIGIT, '2026-11-28T09:19:04.8765439Z', ['2', '1']],
] as const) {
  test(`round 44 ${name}`, () => assertInstant(stamp, instant, other, order))
}

for (const stamp of [
  '28 Nov 2026 5:04:05+05:45:00',
  '28 Nov 2026 5:04:05+05:45:00.1234567',
  '28 Nov 2026 15:04:05+05:45:00.1234567',
  '28 Nov 2026 15:04:05 GMT+013045',
]) {
  test(`round 44 comment-free unsupported offset stays at epoch: ${stamp}`, () => {
    const row = { id: '1', created_at: stamp }
    assert.equal(compare(row, { ...row, created_at: EPOCH }), 0, stamp)
    assert.equal(compare(row, { ...row, created_at: 'not-a-timestamp' }), 0, stamp)
    assert.notEqual(compare(row, { ...row, created_at: '2026-11-28T13:33:20.000Z' }), 0, stamp)
    assert.deepEqual(
      [row, { id: '2', created_at: TWO_DIGIT }].sort(compare).map(({ id }) => id),
      ['2', '1'],
      stamp,
    )
  })
}
