import { PINNED_HOST_VALUE, state, els, api } from "./state.js";
import { bindEditorEvents } from "./editor.js";
import { bindRulesEvents } from "./rules.js";
import { bindFileEvents, refreshFiles, openFile } from "./files.js";
import { bindHostEvents, refreshHosts } from "./hosts.js";
import { bindModalEvents, refreshGitStatus, checkAppUpdate } from "./modals.js";

bindEditorEvents();
bindRulesEvents();
bindFileEvents();
bindHostEvents();
bindModalEvents();

let loginPromise = null;

function showLoginOverlay() {
  if (loginPromise) return loginPromise;
  loginPromise = new Promise((resolve) => {
    const tpl = document.getElementById("login-overlay-tpl");
    if (!tpl || !tpl.content || !tpl.content.firstElementChild) {
      loginPromise = null;
      resolve();
      return;
    }
    const overlay = tpl.content.firstElementChild.cloneNode(true);
    document.body.appendChild(overlay);
    const pwdInput = overlay.querySelector("#login-password");
    const rememberInput = overlay.querySelector("#login-remember");
    const errEl = overlay.querySelector("#login-error");
    const submitBtn = overlay.querySelector("#btn-login-submit");

    const doLogin = async () => {
      const password = pwdInput.value;
      if (!password) {
        errEl.textContent = "请输入访问密码";
        errEl.classList.remove("hidden");
        pwdInput.focus();
        return;
      }
      submitBtn.disabled = true;
      errEl.classList.add("hidden");
      try {
        await api("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ password, remember: Boolean(rememberInput && rememberInput.checked) }),
        });
        state.authenticated = true;
        if (els.btnLogout) els.btnLogout.classList.toggle("hidden", !state.authRequired);
        overlay.remove();
        loginPromise = null;
        resolve();
      } catch (err) {
        errEl.textContent = err.message || "登录失败";
        errEl.classList.remove("hidden");
        pwdInput.select();
      } finally {
        submitBtn.disabled = false;
      }
    };

    submitBtn.addEventListener("click", doLogin);
    pwdInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        doLogin();
      }
    });
    pwdInput.focus();
  });
  return loginPromise;
}

async function bootstrapApp() {
  await refreshHosts(true);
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
  checkAppUpdate(false);
}

state.onAuthRequired = () => showLoginOverlay().then(() => bootstrapApp());

if (els.btnLogout) {
  els.btnLogout.addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
    } catch {
      // ignore
    }
    state.authenticated = false;
    await showLoginOverlay();
    await bootstrapApp();
  });
}

// Init
(async () => {
  try {
    const auth = await api("/api/auth/status");
    state.authRequired = Boolean(auth.auth_required);
    state.authenticated = Boolean(auth.authenticated);
    if (els.btnLogout) {
      els.btnLogout.classList.toggle("hidden", !state.authRequired || !state.authenticated);
    }
    if (state.authRequired && !state.authenticated) {
      await showLoginOverlay();
    }
  } catch {
    // ignore and proceed
  }
  await bootstrapApp();
})();
