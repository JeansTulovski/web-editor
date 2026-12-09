#!/usr/bin/env python3
"""Lightweight local Web Config & Rule Editor (Python stdlib + optional PyYAML)."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import mimetypes
import os
import subprocess
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import content_tools
import git_update
import office_preview
import remote_hosts
import workspace

BASE_DIR = workspace.BASE_DIR
STATIC_DIR = workspace.STATIC_DIR
DEFAULT_DATA_DIR = workspace.DEFAULT_DATA_DIR
HISTORY_DIR_NAME = workspace.HISTORY_DIR_NAME

# Compatibility re-exports for tests and callers
get_data_dir = workspace.get_data_dir
get_auth_password = workspace.get_auth_password
is_local_workspace_enabled = workspace.is_local_workspace_enabled
is_remote_exec_enabled = workspace.is_remote_exec_enabled
_require_local_workspace_enabled = workspace._require_local_workspace_enabled
_ensure_not_history_path = workspace._ensure_not_history_path
IGNORE_NAMES = workspace.IGNORE_NAMES
resolve_safe_path = workspace.resolve_safe_path
_normalize_rel_for_host = workspace._normalize_rel_for_host
create_history_snapshot = workspace.create_history_snapshot
create_history_snapshot_from_content = workspace.create_history_snapshot_from_content
list_history_snapshots = workspace.list_history_snapshots
read_history_snapshot = workspace.read_history_snapshot
restore_history_snapshot = workspace.restore_history_snapshot
set_history_snapshot_lock = workspace.set_history_snapshot_lock
delete_history_snapshot = workspace.delete_history_snapshot
is_allowed_file = workspace.is_allowed_file
is_readonly_doc = workspace.is_readonly_doc
build_file_tree = workspace.build_file_tree
search_in_workspace = workspace.search_in_workspace

validate_content = content_tools.validate_content
yaml = content_tools.yaml
analyze_rules = content_tools.analyze_rules
deduplicate_rules = content_tools.deduplicate_rules
format_content = content_tools.format_content

get_git_status = git_update.get_git_status
sync_git = git_update.sync_git
check_app_update = git_update.check_app_update


_RAW_MIME_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def _safe_history_count(root: Path, norm_rel: str, host_id: str) -> int:
    try:
        return len(list_history_snapshots(root, norm_rel, host_id=host_id))
    except Exception:
        return 0


SESSION_COOKIE_NAME = "editor_session"
SESSION_REMEMBER_SECONDS = 30 * 24 * 3600
SESSION_EPHEMERAL_SECONDS = 24 * 3600
_LOGIN_FAILURES: dict[str, list[float]] = {}


def _make_session_token(password: str, ttl_seconds: int) -> str:
    exp = int(time.time()) + ttl_seconds
    sig = hmac.new(password.encode("utf-8"), f"v1:{exp}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{exp}.{sig}"


def _verify_session_token(password: str, token: str) -> bool:
    if not token or "." not in token:
        return False
    exp_str, _, sig = token.partition(".")
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if exp <= int(time.time()):
        return False
    expected_sig = hmac.new(password.encode("utf-8"), f"v1:{exp}".encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, sig)


def _extract_cookie(cookie_header: str, name: str) -> str:
    for part in cookie_header.split(";"):
        k, sep, v = part.strip().partition("=")
        if sep and k.strip() == name:
            return v.strip().strip('"')
    return ""


class EditorHandler(BaseHTTPRequestHandler):
    server_version = "LocalWebEditor/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return

    def _is_authenticated(self) -> bool:
        expected = get_auth_password()
        if not expected:
            return True
        cookie_header = self.headers.get("Cookie", "")
        if cookie_header:
            token = _extract_cookie(cookie_header, SESSION_COOKIE_NAME)
            if token and _verify_session_token(expected, token):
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
        return False

    def _check_auth(self) -> bool:
        if self._is_authenticated():
            return True
        self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "请先登录", "auth_required": True})
        return False

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        max_body = remote_hosts.get_max_file_size_bytes() + 2 * 1024 * 1024
        if length < 0 or length > max_body:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        root = get_data_dir()

        if parsed.path == "/api/auth/status":
            self._send_json(
                HTTPStatus.OK,
                {
                    "auth_required": bool(get_auth_password()),
                    "authenticated": self._is_authenticated(),
                },
            )
            return

        if not parsed.path.startswith("/api/"):
            self._serve_static(parsed.path)
            return

        if not self._check_auth():
            return

        if parsed.path == "/api/hosts":
            self._send_json(
                HTTPStatus.OK,
                {
                    "hosts": remote_hosts.list_hosts(root),
                    "paramiko_enabled": remote_hosts.is_paramiko_available(),
                    "local_workspace_enabled": is_local_workspace_enabled(),
                    "remote_exec_enabled": is_remote_exec_enabled(),
                },
            )
            return

        if parsed.path == "/api/files":
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                if host_id == "local":
                    _require_local_workspace_enabled()
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "host": "local",
                            "root": str(root),
                            "tree": build_file_tree(root),
                            "yaml_enabled": yaml is not None,
                        },
                    )
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    tree = remote_hosts.build_remote_file_tree(host_cfg, IGNORE_NAMES, is_allowed_file)
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "host": host_id,
                            "root": f"{host_cfg['username']}@{host_cfg['host']}:{host_cfg['root_dir']}",
                            "tree": tree,
                            "yaml_enabled": yaml is not None,
                        },
                    )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/file":
            rel = (params.get("path") or [""])[0]
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                if host_id == "local":
                    _require_local_workspace_enabled()
                    target = resolve_safe_path(rel, root)
                    _ensure_not_history_path(root, target)
                    if not target.is_file():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "文件不存在"})
                        return
                    norm_rel = rel
                    ext = target.suffix.lower()
                    if is_readonly_doc(norm_rel):
                        max_preview = remote_hosts.get_max_preview_file_size_bytes()
                        file_size = target.stat().st_size
                        if file_size > max_preview:
                            raise ValueError(
                                f"文件过大（{file_size / (1024 * 1024):.1f} MB），超过预览上限 {max_preview // (1024 * 1024)} MB"
                            )
                        raw_url = f"/api/raw?path={urllib.parse.quote(norm_rel)}&host={urllib.parse.quote(host_id)}"
                        if ext == ".pdf":
                            self._send_json(
                                HTTPStatus.OK,
                                {
                                    "host": host_id,
                                    "path": norm_rel,
                                    "content": "",
                                    "readonly": True,
                                    "doc_type": "pdf",
                                    "raw_url": raw_url,
                                    "size": file_size,
                                    "history_count": 0,
                                    "validation": {"valid": True, "message": "PDF 只读预览"},
                                },
                            )
                            return
                        doc_data = office_preview.parse_office_document(ext, target.read_bytes())
                        self._send_json(
                            HTTPStatus.OK,
                            {
                                "host": host_id,
                                "path": norm_rel,
                                "content": "",
                                "readonly": True,
                                "doc_type": ext.lstrip("."),
                                "doc_data": doc_data,
                                "raw_url": raw_url,
                                "size": file_size,
                                "history_count": 0,
                                "validation": {"valid": True, "message": f"{ext.upper()} 办公文档只读预览"},
                            },
                        )
                        return

                    max_bytes = remote_hosts.get_max_file_size_bytes()
                    file_size = target.stat().st_size
                    if file_size > max_bytes:
                        raise ValueError(
                            f"文件过大（{file_size / (1024 * 1024):.1f} MB），超过编辑上限 {max_bytes // (1024 * 1024)} MB"
                        )
                    content = target.read_text(encoding="utf-8")
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    probe_name = host_cfg.get("root_dir", "/") if host_cfg.get("target_type") == "file" else rel
                    if is_readonly_doc(probe_name):
                        max_preview = remote_hosts.get_max_preview_file_size_bytes()
                        ext = Path(probe_name).suffix.lower()
                        if ext == ".pdf":
                            file_size, norm_rel = remote_hosts.stat_remote_file(host_cfg, rel)
                            if file_size > max_preview:
                                raise ValueError(
                                    f"远程文件过大（{file_size / (1024 * 1024):.1f} MB），超过预览上限 {max_preview // (1024 * 1024)} MB"
                                )
                            raw_url = f"/api/raw?path={urllib.parse.quote(norm_rel)}&host={urllib.parse.quote(host_id)}"
                            self._send_json(
                                HTTPStatus.OK,
                                {
                                    "host": host_id,
                                    "path": norm_rel,
                                    "content": "",
                                    "readonly": True,
                                    "doc_type": "pdf",
                                    "raw_url": raw_url,
                                    "size": file_size,
                                    "history_count": 0,
                                    "validation": {"valid": True, "message": "PDF 只读预览"},
                                },
                            )
                            return
                        raw_bytes, norm_rel = remote_hosts.read_remote_file_bytes(host_cfg, rel, max_bytes=max_preview)
                        doc_data = office_preview.parse_office_document(ext, raw_bytes)
                        raw_url = f"/api/raw?path={urllib.parse.quote(norm_rel)}&host={urllib.parse.quote(host_id)}"
                        self._send_json(
                            HTTPStatus.OK,
                            {
                                "host": host_id,
                                "path": norm_rel,
                                "content": "",
                                "readonly": True,
                                "doc_type": ext.lstrip("."),
                                "doc_data": doc_data,
                                "raw_url": raw_url,
                                "size": len(raw_bytes),
                                "history_count": 0,
                                "validation": {"valid": True, "message": f"{ext.upper()} 办公文档只读预览"},
                            },
                        )
                        return
                    content, norm_rel = remote_hosts.read_remote_file(host_cfg, rel)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "host": host_id,
                        "path": norm_rel,
                        "content": content,
                        "readonly": False,
                        "history_count": _safe_history_count(root, norm_rel, host_id),
                        "validation": validate_content(norm_rel, content),
                    },
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/raw":
            rel = (params.get("path") or [""])[0]
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            download = (params.get("download") or ["0"])[0] in {"1", "true"}
            try:
                max_preview = remote_hosts.get_max_preview_file_size_bytes()
                if host_id == "local":
                    _require_local_workspace_enabled()
                    target = resolve_safe_path(rel, root)
                    _ensure_not_history_path(root, target)
                    if not target.is_file():
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "文件不存在"})
                        return
                    norm_rel = rel
                    if not is_readonly_doc(norm_rel):
                        raise ValueError("仅支持只读办公文档或 PDF 的二进制预览")
                    file_size = target.stat().st_size
                    if file_size > max_preview:
                        raise ValueError(
                            f"文件过大（{file_size / (1024 * 1024):.1f} MB），超过预览上限 {max_preview // (1024 * 1024)} MB"
                        )
                    raw_bytes = target.read_bytes()
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    probe_name = host_cfg.get("root_dir", "/") if host_cfg.get("target_type") == "file" else rel
                    if not is_readonly_doc(probe_name):
                        raise ValueError("仅支持只读办公文档或 PDF 的二进制预览")
                    raw_bytes, norm_rel = remote_hosts.read_remote_file_bytes(host_cfg, rel, max_bytes=max_preview)

                ext = Path(norm_rel).suffix.lower()
                mime = _RAW_MIME_TYPES.get(ext, "application/octet-stream")
                filename = Path(norm_rel).name or "document"
                disp_type = "attachment" if download else "inline"
                encoded_name = urllib.parse.quote(filename)
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.send_header("Content-Disposition", f"{disp_type}; filename*=UTF-8''{encoded_name}")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(raw_bytes)
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/search":
            q = (params.get("q") or [""])[0]
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                if host_id == "local":
                    _require_local_workspace_enabled()
                    results = search_in_workspace(root, q)
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    results = remote_hosts.search_remote_workspace(host_cfg, q, IGNORE_NAMES, is_allowed_file)
                self._send_json(HTTPStatus.OK, {"results": results})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/git/status":
            if not is_local_workspace_enabled():
                self._send_json(HTTPStatus.OK, {"is_repo": False, "message": "已关闭本地工作区"})
                return
            self._send_json(HTTPStatus.OK, get_git_status(root))
            return

        if parsed.path == "/api/version/check":
            force = (params.get("refresh") or ["0"])[0] in {"1", "true"}
            self._send_json(HTTPStatus.OK, check_app_update(force=force))
            return

        if parsed.path == "/api/history":
            rel = (params.get("path") or [""])[0]
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                self._send_json(
                    HTTPStatus.OK,
                    {"path": rel, "host": host_id, "versions": list_history_snapshots(root, rel, host_id=host_id)},
                )
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/history/content":
            rel = (params.get("path") or [""])[0]
            version = (params.get("version") or [""])[0]
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                content, _, _, _ = read_history_snapshot(root, rel, version, host_id=host_id)
                self._send_json(HTTPStatus.OK, {"path": rel, "version": version, "content": content})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self._serve_static(parsed.path)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        root = get_data_dir()

        if parsed.path == "/api/auth/logout":
            body = json.dumps({"ok": True}, ensure_ascii=False).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Set-Cookie", f"{SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0")
            self.end_headers()
            self.wfile.write(body)
            return

        if parsed.path == "/api/auth/login":
            try:
                body = self._read_json()
            except Exception:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "请求体不是合法 JSON"})
                return
            expected = get_auth_password()
            if not expected:
                self._send_json(HTTPStatus.OK, {"ok": True})
                return
            client_ip = self.client_address[0] if self.client_address else "unknown"
            now = time.monotonic()
            fails = [t for t in _LOGIN_FAILURES.get(client_ip, []) if (now - t) < 60.0]
            if len(fails) >= 10:
                _LOGIN_FAILURES[client_ip] = fails
                self._send_json(HTTPStatus.TOO_MANY_REQUESTS, {"error": "尝试次数过多，请 1 分钟后再试"})
                return
            pwd = str(body.get("password", ""))
            if not hmac.compare_digest(pwd, expected):
                fails.append(now)
                _LOGIN_FAILURES[client_ip] = fails
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "密码错误"})
                return
            _LOGIN_FAILURES.pop(client_ip, None)
            remember = bool(body.get("remember", True))
            ttl = SESSION_REMEMBER_SECONDS if remember else SESSION_EPHEMERAL_SECONDS
            token = _make_session_token(expected, ttl)
            cookie_val = f"{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/"
            if remember:
                cookie_val += f"; Max-Age={SESSION_REMEMBER_SECONDS}"
            resp_bytes = json.dumps({"ok": True}, ensure_ascii=False).encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(resp_bytes)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Set-Cookie", cookie_val)
            self.end_headers()
            self.wfile.write(resp_bytes)
            return

        if not self._check_auth():
            return

        try:
            body = self._read_json()
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "请求体不是合法 JSON"})
            return

        try:
            if parsed.path == "/api/hosts":
                host_item = remote_hosts.upsert_host(root, body)
                self._send_json(HTTPStatus.OK, {"ok": True, "host": host_item})
                return

            if parsed.path == "/api/hosts/test":
                cfg = remote_hosts.resolve_test_host_cfg(root, body)
                self._send_json(HTTPStatus.OK, remote_hosts.test_remote_host(cfg))
                return

            if parsed.path == "/api/hosts/ignore":
                host_id = str(body.get("host") or body.get("host_id") or "").strip()
                rel = str(body.get("path", "")).strip()
                updated = remote_hosts.add_host_ignore_path(root, host_id, rel)
                self._send_json(HTTPStatus.OK, {"ok": True, "host": updated})
                return

            if parsed.path == "/api/hosts/pin-file":
                host_id = str(body.get("host") or body.get("host_id") or "").strip()
                rel = str(body.get("path", "")).strip()
                item, created = remote_hosts.pin_remote_file(root, host_id, rel)
                self._send_json(HTTPStatus.OK, {"ok": True, "host": item, "created": created})
                return

            if parsed.path == "/api/exec":
                if not is_remote_exec_enabled():
                    self._send_json(
                        HTTPStatus.FORBIDDEN,
                        {"error": "为保障安全，远程命令执行需配置 EDITOR_PASSWORD 或设置环境变量 ENABLE_REMOTE_EXEC=true"},
                    )
                    return
                host_id = str(body.get("host") or "").strip()
                command = str(body.get("command") or "").strip()
                if not host_id or host_id == "local":
                    raise ValueError("请选择远程主机或远程快捷文件后再执行命令")
                host_cfg = remote_hosts.get_host_by_id(root, host_id)
                result = remote_hosts.exec_remote_command(host_cfg, command)
                self._send_json(HTTPStatus.OK, result)
                return

            if parsed.path == "/api/file":
                rel = str(body.get("path", "")).strip()
                host_id = str(body.get("host", "local")).strip() or "local"
                content = str(body.get("content", ""))
                if host_id == "local":
                    _require_local_workspace_enabled()
                    if not rel:
                        raise ValueError("文件路径不能为空")
                    if is_readonly_doc(rel):
                        raise ValueError("办公文档仅支持只读预览，禁止覆盖保存")
                    target = resolve_safe_path(rel, root)
                    _ensure_not_history_path(root, target)
                    snapshot = create_history_snapshot(root, target, new_content=content) if target.is_file() else None
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content, encoding="utf-8")
                    norm_rel = rel
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    if host_cfg.get("target_type") != "file" and not rel:
                        raise ValueError("文件路径不能为空")
                    probe_name = host_cfg.get("root_dir", "/") if host_cfg.get("target_type") == "file" else rel
                    if is_readonly_doc(probe_name):
                        raise ValueError("办公文档仅支持只读预览，禁止覆盖保存")
                    old_content, norm_rel = remote_hosts.write_remote_file(host_cfg, rel, content)
                    snapshot = (
                        create_history_snapshot_from_content(
                            root, norm_rel, old_content, new_content=content, host_id=host_id
                        )
                        if old_content is not None
                        else None
                    )
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "host": host_id,
                        "path": norm_rel,
                        "snapshot": snapshot,
                        "history_count": _safe_history_count(root, norm_rel, host_id),
                        "validation": validate_content(norm_rel, content),
                    },
                )
                return

            if parsed.path == "/api/history/restore":
                rel = str(body.get("path", "")).strip()
                version = str(body.get("version", "")).strip()
                host_id = str(body.get("host", "local")).strip() or "local"
                if not rel or not version:
                    raise ValueError("文件路径和版本标识不能为空")
                result = restore_history_snapshot(root, rel, version, host_id=host_id)
                result["history_count"] = _safe_history_count(root, result["path"], host_id)
                self._send_json(HTTPStatus.OK, result)
                return

            if parsed.path == "/api/history/lock":
                rel = str(body.get("path", "")).strip()
                version = str(body.get("version", "")).strip()
                host_id = str(body.get("host", "local")).strip() or "local"
                locked = bool(body.get("locked", True))
                if not rel or not version:
                    raise ValueError("文件路径和版本标识不能为空")
                self._send_json(HTTPStatus.OK, set_history_snapshot_lock(root, rel, version, locked, host_id=host_id))
                return

            if parsed.path == "/api/mkdir":
                rel = str(body.get("path", "")).strip()
                host_id = str(body.get("host", "local")).strip() or "local"
                if not rel:
                    raise ValueError("目录路径不能为空")
                if host_id == "local":
                    _require_local_workspace_enabled()
                    target = resolve_safe_path(rel, root)
                    _ensure_not_history_path(root, target)
                    target.mkdir(parents=True, exist_ok=True)
                    norm_rel = rel
                else:
                    host_cfg = remote_hosts.get_host_by_id(root, host_id)
                    norm_rel = remote_hosts.mkdir_remote(host_cfg, rel)
                self._send_json(HTTPStatus.OK, {"ok": True, "path": norm_rel})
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
                _require_local_workspace_enabled()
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
        params = urllib.parse.parse_qs(parsed.query)
        root = get_data_dir()

        if parsed.path == "/api/hosts":
            host_id = (params.get("id") or [""])[0].strip()
            try:
                remote_hosts.delete_host(root, host_id)
                self._send_json(HTTPStatus.OK, {"ok": True})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path == "/api/history":
            rel = (params.get("path") or [""])[0]
            version = (params.get("version") or [""])[0].strip() or None
            host_id = (params.get("host") or ["local"])[0].strip() or "local"
            try:
                deleted, skipped_locked = delete_history_snapshot(root, rel, version=version, host_id=host_id)
                self._send_json(HTTPStatus.OK, {"ok": True, "deleted": deleted, "skipped_locked": skipped_locked})
            except Exception as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed.path != "/api/file":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "未知接口"})
            return

        rel = (params.get("path") or [""])[0]
        host_id = (params.get("host") or ["local"])[0].strip() or "local"
        try:
            if host_id == "local":
                _require_local_workspace_enabled()
                target = resolve_safe_path(rel, root)
                if target == root:
                    raise ValueError("禁止删除根目录")
                _ensure_not_history_path(root, target)
                if target.is_file():
                    target.unlink()
                elif target.is_dir():
                    if any(target.iterdir()):
                        raise ValueError("只能删除空目录")
                    target.rmdir()
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "目标不存在"})
                    return
            else:
                host_cfg = remote_hosts.get_host_by_id(root, host_id)
                remote_hosts.delete_remote_path(host_cfg, rel)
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
        st = target.stat()
        etag = f'W/"{st.st_mtime_ns}-{st.st_size}"'
        if self.headers.get("If-None-Match") == etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        mime = ctype or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime = f"{mime}; charset=utf-8"
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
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
