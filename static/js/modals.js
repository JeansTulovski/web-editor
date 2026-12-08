import { state, els, api, setStatus, escapeHtml, updateDirtyBadge, isDirty } from "./state.js";
import { syncAndRenderEditor, pushUndoState, syncCommittedSnapshot, updateLineNumbers } from "./editor.js";
import { validateCurrent, applyValidation } from "./files.js";
import { renderRulesTable, renderMarkdownPreview } from "./rules.js";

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

export async function openHistoryModal() {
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


document.getElementById("btn-git-commit").addEventListener("click", () => doGitSync(false));
document.getElementById("btn-git-push").addEventListener("click", () => doGitSync(true));

// History modal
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

}
