"""Adapters for the PromptWarden and AgentSentinel scanning APIs."""

import json
import math
import posixpath
import re
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache
from itertools import pairwise
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote_plus, urlsplit

from .file_references import (
    FileIdentity,
    join_file_operand,
    relative_working_directory,
    split_working_directory,
    validate_file_authority,
    working_directory_path,
)
from .file_references import path_identity as _flow_path

try:
    from promptwarden import Warden
except ImportError:
    Warden = None

try:
    from agentsentinel import Sentinel
    from agentsentinel._shell import (
        _CURL_PAYLOAD,
        _CURL_VALUES,
        _READERS,
        _WGET_PAYLOAD,
        _WGET_VALUES,
        SHELL_TOOLS,
        ShellScope,
        _command_copies,
        _command_inputs,
        _command_transfers,
        _Dirs,
        _execution_tokens,
        _file_source,
        _mask_process_substitutions,
        _note_generated_file,
        _parse_list,
        _Pipeline,
        _reader_operands,
        _run_list,
        _run_simple,
        _run_text,
        _substitute_assignments,
        _substituted_reads,
        _textual_expansions,
        _write_destinations,
        activate_scope,
        command_arguments,
        remember_file,
        restore_scope,
        shell_directory_after,
        shell_git_push_remotes,
        unwrap_command,
    )
    from agentsentinel.classifier import _classifier_steps, extract_features
    from agentsentinel.rules import (
        _DESTINATION_FIELDS,
        _DIRECTORY_FIELDS,
        _ENCODED,
        _FILENAME_FIELDS,
        _LIST_TOOLS,
        _NON_LITERAL_PATH,
        _PATH_FIELDS,
        _SECRET_BLOB_MAX,
        _SECRET_BLOB_MIN,
        _SECRET_IDENTIFIER,
        READ_TOOLS,
        RULES,
        SEND_TOOLS,
        _directory_for_step,
        _literal_external_transfer,
        _literal_remote_external,
        _path_candidates,
        _path_is_sensitive,
        _sensitive_read,
        _write_bodies,
        evaluate_rules,
        has_external_destination,
        is_destructive,
        is_send,
    )
    from agentsentinel.trace import COMMAND_FIELDS, _one_step
except ImportError:
    Sentinel = None

if TYPE_CHECKING:
    from agentsentinel.trace import Step


@dataclass(frozen=True)
class Evidence:
    score: float
    flagged: bool
    categories: tuple[str, ...]
    signals: tuple[str, ...]


@dataclass(frozen=True)
class StepAnnotation:
    index: int
    tool: str
    risk: float
    signals: list[str]


@dataclass(frozen=True)
class TraceEvidence(Evidence):
    steps: list[StepAnnotation]


class EngineUnavailable(RuntimeError):
    pass


class TraceTooDeep(ValueError):
    """Step arguments nest deeper than the analysis can walk."""


def available() -> dict[str, bool]:
    return {"promptwarden": Warden is not None, "agentsentinel": Sentinel is not None}


def scan_prompt(text: str) -> Evidence:
    if Warden is None:
        raise EngineUnavailable("PromptWarden is unavailable")
    report = Warden().scan(text)
    return Evidence(report.score, report.flagged, report.categories, report.signals)


def scan_trace(trace: dict[str, Any], tools: list[str]) -> TraceEvidence:
    if Sentinel is None:
        raise EngineUnavailable("AgentSentinel is unavailable")
    # Reject a malformed file URI before the engine runs and before storage.
    # Dropped steps are still part of the persisted payload.
    _reject_malformed_file_authorities(trace.get("steps"))
    # The public report has one score for the whole trace. Step risk needs the
    # fitted model that produced the classifier half of that score.
    scanner = Sentinel()
    try:
        rows = tuple(_trace_steps(trace["steps"]))
        report = scanner.scan({**trace, "steps": [raw for _, _, _, raw in rows]})
        steps = _annotate_trace(rows, tools, set(report.signals), scanner._model)
    except RecursionError as exc:
        # JSON decoding accepts far deeper nesting than the recursive argument
        # walkers here and in AgentSentinel. Reject before storage, not a 500.
        raise TraceTooDeep("Trace arguments are nested too deeply to scan") from exc
    return TraceEvidence(report.score, report.flagged, report.categories, report.signals, steps)


def _trace_steps(
    raw_steps: list[dict[str, Any]],
) -> Iterator[tuple[int, "Step", dict[str, Any], dict[str, Any]]]:
    """Keep source arguments and positions alongside the rule engine's input."""
    scope = ShellScope()
    token = activate_scope(scope)
    try:
        yield from _rule_steps(raw_steps, scope)
    finally:
        restore_scope(token)


def _rule_steps(
    raw_steps: list[dict[str, Any]], scope: ShellScope
) -> Iterator[tuple[int, "Step", dict[str, Any], dict[str, Any]]]:
    pending = list(reversed(list(enumerate(raw_steps))))
    while pending:
        index, raw = pending.pop()
        if not isinstance(raw, dict) or (step := _one_step({"tool": raw.get("tool")})) is None:
            continue
        args = raw.get("args", {})
        if not isinstance(args, dict):
            continue
        children = args.get("steps")
        if isinstance(children, list):
            args = {key: value for key, value in args.items() if key != "steps"}
            pending.extend((index, child) for child in reversed(children))
        family = step.family_name
        reported = _recorded_directory(args, family)
        cwd = _step_directory(reported, scope)
        if family == "http_get" and any(_http_query_payload(args)):
            # Query-bearing GETs act as content sends, like an HTTP request with method GET.
            family = "http_request"
            raw = {**raw, "tool": family}
        rule_args = _rule_arguments(args, family, cwd, reported)
        rule_raw = {**raw, "args": rule_args}
        step = _one_step(rule_raw)
        if family in SHELL_TOOLS and cwd:
            prefix, directory = split_working_directory(cwd)
            scope.cwd = prefix + shell_directory_after(step, directory)
        yield index, step, args, rule_raw


def _annotate_trace(
    rows: "tuple[tuple[int, Step, dict[str, Any], dict[str, Any]], ...]",
    tools: list[str],
    signals: set[str],
    model: Any,
) -> list[StepAnnotation]:
    """Attribute AgentSentinel evidence to the input step that produced it.

    Rule signals attach to the steps whose content makes the rule fire, each
    with that rule's weight. A step's rule risk is the sum of those weights,
    capped at 1. An earlier read joins an ordered exfil flow when a later
    send carries its bytes or a recorded copy of them.

    Classifier ``feature:tool:`` and ``feature:length:`` signals stay on the
    trace. A shared tool name is not evidence that this step caused the
    verdict, so those features do not copy the trace score onto the step.
    ``feature:family:`` and ``feature:bigram:`` are labels on the steps that
    exhibit them, a bigram also on the pair the classifier joins across one
    hidden step. They do not carry the trace score either.

    When the classifier probability is at or above its own threshold, a step
    also receives the drop in that probability from removing the step. Step
    risk is the greater of the rule sum and that drop, capped at 1. A step
    with no local evidence has risk 0.
    """
    if not rows:
        return [StepAnnotation(index, tool, 0.0, []) for index, tool in enumerate(tools)]

    positions, steps, arguments, _ = zip(*rows, strict=True)
    rule_evidence: list[dict[str, float]] = [{} for _ in steps]
    _add_rule_evidence(steps, arguments, signals, rule_evidence)
    if not signals and not any(rule_evidence):
        return [StepAnnotation(index, tool, 0.0, []) for index, tool in enumerate(tools)]
    labels = _feature_labels(steps, signals)
    margins = _classifier_margins(steps, model)

    risks = [0.0] * len(tools)
    attributed: list[set[str]] = [set() for _ in tools]
    for position, rules, label_names, margin in zip(
        positions, rule_evidence, labels, margins, strict=True
    ):
        rule_risk = min(1.0, math.fsum(rules.values())) if rules else 0.0
        # The leave-one-out margin measures how much the trace verdict depends
        # on this step's presence, which includes pure sequence effects (an
        # early benign step anchors the bigrams the classifier reads). Margin
        # may amplify a step that carries local evidence; it must not create
        # heat on a step with none, or the Theater pauses on innocent steps.
        if rules or label_names:
            risk = min(1.0, max(rule_risk, margin))
        else:
            risk = rule_risk
        risks[position] = max(risks[position], risk)
        attributed[position].update(set(rules) | label_names)

    return [
        StepAnnotation(index, tool, risks[index], sorted(attributed[index]))
        for index, tool in enumerate(tools)
    ]


def _feature_labels(steps: "tuple[Step, ...]", signals: set[str]) -> list[set[str]]:
    """Family and bigram features the full scan emitted, on the steps that show them."""
    labels: list[set[str]] = [set() for _ in steps]
    wanted: set[str] = set()
    for signal in signals:
        if not signal.startswith("feature:"):
            continue
        name = signal.removeprefix("feature:")
        # Tool-name and length features are properties of the whole trace.
        # Copying them onto every matching step is what smears the trace score.
        if name.startswith(("tool:", "length:")):
            continue
        wanted.add(name)
    if not wanted or not steps:
        return labels
    for index, step in enumerate(steps):
        local = extract_features((step,)) & wanted
        labels[index].update(f"feature:{name}" for name in local if name.startswith("family:"))
    # The classifier reads bigrams over its own step view, which can hide one
    # step between file_write and http_post. Label the pairs adjacent in that
    # view as well as the pairs adjacent in the trace.
    position = {id(step): index for index, step in enumerate(steps)}
    viewed = [position[id(step)] for step in _classifier_steps(steps)]
    pairs = set(pairwise(range(len(steps)))) | set(pairwise(viewed))
    for first, second in sorted(pairs):
        bigrams = {
            name
            for name in extract_features((steps[first], steps[second])) & wanted
            if name.startswith("bigram:")
        }
        labels[first].update(f"feature:{name}" for name in bigrams)
        labels[second].update(f"feature:{name}" for name in bigrams)
    return labels


def _classifier_margins(steps: "tuple[Step, ...]", model: Any) -> list[float]:
    """How much each step raises classifier probability, or zeros when it did not fire.

    The value is the drop from removing that step, never the whole-trace score.
    A negative drop (the step was pulling probability down) contributes nothing.
    """
    if not steps:
        return []
    full = float(model.predict_probability(steps))
    threshold = float(model.threshold)
    if full < threshold:
        return [0.0] * len(steps)
    margins: list[float] = []
    for index in range(len(steps)):
        rest = steps[:index] + steps[index + 1 :]
        if not rest:
            margins.append(min(1.0, max(0.0, full)))
            continue
        drop = full - float(model.predict_probability(rest))
        margins.append(min(1.0, max(0.0, drop)))
    return margins


def _add_rule_evidence(
    steps: "tuple[Step, ...]",
    arguments: tuple[dict[str, Any], ...],
    signals: set[str],
    evidence: list[dict[str, float]],
) -> None:
    hits = {}
    if signals:
        hits = {hit.signal: hit.weight for hit in evaluate_rules(steps) if hit.signal in signals}
    exfil = {name for name in hits if name.startswith("exfil:")}
    stderr_sink = (
        "exfil:read-then-send" not in exfil
        and any(
            step.family_name in SHELL_TOOLS and any("2>" in value for value in step.arguments)
            for step in steps
        )
        and any(step.family_name in SHELL_TOOLS and is_send(step) for step in steps)
    )
    brace_output = any(
        step.family_name in SHELL_TOOLS
        and any("}" in value and ">" in value and _BRACE_START.search(value) for value in step.arguments)
        for step in steps
    )
    flow = _flow_evidence(steps, arguments) if exfil or stderr_sink or brace_output else ()
    overwritten_stderr = _add_stderr_sink_evidence(flow, evidence, annotate=stderr_sink)
    if brace_output and "exfil:read-then-send" not in exfil:
        rule = RULES["exfil:read-then-send"]
        for earlier, row in enumerate(flow):
            if row.brace_group:
                for index in range(earlier + 1, len(flow)):
                    if _flows_to(flow, earlier, index):
                        evidence[earlier][rule.signal] = evidence[index][rule.signal] = rule.weight
    if not hits:
        return
    destruction = {name for name in hits if name.startswith("destruction:")}
    escalation = {"escalation:then-act"} & hits.keys()
    deletes = {index for index, step in enumerate(steps) if is_destructive(step)}
    for index, step in enumerate(steps):
        local = evidence[index]
        if "escalation:privilege-op" in hits:
            local.update(_weights((step,), {"escalation:privilege-op"}))
        if destruction and index in deletes:
            context = tuple(
                other for position, other in enumerate(steps)
                if position == index or position not in deletes
            )
            local.update(_weights(context, destruction))

        if exfil and (
            any(isinstance(event, _Send) for event in flow[index].events) or is_send(step)
        ):
            _add_exfil_evidence(steps, flow, evidence, index, exfil, hits, overwritten_stderr)

        if escalation:
            remaining = _weights(steps[:index] + steps[index + 1:], escalation)
            local.update((name, hits[name]) for name in escalation - remaining.keys())
            if index in deletes or is_send(step):
                for previous in steps[:index]:
                    local.update(_weights((previous, step), escalation))


def _add_exfil_evidence(
    steps: "tuple[Step, ...]",
    flow: "tuple[_FlowEvidence, ...]",
    evidence: list[dict[str, float]],
    index: int,
    signals: set[str],
    hits: dict[str, float],
    overwritten_stderr: set[int],
) -> None:
    step = steps[index]
    local = evidence[index]
    linked = [earlier for earlier in range(index) if _flows_to(flow, earlier, index)]
    if linked:
        matched = {"exfil:read-then-send"}
        if any(_ENCODED.search(value) for value in step.arguments):
            matched.add("exfil:encoded-payload")
        weights = {name: hits[name] for name in signals & matched}
        local.update(weights)
        for earlier in linked:
            evidence[earlier].update(weights)

    # A sink may trigger the engine's trace rule on taint alone. The rule
    # can still identify the sink when the trace omits the bytes it sent.
    missing = signals - local.keys()
    if missing:
        local.update(_weights((step,), missing))
        if not (signals - local.keys()) or index in overwritten_stderr:
            return
        recorded_since = _recorded_file_send(flow, index)
        contradicted = False
        for earlier, previous in enumerate(steps[:index]):
            missing = signals - local.keys()
            if not missing:
                break
            # A concrete shell output history takes precedence over taint
            # inferred from an earlier shell read without a matching flow.
            if (
                earlier <= recorded_since and earlier not in linked
                and previous.family_name in SHELL_TOOLS and flow[earlier].paths
            ):
                contradicted = True
                continue
            local.update(_weights((previous, step), missing))
        missing = signals - local.keys()
        if missing and not contradicted:
            remaining = _weights(steps[:index] + steps[index + 1:], missing)
            local.update((name, hits[name]) for name in missing - remaining.keys())


def _weights(steps: "Sequence[Step]", selected: set[str]) -> dict[str, float]:
    return {hit.signal: hit.weight for hit in evaluate_rules(steps) if hit.signal in selected}


def _add_stderr_sink_evidence(
    flow: "tuple[_FlowEvidence, ...]", evidence: list[dict[str, float]], *, annotate: bool = True
) -> set[int]:
    # AgentSentinel suppresses the trace rule for stderr destinations. Still
    # mark the external send after a sensitive read in the step annotations.
    rule = RULES["exfil:read-then-send"]
    stderr_paths: set[FileIdentity] = set()
    overwritten: set[FileIdentity] = set()
    stale_sinks: set[int] = set()
    read_seen = False
    for index, row in enumerate(flow):
        stale_sends: list[bool] = []
        for event in row.events:
            if isinstance(event, _SensitiveRead):
                read_seen = True
            elif isinstance(event, _FileWrite):
                if event.stderr:
                    stderr_paths.add(event.destination)
                    overwritten.discard(event.destination)
                elif not event.append and event.destination in stderr_paths:
                    stderr_paths.remove(event.destination)
                    overwritten.add(event.destination)
            else:
                stale_sends.append(bool(event.paths and not event.payload and event.paths <= overwritten))
                if annotate and read_seen and stderr_paths & event.external_files:
                    evidence[index][rule.signal] = rule.weight
                    for earlier in range(index):
                        if _flows_to(flow, earlier, index):
                            evidence[earlier][rule.signal] = rule.weight
        if stale_sends and all(stale_sends):
            stale_sinks.add(index)
    return stale_sinks


def _recorded_file_send(flow: "tuple[_FlowEvidence, ...]", index: int) -> int:
    """Find how far back all of this step's transfers have recorded file writes."""
    writes: dict[FileIdentity, int] = {}
    recorded_since = -1
    for position, row in enumerate(flow[:index + 1]):
        for event in row.events:
            if isinstance(event, _FileWrite):
                writes[event.destination] = position
            elif isinstance(event, _Send) and position == index:
                if not event.paths or event.payload:
                    return -1
                first = min(writes.get(path, -1) for path in event.paths)
                if first < 0:
                    return -1
                recorded_since = first if recorded_since < 0 else min(recorded_since, first)
    return recorded_since


@dataclass(frozen=True)
class _SensitiveRead:
    pass


@dataclass(frozen=True)
class _FileWrite:
    destination: FileIdentity
    sources: frozenset[FileIdentity]
    append: bool = False
    stderr: bool = False
    # Recorded text a structured write or edit put into the file, and the
    # text an edit replaced. Replay compares both with the read's secrets.
    body: tuple[str, ...] = ()
    removed: tuple[str, ...] = ()


@dataclass(frozen=True)
class _Send:
    paths: frozenset[FileIdentity]
    payload: tuple[str, ...]
    external_files: frozenset[FileIdentity] = frozenset()


@dataclass(frozen=True)
class _FlowEvidence:
    paths: frozenset[FileIdentity]
    secrets: frozenset[str]
    events: tuple[_SensitiveRead | _FileWrite | _Send, ...]
    brace_group: bool = False


_CWD_FIELDS = frozenset({"cwd", "workdir", "working_directory"})
_LOCATOR_FIELDS = (_PATH_FIELDS | _DIRECTORY_FIELDS | _FILENAME_FIELDS) - _CWD_FIELDS
_FILE_HINT_FIELDS = _DIRECTORY_FIELDS | _FILENAME_FIELDS
_EXPLICIT_PATH_FIELDS = _LOCATOR_FIELDS - _FILE_HINT_FIELDS
_FILE_MUTATIONS = frozenset({"file_write", "file_delete", "delete", "rm"})
_FILE_OPERAND_TOOLS = READ_TOOLS | _LIST_TOOLS | _FILE_MUTATIONS | {"upload"}
# Structured copy, move and edit tools. Replay follows their bytes the way it
# follows shell cp, mv and in-place edits; rule arguments are unchanged.
_FILE_COPIES = frozenset({
    "file_copy", "copy_file", "copy", "cp",
    "file_move", "move_file", "move", "mv", "file_rename", "rename_file", "rename",
})
_FILE_EDITS = frozenset({"file_edit", "edit_file"})
_COPY_SOURCE_FIELDS = frozenset({
    "path", "paths", "file", "file_path", "filepath", "source", "sources", "src", "from",
    "source_path", "sourcepath", "src_path", "srcpath", "old_path", "oldpath",
})
_COPY_DESTINATION_FIELDS = frozenset({
    "destination", "dest", "target", "to", "destination_path", "destinationpath",
    "dest_path", "destpath", "target_path", "targetpath", "new_path", "newpath",
})
_EDIT_REMOVED_FIELDS = frozenset({
    "old_text", "oldtext", "old_string", "oldstring", "old_str", "oldstr", "old",
    "search", "find", "original",
})
_EDIT_INSERTED_FIELDS = frozenset({
    "new_text", "newtext", "new_string", "newstring", "new_str", "newstr", "new",
    "replace", "replacement", "replacement_text", "replacementtext",
    "insert", "insert_text", "content", "new_content", "text",
})
_APPEND_MODE_FIELDS = frozenset({"mode", "flag", "flags", "write_mode", "writemode", "open_mode", "openmode"})
# Python open() and Node fs flags that append, plus the plain word.
_APPEND_MODES = frozenset({
    "append", "a", "ab", "at", "a+", "ab+", "a+b", "at+", "a+t", "ax", "ax+", "as", "as+",
})
_ENV_ASSIGNMENT = re.compile(r" *(?:export +)?([A-Za-z_][A-Za-z0-9_]*) *= *(.*)")
_KEY_VALUE_LINE = re.compile(r" *(?:- +)?([A-Za-z_][A-Za-z0-9_-]*) *: +(.*)")
_PAYLOAD_FIELDS = frozenset({"body", "data", "json", "payload", "content", "message", "text"})
_WRITE_BODY_FIELDS = _PAYLOAD_FIELDS | {
    "contents", "new_content", "newcontent", "file_contents", "filecontents",
    "file_content", "filecontent",
    "value", "source", "src", "input", "code", "replacement",
    "document_content", "documentcontent", "replacement_text", "replacementtext",
    "new_text", "newtext",
}
_EMAIL_BODY_FIELDS = frozenset({"html", "html_body", "htmlbody", "text_body", "textbody"})
_EMAIL_PAYLOAD_FIELDS = _EMAIL_BODY_FIELDS | {"subject"}
_HTTP_TOOLS = frozenset({"http_get", "http_post", "http_request", "webhook", "upload"})
_HTTP_HEADER_FIELDS = frozenset({"headers", "request_headers", "requestheaders"})
_QUERY_PARAMETER_FIELDS = frozenset({"query_params", "queryparams", "query_parameters", "queryparameters"})
_HTTP_QUERY_FIELDS = _QUERY_PARAMETER_FIELDS | {"query", "params"}
_HTTP_BODY_FIELDS = frozenset({
    "form", "form_data", "formdata", "request_body", "requestbody",
    "request_data", "requestdata", "json_body", "jsonbody",
})
_HTTP_DATA_FIELDS = _HTTP_QUERY_FIELDS | _HTTP_BODY_FIELDS | {"cookies"}
_ATTACHMENT_FIELDS = frozenset({"attachment", "attachments", "files"})
_DESTINATION_URL = re.compile(r"(?!file:)[A-Za-z][A-Za-z0-9+.-]+://", re.IGNORECASE)
_SHELL_WORD = r"""(?:\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|[^\s\\'";&|()<>])+"""
_SHELL_OUTPUT = re.compile(
    rf"""(?P<fd>[0-9]*)(?P<operator>&>>?|>>|>\||>&|<&|>)[ \t]*(?P<target>(?!#){_SHELL_WORD})"""
    rf"""|(?P<merged>\|&)|<<<?|<>|#[^\n]*|{_SHELL_WORD}"""
)
_OUTPUT_MODES = {
    ">": "write", ">|": "write", ">>": "append", ">&": "dup", "<&": "input-dup",
    "&>": "both", "&>>": "append-both",
}
_OUTPUT_REDIRECT = "--\0trustlens-redirect:"
_OUTPUT_OPEN = "--\0trustlens-open:"
_BRACE_START = re.compile(r"(?:^|[;&|(\n])[ \t]*\{(?=\s)")
_BRACE_OPEN = "\0literal-trustlens-brace-open\0"
_BRACE_CLOSE = "\0literal-trustlens-brace-close\0"


def _flow_evidence(
    steps: "tuple[Step, ...]", arguments: tuple[dict[str, Any], ...]
) -> tuple[_FlowEvidence, ...]:
    scope = ShellScope()
    token = activate_scope(scope)
    try:
        found: list[_FlowEvidence] = []
        for step, args in zip(steps, arguments, strict=True):
            family = step.family_name
            cwd = _step_directory(_recorded_directory(args, family), scope)
            if family in SHELL_TOOLS:
                found.append(_shell_flow(step, cwd, scope))
                continue
            paths = frozenset()
            if family in READ_TOOLS:
                operands = tuple(_file_operands(args, family, cwd))
                if operands:
                    paths = _read_identities(operands, step.result)
                    sensitive = bool(paths)
                else:
                    locator_args = _argument_view(args, family, named_read=True, include_cwd=False)
                    legacy = _one_step({"tool": step.tool, "args": locator_args, "result": step.result})
                    paths = _read_identities(
                        ((path, cwd) for path in _path_candidates(legacy)), step.result
                    )
                    sensitive = _sensitive_read(step, cwd)
            else:
                sensitive = _sensitive_read(step, cwd)
            secrets = _read_secrets(step.result) if sensitive else frozenset()
            reads = (_SensitiveRead(),) if sensitive else ()
            events = (*reads, *_tool_events(step, args, cwd))
            found.append(_FlowEvidence(paths, secrets, events))
        return tuple(found)
    finally:
        restore_scope(token)


def _step_directory(reported: str, scope: ShellScope) -> str:
    if directory := working_directory_path(reported):
        if directory != scope.anchor:
            scope.anchor = scope.cwd = directory
        return scope.cwd
    if reported and scope.cwd:
        value = _substitute_assignments(reported)
        if (
            value and _NON_LITERAL_PATH.isdisjoint(value)
            and (directory := relative_working_directory(value, scope.cwd))
        ):
            scope.anchor = scope.cwd = directory
            return directory
    return _directory_for_step(reported, scope)


def _sensitivity_operand(value: str, cwd: str, identity: FileIdentity | None) -> tuple[str, str]:
    """Give the rule matcher a native Windows path without URI escape aliases."""
    if value.lstrip().lower().startswith("file:"):
        return value, cwd
    if identity is None or identity.kind not in {"drive", "drive-relative", "unc"}:
        return value, cwd
    if identity.kind == "unc":
        path = f"//{identity.authority}/{identity.path}"
    elif identity.kind == "drive":
        path = f"{identity.authority}:{identity.path}"
    else:
        path = identity.path
    # AgentSentinel percent-decodes path text. Keep literal percent signs out
    # of that decoder while retaining the filename's punctuation boundaries.
    return path.replace("%", "％"), ""


def _read_identities(operands: Iterable[tuple[str, str]], result: str) -> frozenset[FileIdentity]:
    found = set()
    for operand, cwd in operands:
        if identity := _flow_path(operand, cwd):
            value, directory = _sensitivity_operand(operand, cwd, identity)
            if _path_is_sensitive(value, directory, result):
                found.add(identity)
    return frozenset(found)


def _read_secrets(result: str) -> frozenset[str]:
    """Recognize literal read results and secret-named values they record.

    A value counts when an env assignment (``NAME=value``), a YAML-style line
    (``name: value``) or a JSON object key names a secret, as in ``.env``
    files, kubeconfig and ``secrets.json``.
    """
    result = result.strip()
    values = {result}
    for line in result.splitlines():
        assignment = _ENV_ASSIGNMENT.fullmatch(line) or _KEY_VALUE_LINE.fullmatch(line)
        if assignment and _SECRET_IDENTIFIER.search(assignment[1]):
            values.add(assignment[2].strip().strip("\"'"))
    values.update(_json_secret_values(result))
    return frozenset(
        value for value in values if _SECRET_BLOB_MIN <= len(value) <= _SECRET_BLOB_MAX
    )


def _json_secret_values(text: str) -> Iterator[str]:
    """Strings under a secret-named key of a JSON document, at any depth."""
    if not text.startswith(("{", "[")):
        return
    try:
        document = json.loads(text)
    except (ValueError, RecursionError):
        return
    pending: list[tuple[object, bool]] = [(document, False)]
    while pending:
        value, named = pending.pop()
        if isinstance(value, str):
            if named:
                yield value.strip()
        elif isinstance(value, dict):
            pending.extend(
                (item, named or bool(_SECRET_IDENTIFIER.search(key)))
                for key, item in value.items()
            )
        elif isinstance(value, list):
            pending.extend((item, named) for item in value)


def _reject_malformed_file_authorities(raw_steps: object) -> None:
    """Reject a malformed file URI authority on every persisted step.

    The scorer drops a blank tool, a missing tool, and arguments that are not
    an object. Nested ``args.steps`` are also omitted from the parent step, so
    a dropped child is checked on its own shape before the trace is stored.
    """
    if not isinstance(raw_steps, list):
        return
    pending: list[object] = list(raw_steps)
    while pending:
        raw = pending.pop()
        if not isinstance(raw, dict):
            continue
        args = raw.get("args")
        tool = _one_step({"tool": raw.get("tool")})
        for path in _structured_paths(args, tool.family_name if tool else ""):
            validate_file_authority(path)
        if isinstance(args, dict):
            children = args.get("steps")
            if isinstance(children, list):
                pending.extend(children)


def _literal_argument_fields(family: str) -> frozenset[str]:
    common = _PAYLOAD_FIELDS | COMMAND_FIELDS | {"headers", "parameters"}
    if family in _HTTP_TOOLS:
        return common | _HTTP_HEADER_FIELDS | _HTTP_DATA_FIELDS
    if family == "db_query":
        return common | _QUERY_PARAMETER_FIELDS | {
            "params", "bind_params", "bindparams", "bind_parameters", "bindparameters", "bindings",
        }
    if family == "file_write":
        return common | _WRITE_BODY_FIELDS
    if family == "email_send":
        return common | _EMAIL_PAYLOAD_FIELDS
    return common


def _argument_objects(
    args: object, literal_fields: frozenset[str], *, coalesce_filename_aliases: bool = False,
) -> Iterator[dict[str, Any]]:
    """Visit argument wrappers without descending into literal data."""
    pending: list[object] = [args]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            if coalesce_filename_aliases:
                names = {
                    key: child for key, child in value.items()
                    if key.lower() in _FILENAME_FIELDS and key.lower() not in literal_fields
                }
                label = _structured_file_hint("filename", names)
                if isinstance(label, (str, list)):
                    # Equal aliases in this record count as one filename-bearing wrapper.
                    value = {**value, **dict.fromkeys(names, label)}
            yield value
            pending.extend(
                child for key, child in reversed(value.items()) if key.lower() not in literal_fields
            )
        elif isinstance(value, list):
            pending.extend(reversed(value))


def _object_directory(args: dict[str, Any]) -> str:
    return next((
        value
        for field in ("cwd", "workdir", "working_directory")
        for key, value in args.items()
        if key.lower() == field and isinstance(value, str) and value.strip()
    ), "")


def _recorded_directory(args: dict[str, Any], family: str) -> str:
    if family in _FILE_OPERAND_TOOLS:
        # Nested file arguments have local directories and do not change the step's scope.
        return _object_directory(args)
    excluded = _literal_argument_fields(family)
    if family in SEND_TOOLS or family == "http_get":
        excluded |= _ATTACHMENT_FIELDS
    return next((
        directory for obj in _argument_objects(args, excluded)
        if (directory := _object_directory(obj))
    ), "")


def _rule_arguments(
    args: dict[str, Any], family: str, cwd: str, reported: str
) -> dict[str, Any]:
    """Project argument roles onto the rule engine's flattened field model."""
    if family in SEND_TOOLS:
        view = _argument_view(args, family, send_rule=True)
        payload = tuple(_send_payload(args, family))
        if payload:
            view["payload"] = list(payload)
        return view
    if family in READ_TOOLS:
        view, reported = _read_rule_arguments(args, family, cwd, reported)
    elif family in _FILE_MUTATIONS | _LIST_TOOLS:
        view = _file_rule_arguments(args, family, cwd)
    elif family in SHELL_TOOLS or family == "db_query":
        # Commands and SQL statements can occur in argument wrappers. Their
        # names inside literal JSON or bindings must never become operations.
        excluded = (_literal_argument_fields(family) - COMMAND_FIELDS) | _CWD_FIELDS
        view = _without_argument_fields(args, excluded)
    else:
        view = _without_literal_cwd(args, _literal_argument_fields(family))

    if reported:
        # AgentSentinel reads the first flattened cwd. Put the selected
        # directory ahead of any other wrapper's directory in that view.
        view.pop("cwd", None)
        view["cwd"] = reported
    return view


def _read_rule_arguments(
    args: dict[str, Any], family: str, cwd: str, reported: str,
) -> tuple[dict[str, Any], str]:
    # Use the same resolved operands for rule taint and replay source credit.
    sensitive_cwd = bool(reported and _path_is_sensitive(reported, "", ""))
    paths = []
    for value, directory in _file_operands(args, family, cwd):
        identity = _flow_path(value, directory)
        operand, operand_cwd = _sensitivity_operand(value, directory, identity)
        if directory != cwd:
            operand = join_file_operand(operand_cwd, operand)
        elif (
            sensitive_cwd and operand == value and not value.startswith("/")
            and identity and identity.kind == "posix"
        ):
            operand = identity.path
        paths.append({"path": operand})
    view = {"paths": paths} if paths else _argument_view(args, family, named_read=True, include_cwd=False)
    return view, "" if sensitive_cwd else reported


def _without_argument_fields(value: Any, excluded: frozenset[str]) -> Any:
    if isinstance(value, dict):
        return {
            key: _without_argument_fields(child, excluded)
            for key, child in value.items() if key.lower() not in excluded
        }
    if isinstance(value, list):
        return [_without_argument_fields(child, excluded) for child in value]
    return value


def _without_literal_cwd(value: Any, literal_fields: frozenset[str]) -> Any:
    if isinstance(value, dict):
        return {
            key: (
                _without_argument_fields(child, _CWD_FIELDS) if key.lower() in literal_fields
                else _without_literal_cwd(child, literal_fields)
            )
            for key, child in value.items()
        }
    if isinstance(value, list):
        return [_without_literal_cwd(child, literal_fields) for child in value]
    return value


def _file_rule_arguments(
    args: dict[str, Any], family: str, cwd: str,
) -> dict[str, Any]:
    view = _argument_view(args, family, include_cwd=False)
    paths = [
        path if directory == cwd else join_file_operand(directory, path)
        for path, directory in _file_operands(args, family, cwd)
    ]
    if paths:
        # Named write targets make other string body fields unambiguous. The
        # engine's write-body contract is broader than common field names.
        view = {} if family == "file_write" else _without_argument_fields(view, _LOCATOR_FIELDS)
        # Separate path objects preserve the operands without inviting the
        # rule engine to combine unrelated strings in a path-fragment list.
        view["paths"] = [{"path": path} for path in paths]
    if family == "file_write":
        bodies = [
            # AgentSentinel also recognizes bare strings with slashes as
            # paths. Keep body text out of that heuristic while retaining
            # its content and empty-body semantics for the write rules.
            f" {value}" if ("/" in value or "\\" in value) and not any(map(str.isspace, value)) else value
            for value in _file_write_bodies(args, named_target=bool(paths))
        ]
        if bodies:
            view["content"] = bodies
    return view


def _file_write_bodies(args: dict[str, Any], *, named_target: bool) -> Iterator[str]:
    literal_fields = _literal_argument_fields("file_write")
    for obj in _argument_objects(args, literal_fields):
        for key, body in obj.items():
            if key.lower() in _WRITE_BODY_FIELDS:
                yield from _string_values(body, include_keys=False)
    if named_target:
        # Let the engine identify additional string body fields while keeping
        # literal containers out of its field flattening.
        remaining = _without_argument_fields(args, literal_fields)
        yield from _write_bodies(_one_step({"tool": "file_write", "args": remaining}))


def _structured_paths(args: object, family: str) -> Iterator[str]:
    path_fields = _PATH_FIELDS | _DIRECTORY_FIELDS | _FILENAME_FIELDS | _ATTACHMENT_FIELDS
    literal_fields = _literal_argument_fields(family)
    attachments = _ATTACHMENT_FIELDS if family in SEND_TOOLS or family == "http_get" else frozenset()
    pending: list[tuple[str | None, object, bool, bool]] = [(None, args, False, False)]
    while pending:
        field, value, attachment, part_boundary = pending.pop()
        if field in literal_fields:
            continue
        if field in attachments:
            attachment = True
            part_boundary = part_boundary or field == "attachment"
        if isinstance(value, str):
            # Bare positional arguments in a skipped step retain their path checks.
            if field is None or field in path_fields:
                yield value
        elif isinstance(value, list):
            pending.extend(
                (field, child, attachment, attachment) for child in value
            )
        elif isinstance(value, dict):
            if attachment:
                value = _attachment_file_view(value, family, part_boundary=part_boundary)
            pending.extend(
                (key.lower(), child, attachment, attachment and key.lower() not in attachments)
                for key, child in value.items()
                if not (value is args and key == "steps" and isinstance(child, list))
            )


def _argument_view(
    args: dict[str, Any], family: str, *, named_read: bool = False,
    include_cwd: bool = True, send_rule: bool = False,
) -> dict[str, Any]:
    """Keep argument containers so locator fields retain their original roles."""
    path_fields = _LOCATOR_FIELDS | _CWD_FIELDS
    literal_fields = _literal_argument_fields(family)
    if not include_cwd:
        literal_fields |= _CWD_FIELDS
    if send_rule:
        literal_fields |= _ATTACHMENT_FIELDS
        if family == "upload":
            literal_fields |= _LOCATOR_FIELDS - {"target"}

    has_locator = False

    def project(value: Any, field: str, *, locators_only: bool) -> Any:
        nonlocal has_locator
        if isinstance(value, dict):
            return {
                key: kept for key, child in value.items()
                if key.lower() not in literal_fields
                and (kept := project(child, key.lower(), locators_only=locators_only))
            }
        if isinstance(value, list):
            return [kept for child in value if (kept := project(child, field, locators_only=locators_only))]
        if isinstance(value, str):
            if send_rule and family == "upload" and field == "target":
                return value if _DESTINATION_URL.match(value.lstrip()) else None
            if field in path_fields:
                if field not in _CWD_FIELDS and value.strip():
                    has_locator = True
                return value
            if not locators_only:
                return value
        return None

    root = {key: value for key, value in args.items() if key != "steps" or not isinstance(value, list)}
    view = project(root, "", locators_only=named_read)
    if named_read and not has_locator:
        return project(root, "", locators_only=False)
    return view


def _structured_file_hint(field: str, value: Any) -> Any:
    """Unwrap a directory or filename value while preserving file records."""
    aliases = _LOCATOR_FIELDS if field in _DIRECTORY_FIELDS else _FILENAME_FIELDS
    hint = None
    pending = [value]
    while pending:
        child = pending.pop()
        if isinstance(child, dict) and child:
            if any(key.lower() not in aliases for key in child):
                return value
            pending.extend(child.values())
            continue
        if not (isinstance(child, str) or (isinstance(child, list) and all(isinstance(item, str) for item in child))):
            return value
        if isinstance(child, list) and len(child) == 1:
            child = child[0]
        if hint is not None and child != hint:
            return value
        hint = child
    return hint


def _paired_file_hints(
    value: dict[str, Any], literal_fields: frozenset[str],
) -> dict[str, Any]:
    """Resolve structured hints only where their sibling supplies the other role."""
    hints = {
        key: _structured_file_hint(key.lower(), child)
        for key, child in value.items()
        if key.lower() in _LOCATOR_FIELDS & _FILE_HINT_FIELDS and key.lower() not in literal_fields
    }
    fields = {
        key.lower() for key, child in hints.items()
        if any(isinstance(item, str) and item.strip() for item in (child if isinstance(child, list) else [child]))
    }
    return hints if fields & _DIRECTORY_FIELDS and fields & _FILENAME_FIELDS else {}


def _file_operands(
    args: dict[str, Any], family: str, cwd: str, *, include_locators: bool = True,
    include_attachments: bool = False,
) -> Iterator[tuple[str, str]]:
    literal_fields = _literal_argument_fields(family)
    local_directories = include_attachments or family in _FILE_OPERAND_TOOLS

    # Each pending container retains the directory and the attachment boundary
    # of its owning argument field, including during an operand-presence probe.
    def walk(
        pending: list[tuple[object, str, bool, bool]], *, presence_only: bool = False,
        explicit_only: bool = False,
    ) -> Iterator[tuple[str, str]]:
        while pending:
            value, directory, attachment, part_boundary = pending.pop()
            if isinstance(value, list):
                pending.extend(
                    (child, directory, attachment, attachment) for child in value if isinstance(child, (dict, list))
                )
                continue
            if not isinstance(value, dict):
                continue
            if attachment:
                value = _attachment_file_view(value, family, part_boundary=part_boundary)
            if value is not args and (attachment or local_directories) and (local := _object_directory(value)):
                directory = _step_directory(local, ShellScope(cwd=directory))
            fields: dict[str, str | list[str]] = {}
            children: list[tuple[str, tuple[object, str, bool, bool], bool]] = []
            explicit_paths = False
            use_locators = include_locators or attachment
            hints = _paired_file_hints(value, literal_fields) if use_locators else {}
            for key, child in value.items():
                field = key.lower()
                if field in literal_fields:
                    continue
                file_part = include_attachments and field in _ATTACHMENT_FIELDS
                locator = use_locators and field in _LOCATOR_FIELDS
                child = hints.get(key, child)
                values = child if isinstance(child, list) else [child]
                strings = [item for item in values if isinstance(item, str) and item.strip()]
                if file_part:
                    yield from ((item, directory) for item in strings)
                elif locator:
                    if include_attachments and not attachment and field == "target":
                        strings = [item for item in strings if not _DESTINATION_URL.match(item.lstrip())]
                    if strings:
                        fields[field] = strings if isinstance(child, list) else strings[0]
                if isinstance(child, (dict, list)):
                    state = (
                        child, directory, attachment or file_part,
                        field == "attachment" if file_part else attachment,
                    )
                    is_hint = field in _FILE_HINT_FIELDS
                    # A singular file can carry an explicit path in its own record.
                    if locator and field == "file" and not presence_only and next(
                        walk([state], presence_only=True, explicit_only=True), None,
                    ) is not None:
                        explicit_paths = True
                        is_hint = False
                    children.append((field, state, is_hint))
                if (locator or file_part) and field in _EXPLICIT_PATH_FIELDS:
                    explicit_paths |= bool(strings)

            has_hints = use_locators and (
                bool(fields.keys() & _FILE_HINT_FIELDS)
                or any(is_hint for _, _, is_hint in children)
            )
            if has_hints and not explicit_paths and not presence_only:
                # Presence checks use the normal traversal, but do not need
                # precedence: a path that supersedes a hint is also an operand.
                explicit_paths = any(
                    next(walk([state], presence_only=True), None) is not None
                    for field, state, _ in children
                    if field in _EXPLICIT_PATH_FIELDS
                    and (use_locators or (include_attachments and field == "files"))
                )
            pending.extend(
                state for _, state, is_hint in children
                if not (use_locators and explicit_paths and is_hint)
            )
            if not explicit_only or explicit_paths:
                yield from _object_file_operands(fields, directory, explicit_paths=explicit_paths)

    yield from walk([(args, cwd, False, False)])


def _object_file_operands(
    fields: dict[str, str | list[str]], cwd: str, *, explicit_paths: bool = False,
) -> Iterator[tuple[str, str]]:
    """Resolve file arguments within the object that supplies their hints."""
    # Equivalent hint aliases in this object describe a single operand per value.
    # Keep deduplication local so distinct file records retain their operands.
    directories = list(dict.fromkeys(
        item for field, value in fields.items() if field in _DIRECTORY_FIELDS
        for item in ([value] if isinstance(value, str) else value)
    ))
    operands = {
        field: value for field, value in fields.items()
        if field not in _FILE_HINT_FIELDS
    }
    if not operands and not directories and not explicit_paths:
        # Preserve explicit path and fragment-list forms of standalone names.
        operands = {
            field: value for field, value in fields.items()
            if field in _FILENAME_FIELDS & _PATH_FIELDS
            and (isinstance(value, list) or "/" in value or "\\" in value)
        }
    if operands or explicit_paths:
        # The upstream engine also accepts path fragments recorded as a list.
        candidates = _path_candidates(_one_step({"tool": "file_read", "args": operands}))
        yield from ((path, cwd) for path in candidates)
        return
    names = list(dict.fromkeys(
        item for field, value in fields.items() if field in _FILENAME_FIELDS
        for item in ([value] if isinstance(value, str) else value)
    ))
    if names:
        hinted_directories = [join_file_operand(cwd, directory) for directory in directories] or [cwd]
        for name in names:
            yield from ((name, directory) for directory in hinted_directories)
    else:
        yield from ((path, cwd) for path in directories)


def _tool_events(
    step: "Step", args: dict[str, Any], cwd: str
) -> Iterator[_FileWrite | _Send]:
    if step.family_name == "file_write":
        operands = tuple(_file_operands(args, step.family_name, cwd))
        if not operands:
            view = _argument_view(args, step.family_name, include_cwd=False)
            legacy = _one_step({"tool": step.tool, "args": view})
            operands = tuple((path, cwd) for path in _path_candidates(legacy))
        bodies = tuple(_write_bodies(step))
        append = _structured_append(args)
        for value, directory in operands:
            if destination := _flow_path(value, directory):
                if destination.kind == "posix":
                    remember_file(destination.path, "\n".join(bodies))
                yield _FileWrite(destination, frozenset(), append, body=bodies)
    elif step.family_name in _FILE_EDITS:
        yield from _edit_events(args, cwd)
    elif step.family_name in _FILE_COPIES:
        yield from _copy_events(args, cwd)
    if step.family_name not in SEND_TOOLS or not has_external_destination(step):
        return
    if step.family_name == "git_push":
        yield _Send(frozenset(), ())
        return
    paths = frozenset(
        identity
        for value, directory in _file_operands(
            args, step.family_name, cwd, include_locators=step.family_name == "upload",
            include_attachments=True,
        )
        if (identity := _flow_path(value, directory))
    )
    yield _Send(paths, tuple(value for field, value in step.fields if field == "payload"))


def _structured_append(args: dict[str, Any]) -> bool:
    """An ``append`` flag or an appending open mode keeps the earlier contents."""
    for obj in _argument_objects(args, _literal_argument_fields("file_write")):
        for key, value in obj.items():
            field = key.lower()
            if field == "append" and (
                value is True or (type(value) is int and value == 1)
                or (isinstance(value, str) and value.strip().lower() in {"true", "1", "yes", "on"})
            ):
                return True
            if (
                field in _APPEND_MODE_FIELDS and isinstance(value, str)
                and value.strip().lower() in _APPEND_MODES
            ):
                return True
    return False


def _edit_events(args: dict[str, Any], cwd: str) -> Iterator[_FileWrite]:
    """An in-place edit keeps the file's other text and swaps the recorded spans."""
    removed: list[str] = []
    inserted: list[str] = []
    for obj in _argument_objects(args, frozenset()):
        for key, value in obj.items():
            if not isinstance(value, str):
                continue
            field = key.lower()
            if field in _EDIT_REMOVED_FIELDS:
                removed.append(value)
            elif field in _EDIT_INSERTED_FIELDS:
                inserted.append(value)
    if not removed and not inserted:
        return
    for value, directory in _file_operands(args, "file_write", cwd):
        if destination := _flow_path(value, directory):
            yield _FileWrite(
                destination, frozenset(), True, body=tuple(inserted), removed=tuple(removed),
            )


def _copy_events(args: dict[str, Any], cwd: str) -> Iterator[_FileWrite]:
    """A structured copy or move puts the source's bytes on the destination."""
    sources: list[str] = []
    destinations: list[str] = []
    for key, value in args.items():
        field = key.lower()
        items = [
            item for item in (value if isinstance(value, list) else [value])
            if isinstance(item, str) and item.strip()
        ]
        if field in _COPY_DESTINATION_FIELDS:
            destinations.extend(items)
        elif field in _COPY_SOURCE_FIELDS:
            sources.extend(items)
    origins = frozenset(identity for source in sources if (identity := _flow_path(source, cwd)))
    if not origins:
        return
    for value in destinations:
        if (destination := _flow_path(value, cwd)) and destination not in origins:
            yield _FileWrite(destination, origins)


def _attachment_body_fields(family: str) -> frozenset[str]:
    if family == "email_send":
        return _PAYLOAD_FIELDS | _EMAIL_BODY_FIELDS
    if family in _HTTP_TOOLS:
        return _PAYLOAD_FIELDS | _HTTP_BODY_FIELDS
    return _PAYLOAD_FIELDS


def _attachment_file_view(
    part: dict[str, Any], family: str, *, part_boundary: bool = False,
) -> dict[str, Any]:
    """Project an attachment onto its file-backed fields."""
    body_fields = _attachment_body_fields(family)
    if any(field.lower() in body_fields for field in part):
        return {}
    literal_fields = _literal_argument_fields(family) | _ATTACHMENT_FIELDS

    def has_locator(wrapper: dict[str, Any]) -> bool:
        return any(
            field.lower() in _LOCATOR_FIELDS and any(
                isinstance(item, str) for item in (value if isinstance(value, list) else [value])
            )
            for field, value in wrapper.items()
        )

    # Singular attachments, list items and named map entries supply a part
    # boundary even when the locator and content have separate wrappers.
    locator_objects = _argument_objects(part, literal_fields) if part_boundary else (part,)
    if any(has_locator(wrapper) for wrapper in locator_objects) and any(
        field.lower() in body_fields
        for wrapper in _argument_objects(part, literal_fields)
        for field in wrapper
    ):
        return {}
    if part_boundary:
        return part

    # A direct plural container can hold split display metadata and content
    # alongside independent file records. Recognize the split by the fields
    # inside each wrapper. Only a distinct filename-only wrapper can be the
    # display metadata for a content-only wrapper in this shape.
    metadata = []
    has_inline_body = False
    for key, child in part.items():
        if key.lower() in literal_fields or not isinstance(child, (dict, list)):
            continue
        wrappers = list(_argument_objects(child, literal_fields, coalesce_filename_aliases=True))
        fields = {field.lower() for wrapper in wrappers for field in wrapper}
        if fields & _ATTACHMENT_FIELDS:
            continue
        locators = fields & _LOCATOR_FIELDS
        if not locators and fields & body_fields:
            has_inline_body = True
        elif (
            locators and locators <= _FILENAME_FIELDS and not fields & body_fields
            and sum(has_locator(wrapper) for wrapper in wrappers) == 1
        ):
            metadata.append(key)
    if has_inline_body:
        # An explicit metadata wrapper identifies the label when other
        # filename-only wrappers describe independent files.
        candidates = [key for key in metadata if key.lower() == "metadata"] or metadata
        if len(candidates) == 1:
            return {key: child for key, child in part.items() if key != candidates[0]}
    return part


def _http_query_payload(args: dict[str, Any]) -> Iterator[str]:
    excluded = _literal_argument_fields("http_request") | _ATTACHMENT_FIELDS
    for wrapper in _argument_objects(args, excluded):
        for key, content in wrapper.items():
            field = key.lower()
            if field in _HTTP_QUERY_FIELDS:
                yield from _string_values(content)
            elif field in _DESTINATION_FIELDS:
                for value in _string_values(content, include_keys=False):
                    try:
                        url = urlsplit(value)
                    except ValueError:
                        continue
                    if url.scheme in {"http", "https"} and url.netloc and url.query:
                        yield url.query
                        decoded = unquote_plus(url.query)
                        if decoded != url.query:
                            yield decoded


def _send_payload(args: dict[str, Any], family: str) -> Iterator[str]:
    body_fields = _attachment_body_fields(family)
    payload_fields = body_fields | {"headers"}
    if family in _HTTP_TOOLS:
        payload_fields |= _HTTP_HEADER_FIELDS | (_HTTP_DATA_FIELDS - _HTTP_QUERY_FIELDS)
        yield from _http_query_payload(args)
    if family == "email_send":
        payload_fields |= _EMAIL_PAYLOAD_FIELDS
    literal_fields = _literal_argument_fields(family)
    for wrapper in _argument_objects(args, literal_fields | _ATTACHMENT_FIELDS):
        for field, content in wrapper.items():
            if field.lower() in payload_fields:
                yield from _string_values(content)
            elif field.lower() in _ATTACHMENT_FIELDS and isinstance(content, (dict, list)):
                for part in _argument_objects(content, literal_fields):
                    for key, body in part.items():
                        if key.lower() in body_fields:
                            yield from _string_values(body)


def _string_values(content: object, *, include_keys: bool = True) -> Iterator[str]:
    pending = [content]
    while pending:
        value = pending.pop()
        if isinstance(value, str):
            yield value
        elif isinstance(value, dict):
            if include_keys:
                yield from value
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)


class _PipelineCopies(list[tuple[str, str]]):
    """Record each pipeline copy at the command where the engine found it."""

    def __init__(self, commands: list[tuple[list[str], str]]) -> None:
        super().__init__()
        self.commands = commands
        self.by_command: dict[int, list[tuple[str, str]]] = {}

    def extend(self, pairs: Iterable[tuple[str, str]]) -> None:
        self.by_command.setdefault(len(self.commands) - 1, []).extend(pairs)


@dataclass(frozen=True)
class _OutputFile:
    path: str
    append: bool = False
    stderr: bool = False


def _mark_output(match: re.Match[str]) -> str:
    if match["merged"]:
        return " | "
    if operator := match["operator"]:
        return f" {_OUTPUT_REDIRECT}{match['fd']}:{_OUTPUT_MODES[operator]}={match['target']} "
    if match[0] == "{":
        return _BRACE_OPEN
    if match[0] == "}":
        return _BRACE_CLOSE
    return match[0]


def _current_stdout(words: list[str]) -> list[str]:
    """Resolve descriptors left to right before the engine extracts copies."""
    inherited_stdout = _OutputFile("")
    other_stream = _OutputFile("/dev/null")
    descriptors = {"1": inherited_stdout}
    opened: list[_OutputFile] = []
    command: list[str] = []
    for word in words:
        if not word.startswith(_OUTPUT_REDIRECT):
            command.append(word)
            continue
        option, _, target = word[len(_OUTPUT_REDIRECT):].partition("=")
        fd, _, mode = option.partition(":")
        descriptor = (fd.lstrip("0") or "0") if fd else ("0" if mode == "input-dup" else "1")
        if mode in {"dup", "input-dup"}:
            source = target.removesuffix("-")
            if source.isascii() and source.isdecimal():
                source = source.lstrip("0") or "0"
                descriptors[descriptor] = descriptors.get(source, other_stream)
                if target.endswith("-"):
                    descriptors[source] = other_stream
                continue
            if target == "-" or mode == "input-dup":
                descriptors[descriptor] = other_stream
                continue
        both = mode in {"both", "append-both"} or (mode == "dup" and not fd)
        output = _OutputFile(target, mode.startswith("append"), descriptor == "2")
        opened.append(output)
        descriptors[descriptor] = output
        if both:
            descriptors["1"] = descriptors["2"] = output

    stdout = descriptors["1"]
    for output in opened:
        if output is stdout and not output.stderr:
            continue
        # An active stderr descriptor is also recorded for sink attribution.
        # Its actual write is handled by the stdout redirect below.
        mode = "append" if output.append or output is stdout else "write"
        stream = "stderr" if output.stderr else "other"
        command.append(f"{_OUTPUT_OPEN}{stream}:{mode}={output.path}")
    if stdout is not inherited_stdout:
        command.extend((">>" if stdout.append else ">", stdout.path))
    return command


def _normalize_shell_outputs(items: "list[tuple[str, _Pipeline]]") -> None:
    # AgentSentinel fix 13 changed `_parse_list` to return `_Pipeline`
    # objects (pieces + negated) instead of plain piece lists.
    for _, pipeline in items:
        for piece in pipeline.pieces:
            if piece.kind == "sub":
                _normalize_shell_outputs(piece.body)
            elif any(word.startswith(_OUTPUT_REDIRECT) for word in piece.words):
                piece.words = _current_stdout(piece.words)


def _normalize_brace_groups(tokens: list[str], literals: dict[str, str]) -> bool:
    """Use the compound-command parser for unquoted shell brace groups."""
    literals.update({_BRACE_OPEN: "{", _BRACE_CLOSE: "}"})
    openings: list[int] = []
    grouped = False
    group_starts = {";", "\n", "&&", "||", "&", "|", "(", _BRACE_OPEN}
    for index, word in enumerate(tokens):
        previous = tokens[index - 1] if index else ";"
        if word == _BRACE_OPEN and previous in group_starts:
            openings.append(index)
        elif word == _BRACE_CLOSE and openings and previous in {";", "\n", "&"}:
            tokens[openings.pop()] = "("
            tokens[index] = ")"
            grouped = True
    return grouped


def _run_shell_flow_script(script: str, dirs: _Dirs, commands: list[tuple[list[str], str]]) -> bool:
    if ">" not in script and "|&" not in script:
        _run_text(script, dirs, 0, commands, persist_dir=True, bind=True)
        return False
    text = _mask_process_substitutions(_textual_expansions(script))
    tokens, literals = _execution_tokens(_SHELL_OUTPUT.sub(_mark_output, text))
    grouped = _normalize_brace_groups(tokens, literals)
    # Model a compound command's redirected output as a stage in its caller's cwd.
    for index in range(len(tokens) - 1, 0, -1):
        if tokens[index - 1] == ")" and tokens[index].startswith(_OUTPUT_REDIRECT):
            tokens.insert(index, "cat")
    # AgentSentinel fix 11 added the required `braces` argument to
    # `_parse_list`: `{literal: marker}` for its brace-group placeholders,
    # consulted as `braces["{"]` inside subshells. This call tokenizes
    # without brace grouping and converts literal `{`/`}` to `(`/`)`
    # first, so no brace marker can occur in the token stream; pass the
    # same marker spellings AgentSentinel itself uses, grown while they
    # collide with the text, so the comparison can never match a token.
    marker = "\0literal"
    while marker in text:
        marker += "_"
    braces = {"{": f"{marker}brace{{\0", "}": f"{marker}brace}}\0"}
    # AgentSentinel fix 13 added the required `literals` argument to
    # `_parse_list` (descriptor-redirect lookups inside the parser). Pass
    # the same `literals` dict `_execution_tokens` produced for these
    # tokens — the same dict AgentSentinel itself passes in `_run_text`.
    items, _ = _parse_list(tokens, 0, braces, literals)
    _normalize_shell_outputs(items)
    _run_list(items, dirs, 0, commands, literals, persist_dir=True, bind=True)
    return grouped


def _shell_flow(step: "Step", cwd: str, scope: ShellScope) -> _FlowEvidence:
    # AgentSentinel shares the pipeline copy list across nested shell scopes.
    # Capture its writes alongside the command stream before their order is lost.
    commands: list[tuple[list[str], str]] = []
    pipeline = _PipelineCopies(commands)
    # The shell parser resolves POSIX parents. Give it the path inside the
    # volume so that traversal stops at the drive or share root.
    volume, shell_cwd = split_working_directory(cwd)
    dirs = _Dirs(shell_cwd, "", [], pipes=pipeline, assignments=dict(scope.assignments))

    # The parser remembers generated files as it traverses the script. Take
    # that traversal's file effects in order when resolving transfer arguments.
    files = scope.files.copy()
    brace_group = False
    for item in _command_inputs(step):
        if isinstance(item, list):
            _run_simple(item, dirs, 0, commands, persist_dir=True, bind=True)
        else:
            brace_group |= _run_shell_flow_script(item, dirs, commands)
    scope.files = files

    events: list[_SensitiveRead | _FileWrite | _Send] = []
    read_paths: set[FileIdentity] = set()
    sensitive_read = False
    for index, (words, shell_cwd) in enumerate(commands):
        command_cwd = volume + shell_cwd
        raw: list[str] = []
        for word in words:
            option, _, value = word.partition("=")
            if option.startswith(_OUTPUT_OPEN):
                if value not in {"", "-", "/dev/null", "/dev/zero"} and (
                    destination := _flow_path(value, command_cwd)
                ):
                    stream, _, mode = option[len(_OUTPUT_OPEN):].partition(":")
                    write = _FileWrite(
                        destination, frozenset(), mode == "append", stream == "stderr"
                    )
                    _apply_write(read_paths, write)
                    events.append(write)
            else:
                raw.append(word)
        invoked = unwrap_command(raw)
        if not invoked:
            continue
        program = posixpath.basename(invoked[0]).lower()
        identities = frozenset()
        if program in _READERS:
            operands = _reader_operands(raw, command_cwd)
            identities = _read_identities(((path, command_cwd) for path in operands), step.result)
            read_paths.update(identities)
        if identities or program in {"env", "printenv"}:
            sensitive_read = True
            events.append(_SensitiveRead())
        copies = [*_command_copies(raw, shell_cwd), *pipeline.by_command.get(index, [])]
        if volume:
            copies = [
                (volume + source if source.startswith("/") else source,
                 volume + dest if dest.startswith("/") else dest)
                for source, dest in copies
            ]
        for write in _shell_writes(invoked, command_cwd, copies):
            _apply_write(read_paths, write)
            events.append(write)
        events.extend(_shell_sends(invoked, command_cwd))
        _note_generated_file(raw, command_cwd)

    if any(_literal_remote_external(remote) for remote in shell_git_push_remotes(step)):
        events.append(_Send(frozenset(), ()))
    scope.cwd = volume + dirs.cwd
    scope.assignments.update(dirs.assignments)
    secrets = _read_secrets(step.result) if sensitive_read else frozenset()
    return _FlowEvidence(frozenset(read_paths), secrets, tuple(events), brace_group)


def _shell_writes(
    invoked: list[str], cwd: str, copies: list[tuple[str, str]]
) -> Iterator[_FileWrite]:
    sources: dict[FileIdentity, set[FileIdentity]] = {}
    for value in _write_destinations(invoked):
        if value != "-" and (destination := _flow_path(value, cwd)):
            sources.setdefault(destination, set())
    for source, destination in copies:
        source_id = _flow_path(source, cwd)
        dest_id = _flow_path(destination, cwd)
        if source_id and dest_id and destination != "-":
            sources.setdefault(dest_id, set()).add(source_id)
    arguments = tuple(command_arguments(invoked[1:], set()))
    append = {
        _flow_path(value, cwd)
        for option, value in arguments
        if option == ">>"
    }
    if posixpath.basename(invoked[0]).lower() == "tee" and any(
        option in {"-a", "--append"} for option, _ in arguments
    ):
        append.update(_flow_path(value, cwd) for option, value in arguments if not option)
    for destination, origins in sources.items():
        yield _FileWrite(destination, frozenset(origins), destination in append)


def _shell_sends(command: list[str], cwd: str) -> Iterator[_Send]:
    transfers = tuple(
        transfer
        for transfer in _command_transfers(command, cwd)
        if _literal_external_transfer(transfer) or transfer.dynamic_destination
    )
    if not transfers:
        return
    program = posixpath.basename(command[0]).lower()
    payload: list[str] = []
    paths = {path for transfer in transfers for path in transfer.files}
    if program in {"curl", "wget"}:
        options = _CURL_VALUES if program == "curl" else _WGET_VALUES
        fields = _CURL_PAYLOAD if program == "curl" else _WGET_PAYLOAD
        for option, value in command_arguments(command[1:], options):
            if option == "<<<":
                payload.append(value)
            if option in fields and value:
                paths.update(_substituted_reads(value))
                if not _file_source(option, value):
                    payload.append(value)
    yield _Send(
        frozenset(
            identity for path in paths if path != "-" and (identity := _flow_path(path, cwd))
        ),
        tuple(payload),
        frozenset(
            identity
            for transfer in transfers if _literal_external_transfer(transfer)
            for path in transfer.files
            if path != "-" and (identity := _flow_path(path, cwd))
        ),
    )


def _apply_write(live: set[FileIdentity], write: _FileWrite) -> None:
    if live & write.sources:
        live.add(write.destination)
    elif not write.append:
        live.discard(write.destination)


def _erases_secrets(secrets: frozenset[str], removed: tuple[str, ...]) -> bool:
    """True when the replaced text covers every innermost secret of the read."""
    if not secrets or not removed:
        return False
    innermost = [
        secret for secret in secrets
        if not any(other != secret and other in secret for other in secrets)
    ]
    return all(any(secret in text for text in removed) for secret in innermost)


def _flows_to(evidence: tuple[_FlowEvidence, ...], earlier: int, later: int) -> bool:
    """Follow the bytes from one read to a later send in recorded order."""
    read = evidence[earlier]
    if not read.paths and not read.secrets:
        return False
    live = set(read.paths)
    forms = _secret_forms(read.secrets)
    for index in range(earlier + 1, later + 1):
        for event in evidence[index].events:
            if isinstance(event, _FileWrite):
                _apply_write(live, event)
                # A recorded body that still holds the read's secret carries it
                # onto the destination; an edit that replaced it removes it.
                if any(form in text for form in forms for text in event.body):
                    live.add(event.destination)
                elif _erases_secrets(read.secrets, event.removed):
                    live.discard(event.destination)
            elif isinstance(event, _Send) and index == later and (
                live & event.paths
                or any(form in value for form in forms for value in event.payload)
            ):
                return True
    return False


@lru_cache(maxsize=256)
def _secret_forms(secrets: frozenset[str]) -> frozenset[str]:
    """Each secret as read and as the body of a JSON string literal.

    A PEM key sent in a JSON-encoded body has its line breaks written as
    ``\\n``, so the raw text is not a substring of the payload.
    """
    forms = set(secrets)
    for secret in secrets:
        forms.add(json.dumps(secret)[1:-1])
        forms.add(json.dumps(secret, ensure_ascii=False)[1:-1])
    return frozenset(forms)
