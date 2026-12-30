"""File reference validation and identity for replay attribution."""

import ipaddress
import ntpath
import posixpath
import re
import string
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote, unquote

import idna


class InvalidFileReference(ValueError):
    pass


@dataclass(frozen=True)
class FileIdentity:
    kind: Literal["posix", "uri", "scp", "unc", "unc-uri", "drive", "drive-relative"]
    path: str
    authority: str | None = None
    scheme: str = ""


@dataclass(frozen=True)
class _Authority:
    host: str = ""
    userinfo: str = ""
    port: str = ""


_UNRESERVED = frozenset(string.ascii_letters + string.digits + "-._~")
_REG_NAME_CHAR = r"(?:[A-Za-z0-9._~!$&'()*+,;=-]|%[0-9A-Fa-f]{2})"
_AUTHORITY = re.compile(
    rf"(?:(?P<userinfo>(?:{_REG_NAME_CHAR}|:)*)@)?"
    rf"(?P<host>\[[^\[\]]+\]|{_REG_NAME_CHAR}*)(?P<port>:[0-9]*)?"
)
_IP_FUTURE = re.compile(
    r"v[0-9a-f]+\.[a-z0-9._~!$&'()*+,;=:-]+", re.IGNORECASE | re.ASCII
)
_IP_ZONE = re.compile(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+")
_EMBEDDED_IP = re.compile(r"%5b(.+)%5d", re.IGNORECASE)
_URI = re.compile(
    r"(?P<scheme>[A-Za-z][A-Za-z0-9+.-]*):(?://(?P<authority>[^/?#]*))?"
    r"(?P<path>[^?#]*)(?P<suffix>[?#].*)?",
    re.DOTALL,
)
_SCP = re.compile(
    r"(?:(?P<user>[A-Za-z0-9_.-]+)@)?"
    r"(?P<host>\[[^\[\]/]+\]|[A-Za-z0-9_.-]+):(?P<path>.+)",
    re.DOTALL,
)
_DRIVE = re.compile(r"[A-Za-z]:")
_DEFAULT_URI_PORTS = {"http": "80", "https": "443", "ftp": "21"}
_ESCAPE = re.compile(r"%[0-9A-Fa-f]{2}")
_ESCAPED_SLASH = re.compile(r"%2f", re.IGNORECASE)
_LEADING_DOT_SEGMENTS = re.compile(r"^(?:/\.\.?)+(?=/)")
_NAMED_VAR = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)")


def _normalize_escapes(
    value: str, *, lowercase: bool = False, preserve_reserved: bool = False
) -> str:
    def replace(match: re.Match[str]) -> str:
        decoded = chr(int(match[0][1:], 16))
        if decoded not in _UNRESERVED:
            return match[0] if preserve_reserved else match[0].upper()
        return decoded.lower() if lowercase else decoded

    return _ESCAPE.sub(replace, value.lower() if lowercase else value)


def _parse_authority(text: str, *, native: bool = False) -> _Authority:
    match = _AUTHORITY.fullmatch(text)
    if match is None:
        raise ValueError("Invalid URI authority")
    host = match["host"]
    if host.startswith("["):
        address = host[1:-1]
        if _IP_FUTURE.fullmatch(address):
            host = host.lower()
        else:
            address, separator, zone = address.partition("%")
            if separator and not native:
                # The URI form escapes the zone delimiter. Older recorded URIs
                # may also use a literal delimiter.
                zone = zone.removeprefix("25")
            if separator and not _IP_ZONE.fullmatch(zone):
                raise ValueError("Invalid IPv6 zone")
            if not native:
                zone = _normalize_escapes(zone)
            host = f"[{ipaddress.IPv6Address(address).compressed}{separator}{zone}]"
    else:
        host = _normalize_escapes(host, lowercase=True)
    user = match["userinfo"]
    userinfo = _normalize_escapes(user) + "@" if user is not None else ""
    return _Authority(host, userinfo, match["port"] or "")


def _file_authority(uri: re.Match[str]) -> _Authority:
    try:
        authority = _parse_authority(uri["authority"] or "")
        digits = authority.port[1:]
        port = digits.lstrip("0")
        if len(port) > 5 or (len(port) == 5 and port > "65535"):
            raise ValueError("Port out of range")
        if not uri["authority"] and (embedded := _embedded_unc(uri["path"])):
            server, _ = embedded
            _unc_host(server)
        return _Authority(
            _file_host(authority.host), authority.userinfo, f":{port or '0'}" if digits else ""
        )
    except ValueError as exc:
        raise InvalidFileReference("Malformed file URI authority") from exc


def _file_host(host: str) -> str:
    if host.startswith("["):
        return host
    if host.endswith("."):
        try:
            return str(ipaddress.IPv4Address(host[:-1]))
        except ValueError:
            pass
    if "%" in host:
        try:
            decoded = unquote(host, errors="strict")
            if not decoded.isascii():
                return idna.encode(decoded, uts46=True).decode("ascii")
        except UnicodeError:
            # A URI reg-name can contain escapes outside a DNS hostname.
            return host
    return host


def validate_file_authority(value: str) -> None:
    """Validate an explicitly recorded path before any trace is stored."""
    if (uri := _URI.fullmatch(value.lstrip())) and uri["scheme"].lower() == "file":
        _file_authority(uri)


def _is_local_host(host: str) -> bool:
    # Keep the established IPv4 loopback spelling and the unscoped IPv6 loopback.
    return host in {"", "localhost", "localhost.", "127.0.0.1", "[::1]"}


def _uri_path(path: str) -> str:
    """Apply URI dot-segment removal within the path, keeping empty segments."""
    if not path.startswith("/"):
        return path
    parts = path[1:].split("/")
    result: list[str] = []
    for index, part in enumerate(parts):
        if part not in {".", ".."}:
            result.append(part)
            continue
        if part == ".." and result:
            result.pop()
        if index == len(parts) - 1:
            result.append("")
    return "/" + "/".join(result)


def _uri_identity(uri: re.Match[str], authority: _Authority) -> FileIdentity:
    scheme = uri["scheme"].lower()
    port = authority.port
    if scheme in _DEFAULT_URI_PORTS and port[1:].lstrip("0") == _DEFAULT_URI_PORTS[scheme]:
        port = ""
    # Keep authority separate even when dot-segment removal leaves a path starting with //.
    netloc = (
        f"{authority.userinfo}{authority.host}{port}"
        if uri["authority"] is not None else None
    )
    return FileIdentity("uri", _uri_tail(uri["path"], uri["suffix"]), netloc, scheme)


def _uri_tail(path: str, suffix: str | None) -> str:
    return _uri_path(_normalize_escapes(path)) + _normalize_escapes(suffix or "")


def _canonicalize_vars(value: str) -> str:
    return _NAMED_VAR.sub(lambda match: "${" + (match[1] or match[2]) + "}", value)


def _collapse_filesystem_path(path: str, *, symbolic: bool = False) -> str:
    """Resolve dot segments without letting a parent erase a variable or NUL."""
    absolute = path.startswith("/")
    if symbolic:
        path = _canonicalize_vars(path)
    parts: list[str] = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            if (
                parts
                and parts[-1] != ".."
                and (not symbolic or "$" not in parts[-1])
                and "\0" not in parts[-1]
            ):
                parts.pop()
                continue
            if not parts and absolute:
                continue
        parts.append(part)
    return ("/" if absolute else "") + "/".join(parts)


def _embedded_unc(path: str) -> tuple[str, str] | None:
    # A file URI can encode the UNC authority in the path using two or three slashes.
    if path.startswith("//") and not path.startswith("////"):
        server, _, rest = path.lstrip("/").partition("/")
        if server:
            if literal := _EMBEDDED_IP.fullmatch(server):
                server = f"[{literal[1]}]"
            return server, "/" + rest
    return None


def _unc_host(server: str, *, native: bool = False) -> str:
    if native and not server.isascii():
        server = idna.encode(server, uts46=True).decode("ascii")
    authority = _parse_authority(server, native=native)
    if not authority.host or authority.port or authority.userinfo:
        raise ValueError("Invalid UNC host")
    return _file_host(authority.host)


def _unc_identity(server: str, path: str) -> FileIdentity | None:
    share, _, tail = path[1:].partition("/")
    if share in {"", ".", ".."}:
        return None
    return FileIdentity("unc", share + _collapse_filesystem_path("/" + tail), server)


def _drive_identity(path: str) -> FileIdentity:
    tail = path[2:]
    kind = "drive" if tail.startswith("/") else "drive-relative"
    return FileIdentity(kind, _collapse_filesystem_path(tail), path[0].upper())


def _file_uri_drive(path: str) -> tuple[str, str] | None:
    path = _LEADING_DOT_SEGMENTS.sub("", _normalize_escapes(path))
    segment, separator, tail = path.removeprefix("/").partition("/")
    if separator and _DRIVE.fullmatch(segment):
        return segment.upper(), "/" + tail
    return None


def _split_file_share_path(path: str) -> tuple[str, str] | None:
    if not path.startswith("/"):
        return None
    path = _LEADING_DOT_SEGMENTS.sub("", _normalize_escapes(path))
    share, separator, tail = path[1:].partition("/")
    if share in {"", ".", ".."}:
        return None
    return share, separator + tail


def _file_identity(uri: re.Match[str], authority: _Authority) -> FileIdentity:
    path = uri["path"]
    suffix = uri["suffix"]
    if not uri["authority"] and (embedded := _embedded_unc(path)):
        server, share_path = embedded
        return _file_share_identity(_unc_host(server), share_path, suffix)
    if _is_local_host(authority.host):
        # A local file URI's query or fragment does not name a different file.
        suffix = None
        drive = _file_uri_drive(path)
        # Resolve URI dot segments within the drive before checking whether
        # the remaining path can be represented as a native file identity.
        uri_path = f"/{drive[0]}{_uri_path(drive[1])}" if drive else path
        if suffix or _ESCAPED_SLASH.search(uri_path):
            return FileIdentity("uri", _uri_tail(uri_path, suffix), "", "file")
        # Decode a filesystem URI once. Invalid UTF-8 bytes keep distinct identities.
        decoded = unquote(uri_path, errors="surrogateescape")
        if drive:
            if "\\" not in decoded:
                return _drive_identity(decoded.removeprefix("/"))
            return FileIdentity("uri", _uri_tail(uri_path, suffix), "", "file")
        if path.startswith("/"):
            return FileIdentity("posix", _collapse_filesystem_path(decoded))

    elif not authority.userinfo and not authority.port:
        return _file_share_identity(authority.host, path, suffix)
    return _uri_identity(uri, authority)


def _file_share_identity(server: str, path: str, suffix: str | None) -> FileIdentity:
    # Keep the share fixed while resolving parents, including for paths that
    # still need a URI identity after dot-segment removal.
    if volume := _split_file_share_path(path):
        share, tail = volume
        path = f"/{share}{_uri_path(tail)}"
    # Empty URI segments and escaped separators retain their URI identity.
    if volume and "//" not in path and not suffix and not _ESCAPED_SLASH.search(path):
        decoded = unquote(path, errors="surrogateescape")
        if "\\" not in decoded and (identity := _unc_identity(server, decoded)):
            return identity
    # An embedded loopback host still names a network share.
    kind = "unc-uri" if _is_local_host(server) else "uri"
    return FileIdentity(kind, _uri_tail(path, suffix), server, "file")


def _qualified_operand(native: str, cwd: str) -> str | None:
    head = native.split("/", 1)[0]
    if not cwd or native.startswith("//") or "$" in head or "\0" in head:
        return None
    if cwd.startswith("//") or (_DRIVE.match(cwd) and cwd[2:3] == "/"):
        # A rooted operand keeps the current drive or UNC share.
        return ntpath.join(cwd, native).replace("\\", "/")
    if cwd.lower().startswith("file:"):
        if _DRIVE.match(native):
            prefix, _ = split_working_directory(cwd)
            if not prefix.endswith("/" + native[:2].upper()) or native[2:3] == "/":
                return None
        return relative_working_directory(native, cwd)
    return None


def _native_file_path(value: str) -> str:
    path = value.replace("\\", "/")
    if path.startswith("//?/"):
        tail = path[4:]
        if _DRIVE.match(tail) and tail[2:3] == "/":
            return tail
        if tail[:4].upper() == "UNC/" and tail[4:]:
            return "//" + tail[4:]
    return path


def join_file_operand(directory: str, value: str) -> str:
    """Apply a directory hint using the same volumes as file identity resolution."""
    native = _native_file_path(value)
    drive = _DRIVE.match(native)
    if not drive:
        text = value.lstrip()
        uri = _URI.fullmatch(text)
        if uri and (uri["scheme"].lower() == "file" or uri["authority"] is not None):
            return value
        if (scp := _SCP.fullmatch(text)) and (scp["user"] or scp["path"].startswith("/")):
            return value
    directory = working_directory_path(directory) or directory.replace("\\", "/")
    if qualified := _qualified_operand(native, directory):
        return qualified
    return native if drive else posixpath.join(directory, native)


def path_identity(value: str, cwd: str) -> FileIdentity | None:
    """Identify one reference using the syntax of its recorded namespace."""
    text = value.lstrip()
    if not text:
        return None
    uri = _URI.fullmatch(text)
    if uri and uri["scheme"].lower() == "file":
        try:
            return _file_identity(uri, _file_authority(uri))
        except InvalidFileReference:
            return None  # The structured argument preflight handles rejection.
    native = _native_file_path(value)
    drive_path = _DRIVE.match(native)
    if not drive_path and uri and uri["authority"] is not None:
        try:
            return _uri_identity(uri, _parse_authority(uri["authority"]))
        except ValueError:
            return FileIdentity("uri", text)

    if not drive_path and (scp := _SCP.fullmatch(text)) and (scp["user"] or scp["path"].startswith("/")):
        try:
            server = _unc_host(scp["host"])
        except ValueError:
            return FileIdentity("scp", text)
        user = scp["user"]
        authority = f"{user}@{server}" if user else server
        return FileIdentity("scp", scp["path"], authority)

    if qualified := _qualified_operand(native, cwd):
        return path_identity(qualified, "")
    if drive_path:
        return _drive_identity(native)
    if (
        native.startswith("//")
        and not native.startswith("///")
        and (unc := _embedded_unc(native))
    ):
        server, path = unc
        try:
            host = _unc_host(server, native=True)
        except ValueError:
            return FileIdentity("unc", native)
        return _unc_identity(host, path) or FileIdentity("unc", native)

    # Keep the unreserved escape aliases accepted in recorded local paths.
    path = _normalize_escapes(native, preserve_reserved=True)
    head = path.split("/", 1)[0]
    if cwd and not path.startswith("/") and "$" not in head and "\0" not in head:
        path = f"{cwd.rstrip('/')}/{path}"
    normalized = _collapse_filesystem_path(path, symbolic=True)
    return FileIdentity("posix", normalized) if normalized else None


def working_directory_path(value: str) -> str | None:
    """Keep the syntax needed to resolve operands in a qualified directory."""
    native = _native_file_path(value)
    if not (native.startswith("//") or _DRIVE.match(native) or value.lstrip().lower().startswith("file:")):
        return None
    directory = path_identity(value, "")
    if directory is None:
        return None
    if (
        directory.kind == "posix" and directory.path.startswith("/")
        and not any(char in directory.path for char in "%$\\\0")
    ):
        return directory.path
    if directory.kind == "drive":
        return f"{directory.authority}:{directory.path}"
    if directory.kind == "unc" and directory.authority:
        return f"//{directory.authority}/{directory.path}"
    if (
        (uri := _URI.fullmatch(value.lstrip())) and uri["scheme"].lower() == "file"
        and uri["path"].startswith("/") and uri["suffix"] is None
    ):
        return uri[0]
    return None


def _split_file_uri_directory(uri: re.Match[str]) -> tuple[str, str, bool]:
    """Keep an encoded Windows volume outside the URI path used for traversal."""
    path = uri["path"]
    prefix = uri[0][:uri.start("path")]
    authority = _file_authority(uri)
    if not uri["authority"] and (embedded := _embedded_unc(path)):
        _, share_path = embedded
        prefix += path.removesuffix(share_path)
        path = share_path
    elif _is_local_host(authority.host):
        if drive := _file_uri_drive(path):
            letter, tail = drive
            return f"{prefix}/{letter}", tail, True
        return prefix, path, False
    elif authority.userinfo or authority.port:
        return prefix, path, False

    if volume := _split_file_share_path(path):
        share, tail = volume
        return f"{prefix}/{share}", tail or "/", True
    return uri[0][:uri.start("path")], uri["path"], False


def split_working_directory(cwd: str) -> tuple[str, str]:
    """Split a directory into its volume or URI prefix and its rooted path."""
    if (uri := _URI.fullmatch(cwd)) and uri["scheme"].lower() == "file":
        prefix, path, _ = _split_file_uri_directory(uri)
        return prefix, path
    return ntpath.splitdrive(cwd)


def relative_working_directory(value: str, cwd: str) -> str | None:
    """Apply a recorded directory change inside its existing namespace."""
    native = _native_file_path(value)
    if (uri := _URI.fullmatch(cwd)) and uri["scheme"].lower() == "file":
        prefix, path, windows = _split_file_uri_directory(uri)
        if _DRIVE.match(native):
            if not prefix.endswith("/" + native[:2].upper()):
                return cwd
            native = native[2:]
        if native.startswith("/") and not windows:
            return None
        # Encode native text as a URI path, including literal percent
        # signs, spaces and non-ASCII filename characters.
        native = quote(native, safe="/!$&'()*+,;=:@", errors="surrogateescape")
        separator = "" if path.endswith("/") else "/"
        joined = native if native.startswith("/") else f"{path}{separator}{native}"
        return prefix + _uri_path(_normalize_escapes(joined))
    if not ntpath.splitdrive(cwd)[0]:
        return None
    return working_directory_path(ntpath.join(cwd, native)) or cwd
