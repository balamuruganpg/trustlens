import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const runPython = promisify(execFile)
const EPOCH = '1970-01-01T00:00:00Z'

function assertOrder(stamp: string, instant: string, otherStamp: string, newestFirst: string[]) {
  const row = { id: '1', created_at: stamp }
  const other = { id: '2', created_at: otherStamp }
  assert.equal(compare(row, { ...row, created_at: instant }), 0, stamp)
  assert.deepEqual([other, row].sort(compare).map(({ id }) => id), newestFirst, stamp)
}

async function readHistoryOrders(first: string, second: string) {
  const { stdout } = await runPython('python3', ['-B', '-c', `
import json
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, 'server')
from app.db import Database

with TemporaryDirectory() as directory:
    db = Database(Path(directory) / 'history.sqlite3')
    db.initialize()
    orders = {}
    for table in ('scans', 'traces'):
        with closing(sqlite3.connect(db.path)) as connection, connection:
            connection.executemany(
                f"INSERT INTO {table} (id, created_at, payload, score, flagged, categories) "
                "VALUES (?, ?, ?, 0, 0, '[]')",
                [(index, stamp, '{"result": {}}') for index, stamp in enumerate(sys.argv[1:], 1)],
            )
        orders[table] = [[row['id'] for row in db.list(table, limit)] for limit in (50, 1)]
    print(json.dumps(orders))
`, first, second], { cwd: new URL('../../', import.meta.url), encoding: 'utf8' })
  return JSON.parse(stdout)
}

for (const [name, stamp, instant, other, newestFirst] of [
  ['F2 nonbreaking space before an offset with a fractional clock',
    '2026-11-28 12:00:00.120001\u00a0+05:45', '2026-11-28T06:15:00.120001Z', '2026-11-28T06:15:00.120000Z', [1, 2]],
  ['F2 nonbreaking space before an offset with a whole-second clock',
    '2026-11-28T12:00:00\u00a0+05:45', '2026-11-28T06:15:00Z', '2026-11-28T06:15:01Z', [2, 1]],
  ['F3 offset into year zero',
    '0001-01-01T00:10:00+01:00', '0000-12-31T23:10:00Z', '0001-01-01T00:01:00Z', [2, 1]],
  ['F3 offset into year 10000',
    '9999-12-31T23:10:00-01:00', '+010000-01-01T00:10:00Z', '9999-12-31T23:59:00Z', [1, 2]],
  ['F3 fractional offset into year zero',
    '0001-01-01T00:00:01.000000001+00:00:01.000001', '0000-12-31T23:59:59.999999001Z', '0001-01-01T00:00:00Z', [2, 1]],
  ['F3 fractional offset and nanosecond ordering in year 10000',
    '9999-12-31T23:59:58.999999999-00:00:02.000001', '+010000-01-01T00:00:01.000000999Z',
    '9999-12-31T23:59:59.000000998-00:00:02', [1, 2]],
] satisfies [string, string, string, string, number[]][]) {
  test(`round 41 ${name}`, async () => {
    assertOrder(stamp, instant, other, newestFirst.map(String))
    const expected = [newestFirst, newestFirst.slice(0, 1)]
    assert.deepEqual(await readHistoryOrders(stamp, other), { scans: expected, traces: expected })
  })
}

for (const [name, stamp, instant, other, newestFirst] of [
  ['F4 slash separator with a compact clock and numeric offset',
    '2026-11-28/1504+05:45', '2026-11-28T09:19:00Z', '2026-11-28T09:18:59Z', ['1', '2']],
  ['F4 slash separator with an early year and numeric offset',
    '0001-11-28/15:04:05+05:45', '0001-11-28T09:19:05Z', EPOCH, ['2', '1']],
  ['F5 comment before the clock decimal point',
    '2026-11-28T15:04:05(x).123456Z', '2026-11-28T15:04:05.123456Z', '2026-11-28T15:04:05.123455Z', ['1', '2']],
  ['F5 comment before the offset decimal point',
    '2026-11-28T15:04:05+01:30:45(x).25', '2026-11-28T13:33:19.750Z', '2026-11-28T13:33:19.749Z', ['1', '2']],
  ['F6 comment before the EST suffix',
    '2026-11-28T15:04:05.123456(x) EST', '2026-11-28T20:04:05.123456Z', '2026-11-28T20:04:05.123455Z', ['1', '2']],
  ['F7 leading comment before an early timestamp',
    '(x)0001-11-28T15:04:05Z', '0001-11-28T15:04:05Z', EPOCH, ['2', '1']],
  ['F7 leading comment before a modern timestamp',
    '(x)2026-11-28T15:04:05Z', '2026-11-28T15:04:05Z', '2026-11-28T15:04:04Z', ['1', '2']],
] satisfies [string, string, string, string, string[]][]) {
  test(`round 41 ${name}`, () => assertOrder(stamp, instant, other, newestFirst))
}
