import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError, getScan, getTrace } from '../src/api.ts'
import { compareCasesNewestFirst } from '../src/lib/caseOrder.ts'

test('saved scan and trace getters preserve decoded IDs as single path segments', async (t) => {
  const id = '9007199254740993'
  const requests: (string | URL | Request)[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    requests.push(input)
    const url = new URL(String(input), 'https://trustlens.example')
    const [, , collection, segment] = url.pathname.split('/')
    if (decodeURIComponent(segment) !== id) {
      return Response.json({ detail: 'Invalid id' }, { status: 422 })
    }
    const evidence = { id, score: 0, flagged: false, categories: [], signals: [], created_at: '' }
    return Response.json(collection === 'scans'
      ? { ...evidence, text: '', kind: 'case', parent_id: null }
      : { ...evidence, trace_id: '', steps: [] })
  })

  const escapedDigit = `%${id.charCodeAt(0).toString(16)}${id.slice(1)}`
  for (const get of [getScan, getTrace]) {
    assert.equal((await get(id)).id, id)
    for (const malformed of [`${id}#suffix`, `${id}?suffix`, escapedDigit]) {
      await assert.rejects(get(malformed), (error) => error instanceof ApiError && error.status === 422)
    }
  }
  assert.equal(requests.length, 8)
})

test('space-separated timestamps sort by microsecond before case ID', () => {
  const scan = { id: '10', created_at: '2026-12-01 12:00:00.123456+00:00' }
  const trace = { id: '9', created_at: '2026-12-01 12:00:00.123457+00:00' }
  assert.deepEqual([scan, trace].sort(compareCasesNewestFirst), [trace, scan])
})
