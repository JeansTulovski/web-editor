import { PINNED_HOST_VALUE, state, els, api, setStatus, escapeHtml, updateDirtyBadge, updateHistoryButtonState, isDirty, setModalActive } from "./state.js";
import { syncAndRenderEditor, pushUndoState, syncCommittedSnapshot, updateLineNumbers } from "./editor.js";
import { validateCurrent, applyValidation } from "./files.js";
import { renderRulesTable, renderMarkdownPreview } from "./rules.js";
import { computeLineDiff, buildDiffBlocks, computeInlineDiffPair } from "./diff.js";
import { showConfirm } from "./dialog.js";

export async function refreshGitStatus() {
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


export async function doGitSync(push) {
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

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const historyState = {
  versions: [],
  targetHost: "local",
  selectedVersion: null,
  cache: new Map(),
  viewMode: "diff",
  compareTarget: "current",
  foldContext: true,
  expandedBlocks: new Set(),
  hunkCount: 0,
  hunkIndex: -1,
};

function getSelectedHistoryItem() {
  return historyState.versions.find((v) => v.version === historyState.selectedVersion) || null;
}

async function fetchSnapshotContent(version) {
  if (historyState.cache.has(version)) {
    return historyState.cache.get(version);
  }
  const res = await api(
    `/api/history/content?path=${encodeURIComponent(state.currentPath)}&version=${encodeURIComponent(version)}&host=${encodeURIComponent(historyState.targetHost)}`
  );
  historyState.cache.set(version, res.content);
  return res.content;
}

function renderInlineEscaped(parts, markClass) {
  return (
    escapeHtml(parts.pre) +
    (parts.mid ? `<mark class="${markClass}">${escapeHtml(parts.mid)}</mark>` : "") +
    escapeHtml(parts.post)
  );
}

function renderDiffRowsHtml(ops) {
  const htmlParts = [];
  let i = 0;

  while (i < ops.length) {
    const op = ops[i];
    if (op.type === "del") {
      const delStart = i;
      while (i < ops.length && ops[i].type === "del") i += 1;
      const addStart = i;
      while (i < ops.length && ops[i].type === "add") i += 1;
      const delCount = addStart - delStart;
      const addCount = i - addStart;
      const pairInline = delCount > 0 && delCount === addCount && delCount <= 20;

      for (let d = 0; d < delCount; d++) {
        const cur = ops[delStart + d];
        const inline = pairInline ? computeInlineDiffPair(cur.text, ops[addStart + d].text) : null;
        const codeHtml = inline ? renderInlineEscaped(inline.oldParts, "diff-inline-del") : escapeHtml(cur.text) || "\u200b";
        const groupAttr = cur.hunkId !== undefined ? ` data-hunk-group="${cur.hunkId}"` : "";
        const hunkAttr = cur.hunkStart !== undefined ? ` data-hunk-idx="${cur.hunkStart}"` : "";
        htmlParts.push(
          `<div class="diff-row diff-row-del"${groupAttr}${hunkAttr}><span class="diff-ln diff-ln-old">${cur.oldLine ?? ""}</span><span class="diff-ln diff-ln-new"></span><span class="diff-sign">-</span><span class="diff-code">${codeHtml}</span></div>`
        );
      }
      for (let a = 0; a < addCount; a++) {
        const cur = ops[addStart + a];
        const inline = pairInline ? computeInlineDiffPair(ops[delStart + a].text, cur.text) : null;
        const codeHtml = inline ? renderInlineEscaped(inline.newParts, "diff-inline-add") : escapeHtml(cur.text) || "\u200b";
        const groupAttr = cur.hunkId !== undefined ? ` data-hunk-group="${cur.hunkId}"` : "";
        const hunkAttr = cur.hunkStart !== undefined ? ` data-hunk-idx="${cur.hunkStart}"` : "";
        htmlParts.push(
          `<div class="diff-row diff-row-add"${groupAttr}${hunkAttr}><span class="diff-ln diff-ln-old"></span><span class="diff-ln diff-ln-new">${cur.newLine ?? ""}</span><span class="diff-sign">+</span><span class="diff-code">${codeHtml}</span></div>`
        );
      }
      continue;
    }

    if (op.type === "add") {
      const groupAttr = op.hunkId !== undefined ? ` data-hunk-group="${op.hunkId}"` : "";
      const hunkAttr = op.hunkStart !== undefined ? ` data-hunk-idx="${op.hunkStart}"` : "";
      htmlParts.push(
        `<div class="diff-row diff-row-add"${groupAttr}${hunkAttr}><span class="diff-ln diff-ln-old"></span><span class="diff-ln diff-ln-new">${op.newLine ?? ""}</span><span class="diff-sign">+</span><span class="diff-code">${escapeHtml(op.text) || "\u200b"}</span></div>`
      );
      i += 1;
      continue;
    }

    htmlParts.push(
      `<div class="diff-row diff-row-eq"><span class="diff-ln diff-ln-old">${op.oldLine ?? ""}</span><span class="diff-ln diff-ln-new">${op.newLine ?? ""}</span><span class="diff-sign"> </span><span class="diff-code">${escapeHtml(op.text) || "\u200b"}</span></div>`
    );
    i += 1;
  }

  return htmlParts.join("");
}

function updateHunkCounter() {
  if (!historyState.hunkCount) {
    els.historyHunkCounter.textContent = "0/0";
    els.btnHistoryPrevHunk.disabled = true;
    els.btnHistoryNextHunk.disabled = true;
    return;
  }
  const displayIdx = historyState.hunkIndex >= 0 ? historyState.hunkIndex + 1 : 0;
  els.historyHunkCounter.textContent = `${displayIdx}/${historyState.hunkCount}`;
  els.btnHistoryPrevHunk.disabled = false;
  els.btnHistoryNextHunk.disabled = false;
}

function highlightHunkGroup(hunkIdx) {
  els.historyPreview.querySelectorAll(".diff-hunk-active").forEach((el) => el.classList.remove("diff-hunk-active"));
  els.historyPreview.querySelectorAll(`[data-hunk-group="${hunkIdx}"]`).forEach((el) => el.classList.add("diff-hunk-active"));
}

function jumpToHunk(nextIdx) {
  if (!historyState.hunkCount) return;
  const wrapped = ((nextIdx % historyState.hunkCount) + historyState.hunkCount) % historyState.hunkCount;
  historyState.hunkIndex = wrapped;
  highlightHunkGroup(wrapped);
  const target = els.historyPreview.querySelector(`[data-hunk-idx="${wrapped}"]`);
  if (target) {
    const container = els.historyPreview;
    const targetTop = target.offsetTop - container.offsetTop;
    container.scrollTop = Math.max(
      0,
      targetTop - Math.floor(container.clientHeight / 2) + Math.floor(target.offsetHeight / 2)
    );
  }
  updateHunkCounter();
}

export function renderHistoryPreview(content, filePath) {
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

function syncHistoryToolbar(item) {
  const idx = historyState.versions.findIndex((v) => v.version === item.version);
  const hasPrev = idx >= 0 && idx < historyState.versions.length - 1;
  if (!hasPrev && historyState.compareTarget === "prev") {
    historyState.compareTarget = "current";
  }

  els.historyPreviewTitle.textContent = item.label;
  els.btnHistoryLockCurrent.textContent = item.locked ? "🔒 已锁定" : "锁定";
  els.btnHistoryLockCurrent.classList.toggle("active", Boolean(item.locked));

  els.btnHistoryModeDiff.classList.toggle("active", historyState.viewMode === "diff");
  els.btnHistoryModeFull.classList.toggle("active", historyState.viewMode === "full");
  els.historyDiffControls.classList.toggle("hidden", historyState.viewMode !== "diff");

  els.btnHistoryCmpCurrent.classList.toggle("active", historyState.compareTarget === "current");
  els.btnHistoryCmpPrev.classList.toggle("active", historyState.compareTarget === "prev");
  els.btnHistoryCmpPrev.disabled = !hasPrev;

  els.btnHistoryFold.classList.toggle("active", historyState.foldContext);
}

async function renderSelectedHistory() {
  const item = getSelectedHistoryItem();
  if (!item) {
    els.historyPreviewWrap.classList.add("hidden");
    return;
  }
  els.historyPreviewWrap.classList.remove("hidden");
  syncHistoryToolbar(item);
  els.historyPreview.innerHTML = '<div class="muted" style="padding:16px;">加载快照内容...</div>';

  try {
    const snapContent = await fetchSnapshotContent(item.version);
    if (getSelectedHistoryItem()?.version !== item.version) return;

    if (historyState.viewMode === "full") {
      els.historyDiffStats.innerHTML = `<span class="muted">${formatBytes(item.size)}</span>`;
      renderHistoryPreview(snapContent, state.currentPath);
      historyState.hunkCount = 0;
      historyState.hunkIndex = -1;
      updateHunkCounter();
      return;
    }

    let oldText = snapContent;
    let newText = els.editor.value;
    if (historyState.compareTarget === "prev") {
      const idx = historyState.versions.findIndex((v) => v.version === item.version);
      const prevItem = historyState.versions[idx + 1];
      if (prevItem) {
        oldText = await fetchSnapshotContent(prevItem.version);
        newText = snapContent;
      }
    }
    if (getSelectedHistoryItem()?.version !== item.version) return;

    const { ops, added, removed } = computeLineDiff(oldText, newText);
    if (added === 0 && removed === 0) {
      els.historyDiffStats.innerHTML = '<span class="diff-stat-same">无差异</span>';
    } else {
      els.historyDiffStats.innerHTML = `<span class="diff-stat-add">+${added}</span><span class="diff-stat-del">-${removed}</span>`;
    }

    let nextHunkId = 0;
    for (let i = 0; i < ops.length; i++) {
      if (ops[i].type !== "equal") {
        if (i === 0 || ops[i - 1].type === "equal") {
          ops[i].hunkStart = nextHunkId;
          ops[i].hunkId = nextHunkId;
          nextHunkId += 1;
        } else {
          ops[i].hunkId = nextHunkId - 1;
        }
      }
    }

    const blocks = buildDiffBlocks(ops, 3, historyState.foldContext);
    const chunks = [];
    for (const block of blocks) {
      if (block.kind === "collapsed" && !historyState.expandedBlocks.has(block.blockIndex)) {
        chunks.push(
          `<button type="button" class="diff-fold-row" data-block-idx="${block.blockIndex}">··· 展开 ${block.count} 行未改动内容 ···</button>`
        );
        continue;
      }
      chunks.push(renderDiffRowsHtml(block.ops));
    }

    els.historyPreview.innerHTML = chunks.join("") || '<div class="muted" style="padding:16px;">文件内容为空</div>';
    els.historyPreview.querySelectorAll(".diff-fold-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.blockIdx);
        historyState.expandedBlocks.add(idx);
        renderSelectedHistory();
      });
    });

    historyState.hunkCount = nextHunkId;
    historyState.hunkIndex = nextHunkId > 0 ? 0 : -1;
    updateHunkCounter();
    if (nextHunkId > 0) {
      highlightHunkGroup(0);
    }
  } catch (err) {
    els.historyPreview.innerHTML = `<div class="muted" style="padding:16px;color:var(--err);">${escapeHtml(err.message)}</div>`;
  }
}

async function restoreSnapshot(item) {
  const extra = isDirty() ? "\n当前编辑器有未保存修改，将被覆盖。" : "";
  const ok = await showConfirm({
    title: "恢复历史版本",
    message: `确定将 ${state.currentPath} 恢复到 ${item.label} 吗？${extra}`,
    confirmText: "恢复",
  });
  if (!ok) return;
  try {
    const res = await api("/api/history/restore", {
      method: "POST",
      body: JSON.stringify({ host: historyState.targetHost, path: state.currentPath, version: item.version }),
    });
    pushUndoState(els.editor.value, els.editor.selectionStart || 0, els.editor.selectionEnd || 0);
    els.editor.value = res.content;
    state.savedContent = res.content;
    syncCommittedSnapshot();
    updateLineNumbers();
    updateDirtyBadge();
    if (typeof res.history_count === "number") {
      updateHistoryButtonState(res.history_count);
    }
    applyValidation(res.validation);
    if (state.mode === "rules") await renderRulesTable(true);
    if (state.mode === "preview") renderMarkdownPreview(els.editor.value);
    if (state.localWorkspaceEnabled && historyState.targetHost === "local") {
      await refreshGitStatus();
    }
    els.historyModal.classList.add("hidden");
    setStatus(`已恢复到快照 ${item.label}`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
}

async function toggleSnapshotLock(item) {
  const nextLocked = !item.locked;
  try {
    await api("/api/history/lock", {
      method: "POST",
      body: JSON.stringify({
        host: historyState.targetHost,
        path: state.currentPath,
        version: item.version,
        locked: nextLocked,
      }),
    });
    item.locked = nextLocked;
    renderHistoryList();
    syncHistoryToolbar(item);
    setStatus(`${nextLocked ? "已锁定" : "已解锁"}快照 ${item.label}`, "ok");
  } catch (err) {
    setStatus(err.message, "err");
  }
}

function renderHistoryList() {
  els.historyList.innerHTML = "";
  for (const item of historyState.versions) {
    const row = document.createElement("div");
    row.className = "history-item";
    if (item.version === historyState.selectedVersion) row.classList.add("active");
    if (item.locked) row.classList.add("locked");

    const meta = document.createElement("div");
    meta.className = "history-meta";
    const timeEl = document.createElement("span");
    timeEl.className = "history-time";
    timeEl.textContent = item.label;
    meta.appendChild(timeEl);

    const subMeta = document.createElement("div");
    subMeta.className = "history-submeta";
    const sizeEl = document.createElement("span");
    sizeEl.className = "muted";
    sizeEl.textContent = formatBytes(item.size);
    subMeta.appendChild(sizeEl);
    if (item.locked) {
      const lockBadge = document.createElement("span");
      lockBadge.className = "history-lock-badge";
      lockBadge.textContent = "已锁定";
      subMeta.appendChild(lockBadge);
    }
    meta.appendChild(subMeta);

    const actions = document.createElement("div");
    actions.className = "history-actions";

    const btnLock = document.createElement("button");
    btnLock.className = "btn btn-sm";
    btnLock.textContent = item.locked ? "🔒" : "🔓";
    btnLock.title = item.locked ? "解锁版本" : "锁定版本（防止被清空或淘汰）";
    btnLock.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSnapshotLock(item);
    });

    const btnRestore = document.createElement("button");
    btnRestore.className = "btn btn-sm btn-primary";
    btnRestore.textContent = "恢复";
    btnRestore.addEventListener("click", (e) => {
      e.stopPropagation();
      restoreSnapshot(item);
    });

    const btnDelete = document.createElement("button");
    btnDelete.className = "btn btn-sm btn-danger";
    btnDelete.textContent = "删除";
    btnDelete.disabled = Boolean(item.locked);
    if (item.locked) btnDelete.title = "已锁定，解锁后可删除";
    btnDelete.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (item.locked) return;
      const ok = await showConfirm({
        title: "删除历史快照",
        message: `确定彻底删除快照 ${item.label} 吗？删除后无法恢复。`,
        confirmText: "彻底删除",
        danger: true,
      });
      if (!ok) return;
      try {
        await api(
          `/api/history?path=${encodeURIComponent(state.currentPath)}&version=${encodeURIComponent(item.version)}&host=${encodeURIComponent(historyState.targetHost)}`,
          { method: "DELETE" }
        );
        await openHistoryModal();
        setStatus(`已彻底删除快照 ${item.label}`, "ok");
      } catch (err) {
        setStatus(err.message, "err");
      }
    });

    actions.appendChild(btnLock);
    actions.appendChild(btnRestore);
    actions.appendChild(btnDelete);
    row.appendChild(meta);
    row.appendChild(actions);

    row.addEventListener("click", () => {
      if (historyState.selectedVersion === item.version) return;
      historyState.selectedVersion = item.version;
      historyState.expandedBlocks.clear();
      renderHistoryList();
      renderSelectedHistory();
    });

    els.historyList.appendChild(row);
  }
}

export async function openHistoryModal() {
  if (!state.currentPath || state.readonlyDoc) {
    setStatus(state.readonlyDoc ? "只读文档不支持历史版本" : "请先选择要查看历史版本的文件", "warn");
    return;
  }
  els.historyPath.textContent = state.currentPath;
  els.historyPreviewWrap.classList.add("hidden");
  els.historyPreview.innerHTML = "";
  els.btnHistoryClear.classList.add("hidden");
  els.historyList.innerHTML = '<div class="muted" style="padding:12px;">加载中...</div>';
  els.historyModal.classList.remove("hidden");

  historyState.targetHost = state.activeFileHost || state.currentHost;
  historyState.cache.clear();
  historyState.expandedBlocks.clear();
  historyState.selectedVersion = null;

  try {
    const data = await api(`/api/history?path=${encodeURIComponent(state.currentPath)}&host=${encodeURIComponent(historyState.targetHost)}`);
    const versions = data.versions || [];
    historyState.versions = versions;
    updateHistoryButtonState(versions.length);
    els.historyList.innerHTML = "";
    if (!versions.length) {
      els.historyList.innerHTML = '<div class="muted" style="padding:12px;">暂无历史快照（修改并保存文件后会自动生成）</div>';
      return;
    }
    els.btnHistoryClear.classList.remove("hidden");
    historyState.selectedVersion = versions[0].version;
    renderHistoryList();
    await renderSelectedHistory();
  } catch (err) {
    els.historyList.innerHTML = "";
    const errDiv = document.createElement("div");
    errDiv.className = "muted";
    errDiv.style.cssText = "padding:12px;color:var(--err);";
    errDiv.textContent = err.message;
    els.historyList.appendChild(errDiv);
  }
}

export async function checkAppUpdate(force = false) {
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

export function bindModalEvents() {
let gitModalNode = null;

function closeGitModal() {
  if (!gitModalNode) return;
  setModalActive(gitModalNode, false);
  gitModalNode.remove();
}

function ensureGitModal() {
  if (gitModalNode) return gitModalNode;
  const tpl = document.getElementById("git-modal-tpl");
  if (!tpl || !tpl.content || !tpl.content.firstElementChild) return null;
  const node = tpl.content.firstElementChild.cloneNode(true);
  gitModalNode = node;
  els.gitModal = node;
  els.gitInfo = node.querySelector("#git-info");
  els.gitMessage = node.querySelector("#git-message");
  els.gitPullFirst = node.querySelector("#git-pull-first");
  els.gitLog = node.querySelector("#git-log");

  node.querySelector("#btn-git-close").addEventListener("click", closeGitModal);
  node.addEventListener("click", (e) => {
    if (e.target === node) closeGitModal();
  });
  node.querySelector("#btn-git-commit").addEventListener("click", () => doGitSync(false));
  node.querySelector("#btn-git-push").addEventListener("click", () => doGitSync(true));
  return node;
}

document.getElementById("btn-git").addEventListener("click", async () => {
  if (state.currentHost !== "local") {
    setStatus("远程主机模式暂不支持本地 Git 同步", "warn");
    return;
  }
  const modal = ensureGitModal();
  if (!modal) return;
  const git = await refreshGitStatus();
  els.gitLog.classList.add("hidden");
  if (!git.is_repo) {
    els.gitInfo.textContent = git.message || "未检测到 Git 仓库";
  } else {
    const list = git.changes.length ? git.changes.join("\n") : "工作区干净，无未提交改动";
    els.gitInfo.textContent = `分支: ${git.branch}\n远端: ${git.has_remote ? "已配置" : "未配置"}\n\n${list}`;
  }
  if (!modal.parentNode) document.body.appendChild(modal);
  setModalActive(modal, true);
});

// History modal
document.getElementById("btn-history").addEventListener("click", openHistoryModal);
els.btnHistoryLockCurrent.addEventListener("click", () => {
  const item = getSelectedHistoryItem();
  if (item) toggleSnapshotLock(item);
});
els.btnHistoryRestoreCurrent.addEventListener("click", () => {
  const item = getSelectedHistoryItem();
  if (item) restoreSnapshot(item);
});
els.btnHistoryModeDiff.addEventListener("click", () => {
  if (historyState.viewMode === "diff") return;
  historyState.viewMode = "diff";
  renderSelectedHistory();
});
els.btnHistoryModeFull.addEventListener("click", () => {
  if (historyState.viewMode === "full") return;
  historyState.viewMode = "full";
  renderSelectedHistory();
});
els.btnHistoryCmpCurrent.addEventListener("click", () => {
  if (historyState.compareTarget === "current") return;
  historyState.compareTarget = "current";
  historyState.expandedBlocks.clear();
  renderSelectedHistory();
});
els.btnHistoryCmpPrev.addEventListener("click", () => {
  if (historyState.compareTarget === "prev" || els.btnHistoryCmpPrev.disabled) return;
  historyState.compareTarget = "prev";
  historyState.expandedBlocks.clear();
  renderSelectedHistory();
});
els.btnHistoryFold.addEventListener("click", () => {
  historyState.foldContext = !historyState.foldContext;
  historyState.expandedBlocks.clear();
  renderSelectedHistory();
});
els.btnHistoryPrevHunk.addEventListener("click", () => jumpToHunk(historyState.hunkIndex - 1));
els.btnHistoryNextHunk.addEventListener("click", () => jumpToHunk(historyState.hunkIndex + 1));

els.btnHistoryClear.addEventListener("click", async () => {
  if (!state.currentPath) return;
  const lockedCount = historyState.versions.filter((v) => v.locked).length;
  const msg = lockedCount
    ? `确定清空 ${state.currentPath} 的全部未锁定历史快照吗？已锁定的 ${lockedCount} 个版本将被保留。`
    : `确定彻底清空 ${state.currentPath} 的全部历史快照吗？删除后无法恢复。`;
  const ok = await showConfirm({
    title: "清空历史快照",
    message: msg,
    confirmText: "清空全部",
    danger: true,
  });
  if (!ok) return;
  try {
    const res = await api(
      `/api/history?path=${encodeURIComponent(state.currentPath)}&host=${encodeURIComponent(state.activeFileHost || state.currentHost)}`,
      { method: "DELETE" }
    );
    await openHistoryModal();
    const skipped = res.skipped_locked || 0;
    setStatus(
      skipped ? `已清空 ${res.deleted || 0} 条未锁定快照，保留 ${skipped} 条锁定快照` : `已清空 ${res.deleted || 0} 条历史快照`,
      "ok"
    );
  } catch (err) {
    setStatus(err.message, "err");
  }
});
document.getElementById("btn-history-close").addEventListener("click", () => els.historyModal.classList.add("hidden"));
document.getElementById("btn-history-close-footer").addEventListener("click", () => els.historyModal.classList.add("hidden"));
els.historyModal.addEventListener("click", (e) => {
  if (e.target === els.historyModal) els.historyModal.classList.add("hidden");
});

document.getElementById("btn-copy-update-cmd").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(els.updateCmd.textContent);
    setStatus("已复制更新命令", "ok");
  } catch {
    setStatus("复制失败，请手动复制", "warn");
  }
});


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

// Remote command execution modal
let execModalNode = null;
let execRunning = false;
let activeExecHost = null;

function resolveExecTargetHost() {
  if (state.activeFileHost && state.activeFileHost !== "local") {
    const h = state.hosts.find((item) => item.id === state.activeFileHost);
    if (h) return h;
  }
  if (state.currentHost && state.currentHost !== "local" && state.currentHost !== PINNED_HOST_VALUE) {
    const h = state.hosts.find((item) => item.id === state.currentHost);
    if (h) return h;
  }
  return null;
}

function getExecCwd(hostObj) {
  const root = (hostObj && hostObj.root_dir) || "/";
  if (hostObj && hostObj.target_type === "file") {
    const idx = root.lastIndexOf("/");
    return idx > 0 ? root.slice(0, idx) : "/";
  }
  return root;
}

function getExecHistory(hostId) {
  try {
    const raw = JSON.parse(localStorage.getItem(`editor-exec-history-${hostId}`) || "[]");
    return Array.isArray(raw) ? raw.filter((x) => typeof x === "string" && x.trim()) : [];
  } catch {
    return [];
  }
}

function pushExecHistory(hostId, cmd) {
  const trimmed = String(cmd || "").trim();
  if (!trimmed) return;
  const next = [trimmed, ...getExecHistory(hostId).filter((x) => x !== trimmed)].slice(0, 15);
  try {
    localStorage.setItem(`editor-exec-history-${hostId}`, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

function closeExecModal() {
  if (!execModalNode) return;
  setModalActive(execModalNode, false);
  execModalNode.remove();
}

function renderExecHistory(node, hostId) {
  const wrap = node.querySelector("#exec-history-wrap");
  const listEl = node.querySelector("#exec-history-list");
  const inputEl = node.querySelector("#exec-cmd-input");
  const items = getExecHistory(hostId);
  listEl.innerHTML = "";
  if (!items.length) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  for (const cmd of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "exec-history-chip";
    btn.textContent = cmd;
    btn.title = cmd;
    btn.addEventListener("click", () => {
      inputEl.value = cmd;
      inputEl.focus();
    });
    listEl.appendChild(btn);
  }
}

function renderExecQuickCommands(node, hostObj) {
  const sec = node.querySelector("#exec-quick-section");
  const listEl = node.querySelector("#exec-quick-list");
  const cmds = Array.isArray(hostObj.quick_commands) ? hostObj.quick_commands : [];
  listEl.innerHTML = "";
  if (!cmds.length) {
    sec.classList.add("hidden");
    return;
  }
  sec.classList.remove("hidden");
  const cwd = getExecCwd(hostObj);
  for (const item of cmds) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn exec-quick-btn";
    btn.textContent = item.label || item.command;
    btn.title = item.command;
    btn.addEventListener("click", async () => {
      if (execRunning) return;
      const ok = await showConfirm({
        title: "确认执行快捷命令",
        message: `目标主机：${hostObj.name} (${hostObj.username}@${hostObj.host})\n工作目录：${cwd}\n\n命令：${item.command}`,
        confirmText: "立即执行",
      });
      if (!ok) return;
      const inputEl = node.querySelector("#exec-cmd-input");
      if (inputEl) inputEl.value = item.command;
      await runRemoteExec(node, hostObj, item.command);
    });
    listEl.appendChild(btn);
  }
}

async function runRemoteExec(node, hostObj, command) {
  const cmd = String(command || "").trim();
  if (!cmd) {
    setStatus("请输入要执行的命令", "warn");
    return;
  }
  if (!state.remoteExecEnabled) {
    setStatus("未启用远程命令执行，请配置 EDITOR_PASSWORD 或 ENABLE_REMOTE_EXEC=true", "warn");
    return;
  }
  if (execRunning) return;

  const runBtn = node.querySelector("#btn-exec-run");
  const metaEl = node.querySelector("#exec-meta");
  const outEl = node.querySelector("#exec-output");
  execRunning = true;
  if (runBtn) runBtn.disabled = true;
  node.querySelectorAll(".exec-quick-btn").forEach((b) => { b.disabled = true; });
  metaEl.innerHTML = `<span class="exec-badge exec-badge-warn">执行中...</span> <span>${escapeHtml(cmd)}</span>`;
  outEl.textContent = "正在连接远程主机并执行命令...";

  try {
    const res = await api("/api/exec", {
      method: "POST",
      body: JSON.stringify({ host: hostObj.id, command: cmd }),
    });
    pushExecHistory(hostObj.id, cmd);
    renderExecHistory(node, hostObj.id);

    let badge = "";
    if (res.timed_out) {
      badge = `<span class="exec-badge exec-badge-warn">执行超时</span>`;
    } else if (res.exit_code === 0) {
      badge = `<span class="exec-badge exec-badge-ok">退出码 0</span>`;
    } else {
      badge = `<span class="exec-badge exec-badge-err">退出码 ${Number(res.exit_code)}</span>`;
    }
    const truncHint = res.truncated ? ` <span class="exec-badge exec-badge-warn">输出已截断</span>` : "";
    metaEl.innerHTML = `${badge}${truncHint} <span>耗时 ${Number(res.duration_ms || 0)} ms · 目录 ${escapeHtml(res.cwd || "/")}</span>`;

    const parts = [];
    if (res.stdout) parts.push(res.stdout);
    if (res.stderr) parts.push(`${res.stdout ? "\n" : ""}[stderr]\n${res.stderr}`);
    outEl.textContent = parts.length ? parts.join("") : "（命令执行完成，无输出）";
  } catch (err) {
    metaEl.innerHTML = `<span class="exec-badge exec-badge-err">执行失败</span>`;
    outEl.textContent = err.message || "执行失败";
  } finally {
    execRunning = false;
    if (runBtn) runBtn.disabled = false;
    node.querySelectorAll(".exec-quick-btn").forEach((b) => { b.disabled = false; });
  }
}

function ensureExecModal() {
  if (execModalNode) return execModalNode;
  const tpl = document.getElementById("exec-modal-tpl");
  if (!tpl || !tpl.content || !tpl.content.firstElementChild) return null;
  const node = tpl.content.firstElementChild.cloneNode(true);
  execModalNode = node;

  node.querySelector("#btn-exec-close").addEventListener("click", closeExecModal);
  node.addEventListener("click", (e) => {
    if (e.target === node) closeExecModal();
  });
  const inputEl = node.querySelector("#exec-cmd-input");
  const runBtn = node.querySelector("#btn-exec-run");
  runBtn.addEventListener("click", () => {
    if (activeExecHost) runRemoteExec(node, activeExecHost, inputEl.value);
  });
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (activeExecHost) runRemoteExec(node, activeExecHost, inputEl.value);
    }
  });
  node.querySelector("#btn-exec-clear").addEventListener("click", () => {
    node.querySelector("#exec-meta").textContent = "就绪";
    node.querySelector("#exec-output").textContent = "";
  });
  node.querySelector("#btn-exec-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(node.querySelector("#exec-output").textContent || "");
      setStatus("已复制命令输出", "ok");
    } catch {
      setStatus("复制失败，请手动复制", "warn");
    }
  });
  return node;
}

if (els.btnExec) {
  els.btnExec.addEventListener("click", () => {
    const hostObj = resolveExecTargetHost();
    if (!hostObj) {
      setStatus("请先选择远程主机或打开远程快捷文件", "warn");
      return;
    }
    const node = ensureExecModal();
    if (!node) return;
    activeExecHost = hostObj;
    node.querySelector("#exec-target-info").textContent = `${hostObj.name} (${hostObj.username}@${hostObj.host}) · 工作目录 ${getExecCwd(hostObj)}`;
    const banner = node.querySelector("#exec-disabled-banner");
    if (!state.remoteExecEnabled) {
      banner.textContent = "安全提示：当前未配置 EDITOR_PASSWORD，且未设置 ENABLE_REMOTE_EXEC=true，远程命令执行已禁用。";
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
    renderExecQuickCommands(node, hostObj);
    renderExecHistory(node, hostObj.id);
    if (!node.parentNode) document.body.appendChild(node);
    setModalActive(node, true);
    const inputEl = node.querySelector("#exec-cmd-input");
    if (inputEl) inputEl.focus();
  });
}

}
