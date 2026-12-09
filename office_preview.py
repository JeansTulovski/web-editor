#!/usr/bin/env python3
"""Pure-stdlib read-only parser for OOXML office documents (.docx, .xlsx, .pptx)."""

from __future__ import annotations

import io
import posixpath
import re
import xml.etree.ElementTree as ET
import zipfile
from typing import Any

MAX_XLSX_ROWS = 500
MAX_XLSX_COLS = 50
MAX_DOCX_BLOCKS = 2000

_CELL_REF_RE = re.compile(r"^([A-Za-z]+)")
_SLIDE_NUM_RE = re.compile(r"slide(\d+)\.xml$")


def _local_name(tag: str) -> str:
    if "}" in tag:
        return tag.rsplit("}", 1)[1]
    return tag


def _col_letters_to_index(letters: str) -> int:
    idx = 0
    for ch in letters.upper():
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def _extract_paragraph_text(p_elem: ET.Element) -> str:
    parts: list[str] = []
    for node in p_elem.iter():
        name = _local_name(node.tag)
        if name == "t":
            if node.text:
                parts.append(node.text)
        elif name == "tab":
            parts.append("\t")
        elif name == "br":
            parts.append("\n")
    return "".join(parts)


def _heading_level_from_style(style_val: str) -> int | None:
    if not style_val:
        return None
    low = style_val.strip().lower()
    if low == "title":
        return 1
    m = re.match(r"^(?:heading|标题)\s*([1-6])$", low)
    if m:
        return int(m.group(1))
    return None


def _parse_docx(zf: zipfile.ZipFile) -> dict[str, Any]:
    if "word/document.xml" not in zf.namelist():
        raise ValueError("无法解析该办公文档（缺少 word/document.xml）")
    root = ET.fromstring(zf.read("word/document.xml"))
    body = None
    for child in root:
        if _local_name(child.tag) == "body":
            body = child
            break
    if body is None:
        return {"type": "docx", "blocks": [], "truncated": False}

    blocks: list[dict[str, Any]] = []
    truncated = False

    for child in body:
        if len(blocks) >= MAX_DOCX_BLOCKS:
            truncated = True
            break
        tag = _local_name(child.tag)
        if tag == "p":
            text = _extract_paragraph_text(child).strip("\r")
            if not text.strip():
                continue
            level: int | None = None
            for sub in child:
                if _local_name(sub.tag) == "pPr":
                    for prop in sub:
                        if _local_name(prop.tag) == "pStyle":
                            for attr_k, attr_v in prop.attrib.items():
                                if _local_name(attr_k) == "val":
                                    level = _heading_level_from_style(attr_v)
                                    break
            if level is not None:
                blocks.append({"kind": "heading", "level": level, "text": text})
            else:
                blocks.append({"kind": "paragraph", "text": text})
        elif tag == "tbl":
            rows: list[list[str]] = []
            for tr in child:
                if _local_name(tr.tag) != "tr":
                    continue
                row_cells: list[str] = []
                for tc in tr:
                    if _local_name(tc.tag) != "tc":
                        continue
                    cell_paras = [
                        _extract_paragraph_text(p).strip()
                        for p in tc
                        if _local_name(p.tag) == "p"
                    ]
                    row_cells.append("\n".join(p for p in cell_paras if p))
                if row_cells:
                    rows.append(row_cells)
            if rows:
                blocks.append({"kind": "table", "rows": rows})

    return {"type": "docx", "blocks": blocks, "truncated": truncated}


def _parse_shared_strings(zf: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []
    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    strings: list[str] = []
    for si in root:
        if _local_name(si.tag) != "si":
            continue
        parts = [node.text for node in si.iter() if _local_name(node.tag) == "t" and node.text]
        strings.append("".join(parts))
    return strings


def _resolve_xlsx_sheets(zf: zipfile.ZipFile) -> list[tuple[str, str]]:
    names = set(zf.namelist())
    rels_map: dict[str, str] = {}
    if "xl/_rels/workbook.xml.rels" in names:
        rels_root = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        for rel in rels_root:
            if _local_name(rel.tag) != "Relationship":
                continue
            rid = rel.attrib.get("Id", "")
            target = rel.attrib.get("Target", "")
            if rid and target:
                norm = posixpath.normpath(posixpath.join("xl", target.lstrip("/")))
                if target.startswith("/"):
                    norm = target.lstrip("/")
                rels_map[rid] = norm

    sheets: list[tuple[str, str]] = []
    if "xl/workbook.xml" in names:
        wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
        for node in wb_root.iter():
            if _local_name(node.tag) != "sheet":
                continue
            name = node.attrib.get("name", "Sheet")
            rid = ""
            for attr_k, attr_v in node.attrib.items():
                if _local_name(attr_k) == "id":
                    rid = attr_v
                    break
            target = rels_map.get(rid, "")
            if target and target in names:
                sheets.append((name, target))

    if not sheets:
        fallback = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        for idx, path in enumerate(fallback, start=1):
            sheets.append((f"Sheet{idx}", path))

    return sheets


def _parse_xlsx(zf: zipfile.ZipFile) -> dict[str, Any]:
    shared_strings = _parse_shared_strings(zf)
    sheet_defs = _resolve_xlsx_sheets(zf)
    if not sheet_defs:
        raise ValueError("无法解析该办公文档（未找到工作表）")

    sheets_out: list[dict[str, Any]] = []
    for sheet_name, sheet_path in sheet_defs:
        root = ET.fromstring(zf.read(sheet_path))
        sheet_data = None
        for node in root.iter():
            if _local_name(node.tag) == "sheetData":
                sheet_data = node
                break

        rows: list[list[str]] = []
        truncated = False

        if sheet_data is not None:
            for row_el in sheet_data:
                if _local_name(row_el.tag) != "row":
                    continue
                if len(rows) >= MAX_XLSX_ROWS:
                    truncated = True
                    break
                row_vals: dict[int, str] = {}
                seq_col = 0
                for cell in row_el:
                    if _local_name(cell.tag) != "c":
                        continue
                    ref = cell.attrib.get("r", "")
                    m = _CELL_REF_RE.match(ref)
                    col_idx = _col_letters_to_index(m.group(1)) if m else seq_col
                    seq_col = col_idx + 1
                    if col_idx >= MAX_XLSX_COLS:
                        truncated = True
                        continue

                    cell_type = cell.attrib.get("t", "")
                    val_text = ""
                    if cell_type == "inlineStr":
                        val_text = "".join(
                            n.text for n in cell.iter() if _local_name(n.tag) == "t" and n.text
                        )
                    else:
                        v_node = None
                        for sub in cell:
                            if _local_name(sub.tag) == "v":
                                v_node = sub
                                break
                        raw_v = v_node.text if v_node is not None and v_node.text is not None else ""
                        if cell_type == "s":
                            try:
                                idx = int(raw_v)
                                val_text = shared_strings[idx] if 0 <= idx < len(shared_strings) else raw_v
                            except ValueError:
                                val_text = raw_v
                        elif cell_type == "b":
                            val_text = "TRUE" if raw_v == "1" else "FALSE"
                        else:
                            val_text = raw_v
                    row_vals[col_idx] = val_text

                if row_vals:
                    max_col = max(row_vals.keys())
                    row_list = [row_vals.get(i, "") for i in range(max_col + 1)]
                    while row_list and row_list[-1] == "":
                        row_list.pop()
                    rows.append(row_list)
                else:
                    rows.append([])

        while rows and not rows[-1]:
            rows.pop()

        sheets_out.append({"name": sheet_name, "rows": rows, "truncated": truncated})

    return {"type": "xlsx", "sheets": sheets_out}


def _parse_pptx(zf: zipfile.ZipFile) -> dict[str, Any]:
    slide_paths: list[tuple[int, str]] = []
    for name in zf.namelist():
        if name.startswith("ppt/slides/slide") and name.endswith(".xml"):
            m = _SLIDE_NUM_RE.search(name)
            num = int(m.group(1)) if m else 0
            slide_paths.append((num, name))
    slide_paths.sort(key=lambda item: (item[0], item[1]))

    slides: list[dict[str, Any]] = []
    for idx, (num, path) in enumerate(slide_paths, start=1):
        root = ET.fromstring(zf.read(path))
        lines: list[str] = []
        for node in root.iter():
            if _local_name(node.tag) == "p":
                text = "".join(
                    sub.text for sub in node.iter() if _local_name(sub.tag) == "t" and sub.text
                ).strip()
                if text:
                    lines.append(text)
        slides.append({"index": num or idx, "lines": lines})

    return {"type": "pptx", "slides": slides}


def parse_office_document(ext: str, raw_bytes: bytes) -> dict[str, Any]:
    """Parse .docx, .xlsx, or .pptx bytes into a JSON-serializable preview payload."""
    kind = ext.lower().lstrip(".")
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
            if kind == "docx":
                return _parse_docx(zf)
            if kind == "xlsx":
                return _parse_xlsx(zf)
            if kind == "pptx":
                return _parse_pptx(zf)
    except ValueError:
        raise
    except (zipfile.BadZipFile, ET.ParseError, KeyError, OSError) as exc:
        raise ValueError("无法解析该办公文档（文件可能已损坏、加密或非标准 OOXML 格式）") from exc
    raise ValueError(f"不支持的办公文档格式: .{kind}")
