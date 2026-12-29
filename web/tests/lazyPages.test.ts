import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { settlePageChunk } from '../src/lib/pageChunk.ts'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src')
const LAZY_PAGES = ['pages/PromptScan.tsx', 'pages/TraceInspector.tsx', 'pages/Compare.tsx', 'pages/EvasionLab.tsx']

function Page() {
  return null
}

function Fallback() {
  return null
}

test('a loaded page chunk resolves to its component', async () => {
  let calls = 0
  const settled = settlePageChunk(() => {
    calls += 1
    return Promise.resolve(Page)
  }, Fallback)
  assert.deepEqual(await settled, { default: Page })
  assert.equal(calls, 1)
})

test('a rejected page chunk resolves to the fallback instead of rethrowing', async () => {
  const failure = new TypeError('Failed to fetch dynamically imported module: /assets/Compare-stale.js')
  assert.deepEqual(await settlePageChunk(() => Promise.reject(failure), Fallback), { default: Fallback })
})

test('a page loader that throws before returning a promise also resolves to the fallback', async () => {
  const load = (): Promise<typeof Page> => {
    throw new Error('loader crashed')
  }
  let settled: Promise<unknown> | undefined
  assert.doesNotThrow(() => {
    settled = settlePageChunk(load, Fallback)
  })
  assert.deepEqual(await settled, { default: Fallback })
})

// Static imports reachable from the entry module end up in the entry chunk.
// `import type` is erased at build time and does not count.
const STATIC_IMPORT = /^\s*import\s+(type\s+)?[\w$\s{},*]*?\s*from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|^\s*export\s+(type\s+)?(?:\*|\{[^}]*\})\s*from\s*['"]([^'"]+)['"]/gm

function resolveModule(fromFile: string, specifier: string): string {
  const base = resolve(dirname(fromFile), specifier)
  const candidates = extname(specifier) ? [base] : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
  const found = candidates.find((candidate) => existsSync(candidate))
  assert.ok(found, `cannot resolve ${specifier} from ${relative(SRC, fromFile)}`)
  return found
}

function packageName(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

function entryGraph(entry: string) {
  const files = new Set<string>()
  const packages = new Set<string>()
  const pending = [entry]
  while (pending.length) {
    const file = pending.pop()!
    if (files.has(file)) continue
    files.add(file)
    if (!/\.tsx?$/.test(file)) continue
    for (const match of readFileSync(file, 'utf8').matchAll(STATIC_IMPORT)) {
      if (match[1] || match[4]) continue
      const specifier = match[2] ?? match[3] ?? match[5]
      if (specifier.startsWith('.')) pending.push(resolveModule(file, specifier))
      else packages.add(packageName(specifier))
    }
  }
  return { files: new Set([...files].map((file) => relative(SRC, file))), packages }
}

test('the import scan sees multi-line, side-effect, and type-only imports', () => {
  const sample = [
    "import {\n  Bar,\n  BarChart,\n} from 'recharts'",
    "import './index.css'",
    "import type { RechartsTheme } from 'recharts'",
    "export { thing } from './thing'",
    "const Page = lazy(() => import('./pages/Compare'))",
  ].join('\n')
  const found = [...sample.matchAll(STATIC_IMPORT)].map((match) => [Boolean(match[1] || match[4]), match[2] ?? match[3] ?? match[5]])
  assert.deepEqual(found, [
    [false, 'recharts'],
    [false, './index.css'],
    [true, 'recharts'],
    [false, './thing'],
  ])
})

test('the entry chunk excludes the lazy pages and the chart library', () => {
  const graph = entryGraph(resolve(SRC, 'main.tsx'))
  assert.ok(graph.files.has('App.tsx'))
  assert.ok(graph.files.has('pages/Dashboard.tsx'), 'Case Files is the landing page and stays in the entry chunk')
  assert.ok(graph.files.has('components/PageLoadFailed.tsx'))
  for (const page of LAZY_PAGES) assert.ok(!graph.files.has(page), `${page} is statically reachable from main.tsx`)
  assert.ok(!graph.packages.has('recharts'), 'recharts is statically reachable from main.tsx')
  assert.ok(graph.packages.has('react-router-dom'))
})

test('every lazy page is loaded by a dynamic import in App.tsx', () => {
  const app = readFileSync(resolve(SRC, 'App.tsx'), 'utf8')
  for (const page of LAZY_PAGES) {
    const module = page.replace(/\.tsx$/, '')
    assert.match(app, new RegExp(String.raw`lazyPage\(\(\) => import\('\./${module}'\)`), module)
  }
  const compare = entryGraph(resolve(SRC, 'pages/Compare.tsx'))
  assert.ok(compare.packages.has('recharts'), 'Compare still draws its chart with recharts')
})
