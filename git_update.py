#!/usr/bin/env python3
"""Git status/sync and application update check helpers."""

from __future__ import annotations

import json
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent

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


DEFAULT_GITHUB_REPO = "JeansTulovski/web-editor"
DEFAULT_GITHUB_BRANCH = "main"
UPDATE_CACHE_TTL = 600
_UPDATE_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}


def get_current_app_commit() -> str:
    if (BASE_DIR / ".git").exists():
        try:
            code, out, _ = run_git(BASE_DIR, ["rev-parse", "HEAD"], timeout=5)
            if code == 0 and out:
                return out.strip()
        except Exception:
            pass
    commit_file = BASE_DIR / ".app_commit"
    if commit_file.is_file():
        try:
            val = commit_file.read_text(encoding="utf-8").strip()
            if val and val != "unknown":
                return val
        except OSError:
            pass
    return os.environ.get("APP_COMMIT", "").strip() or "unknown"


def get_current_app_version() -> str:
    ver_file = BASE_DIR / "VERSION"
    if ver_file.is_file():
        try:
            return ver_file.read_text(encoding="utf-8").strip()
        except OSError:
            pass
    return ""


def _fetch_remote_version(repo: str, branch: str, headers: dict[str, str]) -> str:
    url = f"https://api.github.com/repos/{repo}/contents/VERSION?ref={urllib.parse.quote(branch)}"
    req_headers = {**headers, "Accept": "application/vnd.github.raw"}
    req = urllib.request.Request(url, headers=req_headers)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.read().decode("utf-8").strip()
    except Exception:
        return ""


def check_app_update(force: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force and _UPDATE_CACHE["data"] is not None and (now - _UPDATE_CACHE["ts"]) < UPDATE_CACHE_TTL:
        return _UPDATE_CACHE["data"]

    repo = os.environ.get("GITHUB_REPO", DEFAULT_GITHUB_REPO).strip() or DEFAULT_GITHUB_REPO
    branch = os.environ.get("GITHUB_BRANCH", DEFAULT_GITHUB_BRANCH).strip() or DEFAULT_GITHUB_BRANCH
    token = os.environ.get("GITHUB_TOKEN", "").strip()
    current_commit = get_current_app_commit()
    current_version = get_current_app_version()
    fallback_short = (
        current_commit[:7]
        if current_commit != "unknown"
        else (f"v{current_version}" if current_version else "unknown")
    )
    update_cmd = "git pull && docker compose up -d --build"

    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "web-editor-update-checker",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    url = f"https://api.github.com/repos/{repo}/commits?sha={urllib.parse.quote(branch)}&per_page=5"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            items = json.loads(resp.read().decode("utf-8"))
        commits = [
            {
                "sha": item.get("sha", ""),
                "short_sha": item.get("sha", "")[:7],
                "message": (item.get("commit", {}).get("message") or "").splitlines()[0],
                "date": item.get("commit", {}).get("committer", {}).get("date", ""),
            }
            for item in (items if isinstance(items, list) else [])
        ]
        latest_commit = commits[0]["sha"] if commits else ""
        if current_commit != "unknown":
            current_short = current_commit[:7]
            latest_short = latest_commit[:7] if latest_commit else ""
            has_update = bool(latest_commit and not latest_commit.startswith(current_commit))
        elif current_version:
            current_short = f"v{current_version}"
            remote_version = _fetch_remote_version(repo, branch, headers)
            if remote_version:
                latest_short = f"v{remote_version}"
                has_update = remote_version != current_version
            else:
                latest_short = current_short
                has_update = False
        else:
            current_short = "unknown"
            latest_short = latest_commit[:7] if latest_commit else ""
            has_update = False
        result = {
            "ok": True,
            "repo": repo,
            "branch": branch,
            "current_commit": current_commit,
            "current_short": current_short,
            "latest_commit": latest_commit,
            "latest_short": latest_short,
            "has_update": has_update,
            "commits": commits,
            "update_cmd": update_cmd,
        }
        _UPDATE_CACHE["ts"] = now
        _UPDATE_CACHE["data"] = result
        return result
    except urllib.error.HTTPError as exc:
        hint = "私有仓库请在 .env 中配置只读 GITHUB_TOKEN" if exc.code in {401, 403, 404} else f"HTTP {exc.code}"
        return {
            "ok": False,
            "repo": repo,
            "branch": branch,
            "current_commit": current_commit,
            "current_short": fallback_short,
            "has_update": False,
            "error": f"检查更新失败（{hint}）",
            "update_cmd": update_cmd,
        }
    except Exception as exc:
        return {
            "ok": False,
            "repo": repo,
            "branch": branch,
            "current_commit": current_commit,
            "current_short": fallback_short,
            "has_update": False,
            "error": f"检查更新失败: {exc}",
            "update_cmd": update_cmd,
        }
