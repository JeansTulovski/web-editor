const PINNED_HOST_VALUE = "__pinned__";

const state = {
  tree: [],
  localWorkspaceEnabled: false,
  currentHost: "",
  activeFileHost: "",
  hosts: [],
  currentPath: "",
  savedContent: "",
  mode: "code",
  expandedDirs: new Set(),
  diagnostics: new Map(),
  editorLines: [""],
  maxLineCols: 0,
  virtualRange: { start: -1, end: -1 },
  rulesRenderLimit: 300,
  rulesCache: { content: null, analysis: null },
  undoStack: [],
  redoStack: [],
};

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const els = {
  fileTree: document.getElementById("file-tree"),
  searchBox: document.querySelector(".search-box"),
  searchInput: document.getElementById("global-search"),
  searchResults: document.getElementById("search-results"),
  workspaceRoot: document.getElementById("workspace-root"),
  currentPath: document.getElementById("current-path"),
  dirtyBadge: document.getElementById("dirty-badge"),
  emptyState: document.getElementById("empty-state"),
  codePane: document.getElementById("code-pane"),
  codeWrapper: document.querySelector(".code-wrapper"),
  codeStage: document.querySelector(".code-stage"),
  rulesPane: document.getElementById("rules-pane"),
  previewPane: document.getElementById("preview-pane"),
  editor: document.getElementById("code-editor"),
  codeHighlight: document.getElementById("code-highlight"),
  lineNumbers: document.getElementById("line-numbers"),
  statusValidation: document.getElementById("status-validation"),
  statusCursor: document.getElementById("status-cursor"),
  ruleFilter: document.getElementById("rule-filter"),
  ruleNewInput: document.getElementById("rule-new-input"),
  rulesSummary: document.getElementById("rules-summary"),
  rulesTbody: document.getElementById("rules-tbody"),
  mdPreview: document.getElementById("md-preview"),
  gitBadge: document.getElementById("git-badge"),
  btnGit: document.getElementById("btn-git"),
  gitModal: document.getElementById("git-modal"),
  gitInfo: document.getElementById("git-info"),
  gitMessage: document.getElementById("git-message"),
  gitPullFirst: document.getElementById("git-pull-first"),
  gitLog: document.getElementById("git-log"),
  historyModal: document.getElementById("history-modal"),
  historyPath: document.getElementById("history-path"),
  historyList: document.getElementById("history-list"),
  historyPreviewWrap: document.getElementById("history-preview-wrap"),
  historyPreviewTitle: document.getElementById("history-preview-title"),
  historyPreview: document.getElementById("history-preview"),
  btnHistoryClear: document.getElementById("btn-history-clear"),
  hostSelect: document.getElementById("host-select"),
  hostsModal: document.getElementById("hosts-modal"),
  hostsList: document.getElementById("hosts-list"),
  hostForm: document.getElementById("host-form"),
  hostId: document.getElementById("host-id"),
  hostCopyFromId: document.getElementById("host-copy-from-id"),
  hostName: document.getElementById("host-name"),
  hostIp: document.getElementById("host-ip"),
  hostPort: document.getElementById("host-port"),
  hostUser: document.getElementById("host-acct"),
  hostAuthType: document.getElementById("host-auth-type"),
  hostTargetType: document.getElementById("host-target-type"),
  hostRootLabel: document.getElementById("host-root-label"),
  hostRootDir: document.getElementById("host-root-dir"),
  hostIgnoreRow: document.getElementById("host-ignore-row"),
  hostPasswordRow: document.getElementById("host-password-row"),
  hostPassword: document.getElementById("host-cred"),
  hostKeyFields: document.getElementById("host-key-fields"),
  hostKeyPath: document.getElementById("host-key-path"),
  hostPassphrase: document.getElementById("host-key-cred"),
  hostIgnorePaths: document.getElementById("host-ignore-paths"),
  hostTestMsg: document.getElementById("host-test-msg"),
  btnHostSave: document.getElementById("btn-host-save"),
  btnHostSaveCopy: document.getElementById("btn-host-save-copy"),
  btnUpdate: document.getElementById("btn-update"),
  updateDot: document.getElementById("update-dot"),
  updateModal: document.getElementById("update-modal"),
  updateSummary: document.getElementById("update-summary"),
  updateCommits: document.getElementById("update-commits"),
  updateCmd: document.getElementById("update-cmd"),
  sidebar: document.querySelector(".sidebar"),
  sidebarBackdrop: document.getElementById("sidebar-backdrop"),
  btnFontReset: document.getElementById("btn-font-reset"),
  mobileFabGroup: document.getElementById("mobile-fab-group"),
  findBar: document.getElementById("find-bar"),
  findInput: document.getElementById("find-input"),
  findCount: document.getElementById("find-count"),
  btnUndo: document.getElementById("btn-undo"),
};

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function setStatus(msg, level = "ok") {
  els.statusValidation.textContent = msg;
  els.statusValidation.className = `status-msg ${level}`;
}

function isDirty() {
  return Boolean(state.currentPath) && els.editor.value !== state.savedContent;
}

function updateMobileFabPosition() {
  if (!els.mobileFabGroup || !window.visualViewport) return;
  const vv = window.visualViewport;
  const kbOffset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
  els.mobileFabGroup.style.bottom = kbOffset > 50 ? `${Math.round(kbOffset + 12)}px` : "";
}

function updateDirtyBadge() {
  const dirty = isDirty();
  els.dirtyBadge.classList.toggle("hidden", !dirty);
  if (els.mobileFabGroup) {
    els.mobileFabGroup.classList.toggle("hidden", !dirty);
    if (dirty) updateMobileFabPosition();
  }
}

function syncEditorLines() {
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

function ensureVirtualLayers() {
  if (!lnInnerEl || !els.lineNumbers.contains(lnInnerEl)) {
    els.lineNumbers.innerHTML = '<div class="ln-inner"></div>';
    lnInnerEl = els.lineNumbers.firstElementChild;
  }
  if (!hlInnerEl || !els.codeHighlight.contains(hlInnerEl)) {
    els.codeHighlight.innerHTML = '<div class="hl-inner"></div>';
    hlInnerEl = els.codeHighlight.firstElementChild;
  }
}

function syncVirtualContainerSize() {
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

function renderVirtualEditor(force = false) {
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

function syncAndRenderEditor() {
  syncEditorLines();
  renderVirtualEditor(true);
}

function scheduleVirtualRender() {
  if (virtualRaf) cancelAnimationFrame(virtualRaf);
  virtualRaf = requestAnimationFrame(() => {
    virtualRaf = 0;
    syncEditorLines();
    renderVirtualEditor(true);
  });
}

function updateLineNumbers() {
  syncAndRenderEditor();
}

function updateHighlight() {
  scheduleVirtualRender();
}

let autoValidateTimer = 0;
function scheduleAutoValidate() {
  if (autoValidateTimer) clearTimeout(autoValidateTimer);
  if (!state.currentPath) return;
  const delay = state.editorLines.length > 1000 ? 900 : 500;
  autoValidateTimer = setTimeout(() => {
    autoValidateTimer = 0;
    validateCurrent();
  }, delay);
}

function updateCursorPos() {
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

function joinPosixPath(rootDir, relPath) {
  const base = (rootDir || "/").replace(/\/+$/, "") || "/";
  const rel = (relPath || "").replace(/^\/+/, "");
  return base === "/" ? `/${rel}` : `${base}/${rel}`;
}

function findPinnedHost(dirHost, relPath) {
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

function renderTreeNodes(nodes, depth = 0) {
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

function renderPinnedTree(fileHosts) {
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

function renderTree() {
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
  if (!state.tree.length) {
    els.fileTree.innerHTML = '<div class="muted" style="padding:12px;">目录为空</div>';
    return;
  }
  els.fileTree.appendChild(renderTreeNodes(state.tree));
}

async function refreshFiles() {
  if (state.currentHost === PINNED_HOST_VALUE) {
    state.tree = [];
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
    els.workspaceRoot.textContent = "未连接主机";
    els.workspaceRoot.title = "";
    renderTree();
    return;
  }
  const data = await api(`/api/files?host=${encodeURIComponent(state.currentHost)}`);
  state.tree = data.tree || [];
  els.workspaceRoot.textContent = data.root;
  els.workspaceRoot.title = data.root;
  renderTree();
}

async function refreshHosts(preferPinned = false) {
  try {
    const data = await api("/api/hosts");
    state.hosts = data.hosts || [];
    state.localWorkspaceEnabled = Boolean(data.local_workspace_enabled);
    els.btnGit.classList.toggle("hidden", !state.localWorkspaceEnabled);

    const fileHosts = state.hosts.filter((h) => h.target_type === "file");
    const dirHosts = state.hosts.filter((h) => h.target_type !== "file");
    els.hostSelect.innerHTML = "";
    if (fileHosts.length > 0) {
      const pinnedOpt = document.createElement("option");
      pinnedOpt.value = PINNED_HOST_VALUE;
      pinnedOpt.textContent = `⭐ 快捷文件 (${fileHosts.length})`;
      els.hostSelect.appendChild(pinnedOpt);
    }
    if (state.localWorkspaceEnabled) {
      const localOpt = document.createElement("option");
      localOpt.value = "local";
      localOpt.textContent = "本地工作区";
      els.hostSelect.appendChild(localOpt);
    }
    for (const h of dirHosts) {
      const opt = document.createElement("option");
      opt.value = h.id;
      opt.textContent = `🌐 ${h.name} (${h.host})`;
      els.hostSelect.appendChild(opt);
    }
    els.hostSelect.classList.remove("hidden");
    if (!fileHosts.length && !state.localWorkspaceEnabled && !dirHosts.length) {
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "请先添加远程主机";
      els.hostSelect.appendChild(emptyOpt);
    }

    const isValidChoice = (id) =>
      (id === PINNED_HOST_VALUE && fileHosts.length > 0) ||
      (id === "local" && state.localWorkspaceEnabled) ||
      (id && dirHosts.some((h) => h.id === id));

    const lastSaved = localStorage.getItem("editor-last-host") || "";
    if (preferPinned && fileHosts.length > 0) {
      state.currentHost = PINNED_HOST_VALUE;
      els.hostSelect.value = PINNED_HOST_VALUE;
    } else if (isValidChoice(state.currentHost)) {
      els.hostSelect.value = state.currentHost;
    } else if (isValidChoice(lastSaved)) {
      state.currentHost = lastSaved;
      els.hostSelect.value = lastSaved;
    } else if (fileHosts.length) {
      state.currentHost = PINNED_HOST_VALUE;
      els.hostSelect.value = PINNED_HOST_VALUE;
    } else if (dirHosts.length) {
      state.currentHost = dirHosts[0].id;
      els.hostSelect.value = state.currentHost;
    } else if (state.localWorkspaceEnabled) {
      state.currentHost = "local";
      els.hostSelect.value = "local";
    } else {
      state.currentHost = "";
      els.hostSelect.value = "";
    }
    if (state.currentHost) {
      localStorage.setItem("editor-last-host", state.currentHost);
    }
  } catch (err) {
    setStatus(err.message, "err");
  }
}

async function refreshGitStatus() {
  try {
    const git = await api("/api/git/status");
    if (!git.is_repo) {
      els.gitBadge.textContent = "";
      return git;
    }
    els.gitBadge.textContent = git.dirty ? `(${git.changes.length})` : "";
    return git;
  } catch {
    return { is_repo: false };
  }
}

function showPane(mode) {
  els.emptyState.classList.toggle("hidden", mode !== "empty");
  els.codePane.classList.toggle("hidden", mode !== "code");
  els.rulesPane.classList.toggle("hidden", mode !== "rules");
  els.previewPane.classList.toggle("hidden", mode !== "preview");
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
}

function applyValidation(v) {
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

function setMobileSidebar(open) {
  if (els.sidebar) els.sidebar.classList.toggle("open", open);
  if (els.sidebarBackdrop) els.sidebarBackdrop.classList.toggle("hidden", !open);
}

async function openFile(path, targetLine = null, hostOverride = null) {
  const targetHost = hostOverride || state.currentHost;
  if (!targetHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  if (isDirty() && !confirm("当前文件有未保存修改，确定切换吗？")) return;
  try {
    const data = await api(`/api/file?path=${encodeURIComponent(path)}&host=${encodeURIComponent(targetHost)}`);
    state.activeFileHost = targetHost;
    state.currentPath = data.path;
    state.savedContent = data.content;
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
    els.editor.value = data.content;
    resetUndoHistory(data.content);
    if (els.codeWrapper) {
      els.codeWrapper.scrollTop = 0;
      els.codeWrapper.scrollLeft = 0;
    }
    updateLineNumbers();
    updateDirtyBadge();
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

function jumpToLine(lineNum) {
  const lines = state.editorLines;
  const clampedLine = Math.max(1, Math.min(lines.length, Number(lineNum) || 1));
  let offset = 0;
  for (let i = 0; i < clampedLine - 1; i += 1) {
    offset += lines[i].length + 1;
  }
  const lh = currentLineHeight || 20;
  const scroller = els.codeWrapper || els.editor;
  const targetScroll = Math.max(0, (clampedLine - 1) * lh - (scroller.clientHeight || 400) / 3);
  scroller.scrollTop = targetScroll;
  els.editor.focus({ preventScroll: true });
  els.editor.setSelectionRange(offset, offset);
  renderVirtualEditor(true);
  updateCursorPos();
}

async function saveCurrentFile() {
  if (!state.currentPath) return;
  const targetHost = state.activeFileHost || state.currentHost;
  try {
    const data = await api("/api/file", {
      method: "POST",
      body: JSON.stringify({ host: targetHost, path: state.currentPath, content: els.editor.value }),
    });
    state.savedContent = els.editor.value;
    updateDirtyBadge();
    applyValidation(data.validation);
    if (state.localWorkspaceEnabled && targetHost === "local") {
      await refreshGitStatus();
    }
  } catch (err) {
    setStatus(err.message, "err");
  }
}

async function validateCurrent() {
  if (!state.currentPath) return;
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

async function formatCurrent() {
  if (!state.currentPath) return;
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

async function renderRulesTable(forceAnalyze = false) {
  if (!state.currentPath) return;
  const currentContent = els.editor.value;
  let analysis;
  if (!forceAnalyze && state.rulesCache.content === currentContent && state.rulesCache.analysis) {
    analysis = state.rulesCache.analysis;
  } else {
    analysis = await api("/api/rules/analyze", {
      method: "POST",
      body: JSON.stringify({ content: currentContent }),
    });
    state.rulesCache = { content: currentContent, analysis };
  }
  els.rulesSummary.textContent = `有效规则 ${analysis.active_count} 条 · 注释 ${analysis.comment_count} 条 · 重复 ${analysis.duplicate_count} 条`;

  const filter = els.ruleFilter.value.trim().toLowerCase();
  const lines = currentContent.split("\n");
  els.rulesTbody.innerHTML = "";

  const matched = [];
  for (const item of analysis.entries) {
    if (item.kind === "empty") continue;
    if (filter && !item.raw.toLowerCase().includes(filter)) continue;
    matched.push(item);
  }
  const visibleItems = matched.slice(0, state.rulesRenderLimit);
  const frag = document.createDocumentFragment();

  for (const item of visibleItems) {

    const tr = document.createElement("tr");
    const tdLine = document.createElement("td");
    tdLine.textContent = String(item.line);

    const tdState = document.createElement("td");
    const pill = document.createElement("span");
    if (item.kind === "comment") {
      pill.className = "pill pill-muted";
      pill.textContent = "注释";
    } else if (item.duplicate) {
      pill.className = "pill pill-dup";
      pill.textContent = `重复#${item.first_line}`;
    } else {
      pill.className = "pill pill-ok";
      pill.textContent = "有效";
    }
    tdState.appendChild(pill);

    const tdContent = document.createElement("td");
    const input = document.createElement("input");
    input.className = "rule-input";
    input.value = item.raw;
    input.addEventListener("change", () => {
      pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
      lines[item.line - 1] = input.value;
      els.editor.value = lines.join("\n");
      syncCommittedSnapshot();
      updateLineNumbers();
      updateDirtyBadge();
      renderRulesTable();
    });
    tdContent.appendChild(input);

    const tdOps = document.createElement("td");
    tdOps.style.display = "flex";
    tdOps.style.gap = "6px";

    const btnToggle = document.createElement("button");
    btnToggle.className = "btn";
    btnToggle.textContent = item.kind === "comment" ? "启用" : "禁用";
    btnToggle.addEventListener("click", () => {
      pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
      const cur = lines[item.line - 1];
      const trimmed = cur.trimStart();
      if (trimmed.startsWith("#")) {
        lines[item.line - 1] = trimmed.replace(/^#\s?/, "");
      } else {
        lines[item.line - 1] = `# ${cur}`;
      }
      els.editor.value = lines.join("\n");
      syncCommittedSnapshot();
      updateLineNumbers();
      updateDirtyBadge();
      renderRulesTable();
    });

    const btnDel = document.createElement("button");
    btnDel.className = "btn btn-danger";
    btnDel.textContent = "删除";
    btnDel.addEventListener("click", () => {
      pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
      lines.splice(item.line - 1, 1);
      els.editor.value = lines.join("\n");
      syncCommittedSnapshot();
      updateLineNumbers();
      updateDirtyBadge();
      renderRulesTable();
    });

    tdOps.appendChild(btnToggle);
    tdOps.appendChild(btnDel);

    tr.appendChild(tdLine);
    tr.appendChild(tdState);
    tr.appendChild(tdContent);
    tr.appendChild(tdOps);
    frag.appendChild(tr);
  }

  if (matched.length > visibleItems.length) {
    const moreTr = document.createElement("tr");
    const moreTd = document.createElement("td");
    moreTd.colSpan = 4;
    moreTd.style.textAlign = "center";
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "btn";
    moreBtn.textContent = `还有 ${matched.length - visibleItems.length} 条未显示 — 加载更多 (+300)`;
    moreBtn.addEventListener("click", () => {
      state.rulesRenderLimit += 300;
      renderRulesTable(false);
    });
    moreTd.appendChild(moreBtn);
    moreTr.appendChild(moreTd);
    frag.appendChild(moreTr);
  }
  els.rulesTbody.appendChild(frag);
}

function renderMarkdownPreview(text) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let html = esc(text);
  html = html.replace(/```([\s\S]*?)```/g, (_, code) => `<pre><code>${code.trim()}</code></pre>`);
  html = html.replace(/^### (.*)$/gm, "<h3>$1</h3>");
  html = html.replace(/^## (.*)$/gm, "<h2>$1</h2>");
  html = html.replace(/^# (.*)$/gm, "<h1>$1</h1>");
  html = html.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
  html = html.replace(/^- (.*)$/gm, "<li>$1</li>");
  html = html.replace(/\n{2,}/g, "</p><p>");
  els.mdPreview.innerHTML = `<p>${html}</p>`;
}

async function switchMode(mode) {
  state.mode = mode;
  if (!state.currentPath) {
    showPane("empty");
    return;
  }
  showPane(mode);
  if (mode === "rules") await renderRulesTable();
  if (mode === "preview") renderMarkdownPreview(els.editor.value);
}

const MAX_UNDO_STEPS = 50;
let lastCommittedSnapshot = { value: "", start: 0, end: 0 };
let lastInputSnapTime = 0;

function updateUndoButtonState() {
  if (els.btnUndo) els.btnUndo.disabled = state.undoStack.length === 0;
}

function syncCommittedSnapshot() {
  lastCommittedSnapshot = {
    value: els.editor.value,
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  };
}

function resetUndoHistory(content = "") {
  state.undoStack = [];
  state.redoStack = [];
  lastCommittedSnapshot = { value: content, start: 0, end: 0 };
  lastInputSnapTime = 0;
  updateUndoButtonState();
}

function pushUndoState(value, start = 0, end = 0) {
  const top = state.undoStack[state.undoStack.length - 1];
  if (top && top.value === value) return;
  state.undoStack.push({ value, start, end });
  if (state.undoStack.length > MAX_UNDO_STEPS) {
    state.undoStack.shift();
  }
  state.redoStack = [];
  updateUndoButtonState();
}

function applyHistoryEntry(entry) {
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

function performUndo() {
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

function performRedo() {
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
function saveEditorSelection() {
  lastEditorSelection = {
    start: els.editor.selectionStart || 0,
    end: els.editor.selectionEnd || 0,
  };
}

function getCommentConfig(filePath) {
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

function applyBlockComment(mode = "toggle") {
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

function applyIndent(outdent = false) {
  const text = els.editor.value;
  const start = els.editor.selectionStart || 0;
  const end = els.editor.selectionEnd || 0;
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const effectiveEnd = end > start && text[end - 1] === "\n" ? end - 1 : end;
  let lineEnd = text.indexOf("\n", effectiveEnd);
  if (lineEnd === -1) lineEnd = text.length;

  const isSinglePartial = !outdent && !text.slice(start, end).includes("\n") && !(start === lineStart && end === lineEnd && end > start);
  if (isSinglePartial) {
    pushUndoState(text, start, end);
    els.editor.value = text.slice(0, start) + "  " + text.slice(end);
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
      nextEnd = lineStart + newBlock.length;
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

    els.editor.setSelectionRange(nextStart, nextEnd);
  }

  saveEditorSelection();
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  updateCursorPos();
  scheduleAutoValidate();
}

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
  if (e.key === "Tab") {
    e.preventDefault();
    applyIndent(e.shiftKey);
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

document.getElementById("btn-new-file").addEventListener("click", async () => {
  if (!state.currentHost) {
    setStatus("请先选择或添加远程主机", "warn");
    return;
  }
  const path = prompt("输入新文件相对路径（例如 rules/direct.list 或 config.yaml）：");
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
  const path = prompt("输入新目录相对路径（例如 rules）：");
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

let ruleFilterTimer = 0;
els.ruleFilter.addEventListener("input", () => {
  if (ruleFilterTimer) clearTimeout(ruleFilterTimer);
  ruleFilterTimer = setTimeout(() => {
    ruleFilterTimer = 0;
    renderRulesTable(false);
  }, 150);
});
document.getElementById("btn-rule-add").addEventListener("click", () => {
  const val = els.ruleNewInput.value.trim();
  if (!val || !state.currentPath) return;
  pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
  const base = els.editor.value.replace(/\n*$/, "");
  els.editor.value = (base ? base + "\n" : "") + val + "\n";
  els.ruleNewInput.value = "";
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  renderRulesTable(true);
});

async function runDedup(sort) {
  if (!state.currentPath) return;
  try {
    const data = await api("/api/rules/dedup", {
      method: "POST",
      body: JSON.stringify({ content: els.editor.value, sort }),
    });
    pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
    els.editor.value = data.content;
    syncCommittedSnapshot();
    syncAndRenderEditor();
    updateDirtyBadge();
    await renderRulesTable(true);
    setStatus(`已移除 ${data.removed} 条重复规则`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
}
document.getElementById("btn-rule-dedup").addEventListener("click", () => runDedup(false));
document.getElementById("btn-rule-dedup-sort").addEventListener("click", () => runDedup(true));

async function batchToggleFilteredRules(commentOut) {
  if (!state.currentPath) return;
  const filter = els.ruleFilter.value.trim().toLowerCase();
  const lines = els.editor.value.split("\n");
  let changed = 0;
  const nextLines = lines.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (filter && !raw.toLowerCase().includes(filter)) return raw;
    const isComment = trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith(";");
    if (commentOut && !isComment) {
      changed += 1;
      return raw.replace(/^(\s*)/, "$1# ");
    }
    if (!commentOut && isComment) {
      changed += 1;
      return raw.replace(/^(\s*)(?:#|\/\/|;)\s?/, "$1");
    }
    return raw;
  });
  if (changed === 0) {
    setStatus(commentOut ? "当前筛选结果中没有可注释的规则" : "当前筛选结果中没有可取消的注释", "ok");
    return;
  }
  pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
  els.editor.value = nextLines.join("\n");
  syncCommittedSnapshot();
  syncAndRenderEditor();
  updateDirtyBadge();
  await renderRulesTable(true);
  setStatus(commentOut ? `已批量注释 ${changed} 条规则` : `已批量取消注释 ${changed} 条规则`, "ok");
}
document.getElementById("btn-rule-comment-all").addEventListener("click", () => batchToggleFilteredRules(true));
document.getElementById("btn-rule-uncomment-all").addEventListener("click", () => batchToggleFilteredRules(false));

document.getElementById("btn-theme").addEventListener("click", () => {
  document.body.classList.toggle("light");
  localStorage.setItem("editor-theme", document.body.classList.contains("light") ? "light" : "dark");
});
if (localStorage.getItem("editor-theme") === "light") document.body.classList.add("light");

// Git modal
document.getElementById("btn-git").addEventListener("click", async () => {
  if (state.currentHost !== "local") {
    setStatus("远程主机模式暂不支持本地 Git 同步", "warn");
    return;
  }
  const git = await refreshGitStatus();
  els.gitLog.classList.add("hidden");
  if (!git.is_repo) {
    els.gitInfo.textContent = git.message || "未检测到 Git 仓库";
  } else {
    const list = git.changes.length ? git.changes.join("\n") : "工作区干净，无未提交改动";
    els.gitInfo.textContent = `分支: ${git.branch}\n远端: ${git.has_remote ? "已配置" : "未配置"}\n\n${list}`;
  }
  els.gitModal.classList.remove("hidden");
});
document.getElementById("btn-git-close").addEventListener("click", () => els.gitModal.classList.add("hidden"));

async function doGitSync(push) {
  try {
    const res = await api("/api/git/sync", {
      method: "POST",
      body: JSON.stringify({
        message: els.gitMessage.value.trim(),
        push,
        pull_first: els.gitPullFirst.checked,
      }),
    });
    els.gitLog.textContent = (res.logs || []).join("\n");
    els.gitLog.classList.remove("hidden");
    await refreshGitStatus();
    setStatus("Git 同步完成", "ok");
  } catch (err) {
    els.gitLog.textContent = err.message;
    els.gitLog.classList.remove("hidden");
    setStatus(err.message, "err");
  }
}
document.getElementById("btn-git-commit").addEventListener("click", () => doGitSync(false));
document.getElementById("btn-git-push").addEventListener("click", () => doGitSync(true));

// History modal
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderHistoryPreview(content, filePath) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const lineHtmls =
    typeof window.renderHighlightedCode === "function"
      ? window.renderHighlightedCode(content, filePath, new Map()).split("\n")
      : content.split("\n").map((l) => esc(l) || "\u200b");
  els.historyPreview.innerHTML = lineHtmls
    .map(
      (lineHtml, idx) =>
        `<div class="history-code-row"><span class="history-ln">${idx + 1}</span><span class="history-code">${lineHtml}</span></div>`
    )
    .join("");
}

async function openHistoryModal() {
  if (!state.currentPath) {
    setStatus("请先选择要查看历史版本的文件", "warn");
    return;
  }
  els.historyPath.textContent = state.currentPath;
  els.historyPreviewWrap.classList.add("hidden");
  els.historyPreview.innerHTML = "";
  els.btnHistoryClear.classList.add("hidden");
  els.historyList.innerHTML = '<div class="muted" style="padding:12px;">加载中...</div>';
  els.historyModal.classList.remove("hidden");

  const targetHost = state.activeFileHost || state.currentHost;
  try {
    const data = await api(`/api/history?path=${encodeURIComponent(state.currentPath)}&host=${encodeURIComponent(targetHost)}`);
    const versions = data.versions || [];
    els.historyList.innerHTML = "";
    if (!versions.length) {
      els.historyList.innerHTML = '<div class="muted" style="padding:12px;">暂无历史快照（修改并保存文件后会自动生成）</div>';
      return;
    }
    els.btnHistoryClear.classList.remove("hidden");

    for (const item of versions) {
      const row = document.createElement("div");
      row.className = "history-item";

      const meta = document.createElement("div");
      meta.className = "history-meta";
      const timeEl = document.createElement("span");
      timeEl.className = "history-time";
      timeEl.textContent = item.label;
      const sizeEl = document.createElement("span");
      sizeEl.className = "muted";
      sizeEl.textContent = formatBytes(item.size);
      meta.appendChild(timeEl);
      meta.appendChild(sizeEl);

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const btnPreview = document.createElement("button");
      btnPreview.className = "btn";
      btnPreview.textContent = "预览";
      btnPreview.addEventListener("click", async () => {
        try {
          const res = await api(
            `/api/history/content?path=${encodeURIComponent(state.currentPath)}&version=${encodeURIComponent(item.version)}&host=${encodeURIComponent(targetHost)}`
          );
          els.historyPreviewTitle.textContent = `快照内容：${item.label}`;
          renderHistoryPreview(res.content, state.currentPath);
          els.historyPreviewWrap.classList.remove("hidden");
        } catch (err) {
          setStatus(err.message, "err");
        }
      });

      const btnRestore = document.createElement("button");
      btnRestore.className = "btn btn-primary";
      btnRestore.textContent = "恢复";
      btnRestore.addEventListener("click", async () => {
        const extra = isDirty() ? "\n当前编辑器有未保存修改，将被覆盖。" : "";
        if (!confirm(`确定将 ${state.currentPath} 恢复到 ${item.label} 吗？${extra}`)) return;
        try {
          const res = await api("/api/history/restore", {
            method: "POST",
            body: JSON.stringify({ host: targetHost, path: state.currentPath, version: item.version }),
          });
          pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
          els.editor.value = res.content;
          state.savedContent = res.content;
          syncCommittedSnapshot();
          updateLineNumbers();
          updateDirtyBadge();
          applyValidation(res.validation);
          if (state.mode === "rules") await renderRulesTable(true);
          if (state.mode === "preview") renderMarkdownPreview(els.editor.value);
          if (state.localWorkspaceEnabled && targetHost === "local") {
            await refreshGitStatus();
          }
          els.historyModal.classList.add("hidden");
          setStatus(`已恢复到快照 ${item.label}`, "ok");
        } catch (err) {
          setStatus(err.message, "err");
        }
      });

      const btnDelete = document.createElement("button");
      btnDelete.className = "btn btn-danger";
      btnDelete.textContent = "删除";
      btnDelete.addEventListener("click", async () => {
        if (!confirm(`确定彻底删除快照 ${item.label} 吗？删除后无法恢复。`)) return;
        try {
          await api(
            `/api/history?path=${encodeURIComponent(state.currentPath)}&version=${encodeURIComponent(item.version)}&host=${encodeURIComponent(targetHost)}`,
            { method: "DELETE" }
          );
          await openHistoryModal();
          setStatus(`已彻底删除快照 ${item.label}`, "ok");
        } catch (err) {
          setStatus(err.message, "err");
        }
      });

      actions.appendChild(btnPreview);
      actions.appendChild(btnRestore);
      actions.appendChild(btnDelete);
      row.appendChild(meta);
      row.appendChild(actions);
      els.historyList.appendChild(row);
    }
  } catch (err) {
    els.historyList.innerHTML = "";
    const errDiv = document.createElement("div");
    errDiv.className = "muted";
    errDiv.style.cssText = "padding:12px;color:var(--err);";
    errDiv.textContent = err.message;
    els.historyList.appendChild(errDiv);
  }
}

document.getElementById("btn-history").addEventListener("click", openHistoryModal);
els.btnHistoryClear.addEventListener("click", async () => {
  if (!state.currentPath) return;
  if (!confirm(`确定彻底清空 ${state.currentPath} 的全部历史快照吗？删除后无法恢复。`)) return;
  try {
    const res = await api(
      `/api/history?path=${encodeURIComponent(state.currentPath)}&host=${encodeURIComponent(state.activeFileHost || state.currentHost)}`,
      { method: "DELETE" }
    );
    await openHistoryModal();
    setStatus(`已清空 ${res.deleted || 0} 条历史快照`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
});
document.getElementById("btn-history-close").addEventListener("click", () => els.historyModal.classList.add("hidden"));
document.getElementById("btn-history-close-footer").addEventListener("click", () => els.historyModal.classList.add("hidden"));
els.historyModal.addEventListener("click", (e) => {
  if (e.target === els.historyModal) els.historyModal.classList.add("hidden");
});

// Host switching & management modal
function toggleHostAuthFields() {
  const isKey = els.hostAuthType.value === "key";
  els.hostPasswordRow.classList.toggle("hidden", isKey);
  els.hostKeyFields.classList.toggle("hidden", !isKey);
}

function toggleHostTargetFields() {
  const isFile = els.hostTargetType && els.hostTargetType.value === "file";
  if (els.hostRootLabel) {
    els.hostRootLabel.textContent = isFile ? "远程文件路径" : "远程目录";
  }
  if (els.hostRootDir) {
    els.hostRootDir.placeholder = isFile ? "/etc/openclash/config.yaml" : "/etc/openclash";
  }
  if (els.hostIgnoreRow) {
    els.hostIgnoreRow.classList.toggle("hidden", isFile);
  }
}

function resetHostForm() {
  els.hostId.value = "";
  if (els.hostCopyFromId) els.hostCopyFromId.value = "";
  els.hostName.value = "";
  els.hostIp.value = "";
  els.hostPort.value = "22";
  els.hostUser.value = "";
  if (els.hostTargetType) els.hostTargetType.value = "dir";
  els.hostRootDir.value = "/etc";
  els.hostAuthType.value = "password";
  els.hostPassword.value = "";
  els.hostKeyPath.value = "";
  els.hostPassphrase.value = "";
  els.hostIgnorePaths.value = "";
  els.hostTestMsg.classList.add("hidden");
  if (els.btnHostSave) els.btnHostSave.textContent = "保存主机";
  if (els.btnHostSaveCopy) els.btnHostSaveCopy.classList.add("hidden");
  toggleHostAuthFields();
  toggleHostTargetFields();
}

function fillHostFormFromRecord(h, asCopy = false) {
  els.hostId.value = asCopy ? "" : h.id;
  if (els.hostCopyFromId) els.hostCopyFromId.value = asCopy ? h.id : "";
  els.hostName.value = asCopy ? `${h.name} - 副本` : h.name;
  els.hostIp.value = h.host;
  els.hostPort.value = String(h.port);
  els.hostUser.value = h.username;
  els.hostAuthType.value = h.auth_type || "password";
  if (els.hostTargetType) els.hostTargetType.value = h.target_type === "file" ? "file" : "dir";
  els.hostRootDir.value = h.root_dir || "/";
  els.hostPassword.value = "";
  els.hostKeyPath.value = h.key_path || "";
  els.hostPassphrase.value = "";
  els.hostIgnorePaths.value = (h.ignore_paths || []).join(", ");
  if (asCopy) {
    els.hostTestMsg.textContent = `正在基于「${h.name}」复制，留空凭据将自动继承原值`;
    els.hostTestMsg.style.color = "var(--muted)";
    els.hostTestMsg.classList.remove("hidden");
    if (els.btnHostSave) els.btnHostSave.textContent = "保存为新主机";
    if (els.btnHostSaveCopy) els.btnHostSaveCopy.classList.add("hidden");
  } else {
    els.hostTestMsg.classList.add("hidden");
    if (els.btnHostSave) els.btnHostSave.textContent = "保存主机";
    if (els.btnHostSaveCopy) els.btnHostSaveCopy.classList.remove("hidden");
  }
  toggleHostAuthFields();
  toggleHostTargetFields();
}

function collectHostPayload(overrides = {}) {
  const targetType = els.hostTargetType ? els.hostTargetType.value : "dir";
  return {
    id: overrides.id !== undefined ? overrides.id : els.hostId.value.trim(),
    copy_from_id:
      overrides.copy_from_id !== undefined
        ? overrides.copy_from_id
        : els.hostCopyFromId
        ? els.hostCopyFromId.value.trim()
        : "",
    name: els.hostName.value.trim(),
    host: els.hostIp.value.trim(),
    port: Number(els.hostPort.value || 22),
    username: els.hostUser.value.trim(),
    auth_type: els.hostAuthType.value,
    password: els.hostPassword.value,
    key_path: els.hostKeyPath.value.trim(),
    passphrase: els.hostPassphrase.value,
    target_type: targetType,
    root_dir: els.hostRootDir.value.trim() || "/",
    ignore_paths: targetType === "file" ? "" : els.hostIgnorePaths.value.trim(),
  };
}

function renderHostsModalList() {
  els.hostsList.innerHTML = "";
  if (!state.hosts.length) {
    els.hostsList.innerHTML = '<div class="muted" style="padding:8px;">暂无远程主机，请在下方添加。</div>';
    return;
  }
  for (const h of state.hosts) {
    const row = document.createElement("div");
    row.className = "host-item";

    const info = document.createElement("div");
    const isFile = h.target_type === "file";
    const typeTag = `<span class="host-type-tag ${isFile ? "tag-file" : ""}">${isFile ? "文件" : "目录"}</span>`;
    info.innerHTML = `${typeTag}<strong>${escapeHtml(h.name)}</strong> <span class="muted">${escapeHtml(h.username)}@${escapeHtml(h.host)}:${Number(h.port)} · ${escapeHtml(h.root_dir)}</span>`;

    const ops = document.createElement("div");
    ops.className = "history-actions";

    const btnEdit = document.createElement("button");
    btnEdit.type = "button";
    btnEdit.className = "btn";
    btnEdit.textContent = "编辑";
    btnEdit.addEventListener("click", () => fillHostFormFromRecord(h, false));

    const btnCopy = document.createElement("button");
    btnCopy.type = "button";
    btnCopy.className = "btn";
    btnCopy.textContent = "复制";
    btnCopy.title = "复制为新主机/快捷文件（保留原条）";
    btnCopy.addEventListener("click", () => fillHostFormFromRecord(h, true));

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-danger";
    btnDel.textContent = "删除";
    btnDel.addEventListener("click", async () => {
      const msg =
        h.target_type === "file"
          ? `确定移除快捷文件「${h.name}」吗？（仅删除配置，不删除远程文件）`
          : `确定删除远程主机「${h.name}」吗？（仅删除配置，不删除远程文件）`;
      if (!confirm(msg)) return;
      try {
        await api(`/api/hosts?id=${encodeURIComponent(h.id)}`, { method: "DELETE" });
        if (state.activeFileHost === h.id || state.currentHost === h.id) {
          if (state.currentHost === h.id) state.currentHost = "";
          if (state.activeFileHost === h.id) {
            state.activeFileHost = "";
            state.currentPath = "";
            state.savedContent = "";
            state.diagnostics = new Map();
            els.editor.value = "";
            updateLineNumbers();
            els.currentPath.textContent = "未选择文件";
            showPane("empty");
          }
        }
        await refreshHosts();
        renderHostsModalList();
        await refreshFiles();
        setStatus(`已删除主机 ${h.name}`, "ok");
      } catch (err) {
        setStatus(err.message, "err");
      }
    });

    ops.appendChild(btnEdit);
    ops.appendChild(btnCopy);
    ops.appendChild(btnDel);
    row.appendChild(info);
    row.appendChild(ops);
    els.hostsList.appendChild(row);
  }
}

els.hostSelect.addEventListener("change", async () => {
  const nextHost = els.hostSelect.value;
  const editingDirFile = state.activeFileHost && state.activeFileHost === state.currentHost;
  if (editingDirFile && isDirty() && !confirm("当前文件有未保存修改，确定切换目录吗？")) {
    els.hostSelect.value = state.currentHost;
    return;
  }
  state.currentHost = nextHost;
  if (nextHost) localStorage.setItem("editor-last-host", nextHost);
  state.expandedDirs.clear();
  els.searchResults.classList.add("hidden");
  if (editingDirFile) {
    state.activeFileHost = "";
    state.currentPath = "";
    state.savedContent = "";
    els.editor.value = "";
    els.currentPath.textContent = "未选择文件";
    updateDirtyBadge();
    showPane("empty");
  }
  try {
    await refreshFiles();
    setStatus(nextHost === "local" ? "已切换到本地工作区" : "已切换目录工作区", "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
});

document.getElementById("btn-hosts").addEventListener("click", async () => {
  await refreshHosts();
  renderHostsModalList();
  resetHostForm();
  els.hostsModal.classList.remove("hidden");
});
document.getElementById("btn-hosts-close").addEventListener("click", () => els.hostsModal.classList.add("hidden"));
els.hostsModal.addEventListener("click", (e) => {
  if (e.target === els.hostsModal) els.hostsModal.classList.add("hidden");
});
els.hostAuthType.addEventListener("change", toggleHostAuthFields);
if (els.hostTargetType) els.hostTargetType.addEventListener("change", toggleHostTargetFields);
document.getElementById("btn-host-reset").addEventListener("click", resetHostForm);

document.getElementById("btn-host-test").addEventListener("click", async () => {
  els.hostTestMsg.textContent = "正在测试连接...";
  els.hostTestMsg.className = "muted";
  els.hostTestMsg.classList.remove("hidden");
  try {
    const res = await api("/api/hosts/test", {
      method: "POST",
      body: JSON.stringify(collectHostPayload()),
    });
    els.hostTestMsg.textContent = res.message || "连接成功";
    els.hostTestMsg.style.color = "var(--ok)";
  } catch (err) {
    els.hostTestMsg.textContent = err.message;
    els.hostTestMsg.style.color = "var(--err)";
  }
});

document.getElementById("btn-host-save").addEventListener("click", async () => {
  try {
    const res = await api("/api/hosts", {
      method: "POST",
      body: JSON.stringify(collectHostPayload()),
    });
    await refreshHosts();
    await refreshFiles();
    renderHostsModalList();
    resetHostForm();
    setStatus(`已保存主机 ${res.host.name}`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
});

if (els.btnHostSaveCopy) {
  els.btnHostSaveCopy.addEventListener("click", async () => {
    const sourceId = els.hostId.value.trim();
    if (!sourceId) return;
    try {
      const res = await api("/api/hosts", {
        method: "POST",
        body: JSON.stringify(collectHostPayload({ id: "", copy_from_id: sourceId })),
      });
      await refreshHosts();
      await refreshFiles();
      renderHostsModalList();
      resetHostForm();
      setStatus(`已另存为新主机 ${res.host.name}`, "ok");
    } catch (err) {
      setStatus(err.message, "err");
    }
  });
}

// Version update checker
async function checkAppUpdate(force = false) {
  try {
    const data = await api(`/api/version/check${force ? "?refresh=1" : ""}`);
    els.updateDot.classList.toggle("hidden", !data.has_update);
    els.btnUpdate.classList.toggle("has-update", Boolean(data.has_update));
    els.updateCmd.textContent = data.update_cmd || "git pull && docker compose up -d --build";

    if (!data.ok) {
      els.updateSummary.textContent = `当前版本: ${data.current_short || "unknown"} · ${data.error || "检查失败"}`;
      els.updateCommits.innerHTML = '<div class="muted" style="padding:8px;">暂无提交记录</div>';
      return data;
    }

    if (data.has_update) {
      els.updateSummary.innerHTML = `发现新版本：当前 <code>${escapeHtml(data.current_short)}</code> → 最新 <code>${escapeHtml(data.latest_short)}</code>（${escapeHtml(data.repo)}@${escapeHtml(data.branch)}）`;
    } else if (data.current_short === "unknown") {
      els.updateSummary.innerHTML = `当前版本未知，远端最新：<code>${escapeHtml(data.latest_short)}</code>（${escapeHtml(data.repo)}@${escapeHtml(data.branch)}）`;
    } else {
      els.updateSummary.innerHTML = `已是最新版本：<code>${escapeHtml(data.current_short)}</code>（${escapeHtml(data.repo)}@${escapeHtml(data.branch)}）`;
    }

    const commits = data.commits || [];
    els.updateCommits.innerHTML = commits.length
      ? commits
          .map(
            (c) =>
              `<div class="update-commit-item"><code>${escapeHtml(c.short_sha)}</code><span>${escapeHtml(c.message || "")}</span></div>`
          )
          .join("")
      : '<div class="muted" style="padding:8px;">暂无提交记录</div>';
    return data;
  } catch (err) {
    els.updateSummary.textContent = `检查更新失败: ${err.message}`;
    return null;
  }
}

document.getElementById("btn-update").addEventListener("click", async () => {
  els.updateModal.classList.remove("hidden");
  await checkAppUpdate(false);
});
document.getElementById("btn-update-refresh").addEventListener("click", () => checkAppUpdate(true));
document.getElementById("btn-update-close").addEventListener("click", () => els.updateModal.classList.add("hidden"));
document.getElementById("btn-update-close-footer").addEventListener("click", () => els.updateModal.classList.add("hidden"));
els.updateModal.addEventListener("click", (e) => {
  if (e.target === els.updateModal) els.updateModal.classList.add("hidden");
});
document.getElementById("btn-copy-update-cmd").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.updateCmd.textContent);
    setStatus("已复制更新命令", "ok");
  } catch {
    setStatus("复制失败，请手动复制", "warn");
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

// Editor font zoom (buttons + mobile pinch)
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 22;
const DEFAULT_FONT_SIZE = 13;
let currentFontSize = DEFAULT_FONT_SIZE;
let currentLineHeight = Math.round(DEFAULT_FONT_SIZE * 1.55);

function applyEditorFontSize(size) {
  const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(size)));
  currentFontSize = clamped;
  currentLineHeight = Math.round(clamped * 1.55);
  document.documentElement.style.setProperty("--editor-font-size", `${clamped}px`);
  document.documentElement.style.setProperty("--editor-line-height", `${currentLineHeight}px`);
  if (els.btnFontReset) els.btnFontReset.textContent = `${clamped}px`;
  localStorage.setItem("editor-font-size", String(clamped));
  renderVirtualEditor(true);
}

const savedFontSize = Number(localStorage.getItem("editor-font-size"));
applyEditorFontSize(Number.isFinite(savedFontSize) && savedFontSize >= MIN_FONT_SIZE ? savedFontSize : DEFAULT_FONT_SIZE);

document.getElementById("btn-font-dec").addEventListener("click", () => applyEditorFontSize(currentFontSize - 1));
document.getElementById("btn-font-inc").addEventListener("click", () => applyEditorFontSize(currentFontSize + 1));
els.btnFontReset.addEventListener("click", () => applyEditorFontSize(DEFAULT_FONT_SIZE));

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
  if (!confirm("确定放弃当前未保存修改，还原到上次保存的内容吗？")) return;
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

// In-file find & line jump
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

function selectFindMatch(idx, queryLen, focusEditor = false) {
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

function runInFileFind(jump = true, step = 1, focusEditor = false) {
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

function openFindBar() {
  if (!state.currentPath) return;
  if (state.mode !== "code") switchMode("code");
  els.findBar.classList.remove("hidden");
  els.findInput.focus();
  els.findInput.select();
}

document.getElementById("btn-find").addEventListener("click", () => {
  if (els.findBar.classList.contains("hidden")) openFindBar();
  else els.findBar.classList.add("hidden");
});
document.getElementById("btn-find-close").addEventListener("click", () => {
  els.findBar.classList.add("hidden");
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
    els.findBar.classList.add("hidden");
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
els.statusCursor.addEventListener("click", () => {
  if (!state.currentPath) return;
  const total = state.editorLines.length || 1;
  const raw = prompt(`跳转到行号（1 - ${total}）：`);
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

// Init
refreshHosts(true).then(async () => {
  await refreshFiles();
  if (state.localWorkspaceEnabled) {
    await refreshGitStatus();
  }
  if (state.currentHost === PINNED_HOST_VALUE && !state.currentPath) {
    const fileHosts = state.hosts.filter((h) => h.target_type === "file");
    if (fileHosts.length) {
      const lastPinnedId = localStorage.getItem("editor-last-pinned-id") || "";
      const target = fileHosts.find((h) => h.id === lastPinnedId) || fileHosts[0];
      const fileName = target.root_dir.split("/").filter(Boolean).pop() || target.root_dir;
      await openFile(fileName, null, target.id);
    }
  }
});
checkAppUpdate(false);
