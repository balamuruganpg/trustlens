# Changelog

## Unreleased

- Replay credits earlier sensitive reads when a send uses their recorded payload or file contents. Shell pipelines carry file copies forward, truncating writes replace the old contents, and each send checks the file state at that point in the command. Fixed options, destination metadata, and unrelated reads stay out of the attribution.
- An explicit read path takes precedence over conflicting directory and filename hints, including a relative basename resolved against the working directory. Path matching keeps `${NAME}_suffix` distinct from `$NAME_suffix`.
- Malformed file URI authorities, including nonnumeric ports and ports outside `0`–`65535`, and non-finite numbers in trace arguments return JSON `422` errors before persistence. Strict integer parent IDs that are absent from scan history return `404`, including those outside SQLite's integer range.
- Compare keeps paired differences and bootstrap interpolation exact until the API values are rounded. The gate now checks whether the returned `ci_high` is less than zero. A bound that rounds to `-0.0` yields `PASS`, and a returned bound of `-5e-324` yields `FAIL`.
- Scan and trace history sort by UTC instant before applying the list limit, including legacy timestamps with whitespace before numeric offsets and offsets that roll into year 0 or 10000.
- Case Files preserves timestamp order for slash-separated clocks with numeric offsets and for legacy comments before a clock or offset decimal point, before a time zone abbreviation such as `EST`, or at the beginning of a timestamp.
