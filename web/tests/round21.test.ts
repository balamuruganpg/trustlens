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
  const reference = { id: id === '10' ? '9' : '10', created_at: exact }
  assert.equal(compare(row, { ...reference, id }), 0, stamp)
  assert.deepEqual([reference, row].sort(compare).map((item) => item.id), ['10', '9'], stamp)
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

test('date-only GMT offsets with fractional or compact zero seconds preserve year 0098', () =>
  inTimeZone('America/St_Johns', () => {
    for (const suffix of ['GMT+00:00:00', 'GMT+00:00:00.000', 'GMT+000000', 'GMT+00:00:00.000 (UTC)']) {
      assertDashboardTie(`0098-11-28 ${suffix}`, '0098-11-28T00:00:00Z', '9')
    }
  })
)

test('labels and multiple trailing native zones retain the 24-hour offset guard', () =>
  inTimeZone('America/St_Johns', () => {
    for (const suffix of ['GMT+24:00 PST', 'GMT+24:00 PST (label)', 'GMT+24:00 EST PST']) {
      assertDashboardTie(`2026-11-28 12:00:00 ${suffix}`, '1970-01-01T00:00:00Z', '9')
    }
  })
)

test('a Unicode digit after an extended week weekday preserves the clock fraction in both histories', () =>
  inTimeZone('Europe/Berlin', async () => {
    const stamp = '2026-W48-6\u066112:00:00.1234Z'
    const reference = '2026-W48-6T12:00:00.1234Z'
    assertDashboardTie(stamp, reference)
    await assertHistoryTie(stamp, reference, '2026-11-28T12:00:00.1234')
  })
)

test('whitespace runs containing U+FEFF preserve fractional offsets in both histories', () =>
  inTimeZone('Europe/Berlin', async () => {
    const reference = '2026-11-28 \t12:00:00 +00:00:01.000001'
    for (const gap of [' ', '\u0085\u00a0', '\u202f\ufeff']) {
      const stamp = `2026-11-28 \t12:00:00${gap}+00:00:01.000001`
      assertDashboardTie(stamp, reference)
      await assertHistoryTie(stamp, reference, '2026-11-28T11:59:58.999999')
    }
  })
)

test('fractional offsets retain positive and negative minute carries with spaced fields', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [clock, sign, offset, utc] of [
      ['12:01:00.123', '+', '61.5', '10:59:59.623'],
      ['12:00:00.1', '-', '60,5', '13:00:00.6'],
    ]) {
      for (const space of ['', ' ']) {
        assertDashboardTie(`2026-11-28 ${clock}${sign}00:${space}${offset}`, `2026-11-28T${utc}Z`)
      }
    }
  })
)

test('labeled native prefixes apply explicit numeric offsets to millisecond clocks', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [separator, fraction, offset] of [
      ['/', '.123', '+00:01'],
      ['T', '.1234', '+00:01'],
      ['T', '.123', '+00:01'],
      ['/', '.123', '+00:01:00'],
    ]) {
      assertDashboardTie(`2026-11-28${separator}12:01:00${fraction} mSt${offset} (UTC)`, `2026-11-28T12:00:00${fraction}Z`)
    }
  })
)

test('short or spaced offset seconds preserve the precise UTC instant', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const suffix of ['+00:1', '+0:01:00', '+0:01:0', '+00: 01:00', '+00: 01: 00']) {
      assertDashboardTie(`2026-11-28 12:01:00.1234${suffix}`, '2026-11-28T12:00:00.1234Z')
    }
  })
)

test('named zones resolve millisecond clocks on compact dates and T clocks in other years', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [stamp, utc, id] of [
      ['20261128 12:00:00.123 GMT-05:00', '2026-11-28T17:00:00.123Z', '10'],
      ['20261128 12:00:00.1234 EST', '2026-11-28T17:00:00.1234Z', '10'],
      ['20261128 12:00:00.123 EST', '2026-11-28T17:00:00.123Z', '10'],
      ['0100-11-28T12:00:00.123 GMT-06:00', '0100-11-28T18:00:00.123Z', '9'],
      ['0100-11-28T12:00:00.123 CST', '0100-11-28T18:00:00.123Z', '9'],
      ['+010000-11-28T12:00:00.123 GMT-08:00', '+010000-11-28T20:00:00.123Z', '9'],
      ['+010000-11-28T12:00:00.123 PST', '+010000-11-28T20:00:00.123Z', '9'],
    ]) assertDashboardTie(stamp, utc, id)
  })
)

test('labeled Z and GMT offsets preserve slash-clock precision and carries', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [clock, suffix, utc] of [
      ['12:01:00.1234', 'GMT (UTC)+00:01', '12:00:00.1234'],
      ['12:01:00.1234', 'z (UTC)+00:01', '12:00:00.1234'],
      ['12:01:01.1234', 'GMT (label)+00:00:61', '12:00:00.1234'],
      ['12:01:01.1234', 'z (label)+00:00:61', '12:00:00.1234'],
      ['13:01:00.123', 'GMT (label)+00:61.5', '11:59:59.623'],
      ['13:01:00.123', 'GMT (label)+00: 61.5', '11:59:59.623'],
    ]) assertDashboardTie(`2026-11-28/${clock} ${suffix}`, `2026-11-28T${utc}Z`)
  })
)
