(function (global) {
  const MAX_HIGHLIGHT_CHARS = 200000;

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function span(cls, text) {
    return `<span class="${cls}">${escapeHtml(text)}</span>`;
  }

  function detectLanguage(filePath) {
    const p = (filePath || "").toLowerCase();
    if (p.endsWith(".yaml") || p.endsWith(".yml")) return "yaml";
    if (p.endsWith(".json")) return "json";
    if (
      p.endsWith(".list") ||
      p.endsWith(".rules") ||
      p.endsWith(".txt") ||
      p.endsWith(".conf") ||
      p.endsWith(".ini") ||
      p.endsWith(".toml") ||
      p.endsWith(".env") ||
      p.endsWith(".gitignore") ||
      p.endsWith(".acl") ||
      p.endsWith(".cfg") ||
      p.endsWith(".service")
    ) {
      return "rules";
    }
    if (p.endsWith(".md") || p.endsWith(".markdown")) return "markdown";
    if (p.endsWith(".sh")) return "shell";
    if (p.endsWith(".py")) return "python";
    return "plain";
  }

  function highlightInlineTokens(raw, regex, classifier) {
    let out = "";
    let last = 0;
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(raw)) !== null) {
      if (m.index > last) {
        out += escapeHtml(raw.slice(last, m.index));
      }
      const cls = classifier(m);
      out += cls ? span(cls, m[0]) : escapeHtml(m[0]);
      last = regex.lastIndex;
      if (m[0].length === 0) {
        regex.lastIndex += 1;
      }
    }
    if (last < raw.length) {
      out += escapeHtml(raw.slice(last));
    }
    return out;
  }

  const YAML_VAL_RE =
    /(\$\{[^}]+\}|"(?:\\.|[^"])*"|'(?:''|[^'])*'|\b(?:true|false|yes|no|on|off|null|~)\b|-?\d+(?:\.\d+)?(?=\s*(?:#|$))|#.*$)/gi;
  const JSON_TOK_RE =
    /("(?:\\.|[^"])*"\s*:|"(?:\\.|[^"])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
  const RULES_KV_VAL_RE =
    /(\$\{[^}]+\}|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b(?:true|false)\b|\b\d+(?:\.\d+)?\b|#.*$)/gi;
  const RULE_TYPES_RE =
    /\b(DOMAIN-SUFFIX|DOMAIN-KEYWORD|DOMAIN-SET|DOMAIN|IP-CIDR6|IP-CIDR|IP-ASN|GEOIP|DST-PORT|SRC-PORT|SRC-IP-CIDR|PROCESS-NAME|PROCESS-PATH|USER-AGENT|URL-REGEX|RULE-SET|AND|OR|NOT|MATCH|FINAL|IN-PORT|NETWORK|PROTOCOL)\b/;
  const POLICY_RE = /\b(DIRECT|REJECT|REJECT-DROP|PROXY|PASS|COMPATIBLE|no-resolve)\b/;
  const RULES_LINE_TOK_RE = new RegExp(
    `(${RULE_TYPES_RE.source}|${POLICY_RE.source}|"(?:\\\\.|[^"])*"|\\b\\d+(?:\\.\\d+){3}(?:/\\d+)?\\b|\\b\\d+\\b|#.*$|//.*$)`,
    "g"
  );
  const MD_INLINE_RE = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
  const SHELL_TOK_RE =
    /(#.*$|"(?:\\.|[^"])*"|'[^']*'|\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_]*|\b(?:if|then|else|elif|fi|for|in|do|done|while|case|esac|function|return|exit|export|local|echo|cd|mkdir|rm|cp|mv|cat|grep|sed|awk|curl)\b|\b\d+\b)/g;
  const PYTHON_TOK_RE =
    /(#.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b(?:def|class|return|if|elif|else|for|while|in|try|except|finally|with|as|import|from|pass|break|continue|raise|yield|lambda|async|await|and|or|not|is)\b|\b(?:True|False|None)\b|\b\d+(?:\.\d+)?\b)/g;

  function highlightYamlValue(val) {
    const trimmed = val.trim();
    if (!trimmed) return escapeHtml(val);
    if (trimmed.startsWith("#")) return span("tok-comment", val);
    return highlightInlineTokens(
      val,
      YAML_VAL_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith("#")) return "tok-comment";
        if (t.startsWith("${")) return "tok-var";
        if (t.startsWith('"') || t.startsWith("'")) return "tok-string";
        if (/^(true|false|yes|no|on|off|null|~)$/i.test(t)) return "tok-bool";
        return "tok-number";
      }
    );
  }

  function highlightYamlLine(line) {
    if (/^\s*#/.test(line)) return span("tok-comment", line);
    const m = line.match(/^(\s*(?:-\s+)?)([^:\s#][^:]*?)(:)(\s.*)?$/);
    if (m) {
      const prefix = m[1] ? span("tok-keyword", m[1]) : "";
      const key = span("tok-key", m[2]);
      const colon = escapeHtml(m[3]);
      const rest = m[4] ? highlightYamlValue(m[4]) : "";
      return prefix + key + colon + rest;
    }
    const listMatch = line.match(/^(\s*-\s+)(.*)$/);
    if (listMatch) {
      return span("tok-keyword", listMatch[1]) + highlightYamlValue(listMatch[2]);
    }
    return highlightYamlValue(line);
  }

  function highlightJsonLine(line) {
    return highlightInlineTokens(
      line,
      JSON_TOK_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith('"') && t.endsWith(":")) return "tok-key";
        if (t.startsWith('"')) return "tok-string";
        if (/^(true|false|null)$/.test(t)) return "tok-bool";
        return "tok-number";
      }
    );
  }

  function highlightRulesLine(line) {
    if (/^\s*(?:#|\/\/|;)/.test(line)) return span("tok-comment", line);
    if (/^\s*\[[^\]]+\]\s*$/.test(line)) return span("tok-heading", line);

    const kvMatch = line.match(/^(\s*[A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/);
    if (kvMatch) {
      return (
        span("tok-key", kvMatch[1]) +
        escapeHtml(kvMatch[2]) +
        highlightInlineTokens(
          kvMatch[3],
          RULES_KV_VAL_RE,
          (m) => {
            const t = m[0];
            if (t.startsWith("#")) return "tok-comment";
            if (t.startsWith("${")) return "tok-var";
            if (t.startsWith('"') || t.startsWith("'")) return "tok-string";
            if (/^(true|false)$/i.test(t)) return "tok-bool";
            return "tok-number";
          }
        )
      );
    }

    return highlightInlineTokens(
      line,
      RULES_LINE_TOK_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith("#") || t.startsWith("//")) return "tok-comment";
        if (RULE_TYPES_RE.test(t)) return "tok-rule";
        if (POLICY_RE.test(t)) return "tok-keyword";
        if (t.startsWith('"')) return "tok-string";
        return "tok-number";
      }
    );
  }

  function highlightMarkdownLine(line) {
    if (/^\s*```/.test(line)) return span("tok-keyword", line);
    if (/^\s{0,3}#{1,6}\s/.test(line)) return span("tok-heading", line);
    if (/^\s*[-*+]\s/.test(line)) {
      const m = line.match(/^(\s*[-*+]\s)(.*)$/);
      return span("tok-keyword", m[1]) + highlightMarkdownInline(m[2]);
    }
    return highlightMarkdownInline(line);
  }

  function highlightMarkdownInline(line) {
    return highlightInlineTokens(
      line,
      MD_INLINE_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith("`")) return "tok-string";
        if (t.startsWith("**")) return "tok-keyword";
        return "tok-key";
      }
    );
  }

  function highlightShellLine(line) {
    if (/^\s*#/.test(line)) return span("tok-comment", line);
    return highlightInlineTokens(
      line,
      SHELL_TOK_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith("#")) return "tok-comment";
        if (t.startsWith('"') || t.startsWith("'")) return "tok-string";
        if (t.startsWith("$")) return "tok-var";
        if (/^\d+$/.test(t)) return "tok-number";
        return "tok-keyword";
      }
    );
  }

  function highlightPythonLine(line) {
    if (/^\s*#/.test(line)) return span("tok-comment", line);
    if (/^\s*@[A-Za-z_][A-Za-z0-9_.]*/.test(line)) return span("tok-var", line);
    return highlightInlineTokens(
      line,
      PYTHON_TOK_RE,
      (m) => {
        const t = m[0];
        if (t.startsWith("#")) return "tok-comment";
        if (t.startsWith('"') || t.startsWith("'")) return "tok-string";
        if (/^(True|False|None)$/.test(t)) return "tok-bool";
        if (/^\d/.test(t)) return "tok-number";
        return "tok-keyword";
      }
    );
  }

  function highlightByLanguage(lang, line) {
    switch (lang) {
      case "yaml":
        return highlightYamlLine(line);
      case "json":
        return highlightJsonLine(line);
      case "rules":
        return highlightRulesLine(line);
      case "markdown":
        return highlightMarkdownLine(line);
      case "shell":
        return highlightShellLine(line);
      case "python":
        return highlightPythonLine(line);
      default:
        return escapeHtml(line);
    }
  }

  function renderHighlightedCode(text, filePath, diagnostics) {
    const lang = detectLanguage(filePath);
    const largeFile = text.length > MAX_HIGHLIGHT_CHARS;
    const lines = text.split("\n");
    const diagMap = diagnostics instanceof Map ? diagnostics : new Map();
    const chunks = new Array(lines.length);

    for (let i = 0; i < lines.length; i += 1) {
      const lineNo = i + 1;
      const raw = lines[i];
      const diag = diagMap.get(lineNo);
      let lineCls = "hl-line";
      if (diag) {
        lineCls += diag.level === "err" ? " hl-line-err" : " hl-line-warn";
      }

      const body = raw.length === 0 ? "\u200b" : largeFile ? escapeHtml(raw) : highlightByLanguage(lang, raw);
      const note = diag
        ? `<span class="hl-note ${diag.level === "err" ? "hl-note-err" : "hl-note-warn"}">  ← ${escapeHtml(diag.message)}</span>`
        : "";
      chunks[i] = `<span class="${lineCls}">${body}${note}</span>`;
    }

    return chunks.join("\n");
  }

  const LINE_HL_CACHE = new Map();
  const LINE_HL_CACHE_MAX = 15000;

  function highlightLineCached(lang, raw) {
    if (raw.length === 0) return "\u200b";
    if (raw.length > 5000) return escapeHtml(raw);
    const key = `${lang}\0${raw}`;
    const cached = LINE_HL_CACHE.get(key);
    if (cached !== undefined) return cached;
    if (LINE_HL_CACHE.size >= LINE_HL_CACHE_MAX) {
      LINE_HL_CACHE.clear();
    }
    const html = highlightByLanguage(lang, raw);
    LINE_HL_CACHE.set(key, html);
    return html;
  }

  function renderHighlightedRange(lines, startIdx, endIdx, filePath, diagnostics) {
    const lang = detectLanguage(filePath);
    const diagMap = diagnostics instanceof Map ? diagnostics : new Map();
    const safeStart = Math.max(0, startIdx | 0);
    const safeEnd = Math.min(lines.length, Math.max(safeStart, endIdx | 0));
    const chunks = new Array(safeEnd - safeStart);

    for (let i = safeStart; i < safeEnd; i += 1) {
      const lineNo = i + 1;
      const raw = lines[i] || "";
      const diag = diagMap.get(lineNo);
      let lineCls = "hl-line";
      if (diag) {
        lineCls += diag.level === "err" ? " hl-line-err" : " hl-line-warn";
      }
      const body = highlightLineCached(lang, raw);
      const note = diag
        ? `<span class="hl-note ${diag.level === "err" ? "hl-note-err" : "hl-note-warn"}">  ← ${escapeHtml(diag.message)}</span>`
        : "";
      chunks[i - safeStart] = `<span class="${lineCls}">${body}${note}</span>`;
    }

    return chunks.join("");
  }

  global.renderHighlightedCode = renderHighlightedCode;
  global.renderHighlightedRange = renderHighlightedRange;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { detectLanguage, renderHighlightedCode, renderHighlightedRange };
  }
})(typeof window !== "undefined" ? window : globalThis);
