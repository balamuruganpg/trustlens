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

function assertDashboardOrder(row: Row, utc: Row, expected: -1 | 1, sameId: -1 | 0) {
  assert.equal(compare(row, utc), expected, row.created_at)
  assert.equal(compare(utc, row), -expected, row.created_at)
  assert.equal(compare(row, { ...utc, id: row.id }), sameId, row.created_at)
  assert.deepEqual([row, utc].sort(compare), expected === -1 ? [row, utc] : [utc, row], row.created_at)
}

async function assertHistoryOrder(row: Row, utc: Row, expected: [number, string][]) {
  const { stdout } = await execFileAsync('python3', ['-B', '-c', `
import json
import sqlite3
import sys

from app.db import _history_timestamp

db = sqlite3.connect(':memory:')
db.create_function('history_timestamp', 1, _history_timestamp)
row_id, stamp, utc_id, utc = sys.argv[1:]
rows = db.execute("""
    WITH history(id, created_at) AS (VALUES (?, ?), (?, ?))
    SELECT id, history_timestamp(created_at) FROM history
    ORDER BY history_timestamp(created_at) DESC, id DESC
""", (int(row_id), stamp, int(utc_id), utc)).fetchall()
print(json.dumps(rows))
`, row.id, row.created_at, utc.id, utc.created_at], {
    cwd: new URL('../../server/', import.meta.url),
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(stdout), expected, row.created_at)
}

test('History keeps offset digits beyond microseconds in the UTC sort key', () =>
  inTimeZone('America/Los_Angeles', async () => {
    const row = { id: '9', created_at: '2026-11-28T11:59:59-00:00:01.0000019' }
    const utc = { id: '10', created_at: '2026-11-28T12:00:00Z' }
    assertDashboardOrder(row, utc, -1, -1)
    await assertHistoryOrder(row, utc, [[9, '2026-11-28T12:00:00.0000019'], [10, '2026-11-28T12:00:00.']])

    for (const [created_at, key] of [
      ['2026-11-28T11:59:59.9999999-00:00:01.0000019', '2026-11-28T12:00:01.0000018'],
      ['2026-11-28T12:00:01.0000001+00:00:01.0000019', '2026-11-28T11:59:59.9999982'],
    ]) {
      const adjusted = { ...row, created_at }
      const equivalent = { ...utc, created_at: `${key}Z` }
      assertDashboardOrder(adjusted, equivalent, 1, 0)
      await assertHistoryOrder(adjusted, equivalent, [[10, key], [9, key]])
    }
  })
)

test('UT, GMT+0000 and UTC+0000 preserve early expanded years', () =>
  inTimeZone('UTC', () => {
    const utc = { id: '10', created_at: '0001-11-28T12:00:00Z' }
    for (const suffix of ['GMT', 'UTC', 'UT', 'GMT+0000', 'UTC+0000']) {
      assertDashboardOrder({ id: '9', created_at: `+000001-11-28 12:00:00 ${suffix}` }, utc, 1, 0)
    }
  })
)

test('offset seconds and minutes of 60 carry into the next unit', () =>
  inTimeZone('Asia/Kathmandu', async () => {
    const key = '2026-11-28T12:00:00.0000001'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const created_at of [
      '2026-11-28T11:59:00-00:01:00.0000001',
      '2026-11-28T11:59:00-00:00:60.0000001',
      '2026-11-28T11:00:00-00:60.0000001',
    ]) {
      const row = { id: '10', created_at }
      assertDashboardOrder(row, utc, -1, 0)
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
    }
  })
)

test('History keeps all clock fraction digits with lowercase t and decimal commas', () =>
  inTimeZone('America/St_Johns', async () => {
    const key = '2026-11-28T12:00:00.1234568'
    const utc = { id: '9', created_at: `${key}Z` }
    for (const [separator, decimal] of [['T', '.'], ['t', '.'], ['T', ',']]) {
      const row = { id: '10', created_at: `2026-11-28${separator}11:59:59${decimal}1234567-00:00:01.0000001` }
      assertDashboardOrder(row, utc, -1, 0)
      await assertHistoryOrder(row, utc, [[10, key], [9, key]])
    }
  })
)
