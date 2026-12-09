export const PINNED_HOST_VALUE = "__pinned__";

export const state = {
  tree: [],
  treeLoading: false,
  treeError: "",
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

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const els = {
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
  editor: document.getElementById("ed-pad"),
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
  historyDiffStats: document.getElementById("history-diff-stats"),
  btnHistoryLockCurrent: document.getElementById("btn-history-lock-current"),
  btnHistoryRestoreCurrent: document.getElementById("btn-history-restore-current"),
  btnHistoryModeDiff: document.getElementById("btn-history-mode-diff"),
  btnHistoryModeFull: document.getElementById("btn-history-mode-full"),
  historyDiffControls: document.getElementById("history-diff-controls"),
  btnHistoryCmpCurrent: document.getElementById("btn-history-cmp-current"),
  btnHistoryCmpPrev: document.getElementById("btn-history-cmp-prev"),
  btnHistoryFold: document.getElementById("btn-history-fold"),
  btnHistoryPrevHunk: document.getElementById("btn-history-prev-hunk"),
  btnHistoryNextHunk: document.getElementById("btn-history-next-hunk"),
  historyHunkCounter: document.getElementById("history-hunk-counter"),
  historyPreview: document.getElementById("history-preview"),
  btnHistoryClear: document.getElementById("btn-history-clear"),
  hostSelect: document.getElementById("host-select"),
  hostsModal: document.getElementById("hosts-modal"),
  hostsList: document.getElementById("hosts-list"),
  hostForm: document.getElementById("host-form"),
  hostId: document.getElementById("host-id"),
  hostCopyFromId: document.getElementById("host-copy-from-id"),
  hostName: document.getElementById("host-alias"),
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

function attachContentEditableAdapter(el) {
  if (!el || el.tagName === "TEXTAREA" || typeof Node === "undefined") return;
  let cachedSel = { start: 0, end: 0 };

  const isSentinelBr = (root, node) => {
    if (node.nodeName !== "BR" || node !== root.lastChild) return false;
    const prev = node.previousSibling;
    if (!prev) return true;
    if (prev.nodeName === "BR") return true;
    return prev.nodeType === Node.TEXT_NODE && (prev.nodeValue || "").endsWith("\n");
  };

  const walkText = (root, visitor) => {
    let emitted = 0;
    let lastEndedWithNl = true;
    const visit = (parent) => {
      for (const child of parent.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = (child.nodeValue || "").replace(/\r\n?/g, "\n");
          if (text) {
            visitor(child, text, emitted);
            emitted += text.length;
            lastEndedWithNl = text.endsWith("\n");
          }
        } else if (child.nodeName === "BR") {
          if (!isSentinelBr(root, child)) {
            visitor(child, "\n", emitted);
            emitted += 1;
            lastEndedWithNl = true;
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (emitted > 0 && !lastEndedWithNl) {
            visitor(child, "\n", emitted);
            emitted += 1;
            lastEndedWithNl = true;
          }
          visit(child);
        }
      }
    };
    visit(root);
    return emitted;
  };

  const readValue = () => {
    let out = "";
    walkText(el, (_node, chunk) => {
      out += chunk;
    });
    return out;
  };

  const offsetOfPoint = (targetNode, targetOffset) => {
    if (!targetNode || !el.contains(targetNode)) return 0;
    if (targetNode === el) {
      let acc = 0;
      const limit = Math.min(targetOffset, el.childNodes.length);
      for (let i = 0; i < limit; i++) {
        const child = el.childNodes[i];
        if (child.nodeType === Node.TEXT_NODE) {
          acc += (child.nodeValue || "").replace(/\r\n?/g, "\n").length;
        } else if (child.nodeName === "BR") {
          if (!isSentinelBr(el, child)) acc += 1;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          if (acc > 0) acc += 1;
          acc += (child.textContent || "").replace(/\r\n?/g, "\n").length;
        }
      }
      return acc;
    }
    let found = -1;
    const total = walkText(el, (node, chunk, startAt) => {
      if (found !== -1) return;
      if (node === targetNode) {
        if (node.nodeType === Node.TEXT_NODE) {
          const raw = (node.nodeValue || "").slice(0, targetOffset).replace(/\r\n?/g, "\n");
          found = startAt + Math.min(raw.length, chunk.length);
        } else {
          found = startAt;
        }
      }
    });
    if (found !== -1) return found;
    if (targetNode.nodeType === Node.ELEMENT_NODE) {
      return Math.min(total, readValue().length);
    }
    return total;
  };

  const getSelectionOffsets = () => {
    const sel = typeof window !== "undefined" && window.getSelection ? window.getSelection() : null;
    if (sel && sel.rangeCount > 0 && el.contains(sel.anchorNode) && el.contains(sel.focusNode)) {
      const a = offsetOfPoint(sel.anchorNode, sel.anchorOffset);
      const b = offsetOfPoint(sel.focusNode, sel.focusOffset);
      cachedSel = { start: Math.min(a, b), end: Math.max(a, b) };
    }
    return cachedSel;
  };

  const pointAtOffset = (targetOffset) => {
    const clamped = Math.max(0, targetOffset);
    let result = null;
    let lastTextNode = null;
    let lastTextLen = 0;
    walkText(el, (node, chunk, startAt) => {
      if (node.nodeType === Node.TEXT_NODE) {
        lastTextNode = node;
        lastTextLen = chunk.length;
      }
      if (result) return;
      if (clamped <= startAt + chunk.length) {
        if (node.nodeType === Node.TEXT_NODE) {
          result = { node, offset: Math.max(0, clamped - startAt) };
        } else {
          const parent = node.parentNode || el;
          const idx = Array.prototype.indexOf.call(parent.childNodes, node);
          result = { node: parent, offset: clamped <= startAt ? idx : idx + 1 };
        }
      }
    });
    if (result) return result;
    if (lastTextNode) return { node: lastTextNode, offset: lastTextLen };
    return { node: el, offset: 0 };
  };

  const setSelectionRange = (start, end) => {
    const maxLen = readValue().length;
    const s = Math.max(0, Math.min(Number(start) || 0, maxLen));
    const e = Math.max(s, Math.min(Number(end ?? s) || 0, maxLen));
    cachedSel = { start: s, end: e };
    if (typeof document === "undefined" || typeof window === "undefined" || !window.getSelection) return;
    if (document.activeElement !== el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const p1 = pointAtOffset(s);
    const p2 = pointAtOffset(e);
    const range = document.createRange();
    range.setStart(p1.node, p1.offset);
    range.setEnd(p2.node, p2.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  Object.defineProperties(el, {
    value: {
      get: readValue,
      set(v) {
        const norm = String(v ?? "").replace(/\r\n?/g, "\n");
        el.textContent = norm;
        cachedSel = {
          start: Math.min(cachedSel.start, norm.length),
          end: Math.min(cachedSel.end, norm.length),
        };
      },
      configurable: true,
    },
    selectionStart: {
      get: () => getSelectionOffsets().start,
      configurable: true,
    },
    selectionEnd: {
      get: () => getSelectionOffsets().end,
      configurable: true,
    },
    setSelectionRange: {
      value: setSelectionRange,
      configurable: true,
    },
  });
}

attachContentEditableAdapter(els.editor);

export async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export function setStatus(msg, level = "ok") {
  els.statusValidation.textContent = msg;
  els.statusValidation.className = `status-msg ${level}`;
}

export function isDirty() {
  return Boolean(state.currentPath) && els.editor.value !== state.savedContent;
}

export function updateMobileFabPosition() {
  if (!els.mobileFabGroup || !window.visualViewport) return;
  const vv = window.visualViewport;
  const kbOffset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
  els.mobileFabGroup.style.bottom = kbOffset > 50 ? `${Math.round(kbOffset + 12)}px` : "";
}

export function updateDirtyBadge() {
  const dirty = isDirty();
  els.dirtyBadge.classList.toggle("hidden", !dirty);
  if (els.mobileFabGroup) {
    els.mobileFabGroup.classList.toggle("hidden", !dirty);
    if (dirty) updateMobileFabPosition();
  }
}

export function showPane(mode) {
  els.emptyState.classList.toggle("hidden", mode !== "empty");
  els.codePane.classList.toggle("hidden", mode !== "code");
  setModalActive(els.rulesPane, mode === "rules");
  els.previewPane.classList.toggle("hidden", mode !== "preview");
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
}

export function syncSidebarInputsForViewport() {
  const isMobile = window.innerWidth <= 900;
  const sidebarOpen = els.sidebar ? els.sidebar.classList.contains("open") : false;
  const disableSidebarInputs = isMobile && !sidebarOpen;
  if (els.hostSelect) els.hostSelect.disabled = disableSidebarInputs;
  if (els.globalSearch) els.globalSearch.disabled = disableSidebarInputs;
}

export function setMobileSidebar(open) {
  if (els.sidebar) els.sidebar.classList.toggle("open", open);
  if (els.sidebarBackdrop) els.sidebarBackdrop.classList.toggle("hidden", !open);
  syncSidebarInputsForViewport();
}

export function setModalActive(modalEl, active) {
  if (!modalEl) return;
  modalEl.classList.toggle("hidden", !active);
  modalEl.inert = !active;
  modalEl.querySelectorAll("input, select, textarea").forEach((el) => {
    el.disabled = !active;
  });
}

// Isolate hidden panels/modals and collapsed mobile sidebar inputs on initial load.
setModalActive(els.findBar, false);
setModalActive(els.rulesPane, false);
setModalActive(document.getElementById("app-dialog-modal"), false);
syncSidebarInputsForViewport();
window.addEventListener("resize", syncSidebarInputsForViewport);
