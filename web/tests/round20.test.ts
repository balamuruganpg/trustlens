import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const runPython = promisify(execFile)

async function inTimeZone(zone: string, run: () => void | Promise<void>) {
  const original = process.env.TZ
  process.env.TZ = zone
  try {
    await run()
  } finally {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  }
}

function assertDashboardTie(stamp: string, exact: string, id = '10') {
  const row = { id, created_at: stamp }
  const sameId = { id, created_at: exact }
  const reference = { id: id === '10' ? '9' : '10', created_at: exact }
  assert.equal(compare(row, sameId), 0, stamp)
  assert.equal(compare(sameId, row), 0, stamp)
  for (const rows of [[row, reference], [reference, row]]) {
    assert.deepEqual(rows.sort(compare).map((item) => item.id), ['10', '9'], stamp)
  }
}

async function assertHistoryTie(stamp: string, reference: string, key: string) {
  const { stdout } = await runPython('python3', ['-B', '-c', `
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, 'server')
from app.db import Database, _history_timestamp

stamp, reference = sys.argv[1:]
with TemporaryDirectory() as directory:
    db = Database(Path(directory) / 'history.sqlite3')
    db.initialize()
    for table in ('scans', 'traces'):
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.executemany(
                f"INSERT INTO {table} (id, created_at, payload, score, flagged, categories) "
                "VALUES (?, ?, ?, 0, 0, '[]')",
                [(9, reference, '{"result": {}}'), (10, stamp, '{"result": {}}')],
            )
        print(json.dumps([
            db.list(table, 1)[0]['id'],
            [(row['id'], _history_timestamp(row['created_at'])) for row in db.list(table, 2)],
        ]))
`, stamp, reference], {
    cwd: new URL('../../', import.meta.url),
    encoding: 'utf8',
  })
  const expected = [10, [[10, key], [9, key]]]
  assert.deepEqual(stdout.trim().split('\n').map((line) => JSON.parse(line)), [expected, expected], stamp)
}

const digitSeparatorDates = [
  ['2026-11-28', '2026-11-28'],
  ['20261128', '2026-11-28'],
  ['2026W486', '2026-11-28'],
  ['2026-W48', '2026-11-23'],
]

test('Dashboard preserves nine clock digits after digit separators on calendar and week dates', () =>
  inTimeZone('America/St_Johns', () => {
    for (const [day] of digitSeparatorDates) {
      assertDashboardTie(`${day}712:00:00.123456789Z`, `${day}T12:00:00.123456789Z`)
    }
  })
)

test('both History lists preserve nine clock digits after digit separators on calendar and week dates', () =>
  inTimeZone('America/St_Johns', async () => {
    for (const [day, calendarDay] of digitSeparatorDates) {
      await assertHistoryTie(`${day}712:00:00.123456789Z`, `${day}T12:00:00.123456789Z`, `${calendarDay}T12:00:00.123456789`)
    }
  })
)

test('date-only GMT zero offsets with explicit seconds preserve early years', () =>
  inTimeZone('America/St_Johns', () => {
    for (const [stamp, exact] of [
      ['0098-11-28 GMT+00:00', '0098-11-28T00:00:00Z'],
      ['0098-11-28 GMT+00:00:00', '0098-11-28T00:00:00Z'],
      ['+000098-11-28 GMT+00:00:00', '0098-11-28T00:00:00Z'],
      ['+000098-11-28 12:00:00.1234 GMT+00:00:00', '0098-11-28T12:00:00.1234Z'],
    ]) {
      for (const label of ['', ' (UTC)']) assertDashboardTie(`${stamp}${label}`, exact, '9')
    }
  })
)

test('Z prefixes and trailing native zones cannot bypass the 24-hour offset guard', () =>
  inTimeZone('America/St_Johns', () => {
    for (const suffix of ['GMT+24:00', 'Z+24:00', 'GMT-25:00 (label) GMT', 'GMT-25:00 (label) EDT', 'PDT+2400 (label) CST']) {
      assertDashboardTie(`2026-11-28 12:00:00 ${suffix}`, '1970-01-01T00:00:00Z', '9')
    }
  })
)

test('labels between GMT and the numeric offset preserve fine clock digits and offset carry', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [clock, offset] of [['12:01:00', '+00:01'], ['12:01:01', '+00:00:61']]) {
      for (const suffix of [`GMT${offset} (UTC)`, `GMT (UTC)${offset}`]) {
        assertDashboardTie(`2026-11-28/${clock}.1234 ${suffix}`, '2026-11-28T12:00:00.1234Z')
      }
    }
  })
)

test('repeated whitespace before fractional offsets preserves Dashboard and History ties', () =>
  inTimeZone('Europe/Berlin', async () => {
    const reference = '2026-11-28 12:00:00 +00:00:01.000001'
    for (const gap of [' ', '\t', '  ', '\r\n']) {
      const stamp = `2026-11-28 \t12:00:00${gap}+00:00:01.000001`
      assertDashboardTie(stamp, reference)
      await assertHistoryTie(stamp, reference, '2026-11-28T11:59:58.999999')
    }
  })
)

test('numeric offsets with seconds support reduced-width hours and spaced minutes', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const offset of ['+00:1', '+0:01', '+00:01:00', '+0:01:00', '+00: 01:00']) {
      assertDashboardTie(`2026-11-28 12:01:00.1234${offset}`, '2026-11-28T12:00:00.1234Z')
    }
  })
)

test('native zone names preserve fine space-separated clocks and early millisecond clocks', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [stamp, exact, id] of [
      ['2026-11-28/12:00:00.1234 GMT-05:00', '2026-11-28T17:00:00.1234Z', '10'],
      ['2026-11-28/12:00:00.1234 CDT', '2026-11-28T17:00:00.1234Z', '10'],
      ['2026-11-28 12:00:00.1234 CDT', '2026-11-28T17:00:00.1234Z', '10'],
      ['0098-11-28/12:00:00.123 GMT-06:00', '0098-11-28T18:00:00.123Z', '9'],
      ['0098-11-28/12:00:00.123 CST', '0098-11-28T18:00:00.123Z', '9'],
      ['0098-11-28/12:00:00.1234 CST', '0098-11-28T18:00:00.1234Z', '9'],
    ]) assertDashboardTie(stamp, exact, id)
  })
)

test('spaced 61-minute offsets carry at millisecond and sub-millisecond clock precision', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [offset, fraction, utcClock] of [
      ['+00:1', '.123', '12:00:00'],
      ['+00:61', '.123', '11:00:00'],
      ['+00: 61', '.123', '11:00:00'],
      ['+00: 61', '.1234', '11:00:00'],
    ]) assertDashboardTie(`2026-11-28 12:01:00${fraction}${offset}`, `2026-11-28T${utcClock}${fraction}Z`)
  })
)

test('native abbreviation prefixes preserve fine clock digits with labeled numeric offsets', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [offset, fraction, utcClock] of [
      ['GMT+00:01', '.1234', '12:00:00'],
      ['EST+00:01', '.123', '12:00:00'],
      ['EST+00:01', '.1234', '12:00:00'],
      ['pDt-00:01', '.1234', '12:02:00'],
    ]) assertDashboardTie(`2026-11-28/12:01:00${fraction} ${offset} (UTC)`, `2026-11-28T${utcClock}${fraction}Z`)
  })
)
