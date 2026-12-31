/** Whole-text dissection scores at most this many clauses. The tail folds into the last one. */
export const CLAUSE_CAP = 12

export type ClauseSlice = {
  text: string
  /** Text sent to POST /api/scan, stripped by the API's blank rule. Null for whitespace-only glue. */
  scanText: string | null
  start: number
  end: number
}

// The scan API's blank rule is Python's str.strip(): Unicode White_Space plus U+001C-U+001F.
// U+FEFF is content. JavaScript trim() disagrees on both, so it is not used here.
const SCAN_BLANK = String.raw`\p{White_Space}\u001c-\u001f`
const SCAN_NON_BLANK = new RegExp(`[^${SCAN_BLANK}]`, 'u')
const SCAN_EDGES = new RegExp(`^[${SCAN_BLANK}]+|[${SCAN_BLANK}]+$`, 'gu')

/** True when POST /api/scan would accept the text as non-blank. */
export function hasScanContent(text: string): boolean {
  return SCAN_NON_BLANK.test(text)
}

/** Strip the characters the scan API treats as blank from both ends. */
export function stripScanText(text: string): string {
  return text.replace(SCAN_EDGES, '')
}

const LINE_BREAK = /^[\n\r\u2028\u2029]$/
// CJK text puts no space after these, so they end a clause on their own.
const WIDE_STOP = /^[\u3002\uff61\uff01\uff1f]$/
const SPACED_STOP = /^[;.!?\u2026]$/
// JS \s keeps U+FEFF (existing behaviour); NEL and U+001C-U+001F are blank to the scan API.
const AFTER_STOP = new RegExp(String.raw`^[\s\u0085\u001c-\u001f]$`)
const STOP_RUN = /^[.!?\u2026\u3002\uff61\uff01\uff1f]$/

function pushSlice(slices: ClauseSlice[], source: string, start: number, end: number) {
  if (end <= start) return
  const text = source.slice(start, end)
  const scanText = stripScanText(text)
  slices.push({ text, scanText: scanText.length > 0 ? scanText : null, start, end })
}

/**
 * Split on sentence punctuation, semicolons, and newlines.
 * Newlines are LF, bare CR (CRLF stays one break), U+2028 and U+2029.
 * ASCII `.!?;` and `…` end a clause only before whitespace (JS \s plus the API's
 * NEL and U+001C-U+001F) or at the end; ideographic and fullwidth `。｡！？` always do.
 * A period inside a number (0.85) or a token (example.com) is not a boundary.
 * The slices concatenate back to the original string.
 */
export function splitClauses(source: string, cap = CLAUSE_CAP): ClauseSlice[] {
  const raw: ClauseSlice[] = []
  let start = 0
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? ''
    const next = source[index + 1]
    const atEnd = index === source.length - 1
    if (LINE_BREAK.test(char) && !(char === '\r' && next === '\n')) {
      pushSlice(raw, source, start, index + 1)
      start = index + 1
      continue
    }
    const wideStop = WIDE_STOP.test(char)
    const punctuation = wideStop || SPACED_STOP.test(char)
    const boundary = punctuation && (wideStop || atEnd || next === undefined || AFTER_STOP.test(next))
    if (!boundary && !atEnd) continue
    let end = index
    if (punctuation) {
      while (end + 1 < source.length && STOP_RUN.test(source[end + 1] ?? '')) end += 1
      while (end + 1 < source.length && /[ \t]/.test(source[end + 1] ?? '')) end += 1
    }
    pushSlice(raw, source, start, end + 1)
    start = end + 1
    index = end
  }
  if (start < source.length) pushSlice(raw, source, start, source.length)

  const covered = raw.map((slice) => slice.text).join('') === source
  const slices = covered
    ? raw
    : [{ text: source, scanText: stripScanText(source) || null, start: 0, end: source.length }]
  return capSlices(slices, cap)
}

function capSlices(slices: ClauseSlice[], cap: number): ClauseSlice[] {
  const scored = slices.flatMap((slice, index) => (slice.scanText ? [index] : []))
  if (scored.length <= cap) return slices
  const cut = scored[cap - 1]
  if (cut === undefined) return slices
  const head = slices.slice(0, cut)
  const tail = slices.slice(cut)
  const text = tail.map((slice) => slice.text).join('')
  const first = tail[0]
  const last = tail[tail.length - 1]
  if (!first || !last) return slices
  return [
    ...head,
    {
      text,
      scanText: stripScanText(text) || null,
      start: first.start,
      end: last.end,
    },
  ]
}

export function scoredClauseCount(slices: readonly ClauseSlice[]): number {
  return slices.filter((slice) => slice.scanText).length
}

/** Mark elevated scores with a solid underline scaled by score. */
export function clauseUnderline(score: number, flagged: boolean): number | undefined {
  if (!flagged && score < 0.5) return undefined
  return 2 + Math.round(Math.min(1, Math.max(0, score)) * 2)
}
