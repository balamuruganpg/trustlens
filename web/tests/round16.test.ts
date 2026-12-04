import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

type Row = Parameters<typeof compare>[0]

const execFileAsync = promisify(execFile)

async function inTimeZone(zone: string, run: () => void | Promise<void>) {
  const originalZone = process.env.TZ
  process.env.TZ = zone
  try {
    await run()
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
}

function assertDashboardTie(row: Row, reference: Row) {
  assert.equal(compare(row, { ...reference, id: row.id }), 0, row.created_at)
  for (const rows of [[row, reference], [reference, row]]) {
    assert.deepEqual(rows.sort(compare).map(({ id }) => id), ['10', '9'], row.created_at)
  }
}

async function assertHistoryOrder(row: Row, reference: Row, expected: [number, string][]) {
  const { stdout } = await execFileAsync('python3', ['-B', '-c', `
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

test('History keeps fine clock fractions after an underscore and in compact clocks', () =>
  inTimeZone('America/St_Johns', async () => {
    const key = '2026-11-28T12:00:00.1234587'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const clock of ['T11:59:59', '_11:59:59', 'T115959', '\t115959', '\u00a011:59:59']) {
      const row = { id: '10', created_at: `2026-11-28${clock}.1234567-00:00:01.0000029` }
      assertDashboardTie(row, utc)
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
    }
  })
)

test('offset minutes and seconds above 60 carry when the total is below 24 hours', () =>
  inTimeZone('Asia/Kathmandu', async () => {
    const key = '2026-11-28T12:00:00.000001'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const clock of ['11:58:59-00:01:01', '11:58:59-00:00:61', '10:59:00-00:61', '10:19:21-00:99:99']) {
      const row = { id: '10', created_at: `2026-11-28T${clock}.000001` }
      assertDashboardTie(row, utc)
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
    }
  })
)

test('named UTC suffixes with signed zero offsets preserve expanded years', () =>
  inTimeZone('America/Los_Angeles', () => {
    const utc = { id: '10', created_at: '0099-11-28T12:00:00Z' }
    for (const suffix of ['UTC+0000', 'GMT-0000', 'UTC+00:00', 'UT+0000', 'ut-00:00']) {
      assertDashboardTie({ id: '9', created_at: `+000099-11-28 12:00:00 ${suffix}` }, utc)
    }
  })
)

test('coloned offsets at or above 24 hours fall back with a space or T separator', () =>
  inTimeZone('Pacific/Chatham', async () => {
    const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
    for (const clock of ['T12:00:00+24:00', ' 12:00:00+23:60', ' 12:00:00+24:00', ' 12:00:00+24:00:01']) {
      const row = { id: '9', created_at: `2026-11-28${clock}` }
      assertDashboardTie(row, epoch)
      await assertHistoryOrder(row, epoch, [[9, row.created_at], [10, '1970-01-01T00:00:00.']])
    }
  })
)

test('four-digit years with named UTC suffixes preserve the year and clock fraction', () =>
  inTimeZone('America/Los_Angeles', () => {
    for (const year of ['+000099', '0099']) {
      assertDashboardTie({ id: '9', created_at: `${year}-11-28 12:00:00 UT` }, { id: '10', created_at: '0099-11-28T12:00:00Z' })
    }
    for (const year of ['+002026', '2026']) {
      assertDashboardTie(
        { id: '10', created_at: `${year}-11-28 12:00:00.1234 GMT+0000` },
        { id: '9', created_at: '2026-11-28T12:00:00.1234Z' },
      )
    }
  })
)

test('compact carries to 24 hours use the fallback for either offset sign', () =>
  inTimeZone('Pacific/Chatham', async () => {
    const epoch = { id: '10', created_at: '1970-01-01T00:00:00Z' }
    for (const clock of ['T12:00:00+2360', ' 12:00:00+23:60', ' 12:00:00+2360', ' 12:00:00-2360']) {
      const row = { id: '9', created_at: `2026-11-28${clock}` }
      assertDashboardTie(row, epoch)
      await assertHistoryOrder(row, epoch, [[9, row.created_at], [10, '1970-01-01T00:00:00.']])
    }
  })
)
