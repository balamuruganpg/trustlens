import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

type Row = Parameters<typeof compare>[0]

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

function assertDashboardTie(row: Row, reference: Row) {
  const sameId = { ...reference, id: row.id }
  assert.equal(compare(row, sameId), 0, row.created_at)
  assert.equal(compare(sameId, row), 0, row.created_at)
  for (const rows of [[row, reference], [reference, row]]) {
    assert.deepEqual(rows.sort(compare).map(({ id }) => id), ['10', '9'], row.created_at)
  }
}

async function assertHistoryOrder(row: Row, reference: Row, expected: [number, string][]) {
  const { stdout } = await runPython('python3', ['-B', '-c', `
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from app.db import Database, _history_timestamp

row_id, stamp, reference_id, reference = sys.argv[1:]
payload = '{"result": {}}'
rows = [(int(row_id), stamp, payload), (int(reference_id), reference, payload)]
with TemporaryDirectory() as directory:
    db = Database(Path(directory) / 'history.sqlite3')
    db.initialize()
    for table in ('scans', 'traces'):
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.executemany(
                f"INSERT INTO {table} (id, created_at, payload, score, flagged, categories) "
                "VALUES (?, ?, ?, 0, 0, '[]')",
                rows,
            )
        print(json.dumps([(item['id'], _history_timestamp(item['created_at'])) for item in db.list(table, 2)]))
`, row.id, row.created_at, reference.id, reference.created_at], {
    cwd: new URL('../../server/', import.meta.url),
    encoding: 'utf8',
  })
  assert.deepEqual(stdout.trim().split('\n').map((line) => JSON.parse(line)), [expected, expected], row.created_at)
}

test('slash-separated clocks retain seven digits through fractional offset conversion', () =>
  inTimeZone('America/St_Johns', async () => {
    const key = '2026-11-28T12:00:00.1234587'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const separator of ['_', '/']) {
      const row = { id: '10', created_at: `2026-11-28${separator}11:59:59.1234567-00:00:01.0000029` }
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
      assertDashboardTie(row, utc)
    }
  })
)

test('short and spaced named zero offsets preserve early years and nine-digit fractions', () =>
  inTimeZone('America/Los_Angeles', () => {
    const earlyUtc = { id: '10', created_at: '0099-11-28T12:00:00Z' }
    for (const year of ['+000099', '0099']) {
      for (const suffix of ['GMT-0000', 'GMT-00', 'GMT -0000', 'UTC\t+00:00']) {
        assertDashboardTie({ id: '9', created_at: `${year}-11-28 12:00:00 ${suffix}` }, earlyUtc)
      }
    }

    const preciseUtc = { id: '9', created_at: '2026-11-28T12:00:00.123456789Z' }
    for (const suffix of ['UTC+00:00', 'UTC +00:00', 'UTC+00']) {
      assertDashboardTie({ id: '10', created_at: `2026-11-28 12:00:00.123456789 ${suffix}` }, preciseUtc)
    }
  })
)

test('legacy numeric offsets at or above 24 hours use the Dashboard epoch fallback', () =>
  inTimeZone('Pacific/Chatham', async () => {
    const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
    for (const clock of [
      '_12:00:00+24:00', '/12:00:00+24:00', '_12:00:00-2361', '/12:00:00-2361',
      ' 12:00:00+24:0', ' 12:00:00 GMT+24:00', ' 12:00:00 GMT-2361',
    ]) {
      const row = { id: '9', created_at: `2026-11-28${clock}` }
      assertDashboardTie(row, epoch)
      await assertHistoryOrder(row, epoch, [[9, row.created_at], [10, '1970-01-01T00:00:00.']])
    }
  })
)

test('slash-separated clocks carry in-range offset minutes and seconds', () =>
  inTimeZone('Asia/Kathmandu', async () => {
    const key = '2026-11-28T12:00:00.000001'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const separator of ['_', '/']) {
      for (const clock of ['11:58:59-00:00:61.000001', '10:59:00-00:61.000001']) {
        const row = { id: '10', created_at: `2026-11-28${separator}${clock}` }
        assertDashboardTie(row, utc)
        await assertHistoryOrder(row, utc, [[10, key], [9, key]])
      }
    }
  })
)

test('early dates with a named zero offset and no clock sort at UTC midnight', () =>
  inTimeZone('America/Los_Angeles', () => {
    const utc = { id: '10', created_at: '0099-11-28T00:00:00Z' }
    for (const year of ['+000099', '0099']) {
      for (const suffix of ['', ' 00:00 UTC+00:00', ' UTC+00:00']) {
        assertDashboardTie({ id: '9', created_at: `${year}-11-28${suffix}` }, utc)
      }
    }
  })
)

test('History retains nine compact clock digits after runs of date-clock whitespace', () =>
  inTimeZone('Europe/Berlin', async () => {
    const key = '2026-11-28T12:00:00.123456789'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const separator of ['\n', '\r\n', '  ']) {
      const row = { id: '10', created_at: `2026-11-28${separator}1200,123456789Z` }
      assertDashboardTie(row, utc)
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
    }
  })
)
