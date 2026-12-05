type CaseOrder = { id: string; created_at: string }

const CLOCK = String.raw`\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?`
const YEAR = String.raw`(?:\d{4}|[+-]\d{6})`
const CALENDAR_DAY = String.raw`${YEAR}-\d{2}-\d{2}`
const DAY = String.raw`${CALENDAR_DAY}|${YEAR}(?:\d{4}|-W\d{2}(?:-[1-7])?|W\d{2}[1-7]?)`
const COMPACT_DAY = new RegExp(String.raw`^(${YEAR})(\d{2})(\d{2})$`)
const WEEK_DAY = new RegExp(String.raw`^(${YEAR})-?W(\d{2})(?:-?([1-7]))?$`)
// Include Python whitespace characters that ECMAScript leaves out of \s.
const WHITESPACE = String.raw`[\s\u001c-\u001f\u0085]`
const EDGE_WHITESPACE = new RegExp(`^${WHITESPACE}+|${WHITESPACE}+$`, 'g')
const WHITESPACE_CHARACTER = new RegExp(WHITESPACE)
const UTC_ZONE_NAME = String.raw`(?:[Gg][Mm][Tt]|[Uu][Tt][Cc]?)`
const NATIVE_ZONE_NAME = String.raw`[EeCcMmPp][SsDd][Tt]`
const ZONE_PREFIX = String.raw`${UTC_ZONE_NAME}|${NATIVE_ZONE_NAME}|[Zz]`
const NATIVE_ZONE_OFFSETS: Record<string, string> = {
  EDT: '-04', EST: '-05', CDT: '-05', CST: '-06', MDT: '-06', MST: '-07', PDT: '-07', PST: '-08',
}
const ZONE_LABEL = String.raw`${WHITESPACE}*\(.*\)`
const NAMED_UTC_SUFFIX = new RegExp(
  String.raw`${WHITESPACE}*${UTC_ZONE_NAME}(?:${WHITESPACE}*[+-](?:0{1,4}|0{6}(?:[.,]0+)?|0{1,2}:0{1,2}(?::00(?:[.,]0+)?)?))?(${ZONE_LABEL})?$`, 's',
)
const UTC_PREFIXED_OFFSET = new RegExp(
  String.raw`^(?:${DAY})(?:${WHITESPACE}+|\D|(?<!-W\d{2}-[1-7])\d)${CLOCK}${WHITESPACE}*${UTC_ZONE_NAME}${WHITESPACE}*([+-])(\d{2,})(?::${WHITESPACE}*(\d+))?(?::${WHITESPACE}*(\d{1,2}))?`, 'iu',
)
const OFFSET = String.raw`[+-](?:${CLOCK}|\d{2}:\d)(?:[.,]\d+)?`
const PADDED_OFFSET = String.raw`([+-]\d+):${WHITESPACE}*(\d+)(?::${WHITESPACE}*(\d{1,2}))?([.,]\d+)?`
const STORED_TIMESTAMP = new RegExp(
  // Python accepts a digit separator except immediately after an extended week weekday.
  String.raw`^(${DAY})(?:(${WHITESPACE}+|\D|(?<!-W\d{2}-[1-7])\d)(${CLOCK})([.,]\d+)?` +
  String.raw`(?:${WHITESPACE}*(?:(${ZONE_PREFIX})(${ZONE_LABEL})?${WHITESPACE}*)?` +
  String.raw`(?:([Zz]|${OFFSET}|${NATIVE_ZONE_NAME})|${PADDED_OFFSET})(${ZONE_LABEL})?` +
  String.raw`((?:${WHITESPACE}*${NATIVE_ZONE_NAME})+(?:${ZONE_LABEL})?)?)?)?$`,
  'su',
)
const ZONELESS_TIMESTAMP = new RegExp(String.raw`^(${CALENDAR_DAY})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$`)
const DATE_LIMIT_MILLISECONDS = 8_640_000_000_000_000
const GREGORIAN_CYCLE_MILLISECONDS = 146_097 * 86_400_000

function calendarDate(date: string): string {
  const weekDate = WEEK_DAY.exec(date)
  if (!weekDate) return date.replace(COMPACT_DAY, '$1-$2-$3')

  // ISO week 1 contains January 4, and each week's Thursday is in its ISO year.
  const [, year, week, weekday = '1'] = weekDate
  // Use a full Gregorian cycle to keep the week calculation inside the Date range.
  const shift = year === '-271821' ? -400 : year === '+275760' ? 400 : 0
  const weekYear = shift ? `${year[0]}${Math.abs(Number(year) - shift)}` : year
  const day = new Date(`${weekYear}-01-04T00:00:00Z`)
  const daysSinceMonday = (day.getUTCDay() + 6) % 7
  day.setUTCDate(7 - daysSinceMonday + (Number(week) - 1) * 7)
  if (day.getUTCFullYear() !== Number(weekYear)) return date
  day.setUTCDate(day.getUTCDate() + Number(weekday) - 4)
  const [normalized] = day.toISOString().split('T')
  return shift ? `${year[0]}${Math.abs(day.getUTCFullYear() + shift)}${normalized.slice(7)}` : normalized
}

function hasOnlyZoneLabels(label: string): boolean {
  // A greedy label match can also span tokens between two parenthetical labels.
  let depth = 0
  for (const character of label) {
    if (character === '(') depth += 1
    else if (character === ')') depth -= 1
    else if (depth === 0 && !WHITESPACE_CHARACTER.test(character)) return false
    if (depth < 0) return false
  }
  return depth === 0
}

function normalizeTimestamp(date: string): [iso: string, offsetSeconds: number, signedOffsetFraction?: string] | null {
  // Reject an invalid GMT/UTC offset even when later zone tokens keep the main
  // timestamp expression from matching and Date.parse would accept the string.
  const prefixedOffset = UTC_PREFIXED_OFFSET.exec(date)
  if (prefixedOffset) {
    const [, , hours, minutes = '0', seconds = '0'] = prefixedOffset
    if (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) >= 86_400) return null
  }

  // A named zero offset also applies to a date without a clock.
  const namedUtc = NAMED_UTC_SUFFIX.exec(date)
  const utcMatch = namedUtc && hasOnlyZoneLabels(namedUtc[1] ?? '')
    ? STORED_TIMESTAMP.exec(date.slice(0, namedUtc.index))
    : null
  const match = utcMatch ?? STORED_TIMESTAMP.exec(date)
  if (!match) return [date, 0]

  const [
    , day, separator, clock, fraction = '', zoneName = '', prefixLabel = '', rawZone = '',
    paddedHour, paddedMinutes, paddedSeconds, paddedFraction = '', label = '', trailingZone,
  ] = match
  let zone = rawZone
  if (paddedHour) {
    const hours = paddedHour.slice(1)
    const minutes = Number(paddedMinutes)
    const seconds = Number(paddedSeconds ?? '0')
    if (Number(hours) * 3600 + minutes * 60 + seconds >= 86_400) return null
    if (hours.length > 2 || paddedMinutes.length > 2) return [date, 0]
    // Native parsing still handles legacy hour/minute spellings at millisecond precision.
    if (fraction.length <= 4 && minutes < 60 && !paddedSeconds) return [date, 0]
    const normalizedSeconds = paddedSeconds ? `:${paddedSeconds.padStart(2, '0')}` : ''
    zone = `${paddedHour[0]}${hours.padStart(2, '0')}:${paddedMinutes.padStart(2, '0')}${normalizedSeconds}${paddedFraction}`
  }
  const normalizedDay = calendarDate(day)
  if (!clock) return [normalizedDay, 0]

  // Date.parse can reinterpret space-separated expanded years and years below 100.
  const nativeCalendarDate = normalizedDay === day && day.length === 10 && !day.startsWith('00')
  const dateSeparator = separator === ' ' && nativeCalendarDate ? ' ' : 'T'
  let normalizedClock = clock.replace(/^(\d{2})(\d{2})?(\d{2})?$/, (_, hour: string, minute = '00', second = '00') => (
    `${hour}:${minute}:${second}`
  ))
  if (fraction && normalizedClock.length === 5) normalizedClock += ':00'
  const iso = `${normalizedDay}${dateSeparator}${normalizedClock}${fraction.replace(',', '.')}`

  const nativeOffset = NATIVE_ZONE_OFFSETS[zone.toUpperCase()]
  const useNativeZone = fraction.length <= 4 && nativeCalendarDate && !/^[Tt]$/.test(separator)
  if (nativeOffset && (zoneName || useNativeZone)) return [date, 0]
  const offset = /^([+-]\d{2})(?::?(\d{1,2})(?::?(\d{2}))?)?(?:[.,](\d+))?$/.exec(nativeOffset ?? zone)
  if (!offset) {
    if (zoneName || trailingZone || (utcMatch && zone) || !hasOnlyZoneLabels(label)) return [date, 0]
    return [`${iso}${utcMatch ? 'Z' : zone}`, 0]
  }

  // Apply offset seconds and any minute carry separately from Date.parse.
  const [, zoneHour, zoneMinute = '00', zoneSecond, offsetFraction] = offset
  const minutes = Number(zoneMinute)
  const seconds = Number(zoneSecond ?? '00')
  const totalSeconds = Number(zoneHour.slice(1)) * 3600 + minutes * 60 + seconds
  if (totalSeconds >= 86_400) return null
  // Check the numeric range before deferring to native parsing for multiple zone tokens.
  if (utcMatch || trailingZone || (zoneName.toUpperCase() === 'Z' && !prefixLabel)) return [date, 0]
  const nativePrefix = NATIVE_ZONE_OFFSETS[zoneName.toUpperCase()]
  if (nativePrefix && !(prefixLabel || label)) return [date, 0]
  if (!hasOnlyZoneLabels(prefixLabel) || !hasOnlyZoneLabels(label)) return [date, 0]
  // Preserve native parsing for the existing slash form with a plain hour/minute offset.
  if (
    separator === '/' && !zoneName && !nativeOffset && zoneMinute.length === 2 && minutes < 60 &&
    zoneSecond === undefined && fraction.length <= 4 && !offsetFraction
  ) return [date, 0]
  const minuteCarry = minutes >= 60 ? 60 : 0
  const normalizedMinute = String(minutes - minuteCarry).padStart(2, '0')
  const offsetSeconds = seconds + minuteCarry * 60
  const sign = zoneHour[0]
  // Python treats an offset with zero whole seconds as UTC even with a fraction.
  // Python truncates offset fractions to microseconds.
  const signedOffsetFraction = offsetFraction && totalSeconds !== 0 ? `${sign}${offsetFraction.slice(0, 6)}` : undefined
  return [`${iso}${zoneHour}:${normalizedMinute}`, sign === '-' ? -offsetSeconds : offsetSeconds, signedOffsetFraction]
}

function parseBoundaryTimestamp(date: string): number {
  // Parse one Gregorian cycle inside the Date range, then restore the shift.
  if (date.startsWith('+275760-')) return Date.parse(`+275360${date.slice(7)}`) + GREGORIAN_CYCLE_MILLISECONDS
  if (date.startsWith('-271821-')) return Date.parse(`-271421${date.slice(7)}`) - GREGORIAN_CYCLE_MILLISECONDS
  return NaN
}

function stamp(iso: string): [milliseconds: number, remainder: string] {
  const timestamp = normalizeTimestamp(iso.replace(EDGE_WHITESPACE, ''))
  if (!timestamp) return [0, '']
  const [normalized, offsetSeconds, signedOffsetFraction] = timestamp
  let remainder = ''
  // Date.parse resolves the time zone and whole milliseconds. Compare the
  // remaining digits as text so imported timestamps retain their precision.
  const date = normalized
    .replace(/^(\d{4}-\d{2}-\d{2})t(?=\d{2}:)/, '$1T')
    .replace(/(\d)z$/, '$1Z')
    .replace(/([T ]\d{2}:\d{2}:\d{2}\.\d{3})(\d+)/, (_, prefix: string, fraction: string) => {
      remainder = fraction.replace(/0+$/, '')
      return `T${prefix.slice(1)}`
    })
  // The server treats stored timestamps without a zone as UTC.
  const utcDate = date.replace(ZONELESS_TIMESTAMP, '$1T$2Z')
  let milliseconds = Date.parse(utcDate)
  if (Number.isNaN(milliseconds) && (offsetSeconds || signedOffsetFraction)) milliseconds = parseBoundaryTimestamp(utcDate)
  if (Number.isNaN(milliseconds)) return [0, '']
  milliseconds -= offsetSeconds * 1000

  // Align the clock and offset fractions so subtraction keeps every digit.
  if (signedOffsetFraction) {
    const offsetDigits = signedOffsetFraction.slice(1)
    const precision = Math.max(remainder.length, offsetDigits.length - 3)
    const unitsPerMillisecond = 10n ** BigInt(precision)
    const clockUnits = BigInt(remainder.padEnd(precision, '0'))
    const offsetUnits = BigInt(offsetDigits.padEnd(precision + 3, '0'))
    const adjusted = signedOffsetFraction.startsWith('-') ? clockUnits + offsetUnits : clockUnits - offsetUnits
    const remainingUnits = (adjusted % unitsPerMillisecond + unitsPerMillisecond) % unitsPerMillisecond
    milliseconds += Number((adjusted - remainingUnits) / unitsPerMillisecond)
    remainder = remainingUnits.toString().padStart(precision, '0').replace(/0+$/, '')
  }
  if (Math.abs(milliseconds) > DATE_LIMIT_MILLISECONDS || (milliseconds === DATE_LIMIT_MILLISECONDS && remainder)) {
    return [0, '']
  }
  return [milliseconds, remainder]
}

export function compareCasesNewestFirst(a: CaseOrder, b: CaseOrder): number {
  const [aMillis, aRemainder] = stamp(a.created_at)
  const [bMillis, bRemainder] = stamp(b.created_at)
  if (aMillis !== bMillis) return bMillis - aMillis
  if (aRemainder !== bRemainder) return bRemainder > aRemainder ? 1 : -1
  if (a.id === b.id) return 0
  const aId = BigInt(a.id)
  const bId = BigInt(b.id)
  if (aId === bId) return 0
  return bId > aId ? 1 : -1
}
