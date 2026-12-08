import { state, els, api, setStatus, updateDirtyBadge, showPane } from "./state.js";
import { syncAndRenderEditor, pushUndoState, syncCommittedSnapshot, scheduleVirtualRender, updateLineNumbers } from "./editor.js";
import { validateCurrent, scheduleAutoValidate } from "./files.js";

export async function renderRulesTable(forceAnalyze = false) {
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

export function renderMarkdownPreview(text) {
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

export async function switchMode(mode) {
  state.mode = mode;
  if (!state.currentPath) {
    showPane("empty");
    return;
  }
  showPane(mode);
  if (mode === "rules") await renderRulesTable();
  if (mode === "preview") renderMarkdownPreview(els.editor.value);
}

export async function runDedup(sort) {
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

export async function batchToggleFilteredRules(commentOut) {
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

export function bindRulesEvents() {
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

  document.getElementById("btn-rule-dedup").addEventListener("click", () => runDedup(false));
  document.getElementById("btn-rule-dedup-sort").addEventListener("click", () => runDedup(true));

  document.getElementById("btn-rule-comment-all").addEventListener("click", () => batchToggleFilteredRules(true));
  document.getElementById("btn-rule-uncomment-all").addEventListener("click", () => batchToggleFilteredRules(false));

  document.getElementById("btn-theme").addEventListener("click", () => {
    document.body.classList.toggle("light");
    localStorage.setItem("editor-theme", document.body.classList.contains("light") ? "light" : "dark");
  });
  if (localStorage.getItem("editor-theme") === "light") document.body.classList.add("light");
}
