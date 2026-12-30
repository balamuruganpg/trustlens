"""Aggregate scores, categories and daily activity across the two histories."""

import re
from collections import Counter
from dataclasses import dataclass

from .db import Database


@dataclass
class Summary:
    total: int = 0
    flagged: int = 0
    avg_score: float = 0.0


@dataclass(frozen=True)
class CategoryCount:
    category: str
    count: int


@dataclass
class Day:
    date: str
    scans: int = 0
    traces: int = 0
    flagged: int = 0


@dataclass(frozen=True)
class Overview:
    scans: Summary
    traces: Summary
    categories: list[CategoryCount]
    trend: list[Day]


# An activity day is "<year>-MM-DD". Year -1 is spelled "-001", year 10000 "10000".
_ACTIVITY_DAY = re.compile(r"(-?\d+)-(.*)", re.ASCII | re.DOTALL)


def _chronological(date: str) -> tuple[int, int, str]:
    """Order trend days by numeric year, so year 10000 follows year 9999."""
    if day := _ACTIVITY_DAY.fullmatch(date):
        return (0, int(day[1]), day[2])
    # A created_at that no timestamp rule reads keeps its raw bucket, after the dates.
    return (1, 0, date)


def overview(db: Database) -> Overview:
    scans, traces = Summary(), Summary()
    totals = {"scans": scans, "traces": traces}
    categories: Counter[str] = Counter()
    days: dict[str, Day] = {}

    activity = db.activity()
    # Each group stands for `group.rows` rows that contribute identically.
    for group in activity.groups:
        rows, flagged = group.rows, group.rows if group.flagged else 0
        summary = totals[group.table]
        summary.total += rows
        summary.flagged += flagged
        # A category counts once per row, however often that row repeats it.
        categories.update(dict.fromkeys(set(group.categories), rows))

        day = days.setdefault(group.day, Day(group.day))
        if group.table == "scans":
            day.scans += rows
        else:
            day.traces += rows
        day.flagged += flagged

    for kind, summary in totals.items():
        if summary.total:
            summary.avg_score = activity.score_totals[kind] / summary.total

    return Overview(
        scans=scans,
        traces=traces,
        categories=[
            CategoryCount(category, count)
            for category, count in sorted(categories.items(), key=lambda item: (-item[1], item[0]))
        ],
        trend=[days[date] for date in sorted(days, key=_chronological)],
    )
