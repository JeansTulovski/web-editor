import { PINNED_HOST_VALUE, state } from "./state.js";
import { bindEditorEvents, applyEditorFontSize } from "./editor.js";
import { bindRulesEvents } from "./rules.js";
import { bindFileEvents, refreshFiles, openFile } from "./files.js";
import { bindHostEvents, refreshHosts } from "./hosts.js";
import { bindModalEvents, refreshGitStatus, checkAppUpdate } from "./modals.js";

bindEditorEvents();
bindRulesEvents();
bindFileEvents();
bindHostEvents();
bindModalEvents();

applyEditorFontSize(Number(localStorage.getItem("editor-font-size") || 13), false);

// Init
refreshHosts(true).then(async () => {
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
});
checkAppUpdate(false);
