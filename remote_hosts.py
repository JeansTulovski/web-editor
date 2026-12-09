#!/usr/bin/env python3
"""SSH/SFTP remote host management and file operations."""

from __future__ import annotations

import json
import os
import posixpath
import re
import shlex
import stat
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

try:
    import paramiko  # type: ignore
except ImportError:  # pragma: no cover
    paramiko = None

HOSTS_FILE_NAME = ".editor-hosts.json"
HOST_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
VALID_TARGET_TYPES = {"dir", "file"}
MAX_REMOTE_TREE_DEPTH = 6
MAX_REMOTE_TREE_ITEMS = 1500
MAX_REMOTE_DIR_CHILDREN = 300
MAX_REMOTE_TREE_SECONDS = 8.0
MAX_REMOTE_SEARCH_FILE_SIZE = 1024 * 1024
DEFAULT_MAX_FILE_SIZE_MB = 10
DEFAULT_MAX_PREVIEW_FILE_SIZE_MB = 20
DEFAULT_EXEC_TIMEOUT_SECONDS = 30
DEFAULT_EXEC_MAX_OUTPUT_KB = 256
SFTP_POOL_TTL = 60.0
SFTP_POOL_MAX_PER_KEY = 2
_SFTP_POOL_LOCK = threading.Lock()
_SFTP_POOL: dict[tuple[Any, ...], list[tuple[float, Any, Any]]] = {}


def get_max_file_size_bytes() -> int:
    raw = os.environ.get("MAX_FILE_SIZE_MB", "").strip()
    if not raw:
        return DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024
    try:
        val = int(raw)
        return (val if val > 0 else DEFAULT_MAX_FILE_SIZE_MB) * 1024 * 1024
    except ValueError:
        return DEFAULT_MAX_FILE_SIZE_MB * 1024 * 1024


def get_max_preview_file_size_bytes() -> int:
    raw = os.environ.get("MAX_PREVIEW_FILE_SIZE_MB", "").strip()
    if not raw:
        return DEFAULT_MAX_PREVIEW_FILE_SIZE_MB * 1024 * 1024
    try:
        val = int(raw)
        return (val if val > 0 else DEFAULT_MAX_PREVIEW_FILE_SIZE_MB) * 1024 * 1024
    except ValueError:
        return DEFAULT_MAX_PREVIEW_FILE_SIZE_MB * 1024 * 1024


def get_exec_timeout_seconds() -> int:
    raw = os.environ.get("EXEC_TIMEOUT_SECONDS", "").strip()
    if not raw:
        return DEFAULT_EXEC_TIMEOUT_SECONDS
    try:
        val = int(raw)
        return max(1, min(300, val))
    except ValueError:
        return DEFAULT_EXEC_TIMEOUT_SECONDS


def get_exec_max_output_bytes() -> int:
    raw = os.environ.get("EXEC_MAX_OUTPUT_KB", "").strip()
    if not raw:
        return DEFAULT_EXEC_MAX_OUTPUT_KB * 1024
    try:
        val = int(raw)
        return max(8, min(4096, val)) * 1024
    except ValueError:
        return DEFAULT_EXEC_MAX_OUTPUT_KB * 1024


def is_paramiko_available() -> bool:
    return paramiko is not None


def _require_paramiko() -> Any:
    if paramiko is None:
        raise ValueError("未安装 paramiko，无法连接远程主机（请安装 requirements.txt）")
    return paramiko


def _hosts_file_path(data_dir: Path) -> Path:
    return data_dir / HOSTS_FILE_NAME


def load_hosts_raw(data_dir: Path) -> list[dict[str, Any]]:
    path = _hosts_file_path(data_dir)
    if not path.is_file():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def save_hosts_raw(data_dir: Path, hosts: list[dict[str, Any]]) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    path = _hosts_file_path(data_dir)
    path.write_text(json.dumps(hosts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _parse_ignore_paths(raw: Any) -> list[str]:
    if isinstance(raw, list):
        items = [str(x) for x in raw]
    elif isinstance(raw, str):
        items = re.split(r"[,;\n]+", raw)
    else:
        return []
    result: list[str] = []
    seen: set[str] = set()
    for item in items:
        cleaned = item.strip().replace("\\", "/").strip("/")
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return result


def _parse_quick_commands(raw: Any) -> list[dict[str, str]]:
    result: list[dict[str, str]] = []
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict):
                cmd = str(item.get("command", "")).strip()
                if not cmd:
                    continue
                label = str(item.get("label", "")).strip() or cmd
                result.append({"label": label, "command": cmd})
            elif isinstance(item, str):
                line = item.strip()
                if not line:
                    continue
                if "|" in line:
                    left, right = line.split("|", 1)
                    cmd = right.strip()
                    label = left.strip()
                    if cmd:
                        result.append({"label": label or cmd, "command": cmd})
                        continue
                result.append({"label": line, "command": line})
            if len(result) >= 50:
                break
        return result
    if isinstance(raw, str):
        for raw_line in raw.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if "|" in line:
                left, right = line.split("|", 1)
                cmd = right.strip()
                label = left.strip()
                if cmd:
                    result.append({"label": label or cmd, "command": cmd})
                else:
                    result.append({"label": line, "command": line})
            else:
                result.append({"label": line, "command": line})
            if len(result) >= 50:
                break
    return result


def sanitize_host(h: dict[str, Any]) -> dict[str, Any]:
    target_type = h.get("target_type", "dir")
    if target_type not in VALID_TARGET_TYPES:
        target_type = "dir"
    return {
        "id": h.get("id", ""),
        "name": h.get("name", ""),
        "host": h.get("host", ""),
        "port": int(h.get("port", 22) or 22),
        "username": h.get("username", ""),
        "auth_type": h.get("auth_type", "password"),
        "key_path": h.get("key_path", ""),
        "target_type": target_type,
        "root_dir": h.get("root_dir", "/"),
        "ignore_paths": _parse_ignore_paths(h.get("ignore_paths")),
        "quick_commands": _parse_quick_commands(h.get("quick_commands")),
        "has_password": bool(h.get("password")),
        "has_passphrase": bool(h.get("passphrase")),
    }


def list_hosts(data_dir: Path) -> list[dict[str, Any]]:
    return [sanitize_host(h) for h in load_hosts_raw(data_dir)]


def get_host_by_id(data_dir: Path, host_id: str) -> dict[str, Any]:
    if not HOST_ID_RE.fullmatch(host_id or ""):
        raise ValueError("非法的远程主机 ID")
    for h in load_hosts_raw(data_dir):
        if h.get("id") == host_id:
            return h
    raise ValueError("指定的远程主机不存在")


def _normalize_host_payload(
    payload: dict[str, Any],
    existing: dict[str, Any] | None = None,
    credential_source: dict[str, Any] | None = None,
) -> dict[str, Any]:
    name = str(payload.get("name", "")).strip()
    host = str(payload.get("host", "")).strip()
    username = str(payload.get("username", "")).strip()
    target_type = str(
        payload.get("target_type")
        or (existing.get("target_type") if existing else "dir")
        or "dir"
    ).strip().lower()
    if target_type not in VALID_TARGET_TYPES:
        raise ValueError("路径类型仅支持 dir 或 file")
    root_dir = posixpath.normpath(str(payload.get("root_dir", "/")).strip() or "/")
    auth_type = str(payload.get("auth_type", "password")).strip().lower()
    key_path = str(payload.get("key_path", "")).strip()

    try:
        port = int(payload.get("port", 22) or 22)
    except (TypeError, ValueError) as exc:
        raise ValueError("端口号必须是 1-65535 的整数") from exc
    if port < 1 or port > 65535:
        raise ValueError("端口号必须在 1-65535 之间")

    if not name or not host or not username:
        raise ValueError("主机名称、IP/域名和用户名不能为空")
    if not root_dir.startswith("/"):
        raise ValueError("远程路径必须是绝对路径（以 / 开头）")
    if target_type == "file" and (root_dir == "/" or not posixpath.basename(root_dir)):
        raise ValueError("单个文件类型必须填写具体的文件路径（例如 /etc/openclash/config.yaml）")
    if auth_type not in {"password", "key"}:
        raise ValueError("认证方式仅支持 password 或 key")
    if auth_type == "key" and not key_path:
        raise ValueError("使用私钥认证时必须填写私钥路径")

    cred_base = existing or credential_source
    password = payload.get("password")
    if password is None or password == "":
        password = cred_base.get("password", "") if cred_base else ""
    else:
        password = str(password)

    passphrase = payload.get("passphrase")
    if passphrase is None or passphrase == "":
        passphrase = cred_base.get("passphrase", "") if cred_base else ""
    else:
        passphrase = str(passphrase)

    host_id = str(payload.get("id", "")).strip()
    if existing:
        host_id = str(existing["id"])
    elif not host_id:
        host_id = f"host_{uuid.uuid4().hex[:8]}"
    elif not HOST_ID_RE.fullmatch(host_id):
        raise ValueError("主机 ID 仅支持字母、数字、下划线和短横线")

    if target_type == "file":
        ignore_paths = []
    elif "ignore_paths" in payload:
        ignore_paths = _parse_ignore_paths(payload.get("ignore_paths"))
    elif existing:
        ignore_paths = _parse_ignore_paths(existing.get("ignore_paths"))
    else:
        ignore_paths = []

    if "quick_commands" in payload:
        quick_commands = _parse_quick_commands(payload.get("quick_commands"))
    elif existing:
        quick_commands = _parse_quick_commands(existing.get("quick_commands"))
    else:
        quick_commands = []

    return {
        "id": host_id,
        "name": name,
        "host": host,
        "port": port,
        "username": username,
        "auth_type": auth_type,
        "password": password,
        "key_path": key_path,
        "passphrase": passphrase,
        "target_type": target_type,
        "root_dir": root_dir,
        "ignore_paths": ignore_paths,
        "quick_commands": quick_commands,
    }


def upsert_host(data_dir: Path, payload: dict[str, Any]) -> dict[str, Any]:
    hosts = load_hosts_raw(data_dir)
    req_id = str(payload.get("id", "")).strip()
    existing_idx = next((i for i, h in enumerate(hosts) if h.get("id") == req_id), None) if req_id else None
    existing = hosts[existing_idx] if existing_idx is not None else None
    copy_from_id = str(payload.get("copy_from_id", "")).strip()
    credential_source = None
    if existing is None and copy_from_id:
        credential_source = get_host_by_id(data_dir, copy_from_id)
    record = _normalize_host_payload(payload, existing=existing, credential_source=credential_source)
    if existing_idx is not None:
        _evict_host_sessions(hosts[existing_idx])
        hosts[existing_idx] = record
    else:
        hosts.append(record)
    save_hosts_raw(data_dir, hosts)
    return sanitize_host(record)


def delete_host(data_dir: Path, host_id: str) -> None:
    if not HOST_ID_RE.fullmatch(host_id or ""):
        raise ValueError("非法的远程主机 ID")
    hosts = load_hosts_raw(data_dir)
    removed = [h for h in hosts if h.get("id") == host_id]
    filtered = [h for h in hosts if h.get("id") != host_id]
    if len(filtered) == len(hosts):
        raise ValueError("指定的远程主机不存在")
    for h in removed:
        _evict_host_sessions(h)
    save_hosts_raw(data_dir, filtered)


def add_host_ignore_path(data_dir: Path, host_id: str, rel_path: str) -> dict[str, Any]:
    if not HOST_ID_RE.fullmatch(host_id or ""):
        raise ValueError("非法的远程主机 ID")
    cleaned = rel_path.strip().replace("\\", "/").strip("/")
    if not cleaned:
        raise ValueError("忽略路径不能为空")
    hosts = load_hosts_raw(data_dir)
    for idx, h in enumerate(hosts):
        if h.get("id") == host_id:
            current = _parse_ignore_paths(h.get("ignore_paths"))
            if cleaned not in current:
                current.append(cleaned)
            hosts[idx]["ignore_paths"] = current
            save_hosts_raw(data_dir, hosts)
            return sanitize_host(hosts[idx])
    raise ValueError("指定的远程主机不存在")


def pin_remote_file(data_dir: Path, source_host_id: str, rel_path: str) -> tuple[dict[str, Any], bool]:
    source = get_host_by_id(data_dir, source_host_id)
    if source.get("target_type") == "file":
        return sanitize_host(source), False
    full_path, norm_rel = resolve_remote_path(source.get("root_dir", "/"), rel_path)
    if not norm_rel:
        raise ValueError("文件路径不能为空")

    hosts = load_hosts_raw(data_dir)
    for h in hosts:
        if (
            h.get("target_type") == "file"
            and h.get("host") == source.get("host")
            and int(h.get("port", 22) or 22) == int(source.get("port", 22) or 22)
            and h.get("username") == source.get("username")
            and posixpath.normpath(h.get("root_dir", "/")) == full_path
        ):
            return sanitize_host(h), False

    record = {
        "id": f"host_{uuid.uuid4().hex[:8]}",
        "name": posixpath.basename(full_path),
        "host": source.get("host", ""),
        "port": int(source.get("port", 22) or 22),
        "username": source.get("username", ""),
        "auth_type": source.get("auth_type", "password"),
        "password": source.get("password", ""),
        "key_path": source.get("key_path", ""),
        "passphrase": source.get("passphrase", ""),
        "target_type": "file",
        "root_dir": full_path,
        "ignore_paths": [],
        "quick_commands": [],
    }
    hosts.append(record)
    save_hosts_raw(data_dir, hosts)
    return sanitize_host(record), True


def resolve_test_host_cfg(data_dir: Path, payload: dict[str, Any]) -> dict[str, Any]:
    req_id = str(payload.get("id", "")).strip()
    existing = None
    if req_id:
        try:
            existing = get_host_by_id(data_dir, req_id)
        except ValueError:
            existing = None
    copy_from_id = str(payload.get("copy_from_id", "")).strip()
    credential_source = None
    if existing is None and copy_from_id:
        try:
            credential_source = get_host_by_id(data_dir, copy_from_id)
        except ValueError:
            credential_source = None
    return _normalize_host_payload(payload, existing=existing, credential_source=credential_source)


def resolve_remote_path(root_dir: str, rel_path: str) -> tuple[str, str]:
    root = posixpath.normpath(root_dir or "/")
    cleaned = posixpath.normpath("/" + (rel_path or "").replace("\\", "/")).lstrip("/")
    if cleaned in ("", "."):
        return root, ""
    candidate = posixpath.normpath(posixpath.join(root, cleaned))
    if root != "/" and candidate != root and not candidate.startswith(root + "/"):
        raise ValueError("非法路径：禁止访问远程根目录之外的文件")
    return candidate, cleaned


def _host_pool_key(host_cfg: dict[str, Any]) -> tuple[Any, ...]:
    return (
        host_cfg.get("host", ""),
        int(host_cfg.get("port", 22) or 22),
        host_cfg.get("username", ""),
        host_cfg.get("auth_type", "password"),
        host_cfg.get("password", ""),
        host_cfg.get("key_path", ""),
        host_cfg.get("passphrase", ""),
    )


def _close_session_pair(client: Any, sftp: Any) -> None:
    if sftp is not None:
        try:
            sftp.close()
        except Exception:
            pass
    if client is not None:
        try:
            client.close()
        except Exception:
            pass


def _is_session_alive(client: Any, sftp: Any) -> bool:
    if client is None or sftp is None:
        return False
    try:
        transport = client.get_transport()
        return transport is not None and transport.is_active()
    except Exception:
        return False


def _evict_expired_sessions_locked(now: float) -> None:
    empty_keys: list[tuple[Any, ...]] = []
    for key, entries in _SFTP_POOL.items():
        kept: list[tuple[float, Any, Any]] = []
        for ts, client, sftp in entries:
            if (now - ts) < SFTP_POOL_TTL and _is_session_alive(client, sftp):
                kept.append((ts, client, sftp))
            else:
                _close_session_pair(client, sftp)
        if kept:
            _SFTP_POOL[key] = kept
        else:
            empty_keys.append(key)
    for key in empty_keys:
        _SFTP_POOL.pop(key, None)


def _evict_host_sessions(host_cfg: dict[str, Any]) -> None:
    key = _host_pool_key(host_cfg)
    with _SFTP_POOL_LOCK:
        entries = _SFTP_POOL.pop(key, [])
    for _, client, sftp in entries:
        _close_session_pair(client, sftp)


def _connect_ssh_client(host_cfg: dict[str, Any], timeout: int = 10) -> Any:
    pm = _require_paramiko()
    client = pm.SSHClient()
    client.set_missing_host_key_policy(pm.AutoAddPolicy())
    connect_kwargs: dict[str, Any] = {
        "hostname": host_cfg["host"],
        "port": int(host_cfg.get("port", 22) or 22),
        "username": host_cfg["username"],
        "timeout": timeout,
        "banner_timeout": timeout,
        "auth_timeout": timeout,
        "allow_agent": False,
        "look_for_keys": False,
    }
    if host_cfg.get("auth_type") == "key":
        key_path = str(Path(host_cfg.get("key_path", "")).expanduser())
        if not Path(key_path).is_file():
            raise ValueError(f"私钥文件不存在: {key_path}")
        connect_kwargs["key_filename"] = key_path
        if host_cfg.get("passphrase"):
            connect_kwargs["passphrase"] = host_cfg["passphrase"]
    else:
        connect_kwargs["password"] = host_cfg.get("password", "")
    try:
        client.connect(**connect_kwargs)
        return client
    except Exception as exc:
        try:
            client.close()
        except Exception:
            pass
        raise ValueError(f"SSH 连接失败: {exc}") from exc


def exec_remote_command(
    host_cfg: dict[str, Any],
    command: str,
    timeout: int | None = None,
    max_output_bytes: int | None = None,
) -> dict[str, Any]:
    cmd = str(command or "").strip()
    if not cmd:
        raise ValueError("命令不能为空")
    root_dir = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
    if host_cfg.get("target_type") == "file":
        cwd = posixpath.dirname(root_dir) or "/"
    else:
        cwd = root_dir
    wrapped = f"cd -- {shlex.quote(cwd)} && {cmd}"
    timeout_sec = timeout if timeout is not None else get_exec_timeout_seconds()
    max_bytes = max_output_bytes if max_output_bytes is not None else get_exec_max_output_bytes()

    client = _connect_ssh_client(host_cfg, timeout=min(10, timeout_sec))
    started = time.monotonic()
    stdout_buf = bytearray()
    stderr_buf = bytearray()
    truncated = False
    timed_out = False
    exit_code = -1

    try:
        stdin, stdout, _stderr = client.exec_command(wrapped, timeout=timeout_sec)
        try:
            stdin.close()
        except Exception:
            pass
        chan = stdout.channel

        def _append_chunk(buf: bytearray, chunk: bytes) -> None:
            nonlocal truncated
            if not chunk:
                return
            remaining = max_bytes - (len(stdout_buf) + len(stderr_buf))
            if remaining <= 0:
                truncated = True
                return
            if len(chunk) > remaining:
                buf.extend(chunk[:remaining])
                truncated = True
            else:
                buf.extend(chunk)

        while True:
            did_read = False
            while chan.recv_ready():
                _append_chunk(stdout_buf, chan.recv(4096))
                did_read = True
            while chan.recv_stderr_ready():
                _append_chunk(stderr_buf, chan.recv_stderr(4096))
                did_read = True
            if chan.exit_status_ready() and not chan.recv_ready() and not chan.recv_stderr_ready():
                break
            if (time.monotonic() - started) >= timeout_sec:
                timed_out = True
                try:
                    chan.close()
                except Exception:
                    pass
                break
            if not did_read:
                time.sleep(0.02)

        if not timed_out:
            while chan.recv_ready():
                _append_chunk(stdout_buf, chan.recv(4096))
            while chan.recv_stderr_ready():
                _append_chunk(stderr_buf, chan.recv_stderr(4096))
            exit_code = int(chan.recv_exit_status())
    finally:
        try:
            client.close()
        except Exception:
            pass

    return {
        "ok": True,
        "host": host_cfg.get("name", ""),
        "cwd": cwd,
        "command": cmd,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "truncated": truncated,
        "duration_ms": int((time.monotonic() - started) * 1000),
        "stdout": stdout_buf.decode("utf-8", errors="replace"),
        "stderr": stderr_buf.decode("utf-8", errors="replace"),
    }


@contextmanager
def open_sftp_session(host_cfg: dict[str, Any], timeout: int = 10) -> Iterator[Any]:
    _require_paramiko()
    key = _host_pool_key(host_cfg)
    client = None
    sftp = None
    now = time.monotonic()

    with _SFTP_POOL_LOCK:
        _evict_expired_sessions_locked(now)
        entries = _SFTP_POOL.get(key, [])
        while entries:
            _, cand_client, cand_sftp = entries.pop()
            if _is_session_alive(cand_client, cand_sftp):
                client = cand_client
                sftp = cand_sftp
                break
            _close_session_pair(cand_client, cand_sftp)
        if not entries:
            _SFTP_POOL.pop(key, None)

    if client is None or sftp is None:
        try:
            client = _connect_ssh_client(host_cfg, timeout=timeout)
            sftp = client.open_sftp()
        except ValueError:
            _close_session_pair(client, sftp)
            raise
        except Exception as exc:
            _close_session_pair(client, sftp)
            raise ValueError(f"SSH/SFTP 连接失败: {exc}") from exc

    healthy = True
    try:
        yield sftp
    except Exception:
        healthy = False
        raise
    finally:
        if healthy and _is_session_alive(client, sftp):
            with _SFTP_POOL_LOCK:
                bucket = _SFTP_POOL.setdefault(key, [])
                while len(bucket) >= SFTP_POOL_MAX_PER_KEY:
                    _, old_client, old_sftp = bucket.pop(0)
                    _close_session_pair(old_client, old_sftp)
                bucket.append((time.monotonic(), client, sftp))
        else:
            _close_session_pair(client, sftp)


def test_remote_host(host_cfg: dict[str, Any]) -> dict[str, Any]:
    target_type = host_cfg.get("target_type", "dir")
    root_dir = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
    _evict_host_sessions(host_cfg)
    with open_sftp_session(host_cfg) as sftp:
        try:
            st = sftp.stat(root_dir)
        except Exception as exc:
            raise ValueError(f"远程路径不可访问 ({root_dir}): {exc}") from exc
        mode = st.st_mode or 0
        if target_type == "file":
            if stat.S_ISDIR(mode):
                raise ValueError(f"远程路径是目录而非文件（请将类型改为目录）: {root_dir}")
            if not stat.S_ISREG(mode):
                raise ValueError(f"远程路径不是普通文件: {root_dir}")
            return {"ok": True, "message": f"连接成功，远程文件 {root_dir} 可用"}
        if not stat.S_ISDIR(mode):
            raise ValueError(f"远程路径是文件而非目录（请将类型改为单个文件）: {root_dir}")
    return {"ok": True, "message": f"连接成功，远程目录 {root_dir} 可用"}


def _sftp_mkdir_p(sftp: Any, remote_dir: str) -> None:
    parts = [p for p in remote_dir.split("/") if p]
    cur = "/" if remote_dir.startswith("/") else ""
    for part in parts:
        cur = posixpath.join(cur, part) if cur else part
        try:
            sftp.stat(cur)
        except OSError:
            sftp.mkdir(cur)


def _is_ignored_remote_entry(
    name: str, rel: str, ignore_names: set[str], ignore_paths: set[str]
) -> bool:
    return name in ignore_names or name in ignore_paths or rel in ignore_paths


def build_remote_file_tree(
    host_cfg: dict[str, Any],
    ignore_names: set[str],
    is_allowed_file_fn: Callable[[Path], bool],
) -> list[dict[str, Any]]:
    root_dir = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
    if host_cfg.get("target_type") == "file":
        name = posixpath.basename(root_dir)
        with open_sftp_session(host_cfg) as sftp:
            try:
                st = sftp.stat(root_dir)
            except OSError as exc:
                raise ValueError(f"远程文件不存在: {root_dir}") from exc
            if stat.S_ISDIR(st.st_mode or 0):
                raise ValueError(f"远程路径是目录而非文件: {root_dir}")
            return [
                {
                    "name": name,
                    "path": name,
                    "type": "file",
                    "ext": Path(name).suffix.lower(),
                    "size": int(st.st_size or 0),
                    "mtime": int(st.st_mtime or 0),
                }
            ]
    ignore_paths = set(_parse_ignore_paths(host_cfg.get("ignore_paths")))
    root_items: list[dict[str, Any]] = []
    count = 0
    deadline = time.monotonic() + MAX_REMOTE_TREE_SECONDS
    queue: deque[tuple[str, str, int, list[dict[str, Any]]]] = deque([(root_dir, "", 0, root_items)])

    with open_sftp_session(host_cfg) as sftp:
        while queue:
            cur_dir, rel_prefix, depth, target_list = queue.popleft()
            if depth > MAX_REMOTE_TREE_DEPTH:
                continue
            if depth > 0 and (count >= MAX_REMOTE_TREE_ITEMS or time.monotonic() > deadline):
                continue
            try:
                attrs = sftp.listdir_attr(cur_dir)
            except OSError as exc:
                if depth == 0:
                    raise ValueError(f"无法读取远程目录 {cur_dir}: {exc}") from exc
                continue

            attrs.sort(key=lambda a: (not stat.S_ISDIR(a.st_mode or 0), a.filename.lower()))
            per_dir = 0
            for attr in attrs:
                if depth > 0 and (
                    count >= MAX_REMOTE_TREE_ITEMS
                    or per_dir >= MAX_REMOTE_DIR_CHILDREN
                    or time.monotonic() > deadline
                ):
                    break
                name = attr.filename
                if name in {".", ".."}:
                    continue
                rel = f"{rel_prefix}/{name}" if rel_prefix else name
                if _is_ignored_remote_entry(name, rel, ignore_names, ignore_paths):
                    continue
                full = posixpath.join(cur_dir, name)
                mode = attr.st_mode or 0
                if stat.S_ISDIR(mode):
                    count += 1
                    per_dir += 1
                    children: list[dict[str, Any]] = []
                    target_list.append(
                        {
                            "name": name,
                            "path": rel,
                            "type": "dir",
                            "children": children,
                        }
                    )
                    if depth < MAX_REMOTE_TREE_DEPTH:
                        queue.append((full, rel, depth + 1, children))
                elif stat.S_ISREG(mode) and is_allowed_file_fn(Path(name)):
                    count += 1
                    per_dir += 1
                    target_list.append(
                        {
                            "name": name,
                            "path": rel,
                            "type": "file",
                            "ext": Path(name).suffix.lower(),
                            "size": int(attr.st_size or 0),
                            "mtime": int(attr.st_mtime or 0),
                        }
                    )

    return root_items


def _resolve_target_remote_file(host_cfg: dict[str, Any], rel_path: str) -> tuple[str, str]:
    if host_cfg.get("target_type") == "file":
        target = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
        norm_rel = posixpath.basename(target)
        if not norm_rel:
            raise ValueError("远程文件路径无效")
        return target, norm_rel
    target, norm_rel = resolve_remote_path(host_cfg.get("root_dir", "/"), rel_path)
    if not norm_rel:
        raise ValueError("文件路径不能为空")
    return target, norm_rel


def stat_remote_file(host_cfg: dict[str, Any], rel_path: str) -> tuple[int, str]:
    target, norm_rel = _resolve_target_remote_file(host_cfg, rel_path)
    with open_sftp_session(host_cfg) as sftp:
        try:
            st = sftp.stat(target)
        except OSError as exc:
            raise ValueError(f"远程文件不存在: {norm_rel}") from exc
        if stat.S_ISDIR(st.st_mode or 0):
            raise ValueError(f"目标路径是目录而非文件: {norm_rel}")
        return int(st.st_size or 0), norm_rel


def read_remote_file_bytes(
    host_cfg: dict[str, Any], rel_path: str, max_bytes: int | None = None
) -> tuple[bytes, str]:
    target, norm_rel = _resolve_target_remote_file(host_cfg, rel_path)
    limit = max_bytes if max_bytes is not None else get_max_file_size_bytes()
    with open_sftp_session(host_cfg) as sftp:
        try:
            st = sftp.stat(target)
        except OSError as exc:
            raise ValueError(f"远程文件不存在: {norm_rel}") from exc
        if stat.S_ISDIR(st.st_mode or 0):
            raise ValueError(f"目标路径是目录而非文件: {norm_rel}")
        file_size = int(st.st_size or 0)
        if file_size > limit:
            limit_label = "预览上限" if max_bytes is not None else "编辑上限"
            raise ValueError(
                f"远程文件过大（{file_size / (1024 * 1024):.1f} MB），超过{limit_label} {limit // (1024 * 1024)} MB"
            )
        with sftp.open(target, "rb") as fp:
            return fp.read(), norm_rel


def read_remote_file(host_cfg: dict[str, Any], rel_path: str) -> tuple[str, str]:
    raw, norm_rel = read_remote_file_bytes(host_cfg, rel_path)
    try:
        return raw.decode("utf-8"), norm_rel
    except UnicodeDecodeError as exc:
        raise ValueError("远程文件不是 UTF-8 文本格式") from exc


def write_remote_file(host_cfg: dict[str, Any], rel_path: str, content: str) -> tuple[str | None, str]:
    if host_cfg.get("target_type") == "file":
        target = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
        norm_rel = posixpath.basename(target)
        if not norm_rel:
            raise ValueError("远程文件路径无效")
    else:
        target, norm_rel = resolve_remote_path(host_cfg.get("root_dir", "/"), rel_path)
        if not norm_rel:
            raise ValueError("文件路径不能为空")
    with open_sftp_session(host_cfg) as sftp:
        old_content: str | None = None
        try:
            st = sftp.stat(target)
            if stat.S_ISREG(st.st_mode or 0):
                with sftp.open(target, "rb") as fp:
                    old_content = fp.read().decode("utf-8")
        except (OSError, UnicodeDecodeError):
            old_content = None

        parent = posixpath.dirname(target)
        if parent:
            _sftp_mkdir_p(sftp, parent)
        with sftp.open(target, "wb") as fp:
            fp.write(content.encode("utf-8"))
        return old_content, norm_rel


def mkdir_remote(host_cfg: dict[str, Any], rel_path: str) -> str:
    target, norm_rel = resolve_remote_path(host_cfg.get("root_dir", "/"), rel_path)
    if not norm_rel:
        raise ValueError("目录路径不能为空")
    with open_sftp_session(host_cfg) as sftp:
        _sftp_mkdir_p(sftp, target)
    return norm_rel


def delete_remote_path(host_cfg: dict[str, Any], rel_path: str) -> None:
    target, norm_rel = resolve_remote_path(host_cfg.get("root_dir", "/"), rel_path)
    if not norm_rel:
        raise ValueError("禁止删除根目录")
    with open_sftp_session(host_cfg) as sftp:
        try:
            st = sftp.stat(target)
        except OSError as exc:
            raise ValueError(f"远程目标不存在: {norm_rel}") from exc
        if stat.S_ISDIR(st.st_mode or 0):
            if sftp.listdir(target):
                raise ValueError("只能删除空目录")
            sftp.rmdir(target)
        else:
            sftp.remove(target)


def search_remote_workspace(
    host_cfg: dict[str, Any],
    query: str,
    ignore_names: set[str],
    is_allowed_file_fn: Callable[[Path], bool],
    max_results: int = 200,
) -> list[dict[str, Any]]:
    needle = query.strip().lower()
    if not needle:
        return []
    root_dir = posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
    ignore_paths = set(_parse_ignore_paths(host_cfg.get("ignore_paths")))
    matches: list[dict[str, Any]] = []

    def _walk(sftp: Any, cur_dir: str, rel_prefix: str, depth: int) -> None:
        if depth > MAX_REMOTE_TREE_DEPTH or len(matches) >= max_results:
            return
        try:
            attrs = sftp.listdir_attr(cur_dir)
        except OSError:
            return
        attrs.sort(key=lambda a: a.filename.lower())
        for attr in attrs:
            if len(matches) >= max_results:
                return
            name = attr.filename
            if name in {".", ".."}:
                continue
            rel = f"{rel_prefix}/{name}" if rel_prefix else name
            if _is_ignored_remote_entry(name, rel, ignore_names, ignore_paths):
                continue
            full = posixpath.join(cur_dir, name)
            mode = attr.st_mode or 0
            if stat.S_ISDIR(mode):
                _walk(sftp, full, rel, depth + 1)
            elif stat.S_ISREG(mode) and is_allowed_file_fn(Path(name)):
                if Path(name).suffix.lower() in {".pdf", ".docx", ".xlsx", ".pptx"}:
                    continue
                if (attr.st_size or 0) > MAX_REMOTE_SEARCH_FILE_SIZE:
                    continue
                try:
                    with sftp.open(full, "rb") as fp:
                        text = fp.read().decode("utf-8")
                except (OSError, UnicodeDecodeError):
                    continue
                for idx, line in enumerate(text.splitlines(), start=1):
                    if needle in line.lower():
                        matches.append({"path": rel, "line": idx, "text": line.strip()[:200]})
                        if len(matches) >= max_results:
                            return

    with open_sftp_session(host_cfg) as sftp:
        _walk(sftp, root_dir, "", 0)
    return matches
