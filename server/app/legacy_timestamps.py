"""Legacy (non-ISO) timestamp grammar that Case Files accepts through ``Date.parse``.

This module ports the token rules of V8's legacy date parser. Before this
port, the history list used a stored timestamp as a raw string sort key
whenever the ISO parser in ``db.py`` rejected it. The browser still recovered
an instant from that timestamp, so ``limit`` could drop the newest rows before
Case Files re-sorted the page. Examples are ``Nov 28 2026 00:15:00Z``,
``Sat, 28 Nov 2026 12:00:00 GMT``, ``Sat Nov 28 12:00:00 2026``,
``2026.11.28 12:00:00``, ``11-29-2026 12:00:00Z``, ``12:00:00 2026-11-29``,
``2026-11-29 11:00:00 PM`` and ``11/29/26 12:00:00Z``.

The port is stricter than V8 in these ways:

* A date that is not on the calendar (``Feb 29 2026``) is rejected instead of
  rolling into the next month.
* Years must fall within 0-9999.
* A timestamp without a zone is UTC, the rule the server uses for every
  stored timestamp. V8 would use the browser's local zone.

A timestamp this grammar rejects keeps the raw-text sort key.
"""

from __future__ import annotations

import calendar
import re
from dataclasses import dataclass
from datetime import datetime, timedelta

_MAX_SIGNIFICANT_DIGITS = 9

# (prefix, type, value). A word longer than three letters only matches a month.
_KEYWORDS: tuple[tuple[str, str, int], ...] = (
    ("jan", "month", 1),
    ("feb", "month", 2),
    ("mar", "month", 3),
    ("apr", "month", 4),
    ("may", "month", 5),
    ("jun", "month", 6),
    ("jul", "month", 7),
    ("aug", "month", 8),
    ("sep", "month", 9),
    ("oct", "month", 10),
    ("nov", "month", 11),
    ("dec", "month", 12),
    ("am", "ampm", 0),
    ("pm", "ampm", 12),
    ("ut", "zone", 0),
    ("utc", "zone", 0),
    ("z", "zone", 0),
    ("gmt", "zone", 0),
    ("cdt", "zone", -5),
    ("cst", "zone", -6),
    ("edt", "zone", -4),
    ("est", "zone", -5),
    ("mdt", "zone", -6),
    ("mst", "zone", -7),
    ("pdt", "zone", -7),
    ("pst", "zone", -8),
    ("t", "separator", 0),
)

# ECMAScript WhiteSpace and LineTerminator code points.
_JS_WHITESPACE = frozenset(
    "\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff"
) | frozenset(chr(code) for code in range(0x2000, 0x200B))
# An ISO calendar day or four-digit-year slash day, then a two-digit-hour clock
# directly followed by the offset (no AM/PM).
_RANGE_CHECKED_CLOCK = re.compile(
    r"(?:\d{4}-\d{2}-\d{2}|\d{4}/\d{1,2}/\d{1,2}|\d{1,2}/\d{1,2}/\d{4})"
    r"[\s\ufeffTt/]+\d{2}(?::\d{2}){1,2}(?:[.,]\d+)?[\s\ufeff]*(?:(?:GMT|UTC|UT)[\s\ufeff]*)?[+-]",
    re.IGNORECASE,
)
_COMMENT_GAP = _JS_WHITESPACE


def _leading_comment_end(value: str) -> int:
    """Index after the balanced comments (and whitespace) that open ``value``, else 0."""
    index = 0
    end = 0
    while index < len(value):
        if value[index] in _COMMENT_GAP:
            index += 1
            continue
        if value[index] != "(":
            break
        depth = 0
        while index < len(value):
            depth += {"(": 1, ")": -1}.get(value[index], 0)
            index += 1
            if depth == 0:
                break
        if depth:
            return end
        end = index
    while end < len(value) and value[end] in _COMMENT_GAP:
        end += 1
    return end


def strip_edge_comments(value: str) -> str:
    """Remove balanced parenthetical comments, nested or not, at either end."""
    value = value[_leading_comment_end(value) :]
    mirrored = value[::-1].translate(str.maketrans("()", ")("))
    tail = _leading_comment_end(mirrored)
    return value[: len(value) - tail] if tail else value


@dataclass
class _Token:
    kind: str  # number, symbol, keyword, space, unknown, end
    value: int = 0
    length: int = 0
    text: str = ""
    keyword_type: str = ""


def _is_ascii_digit(ch: str) -> bool:
    return "0" <= ch <= "9"


class _Tokenizer:
    def __init__(self, text: str) -> None:
        self._text = text
        self._pos = 0
        self._next = self._scan()

    def _char(self) -> str:
        return self._text[self._pos] if self._pos < len(self._text) else ""

    def _scan(self) -> _Token:
        start = self._pos
        ch = self._char()
        if not ch:
            return _Token("end")
        if _is_ascii_digit(ch):
            while self._char() == "0":
                self._pos += 1
            digits = ""
            value = 0
            while _is_ascii_digit(self._char()):
                if len(digits) < _MAX_SIGNIFICANT_DIGITS:
                    value = value * 10 + int(self._char())
                digits += self._char()
                self._pos += 1
            return _Token("number", value, self._pos - start, self._text[start : self._pos])
        if ch in ":-+.)":
            self._pos += 1
            return _Token("symbol", ord(ch), 1, ch)
        if ch >= "A" and ch not in _JS_WHITESPACE:
            while (c := self._char()) and c >= "A" and c not in _JS_WHITESPACE:
                self._pos += 1
            word = self._text[start : self._pos]
            prefix = word[:3].lower()
            for name, keyword_type, value in _KEYWORDS:
                if prefix == name and (len(word) <= 3 or keyword_type == "month"):
                    return _Token("keyword", value, len(word), word, keyword_type)
            return _Token("keyword", 0, len(word), word, "invalid")
        if ch in _JS_WHITESPACE:
            self._pos += 1
            return _Token("space", 0, 1, ch)
        if ch == "(":
            balance = 0
            while True:
                c = self._char()
                if c == ")":
                    balance -= 1
                elif c == "(":
                    balance += 1
                self._pos += 1
                if balance <= 0 or self._pos >= len(self._text):
                    break
            return _Token("unknown")
        self._pos += 1
        return _Token("unknown")

    def next(self) -> _Token:
        token = self._next
        self._next = self._scan()
        return token

    def peek(self) -> _Token:
        return self._next

    def skip_symbol(self, symbol: str) -> bool:
        if self._next.kind == "symbol" and self._next.text == symbol:
            self.next()
            return True
        return False


def _is_symbol(token: _Token, symbol: str) -> bool:
    return token.kind == "symbol" and token.text == symbol


def _is_sign(token: _Token) -> bool:
    return token.kind == "symbol" and token.text in "+-"


def _is_fixed_number(token: _Token, length: int) -> bool:
    return token.kind == "number" and token.length == length


def _is_keyword_z(token: _Token) -> bool:
    return token.kind == "keyword" and token.keyword_type == "zone" and token.length == 1 and token.value == 0


def _between(n: int, low: int, high: int) -> bool:
    return low <= n <= high


class _Day:
    def __init__(self) -> None:
        self.comp: list[int] = []
        self.named_month: int | None = None
        self.iso = False

    def add(self, n: int) -> bool:
        if len(self.comp) < 3:
            self.comp.append(n)
            return True
        return False

    def write(self) -> tuple[int, int, int] | None:
        if not self.comp:
            return None
        comp = self.comp + [1] * (3 - len(self.comp))
        if self.named_month is None:
            if self.iso or not _between(comp[0], 1, 31):
                year, month, day = comp
            else:
                month, day, year = comp
        else:
            month = self.named_month
            if not _between(comp[0], 1, 31):
                year, day = comp[0], comp[1]
            else:
                day, year = comp[0], comp[1]
        if not self.iso:
            if _between(year, 0, 49):
                year += 2000
            elif _between(year, 50, 99):
                year += 1900
        if not _between(month, 1, 12) or not _between(day, 1, 31):
            return None
        return year, month, day


class _Time:
    def __init__(self) -> None:
        self.comp: list[int] = []
        self.hour_offset: int | None = None
        self.fraction = ""

    def empty(self) -> bool:
        return not self.comp

    def add(self, n: int) -> bool:
        if len(self.comp) < 4:
            self.comp.append(n)
            return True
        return False

    def add_final(self, n: int) -> bool:
        if not self.add(n):
            return False
        self.comp += [0] * (4 - len(self.comp))
        return True

    def expecting(self, n: int) -> bool:
        index = len(self.comp)
        return (
            (index == 1 and _between(n, 0, 59))
            or (index == 2 and _between(n, 0, 59))
            or (index == 3 and _between(n, 0, 999))
        )

    def write(self) -> tuple[int, int, int, int] | None:
        hour, minute, second, millisecond = self.comp + [0] * (4 - len(self.comp))
        if self.hour_offset is not None:
            if not _between(hour, 0, 12):
                return None
            hour = hour % 12 + self.hour_offset
        if not (
            _between(hour, 0, 23)
            and _between(minute, 0, 59)
            and _between(second, 0, 59)
            and _between(millisecond, 0, 999)
        ):
            if hour != 24 or minute or second or millisecond:
                return None
        return hour, minute, second, millisecond


class _Zone:
    def __init__(self) -> None:
        self.sign: int | None = None
        self.hour: int | None = None
        self.minute: int | None = None

    def set(self, offset_hours: int) -> None:
        self.sign = -1 if offset_hours < 0 else 1
        self.hour = abs(offset_hours)
        self.minute = 0

    def expecting(self, n: int) -> bool:
        return self.hour is not None and self.minute is None and _between(n, 0, 59)

    def is_utc(self) -> bool:
        return self.hour == 0 and self.minute == 0

    def empty(self) -> bool:
        return self.hour is None

    def write(self) -> int:
        """Offset in seconds east of UTC. ``0`` when no zone was given."""
        if self.sign is None:
            return 0
        # Like V8, a legacy offset may exceed a day (``+2400``, ``+9999``).
        return self.sign * ((self.hour or 0) * 3600 + (self.minute or 0) * 60)

    def within_day(self) -> bool:
        return (self.hour or 0) < 24 and (self.minute or 0) < 60


def _read_iso(scanner: _Tokenizer, day: _Day, time: _Time, zone: _Zone) -> _Token | None:
    """The ES5 date-time prefix. ``None`` means the whole string is invalid."""
    if _is_sign(scanner.peek()):
        sign_token = scanner.next()
        if not _is_fixed_number(scanner.peek(), 6):
            return sign_token
        year = scanner.next().value
        if sign_token.text == "-" and year == 0:
            return sign_token
        day.add(-year if sign_token.text == "-" else year)
    elif _is_fixed_number(scanner.peek(), 4):
        day.add(scanner.next().value)
    else:
        return scanner.next()
    if scanner.skip_symbol("-"):
        if not _is_fixed_number(scanner.peek(), 2) or not _between(scanner.peek().value, 1, 12):
            return scanner.next()
        day.add(scanner.next().value)
        if scanner.skip_symbol("-"):
            if not _is_fixed_number(scanner.peek(), 2) or not _between(scanner.peek().value, 1, 31):
                return scanner.next()
            day.add(scanner.next().value)
    peek = scanner.peek()
    if not (peek.kind == "keyword" and peek.keyword_type == "separator"):
        if peek.kind != "end":
            return scanner.next()
    else:
        scanner.next()
        if not _is_fixed_number(scanner.peek(), 2) or not _between(scanner.peek().value, 0, 24):
            return None
        hour_is_24 = scanner.peek().value == 24
        time.add(scanner.next().value)
        if not scanner.skip_symbol(":"):
            return None
        if (
            not _is_fixed_number(scanner.peek(), 2)
            or not _between(scanner.peek().value, 0, 59)
            or (hour_is_24 and scanner.peek().value > 0)
        ):
            return None
        time.add(scanner.next().value)
        if scanner.skip_symbol(":"):
            if (
                not _is_fixed_number(scanner.peek(), 2)
                or not _between(scanner.peek().value, 0, 59)
                or (hour_is_24 and scanner.peek().value > 0)
            ):
                return None
            time.add(scanner.next().value)
            if scanner.skip_symbol("."):
                if scanner.peek().kind != "number" or (hour_is_24 and scanner.peek().value > 0):
                    return None
                token = scanner.next()
                time.fraction = token.text
                time.add(0)
        if _is_keyword_z(scanner.peek()):
            scanner.next()
            zone.set(0)
        elif _is_sign(scanner.peek()):
            zone.sign = 1 if scanner.next().text == "+" else -1
            if _is_fixed_number(scanner.peek(), 4):
                hour_minute = scanner.next().value
                hour, minute = divmod(hour_minute, 100)
                if not _between(hour, 0, 23) or not _between(minute, 0, 59):
                    return None
                zone.hour, zone.minute = hour, minute
            else:
                if not _is_fixed_number(scanner.peek(), 2) or not _between(scanner.peek().value, 0, 23):
                    return None
                zone.hour = scanner.next().value
                if not scanner.skip_symbol(":"):
                    return None
                if not _is_fixed_number(scanner.peek(), 2) or not _between(scanner.peek().value, 0, 59):
                    return None
                zone.minute = scanner.next().value
        if scanner.peek().kind != "end":
            return None
    if zone.empty() and time.empty():
        zone.set(0)
    day.iso = True
    return _Token("end")


def parse_legacy_timestamp(value: str) -> tuple[datetime, int, str] | None:
    """Resolve a legacy timestamp to ``(UTC clock, calendar year, fraction digits)``.

    The clock's year is shifted into 400-799 so offsets cannot overflow
    ``datetime``; the second item is the real calendar year of that clock, as
    ``db._normalize_history_timestamp`` returns it.
    """
    scanner = _Tokenizer(value)
    day, time, zone = _Day(), _Time(), _Zone()
    token = _read_iso(scanner, day, time, zone)
    if token is None:
        return None
    has_read_number = bool(day.comp)
    while token.kind != "end":
        if token.kind == "number":
            has_read_number = True
            n = token.value
            if scanner.skip_symbol(":"):
                if scanner.skip_symbol(":"):
                    if not time.empty():
                        return None
                    time.add(n)
                    time.add(0)
                else:
                    if not time.add(n):
                        return None
                    if _is_symbol(scanner.peek(), "."):
                        scanner.next()
            elif scanner.skip_symbol(".") and time.expecting(n):
                time.add(n)
                if scanner.peek().kind != "number":
                    return None
                fraction = scanner.next()
                # Only a seconds field carries the fraction; see _Time.write.
                time.fraction = fraction.text if len(time.comp) == 3 else ""
                if not time.add_final(_milliseconds(fraction)):
                    return None
            elif zone.expecting(n):
                zone.minute = n
            elif time.expecting(n):
                time.add_final(n)
                peek = scanner.peek()
                if not (peek.kind in ("end", "space") or _is_keyword_z(peek) or _is_sign(peek)):
                    return None
            else:
                if not day.add(n):
                    return None
                scanner.skip_symbol("-")
        elif token.kind == "keyword":
            if token.keyword_type == "ampm" and not time.empty():
                time.hour_offset = token.value
            elif token.keyword_type == "month":
                day.named_month = token.value
                scanner.skip_symbol("-")
            elif token.keyword_type == "zone" and has_read_number:
                zone.set(token.value)
            else:
                if has_read_number:
                    return None
                if scanner.peek().kind == "number":
                    return None
        elif _is_sign(token) and (zone.is_utc() or not time.empty()):
            zone.sign = 1 if token.text == "+" else -1
            n = 0
            length = 0
            if scanner.peek().kind == "number":
                number = scanner.next()
                n, length = number.value, number.length
            has_read_number = True
            if _is_symbol(scanner.peek(), ":"):
                zone.hour, zone.minute = n, None
            elif length in (1, 2):
                zone.hour, zone.minute = n, 0
            elif length in (3, 4):
                zone.hour, zone.minute = divmod(n, 100)
            else:
                return None
        elif (_is_sign(token) or _is_symbol(token, ")")) and has_read_number:
            return None
        token = scanner.next()

    date_fields = day.write()
    clock_fields = time.write()
    offset = zone.write()
    if date_fields is None or clock_fields is None:
        return None
    # Case Files range-checks the offset on the clock shapes the ISO rules also
    # read, as db.py does for slash clocks. Elsewhere it follows Date.parse.
    if not zone.within_day() and _RANGE_CHECKED_CLOCK.match(value):
        return None
    year, month, day_of_month = date_fields
    if not 0 <= year <= 9999 or day_of_month > calendar.monthrange(year, month)[1]:
        return None
    hour, minute, second, _ = clock_fields
    parse_year = 400 + year % 400
    clock = datetime(parse_year, month, day_of_month) + timedelta(hours=hour, minutes=minute, seconds=second)
    clock -= timedelta(seconds=offset)
    return clock, clock.year + (year - parse_year), time.fraction.rstrip("0")


def _milliseconds(token: _Token) -> int:
    """The first three significant fraction digits, as V8 reads them."""
    return int(token.text[:3].ljust(3, "0"))
