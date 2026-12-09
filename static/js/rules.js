import { state, els, api, setStatus, updateDirtyBadge, showPane, escapeHtml } from "./state.js";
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

function formatDocSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function renderOfficePreview(doc) {
  if (!doc || !els.mdPreview) return;
  const isPdf = doc.type === "pdf";
  if (els.previewPane) {
    els.previewPane.classList.toggle("preview-pane--pdf", isPdf);
  }
  const typeLabel = String(doc.type || "doc").toUpperCase();
  const rawUrl = escapeHtml(doc.rawUrl || "");
  const downloadUrl = rawUrl ? `${rawUrl}&download=1` : "";
  const topBar = `
    <div class="doc-preview-bar">
      <div class="doc-preview-meta">
        <span class="doc-type-badge">${escapeHtml(typeLabel)}</span>
        <span class="muted">只读预览 · ${escapeHtml(formatDocSize(doc.size))}</span>
      </div>
      <div class="doc-preview-actions">
        ${rawUrl ? `<a class="btn btn-sm" href="${rawUrl}" target="_blank" rel="noopener">新窗口打开</a>` : ""}
        ${downloadUrl ? `<a class="btn btn-sm" href="${downloadUrl}">下载</a>` : ""}
      </div>
    </div>
  `;

  if (isPdf) {
    els.mdPreview.innerHTML = `${topBar}<iframe class="pdf-frame" src="${rawUrl}" title="PDF 预览"></iframe>`;
    return;
  }

  const data = doc.data || {};
  if (doc.type === "docx") {
    const blocks = Array.isArray(data.blocks) ? data.blocks : [];
    const htmlBlocks = blocks.map((b) => {
      if (b.kind === "heading") {
        const lvl = Math.min(6, Math.max(1, Number(b.level) || 2));
        return `<h${lvl}>${escapeHtml(b.text)}</h${lvl}>`;
      }
      if (b.kind === "table") {
        const rows = Array.isArray(b.rows) ? b.rows : [];
        const trs = rows
          .map((row, idx) => {
            const tag = idx === 0 ? "th" : "td";
            const cells = row.map((c) => `<${tag}>${escapeHtml(c).replace(/\n/g, "<br>")}</${tag}>`).join("");
            return `<tr>${cells}</tr>`;
          })
          .join("");
        return `<div class="doc-table-wrap"><table class="doc-table">${trs}</table></div>`;
      }
      return `<p>${escapeHtml(b.text).replace(/\n/g, "<br>")}</p>`;
    });
    const body = htmlBlocks.length ? htmlBlocks.join("") : `<p class="muted">文档内容为空</p>`;
    const trunc = data.truncated ? `<p class="doc-trunc-note">内容较长，仅展示前 ${blocks.length} 个段落/表格。</p>` : "";
    els.mdPreview.innerHTML = `${topBar}<div class="doc-preview">${body}${trunc}</div>`;
    return;
  }

  if (doc.type === "xlsx") {
    const sheets = Array.isArray(data.sheets) ? data.sheets : [];
    if (!sheets.length) {
      els.mdPreview.innerHTML = `${topBar}<div class="doc-preview"><p class="muted">工作簿为空</p></div>`;
      return;
    }
    const tabsHtml = sheets
      .map((s, idx) => `<button type="button" class="xlsx-tab${idx === 0 ? " active" : ""}" data-sheet-idx="${idx}">${escapeHtml(s.name || `Sheet${idx + 1}`)}</button>`)
      .join("");
    els.mdPreview.innerHTML = `${topBar}<div class="doc-preview"><div class="xlsx-tabs">${tabsHtml}</div><div id="xlsx-sheet-body"></div></div>`;

    const renderSheet = (idx) => {
      const sheet = sheets[idx] || sheets[0];
      const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
      const bodyEl = els.mdPreview.querySelector("#xlsx-sheet-body");
      if (!bodyEl) return;
      if (!rows.length) {
        bodyEl.innerHTML = `<p class="muted">当前工作表为空</p>`;
        return;
      }
      const trs = rows
        .map((row, rIdx) => {
          const tag = rIdx === 0 ? "th" : "td";
          const cells = row.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      const trunc = sheet.truncated ? `<p class="doc-trunc-note">表格较大，仅展示前 ${rows.length} 行（最多 50 列）。</p>` : "";
      bodyEl.innerHTML = `<div class="doc-table-wrap"><table class="doc-table xlsx-table">${trs}</table></div>${trunc}`;
    };

    renderSheet(0);
    els.mdPreview.querySelectorAll(".xlsx-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        els.mdPreview.querySelectorAll(".xlsx-tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        renderSheet(Number(btn.dataset.sheetIdx) || 0);
      });
    });
    return;
  }

  if (doc.type === "pptx") {
    const slides = Array.isArray(data.slides) ? data.slides : [];
    const cards = slides.map((s) => {
      const lines = Array.isArray(s.lines) && s.lines.length
        ? s.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")
        : `<p class="muted">（空白幻灯片）</p>`;
      return `<div class="pptx-slide"><div class="pptx-slide-title">第 ${escapeHtml(s.index)} 页</div>${lines}</div>`;
    });
    const body = cards.length ? cards.join("") : `<p class="muted">演示文稿为空</p>`;
    els.mdPreview.innerHTML = `${topBar}<div class="doc-preview">${body}</div>`;
    return;
  }

  els.mdPreview.innerHTML = `${topBar}<div class="doc-preview"><p class="muted">暂不支持该格式预览</p></div>`;
}

export async function switchMode(mode) {
  if (state.readonlyDoc) {
    state.mode = "preview";
    if (!state.currentPath) {
      showPane("empty");
      return;
    }
    showPane("preview");
    renderOfficePreview(state.readonlyDoc);
    return;
  }
  if (els.previewPane) {
    els.previewPane.classList.remove("preview-pane--pdf");
  }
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
