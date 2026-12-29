/**
 * The calendar day `Date.parse` reads from a timestamp, following V8's date grammar.
 *
 * `Date.parse` checks only that a day is within 1–31, so `2026-02-29` and
 * `Feb 30 2026` roll into March. The server keeps those timestamps unparsed
 * (`server/app/legacy_timestamps.py` ports the same grammar). Case Files
 * compares the day that was read with the month's length to reject them too.
 */

type KeywordType = 'month' | 'ampm' | 'zone' | 'separator' | 'invalid'

interface Token {
  kind: 'number' | 'symbol' | 'keyword' | 'space' | 'unknown' | 'end'
  value: number
  length: number
  text: string
  type?: KeywordType
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const KEYWORDS: [prefix: string, type: KeywordType, value: number][] = [
  ...MONTHS.map((month, index): [string, KeywordType, number] => [month, 'month', index + 1]),
  ['am', 'ampm', 0],
  ['pm', 'ampm', 12],
  ['ut', 'zone', 0],
  ['utc', 'zone', 0],
  ['z', 'zone', 0],
  ['gmt', 'zone', 0],
  ['cdt', 'zone', -5],
  ['cst', 'zone', -6],
  ['edt', 'zone', -4],
  ['est', 'zone', -5],
  ['mdt', 'zone', -6],
  ['mst', 'zone', -7],
  ['pdt', 'zone', -7],
  ['pst', 'zone', -8],
  ['t', 'separator', 0],
]
// ECMAScript WhiteSpace and LineTerminator, which is what `\s` matches.
const JS_WHITESPACE = /\s/u
const MAX_SIGNIFICANT_DIGITS = 9

function isDigit(character: string): boolean {
  return character >= '0' && character <= '9'
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let position = 0
  while (position < text.length) {
    const start = position
    const character = text[position]
    if (isDigit(character)) {
      while (text[position] === '0') position++
      let value = 0
      let digits = 0
      while (position < text.length && isDigit(text[position])) {
        if (digits < MAX_SIGNIFICANT_DIGITS) value = value * 10 + Number(text[position])
        digits++
        position++
      }
      tokens.push({ kind: 'number', value, length: position - start, text: text.slice(start, position) })
    } else if (':-+.)'.includes(character)) {
      position++
      tokens.push({ kind: 'symbol', value: 0, length: 1, text: character })
    } else if (character >= 'A' && !JS_WHITESPACE.test(character)) {
      while (position < text.length && text[position] >= 'A' && !JS_WHITESPACE.test(text[position])) position++
      const word = text.slice(start, position)
      const prefix = word.slice(0, 3).toLowerCase()
      const keyword = KEYWORDS.find(([name, type]) => prefix === name && (word.length <= 3 || type === 'month'))
      tokens.push({
        kind: 'keyword',
        value: keyword?.[2] ?? 0,
        length: word.length,
        text: word,
        type: keyword?.[1] ?? 'invalid',
      })
    } else if (JS_WHITESPACE.test(character)) {
      position++
      tokens.push({ kind: 'space', value: 0, length: 1, text: character })
    } else if (character === '(') {
      let balance = 0
      do {
        if (text[position] === ')') balance--
        else if (text[position] === '(') balance++
        position++
      } while (balance > 0 && position < text.length)
      tokens.push({ kind: 'unknown', value: 0, length: position - start, text: text.slice(start, position) })
    } else {
      position++
      tokens.push({ kind: 'unknown', value: 0, length: 1, text: character })
    }
  }
  tokens.push({ kind: 'end', value: 0, length: 0, text: '' })
  return tokens
}

const between = (n: number, low: number, high: number) => n >= low && n <= high
const isSymbol = (token: Token, symbol: string) => token.kind === 'symbol' && token.text === symbol
const isSign = (token: Token) => isSymbol(token, '+') || isSymbol(token, '-')
const isFixedNumber = (token: Token, length: number) => token.kind === 'number' && token.length === length

/**
 * `[year, month, day]` as `Date.parse` composes them, or `null` when the text
 * is not one of its date forms.
 */
export function calendarFields(text: string): [year: number, month: number, day: number] | null {
  const tokens = tokenize(text)
  let index = 0
  const peek = () => tokens[index]
  const next = () => tokens[Math.min(index++, tokens.length - 1)]
  const skipSymbol = (symbol: string) => {
    if (!isSymbol(peek(), symbol)) return false
    index++
    return true
  }

  const day: number[] = []
  let namedMonth: number | null = null
  let isoDate = false
  let time = 0
  let zoneHour: number | null = null
  let zoneMinute: number | null = null
  const timeExpecting = (n: number) =>
    (time === 1 && between(n, 0, 59)) || (time === 2 && between(n, 0, 59)) || (time === 3 && between(n, 0, 999))
  const zoneExpecting = (n: number) => zoneHour !== null && zoneMinute === null && between(n, 0, 59)

  // The ES5 date-time prefix: [+-yy]yyyy[-MM[-DD]][THH:mm[:ss[.sss]][Z|+-hh:mm]].
  let token: Token
  es5: {
    if (isSign(peek())) {
      const sign = next()
      if (!isFixedNumber(peek(), 6) || (sign.text === '-' && peek().value === 0)) {
        token = sign
        break es5
      }
      day.push((sign.text === '-' ? -1 : 1) * next().value)
    } else if (isFixedNumber(peek(), 4)) {
      day.push(next().value)
    } else {
      token = next()
      break es5
    }
    if (skipSymbol('-')) {
      if (!isFixedNumber(peek(), 2) || !between(peek().value, 1, 12)) {
        token = next()
        break es5
      }
      day.push(next().value)
      if (skipSymbol('-')) {
        if (!isFixedNumber(peek(), 2) || !between(peek().value, 1, 31)) {
          token = next()
          break es5
        }
        day.push(next().value)
      }
    }
    if (!(peek().kind === 'keyword' && peek().type === 'separator')) {
      if (peek().kind !== 'end') {
        token = next()
        break es5
      }
    } else {
      // Date.parse accepted the text, so the ES5 clock is well formed and ends the input.
      while (peek().kind !== 'end') next()
    }
    isoDate = true
    token = next()
  }

  let hasReadNumber = day.length > 0
  for (; token.kind !== 'end'; token = next()) {
    if (token.kind === 'number') {
      hasReadNumber = true
      const n = token.value
      if (skipSymbol(':')) {
        if (skipSymbol(':')) {
          time = 2
        } else {
          time++
          if (isSymbol(peek(), '.')) next()
        }
      } else if (skipSymbol('.') && timeExpecting(n)) {
        next()
        time = 4
      } else if (zoneExpecting(n)) {
        zoneMinute = n
      } else if (timeExpecting(n)) {
        time = 4
      } else {
        if (day.length >= 3) return null
        day.push(n)
        skipSymbol('-')
      }
    } else if (token.kind === 'keyword') {
      if (token.type === 'month') {
        namedMonth = token.value
        skipSymbol('-')
      } else if (token.type === 'zone' && hasReadNumber) {
        zoneHour = Math.abs(token.value)
        zoneMinute = 0
      }
    } else if (isSign(token) && ((zoneHour === 0 && zoneMinute === 0) || time > 0)) {
      const number = peek().kind === 'number' ? next() : null
      hasReadNumber = true
      zoneHour = number?.value ?? 0
      zoneMinute = isSymbol(peek(), ':') ? null : 0
    }
  }

  if (!day.length) return null
  const [first, second = 1, third = 1] = day
  let year: number
  let month: number
  let dayOfMonth: number
  if (namedMonth === null) {
    if (isoDate || !between(first, 1, 31)) [year, month, dayOfMonth] = [first, second, third]
    else [month, dayOfMonth, year] = [first, second, third]
  } else {
    month = namedMonth
    if (!between(first, 1, 31)) [year, dayOfMonth] = [first, second]
    else [dayOfMonth, year] = [first, second]
  }
  if (!isoDate) {
    if (between(year, 0, 49)) year += 2000
    else if (between(year, 50, 99)) year += 1900
  }
  return [year, month, dayOfMonth]
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const cycleYear = ((year % 400) + 400) % 400
    return cycleYear % 4 === 0 && (cycleYear % 100 !== 0 || cycleYear === 0) ? 29 : 28
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** False when `Date.parse` would roll the text's day into the next month. */
export function isCalendarDay(text: string): boolean {
  const fields = calendarFields(text)
  if (!fields) return true
  const [year, month, day] = fields
  return !between(month, 1, 12) || day <= daysInMonth(year, month)
}
