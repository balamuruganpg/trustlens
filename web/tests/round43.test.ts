import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

for (const [name, stamp, instant, other, order] of [
  ['month-first slash date with compact clock',
    '11/28/2026/1504+05:45', '2026-11-28T09:19:00Z', '2026-11-28T09:18:59Z', ['1', '2']],
  ['comment before a submicrosecond offset fraction',
    '2026-11-28T15:04:05+05:45:00(x).1234567', '2026-11-28T09:19:04.8765433Z',
    '2026-11-28T09:19:04.8765439Z', ['2', '1']],
  ['month-name date with a comment in a one-digit hour clock',
    '28 Nov 2026 5:04:05(x).123456 EST', '2026-11-28T10:04:05.123456Z',
    '2026-11-28T10:04:05.123455Z', ['1', '2']],
] as const) {
  test(`round 43 ${name}`, () => {
    const row = { id: '1', created_at: stamp }
    assert.deepEqual([row, { id: '2', created_at: other }].sort(compare).map(({ id }) => id), order)
    assert.equal(compare(row, { ...row, created_at: instant }), 0)
  })
}

test('round 43 custom specimen submits U+FEFF unchanged and blocks blank drafts', async () => {
  const entry = fileURLToPath(new URL('../src/pages/EvasionLab.tsx', import.meta.url))
  const bundle = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [{
      name: 'custom-specimen-fixture',
      transform: (code, id) => id === entry ? code + '\nexport { CustomSpecimen }' : undefined,
    }],
    build: {
      lib: { entry, formats: ['cjs'], fileName: 'fixture' },
      minify: false,
      write: false,
      rolldownOptions: { external: /^react(?:\/.*)?$/ },
    },
  })
  assert(Array.isArray(bundle) && 'output' in bundle[0])
  const [chunk] = bundle[0].output
  assert(chunk.type === 'chunk')
  const require = createRequire(import.meta.url)
  const exports = {}
  let draft = ''
  // Provide only the component's draft state. Its form and submit handler are real React elements.
  runInNewContext(chunk.code, {
    exports,
    require: (id: string) => id === 'react' ? { ...require(id), useState: () => [draft] } : require(id),
  })
  const { CustomSpecimen } = exports as Record<string, Function>
  for (const [text, disabled] of [['\ufeff', false], ['', true], [' \u001c\u0085\u00a0', true]] as const) {
    draft = text
    const selected: string[] = []
    const [, form] = CustomSpecimen({ onSelect: (value: string) => selected.push(value) }).props.children
    const button = form.props.children.find((child: { props: { type?: string } }) => child.props.type === 'submit')
    form.props.onSubmit({ preventDefault() {}, currentTarget: { closest: () => null } })
    assert.deepEqual(
      { disabled: button.props.disabled, selected },
      { disabled, selected: disabled ? [] : [draft] },
      JSON.stringify(draft),
    )
  }
})
