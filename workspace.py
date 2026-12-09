#!/usr/bin/env python3
"""Workspace paths, file tree, search, and history snapshot helpers."""

from __future__ import annotations

import json
import os
import posixpath
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import remote_hosts
from content_tools import validate_content

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEFAULT_DATA_DIR = BASE_DIR / "workspace"

ALLOWED_EXTENSIONS = {
    ".yaml",
    ".yml",
    ".json",
    ".md",
    ".markdown",
    ".txt",
    ".list",
    ".rules",
    ".conf",
    ".ini",
    ".toml",
    ".env",
    ".sh",
    ".py",
}

BINARY_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".bmp",
    ".ico",
    ".heic",
    ".heif",
    ".avif",
    ".tif",
    ".tiff",
    ".zip",
    ".tar",
    ".gz",
    ".tgz",
    ".bz2",
    ".xz",
    ".7z",
    ".rar",
    ".db",
    ".sqlite",
    ".sqlite3",
    ".mmdb",
    ".dat",
    ".mrs",
    ".bin",
    ".exe",
    ".dll",
    ".so",
    ".dylib",
    ".wasm",
    ".o",
    ".a",
    ".pyc",
    ".pyo",
    ".class",
    ".jar",
    ".mp3",
    ".mp4",
    ".mkv",
    ".mov",
    ".avi",
    ".flac",
    ".wav",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".eot",
    ".lockb",
}

READONLY_DOC_EXTENSIONS = {
    ".pdf",
    ".docx",
    ".xlsx",
    ".pptx",
}


def is_readonly_doc(path: str | Path) -> bool:
    return Path(str(path)).suffix.lower() in READONLY_DOC_EXTENSIONS

ALLOWED_DOTFILES = {
    ".gitignore",
    ".env",
    ".bashrc",
    ".zshrc",
    ".profile",
    ".dockerignore",
    ".editorconfig",
}

IGNORE_NAMES = {
    ".git",
    "__pycache__",
    ".DS_Store",
    "node_modules",
    ".venv",
    "venv",
    ".history",
    "@eaDir",
    "#recycle",
    remote_hosts.HOSTS_FILE_NAME,
}
HISTORY_DIR_NAME = ".history"
DEFAULT_HISTORY_MAX_VERSIONS = 20
HISTORY_VERSION_RE = re.compile(r"^\d{8}_\d{6}(?:_\d{2})?$")

def get_data_dir() -> Path:
    raw = os.environ.get("DATA_DIR", "").strip()
    root = Path(raw).expanduser().resolve() if raw else DEFAULT_DATA_DIR.resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def get_auth_password() -> str:
    return os.environ.get("EDITOR_PASSWORD", "").strip()


def is_local_workspace_enabled() -> bool:
    raw = os.environ.get("ENABLE_LOCAL_WORKSPACE", "false").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def is_remote_exec_enabled() -> bool:
    if get_auth_password():
        return True
    raw = os.environ.get("ENABLE_REMOTE_EXEC", "false").strip().lower()
    return raw in {"1", "true", "yes", "on"}


def _require_local_workspace_enabled() -> None:
    if not is_local_workspace_enabled():
        raise ValueError("已关闭本地工作区，请先选择或添加远程主机")


def resolve_safe_path(rel_path: str, data_dir: Path | None = None) -> Path:
    root = (data_dir or get_data_dir()).resolve()
    cleaned = posixpath.normpath("/" + (rel_path or "").replace("\\", "/")).lstrip("/")
    if cleaned in ("", "."):
        return root
    candidate = (root / cleaned).resolve()
    if candidate != root and root not in candidate.parents:
        raise ValueError("非法路径：禁止访问工作目录之外的文件")
    return candidate


def get_history_max_versions() -> int:
    raw = os.environ.get("HISTORY_MAX_VERSIONS", "").strip()
    if not raw:
        return DEFAULT_HISTORY_MAX_VERSIONS
    try:
        val = int(raw)
        return val if val > 0 else DEFAULT_HISTORY_MAX_VERSIONS
    except ValueError:
        return DEFAULT_HISTORY_MAX_VERSIONS


def _ensure_not_history_path(root: Path, target: Path) -> str:
    norm_rel = target.resolve().relative_to(root.resolve()).as_posix()
    if (
        norm_rel == HISTORY_DIR_NAME
        or norm_rel.startswith(f"{HISTORY_DIR_NAME}/")
        or norm_rel == remote_hosts.HOSTS_FILE_NAME
    ):
        raise ValueError("禁止访问内部配置或历史快照目录")
    return norm_rel


def _history_base_dir(root: Path, host_id: str | None = None) -> Path:
    if not host_id or host_id == "local":
        return root / HISTORY_DIR_NAME
    if not remote_hosts.HOST_ID_RE.fullmatch(host_id):
        raise ValueError("非法的远程主机 ID")
    return root / HISTORY_DIR_NAME / host_id


def _remote_history_endpoint_key(host_cfg: dict[str, Any]) -> str:
    host = str(host_cfg.get("host", "")).strip().lower()
    port = int(host_cfg.get("port", 22) or 22)
    return re.sub(r"[^a-zA-Z0-9._-]", "_", f"{host}_{port}")


def _remote_abs_path(host_cfg: dict[str, Any], norm_rel: str) -> str:
    if host_cfg.get("target_type") == "file":
        return posixpath.normpath(host_cfg.get("root_dir", "/") or "/")
    abs_remote, _ = remote_hosts.resolve_remote_path(host_cfg.get("root_dir", "/"), norm_rel)
    return posixpath.normpath(abs_remote)


def _migrate_legacy_remote_history(
    root: Path,
    host_cfg: dict[str, Any],
    abs_remote: str,
    dest_parent: Path,
    filename: str,
) -> None:
    target_host = str(host_cfg.get("host", "")).strip().lower()
    target_port = int(host_cfg.get("port", 22) or 22)
    for h in remote_hosts.list_hosts(root):
        h_id = str(h.get("id", "")).strip()
        if not h_id or not remote_hosts.HOST_ID_RE.fullmatch(h_id):
            continue
        if str(h.get("host", "")).strip().lower() != target_host or int(h.get("port", 22) or 22) != target_port:
            continue
        h_root = posixpath.normpath(h.get("root_dir", "/") or "/")
        if h.get("target_type") == "file":
            if h_root != abs_remote:
                continue
            legacy_rel = posixpath.basename(h_root)
        else:
            if h_root == "/":
                legacy_rel = abs_remote.lstrip("/")
            elif abs_remote.startswith(h_root + "/"):
                legacy_rel = abs_remote[len(h_root) + 1:]
            else:
                continue
        if not legacy_rel:
            continue
        legacy_obj = Path(legacy_rel)
        legacy_parent = root / HISTORY_DIR_NAME / h_id / legacy_obj.parent
        legacy_name = legacy_obj.name
        if not legacy_parent.is_dir() or legacy_name != filename:
            continue
        legacy_entries = _iter_history_entries(legacy_parent, legacy_name)
        legacy_locks = _load_history_locks(legacy_parent, legacy_name)
        if not legacy_entries and not legacy_locks:
            continue
        dest_parent.mkdir(parents=True, exist_ok=True)
        for _, old_path in legacy_entries:
            dest_file = dest_parent / old_path.name
            if not dest_file.exists():
                old_path.replace(dest_file)
            else:
                try:
                    if old_path.read_bytes() == dest_file.read_bytes():
                        old_path.unlink()
                except OSError:
                    pass
        if legacy_locks:
            merged_locks = _load_history_locks(dest_parent, filename) | legacy_locks
            _save_history_locks(dest_parent, filename, merged_locks)
            _save_history_locks(legacy_parent, legacy_name, set())


def _resolve_history_dir(root: Path, norm_rel: str, host_id: str | None = None) -> tuple[Path, str]:
    if not host_id or host_id == "local":
        rel_obj = Path(norm_rel)
        return root / HISTORY_DIR_NAME / rel_obj.parent, rel_obj.name
    host_cfg = remote_hosts.get_host_by_id(root, host_id)
    abs_remote = _remote_abs_path(host_cfg, norm_rel)
    rel_from_root = abs_remote.lstrip("/")
    if not rel_from_root:
        raise ValueError("远程文件路径无效")
    rel_obj = Path(rel_from_root)
    dest_parent = root / HISTORY_DIR_NAME / "_remote" / _remote_history_endpoint_key(host_cfg) / rel_obj.parent
    _migrate_legacy_remote_history(root, host_cfg, abs_remote, dest_parent, rel_obj.name)
    return dest_parent, rel_obj.name


def _format_version_label(version: str) -> str:
    base = f"{version[0:4]}-{version[4:6]}-{version[6:8]} {version[9:11]}:{version[11:13]}:{version[13:15]}"
    if len(version) > 15 and version[15] == "_":
        return f"{base} (#{version[16:]})"
    return base


def _iter_history_entries(history_parent: Path, filename: str) -> list[tuple[str, Path]]:
    if not history_parent.is_dir():
        return []
    prefix = f"{filename}."
    entries: list[tuple[str, Path]] = []
    for item in history_parent.iterdir():
        if not item.is_file() or not item.name.startswith(prefix):
            continue
        ver = item.name[len(prefix):]
        if HISTORY_VERSION_RE.fullmatch(ver):
            entries.append((ver, item))
    entries.sort(key=lambda pair: pair[0], reverse=True)
    return entries


def _history_locks_file(history_parent: Path, filename: str) -> Path:
    return history_parent / f"{filename}.locks.json"


def _load_history_locks(history_parent: Path, filename: str) -> set[str]:
    locks_file = _history_locks_file(history_parent, filename)
    if not locks_file.is_file():
        return set()
    try:
        raw = json.loads(locks_file.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return set()
        return {str(v) for v in raw if isinstance(v, str) and HISTORY_VERSION_RE.fullmatch(v)}
    except Exception:
        return set()


def _save_history_locks(history_parent: Path, filename: str, locks: set[str]) -> None:
    locks_file = _history_locks_file(history_parent, filename)
    if not locks:
        try:
            if locks_file.exists():
                locks_file.unlink()
        except OSError:
            pass
        return
    history_parent.mkdir(parents=True, exist_ok=True)
    locks_file.write_text(json.dumps(sorted(locks), ensure_ascii=False), encoding="utf-8")


def _prune_history_snapshots(history_parent: Path, filename: str, max_versions: int) -> None:
    entries = _iter_history_entries(history_parent, filename)
    locks = _load_history_locks(history_parent, filename)
    unlocked = [(ver, path) for ver, path in entries if ver not in locks]
    for _, old_path in unlocked[max_versions:]:
        try:
            old_path.unlink()
        except OSError:
            pass
    existing_vers = {ver for ver, _ in entries}
    cleaned_locks = locks & existing_vers
    if cleaned_locks != locks:
        _save_history_locks(history_parent, filename, cleaned_locks)


def create_history_snapshot_from_content(
    root: Path,
    norm_rel: str,
    old_content: str,
    new_content: str | None = None,
    host_id: str | None = None,
) -> str | None:
    if new_content is not None and old_content == new_content:
        return None

    history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
    history_parent.mkdir(parents=True, exist_ok=True)

    base_ver = datetime.now().strftime("%Y%m%d_%H%M%S")
    version = base_ver
    snapshot_path = history_parent / f"{filename}.{version}"
    if snapshot_path.exists():
        for idx in range(1, 100):
            candidate_ver = f"{base_ver}_{idx:02d}"
            candidate_path = history_parent / f"{filename}.{candidate_ver}"
            if not candidate_path.exists():
                version = candidate_ver
                snapshot_path = candidate_path
                break

    snapshot_path.write_text(old_content, encoding="utf-8")
    _prune_history_snapshots(history_parent, filename, get_history_max_versions())
    return version


def create_history_snapshot(root: Path, target: Path, new_content: str | None = None) -> str | None:
    if not target.is_file():
        return None
    norm_rel = _ensure_not_history_path(root, target)
    try:
        old_content = target.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    return create_history_snapshot_from_content(root, norm_rel, old_content, new_content=new_content)


def _normalize_rel_for_host(root: Path, rel_path: str, host_id: str | None = None) -> tuple[str, Path | None]:
    if not host_id or host_id == "local":
        _require_local_workspace_enabled()
        target = resolve_safe_path(rel_path, root)
        if target == root:
            raise ValueError("文件路径不能为空")
        return _ensure_not_history_path(root, target), target
    host_cfg = remote_hosts.get_host_by_id(root, host_id)
    if host_cfg.get("target_type") == "file":
        norm_rel = posixpath.basename(posixpath.normpath(host_cfg.get("root_dir", "/") or "/"))
        if not norm_rel:
            raise ValueError("远程文件路径无效")
        return norm_rel, None
    _, norm_rel = remote_hosts.resolve_remote_path(host_cfg.get("root_dir", "/"), rel_path)
    if not norm_rel:
        raise ValueError("文件路径不能为空")
    return norm_rel, None


def list_history_snapshots(root: Path, rel_path: str, host_id: str | None = None) -> list[dict[str, Any]]:
    norm_rel, _ = _normalize_rel_for_host(root, rel_path, host_id=host_id)
    history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
    locks = _load_history_locks(history_parent, filename)
    versions: list[dict[str, Any]] = []
    for ver, item in _iter_history_entries(history_parent, filename):
        stat = item.stat()
        versions.append(
            {
                "version": ver,
                "label": _format_version_label(ver),
                "size": stat.st_size,
                "mtime": int(stat.st_mtime),
                "locked": ver in locks,
            }
        )
    return versions


def read_history_snapshot(
    root: Path, rel_path: str, version: str, host_id: str | None = None
) -> tuple[str, Path | None, Path, str]:
    if not HISTORY_VERSION_RE.fullmatch(version):
        raise ValueError("非法的历史版本标识")
    norm_rel, target = _normalize_rel_for_host(root, rel_path, host_id=host_id)
    history_root = (root / HISTORY_DIR_NAME).resolve()
    history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
    snapshot_path = (history_parent / f"{filename}.{version}").resolve()
    if history_root not in snapshot_path.parents or not snapshot_path.is_file():
        raise ValueError("指定的历史快照不存在")
    return snapshot_path.read_text(encoding="utf-8"), target, snapshot_path, norm_rel


def restore_history_snapshot(
    root: Path, rel_path: str, version: str, host_id: str | None = None
) -> dict[str, Any]:
    snapshot_content, target, _, norm_rel = read_history_snapshot(root, rel_path, version, host_id=host_id)
    if not host_id or host_id == "local":
        assert target is not None
        if target.is_file():
            create_history_snapshot(root, target, new_content=snapshot_content)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(snapshot_content, encoding="utf-8")
    else:
        host_cfg = remote_hosts.get_host_by_id(root, host_id)
        old_content, _ = remote_hosts.write_remote_file(host_cfg, norm_rel, snapshot_content)
        if old_content is not None:
            create_history_snapshot_from_content(
                root, norm_rel, old_content, new_content=snapshot_content, host_id=host_id
            )
    return {
        "ok": True,
        "path": norm_rel,
        "version": version,
        "content": snapshot_content,
        "validation": validate_content(norm_rel, snapshot_content),
    }


def set_history_snapshot_lock(
    root: Path, rel_path: str, version: str, locked: bool, host_id: str | None = None
) -> dict[str, Any]:
    _, _, _, norm_rel = read_history_snapshot(root, rel_path, version, host_id=host_id)
    history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
    locks = _load_history_locks(history_parent, filename)
    if locked:
        locks.add(version)
    else:
        locks.discard(version)
    existing_vers = {ver for ver, _ in _iter_history_entries(history_parent, filename)}
    _save_history_locks(history_parent, filename, locks & existing_vers)
    return {
        "ok": True,
        "path": norm_rel,
        "version": version,
        "locked": bool(locked),
    }


def delete_history_snapshot(
    root: Path, rel_path: str, version: str | None = None, host_id: str | None = None
) -> tuple[int, int]:
    if version:
        _, _, snapshot_path, norm_rel = read_history_snapshot(root, rel_path, version, host_id=host_id)
        history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
        locks = _load_history_locks(history_parent, filename)
        if version in locks:
            raise ValueError("该版本已锁定，请先解锁后再删除")
        snapshot_path.unlink()
        return 1, 0
    norm_rel, _ = _normalize_rel_for_host(root, rel_path, host_id=host_id)
    history_parent, filename = _resolve_history_dir(root, norm_rel, host_id=host_id)
    locks = _load_history_locks(history_parent, filename)
    deleted = 0
    skipped_locked = 0
    remaining_vers: set[str] = set()
    for ver, item in _iter_history_entries(history_parent, filename):
        if ver in locks:
            skipped_locked += 1
            remaining_vers.add(ver)
            continue
        item.unlink()
        deleted += 1
    _save_history_locks(history_parent, filename, locks & remaining_vers)
    return deleted, skipped_locked


def is_allowed_file(path: Path) -> bool:
    suffix = path.suffix.lower()
    if path.name.startswith("."):
        return path.name in ALLOWED_DOTFILES or suffix in ALLOWED_EXTENSIONS
    return suffix not in BINARY_EXTENSIONS


def build_file_tree(root: Path, current: Path | None = None) -> list[dict[str, Any]]:
    target = current or root
    items: list[dict[str, Any]] = []
    try:
        entries = sorted(
            target.iterdir(),
            key=lambda p: (not p.is_dir(), p.name.lower()),
        )
    except OSError:
        return items

    for entry in entries:
        if entry.name in IGNORE_NAMES:
            continue
        rel = entry.relative_to(root).as_posix()
        if entry.is_dir():
            items.append(
                {
                    "name": entry.name,
                    "path": rel,
                    "type": "dir",
                    "children": build_file_tree(root, entry),
                }
            )
        elif entry.is_file() and is_allowed_file(entry):
            stat = entry.stat()
            items.append(
                {
                    "name": entry.name,
                    "path": rel,
                    "type": "file",
                    "ext": entry.suffix.lower(),
                    "size": stat.st_size,
                    "mtime": int(stat.st_mtime),
                }
            )
    return items

def search_in_workspace(root: Path, query: str, max_results: int = 200) -> list[dict[str, Any]]:
    needle = query.strip().lower()
    if not needle:
        return []
    matches: list[dict[str, Any]] = []
    for path in sorted(root.rglob("*")):
        if any(part in IGNORE_NAMES for part in path.parts):
            continue
        if not path.is_file() or not is_allowed_file(path) or is_readonly_doc(path):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        rel = path.relative_to(root).as_posix()
        for idx, line in enumerate(text.splitlines(), start=1):
            if needle in line.lower():
                matches.append(
                    {
                        "path": rel,
                        "line": idx,
                        "text": line.strip()[:200],
                    }
                )
                if len(matches) >= max_results:
                    return matches
    return matches
