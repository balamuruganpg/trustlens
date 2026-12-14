# Changelog

## Unreleased

- Replay credits earlier sensitive reads when a send uses their recorded payload or file contents. Shell pipelines carry file copies forward, truncating writes replace the old contents, and each send checks the file state at that point in the command. Fixed options, destination metadata, and unrelated reads stay out of the attribution.
- An explicit read path takes precedence over conflicting directory and filename hints, including a relative basename resolved against the working directory. Path matching keeps `${NAME}_suffix` distinct from `$NAME_suffix`.
- Malformed file URI authorities, including nonnumeric ports and ports outside `0`–`65535`, and non-finite numbers in trace arguments return JSON `422` errors before persistence. Strict integer parent IDs that are absent from scan history return `404`, including those outside SQLite's integer range.
- Compare uses the submitted JSON decimal `alpha` to calculate exact bootstrap percentile ranks. The gate checks whether the returned `ci_high` is less than zero. A bound of `0.0` or `-0.0` yields `PASS`, and a returned bound of `-5e-324` yields `FAIL`.
- Scan and trace history sort by UTC instant before applying the list limit, including year-first and month-first slash dates with compact clocks and numeric offsets. Sorting preserves submicrosecond offset digits and handles dates in year 0 or 10000, offset rollovers into those years, and end-of-day `24:00:00` with whitespace before a numeric offset. Equal instants sort by descending ID.
- Case Files recognizes year-first and month-first slash dates with compact clocks and numeric offsets, including early years. It preserves submicrosecond offset digits and fractional clock digits on month-name dates with one-digit hours, including when a comment precedes the decimal point. Leading comments and comments before time zone abbreviations such as `EST` preserve the instant.
- Evasion Lab uses the specimen endpoint's blank-text rule for custom prompts. It submits U+FEFF unchanged, including when it is the entire prompt.
- Evasion Lab treats vulgar fractions and other non-digit numbers as word separators in `space_out`, `char_reverse`, and `zero_width`.
