import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTraceJson } from '../src/lib/traceInput.ts'

// Raw JSON text, so `\ud800` stays a JSON escape that JSON.parse turns into a lone surrogate.
const trace = (step: string) => `{"trace_id":"t","steps":[${step}]}`

test('the trace editor rejects unpaired surrogates in tool, args, and result', () => {
  for (const [step, field] of [
    ['{"tool":"\\ud800","args":{},"result":"x"}', 'tool'],
    ['{"tool":"shell","args":{"path":"/tmp/\\ud800"},"result":"x"}', 'args'],
    ['{"tool":"shell","args":{"k\\ud800":"v"},"result":"x"}', 'args'],
    ['{"tool":"shell","args":{"list":[{"deep":["\\udfff"]}]},"result":"x"}', 'args'],
    ['{"tool":"shell","args":{},"result":"\\ud800"}', 'result'],
  ]) {
    assert.deepEqual(parseTraceJson(trace(step)), {
      ok: false,
      error: `Step 1 ${field} contains an unpaired Unicode surrogate.`,
    })
  }
})

test('the trace editor keeps well-formed surrogate pairs and other strings', () => {
  const parsed = parseTraceJson(trace(
    '{"tool":"\\ud83d\\udd12","args":{"k\\ud83d\\ude00":["\\ud83d\\ude00",1.50]},"result":"\\ud83d\\udd12"}',
  ))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    // The original spelling of the arguments is still submitted unchanged.
    assert.match(parsed.submission.body, /"args":\{"k\\ud83d\\ude00":\["\\ud83d\\ude00",1\.50\]\}/)
    assert.equal(parsed.submission.steps[0].tool, '\u{1f512}')
  }
})
