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
        print(json.dumps([(row['id'], _history_timestamp(row['created_at'])) for row in db.list(table, 2)]))
`, stamp, reference], {
    cwd: new URL('../../server/', import.meta.url),
    encoding: 'utf8',
  })
  const expected = [[10, key], [9, key]]
  assert.deepEqual(stdout.trim().split('\n').map((line) => JSON.parse(line)), [expected, expected], stamp)
}

test('a single digit separates the date and precise clock on the Dashboard and in History', () =>
  inTimeZone('America/St_Johns', async () => {
    const stamp = '2026-11-28712:00:00.123456789Z'
    const key = '2026-11-28T12:00:00.123456789'
    assertDashboardTie(stamp, `${key}Z`)
    await assertHistoryTie(stamp, `${key}Z`, key)
  })
)

test('labels on named zero offsets preserve early years with and without clocks', () =>
  inTimeZone('America/St_Johns', () => {
    for (const [stamp, exact] of [
      ['0099-11-28 GMT-0', '0099-11-28T00:00:00Z'],
      ['+000099-11-28 12:00:00 GMT-0', '0099-11-28T12:00:00Z'],
    ]) {
      assertDashboardTie(stamp, exact, '9')
      assertDashboardTie(`${stamp} (UTC)`, exact, '9')
    }
  })
)

test('native zone names and a trailing GMT still trigger the 24-hour guard', () =>
  inTimeZone('America/St_Johns', () => {
    for (const suffix of ['GMT+24:00', 'EST+24:00', 'GMT+24:00 (label) GMT']) {
      assertDashboardTie(`2026-11-28 12:00:00 ${suffix}`, '1970-01-01T00:00:00Z', '9')
    }
  })
)

test('labels preserve fractional clocks, offset seconds, and minute carry', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [stamp, exact] of [
      ['2026-11-28/12:00:00.123456789Z', '2026-11-28T12:00:00.123456789Z'],
      ['2026-11-28/11:59:01-00:00:59', '2026-11-28T12:00:00Z'],
      ['2026-11-28 12:01:00 GMT+22:60', '2026-11-27T13:01:00Z'],
    ]) {
      assertDashboardTie(stamp, exact)
      assertDashboardTie(`${stamp} (UTC)`, exact)
    }
  })
)

test('History retains the fractional offset with whitespace before the clock and the offset', () =>
  inTimeZone('Europe/Berlin', async () => {
    const stamp = '2026-11-28 \t12:00:00 +00:00:01.000001'
    const reference = '2026-11-28T12:00:00 +00:00:01.000001'
    const key = '2026-11-28T11:59:58.999999'
    assertDashboardTie(stamp, reference)
    await assertHistoryTie('2026-11-28 12:00:00 +00:00:01.000001', reference, key)
    await assertHistoryTie(stamp, reference, key)
  })
)

test('one-digit hours and spaced minutes preserve fine clock digits', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const suffix of ['+00:1', '+0:01', '+00: 01', ' GMT+0:01']) {
      assertDashboardTie(`2026-11-28 12:01:00.1234${suffix}`, '2026-11-28T12:00:00.1234Z')
    }
  })
)

test('native named zones preserve fine clock digits after a slash', () =>
  inTimeZone('America/St_Johns', () => {
    for (const [suffix, hour] of [['GMT-05:00', '17'], ['EST', '17'], ['PST', '20']]) {
      assertDashboardTie(`2026-11-28/12:00:00.1234 ${suffix}`, `2026-11-28T${hour}:00:00.1234Z`)
    }
  })
)
