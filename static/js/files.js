import { PINNED_HOST_VALUE, state, els, api, setStatus, isDirty, updateDirtyBadge, updateHistoryButtonState, updateMobileFabPosition, showPane, setMobileSidebar, setModalActive, escapeHtml } from "./state.js";
import { syncAndRenderEditor, resetUndoHistory, pushUndoState, syncCommittedSnapshot, updateCursorPos, scheduleVirtualRender, runInFileFind, renderVirtualEditor, updateLineNumbers, getCurrentLineHeight } from "./editor.js";
import { renderRulesTable, renderMarkdownPreview, switchMode } from "./rules.js";
import { refreshHosts } from "./hosts.js";
import { refreshGitStatus } from "./modals.js";
import { showConfirm, showPrompt } from "./dialog.js";

let autoValidateTimer = 0;
export function scheduleAutoValidate() {
  if (autoValidateTimer) clearTimeout(autoValidateTimer);
  if (!state.currentPath) return;
  const delay = state.editorLines.length > 1000 ? 900 : 500;
  autoValidateTimer = setTimeout(() => {
    autoValidateTimer = 0;
    validateCurrent();
  }, delay);
}


export function joinPosixPath(rootDir, relPath) {
  const base = (rootDir || "/").replace(/\/+$/, "") || "/";
  const rel = (relPath || "").replace(/^\/+/, "");
  return base === "/" ? `/${rel}` : `${base}/${rel}`;
}

export function findPinnedHost(dirHost, relPath) {
  if (!dirHost) return null;
  const targetPath = joinPosixPath(dirHost.root_dir, relPath);
  return state.hosts.find(
    (h) =>
      h.target_type === "file" &&
      h.host === dirHost.host &&
      Number(h.port || 22) === Number(dirHost.port || 22) &&
      h.username === dirHost.username &&
      h.root_dir === targetPath
  ) || null;
}

export function renderTreeNodes(nodes, depth = 0) {
  const frag = document.createDocumentFragment();
  const currentDirHost = state.hosts.find((h) => h.id === state.currentHost && h.target_type !== "file") || null;
  for (const node of nodes) {
    const row = document.createElement("div");
    row.className = "tree-item" + (node.path === state.currentPath && state.activeFileHost === state.currentHost ? " active" : "");
    row.style.paddingLeft = `${8 + depth * 14}px`;

    const label = document.createElement("span");
    label.className = "tree-label";
    const icon = node.type === "dir" ? (state.expandedDirs.has(node.path) ? "▾" : "▸") : "📄";
    label.textContent = `${icon} ${node.name}`;
    row.appendChild(label);

    const ops = document.createElement("span");
    ops.className = "tree-ops";

    if (node.type === "dir" && state.currentHost !== "local") {
      const hideBtn = document.createElement("button");
      hideBtn.className = "tree-hide";
      hideBtn.textContent = "隐藏";
      hideBtn.title = "仅在目录树中隐藏，不删除远程文件";
      hideBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          await api("/api/hosts/ignore", {
            method: "POST",
            body: JSON.stringify({ host: state.currentHost, path: node.path }),
          });
          await refreshHosts();
          await refreshFiles();
          setStatus(`已隐藏目录 ${node.path}（可在主机设置中恢复显示）`, "ok");
        } catch (err) {
          setStatus(err.message, "err");
        }
      });
      ops.appendChild(hideBtn);
    } else if (node.type === "file" && state.currentHost !== "local" && currentDirHost) {
      const pinned = findPinnedHost(currentDirHost, node.path);
      const pinBtn = document.createElement("button");
      pinBtn.className = "tree-pin" + (pinned ? " pinned" : "");
      pinBtn.textContent = pinned ? "已快捷" : "+ 快捷";
      pinBtn.title = pinned ? "从快捷文件移除（不删除远程文件）" : "添加到快捷文件";
      pinBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          if (pinned) {
            await api(`/api/hosts?id=${encodeURIComponent(pinned.id)}`, { method: "DELETE" });
            setStatus(`已取消快捷 ${node.name}`, "ok");
          } else {
            await api("/api/hosts/pin-file", {
              method: "POST",
              body: JSON.stringify({ host: state.currentHost, path: node.path }),
            });
            setStatus(`已添加到快捷文件：${node.name}`, "ok");
          }
          await refreshHosts();
          renderTree();
        } catch (err) {
          setStatus(err.message, "err");
        }
      });
      ops.appendChild(pinBtn);
    }

    row.appendChild(ops);

    row.addEventListener("click", () => {
      if (node.type === "dir") {
        if (state.expandedDirs.has(node.path)) state.expandedDirs.delete(node.path);
        else state.expandedDirs.add(node.path);
        renderTree();
      } else {
        openFile(node.path);
      }
    });

    frag.appendChild(row);
    if (node.type === "dir" && state.expandedDirs.has(node.path) && node.children?.length) {
      frag.appendChild(renderTreeNodes(node.children, depth + 1));
    }
  }
  return frag;
}

export function renderPinnedTree(fileHosts) {
  const frag = document.createDocumentFragment();
  for (const h of fileHosts) {
    const fileName = h.root_dir.split("/").filter(Boolean).pop() || h.root_dir;
    const row = document.createElement("div");
    const isActive = state.activeFileHost === h.id && state.currentPath === fileName;
    row.className = "tree-item pinned-item" + (isActive ? " active" : "");
    row.title = `${h.username}@${h.host}:${h.root_dir}`;

    const top = document.createElement("div");
    top.className = "pinned-item-top";

    const label = document.createElement("span");
    label.className = "tree-label";
    label.textContent = `📄 ${h.name}`;
    top.appendChild(label);

    const ops = document.createElement("span");
    ops.className = "tree-ops";

    const sub = document.createElement("span");
    sub.className = "tree-sub";
    sub.textContent = h.host;
    ops.appendChild(sub);

    const unpinBtn = document.createElement("button");
    unpinBtn.className = "tree-unpin";
    unpinBtn.textContent = "✕";
    unpinBtn.title = "移除快捷文件（仅删除配置，不删除远程文件）";
    unpinBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        await api(`/api/hosts?id=${encodeURIComponent(h.id)}`, { method: "DELETE" });
        await refreshHosts();
        await refreshFiles();
        setStatus(`已移除快捷文件 ${h.name}`, "ok");
      } catch (err) {
        setStatus(err.message, "err");
      }
    });
    ops.appendChild(unpinBtn);
    top.appendChild(ops);
    row.appendChild(top);

    const bottom = document.createElement("div");
    bottom.className = "pinned-item-bottom";
    const pathEl = document.createElement("span");
    pathEl.className = "pinned-item-path";
    pathEl.textContent = h.root_dir;
    bottom.appendChild(pathEl);
    row.appendChild(bottom);

    row.addEventListener("click", () => openFile(fileName, null, h.id));
    frag.appendChild(row);
  }
  return frag;
}

export function renderTree() {
  els.fileTree.innerHTML = "";
  if (state.currentHost === PINNED_HOST_VALUE) {
    const fileHosts = state.hosts.filter((h) => h.target_type === "file");
    if (!fileHosts.length) {
      els.fileTree.innerHTML = '<div class="muted" style="padding:12px;">暂无快捷文件，可在目录中点击「+ 快捷」添加</div>';
      return;
    }
    els.fileTree.appendChild(renderPinnedTree(fileHosts));
    return;
  }
  if (!state.currentHost) {
    els.fileTree.innerHTML = '<div class="muted" style="padding:12px;">尚未配置远程主机，请点击上方「主机」按钮添加</div>';
    return;
  }
  if (state.treeLoading) {
    els.fileTree.innerHTML = '<div class="muted" style="padding:12px;">正在加载目录...</div>';
    return;
  }
  if (state.treeError) {
    const errWrap = document.createElement("div");
    errWrap.style.cssText = "padding:12px;display:flex;flex-direction:column;gap:8px;align-items:flex-start;";
    const errMsg = document.createElement("div");
    errMsg.className = "muted";
    errMsg.style.color = "var(--err)";
    errMsg.textContent = state.treeError;
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "btn btn-sm";
    retryBtn.textContent = "重新加载";
    retryBtn.addEventListener("click", () => refreshFiles().catch((err) => setStatus(err.message, "err")));
    errWrap.appendChild(errMsg);
    errWrap.appendChild(retryBtn);
    els.fileTree.appendChild(errWrap);
    return;
  }
  if (!state.tree.length) {
    els.fileTree.innerHTML = '<div class="muted" style="padding:12px;">目录为空</div>';
    return;
  }
  els.fileTree.appendChild(renderTreeNodes(state.tree));
}

let refreshFilesSeq = 0;

export async function refreshFiles() {
  const seq = ++refreshFilesSeq;
  if (state.currentHost === PINNED_HOST_VALUE) {
    state.tree = [];
    state.treeLoading = false;
    state.treeError = "";
    if (els.searchBox) els.searchBox.classList.add("hidden");
    if (els.searchResults) els.searchResults.classList.add("hidden");
    els.workspaceRoot.textContent = "快捷文件";
    els.workspaceRoot.title = "单文件快捷入口";
    renderTree();
    return;
  }
  if (els.searchBox) els.searchBox.classList.remove("hidden");
  if (!state.currentHost) {
    state.tree = [];
    state.treeLoading = false;
    state.treeError = "";
    els.workspaceRoot.textContent = "未连接主机";
    els.workspaceRoot.title = "";
    renderTree();
    return;
  }
  state.tree = [];
  state.treeLoading = true;
  state.treeError = "";
  renderTree();
  try {
    const data = await api(`/api/files?host=${encodeURIComponent(state.currentHost)}`);
    if (seq !== refreshFilesSeq) return;
    state.treeLoading = false;
    state.treeError = "";
    state.tree = data.tree || [];
    els.workspaceRoot.textContent = data.root;
    els.workspaceRoot.title = data.root;
    renderTree();
  } catch (err) {
    if (seq !== refreshFilesSeq) return;
    state.treeLoading = false;
    state.treeError = err.message || "加载目录失败";
    renderTree();
    throw err;
  }
}


export function applyValidation(v) {
  if (!v) return;
  const nextDiag = new Map();
  if (!v.valid && v.line) {
    nextDiag.set(Number(v.line), { level: "err", message: v.message || "语法错误" });
  } else if (v.stats && Array.isArray(v.stats.duplicates)) {
    for (const d of v.stats.duplicates) {
      nextDiag.set(Number(d.line), { level: "warn", message: `与第 ${d.first_line} 行重复` });
    }
  }
  state.diagnostics = nextDiag;
  syncAndRenderEditor();

  if (!v.valid) setStatus(v.message, "err");
  else if (v.warning) setStatus(v.message, "warn");
  else setStatus(v.message, "ok");
}


const READONLY_LOCK_BTN_IDS = [
  "btn-find",
  "btn-comment",
  "btn-uncomment",
  "btn-indent",
  "btn-outdent",
  "btn-format",
  "btn-save",
  "btn-history",
];

function syncReadonlyToolbar(readonly) {
  for (const id of READONLY_LOCK_BTN_IDS) {
    const btn = document.getElementById(id);
    if (btn) btn.disabled = Boolean(readonly);
  }
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    const m = btn.dataset.mode;
    if (m === "code" || m === "rules") {
      btn.disabled = Boolean(readonly);
    }
  });
  if (readonly) {
    if (els.btnUndo) els.btnUndo.disabled = true;
    setModalActive(els.findBar, false);
    if (els.statusCursor) els.statusCursor.textContent = "只读预览";
  }
}

export async function openFile(path, targetLine = null, hostOverride = null) {
  const targetHost = hostOverride || state.currentHost;
  if (!targetHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  if (isDirty()) {
    const ok = await showConfirm({
      title: "未保存修改",
      message: "当前文件有未保存修改，确定切换文件吗？",
      confirmText: "放弃并切换",
      danger: true,
    });
    if (!ok) return;
  }
  try {
    const data = await api(`/api/file?path=${encodeURIComponent(path)}&host=${encodeURIComponent(targetHost)}`);
    const wasReadonly = Boolean(state.readonlyDoc);
    state.activeFileHost = targetHost;
    state.currentPath = data.path;
    state.rulesRenderLimit = 300;
    const hostObj = state.hosts.find((h) => h.id === targetHost);
    if (hostObj && hostObj.target_type === "file") {
      localStorage.setItem("editor-last-pinned-id", hostObj.id);
      els.currentPath.textContent = `${hostObj.name} (${hostObj.root_dir})`;
      els.currentPath.title = `${hostObj.username}@${hostObj.host}:${hostObj.root_dir}`;
    } else {
      els.currentPath.textContent = data.path;
      els.currentPath.title = data.path;
    }

    if (data.readonly) {
      state.readonlyDoc = {
        type: data.doc_type,
        data: data.doc_data || null,
        rawUrl: data.raw_url || "",
        size: data.size || 0,
      };
      state.savedContent = "";
      els.editor.value = "";
      resetUndoHistory("");
      syncReadonlyToolbar(true);
      updateHistoryButtonState(0);
      updateDirtyBadge();
      renderTree();
      applyValidation(data.validation);
      await switchMode("preview");
      setMobileSidebar(false);
      return;
    }

    state.readonlyDoc = null;
    if (wasReadonly) state.mode = "code";
    syncReadonlyToolbar(false);
    state.savedContent = data.content;
    els.editor.value = data.content;
    resetUndoHistory(data.content);
    if (els.codeWrapper) {
      els.codeWrapper.scrollTop = 0;
      els.codeWrapper.scrollLeft = 0;
    }
    updateLineNumbers();
    updateDirtyBadge();
    updateHistoryButtonState(data.history_count || 0);
    renderTree();
    applyValidation(data.validation);
    switchMode(state.mode);
    if (targetLine && state.mode === "code") {
      jumpToLine(targetLine);
    }
    if (els.findBar && !els.findBar.classList.contains("hidden")) {
      runInFileFind(false);
    }
    setMobileSidebar(false);
  } catch (err) {
    setStatus(err.message, "err");
  }
}

export function jumpToLine(lineNum) {
  const lines = state.editorLines;
  const clampedLine = Math.max(1, Math.min(lines.length, Number(lineNum) || 1));
  let offset = 0;
  for (let i = 0; i < clampedLine - 1; i += 1) {
    offset += lines[i].length + 1;
  }
  const lh = getCurrentLineHeight() || 20;
  const scroller = els.codeWrapper || els.editor;
  const targetScroll = Math.max(0, (clampedLine - 1) * lh - (scroller.clientHeight || 400) / 3);
  scroller.scrollTop = targetScroll;
  els.editor.focus({ preventScroll: true });
  els.editor.setSelectionRange(offset, offset);
  renderVirtualEditor(true);
  updateCursorPos();
}

export async function saveCurrentFile() {
  if (!state.currentPath || state.readonlyDoc) return;
  const targetHost = state.activeFileHost || state.currentHost;
  try {
    const data = await api("/api/file", {
      method: "POST",
      body: JSON.stringify({ host: targetHost, path: state.currentPath, content: els.editor.value }),
    });
    state.savedContent = els.editor.value;
    updateDirtyBadge();
    if (typeof data.history_count === "number") {
      updateHistoryButtonState(data.history_count);
    }
    applyValidation(data.validation);
    if (state.localWorkspaceEnabled && targetHost === "local") {
      await refreshGitStatus();
    }
  } catch (err) {
    setStatus(err.message, "err");
  }
}

export async function validateCurrent() {
  if (!state.currentPath || state.readonlyDoc) return;
  try {
    const v = await api("/api/validate", {
      method: "POST",
      body: JSON.stringify({ path: state.currentPath, content: els.editor.value }),
    });
    applyValidation(v);
  } catch (err) {
    setStatus(err.message, "err");
  }
}

export async function formatCurrent() {
  if (!state.currentPath || state.readonlyDoc) return;
  try {
    const data = await api("/api/format", {
      method: "POST",
      body: JSON.stringify({ path: state.currentPath, content: els.editor.value }),
    });
    pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
    els.editor.value = data.content;
    syncCommittedSnapshot();
    syncAndRenderEditor();
    updateDirtyBadge();
    applyValidation(data.validation);
    if (state.mode === "rules") await renderRulesTable();
  } catch (err) {
    setStatus(err.message, "err");
  }
}


export function bindFileEvents() {
document.getElementById("btn-new-file").addEventListener("click", async () => {
  if (!state.currentHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  const path = await showPrompt({
    title: "新建文件",
    message: "输入新文件相对路径：",
    placeholder: "例如 rules/direct.list 或 config.yaml",
    confirmText: "创建",
  });
  if (!path) return;
  try {
    await api("/api/file", { method: "POST", body: JSON.stringify({ host: state.currentHost, path: path.trim(), content: "" }) });
    await refreshFiles();
    await openFile(path.trim());
  } catch (err) {
    setStatus(err.message, "err");
  }
});

document.getElementById("btn-new-dir").addEventListener("click", async () => {
  if (!state.currentHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  const path = await showPrompt({
    title: "新建目录",
    message: "输入新目录相对路径：",
    placeholder: "例如 rules",
    confirmText: "创建",
  });
  if (!path) return;
  try {
    await api("/api/mkdir", { method: "POST", body: JSON.stringify({ host: state.currentHost, path: path.trim() }) });
    state.expandedDirs.add(path.trim());
    await refreshFiles();
  } catch (err) {
    setStatus(err.message, "err");
  }
});

els.searchInput.addEventListener("keydown", async (e) => {
  if (e.key !== "Enter") return;
  if (!state.currentHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  const q = els.searchInput.value.trim();
  if (!q) {
    els.searchResults.classList.add("hidden");
    return;
  }
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}&host=${encodeURIComponent(state.currentHost)}`);
    els.searchResults.innerHTML = "";
    els.searchResults.classList.remove("hidden");
    if (!data.results.length) {
      els.searchResults.innerHTML = '<div class="muted" style="padding:8px;">无匹配内容</div>';
      return;
    }
    for (const hit of data.results) {
      const div = document.createElement("div");
      div.className = "search-hit";
      div.innerHTML = `<div class="search-hit-path">${escapeHtml(hit.path)}:${Number(hit.line)}</div><div class="muted">${escapeHtml(hit.text)}</div>`;
      div.addEventListener("click", () => {
        state.mode = "code";
        openFile(hit.path, hit.line);
      });
      els.searchResults.appendChild(div);
    }
  } catch (err) {
    setStatus(err.message, "err");
  }
});

document.getElementById("btn-sidebar-toggle").addEventListener("click", () => {
  const isOpen = els.sidebar && els.sidebar.classList.contains("open");
  setMobileSidebar(!isOpen);
});
document.getElementById("btn-sidebar-close").addEventListener("click", () => setMobileSidebar(false));
els.sidebarBackdrop.addEventListener("click", () => setMobileSidebar(false));
els.emptyState.addEventListener("click", () => {
  if (window.innerWidth <= 768) setMobileSidebar(true);
});

}
