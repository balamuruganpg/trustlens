# Changelog

## Unreleased

- Replay credits earlier sensitive reads when a send uses their recorded payload or file contents. Shell pipelines carry file copies forward, truncating writes replace the old contents, and each send checks the file state at that point in the command. Fixed options, destination metadata, and unrelated reads stay out of the attribution.
- An explicit read path takes precedence over conflicting directory and filename hints, including a relative basename resolved against the working directory. Path matching keeps `${NAME}_suffix` distinct from `$NAME_suffix`.
- Malformed file URI authorities and non-finite numbers in trace arguments return JSON `422` errors before persistence. Strict integer parent IDs that are absent from scan history return `404`, including those outside SQLite's integer range.
- Compare keeps paired differences and bootstrap interpolation exact until the API values are rounded. The gate uses the sign of the unrounded upper confidence bound, including for subnormal differences.
