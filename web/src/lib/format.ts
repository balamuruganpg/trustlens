import { parseStoredTimestamp } from './caseOrder.ts'

// Round half away from zero on the value's 15-significant-digit decimal form, so an
// API mean of 0.6174999999999999 (the float sum of decimals averaging 0.6175) shows 0.618.
function decimalFixed(value: number, digits: number): string {
  const text = Math.abs(value).toPrecision(15)
  if (/e/i.test(text)) return value.toFixed(digits)
  const [whole, fraction = ''] = text.split('.')
  const padded = fraction.padEnd(digits + 1, '0')
  let kept = BigInt(whole + padded.slice(0, digits))
  if (padded[digits] >= '5') kept += 1n
  const raw = kept.toString().padStart(digits + 1, '0')
  const out = `${raw.slice(0, raw.length - digits)}.${raw.slice(raw.length - digits)}`
  return value < 0 ? `-${out}` : out
}

export function formatScore(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return decimalFixed(value, 3)
}

export function formatSigned(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  let text = decimalFixed(value, 3)
  // A non-zero difference or CI bound must not collapse to ±0.000 (a -5e-324 ci_high is FAIL).
  if (value !== 0 && /^-?0\.0+$/.test(text)) text = value.toExponential(2)
  return value > 0 ? `+${text}` : text
}

export function formatP(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value !== 0 && Math.abs(value) < 0.001) return value.toExponential(2)
  return value.toFixed(4)
}

export function formatCount(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Math.round(value).toLocaleString()
}

export function formatWhen(iso: string): string {
  const timestamp = parseStoredTimestamp(iso)
  if (!timestamp) return iso
  const date = new Date(timestamp[0])
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function previewText(text: string, max = 72): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= max) return oneLine
  // Cut on a grapheme boundary so the preview never ends in half a surrogate
  // pair, a dangling ZWJ, or a base letter without its combining mark.
  let end = 0
  for (const { index, segment } of GRAPHEMES.segment(oneLine)) {
    if (index + segment.length > max - 1) break
    end = index + segment.length
  }
  return `${oneLine.slice(0, end)}…`
}

export function parseRouteId(raw: string | null): string | null | 'invalid' {
  if (raw === null) return null
  const text = raw.trim()
  if (!/^[+-]?\d+$/.test(text)) return 'invalid'
  const id = BigInt(text)
  return id >= -(2n ** 63n) && id < 2n ** 63n ? id.toString() : 'invalid'
}
