#!/usr/bin/env python3
"""Syntax validation, proxy rule analysis/dedup, and formatting helpers."""

from __future__ import annotations

import ast
import configparser
import io
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

try:
    import yaml  # type: ignore
except ImportError:  # pragma: no cover
    yaml = None

try:
    from ruamel.yaml import YAML as RuamelYAML  # type: ignore
except ImportError:  # pragma: no cover
    RuamelYAML = None

try:
    import tomllib  # type: ignore
except ImportError:  # pragma: no cover
    tomllib = None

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
            dup_lines = "、".join(str(d["line"]) for d in stats["duplicates"][:10])
            suffix = "等" if stats["duplicate_count"] > 10 else ""
            msg += f"，发现 {stats['duplicate_count']} 条重复规则（第 {dup_lines}{suffix} 行）"
        return {
            "valid": True,
            "format": "rules",
            "warning": stats["duplicate_count"] > 0,
            "message": msg,
            "stats": stats,
        }

    if ext == ".sh":
        first_line = (content or "").splitlines()[0].strip().lower() if (content or "").strip() else ""
        shell_bin = "sh" if "sh" in first_line and "bash" not in first_line else "bash"
        if shutil.which(shell_bin) is None:
            shell_bin = "sh" if shutil.which("sh") else ""
        if not shell_bin:
            return {"valid": True, "format": "shell", "warning": True, "message": "系统未安装 bash/sh，已跳过语法校验"}
        try:
            proc = subprocess.run([shell_bin, "-n"], input=content or "", capture_output=True, text=True, timeout=5)
        except subprocess.TimeoutExpired:
            return {"valid": True, "format": "shell", "warning": True, "message": "Shell 语法校验超时，已跳过"}
        if proc.returncode == 0:
            return {"valid": True, "format": "shell", "message": f"Shell ({shell_bin}) 语法校验通过"}
        err_text = (proc.stderr or proc.stdout or "Shell 语法错误").strip()
        m = re.search(r"line\s+(\d+)", err_text)
        line_num = int(m.group(1)) if m else None
        return {
            "valid": False,
            "format": "shell",
            "message": f"Shell 错误{f'（第 {line_num} 行）' if line_num else ''}: {err_text.splitlines()[-1]}",
            "line": line_num,
        }

    if ext == ".py":
        try:
            ast.parse(content or "", filename=path_str or "<string>")
            return {"valid": True, "format": "python", "message": "Python 语法校验通过"}
        except SyntaxError as exc:
            return {
                "valid": False,
                "format": "python",
                "message": f"Python 语法错误（第 {exc.lineno} 行，第 {exc.offset or 1} 列）: {exc.msg}",
                "line": exc.lineno,
                "column": exc.offset or 1,
            }

    if ext == ".toml":
        if tomllib is None:
            return {"valid": True, "format": "toml", "warning": True, "message": "当前 Python 版本不支持 tomllib"}
        try:
            tomllib.loads(content or "")
            return {"valid": True, "format": "toml", "message": "TOML 语法校验通过"}
        except Exception as exc:
            err_msg = str(exc)
            m = re.search(r"line\s+(\d+)", err_msg)
            line_num = int(m.group(1)) if m else None
            return {"valid": False, "format": "toml", "message": f"TOML 错误: {err_msg}", "line": line_num}

    if ext == ".ini":
        parser = configparser.ConfigParser(interpolation=None)
        try:
            parser.read_string(content or "")
            return {"valid": True, "format": "ini", "message": "INI 语法校验通过"}
        except configparser.Error as exc:
            line_num = getattr(exc, "lineno", None)
            if line_num is None:
                m = re.search(r"line\s+(\d+)", str(exc))
                line_num = int(m.group(1)) if m else None
            return {
                "valid": False,
                "format": "ini",
                "message": f"INI 错误{f'（第 {line_num} 行）' if line_num else ''}: {exc}",
                "line": line_num,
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
        if RuamelYAML is not None:
            ryaml = RuamelYAML(typ="rt")
            ryaml.preserve_quotes = True
            ryaml.width = 4096
            ryaml.indent(mapping=2, sequence=4, offset=2)
            obj = ryaml.load(content or "")
            if obj is None:
                return content
            buf = io.StringIO()
            ryaml.dump(obj, buf)
            return buf.getvalue()
        if yaml is None:
            raise ValueError("未安装 PyYAML，无法格式化 YAML")
        obj = yaml.safe_load(content or "")
        return yaml.safe_dump(obj, allow_unicode=True, sort_keys=False, indent=2)
    raise ValueError("仅支持 JSON 和 YAML 文件的自动格式化")
