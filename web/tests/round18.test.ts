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
  assert.deepEqual([row, reference].sort(compare).map((item) => item.id), ['10', '9'], stamp)
  assert.deepEqual([reference, row].sort(compare).map((item) => item.id), ['10', '9'], stamp)
}

async function assertHistoryTie(stamp: string, exact: string) {
  const { stdout } = await runPython('python3', ['-B', '-c', `
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from app.db import Database, _history_timestamp

stamp, exact = sys.argv[1:]
with TemporaryDirectory() as directory:
    db = Database(Path(directory) / 'history.sqlite3')
    db.initialize()
    for table in ('scans', 'traces'):
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.executemany(
                f"INSERT INTO {table} (id, created_at, payload, score, flagged, categories) "
                "VALUES (?, ?, ?, 0, 0, '[]')",
                [(9, exact, '{"result": {}}'), (10, stamp, '{"result": {}}')],
            )
        print(json.dumps([(row['id'], _history_timestamp(row['created_at'])) for row in db.list(table, 2)]))
`, stamp, exact], {
    cwd: new URL('../../server/', import.meta.url),
    encoding: 'utf8',
  })
  const utc = exact.slice(0, -1)
  const key = utc.includes('.') ? utc : `${utc}.`
  const expected = [[10, key], [9, key]]
  assert.deepEqual(stdout.trim().split('\n').map((line) => JSON.parse(line)), [expected, expected], stamp)
}

test('slash-separated fractional clocks retain UTC with Z, a named zero offset, or no suffix', () =>
  inTimeZone('America/St_Johns', async () => {
    const exact = '2026-11-28T12:00:00.1234Z'
    assertDashboardTie('2026-11-28_12:00:00.1234Z', exact)
    for (const suffix of ['+00:00', 'Z', ' GMT-00', '']) {
      const stamp = `2026-11-28/12:00:00.1234${suffix}`
      assertDashboardTie(stamp, exact, suffix ? '10' : '9')
      if (suffix !== ' GMT-00') await assertHistoryTie(stamp, exact)
    }
  })
)

test('single-character date-clock separators retain nine digits through offset conversion', () =>
  inTimeZone('America/St_Johns', async () => {
    const exact = '2026-11-28T12:00:00.123458789Z'
    for (const separator of ['/', '@', '.']) {
      const stamp = `2026-11-28${separator}11:59:59.123456789-00:00:01.0000029`
      assertDashboardTie(stamp, exact)
      await assertHistoryTie(stamp, exact)
    }
  })
)

test('one-digit named zero offsets preserve early years and precise clocks', () =>
  inTimeZone('America/Los_Angeles', () => {
    for (const year of ['0099', '+000099']) {
      for (const clock of ['', ' 12:00:00']) {
        const exact = `0099-11-28T${clock ? '12' : '00'}:00:00Z`
        for (const suffix of ['GMT-00', 'GMT-0', 'UTC +00:0']) {
          assertDashboardTie(`${year}-11-28${clock} ${suffix}`, exact, '9')
        }
      }
    }
    assertDashboardTie('2026-11-28 12:00:00.123456789 GMT-0', '2026-11-28T12:00:00.123456789Z')
  })
)

test('padded, spaced, and parenthesized 24-hour offsets fall back to epoch', () =>
  inTimeZone('Pacific/Chatham', () => {
    const epoch = '1970-01-01T00:00:00Z'
    for (const clock of [
      '/12:00:00+24:0', '/12:00:00+024:00', ' 12:00:00+24:000',
      ' 12:00:00+24: 00', ' 12:00:00 GMT+24:00 (GMT)', ' 12:00:00 GMT-2400 (local (label))',
    ]) {
      assertDashboardTie(`2026-11-28${clock}`, epoch, '9')
    }
    for (const suffix of ['+00: 01', ' GMT+00:01 (GMT)']) {
      assertDashboardTie(`2026-11-28 12:01:00${suffix}`, '2026-11-28T12:00:00Z')
    }
  })
)

test('slash-separated clocks apply offset seconds below and above a full minute', () =>
  inTimeZone('Asia/Kathmandu', async () => {
    for (const [clock, utcClock] of [
      ['11:59:01-00:00:59', '12:00:00'],
      ['11:59:00-00:00:60', '12:00:00'],
      ['11:58:59-00:00:61', '12:00:00'],
      ['11:59:01.1234-00:00:59', '12:00:00.1234'],
    ]) {
      const exact = `2026-11-28T${utcClock}Z`
      for (const separator of ['_', '/']) {
        const stamp = `2026-11-28${separator}${clock}`
        assertDashboardTie(stamp, exact)
        await assertHistoryTie(stamp, exact)
      }
    }
  })
)

test('History handles runs of date-clock whitespace with only an offset fraction', () =>
  inTimeZone('Europe/Berlin', async () => {
    const exact = '2026-11-28T11:59:58.999999Z'
    for (const separator of [' ', ' \t', '\r\n']) {
      const stamp = `2026-11-28${separator}12:00:00+00:00:01.000001`
      assertDashboardTie(stamp, exact)
      await assertHistoryTie(stamp, exact)
    }
  })
)

test('in-range named and one-digit-minute offsets retain precision and carry', () =>
  inTimeZone('Pacific/Chatham', () => {
    for (const [clock, exact] of [
      ['.123+00:1', '2026-11-28T12:00:00.123Z'],
      ['.1234+00:01', '2026-11-28T12:00:00.1234Z'],
      ['.1234+00:1', '2026-11-28T12:00:00.1234Z'],
      ['.1234 GMT+00:01', '2026-11-28T12:00:00.1234Z'],
      ['+22:60', '2026-11-27T13:01:00Z'],
      [' GMT+22:60', '2026-11-27T13:01:00Z'],
    ]) {
      assertDashboardTie(`2026-11-28 12:01:00${clock}`, exact)
    }
  })
)
