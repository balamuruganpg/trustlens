import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const execFileAsync = promisify(execFile)
const EPOCH = '1970-01-01T00:00:00Z'

function assertInstant(stamp: string, instant: string, other: string, order: readonly string[]) {
  const row = { id: '1', created_at: stamp }
  assert.equal(compare(row, { ...row, created_at: instant }), 0, stamp)
  assert.deepEqual(
    [row, { id: '2', created_at: other }].sort(compare).map(({ id }) => id),
    [...order],
    stamp,
  )
}

function assertEpoch(stamp: string) {
  const row = { id: '1', created_at: stamp }
  assert.equal(compare(row, { ...row, created_at: EPOCH }), 0, stamp)
  assert.equal(compare(row, { ...row, created_at: 'not-a-timestamp' }), 0, stamp)
  assert.notEqual(compare(row, { ...row, created_at: '2026-11-28T13:33:20Z' }), 0, stamp)
}

for (const [name, stamp, instant, other, order] of [
  ['month-name one-digit hour, comment before the clock fraction, offset seconds',
    '28 Nov 2026 5:04:05(x).1234567+05:45:30', '2026-11-27T23:18:35.1234567Z',
    '2026-11-27T23:18:35.1234568Z', ['2', '1']],
  ['month-name one-digit hour, GMT offset seconds, comment before the clock fraction',
    '28 Nov 2026 5:04:05(x).1234567 GMT+05:45:30', '2026-11-27T23:18:35.1234567Z',
    '2026-11-27T23:18:35.1234568Z', ['2', '1']],
  ['month-name two-digit hour, GMT offset seconds, comment before the clock fraction',
    '28 Nov 2026 15:04:05(x).1234567 GMT+05:45:30', '2026-11-28T09:18:35.1234567Z',
    '2026-11-28T09:18:35.1234568Z', ['2', '1']],
  ['leading comment, month-name clock fraction, GMT offset seconds',
    '(lead)28 Nov 2026 5:04:05(x).1234567 GMT+05:45:30', '2026-11-27T23:18:35.1234567Z',
    '2026-11-27T23:18:35.1234568Z', ['2', '1']],
] as const) {
  test(`round 45 finding 1 ${name}`, () => assertInstant(stamp, instant, other, order))
}

for (const [name, stamp, instant, other, order] of [
  ['positive fraction on zero offset seconds',
    '2026-11-28T15:04:05.1+00:00:00.9', '2026-11-28T15:04:04.2Z',
    '2026-11-28T15:04:04.3Z', ['2', '1']],
  ['negative fraction on zero offset seconds',
    '2026-11-28T15:04:05.1-00:00:00.9', '2026-11-28T15:04:06Z',
    '2026-11-28T15:04:05.9Z', ['1', '2']],
  ['nanosecond fraction on zero offset seconds',
    '2026-11-28T15:04:05+00:00:00.000000001', '2026-11-28T15:04:04.999999999Z',
    '2026-11-28T15:04:05Z', ['2', '1']],
  ['zero offset seconds roll into year zero',
    '0001-01-01T00:00:00+00:00:00.000000001', '0000-12-31T23:59:59.999999999Z',
    '0001-01-01T00:00:00Z', ['2', '1']],
  ['zero offset seconds roll into year -1',
    '0000-01-01T00:00:00.0000001+00:00:00.0000002', '-000001-12-31T23:59:59.9999999Z',
    '0000-01-01T00:00:00Z', ['2', '1']],
  ['end of day with a zero-second offset fraction',
    '2026-11-28T24:00:00+00:00:00.1', '2026-11-28T23:59:59.9Z',
    '2026-11-29T00:00:00Z', ['2', '1']],
  ['compact slash end of day with a zero-second offset fraction',
    '2026/11/28/240000+00:00:00.1', '2026-11-28T23:59:59.9Z',
    '2026-11-29T00:00:00Z', ['2', '1']],
  ['compact slash clock with a zero-second offset fraction',
    '2026/11/28/150405.1+00:00:00.9', '2026-11-28T15:04:04.2Z',
    '2026-11-28T15:04:04.3Z', ['2', '1']],
  ['comment before a zero-second offset fraction',
    '2026-11-28T15:04:05+00:00:00(x).9', '2026-11-28T15:04:04.1Z',
    '2026-11-28T15:04:04.2Z', ['2', '1']],
  ['month-name one-digit hour, comment before a zero-second offset fraction',
    '28 Nov 2026 5:04:05 GMT+00:00:00(x).1234567', '2026-11-28T05:04:04.8765433Z',
    '2026-11-28T05:04:04.8765434Z', ['2', '1']],
  ['nonzero whole second still keeps the offset fraction',
    '2026-11-28T24:00:00+00:00:01.1', '2026-11-28T23:59:58.9Z',
    '2026-11-28T23:59:59Z', ['2', '1']],
] as const) {
  test(`round 45 finding 2 ${name}`, () => assertInstant(stamp, instant, other, order))
}

for (const stamp of [
  '2026-11-28T12:00:00+00.1',
  '2026-11-28T12:00:00+00:00.000001',
  '2026-11-28T12:00:00-0000,000001',
]) {
  test(`round 45 finding 2 control, no seconds field stays at the clock: ${stamp}`, () => {
    assertInstant(stamp, '2026-11-28T12:00:00Z', '2026-11-28T12:00:00.0000001Z', ['2', '1'])
  })
}

for (const [name, stamp, instant, other, order] of [
  ['slash compact clock, comment inside offset seconds',
    '2026/11/28/150405+05:45:(x)30.25', '2026-11-28T09:18:34.75Z',
    '2026-11-28T09:18:34.76Z', ['2', '1']],
  ['month-name, comment inside offset seconds',
    '28 Nov 2026 15:04:05 GMT+05:45:(x)30.1234567', '2026-11-28T09:18:34.8765433Z',
    '2026-11-28T09:18:34.8765434Z', ['2', '1']],
  ['month-name one-digit hour, comment inside offset minutes',
    '28 Nov 2026 5:04:05 GMT+05:(x)45:30.1234567', '2026-11-27T23:18:34.8765433Z',
    '2026-11-27T23:18:34.8765434Z', ['2', '1']],
  ['ISO control, comment inside offset seconds',
    '2026-11-28T15:04:05+05:45:(x)30.1234567', '2026-11-28T09:18:34.8765433Z',
    '2026-11-28T09:18:34.8765434Z', ['2', '1']],
] as const) {
  test(`round 45 finding 3 ${name}`, () => assertInstant(stamp, instant, other, order))
}

for (const stamp of [
  '28 Nov 2026 15:04:05 GMT+013045',
  '28 Nov 2026 5:04:05+05:45:30',
  '28 Nov 2026 5:04:05+05:45:00.1234567',
  '28 Nov 2026 15:04:05 GMT+01:30:(x)45',
]) {
  test(`round 45 control stays at epoch: ${stamp}`, () => assertEpoch(stamp))
}

test('round 45 server history keys match Case Files for zero-second offset fractions', async () => {
  const rows: [string, string][] = [
    ['2026-11-28T15:04:05.1+00:00:00.9', '2026-11-28T15:04:04.2'],
    ['2026-11-28T15:04:05.1-00:00:00.9', '2026-11-28T15:04:06.'],
    ['2026-11-28T15:04:05+00:00:00.000000001', '2026-11-28T15:04:04.999999999'],
    ['0001-01-01T00:00:00+00:00:00.000000001', '0000-12-31T23:59:59.999999999'],
    ['0000-01-01T00:00:00.0000001+00:00:00.0000002', '-001-12-31T23:59:59.9999999'],
    ['2026-11-28T24:00:00+00:00:00.1', '2026-11-28T23:59:59.9'],
    ['2026/11/28/240000+00:00:00.1', '2026-11-28T23:59:59.9'],
    ['2026/11/28/150405.1+00:00:00.9', '2026-11-28T15:04:04.2'],
    ['2026-11-28T24:00:00+00:00:01.1', '2026-11-28T23:59:58.9'],
    ['2026-11-28T12:00:00+00.1', '2026-11-28T12:00:00.'],
  ]
  const { stdout } = await execFileAsync('python3', ['-B', '-c', `
import json, sys
from app.db import _history_timestamp
print(json.dumps([_history_timestamp(stamp) for stamp in json.loads(sys.argv[1])]))
`, JSON.stringify(rows.map(([stamp]) => stamp))], {
    cwd: new URL('../../server/', import.meta.url),
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(stdout), rows.map(([, key]) => key))
})
