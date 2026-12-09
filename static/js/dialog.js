import { setModalActive } from "./state.js";

let bound = false;
let activeResolve = null;
let activeMode = "confirm";

function getDialogEls() {
  return {
    modal: document.getElementById("app-dialog-modal"),
    title: document.getElementById("app-dialog-title"),
    message: document.getElementById("app-dialog-message"),
    input: document.getElementById("app-dialog-input"),
    btnOk: document.getElementById("btn-app-dialog-ok"),
    btnCancel: document.getElementById("btn-app-dialog-cancel"),
    btnClose: document.getElementById("btn-app-dialog-close"),
  };
}

function closeDialog(confirmed) {
  const d = getDialogEls();
  setModalActive(d.modal, false);
  const resolve = activeResolve;
  const mode = activeMode;
  activeResolve = null;
  if (!resolve) return;
  if (mode === "prompt") {
    resolve(confirmed ? d.input.value : null);
  } else {
    resolve(Boolean(confirmed));
  }
}

function ensureBound() {
  if (bound) return;
  bound = true;
  const d = getDialogEls();
  d.btnOk.addEventListener("click", () => closeDialog(true));
  d.btnCancel.addEventListener("click", () => closeDialog(false));
  d.btnClose.addEventListener("click", () => closeDialog(false));
  d.modal.addEventListener("click", (e) => {
    if (e.target === d.modal) closeDialog(false);
  });
  d.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      closeDialog(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeDialog(false);
    }
  });
  document.addEventListener("keydown", (e) => {
    if (!activeResolve) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeDialog(false);
    }
  });
}

export function showConfirm({
  title = "确认操作",
  message = "",
  confirmText = "确定",
  cancelText = "取消",
  danger = false,
} = {}) {
  ensureBound();
  if (activeResolve) closeDialog(false);

  const d = getDialogEls();
  activeMode = "confirm";
  d.title.textContent = title;
  d.message.textContent = message;
  d.input.classList.add("hidden");
  d.input.value = "";
  d.btnCancel.textContent = cancelText;
  d.btnOk.textContent = confirmText;
  d.btnOk.classList.toggle("btn-danger", Boolean(danger));
  d.btnOk.classList.toggle("btn-primary", !danger);
  setModalActive(d.modal, true);
  d.input.disabled = true;
  d.btnOk.focus();

  return new Promise((resolve) => {
    activeResolve = resolve;
  });
}

export function showPrompt({
  title = "请输入",
  message = "",
  defaultValue = "",
  placeholder = "",
  confirmText = "确定",
  cancelText = "取消",
} = {}) {
  ensureBound();
  if (activeResolve) closeDialog(false);

  const d = getDialogEls();
  activeMode = "prompt";
  d.title.textContent = title;
  d.message.textContent = message;
  d.input.classList.remove("hidden");
  d.input.value = defaultValue;
  d.input.placeholder = placeholder;
  d.btnCancel.textContent = cancelText;
  d.btnOk.textContent = confirmText;
  d.btnOk.classList.remove("btn-danger");
  d.btnOk.classList.add("btn-primary");
  setModalActive(d.modal, true);
  d.input.focus();
  d.input.select?.();

  return new Promise((resolve) => {
    activeResolve = resolve;
  });
}
