export const PINNED_HOST_VALUE = "__pinned__";

export const state = {
  tree: [],
  treeLoading: false,
  treeError: "",
  localWorkspaceEnabled: false,
  remoteExecEnabled: false,
  authRequired: false,
  authenticated: true,
  onAuthRequired: null,
  currentHost: "",
  activeFileHost: "",
  hosts: [],
  currentPath: "",
  savedContent: "",
  readonlyDoc: null,
  historyCount: 0,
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
  hostQuickCommands: document.getElementById("host-quick-commands"),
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
  btnHistory: document.getElementById("btn-history"),
  btnExec: document.getElementById("btn-exec"),
  btnLogout: document.getElementById("btn-logout"),
};

export async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.auth_required) {
    state.authRequired = true;
    state.authenticated = false;
    if (typeof state.onAuthRequired === "function") {
      state.onAuthRequired();
    }
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export function setStatus(msg, level = "ok") {
  els.statusValidation.textContent = msg;
  els.statusValidation.className = `status-msg ${level}`;
}

export function isDirty() {
  if (state.readonlyDoc) return false;
  return Boolean(state.currentPath) && els.editor.value !== state.savedContent;
}

export function updateHistoryButtonState(count = 0) {
  const n = Math.max(0, Number(count) || 0);
  state.historyCount = n;
  if (!els.btnHistory) return;
  const active = Boolean(state.currentPath) && !state.readonlyDoc && n > 0;
  els.btnHistory.classList.toggle("has-history", active);
  els.btnHistory.title = active ? `查看历史版本（共 ${n} 条记录）` : "查看历史版本";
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

export function bindBackdropClose(modalEl, onClose) {
  if (!modalEl) return;
  let startedOnBackdrop = false;
  modalEl.addEventListener("mousedown", (e) => {
    startedOnBackdrop = e.target === modalEl;
  });
  modalEl.addEventListener("click", (e) => {
    if (startedOnBackdrop && e.target === modalEl) {
      onClose();
    }
    startedOnBackdrop = false;
  });
}

// Isolate hidden panels/modals and collapsed mobile sidebar inputs on initial load.
setModalActive(els.findBar, false);
setModalActive(els.rulesPane, false);
setModalActive(document.getElementById("app-dialog-modal"), false);
syncSidebarInputsForViewport();
window.addEventListener("resize", syncSidebarInputsForViewport);
