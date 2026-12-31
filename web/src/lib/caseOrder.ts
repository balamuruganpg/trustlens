import { isCalendarDay } from './calendarFields.ts'

type CaseOrder = { id: string; created_at: string }

const CLOCK = String.raw`\d{2}(?::\d{2}(?::\d{2})?|\d{2}(?:\d{2})?)?`
const YEAR = String.raw`(?:\d{4}|[+-]\d{6})`
const CALENDAR_DAY = String.raw`${YEAR}-\d{2}-\d{2}`
const DAY = String.raw`${CALENDAR_DAY}|${YEAR}(?:\d{4}|-W\d{2}(?:-[1-7])?|W\d{2}[1-7]?)`
const COMPACT_DAY = new RegExp(String.raw`^(${YEAR})(\d{2})(\d{2})$`)
const WEEK_DAY = new RegExp(String.raw`^(${YEAR})-?W(\d{2})(?:-?([1-7]))?$`)
const ISO_CALENDAR_DAY = new RegExp(`^${CALENDAR_DAY}$`)
// Include Python whitespace characters that ECMAScript leaves out of \s.
const WHITESPACE = String.raw`[\s\u001c-\u001f\u0085]`
const LEADING_WHITESPACE = new RegExp(`^${WHITESPACE}+`)
const EDGE_WHITESPACE = new RegExp(`^${WHITESPACE}+|${WHITESPACE}+$`, 'g')
const ALL_WHITESPACE = new RegExp(WHITESPACE, 'g')
const WHITESPACE_CHARACTER = new RegExp(WHITESPACE)
const FIELD_GAP = `${WHITESPACE}*`
// '(' marks a comment between digits, right after an offset sign, inside a fraction,
// or immediately before a decimal separator.
const MARKED_GAP = new RegExp(String.raw`(?<=\d|[+-]|[.,])${WHITESPACE}+(?=[\d.,])`, 'gu')
const DIGIT_GAP = String.raw`\(*`
// A comment mark or real whitespace between a sign or decimal point and the next digit.
const COMMENT_MARK = String.raw`(?:${WHITESPACE}|\()*`
const DIGIT_RUN = String.raw`\d(?:${DIGIT_GAP}\d)*`
const OFFSET_DIGIT_PAIR = String.raw`\d${DIGIT_GAP}\d`
const SHORT_OFFSET_FIELD = String.raw`\d(?:${DIGIT_GAP}\d)?`
const UTC_ZONE_NAME = String.raw`(?:[Gg][Mm][Tt]|[Uu][Tt][Cc]?)`
const NATIVE_ZONE_NAME = String.raw`[EeCcMmPp][SsDd][Tt]`
const BARE_NATIVE_ZONE = new RegExp(`^${NATIVE_ZONE_NAME}$`, 'u')
const ZONE_PREFIX = String.raw`${UTC_ZONE_NAME}|${NATIVE_ZONE_NAME}|[Zz]`
const PREFIXED_UTC_ZONE = String.raw`(?:${UTC_ZONE_NAME}|[Zz])(?![A-Za-z])`
const NATIVE_ZONE_OFFSETS: Record<string, string> = {
  EDT: '-04', EST: '-05', CDT: '-05', CST: '-06', MDT: '-06', MST: '-07', PDT: '-07', PST: '-08',
}
const ZONE_LABEL = String.raw`${WHITESPACE}*\(.*\)`
const NAMED_UTC_SUFFIX = new RegExp(
  String.raw`${WHITESPACE}*${UTC_ZONE_NAME}(?:${WHITESPACE}*` +
  String.raw`(?<signedZero>[+-](?:0{1,4}|0{6}(?:[.,]0+)?|0{1,2}:0{1,2}(?::00(?:[.,]0+)?)?)))?` +
  String.raw`(?<label>${ZONE_LABEL})?$`, 's',
)
// The last GMT/UTC/UT/Z offset wins. Seconds count only when the field is one or two digits,
// so a longer trailing number is not read as part of the offset.
const PREFIXED_OFFSET = String.raw`([+-])${COMMENT_MARK}(${DIGIT_RUN})` +
  String.raw`(?:${FIELD_GAP}:${FIELD_GAP}(${DIGIT_RUN})` +
  String.raw`(?:${FIELD_GAP}:${FIELD_GAP}(${SHORT_OFFSET_FIELD})(?!${DIGIT_GAP}\d))?)?` +
  String.raw`(?:${DIGIT_GAP}[.,]${COMMENT_MARK}${DIGIT_RUN})?`
const UTC_OFFSET_PREFIX = new RegExp(
  String.raw`(?<![A-Za-z])${PREFIXED_UTC_ZONE}${WHITESPACE}*${PREFIXED_OFFSET}`, 'gu',
)
const EARLIER_ZONES = new RegExp(
  String.raw`^(?:${WHITESPACE}*(?:${PREFIXED_UTC_ZONE}(?:${WHITESPACE}*${PREFIXED_OFFSET})?` +
  String.raw`|${PREFIXED_OFFSET}))+${WHITESPACE}*$`, 'u',
)
const UTC_ZONE_LIST = String.raw`(?:${PREFIXED_UTC_ZONE}${WHITESPACE}*)+`
const BARE_UTC_ZONES = new RegExp(`^${UTC_ZONE_LIST}$`, 'u')
const SIGNED_ZONE_COMMENTS = new RegExp(
  String.raw`^(?:${WHITESPACE}*\(${WHITESPACE}*${PREFIXED_UTC_ZONE}${WHITESPACE}*${PREFIXED_OFFSET}${WHITESPACE}*\)){2,}${WHITESPACE}*$`,
  'u',
)
const OFFSET = String.raw`[+-](?:${CLOCK}|\d{2}:\d)(?:[.,]\d+)?`
const ZONED_SLASH_CLOCK_PREFIX = new RegExp(
  String.raw`^(\d{4}/\d{1,2}/\d{1,2}|\d{1,2}/\d{1,2}/\d{4})(?:${WHITESPACE}*[/Tt]${WHITESPACE}*|${WHITESPACE}+)` +
  // A bare UT/UTC/GMT suffix is the same UTC mark as Z. An offset may still precede it.
  String.raw`(?=${CLOCK}(?:[.,]\d+)?${WHITESPACE}*(?:[Zz]|${UTC_ZONE_NAME}|${OFFSET}(?:${WHITESPACE}*${UTC_ZONE_NAME})?)(?:${ZONE_LABEL})?$)`,
  'su',
)
// A comment beside a colon is whitespace in the marked string, same as the named-offset scanner.
const SHORT_COLON_OFFSET = `${SHORT_OFFSET_FIELD}${FIELD_GAP}:${FIELD_GAP}${SHORT_OFFSET_FIELD}`
const SHORT_OFFSET = `${OFFSET_DIGIT_PAIR}(?:${DIGIT_GAP}${OFFSET_DIGIT_PAIR})?|${SHORT_COLON_OFFSET}`
const OFFSET_WITH_SECONDS = `${OFFSET_DIGIT_PAIR}(?:${DIGIT_GAP}${OFFSET_DIGIT_PAIR}){2}|${SHORT_COLON_OFFSET}${FIELD_GAP}:${FIELD_GAP}${SHORT_OFFSET_FIELD}`
const UNPREFIXED_OFFSET_SUFFIX = new RegExp(
  String.raw`^([+-])${COMMENT_MARK}((?:(${OFFSET_WITH_SECONDS})|${SHORT_OFFSET})(?:${DIGIT_GAP}[.,]\(*${DIGIT_RUN})?)` +
  String.raw`(?:${WHITESPACE}*(${UTC_ZONE_LIST}))?$`, 'u',
)
const PADDED_OFFSET = String.raw`([+-]\d+):${WHITESPACE}*(\d+)(?::${WHITESPACE}*(\d{1,2}))?([.,]\d+)?`
// Python accepts a digit separator except immediately after an extended week weekday.
const CLOCK_SEPARATOR = String.raw`${WHITESPACE}+|\D|(?<!-W\d{2}-[1-7])\d`
const CLOCK_PREFIX = new RegExp(String.raw`^(${DAY})(${CLOCK_SEPARATOR})${CLOCK}([.,]\d+)?`, 'u')
const COMMENTED_DIGIT_PAIR = String.raw`\d${FIELD_GAP}\d`
const COMMENTED_YEAR = String.raw`\d(?:${FIELD_GAP}\d){3}`
// Six digits with comment gaps after the sign and between digits.
const COMMENTED_EXPANDED_YEAR = String.raw`[+-]${FIELD_GAP}\d(?:${FIELD_GAP}\d){5}`
// Dashed month and day take one comment gap, same as a week field.
const DAY_WITH_WHITESPACE = String.raw`(?:${COMMENTED_YEAR}|${COMMENTED_EXPANDED_YEAR})(?:${FIELD_GAP}-${FIELD_GAP}${COMMENTED_DIGIT_PAIR}${FIELD_GAP}-${FIELD_GAP}${COMMENTED_DIGIT_PAIR}|` +
  String.raw`${FIELD_GAP}-${FIELD_GAP}W${FIELD_GAP}${COMMENTED_DIGIT_PAIR}(?:${FIELD_GAP}-${FIELD_GAP}[1-7])?|` +
  String.raw`${FIELD_GAP}W${FIELD_GAP}${COMMENTED_DIGIT_PAIR}(?:${FIELD_GAP}[1-7])?|` +
  String.raw`${FIELD_GAP}${COMMENTED_DIGIT_PAIR}${FIELD_GAP}${COMMENTED_DIGIT_PAIR})`
const COMMENTED_CLOCK_PREFIX = new RegExp(
  String.raw`^(${DAY_WITH_WHITESPACE})(${WHITESPACE}*[Tt/._]${WHITESPACE}*|${CLOCK_SEPARATOR})` +
  String.raw`${CLOCK}([.,]\d+)?`, 'u',
)
// One comment gap in a 1- or 2-digit legacy field. The dot-day form already used this; month and slash day did not.
const LEGACY_NUMBER = String.raw`\d(?:${FIELD_GAP}\d)?(?!\d)`
const LEGACY_CLOCK_PREFIX = new RegExp(
  String.raw`^(${COMMENTED_YEAR}(?:${FIELD_GAP}\.${FIELD_GAP}${LEGACY_NUMBER}${FIELD_GAP}\.${FIELD_GAP}${LEGACY_NUMBER}|` +
  String.raw`${FIELD_GAP}/${FIELD_GAP}${LEGACY_NUMBER}${FIELD_GAP}/${FIELD_GAP}${LEGACY_NUMBER})|` +
  String.raw`${LEGACY_NUMBER}${FIELD_GAP}/${FIELD_GAP}${LEGACY_NUMBER}${FIELD_GAP}/${FIELD_GAP}${COMMENTED_YEAR})` +
  String.raw`(${FIELD_GAP}[./Tt]${FIELD_GAP}|${WHITESPACE}+)${CLOCK}([.,]\d+)?`, 'u',
)
const MONTH_NAME = String.raw`\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[A-Za-z]*\b`
const MONTH_NAME_CLOCK_PREFIX = new RegExp(
  String.raw`^((?=[^:]*${MONTH_NAME})[^:]+?)(${WHITESPACE}+)\d{1,2}:\d{2}(?::\d{2})?([.,]\d+)?`, 'iu',
)
const COMMENTED_CLOCK_FRACTION = new RegExp(String.raw`^${DIGIT_GAP}[.,]${COMMENT_MARK}${DIGIT_RUN}`, 'u')
const DATE_ONLY = new RegExp(String.raw`^(?:${DAY})$`, 'u')
const COMMENTED_DATE_ONLY = new RegExp(`^${DAY_WITH_WHITESPACE}$`, 'u')
const STORED_TIMESTAMP = new RegExp(
  String.raw`^(${DAY})(?:(${CLOCK_SEPARATOR})(${CLOCK})([.,]\d+)?` +
  String.raw`(?:${WHITESPACE}*(?:(${ZONE_PREFIX})(${ZONE_LABEL})?${WHITESPACE}*)?` +
  String.raw`(?:([Zz]|${OFFSET}|${NATIVE_ZONE_NAME})|${PADDED_OFFSET})(${ZONE_LABEL})?` +
  String.raw`((?:${WHITESPACE}*${NATIVE_ZONE_NAME})+(?:${ZONE_LABEL})?)?)?)?$`,
  'su',
)
// `datetime.fromisoformat` accepts an empty fraction right before `Z` or a whole
// numeric offset (`00:15:00.Z`, `00:15:00,+05:30`), so the server orders those rows.
// The separator is one non-digit character, and an end-of-day `24` clock stays unparsed.
const EMPTY_CLOCK_FRACTION = new RegExp(
  String.raw`^((?:${DAY})\D(?!24)${CLOCK})[.,](?=(?:[Zz]|[+-]${CLOCK})$)`, 'u',
)
const ZONELESS_TIMESTAMP = new RegExp(String.raw`^(${CALENDAR_DAY})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$`)
const SUB_MILLISECOND_DIGITS = new RegExp(String.raw`(?<=(?:^|[Tt/.]|${WHITESPACE})\d{1,2}:\d{2}:\d{2}\.\d{3})\d+`, 'u')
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

function maskParentheticals(value: string): string {
  // Native parsing skips comments. Masking keeps token boundaries and source indices.
  if (!value.includes('(')) return value
  let result = ''
  let depth = 0
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]
    if (character === '(') depth += 1
    result += depth > 0 ? ' ' : character
    if (character === ')' && depth > 0) depth -= 1
  }
  return result
}

function withoutDigitGaps(value: string): string {
  return value.replaceAll('(', '')
}

function prefixedOffsetSeconds(hourField: string, minuteField?: string, secondField?: string): number {
  const digits = withoutDigitGaps(hourField)
  const minutes = minuteField === undefined ? undefined : withoutDigitGaps(minuteField)
  if (minutes === undefined && digits.length === 6) {
    return Number(digits.slice(0, 2)) * 3600 + Number(digits.slice(2, 4)) * 60 + Number(digits.slice(4))
  }
  let hours: number
  let minuteValue: number
  if (minutes !== undefined) {
    hours = Number(digits)
    minuteValue = Number(minutes)
  } else if (digits.length === 3 || digits.length === 4) {
    // Legacy parsing reads colonless +HHMM and +HMM, not one unbroken hour count.
    const value = Number(digits)
    hours = Math.trunc(value / 100)
    minuteValue = value % 100
  } else {
    hours = Number(digits)
    minuteValue = 0
  }
  return hours * 3600 + minuteValue * 60 + Number(withoutDigitGaps(secondField ?? '0'))
}

const MONTH_NUMBERS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

function monthNameToIso(day: string): string | null {
  // Six-digit named offsets are not a native month-name spelling. The stored parser reads them on ISO days.
  const match = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(day)
  if (!match) return null
  const month = MONTH_NUMBERS[match[2].slice(0, 3).toLowerCase()]
  const dayOfMonth = Number(match[1])
  if (!month || dayOfMonth < 1 || dayOfMonth > 31) return null
  return `${match[3]}-${month}-${String(dayOfMonth).padStart(2, '0')}`
}

// The offset fraction is kept when a comment precedes its decimal point.
// A comment-free fraction stays on the native path, which drops those digits.
// Colon-adjacent comments are spaces in the marked suffix, so the original
// spelling is what shows the '(' before the fraction (`+05:45:(x)30.25`).
function unprefixedOffsetFractionFollowsComment(markedSuffix: string, originalSuffix = markedSuffix): boolean {
  const offset = UNPREFIXED_OFFSET_SUFFIX.exec(markedSuffix.replace(EDGE_WHITESPACE, ''))?.[2]
  if (!offset || !/[.,]\d/.test(offset)) return false
  if (/\(+[.]/.test(offset)) return true
  const original = originalSuffix.replace(EDGE_WHITESPACE, '')
  const decimalAt = original.search(/[.,]\d/)
  return decimalAt > 0 && original.slice(0, decimalAt).includes('(')
}

// Month-name Date.parse drops a comma fraction. A comment glued to that comma is not an
// offset comment: counting it would keep the fraction and leave the comment-free spelling.
function commentImmediatelyBeforeComma(value: string): boolean {
  return /\(+,/.test(value)
}

function normalizeCommentsAndZones(
  date: string, uncommented: string, marked: string, finalOffset: RegExpExecArray | undefined,
): string {
  const hasComments = date !== uncommented
  const maskedDate = uncommented.replace(EDGE_WHITESPACE, '')
  // Comments in the gaps of an explicit slash clock become whitespace in the stored spelling.
  if (hasComments && ZONED_SLASH_CLOCK_PREFIX.test(maskedDate)) return maskedDate
  const plainClock = CLOCK_PREFIX.exec(uncommented)
  const isoClock = plainClock ?? (hasComments ? COMMENTED_CLOCK_PREFIX.exec(uncommented) : null)
  const monthNameClock = !isoClock && hasComments ? MONTH_NAME_CLOCK_PREFIX.exec(uncommented) : null
  const clock = isoClock ?? monthNameClock ?? (hasComments ? LEGACY_CLOCK_PREFIX.exec(uncommented) : null)
  if (!clock) {
    if (!hasComments) return date
    const suffix = NAMED_UTC_SUFFIX.exec(maskedDate)
    const dateFields = suffix ? maskedDate.slice(0, suffix.index) : maskedDate
    // Keep ISO dates at UTC midnight, including early years and comments between fields.
    if (DATE_ONLY.test(dateFields)) return dateFields
    if (COMMENTED_DATE_ONLY.test(dateFields)) {
      const normalizedDay = dateFields.replace(ALL_WHITESPACE, '')
      const dateStart = uncommented.indexOf(maskedDate)
      const dayComment = date.slice(dateStart, dateStart + dateFields.length) !== dateFields
      if (dayComment || ISO_CALENDAR_DAY.test(normalizedDay)) return normalizedDay
    }
    return date
  }

  const [dayAndClock, day, separator, contiguousFraction = ''] = clock
  const clockStart = day.length + separator.length
  const fractionStart = dayAndClock.length - contiguousFraction.length
  const splitFraction = hasComments
    ? COMMENTED_CLOCK_FRACTION.exec(marked.slice(fractionStart))?.[0] ?? ''
    : ''
  const dayComment = date.slice(0, day.length) !== day
  const fractionComment = date.slice(fractionStart, fractionStart + splitFraction.length) !== splitFraction
  const fraction = fractionComment ? withoutDigitGaps(splitFraction).replace(ALL_WHITESPACE, '') : contiguousFraction
  const clockEnd = fractionStart + (fractionComment ? splitFraction.length : contiguousFraction.length)
  const clockComment = dayComment || fractionComment || date.slice(day.length, clockStart) !== separator
  const clockSuffix = date.slice(clockEnd)
  const maskedSuffix = uncommented.slice(clockEnd)
  const uncommentedSuffix = maskedSuffix.replace(EDGE_WHITESPACE, '')
  const suffixComment = clockSuffix !== maskedSuffix
  const [, sign, unprefixedOffset, withSeconds, trailingZones] =
    UNPREFIXED_OFFSET_SUFFIX.exec(marked.slice(clockEnd).replace(EDGE_WHITESPACE, '')) ?? []
  const joinedUnprefixed = unprefixedOffset && withoutDigitGaps(unprefixedOffset).replace(ALL_WHITESPACE, '')
  const legacySlashClock = !isoClock && !monthNameClock && day.includes('/')
  // Slash dates keep an offset fraction when a comment sits immediately before its decimal point.
  const legacySlashOffsetFraction = legacySlashClock &&
    unprefixedOffsetFractionFollowsComment(marked.slice(clockEnd), date.slice(clockEnd))
  // Recover comments anywhere in numeric offsets of explicit slash clocks, including fractions.
  // Keep a trailing zone word in the shape check. A comment inside the fraction must still
  // reach the path that drops that in-range offset and keeps the UTC clock.
  const legacySlashCommentedOffset = legacySlashClock && suffixComment && joinedUnprefixed &&
    ZONED_SLASH_CLOCK_PREFIX.test(
      `${dayAndClock} ${sign}${joinedUnprefixed}${trailingZones ? ` ${trailingZones}` : ''}`,
    )
  const legacySlashOffset = legacySlashOffsetFraction || legacySlashCommentedOffset
  if (!isoClock && !monthNameClock && !fractionComment && !dayComment && !legacySlashOffset) return date
  if (!plainClock && !monthNameClock && !clockComment && !legacySlashOffset) return date
  const commentedNativeZone = suffixComment && BARE_NATIVE_ZONE.test(uncommentedSuffix)
  const normalizedSeparator = separator.replace(EDGE_WHITESPACE, '') || ' '
  const normalizedDay = dayComment ? day.replace(ALL_WHITESPACE, '') : day
  const earlyCalendar = normalizedDay.startsWith('00') && ISO_CALENDAR_DAY.test(normalizedDay)
  const tClock = /^[Tt]$/.test(normalizedSeparator)
  // Preserve the native reading of clocks followed only by multiple signed zone labels.
  if (!clockComment && !uncommentedSuffix && SIGNED_ZONE_COMMENTS.test(clockSuffix)) return date
  let normalizedSuffix = uncommentedSuffix ? clockSuffix : ''
  let recoverCalendar = clockComment
  const unprefixedComment = unprefixedOffset?.includes('(') &&
    !(monthNameClock && commentImmediatelyBeforeComma(unprefixedOffset))
  const recoverUnprefixed = suffixComment && unprefixedOffset &&
    (legacySlashCommentedOffset || withSeconds || tClock || earlyCalendar || unprefixedComment || !Number.isFinite(Date.parse(date)))
  if (unprefixedOffset && (trailingZones || recoverUnprefixed)) {
    // Colon-adjacent comments survive as spaces. Drop them with the '(' marks.
    normalizedSuffix = ` ${sign}${joinedUnprefixed}${trailingZones ? ' GMT' : ''}`
    recoverCalendar ||= suffixComment && earlyCalendar
  } else if (suffixComment && BARE_UTC_ZONES.test(uncommentedSuffix)) {
    normalizedSuffix = ' GMT'
    recoverCalendar = true
  } else if (commentedNativeZone) {
    normalizedSuffix = ` ${uncommentedSuffix}`
    recoverCalendar = true
  }

  let recoveredCommentedNamed = legacySlashOffset
  let monthNameOffsetNeedsIso = false
  if (finalOffset && finalOffset.index >= clockEnd) {
    const beforeOffset = marked.slice(clockEnd, finalOffset.index)
    const loneOffset = !beforeOffset.replace(EDGE_WHITESPACE, '')
    const earlierZones = EARLIER_ZONES.test(beforeOffset)
    if (loneOffset || earlierZones) {
      const [offset, , digits, minutes, seconds] = finalOffset
      const digitCount = withoutDigitGaps(digits).length
      const hasShortFields = minutes === undefined ? digitCount <= 4 : digitCount <= 2 && withoutDigitGaps(minutes).length <= 2
      const hasOffsetSeconds = minutes === undefined ? digitCount === 6 : hasShortFields && seconds !== undefined
      const supportedOffset = hasShortFields || hasOffsetSeconds
      const commentBeforeOffset = loneOffset && date.slice(clockEnd, finalOffset.index) !== beforeOffset
      const offsetEnd = finalOffset.index + offset.length
      const afterOffset = uncommented.slice(offsetEnd).replace(EDGE_WHITESPACE, '')
      const commentInOffset = date.slice(finalOffset.index, offsetEnd) !== offset
      const commentAfterOffset = date.slice(offsetEnd) !== uncommented.slice(offsetEnd)
      // A colon-adjacent comment is spaces in the marked offset, not a '(' mark.
      // Month-name clocks still reject that comment when the offset has no fraction:
      // `28 Nov 2026 … GMT+01:30:(x)45` stays the comment-free rejection. A fraction
      // after the comment is kept (`GMT+05:45:(x)30.1234567`). A comment glued to a
      // comma fraction is not that mark either: Date.parse already drops the fraction.
      const originalOffset = date.slice(finalOffset.index, offsetEnd)
      const fractionAt = originalOffset.search(/[.,]\d/)
      const commentBeforeOffsetFraction = fractionAt > 0 &&
        originalOffset.slice(0, fractionAt).includes('(')
      const namedComment = (offset.includes('(') || commentBeforeOffsetFraction) &&
        !(monthNameClock && commentImmediatelyBeforeComma(offset))
      const recoverCommentedOffset = supportedOffset && commentInOffset &&
        (earlyCalendar || namedComment || !monthNameClock)
      const rewriteSignedZ = /^[Zz]/.test(offset) && (fraction.length > 4 || hasOffsetSeconds ||
        (hasShortFields && (tClock || (commentInOffset && !Number.isFinite(Date.parse(date))))))
      const rewriteOffset = earlierZones || commentBeforeOffset || recoverCommentedOffset || rewriteSignedZ
      const trailingUtc = supportedOffset && BARE_UTC_ZONES.test(afterOffset)
      if (trailingUtc || (!afterOffset && rewriteOffset)) {
        if (trailingUtc) {
          // The final signed offset passed the range check. The trailing bare zone sets UTC.
          normalizedSuffix = ' GMT'
        } else {
          const winningZone = (commentInOffset ? withoutDigitGaps(offset).replace(ALL_WHITESPACE, '') : offset)
            .replace(/^[Zz]/, 'GMT')
          // Give the stored parser only the winning offset, with padding for H and HMM.
          normalizedSuffix = ` ${winningZone.replace(/[+-](?=\d(?:\d{2})?$)/, '$&0')}`
        }
        if (monthNameClock && recoverCommentedOffset) {
          recoveredCommentedNamed = true
          // Native month-name parsing rejects HHMMSS and fractional named offsets.
          if (hasOffsetSeconds || /[.,]/.test(offset)) monthNameOffsetNeedsIso = true
        }
        recoverCalendar ||= commentBeforeOffset || recoverCommentedOffset || (trailingUtc && commentAfterOffset)
      }
    }
  }
  // An unprefixed offset fraction after a comment is not a native month-name offset.
  // The stored parser keeps those digits, including on a one-digit hour.
  if (
    monthNameClock && monthNameToIso(normalizedDay) &&
    unprefixedOffsetFractionFollowsComment(marked.slice(clockEnd), date.slice(clockEnd))
  ) {
    recoveredCommentedNamed = true
    monthNameOffsetNeedsIso = true
  }
  // Repair comments that split a month-name clock's fraction or interfere with its zone.
  if (
    monthNameClock && !fractionComment && !commentedNativeZone && !recoveredCommentedNamed &&
    (!recoverUnprefixed || withSeconds)
  ) return date
  // A comment before the clock decimal keeps those digits. Native month-name
  // parsing rejects an offset that includes seconds, so the stored parser applies it.
  if (monthNameClock && fractionComment && monthNameToIso(normalizedDay)) {
    const prefixedHour = finalOffset && finalOffset.index >= clockEnd ? finalOffset[2] : undefined
    const prefixedMinute = finalOffset && finalOffset.index >= clockEnd ? finalOffset[3] : undefined
    const prefixedSecond = finalOffset && finalOffset.index >= clockEnd ? finalOffset[4] : undefined
    const prefixedHasSeconds = prefixedSecond !== undefined || (
      prefixedMinute === undefined && prefixedHour !== undefined &&
      withoutDigitGaps(prefixedHour).length === 6
    )
    if (withSeconds || prefixedHasSeconds) monthNameOffsetNeedsIso = true
  }
  const isoDay = monthNameOffsetNeedsIso ? monthNameToIso(normalizedDay) : null
  const calendarDay = isoDay ?? normalizedDay
  if (!clockComment && !isoDay && normalizedSuffix === clockSuffix) return date
  // Preserve native calendar interpretation for legacy early or expanded zoned dates at millisecond precision.
  // A recovered month-name offset must survive: native reads `GMT+23:5(x)9` as `+23:05`.
  if (
    normalizedSuffix && !recoveredCommentedNamed && (calendarDay.length !== 10 || calendarDay.startsWith('00')) &&
    fraction.length <= 4 && !dayComment && !fractionComment && !commentedNativeZone &&
    !(recoverCalendar && ISO_CALENDAR_DAY.test(calendarDay)) && Number.isFinite(Date.parse(date))
  ) return date

  const clockBody = `${date.slice(clockStart, fractionStart)}${fraction}`
  // Stored clocks require a two-digit hour. Native month-name parsing allows one.
  const normalizedClock = isoDay
    ? `${isoDay} ${clockBody.replace(/^(\d):/, '0$1:')}`
    : clockComment
      ? `${calendarDay}${normalizedSeparator}${clockBody}`
      : dayAndClock
  return `${normalizedClock}${normalizedSuffix}`
}

// UTC words first so `utc` wins over `ut`. Native words are only the offset-table abbreviations.
const ZONE_LETTER_SEQUENCES = [
  'gmt', 'utc', 'ut',
  ...Object.keys(NATIVE_ZONE_OFFSETS).map((zone) => zone.toLowerCase()),
]

function balancedCommentEnd(value: string, index: number): number {
  if (value[index] !== '(') return index
  let depth = 0
  for (let cursor = index; cursor < value.length; cursor += 1) {
    if (value[cursor] === '(') depth += 1
    else if (value[cursor] === ')') {
      depth -= 1
      if (depth === 0) return cursor + 1
    }
  }
  return index
}

// `GM(x)T`, `UT(x)C`, and `E(x)ST` are that zone word with the comment deleted. Only the
// sequences in ZONE_LETTER_SEQUENCES join, and only at a letter boundary. Joining here,
// before any mask, leaves the early-year native shift on `0001-11-28 15:04:05 GMT+00 GMT`.
function joinZoneLetterComments(value: string): string {
  if (!value.includes('(')) return value
  let result = ''
  for (let index = 0; index < value.length;) {
    const previousIsLetter = index > 0 && /[A-Za-z]/.test(value[index - 1])
    const start = value[index]
    if (previousIsLetter || !start || !/[GgUuEeCcMmPp]/.test(start)) {
      result += start ?? ''
      index += 1
      continue
    }
    let joined: { text: string; end: number } | null = null
    for (const letters of ZONE_LETTER_SEQUENCES) {
      if (start.toLowerCase() !== letters[0]) continue
      let cursor = index
      let commentInside = false
      let text = ''
      let matched = true
      for (let letterIndex = 0; letterIndex < letters.length; letterIndex += 1) {
        if (letterIndex > 0) {
          const beforeComments = cursor
          while (value[cursor] === '(') {
            const after = balancedCommentEnd(value, cursor)
            if (after === cursor) break
            cursor = after
          }
          if (cursor !== beforeComments) commentInside = true
        }
        const character = value[cursor]
        if (!character || character.toLowerCase() !== letters[letterIndex]) {
          matched = false
          break
        }
        text += character
        cursor += 1
      }
      if (!matched || !commentInside) continue
      if (cursor < value.length && /[A-Za-z]/.test(value[cursor])) continue
      joined = { text, end: cursor }
      break
    }
    if (!joined) {
      result += start
      index += 1
      continue
    }
    result += joined.text
    index = joined.end
  }
  return result
}

function normalizeTimestamp(date: string): [iso: string, offsetSeconds: number, signedOffsetFraction?: string] | null {
  date = joinZoneLetterComments(date)
  const masked = maskParentheticals(date)
  // Skip leading comments while keeping the masked and original token indices in sync.
  const start = LEADING_WHITESPACE.exec(masked)?.[0].length ?? 0
  date = date.slice(start)
  const uncommented = masked.slice(start)
  // Mark only gaps containing a comment and keep indices aligned with the original clock and zone.
  const marked = date === uncommented ? uncommented : uncommented.replace(MARKED_GAP, (gap, index: number) =>
    date.slice(index, index + gap.length) === gap ? gap : '('.repeat(gap.length),
  )
  let finalOffset: RegExpExecArray | undefined
  for (const offset of marked.matchAll(UTC_OFFSET_PREFIX)) finalOffset = offset
  // The last explicit GMT/UTC/UT/Z offset outside comments controls the range check.
  if (finalOffset && prefixedOffsetSeconds(finalOffset[2], finalOffset[3], finalOffset[4]) >= 86_400) return null
  date = normalizeCommentsAndZones(date, uncommented, marked, finalOffset)
  // Route zoned slash dates through the stored parser for compact clocks and early years.
  date = date.replace(ZONED_SLASH_CLOCK_PREFIX, (_, calendarDay: string) => {
    const [first, second, third] = calendarDay.split('/')
    const [year, month, day] = first.length === 4 ? [first, second, third] : [third, first, second]
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T`
  })

  // A named zero offset also applies to a date without a clock.
  const namedUtc = NAMED_UTC_SUFFIX.exec(date)
  const utcMatch = namedUtc && hasOnlyZoneLabels(namedUtc.groups?.label ?? '')
    ? STORED_TIMESTAMP.exec(date.slice(0, namedUtc.index))
    : null
  const match = utcMatch ?? STORED_TIMESTAMP.exec(date)
  if (!match) return [date, 0]

  const [
    , day, separator, clock, fraction = '', zoneName = '', prefixLabel = '', rawZone = '',
    paddedHour, paddedMinutes, paddedSeconds, paddedFraction = '', label = '', trailingZone,
  ] = match
  // The final signed zero offset already passed the range guard. With an earlier
  // offset, pass the full timestamp to native parsing before checking the stored offset.
  if (utcMatch && namedUtc?.groups?.signedZero && (rawZone || paddedHour)) return [date, 0]

  const normalizedDay = calendarDate(day)
  // Date.parse can reinterpret space-separated expanded years and years below 100.
  const nativeCalendarDate = normalizedDay === day && day.length === 10 && !day.startsWith('00')
  let zone = rawZone
  if (paddedHour) {
    const hours = paddedHour.slice(1)
    const minutes = Number(paddedMinutes)
    const seconds = Number(paddedSeconds ?? '0')
    if (Number(hours) * 3600 + minutes * 60 + seconds >= 86_400) return null
    if (hours.length > 2 || paddedMinutes.length > 2) return [date, 0]
    // Native parsing still handles legacy hour/minute spellings at millisecond precision.
    if (nativeCalendarDate && fraction.length <= 4 && minutes < 60 && !paddedSeconds && !/^[Tt]$/.test(separator)) {
      return [date, 0]
    }
    const normalizedSeconds = paddedSeconds ? `:${paddedSeconds.padStart(2, '0')}` : ''
    zone = `${paddedHour[0]}${hours.padStart(2, '0')}:${paddedMinutes.padStart(2, '0')}${normalizedSeconds}${paddedFraction}`
  }
  if (!clock) return [normalizedDay, 0]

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
  // A trailing bare zone sets UTC once the unprefixed numeric offset passes the range check.
  if (utcMatch && !zoneName && !nativeOffset && hasOnlyZoneLabels(label)) return [`${iso}Z`, 0]
  // Check the numeric range before deferring to native parsing for multiple zone tokens.
  if (utcMatch || trailingZone || (zoneName.toUpperCase() === 'Z' && !prefixLabel)) return [date, 0]
  const nativePrefix = NATIVE_ZONE_OFFSETS[zoneName.toUpperCase()]
  if (nativePrefix && !(prefixLabel || label)) return [date, 0]
  if (!hasOnlyZoneLabels(prefixLabel) || !hasOnlyZoneLabels(label)) return [date, 0]
  const minuteCarry = minutes >= 60 ? 60 : 0
  const normalizedMinute = String(minutes - minuteCarry).padStart(2, '0')
  const offsetSeconds = seconds + minuteCarry * 60
  const sign = zoneHour[0]
  // An offset with no seconds field and zero whole seconds still drops its fraction
  // (`+00.1`, `+00:00.1`). An explicit zero seconds field keeps those digits.
  const signedOffsetFraction = offsetFraction && (totalSeconds !== 0 || zoneSecond !== undefined)
    ? `${sign}${offsetFraction}`
    : undefined
  return [`${iso}${zoneHour}:${normalizedMinute}`, sign === '-' ? -offsetSeconds : offsetSeconds, signedOffsetFraction]
}

function parseBoundaryTimestamp(date: string): number {
  // Parse one Gregorian cycle inside the Date range, then restore the shift.
  if (date.startsWith('+275760-')) return Date.parse(`+275360${date.slice(7)}`) + GREGORIAN_CYCLE_MILLISECONDS
  if (date.startsWith('-271821-')) return Date.parse(`-271421${date.slice(7)}`) - GREGORIAN_CYCLE_MILLISECONDS
  return NaN
}

export function parseStoredTimestamp(iso: string): [milliseconds: number, remainder: string] | null {
  const timestamp = normalizeTimestamp(iso.replace(EDGE_WHITESPACE, '').replace(EMPTY_CLOCK_FRACTION, '$1'))
  if (!timestamp) return null
  const [normalized, offsetSeconds, signedOffsetFraction] = timestamp
  let remainder = ''
  let date = normalized
    .replace(/^(\d{4}-\d{2}-\d{2})t(?=\d{2}:)/, '$1T')
    .replace(/(\d)z$/, '$1Z')
  // Save the remaining digits for comparison and keep the separator native parsing expects.
  const fraction = SUB_MILLISECOND_DIGITS.exec(maskParentheticals(date))
  if (fraction) {
    const [digits] = fraction
    remainder = digits.replace(/0+$/, '')
    date = date.slice(0, fraction.index) + date.slice(fraction.index + digits.length)
  }
  // The server treats stored timestamps without a zone as UTC.
  const utcDate = date.replace(ZONELESS_TIMESTAMP, '$1T$2Z')
  let milliseconds = Date.parse(utcDate)
  if (Number.isNaN(milliseconds) && (offsetSeconds || signedOffsetFraction)) milliseconds = parseBoundaryTimestamp(utcDate)
  if (Number.isNaN(milliseconds)) return null
  // Date.parse rolls a day past the month's end into the next month. The server
  // keeps those timestamps unparsed.
  if (!isCalendarDay(utcDate)) return null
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
    return null
  }
  return [milliseconds, remainder]
}

export function compareCasesNewestFirst(a: CaseOrder, b: CaseOrder): number {
  const [aMillis, aRemainder] = parseStoredTimestamp(a.created_at) ?? [0, '']
  const [bMillis, bRemainder] = parseStoredTimestamp(b.created_at) ?? [0, '']
  if (aMillis !== bMillis) return bMillis - aMillis
  if (aRemainder !== bRemainder) return bRemainder > aRemainder ? 1 : -1
  if (a.id === b.id) return 0
  const aId = BigInt(a.id)
  const bId = BigInt(b.id)
  if (aId === bId) return 0
  return bId > aId ? 1 : -1
}
