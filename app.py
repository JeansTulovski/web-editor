#!/usr/bin/env python3
"""Lightweight local Web Config & Rule Editor (Python stdlib + optional PyYAML)."""

from __future__ import annotations

import base64
import hmac
import json
import mimetypes
import os
import posixpath
import re
import subprocess
import urllib.parse
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

try:
    import yaml  # type: ignore
except ImportError:  # pragma: no cover
    yaml = None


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

IGNORE_NAMES = {".git", "__pycache__", ".DS_Store", "node_modules", ".venv", "venv", ".history"}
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
    if norm_rel == HISTORY_DIR_NAME or norm_rel.startswith(f"{HISTORY_DIR_NAME}/"):
        raise ValueError("禁止访问历史快照目录")
    return norm_rel


def _resolve_history_dir(root: Path, norm_rel: str) -> tuple[Path, str]:
    rel_obj = Path(norm_rel)
    history_parent = root / HISTORY_DIR_NAME / rel_obj.parent
    return history_parent, rel_obj.name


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


def _prune_history_snapshots(history_parent: Path, filename: str, max_versions: int) -> None:
    entries = _iter_history_entries(history_parent, filename)
    for _, old_path in entries[max_versions:]:
        try:
            old_path.unlink()
        except OSError:
            pass


def create_history_snapshot(root: Path, target: Path, new_content: str | None = None) -> str | None:
    if not target.is_file():
        return None
    norm_rel = _ensure_not_history_path(root, target)
    try:
        old_content = target.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    if new_content is not None and old_content == new_content:
        return None

    history_parent, filename = _resolve_history_dir(root, norm_rel)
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


def list_history_snapshots(root: Path, rel_path: str) -> list[dict[str, Any]]:
    target = resolve_safe_path(rel_path, root)
    if target == root:
        raise ValueError("文件路径不能为空")
    norm_rel = _ensure_not_history_path(root, target)
    history_parent, filename = _resolve_history_dir(root, norm_rel)
    versions: list[dict[str, Any]] = []
    for ver, item in _iter_history_entries(history_parent, filename):
        stat = item.stat()
        versions.append(
            {
                "version": ver,
                "label": _format_version_label(ver),
                "size": stat.st_size,
                "mtime": int(stat.st_mtime),
            }
        )
    return versions


def read_history_snapshot(root: Path, rel_path: str, version: str) -> tuple[str, Path, Path]:
    if not HISTORY_VERSION_RE.fullmatch(version):
        raise ValueError("非法的历史版本标识")
    target = resolve_safe_path(rel_path, root)
    if target == root:
        raise ValueError("文件路径不能为空")
    norm_rel = _ensure_not_history_path(root, target)
    history_root = (root / HISTORY_DIR_NAME).resolve()
    history_parent, filename = _resolve_history_dir(root, norm_rel)
    snapshot_path = (history_parent / f"{filename}.{version}").resolve()
    if history_root not in snapshot_path.parents or not snapshot_path.is_file():
        raise ValueError("指定的历史快照不存在")
    return snapshot_path.read_text(encoding="utf-8"), target, snapshot_path


def restore_history_snapshot(root: Path, rel_path: str, version: str) -> dict[str, Any]:
    snapshot_content, target, _ = read_history_snapshot(root, rel_path, version)
    norm_rel = _ensure_not_history_path(root, target)
    if target.is_file():
        create_history_snapshot(root, target, new_content=snapshot_content)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(snapshot_content, encoding="utf-8")
    return {
        "ok": True,
        "path": norm_rel,
        "version": version,
        "content": snapshot_content,
        "validation": validate_content(norm_rel, snapshot_content),
    }


def is_allowed_file(path: Path) -> bool:
    if path.name.startswith(".") and path.suffix not in ALLOWED_EXTENSIONS:
        return path.name in {".gitignore", ".env"}
    return path.suffix.lower() in ALLOWED_EXTENSIONS or path.suffix == ""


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


def validate_content(path_str: str, content: str) -> dict[str, Any]:
    ext = Path(path_str).suffix.lower()
    if ext == ".json":
        try:
            json.loads(content or "{}")
            return {"valid": True, "format": "json", "message": "JSON 语法校验通过"}
        except json.JSONDecodeError as exc:
            return {
                "valid": False,
                "format": "json",
                "message": f"JSON 错误（第 {exc.lineno} 行，第 {exc.colno} 列）: {exc.msg}",
                "line": exc.lineno,
                "column": exc.colno,
            }

    if ext in {".yaml", ".yml"}:
        if yaml is None:
            return {
                "valid": True,
                "format": "yaml",
                "warning": True,
                "message": "未安装 PyYAML，已跳过深度 YAML 语法校验",
            }
        try:
            yaml.safe_load(content or "")
            return {"valid": True, "format": "yaml", "message": "YAML 语法校验通过"}
        except yaml.YAMLError as exc:
            mark = getattr(exc, "problem_mark", None)
            line = (mark.line + 1) if mark else None
            col = (mark.column + 1) if mark else None
            loc = f"（第 {line} 行，第 {col} 列）" if line else ""
            return {
                "valid": False,
                "format": "yaml",
                "message": f"YAML 错误{loc}: {getattr(exc, 'problem', str(exc))}",
                "line": line,
                "column": col,
            }

    if ext in {".list", ".rules", ".txt"}:
        stats = analyze_rules(content)
        msg = f"共 {stats['active_count']} 条有效规则，{stats['comment_count']} 条注释"
        if stats["duplicate_count"] > 0:
            msg += f"，发现 {stats['duplicate_count']} 条重复规则"
        return {
            "valid": True,
            "format": "rules",
            "warning": stats["duplicate_count"] > 0,
            "message": msg,
            "stats": stats,
        }

    return {"valid": True, "format": ext.lstrip(".") or "text", "message": "文本格式正常"}


def analyze_rules(content: str) -> dict[str, Any]:
    lines = content.splitlines()
    seen: dict[str, int] = {}
    duplicates: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []
    active_count = 0
    comment_count = 0

    for idx, raw in enumerate(lines, start=1):
        stripped = raw.strip()
        if not stripped:
            entries.append({"line": idx, "raw": raw, "kind": "empty", "rule": "", "duplicate": False})
            continue
        if stripped.startswith("#") or stripped.startswith("//") or stripped.startswith(";"):
            comment_count += 1
            entries.append({"line": idx, "raw": raw, "kind": "comment", "rule": stripped, "duplicate": False})
            continue

        active_count += 1
        norm = re.sub(r"\s+", "", stripped).lower()
        is_dup = norm in seen
        if is_dup:
            duplicates.append({"line": idx, "first_line": seen[norm], "rule": stripped})
        else:
            seen[norm] = idx

        entries.append(
            {
                "line": idx,
                "raw": raw,
                "kind": "rule",
                "rule": stripped,
                "duplicate": is_dup,
                "first_line": seen[norm] if is_dup else idx,
            }
        )

    return {
        "total_lines": len(lines),
        "active_count": active_count,
        "comment_count": comment_count,
        "duplicate_count": len(duplicates),
        "duplicates": duplicates,
        "entries": entries,
    }


def deduplicate_rules(content: str, sort_rules: bool = False) -> tuple[str, int]:
    lines = content.splitlines()
    seen: set[str] = set()
    kept_comments: list[str] = []
    kept_rules: list[str] = []
    output: list[str] = []
    removed = 0

    for raw in lines:
        stripped = raw.strip()
        if not stripped:
            if not sort_rules:
                output.append(raw)
            continue
        if stripped.startswith("#") or stripped.startswith("//") or stripped.startswith(";"):
            if sort_rules:
                kept_comments.append(raw)
            else:
                output.append(raw)
            continue

        norm = re.sub(r"\s+", "", stripped).lower()
        if norm in seen:
            removed += 1
            continue
        seen.add(norm)
        if sort_rules:
            kept_rules.append(stripped)
        else:
            output.append(stripped)

    if sort_rules:
        kept_rules.sort(key=lambda s: s.lower())
        merged = kept_comments + ([""] if kept_comments and kept_rules else []) + kept_rules
        result = "\n".join(merged)
    else:
        result = "\n".join(output)

    if content.endswith("\n") and result:
        result += "\n"
    return result, removed


def format_content(path_str: str, content: str) -> str:
    ext = Path(path_str).suffix.lower()
    if ext == ".json":
        obj = json.loads(content or "{}")
        return json.dumps(obj, ensure_ascii=False, indent=2) + "\n"
    if ext in {".yaml", ".yml"}:
        if yaml is None:
            raise ValueError("未安装 PyYAML，无法格式化 YAML")
        obj = yaml.safe_load(content or "")
        return yaml.safe_dump(obj, allow_unicode=True, sort_keys=False, indent=2)
    raise ValueError("仅支持 JSON 和 YAML 文件的自动格式化")


def search_in_workspace(root: Path, query: str, max_results: int = 200) -> list[dict[str, Any]]:
    needle = query.strip().lower()
    if not needle:
        return []
    matches: list[dict[str, Any]] = []
    for path in sorted(root.rglob("*")):
        if any(part in IGNORE_NAMES for part in path.parts):
            continue
        if not path.is_file() or not is_allowed_file(path):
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


def run_git(root: Path, args: list[str], timeout: int = 20) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    return proc.returncode, proc.stdout.strip(), proc.stderr.strip()


def get_git_status(root: Path) -> dict[str, Any]:
    if not (root / ".git").exists():
        return {"is_repo": False, "message": "当前工作目录尚未初始化 Git 仓库"}
    code, branch, err = run_git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    if code != 0:
        return {"is_repo": False, "message": err or "无法读取 Git 状态"}
    _, status_out, _ = run_git(root, ["status", "--porcelain"])
    changes = [line for line in status_out.splitlines() if line.strip()]
    _, remote_out, _ = run_git(root, ["remote"])
    return {
        "is_repo": True,
        "branch": branch,
        "has_remote": bool(remote_out.strip()),
        "changes": changes,
        "dirty": len(changes) > 0,
    }


def sync_git(root: Path, message: str, push: bool = True, pull_first: bool = False) -> dict[str, Any]:
    status = get_git_status(root)
    if not status.get("is_repo"):
        raise ValueError(status.get("message", "当前目录不是 Git 仓库"))

    logs: list[str] = []
    if pull_first and status.get("has_remote"):
        code, out, err = run_git(root, ["pull", "--rebase"])
        if code != 0:
            raise ValueError(f"git pull 失败: {err or out}")
        logs.append(out or "git pull 完成")

    if status.get("dirty"):
        code, _, err = run_git(root, ["add", "-A"])
        if code != 0:
            raise ValueError(f"git add 失败: {err}")
        commit_msg = message.strip() or "chore: update config via web editor"
        code, out, err = run_git(root, ["commit", "-m", commit_msg])
        if code != 0 and "nothing to commit" not in (out + err).lower():
            raise ValueError(f"git commit 失败: {err or out}")
        logs.append(out or f"已提交: {commit_msg}")
    else:
        logs.append("工作区无未提交改动")

    if push and status.get("has_remote"):
        code, out, err = run_git(root, ["push"], timeout=30)
        if code != 0:
            raise ValueError(f"git push 失败: {err or out}")
        logs.append(out or err or "git push 成功")

    return {"ok": True, "logs": logs, "status": get_git_status(root)}


class EditorHandler(BaseHTTPRequestHandler):
    server_version = "LocalWebEditor/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return

    def _check_auth(self) -> bool:
        expected = get_auth_password()
        if not expected:
            return True
        auth_header = self.headers.get("Authorization", "")
        if auth_header.startswith("Basic "):
            try:
                decoded = base64.b64decode(auth_header[6:]).decode("utf-8")
                _, _, pwd = decoded.partition(":")
                if hmac.compare_digest(pwd, expected):
                    return True
            except Exception:
                pass
        self.send_response(HTTPStatus.UNAUTHORIZED)
        self.send_header("WWW-Authenticate", 'Basic realm="Local Web Editor"')
        self.end_headers()
        return False

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        if not self._check_auth():
            return

        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        root = get_data_dir()

        if parsed.path == "/api/files":
            self._send_json(
                HTTPStatus.OK,
                {"root": str(root), "tree": build_file_tree(root), "yaml_enabled": yaml is not None},
            )
            return

        if parsed.path == "/api/file":
            rel = (params.get("path") or [""])[0]
            try:
                target = resolve_safe_path(rel, root)
                if not target.is_file():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "文件不存在"})
                    return
                content = target.read_text(encoding="utf-8")
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "path": rel,
                        "content": content,
                        "validation": validate_content(rel, content),
                    },
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/search":
            q = (params.get("q") or [""])[0]
            self._send_json(HTTPStatus.OK, {"results": search_in_workspace(root, q)})
            return

        if parsed.path == "/api/git/status":
            self._send_json(HTTPStatus.OK, get_git_status(root))
            return

        if parsed.path == "/api/history":
            rel = (params.get("path") or [""])[0]
            try:
                self._send_json(HTTPStatus.OK, {"path": rel, "versions": list_history_snapshots(root, rel)})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/history/content":
            rel = (params.get("path") or [""])[0]
            version = (params.get("version") or [""])[0]
            try:
                content, _, _ = read_history_snapshot(root, rel, version)
                self._send_json(HTTPStatus.OK, {"path": rel, "version": version, "content": content})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self._serve_static(parsed.path)

    def do_POST(self) -> None:  # noqa: N802
        if not self._check_auth():
            return

        parsed = urllib.parse.urlparse(self.path)
        root = get_data_dir()

        try:
            body = self._read_json()
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "请求体不是合法 JSON"})
            return

        try:
            if parsed.path == "/api/file":
                rel = str(body.get("path", "")).strip()
                if not rel:
                    raise ValueError("文件路径不能为空")
                content = str(body.get("content", ""))
                target = resolve_safe_path(rel, root)
                _ensure_not_history_path(root, target)
                snapshot = create_history_snapshot(root, target, new_content=content) if target.is_file() else None
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content, encoding="utf-8")
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True, "path": rel, "snapshot": snapshot, "validation": validate_content(rel, content)},
                )
                return

            if parsed.path == "/api/history/restore":
                rel = str(body.get("path", "")).strip()
                version = str(body.get("version", "")).strip()
                if not rel or not version:
                    raise ValueError("文件路径和版本标识不能为空")
                self._send_json(HTTPStatus.OK, restore_history_snapshot(root, rel, version))
                return

            if parsed.path == "/api/mkdir":
                rel = str(body.get("path", "")).strip()
                if not rel:
                    raise ValueError("目录路径不能为空")
                target = resolve_safe_path(rel, root)
                target.mkdir(parents=True, exist_ok=True)
                self._send_json(HTTPStatus.OK, {"ok": True, "path": rel})
                return

            if parsed.path == "/api/validate":
                rel = str(body.get("path", ""))
                content = str(body.get("content", ""))
                self._send_json(HTTPStatus.OK, validate_content(rel, content))
                return

            if parsed.path == "/api/format":
                rel = str(body.get("path", ""))
                content = str(body.get("content", ""))
                formatted = format_content(rel, content)
                self._send_json(HTTPStatus.OK, {"content": formatted, "validation": validate_content(rel, formatted)})
                return

            if parsed.path == "/api/rules/analyze":
                content = str(body.get("content", ""))
                self._send_json(HTTPStatus.OK, analyze_rules(content))
                return

            if parsed.path == "/api/rules/dedup":
                content = str(body.get("content", ""))
                sort_rules = bool(body.get("sort", False))
                new_content, removed = deduplicate_rules(content, sort_rules=sort_rules)
                self._send_json(
                    HTTPStatus.OK,
                    {"content": new_content, "removed": removed, "analysis": analyze_rules(new_content)},
                )
                return

            if parsed.path == "/api/git/sync":
                message = str(body.get("message", ""))
                push = bool(body.get("push", True))
                pull_first = bool(body.get("pull_first", False))
                self._send_json(HTTPStatus.OK, sync_git(root, message=message, push=push, pull_first=pull_first))
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "未知接口"})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

    def do_DELETE(self) -> None:  # noqa: N802
        if not self._check_auth():
            return

        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/file":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "未知接口"})
            return

        params = urllib.parse.parse_qs(parsed.query)
        rel = (params.get("path") or [""])[0]
        root = get_data_dir()
        try:
            target = resolve_safe_path(rel, root)
            if target == root:
                raise ValueError("禁止删除根目录")
            if target.is_file():
                target.unlink()
            elif target.is_dir():
                if any(target.iterdir()):
                    raise ValueError("只能删除空目录")
                target.rmdir()
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "目标不存在"})
                return
            self._send_json(HTTPStatus.OK, {"ok": True})
        except Exception as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})

    def _serve_static(self, req_path: str) -> None:
        clean = "index.html" if req_path in ("/", "") else req_path.lstrip("/")
        target = (STATIC_DIR / clean).resolve()
        if target != STATIC_DIR and STATIC_DIR not in target.parents:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{ctype or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main() -> None:
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8080"))
    server = ThreadingHTTPServer((host, port), EditorHandler)
    print(f"Local Web Editor running on http://{host}:{port} (DATA_DIR={get_data_dir()})")
    server.serve_forever()


if __name__ == "__main__":
    main()
