import { PINNED_HOST_VALUE, state, els, api, setStatus, escapeHtml, isDirty, updateDirtyBadge, showPane, setModalActive } from "./state.js";
import { refreshFiles, openFile } from "./files.js";
import { updateLineNumbers } from "./editor.js";
import { refreshGitStatus } from "./modals.js";
import { showConfirm } from "./dialog.js";

export async function refreshHosts(preferPinned = false) {
  try {
    const data = await api("/api/hosts");
    state.hosts = data.hosts || [];
    state.localWorkspaceEnabled = Boolean(data.local_workspace_enabled);
    state.remoteExecEnabled = Boolean(data.remote_exec_enabled);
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


export function toggleHostAuthFields() {
  const isKey = els.hostAuthType.value === "key";
  els.hostPasswordRow.classList.toggle("hidden", isKey);
  els.hostKeyFields.classList.toggle("hidden", !isKey);
}

export function toggleHostTargetFields() {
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

export function resetHostForm() {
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
  if (els.hostQuickCommands) els.hostQuickCommands.value = "";
  els.hostTestMsg.classList.add("hidden");
  if (els.btnHostSave) els.btnHostSave.textContent = "保存主机";
  if (els.btnHostSaveCopy) els.btnHostSaveCopy.classList.add("hidden");
  toggleHostAuthFields();
  toggleHostTargetFields();
  renderHostsModalList();
}

export function fillHostFormFromRecord(h, asCopy = false) {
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
  if (els.hostQuickCommands) {
    els.hostQuickCommands.value = (h.quick_commands || [])
      .map((q) => (q.label && q.label !== q.command ? `${q.label} | ${q.command}` : q.command || ""))
      .filter(Boolean)
      .join("\n");
  }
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
  renderHostsModalList();
}

export function collectHostPayload(overrides = {}) {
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
    quick_commands: els.hostQuickCommands ? els.hostQuickCommands.value : "",
  };
}

function showHostModalMsg(text, kind = "ok") {
  if (!els.hostTestMsg) return;
  els.hostTestMsg.textContent = text;
  els.hostTestMsg.className = "muted";
  els.hostTestMsg.style.color = kind === "err" ? "var(--err)" : kind === "info" ? "var(--muted)" : "var(--ok)";
  els.hostTestMsg.classList.remove("hidden");
}

export function renderHostsModalList() {
  if (!els.hostsList) return;
  els.hostsList.innerHTML = "";
  if (!state.hosts.length) {
    els.hostsList.innerHTML = '<div class="muted" style="padding:8px;">暂无远程主机，请在右侧添加。</div>';
    return;
  }
  const activeId = els.hostId ? els.hostId.value.trim() : "";
  for (const h of state.hosts) {
    const row = document.createElement("div");
    row.className = "host-item" + (h.id === activeId ? " active" : "");
    row.addEventListener("click", () => fillHostFormFromRecord(h, false));

    const isFile = h.target_type === "file";
    const typeTag = `<span class="host-type-tag ${isFile ? "tag-file" : ""}">${isFile ? "文件" : "目录"}</span>`;
    const top = document.createElement("div");
    top.className = "host-item-top";
    top.innerHTML = `${typeTag}<strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(h.name)}</strong>`;

    const sub = document.createElement("div");
    sub.className = "host-item-sub";
    sub.textContent = `${h.username}@${h.host}:${Number(h.port)}`;
    sub.title = sub.textContent;

    const pathEl = document.createElement("div");
    pathEl.className = "host-item-path";
    pathEl.textContent = h.root_dir || "/";
    pathEl.title = pathEl.textContent;

    const ops = document.createElement("div");
    ops.className = "host-item-ops";

    const btnEdit = document.createElement("button");
    btnEdit.type = "button";
    btnEdit.className = "btn btn-sm";
    btnEdit.textContent = "编辑";
    btnEdit.addEventListener("click", (e) => {
      e.stopPropagation();
      fillHostFormFromRecord(h, false);
    });

    const btnCopy = document.createElement("button");
    btnCopy.type = "button";
    btnCopy.className = "btn btn-sm";
    btnCopy.textContent = "复制";
    btnCopy.title = "复制为新主机/快捷文件（保留原条）";
    btnCopy.addEventListener("click", (e) => {
      e.stopPropagation();
      fillHostFormFromRecord(h, true);
    });

    const btnDel = document.createElement("button");
    btnDel.type = "button";
    btnDel.className = "btn btn-sm btn-danger";
    btnDel.textContent = "删除";
    btnDel.addEventListener("click", async (e) => {
      e.stopPropagation();
      const msg =
        h.target_type === "file"
          ? `确定移除快捷文件「${h.name}」吗？（仅删除配置，不删除远程文件）`
          : `确定删除远程主机「${h.name}」吗？（仅删除配置，不删除远程文件）`;
      const ok = await showConfirm({
        title: "删除远程主机",
        message: msg,
        confirmText: "删除",
        danger: true,
      });
      if (!ok) return;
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
        showHostModalMsg(`已删除主机 ${h.name}`, "ok");
        setStatus(`已删除主机 ${h.name}`, "ok");
        refreshFiles().catch((err) => setStatus(err.message, "err"));
      } catch (err) {
        showHostModalMsg(`删除失败：${err.message}`, "err");
        setStatus(err.message, "err");
      }
    });

    ops.appendChild(btnEdit);
    ops.appendChild(btnCopy);
    ops.appendChild(btnDel);
    row.appendChild(top);
    row.appendChild(sub);
    row.appendChild(pathEl);
    row.appendChild(ops);
    els.hostsList.appendChild(row);
  }
}


export function bindHostEvents() {
// Host switching & management modal

els.hostSelect.addEventListener("change", async () => {
  const nextHost = els.hostSelect.value;
  const editingDirFile = state.activeFileHost && state.activeFileHost === state.currentHost;
  if (editingDirFile && isDirty()) {
    const ok = await showConfirm({
      title: "未保存修改",
      message: "当前文件有未保存修改，确定切换目录吗？",
      confirmText: "放弃并切换",
      danger: true,
    });
    if (!ok) {
      els.hostSelect.value = state.currentHost;
      return;
    }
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

let hostsModalNode = null;

function closeHostsModal() {
  if (!hostsModalNode) return;
  setModalActive(hostsModalNode, false);
  hostsModalNode.remove();
}

function ensureHostsModal() {
  if (hostsModalNode) return hostsModalNode;
  const tpl = document.getElementById("hosts-modal-tpl");
  if (!tpl || !tpl.content || !tpl.content.firstElementChild) return null;
  const node = tpl.content.firstElementChild.cloneNode(true);
  hostsModalNode = node;
  els.hostsModal = node;
  els.hostsList = node.querySelector("#hosts-list");
  els.hostForm = node.querySelector("#host-form");
  els.hostId = node.querySelector("#host-id");
  els.hostCopyFromId = node.querySelector("#host-copy-from-id");
  els.hostName = node.querySelector("#host-alias");
  els.hostIp = node.querySelector("#host-ip");
  els.hostPort = node.querySelector("#host-port");
  els.hostUser = node.querySelector("#host-acct");
  els.hostAuthType = node.querySelector("#host-auth-type");
  els.hostTargetType = node.querySelector("#host-target-type");
  els.hostRootLabel = node.querySelector("#host-root-label");
  els.hostRootDir = node.querySelector("#host-root-dir");
  els.hostIgnoreRow = node.querySelector("#host-ignore-row");
  els.hostPasswordRow = node.querySelector("#host-password-row");
  els.hostPassword = node.querySelector("#host-cred");
  els.hostKeyFields = node.querySelector("#host-key-fields");
  els.hostKeyPath = node.querySelector("#host-key-path");
  els.hostPassphrase = node.querySelector("#host-key-cred");
  els.hostIgnorePaths = node.querySelector("#host-ignore-paths");
  els.hostQuickCommands = node.querySelector("#host-quick-commands");
  els.hostTestMsg = node.querySelector("#host-test-msg");
  els.btnHostSave = node.querySelector("#btn-host-save");
  els.btnHostSaveCopy = node.querySelector("#btn-host-save-copy");

  node.querySelector("#btn-hosts-close").addEventListener("click", closeHostsModal);
  node.addEventListener("click", (e) => {
    if (e.target === node) closeHostsModal();
  });
  els.hostAuthType.addEventListener("change", toggleHostAuthFields);
  if (els.hostTargetType) els.hostTargetType.addEventListener("change", toggleHostTargetFields);
  const btnAdd = node.querySelector("#btn-host-add");
  if (btnAdd) btnAdd.addEventListener("click", resetHostForm);
  node.querySelector("#btn-host-reset").addEventListener("click", resetHostForm);

  node.querySelector("#btn-host-test").addEventListener("click", async () => {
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

  const btnHostSave = els.btnHostSave;
  btnHostSave.addEventListener("click", async () => {
    btnHostSave.disabled = true;
    btnHostSave.textContent = "保存中...";
    try {
      const res = await api("/api/hosts", {
        method: "POST",
        body: JSON.stringify(collectHostPayload()),
      });
      await refreshHosts();
      renderHostsModalList();
      resetHostForm();
      showHostModalMsg(`已保存主机 ${res.host.name}`, "ok");
      setStatus(`已保存主机 ${res.host.name}`, "ok");
      refreshFiles().catch((err) => setStatus(err.message, "err"));
    } catch (err) {
      showHostModalMsg(`保存失败：${err.message}`, "err");
      setStatus(err.message, "err");
    } finally {
      btnHostSave.disabled = false;
      btnHostSave.textContent = "保存主机";
    }
  });

  if (els.btnHostSaveCopy) {
    els.btnHostSaveCopy.addEventListener("click", async () => {
      const sourceId = els.hostId.value.trim() || (els.hostCopyFromId ? els.hostCopyFromId.value.trim() : "");
      els.btnHostSaveCopy.disabled = true;
      els.btnHostSaveCopy.textContent = "保存中...";
      try {
        const res = await api("/api/hosts", {
          method: "POST",
          body: JSON.stringify(collectHostPayload({ id: "", copy_from_id: sourceId })),
        });
        await refreshHosts();
        renderHostsModalList();
        resetHostForm();
        showHostModalMsg(`已另存为新主机 ${res.host.name}`, "ok");
        setStatus(`已另存为新主机 ${res.host.name}`, "ok");
        refreshFiles().catch((err) => setStatus(err.message, "err"));
      } catch (err) {
        showHostModalMsg(`另存失败：${err.message}`, "err");
        setStatus(err.message, "err");
      } finally {
        els.btnHostSaveCopy.disabled = false;
        els.btnHostSaveCopy.textContent = "另存为新主机";
      }
    });
  }

  return node;
}

document.getElementById("btn-hosts").addEventListener("click", async () => {
  const modal = ensureHostsModal();
  if (!modal) return;
  await refreshHosts();
  renderHostsModalList();
  resetHostForm();
  if (!modal.parentNode) document.body.appendChild(modal);
  setModalActive(modal, true);
});

// Version update checker

}
