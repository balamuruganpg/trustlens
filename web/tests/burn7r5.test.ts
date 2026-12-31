import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseScoreList } from '../src/lib/scores.ts'

test('R1 #9: Compare score lists reject hex, octal and binary prefixes', () => {
  for (const token of ['0x10', '0X10', '0o10', '0O10', '0b10', '0B10', '-0x10', '+0b1']) {
    const parsed = parseScoreList(`${token}, 1`, 'Baseline')
    assert.deepEqual(parsed, { ok: false, error: `Baseline: "${token}" is not a finite number.` })
  }
  // Unchanged: plain decimal forms still parse.
  assert.deepEqual(parseScoreList('1, 0.5, .5, 5., +1, -2, 1e2, 1.5E-1, -0', 'Baseline'), {
    ok: true,
    values: [1, 0.5, 0.5, 5, 1, -2, 100, 0.15, -0],
  })
  // Unchanged: non-finite and junk tokens still fail.
  for (const token of ['Infinity', 'NaN', '1e309', '1_0', 'abc', '.', 'e5', '1e']) {
    assert.equal(parseScoreList(token, 'Candidate').ok, false, token)
  }
})
