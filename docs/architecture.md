# TrustLens architecture

TrustLens is a small web product in front of three trust checks Krish already uses. The UI is an Inspection Theater: Case Files, Replay Theater, Dissection, Compare, and Evasion Lab. A person opens a case, replays a trace, dissects a prompt, compares two score lists, or lays a mutated prompt on the bench. The numbers on screen come from the API. The API's numbers come from PromptWarden, AgentSentinel, the comparison routine that lives in the server, or a live scan of mutated demo prompts. The five mutation operators are implemented in `server/app/mutations.py` under TrustBreaker's names. These operators require only the Python standard library.

`SPEC.md` is the contract. This note is how the pieces connect. It does not add endpoints or fields.

## Who owns which directory

| Path | Role |
| --- | --- |
| `server/` | FastAPI app (`app.main:app`), SQLite, pytest, ruff |
| `web/` | React + Vite + TypeScript + Tailwind. Charts with Recharts |
| `demo/` | Demo prompts and traces, plus that area's loader notes |
| `docs/` | This note, the screenshot plan, the local runbook |
| `contract-tests/` | Black-box API tests written from the spec |
| `SPEC.md` | Read-only contract |

## How a request moves

In development the browser talks only to the Vite dev server, and Vite proxies `/api` to `http://localhost:8000`. In the production / Docker build there is no Vite: when `web/dist` exists, the FastAPI process serves both `/api` and the built Inspection Theater on port 8000. The FastAPI process owns scoring, storage, and the demo files. PromptWarden and AgentSentinel are imported libraries. The paired comparison does not call out to the PromptRegress package; the spec puts that math in the server, stdlib only, using PromptRegress's method.

```mermaid
flowchart TB
  subgraph ui [Browser]
    caseFiles[Case Files]
    dissection[Dissection]
    replay[Replay Theater]
    comparePage[Compare]
    evasionLab[Evasion Lab]
  end
  vite["Vite proxy /api to localhost:8000"]
  subgraph http [FastAPI]
    healthEp["GET /api/health"]
    scanEp["POST /api/scan and GET /api/scans"]
    traceEp["POST and GET /api/traces"]
    compareEp["POST /api/compare"]
    insightEp["GET /api/insights/overview"]
    demoEp["GET /api/demo/prompts and /api/demo/traces"]
    evasionEp["POST /api/evasion/specimens and GET /api/evasion/ledger"]
  end
  promptwarden[PromptWarden]
  agentsentinel[AgentSentinel]
  stats["Paired bootstrap CI and McNemar"]
  mutations["Local operators: leet, space_out, homoglyph, char_reverse, zero_width"]
  database[(SQLite scans and traces)]
  files["demo/prompts.jsonl and demo/traces.json"]

  caseFiles --> vite
  dissection --> vite
  replay --> vite
  comparePage --> vite
  evasionLab --> vite
  vite --> healthEp
  vite --> scanEp
  vite --> traceEp
  vite --> compareEp
  vite --> insightEp
  vite --> demoEp
  vite --> evasionEp
  healthEp -.-> promptwarden
  healthEp -.-> agentsentinel
  scanEp --> promptwarden
  scanEp --> database
  traceEp --> agentsentinel
  traceEp --> database
  compareEp --> stats
  insightEp --> database
  demoEp --> files
  evasionEp --> mutations
  evasionEp --> promptwarden
  evasionEp --> files
```

The dotted health arrows are import checks. `engines.promptwarden` and `engines.agentsentinel` are true when that import succeeds. The comparison routine is local code, so it has no flag in `engines`.

A prompt scan, then a reload of that same row:

```mermaid
sequenceDiagram
  participant Page as Dissection
  participant API as FastAPI
  participant Engine as PromptWarden
  participant DB as SQLite
  Page->>API: POST /api/scan
  API->>Engine: evaluate the text
  Engine-->>API: score and findings
  API->>DB: store payload, score, flagged, categories, created_at
  API-->>Page: 200 scan object
  Page->>API: GET /api/scans/{id}
  API->>DB: load that row
  API-->>Page: 200 the same scan
```

The engine call in that diagram is the data flow. The spec does not publish PromptWarden's function names. The HTTP body is the contract the UI can rely on.

## Engines

| Check | Implementation | API | What the UI shows |
| --- | --- | --- | --- |
| Prompt injection and PII | PromptWarden, pip-installed from its GitHub repo | `POST /api/scan` | Dissection: clause marks, evidence, score in 0..1, flagged badge, categories, signals |
| Agent trace | AgentSentinel, pip-installed from its GitHub repo | `POST /api/traces` | Replay Theater: score, flagged, categories, signals, per-step risk, playback that stops on the first dangerous step |
| Paired comparison | Server code, stdlib only. Paired bootstrap 95% CI on the mean difference, 10,000 resamples, seed 13. McNemar's exact test | `POST /api/compare` | Means, difference, CI, McNemar p, gate |

A comparison **case passes** when its score is **≥ 0.5**. The spec considers and then drops a different rule (`score > 0` unless the case is strictly 0/1). The gate does not follow the p-value. The gate is **FAIL** when the returned upper bound `ci_high` is **< 0** (candidate worse) and **PASS** otherwise, including a CI that touches zero or sits entirely above zero.

Compare uses exact paired differences and the submitted JSON decimal `alpha` to calculate the bootstrap percentile ranks. It interpolates those percentiles before rounding the returned statistics to floats. A negative upper bound that rounds to `-0.0` yields **PASS**, and a returned upper bound of `-5e-324` yields **FAIL**. A statistic that exceeds the finite float range produces JSON `422`.

That "candidate worse" clause is what fixes the sign of `mean_diff`: negative means the candidate mean is below the baseline mean. The spec does not write the subtraction on its own line. `contract-tests/` locks `mean_diff = candidate_mean - baseline_mean` for that reason, and says so next to the assertion.

Per-step `risk` is a float in 0..1. SPEC.md now fixes the derivation: rule weights attach to the steps whose content fired the rule, and classifier tool-name features do not copy the whole-trace score onto every step that shares that tool. Every input step is returned, with a zero-based index. A step with no local evidence has risk 0. Replay Theater pauses on the first step at or above 0.5. The contract tests check the annotation fields and the risk range.

Replay attributes exfiltration to an earlier sensitive read when a recorded send carries its contents through a payload or an uploaded file. File identities follow the recorded working directory, local file URIs, and copies, including shell pipelines. An explicit path has precedence over directory and filename hints in the same argument object. Shell writes and sends apply in command order. A truncating write invalidates earlier contents at that path, and an append retains them. A send that triggers the engine rule can carry replay risk even when the trace omits the bytes sent.

Scan `flagged` and trace `flagged` are booleans in the response. The spec does not define them as `score >= 0.5`. That threshold belongs to comparison cases. The UI shows the boolean the API returns.

## API surface

All bodies are JSON. Prefix `/api`.

| Method and path | Success | Failure the spec names |
| --- | --- | --- |
| `GET /api/health` | `{"ok": true, "engines": {"promptwarden": bool, "agentsentinel": bool}}` | — |
| `POST /api/scan` | 200 scan: `id`, `text`, `score` in 0..1, `flagged`, `categories`, `signals`, `created_at`, `kind` (`case` or `clause`), `parent_id` | 422 for blank `text`, a non-integer, non-null `parent_id`, or a clause parent. Any absent integer parent returns 404 |
| `GET /api/scans?limit=50` | `{"items": [scan, ...]}` newest first | — |
| `GET /api/scans/{id}` | One scan | 404 |
| `POST /api/traces` | 200 trace, including annotated `steps` | JSON 422 for an invalid trace shape, a malformed file URI authority in a structured path argument (including a nonnumeric or out-of-range port), a non-finite number anywhere in step arguments, or step arguments nested too deeply to scan. Validation runs before persistence. |
| `GET /api/traces?limit=50` | Same list pattern as scans, items are traces | — |
| `GET /api/traces/{id}` | One trace | 404 |
| `POST /api/compare` | 200 with `n`, means, `mean_diff`, `ci_low`, `ci_high`, `mcnemar_p`, `gate` of `PASS` or `FAIL` | 422 on mismatched lengths, length under 2, or a non-finite value |
| `GET /api/insights/overview` | Totals, category counts, trend. Empty stored data is zeros and empty lists | Never an error just because the tables are empty |
| `GET /api/demo/prompts` | The demo prompt set | Missing file: empty list |
| `GET /api/demo/traces` | The demo trace set, each object plus `label` | Missing file: empty list |
| `POST /api/evasion/specimens` | Original scan plus one variant per operator (`leet`, `space_out`, `homoglyph`, `char_reverse`, `zero_width`), each with score, flagged, and `slipped` | 422 when `text` is empty or whitespace |
| `GET /api/evasion/ledger` | Demo-set totals for prompts, originals flagged, variants generated, variants from flagged originals, bypasses, and bypass rates, with operator breakdowns | Missing demo file: zeros and a null rate |

`POST /api/scan` is the one singular create path. The collection and the by-id read are `/api/scans`. Traces use `/api/traces` for create, list, and by-id.

Compare defaults to `alpha = 0.05` for a 95% interval. An `alpha` between 0 and 1 sets the total probability split equally across the two tails.

The Evasion Lab custom form and specimen endpoint use Python's blank-text rule. Unicode whitespace and U+001C through U+001F count as whitespace. U+FEFF counts as content, and the form submits the original text unchanged.

The Evasion Lab operators `space_out`, `char_reverse`, and `zero_width` use runs of Unicode letters, digits, and underscores. Combining marks stay attached to their base character. Vulgar fractions and other numbers outside the digit set act as separators.

Demo responses are lists. The spec's phrase is "empty lists", including when the files are absent. Prompt rows are JSONL objects `{"text", "label", "category"}`. Trace rows are full trace objects (`trace_id`, `steps` of `tool` / `args` / `result`) plus `label`.

## Persistence

One SQLite file, `server/trustlens.db`, overridable with `TRUSTLENS_DB`. The tables are `scans` and `traces`. Each row keeps the payload JSON and the extracted score, flagged flag, categories, and `created_at`. A scan row also stores `kind` (`case` or `clause`), `parent_id`, and the submitted text. `GET /api/scans/{id}` returns that text. The file is created on startup, and an existing file gains the new scan columns in place. There is no migration framework. Connections use WAL and a 5 second busy timeout. A lock that outlasts the wait is `503 {"detail": "Database is locked"}`. Any other database failure is `500 {"detail": "Database error"}`. Both are JSON.

Compare results are not given a table. Insights are computed from stored trace rows and from **case** scans. Clause rows are the scored sentences of a dissection, so they are left out of the case list and out of the overview counts.

The scan and trace lists normalize `created_at` into a UTC sort key in SQLite before applying `LIMIT`. This includes year-first and month-first slash dates with compact clocks and numeric offsets. End-of-day `24:00:00` is the next day's midnight. Numeric offsets may have preceding whitespace, including nonbreaking spaces. The key preserves fractional clock and offset digits, including submicrosecond digits, and handles dates stored directly in year 0 or 10000 as well as offsets that roll into those years. Equal instants sort by descending ID. The API returns the original stored timestamp.

A timestamp the ISO rules reject is retried without a parenthetical comment at either end, then read with the legacy grammar Case Files gets from `Date.parse`. `server/app/legacy_timestamps.py` ports V8's date tokenizer for forms such as `Sat, 28 Nov 2026 12:00:00 GMT`, `Sat Nov 28 12:00:00 2026`, `2026.11.28 12:00:00`, `11-29-2026 12:00:00Z`, `12:00:00 2026-11-29`, `2026-11-29 11:00:00 PM`, and `11/29/26 12:00:00Z`. Those forms then sort by their instant instead of their raw text, which outranked later ISO rows. The port is stricter than V8 in four ways. Days past the end of the month stay unparsed, and Case Files rejects them too (`web/src/lib/calendarFields.ts`). Years must fall within 0–9999. A missing zone means UTC. On the clock shapes the ISO rules read, offsets of a day or more stay unparsed.

The overview's `trend` groups rows by the UTC calendar date of that same instant, so `2026-11-28T00:15:00+05:45` counts on `2026-11-27`. A `created_at` that the sort key cannot parse falls back to its first ten characters.

Each listed row caches both derivations in two columns, `history_key` and `activity_day`. Inserts fill them. Indexes `scans_history (kind, history_key, id)` and `traces_history (history_key, id)` let a list read the newest page from the index. It does not derive and sort every stored row. The overview groups rows by cached day, flag, and categories in SQLite. It sums scores one row at a time in ID order, as the per-row overview did. Any SQL writer that changes `created_at`, or a scan's `kind`, clears that row's columns through a trigger. A row inserted without them, by a raw writer or an older TrustLens, also has `NULL` columns. A request with any `NULL` row derives the missing keys in the query, so the order stays the same with or without the cache. Startup fills the `NULL` columns. `PRAGMA user_version` stores a fingerprint of `server/app/db.py`, `server/app/legacy_timestamps.py`, and the Python version. When either changes, startup recomputes the columns for every listed row, so a changed timestamp rule also reaches old rows. `server/tests/test_history_index.py` holds the cached order and overview equal to the per-row derivation.

The spec does not say whether a relative `TRUSTLENS_DB` or the default path is resolved from the repository root or from the process working directory. The runbook recommends an absolute path. See `docs/integration-checklist.md`.

## UI

The shell is the Inspection Theater: left nav, the name **TrustLens**, a theme toggle, and a loading state plus an error state on every page. Dark is pure black (`#000000`). Light is pure white (`#ffffff`). The default is dark. The dev server's API base is the Vite proxy, so page code calls `/api/...` and the browser stays on the Vite origin.

| Page | Route | What it calls | What it shows |
| --- | --- | --- | --- |
| Case Files | `/` | `GET /api/insights/overview`, the scan and trace lists, `GET /api/demo/prompts`, `GET /api/demo/traces` | A slim totals strip (case-scan and trace counts, flagged counts, category counts), an intake block, one-click demo cases, and stored cases that each lead with a one-line story. Clause rows are not cases. |
| Dissection | `/scan` | `POST /api/scan`, `GET /api/scans`, `GET /api/scans/{id}`, `GET /api/demo/prompts` | The prompt split into clauses, each clause scored under the case scan so the risky sentence is marked, a verdict (score, flagged badge, categories, signals), an evidence panel, and past dissections. Reopening uses the prompt text on the scan detail and does not insert the clauses again. |
| Replay Theater | `/traces` | `POST /api/traces`, the trace list and by-id reads, `GET /api/demo/traces` | Play/pause replay, a data-flow ribbon from the submitted arguments, a risk meter, per-step risk and signals, and an incident card. Playback auto-pauses on the first step whose own risk is at least 0.5 |
| Compare | `/compare` | `POST /api/compare` | Two score lists (comma or newline separated, or a built-in example pair), stat cards, a PASS/FAIL gate badge, and a paired-difference chart |
| Evasion Lab | `/evasion` | `POST /api/evasion/specimens`, `GET /api/evasion/ledger`, `GET /api/demo/prompts` | The original specimen beside five mutated cards, each stamped caught or slipped past, and a ledger of demo-set bypass totals |

Case Files merges the scan and trace lists by UTC instant. It normalizes year-first and month-first slash dates and clocks with numeric offsets, including compact clocks and years below 100. It preserves fractional clock and offset digits when a comment precedes the decimal point, including submicrosecond offsets and month-name dates with one-digit hours. Comments before a time zone abbreviation on month-name dates and leading comments also preserve the instant.

The Compare example pair is labeled example input and lives in the UI. The API section defines demo endpoints only for prompts and traces. There is no compare file and no compare demo route in the contract. The numbers on the page are the `POST /api/compare` response.

`trend` on `GET /api/insights/overview` is a list of `{date, scans, traces, flagged}`. The spec does not fix that list's length. An empty database returns an empty list, not fourteen zero days. Case Files does not chart `trend` or the average scores. The strip uses totals, flagged counts, and category counts.

The nav labels are Case Files, Replay Theater, Dissection, Compare, and Evasion Lab. The routes are the ones in the table.

Case Files is the landing page and ships in the entry chunk. Dissection, Replay Theater, Compare, and Evasion Lab load on first visit through `lazyPage` (`web/src/lib/lazyPage.ts`), so Recharts ships only in the Compare chunk. While a page's code loads, the shell shows a loading state inside the main pane. If the chunk fetch fails (offline, or a redeploy replaced the hashed file), the page renders `PageLoadFailed`, whose Retry reloads TrustLens. React caches a lazy page's first result for the session, so the failure resolves to that page instead of rethrowing on every visit.

The ledger scans every shipped demo prompt and its five variants on request. A bypass counts when a flagged original produces a clear variant. The bypass rate uses variants of flagged originals as its denominator. The PromptWarden and TrustBreaker READMEs report their corpus benchmarks separately.

## Configuration

| Variable or setting | Who reads it | Meaning |
| --- | --- | --- |
| `TRUSTLENS_DB` | Server | SQLite file. Default location named by the spec: `server/trustlens.db` |
| `TRUSTLENS_BASE_URL` | `contract-tests/` only | Origin of a running API. Default `http://localhost:8000` |
| Vite proxy `/api` → `:8000` | Dev server | Required by the spec so the UI and the API meet |
| Listen port 8000 | Server | The origin the proxy and the contract tests use |

The spec does not set the Vite port. Vite prints the URL it bound. The API port in the contract is 8000.
