import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatScore, formatSigned } from '../src/lib/format.ts'
import { parseTraceJson } from '../src/lib/traceInput.ts'

test('compare means round on the decimal the API meant (R1 #6)', () => {
  assert.equal(formatScore(0.7975), '0.798')
  assert.equal(formatScore(0.6174999999999999), '0.618')
  assert.equal(formatSigned(-0.18), '-0.180')
  assert.equal(formatSigned(0.0005), '+0.001')
  assert.equal(formatScore(0.5), '0.500')
  assert.equal(formatScore(1), '1.000')
  assert.equal(formatScore(0), '0.000')
  assert.equal(formatScore(0.1234), '0.123')
  assert.equal(formatScore(12.3456), '12.346')
  assert.equal(formatScore(Number.NaN), '—')
})

test('a non-zero signed value never collapses to ±0.000 (R1 #7)', () => {
  assert.equal(formatSigned(-5e-324), '-4.94e-324')
  assert.equal(formatSigned(5e-324), '+4.94e-324')
  assert.equal(formatSigned(-0.0001), '-1.00e-4')
  assert.equal(formatSigned(0), '0.000')
  assert.equal(formatSigned(-0), '0.000')
})

test('Replay accepts any tool string the trace API stores (R4 #5)', () => {
  for (const tool of ['', '   ', '﻿']) {
    const parsed = parseTraceJson(JSON.stringify({ trace_id: 't', steps: [{ tool, args: {}, result: 'x' }] }))
    assert.equal(parsed.ok, true, JSON.stringify(tool))
  }
  const bad = parseTraceJson('{"trace_id":"t","steps":[{"tool":1,"args":{},"result":"x"}]}')
  assert.equal(bad.ok, false)
})
