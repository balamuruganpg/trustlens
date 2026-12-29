import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarFields, isCalendarDay } from '../src/lib/calendarFields.ts'
import { compareCasesNewestFirst, parseStoredTimestamp } from '../src/lib/caseOrder.ts'
import { formatWhen } from '../src/lib/format.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']

function inEachTimeZone(check: () => void) {
  const originalTimeZone = process.env.TZ
  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      check()
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }
}

test('days past the end of the month stay unparsed, as on the server', () => {
  inEachTimeZone(() => {
    for (const stamp of [
      '2026-02-29T00:00:00Z',
      '2026-02-29',
      '2026-04-31T00:00:00Z',
      '2026-02-29 12:00:00',
      'Feb 29 2026 12:00 GMT',
      'Feb 30 2026',
      '02/30/2026 12:00:00Z',
      '2026/02/30 12:00Z',
      'Sat, 31 Apr 2026 12:00 GMT',
      'Feb 29 1900 00:00 GMT',
    ]) {
      assert.equal(parseStoredTimestamp(stamp), null, stamp)
    }
  })
  assert.equal(formatWhen('2026-02-29T00:00:00Z'), '2026-02-29T00:00:00Z')
})

test('an unparsed impossible day no longer shares the next month’s instant', () => {
  const rows = [
    { id: '1', created_at: '2026-02-29T00:00:00Z' },
    { id: '2', created_at: '2026-03-01T00:00:00Z' },
    { id: '3', created_at: '2026-02-28T00:00:00Z' },
  ]
  assert.deepEqual(rows.sort(compareCasesNewestFirst).map(({ id }) => id), ['2', '3', '1'])
})

test('leap days and real month ends still parse', () => {
  inEachTimeZone(() => {
    for (const [stamp, instant] of [
      ['2028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'],
      ['Feb 29 2028 12:00 GMT', '2028-02-29T12:00:00.000Z'],
      ['29 Feb 2000 00:00 GMT', '2000-02-29T00:00:00.000Z'],
      ['Feb 29 00 00:00 GMT', '2000-02-29T00:00:00.000Z'],
      ['+002028-02-29T00:00:00Z', '2028-02-29T00:00:00.000Z'],
      ['2026-04-30T00:00:00Z', '2026-04-30T00:00:00.000Z'],
      ['Dec 31 1999 23:00 -0100', '2000-01-01T00:00:00.000Z'],
    ]) {
      assert.deepEqual(parseStoredTimestamp(stamp), [Date.parse(instant), ''], stamp)
    }
  })
})

test('calendar fields follow the Date.parse day order', () => {
  assert.deepEqual(calendarFields('Sat, 28 Nov 2026 12:00:00 GMT'), [2026, 11, 28])
  assert.deepEqual(calendarFields('Sat Nov 28 12:00:00 2026'), [2026, 11, 28])
  assert.deepEqual(calendarFields('11/29/26 12:00:00Z'), [2026, 11, 29])
  assert.deepEqual(calendarFields('11/28/50 12:00'), [1950, 11, 28])
  assert.deepEqual(calendarFields('11-29-2026 12:00:00Z'), [2026, 11, 29])
  assert.deepEqual(calendarFields('2026.11.28 12:00:00Z'), [2026, 11, 28])
  assert.deepEqual(calendarFields('12:00:00 2026-11-29'), [2026, 11, 29])
  assert.deepEqual(calendarFields('Nov 28 2026 12:00 GMT+0100 (CET)'), [2026, 11, 28])
  assert.deepEqual(calendarFields('0026-11-28'), [26, 11, 28])
  assert.equal(calendarFields('not a date'), null)
  assert.equal(isCalendarDay('not a date'), true)
})

test('legacy clocks keep the instant the server sorts by', () => {
  // The same stamps are pinned in server/tests/test_legacy_history.py.
  for (const [stamp, instant] of [
    ['Nov 28 2026 00:15:00Z', '2026-11-28T00:15:00.000Z'],
    ['Sat, 28 Nov 2026 12:00:00 GMT', '2026-11-28T12:00:00.000Z'],
    ['2026.11.28 12:00:00Z', '2026-11-28T12:00:00.000Z'],
    ['11-29-2026 12:00:00Z', '2026-11-29T12:00:00.000Z'],
    ['11/29/26 12:00:00Z', '2026-11-29T12:00:00.000Z'],
    ['(case) 2026-11-29T12:00:00Z', '2026-11-29T12:00:00.000Z'],
    ['((note)) 2026-11-29T12:00:00Z', '2026-11-29T12:00:00.000Z'],
    ['Nov 28 2026 12:00 EST', '2026-11-28T17:00:00.000Z'],
  ]) {
    assert.deepEqual(parseStoredTimestamp(stamp), [Date.parse(instant), ''], stamp)
  }
})

test('a clock at the start of the text keeps its digits beyond milliseconds', () => {
  inEachTimeZone(() => {
    assert.deepEqual(parseStoredTimestamp('12:00:00.123456 2026-11-28 GMT'), [Date.parse('2026-11-28T12:00:00.123Z'), '456'])
    assert.deepEqual(parseStoredTimestamp('23:59:59.999999 Nov 28 2026 GMT'), [Date.parse('2026-11-28T23:59:59.999Z'), '999'])
  })
})
