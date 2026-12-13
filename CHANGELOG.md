# Changelog

## Unreleased

- Replay credits earlier sensitive reads when a send uses their recorded payload or file contents. Shell pipelines carry file copies forward, truncating writes replace the old contents, and each send checks the file state at that point in the command. Fixed options, destination metadata, and unrelated reads stay out of the attribution.
- An explicit read path takes precedence over conflicting directory and filename hints, including a relative basename resolved against the working directory. Path matching keeps `${NAME}_suffix` distinct from `$NAME_suffix`.
- Malformed file URI authorities, including nonnumeric ports and ports outside `0`–`65535`, and non-finite numbers in trace arguments return JSON `422` errors before persistence. Strict integer parent IDs that are absent from scan history return `404`, including those outside SQLite's integer range.
- Compare uses decimal `alpha` for the exact bootstrap percentile ranks, so a 95% upper bound that touches zero returns `0.0` and `PASS`. The gate checks whether the returned `ci_high` is less than zero. A bound that rounds to `-0.0` yields `PASS`, and a returned bound of `-5e-324` yields `FAIL`.
- Scan and trace history sort by UTC instant before applying the list limit, including dates in year 0 or 10000, offset rollovers into those years, and end-of-day `24:00:00` with whitespace before a numeric offset. Equal instants sort by descending ID.
- Case Files preserves timestamp order for slash-separated dates and clocks with numeric offsets, including compact clocks and early years. Comments before a month-first clock fraction or a month-name time zone abbreviation such as `EST` preserve the instant. Case Files also handles leading comments and comments before an ISO clock or offset fraction.
- Evasion Lab treats vulgar fractions and other non-digit numbers as word separators in `space_out`, `char_reverse`, and `zero_width`.
