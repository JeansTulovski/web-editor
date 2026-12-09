import { state, els, setStatus, isDirty, updateDirtyBadge, updateMobileFabPosition, setModalActive } from "./state.js";
import { showConfirm, showPrompt } from "./dialog.js";
import { saveCurrentFile, scheduleAutoValidate, jumpToLine, validateCurrent, refreshFiles, formatCurrent } from "./files.js";
import { switchMode, renderRulesTable, renderMarkdownPreview } from "./rules.js";
import { refreshGitStatus } from "./modals.js";

export function syncEditorLines() {
  state.editorLines = els.editor.value.split("\n");
  if (!state.editorLines.length) state.editorLines = [""];
  let maxCols = 0;
  const lines = state.editorLines;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.length * 2 <= maxCols) continue;
    let cols = 0;
    for (let j = 0; j < line.length; j += 1) {
      cols += line.charCodeAt(j) > 127 ? 2 : 1;
    }
    if (cols > maxCols) maxCols = cols;
  }
  state.maxLineCols = maxCols;
}

let virtualRaf = 0;
let lnInnerEl = null;
let hlInnerEl = null;

export function ensureVirtualLayers() {
  if (!lnInnerEl || !els.lineNumbers.contains(lnInnerEl)) {
    els.lineNumbers.innerHTML = '<div class="ln-inner"></div>';
    lnInnerEl = els.lineNumbers.firstElementChild;
  }
  if (!hlInnerEl || !els.codeHighlight.contains(hlInnerEl)) {
    els.codeHighlight.innerHTML = '<div class="hl-inner"></div>';
    hlInnerEl = els.codeHighlight.firstElementChild;
  }
}

export function syncVirtualContainerSize() {
  const total = state.editorLines.length || 1;
  const lh = currentLineHeight || 20;
  const contentH = total * lh + 28;
  els.lineNumbers.style.height = `${contentH}px`;
  if (els.codeStage) {
    els.codeStage.style.height = `${contentH}px`;
    const minW = Math.ceil((state.maxLineCols || 0) * currentFontSize * 0.62) + 64;
    const availW = Math.max(0, (els.codeWrapper ? els.codeWrapper.clientWidth : 0) - (els.lineNumbers.offsetWidth || 48));
    els.codeStage.style.minWidth = minW > availW ? `${minW}px` : "";
  }
}

export function renderVirtualEditor(force = false) {
  ensureVirtualLayers();
  if (force) syncVirtualContainerSize();
  const lines = state.editorLines;
  const total = lines.length || 1;
  const lh = currentLineHeight || 20;
  const scroller = els.codeWrapper || els.editor;
  const scrollTop = scroller.scrollTop || 0;
  const viewH = scroller.clientHeight || 600;
  const visStart = Math.max(0, Math.floor(scrollTop / lh));
  const visEnd = Math.min(total, Math.ceil((scrollTop + viewH) / lh));
  const buffer = 80;
  const margin = 30;

  if (!force && state.virtualRange.start >= 0) {
    const topOk = state.virtualRange.start === 0 || visStart >= state.virtualRange.start + margin;
    const bottomOk = state.virtualRange.end >= total || visEnd <= state.virtualRange.end - margin;
    if (topOk && bottomOk) {
      return;
    }
  }

  const start = Math.max(0, visStart - buffer);
  const end = Math.min(total, visEnd + buffer);
  state.virtualRange = { start, end };

  const lnParts = new Array(end - start);
  for (let i = start; i < end; i += 1) {
    const lineNo = i + 1;
    const diag = state.diagnostics.get(lineNo);
    const cls = diag ? (diag.level === "err" ? "ln ln-err" : "ln ln-warn") : "ln";
    lnParts[i - start] = `<span class="${cls}">${lineNo}</span>`;
  }
  lnInnerEl.innerHTML = lnParts.join("");

  if (typeof window.renderHighlightedRange === "function") {
    hlInnerEl.innerHTML = window.renderHighlightedRange(lines, start, end, state.currentPath, state.diagnostics);
  }
  const offsetY = start * lh;
  const tf = `translate3d(0, ${offsetY}px, 0)`;
  lnInnerEl.style.transform = tf;
  hlInnerEl.style.transform = tf;

  if (els.codeStage && hlInnerEl.scrollWidth + 28 > els.codeStage.clientWidth) {
    els.codeStage.style.minWidth = `${hlInnerEl.scrollWidth + 28}px`;
  }
}

export function syncAndRenderEditor() {
  syncEditorLines();
  renderVirtualEditor(true);
}

export function scheduleVirtualRender() {
  if (virtualRaf) cancelAnimationFrame(virtualRaf);
  virtualRaf = requestAnimationFrame(() => {
    virtualRaf = 0;
    syncEditorLines();
    renderVirtualEditor(true);
  });
}

export function updateLineNumbers() {
  syncAndRenderEditor();
}

export function updateHighlight() {
  scheduleVirtualRender();
}


export function updateCursorPos() {
  const pos = els.editor.selectionStart || 0;
  const text = els.editor.value;
  let line = 1;
  let lastNewline = -1;
  let idx = text.indexOf("\n");
  while (idx !== -1 && idx < pos) {
    line += 1;
    lastNewline = idx;
    idx = text.indexOf("\n", idx + 1);
  }
  const col = pos - lastNewline;
  els.statusCursor.textContent = `行 ${line}, 列 ${col}`;
}


const MAX_UNDO_STEPS = 50;
let lastCommittedSnapshot = { value: "", start: 0, end: 0 };
let lastInputSnapTime = 0;

export function updateUndoButtonState() {
  if (els.btnUndo) els.btnUndo.disabled = state.undoStack.length === 0;
}

export function syncCommittedSnapshot() {
  lastCommittedSnapshot = {
    value: els.editor.value,
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  };
}

export function resetUndoHistory(content = "") {
  state.undoStack = [];
  state.redoStack = [];
  lastCommittedSnapshot = { value: content, start: 0, end: 0 };
  lastInputSnapTime = 0;
  updateUndoButtonState();
}

export function pushUndoState(value, start = 0, end = 0) {
  const top = state.undoStack[state.undoStack.length - 1];
  if (top && top.value === value) return;
  state.undoStack.push({ value, start, end });
  if (state.undoStack.length > MAX_UNDO_STEPS) {
    state.undoStack.shift();
  }
  state.redoStack = [];
  updateUndoButtonState();
}

export function applyHistoryEntry(entry) {
  els.editor.value = entry.value;
  els.editor.focus({ preventScroll: true });
  const len = entry.value.length;
  const s = Math.max(0, Math.min(len, entry.start || 0));
  const e = Math.max(s, Math.min(len, entry.end || s));
  els.editor.setSelectionRange(s, e);
  lastEditorSelection = { start: s, end: e };
  syncCommittedSnapshot();
  lastInputSnapTime = 0;
  syncAndRenderEditor();
  updateDirtyBadge();
  updateCursorPos();
  scheduleAutoValidate();
  updateUndoButtonState();
  if (state.mode === "rules") renderRulesTable(true);
  if (state.mode === "preview") renderMarkdownPreview(els.editor.value);
}

export function performUndo() {
  if (!state.currentPath || !state.undoStack.length) return;
  const prev = state.undoStack.pop();
  state.redoStack.push({
    value: els.editor.value,
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  });
  applyHistoryEntry(prev);
  setStatus("已撤回", "ok");
}

export function performRedo() {
  if (!state.currentPath || !state.redoStack.length) return;
  const next = state.redoStack.pop();
  state.undoStack.push({
    value: els.editor.value,
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  });
  applyHistoryEntry(next);
  setStatus("已重做", "ok");
}

let lastEditorSelection = { start: 0, end: 0 };
export function saveEditorSelection() {
  lastEditorSelection = {
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  };
}

export function getCommentConfig(filePath) {
  const p = (filePath || "").toLowerCase();
  if (p.endsWith(".ini")) return { prefix: "; ", matchRe: /^(\s*)(?:;|#)\s?/ };
  if (/\.(js|ts|jsx|tsx|css|jsonc|go|c|cpp|java|rs)$/.test(p)) {
    return { prefix: "// ", matchRe: /^(\s*)\/\/\s?/ };
  }
  if (/\.(list|rules|txt|acl)$/.test(p)) {
    return { prefix: "# ", matchRe: /^(\s*)(?:#|\/\/|;)\s?/ };
  }
  return { prefix: "# ", matchRe: /^(\s*)#\s?/ };
}

export function applyBlockComment(mode = "toggle") {
  if (!state.currentPath) return;
  if (state.mode !== "code") switchMode("code");

  const text = els.editor.value;
  let selStart = els.editor.selectionStart || 0;
  let selEnd = els.editor.selectionEnd || 0;
  if (document.activeElement !== els.editor && selStart === selEnd && lastEditorSelection.end > lastEditorSelection.start) {
    selStart = Math.min(text.length, lastEditorSelection.start);
    selEnd = Math.min(text.length, lastEditorSelection.end);
  }

  const lineStart = text.lastIndexOf("\n", Math.max(0, selStart - 1)) + 1;
  const effectiveEnd = selEnd > selStart && text[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
  let lineEnd = text.indexOf("\n", effectiveEnd);
  if (lineEnd === -1) lineEnd = text.length;

  const block = text.slice(lineStart, lineEnd);
  const blockLines = block.split("\n");
  const { prefix, matchRe } = getCommentConfig(state.currentPath);

  let action = mode;
  if (action === "toggle") {
    const nonEmpty = blockLines.filter((l) => l.trim().length > 0);
    action = nonEmpty.length > 0 && nonEmpty.every((l) => matchRe.test(l)) ? "uncomment" : "comment";
  }

  let changed = 0;
  const updated = blockLines.map((line, idx) => {
    if (action === "comment") {
      if (!line.trim()) {
        if (blockLines.length === 1 && idx === 0) {
          changed += 1;
          return prefix;
        }
        return line;
      }
      if (matchRe.test(line)) return line;
      changed += 1;
      return line.replace(/^(\s*)/, `$1${prefix}`);
    }
    if (matchRe.test(line)) {
      changed += 1;
      return line.replace(matchRe, "$1");
    }
    return line;
  });

  if (changed === 0) {
    setStatus(action === "comment" ? "选中行已全部注释" : "选中行没有可取消的注释", "ok");
    return;
  }

  const newBlock = updated.join("\n");
  pushUndoState(text, selStart, selEnd);
  els.editor.value = text.slice(0, lineStart) + newBlock + text.slice(lineEnd);
  const nextEnd = lineStart + newBlock.length;
  els.editor.focus({ preventScroll: true });
  els.editor.setSelectionRange(lineStart, nextEnd);
  lastEditorSelection = { start: lineStart, end: nextEnd };
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  updateCursorPos();
  scheduleAutoValidate();
  setStatus(action === "comment" ? `已批量注释 ${changed} 行` : `已批量取消注释 ${changed} 行`, "ok");
}

export function applyIndent(outdent = false, forceLineIndent = false) {
  if (!state.currentPath || state.mode !== "code") return;
  const text = els.editor.value;
  let start = els.editor.selectionStart || 0;
  let end = els.editor.selectionEnd || 0;
  if (document.activeElement !== els.editor && start === end && lastEditorSelection.end > lastEditorSelection.start) {
    start = Math.min(lastEditorSelection.start, text.length);
    end = Math.min(lastEditorSelection.end, text.length);
  } else if (document.activeElement !== els.editor && start === 0 && end === 0 && lastEditorSelection.start > 0) {
    start = Math.min(lastEditorSelection.start, text.length);
    end = Math.min(lastEditorSelection.end, text.length);
  }
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  let lineEnd = text.indexOf("\n", effectiveEnd);
  if (lineEnd === -1) lineEnd = text.length;

  const isSinglePartial = !outdent && !forceLineIndent && !text.slice(start, end).includes("\n") && !(start === lineStart && end === lineEnd && end > start);
  if (isSinglePartial) {
    pushUndoState(text, start, end);
    els.editor.value = text.slice(0, start) + "  " + text.slice(end);
    els.editor.focus({ preventScroll: true });
    els.editor.setSelectionRange(start + 2, start + 2);
  } else {
    const blockLines = text.slice(lineStart, lineEnd).split("\n");
    let nextStart = lineStart;
    let nextEnd = lineEnd;

    if (!outdent) {
      const hasNonEmpty = blockLines.some((l) => l.trim().length > 0);
      const updated = blockLines.map((line) => (hasNonEmpty && !line.trim() ? line : `  ${line}`));
      const newBlock = updated.join("\n");
      pushUndoState(text, start, end);
      els.editor.value = text.slice(0, lineStart) + newBlock + text.slice(lineEnd);
      if (start === end) {
        const added = updated[0] !== blockLines[0] ? 2 : 0;
        nextStart = start + added;
        nextEnd = nextStart;
      } else {
        nextEnd = lineStart + newBlock.length;
      }
    } else {
      let changed = 0;
      let firstRemoved = 0;
      const updated = blockLines.map((line, idx) => {
        let removed = 0;
        let nextLine = line;
        if (line.startsWith("\t")) {
          removed = 1;
          nextLine = line.slice(1);
        } else {
          const m = line.match(/^ {1,2}/);
          if (m) {
            removed = m[0].length;
            nextLine = line.slice(removed);
          }
        }
        if (removed > 0) changed += 1;
        if (idx === 0) firstRemoved = removed;
        return nextLine;
      });
      if (changed === 0) return;
      const newBlock = updated.join("\n");
      pushUndoState(text, start, end);
      els.editor.value = text.slice(0, lineStart) + newBlock + text.slice(lineEnd);
      if (start === end) {
        nextStart = Math.max(lineStart, start - firstRemoved);
        nextEnd = nextStart;
      } else {
        nextEnd = lineStart + newBlock.length;
      }
    }

    els.editor.focus({ preventScroll: true });
    els.editor.setSelectionRange(nextStart, nextEnd);
  }

  saveEditorSelection();
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  updateCursorPos();
  scheduleAutoValidate();
}

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 22;
const DEFAULT_FONT_SIZE = 13;
let currentFontSize = DEFAULT_FONT_SIZE;
let currentLineHeight = Math.round(DEFAULT_FONT_SIZE * 1.55);

export function getCurrentLineHeight() {
  return currentLineHeight;
}

export function applyEditorFontSize(size) {
  const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(size)));
  currentFontSize = clamped;
  currentLineHeight = Math.round(clamped * 1.55);
  document.documentElement.style.setProperty("--editor-font-size", `${clamped}px`);
  document.documentElement.style.setProperty("--editor-line-height", `${currentLineHeight}px`);
  if (els.btnFontReset) els.btnFontReset.textContent = `${clamped}px`;
  localStorage.setItem("editor-font-size", String(clamped));
  renderVirtualEditor(true);
}

let pinchStartDist = 0;
let pinchStartSize = DEFAULT_FONT_SIZE;
function getTouchDist(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}
function onPinchTouchMove(e) {
  if (e.touches.length === 2 && pinchStartDist > 0) {
    e.preventDefault();
    const scale = getTouchDist(e.touches) / pinchStartDist;
    applyEditorFontSize(pinchStartSize * scale);
  }
}
function stopPinchTracking(e) {
  if (!e.touches || e.touches.length < 2) {
    pinchStartDist = 0;
    els.codePane.removeEventListener("touchmove", onPinchTouchMove);
  }
}
let findMatches = [];
let findIndex = -1;
let findLastQuery = "";
let findLastValue = "";

function computeFindMatches(query) {
  const val = els.editor.value;
  if (query === findLastQuery && val === findLastValue) {
    return;
  }
  findLastQuery = query;
  findLastValue = val;
  findMatches = [];
  findIndex = -1;
  if (!query) return;
  const haystack = val.toLowerCase();
  const needle = query.toLowerCase();
  let pos = 0;
  while (pos <= haystack.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    findMatches.push(idx);
    pos = idx + Math.max(1, needle.length);
  }
}

function countLineAtOffset(text, offset) {
  let line = 1;
  let idx = text.indexOf("\n");
  while (idx !== -1 && idx < offset) {
    line += 1;
    idx = text.indexOf("\n", idx + 1);
  }
  return line;
}

export function selectFindMatch(idx, queryLen, focusEditor = false) {
  if (!findMatches.length) {
    els.findCount.textContent = "0 / 0";
    return;
  }
  findIndex = ((idx % findMatches.length) + findMatches.length) % findMatches.length;
  const start = findMatches[findIndex];
  const lineNo = countLineAtOffset(els.editor.value, start);
  const lh = currentLineHeight || 20;
  const scroller = els.codeWrapper || els.editor;
  scroller.scrollTop = Math.max(0, (lineNo - 1) * lh - (scroller.clientHeight || 400) / 3);
  if (focusEditor) els.editor.focus({ preventScroll: true });
  els.editor.setSelectionRange(start, start + queryLen);
  renderVirtualEditor(true);
  updateCursorPos();
  els.findCount.textContent = `${findIndex + 1} / ${findMatches.length}`;
}

export function runInFileFind(jump = true, step = 1, focusEditor = false) {
  const q = els.findInput ? els.findInput.value : "";
  computeFindMatches(q);
  if (!q || !findMatches.length) {
    els.findCount.textContent = "0 / 0";
    return;
  }
  if (jump) {
    const nextIdx = findIndex === -1 ? (step >= 0 ? 0 : findMatches.length - 1) : findIndex + step;
    selectFindMatch(nextIdx, q.length, focusEditor);
  } else {
    els.findCount.textContent = `${findMatches.length} 处`;
  }
}

export function openFindBar() {
  if (!state.currentPath) return;
  if (state.mode !== "code") switchMode("code");
  setModalActive(els.findBar, true);
  els.findInput.focus();
  els.findInput.select();
}


export function bindEditorEvents() {
  const savedFontSize = Number(localStorage.getItem("editor-font-size"));
  applyEditorFontSize(Number.isFinite(savedFontSize) && savedFontSize >= MIN_FONT_SIZE ? savedFontSize : DEFAULT_FONT_SIZE);

  document.getElementById("btn-font-dec").addEventListener("click", () => applyEditorFontSize(currentFontSize - 1));
  document.getElementById("btn-font-inc").addEventListener("click", () => applyEditorFontSize(currentFontSize + 1));
  els.btnFontReset.addEventListener("click", () => applyEditorFontSize(DEFAULT_FONT_SIZE));

// Event bindings
els.editor.addEventListener("input", () => {
  const now = Date.now();
  if (els.editor.value !== lastCommittedSnapshot.value) {
    if (now - lastInputSnapTime > 400 || state.undoStack.length === 0) {
      pushUndoState(lastCommittedSnapshot.value, lastCommittedSnapshot.start, lastCommittedSnapshot.end);
      lastInputSnapTime = now;
    }
  }
  syncCommittedSnapshot();
  saveEditorSelection();
  scheduleVirtualRender();
  updateDirtyBadge();
  updateCursorPos();
  scheduleAutoValidate();
});
els.editor.addEventListener("click", () => {
  saveEditorSelection();
  updateCursorPos();
});
els.editor.addEventListener("keyup", () => {
  saveEditorSelection();
  updateCursorPos();
});
els.editor.addEventListener("select", saveEditorSelection);
els.editor.addEventListener("mouseup", saveEditorSelection);
els.editor.addEventListener("touchend", saveEditorSelection, { passive: true });
let scrollVirtualRaf = 0;
(els.codeWrapper || els.editor).addEventListener("scroll", () => {
  if (!scrollVirtualRaf) {
    scrollVirtualRaf = requestAnimationFrame(() => {
      scrollVirtualRaf = 0;
      renderVirtualEditor(false);
    });
  }
}, { passive: true });
els.editor.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const text = els.editor.value;
    const start = els.editor.selectionStart || 0;
    const end = els.editor.selectionEnd || 0;
    const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const linePrefix = text.slice(lineStart, start);
    const indentMatch = linePrefix.match(/^[ \t]+/);
    if (indentMatch) {
      e.preventDefault();
      const indent = indentMatch[0];
      pushUndoState(text, start, end);
      els.editor.value = text.slice(0, start) + "\n" + indent + text.slice(end);
      const nextPos = start + 1 + indent.length;
      els.editor.setSelectionRange(nextPos, nextPos);
      saveEditorSelection();
      syncCommittedSnapshot();
      syncAndRenderEditor();
      updateDirtyBadge();
      updateCursorPos();
      scheduleAutoValidate();
      return;
    }
  }
  if (e.key === "Tab") {
    e.preventDefault();
    applyIndent(e.shiftKey);
  }
  if (state.readonlyDoc) {
    if ((e.metaKey || e.ctrlKey) && ["s", "f", "/", "z", "y"].includes(e.key.toLowerCase())) {
      e.preventDefault();
    }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveCurrentFile();
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "/") {
    e.preventDefault();
    applyBlockComment("toggle");
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) performRedo();
    else performUndo();
  }
  if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "y") {
    e.preventDefault();
    performRedo();
  }
});

document.querySelectorAll(".mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchMode(btn.dataset.mode));
});

document.getElementById("btn-comment").addEventListener("mousedown", (e) => e.preventDefault());
document.getElementById("btn-comment").addEventListener("click", () => applyBlockComment("comment"));
document.getElementById("btn-uncomment").addEventListener("mousedown", (e) => e.preventDefault());
document.getElementById("btn-uncomment").addEventListener("click", () => applyBlockComment("uncomment"));
const btnIndent = document.getElementById("btn-indent");
if (btnIndent) {
  btnIndent.addEventListener("mousedown", (e) => e.preventDefault());
  btnIndent.addEventListener("click", () => applyIndent(false, true));
}
const btnOutdent = document.getElementById("btn-outdent");
if (btnOutdent) {
  btnOutdent.addEventListener("mousedown", (e) => e.preventDefault());
  btnOutdent.addEventListener("click", () => applyIndent(true, true));
}
if (els.btnUndo) {
  els.btnUndo.addEventListener("mousedown", (e) => e.preventDefault());
  els.btnUndo.addEventListener("click", performUndo);
}
document.getElementById("btn-save").addEventListener("click", saveCurrentFile);
document.getElementById("btn-format").addEventListener("click", formatCurrent);
document.getElementById("btn-refresh").addEventListener("click", () => {
  refreshFiles();
  refreshGitStatus();
});

els.codePane.addEventListener("touchstart", (e) => {
  if (e.touches.length === 2) {
    pinchStartDist = getTouchDist(e.touches);
    pinchStartSize = currentFontSize;
    els.codePane.addEventListener("touchmove", onPinchTouchMove, { passive: false });
  }
}, { passive: true });
els.codePane.addEventListener("touchend", stopPinchTracking, { passive: true });
els.codePane.addEventListener("touchcancel", stopPinchTracking, { passive: true });

document.getElementById("btn-mobile-save").addEventListener("click", saveCurrentFile);
document.getElementById("btn-mobile-revert").addEventListener("click", async () => {
  if (!isDirty()) return;
  const ok = await showConfirm({
    title: "放弃未保存修改",
    message: "确定放弃当前未保存修改，还原到上次保存的内容吗？",
    confirmText: "放弃修改",
    danger: true,
  });
  if (!ok) return;
  pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
  els.editor.value = state.savedContent;
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  await validateCurrent();
  if (state.mode === "rules") await renderRulesTable();
  if (state.mode === "preview") renderMarkdownPreview(els.editor.value);
  setStatus("已还原未保存修改", "ok");
});

if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", updateMobileFabPosition);
  window.visualViewport.addEventListener("scroll", updateMobileFabPosition);
}


document.getElementById("btn-find").addEventListener("click", () => {
  if (els.findBar.classList.contains("hidden")) openFindBar();
  else setModalActive(els.findBar, false);
});
document.getElementById("btn-find-close").addEventListener("click", () => {
  setModalActive(els.findBar, false);
  els.editor.focus();
});
document.getElementById("btn-find-next").addEventListener("click", () => runInFileFind(true, 1));
document.getElementById("btn-find-prev").addEventListener("click", () => runInFileFind(true, -1));
els.findInput.addEventListener("input", () => runInFileFind(true, 1));
els.findInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runInFileFind(true, e.shiftKey ? -1 : 1);
  } else if (e.key === "Escape") {
    setModalActive(els.findBar, false);
    els.editor.focus();
  }
});
document.getElementById("btn-jump-top").addEventListener("click", () => {
  if (!state.currentPath) return;
  jumpToLine(1);
});
document.getElementById("btn-jump-bottom").addEventListener("click", () => {
  if (!state.currentPath) return;
  jumpToLine(state.editorLines.length);
});
els.statusCursor.addEventListener("click", async () => {
  if (!state.currentPath) return;
  const total = state.editorLines.length || 1;
  const raw = await showPrompt({
    title: "跳转到行",
    message: `请输入行号（1 - ${total}）：`,
    placeholder: "例如 120",
    confirmText: "跳转",
  });
  if (!raw) return;
  const lineNum = Number(raw.trim());
  if (!Number.isFinite(lineNum) || lineNum < 1) return;
  if (state.mode !== "code") switchMode("code");
  jumpToLine(lineNum);
});
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && state.currentPath && state.mode === "code") {
    e.preventDefault();
    openFindBar();
  }
});

}
