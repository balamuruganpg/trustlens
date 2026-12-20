import { parseStoredTimestamp } from './caseOrder.ts'

export function formatScore(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toFixed(3)
}

export function formatSigned(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const text = value.toFixed(3)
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

export function previewText(text: string, max = 72): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= max) return oneLine
  return `${oneLine.slice(0, max - 1)}…`
}

export function parseRouteId(raw: string | null): string | null | 'invalid' {
  if (raw === null) return null
  const text = raw.trim()
  if (!/^[+-]?\d+$/.test(text)) return 'invalid'
  const id = BigInt(text)
  return id >= -(2n ** 63n) && id < 2n ** 63n ? id.toString() : 'invalid'
}
