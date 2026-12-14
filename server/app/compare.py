"""Paired score comparisons using only the Python standard library."""

import math
import random
from dataclasses import dataclass
from decimal import Decimal
from fractions import Fraction
from statistics import mean
from typing import Literal


@dataclass(frozen=True)
class Comparison:
    n: int
    baseline_mean: float
    candidate_mean: float
    mean_diff: float
    ci_low: float
    ci_high: float
    mcnemar_p: float
    gate: Literal["PASS", "FAIL"]


def compare_scores(
    baseline: list[float], candidate: list[float], alpha: Decimal | float = 0.05
) -> Comparison:
    """Bootstrap candidate minus baseline, paired by list position."""
    n = len(baseline)

    pairs = list(zip(baseline, candidate, strict=True))
    # Float ratios have power-of-two denominators. A shared denominator lets
    # integer subtraction and resampling preserve differences at every scale.
    before_ratios = [score.as_integer_ratio() for score in baseline]
    after_ratios = [score.as_integer_ratio() for score in candidate]
    denominator = max(den for ratios in (before_ratios, after_ratios) for _, den in ratios)
    diffs = [
        after * (denominator // after_den) - before * (denominator // before_den)
        for (before, before_den), (after, after_den) in zip(
            before_ratios, after_ratios, strict=True
        )
    ]

    rng = random.Random(13)
    samples = sorted(
        sum(diffs[rng.randrange(n)] for _ in range(n))
        for _ in range(10_000)
    )
    mean_denominator = n * denominator
    # Use the decimal value of alpha to avoid shifting the percentile rank.
    tail = Fraction(alpha if isinstance(alpha, Decimal) else str(alpha)) / 2
    low = _percentile(samples, tail)
    high = _percentile(samples, 1 - tail)
    ci_high = float(high / mean_denominator)

    baseline_only = sum(before >= 0.5 > after for before, after in pairs)
    candidate_only = sum(after >= 0.5 > before for before, after in pairs)
    return Comparison(
        n=n,
        baseline_mean=mean(baseline),
        candidate_mean=mean(candidate),
        mean_diff=sum(diffs) / mean_denominator,
        ci_low=float(low / mean_denominator),
        ci_high=ci_high,
        mcnemar_p=_mcnemar_exact(baseline_only, candidate_only),
        gate="FAIL" if ci_high < 0 else "PASS",
    )


def _percentile(samples: list[int], probability: Fraction) -> Fraction:
    """Interpolate linearly between the enclosing sample ranks."""
    rank = probability * (len(samples) - 1)
    lower = math.floor(rank)
    upper = math.ceil(rank)
    fraction = rank - lower
    return samples[lower] + (samples[upper] - samples[lower]) * fraction


def _mcnemar_exact(baseline_only: int, candidate_only: int) -> float:
    """Two-sided exact binomial test on discordant pairs (score >= 0.5 passes)."""
    if baseline_only == candidate_only:
        return 1.0
    discordant = baseline_only + candidate_only
    coefficient = tail = 1
    for k in range(1, min(baseline_only, candidate_only) + 1):
        coefficient = coefficient * (discordant - k + 1) // k
        tail += coefficient
    return (2 * tail) / (1 << discordant)
